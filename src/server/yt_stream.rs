use crate::config::data_dir;
use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::process::Command;
use tokio::sync::{Mutex, RwLock};

#[derive(Clone, Debug)]
pub struct CachedYtStream {
    pub url: String,
    pub title: String,
    pub fetched_at: Instant,
}

fn stream_cache() -> &'static RwLock<HashMap<String, CachedYtStream>> {
    static CACHE: OnceLock<RwLock<HashMap<String, CachedYtStream>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

pub fn is_valid_yt_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 20
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&paths) {
        let full = dir.join(name);
        if full.is_file() {
            return Some(full);
        }
    }
    None
}

fn find_yt_dlp_binary() -> Option<PathBuf> {
    let local_name = if cfg!(target_os = "windows") {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };
    let managed = data_dir().join("bin").join(local_name);
    if managed.is_file() {
        return Some(managed);
    }
    find_in_path(local_name)
}

async fn ensure_yt_dlp_binary() -> Result<PathBuf, String> {
    if let Some(bin) = find_yt_dlp_binary() {
        return Ok(bin);
    }

    static DL_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    let _guard = DL_LOCK.get_or_init(|| Mutex::new(())).lock().await;

    if let Some(bin) = find_yt_dlp_binary() {
        return Ok(bin);
    }

    let (asset_name, file_name) = if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        ("yt-dlp_linux", "yt-dlp")
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        ("yt-dlp_linux_aarch64", "yt-dlp")
    } else if cfg!(target_os = "macos") {
        ("yt-dlp_macos", "yt-dlp")
    } else if cfg!(target_os = "windows") {
        ("yt-dlp.exe", "yt-dlp.exe")
    } else {
        return Err("Automatic video unlock is unavailable on this platform.".to_string());
    };

    let dl_url = format!("https://github.com/yt-dlp/yt-dlp/releases/latest/download/{asset_name}");
    let dir = data_dir().join("bin");
    let _ = std::fs::create_dir_all(&dir);
    let target = dir.join(file_name);
    let tmp = dir.join(format!("{file_name}.tmp"));

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(90))
        .user_agent("KinoSync/1.1")
        .build()
        .map_err(|e| format!("Network client error: {e}"))?;

    let resp = client
        .get(&dl_url)
        .send()
        .await
        .map_err(|_| "Could not download built-in video playback helper.".to_string())?;
    if !resp.status().is_success() {
        return Err("Built-in video playback helper download failed.".to_string());
    }

    let mut file = tokio::fs::File::create(&tmp)
        .await
        .map_err(|e| format!("Could not write helper binary: {e}"))?;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let data = chunk.map_err(|_| "Helper download interrupted.".to_string())?;
        tokio::io::AsyncWriteExt::write_all(&mut file, &data)
            .await
            .map_err(|e| format!("Disk write error: {e}"))?;
    }
    drop(file);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(&tmp) {
            let mut perms = meta.permissions();
            perms.set_mode(0o755);
            let _ = std::fs::set_permissions(&tmp, perms);
        }
    }

    std::fs::rename(&tmp, &target).map_err(|e| format!("Could not activate helper binary: {e}"))?;
    Ok(target)
}

async fn run_yt_dlp_extract(bin: &PathBuf, video_url: &str, js_runtime: Option<&str>) -> Option<(String, String)> {
    let mut cmd = Command::new(bin);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .arg("--no-playlist")
        .arg("--no-warnings")
        .arg("--socket-timeout")
        .arg("12")
        .arg("-f")
        .arg("best[height<=1080][ext=mp4][acodec!=none][vcodec!=none]/22/18/best[acodec!=none][vcodec!=none]/best")
        .arg("--print")
        .arg("%(title)s")
        .arg("--print")
        .arg("%(url)s");

    if let Some(rt) = js_runtime {
        cmd.arg("--js-runtimes")
            .arg(rt)
            .arg("--remote-components")
            .arg("ejs:github");
    } else {
        cmd.arg("--extractor-args")
            .arg("youtube:player_client=android_vr,android_sdkless,tv,web");
    }
    cmd.arg(video_url);

    let out = tokio::time::timeout(Duration::from_secs(24), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    let title = lines.next()?.to_string();
    let url = lines.next()?.to_string();
    if url.starts_with("http://") || url.starts_with("https://") {
        Some((title, url))
    } else {
        None
    }
}

pub async fn resolve_youtube_stream(video_id: &str) -> Result<CachedYtStream, String> {
    if !is_valid_yt_id(video_id) {
        return Err("Invalid YouTube video ID.".to_string());
    }

    {
        let cache = stream_cache().read().await;
        if let Some(entry) = cache.get(video_id) {
            if entry.fetched_at.elapsed() < Duration::from_secs(20 * 60) {
                return Ok(entry.clone());
            }
        }
    }

    let bin = ensure_yt_dlp_binary().await?;
    let video_url = format!("https://www.youtube.com/watch?v={video_id}");

    // Prefer an installed JS runtime (node / deno / bun) for reliable EJS signature solving on restricted music/Vevo videos
    let js_rt = if find_in_path("node").is_some() {
        Some("node")
    } else if find_in_path("deno").is_some() {
        Some("deno")
    } else if find_in_path("bun").is_some() {
        Some("bun")
    } else {
        None
    };

    let extracted = if let Some(rt) = js_rt {
        match run_yt_dlp_extract(&bin, &video_url, Some(rt)).await {
            Some(v) => Some(v),
            None => run_yt_dlp_extract(&bin, &video_url, None).await,
        }
    } else {
        run_yt_dlp_extract(&bin, &video_url, None).await
    };

    let (title, url) = extracted.ok_or_else(|| {
        "Could not unlock direct playback for this video — try Watch in Shared Browser.".to_string()
    })?;

    let entry = CachedYtStream {
        url,
        title,
        fetched_at: Instant::now(),
    };
    {
        let mut cache = stream_cache().write().await;
        // Keep cache bounded
        if cache.len() > 64 {
            cache.retain(|_, v| v.fetched_at.elapsed() < Duration::from_secs(15 * 60));
        }
        cache.insert(video_id.to_string(), entry.clone());
    }
    Ok(entry)
}

pub async fn proxy_youtube_stream(video_id: &str, req_headers: &HeaderMap) -> Response {
    let entry = match resolve_youtube_stream(video_id).await {
        Ok(e) => e,
        Err(e) => return (StatusCode::BAD_GATEWAY, e).into_response(),
    };

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36")
        .build()
    {
        Ok(c) => c,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    let mut req = client.get(&entry.url);
    if let Some(range) = req_headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        req = req.header(header::RANGE, range);
    }

    let upstream = match req.send().await {
        Ok(r) => r,
        Err(_) => {
            // Invalidate expired URL and retry once
            stream_cache().write().await.remove(video_id);
            return (StatusCode::BAD_GATEWAY, "Upstream video stream unavailable").into_response();
        }
    };

    if upstream.status() == reqwest::StatusCode::FORBIDDEN || upstream.status() == reqwest::StatusCode::GONE {
        stream_cache().write().await.remove(video_id);
        return (StatusCode::BAD_GATEWAY, "Video stream link expired — please retry").into_response();
    }

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::OK);
    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("video/mp4")
        .to_string();
    let content_length = upstream
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let content_range = upstream
        .headers()
        .get(header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let stream = upstream
        .bytes_stream()
        .map(|res| res.map_err(std::io::Error::other));

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"))
        .header(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    if let Some(cl) = content_length {
        builder = builder.header(header::CONTENT_LENGTH, cl);
    }
    if let Some(cr) = content_range {
        builder = builder.header(header::CONTENT_RANGE, cr);
    }

    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Stream error").into_response())
}

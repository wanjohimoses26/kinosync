use crate::config::data_dir;
use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::{Mutex, Notify, OwnedSemaphorePermit, RwLock, Semaphore};

const MAX_YT_MUX_STREAMS: usize = 4;
const STREAM_BUF_SIZE: usize = 128 * 1024;
const DEFAULT_YT_UA: &str =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";

#[derive(Clone, Debug, Serialize)]
pub struct YtQualityOption {
    pub id: String,       // "240p" | "360p" | "480p" | "720p" | "1080p"
    pub height: u32,
    pub label: String,
    pub mode: String,     // "progressive" | "dash_mp4" | "dash_aac" | "dash_webm"
    pub approx_kbps: u32,
}

#[derive(Clone, Debug)]
pub struct ResolvedQualitySource {
    pub option: YtQualityOption,
    pub video_url: String,
    pub audio_url: Option<String>,
    pub headers: HashMap<String, String>,
}

#[derive(Clone, Debug)]
pub struct CachedYtVideo {
    pub video_id: String,
    pub title: String,
    pub duration_sec: f64,
    pub is_live: bool,
    pub qualities: Vec<ResolvedQualitySource>,
    pub fetched_at: Instant,
}

impl CachedYtVideo {
    pub fn pick_quality(&self, requested: Option<&str>) -> Option<&ResolvedQualitySource> {
        let req = requested.unwrap_or("").trim().to_lowercase();
        if !req.is_empty() && req != "auto" {
            if let Some(exact) = self.qualities.iter().find(|q| q.option.id == req) {
                return Some(exact);
            }
            if let Some(h) = req.trim_end_matches('p').parse::<u32>().ok() {
                if let Some(closest) = self
                    .qualities
                    .iter()
                    .min_by_key(|q| q.option.height.abs_diff(h))
                {
                    return Some(closest);
                }
            }
        }
        // Default fallback order: prefer 720p -> 480p -> 360p -> highest available
        for target in ["720p", "480p", "360p", "1080p", "240p"] {
            if let Some(q) = self.qualities.iter().find(|q| q.option.id == target) {
                return Some(q);
            }
        }
        self.qualities.first()
    }
}

fn shared_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        // Persistent pooled client with connect_timeout + read_timeout ONLY (NO total request timeout!)
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(30))
            .user_agent(DEFAULT_YT_UA)
            .build()
            .expect("reqwest client build")
    })
}

fn yt_mux_semaphore() -> &'static Arc<Semaphore> {
    static SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| Arc::new(Semaphore::new(MAX_YT_MUX_STREAMS)))
}

fn video_cache() -> &'static RwLock<HashMap<String, CachedYtVideo>> {
    static CACHE: OnceLock<RwLock<HashMap<String, CachedYtVideo>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn inflight_map() -> &'static Mutex<HashMap<String, Arc<Notify>>> {
    static INFLIGHT: OnceLock<Mutex<HashMap<String, Arc<Notify>>>> = OnceLock::new();
    INFLIGHT.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn is_valid_yt_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 20
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn ffmpeg_is_available() -> bool {
    static AVAIL: OnceLock<bool> = OnceLock::new();
    *AVAIL.get_or_init(|| {
        std::process::Command::new("ffmpeg")
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    })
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
        return Err("Automatic video quality helper is unavailable on this platform.".to_string());
    };

    let dl_url = format!("https://github.com/yt-dlp/yt-dlp/releases/latest/download/{asset_name}");
    let dir = data_dir().join("bin");
    let _ = std::fs::create_dir_all(&dir);
    let target = dir.join(file_name);
    let tmp = dir.join(format!("{file_name}.tmp"));

    let resp = shared_http_client()
        .get(&dl_url)
        .send()
        .await
        .map_err(|_| "Could not download video playback helper. Check your internet connection.".to_string())?;
    if !resp.status().is_success() {
        return Err("Video playback helper download failed.".to_string());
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

#[derive(Clone, Debug)]
struct ParsedFormat {
    url: String,
    ext: String,
    vcodec: String,
    acodec: String,
    height: u32,
    tbr: f64,
    protocol: String,
    headers: HashMap<String, String>,
}

fn parse_headers(val: Option<&Value>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if let Some(obj) = val.and_then(|v| v.as_object()) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                map.insert(k.clone(), s.to_string());
            }
        }
    }
    map
}

fn parse_yt_dlp_json(video_id: &str, json_val: &Value, has_ffmpeg: bool) -> Option<CachedYtVideo> {
    let title = json_val
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("YouTube Video")
        .to_string();
    let duration_sec = json_val
        .get("duration")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let is_live = json_val
        .get("is_live")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let root_headers = parse_headers(json_val.get("http_headers"));

    let mut formats = Vec::new();
    if let Some(arr) = json_val.get("formats").and_then(|v| v.as_array()) {
        for f in arr {
            let Some(url) = f.get("url").and_then(|v| v.as_str()) else {
                continue;
            };
            if !url.starts_with("http://") && !url.starts_with("https://") {
                continue;
            }
            let protocol = f
                .get("protocol")
                .and_then(|v| v.as_str())
                .unwrap_or("https")
                .to_lowercase();
            // Skip storyboard/manifest-only mhtml formats
            let ext = f
                .get("ext")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            if ext == "mhtml" || protocol.contains("mhtml") {
                continue;
            }
            let vcodec = f
                .get("vcodec")
                .and_then(|v| v.as_str())
                .unwrap_or("none")
                .to_lowercase();
            let acodec = f
                .get("acodec")
                .and_then(|v| v.as_str())
                .unwrap_or("none")
                .to_lowercase();
            let height = f.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let tbr = f
                .get("tbr")
                .and_then(|v| v.as_f64())
                .or_else(|| f.get("abr").and_then(|v| v.as_f64()))
                .or_else(|| f.get("vbr").and_then(|v| v.as_f64()))
                .unwrap_or(0.0);
            let mut hdrs = parse_headers(f.get("http_headers"));
            if hdrs.is_empty() {
                hdrs = root_headers.clone();
            }
            formats.push(ParsedFormat {
                url: url.to_string(),
                ext,
                vcodec,
                acodec,
                height,
                tbr,
                protocol,
                headers: hdrs,
            });
        }
    }

    // Best direct audio streams (prefer AAC mp4a for universal zero-transcode MP4 muxing!)
    let best_aac_audio = formats
        .iter()
        .filter(|f| {
            f.vcodec == "none"
                && f.acodec != "none"
                && !f.protocol.contains("m3u8")
                && (f.acodec.starts_with("mp4a") || f.ext == "m4a")
        })
        .max_by(|a, b| a.tbr.total_cmp(&b.tbr));

    let best_webm_audio = formats
        .iter()
        .filter(|f| {
            f.vcodec == "none"
                && f.acodec != "none"
                && !f.protocol.contains("m3u8")
                && (f.acodec.starts_with("opus")
                    || f.acodec.starts_with("vorbis")
                    || f.ext == "webm")
        })
        .max_by(|a, b| a.tbr.total_cmp(&b.tbr));

    let best_any_audio = formats
        .iter()
        .filter(|f| f.vcodec == "none" && f.acodec != "none" && !f.protocol.contains("m3u8"))
        .max_by(|a, b| a.tbr.total_cmp(&b.tbr));

    let target_rungs: &[(u32, &str, &str)] = &[
        (240, "240p", "240p (Ultra-Slow Saver)"),
        (360, "360p", "360p (Data Saver)"),
        (480, "480p", "480p (Standard)"),
        (720, "720p", "720p (HD)"),
        (1080, "1080p", "1080p (Full HD)"),
    ];

    let mut qualities = Vec::new();
    for &(target_h, id_str, label_str) in target_rungs {
        // 1. Check for a progressive muxed MP4 matching this rung (works even without FFmpeg!)
        let prog = formats
            .iter()
            .filter(|f| {
                f.vcodec != "none"
                    && f.acodec != "none"
                    && f.ext == "mp4"
                    && !f.protocol.contains("m3u8")
                    && f.height > 0
                    && f.height.abs_diff(target_h) <= 40
            })
            .max_by(|a, b| a.tbr.total_cmp(&b.tbr));

        if let Some(p) = prog {
            qualities.push(ResolvedQualitySource {
                option: YtQualityOption {
                    id: id_str.to_string(),
                    height: p.height,
                    label: label_str.to_string(),
                    mode: "progressive".to_string(),
                    approx_kbps: p.tbr.round() as u32,
                },
                video_url: p.url.clone(),
                audio_url: None,
                headers: p.headers.clone(),
            });
            continue;
        }

        // 2. Adaptive DASH requires FFmpeg to copy-mux video + audio on the fly
        if !has_ffmpeg {
            continue;
        }

        // Prefer H.264 (avc1) for universal browser playback & zero-CPU copy-mux
        let avc_video = formats
            .iter()
            .filter(|f| {
                f.vcodec != "none"
                    && f.acodec == "none"
                    && !f.protocol.contains("m3u8")
                    && f.vcodec.starts_with("avc1")
                    && f.height > 0
                    && f.height.abs_diff(target_h) <= 40
            })
            .max_by(|a, b| a.tbr.total_cmp(&b.tbr));

        if let Some(v) = avc_video {
            if let Some(a) = best_aac_audio {
                qualities.push(ResolvedQualitySource {
                    option: YtQualityOption {
                        id: id_str.to_string(),
                        height: v.height,
                        label: label_str.to_string(),
                        mode: "dash_mp4".to_string(),
                        approx_kbps: (v.tbr + a.tbr).round() as u32,
                    },
                    video_url: v.url.clone(),
                    audio_url: Some(a.url.clone()),
                    headers: v.headers.clone(),
                });
                continue;
            } else if let Some(a) = best_any_audio {
                qualities.push(ResolvedQualitySource {
                    option: YtQualityOption {
                        id: id_str.to_string(),
                        height: v.height,
                        label: label_str.to_string(),
                        mode: "dash_aac".to_string(),
                        approx_kbps: (v.tbr + a.tbr).round() as u32,
                    },
                    video_url: v.url.clone(),
                    audio_url: Some(a.url.clone()),
                    headers: v.headers.clone(),
                });
                continue;
            }
        }

        // 3. Fallback: VP9 + Opus muxed into WebM (zero transcode)
        let vp9_video = formats
            .iter()
            .filter(|f| {
                f.vcodec != "none"
                    && f.acodec == "none"
                    && !f.protocol.contains("m3u8")
                    && (f.vcodec.starts_with("vp9") || f.vcodec.starts_with("vp09"))
                    && f.height > 0
                    && f.height.abs_diff(target_h) <= 40
            })
            .max_by(|a, b| a.tbr.total_cmp(&b.tbr));

        if let (Some(v), Some(a)) = (vp9_video, best_webm_audio) {
            qualities.push(ResolvedQualitySource {
                option: YtQualityOption {
                    id: id_str.to_string(),
                    height: v.height,
                    label: label_str.to_string(),
                    mode: "dash_webm".to_string(),
                    approx_kbps: (v.tbr + a.tbr).round() as u32,
                },
                video_url: v.url.clone(),
                audio_url: Some(a.url.clone()),
                headers: v.headers.clone(),
            });
        }
    }

    // Last-resort progressive fallback if none of the standard heights matched
    if qualities.is_empty() {
        if let Some(p) = formats
            .iter()
            .filter(|f| f.vcodec != "none" && f.acodec != "none" && !f.protocol.contains("m3u8"))
            .max_by_key(|f| f.height)
        {
            let h = if p.height > 0 { p.height } else { 360 };
            qualities.push(ResolvedQualitySource {
                option: YtQualityOption {
                    id: format!("{h}p"),
                    height: h,
                    label: format!("{h}p"),
                    mode: "progressive".to_string(),
                    approx_kbps: p.tbr.round() as u32,
                },
                video_url: p.url.clone(),
                audio_url: None,
                headers: p.headers.clone(),
            });
        }
    }

    if qualities.is_empty() {
        return None;
    }

    Some(CachedYtVideo {
        video_id: video_id.to_string(),
        title,
        duration_sec,
        is_live,
        qualities,
        fetched_at: Instant::now(),
    })
}

async fn run_yt_dlp_json(bin: &PathBuf, video_url: &str, client_arg: Option<&str>) -> Option<Value> {
    let mut cmd = Command::new(bin);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .arg("--no-playlist")
        .arg("--no-warnings")
        .arg("--socket-timeout")
        .arg("12")
        .arg("-J");

    if let Some(clients) = client_arg {
        cmd.arg("--extractor-args")
            .arg(format!("youtube:player_client={clients}"));
    } else if let Some(rt) = find_in_path("node")
        .map(|_| "node")
        .or_else(|| find_in_path("deno").map(|_| "deno"))
        .or_else(|| find_in_path("bun").map(|_| "bun"))
    {
        cmd.arg("--js-runtimes").arg(rt);
    }
    cmd.arg(video_url);

    let out = tokio::time::timeout(Duration::from_secs(20), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        if !err.trim().is_empty() {
            eprintln!("[kinosync yt-dlp] {}", err.lines().next().unwrap_or(""));
        }
        return None;
    }
    serde_json::from_slice::<Value>(&out.stdout).ok()
}

pub async fn resolve_youtube_video(video_id: &str, force_refresh: bool) -> Result<CachedYtVideo, String> {
    if !is_valid_yt_id(video_id) {
        return Err("Invalid YouTube video ID.".to_string());
    }

    if !force_refresh {
        let cache = video_cache().read().await;
        if let Some(entry) = cache.get(video_id) {
            if entry.fetched_at.elapsed() < Duration::from_secs(25 * 60) {
                return Ok(entry.clone());
            }
        }
    }

    // Single-flight coalescing: if another viewer is already resolving this video_id, wait for them!
    let waiter = {
        let mut inflight = inflight_map().lock().await;
        if let Some(existing) = inflight.get(video_id) {
            Some(Arc::clone(existing))
        } else {
            inflight.insert(video_id.to_string(), Arc::new(Notify::new()));
            None
        }
    };

    if let Some(notify) = waiter {
        let _ = tokio::time::timeout(Duration::from_secs(22), notify.notified()).await;
        let cache = video_cache().read().await;
        if let Some(entry) = cache.get(video_id) {
            return Ok(entry.clone());
        }
    }

    let result = resolve_youtube_video_inner(video_id).await;

    // Wake any coalesced waiters
    if let Some(notify) = inflight_map().lock().await.remove(video_id) {
        notify.notify_waiters();
    }

    result
}

async fn resolve_youtube_video_inner(video_id: &str) -> Result<CachedYtVideo, String> {
    let bin = ensure_yt_dlp_binary().await?;
    let video_url = format!("https://www.youtube.com/watch?v={video_id}");
    let has_ffmpeg = ffmpeg_is_available();

    // Fast primary extraction via android_vr/tv/web player clients (no slow GitHub EJS download!)
    let mut parsed_opt = run_yt_dlp_json(&bin, &video_url, Some("android_vr,tv,web"))
        .await
        .and_then(|v| parse_yt_dlp_json(video_id, &v, has_ffmpeg));

    if parsed_opt.is_none() {
        parsed_opt = run_yt_dlp_json(&bin, &video_url, None)
            .await
            .and_then(|v| parse_yt_dlp_json(video_id, &v, has_ffmpeg));
    }

    let entry = parsed_opt.ok_or_else(|| {
        "Could not load stream qualities for this YouTube video. Try Auto mode or another video."
            .to_string()
    })?;

    {
        let mut cache = video_cache().write().await;
        if cache.len() > 64 {
            cache.retain(|_, v| v.fetched_at.elapsed() < Duration::from_secs(15 * 60));
        }
        cache.insert(video_id.to_string(), entry.clone());
    }
    Ok(entry)
}

/// Fallback YouTube search via `yt-dlp --flat-playlist --dump-single-json ytsearch12:<query>`
pub async fn search_youtube_yt_dlp(query: &str) -> Vec<Value> {
    let Ok(bin) = ensure_yt_dlp_binary().await else {
        return Vec::new();
    };
    let search_arg = format!("ytsearch12:{query}");
    let mut cmd = Command::new(bin);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .args(["--flat-playlist", "--dump-single-json", "--no-warnings", "--socket-timeout", "10"])
        .arg(&search_arg);

    let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(14), cmd.output()).await else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let Ok(val) = serde_json::from_slice::<Value>(&out.stdout) else {
        return Vec::new();
    };

    let mut results = Vec::new();
    if let Some(entries) = val.get("entries").and_then(|v| v.as_array()) {
        for item in entries.iter().take(16) {
            let Some(vid) = item.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let title = item
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if title.is_empty() {
                continue;
            }
            let channel = item
                .get("channel")
                .or_else(|| item.get("uploader"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let dur_str = item
                .get("duration_string")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| {
                    item.get("duration").and_then(|v| v.as_f64()).map(|secs| {
                        let s = secs.max(0.0) as u64;
                        if s >= 3600 {
                            format!("{}:{:02}:{:02}", s / 3600, (s % 3600) / 60, s % 60)
                        } else {
                            format!("{}:{:02}", s / 60, s % 60)
                        }
                    })
                })
                .unwrap_or_default();
            let views = item
                .get("view_count")
                .and_then(|v| v.as_u64())
                .map(format_compact_views)
                .unwrap_or_default();

            results.push(json!({
                "video_id": vid,
                "title": title,
                "channel": channel,
                "duration": dur_str,
                "views": views,
                "thumbnail": format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"),
                "url": format!("https://www.youtube.com/watch?v={vid}")
            }));
        }
    }
    results
}

fn format_compact_views(v: u64) -> String {
    if v >= 1_000_000_000 {
        format!("{:.1}B views", v as f64 / 1_000_000_000.0)
    } else if v >= 1_000_000 {
        format!("{:.1}M views", v as f64 / 1_000_000.0)
    } else if v >= 1_000 {
        format!("{:.1}K views", v as f64 / 1_000.0)
    } else {
        format!("{v} views")
    }
}

fn build_ffmpeg_headers_arg(headers: &HashMap<String, String>) -> String {
    let mut s = String::new();
    for (k, v) in headers {
        if matches!(
            k.to_lowercase().as_str(),
            "user-agent" | "referer" | "origin" | "accept-language"
        ) {
            s.push_str(k);
            s.push_str(": ");
            s.push_str(v);
            s.push_str("\r\n");
        }
    }
    s
}

/// Streams a YouTube video at the requested resolution (`240p..1080p`):
/// - Progressive MP4: HTTP Range proxy with persistent client, matched headers, and real 403/410 retry.
/// - Adaptive DASH: Zero-transcode FFmpeg copy-mux (`avc1+mp4a` -> fMP4, Opus -> AAC, or VP9+Opus -> WebM)
///   with pre-input `-ss` + `-reconnect` flags on BOTH inputs and `OwnedSemaphorePermit` leak-free cleanup.
pub async fn proxy_youtube_stream(
    video_id: &str,
    quality: Option<&str>,
    start_sec: f64,
    req_headers: &HeaderMap,
) -> Response {
    let video = match resolve_youtube_video(video_id, false).await {
        Ok(v) => v,
        Err(e) => return (StatusCode::BAD_GATEWAY, e).into_response(),
    };

    let Some(chosen) = video.pick_quality(quality).cloned() else {
        return (
            StatusCode::BAD_GATEWAY,
            "No playable stream quality found for this video.",
        )
            .into_response();
    };

    if chosen.audio_url.is_none() {
        return proxy_progressive_with_retry(video_id, quality, chosen, req_headers).await;
    }

    let audio_url = chosen.audio_url.clone().unwrap_or_default();
    let effective_start = if video.is_live { 0.0 } else { start_sec.max(0.0) };
    stream_youtube_dash_mux(video_id.to_string(), chosen, audio_url, effective_start).await
}

async fn proxy_progressive_with_retry(
    video_id: &str,
    quality: Option<&str>,
    mut source: ResolvedQualitySource,
    req_headers: &HeaderMap,
) -> Response {
    let range_hdr = req_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    for attempt in 0..2 {
        let mut req = shared_http_client().get(&source.video_url);
        for (k, v) in &source.headers {
            if matches!(k.to_lowercase().as_str(), "user-agent" | "referer" | "origin") {
                req = req.header(k.as_str(), v.as_str());
            }
        }
        if let Some(ref rng) = range_hdr {
            req = req.header(header::RANGE, rng.as_str());
        }

        let upstream = match req.send().await {
            Ok(r) => r,
            Err(_) => {
                if attempt == 0 {
                    if let Ok(fresh) = resolve_youtube_video(video_id, true).await {
                        if let Some(next_src) = fresh.pick_quality(quality).cloned() {
                            source = next_src;
                            continue;
                        }
                    }
                }
                return (StatusCode::BAD_GATEWAY, "YouTube video stream temporarily unavailable.").into_response();
            }
        };

        if (upstream.status() == reqwest::StatusCode::FORBIDDEN
            || upstream.status() == reqwest::StatusCode::GONE)
            && attempt == 0
        {
            if let Ok(fresh) = resolve_youtube_video(video_id, true).await {
                if let Some(next_src) = fresh.pick_quality(quality).cloned() {
                    source = next_src;
                    continue;
                }
            }
            return (StatusCode::BAD_GATEWAY, "Video stream link expired — please retry.").into_response();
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
            .header(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));

        if let Some(cl) = content_length {
            builder = builder.header(header::CONTENT_LENGTH, cl);
        }
        if let Some(cr) = content_range {
            builder = builder.header(header::CONTENT_RANGE, cr);
        }

        return builder
            .body(Body::from_stream(stream))
            .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Stream error").into_response());
    }

    (StatusCode::BAD_GATEWAY, "Could not load YouTube stream.").into_response()
}

async fn stream_youtube_dash_mux(
    video_id: String,
    source: ResolvedQualitySource,
    audio_url: String,
    start_sec: f64,
) -> Response {
    let Ok(permit) = Arc::clone(yt_mux_semaphore()).try_acquire_owned() else {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "Too many active YouTube quality streams — try Auto mode or pause one.",
        )
            .into_response();
    };

    let hdrs_arg = build_ffmpeg_headers_arg(&source.headers);
    let mut cmd = Command::new("ffmpeg");
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .args(["-hide_banner", "-loglevel", "error"]);

    // Input 0: Video stream (with reconnect + pre-input -ss for instant Range seek!)
    cmd.args(["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5"]);
    if !hdrs_arg.is_empty() {
        cmd.args(["-headers", &hdrs_arg]);
    }
    if start_sec > 0.5 {
        cmd.args(["-ss", &format!("{start_sec:.2}")]);
    }
    cmd.args(["-i", &source.video_url]);

    // Input 1: Audio stream (with matching reconnect + pre-input -ss so A/V stays locked!)
    cmd.args(["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5"]);
    if !hdrs_arg.is_empty() {
        cmd.args(["-headers", &hdrs_arg]);
    }
    if start_sec > 0.5 {
        cmd.args(["-ss", &format!("{start_sec:.2}")]);
    }
    cmd.args(["-i", &audio_url]);

    cmd.args(["-map", "0:v:0", "-map", "1:a:0", "-avoid_negative_ts", "make_zero"]);

    let content_type = match source.option.mode.as_str() {
        "dash_webm" => {
            cmd.args(["-c:v", "copy", "-c:a", "copy", "-f", "webm", "pipe:1"]);
            "video/webm"
        }
        "dash_aac" => {
            cmd.args([
                "-c:v",
                "copy",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-movflags",
                "frag_keyframe+empty_moov+default_base_moof",
                "-f",
                "mp4",
                "pipe:1",
            ]);
            "video/mp4"
        }
        _ => {
            cmd.args([
                "-c:v",
                "copy",
                "-c:a",
                "copy",
                "-movflags",
                "frag_keyframe+empty_moov+default_base_moof",
                "-f",
                "mp4",
                "pipe:1",
            ]);
            "video/mp4"
        }
    };

    let Ok(mut child) = cmd.spawn() else {
        drop(permit);
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "FFmpeg is needed for custom YouTube resolutions — switch to Auto mode.",
        )
            .into_response();
    };

    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill().await;
        drop(permit);
        return (StatusCode::INTERNAL_SERVER_ERROR, "Mux stream unavailable").into_response();
    };

    // Move `child` AND `permit` into stream unfold so client disconnect immediately kills FFmpeg & frees permit!
    // If FFmpeg exits with 0 bytes sent (e.g., expired cached YouTube stream URL), evict `video_id` from cache immediately.
    let stream = futures_util::stream::unfold(
        (stdout, child, permit, video_id, false),
        |(mut out, mut proc_guard, p, vid, mut sent_any): (
            _,
            tokio::process::Child,
            OwnedSemaphorePermit,
            String,
            bool,
        )| async move {
            let mut buf = vec![0u8; STREAM_BUF_SIZE];
            match out.read(&mut buf).await {
                Ok(0) => {
                    let _ = proc_guard.kill().await;
                    if !sent_any {
                        video_cache().write().await.remove(&vid);
                    }
                    drop(p);
                    None
                }
                Ok(n) => {
                    sent_any = true;
                    buf.truncate(n);
                    Some((
                        Ok::<bytes::Bytes, std::io::Error>(bytes::Bytes::from(buf)),
                        (out, proc_guard, p, vid, sent_any),
                    ))
                }
                Err(_) => {
                    let _ = proc_guard.kill().await;
                    if !sent_any {
                        video_cache().write().await.remove(&vid);
                    }
                    drop(p);
                    None
                }
            }
        },
    );

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Stream error").into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_progressive_and_dash_qualities_and_filters_when_no_ffmpeg() {
        let sample = json!({
            "title": "Sample Video",
            "duration": 185.0,
            "is_live": false,
            "formats": [
                { "url": "https://cdn.example/360.mp4", "ext": "mp4", "vcodec": "avc1.42001E", "acodec": "mp4a.40.2", "height": 360, "tbr": 550.0, "protocol": "https" },
                { "url": "https://cdn.example/720.mp4", "ext": "mp4", "vcodec": "avc1.4d401f", "acodec": "none", "height": 720, "tbr": 1800.0, "protocol": "https" },
                { "url": "https://cdn.example/240.mp4", "ext": "mp4", "vcodec": "avc1.4d4015", "acodec": "none", "height": 240, "tbr": 220.0, "protocol": "https" },
                { "url": "https://cdn.example/audio.m4a", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "height": 0, "tbr": 128.0, "protocol": "https" }
            ]
        });

        let with_ff = parse_yt_dlp_json("abc12345678", &sample, true).unwrap();
        assert_eq!(with_ff.qualities.len(), 3);
        assert_eq!(with_ff.pick_quality(Some("240p")).unwrap().option.mode, "dash_mp4");
        assert_eq!(with_ff.pick_quality(Some("360p")).unwrap().option.mode, "progressive");
        assert_eq!(with_ff.pick_quality(Some("720p")).unwrap().option.mode, "dash_mp4");

        let without_ff = parse_yt_dlp_json("abc12345678", &sample, false).unwrap();
        assert_eq!(without_ff.qualities.len(), 1);
        assert_eq!(without_ff.qualities[0].option.id, "360p");
    }
}

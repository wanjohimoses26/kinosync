use crate::config::{movies_inbox_dir, uploads_dir};
use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};
use tokio::fs::{File, OpenOptions};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};
use tokio::process::Command;
use tokio::sync::{Mutex as AsyncMutex, OwnedSemaphorePermit, Semaphore};
use uuid::Uuid;

const STREAM_CHUNK_SIZE: usize = 256 * 1024; // 256 KB adaptive read-ahead
const MAX_HOST_FILES_LRU: usize = 32;
const MAX_CONCURRENT_TRANSCODES: usize = 2;

fn transcode_semaphore() -> &'static Arc<Semaphore> {
    static SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| Arc::new(Semaphore::new(MAX_CONCURRENT_TRANSCODES)))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubtitleTrackInfo {
    pub index: usize,
    pub language: String,
    pub title: String,
    pub codec: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostMediaEntry {
    pub token: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub file_hash: String,
    pub duration_sec: f64,
    pub audio_codec: String,
    pub video_codec: String,
    pub needs_audio_remux: bool,
    pub needs_video_transcode: bool,
    pub subtitle_tracks: Vec<SubtitleTrackInfo>,
    pub mime_type: String,
    #[serde(skip_serializing)]
    pub disk_path: PathBuf,
}

#[derive(Debug, Clone)]
struct LruHostEntry {
    entry: HostMediaEntry,
    last_used: Instant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomDropFile {
    pub id: String,
    pub room_slug: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub mime_type: String,
    pub uploaded_by: String,
    pub created_at: i64,
    #[serde(skip_serializing)]
    pub disk_path: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MovieTransferSession {
    pub transfer_id: String,
    pub room_slug: String,
    pub file_name: String,
    pub total_bytes: u64,
    pub received_bytes: u64,
    pub sender_name: String,
    pub completed: bool,
    pub media_token: Option<String>,
    #[serde(skip_serializing)]
    pub part_path: PathBuf,
    #[serde(skip_serializing)]
    pub final_path: PathBuf,
}

#[derive(Clone, Default)]
pub struct MediaRegistry {
    host_files: Arc<RwLock<HashMap<String, LruHostEntry>>>,
    room_drops: Arc<RwLock<HashMap<String, RoomDropFile>>>,
    movie_transfers: Arc<RwLock<HashMap<String, MovieTransferSession>>>,
    transfer_locks: Arc<RwLock<HashMap<String, Arc<AsyncMutex<()>>>>>,
}

impl MediaRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn register_host_file(&self, path: PathBuf) -> Result<HostMediaEntry, String> {
        let meta = tokio::fs::metadata(&path)
            .await
            .map_err(|e| format!("Cannot read selected file: {e}"))?;
        if !meta.is_file() {
            return Err("Selected path is not a regular file".to_string());
        }
        let size_bytes = meta.len();
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("movie.mp4")
            .to_string();

        let file_hash = compute_partial_sha256(&path, size_bytes).await?;
        let probe = probe_media_with_ffprobe(&path).await;
        let mime_type = mime_guess::from_path(&path)
            .first_or_octet_stream()
            .essence_str()
            .to_string();

        let token = Uuid::new_v4().simple().to_string();
        let entry = HostMediaEntry {
            token: token.clone(),
            file_name,
            size_bytes,
            file_hash,
            duration_sec: probe.duration_sec,
            audio_codec: probe.audio_codec,
            video_codec: probe.video_codec,
            needs_audio_remux: probe.needs_audio_remux,
            needs_video_transcode: probe.needs_video_transcode,
            subtitle_tracks: probe.subtitle_tracks,
            mime_type,
            disk_path: path,
        };

        self.insert_host_entry_lru(token, entry.clone());
        Ok(entry)
    }

    fn insert_host_entry_lru(&self, token: String, entry: HostMediaEntry) {
        let mut map = self.host_files.write().unwrap_or_else(|e| e.into_inner());
        while map.len() >= MAX_HOST_FILES_LRU {
            let oldest_key = map
                .iter()
                .min_by_key(|(_, v)| v.last_used)
                .map(|(k, _)| k.clone());
            if let Some(k) = oldest_key {
                map.remove(&k);
            } else {
                break;
            }
        }
        map.insert(
            token,
            LruHostEntry {
                entry,
                last_used: Instant::now(),
            },
        );
    }

    pub fn get_host_file(&self, token: &str) -> Option<HostMediaEntry> {
        let mut map = self.host_files.write().unwrap_or_else(|e| e.into_inner());
        if let Some(slot) = map.get_mut(token) {
            slot.last_used = Instant::now();
            return Some(slot.entry.clone());
        }
        None
    }

    pub fn register_room_drop(&self, drop_file: RoomDropFile) {
        let mut map = self.room_drops.write().unwrap_or_else(|e| e.into_inner());
        map.insert(drop_file.id.clone(), drop_file);
    }

    pub fn list_room_drops(&self, room_slug: &str) -> Vec<RoomDropFile> {
        let map = self.room_drops.read().unwrap_or_else(|e| e.into_inner());
        let mut items: Vec<_> = map
            .values()
            .filter(|f| f.room_slug == room_slug)
            .cloned()
            .collect();
        items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        items
    }

    pub fn get_room_drop(&self, id: &str) -> Option<RoomDropFile> {
        self.room_drops
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
    }

    pub fn cleanup_room_drops(&self, room_slug: &str) {
        let mut map = self.room_drops.write().unwrap_or_else(|e| e.into_inner());
        let to_remove: Vec<(String, PathBuf)> = map
            .iter()
            .filter(|(_, v)| v.room_slug == room_slug)
            .map(|(k, v)| (k.clone(), v.disk_path.clone()))
            .collect();
        for (k, p) in to_remove {
            map.remove(&k);
            let _ = std::fs::remove_file(p);
        }
    }

    pub fn room_drop_path(&self, room_slug: &str, id: &str, safe_ext: &str) -> PathBuf {
        let dir = uploads_dir().join(room_slug);
        let _ = std::fs::create_dir_all(&dir);
        if safe_ext.is_empty() {
            dir.join(id)
        } else {
            dir.join(format!("{id}.{safe_ext}"))
        }
    }

    fn get_transfer_lock(&self, id: &str) -> Arc<AsyncMutex<()>> {
        let mut locks = self.transfer_locks.write().unwrap_or_else(|e| e.into_inner());
        Arc::clone(
            locks
                .entry(id.to_string())
                .or_insert_with(|| Arc::new(AsyncMutex::new(()))),
        )
    }

    pub fn init_or_resume_movie_transfer(
        &self,
        room_slug: &str,
        file_name: &str,
        total_bytes: u64,
        sender_name: &str,
    ) -> Result<MovieTransferSession, String> {
        const MAX_MOVIE_BYTES: u64 = 30 * 1024 * 1024 * 1024; // 30 GB cap
        if total_bytes == 0 || total_bytes > MAX_MOVIE_BYTES {
            return Err("Movie transfer size must be between 1 B and 30 GB.".to_string());
        }
        let clean: String = file_name
            .chars()
            .filter(|c| !matches!(c, '/' | '\\' | '\0' | ':'))
            .take(140)
            .collect();
        let safe_name = if clean.trim().is_empty() {
            "movie.mp4".to_string()
        } else {
            clean
        };

        let mut h = Sha256::new();
        h.update(room_slug.as_bytes());
        h.update(b":");
        h.update(safe_name.as_bytes());
        h.update(b":");
        h.update(total_bytes.to_string().as_bytes());
        let transfer_id = hex::encode(&h.finalize()[..12]);

        let dir = movies_inbox_dir();
        let _ = std::fs::create_dir_all(&dir);
        let part_path = dir.join(format!("{transfer_id}.part"));
        let final_path = dir.join(format!("{transfer_id}_{safe_name}"));

        let received_bytes = std::fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
        let sess = MovieTransferSession {
            transfer_id: transfer_id.clone(),
            room_slug: room_slug.to_string(),
            file_name: safe_name,
            total_bytes,
            received_bytes: received_bytes.min(total_bytes),
            sender_name: sender_name.to_string(),
            completed: false,
            media_token: None,
            part_path,
            final_path,
        };

        self.movie_transfers
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .insert(transfer_id, sess.clone());
        Ok(sess)
    }

    pub fn get_movie_transfer(&self, id: &str) -> Option<MovieTransferSession> {
        self.movie_transfers
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
    }

    pub fn list_movie_transfers(&self, room_slug: &str) -> Vec<MovieTransferSession> {
        self.movie_transfers
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .filter(|t| t.room_slug == room_slug)
            .cloned()
            .collect()
    }

    /// Appends a movie chunk strictly contiguously (per-transfer mutex, rejects out-of-order
    /// gaps that would otherwise create silent zero-filled sparse holes!).
    pub async fn append_movie_chunk(
        &self,
        id: &str,
        offset: u64,
        data: &[u8],
    ) -> Result<MovieTransferSession, String> {
        let lock = self.get_transfer_lock(id);
        let _guard = lock.lock().await;

        let sess = self
            .get_movie_transfer(id)
            .ok_or_else(|| "Transfer session not found".to_string())?;
        if offset > sess.received_bytes {
            return Err(format!(
                "Out-of-order chunk rejected (expected offset <= {}, got {offset})",
                sess.received_bytes
            ));
        }
        if offset + data.len() as u64 > sess.total_bytes {
            return Err("Chunk exceeds declared file size".to_string());
        }

        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .open(&sess.part_path)
            .await
            .map_err(|e| format!("Cannot open transfer part file: {e}"))?;
        file.seek(SeekFrom::Start(offset))
            .await
            .map_err(|e| e.to_string())?;
        file.write_all(data).await.map_err(|e| e.to_string())?;
        file.flush().await.map_err(|e| e.to_string())?;

        let new_received = (offset + data.len() as u64)
            .max(sess.received_bytes)
            .min(sess.total_bytes);
        let mut map = self
            .movie_transfers
            .write()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = map.get_mut(id) {
            entry.received_bytes = new_received;
            return Ok(entry.clone());
        }
        Err("Transfer state lost".to_string())
    }

    pub async fn complete_movie_transfer(
        &self,
        id: &str,
        expected_hash: Option<&str>,
    ) -> Result<(MovieTransferSession, HostMediaEntry), String> {
        let lock = self.get_transfer_lock(id);
        let _guard = lock.lock().await;

        let sess = self
            .get_movie_transfer(id)
            .ok_or_else(|| "Transfer session not found".to_string())?;
        let meta = tokio::fs::metadata(&sess.part_path)
            .await
            .map_err(|e| format!("Part file missing: {e}"))?;
        if meta.len() != sess.total_bytes || sess.received_bytes != sess.total_bytes {
            return Err(format!(
                "Transfer incomplete ({} of {} bytes received)",
                meta.len(),
                sess.total_bytes
            ));
        }

        if let Some(exp) = expected_hash.map(str::trim).filter(|s| !s.is_empty()) {
            let actual = compute_partial_sha256(&sess.part_path, sess.total_bytes).await?;
            if !actual.eq_ignore_ascii_case(exp) {
                let _ = tokio::fs::remove_file(&sess.part_path).await;
                return Err(
                    "File integrity check failed — the partial file was cleared so you can retry cleanly."
                        .to_string(),
                );
            }
        }

        tokio::fs::rename(&sess.part_path, &sess.final_path)
            .await
            .map_err(|e| format!("Finalize rename failed: {e}"))?;

        let host_entry = self.register_host_file(sess.final_path.clone()).await?;
        let updated = {
            let mut map = self
                .movie_transfers
                .write()
                .unwrap_or_else(|e| e.into_inner());
            let entry = map
                .get_mut(id)
                .ok_or_else(|| "Transfer state lost".to_string())?;
            entry.completed = true;
            entry.received_bytes = entry.total_bytes;
            entry.media_token = Some(host_entry.token.clone());
            entry.clone()
        };
        Ok((updated, host_entry))
    }
}

/// Computes the exact same 192KB slice SHA-256 fingerprint as the browser client:
/// SHA256(size_bytes_utf8 || ":" || first 64KB || middle 64KB || last 64KB)
pub async fn compute_partial_sha256(path: &Path, size_bytes: u64) -> Result<String, String> {
    let mut file = File::open(path)
        .await
        .map_err(|e| format!("Failed opening file for hash: {e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(size_bytes.to_string().as_bytes());
    hasher.update(b":");

    let chunk: u64 = 64 * 1024;
    let offsets: Vec<u64> = if size_bytes <= chunk * 3 {
        vec![0]
    } else {
        vec![0, (size_bytes / 2).saturating_sub(chunk / 2), size_bytes - chunk]
    };

    let mut buf = vec![0u8; chunk as usize];
    if offsets.len() == 1 {
        loop {
            let n = file.read(&mut buf).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
    } else {
        for off in offsets {
            file.seek(SeekFrom::Start(off))
                .await
                .map_err(|e| e.to_string())?;
            let mut remaining = chunk as usize;
            while remaining > 0 {
                let n = file
                    .read(&mut buf[..remaining])
                    .await
                    .map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                hasher.update(&buf[..n]);
                remaining -= n;
            }
        }
    }

    Ok(hex::encode(hasher.finalize()))
}

struct MediaProbeResult {
    duration_sec: f64,
    audio_codec: String,
    video_codec: String,
    needs_audio_remux: bool,
    needs_video_transcode: bool,
    subtitle_tracks: Vec<SubtitleTrackInfo>,
}

async fn probe_media_with_ffprobe(path: &Path) -> MediaProbeResult {
    let default = MediaProbeResult {
        duration_sec: 0.0,
        audio_codec: "unknown".to_string(),
        video_codec: "unknown".to_string(),
        needs_audio_remux: false,
        needs_video_transcode: false,
        subtitle_tracks: Vec::new(),
    };

    let output = tokio::time::timeout(
        Duration::from_secs(12),
        Command::new("ffprobe")
            .args([
                "-v",
                "quiet",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
            ])
            .arg(path)
            .output(),
    )
    .await;

    let Ok(Ok(out)) = output else {
        return default;
    };
    if !out.status.success() {
        return default;
    }

    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return default;
    };

    let duration_sec = val
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);

    let mut audio_codec = "unknown".to_string();
    let mut video_codec = "unknown".to_string();
    let mut needs_audio_remux = false;
    let mut needs_video_transcode = false;
    let mut subtitle_tracks = Vec::new();
    let mut sub_idx = 0usize;

    if let Some(streams) = val.get("streams").and_then(|s| s.as_array()) {
        for s in streams {
            let kind = s.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
            let codec = s.get("codec_name").and_then(|v| v.as_str()).unwrap_or("");
            let lower = codec.to_lowercase();

            if kind == "video" && video_codec == "unknown" {
                video_codec = codec.to_string();
                let pix_fmt = s
                    .get("pix_fmt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                if matches!(lower.as_str(), "hevc" | "h265" | "mpeg2video" | "vc1" | "mpeg4")
                    || pix_fmt.contains("10le")
                    || pix_fmt.contains("10be")
                {
                    needs_video_transcode = true;
                }
            } else if kind == "audio" && audio_codec == "unknown" {
                audio_codec = codec.to_string();
                if matches!(
                    lower.as_str(),
                    "ac3" | "eac3" | "dts" | "dca" | "truehd" | "mlp"
                ) || lower.starts_with("dts")
                    || lower.starts_with("wma")
                    || lower.starts_with("pcm_")
                {
                    needs_audio_remux = true;
                }
            } else if kind == "subtitle" {
                if matches!(
                    lower.as_str(),
                    "subrip" | "srt" | "ass" | "ssa" | "webvtt" | "mov_text"
                ) {
                    let tags = s.get("tags");
                    let language = tags
                        .and_then(|t| t.get("language"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("und")
                        .to_string();
                    let title = tags
                        .and_then(|t| t.get("title"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    subtitle_tracks.push(SubtitleTrackInfo {
                        index: sub_idx,
                        language,
                        title,
                        codec: codec.to_string(),
                    });
                }
                sub_idx += 1;
            }
        }
    }

    MediaProbeResult {
        duration_sec,
        audio_codec,
        video_codec,
        needs_audio_remux,
        needs_video_transcode,
        subtitle_tracks,
    }
}

/// Streams a file directly off disk using 256 KB chunks with full HTTP Range (206) support.
pub async fn serve_range_file(
    path: &Path,
    mime_type: &str,
    headers: &HeaderMap,
    download_filename: Option<&str>,
) -> Response {
    let Ok(meta) = tokio::fs::metadata(path).await else {
        return (StatusCode::NOT_FOUND, "Media file unavailable").into_response();
    };
    let total_len = meta.len();
    if total_len == 0 {
        return (StatusCode::OK, Body::empty()).into_response();
    }

    let (start, end, is_partial) = if let Some(range_hdr) = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
    {
        if let Some((s, e)) = parse_byte_range(range_hdr, total_len) {
            (s, e, true)
        } else {
            return (
                StatusCode::RANGE_NOT_SATISFIABLE,
                [(header::CONTENT_RANGE, format!("bytes */{total_len}"))],
                "Invalid range",
            )
                .into_response();
        }
    } else {
        (0, total_len - 1, false)
    };

    let content_len = end - start + 1;
    let Ok(mut file) = File::open(path).await else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Cannot open media file").into_response();
    };
    if file.seek(SeekFrom::Start(start)).await.is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Seek failed").into_response();
    }

    let stream = async_stream_chunks(file, content_len);
    let body = Body::from_stream(stream);

    let mut resp = Response::builder()
        .status(if is_partial {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::CONTENT_TYPE, mime_type)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, content_len.to_string())
        .header(header::CACHE_CONTROL, "private, max-age=3600");

    if let Some(fname) = download_filename {
        let safe = fname.replace('"', "");
        resp = resp.header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{safe}\""),
        );
    }

    if is_partial {
        resp = resp.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{total_len}"),
        );
    }

    resp.body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn async_stream_chunks(
    file: File,
    remaining: u64,
) -> impl futures_util::Stream<Item = Result<bytes::Bytes, std::io::Error>> {
    futures_util::stream::unfold((file, remaining), |(mut f, mut rem)| async move {
        if rem == 0 {
            return None;
        }
        let to_read = (rem as usize).min(STREAM_CHUNK_SIZE);
        let mut buf = vec![0u8; to_read];
        match f.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                rem -= n as u64;
                Some((Ok(bytes::Bytes::from(buf)), (f, rem)))
            }
            Err(e) => Some((Err(e), (f, 0))),
        }
    })
}

fn parse_byte_range(header_val: &str, total_len: u64) -> Option<(u64, u64)> {
    let raw = header_val.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (s_str, e_str) = raw.split_once('-')?;
    if s_str.is_empty() {
        let suffix = e_str.parse::<u64>().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }
    let start = s_str.parse::<u64>().ok()?;
    let end = if e_str.is_empty() {
        total_len - 1
    } else {
        e_str.parse::<u64>().ok()?.min(total_len - 1)
    };
    if start > end || start >= total_len {
        return None;
    }
    Some((start, end))
}

/// Live FFmpeg stream helper with concurrency cap (`Semaphore(2)`):
/// - "native": zero re-encode video copy + AAC audio fix (`-c:v copy -c:a aac`, or H.264 if `needs_video_transcode`)
/// - "high":   Sharp 1080p ~6 Mbps
/// - "smooth": Smooth 720p ~2.8 Mbps
/// - "saver":  Ultra-Slow Saver 480p ~1.1 Mbps (ideal for poor internet)
pub async fn stream_ffmpeg_remux(
    path: &Path,
    start_sec: f64,
    quality: &str,
    force_video_transcode: bool,
) -> Response {
    let Ok(permit) = Arc::clone(transcode_semaphore()).try_acquire_owned() else {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "Host computer is busy encoding another stream — switch to Original quality or download the copy.",
        )
            .into_response();
    };

    let mut cmd = Command::new("ffmpeg");
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    if start_sec > 0.5 {
        cmd.args(["-ss", &format!("{start_sec:.2}")]);
    }

    cmd.arg("-i")
        .arg(path)
        .args(["-map", "0:v:0", "-map", "0:a:0?", "-avoid_negative_ts", "make_zero"]);

    let effective_q = if quality == "native" && force_video_transcode {
        "high"
    } else {
        quality
    };

    let audio_bitrate = match effective_q {
        "saver" | "480p" => {
            cmd.args([
                "-vf",
                "scale=-2:'min(480,ih)'",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "25",
                "-maxrate",
                "1100k",
                "-bufsize",
                "2200k",
                "-pix_fmt",
                "yuv420p",
            ]);
            "96k"
        }
        "smooth" | "720p" => {
            cmd.args([
                "-vf",
                "scale=-2:'min(720,ih)'",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "23",
                "-maxrate",
                "2800k",
                "-bufsize",
                "5600k",
                "-pix_fmt",
                "yuv420p",
            ]);
            "128k"
        }
        "high" | "1080p" => {
            cmd.args([
                "-vf",
                "scale=-2:'min(1080,ih)'",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "21",
                "-maxrate",
                "6000k",
                "-bufsize",
                "12000k",
                "-pix_fmt",
                "yuv420p",
            ]);
            "160k"
        }
        _ => {
            cmd.args(["-c:v", "copy"]);
            "192k"
        }
    };

    cmd.args([
        "-c:a",
        "aac",
        "-ac",
        "2",
        "-b:a",
        audio_bitrate,
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof",
        "-f",
        "mp4",
        "pipe:1",
    ]);

    let Ok(mut child) = cmd.spawn() else {
        drop(permit);
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "FFmpeg is not installed on the host computer for live video conversion.",
        )
            .into_response();
    };

    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill().await;
        drop(permit);
        return (StatusCode::INTERNAL_SERVER_ERROR, "FFmpeg stdout unavailable").into_response();
    };

    // Move `child` AND `permit` into stream unfold so disconnect immediately kills FFmpeg & frees permit!
    let stream = futures_util::stream::unfold(
        (stdout, child, permit),
        |(mut out, mut proc_guard, p): (_, tokio::process::Child, OwnedSemaphorePermit)| async move {
            let mut buf = vec![0u8; STREAM_CHUNK_SIZE];
            match out.read(&mut buf).await {
                Ok(0) => {
                    let _ = proc_guard.kill().await;
                    drop(p);
                    None
                }
                Ok(n) => {
                    buf.truncate(n);
                    Some((
                        Ok::<bytes::Bytes, std::io::Error>(bytes::Bytes::from(buf)),
                        (out, proc_guard, p),
                    ))
                }
                Err(_) => {
                    let _ = proc_guard.kill().await;
                    drop(p);
                    None
                }
            }
        },
    );

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"))
        .header(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

pub async fn extract_mkv_subtitle_vtt(path: &Path, sub_track_index: usize) -> Result<String, String> {
    let mut cmd = Command::new("ffmpeg");
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .args(["-v", "error", "-i"])
        .arg(path)
        .args([
            "-map",
            &format!("0:s:{sub_track_index}"),
            "-f",
            "webvtt",
            "pipe:1",
        ]);

    let out = tokio::time::timeout(Duration::from_secs(25), cmd.output())
        .await
        .map_err(|_| {
            "Extracting embedded subtitles took too long on this large file — load an external .srt/.vtt file instead."
                .to_string()
        })?
        .map_err(|e| format!("Subtitle extraction failed: {e}"))?;

    if !out.status.success() {
        return Err("Could not extract subtitle track from movie file.".to_string());
    }
    String::from_utf8(out.stdout).map_err(|_| "Subtitle track was not valid UTF-8".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_range_parsing_handles_standard_and_suffix() {
        assert_eq!(parse_byte_range("bytes=0-1023", 10000), Some((0, 1023)));
        assert_eq!(parse_byte_range("bytes=500-", 10000), Some((500, 9999)));
        assert_eq!(parse_byte_range("bytes=-500", 10000), Some((9500, 9999)));
        assert_eq!(parse_byte_range("bytes=20000-30000", 10000), None);
    }

    #[test]
    fn lru_eviction_keeps_recent_tokens_alive() {
        let reg = MediaRegistry::new();
        for i in 0..(MAX_HOST_FILES_LRU + 5) {
            let tok = format!("tok-{i}");
            let entry = HostMediaEntry {
                token: tok.clone(),
                file_name: format!("movie_{i}.mp4"),
                size_bytes: 1000,
                file_hash: format!("h{i}"),
                duration_sec: 100.0,
                audio_codec: "aac".into(),
                video_codec: "h264".into(),
                needs_audio_remux: false,
                needs_video_transcode: false,
                subtitle_tracks: vec![],
                mime_type: "video/mp4".into(),
                disk_path: PathBuf::from("/tmp/nope.mp4"),
            };
            reg.insert_host_entry_lru(tok, entry);
        }
        // Most recent token MUST still exist (unlike old `map.clear()`!)
        assert!(reg.get_host_file(&format!("tok-{}", MAX_HOST_FILES_LRU + 4)).is_some());
        // Oldest token was evicted cleanly
        assert!(reg.get_host_file("tok-0").is_none());
    }
}

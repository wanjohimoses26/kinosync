pub mod media_helper;
pub mod media_proxy;
pub mod security;
pub mod sync_engine;
pub mod virtual_browser;
pub mod yt_stream;

use crate::config::{
    current_rss_mb, discover_lan_ip, movies_library_dir, AppConfig, ShareMode, APP_NAME,
    APP_VERSION,
};
use crate::db::ProfileRecord;
use crate::qr;
use crate::rendezvous::RendezvousManager;
use crate::server::media_helper::{
    extract_mkv_subtitle_vtt, serve_range_file, stream_ffmpeg_remux, RoomDropFile,
};
use crate::server::security::{hash_ip, hash_password};
use crate::server::sync_engine::{
    can_trigger_buffer_hold, next_connection_id, normalize_environment, short_rev_hash,
    KnockRequest, LocalFileInfo, Participant, RoomHub, RoomRole,
};
use crate::tunnel::{TunnelStatus, TunnelSupervisor};
use crate::updater;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Multipart, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use base64::Engine as _;
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use rust_embed::RustEmbed;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{mpsc, oneshot, RwLock};
use uuid::Uuid;

#[derive(RustEmbed)]
#[folder = "web/dist"]
struct WebAssets;

#[derive(Clone)]
struct CachedAvatar {
    rev: String,
    mime: String,
    bytes: bytes::Bytes,
}

fn avatar_cache() -> &'static RwLock<HashMap<String, CachedAvatar>> {
    static CACHE: OnceLock<RwLock<HashMap<String, CachedAvatar>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn shared_search_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(10))
            .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36")
            .build()
            .expect("search http client")
    })
}

fn decode_data_url_bytes(data_url: &str) -> Option<(String, Vec<u8>)> {
    let rest = data_url.strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    if meta.ends_with(";base64") {
        let mime = meta.trim_end_matches(";base64");
        if !mime.starts_with("image/") {
            return None;
        }
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(payload.trim())
            .ok()?;
        Some((mime.to_string(), decoded))
    } else if meta.starts_with("image/svg+xml") {
        let decoded = urlencoding::decode(payload).ok()?;
        Some(("image/svg+xml; charset=utf-8".to_string(), decoded.into_owned().into_bytes()))
    } else {
        None
    }
}

async fn cache_avatar_from_data_url(user_id: &str, data_url: &str) -> Option<String> {
    let (mime, raw) = decode_data_url_bytes(data_url)?;
    if raw.len() > 140_000 {
        return None;
    }
    let rev = short_rev_hash(data_url);
    let mut cache = avatar_cache().write().await;
    if cache.len() > 256 {
        cache.clear();
    }
    cache.insert(
        user_id.to_string(),
        CachedAvatar {
            rev: rev.clone(),
            mime,
            bytes: bytes::Bytes::from(raw),
        },
    );
    Some(rev)
}

#[derive(Clone)]
pub struct AppState {
    pub hub: Arc<RoomHub>,
    pub tunnel: Arc<TunnelSupervisor>,
    pub rendezvous: Arc<RendezvousManager>,
    pub config: Arc<RwLock<AppConfig>>,
    pub port: u16,
    pub shutdown: Arc<tokio::sync::Notify>,
}

pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/api/health", get(api_health))
        .route("/api/status", get(api_status))
        .route("/api/rooms", get(api_list_rooms))
        .route("/api/rooms/create", post(api_create_room))
        .route("/api/rooms/{slug}", delete(api_delete_room))
        .route("/api/rooms/{slug}/verify", post(api_verify_room))
        .route("/api/rooms/{slug}/chat", get(api_get_chat))
        .route("/api/rooms/{slug}/queue", get(api_get_queue))
        .route("/api/rooms/{slug}/subtitle.vtt", get(api_get_room_subtitle))
        .route("/api/rooms/{slug}/drops", get(api_list_drops))
        .route(
            "/api/rooms/{slug}/upload",
            post(api_upload_drop).layer(DefaultBodyLimit::max(260 * 1024 * 1024)),
        )
        .route("/api/rooms/{slug}/transfers", get(api_list_transfers))
        .route("/api/rooms/{slug}/transfer/init", post(api_transfer_init))
        .route(
            "/api/rooms/{slug}/transfer/{id}/status",
            get(api_transfer_status),
        )
        .route(
            "/api/rooms/{slug}/transfer/{id}/chunk",
            post(api_transfer_chunk).layer(DefaultBodyLimit::max(18 * 1024 * 1024)),
        )
        .route(
            "/api/rooms/{slug}/transfer/{id}/complete",
            post(api_transfer_complete),
        )
        .route("/api/drops/{id}", get(api_download_drop))
        .route("/api/history", get(api_history))
        .route("/api/history/{id}", delete(api_delete_history))
        .route("/api/resume", get(api_find_resume))
        .route("/api/bookmarks", get(api_list_bookmarks).post(api_add_bookmark))
        .route("/api/bookmarks/{id}", delete(api_delete_bookmark))
        .route("/api/profile", get(api_get_profile).post(api_save_profile))
        .route("/api/profiles", get(api_list_profiles))
        .route("/api/profiles/{user_id}", delete(api_delete_profile))
        .route("/api/avatars/{user_id}", get(api_get_avatar))
        .route("/api/friends", get(api_list_friends).post(api_add_friend))
        .route("/api/friends/{owner}/{friend}", delete(api_remove_friend))
        .route("/api/qr", get(api_qr_svg))
        .route("/api/tunnel/rotate", post(api_tunnel_rotate))
        .route("/api/tunnel/mode", post(api_tunnel_mode))
        .route("/api/rendezvous/status", get(api_rendezvous_status))
        .route("/api/rendezvous/configure", post(api_rendezvous_configure))
        .route("/api/rendezvous/resolve", post(api_rendezvous_resolve))
        .route("/api/media/register", post(api_register_host_media))
        .route("/api/media/proxy", get(api_media_proxy))
        .route("/api/movies-folder", get(api_list_movies_folder))
        .route("/api/movies-folder/open", post(api_open_movies_folder))
        .route("/api/youtube/search", get(api_youtube_search))
        .route("/api/youtube/info", get(api_youtube_info))
        .route("/api/youtube/resolve", get(api_youtube_resolve))
        .route("/api/youtube/stream/{id}", get(api_youtube_stream))
        .route("/api/update/check", get(api_update_check))
        .route("/api/update/apply", post(api_update_apply))
        .route("/api/shutdown", post(api_shutdown))
        .route("/media/{token}/stream", get(media_stream_raw))
        .route("/media/{token}/download", get(media_download_raw))
        .route("/media/{token}/remux.mp4", get(media_stream_remux))
        .route("/media/{token}/sub/{idx}", get(media_extract_sub))
        .route("/ws/{slug}", get(ws_handler))
        .fallback(static_handler)
        .with_state(state)
}

fn client_ip_from_headers(headers: &HeaderMap, addr: SocketAddr) -> String {
    if let Some(cf) = headers.get("cf-connecting-ip").and_then(|v| v.to_str().ok()) {
        if !cf.trim().is_empty() {
            return cf.trim().to_string();
        }
    }
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = xff.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
            return first.to_string();
        }
    }
    if let Some(real) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        if !real.trim().is_empty() {
            return real.trim().to_string();
        }
    }
    addr.ip().to_string()
}

fn is_local_request(headers: &HeaderMap, addr: SocketAddr) -> bool {
    if !addr.ip().is_loopback() {
        return false;
    }
    if headers.get("cf-connecting-ip").is_some()
        || headers.get("x-forwarded-for").is_some()
        || headers.get("x-forwarded-host").is_some()
        || headers.get("x-real-ip").is_some()
    {
        return false;
    }
    if let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) {
        let h = host.to_lowercase();
        let host_only = h.split(':').next().unwrap_or("");
        if host_only != "127.0.0.1" && host_only != "localhost" && host_only != "[::1]" {
            return false;
        }
    }
    true
}

async fn api_health() -> impl IntoResponse {
    Json(json!({
        "ok": true,
        "app": APP_NAME,
        "version": APP_VERSION,
        "rss_mb": (current_rss_mb() * 10.0).round() / 10.0
    }))
}

async fn api_status(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let cfg = state.config.read().await.clone();
    let lan_ip = discover_lan_ip();
    let default_slug = state.hub.default_slug.read().await.clone();
    let tunnel_status = state.tunnel.current_status();
    let tunnel_url = if !cfg.custom_public_url.trim().is_empty() {
        Some(cfg.custom_public_url.trim().trim_end_matches('/').to_string())
    } else {
        state.tunnel.current_url()
    };
    let viewers = state.hub.total_connected_viewers().await;
    let is_host_machine = is_local_request(&headers, addr);

    Json(json!({
        "app": APP_NAME,
        "version": APP_VERSION,
        "port": state.port,
        "share_mode": cfg.share_mode,
        "local_url": format!("http://127.0.0.1:{}", state.port),
        "lan_url": format!("http://{}:{}", lan_ip, state.port),
        "tunnel_status": tunnel_status,
        "tunnel_url": tunnel_url,
        "default_slug": default_slug,
        "viewers": viewers,
        "rss_mb": (current_rss_mb() * 10.0).round() / 10.0,
        "is_host_machine": is_host_machine,
        "movies_folder": movies_library_dir().display().to_string(),
        "vbrowser_available": false,
        "ffmpeg_available": yt_stream::ffmpeg_is_available()
    }))
}

async fn api_list_rooms(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let is_local = is_local_request(&headers, addr);
    let rooms = state.hub.list_lobby_rooms(is_local).await;
    Json(json!({ "rooms": rooms }))
}

#[derive(Deserialize)]
struct CreateRoomReq {
    name: String,
    slug: Option<String>,
    category: Option<String>,
    visibility: Option<String>,
    environment: Option<String>,
    password: Option<String>,
    seat_count: Option<usize>,
    knock_required: Option<bool>,
    persistent: Option<bool>,
}

async fn api_create_room(
    State(state): State<AppState>,
    Json(req): Json<CreateRoomReq>,
) -> impl IntoResponse {
    let summary = state
        .hub
        .create_room(
            req.name,
            req.slug,
            req.category.unwrap_or_else(|| "Movies".to_string()),
            req.visibility.unwrap_or_else(|| "private".to_string()),
            req.environment.unwrap_or_else(|| "cinema".to_string()),
            req.password,
            req.seat_count.unwrap_or(4),
            req.knock_required.unwrap_or(false),
            req.persistent.unwrap_or(true),
        )
        .await;
    Json(json!({ "room": summary }))
}

async fn api_delete_room(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !is_local_request(&headers, addr) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "error": "Only the host can delete rooms." })),
        );
    }
    match state.hub.delete_room(&slug).await {
        Ok(()) => (StatusCode::OK, Json(json!({ "ok": true }))),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": e })),
        ),
    }
}

#[derive(Deserialize)]
struct VerifyReq {
    password: Option<String>,
}

async fn api_verify_room(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<VerifyReq>,
) -> impl IntoResponse {
    let ip_key = hash_ip(&client_ip_from_headers(&headers, addr));
    match state
        .hub
        .verify_room_access(&slug, req.password.as_deref(), &ip_key)
        .await
    {
        Ok(()) => (StatusCode::OK, Json(json!({ "ok": true }))).into_response(),
        Err((code, msg)) => (
            StatusCode::from_u16(code).unwrap_or(StatusCode::UNAUTHORIZED),
            Json(json!({ "ok": false, "error": msg })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct ChatQuery {
    before: Option<i64>,
}

async fn api_get_chat(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    Query(q): Query<ChatQuery>,
) -> impl IntoResponse {
    let room = state.hub.get_or_create_room(&slug).await;
    let room_id = room.read().await.id.clone();
    let messages = state.hub.get_recent_chat(&room_id, q.before);
    Json(json!({ "messages": messages }))
}

async fn api_get_queue(State(state): State<AppState>, Path(slug): Path<String>) -> impl IntoResponse {
    let room = state.hub.get_or_create_room(&slug).await;
    let room_id = room.read().await.id.clone();
    let queue = state.hub.get_queue(&room_id);
    Json(json!({ "queue": queue }))
}

async fn api_get_room_subtitle(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> Response {
    let room = state.hub.get_or_create_room(&slug).await;
    let vtt_opt = room.read().await.subtitle_vtt.clone();
    match vtt_opt {
        Some(vtt) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/vtt; charset=utf-8")
            .header(header::CACHE_CONTROL, "public, max-age=3600")
            .body(axum::body::Body::from(vtt))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        None => (StatusCode::NOT_FOUND, "No active subtitles").into_response(),
    }
}

async fn api_list_drops(State(state): State<AppState>, Path(slug): Path<String>) -> impl IntoResponse {
    let drops = state.hub.media_registry.list_room_drops(&slug);
    Json(json!({ "files": drops }))
}

async fn api_upload_drop(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    mut multipart: Multipart,
) -> impl IntoResponse {
    let mut uploaded_by = "Guest".to_string();
    let mut created: Option<RoomDropFile> = None;

    while let Ok(Some(mut field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        if name == "uploaded_by" {
            if let Ok(txt) = field.text().await {
                if !txt.trim().is_empty() {
                    uploaded_by = txt.trim().chars().take(40).collect();
                }
            }
            continue;
        }
        if name == "file" {
            let orig_name = field
                .file_name()
                .map(|s| s.to_string())
                .unwrap_or_else(|| "shared_file".to_string());
            let clean_name: String = orig_name
                .chars()
                .filter(|c| !matches!(c, '/' | '\\' | '\0'))
                .take(120)
                .collect();
            let ext = std::path::Path::new(&clean_name)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .take(10)
                .collect::<String>();

            let file_id = Uuid::new_v4().simple().to_string();
            let dest = state.hub.media_registry.room_drop_path(&slug, &file_id, &ext);
            let Ok(mut out) = tokio::fs::File::create(&dest).await else {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": "Cannot create file" })),
                )
                    .into_response();
            };

            let mut total: u64 = 0;
            const MAX_DROP_BYTES: u64 = 250 * 1024 * 1024;
            while let Ok(Some(chunk)) = field.chunk().await {
                total += chunk.len() as u64;
                if total > MAX_DROP_BYTES {
                    drop(out);
                    let _ = tokio::fs::remove_file(&dest).await;
                    return (
                        StatusCode::PAYLOAD_TOO_LARGE,
                        Json(json!({ "error": "Room Drop limit is 250 MB per file." })),
                    )
                        .into_response();
                }
                if out.write_all(&chunk).await.is_err() {
                    drop(out);
                    let _ = tokio::fs::remove_file(&dest).await;
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": "Write failed" })),
                    )
                        .into_response();
                }
            }
            let _ = out.flush().await;
            let mime_type = mime_guess::from_path(&clean_name)
                .first_or_octet_stream()
                .essence_str()
                .to_string();

            let rec = RoomDropFile {
                id: file_id,
                room_slug: slug.clone(),
                file_name: clean_name,
                size_bytes: total,
                mime_type,
                uploaded_by: uploaded_by.clone(),
                created_at: Utc::now().timestamp(),
                disk_path: dest,
            };
            state.hub.media_registry.register_room_drop(rec.clone());
            created = Some(rec);
        }
    }

    if let Some(rec) = created {
        let room = state.hub.get_or_create_room(&slug).await;
        room.read().await.broadcast_json(&json!({
            "type": "room_drop_added",
            "file": rec
        }));
        (StatusCode::OK, Json(json!({ "file": rec }))).into_response()
    } else {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": "No file uploaded" }))).into_response()
    }
}

async fn api_download_drop(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(item) = state.hub.media_registry.get_room_drop(&id) else {
        return (StatusCode::NOT_FOUND, "Drop file not found").into_response();
    };
    serve_range_file(&item.disk_path, &item.mime_type, &headers, None).await
}

async fn api_list_transfers(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> impl IntoResponse {
    let list = state.hub.media_registry.list_movie_transfers(&slug);
    Json(json!({ "transfers": list }))
}

#[derive(Deserialize)]
struct TransferInitReq {
    file_name: String,
    total_bytes: u64,
    sender_name: Option<String>,
}

async fn api_transfer_init(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    Json(req): Json<TransferInitReq>,
) -> impl IntoResponse {
    match state.hub.media_registry.init_or_resume_movie_transfer(
        &slug,
        &req.file_name,
        req.total_bytes,
        req.sender_name.as_deref().unwrap_or("Partner"),
    ) {
        Ok(sess) => (StatusCode::OK, Json(json!({ "transfer": sess }))).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_transfer_status(
    State(state): State<AppState>,
    Path((_slug, id)): Path<(String, String)>,
) -> impl IntoResponse {
    match state.hub.media_registry.get_movie_transfer(&id) {
        Some(sess) => (StatusCode::OK, Json(json!({ "transfer": sess }))).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Transfer not found" })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct ChunkQuery {
    offset: u64,
}

async fn api_transfer_chunk(
    State(state): State<AppState>,
    Path((_slug, id)): Path<(String, String)>,
    Query(q): Query<ChunkQuery>,
    body: axum::body::Bytes,
) -> impl IntoResponse {
    if body.len() > 16 * 1024 * 1024 {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({ "error": "Max chunk size is 16 MB" })),
        )
            .into_response();
    }
    match state
        .hub
        .media_registry
        .append_movie_chunk(&id, q.offset, &body)
        .await
    {
        Ok(sess) => (StatusCode::OK, Json(json!({ "transfer": sess }))).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

#[derive(Deserialize, Default)]
struct TransferCompleteReq {
    expected_hash: Option<String>,
}

async fn api_transfer_complete(
    State(state): State<AppState>,
    Path((slug, id)): Path<(String, String)>,
    body: axum::body::Bytes,
) -> impl IntoResponse {
    let expected_hash = serde_json::from_slice::<TransferCompleteReq>(&body)
        .ok()
        .and_then(|b| b.expected_hash);
    match state
        .hub
        .media_registry
        .complete_movie_transfer(&id, expected_hash.as_deref())
        .await
    {
        Ok((sess, entry)) => {
            state
                .hub
                .set_host_selected_movie(&slug, entry.clone(), None)
                .await;
            let room = state.hub.get_or_create_room(&slug).await;
            room.read().await.broadcast_json(&json!({
                "type": "toast",
                "level": "ok",
                "message": format!("{} finished sending \"{}\" — ready for local sync!", sess.sender_name, sess.file_name)
            }));
            (StatusCode::OK, Json(json!({ "transfer": sess, "media": entry }))).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_rendezvous_status(State(state): State<AppState>) -> impl IntoResponse {
    let st = state.rendezvous.status().await;
    let cfg = state.config.read().await;
    Json(json!({
        "status": st,
        "party_name": cfg.party_name,
        "enabled": cfg.rendezvous_enabled,
        "relay_url": cfg.rendezvous_relay_url,
        "backup_relay_url": cfg.rendezvous_backup_relay_url,
        "custom_public_url": cfg.custom_public_url
    }))
}

#[derive(Deserialize)]
struct RendezvousConfigReq {
    party_name: String,
    passphrase: String,
    enabled: bool,
    relay_url: Option<String>,
    backup_relay_url: Option<String>,
    custom_public_url: Option<String>,
}

async fn api_rendezvous_configure(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<RendezvousConfigReq>,
) -> impl IntoResponse {
    if !is_local_request(&headers, addr) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Host computer only" })),
        )
            .into_response();
    }
    let (relay, backup, custom_pub) = {
        let mut cfg = state.config.write().await;
        cfg.party_name = req.party_name.trim().to_string();
        cfg.party_passphrase = req.passphrase.clone();
        cfg.rendezvous_enabled = req.enabled;
        if let Some(r) = req.relay_url.filter(|s| !s.trim().is_empty()) {
            cfg.rendezvous_relay_url = r.trim().to_string();
        }
        if let Some(b) = req.backup_relay_url {
            cfg.rendezvous_backup_relay_url = b.trim().to_string();
        }
        if let Some(cp) = req.custom_public_url {
            cfg.custom_public_url = cp.trim().trim_end_matches('/').to_string();
        }
        let _ = cfg.save();
        (
            cfg.rendezvous_relay_url.clone(),
            cfg.rendezvous_backup_relay_url.clone(),
            cfg.custom_public_url.clone(),
        )
    };

    let slug = state.hub.default_slug.read().await.clone();
    let lan_url = format!("http://{}:{}/r/{}", discover_lan_ip(), state.port, slug);

    if !req.enabled {
        return Json(json!({
            "ok": true,
            "status": {
                "enabled": false,
                "party_name": req.party_name.trim(),
                "relay_used": "",
                "active_relays": [],
                "state": "idle",
                "message": "Easy Party Code turned off. You can still share your link or QR code manually.",
                "last_published_url": null,
                "last_published_at": null,
                "retry_after_sec": 0
            }
        }))
        .into_response();
    }

    let mut base_url = if !custom_pub.is_empty() {
        Some(custom_pub)
    } else {
        state.tunnel.current_url()
    };

    if base_url.is_none() {
        let cur_status = state.tunnel.current_status();
        if matches!(
            cur_status,
            TunnelStatus::Stopped | TunnelStatus::OfflineOnly | TunnelStatus::Error { .. }
        ) {
            let (tok, nurl) = {
                let mut cfg = state.config.write().await;
                cfg.share_mode = ShareMode::Internet;
                let _ = cfg.save();
                (cfg.named_tunnel_token.clone(), cfg.named_tunnel_url.clone())
            };
            state.tunnel.start(ShareMode::Internet, tok, nurl).await;
        }
        base_url = state
            .tunnel
            .wait_for_ready_url(Duration::from_secs(18))
            .await;
    }

    if let Some(base) = base_url {
        let room_arc = state.hub.get_or_create_room(&slug).await;
        let (rname, has_pw) = {
            let r = room_arc.read().await;
            (r.name.clone(), r.password_hash.is_some())
        };
        let full_url = format!("{}/r/{}", base.trim_end_matches('/'), slug);
        let st = state
            .rendezvous
            .publish_if_changed(
                &req.party_name,
                &req.passphrase,
                &relay,
                &backup,
                &full_url,
                Some(lan_url),
                &slug,
                &rname,
                has_pw,
                true,
            )
            .await;
        return Json(json!({ "ok": st.state == "published", "status": st })).into_response();
    }

    Json(json!({
        "ok": true,
        "pending": true,
        "status": {
            "enabled": true,
            "party_name": req.party_name.trim(),
            "relay_used": "Connecting",
            "active_relays": [],
            "state": "pending",
            "message": "Saved! Your Internet link is still connecting — it will publish automatically as soon as it's ready.",
            "last_published_url": null,
            "last_published_at": null,
            "retry_after_sec": 0
        }
    }))
    .into_response()
}

#[derive(Deserialize)]
struct RendezvousResolveReq {
    party_name: String,
    passphrase: String,
    relay_url: Option<String>,
    backup_relay_url: Option<String>,
}

async fn api_rendezvous_resolve(
    State(state): State<AppState>,
    Json(req): Json<RendezvousResolveReq>,
) -> impl IntoResponse {
    let cfg = state.config.read().await.clone();
    let primary = req
        .relay_url
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(cfg.rendezvous_relay_url);
    let backup = req
        .backup_relay_url
        .unwrap_or(cfg.rendezvous_backup_relay_url);

    match state
        .rendezvous
        .resolve_party(&req.party_name, &req.passphrase, &primary, &backup)
        .await
    {
        Ok(payload) => (StatusCode::OK, Json(json!({ "party": payload }))).into_response(),
        Err(e) => (StatusCode::NOT_FOUND, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_history(State(state): State<AppState>) -> impl IntoResponse {
    let list = state.hub.db.list_watch_history(30).unwrap_or_default();
    Json(json!({ "history": list }))
}

async fn api_delete_history(State(state): State<AppState>, Path(id): Path<i64>) -> impl IntoResponse {
    let _ = state.hub.db.delete_watch_history(id);
    Json(json!({ "ok": true }))
}

#[derive(Deserialize)]
struct ResumeQuery {
    hash: Option<String>,
    key: Option<String>,
}

async fn api_find_resume(
    State(state): State<AppState>,
    Query(q): Query<ResumeQuery>,
) -> impl IntoResponse {
    let hit = state
        .hub
        .db
        .find_resume_point(q.hash.as_deref(), q.key.as_deref())
        .ok()
        .flatten();
    Json(json!({ "resume": hit }))
}

#[derive(Deserialize)]
struct BookmarkQuery {
    media_key: Option<String>,
}

async fn api_list_bookmarks(
    State(state): State<AppState>,
    Query(q): Query<BookmarkQuery>,
) -> impl IntoResponse {
    let list = state
        .hub
        .db
        .list_bookmarks(q.media_key.as_deref())
        .unwrap_or_default();
    Json(json!({ "bookmarks": list }))
}

#[derive(Deserialize)]
struct AddBookmarkReq {
    media_key: String,
    title: String,
    position_sec: f64,
    note: String,
    author: String,
}

async fn api_add_bookmark(
    State(state): State<AppState>,
    Json(req): Json<AddBookmarkReq>,
) -> impl IntoResponse {
    match state
        .hub
        .db
        .add_bookmark(&req.media_key, &req.title, req.position_sec, &req.note, &req.author)
    {
        Ok(bm) => (StatusCode::OK, Json(json!({ "bookmark": bm }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_delete_bookmark(State(state): State<AppState>, Path(id): Path<i64>) -> impl IntoResponse {
    let _ = state.hub.db.delete_bookmark(id);
    Json(json!({ "ok": true }))
}

#[derive(Deserialize)]
struct ProfileQuery {
    token: Option<String>,
    user_id: Option<String>,
    host: Option<String>,
}

async fn api_get_profile(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<ProfileQuery>,
) -> impl IntoResponse {
    let prof = if q.host.as_deref() == Some("1") && is_local_request(&headers, addr) {
        state
            .hub
            .db
            .get_profile_by_token("host_local")
            .ok()
            .flatten()
    } else if let Some(ref uid) = q.user_id {
        state.hub.db.get_profile_by_user_id(uid).ok().flatten()
    } else if let Some(ref tok) = q.token {
        state.hub.db.get_profile_by_token(tok).ok().flatten()
    } else {
        None
    };

    if let Some(p) = prof {
        let rev = if let Some(ref data) = p.avatar_data_url {
            cache_avatar_from_data_url(&p.user_id, data).await
        } else {
            None
        };
        return Json(json!({
            "profile": {
                "user_id": p.user_id,
                "display_name": p.display_name,
                "avatar_color": p.avatar_color,
                "avatar_rev": rev,
                "status_text": p.status_text,
                "is_host": p.token == "host_local",
                "last_seen": p.last_seen
            }
        }));
    }
    Json(json!({ "profile": null }))
}

/// Returns compact saved profiles (< 5 KB total — ZERO inline base64 images!).
/// Images load lazily via `GET /api/avatars/{user_id}?v={avatar_rev}`.
async fn api_list_profiles(State(state): State<AppState>) -> impl IntoResponse {
    let db = state.hub.db.clone();
    let profiles = tokio::task::spawn_blocking(move || db.list_recent_profiles(16).unwrap_or_default())
        .await
        .unwrap_or_default();

    let mut list = Vec::with_capacity(profiles.len());
    for p in profiles {
        let rev = if let Some(ref data) = p.avatar_data_url {
            cache_avatar_from_data_url(&p.user_id, data).await
        } else {
            None
        };
        list.push(json!({
            "user_id": p.user_id,
            "display_name": p.display_name,
            "avatar_color": p.avatar_color,
            "avatar_rev": rev,
            "status_text": p.status_text,
            "is_host": p.token == "host_local",
            "last_seen": p.last_seen
        }));
    }
    Json(json!({ "profiles": list }))
}

async fn api_delete_profile(
    State(state): State<AppState>,
    Path(user_id): Path<String>,
) -> impl IntoResponse {
    avatar_cache().write().await.remove(&user_id);
    let _ = state.hub.db.delete_profile_by_user_id(&user_id);
    Json(json!({ "ok": true }))
}

/// Serves decoded binary avatar image bytes with immutable long-term caching.
async fn api_get_avatar(
    State(state): State<AppState>,
    Path(user_id): Path<String>,
) -> Response {
    if let Some(hit) = avatar_cache().read().await.get(&user_id).cloned() {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, hit.mime)
            .header(header::ETAG, format!("\"{}\"", hit.rev))
            .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
            .body(axum::body::Body::from(hit.bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let db = state.hub.db.clone();
    let uid = user_id.clone();
    let data_url = tokio::task::spawn_blocking(move || {
        db.get_profile_by_user_id(&uid)
            .ok()
            .flatten()
            .and_then(|p| p.avatar_data_url)
    })
    .await
    .ok()
    .flatten();

    if let Some(raw_url) = data_url {
        if cache_avatar_from_data_url(&user_id, &raw_url).await.is_some() {
            if let Some(hit) = avatar_cache().read().await.get(&user_id).cloned() {
                return Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, hit.mime)
                    .header(header::ETAG, format!("\"{}\"", hit.rev))
                    .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
                    .body(axum::body::Body::from(hit.bytes))
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
            }
        }
    }

    (StatusCode::NOT_FOUND, "Avatar not found").into_response()
}

#[derive(Deserialize)]
struct SaveProfileReq {
    token: Option<String>,
    user_id: String,
    display_name: String,
    avatar_color: String,
    avatar_data_url: Option<String>,
    status_text: Option<String>,
}

async fn api_save_profile(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<SaveProfileReq>,
) -> impl IntoResponse {
    let now = Utc::now().timestamp();
    let is_host = is_local_request(&headers, addr);
    let tok = if is_host {
        "host_local".to_string()
    } else {
        req.token
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| req.user_id.clone())
    };
    let clean_name: String = req.display_name.trim().chars().take(32).collect();
    if clean_name.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Display name cannot be empty" })),
        )
            .into_response();
    }

    let sanitized_avatar = req
        .avatar_data_url
        .filter(|s| s.starts_with("data:image/") && s.len() <= 120_000);
    let avatar_rev = if let Some(ref data) = sanitized_avatar {
        cache_avatar_from_data_url(&req.user_id, data).await
    } else {
        avatar_cache().write().await.remove(&req.user_id);
        None
    };

    let prof = ProfileRecord {
        token: tok,
        user_id: req.user_id.clone(),
        display_name: clean_name.clone(),
        avatar_color: req.avatar_color.clone(),
        avatar_data_url: sanitized_avatar,
        status_text: req.status_text.unwrap_or_default().chars().take(60).collect(),
        created_at: now,
        last_seen: now,
    };
    let db = state.hub.db.clone();
    let prof_for_db = prof.clone();
    let _ = tokio::task::spawn_blocking(move || db.upsert_profile(&prof_for_db)).await;

    Json(json!({
        "profile": {
            "user_id": prof.user_id,
            "display_name": prof.display_name,
            "avatar_color": prof.avatar_color,
            "avatar_rev": avatar_rev,
            "status_text": prof.status_text,
            "is_host": is_host,
            "last_seen": prof.last_seen
        }
    }))
    .into_response()
}

#[derive(Deserialize)]
struct FriendsQuery {
    owner_id: String,
}

async fn api_list_friends(
    State(state): State<AppState>,
    Query(q): Query<FriendsQuery>,
) -> impl IntoResponse {
    let friends = state.hub.db.list_friends(&q.owner_id).unwrap_or_default();
    Json(json!({ "friends": friends }))
}

#[derive(Deserialize)]
struct AddFriendReq {
    owner_id: String,
    friend_id: String,
    friend_name: String,
    avatar_color: String,
}

async fn api_add_friend(
    State(state): State<AppState>,
    Json(req): Json<AddFriendReq>,
) -> impl IntoResponse {
    let _ = state
        .hub
        .db
        .add_friend(&req.owner_id, &req.friend_id, &req.friend_name, &req.avatar_color);
    Json(json!({ "ok": true }))
}

async fn api_remove_friend(
    State(state): State<AppState>,
    Path((owner, friend)): Path<(String, String)>,
) -> impl IntoResponse {
    let _ = state.hub.db.remove_friend(&owner, &friend);
    Json(json!({ "ok": true }))
}

#[derive(Deserialize)]
struct QrQuery {
    data: String,
}

async fn api_qr_svg(Query(q): Query<QrQuery>) -> Response {
    match qr::generate_svg(&q.data) {
        Ok(svg) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "image/svg+xml")
            .body(axum::body::Body::from(svg))
            .unwrap(),
        Err(e) => (StatusCode::BAD_REQUEST, e).into_response(),
    }
}

async fn api_tunnel_rotate(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !is_local_request(&headers, addr) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Host computer only" })),
        )
            .into_response();
    }
    state.tunnel.rotate().await;
    Json(json!({ "ok": true, "message": "Refreshing Internet link…" })).into_response()
}

#[derive(Deserialize)]
struct TunnelModeReq {
    mode: ShareMode,
    named_token: Option<String>,
    named_url: Option<String>,
}

async fn api_tunnel_mode(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<TunnelModeReq>,
) -> impl IntoResponse {
    if !is_local_request(&headers, addr) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Host computer only" })),
        )
            .into_response();
    }
    let (tok, url) = {
        let mut cfg = state.config.write().await;
        cfg.share_mode = req.mode;
        if let Some(t) = req.named_token {
            cfg.named_tunnel_token = t;
        }
        if let Some(u) = req.named_url {
            cfg.named_tunnel_url = u;
        }
        let _ = cfg.save();
        (cfg.named_tunnel_token.clone(), cfg.named_tunnel_url.clone())
    };
    state.tunnel.start(req.mode, tok, url).await;
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
struct RegisterHostMediaReq {
    slug: String,
    path: String,
}

async fn api_register_host_media(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<RegisterHostMediaReq>,
) -> impl IntoResponse {
    if !is_local_request(&headers, addr) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Host computer only" })),
        )
            .into_response();
    }
    match state
        .hub
        .media_registry
        .register_host_file(PathBuf::from(req.path))
        .await
    {
        Ok(entry) => {
            state
                .hub
                .set_host_selected_movie(&req.slug, entry.clone(), None)
                .await;
            Json(json!({ "media": entry })).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

#[derive(Deserialize)]
struct MediaProxyQuery {
    url: String,
    download: Option<u8>,
}

async fn api_media_proxy(Query(q): Query<MediaProxyQuery>, headers: HeaderMap) -> Response {
    media_proxy::proxy_remote_media(&q.url, q.download.unwrap_or(0) == 1, &headers).await
}

async fn api_list_movies_folder(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let dir = movies_library_dir();
    if !is_local_request(&headers, addr) {
        return Json(json!({
            "folder": "~/KinoSync Movies",
            "files": []
        }))
        .into_response();
    }
    let dir_clone = dir.clone();
    let files = tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        if let Ok(rd) = std::fs::read_dir(&dir_clone) {
            for entry in rd.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                if !matches!(ext.as_str(), "mp4" | "mkv" | "webm" | "mov" | "m4v" | "avi") {
                    continue;
                }
                let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
                let file_name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string();
                out.push(json!({
                    "file_name": file_name,
                    "path": path.display().to_string(),
                    "size_bytes": size_bytes
                }));
            }
        }
        out
    })
    .await
    .unwrap_or_default();

    Json(json!({
        "folder": dir.display().to_string(),
        "files": files
    }))
    .into_response()
}

async fn api_open_movies_folder(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !is_local_request(&headers, addr) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Host computer only" })),
        )
            .into_response();
    }
    let dir = movies_library_dir();
    let _ = open::that(&dir);
    Json(json!({ "ok": true, "folder": dir.display().to_string() })).into_response()
}

#[derive(Deserialize)]
struct YouTubeSearchQuery {
    q: Option<String>,
}

fn url_encode_query(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn collect_yt_videos(val: &Value, out: &mut Vec<Value>, seen: &mut std::collections::HashSet<String>) {
    if out.len() >= 18 {
        return;
    }
    match val {
        Value::Object(map) => {
            if let Some(vr) = map.get("videoRenderer").and_then(|v| v.as_object()) {
                if let Some(vid) = vr.get("videoId").and_then(|v| v.as_str()) {
                    if !vid.is_empty() && seen.insert(vid.to_string()) {
                        let title = vr
                            .get("title")
                            .and_then(|t| t.get("runs"))
                            .and_then(|r| r.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|x| x.get("text").and_then(|s| s.as_str()))
                                    .collect::<String>()
                            })
                            .or_else(|| {
                                vr.get("title")
                                    .and_then(|t| t.get("simpleText"))
                                    .and_then(|s| s.as_str())
                                    .map(|s| s.to_string())
                            })
                            .unwrap_or_default();
                        let channel = vr
                            .get("ownerText")
                            .and_then(|t| t.get("runs"))
                            .and_then(|r| r.as_array())
                            .and_then(|arr| arr.first())
                            .and_then(|x| x.get("text"))
                            .and_then(|s| s.as_str())
                            .unwrap_or("")
                            .to_string();
                        let duration = vr
                            .get("lengthText")
                            .and_then(|t| t.get("simpleText"))
                            .and_then(|s| s.as_str())
                            .unwrap_or("")
                            .to_string();
                        let views = vr
                            .get("shortViewCountText")
                            .and_then(|t| t.get("simpleText"))
                            .and_then(|s| s.as_str())
                            .unwrap_or("")
                            .to_string();
                        if !title.is_empty() {
                            out.push(json!({
                                "video_id": vid,
                                "title": title,
                                "channel": channel,
                                "duration": duration,
                                "views": views,
                                "thumbnail": format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"),
                                "url": format!("https://www.youtube.com/watch?v={vid}")
                            }));
                        }
                    }
                }
            }
            for v in map.values() {
                collect_yt_videos(v, out, seen);
                if out.len() >= 18 {
                    break;
                }
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_yt_videos(v, out, seen);
                if out.len() >= 18 {
                    break;
                }
            }
        }
        _ => {}
    }
}

async fn api_youtube_search(Query(query): Query<YouTubeSearchQuery>) -> impl IntoResponse {
    let raw_q = query.q.unwrap_or_default();
    let trimmed = raw_q.trim();
    let q = if trimmed.is_empty() {
        "official movie trailers 4k"
    } else {
        trimmed
    };
    let encoded = url_encode_query(q);
    let url = format!("https://www.youtube.com/results?search_query={encoded}");

    let mut results = Vec::new();

    if let Ok(resp) = shared_search_client()
        .get(&url)
        .header("Accept-Language", "en-US,en;q=0.9")
        .header("Cookie", "CONSENT=YES+cb.20210328-17-p0.en+FX+667")
        .send()
        .await
    {
        if let Ok(html) = resp.text().await {
            let json_str = [
                "var ytInitialData = ",
                "window[\"ytInitialData\"] = ",
                "ytInitialData = ",
            ]
            .iter()
            .find_map(|marker| {
                let idx = html.find(marker)?;
                let rest = &html[idx + marker.len()..];
                let end = rest.find(";</script>").or_else(|| rest.find(";\n"))?;
                Some(&rest[..end])
            });
            if let Some(raw_json) = json_str {
                if let Ok(parsed) = serde_json::from_str::<Value>(raw_json) {
                    let mut seen = std::collections::HashSet::new();
                    collect_yt_videos(&parsed, &mut results, &mut seen);
                }
            }
        }
    }

    // Automatic reliable fallback via `yt-dlp ytsearch12:` if HTML scrape returned empty/consent page!
    if results.is_empty() {
        results = yt_stream::search_youtube_yt_dlp(q).await;
    }

    if !results.is_empty() {
        return Json(json!({ "query": q, "results": results })).into_response();
    }

    Json(json!({
        "query": q,
        "results": results,
        "error": "No videos found — try another search term or paste any YouTube link."
    }))
    .into_response()
}

#[derive(Deserialize)]
struct YouTubeInfoQuery {
    id: String,
}

async fn api_youtube_info(Query(q): Query<YouTubeInfoQuery>) -> impl IntoResponse {
    let vid = q.id.trim();
    match yt_stream::resolve_youtube_video(vid, false).await {
        Ok(entry) => {
            let options: Vec<_> = entry.qualities.iter().map(|s| &s.option).collect();
            (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "video_id": vid,
                    "title": entry.title,
                    "duration_sec": entry.duration_sec,
                    "is_live": entry.is_live,
                    "ffmpeg_available": yt_stream::ffmpeg_is_available(),
                    "qualities": options,
                    "stream_url": format!("/api/youtube/stream/{vid}")
                })),
            )
                .into_response()
        }
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "ok": false,
                "error": e,
                "ffmpeg_available": yt_stream::ffmpeg_is_available(),
                "qualities": []
            })),
        )
            .into_response(),
    }
}

async fn api_youtube_resolve(Query(q): Query<YouTubeInfoQuery>) -> impl IntoResponse {
    api_youtube_info(Query(q)).await
}

#[derive(Deserialize)]
struct YouTubeStreamQuery {
    q: Option<String>,
    start: Option<f64>,
}

async fn api_youtube_stream(
    Path(id): Path<String>,
    Query(query): Query<YouTubeStreamQuery>,
    headers: HeaderMap,
) -> impl IntoResponse {
    yt_stream::proxy_youtube_stream(
        id.trim(),
        query.q.as_deref(),
        query.start.unwrap_or(0.0),
        &headers,
    )
    .await
}

async fn api_update_check() -> impl IntoResponse {
    match updater::check_for_update().await {
        Ok(info) => Json(json!({ "update": info })),
        Err(e) => Json(json!({ "update": null, "error": e })),
    }
}

async fn api_update_apply(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !is_local_request(&headers, addr) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Host computer only" })),
        )
            .into_response();
    }
    match updater::check_for_update().await {
        Ok(Some(info)) => match updater::apply_update(&info).await {
            Ok(_) => Json(json!({
                "ok": true,
                "version": info.latest_version,
                "message": format!("Updated to v{}! Close and reopen KinoSync to launch the new version.", info.latest_version)
            }))
            .into_response(),
            Err(e) => (
                StatusCode::BAD_REQUEST,
                Json(json!({ "ok": false, "error": e })),
            )
                .into_response(),
        },
        Ok(None) => Json(json!({ "ok": true, "message": format!("Already up to date (v{APP_VERSION}).") })).into_response(),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

async fn api_shutdown(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !is_local_request(&headers, addr) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Host computer only" })),
        )
            .into_response();
    }
    let notify = Arc::clone(&state.shutdown);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(250)).await;
        notify.notify_waiters();
    });
    Json(json!({ "ok": true, "message": "KinoSync is shutting down cleanly." })).into_response()
}

async fn media_stream_raw(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(entry) = state.hub.media_registry.get_host_file(&token) else {
        return (StatusCode::NOT_FOUND, "Stream link expired").into_response();
    };
    serve_range_file(&entry.disk_path, &entry.mime_type, &headers, None).await
}

async fn media_download_raw(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(entry) = state.hub.media_registry.get_host_file(&token) else {
        return (StatusCode::NOT_FOUND, "Download link expired").into_response();
    };
    serve_range_file(
        &entry.disk_path,
        &entry.mime_type,
        &headers,
        Some(&entry.file_name),
    )
    .await
}

#[derive(Deserialize)]
struct RemuxQuery {
    start: Option<f64>,
    quality: Option<String>,
}

async fn media_stream_remux(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Query(q): Query<RemuxQuery>,
) -> Response {
    let Some(entry) = state.hub.media_registry.get_host_file(&token) else {
        return (StatusCode::NOT_FOUND, "Stream link expired").into_response();
    };
    let quality = q.quality.as_deref().unwrap_or("native");
    stream_ffmpeg_remux(
        &entry.disk_path,
        q.start.unwrap_or(0.0),
        quality,
        entry.needs_video_transcode,
    )
    .await
}

async fn media_extract_sub(
    State(state): State<AppState>,
    Path((token, idx)): Path<(String, usize)>,
) -> Response {
    let Some(entry) = state.hub.media_registry.get_host_file(&token) else {
        return (StatusCode::NOT_FOUND, "Stream link expired").into_response();
    };
    match extract_mkv_subtitle_vtt(&entry.disk_path, idx).await {
        Ok(vtt) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/vtt; charset=utf-8")
            .body(axum::body::Body::from(vtt))
            .unwrap(),
        Err(e) => (StatusCode::BAD_REQUEST, e).into_response(),
    }
}

#[derive(Deserialize)]
struct WsJoinQuery {
    user_id: Option<String>,
    name: Option<String>,
    color: Option<String>,
    password: Option<String>,
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Path(slug): Path<String>,
    Query(q): Query<WsJoinQuery>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let is_local = is_local_request(&headers, addr);
    let ip_hash = hash_ip(&client_ip_from_headers(&headers, addr));

    if !is_local {
        if let Err((code, msg)) = state
            .hub
            .verify_room_access(&slug, q.password.as_deref(), &ip_hash)
            .await
        {
            return (
                StatusCode::from_u16(code).unwrap_or(StatusCode::UNAUTHORIZED),
                msg,
            )
                .into_response();
        }
    }

    let user_id = q
        .user_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| Uuid::new_v4().simple().to_string());
    let display_name = q
        .name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| if is_local { "Host".to_string() } else { "Guest".to_string() })
        .chars()
        .take(32)
        .collect::<String>();
    let color = q
        .color
        .filter(|s| s.starts_with('#') && s.len() <= 9)
        .unwrap_or_else(|| if is_local { "#e8a849".to_string() } else { "#34d399".to_string() });

    ws.on_upgrade(move |socket| {
        handle_ws_connection(
            socket,
            state,
            slug,
            user_id,
            display_name,
            color,
            is_local,
            ip_hash,
        )
    })
}

#[allow(clippy::too_many_arguments)]
async fn handle_ws_connection(
    socket: WebSocket,
    state: AppState,
    slug: String,
    user_id: String,
    display_name: String,
    avatar_color: String,
    is_local: bool,
    ip_hash: String,
) {
    let conn_id = next_connection_id();
    let room_arc = state.hub.get_or_create_room(&slug).await;
    let (mut ws_tx, mut ws_rx) = socket.split();
    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();

    // Load saved profile off Tokio async worker before acquiring room write lock
    let saved_prof = {
        let db = state.hub.db.clone();
        let uid = user_id.clone();
        tokio::task::spawn_blocking(move || db.get_profile_by_user_id(&uid).ok().flatten())
            .await
            .ok()
            .flatten()
    };
    let saved_avatar_rev = if let Some(ref data) = saved_prof
        .as_ref()
        .and_then(|p| p.avatar_data_url.clone())
    {
        cache_avatar_from_data_url(&user_id, data).await
    } else {
        None
    };

    let (room_id, mut rx, knocked, _knock_shutdown_hold) = {
        let mut r = room_arc.write().await;
        if !is_local && state.hub.db.is_banned(&r.id, &user_id, Some(&ip_hash)) {
            let _ = ws_tx
                .send(Message::Text(
                    json!({ "type": "error", "code": "banned", "message": "You have been banned from this room." })
                        .to_string()
                        .into(),
                ))
                .await;
            return;
        }

        let need_knock = r.knock_required
            && !is_local
            && !r.participants.is_empty()
            && !r.approved_users.contains(&user_id);

        if need_knock {
            r.pending_knocks.insert(
                user_id.clone(),
                KnockRequest {
                    user_id: user_id.clone(),
                    display_name: display_name.clone(),
                    avatar_color: avatar_color.clone(),
                    requested_at: Utc::now().timestamp(),
                },
            );
            r.broadcast_snapshot();
            (r.id.clone(), r.tx.subscribe(), true, Some(shutdown_tx))
        } else {
            // Proactively close any superseded zombie socket for this user_id!
            if let Some((_, old_shutdown)) = r.active_conns.insert(user_id.clone(), (conn_id, shutdown_tx)) {
                let _ = old_shutdown.send(());
            }

            let prev_live = r.participants.get(&user_id).cloned();
            let prev_disconnected = r.disconnected_peers.remove(&user_id);

            let role = if is_local || r.participants.is_empty() {
                RoomRole::Host
            } else if let Some(ref existing) = prev_live {
                existing.role
            } else {
                RoomRole::Member
            };

            // Preserve their exact previous seat on reconnect if still free!
            let preferred_seat = prev_live
                .as_ref()
                .and_then(|p| p.seat_index)
                .or_else(|| prev_disconnected.as_ref().and_then(|d| d.seat_index));
            let seat = if let Some(idx) = preferred_seat {
                if r.seat_is_free(idx, &user_id) {
                    Some(idx)
                } else if !r.seats_locked {
                    r.first_free_seat()
                } else {
                    None
                }
            } else if !r.seats_locked {
                r.first_free_seat()
            } else {
                None
            };

            let final_name = if display_name.starts_with("Viewer ") {
                saved_prof
                    .as_ref()
                    .map(|p| p.display_name.clone())
                    .filter(|n| !n.trim().is_empty())
                    .unwrap_or_else(|| display_name.clone())
            } else {
                display_name.clone()
            };
            let final_color = saved_prof
                .as_ref()
                .map(|p| p.avatar_color.clone())
                .filter(|c| !c.is_empty())
                .unwrap_or_else(|| avatar_color.clone());
            let final_avatar_rev = saved_avatar_rev
                .or_else(|| prev_live.as_ref().and_then(|p| p.avatar_rev.clone()))
                .or_else(|| prev_disconnected.as_ref().and_then(|d| d.avatar_rev.clone()));
            let final_status = saved_prof
                .as_ref()
                .map(|p| p.status_text.clone())
                .unwrap_or_default();

            let participant = Participant {
                user_id: user_id.clone(),
                display_name: final_name.clone(),
                avatar_color: final_color,
                avatar_rev: final_avatar_rev,
                status_text: final_status,
                role,
                seat_index: seat,
                mic_muted: prev_live.as_ref().map(|p| p.mic_muted).unwrap_or(true),
                cam_on: prev_live.as_ref().map(|p| p.cam_on).unwrap_or(false),
                deafened: prev_live.as_ref().map(|p| p.deafened).unwrap_or(false),
                screen_sharing: false,
                is_buffering: false,
                rtt_ms: 0,
                local_file: prev_live.as_ref().and_then(|p| p.local_file.clone()),
                ip_hash: Some(ip_hash.clone()),
                is_local,
                conn_id,
            };

            r.participants.insert(user_id.clone(), participant.clone());
            r.bump_version();
            let rx = r.tx.subscribe();
            let snap = r.snapshot();

            let _ = ws_tx
                .send(Message::Text(
                    json!({
                        "type": "welcome",
                        "user_id": user_id,
                        "is_local": is_local,
                        "room": snap,
                        "chat": state.hub.get_recent_chat(&r.id, None),
                        "queue": state.hub.get_queue(&r.id),
                        "tunnel_url": state.tunnel.current_url()
                    })
                    .to_string()
                    .into(),
                ))
                .await;

            // Include full slim Participant in `peer_joined` so peers never miss joiners!
            r.broadcast_except(
                &user_id,
                &json!({
                    "type": "peer_joined",
                    "state_version": r.state_version,
                    "user_id": user_id,
                    "display_name": final_name,
                    "participant": participant,
                    "file_match": r.compute_file_match(),
                    "reconnected": prev_disconnected.is_some()
                }),
            );
            if prev_disconnected.is_some() {
                r.broadcast_except(
                    &user_id,
                    &json!({
                        "type": "toast",
                        "level": "ok",
                        "message": format!("{final_name} is back online!")
                    }),
                );
            }
            (r.id.clone(), rx, false, None)
        }
    };

    if knocked {
        let _ = ws_tx
            .send(Message::Text(
                json!({
                    "type": "knock_waiting",
                    "message": "Knocked on the door — waiting for the host to let you in."
                })
                .to_string()
                .into(),
            ))
            .await;
    } else {
        state
            .tunnel
            .set_remote_viewers(state.hub.remote_connected_viewers().await);
    }

    // Priority channels: control/pong/sync NEVER wait behind chat or bulk updates!
    let (ctrl_tx, mut ctrl_rx) = mpsc::channel::<Message>(64);
    let (bulk_tx, mut bulk_rx) = mpsc::channel::<Message>(64);
    let (write_dead_tx, mut write_dead_rx) = oneshot::channel::<()>();

    let uid_for_fwd = user_id.clone();
    let room_for_resync = Arc::clone(&room_arc);
    let fwd_task = tokio::spawn(async move {
        let mut needs_resync = false;
        loop {
            if needs_resync {
                let snap = room_for_resync.read().await.snapshot();
                let msg = Message::Text(
                    json!({ "type": "room_state", "room": snap })
                        .to_string()
                        .into(),
                );
                match ctrl_tx.try_send(msg) {
                    Ok(()) => needs_resync = false,
                    Err(mpsc::error::TrySendError::Closed(_)) => break,
                    Err(mpsc::error::TrySendError::Full(_)) => {}
                }
            }

            let recv_res = if needs_resync {
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(250)) => continue,
                    res = rx.recv() => res,
                }
            } else {
                rx.recv().await
            };

            match recv_res {
                Ok(bcast) => {
                    if let Some(ref ex) = bcast.exclude_user_id {
                        if ex == &uid_for_fwd {
                            continue;
                        }
                    }
                    if let Some(ref target) = bcast.target_user_id {
                        if target != &uid_for_fwd {
                            continue;
                        }
                    }
                    let msg = Message::Text(bcast.payload.into());
                    if bcast.high_priority {
                        match ctrl_tx.try_send(msg) {
                            Ok(()) => {}
                            Err(mpsc::error::TrySendError::Closed(_)) => break,
                            Err(mpsc::error::TrySendError::Full(_)) => needs_resync = true,
                        }
                    } else {
                        match bulk_tx.try_send(msg) {
                            Ok(()) => {}
                            Err(mpsc::error::TrySendError::Closed(_)) => break,
                            // Never block fwd_task on slow TCP writes — coalesce into a single slim resync!
                            Err(mpsc::error::TrySendError::Full(_)) => needs_resync = true,
                        }
                    }
                }
                Err(RecvError::Lagged(_)) => {
                    // Gracefully recover from slow-client lag instead of killing the push loop!
                    needs_resync = true;
                }
                Err(RecvError::Closed) => break,
            }
        }
    });

    // Write task with 20s per-send timeout & biased priority select (control > bulk > 15s keepalive ping)
    let write_task = tokio::spawn(async move {
        let mut keepalive = tokio::time::interval(Duration::from_secs(15));
        keepalive.tick().await;
        loop {
            let next_msg = tokio::select! {
                biased;
                maybe_ctrl = ctrl_rx.recv() => {
                    match maybe_ctrl {
                        Some(m) => m,
                        None => break,
                    }
                }
                maybe_bulk = bulk_rx.recv() => {
                    match maybe_bulk {
                        Some(m) => m,
                        None => break,
                    }
                }
                _ = keepalive.tick() => {
                    Message::Ping(bytes::Bytes::from_static(b"ks"))
                }
            };

            match tokio::time::timeout(Duration::from_secs(20), ws_tx.send(next_msg)).await {
                Ok(Ok(())) => {}
                _ => break, // Stalled TCP write or closed socket -> tear down cleanly!
            }
        }
        let _ = write_dead_tx.send(());
    });

    // Read loop with 45s idle/pong watchdog + write_task liveness + superseded-connection shutdown!
    let mut last_rtt_broadcast_at = Instant::now() - Duration::from_secs(30);
    let mut last_broadcast_rtt: u32 = 0;
    let mut shutdown_armed = !knocked;

    loop {
        let next = tokio::select! {
            _ = &mut write_dead_rx => break,
            res = &mut shutdown_rx, if shutdown_armed => {
                match res {
                    Ok(()) => break,
                    Err(_) => {
                        shutdown_armed = false;
                        continue;
                    }
                }
            }
            res = tokio::time::timeout(Duration::from_secs(45), ws_rx.next()) => {
                match res {
                    Ok(Some(Ok(msg))) => msg,
                    _ => break, // 45s silent/half-open timeout or socket close!
                }
            }
        };

        match next {
            Message::Text(txt) => {
                // Reject ALL room events from unapproved knock-waiting sockets!
                if knocked {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                    let should_close = handle_client_event(
                        &state,
                        &room_arc,
                        &room_id,
                        &slug,
                        &user_id,
                        &ip_hash,
                        is_local,
                        &mut last_rtt_broadcast_at,
                        &mut last_broadcast_rtt,
                        val,
                    )
                    .await;
                    if should_close {
                        break;
                    }
                }
            }
            Message::Pong(_) | Message::Ping(_) => {
                // Activity received — 45s watchdog automatically reset!
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    fwd_task.abort();
    write_task.abort();
    state
        .hub
        .handle_participant_disconnect(&slug, &user_id, conn_id)
        .await;
    state
        .tunnel
        .set_remote_viewers(state.hub.remote_connected_viewers().await);
}

#[allow(clippy::too_many_arguments)]
async fn handle_client_event(
    state: &AppState,
    room_arc: &Arc<RwLock<crate::server::sync_engine::LiveRoom>>,
    room_id: &str,
    slug: &str,
    user_id: &str,
    _ip_hash: &str,
    is_local: bool,
    last_rtt_broadcast_at: &mut Instant,
    last_broadcast_rtt: &mut u32,
    val: Value,
) -> bool {
    let ev_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let now_ms = Utc::now().timestamp_millis();

    match ev_type {
        "ping" => {
            let client_ts = val.get("client_ts").and_then(|v| v.as_i64()).unwrap_or(0);
            let rtt = val.get("last_rtt_ms").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let mut r = room_arc.write().await;
            let mut should_broadcast_rtt = false;
            if let Some(p) = r.participants.get_mut(user_id) {
                if rtt > 0 {
                    p.rtt_ms = rtt;
                    // Throttle peer_rtt broadcasts to at most once every 15s (and only on meaningful delta > 20ms)
                    if last_rtt_broadcast_at.elapsed() >= Duration::from_secs(15)
                        && rtt.abs_diff(*last_broadcast_rtt) >= 20
                    {
                        *last_rtt_broadcast_at = Instant::now();
                        *last_broadcast_rtt = rtt;
                        should_broadcast_rtt = true;
                    }
                }
            }
            r.send_to_user_priority(
                user_id,
                &json!({
                    "type": "pong",
                    "client_ts": client_ts,
                    "server_ts": now_ms
                }),
                true,
            );
            if should_broadcast_rtt {
                r.broadcast_json(&json!({
                    "type": "peer_rtt",
                    "user_id": user_id,
                    "rtt_ms": rtt
                }));
            }
        }

        "resync_request" => {
            let r = room_arc.read().await;
            r.send_to_user_priority(
                user_id,
                &json!({
                    "type": "room_state",
                    "room": r.snapshot()
                }),
                true,
            );
        }

        // Media Playback Sync (Play / Pause / Seek / Rate)
        "sync_control" => {
            let checkpoint_payload = {
                let mut r = room_arc.write().await;
                if !r.can_control_media(user_id) {
                    r.send_to_user(
                        user_id,
                        &json!({ "type": "toast", "level": "warn", "message": "Playback controls are set to Host/Mods only." }),
                    );
                    return false;
                }
                let action = val.get("action").and_then(|v| v.as_str()).unwrap_or("");
                let pos = val
                    .get("position_sec")
                    .and_then(|v| v.as_f64())
                    .unwrap_or_else(|| r.media.computed_position(now_ms));

                match action {
                    "play" => {
                        r.media.playing = true;
                        r.clear_buffer_hold();
                        r.media.position_sec = pos.max(0.0);
                        r.media.state_updated_at_ms = now_ms;
                    }
                    "pause" => {
                        r.media.playing = false;
                        r.clear_buffer_hold();
                        r.media.position_sec = pos.max(0.0);
                        r.media.state_updated_at_ms = now_ms;
                    }
                    "seek" => {
                        r.media.position_sec = pos.max(0.0);
                        r.media.state_updated_at_ms = now_ms;
                    }
                    "rate" => {
                        let rate = val.get("playback_rate").and_then(|v| v.as_f64()).unwrap_or(1.0);
                        r.media.position_sec = r.media.computed_position(now_ms);
                        r.media.playback_rate = rate.clamp(0.25, 3.0);
                        r.media.state_updated_at_ms = now_ms;
                    }
                    _ => {}
                }

                if let Some(dur) = val.get("duration_sec").and_then(|v| v.as_f64()) {
                    if dur > 0.0 {
                        r.media.duration_sec = dur;
                    }
                }

                let actor = r
                    .participants
                    .get(user_id)
                    .map(|p| p.display_name.clone())
                    .unwrap_or_else(|| "Someone".to_string());

                // Broadcast high-priority sync event FIRST before offloading SQLite checkpoint off Tokio worker!
                r.broadcast_high_priority(&json!({
                    "type": "sync_event",
                    "action": action,
                    "actor": actor,
                    "actor_id": user_id,
                    "playing": r.media.playing,
                    "paused_for_buffering": r.media.paused_for_buffering,
                    "position_sec": r.media.position_sec,
                    "playback_rate": r.media.playback_rate,
                    "server_time_ms": now_ms
                }));

                if r.media.media_key.is_empty() && r.media.title.is_empty() {
                    None
                } else {
                    let key = if r.media.media_key.is_empty() {
                        format!("title:{}", r.media.title.to_lowercase())
                    } else {
                        r.media.media_key.clone()
                    };
                    Some((
                        key,
                        if r.media.title.is_empty() {
                            "Untitled Media".to_string()
                        } else {
                            r.media.title.clone()
                        },
                        r.media.active_app.clone(),
                        r.media.file_hash.clone(),
                        r.media.duration_sec,
                        r.media.position_sec,
                        r.media
                            .host_media_info
                            .as_ref()
                            .map(|m| m.disk_path.to_string_lossy().to_string()),
                        r.slug.clone(),
                        r.participants
                            .values()
                            .map(|p| p.display_name.clone())
                            .collect::<Vec<_>>(),
                    ))
                }
            };

            if let Some((key, title, app, file_hash, dur, pos, local_path, room_slug, partners)) = checkpoint_payload {
                let db = state.hub.db.clone();
                tokio::task::spawn_blocking(move || {
                    let _ = db.upsert_watch_checkpoint(
                        file_hash.as_deref(),
                        &key,
                        &title,
                        &app,
                        dur,
                        pos,
                        local_path.as_deref(),
                        &room_slug,
                        &partners,
                    );
                });
            }
        }

        // Offload SQLite checkpoint persistence onto spawn_blocking so Tokio workers never stall!
        "checkpoint" => {
            let (media_key, title, app, file_hash, dur, local_path, room_slug, partners, pos) = {
                let r = room_arc.read().await;
                let pos = val
                    .get("position_sec")
                    .and_then(|v| v.as_f64())
                    .unwrap_or_else(|| r.media.computed_position(now_ms));
                if r.media.media_key.is_empty() && r.media.title.is_empty() {
                    return false;
                }
                let key = if r.media.media_key.is_empty() {
                    format!("title:{}", r.media.title.to_lowercase())
                } else {
                    r.media.media_key.clone()
                };
                (
                    key,
                    if r.media.title.is_empty() {
                        "Untitled Media".to_string()
                    } else {
                        r.media.title.clone()
                    },
                    r.media.active_app.clone(),
                    r.media.file_hash.clone(),
                    r.media.duration_sec,
                    r.media
                        .host_media_info
                        .as_ref()
                        .map(|m| m.disk_path.to_string_lossy().to_string()),
                    r.slug.clone(),
                    r.participants
                        .values()
                        .map(|p| p.display_name.clone())
                        .collect::<Vec<_>>(),
                    pos,
                )
            };
            let db = state.hub.db.clone();
            tokio::task::spawn_blocking(move || {
                let _ = db.upsert_watch_checkpoint(
                    file_hash.as_deref(),
                    &media_key,
                    &title,
                    &app,
                    dur,
                    pos,
                    local_path.as_deref(),
                    &room_slug,
                    &partners,
                );
            });
        }

        // Twin-Play & Hybrid Source Binding (local_file | direct_url | host_stream | downloaded_local)
        "local_file_loaded" => {
            let mut r = room_arc.write().await;
            let source_kind = val
                .get("source_kind")
                .and_then(|v| v.as_str())
                .unwrap_or("local_file")
                .to_string();
            let info = LocalFileInfo {
                file_name: val
                    .get("file_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("movie.mp4")
                    .to_string(),
                size_bytes: val.get("size_bytes").and_then(|v| v.as_u64()).unwrap_or(0),
                file_hash: val
                    .get("file_hash")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                duration_sec: val.get("duration_sec").and_then(|v| v.as_f64()).unwrap_or(0.0),
                has_audio: val.get("has_audio").and_then(|v| v.as_bool()).unwrap_or(true),
                audio_warning: val
                    .get("audio_warning")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                source_kind,
            };

            if r.media.title.is_empty() && r.media.active_app == "twin_play" {
                r.media.title = info.file_name.clone();
                r.media.media_key = format!("file:{}", info.file_name.to_lowercase());
                if !info.file_hash.is_empty() {
                    r.media.file_hash = Some(info.file_hash.clone());
                }
                if info.duration_sec > 0.0 {
                    r.media.duration_sec = info.duration_sec;
                }
            } else if r.media.duration_sec <= 0.0 && info.duration_sec > 0.0 {
                r.media.duration_sec = info.duration_sec;
            }

            if let Some(p) = r.participants.get_mut(user_id) {
                p.local_file = Some(info.clone());
            }

            // Look up Watch Vault resume point!
            if !info.file_hash.is_empty() || !info.file_name.is_empty() {
                if let Ok(Some(resume)) = state.hub.db.find_resume_point(
                    if info.file_hash.is_empty() {
                        None
                    } else {
                        Some(info.file_hash.as_str())
                    },
                    Some(&format!("file:{}", info.file_name.to_lowercase())),
                ) {
                    if resume.position_sec > 5.0 {
                        r.broadcast_json(&json!({
                            "type": "resume_available",
                            "entry": resume
                        }));
                    }
                }
            }

            let file_match = r.compute_file_match();
            let mut delta = serde_json::Map::new();
            delta.insert("user_id".into(), json!(user_id));
            delta.insert("local_file".into(), json!(info));
            delta.insert("file_match".into(), json!(file_match));
            delta.insert("media_title".into(), json!(r.media.title));
            delta.insert("media_duration".into(), json!(r.media.duration_sec));
            r.broadcast_delta("source_delta", delta);
        }

        // Hardened Buffer-Hold ("Wait for Everyone") State Machine
        // - Anti-thrash 10s per-peer cooldown
        // - Explicit high-priority sync_event on BOTH hold and auto-resume
        // - Monotonic buffer_hold_nonce guards the 15s failsafe timer against stale unpauses
        "buffering_state" => {
            let buffering = val.get("buffering").and_then(|v| v.as_bool()).unwrap_or(false);
            let mut r = room_arc.write().await;
            let name = if let Some(p) = r.participants.get_mut(user_id) {
                p.is_buffering = buffering;
                p.display_name.clone()
            } else {
                return false;
            };

            // Emit tiny presence delta for seat buffering spinner
            let mut pdelta = serde_json::Map::new();
            pdelta.insert("user_id".into(), json!(user_id));
            pdelta.insert("is_buffering".into(), json!(buffering));
            r.broadcast_delta("presence_delta", pdelta);

            if buffering && r.media.playing && r.participants.len() > 1 && can_trigger_buffer_hold(&r, user_id) {
                r.last_buffer_hold_by_user.insert(user_id.to_string(), Instant::now());
                let pos = r.media.computed_position(now_ms);
                r.media.playing = false;
                r.media.paused_for_buffering = true;
                r.media.buffering_by = Some(name.clone());
                r.media.position_sec = pos;
                r.media.state_updated_at_ms = now_ms;
                r.buffer_hold_nonce = r.buffer_hold_nonce.wrapping_add(1);
                let my_nonce = r.buffer_hold_nonce;

                r.broadcast_high_priority(&json!({
                    "type": "sync_event",
                    "action": "buffer_hold",
                    "actor": name,
                    "actor_id": user_id,
                    "playing": false,
                    "paused_for_buffering": true,
                    "buffering_by": r.media.buffering_by,
                    "position_sec": pos,
                    "playback_rate": r.media.playback_rate,
                    "server_time_ms": now_ms
                }));

                // 15s failsafe auto-resume guarded by monotonic buffer_hold_nonce!
                let room_clone = Arc::clone(room_arc);
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(15)).await;
                    let mut rr = room_clone.write().await;
                    if rr.media.paused_for_buffering && rr.buffer_hold_nonce == my_nonce {
                        let t_now = Utc::now().timestamp_millis();
                        for p in rr.participants.values_mut() {
                            p.is_buffering = false;
                        }
                        rr.media.playing = true;
                        rr.clear_buffer_hold();
                        rr.media.state_updated_at_ms = t_now;
                        rr.broadcast_high_priority(&json!({
                            "type": "sync_event",
                            "action": "buffer_resume",
                            "actor": "Auto-resume",
                            "actor_id": "",
                            "playing": true,
                            "paused_for_buffering": false,
                            "buffering_by": null,
                            "position_sec": rr.media.position_sec,
                            "playback_rate": rr.media.playback_rate,
                            "server_time_ms": t_now
                        }));
                    }
                });
            } else if !buffering && r.media.paused_for_buffering {
                let still_buffering = r.participants.values().find(|p| p.is_buffering).map(|p| p.display_name.clone());
                if still_buffering.is_none() {
                    r.media.playing = true;
                    r.clear_buffer_hold();
                    r.media.state_updated_at_ms = now_ms;
                    r.broadcast_high_priority(&json!({
                        "type": "sync_event",
                        "action": "buffer_resume",
                        "actor": name,
                        "actor_id": user_id,
                        "playing": true,
                        "paused_for_buffering": false,
                        "buffering_by": null,
                        "position_sec": r.media.position_sec,
                        "playback_rate": r.media.playback_rate,
                        "server_time_ms": now_ms
                    }));
                } else {
                    r.media.buffering_by = still_buffering;
                }
            }
        }

        // Shared Subtitles (.srt/.vtt) — stored server-side & served via HTTP /subtitle.vtt!
        "subtitle_share" => {
            let mut r = room_arc.write().await;
            r.media.subtitle_name = val
                .get("name")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            r.subtitle_vtt = val
                .get("vtt")
                .and_then(|v| v.as_str())
                .filter(|s| s.len() < 1_500_000)
                .map(|s| s.to_string());
            r.media.subtitle_rev = r.media.subtitle_rev.saturating_add(1);
            r.media.subtitle_offset_sec = val
                .get("offset_sec")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            r.broadcast_snapshot();
        }

        "subtitle_offset" => {
            let mut r = room_arc.write().await;
            r.media.subtitle_offset_sec = val
                .get("offset_sec")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
                .clamp(-15.0, 15.0);
            r.broadcast_json(&json!({
                "type": "subtitle_offset_updated",
                "offset_sec": r.media.subtitle_offset_sec
            }));
        }

        // Clean 3-Activity Switcher ("twin_play" | "web_player" | "screen_share")
        "switch_app" => {
            let raw_app = val
                .get("app")
                .and_then(|v| v.as_str())
                .unwrap_or("twin_play");
            let app = match raw_app {
                "web_player" | "screen_share" | "twin_play" => raw_app.to_string(),
                _ => "twin_play".to_string(),
            };
            let mut r = room_arc.write().await;
            if !r.can_control_media(user_id) {
                return false;
            }
            r.clear_buffer_hold();
            r.media.active_app = app.clone();
            if let Some(url) = val.get("url").and_then(|v| v.as_str()) {
                r.media.media_url = url.to_string();
                r.media.media_key = if url.is_empty() {
                    String::new()
                } else {
                    format!("url:{url}")
                };
            } else if app == "twin_play" || app == "screen_share" {
                r.media.media_url.clear();
                r.media.playing = false;
            }
            if let Some(title) = val.get("title").and_then(|v| v.as_str()) {
                r.media.title = title.to_string();
            } else if app == "twin_play" && r.media.media_key.starts_with("url:") {
                r.media.title.clear();
                r.media.media_key.clear();
            }
            if app == "web_player" {
                r.media.playing = val.get("autoplay").and_then(|v| v.as_bool()).unwrap_or(false);
                r.media.position_sec = 0.0;
                r.media.state_updated_at_ms = now_ms;
            }
            r.broadcast_snapshot();
        }

        // Legacy virtual browser request -> gracefully guide users to Screen Share (with real audio!)
        "vbrowser_start" => {
            let r = room_arc.read().await;
            r.send_to_user(
                user_id,
                &json!({
                    "type": "toast",
                    "level": "info",
                    "message": "Use Screen Share to watch websites together with full audio and zero browser crashes."
                }),
            );
        }

        // Collaborative Up-Next Queue
        "queue_add" => {
            let title = val.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled");
            let url = val.get("url").and_then(|v| v.as_str()).unwrap_or("");
            let mtype = val.get("media_type").and_then(|v| v.as_str()).unwrap_or("youtube");
            if !url.is_empty() {
                let r = room_arc.read().await;
                let added_by = r
                    .participants
                    .get(user_id)
                    .map(|p| p.display_name.clone())
                    .unwrap_or_else(|| "Guest".to_string());
                let _ = state.hub.db.add_queue_item(room_id, title, url, mtype, &added_by);
                r.broadcast_json(&json!({
                    "type": "queue_updated",
                    "queue": state.hub.get_queue(room_id)
                }));
            }
        }

        "queue_vote" => {
            if let Some(id) = val.get("id").and_then(|v| v.as_i64()) {
                let _ = state.hub.db.vote_queue_item(id);
                let r = room_arc.read().await;
                r.broadcast_json(&json!({
                    "type": "queue_updated",
                    "queue": state.hub.get_queue(room_id)
                }));
            }
        }

        "queue_remove" => {
            if let Some(id) = val.get("id").and_then(|v| v.as_i64()) {
                let _ = state.hub.db.remove_queue_item(id);
                let r = room_arc.read().await;
                r.broadcast_json(&json!({
                    "type": "queue_updated",
                    "queue": state.hub.get_queue(room_id)
                }));
            }
        }

        // Theater Seat Selection / Step Away (slim delta < 200 bytes!)
        "seat_action" => {
            let mut r = room_arc.write().await;
            let action = val.get("action").and_then(|v| v.as_str()).unwrap_or("");
            let mut updated_seat: Option<usize> = None;
            let mut changed = false;
            match action {
                "take" => {
                    if r.seats_locked && !r.is_mod_or_host(user_id) {
                        return false;
                    }
                    let requested = val.get("seat_index").and_then(|v| v.as_u64()).map(|n| n as usize);
                    let target_seat = match requested {
                        Some(idx) if r.seat_is_free(idx, user_id) => Some(idx),
                        _ => r.first_free_seat(),
                    };
                    if let Some(p) = r.participants.get_mut(user_id) {
                        p.seat_index = target_seat;
                        updated_seat = target_seat;
                        changed = true;
                    }
                }
                "leave" => {
                    if let Some(p) = r.participants.get_mut(user_id) {
                        p.seat_index = None;
                        p.mic_muted = true;
                        p.cam_on = false;
                        updated_seat = None;
                        changed = true;
                    }
                }
                _ => {}
            }
            if changed {
                let mut delta = serde_json::Map::new();
                delta.insert("user_id".into(), json!(user_id));
                delta.insert("seat_index".into(), json!(updated_seat));
                if action == "leave" {
                    delta.insert("mic_muted".into(), json!(true));
                    delta.insert("cam_on".into(), json!(false));
                }
                r.broadcast_delta("seat_delta", delta);
            }
        }

        "dismiss_disconnected" => {
            if let Some(target) = val.get("user_id").and_then(|v| v.as_str()) {
                let mut r = room_arc.write().await;
                if r.disconnected_peers.remove(target).is_some() {
                    r.broadcast_snapshot();
                }
            }
        }

        // Presence & Profile Updates (slim delta < 300 bytes; binary avatar cached off-band!)
        "media_presence" => {
            let incoming_avatar_url = val
                .get("avatar_data_url")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let new_avatar_rev = match incoming_avatar_url.as_deref() {
                Some("") => {
                    avatar_cache().write().await.remove(user_id);
                    Some(None)
                }
                Some(data) if data.starts_with("data:image/") && data.len() <= 120_000 => {
                    Some(cache_avatar_from_data_url(user_id, data).await)
                }
                _ => None,
            };

            let mut db_profile_to_save: Option<ProfileRecord> = None;
            {
                let mut r = room_arc.write().await;
                let mut delta = serde_json::Map::new();
                delta.insert("user_id".into(), json!(user_id));

                if let Some(p) = r.participants.get_mut(user_id) {
                    if let Some(v) = val.get("mic_muted").and_then(|v| v.as_bool()) {
                        p.mic_muted = v;
                        delta.insert("mic_muted".into(), json!(v));
                    }
                    if let Some(v) = val.get("cam_on").and_then(|v| v.as_bool()) {
                        p.cam_on = v;
                        delta.insert("cam_on".into(), json!(v));
                    }
                    if let Some(v) = val.get("deafened").and_then(|v| v.as_bool()) {
                        p.deafened = v;
                        delta.insert("deafened".into(), json!(v));
                    }
                    if let Some(v) = val.get("screen_sharing").and_then(|v| v.as_bool()) {
                        p.screen_sharing = v;
                        delta.insert("screen_sharing".into(), json!(v));
                    }
                    if let Some(v) = val.get("status_text").and_then(|v| v.as_str()) {
                        p.status_text = v.chars().take(60).collect();
                        delta.insert("status_text".into(), json!(p.status_text));
                    }
                    if let Some(v) = val.get("display_name").and_then(|v| v.as_str()) {
                        if !v.trim().is_empty() {
                            p.display_name = v.trim().chars().take(32).collect();
                            delta.insert("display_name".into(), json!(p.display_name));
                        }
                    }
                    if let Some(v) = val.get("avatar_color").and_then(|v| v.as_str()) {
                        p.avatar_color = v.to_string();
                        delta.insert("avatar_color".into(), json!(p.avatar_color));
                    }
                    if let Some(rev_opt) = new_avatar_rev {
                        p.avatar_rev = rev_opt.clone();
                        delta.insert("avatar_rev".into(), json!(rev_opt));
                    }

                    let touched_profile = val.get("display_name").is_some()
                        || val.get("avatar_color").is_some()
                        || incoming_avatar_url.is_some()
                        || val.get("status_text").is_some();
                    if touched_profile && !p.display_name.starts_with("Viewer ") {
                        let now_ts = Utc::now().timestamp();
                        db_profile_to_save = Some(ProfileRecord {
                            token: if is_local {
                                "host_local".to_string()
                            } else {
                                p.user_id.clone()
                            },
                            user_id: p.user_id.clone(),
                            display_name: p.display_name.clone(),
                            avatar_color: p.avatar_color.clone(),
                            avatar_data_url: incoming_avatar_url
                                .filter(|s| s.starts_with("data:image/") && s.len() <= 120_000),
                            status_text: p.status_text.clone(),
                            created_at: now_ts,
                            last_seen: now_ts,
                        });
                    }
                }
                if delta.len() > 1 {
                    r.broadcast_delta("presence_delta", delta);
                }
            }

            if let Some(mut rec) = db_profile_to_save {
                let db = state.hub.db.clone();
                let preserve_existing_avatar = val.get("avatar_data_url").is_none();
                tokio::task::spawn_blocking(move || {
                    if preserve_existing_avatar {
                        if let Ok(Some(old)) = db.get_profile_by_user_id(&rec.user_id) {
                            rec.avatar_data_url = old.avatar_data_url;
                        }
                    }
                    let _ = db.upsert_profile(&rec);
                });
            }
        }

        "request_pause" => {
            let r = room_arc.read().await;
            let name = r
                .participants
                .get(user_id)
                .map(|p| p.display_name.clone())
                .unwrap_or_else(|| "Viewer".to_string());
            r.broadcast_json(&json!({
                "type": "pause_requested",
                "from": name,
                "message": format!("{name} asked for a quick pause!")
            }));
        }

        // Lightweight Typing Indicator (< 80 bytes, zero DB writes!)
        "typing" => {
            let is_typing = val.get("is_typing").and_then(|v| v.as_bool()).unwrap_or(false);
            let r = room_arc.read().await;
            if let Some(p) = r.participants.get(user_id) {
                r.broadcast_except(
                    user_id,
                    &json!({
                        "type": "peer_typing",
                        "user_id": user_id,
                        "display_name": p.display_name,
                        "is_typing": is_typing
                    }),
                );
            }
        }

        // Chat & Seat-Anchored Reactions
        "chat_send" => {
            let content = val
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if content.is_empty() || content.len() > 2000 {
                return false;
            }
            let reply_to = val.get("reply_to").and_then(|v| v.as_i64());
            let media_ts = val.get("media_timestamp").and_then(|v| v.as_f64());
            let r = room_arc.read().await;
            let (sname, scolor) = r
                .participants
                .get(user_id)
                .map(|p| (p.display_name.clone(), p.avatar_color.clone()))
                .unwrap_or_else(|| ("Guest".to_string(), "#94A3B8".to_string()));
            if let Ok(rec) = state
                .hub
                .db
                .append_chat(room_id, user_id, &sname, &scolor, content, reply_to, media_ts)
            {
                r.broadcast_json(&json!({
                    "type": "chat_message",
                    "message": rec
                }));
            }
        }

        "reaction" => {
            let r = room_arc.read().await;
            let emoji = val.get("emoji").and_then(|v| v.as_str()).unwrap_or("✨");
            let (name, seat_index) = r
                .participants
                .get(user_id)
                .map(|p| (p.display_name.clone(), p.seat_index))
                .unwrap_or_default();
            r.broadcast_json(&json!({
                "type": "reaction",
                "user_id": user_id,
                "seat_index": seat_index,
                "emoji": emoji,
                "from": name
            }));
        }

        // Room Settings & Exact Seat Count (1..=20 with shrink compaction!)
        "room_settings" => {
            let mut r = room_arc.write().await;
            if !r.is_mod_or_host(user_id) && !is_local {
                return false;
            }
            if let Some(env) = val.get("environment").and_then(|v| v.as_str()) {
                r.environment = normalize_environment(env);
            }
            if let Some(mode) = val.get("control_mode").and_then(|v| v.as_str()) {
                r.control_mode = mode.to_string();
            }
            if let Some(seats) = val.get("seat_count").and_then(|v| v.as_u64()) {
                r.set_seat_count(seats as usize);
            }
            if let Some(locked) = val.get("seats_locked").and_then(|v| v.as_bool()) {
                r.seats_locked = locked;
            }
            if let Some(knock) = val.get("knock_required").and_then(|v| v.as_bool()) {
                r.knock_required = knock;
            }
            if let Some(vis) = val.get("visibility").and_then(|v| v.as_str()) {
                r.visibility = if vis == "public" {
                    "public".to_string()
                } else {
                    "private".to_string()
                };
            }
            if let Some(name) = val.get("name").and_then(|v| v.as_str()) {
                if !name.trim().is_empty() {
                    r.name = name.trim().chars().take(50).collect();
                }
            }
            if let Some(pw) = val.get("password").and_then(|v| v.as_str()) {
                r.password_hash = if pw.trim().is_empty() {
                    None
                } else {
                    Some(hash_password(pw.trim()))
                };
            }
            r.persistent = true;
            let _ = state.hub.db.upsert_room(&r.to_record());
            r.broadcast_snapshot();
        }

        "mod_action" => {
            let mut r = room_arc.write().await;
            if !r.is_mod_or_host(user_id) && !is_local {
                return false;
            }
            let action = val.get("action").and_then(|v| v.as_str()).unwrap_or("");
            let target = val.get("target_user_id").and_then(|v| v.as_str()).unwrap_or("");

            match action {
                "promote_mod" => {
                    if let Some(p) = r.participants.get_mut(target) {
                        p.role = RoomRole::Mod;
                    }
                }
                "demote_member" => {
                    if let Some(p) = r.participants.get_mut(target) {
                        if p.role != RoomRole::Host {
                            p.role = RoomRole::Member;
                        }
                    }
                }
                "pass_host" => {
                    if r.participants.get(user_id).map(|p| p.role) == Some(RoomRole::Host)
                        && r.participants.contains_key(target)
                    {
                        if let Some(old) = r.participants.get_mut(user_id) {
                            old.role = RoomRole::Mod;
                        }
                        if let Some(new_h) = r.participants.get_mut(target) {
                            new_h.role = RoomRole::Host;
                        }
                    }
                }
                "force_mute" => {
                    if let Some(p) = r.participants.get_mut(target) {
                        p.mic_muted = true;
                    }
                    r.send_to_user_priority(target, &json!({ "type": "force_muted" }), true);
                }
                "unseat" => {
                    if let Some(p) = r.participants.get_mut(target) {
                        p.seat_index = None;
                        p.mic_muted = true;
                        p.cam_on = false;
                    }
                }
                "kick" => {
                    r.send_to_user_priority(
                        target,
                        &json!({ "type": "kicked", "message": "You were removed from the room by a moderator." }),
                        true,
                    );
                    r.participants.remove(target);
                }
                "ban" => {
                    let target_ip = r.participants.get(target).and_then(|p| p.ip_hash.clone());
                    let _ = state
                        .hub
                        .db
                        .ban_user(&r.id, target, target_ip.as_deref(), "Moderator ban");
                    r.send_to_user_priority(
                        target,
                        &json!({ "type": "kicked", "message": "You were banned from this room." }),
                        true,
                    );
                    r.participants.remove(target);
                }
                "clear_chat" => {
                    let _ = state.hub.db.clear_room_chat(&r.id);
                    r.broadcast_json(&json!({ "type": "chat_cleared" }));
                }
                "approve_knock" => {
                    if let Some(k) = r.pending_knocks.remove(target) {
                        r.approved_users.insert(k.user_id.clone());
                        r.send_to_user_priority(
                            &k.user_id,
                            &json!({ "type": "knock_approved", "message": "Host let you in! Joining…" }),
                            true,
                        );
                    }
                }
                "deny_knock" => {
                    if let Some(k) = r.pending_knocks.remove(target) {
                        r.send_to_user_priority(
                            &k.user_id,
                            &json!({ "type": "knock_denied", "message": "Host declined the knock request." }),
                            true,
                        );
                    }
                }
                _ => {}
            }
            r.broadcast_snapshot();
        }

        // Direct WebRTC Mesh Signaling (Voice, Cam, Screen Share with semantic track_meta & P2P Backup)
        "webrtc_signal" => {
            if let Some(target) = val.get("target_user_id").and_then(|v| v.as_str()) {
                let r = room_arc.read().await;
                r.send_to_user_priority(
                    target,
                    &json!({
                        "type": "webrtc_signal",
                        "from_user_id": user_id,
                        "signal": val.get("signal").cloned().unwrap_or(Value::Null)
                    }),
                    true,
                );
            }
        }

        _ => {}
    }

    false
}

async fn static_handler(uri: Uri, headers: HeaderMap) -> Response {
    let raw_path = uri.path().trim_start_matches('/');
    let path = if raw_path.is_empty() { "index.html" } else { raw_path };

    let asset = WebAssets::get(path).or_else(|| {
        if !path.contains('.') {
            WebAssets::get("index.html")
        } else {
            None
        }
    });

    match asset {
        Some(content) => {
            let resolved_path = if WebAssets::get(path).is_some() {
                path
            } else {
                "index.html"
            };
            let mime = mime_guess::from_path(resolved_path).first_or_octet_stream();

            let cache = if path.starts_with("assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            };

            let accepts_gzip = headers
                .get(header::ACCEPT_ENCODING)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.contains("gzip"))
                .unwrap_or(false);
            let compressible = matches!(
                resolved_path.rsplit('.').next().unwrap_or(""),
                "js" | "css" | "html" | "svg" | "json"
            );

            let raw_bytes = content.data.into_owned();
            if accepts_gzip && compressible && raw_bytes.len() > 1024 {
                use flate2::write::GzEncoder;
                use flate2::Compression;
                use std::io::Write;
                let mut enc =
                    GzEncoder::new(Vec::with_capacity(raw_bytes.len() / 3), Compression::fast());
                if enc.write_all(&raw_bytes).is_ok() {
                    if let Ok(gz) = enc.finish() {
                        return Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, mime.as_ref())
                            .header(header::CONTENT_ENCODING, "gzip")
                            .header(header::VARY, "Accept-Encoding")
                            .header(header::CACHE_CONTROL, cache)
                            .header("X-Content-Type-Options", HeaderValue::from_static("nosniff"))
                            .header(
                                "Referrer-Policy",
                                HeaderValue::from_static("strict-origin-when-cross-origin"),
                            )
                            .body(axum::body::Body::from(gz))
                            .unwrap();
                    }
                }
            }

            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, mime.as_ref())
                .header(header::CACHE_CONTROL, cache)
                .header("X-Content-Type-Options", HeaderValue::from_static("nosniff"))
                .header(
                    "Referrer-Policy",
                    HeaderValue::from_static("strict-origin-when-cross-origin"),
                )
                .body(axum::body::Body::from(raw_bytes))
                .unwrap()
        }
        None => (StatusCode::NOT_FOUND, "Not found").into_response(),
    }
}

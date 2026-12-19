pub mod media_helper;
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
    IptvChannel, KnockRequest, LocalFileInfo, Participant, PollOption, RoomHub, RoomPoll,
    RoomRole, WhiteboardStroke,
};
use crate::server::virtual_browser::{VBrowserInput, VirtualBrowserSession};
use crate::tunnel::{TunnelStatus, TunnelSupervisor};
use crate::updater;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Multipart, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use rust_embed::RustEmbed;
use serde::Deserialize;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio::sync::RwLock;
use uuid::Uuid;

#[derive(RustEmbed)]
#[folder = "web/dist"]
struct WebAssets;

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
        .route("/api/rooms/{slug}/drops", get(api_list_drops))
        .route("/api/rooms/{slug}/upload", post(api_upload_drop))
        .route("/api/rooms/{slug}/transfers", get(api_list_transfers))
        .route("/api/rooms/{slug}/transfer/init", post(api_transfer_init))
        .route("/api/rooms/{slug}/transfer/{id}/status", get(api_transfer_status))
        .route("/api/rooms/{slug}/transfer/{id}/chunk", post(api_transfer_chunk))
        .route("/api/rooms/{slug}/transfer/{id}/complete", post(api_transfer_complete))
        .route("/api/drops/{id}", get(api_download_drop))
        .route("/api/history", get(api_history))
        .route("/api/history/{id}", delete(api_delete_history))
        .route("/api/resume", get(api_find_resume))
        .route("/api/bookmarks", get(api_list_bookmarks).post(api_add_bookmark))
        .route("/api/bookmarks/{id}", delete(api_delete_bookmark))
        .route("/api/profile", get(api_get_profile).post(api_save_profile))
        .route("/api/profiles", get(api_list_profiles))
        .route("/api/profiles/{user_id}", delete(api_delete_profile))
        .route("/api/friends", get(api_list_friends).post(api_add_friend))
        .route("/api/friends/{owner}/{friend}", delete(api_remove_friend))
        .route("/api/qr", get(api_qr_svg))
        .route("/api/tunnel/rotate", post(api_tunnel_rotate))
        .route("/api/tunnel/mode", post(api_tunnel_mode))
        .route("/api/rendezvous/status", get(api_rendezvous_status))
        .route("/api/rendezvous/configure", post(api_rendezvous_configure))
        .route("/api/rendezvous/resolve", post(api_rendezvous_resolve))
        .route("/api/media/register", post(api_register_host_media))
        .route("/api/movies-folder", get(api_list_movies_folder))
        .route("/api/movies-folder/open", post(api_open_movies_folder))
        .route("/api/youtube/search", get(api_youtube_search))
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
        "vbrowser_available": true,
        "ffmpeg_available": which_ffmpeg()
    }))
}

fn which_ffmpeg() -> bool {
    std::process::Command::new("ffmpeg")
        .arg("-version")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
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
                return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Cannot create file" }))).into_response();
            };

            let mut total: u64 = 0;
            const MAX_DROP_BYTES: u64 = 250 * 1024 * 1024; // 250 MB cap per room drop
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
                    return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Write failed" }))).into_response();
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
        None => (StatusCode::NOT_FOUND, Json(json!({ "error": "Transfer not found" }))).into_response(),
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

async fn api_transfer_complete(
    State(state): State<AppState>,
    Path((slug, id)): Path<(String, String)>,
) -> impl IntoResponse {
    match state.hub.media_registry.complete_movie_transfer(&id).await {
        Ok((sess, entry)) => {
            state
                .hub
                .set_host_selected_movie(&slug, entry.clone(), None)
                .await;
            let room = state.hub.get_or_create_room(&slug).await;
            room.read().await.broadcast_json(&json!({
                "type": "toast",
                "level": "ok",
                "message": format!("{} finished sending \"{}\" — Ready for zero-buffer Twin-Play!", sess.sender_name, sess.file_name)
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
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "Host computer only" }))).into_response();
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

    // Automatically start the free Internet tunnel if it isn't already running (so users NEVER get stuck offline!)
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
            .wait_for_ready_url(std::time::Duration::from_secs(18))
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

    // Fallback if tunnel is still warming up or user has no internet access at all
    Json(json!({
        "ok": true,
        "pending": true,
        "status": {
            "enabled": true,
            "party_name": req.party_name.trim(),
            "relay_used": "Connecting",
            "active_relays": [],
            "state": "pending",
            "message": "Saved! Your Internet link is still connecting — it will publish automatically as soon as it's ready. Meanwhile, your Same Wi-Fi link above works right now.",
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
    Json(json!({ "profile": prof }))
}

async fn api_list_profiles(State(state): State<AppState>) -> impl IntoResponse {
    let profiles = state.hub.db.list_recent_profiles(16).unwrap_or_default();
    let list: Vec<Value> = profiles
        .into_iter()
        .map(|p| {
            json!({
                "user_id": p.user_id,
                "display_name": p.display_name,
                "avatar_color": p.avatar_color,
                "avatar_data_url": p.avatar_data_url,
                "status_text": p.status_text,
                "is_host": p.token == "host_local",
                "last_seen": p.last_seen
            })
        })
        .collect();
    Json(json!({ "profiles": list }))
}

async fn api_delete_profile(
    State(state): State<AppState>,
    Path(user_id): Path<String>,
) -> impl IntoResponse {
    let _ = state.hub.db.delete_profile_by_user_id(&user_id);
    Json(json!({ "ok": true }))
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
    let prof = ProfileRecord {
        token: tok,
        user_id: req.user_id,
        display_name: clean_name,
        avatar_color: req.avatar_color,
        avatar_data_url: req
            .avatar_data_url
            .filter(|s| s.starts_with("data:image/") && s.len() <= 120_000),
        status_text: req.status_text.unwrap_or_default().chars().take(60).collect(),
        created_at: now,
        last_seen: now,
    };
    let _ = state.hub.db.upsert_profile(&prof);
    Json(json!({ "profile": prof })).into_response()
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
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "Host computer only" }))).into_response();
    }
    state.tunnel.rotate().await;
    Json(json!({ "ok": true, "message": "Rotating Cloudflare tunnel..." })).into_response()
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
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "Host computer only" }))).into_response();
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
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "Host computer only" }))).into_response();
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
    let mut files = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&dir) {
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
            files.push(json!({
                "file_name": file_name,
                "path": path.display().to_string(),
                "size_bytes": size_bytes
            }));
        }
    }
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
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "Host computer only" }))).into_response();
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
                            .unwrap_or("LIVE")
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
        "official movie trailers 2025 2026"
    } else {
        trimmed
    };
    let encoded = url_encode_query(q);
    let url = format!("https://www.youtube.com/results?search_query={encoded}");

    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36")
        .build()
    {
        Ok(c) => c,
        Err(e) => return Json(json!({ "results": [], "error": e.to_string() })).into_response(),
    };

    let mut results = Vec::new();
    let mut last_err = String::from("Could not read YouTube search results right now.");
    for _attempt in 0..2 {
        let resp = match client
            .get(&url)
            .header("Accept-Language", "en-US,en;q=0.9")
            .header("Cookie", "CONSENT=YES+cb.20210328-17-p0.en+FX+667")
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                last_err = format!("Search unreachable: {e}");
                continue;
            }
        };

        let html = match resp.text().await {
            Ok(t) => t,
            Err(e) => {
                last_err = e.to_string();
                continue;
            }
        };

        let json_str = ["var ytInitialData = ", "window[\"ytInitialData\"] = ", "ytInitialData = "]
            .iter()
            .find_map(|marker| {
                let idx = html.find(marker)?;
                let rest = &html[idx + marker.len()..];
                let end = rest.find(";</script>").or_else(|| rest.find(";\n"))?;
                Some(&rest[..end])
            });

        let Some(raw_json) = json_str else {
            last_err = "Could not read YouTube search results right now.".to_string();
            continue;
        };

        let Ok(parsed) = serde_json::from_str::<Value>(raw_json) else {
            last_err = "YouTube search response format changed.".to_string();
            continue;
        };

        let mut seen = std::collections::HashSet::new();
        collect_yt_videos(&parsed, &mut results, &mut seen);
        if !results.is_empty() {
            return Json(json!({ "query": q, "results": results })).into_response();
        }
    }

    Json(json!({ "query": q, "results": results, "error": last_err })).into_response()
}

#[derive(Deserialize)]
struct YouTubeResolveQuery {
    id: String,
}

async fn api_youtube_resolve(Query(q): Query<YouTubeResolveQuery>) -> impl IntoResponse {
    let vid = q.id.trim();
    match yt_stream::resolve_youtube_stream(vid).await {
        Ok(entry) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "video_id": vid,
                "title": entry.title,
                "stream_url": format!("/api/youtube/stream/{vid}")
            })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

async fn api_youtube_stream(
    Path(id): Path<String>,
    headers: HeaderMap,
) -> impl IntoResponse {
    yt_stream::proxy_youtube_stream(id.trim(), &headers).await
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
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "Host computer only" }))).into_response();
    }
    match updater::check_for_update().await {
        Ok(Some(info)) => match updater::apply_update(&info).await {
            Ok(_) => Json(json!({
                "ok": true,
                "version": info.latest_version,
                "message": format!("Updated to v{}! Close and reopen KinoSync to launch the new version.", info.latest_version)
            }))
            .into_response(),
            Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e }))).into_response(),
        },
        Ok(None) => Json(json!({ "ok": true, "message": format!("Already up to date (v{APP_VERSION}).") })).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

async fn api_shutdown(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !is_local_request(&headers, addr) {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "Host computer only" }))).into_response();
    }
    let notify = Arc::clone(&state.shutdown);
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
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
        return (StatusCode::NOT_FOUND, "Stream token expired").into_response();
    };
    serve_range_file(&entry.disk_path, &entry.mime_type, &headers, None).await
}

async fn media_download_raw(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(entry) = state.hub.media_registry.get_host_file(&token) else {
        return (StatusCode::NOT_FOUND, "Download token expired").into_response();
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
        return (StatusCode::NOT_FOUND, "Stream token expired").into_response();
    };
    let quality = q.quality.as_deref().unwrap_or("native");
    stream_ffmpeg_remux(&entry.disk_path, q.start.unwrap_or(0.0), quality).await
}

async fn media_extract_sub(
    State(state): State<AppState>,
    Path((token, idx)): Path<(String, usize)>,
) -> Response {
    let Some(entry) = state.hub.media_registry.get_host_file(&token) else {
        return (StatusCode::NOT_FOUND, "Stream token expired").into_response();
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
        .unwrap_or_else(|| if is_local { "#E5A93C".to_string() } else { "#34D399".to_string() });

    ws.on_upgrade(move |socket| {
        handle_ws_connection(socket, state, slug, user_id, display_name, color, is_local, ip_hash)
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
    let room_arc = state.hub.get_or_create_room(&slug).await;
    let (mut ws_tx, mut ws_rx) = socket.split();

    // Check ban & knock-to-join gate
    let (room_id, mut rx, knocked) = {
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
            (r.id.clone(), r.tx.subscribe(), true)
        } else {
            let role = if is_local || r.participants.is_empty() {
                RoomRole::Host
            } else {
                RoomRole::Member
            };
            let seat = if !r.seats_locked {
                r.first_free_seat()
            } else {
                None
            };
            let prev_disconnected = r.disconnected_peers.remove(&user_id);
            let saved_prof = state
                .hub
                .db
                .get_profile_by_user_id(&user_id)
                .ok()
                .flatten();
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
            let carried_avatar = prev_disconnected
                .as_ref()
                .and_then(|d| d.avatar_data_url.clone())
                .or_else(|| saved_prof.as_ref().and_then(|p| p.avatar_data_url.clone()));
            let final_status = saved_prof
                .as_ref()
                .map(|p| p.status_text.clone())
                .unwrap_or_default();
            r.participants.insert(
                user_id.clone(),
                Participant {
                    user_id: user_id.clone(),
                    display_name: final_name.clone(),
                    avatar_color: final_color,
                    avatar_data_url: carried_avatar,
                    status_text: final_status,
                    role,
                    seat_index: seat,
                    mic_muted: true,
                    cam_on: false,
                    deafened: false,
                    screen_sharing: false,
                    is_buffering: false,
                    ready_for_countdown: false,
                    rtt_ms: 0,
                    local_file: None,
                    ip_hash: Some(ip_hash.clone()),
                },
            );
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
                        "drops": state.hub.media_registry.list_room_drops(&slug),
                        "tunnel_url": state.tunnel.current_url()
                    })
                    .to_string()
                    .into(),
                ))
                .await;
            r.broadcast_except(
                &user_id,
                &json!({
                    "type": "peer_joined",
                    "user_id": user_id,
                    "display_name": display_name,
                    "reconnected": prev_disconnected.is_some()
                }),
            );
            if prev_disconnected.is_some() {
                r.broadcast_except(
                    &user_id,
                    &json!({
                        "type": "toast",
                        "level": "ok",
                        "message": format!("{display_name} is back online!")
                    }),
                );
            }
            r.broadcast_snapshot();
            (r.id.clone(), rx, false)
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
    }

    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel::<Message>(128);
    let uid_for_fwd = user_id.clone();
    let fwd_task = tokio::spawn(async move {
        while let Ok(bcast) = rx.recv().await {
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
            if out_tx.send(Message::Text(bcast.payload.into())).await.is_err() {
                break;
            }
        }
    });

    let write_task = tokio::spawn(async move {
        let mut keepalive = tokio::time::interval(std::time::Duration::from_secs(20));
        keepalive.tick().await;
        loop {
            tokio::select! {
                maybe_msg = out_rx.recv() => {
                    let Some(msg) = maybe_msg else { break; };
                    if ws_tx.send(msg).await.is_err() {
                        break;
                    }
                }
                _ = keepalive.tick() => {
                    // Native WebSocket Ping keeps Cloudflare proxies from dropping idle connections!
                    if ws_tx.send(Message::Ping(bytes::Bytes::from_static(b"ks"))).await.is_err() {
                        break;
                    }
                }
            }
        }
    });

    while let Some(Ok(msg)) = ws_rx.next().await {
        match msg {
            Message::Text(txt) => {
                if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                    let should_close = handle_client_event(
                        &state,
                        &room_arc,
                        &room_id,
                        &slug,
                        &user_id,
                        &ip_hash,
                        is_local,
                        val,
                    )
                    .await;
                    if should_close {
                        break;
                    }
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    fwd_task.abort();
    write_task.abort();
    state
        .hub
        .handle_participant_disconnect(&slug, &user_id)
        .await;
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
    val: Value,
) -> bool {
    let ev_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let now_ms = Utc::now().timestamp_millis();

    match ev_type {
        "ping" => {
            let client_ts = val.get("client_ts").and_then(|v| v.as_i64()).unwrap_or(0);
            let rtt = val.get("last_rtt_ms").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let mut r = room_arc.write().await;
            let mut rtt_updated = false;
            if let Some(p) = r.participants.get_mut(user_id) {
                if rtt > 0 {
                    p.rtt_ms = rtt;
                    rtt_updated = true;
                }
            }
            r.send_to_user(
                user_id,
                &json!({
                    "type": "pong",
                    "client_ts": client_ts,
                    "server_ts": now_ms
                }),
            );
            if rtt_updated {
                r.broadcast_json(&json!({
                    "type": "peer_rtt",
                    "user_id": user_id,
                    "rtt_ms": rtt
                }));
            }
        }

        // Media Playback Sync (Play / Pause / Seek / Rate / Load)
        "sync_control" => {
            let mut r = room_arc.write().await;
            if !r.can_control_media(user_id) {
                r.send_to_user(
                    user_id,
                    &json!({ "type": "toast", "level": "warn", "message": "Playback controls are locked to Host/Mods. Use Request Pause!" }),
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
                    r.media.position_sec = pos.max(0.0);
                    r.media.state_updated_at_ms = now_ms;
                    r.break_ends_at_ms = None;
                    r.break_label = None;
                }
                "pause" => {
                    r.media.playing = false;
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

            let _ = state.hub.persist_checkpoint(&r, r.media.position_sec);

            r.broadcast_json(&json!({
                "type": "sync_event",
                "action": action,
                "actor": actor,
                "actor_id": user_id,
                "playing": r.media.playing,
                "position_sec": r.media.position_sec,
                "playback_rate": r.media.playback_rate,
                "server_time_ms": now_ms
            }));
        }

        "checkpoint" => {
            let r = room_arc.read().await;
            let pos = val
                .get("position_sec")
                .and_then(|v| v.as_f64())
                .unwrap_or_else(|| r.media.computed_position(now_ms));
            let _ = state.hub.persist_checkpoint(&r, pos);
        }

        // Twin-Play Local Movie File Selection & Verification
        "local_file_loaded" => {
            let mut r = room_arc.write().await;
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
            };

            if r.media.title.is_empty() || r.media.active_app == "twin_play" {
                r.media.active_app = "twin_play".to_string();
                r.media.title = info.file_name.clone();
                r.media.media_key = format!("file:{}", info.file_name.to_lowercase());
                if !info.file_hash.is_empty() {
                    r.media.file_hash = Some(info.file_hash.clone());
                }
                if info.duration_sec > 0.0 {
                    r.media.duration_sec = info.duration_sec;
                }
            }

            if let Some(p) = r.participants.get_mut(user_id) {
                p.local_file = Some(info.clone());
            }

            // Look up saved Watch Vault resume point!
            if let Ok(Some(resume)) = state
                .hub
                .db
                .find_resume_point(Some(&info.file_hash), Some(&format!("file:{}", info.file_name.to_lowercase())))
            {
                if resume.position_sec > 5.0 {
                    r.broadcast_json(&json!({
                        "type": "resume_available",
                        "entry": resume
                    }));
                }
            }
            r.broadcast_snapshot();
        }

        // Buffer-Hold ("Wait for Everyone")
        "buffering_state" => {
            let buffering = val.get("buffering").and_then(|v| v.as_bool()).unwrap_or(false);
            let mut r = room_arc.write().await;
            let mut name = String::new();
            if let Some(p) = r.participants.get_mut(user_id) {
                p.is_buffering = buffering;
                name = p.display_name.clone();
            }
            if buffering && r.media.playing {
                let pos = r.media.computed_position(now_ms);
                r.media.playing = false;
                r.media.position_sec = pos;
                r.media.state_updated_at_ms = now_ms;
                r.broadcast_json(&json!({
                    "type": "toast",
                    "level": "info",
                    "message": format!("Holding playback while {name} buffers…")
                }));
            }
            r.broadcast_snapshot();
        }

        // Shared Subtitles (.srt/.vtt) + Live Timing Offset
        "subtitle_share" => {
            let mut r = room_arc.write().await;
            r.media.subtitle_name = val
                .get("name")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            r.media.subtitle_vtt = val
                .get("vtt")
                .and_then(|v| v.as_str())
                .filter(|s| s.len() < 1_500_000)
                .map(|s| s.to_string());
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

        // App Launcher Switcher (All 11 Non-Game Kosmi Apps!)
        "switch_app" => {
            let app = val
                .get("app")
                .and_then(|v| v.as_str())
                .unwrap_or("twin_play")
                .to_string();
            let mut r = room_arc.write().await;
            if !r.can_control_media(user_id) {
                return false;
            }
            // Terminate Virtual Browser immediately if switching away (Zero Idle RAM!)
            if app != "virtual_browser" {
                if let Some(vb) = r.vbrowser.take() {
                    tokio::spawn(async move {
                        vb.stop().await;
                    });
                }
            }
            r.media.active_app = app.clone();
            if let Some(url) = val.get("url").and_then(|v| v.as_str()) {
                r.media.media_url = url.to_string();
                r.media.media_key = if url.is_empty() {
                    String::new()
                } else {
                    format!("url:{url}")
                };
            } else if app == "twin_play" || app == "lounge" || app == "whiteboard" || app == "screen_share" || app == "coworking" || app == "files" {
                r.media.media_url.clear();
                r.media.playing = false;
            }
            if let Some(title) = val.get("title").and_then(|v| v.as_str()) {
                r.media.title = title.to_string();
            } else if app == "twin_play" && r.media.media_key.starts_with("url:") {
                r.media.title.clear();
                r.media.media_key.clear();
            }
            if app == "web_player" || app == "iptv" || app == "jukebox" || app == "host_stream" {
                r.media.playing = val.get("autoplay").and_then(|v| v.as_bool()).unwrap_or(false);
                r.media.position_sec = 0.0;
                r.media.state_updated_at_ms = now_ms;
            }
            r.broadcast_snapshot();
        }

        // Virtual Browser (On-Demand Chromium CDP Co-Browsing!)
        "vbrowser_start" => {
            let start_url = val
                .get("url")
                .and_then(|v| v.as_str())
                .unwrap_or("https://www.youtube.com")
                .to_string();
            {
                let mut r = room_arc.write().await;
                if let Some(old) = r.vbrowser.take() {
                    tokio::spawn(async move { old.stop().await });
                }
                r.media.active_app = "virtual_browser".to_string();
                r.media.vbrowser_url = start_url.clone();
            }
            if VirtualBrowserSession::find_browser_binary().is_none() {
                let r = room_arc.read().await;
                r.broadcast_json(&json!({
                    "type": "toast",
                    "level": "info",
                    "message": "Setting up Shared Browser for the first time (automatic, takes a few seconds)…"
                }));
            }
            match VirtualBrowserSession::start(start_url).await {
                Ok(sess) => {
                    let mut frame_rx = sess.subscribe();
                    let room_for_frames = Arc::clone(room_arc);
                    {
                        let mut r = room_arc.write().await;
                        r.vbrowser = Some(sess);
                        r.broadcast_snapshot();
                    }
                    tokio::spawn(async move {
                        while let Ok(frame) = frame_rx.recv().await {
                            let r = room_for_frames.read().await;
                            if r.vbrowser.is_none() {
                                break;
                            }
                            if frame.privacy_shield {
                                // Send live frame ONLY to Host; send shield placeholder to guests!
                                for p in r.participants.values() {
                                    if p.role == RoomRole::Host {
                                        r.send_to_user(
                                            &p.user_id,
                                            &json!({
                                                "type": "vbrowser_frame",
                                                "data_b64": frame.data_b64,
                                                "url": frame.url,
                                                "privacy_shield": true
                                            }),
                                        );
                                    } else {
                                        r.send_to_user(
                                            &p.user_id,
                                            &json!({
                                                "type": "vbrowser_frame",
                                                "data_b64": "",
                                                "url": "Protected login screen",
                                                "privacy_shield": true
                                            }),
                                        );
                                    }
                                }
                            } else {
                                r.broadcast_json(&json!({
                                    "type": "vbrowser_frame",
                                    "data_b64": frame.data_b64,
                                    "url": frame.url,
                                    "privacy_shield": false
                                }));
                            }
                        }
                    });
                }
                Err(e) => {
                    let r = room_arc.read().await;
                    r.broadcast_json(&json!({
                        "type": "toast",
                        "level": "error",
                        "message": e
                    }));
                }
            }
        }

        "vbrowser_input" => {
            let vb_opt = {
                let mut r = room_arc.write().await;
                let allowed = r.media.vbrowser_control == "shared" || r.is_mod_or_host(user_id);
                if !allowed {
                    None
                } else {
                    if let Some(en) = val.get("privacy_shield").and_then(|v| v.as_bool()) {
                        if r.is_mod_or_host(user_id) {
                            r.media.vbrowser_privacy_shield = en;
                            r.broadcast_snapshot();
                        }
                    }
                    r.vbrowser.clone()
                }
            };
            if let Some(vb) = vb_opt {
                if let Ok(input) = serde_json::from_value::<VBrowserInput>(val.get("input").cloned().unwrap_or(Value::Null)) {
                    let _ = vb.send_input(input).await;
                }
            }
        }

        "vbrowser_stop" => {
            let mut r = room_arc.write().await;
            if let Some(vb) = r.vbrowser.take() {
                tokio::spawn(async move { vb.stop().await });
            }
            r.media.active_app = "twin_play".to_string();
            r.broadcast_snapshot();
        }

        // IPTV Channel List Import
        "iptv_set_channels" => {
            let mut r = room_arc.write().await;
            if let Ok(channels) = serde_json::from_value::<Vec<IptvChannel>>(
                val.get("channels").cloned().unwrap_or(json!([])),
            ) {
                r.media.iptv_channels = channels.into_iter().take(300).collect();
                r.broadcast_snapshot();
            }
        }

        // Collaborative Queue (YouTube / Web / Jukebox)
        "queue_add" => {
            let title = val.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled");
            let url = val.get("url").and_then(|v| v.as_str()).unwrap_or("");
            let mtype = val.get("media_type").and_then(|v| v.as_str()).unwrap_or("web");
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

        // "Take a Seat" / Leave Seat / Swap Seat / Mic & Cam State
        "seat_action" => {
            let mut r = room_arc.write().await;
            let action = val.get("action").and_then(|v| v.as_str()).unwrap_or("");
            match action {
                "take" => {
                    if r.seats_locked && !r.is_mod_or_host(user_id) {
                        return false;
                    }
                    let requested = val.get("seat_index").and_then(|v| v.as_u64()).map(|n| n as usize);
                    let taken_by_other = requested.map(|idx| {
                        r.participants
                            .values()
                            .any(|p| p.user_id != user_id && p.seat_index == Some(idx))
                    });
                    let target_seat = match (requested, taken_by_other) {
                        (Some(idx), Some(false)) if idx < r.seat_count => Some(idx),
                        _ => r.first_free_seat(),
                    };
                    if let Some(p) = r.participants.get_mut(user_id) {
                        p.seat_index = target_seat;
                    }
                }
                "leave" => {
                    if let Some(p) = r.participants.get_mut(user_id) {
                        p.seat_index = None;
                        p.mic_muted = true;
                        p.cam_on = false;
                    }
                }
                _ => {}
            }
            r.broadcast_snapshot();
        }

        "media_presence" => {
            let mut r = room_arc.write().await;
            if let Some(p) = r.participants.get_mut(user_id) {
                if let Some(v) = val.get("mic_muted").and_then(|v| v.as_bool()) {
                    p.mic_muted = v;
                }
                if let Some(v) = val.get("cam_on").and_then(|v| v.as_bool()) {
                    p.cam_on = v;
                }
                if let Some(v) = val.get("deafened").and_then(|v| v.as_bool()) {
                    p.deafened = v;
                }
                if let Some(v) = val.get("screen_sharing").and_then(|v| v.as_bool()) {
                    p.screen_sharing = v;
                }
                if let Some(v) = val.get("status_text").and_then(|v| v.as_str()) {
                    p.status_text = v.chars().take(60).collect();
                }
                if let Some(v) = val.get("display_name").and_then(|v| v.as_str()) {
                    if !v.trim().is_empty() {
                        p.display_name = v.trim().chars().take(32).collect();
                    }
                }
                if let Some(v) = val.get("avatar_color").and_then(|v| v.as_str()) {
                    p.avatar_color = v.to_string();
                }
                if let Some(v) = val.get("avatar_data_url").and_then(|v| v.as_str()) {
                    if v.is_empty() {
                        p.avatar_data_url = None;
                    } else if v.starts_with("data:image/") && v.len() <= 90_000 {
                        p.avatar_data_url = Some(v.to_string());
                    }
                }
                if let Some(v) = val.get("ready_for_countdown").and_then(|v| v.as_bool()) {
                    p.ready_for_countdown = v;
                }
                // Persist profile automatically whenever a user updates their name, avatar, color, or status
                let touched_profile = val.get("display_name").is_some()
                    || val.get("avatar_color").is_some()
                    || val.get("avatar_data_url").is_some()
                    || val.get("status_text").is_some();
                if touched_profile && !p.display_name.starts_with("Viewer ") {
                    let now_ts = Utc::now().timestamp();
                    let _ = state.hub.db.upsert_profile(&ProfileRecord {
                        token: if is_local {
                            "host_local".to_string()
                        } else {
                            p.user_id.clone()
                        },
                        user_id: p.user_id.clone(),
                        display_name: p.display_name.clone(),
                        avatar_color: p.avatar_color.clone(),
                        avatar_data_url: p.avatar_data_url.clone(),
                        status_text: p.status_text.clone(),
                        created_at: now_ts,
                        last_seen: now_ts,
                    });
                }
            }
            r.broadcast_snapshot();
        }

        // Curtain-Up 3-2-1 Countdown & "Grabbing Popcorn" Break Timer
        "start_countdown" => {
            let mut r = room_arc.write().await;
            let secs = val.get("seconds").and_then(|v| v.as_i64()).unwrap_or(3).clamp(3, 10);
            r.countdown_ends_at_ms = Some(now_ms + secs * 1000);
            r.broadcast_snapshot();
        }

        "start_break" => {
            let mut r = room_arc.write().await;
            let mins = val.get("minutes").and_then(|v| v.as_i64()).unwrap_or(3).clamp(1, 30);
            let label = val
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or("Popcorn & Snack Break")
                .to_string();
            let pos = r.media.computed_position(now_ms);
            r.media.playing = false;
            r.media.position_sec = pos;
            r.media.state_updated_at_ms = now_ms;
            r.break_ends_at_ms = Some(now_ms + mins * 60 * 1000);
            r.break_label = Some(label);
            r.broadcast_snapshot();
        }

        "cancel_break" => {
            let mut r = room_arc.write().await;
            r.break_ends_at_ms = None;
            r.break_label = None;
            r.broadcast_snapshot();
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
                "message": format!("{name} requested a quick pause!")
            }));
        }

        // Rich Chat, Reactions, Soundboard & Polls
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
            let emoji = val.get("emoji").and_then(|v| v.as_str()).unwrap_or("spark");
            let name = r
                .participants
                .get(user_id)
                .map(|p| p.display_name.clone())
                .unwrap_or_default();
            r.broadcast_json(&json!({
                "type": "reaction",
                "emoji": emoji,
                "from": name
            }));
        }

        "soundboard_play" => {
            let r = room_arc.read().await;
            let sound_id = val.get("sound_id").and_then(|v| v.as_str()).unwrap_or("applause");
            let name = r
                .participants
                .get(user_id)
                .map(|p| p.display_name.clone())
                .unwrap_or_default();
            r.broadcast_json(&json!({
                "type": "soundboard_play",
                "sound_id": sound_id,
                "from": name,
                "sender_id": user_id
            }));
        }

        "poll_create" => {
            let question = val.get("question").and_then(|v| v.as_str()).unwrap_or("").trim();
            let opts: Vec<String> = val
                .get("options")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                        .filter(|s| !s.is_empty())
                        .take(6)
                        .collect()
                })
                .unwrap_or_default();
            if !question.is_empty() && opts.len() >= 2 {
                let mut r = room_arc.write().await;
                let creator = r
                    .participants
                    .get(user_id)
                    .map(|p| p.display_name.clone())
                    .unwrap_or_else(|| "Host".to_string());
                r.active_poll = Some(RoomPoll {
                    id: Uuid::new_v4().simple().to_string(),
                    question: question.to_string(),
                    created_by: creator,
                    options: opts
                        .into_iter()
                        .enumerate()
                        .map(|(i, label)| PollOption {
                            id: i,
                            label,
                            votes: Vec::new(),
                        })
                        .collect(),
                    closed: false,
                });
                r.broadcast_snapshot();
            }
        }

        "poll_vote" => {
            let opt_id = val.get("option_id").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
            let mut r = room_arc.write().await;
            if let Some(ref mut poll) = r.active_poll {
                if !poll.closed {
                    for o in &mut poll.options {
                        o.votes.retain(|u| u != user_id);
                    }
                    if let Some(target) = poll.options.get_mut(opt_id) {
                        target.votes.push(user_id.to_string());
                    }
                }
            }
            r.broadcast_snapshot();
        }

        "poll_close" => {
            let mut r = room_arc.write().await;
            r.active_poll = None;
            r.broadcast_snapshot();
        }

        // Whiteboard, Pause-Frame Telestrator & Laser Pointer
        "whiteboard_stroke" => {
            if let Ok(stroke) = serde_json::from_value::<WhiteboardStroke>(
                val.get("stroke").cloned().unwrap_or(Value::Null),
            ) {
                let mut r = room_arc.write().await;
                RoomHub::append_stroke_bounded(&mut r, stroke.clone());
                r.broadcast_except(
                    user_id,
                    &json!({
                        "type": "whiteboard_stroke",
                        "stroke": stroke
                    }),
                );
            }
        }

        "whiteboard_clear" => {
            let overlay_only = val.get("overlay_only").and_then(|v| v.as_bool()).unwrap_or(false);
            let mut r = room_arc.write().await;
            if overlay_only {
                r.whiteboard_strokes.retain(|s| !s.overlay);
            } else {
                r.whiteboard_strokes.clear();
            }
            r.broadcast_snapshot();
        }

        "laser_pointer" => {
            let r = room_arc.read().await;
            let name = r
                .participants
                .get(user_id)
                .map(|p| p.display_name.clone())
                .unwrap_or_default();
            let color = r
                .participants
                .get(user_id)
                .map(|p| p.avatar_color.clone())
                .unwrap_or_else(|| "#E5A93C".to_string());
            r.broadcast_except(
                user_id,
                &json!({
                    "type": "laser_pointer",
                    "user_id": user_id,
                    "name": name,
                    "color": color,
                    "x": val.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    "y": val.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    "active": val.get("active").and_then(|v| v.as_bool()).unwrap_or(false)
                }),
            );
        }

        // Coworking Pomodoro, Shared Watchlist & File Presenter
        "pomodoro_update" => {
            let mut r = room_arc.write().await;
            let action = val.get("action").and_then(|v| v.as_str()).unwrap_or("start");
            let mins = val.get("minutes").and_then(|v| v.as_u64()).unwrap_or(25).clamp(1, 90);
            let phase = val.get("phase").and_then(|v| v.as_str()).unwrap_or("focus");
            match action {
                "start" => {
                    r.pomodoro.running = true;
                    r.pomodoro.phase = phase.to_string();
                    r.pomodoro.duration_sec = mins * 60;
                    r.pomodoro.remaining_sec = mins * 60;
                    r.pomodoro.ends_at_ms = now_ms + (mins * 60 * 1000) as i64;
                }
                "pause" => {
                    let rem = ((r.pomodoro.ends_at_ms - now_ms).max(0) / 1000) as u64;
                    r.pomodoro.running = false;
                    r.pomodoro.remaining_sec = rem;
                }
                "reset" => {
                    r.pomodoro.running = false;
                    r.pomodoro.duration_sec = mins * 60;
                    r.pomodoro.remaining_sec = mins * 60;
                    r.pomodoro.ends_at_ms = 0;
                }
                _ => {}
            }
            r.broadcast_snapshot();
        }

        "watchlist_update" => {
            if let Some(md) = val.get("markdown").and_then(|v| v.as_str()) {
                let mut r = room_arc.write().await;
                r.watchlist_md = md.chars().take(12_000).collect();
                if r.persistent {
                    let _ = state.hub.db.update_room_watchlist(slug, &r.watchlist_md);
                }
                r.broadcast_except(
                    user_id,
                    &json!({
                        "type": "watchlist_updated",
                        "markdown": r.watchlist_md
                    }),
                );
            }
        }

        "presenter_update" => {
            let mut r = room_arc.write().await;
            if let Some(fid) = val.get("file_id").and_then(|v| v.as_str()) {
                r.media.presenter_file_id = Some(fid.to_string());
                r.media.active_app = "file_presenter".to_string();
            }
            if let Some(page) = val.get("page").and_then(|v| v.as_u64()) {
                r.media.presenter_page = page.max(1) as usize;
            }
            r.broadcast_snapshot();
        }

        // Room Settings, Virtual Environments & Moderation Suite
        "room_settings" => {
            let mut r = room_arc.write().await;
            if !r.is_mod_or_host(user_id) && !is_local {
                return false;
            }
            if let Some(env) = val.get("environment").and_then(|v| v.as_str()) {
                r.environment = env.to_string();
            }
            if let Some(bg) = val.get("custom_backdrop") {
                r.custom_backdrop = bg
                    .as_str()
                    .filter(|s| !s.is_empty() && s.len() < 400_000)
                    .map(|s| s.to_string());
            }
            if let Some(mode) = val.get("control_mode").and_then(|v| v.as_str()) {
                r.control_mode = mode.to_string();
            }
            if let Some(vb_ctrl) = val.get("vbrowser_control").and_then(|v| v.as_str()) {
                r.media.vbrowser_control = vb_ctrl.to_string();
            }
            if let Some(seats) = val.get("seat_count").and_then(|v| v.as_u64()) {
                r.seat_count = (seats as usize).clamp(2, 16);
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
                    r.send_to_user(target, &json!({ "type": "force_muted" }));
                }
                "unseat" => {
                    if let Some(p) = r.participants.get_mut(target) {
                        p.seat_index = None;
                        p.mic_muted = true;
                        p.cam_on = false;
                    }
                }
                "kick" => {
                    r.send_to_user(
                        target,
                        &json!({ "type": "kicked", "message": "You were removed from the room by a moderator." }),
                    );
                    r.participants.remove(target);
                }
                "ban" => {
                    let target_ip = r.participants.get(target).and_then(|p| p.ip_hash.clone());
                    let _ = state
                        .hub
                        .db
                        .ban_user(&r.id, target, target_ip.as_deref(), "Moderator ban");
                    r.send_to_user(
                        target,
                        &json!({ "type": "kicked", "message": "You were banned from this room." }),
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
                        r.send_to_user(
                            &k.user_id,
                            &json!({ "type": "knock_approved", "message": "Host let you in! Joining…" }),
                        );
                    }
                }
                "deny_knock" => {
                    if let Some(k) = r.pending_knocks.remove(target) {
                        r.send_to_user(
                            &k.user_id,
                            &json!({ "type": "knock_denied", "message": "Host declined the knock request." }),
                        );
                    }
                }
                _ => {}
            }
            r.broadcast_snapshot();
        }

        // Direct WebRTC Mesh Signaling (Voice, Cam, 4K60 Screen Share & P2P Sync DataChannel)
        "webrtc_signal" => {
            if let Some(target) = val.get("target_user_id").and_then(|v| v.as_str()) {
                let r = room_arc.read().await;
                r.send_to_user(
                    target,
                    &json!({
                        "type": "webrtc_signal",
                        "from_user_id": user_id,
                        "signal": val.get("signal").cloned().unwrap_or(Value::Null)
                    }),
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
        // SPA client-side routing fallback (e.g., /r/screening, /lobby)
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
                let mut enc = GzEncoder::new(Vec::with_capacity(raw_bytes.len() / 3), Compression::fast());
                if enc.write_all(&raw_bytes).is_ok() {
                    if let Ok(gz) = enc.finish() {
                        return Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, mime.as_ref())
                            .header(header::CONTENT_ENCODING, "gzip")
                            .header(header::VARY, "Accept-Encoding")
                            .header(header::CACHE_CONTROL, cache)
                            .header("X-Content-Type-Options", HeaderValue::from_static("nosniff"))
                            .header("Referrer-Policy", HeaderValue::from_static("strict-origin-when-cross-origin"))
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
                .header("Referrer-Policy", HeaderValue::from_static("strict-origin-when-cross-origin"))
                .body(axum::body::Body::from(raw_bytes))
                .unwrap()
        }
        None => (StatusCode::NOT_FOUND, "Not found").into_response(),
    }
}

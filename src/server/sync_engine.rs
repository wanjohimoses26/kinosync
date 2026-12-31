use crate::config::AppConfig;
use crate::db::{ChatRecord, QueueItemRecord, RoomRecord, VaultDb, WatchHistoryEntry};
use crate::server::media_helper::{HostMediaEntry, MediaRegistry};
use crate::server::security::{hash_password, sanitize_slug, verify_password, AuthRateLimiter};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, oneshot, RwLock};
use uuid::Uuid;

pub const MIN_SEATS: usize = 1;
pub const MAX_SEATS: usize = 20;

static NEXT_CONN_ID: AtomicU64 = AtomicU64::new(1);

pub fn next_connection_id() -> u64 {
    NEXT_CONN_ID.fetch_add(1, Ordering::Relaxed)
}

pub fn short_rev_hash(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    hex::encode(&h.finalize()[..6])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoomRole {
    Host,
    Mod,
    Member,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalFileInfo {
    pub file_name: String,
    pub size_bytes: u64,
    pub file_hash: String,
    pub duration_sec: f64,
    pub has_audio: bool,
    #[serde(default)]
    pub audio_warning: Option<String>,
    /// "local_file" | "direct_url" | "host_stream" | "downloaded_local"
    #[serde(default = "default_source_kind")]
    pub source_kind: String,
}

fn default_source_kind() -> String {
    "local_file".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Participant {
    pub user_id: String,
    pub display_name: String,
    pub avatar_color: String,
    /// Short cache-busting revision served via `GET /api/avatars/{user_id}?v={rev}` (NEVER inline base64!)
    pub avatar_rev: Option<String>,
    pub status_text: String,
    pub role: RoomRole,
    pub seat_index: Option<usize>,
    pub mic_muted: bool,
    pub cam_on: bool,
    pub deafened: bool,
    pub screen_sharing: bool,
    pub is_buffering: bool,
    pub rtt_ms: u32,
    pub local_file: Option<LocalFileInfo>,
    #[serde(skip_serializing)]
    pub ip_hash: Option<String>,
    #[serde(skip_serializing)]
    pub is_local: bool,
    #[serde(skip_serializing)]
    pub conn_id: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KnockRequest {
    pub user_id: String,
    pub display_name: String,
    pub avatar_color: String,
    pub requested_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DisconnectedPeer {
    pub user_id: String,
    pub display_name: String,
    pub avatar_color: String,
    pub avatar_rev: Option<String>,
    pub seat_index: Option<usize>,
    pub disconnected_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileMatchSummary {
    pub status: String, // "idle" | "waiting" | "exact_match" | "compatible_duration" | "duration_mismatch"
    pub message: String,
    pub max_duration_diff_sec: f64,
    pub ready_count: usize,
    pub total_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaSyncState {
    pub active_app: String, // "twin_play" | "web_player" | "screen_share"
    pub title: String,
    pub media_url: String,
    pub media_key: String,
    pub file_hash: Option<String>,
    pub host_media_token: Option<String>,
    pub host_media_info: Option<HostMediaEntry>,
    pub playing: bool,
    pub paused_for_buffering: bool,
    pub buffering_by: Option<String>,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub playback_rate: f64,
    pub state_updated_at_ms: i64,
    pub subtitle_name: Option<String>,
    /// Incremented whenever VTT changes; clients fetch `/api/rooms/{slug}/subtitle.vtt?v={subtitle_rev}`
    pub subtitle_rev: u64,
    pub subtitle_offset_sec: f64,
}

impl Default for MediaSyncState {
    fn default() -> Self {
        Self {
            active_app: "twin_play".to_string(),
            title: String::new(),
            media_url: String::new(),
            media_key: String::new(),
            file_hash: None,
            host_media_token: None,
            host_media_info: None,
            playing: false,
            paused_for_buffering: false,
            buffering_by: None,
            position_sec: 0.0,
            duration_sec: 0.0,
            playback_rate: 1.0,
            state_updated_at_ms: Utc::now().timestamp_millis(),
            subtitle_name: None,
            subtitle_rev: 0,
            subtitle_offset_sec: 0.0,
        }
    }
}

impl MediaSyncState {
    pub fn computed_position(&self, now_ms: i64) -> f64 {
        if !self.playing {
            return self.position_sec.max(0.0);
        }
        let elapsed = ((now_ms - self.state_updated_at_ms).max(0) as f64) / 1000.0;
        let pos = self.position_sec + elapsed * self.playback_rate;
        if self.duration_sec > 0.0 {
            pos.min(self.duration_sec).max(0.0)
        } else {
            pos.max(0.0)
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomPublicSummary {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub visibility: String,
    pub environment: String,
    pub has_password: bool,
    pub knock_required: bool,
    pub seat_count: usize,
    pub seated_count: usize,
    pub viewer_count: usize,
    pub active_app: String,
    pub now_playing: String,
}

/// Slim RoomSnapshot (< 4 KB even with subtitles & 20 seated users!)
/// Zero inline base64 avatars, zero inline 1.5 MB VTT, zero whiteboard/backdrop bloat.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomSnapshot {
    pub state_version: u64,
    pub id: String,
    pub slug: String,
    pub name: String,
    pub visibility: String,
    pub environment: String,
    pub has_password: bool,
    pub knock_required: bool,
    pub seat_count: usize,
    pub seats_locked: bool,
    pub control_mode: String, // "shared" | "mods" | "host_only"
    pub media: MediaSyncState,
    pub participants: Vec<Participant>,
    pub disconnected_peers: Vec<DisconnectedPeer>,
    pub pending_knocks: Vec<KnockRequest>,
    pub file_match: FileMatchSummary,
    pub server_time_ms: i64,
}

#[derive(Debug, Clone)]
pub struct RoomBroadcast {
    pub target_user_id: Option<String>,
    pub exclude_user_id: Option<String>,
    pub high_priority: bool,
    pub payload: String,
}

pub struct LiveRoom {
    pub state_version: u64,
    pub id: String,
    pub slug: String,
    pub name: String,
    pub visibility: String,
    pub environment: String,
    pub password_hash: Option<String>,
    pub knock_required: bool,
    pub persistent: bool,
    pub seat_count: usize,
    pub seats_locked: bool,
    pub control_mode: String,
    pub watchlist_md: String,
    pub media: MediaSyncState,
    /// Stored server-side ONLY and served via `GET /api/rooms/{slug}/subtitle.vtt?v={subtitle_rev}`
    pub subtitle_vtt: Option<String>,
    pub participants: HashMap<String, Participant>,
    pub active_conns: HashMap<String, (u64, oneshot::Sender<()>)>,
    pub disconnected_peers: HashMap<String, DisconnectedPeer>,
    pub pending_knocks: HashMap<String, KnockRequest>,
    pub approved_users: HashSet<String>,
    pub buffer_hold_nonce: u64,
    pub last_buffer_hold_by_user: HashMap<String, Instant>,
    pub tx: broadcast::Sender<RoomBroadcast>,
}

pub fn normalize_environment(raw: &str) -> String {
    match raw.trim() {
        "cinema" | "lounge" | "void" => raw.trim().to_string(),
        "living_room" | "coffee_shop" | "pub" | "drive_in" => "lounge".to_string(),
        _ => "cinema".to_string(),
    }
}

impl LiveRoom {
    pub fn from_record(rec: &RoomRecord) -> Self {
        let (tx, _) = broadcast::channel(512);
        Self {
            state_version: 1,
            id: rec.id.clone(),
            slug: rec.slug.clone(),
            name: rec.name.clone(),
            visibility: rec.visibility.clone(),
            environment: normalize_environment(&rec.environment),
            password_hash: rec.password_hash.clone(),
            knock_required: rec.knock_required,
            persistent: rec.persistent,
            seat_count: (rec.seat_count as usize).clamp(MIN_SEATS, MAX_SEATS),
            seats_locked: false,
            control_mode: rec.control_mode.clone(),
            watchlist_md: rec.watchlist_md.clone(),
            media: MediaSyncState::default(),
            subtitle_vtt: None,
            participants: HashMap::new(),
            active_conns: HashMap::new(),
            disconnected_peers: HashMap::new(),
            pending_knocks: HashMap::new(),
            approved_users: HashSet::new(),
            buffer_hold_nonce: 0,
            last_buffer_hold_by_user: HashMap::new(),
            tx,
        }
    }

    pub fn to_record(&self) -> RoomRecord {
        let now = Utc::now().timestamp();
        RoomRecord {
            id: self.id.clone(),
            slug: self.slug.clone(),
            name: self.name.clone(),
            category: "Movies".to_string(),
            visibility: self.visibility.clone(),
            environment: self.environment.clone(),
            password_hash: self.password_hash.clone(),
            seat_count: self.seat_count as i64,
            control_mode: self.control_mode.clone(),
            persistent: self.persistent,
            knock_required: self.knock_required,
            custom_backdrop: None,
            watchlist_md: self.watchlist_md.clone(),
            created_at: now,
            updated_at: now,
        }
    }

    pub fn bump_version(&mut self) -> u64 {
        self.state_version = self.state_version.saturating_add(1);
        self.state_version
    }

    /// Updates exact seat count (`1..=20`) and cleanly compacts/unseats anyone whose seat_index >= new_count.
    pub fn set_seat_count(&mut self, new_count: usize) {
        let clamped = new_count.clamp(MIN_SEATS, MAX_SEATS);
        self.seat_count = clamped;

        // Collect displaced participants sorted by previous seat_index so compaction is deterministic
        let mut displaced: Vec<(usize, String)> = self
            .participants
            .values()
            .filter_map(|p| p.seat_index.filter(|&i| i >= clamped).map(|i| (i, p.user_id.clone())))
            .collect();
        displaced.sort_by_key(|(i, _)| *i);

        for (_, uid) in displaced {
            let free = self.first_free_seat();
            if let Some(p) = self.participants.get_mut(&uid) {
                p.seat_index = free;
            }
        }

        // Also clear invalid ghost seat indices
        for dp in self.disconnected_peers.values_mut() {
            if let Some(idx) = dp.seat_index {
                if idx >= clamped {
                    dp.seat_index = None;
                }
            }
        }
    }

    pub fn clear_buffer_hold(&mut self) {
        self.media.paused_for_buffering = false;
        self.media.buffering_by = None;
        self.buffer_hold_nonce = self.buffer_hold_nonce.wrapping_add(1);
    }

    pub fn compute_file_match(&self) -> FileMatchSummary {
        let total_count = self.participants.len();
        let loaded: Vec<&LocalFileInfo> = self
            .participants
            .values()
            .filter_map(|p| p.local_file.as_ref())
            .collect();
        let ready_count = loaded.len();

        if ready_count == 0 {
            return FileMatchSummary {
                status: "idle".to_string(),
                message: "Open a local movie or paste a direct video link to start watching together.".to_string(),
                max_duration_diff_sec: 0.0,
                ready_count,
                total_count,
            };
        }

        if total_count > 1 && ready_count < total_count {
            return FileMatchSummary {
                status: "waiting".to_string(),
                message: format!("{ready_count} of {total_count} viewers have a movie ready."),
                max_duration_diff_sec: 0.0,
                ready_count,
                total_count,
            };
        }

        if ready_count == 1 {
            let kind_label = match loaded[0].source_kind.as_str() {
                "direct_url" => "Link ready",
                "host_stream" => "Host stream ready",
                _ => "Ready",
            };
            return FileMatchSummary {
                status: "exact_match".to_string(),
                message: format!("{kind_label}: {} — press Play anytime.", loaded[0].file_name),
                max_duration_diff_sec: 0.0,
                ready_count,
                total_count,
            };
        }

        let first_hash = &loaded[0].file_hash;
        let all_same_hash = !first_hash.is_empty()
            && loaded
                .iter()
                .all(|f| !f.file_hash.is_empty() && &f.file_hash == first_hash);

        let min_dur = loaded
            .iter()
            .map(|f| f.duration_sec)
            .filter(|d| *d > 0.0)
            .fold(f64::INFINITY, f64::min);
        let max_dur = loaded
            .iter()
            .map(|f| f.duration_sec)
            .filter(|d| *d > 0.0)
            .fold(0.0f64, f64::max);
        let diff = if min_dur.is_finite() {
            (max_dur - min_dur).abs()
        } else {
            0.0
        };

        let is_hybrid = loaded.iter().any(|f| f.source_kind != "local_file" && f.source_kind != "downloaded_local");

        if all_same_hash {
            FileMatchSummary {
                status: "exact_match".to_string(),
                message: "Exact File Match — identical cut across every device.".to_string(),
                max_duration_diff_sec: diff,
                ready_count,
                total_count,
            }
        } else if diff <= 2.5 {
            FileMatchSummary {
                status: "compatible_duration".to_string(),
                message: if is_hybrid {
                    format!("Hybrid Sync Ready — local file & stream match (±{diff:.1}s).")
                } else {
                    format!("Different encode, same cut (±{diff:.1}s) — sync ready.")
                },
                max_duration_diff_sec: diff,
                ready_count,
                total_count,
            }
        } else {
            FileMatchSummary {
                status: "duration_mismatch".to_string(),
                message: format!(
                    "Different movie cut detected (lengths differ by {:.1}s) — check Theatrical vs Extended.",
                    diff
                ),
                max_duration_diff_sec: diff,
                ready_count,
                total_count,
            }
        }
    }

    pub fn can_control_media(&self, user_id: &str) -> bool {
        let Some(p) = self.participants.get(user_id) else {
            return false;
        };
        match self.control_mode.as_str() {
            "host_only" => p.role == RoomRole::Host,
            "mods" => matches!(p.role, RoomRole::Host | RoomRole::Mod),
            _ => true,
        }
    }

    pub fn is_mod_or_host(&self, user_id: &str) -> bool {
        self.participants
            .get(user_id)
            .map(|p| matches!(p.role, RoomRole::Host | RoomRole::Mod))
            .unwrap_or(false)
    }

    pub fn first_free_seat(&self) -> Option<usize> {
        let taken: HashSet<usize> = self
            .participants
            .values()
            .filter_map(|p| p.seat_index)
            .collect();
        (0..self.seat_count).find(|i| !taken.contains(i))
    }

    pub fn seat_is_free(&self, idx: usize, ignore_user: &str) -> bool {
        if idx >= self.seat_count {
            return false;
        }
        !self
            .participants
            .values()
            .any(|p| p.user_id != ignore_user && p.seat_index == Some(idx))
    }

    pub fn summary(&self) -> RoomPublicSummary {
        RoomPublicSummary {
            id: self.id.clone(),
            slug: self.slug.clone(),
            name: self.name.clone(),
            visibility: self.visibility.clone(),
            environment: self.environment.clone(),
            has_password: self.password_hash.is_some(),
            knock_required: self.knock_required,
            seat_count: self.seat_count,
            seated_count: self
                .participants
                .values()
                .filter(|p| p.seat_index.is_some())
                .count(),
            viewer_count: self.participants.len(),
            active_app: self.media.active_app.clone(),
            now_playing: self.media.title.clone(),
        }
    }

    pub fn snapshot(&self) -> RoomSnapshot {
        let now_ms = Utc::now().timestamp_millis();
        let mut media = self.media.clone();
        media.position_sec = media.computed_position(now_ms);
        media.state_updated_at_ms = now_ms;

        let mut participants: Vec<Participant> = self.participants.values().cloned().collect();
        participants.sort_by(|a, b| {
            let rank = |r: RoomRole| match r {
                RoomRole::Host => 0,
                RoomRole::Mod => 1,
                RoomRole::Member => 2,
            };
            rank(a.role)
                .cmp(&rank(b.role))
                .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
        });

        let pending_knocks: Vec<KnockRequest> = self.pending_knocks.values().cloned().collect();
        let cutoff_ms = now_ms - 5 * 60 * 1000;
        let mut disconnected_peers: Vec<DisconnectedPeer> = self
            .disconnected_peers
            .values()
            .filter(|d| d.disconnected_at_ms >= cutoff_ms && !self.participants.contains_key(&d.user_id))
            .cloned()
            .collect();
        disconnected_peers.sort_by(|a, b| b.disconnected_at_ms.cmp(&a.disconnected_at_ms));

        RoomSnapshot {
            state_version: self.state_version,
            id: self.id.clone(),
            slug: self.slug.clone(),
            name: self.name.clone(),
            visibility: self.visibility.clone(),
            environment: self.environment.clone(),
            has_password: self.password_hash.is_some(),
            knock_required: self.knock_required,
            seat_count: self.seat_count,
            seats_locked: self.seats_locked,
            control_mode: self.control_mode.clone(),
            media,
            participants,
            disconnected_peers,
            pending_knocks,
            file_match: self.compute_file_match(),
            server_time_ms: now_ms,
        }
    }

    pub fn broadcast_json(&self, val: &Value) {
        self.broadcast_with_priority(val, false);
    }

    pub fn broadcast_high_priority(&self, val: &Value) {
        self.broadcast_with_priority(val, true);
    }

    fn broadcast_with_priority(&self, val: &Value, high_priority: bool) {
        let _ = self.tx.send(RoomBroadcast {
            target_user_id: None,
            exclude_user_id: None,
            high_priority,
            payload: val.to_string(),
        });
    }

    pub fn broadcast_except(&self, exclude_user: &str, val: &Value) {
        let _ = self.tx.send(RoomBroadcast {
            target_user_id: None,
            exclude_user_id: Some(exclude_user.to_string()),
            high_priority: false,
            payload: val.to_string(),
        });
    }

    pub fn send_to_user(&self, target_user: &str, val: &Value) {
        self.send_to_user_priority(target_user, val, false);
    }

    pub fn send_to_user_priority(&self, target_user: &str, val: &Value, high_priority: bool) {
        let _ = self.tx.send(RoomBroadcast {
            target_user_id: Some(target_user.to_string()),
            exclude_user_id: None,
            high_priority,
            payload: val.to_string(),
        });
    }

    pub fn broadcast_snapshot(&mut self) {
        self.bump_version();
        let snap = self.snapshot();
        self.broadcast_json(&json!({
            "type": "room_state",
            "room": snap
        }));
    }

    pub fn broadcast_delta(&mut self, msg_type: &str, mut fields: serde_json::Map<String, Value>) {
        let ver = self.bump_version();
        fields.insert("type".to_string(), Value::String(msg_type.to_string()));
        fields.insert("state_version".to_string(), Value::Number(ver.into()));
        self.broadcast_json(&Value::Object(fields));
    }
}

pub struct RoomHub {
    pub db: VaultDb,
    pub media_registry: MediaRegistry,
    pub rate_limiter: AuthRateLimiter,
    pub rooms: RwLock<HashMap<String, Arc<RwLock<LiveRoom>>>>,
    pub default_slug: RwLock<String>,
    pub pause_on_disconnect: RwLock<bool>,
    pub disconnect_rewind_sec: RwLock<f64>,
}

impl RoomHub {
    pub fn new(db: VaultDb, cfg: &AppConfig) -> Arc<Self> {
        let hub = Arc::new(Self {
            db: db.clone(),
            media_registry: MediaRegistry::new(),
            rate_limiter: AuthRateLimiter::new(),
            rooms: RwLock::new(HashMap::new()),
            default_slug: RwLock::new("screening".to_string()),
            pause_on_disconnect: RwLock::new(cfg.pause_on_disconnect),
            disconnect_rewind_sec: RwLock::new(cfg.disconnect_rewind_sec),
        });

        let mut map = HashMap::new();
        if let Ok(records) = db.list_persistent_rooms() {
            for rec in records {
                let slug = rec.slug.clone();
                map.insert(slug, Arc::new(RwLock::new(LiveRoom::from_record(&rec))));
            }
        }

        if !map.contains_key("screening") {
            let now = Utc::now().timestamp();
            let pw_hash = if cfg.room_pin.trim().is_empty() {
                None
            } else {
                Some(hash_password(cfg.room_pin.trim()))
            };
            let rec = RoomRecord {
                id: Uuid::new_v4().to_string(),
                slug: "screening".to_string(),
                name: cfg.default_room_name.clone(),
                category: "Movies".to_string(),
                visibility: "private".to_string(),
                environment: normalize_environment(&cfg.default_environment),
                password_hash: pw_hash,
                seat_count: 4,
                control_mode: "shared".to_string(),
                persistent: true,
                knock_required: cfg.knock_required,
                custom_backdrop: None,
                watchlist_md: String::new(),
                created_at: now,
                updated_at: now,
            };
            let _ = db.upsert_room(&rec);
            map.insert(
                "screening".to_string(),
                Arc::new(RwLock::new(LiveRoom::from_record(&rec))),
            );
        }

        if let Ok(mut rooms_w) = hub.rooms.try_write() {
            *rooms_w = map;
        }
        hub
    }

    pub async fn get_or_create_room(&self, slug: &str) -> Arc<RwLock<LiveRoom>> {
        let clean = sanitize_slug(slug);
        {
            let rooms = self.rooms.read().await;
            if let Some(r) = rooms.get(&clean) {
                return Arc::clone(r);
            }
        }
        let now = Utc::now().timestamp();
        let rec = RoomRecord {
            id: Uuid::new_v4().to_string(),
            slug: clean.clone(),
            name: format!("Room {}", clean.replace('-', " ")),
            category: "Movies".to_string(),
            visibility: "private".to_string(),
            environment: "cinema".to_string(),
            password_hash: None,
            seat_count: 4,
            control_mode: "shared".to_string(),
            persistent: true,
            knock_required: false,
            custom_backdrop: None,
            watchlist_md: String::new(),
            created_at: now,
            updated_at: now,
        };
        let _ = self.db.upsert_room(&rec);
        let room = Arc::new(RwLock::new(LiveRoom::from_record(&rec)));
        self.rooms.write().await.insert(clean, Arc::clone(&room));
        room
    }

    pub async fn delete_room(&self, slug: &str) -> Result<(), String> {
        let clean = sanitize_slug(slug);
        if clean == "screening" {
            return Err("Your main Screening Room cannot be deleted.".to_string());
        }
        let removed = self.rooms.write().await.remove(&clean);
        if let Some(room_arc) = removed {
            let r = room_arc.read().await;
            r.broadcast_json(&json!({
                "type": "toast",
                "level": "warn",
                "message": "This room was removed by the host."
            }));
        }
        self.media_registry.cleanup_room_drops(&clean);
        let _ = self.db.delete_room_by_slug(&clean);
        let mut def = self.default_slug.write().await;
        if *def == clean {
            *def = "screening".to_string();
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn create_room(
        &self,
        name: String,
        slug_opt: Option<String>,
        _category: String,
        visibility: String,
        environment: String,
        password: Option<String>,
        seat_count: usize,
        knock_required: bool,
        persistent: bool,
    ) -> RoomPublicSummary {
        let slug = sanitize_slug(slug_opt.as_deref().unwrap_or(&name));
        let now = Utc::now().timestamp();
        let password_hash = password
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(hash_password);

        let rec = RoomRecord {
            id: Uuid::new_v4().to_string(),
            slug: slug.clone(),
            name: if name.trim().is_empty() {
                "Screening Room".to_string()
            } else {
                name.trim().to_string()
            },
            category: "Movies".to_string(),
            visibility: if visibility == "public" {
                "public".to_string()
            } else {
                "private".to_string()
            },
            environment: normalize_environment(&environment),
            password_hash,
            seat_count: seat_count.clamp(MIN_SEATS, MAX_SEATS) as i64,
            control_mode: "shared".to_string(),
            persistent,
            knock_required,
            custom_backdrop: None,
            watchlist_md: String::new(),
            created_at: now,
            updated_at: now,
        };

        if persistent {
            let _ = self.db.upsert_room(&rec);
        }

        let live = LiveRoom::from_record(&rec);
        let summary = live.summary();
        self.rooms
            .write()
            .await
            .insert(slug.clone(), Arc::new(RwLock::new(live)));
        *self.default_slug.write().await = slug;
        summary
    }

    pub async fn list_lobby_rooms(&self, include_private: bool) -> Vec<RoomPublicSummary> {
        let rooms = self.rooms.read().await;
        let mut out = Vec::new();
        for room_arc in rooms.values() {
            let r = room_arc.read().await;
            if include_private || r.visibility == "public" {
                out.push(r.summary());
            }
        }
        out.sort_by(|a, b| b.viewer_count.cmp(&a.viewer_count).then(a.name.cmp(&b.name)));
        out
    }

    pub async fn total_connected_viewers(&self) -> usize {
        let rooms = self.rooms.read().await;
        let mut total = 0usize;
        for r in rooms.values() {
            total += r.read().await.participants.len();
        }
        total
    }

    /// Counts ONLY remote (non-local) active viewers — used by TunnelSupervisor so a local host
    /// on 127.0.0.1 never tricks the tunnel health monitor into thinking a dead tunnel is alive.
    pub async fn remote_connected_viewers(&self) -> usize {
        let rooms = self.rooms.read().await;
        let mut total = 0usize;
        for r in rooms.values() {
            total += r
                .read()
                .await
                .participants
                .values()
                .filter(|p| !p.is_local)
                .count();
        }
        total
    }

    pub async fn connected_viewer_names(&self) -> Vec<(String, String, String)> {
        let rooms = self.rooms.read().await;
        let mut list = Vec::new();
        for (slug, r_arc) in rooms.iter() {
            let r = r_arc.read().await;
            for p in r.participants.values() {
                let state = if let Some(ref f) = p.local_file {
                    format!("Movie ready ({})", f.file_name)
                } else if p.seat_index.is_some() {
                    "Seated".to_string()
                } else {
                    "Stepped away".to_string()
                };
                list.push((p.display_name.clone(), slug.clone(), state));
            }
        }
        list
    }

    pub async fn update_default_room_pin(&self, pin: &str) {
        let slug = self.default_slug.read().await.clone();
        let room_arc = self.get_or_create_room(&slug).await;
        let mut r = room_arc.write().await;
        r.password_hash = if pin.trim().is_empty() {
            None
        } else {
            Some(hash_password(pin.trim()))
        };
        if r.persistent {
            let _ = self.db.upsert_room(&r.to_record());
        }
        r.broadcast_snapshot();
    }

    pub async fn set_host_selected_movie(
        &self,
        slug: &str,
        entry: HostMediaEntry,
        resume_position_sec: Option<f64>,
    ) {
        let room_arc = self.get_or_create_room(slug).await;
        let mut r = room_arc.write().await;
        let now_ms = Utc::now().timestamp_millis();
        let saved_pos = resume_position_sec.or_else(|| {
            self.db
                .find_resume_point(Some(&entry.file_hash), Some(&format!("file:{}", entry.file_name)))
                .ok()
                .flatten()
                .map(|h| h.position_sec)
        });

        r.media.active_app = "twin_play".to_string();
        r.media.title = entry.file_name.clone();
        r.media.media_key = format!("file:{}", entry.file_name.to_lowercase());
        r.media.file_hash = Some(entry.file_hash.clone());
        r.media.duration_sec = entry.duration_sec;
        r.media.host_media_token = Some(entry.token.clone());
        r.media.host_media_info = Some(entry.clone());
        r.media.playing = false;
        r.clear_buffer_hold();
        r.media.position_sec = saved_pos.unwrap_or(0.0);
        r.media.state_updated_at_ms = now_ms;

        // Populate host participant's local_file automatically so `file_match` counts the host!
        let host_info = LocalFileInfo {
            file_name: entry.file_name.clone(),
            size_bytes: entry.size_bytes,
            file_hash: entry.file_hash.clone(),
            duration_sec: entry.duration_sec,
            has_audio: !entry.needs_audio_remux,
            audio_warning: if entry.needs_audio_remux {
                Some("Audio format needs automatic compatibility fix.".to_string())
            } else {
                None
            },
            source_kind: "local_file".to_string(),
        };
        for p in r.participants.values_mut() {
            if p.is_local || p.role == RoomRole::Host {
                p.local_file = Some(host_info.clone());
            }
        }

        let _ = self.db.upsert_watch_checkpoint(
            Some(&entry.file_hash),
            &r.media.media_key,
            &entry.file_name,
            "twin_play",
            entry.duration_sec,
            r.media.position_sec,
            Some(&entry.disk_path.display().to_string()),
            slug,
            &r.participants
                .values()
                .map(|p| p.display_name.clone())
                .collect::<Vec<_>>(),
        );

        r.broadcast_snapshot();
    }

    pub async fn broadcast_tunnel_rotated(&self, new_url: &str) {
        let rooms = self.rooms.read().await;
        for room_arc in rooms.values() {
            let r = room_arc.read().await;
            r.broadcast_high_priority(&json!({
                "type": "tunnel_rotated",
                "new_url": new_url,
                "room_url": format!("{}/r/{}", new_url.trim_end_matches('/'), r.slug),
                "message": "Internet link refreshed automatically."
            }));
        }
    }

    pub async fn verify_room_access(
        &self,
        slug: &str,
        password: Option<&str>,
        ip_key: &str,
    ) -> Result<(), (u16, String)> {
        if let Err(wait_sec) = self.rate_limiter.check_allowed(ip_key) {
            return Err((
                429,
                format!("Too many wrong PIN attempts. Try again in {wait_sec}s."),
            ));
        }
        let room_arc = self.get_or_create_room(slug).await;
        let r = room_arc.read().await;
        if let Some(ref hash) = r.password_hash {
            let provided = password.unwrap_or("");
            if !verify_password(provided, hash) {
                self.rate_limiter.record_failure(ip_key);
                return Err((401, "Incorrect room PIN / password.".to_string()));
            }
            self.rate_limiter.record_success(ip_key);
        }
        Ok(())
    }

    /// Generation-safe disconnect handler: ONLY removes `user_id` if `current.conn_id == conn_id`!
    /// Prevents a slow-closing zombie socket from evicting a newly reconnected live session.
    pub async fn handle_participant_disconnect(&self, slug: &str, user_id: &str, conn_id: u64) {
        let room_arc = self.get_or_create_room(slug).await;
        let pause_on_drop = *self.pause_on_disconnect.read().await;
        let rewind_sec = *self.disconnect_rewind_sec.read().await;

        let mut r = room_arc.write().await;

        // Check generation token before touching live participant state!
        if let Some(cur) = r.participants.get(user_id) {
            if cur.conn_id != conn_id {
                return;
            }
        } else {
            if r.pending_knocks.remove(user_id).is_some() {
                r.broadcast_snapshot();
            }
            return;
        }

        if let Some((active_cid, _)) = r.active_conns.get(user_id) {
            if *active_cid == conn_id {
                r.active_conns.remove(user_id);
            }
        }

        let removed = r.participants.remove(user_id);
        r.pending_knocks.remove(user_id);
        r.last_buffer_hold_by_user.remove(user_id);

        if let Some(departed) = removed {
            let was_host = departed.role == RoomRole::Host;
            let now_ms = Utc::now().timestamp_millis();

            // Preserve exact seat_index so ghost seat stays right where the partner was sitting!
            let cutoff_ms = now_ms - 5 * 60 * 1000;
            r.disconnected_peers
                .retain(|_, d| d.disconnected_at_ms >= cutoff_ms);
            r.disconnected_peers.insert(
                user_id.to_string(),
                DisconnectedPeer {
                    user_id: user_id.to_string(),
                    display_name: departed.display_name.clone(),
                    avatar_color: departed.avatar_color.clone(),
                    avatar_rev: departed.avatar_rev.clone(),
                    seat_index: departed.seat_index,
                    disconnected_at_ms: now_ms,
                },
            );

            if was_host && !r.participants.is_empty() {
                if let Some(next_id) = r
                    .participants
                    .values()
                    .find(|p| p.role == RoomRole::Mod)
                    .or_else(|| r.participants.values().next())
                    .map(|p| p.user_id.clone())
                {
                    if let Some(next_host) = r.participants.get_mut(&next_id) {
                        next_host.role = RoomRole::Host;
                    }
                }
            }

            // If the departing peer was the one holding playback for buffering, clear buffer-hold cleanly
            if r.media.paused_for_buffering && !r.participants.values().any(|p| p.is_buffering) {
                r.clear_buffer_hold();
            }

            let mut paused_on_drop = false;
            if pause_on_drop && r.media.playing && !r.participants.is_empty() {
                paused_on_drop = true;
                let exact_pos = r.media.computed_position(now_ms);
                let rewound = (exact_pos - rewind_sec).max(0.0);
                r.media.playing = false;
                r.clear_buffer_hold();
                r.media.position_sec = rewound;
                r.media.state_updated_at_ms = now_ms;

                if !r.media.media_key.is_empty() {
                    let mut partner_names: Vec<String> = r
                        .participants
                        .values()
                        .map(|p| p.display_name.clone())
                        .collect();
                    partner_names.push(departed.display_name.clone());
                    let _ = self.db.upsert_watch_checkpoint(
                        r.media.file_hash.as_deref(),
                        &r.media.media_key,
                        &r.media.title,
                        &r.media.active_app,
                        r.media.duration_sec,
                        rewound,
                        r.media
                            .host_media_info
                            .as_ref()
                            .map(|m| m.disk_path.to_string_lossy().to_string())
                            .as_deref(),
                        slug,
                        &partner_names,
                    );
                }

                r.broadcast_high_priority(&json!({
                    "type": "partner_disconnected_pause",
                    "user_id": user_id,
                    "user_name": departed.display_name,
                    "position_sec": rewound,
                    "message": format!(
                        "{} lost connection — paused at {} so they don't miss anything.",
                        departed.display_name,
                        format_timecode(rewound)
                    )
                }));
            }

            if !paused_on_drop && !r.participants.is_empty() {
                r.broadcast_high_priority(&json!({
                    "type": "peer_disconnected_notice",
                    "user_id": user_id,
                    "user_name": departed.display_name,
                    "message": format!("{} disconnected — waiting for them to reconnect.", departed.display_name)
                }));
            }

            if r.participants.is_empty() && !r.persistent {
                self.media_registry.cleanup_room_drops(slug);
            }

            r.broadcast_high_priority(&json!({
                "type": "peer_left",
                "user_id": user_id,
                "display_name": departed.display_name
            }));
            r.broadcast_snapshot();
        }
    }

    /// Kept for clean API compatibility with main.rs and cli.rs shutdown hooks.
    pub async fn stop_all_virtual_browsers(&self) {}

    pub fn persist_checkpoint(
        &self,
        r: &LiveRoom,
        position_sec: f64,
    ) -> Result<Option<WatchHistoryEntry>, String> {
        if r.media.media_key.is_empty() && r.media.title.is_empty() {
            return Ok(None);
        }
        let key = if r.media.media_key.is_empty() {
            format!("title:{}", r.media.title.to_lowercase())
        } else {
            r.media.media_key.clone()
        };
        let partners: Vec<String> = r
            .participants
            .values()
            .map(|p| p.display_name.clone())
            .collect();
        self.db.upsert_watch_checkpoint(
            r.media.file_hash.as_deref(),
            &key,
            if r.media.title.is_empty() {
                "Untitled Media"
            } else {
                &r.media.title
            },
            &r.media.active_app,
            r.media.duration_sec,
            position_sec,
            r.media
                .host_media_info
                .as_ref()
                .map(|m| m.disk_path.to_string_lossy().to_string())
                .as_deref(),
            &r.slug,
            &partners,
        )?;
        self.db
            .find_resume_point(r.media.file_hash.as_deref(), Some(&key))
    }

    pub fn get_queue(&self, room_id: &str) -> Vec<QueueItemRecord> {
        self.db.list_queue(room_id).unwrap_or_default()
    }

    pub fn get_recent_chat(&self, room_id: &str, before_id: Option<i64>) -> Vec<ChatRecord> {
        self.db
            .get_chat_messages(room_id, before_id, 80)
            .unwrap_or_default()
    }
}

pub fn format_timecode(sec: f64) -> String {
    let total = sec.max(0.0) as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h:02}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

/// Checks if a user's buffer-hold cooldown (10s) has elapsed to prevent pause thrashing on 2G links.
pub fn can_trigger_buffer_hold(r: &LiveRoom, user_id: &str) -> bool {
    match r.last_buffer_hold_by_user.get(user_id) {
        Some(prev) => prev.elapsed() >= Duration::from_secs(10),
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_participant(uid: &str, name: &str, seat: Option<usize>, conn_id: u64, is_local: bool) -> Participant {
        Participant {
            user_id: uid.into(),
            display_name: name.into(),
            avatar_color: "#e8a849".into(),
            avatar_rev: Some("a1b2c3".into()),
            status_text: String::new(),
            role: if is_local { RoomRole::Host } else { RoomRole::Member },
            seat_index: seat,
            mic_muted: true,
            cam_on: false,
            deafened: false,
            screen_sharing: false,
            is_buffering: false,
            rtt_ms: 25,
            local_file: None,
            ip_hash: None,
            is_local,
            conn_id,
        }
    }

    #[tokio::test]
    async fn conn_id_prevents_stale_socket_from_evicting_reconnected_user() {
        let db = VaultDb::open_in_memory().unwrap();
        let cfg = AppConfig::default();
        let hub = RoomHub::new(db, &cfg);
        let room_arc = hub.get_or_create_room("screening").await;

        {
            let mut r = room_arc.write().await;
            // Reconnected user now has conn_id = 2
            r.participants.insert("u1".into(), mk_participant("u1", "Alex", Some(0), 2, false));
        }

        // Old zombie socket (conn_id = 1) closes late -> MUST NOT remove u1!
        hub.handle_participant_disconnect("screening", "u1", 1).await;
        assert!(room_arc.read().await.participants.contains_key("u1"));

        // Active socket (conn_id = 2) closes -> removes u1 & records ghost seat 0!
        hub.handle_participant_disconnect("screening", "u1", 2).await;
        let r = room_arc.read().await;
        assert!(!r.participants.contains_key("u1"));
        assert_eq!(r.disconnected_peers.get("u1").and_then(|d| d.seat_index), Some(0));
    }

    #[tokio::test]
    async fn custom_seat_count_supports_1_to_20_and_compacts_on_shrink() {
        let db = VaultDb::open_in_memory().unwrap();
        let cfg = AppConfig::default();
        let hub = RoomHub::new(db, &cfg);
        let room_arc = hub.get_or_create_room("screening").await;

        let mut r = room_arc.write().await;
        r.set_seat_count(7);
        assert_eq!(r.seat_count, 7);

        r.participants.insert("u1".into(), mk_participant("u1", "A", Some(1), 1, true));
        r.participants.insert("u2".into(), mk_participant("u2", "B", Some(5), 2, false));
        r.participants.insert("u3".into(), mk_participant("u3", "C", Some(6), 3, false));

        // Shrink to 3 seats -> u2 & u3 compact cleanly into seats 0 and 2!
        r.set_seat_count(3);
        assert_eq!(r.seat_count, 3);
        assert!(r.participants.values().all(|p| p.seat_index.unwrap() < 3));

        // Shrink to 1 seat -> only 1 seated, others cleanly unseated (no orphaned seat_index >= 1!)
        r.set_seat_count(1);
        assert_eq!(r.seat_count, 1);
        assert!(r.participants.values().all(|p| p.seat_index.map(|i| i < 1).unwrap_or(true)));

        // Clamp bounds 1..=20
        r.set_seat_count(0);
        assert_eq!(r.seat_count, 1);
        r.set_seat_count(99);
        assert_eq!(r.seat_count, 20);
    }

    #[tokio::test]
    async fn slim_snapshot_stays_under_4kb_even_with_large_subtitle() {
        let db = VaultDb::open_in_memory().unwrap();
        let cfg = AppConfig::default();
        let hub = RoomHub::new(db, &cfg);
        let room_arc = hub.get_or_create_room("screening").await;

        let mut r = room_arc.write().await;
        r.subtitle_vtt = Some("WEBVTT\n\n".to_string() + &"00:00:01.000 --> 00:00:03.000\nLine\n\n".repeat(12_000));
        r.media.subtitle_name = Some("movie.srt".into());
        r.media.subtitle_rev = 1;
        r.participants.insert("u1".into(), mk_participant("u1", "Host", Some(0), 1, true));
        r.participants.insert("u2".into(), mk_participant("u2", "Guest", Some(1), 2, false));

        let serialized = serde_json::to_string(&r.snapshot()).unwrap();
        assert!(
            serialized.len() < 4096,
            "Slim snapshot must stay under 4 KB (got {} bytes)",
            serialized.len()
        );
    }

    #[tokio::test]
    async fn hybrid_twin_play_matches_local_and_direct_link_and_disconnect_autopause() {
        let db = VaultDb::open_in_memory().unwrap();
        let cfg = AppConfig::default();
        let hub = RoomHub::new(db.clone(), &cfg);
        let room_arc = hub.get_or_create_room("screening").await;

        {
            let mut r = room_arc.write().await;
            let mut host = mk_participant("u1", "Host", Some(0), 1, true);
            host.local_file = Some(LocalFileInfo {
                file_name: "dune2.mkv".into(),
                size_bytes: 5_000_000_000,
                file_hash: "abc123".into(),
                duration_sec: 9960.0,
                has_audio: true,
                audio_warning: None,
                source_kind: "local_file".into(),
            });
            let mut guest = mk_participant("u2", "Partner", Some(1), 2, false);
            guest.local_file = Some(LocalFileInfo {
                file_name: "dune2-stream.mp4".into(),
                size_bytes: 0,
                file_hash: String::new(),
                duration_sec: 9960.8,
                has_audio: true,
                audio_warning: None,
                source_kind: "direct_url".into(),
            });
            r.participants.insert("u1".into(), host);
            r.participants.insert("u2".into(), guest);

            let m = r.compute_file_match();
            assert_eq!(m.status, "compatible_duration");
            assert!(m.message.contains("Hybrid"));

            r.media.playing = true;
            r.media.position_sec = 1200.0;
            r.media.duration_sec = 9960.0;
            r.media.title = "Dune Part Two".into();
            r.media.media_key = "file:dune2.mkv".into();
            r.media.file_hash = Some("abc123".into());
            r.media.state_updated_at_ms = Utc::now().timestamp_millis();
        }

        assert_eq!(hub.remote_connected_viewers().await, 1);
        hub.handle_participant_disconnect("screening", "u2", 2).await;

        let r = room_arc.read().await;
        assert!(!r.media.playing, "Room must auto-pause on partner disconnect");
        assert!(r.media.position_sec <= 1199.0 && r.media.position_sec >= 1197.0);

        let saved = db.find_resume_point(Some("abc123"), None).unwrap().unwrap();
        assert!((saved.position_sec - r.media.position_sec).abs() < 0.2);
    }
}

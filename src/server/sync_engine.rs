use crate::config::AppConfig;
use crate::db::{ChatRecord, QueueItemRecord, RoomRecord, VaultDb, WatchHistoryEntry};
use crate::server::media_helper::{HostMediaEntry, MediaRegistry};
use crate::server::security::{hash_password, sanitize_slug, verify_password, AuthRateLimiter};
use crate::server::virtual_browser::VirtualBrowserSession;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tokio::sync::{broadcast, RwLock};
use uuid::Uuid;

const MAX_WHITEBOARD_STROKES: usize = 1200;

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
    pub audio_warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Participant {
    pub user_id: String,
    pub display_name: String,
    pub avatar_color: String,
    pub avatar_data_url: Option<String>,
    pub status_text: String,
    pub role: RoomRole,
    pub seat_index: Option<usize>,
    pub mic_muted: bool,
    pub cam_on: bool,
    pub deafened: bool,
    pub screen_sharing: bool,
    pub is_buffering: bool,
    pub ready_for_countdown: bool,
    pub rtt_ms: u32,
    pub local_file: Option<LocalFileInfo>,
    #[serde(skip_serializing)]
    pub ip_hash: Option<String>,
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
    pub avatar_data_url: Option<String>,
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
pub struct IptvChannel {
    pub name: String,
    pub url: String,
    pub group: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PollOption {
    pub id: usize,
    pub label: String,
    pub votes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomPoll {
    pub id: String,
    pub question: String,
    pub created_by: String,
    pub options: Vec<PollOption>,
    pub closed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PomodoroState {
    pub running: bool,
    pub phase: String, // "focus" | "break"
    pub duration_sec: u64,
    pub ends_at_ms: i64,
    pub remaining_sec: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WhiteboardStroke {
    pub id: String,
    pub author: String,
    pub color: String,
    pub width: f32,
    pub tool: String, // "pen" | "highlighter" | "eraser"
    pub points: Vec<[f32; 2]>,
    pub overlay: bool, // true = pause-frame cinema telestrator
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaSyncState {
    pub active_app: String,
    pub title: String,
    pub media_url: String,
    pub media_key: String,
    pub file_hash: Option<String>,
    pub host_media_token: Option<String>,
    pub host_media_info: Option<HostMediaEntry>,
    pub playing: bool,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub playback_rate: f64,
    pub state_updated_at_ms: i64,
    pub subtitle_name: Option<String>,
    pub subtitle_vtt: Option<String>,
    pub subtitle_offset_sec: f64,
    pub iptv_channels: Vec<IptvChannel>,
    pub presenter_file_id: Option<String>,
    pub presenter_page: usize,
    pub vbrowser_url: String,
    pub vbrowser_control: String, // "host" | "shared"
    pub vbrowser_privacy_shield: bool,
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
            position_sec: 0.0,
            duration_sec: 0.0,
            playback_rate: 1.0,
            state_updated_at_ms: Utc::now().timestamp_millis(),
            subtitle_name: None,
            subtitle_vtt: None,
            subtitle_offset_sec: 0.0,
            iptv_channels: Vec::new(),
            presenter_file_id: None,
            presenter_page: 1,
            vbrowser_url: "https://www.youtube.com".to_string(),
            vbrowser_control: "shared".to_string(),
            vbrowser_privacy_shield: false,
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
    pub category: String,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomSnapshot {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub category: String,
    pub visibility: String,
    pub environment: String,
    pub custom_backdrop: Option<String>,
    pub has_password: bool,
    pub knock_required: bool,
    pub seat_count: usize,
    pub seats_locked: bool,
    pub control_mode: String, // "shared" | "mods" | "host_only"
    pub slow_mode_sec: u64,
    pub spatial_audio_default: bool,
    pub watchlist_md: String,
    pub media: MediaSyncState,
    pub participants: Vec<Participant>,
    pub disconnected_peers: Vec<DisconnectedPeer>,
    pub pending_knocks: Vec<KnockRequest>,
    pub file_match: FileMatchSummary,
    pub pomodoro: PomodoroState,
    pub active_poll: Option<RoomPoll>,
    pub break_ends_at_ms: Option<i64>,
    pub break_label: Option<String>,
    pub countdown_ends_at_ms: Option<i64>,
    pub whiteboard_strokes: Vec<WhiteboardStroke>,
    pub server_time_ms: i64,
}

#[derive(Debug, Clone)]
pub struct RoomBroadcast {
    pub target_user_id: Option<String>,
    pub exclude_user_id: Option<String>,
    pub payload: String,
}

pub struct LiveRoom {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub category: String,
    pub visibility: String,
    pub environment: String,
    pub custom_backdrop: Option<String>,
    pub password_hash: Option<String>,
    pub knock_required: bool,
    pub persistent: bool,
    pub seat_count: usize,
    pub seats_locked: bool,
    pub control_mode: String,
    pub slow_mode_sec: u64,
    pub watchlist_md: String,
    pub media: MediaSyncState,
    pub participants: HashMap<String, Participant>,
    pub disconnected_peers: HashMap<String, DisconnectedPeer>,
    pub pending_knocks: HashMap<String, KnockRequest>,
    pub approved_users: HashSet<String>,
    pub pomodoro: PomodoroState,
    pub active_poll: Option<RoomPoll>,
    pub break_ends_at_ms: Option<i64>,
    pub break_label: Option<String>,
    pub countdown_ends_at_ms: Option<i64>,
    pub whiteboard_strokes: Vec<WhiteboardStroke>,
    pub vbrowser: Option<Arc<VirtualBrowserSession>>,
    pub tx: broadcast::Sender<RoomBroadcast>,
}

impl LiveRoom {
    pub fn from_record(rec: &RoomRecord) -> Self {
        let (tx, _) = broadcast::channel(512);
        Self {
            id: rec.id.clone(),
            slug: rec.slug.clone(),
            name: rec.name.clone(),
            category: rec.category.clone(),
            visibility: rec.visibility.clone(),
            environment: rec.environment.clone(),
            custom_backdrop: rec.custom_backdrop.clone(),
            password_hash: rec.password_hash.clone(),
            knock_required: rec.knock_required,
            persistent: rec.persistent,
            seat_count: rec.seat_count.clamp(2, 16) as usize,
            seats_locked: false,
            control_mode: rec.control_mode.clone(),
            slow_mode_sec: 0,
            watchlist_md: rec.watchlist_md.clone(),
            media: MediaSyncState::default(),
            participants: HashMap::new(),
            disconnected_peers: HashMap::new(),
            pending_knocks: HashMap::new(),
            approved_users: HashSet::new(),
            pomodoro: PomodoroState {
                running: false,
                phase: "focus".to_string(),
                duration_sec: 25 * 60,
                ends_at_ms: 0,
                remaining_sec: 25 * 60,
            },
            active_poll: None,
            break_ends_at_ms: None,
            break_label: None,
            countdown_ends_at_ms: None,
            whiteboard_strokes: Vec::new(),
            vbrowser: None,
            tx,
        }
    }

    pub fn to_record(&self) -> RoomRecord {
        let now = Utc::now().timestamp();
        RoomRecord {
            id: self.id.clone(),
            slug: self.slug.clone(),
            name: self.name.clone(),
            category: self.category.clone(),
            visibility: self.visibility.clone(),
            environment: self.environment.clone(),
            password_hash: self.password_hash.clone(),
            seat_count: self.seat_count as i64,
            control_mode: self.control_mode.clone(),
            persistent: self.persistent,
            knock_required: self.knock_required,
            custom_backdrop: self.custom_backdrop.clone(),
            watchlist_md: self.watchlist_md.clone(),
            created_at: now,
            updated_at: now,
        }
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
                message: "Select the movie file on your computer to start Twin-Play.".to_string(),
                max_duration_diff_sec: 0.0,
                ready_count,
                total_count,
            };
        }

        if total_count > 1 && ready_count < total_count {
            return FileMatchSummary {
                status: "waiting".to_string(),
                message: format!("{ready_count} of {total_count} viewers have loaded their local movie file."),
                max_duration_diff_sec: 0.0,
                ready_count,
                total_count,
            };
        }

        if ready_count == 1 {
            return FileMatchSummary {
                status: "exact_match".to_string(),
                message: format!("Ready: {} (waiting for partner or press Play)", loaded[0].file_name),
                max_duration_diff_sec: 0.0,
                ready_count,
                total_count,
            };
        }

        let first_hash = &loaded[0].file_hash;
        let all_same_hash = loaded.iter().all(|f| &f.file_hash == first_hash && !first_hash.is_empty());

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

        if all_same_hash {
            FileMatchSummary {
                status: "exact_match".to_string(),
                message: "Exact File Match — identical cut & encode across all devices.".to_string(),
                max_duration_diff_sec: diff,
                ready_count,
                total_count,
            }
        } else if diff <= 2.0 {
            FileMatchSummary {
                status: "compatible_duration".to_string(),
                message: format!(
                    "Different encode (e.g. 4K vs 1080p) — same cut (±{diff:.1}s). Sync compatible!"
                ),
                max_duration_diff_sec: diff,
                ready_count,
                total_count,
            }
        } else {
            FileMatchSummary {
                status: "duration_mismatch".to_string(),
                message: format!(
                    "Edition mismatch detected! File durations differ by {:.1}s — check Theatrical vs Extended Cut.",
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

    pub fn summary(&self) -> RoomPublicSummary {
        RoomPublicSummary {
            id: self.id.clone(),
            slug: self.slug.clone(),
            name: self.name.clone(),
            category: self.category.clone(),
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
            id: self.id.clone(),
            slug: self.slug.clone(),
            name: self.name.clone(),
            category: self.category.clone(),
            visibility: self.visibility.clone(),
            environment: self.environment.clone(),
            custom_backdrop: self.custom_backdrop.clone(),
            has_password: self.password_hash.is_some(),
            knock_required: self.knock_required,
            seat_count: self.seat_count,
            seats_locked: self.seats_locked,
            control_mode: self.control_mode.clone(),
            slow_mode_sec: self.slow_mode_sec,
            spatial_audio_default: true,
            watchlist_md: self.watchlist_md.clone(),
            media,
            participants,
            disconnected_peers,
            pending_knocks,
            file_match: self.compute_file_match(),
            pomodoro: self.pomodoro.clone(),
            active_poll: self.active_poll.clone(),
            break_ends_at_ms: self.break_ends_at_ms,
            break_label: self.break_label.clone(),
            countdown_ends_at_ms: self.countdown_ends_at_ms,
            whiteboard_strokes: self.whiteboard_strokes.clone(),
            server_time_ms: now_ms,
        }
    }

    pub fn broadcast_json(&self, val: &Value) {
        let _ = self.tx.send(RoomBroadcast {
            target_user_id: None,
            exclude_user_id: None,
            payload: val.to_string(),
        });
    }

    pub fn broadcast_except(&self, exclude_user: &str, val: &Value) {
        let _ = self.tx.send(RoomBroadcast {
            target_user_id: None,
            exclude_user_id: Some(exclude_user.to_string()),
            payload: val.to_string(),
        });
    }

    pub fn send_to_user(&self, target_user: &str, val: &Value) {
        let _ = self.tx.send(RoomBroadcast {
            target_user_id: Some(target_user.to_string()),
            exclude_user_id: None,
            payload: val.to_string(),
        });
    }

    pub fn broadcast_snapshot(&self) {
        let snap = self.snapshot();
        self.broadcast_json(&json!({
            "type": "room_state",
            "room": snap
        }));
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

        // Load persistent rooms from SQLite
        let mut map = HashMap::new();
        if let Ok(records) = db.list_persistent_rooms() {
            for rec in records {
                let slug = rec.slug.clone();
                map.insert(slug, Arc::new(RwLock::new(LiveRoom::from_record(&rec))));
            }
        }

        // Always ensure default primary room exists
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
                environment: cfg.default_environment.clone(),
                password_hash: pw_hash,
                seat_count: 4,
                control_mode: "shared".to_string(),
                persistent: true,
                knock_required: cfg.knock_required,
                custom_backdrop: None,
                watchlist_md: "# Tonight's Watchlist\n- Add movies we want to watch next\n".to_string(),
                created_at: now,
                updated_at: now,
            };
            let _ = db.upsert_room(&rec);
            map.insert("screening".to_string(), Arc::new(RwLock::new(LiveRoom::from_record(&rec))));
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
            return Err("Your main Cinema Room cannot be deleted.".to_string());
        }
        let removed = self.rooms.write().await.remove(&clean);
        if let Some(room_arc) = removed {
            let mut r = room_arc.write().await;
            if let Some(vb) = r.vbrowser.take() {
                tokio::spawn(async move {
                    vb.stop().await;
                });
            }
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

    pub async fn create_room(
        &self,
        name: String,
        slug_opt: Option<String>,
        category: String,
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
            category: if category.trim().is_empty() {
                "Movies".to_string()
            } else {
                category
            },
            visibility: if visibility == "public" {
                "public".to_string()
            } else {
                "private".to_string()
            },
            environment: if environment.is_empty() {
                "cinema".to_string()
            } else {
                environment
            },
            password_hash,
            seat_count: seat_count.clamp(2, 16) as i64,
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
                    "Spectating".to_string()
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
        r.media.position_sec = saved_pos.unwrap_or(0.0);
        r.media.state_updated_at_ms = now_ms;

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
            r.broadcast_json(&json!({
                "type": "tunnel_rotated",
                "new_url": new_url,
                "room_url": format!("{}/r/{}", new_url.trim_end_matches('/'), r.slug),
                "message": "Cloudflare tunnel reconnected seamlessly with a fresh link."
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

    pub async fn handle_participant_disconnect(&self, slug: &str, user_id: &str) {
        let room_arc = self.get_or_create_room(slug).await;
        let pause_on_drop = *self.pause_on_disconnect.read().await;
        let rewind_sec = *self.disconnect_rewind_sec.read().await;

        let mut r = room_arc.write().await;
        let removed = r.participants.remove(user_id);
        r.pending_knocks.remove(user_id);

        if let Some(departed) = removed {
            let was_host = departed.role == RoomRole::Host;
            let now_ms = Utc::now().timestamp_millis();

            // Record recently disconnected peer for 5 minutes so watchmates see offline status
            let cutoff_ms = now_ms - 5 * 60 * 1000;
            r.disconnected_peers.retain(|_, d| d.disconnected_at_ms >= cutoff_ms);
            r.disconnected_peers.insert(
                user_id.to_string(),
                DisconnectedPeer {
                    user_id: user_id.to_string(),
                    display_name: departed.display_name.clone(),
                    avatar_color: departed.avatar_color.clone(),
                    avatar_data_url: departed.avatar_data_url.clone(),
                    disconnected_at_ms: now_ms,
                },
            );

            // Promote next host if host left and others remain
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

            let mut paused_on_drop = false;
            // Partner disconnect protection: auto-pause + rewind 2s + save checkpoint!
            if pause_on_drop && r.media.playing && !r.participants.is_empty() {
                paused_on_drop = true;
                let exact_pos = r.media.computed_position(now_ms);
                let rewound = (exact_pos - rewind_sec).max(0.0);
                r.media.playing = false;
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

                r.broadcast_json(&json!({
                    "type": "partner_disconnected_pause",
                    "user_name": departed.display_name,
                    "position_sec": rewound,
                    "message": format!(
                        "{} lost connection — Auto-paused at {} so nobody misses a scene.",
                        departed.display_name,
                        format_timecode(rewound)
                    )
                }));
            }

            if !paused_on_drop && !r.participants.is_empty() {
                r.broadcast_json(&json!({
                    "type": "toast",
                    "level": "warn",
                    "message": format!("{} disconnected — waiting for them to reconnect…", departed.display_name)
                }));
            }

            // Stop virtual browser immediately if room becomes empty (Zero Idle RAM!)
            if r.participants.is_empty() {
                if let Some(vb) = r.vbrowser.take() {
                    tokio::spawn(async move {
                        vb.stop().await;
                    });
                }
                if !r.persistent {
                    self.media_registry.cleanup_room_drops(slug);
                }
            }

            r.broadcast_json(&json!({
                "type": "peer_left",
                "user_id": user_id,
                "display_name": departed.display_name
            }));
            r.broadcast_snapshot();
        }
    }

    pub async fn stop_all_virtual_browsers(&self) {
        let rooms = self.rooms.read().await;
        for r_arc in rooms.values() {
            let mut r = r_arc.write().await;
            if let Some(vb) = r.vbrowser.take() {
                vb.stop().await;
            }
        }
    }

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
        self.db.find_resume_point(r.media.file_hash.as_deref(), Some(&key))
    }

    pub fn append_stroke_bounded(r: &mut LiveRoom, stroke: WhiteboardStroke) {
        if r.whiteboard_strokes.len() >= MAX_WHITEBOARD_STROKES {
            r.whiteboard_strokes.remove(0);
        }
        r.whiteboard_strokes.push(stroke);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn twin_play_hash_match_and_disconnect_autopause() {
        let db = VaultDb::open_in_memory().unwrap();
        let cfg = AppConfig::default();
        let hub = RoomHub::new(db.clone(), &cfg);
        let room_arc = hub.get_or_create_room("screening").await;

        {
            let mut r = room_arc.write().await;
            r.participants.insert(
                "u1".into(),
                Participant {
                    user_id: "u1".into(),
                    display_name: "Host".into(),
                    avatar_color: "#E5A93C".into(),
                    avatar_data_url: None,
                    status_text: String::new(),
                    role: RoomRole::Host,
                    seat_index: Some(0),
                    mic_muted: false,
                    cam_on: false,
                    deafened: false,
                    screen_sharing: false,
                    is_buffering: false,
                    ready_for_countdown: true,
                    rtt_ms: 10,
                    local_file: Some(LocalFileInfo {
                        file_name: "dune2.mkv".into(),
                        size_bytes: 5_000_000_000,
                        file_hash: "abc123".into(),
                        duration_sec: 9960.0,
                        has_audio: true,
                        audio_warning: None,
                    }),
                    ip_hash: None,
                },
            );
            r.participants.insert(
                "u2".into(),
                Participant {
                    user_id: "u2".into(),
                    display_name: "Partner".into(),
                    avatar_color: "#34D399".into(),
                    avatar_data_url: None,
                    status_text: String::new(),
                    role: RoomRole::Member,
                    seat_index: Some(1),
                    mic_muted: false,
                    cam_on: false,
                    deafened: false,
                    screen_sharing: false,
                    is_buffering: false,
                    ready_for_countdown: true,
                    rtt_ms: 28,
                    local_file: Some(LocalFileInfo {
                        file_name: "dune2_1080p.mp4".into(),
                        size_bytes: 2_400_000_000,
                        file_hash: "def456".into(),
                        duration_sec: 9960.8,
                        has_audio: true,
                        audio_warning: None,
                    }),
                    ip_hash: None,
                },
            );

            let m = r.compute_file_match();
            assert_eq!(m.status, "compatible_duration");

            // Start playing at 1200s
            r.media.playing = true;
            r.media.position_sec = 1200.0;
            r.media.duration_sec = 9960.0;
            r.media.title = "Dune Part Two".into();
            r.media.media_key = "file:dune2.mkv".into();
            r.media.file_hash = Some("abc123".into());
            r.media.state_updated_at_ms = Utc::now().timestamp_millis();
        }

        // Simulate Partner losing Wi-Fi mid-movie!
        hub.handle_participant_disconnect("screening", "u2").await;

        let r = room_arc.read().await;
        assert!(!r.media.playing, "Room must auto-pause on partner disconnect");
        assert!(r.media.position_sec <= 1199.0 && r.media.position_sec >= 1197.0);

        let saved = db.find_resume_point(Some("abc123"), None).unwrap().unwrap();
        assert!((saved.position_sec - r.media.position_sec).abs() < 0.2);
    }
}

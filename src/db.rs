use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Arc, Mutex};

const MAX_CHAT_PER_ROOM: i64 = 1500;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomRecord {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub category: String,
    pub visibility: String,
    pub environment: String,
    pub password_hash: Option<String>,
    pub seat_count: i64,
    pub control_mode: String,
    pub persistent: bool,
    pub knock_required: bool,
    pub custom_backdrop: Option<String>,
    pub watchlist_md: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchHistoryEntry {
    pub id: i64,
    pub file_hash: Option<String>,
    pub media_key: String,
    pub title: String,
    pub media_mode: String,
    pub duration_sec: f64,
    pub position_sec: f64,
    pub local_path: Option<String>,
    pub room_slug: String,
    pub partners: Vec<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookmarkEntry {
    pub id: i64,
    pub media_key: String,
    pub title: String,
    pub position_sec: f64,
    pub note: String,
    pub author: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatRecord {
    pub id: i64,
    pub room_id: String,
    pub sender_id: String,
    pub sender_name: String,
    pub sender_color: String,
    pub content: String,
    pub reply_to: Option<i64>,
    pub media_timestamp: Option<f64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfileRecord {
    pub token: String,
    pub user_id: String,
    pub display_name: String,
    pub avatar_color: String,
    pub avatar_data_url: Option<String>,
    pub status_text: String,
    pub created_at: i64,
    pub last_seen: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FriendRecord {
    pub owner_id: String,
    pub friend_id: String,
    pub friend_name: String,
    pub avatar_color: String,
    pub added_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueueItemRecord {
    pub id: i64,
    pub room_id: String,
    pub title: String,
    pub url: String,
    pub media_type: String,
    pub added_by: String,
    pub votes: i64,
    pub created_at: i64,
}

#[derive(Clone)]
pub struct VaultDb {
    conn: Arc<Mutex<Connection>>,
}

impl VaultDb {
    pub fn open(path: &Path) -> Result<Self, String> {
        let conn = Connection::open(path).map_err(|e| format!("SQLite open error: {e}"))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )
        .map_err(|e| format!("SQLite pragma error: {e}"))?;

        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.init_schema()?;
        Ok(db)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS rooms (
                id TEXT PRIMARY KEY,
                slug TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT 'Movies',
                visibility TEXT NOT NULL DEFAULT 'private',
                environment TEXT NOT NULL DEFAULT 'cinema',
                password_hash TEXT,
                seat_count INTEGER NOT NULL DEFAULT 4,
                control_mode TEXT NOT NULL DEFAULT 'shared',
                persistent INTEGER NOT NULL DEFAULT 1,
                knock_required INTEGER NOT NULL DEFAULT 0,
                custom_backdrop TEXT,
                watchlist_md TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS watch_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                file_hash TEXT,
                media_key TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                media_mode TEXT NOT NULL DEFAULT 'twin_play',
                duration_sec REAL NOT NULL DEFAULT 0,
                position_sec REAL NOT NULL DEFAULT 0,
                local_path TEXT,
                room_slug TEXT NOT NULL DEFAULT 'screening',
                partners_json TEXT NOT NULL DEFAULT '[]',
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_watch_hash ON watch_history(file_hash);
            CREATE INDEX IF NOT EXISTS idx_watch_updated ON watch_history(updated_at DESC);

            CREATE TABLE IF NOT EXISTS bookmarks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                media_key TEXT NOT NULL,
                title TEXT NOT NULL,
                position_sec REAL NOT NULL,
                note TEXT NOT NULL,
                author TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_bookmarks_media ON bookmarks(media_key);

            CREATE TABLE IF NOT EXISTS chat_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                room_id TEXT NOT NULL,
                sender_id TEXT NOT NULL,
                sender_name TEXT NOT NULL,
                sender_color TEXT NOT NULL,
                content TEXT NOT NULL,
                reply_to INTEGER,
                media_timestamp REAL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_chat_room ON chat_messages(room_id, id DESC);

            CREATE TABLE IF NOT EXISTS profiles (
                token TEXT PRIMARY KEY,
                user_id TEXT UNIQUE NOT NULL,
                display_name TEXT NOT NULL,
                avatar_color TEXT NOT NULL,
                avatar_data_url TEXT,
                status_text TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                last_seen INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS friends (
                owner_id TEXT NOT NULL,
                friend_id TEXT NOT NULL,
                friend_name TEXT NOT NULL,
                avatar_color TEXT NOT NULL,
                added_at INTEGER NOT NULL,
                PRIMARY KEY (owner_id, friend_id)
            );

            CREATE TABLE IF NOT EXISTS room_bans (
                room_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                ip_hash TEXT,
                reason TEXT NOT NULL DEFAULT '',
                banned_at INTEGER NOT NULL,
                PRIMARY KEY (room_id, user_id)
            );

            CREATE TABLE IF NOT EXISTS room_queue (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                room_id TEXT NOT NULL,
                title TEXT NOT NULL,
                url TEXT NOT NULL,
                media_type TEXT NOT NULL DEFAULT 'web',
                added_by TEXT NOT NULL,
                votes INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_queue_room ON room_queue(room_id, id ASC);
            ",
        )
        .map_err(|e| format!("Schema init error: {e}"))?;
        Ok(())
    }

    pub fn upsert_room(&self, room: &RoomRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO rooms (id, slug, name, category, visibility, environment, password_hash, seat_count, control_mode, persistent, knock_required, custom_backdrop, watchlist_md, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)
             ON CONFLICT(slug) DO UPDATE SET
               name=excluded.name,
               category=excluded.category,
               visibility=excluded.visibility,
               environment=excluded.environment,
               password_hash=excluded.password_hash,
               seat_count=excluded.seat_count,
               control_mode=excluded.control_mode,
               persistent=excluded.persistent,
               knock_required=excluded.knock_required,
               custom_backdrop=excluded.custom_backdrop,
               watchlist_md=excluded.watchlist_md,
               updated_at=excluded.updated_at",
            params![
                room.id,
                room.slug,
                room.name,
                room.category,
                room.visibility,
                room.environment,
                room.password_hash,
                room.seat_count,
                room.control_mode,
                room.persistent as i64,
                room.knock_required as i64,
                room.custom_backdrop,
                room.watchlist_md,
                room.created_at,
                room.updated_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_persistent_rooms(&self) -> Result<Vec<RoomRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, slug, name, category, visibility, environment, password_hash, seat_count, control_mode, persistent, knock_required, custom_backdrop, watchlist_md, created_at, updated_at
                 FROM rooms WHERE persistent = 1 ORDER BY updated_at DESC LIMIT 50",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(RoomRecord {
                    id: r.get(0)?,
                    slug: r.get(1)?,
                    name: r.get(2)?,
                    category: r.get(3)?,
                    visibility: r.get(4)?,
                    environment: r.get(5)?,
                    password_hash: r.get(6)?,
                    seat_count: r.get(7)?,
                    control_mode: r.get(8)?,
                    persistent: r.get::<_, i64>(9)? != 0,
                    knock_required: r.get::<_, i64>(10)? != 0,
                    custom_backdrop: r.get(11)?,
                    watchlist_md: r.get(12)?,
                    created_at: r.get(13)?,
                    updated_at: r.get(14)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for item in rows {
            if let Ok(rec) = item {
                out.push(rec);
            }
        }
        Ok(out)
    }

    pub fn update_room_watchlist(&self, slug: &str, watchlist_md: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE rooms SET watchlist_md = ?1, updated_at = ?2 WHERE slug = ?3",
            params![watchlist_md, Utc::now().timestamp(), slug],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_room_by_slug(&self, slug: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let room_id: Option<String> = conn
            .query_row(
                "SELECT id FROM rooms WHERE slug = ?1",
                params![slug],
                |r| r.get(0),
            )
            .ok();
        if let Some(ref rid) = room_id {
            let _ = conn.execute("DELETE FROM chat_messages WHERE room_id = ?1", params![rid]);
            let _ = conn.execute("DELETE FROM room_queue WHERE room_id = ?1", params![rid]);
            let _ = conn.execute("DELETE FROM room_bans WHERE room_id = ?1", params![rid]);
        }
        let affected = conn
            .execute("DELETE FROM rooms WHERE slug = ?1", params![slug])
            .map_err(|e| e.to_string())?;
        Ok(affected > 0)
    }

    pub fn upsert_watch_checkpoint(
        &self,
        file_hash: Option<&str>,
        media_key: &str,
        title: &str,
        media_mode: &str,
        duration_sec: f64,
        position_sec: f64,
        local_path: Option<&str>,
        room_slug: &str,
        partners: &[String],
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let partners_json = serde_json::to_string(partners).unwrap_or_else(|_| "[]".to_string());
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO watch_history (file_hash, media_key, title, media_mode, duration_sec, position_sec, local_path, room_slug, partners_json, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
             ON CONFLICT(media_key) DO UPDATE SET
               file_hash=COALESCE(excluded.file_hash, watch_history.file_hash),
               title=excluded.title,
               media_mode=excluded.media_mode,
               duration_sec=CASE WHEN excluded.duration_sec > 0 THEN excluded.duration_sec ELSE watch_history.duration_sec END,
               position_sec=excluded.position_sec,
               local_path=COALESCE(excluded.local_path, watch_history.local_path),
               room_slug=excluded.room_slug,
               partners_json=excluded.partners_json,
               updated_at=excluded.updated_at",
            params![
                file_hash,
                media_key,
                title,
                media_mode,
                duration_sec,
                position_sec,
                local_path,
                room_slug,
                partners_json,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn find_resume_point(
        &self,
        file_hash: Option<&str>,
        media_key: Option<&str>,
    ) -> Result<Option<WatchHistoryEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<WatchHistoryEntry> {
            let p_json: String = r.get(9)?;
            let partners: Vec<String> = serde_json::from_str(&p_json).unwrap_or_default();
            Ok(WatchHistoryEntry {
                id: r.get(0)?,
                file_hash: r.get(1)?,
                media_key: r.get(2)?,
                title: r.get(3)?,
                media_mode: r.get(4)?,
                duration_sec: r.get(5)?,
                position_sec: r.get(6)?,
                local_path: r.get(7)?,
                room_slug: r.get(8)?,
                partners,
                updated_at: r.get(10)?,
            })
        };

        if let Some(hash) = file_hash.filter(|h| !h.is_empty()) {
            let found = conn
                .query_row(
                    "SELECT id, file_hash, media_key, title, media_mode, duration_sec, position_sec, local_path, room_slug, partners_json, updated_at
                     FROM watch_history WHERE file_hash = ?1 ORDER BY updated_at DESC LIMIT 1",
                    params![hash],
                    map_row,
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if found.is_some() {
                return Ok(found);
            }
        }

        if let Some(key) = media_key.filter(|k| !k.is_empty()) {
            let found = conn
                .query_row(
                    "SELECT id, file_hash, media_key, title, media_mode, duration_sec, position_sec, local_path, room_slug, partners_json, updated_at
                     FROM watch_history WHERE media_key = ?1 ORDER BY updated_at DESC LIMIT 1",
                    params![key],
                    map_row,
                )
                .optional()
                .map_err(|e| e.to_string())?;
            return Ok(found);
        }

        Ok(None)
    }

    pub fn list_watch_history(&self, limit: i64) -> Result<Vec<WatchHistoryEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, file_hash, media_key, title, media_mode, duration_sec, position_sec, local_path, room_slug, partners_json, updated_at
                 FROM watch_history ORDER BY updated_at DESC LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit], |r| {
                let p_json: String = r.get(9)?;
                let partners: Vec<String> = serde_json::from_str(&p_json).unwrap_or_default();
                Ok(WatchHistoryEntry {
                    id: r.get(0)?,
                    file_hash: r.get(1)?,
                    media_key: r.get(2)?,
                    title: r.get(3)?,
                    media_mode: r.get(4)?,
                    duration_sec: r.get(5)?,
                    position_sec: r.get(6)?,
                    local_path: r.get(7)?,
                    room_slug: r.get(8)?,
                    partners,
                    updated_at: r.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for item in rows {
            if let Ok(entry) = item {
                out.push(entry);
            }
        }
        Ok(out)
    }

    pub fn delete_watch_history(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM watch_history WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn add_bookmark(
        &self,
        media_key: &str,
        title: &str,
        position_sec: f64,
        note: &str,
        author: &str,
    ) -> Result<BookmarkEntry, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO bookmarks (media_key, title, position_sec, note, author, created_at)
             VALUES (?1,?2,?3,?4,?5,?6)",
            params![media_key, title, position_sec, note, author, now],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        Ok(BookmarkEntry {
            id,
            media_key: media_key.to_string(),
            title: title.to_string(),
            position_sec,
            note: note.to_string(),
            author: author.to_string(),
            created_at: now,
        })
    }

    pub fn list_bookmarks(&self, media_key: Option<&str>) -> Result<Vec<BookmarkEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        if let Some(key) = media_key.filter(|k| !k.is_empty()) {
            let mut stmt = conn
                .prepare(
                    "SELECT id, media_key, title, position_sec, note, author, created_at
                     FROM bookmarks WHERE media_key = ?1 ORDER BY position_sec ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![key], |r| {
                    Ok(BookmarkEntry {
                        id: r.get(0)?,
                        media_key: r.get(1)?,
                        title: r.get(2)?,
                        position_sec: r.get(3)?,
                        note: r.get(4)?,
                        author: r.get(5)?,
                        created_at: r.get(6)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for item in rows.flatten() {
                out.push(item);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, media_key, title, position_sec, note, author, created_at
                     FROM bookmarks ORDER BY created_at DESC LIMIT 100",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(BookmarkEntry {
                        id: r.get(0)?,
                        media_key: r.get(1)?,
                        title: r.get(2)?,
                        position_sec: r.get(3)?,
                        note: r.get(4)?,
                        author: r.get(5)?,
                        created_at: r.get(6)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for item in rows.flatten() {
                out.push(item);
            }
        }
        Ok(out)
    }

    pub fn delete_bookmark(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM bookmarks WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn append_chat(
        &self,
        room_id: &str,
        sender_id: &str,
        sender_name: &str,
        sender_color: &str,
        content: &str,
        reply_to: Option<i64>,
        media_timestamp: Option<f64>,
    ) -> Result<ChatRecord, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO chat_messages (room_id, sender_id, sender_name, sender_color, content, reply_to, media_timestamp, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![
                room_id,
                sender_id,
                sender_name,
                sender_color,
                content,
                reply_to,
                media_timestamp,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();

        // Keep chat table bounded per room to prevent unbounded storage bloat.
        let _ = conn.execute(
            "DELETE FROM chat_messages WHERE room_id = ?1 AND id NOT IN (
                SELECT id FROM chat_messages WHERE room_id = ?1 ORDER BY id DESC LIMIT ?2
             )",
            params![room_id, MAX_CHAT_PER_ROOM],
        );

        Ok(ChatRecord {
            id,
            room_id: room_id.to_string(),
            sender_id: sender_id.to_string(),
            sender_name: sender_name.to_string(),
            sender_color: sender_color.to_string(),
            content: content.to_string(),
            reply_to,
            media_timestamp,
            created_at: now,
        })
    }

    pub fn get_chat_messages(
        &self,
        room_id: &str,
        before_id: Option<i64>,
        limit: i64,
    ) -> Result<Vec<ChatRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let capped = limit.clamp(1, 250);
        let mut out = Vec::new();
        if let Some(before) = before_id {
            let mut stmt = conn
                .prepare(
                    "SELECT id, room_id, sender_id, sender_name, sender_color, content, reply_to, media_timestamp, created_at
                     FROM chat_messages WHERE room_id = ?1 AND id < ?2 ORDER BY id DESC LIMIT ?3",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![room_id, before, capped], |r| {
                    Ok(ChatRecord {
                        id: r.get(0)?,
                        room_id: r.get(1)?,
                        sender_id: r.get(2)?,
                        sender_name: r.get(3)?,
                        sender_color: r.get(4)?,
                        content: r.get(5)?,
                        reply_to: r.get(6)?,
                        media_timestamp: r.get(7)?,
                        created_at: r.get(8)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for item in rows.flatten() {
                out.push(item);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, room_id, sender_id, sender_name, sender_color, content, reply_to, media_timestamp, created_at
                     FROM chat_messages WHERE room_id = ?1 ORDER BY id DESC LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![room_id, capped], |r| {
                    Ok(ChatRecord {
                        id: r.get(0)?,
                        room_id: r.get(1)?,
                        sender_id: r.get(2)?,
                        sender_name: r.get(3)?,
                        sender_color: r.get(4)?,
                        content: r.get(5)?,
                        reply_to: r.get(6)?,
                        media_timestamp: r.get(7)?,
                        created_at: r.get(8)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for item in rows.flatten() {
                out.push(item);
            }
        }
        out.reverse();
        Ok(out)
    }

    pub fn clear_room_chat(&self, room_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM chat_messages WHERE room_id = ?1", params![room_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_profile(&self, profile: &ProfileRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // If this profile claims the "host_local" slot, reassign any older host_local row to its own user_id first
        if profile.token == "host_local" {
            let _ = conn.execute(
                "UPDATE profiles SET token = user_id WHERE token = 'host_local' AND user_id != ?1",
                params![profile.user_id],
            );
        }
        conn.execute(
            "INSERT INTO profiles (token, user_id, display_name, avatar_color, avatar_data_url, status_text, created_at, last_seen)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
             ON CONFLICT(user_id) DO UPDATE SET
               token=CASE WHEN excluded.token = 'host_local' THEN 'host_local' ELSE profiles.token END,
               display_name=excluded.display_name,
               avatar_color=excluded.avatar_color,
               avatar_data_url=excluded.avatar_data_url,
               status_text=excluded.status_text,
               last_seen=excluded.last_seen",
            params![
                profile.token,
                profile.user_id,
                profile.display_name,
                profile.avatar_color,
                profile.avatar_data_url,
                profile.status_text,
                profile.created_at,
                profile.last_seen
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_profile_by_token(&self, token: &str) -> Result<Option<ProfileRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT token, user_id, display_name, avatar_color, avatar_data_url, status_text, created_at, last_seen
             FROM profiles WHERE token = ?1",
            params![token],
            |r| {
                Ok(ProfileRecord {
                    token: r.get(0)?,
                    user_id: r.get(1)?,
                    display_name: r.get(2)?,
                    avatar_color: r.get(3)?,
                    avatar_data_url: r.get(4)?,
                    status_text: r.get(5)?,
                    created_at: r.get(6)?,
                    last_seen: r.get(7)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn get_profile_by_user_id(&self, user_id: &str) -> Result<Option<ProfileRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT token, user_id, display_name, avatar_color, avatar_data_url, status_text, created_at, last_seen
             FROM profiles WHERE user_id = ?1",
            params![user_id],
            |r| {
                Ok(ProfileRecord {
                    token: r.get(0)?,
                    user_id: r.get(1)?,
                    display_name: r.get(2)?,
                    avatar_color: r.get(3)?,
                    avatar_data_url: r.get(4)?,
                    status_text: r.get(5)?,
                    created_at: r.get(6)?,
                    last_seen: r.get(7)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_recent_profiles(&self, limit: i64) -> Result<Vec<ProfileRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT token, user_id, display_name, avatar_color, avatar_data_url, status_text, created_at, last_seen
                 FROM profiles
                 WHERE trim(display_name) != '' AND display_name NOT LIKE 'Viewer %'
                 ORDER BY last_seen DESC
                 LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit.clamp(1, 30)], |r| {
                Ok(ProfileRecord {
                    token: r.get(0)?,
                    user_id: r.get(1)?,
                    display_name: r.get(2)?,
                    avatar_color: r.get(3)?,
                    avatar_data_url: r.get(4)?,
                    status_text: r.get(5)?,
                    created_at: r.get(6)?,
                    last_seen: r.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn delete_profile_by_user_id(&self, user_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM profiles WHERE user_id = ?1", params![user_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn add_friend(
        &self,
        owner_id: &str,
        friend_id: &str,
        friend_name: &str,
        avatar_color: &str,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO friends (owner_id, friend_id, friend_name, avatar_color, added_at)
             VALUES (?1,?2,?3,?4,?5)",
            params![owner_id, friend_id, friend_name, avatar_color, Utc::now().timestamp()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_friend(&self, owner_id: &str, friend_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM friends WHERE owner_id = ?1 AND friend_id = ?2",
            params![owner_id, friend_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_friends(&self, owner_id: &str) -> Result<Vec<FriendRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT owner_id, friend_id, friend_name, avatar_color, added_at
                 FROM friends WHERE owner_id = ?1 ORDER BY friend_name ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![owner_id], |r| {
                Ok(FriendRecord {
                    owner_id: r.get(0)?,
                    friend_id: r.get(1)?,
                    friend_name: r.get(2)?,
                    avatar_color: r.get(3)?,
                    added_at: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn ban_user(
        &self,
        room_id: &str,
        user_id: &str,
        ip_hash: Option<&str>,
        reason: &str,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO room_bans (room_id, user_id, ip_hash, reason, banned_at)
             VALUES (?1,?2,?3,?4,?5)",
            params![room_id, user_id, ip_hash, reason, Utc::now().timestamp()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn is_banned(&self, room_id: &str, user_id: &str, ip_hash: Option<&str>) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        let by_user: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM room_bans WHERE room_id = ?1 AND user_id = ?2",
                params![room_id, user_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if by_user > 0 {
            return true;
        }
        if let Some(ip) = ip_hash {
            let by_ip: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM room_bans WHERE room_id = ?1 AND ip_hash = ?2",
                    params![room_id, ip],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if by_ip > 0 {
                return true;
            }
        }
        false
    }

    pub fn add_queue_item(
        &self,
        room_id: &str,
        title: &str,
        url: &str,
        media_type: &str,
        added_by: &str,
    ) -> Result<QueueItemRecord, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO room_queue (room_id, title, url, media_type, added_by, votes, created_at)
             VALUES (?1,?2,?3,?4,?5,1,?6)",
            params![room_id, title, url, media_type, added_by, now],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        Ok(QueueItemRecord {
            id,
            room_id: room_id.to_string(),
            title: title.to_string(),
            url: url.to_string(),
            media_type: media_type.to_string(),
            added_by: added_by.to_string(),
            votes: 1,
            created_at: now,
        })
    }

    pub fn list_queue(&self, room_id: &str) -> Result<Vec<QueueItemRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, room_id, title, url, media_type, added_by, votes, created_at
                 FROM room_queue WHERE room_id = ?1 ORDER BY votes DESC, id ASC LIMIT 200",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![room_id], |r| {
                Ok(QueueItemRecord {
                    id: r.get(0)?,
                    room_id: r.get(1)?,
                    title: r.get(2)?,
                    url: r.get(3)?,
                    media_type: r.get(4)?,
                    added_by: r.get(5)?,
                    votes: r.get(6)?,
                    created_at: r.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn vote_queue_item(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE room_queue SET votes = votes + 1 WHERE id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_queue_item(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM room_queue WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watch_history_resume_and_bookmarks_work() {
        let db = VaultDb::open_in_memory().unwrap();
        db.upsert_watch_checkpoint(
            Some("sha256-deadbeef"),
            "file:interstellar.mkv",
            "Interstellar (2014)",
            "twin_play",
            10140.0,
            6139.5,
            Some("/movies/interstellar.mkv"),
            "date-night",
            &["Alex".to_string(), "Maya".to_string()],
        )
        .unwrap();

        let hit = db
            .find_resume_point(Some("sha256-deadbeef"), None)
            .unwrap()
            .expect("resume point should exist");
        assert_eq!(hit.title, "Interstellar (2014)");
        assert!((hit.position_sec - 6139.5).abs() < 0.01);
        assert_eq!(hit.partners.len(), 2);

        let bm = db
            .add_bookmark(
                "file:interstellar.mkv",
                "Interstellar (2014)",
                4930.0,
                "Docking scene",
                "Alex",
            )
            .unwrap();
        assert_eq!(bm.note, "Docking scene");
        assert_eq!(db.list_bookmarks(Some("file:interstellar.mkv")).unwrap().len(), 1);
    }

    #[test]
    fn chat_and_bans_persist_cleanly() {
        let db = VaultDb::open_in_memory().unwrap();
        let msg = db
            .append_chat("room1", "u1", "Alex", "#E5A93C", "Ready?", None, Some(125.0))
            .unwrap();
        assert_eq!(msg.content, "Ready?");
        assert_eq!(db.get_chat_messages("room1", None, 50).unwrap().len(), 1);

        assert!(!db.is_banned("room1", "bad-user", Some("iphash1")));
        db.ban_user("room1", "bad-user", Some("iphash1"), "spam").unwrap();
        assert!(db.is_banned("room1", "bad-user", None));
        assert!(db.is_banned("room1", "other-user", Some("iphash1")));
    }
}

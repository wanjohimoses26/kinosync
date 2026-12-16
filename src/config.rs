use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

pub const APP_NAME: &str = "KinoSync";
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const DEFAULT_GITHUB_REPO: &str = "wanjohimoses26/kinosync";
pub const DEFAULT_PORT: u16 = 4280;

pub fn github_repo() -> String {
    std::env::var("KINOSYNC_REPO")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s.contains('/'))
        .unwrap_or_else(|| DEFAULT_GITHUB_REPO.to_string())
}

pub fn data_dir() -> PathBuf {
    let preferred = if cfg!(target_os = "windows") {
        dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("KinoSync")
    } else {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".kinosync")
    };

    if fs::create_dir_all(&preferred).is_ok() {
        let probe = preferred.join(".write_probe");
        if fs::write(&probe, b"ok").is_ok() {
            let _ = fs::remove_file(&probe);
            return preferred;
        }
    }

    let fallback = std::env::temp_dir().join("kinosync");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

pub fn bin_dir() -> PathBuf {
    let p = data_dir().join("bin");
    let _ = fs::create_dir_all(&p);
    p
}

pub fn backups_dir() -> PathBuf {
    let p = data_dir().join("backups");
    let _ = fs::create_dir_all(&p);
    p
}

pub fn movies_inbox_dir() -> PathBuf {
    let p = data_dir().join("received_movies");
    let _ = fs::create_dir_all(&p);
    p
}

/// Dedicated user-friendly movies folder (`~/KinoSync Movies`) where anyone can drop
/// their downloaded movies for automatic Twin-Play detection & instant room loading.
pub fn movies_library_dir() -> PathBuf {
    let preferred = dirs::home_dir()
        .unwrap_or_else(data_dir)
        .join("KinoSync Movies");
    if fs::create_dir_all(&preferred).is_ok() {
        return preferred;
    }
    let fallback = data_dir().join("movies");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

pub fn uploads_dir() -> PathBuf {
    let p = data_dir().join("room_drops");
    let _ = fs::create_dir_all(&p);
    p
}

#[allow(dead_code)]
pub fn logs_dir() -> PathBuf {
    let p = data_dir().join("logs");
    let _ = fs::create_dir_all(&p);
    p
}

pub fn pid_file() -> PathBuf {
    data_dir().join("kinosync.pid")
}

pub fn state_file() -> PathBuf {
    data_dir().join("runtime_state.json")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShareMode {
    Internet,
    Offline,
}

impl Default for ShareMode {
    fn default() -> Self {
        ShareMode::Internet
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub port: u16,
    pub share_mode: ShareMode,
    pub named_tunnel_token: String,
    pub named_tunnel_url: String,
    pub custom_public_url: String,
    pub party_name: String,
    pub party_passphrase: String,
    pub rendezvous_enabled: bool,
    pub rendezvous_relay_url: String,
    pub rendezvous_backup_relay_url: String,
    pub host_name: String,
    pub default_room_name: String,
    pub default_environment: String,
    pub room_pin: String,
    pub knock_required: bool,
    pub skip_update_version: Option<String>,
    pub last_update_check_epoch: i64,
    pub auto_open_room: bool,
    pub pause_on_disconnect: bool,
    pub disconnect_rewind_sec: f64,
}

impl Default for AppConfig {
    fn default() -> Self {
        let username = std::env::var("USER")
            .or_else(|_| std::env::var("USERNAME"))
            .unwrap_or_else(|_| "Host".to_string());
        Self {
            port: DEFAULT_PORT,
            share_mode: ShareMode::Internet,
            named_tunnel_token: String::new(),
            named_tunnel_url: String::new(),
            custom_public_url: String::new(),
            party_name: String::new(),
            party_passphrase: String::new(),
            rendezvous_enabled: false,
            rendezvous_relay_url: "https://ntfy.sh".to_string(),
            rendezvous_backup_relay_url: String::new(),
            host_name: username,
            default_room_name: "Screening Room".to_string(),
            default_environment: "cinema".to_string(),
            room_pin: String::new(),
            knock_required: false,
            skip_update_version: None,
            last_update_check_epoch: 0,
            auto_open_room: true,
            pause_on_disconnect: true,
            disconnect_rewind_sec: 2.0,
        }
    }
}

impl AppConfig {
    pub fn config_path() -> PathBuf {
        data_dir().join("config.json")
    }

    pub fn load() -> Self {
        let path = Self::config_path();
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(cfg) = serde_json::from_str::<AppConfig>(&raw) {
                return cfg;
            }
        }
        Self::default()
    }

    pub fn save(&self) -> Result<(), String> {
        let path = Self::config_path();
        let tmp = path.with_extension("json.tmp");
        let body = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        fs::write(&tmp, body).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeStateSnapshot {
    pub pid: u32,
    pub port: u16,
    pub local_url: String,
    pub lan_url: String,
    pub tunnel_url: Option<String>,
    pub active_room_slug: String,
    pub viewers_count: usize,
    pub updated_at: i64,
}

pub fn write_runtime_state(snap: &RuntimeStateSnapshot) {
    let path = state_file();
    let tmp = path.with_extension("json.tmp");
    if let Ok(raw) = serde_json::to_string_pretty(snap) {
        if fs::write(&tmp, raw).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

pub fn read_runtime_state() -> Option<RuntimeStateSnapshot> {
    let raw = fs::read_to_string(state_file()).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn clear_runtime_state() {
    let _ = fs::remove_file(state_file());
    let _ = fs::remove_file(pid_file());
}

pub fn discover_lan_ip() -> String {
    local_ip_address::local_ip()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string())
}

pub fn current_rss_mb() -> f64 {
    #[cfg(target_os = "linux")]
    {
        if let Ok(statm) = fs::read_to_string("/proc/self/statm") {
            let parts: Vec<&str> = statm.split_whitespace().collect();
            if parts.len() >= 2 {
                if let Ok(pages) = parts[1].parse::<u64>() {
                    return (pages * 4096) as f64 / (1024.0 * 1024.0);
                }
            }
        }
    }
    0.0
}

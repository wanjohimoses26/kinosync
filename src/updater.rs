use crate::config::{backups_dir, data_dir, github_repo, APP_VERSION};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub notes: String,
    pub critical: bool,
    pub min_version: Option<String>,
    pub asset_url: String,
    pub checksum_url: String,
    pub html_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PendingUpdateMarker {
    from_version: String,
    to_version: String,
    backup_path: String,
    applied_at: i64,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    body: Option<String>,
    html_url: String,
    assets: Vec<GhAsset>,
}

#[derive(Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
}

pub fn platform_asset_name() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => "kinosync-linux-x86_64",
        ("linux", "aarch64") => "kinosync-linux-aarch64",
        ("macos", "aarch64") => "kinosync-macos-aarch64",
        ("macos", "x86_64") => "kinosync-macos-x86_64",
        ("windows", "x86_64") => "kinosync-windows-x86_64.exe",
        ("windows", "aarch64") => "kinosync-windows-x86_64.exe",
        _ => "kinosync-linux-x86_64",
    }
}

pub fn compare_semver(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |s: &str| -> (u64, u64, u64) {
        let clean = s.trim().trim_start_matches('v');
        let mut parts = clean.split('.');
        let maj = parts.next().and_then(|p| p.parse().ok()).unwrap_or(0);
        let min = parts.next().and_then(|p| p.parse().ok()).unwrap_or(0);
        let pat = parts
            .next()
            .and_then(|p| p.split('-').next())
            .and_then(|p| p.parse().ok())
            .unwrap_or(0);
        (maj, min, pat)
    };
    parse(a).cmp(&parse(b))
}

pub fn parse_release_notes(raw: &str) -> (String, bool, Option<String>) {
    let mut critical = false;
    let mut min_version = None;
    let mut visible_lines = Vec::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("critical: true") {
            critical = true;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("min_version:") {
            let v = rest.trim().to_string();
            if !v.is_empty() {
                min_version = Some(v);
            }
            continue;
        }
        visible_lines.push(line);
    }

    (visible_lines.join("\n").trim().to_string(), critical, min_version)
}

pub fn confirm_pending_update() {
    let marker = data_dir().join("pending-update.json");
    if marker.exists() {
        let _ = fs::remove_file(marker);
    }
}

pub async fn check_for_update() -> Result<Option<UpdateInfo>, String> {
    let repo = github_repo();
    let api_url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let client = reqwest::Client::builder()
        .user_agent(format!("KinoSync/{APP_VERSION}"))
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Update check failed: {e}"))?;

    if !resp.status().is_success() {
        return Ok(None);
    }

    let release: GhRelease = resp.json().await.map_err(|e| e.to_string())?;
    let latest = release.tag_name.trim_start_matches('v').to_string();
    if compare_semver(&latest, APP_VERSION) != std::cmp::Ordering::Greater {
        return Ok(None);
    }

    let target_name = platform_asset_name();
    let checksum_name = format!("{target_name}.sha256");

    let asset = release
        .assets
        .iter()
        .find(|a| a.name == target_name)
        .ok_or_else(|| format!("Release v{latest} has no binary for {target_name}"))?;
    let checksum = release
        .assets
        .iter()
        .find(|a| a.name == checksum_name)
        .ok_or_else(|| format!("Release v{latest} is missing checksum {checksum_name}"))?;

    let (notes, mut critical, min_version) = parse_release_notes(release.body.as_deref().unwrap_or(""));
    if let Some(ref min_v) = min_version {
        if compare_semver(APP_VERSION, min_v) == std::cmp::Ordering::Less {
            critical = true;
        }
    }

    Ok(Some(UpdateInfo {
        current_version: APP_VERSION.to_string(),
        latest_version: latest,
        notes,
        critical,
        min_version,
        asset_url: asset.browser_download_url.clone(),
        checksum_url: checksum.browser_download_url.clone(),
        html_url: release.html_url,
    }))
}

pub fn verify_sha256(file_path: &Path, expected_hex: &str) -> Result<(), String> {
    let bytes = fs::read(file_path).map_err(|e| format!("Read failed: {e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let actual = hex::encode(hasher.finalize());
    let expected = expected_hex
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if actual != expected {
        return Err(format!(
            "SHA-256 checksum mismatch! Expected {expected}, got {actual}"
        ));
    }
    Ok(())
}

pub async fn apply_update(info: &UpdateInfo) -> Result<PathBuf, String> {
    let current_exe = std::env::current_exe().map_err(|e| format!("Cannot locate current binary: {e}"))?;
    let client = reqwest::Client::builder()
        .user_agent(format!("KinoSync/{APP_VERSION}"))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| e.to_string())?;

    let checksum_text = client
        .get(&info.checksum_url)
        .send()
        .await
        .map_err(|e| format!("Checksum fetch failed: {e}"))?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;

    let bin_bytes = client
        .get(&info.asset_url)
        .send()
        .await
        .map_err(|e| format!("Binary download failed: {e}"))?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;

    let staging = data_dir().join(format!("kinosync-v{}.staging", info.latest_version));
    fs::write(&staging, &bin_bytes).map_err(|e| format!("Cannot write staged update: {e}"))?;

    if let Err(e) = verify_sha256(&staging, &checksum_text) {
        let _ = fs::remove_file(&staging);
        return Err(e);
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&staging, fs::Permissions::from_mode(0o755));
    }

    // Smoke-test staged binary before swapping!
    let test_out = Command::new(&staging)
        .arg("--self-test")
        .output()
        .map_err(|e| {
            let _ = fs::remove_file(&staging);
            format!("Staged binary failed to execute --self-test: {e}")
        })?;
    if !test_out.status.success() {
        let _ = fs::remove_file(&staging);
        return Err("Staged update failed self-test; update aborted safely.".to_string());
    }

    // Backup current version (keep last 3 backups)
    let backup_path = backups_dir().join(format!(
        "kinosync-v{}-{}",
        APP_VERSION,
        chrono::Utc::now().timestamp()
    ));
    fs::copy(&current_exe, &backup_path).map_err(|e| {
        let _ = fs::remove_file(&staging);
        format!("Backup failed: {e}")
    })?;
    prune_old_backups(3);

    // Record pending update marker
    let marker = PendingUpdateMarker {
        from_version: APP_VERSION.to_string(),
        to_version: info.latest_version.clone(),
        backup_path: backup_path.display().to_string(),
        applied_at: chrono::Utc::now().timestamp(),
    };
    let _ = fs::write(
        data_dir().join("pending-update.json"),
        serde_json::to_string_pretty(&marker).unwrap_or_default(),
    );

    // Atomic swap (Windows allows renaming running .exe out of the way before placing new one)
    #[cfg(target_os = "windows")]
    {
        let old_path = current_exe.with_extension("old.exe");
        let _ = fs::remove_file(&old_path);
        fs::rename(&current_exe, &old_path).map_err(|e| format!("Windows swap step 1 failed: {e}"))?;
        if let Err(e) = fs::rename(&staging, &current_exe) {
            let _ = fs::rename(&old_path, &current_exe);
            return Err(format!("Windows swap step 2 failed (rolled back): {e}"));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let tmp_same_dir = current_exe.with_extension("new");
        fs::copy(&staging, &tmp_same_dir).map_err(|e| format!("Stage copy failed: {e}"))?;
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp_same_dir, fs::Permissions::from_mode(0o755));
        }
        let _ = fs::remove_file(&staging);
        if let Err(e) = fs::rename(&tmp_same_dir, &current_exe) {
            let _ = fs::remove_file(&tmp_same_dir);
            return Err(format!("Atomic replace failed: {e}"));
        }
    }

    Ok(backup_path)
}

pub fn rollback_latest_backup() -> Result<String, String> {
    let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut entries: Vec<_> = fs::read_dir(backups_dir())
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.path().is_file())
        .collect();
    entries.sort_by_key(|e| e.metadata().and_then(|m| m.modified()).ok());
    let latest = entries
        .pop()
        .ok_or_else(|| "No previous backups available in ~/.kinosync/backups".to_string())?;
    let backup_path = latest.path();

    let tmp_restore = current_exe.with_extension("restore");
    fs::copy(&backup_path, &tmp_restore).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp_restore, fs::Permissions::from_mode(0o755));
    }
    fs::rename(&tmp_restore, &current_exe).map_err(|e| e.to_string())?;
    Ok(backup_path.display().to_string())
}

fn prune_old_backups(keep: usize) {
    if let Ok(rd) = fs::read_dir(backups_dir()) {
        let mut files: Vec<_> = rd.flatten().filter(|e| e.path().is_file()).collect();
        files.sort_by_key(|e| e.metadata().and_then(|m| m.modified()).ok());
        while files.len() > keep {
            if let Some(oldest) = files.first() {
                let _ = fs::remove_file(oldest.path());
            }
            files.remove(0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_and_notes_parsing_works() {
        assert_eq!(compare_semver("1.2.0", "1.1.9"), std::cmp::Ordering::Greater);
        assert_eq!(compare_semver("v1.0.0", "1.0.0"), std::cmp::Ordering::Equal);
        let (notes, crit, min_v) =
            parse_release_notes("Added Spatial Audio\nmin_version: 1.0.0\ncritical: true\nFixed bug");
        assert!(crit);
        assert_eq!(min_v.as_deref(), Some("1.0.0"));
        assert_eq!(notes, "Added Spatial Audio\nFixed bug");
    }

    #[test]
    fn sha256_verification_catches_tampering() {
        let p = std::env::temp_dir().join("kinosync_sha_test.tmp");
        fs::write(&p, b"hello kinosync").unwrap();
        let mut h = Sha256::new();
        h.update(b"hello kinosync");
        let good = format!("{}  kinosync-linux-x86_64\n", hex::encode(h.finalize()));
        assert!(verify_sha256(&p, &good).is_ok());
        assert!(verify_sha256(&p, "0000000000000000000000000000000000000000000000000000000000000000").is_err());
        let _ = fs::remove_file(&p);
    }
}

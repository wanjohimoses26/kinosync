use crate::config::data_dir;
use std::fs;
use std::path::PathBuf;

const ICON_SVG: &str = include_str!("../assets/kinosync.svg");

pub fn install_shortcuts(include_desktop_entry: bool) -> Result<Vec<String>, String> {
    let exe = std::env::current_exe().map_err(|e| format!("Cannot resolve binary path: {e}"))?;
    let mut report = Vec::new();

    #[cfg(unix)]
    {
        let home = dirs::home_dir().ok_or_else(|| "Cannot determine HOME directory".to_string())?;
        let local_bin = home.join(".local/bin");
        fs::create_dir_all(&local_bin).map_err(|e| format!("Cannot create ~/.local/bin: {e}"))?;

        let installed_bin = data_dir().join("kinosync");
        if exe != installed_bin {
            let tmp = installed_bin.with_extension("install_tmp");
            fs::copy(&exe, &tmp).map_err(|e| format!("Failed copying binary: {e}"))?;
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755));
            }
            fs::rename(&tmp, &installed_bin).map_err(|e| format!("Failed placing binary: {e}"))?;
        }

        for alias in ["kinosync", "watchparty"] {
            let link = local_bin.join(alias);
            let _ = fs::remove_file(&link);
            std::os::unix::fs::symlink(&installed_bin, &link)
                .map_err(|e| format!("Failed creating shortcut {}: {e}", link.display()))?;
            report.push(format!("Terminal command installed: {}", link.display()));
        }

        if include_desktop_entry && cfg!(target_os = "linux") {
            let icon_dir = home.join(".local/share/icons/hicolor/scalable/apps");
            let app_dir = home.join(".local/share/applications");
            fs::create_dir_all(&icon_dir).ok();
            fs::create_dir_all(&app_dir).ok();
            let icon_path = icon_dir.join("kinosync.svg");
            fs::write(&icon_path, ICON_SVG).ok();

            let desktop_path = app_dir.join("kinosync.desktop");
            let desktop_body = format!(
                "[Desktop Entry]\nType=Application\nName=KinoSync\nComment=Virtual Screening Room, Watch Party & Local Movie Sync\nExec={}\nIcon=kinosync\nTerminal=false\nCategories=AudioVideo;Video;Network;\nStartupWMClass=kinosync\n",
                installed_bin.display()
            );
            fs::write(&desktop_path, desktop_body)
                .map_err(|e| format!("Failed writing desktop entry: {e}"))?;
            report.push(format!("App launcher installed: {}", desktop_path.display()));
        }
    }

    #[cfg(target_os = "windows")]
    {
        let bin_target = data_dir().join("KinoSync.exe");
        if exe != bin_target {
            fs::copy(&exe, &bin_target).map_err(|e| e.to_string())?;
        }
        report.push(format!("Installed executable: {}", bin_target.display()));
        if include_desktop_entry {
            report.push("Use install.ps1 to add Start Menu shortcut and PATH.".to_string());
        }
    }

    Ok(report)
}

pub fn uninstall_shortcuts() -> Result<Vec<String>, String> {
    let mut removed = Vec::new();
    #[cfg(unix)]
    {
        if let Some(home) = dirs::home_dir() {
            for p in [
                home.join(".local/bin/kinosync"),
                home.join(".local/bin/watchparty"),
                home.join(".local/share/applications/kinosync.desktop"),
                home.join(".local/share/icons/hicolor/scalable/apps/kinosync.svg"),
            ] {
                if p.exists() || p.symlink_metadata().is_ok() {
                    if fs::remove_file(&p).is_ok() {
                        removed.push(format!("Removed {}", p.display()));
                    }
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        let bin_target = data_dir().join("KinoSync.exe");
        if bin_target.exists() {
            let _ = fs::remove_file(&bin_target);
            removed.push(format!("Removed {}", bin_target.display()));
        }
    }

    Ok(removed)
}

#[allow(dead_code)]
pub fn installed_binary_path() -> PathBuf {
    if cfg!(target_os = "windows") {
        data_dir().join("KinoSync.exe")
    } else {
        data_dir().join("kinosync")
    }
}

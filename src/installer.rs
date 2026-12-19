use crate::config::data_dir;
use std::fs;
use std::path::PathBuf;

const ICON_SVG: &str = include_str!("../assets/kinosync.svg");
const ICON_PNG_256: &[u8] = include_bytes!("../assets/kinosync-256.png");
const ICON_PNG_128: &[u8] = include_bytes!("../assets/kinosync-128.png");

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
            let icon_svg_dir = home.join(".local/share/icons/hicolor/scalable/apps");
            let icon_256_dir = home.join(".local/share/icons/hicolor/256x256/apps");
            let icon_128_dir = home.join(".local/share/icons/hicolor/128x128/apps");
            let pixmaps_dir = home.join(".local/share/pixmaps");
            let app_dir = home.join(".local/share/applications");
            fs::create_dir_all(&icon_svg_dir).ok();
            fs::create_dir_all(&icon_256_dir).ok();
            fs::create_dir_all(&icon_128_dir).ok();
            fs::create_dir_all(&pixmaps_dir).ok();
            fs::create_dir_all(&app_dir).ok();

            let icon_svg_path = icon_svg_dir.join("kinosync.svg");
            let icon_256_path = icon_256_dir.join("kinosync.png");
            let icon_128_path = icon_128_dir.join("kinosync.png");
            let pixmap_path = pixmaps_dir.join("kinosync.png");
            fs::write(&icon_svg_path, ICON_SVG).ok();
            fs::write(&icon_256_path, ICON_PNG_256).ok();
            fs::write(&icon_128_path, ICON_PNG_128).ok();
            fs::write(&pixmap_path, ICON_PNG_256).ok();

            let desktop_path = app_dir.join("kinosync.desktop");
            let desktop_body = format!(
                "[Desktop Entry]\nVersion=1.0\nType=Application\nName=KinoSync\nGenericName=Watch Party & Virtual Cinema\nComment=Virtual Screening Room, Watch Party & Local Movie Sync\nExec={}\nIcon={}\nTerminal=false\nCategories=AudioVideo;Video;Network;\nStartupNotify=true\nStartupWMClass=KinoSyncRoom\n",
                installed_bin.display(),
                icon_256_path.display()
            );
            fs::write(&desktop_path, desktop_body)
                .map_err(|e| format!("Failed writing desktop entry: {e}"))?;

            // Refresh icon and desktop entry caches if available on the system
            let hicolor_dir = home.join(".local/share/icons/hicolor");
            let _ = std::process::Command::new("gtk-update-icon-cache")
                .args(["-f", "-t", &hicolor_dir.to_string_lossy()])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
            let _ = std::process::Command::new("update-desktop-database")
                .arg(&app_dir)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();

            report.push(format!("App launcher installed: {}", desktop_path.display()));
            report.push(format!("App icon installed: {}", icon_256_path.display()));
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
                home.join(".local/share/icons/hicolor/256x256/apps/kinosync.png"),
                home.join(".local/share/icons/hicolor/128x128/apps/kinosync.png"),
                home.join(".local/share/pixmaps/kinosync.png"),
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

#[derive(Debug, Clone)]
pub struct ServiceInstallOpts {
    pub port: u16,
    pub public_url: Option<String>,
    pub no_tunnel: bool,
    pub token: Option<String>,
    pub party: Option<String>,
    pub pass: Option<String>,
    pub pin: Option<String>,
}

#[cfg(target_os = "linux")]
fn is_root_user() -> bool {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.starts_with("Uid:"))
                .and_then(|l| l.split_whitespace().nth(1))
                .map(|uid| uid == "0")
        })
        .unwrap_or(false)
}

#[cfg(target_os = "linux")]
fn shell_quote_systemd(arg: &str) -> String {
    let escaped = arg.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

#[cfg(target_os = "linux")]
pub fn install_systemd_service(opts: &ServiceInstallOpts) -> Result<Vec<String>, String> {
    use std::process::Command;

    let mut report = install_shortcuts(false)?;
    let bin_path = installed_binary_path();
    let root = is_root_user();

    let mut exec_parts = vec![
        shell_quote_systemd(&bin_path.display().to_string()),
        "serve".to_string(),
        "--port".to_string(),
        opts.port.to_string(),
    ];
    if opts.no_tunnel {
        exec_parts.push("--no-tunnel".to_string());
    }
    if let Some(ref u) = opts.public_url {
        if !u.trim().is_empty() {
            exec_parts.push("--public-url".to_string());
            exec_parts.push(shell_quote_systemd(u.trim()));
        }
    }
    if let Some(ref tok) = opts.token {
        if !tok.trim().is_empty() {
            exec_parts.push("--token".to_string());
            exec_parts.push(shell_quote_systemd(tok.trim()));
        }
    }
    if let Some(ref party) = opts.party {
        if !party.trim().is_empty() {
            exec_parts.push("--party".to_string());
            exec_parts.push(shell_quote_systemd(party.trim()));
        }
    }
    if let Some(ref pass) = opts.pass {
        if !pass.trim().is_empty() {
            exec_parts.push("--pass".to_string());
            exec_parts.push(shell_quote_systemd(pass.trim()));
        }
    }
    if let Some(ref pin) = opts.pin {
        if !pin.trim().is_empty() {
            exec_parts.push("--pin".to_string());
            exec_parts.push(shell_quote_systemd(pin.trim()));
        }
    }

    let exec_start = exec_parts.join(" ");
    let wanted_by = if root { "multi-user.target" } else { "default.target" };
    let unit = format!(
        "[Unit]\nDescription=KinoSync Watch Party & Virtual Screening Room Server\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=simple\nExecStart={exec_start}\nRestart=always\nRestartSec=3\nLimitNOFILE=65535\nEnvironment=RUST_LOG=info\n\n[Install]\nWantedBy={wanted_by}\n"
    );

    let unit_path = if root {
        PathBuf::from("/etc/systemd/system/kinosync.service")
    } else {
        let home = dirs::home_dir().ok_or_else(|| "Cannot determine HOME directory".to_string())?;
        let dir = home.join(".config/systemd/user");
        fs::create_dir_all(&dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
        dir.join("kinosync.service")
    };

    fs::write(&unit_path, unit)
        .map_err(|e| format!("Failed writing {}: {e}", unit_path.display()))?;
    report.push(format!("Wrote systemd service: {}", unit_path.display()));

    let sc_args: &[&str] = if root { &[] } else { &["--user"] };
    let _ = Command::new("systemctl").args(sc_args).arg("daemon-reload").status();
    let en = Command::new("systemctl")
        .args(sc_args)
        .args(["enable", "--now", "kinosync.service"])
        .status()
        .map_err(|e| format!("Failed running systemctl: {e}"))?;
    if !en.success() {
        return Err(
            "systemctl enable --now failed. On headless non-root sessions, run `sudo loginctl enable-linger $USER` or run with `sudo`."
                .to_string(),
        );
    }

    if !root {
        if let Ok(user) = std::env::var("USER") {
            let _ = Command::new("loginctl").args(["enable-linger", &user]).status();
        }
    }

    report.push(format!(
        "Service active & enabled on boot ({} systemd)",
        if root { "system" } else { "user" }
    ));
    Ok(report)
}

#[cfg(not(target_os = "linux"))]
pub fn install_systemd_service(_opts: &ServiceInstallOpts) -> Result<Vec<String>, String> {
    Err("systemd service management is supported on Linux servers. On macOS/Windows, run `kinosync serve` directly.".to_string())
}

#[cfg(target_os = "linux")]
pub fn manage_systemd_service(action: &str, follow: bool) -> i32 {
    use std::process::Command;

    let root = is_root_user() || PathBuf::from("/etc/systemd/system/kinosync.service").exists();
    let sc_prefix: Vec<&str> = if root { vec![] } else { vec!["--user"] };

    match action {
        "status" => {
            let mut cmd = Command::new("systemctl");
            cmd.args(&sc_prefix).args(["status", "kinosync.service", "--no-pager"]);
            cmd.status().map(|s| s.code().unwrap_or(0)).unwrap_or(1)
        }
        "restart" | "start" | "stop" => {
            let mut cmd = Command::new("systemctl");
            cmd.args(&sc_prefix).args([action, "kinosync.service"]);
            let code = cmd.status().map(|s| s.code().unwrap_or(1)).unwrap_or(1);
            if code == 0 {
                println!("KinoSync service {action}ed cleanly.");
            }
            code
        }
        "logs" => {
            let mut cmd = Command::new("journalctl");
            if !root {
                cmd.arg("--user");
            }
            cmd.args(["-u", "kinosync.service", "-n", "60"]);
            if follow {
                cmd.arg("-f");
            } else {
                cmd.arg("--no-pager");
            }
            cmd.status().map(|s| s.code().unwrap_or(0)).unwrap_or(1)
        }
        "uninstall" => {
            let _ = Command::new("systemctl")
                .args(&sc_prefix)
                .args(["disable", "--now", "kinosync.service"])
                .status();
            let unit_path = if root {
                PathBuf::from("/etc/systemd/system/kinosync.service")
            } else {
                dirs::home_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join(".config/systemd/user/kinosync.service")
            };
            if unit_path.exists() {
                let _ = fs::remove_file(&unit_path);
                println!("Removed {}", unit_path.display());
            }
            let _ = Command::new("systemctl").args(&sc_prefix).arg("daemon-reload").status();
            println!("KinoSync systemd service removed.");
            0
        }
        _ => {
            eprintln!("Unknown service action: {action}");
            1
        }
    }
}

#[cfg(not(target_os = "linux"))]
pub fn manage_systemd_service(_action: &str, _follow: bool) -> i32 {
    eprintln!("systemd service management is available on Linux servers.");
    1
}

pub fn render_proxy_config(kind: &str, domain: &str, port: u16) -> Result<String, String> {
    let clean_domain = domain
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/');
    if clean_domain.is_empty() {
        return Err("Provide a domain name, e.g. `kinosync proxy-config caddy watch.yourdomain.com`".to_string());
    }
    match kind.to_lowercase().as_str() {
        "caddy" => Ok(format!(
            "# Save to /etc/caddy/Caddyfile and run `sudo systemctl reload caddy`\n{clean_domain} {{\n    reverse_proxy 127.0.0.1:{port} {{\n        flush_interval -1\n    }}\n}}\n"
        )),
        "nginx" => Ok(format!(
            "# Save to /etc/nginx/sites-available/kinosync and enable HTTPS with `sudo certbot --nginx -d {clean_domain}`\nserver {{\n    listen 80;\n    server_name {clean_domain};\n\n    client_max_body_size 0;\n    proxy_buffering off;\n    proxy_request_buffering off;\n\n    location / {{\n        proxy_pass http://127.0.0.1:{port};\n        proxy_http_version 1.1;\n        proxy_set_header Upgrade $http_upgrade;\n        proxy_set_header Connection \"upgrade\";\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n        proxy_set_header X-Forwarded-Proto $scheme;\n        proxy_read_timeout 86400s;\n        proxy_send_timeout 86400s;\n    }}\n}}\n"
        )),
        _ => Err("Supported proxy types: `caddy` or `nginx`".to_string()),
    }
}

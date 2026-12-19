use crate::config::data_dir;
use crate::server::virtual_browser::VirtualBrowserSession;
use std::process::{Command, Stdio};

/// Opens the KinoSync Screening Room in a sleek chromeless standalone desktop app window
/// (no URL bar, no browser tabs, and zero system/broken extension popups) when
/// Chromium/Chrome/Brave/Edge is installed, falling back cleanly to the default system browser.
pub fn open_screening_room_window(url: &str) {
    if let Some(browser) = VirtualBrowserSession::find_gui_browser_binary() {
        let profile_dir = data_dir().join("app-window-profile");
        let _ = std::fs::create_dir_all(&profile_dir);

        let mut cmd = Command::new(&browser);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .arg(format!("--app={url}"))
            .arg("--class=KinoSyncRoom")
            .arg("--window-size=1360,820")
            .arg("--disable-extensions")
            .arg("--disable-component-extensions-with-background-pages")
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg(format!("--user-data-dir={}", profile_dir.display()));

        #[cfg(target_os = "linux")]
        {
            if std::env::var_os("WAYLAND_DISPLAY").is_some() {
                cmd.arg("--ozone-platform-hint=auto");
            }
        }

        if cmd.spawn().is_ok() {
            return;
        }
    }

    let _ = open::that(url);
}

/// Copies text to clipboard reliably and non-blockingly across Wayland (Hyprland wl-copy), X11, macOS, and Windows.
pub fn copy_to_clipboard(text: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            if let Ok(mut child) = Command::new("wl-copy")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                if let Some(mut stdin) = child.stdin.take() {
                    use std::io::Write;
                    let _ = stdin.write_all(text.as_bytes());
                }
                // Do NOT call child.wait() on wl-copy — it forks/stays resident to serve clipboard pastes!
                return Ok(());
            }
        }
    }

    if let Ok(mut cb) = arboard::Clipboard::new() {
        if cb.set_text(text.to_string()).is_ok() {
            return Ok(());
        }
    }

    #[cfg(target_os = "linux")]
    {
        for (bin, args) in [
            ("xclip", &["-selection", "clipboard"][..]),
            ("xsel", &["--clipboard", "--input"][..]),
        ] {
            if let Ok(mut child) = Command::new(bin)
                .args(args)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                if let Some(mut stdin) = child.stdin.take() {
                    use std::io::Write;
                    let _ = stdin.write_all(text.as_bytes());
                }
                return Ok(());
            }
        }
    }

    Err("Clipboard helper unavailable on this desktop session".to_string())
}

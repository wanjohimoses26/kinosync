use crate::config::{current_rss_mb, discover_lan_ip, read_runtime_state, ShareMode, APP_VERSION};
use crate::gui::window_launcher::{copy_to_clipboard, open_screening_room_window};
use crate::qr;
use crate::server::AppState;
use crate::tunnel::TunnelStatus;
use std::io::{self, Write};
use tokio::time::{sleep, Duration};

pub async fn run_interactive_cli(state: AppState, mode: ShareMode) {
    let lan_ip = discover_lan_ip();
    println!("\n========================================================");
    println!("  KinoSync v{APP_VERSION} — Watch Party & Virtual Lounge");
    println!("========================================================");
    println!("  Main App   : http://127.0.0.1:{}/", state.port);
    println!("  Same Wi-Fi : http://{}:{}/", lan_ip, state.port);
    println!("  Mode       : {:?}", mode);
    println!("  Commands   : [o] Open App | [c] Copy Link | [q] QR Code | [r] Refresh Link | [x] Quit");
    println!("--------------------------------------------------------\n");

    let st_for_watch = state.clone();
    let watch_task = tokio::spawn(async move {
        let mut rx = st_for_watch.tunnel.subscribe();
        while let Ok(ev) = rx.recv().await {
            match ev.status {
                TunnelStatus::DownloadingBinary { detail, .. } => println!("  [tunnel] {detail}"),
                TunnelStatus::Starting => println!("  [tunnel] Starting Cloudflare tunnel…"),
                TunnelStatus::VerifyingDns { url } => {
                    println!("  [tunnel] Verifying DNS readiness for {url}…")
                }
                TunnelStatus::Ready { url, .. } => {
                    let slug = st_for_watch.hub.default_slug.read().await.clone();
                    let full = format!("{}/r/{}", url.trim_end_matches('/'), slug);
                    println!("\n  [READY] Internet Invite Link: {full}");
                    if let Ok(uni) = qr::generate_unicode(&full) {
                        println!("{uni}");
                    }
                    println!("  Press 'o' + Enter to open Screening Room, 'c' + Enter to copy link, 'r' to rotate, 'x' to quit.");
                }
                TunnelStatus::Reconnecting { attempt, reason } => {
                    println!("  [tunnel] Reconnecting (attempt #{attempt}): {reason}")
                }
                TunnelStatus::Error { message } => println!("  [tunnel ERROR] {message}"),
                TunnelStatus::OfflineOnly => println!("  [offline] Running on Same Wi-Fi / LAN only."),
                TunnelStatus::Stopped => {}
            }
        }
    });

    // Simple line-based interactive control loop (works reliably in any terminal / SSH / Windows)
    let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(16);
    std::thread::spawn(move || {
        let stdin = io::stdin();
        let mut line = String::new();
        loop {
            line.clear();
            if stdin.read_line(&mut line).unwrap_or(0) == 0 {
                break;
            }
            if tx.blocking_send(line.trim().to_lowercase()).is_err() {
                break;
            }
        }
    });

    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                println!("\nShutting down KinoSync cleanly…");
                break;
            }
            _ = state.shutdown.notified() => {
                println!("\nShutting down KinoSync cleanly (requested from app)…");
                break;
            }
            cmd_opt = rx.recv() => {
                let Some(cmd) = cmd_opt else {
                    // Non-interactive background launch (e.g. desktop icon) -> wait for Ctrl+C or UI Quit button
                    tokio::select! {
                        _ = tokio::signal::ctrl_c() => {}
                        _ = state.shutdown.notified() => {}
                    }
                    break;
                };
                let slug = state.hub.default_slug.read().await.clone();
                let invite = state
                    .tunnel
                    .current_url()
                    .map(|u| format!("{}/r/{}", u.trim_end_matches('/'), slug))
                    .unwrap_or_else(|| format!("http://{}:{}/r/{}", lan_ip, state.port, slug));

                match cmd.as_str() {
                    "o" | "open" => {
                        let local = format!("http://127.0.0.1:{}/r/{}", state.port, slug);
                        open_screening_room_window(&local);
                        println!("  Opened {local}");
                    }
                    "c" | "copy" => match copy_to_clipboard(&invite) {
                        Ok(()) => println!("  Copied: {invite}"),
                        Err(e) => println!("  Clipboard note: {e} — Link: {invite}"),
                    },
                    "q" | "qr" => {
                        println!("\n  Invite Link: {invite}");
                        if let Ok(uni) = qr::generate_unicode(&invite) {
                            println!("{uni}");
                        }
                    }
                    "r" | "rotate" => {
                        println!("  Rotating Cloudflare tunnel…");
                        state.tunnel.rotate().await;
                    }
                    "s" | "status" => {
                        let viewers = state.hub.total_connected_viewers().await;
                        println!(
                            "  Status: {:?} | Viewers: {} | RAM: {:.1} MB | Link: {}",
                            state.tunnel.current_status(),
                            viewers,
                            current_rss_mb(),
                            invite
                        );
                    }
                    "x" | "quit" | "exit" => {
                        println!("Shutting down KinoSync cleanly…");
                        break;
                    }
                    "" => {}
                    _ => println!("  Commands: [o] Open | [c] Copy | [q] QR | [r] Rotate | [s] Status | [x] Quit"),
                }
                let _ = io::stdout().flush();
            }
        }
    }

    watch_task.abort();
    state.tunnel.stop().await;
    state.hub.stop_all_virtual_browsers().await;
    sleep(Duration::from_millis(120)).await;
}

pub fn print_running_status() -> i32 {
    if let Some(snap) = read_runtime_state() {
        let link = snap
            .tunnel_url
            .clone()
            .unwrap_or_else(|| snap.lan_url.clone());
        println!("KinoSync is running (PID {})", snap.pid);
        println!("  Local  : {}/r/{}", snap.local_url, snap.active_room_slug);
        println!("  Wi-Fi  : {}/r/{}", snap.lan_url, snap.active_room_slug);
        if let Some(t) = snap.tunnel_url {
            println!("  Tunnel : {}/r/{}", t, snap.active_room_slug);
        }
        println!("  Invite : {}/r/{}", link, snap.active_room_slug);
        println!("  Viewers: {}", snap.viewers_count);
        0
    } else {
        println!("KinoSync is not currently running. Launch it with `kinosync`.");
        1
    }
}

pub fn print_active_link() -> i32 {
    if let Some(snap) = read_runtime_state() {
        let base = snap.tunnel_url.unwrap_or(snap.lan_url);
        let full = format!("{}/r/{}", base.trim_end_matches('/'), snap.active_room_slug);
        println!("{full}");
        let _ = copy_to_clipboard(&full);
        0
    } else {
        eprintln!("KinoSync is not currently running.");
        1
    }
}

pub fn stop_running_instance() -> i32 {
    if let Some(snap) = read_runtime_state() {
        #[cfg(unix)]
        {
            let _ = std::process::Command::new("kill")
                .args(["-TERM", &snap.pid.to_string()])
                .status();
        }
        #[cfg(target_os = "windows")]
        {
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &snap.pid.to_string(), "/F"])
                .status();
        }
        crate::config::clear_runtime_state();
        println!("Stopped KinoSync (PID {}).", snap.pid);
        0
    } else {
        println!("No running KinoSync instance found.");
        0
    }
}

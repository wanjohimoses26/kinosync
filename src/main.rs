#![cfg_attr(
    all(target_os = "windows", not(debug_assertions)),
    windows_subsystem = "windows"
)]

mod cli;
mod config;
mod db;
mod gui;
mod installer;
mod qr;
mod rendezvous;
mod server;
mod tunnel;
mod updater;

use crate::config::{
    clear_runtime_state, data_dir, discover_lan_ip, write_runtime_state, AppConfig,
    RuntimeStateSnapshot, ShareMode, APP_VERSION,
};
use crate::db::VaultDb;
use crate::rendezvous::RendezvousManager;
use crate::server::sync_engine::RoomHub;
use crate::server::{build_router, AppState};
use crate::tunnel::{TunnelStatus, TunnelSupervisor};
use clap::{Parser, Subcommand};
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::sync::RwLock;

#[derive(Parser, Debug)]
#[command(
    name = "kinosync",
    version = APP_VERSION,
    about = "KinoSync — High-efficiency Kosmi-style Watch Party, Virtual Lounge & Dual-Local Movie Sync"
)]
struct Args {
    #[command(subcommand)]
    command: Option<SubCmd>,

    /// Run in terminal-only CLI mode without opening any desktop window
    #[arg(long)]
    cli: bool,

    /// Optional: launch the separate legacy Watch Party Control Center window
    #[arg(long, alias = "gui")]
    control_center: bool,

    /// Run in Offline / Same Wi-Fi mode only (do not start Cloudflare Tunnel)
    #[arg(long)]
    offline: bool,

    /// Do not automatically open the browser / Screening Room on startup
    #[arg(long)]
    no_open: bool,

    /// Local port to bind (default: 4280)
    #[arg(long)]
    port: Option<u16>,

    /// Optional Named Cloudflare Tunnel token (for a permanent unchanging domain)
    #[arg(long)]
    token: Option<String>,

    /// Install terminal commands (kinosync, watchparty) and desktop launcher
    #[arg(long)]
    install: bool,

    /// Remove installed terminal commands and desktop launcher
    #[arg(long)]
    uninstall: bool,

    /// Internal health self-test used by the atomic self-updater before swapping versions
    #[arg(long, hide = true)]
    self_test: bool,
}

#[derive(Subcommand, Debug)]
enum SubCmd {
    /// Print and copy the active Watch Party invite link
    Link,
    /// Show status of a running KinoSync instance
    Status,
    /// Stop a running KinoSync instance cleanly
    Stop,
    /// Check and apply SHA-256 verified update from GitHub Releases
    Update,
    /// Roll back to the previous verified backup binary
    Rollback,
}

fn has_graphical_display() -> bool {
    if cfg!(target_os = "windows") || cfg!(target_os = "macos") {
        return true;
    }
    std::env::var_os("WAYLAND_DISPLAY").is_some() || std::env::var_os("DISPLAY").is_some()
}

fn main() {
    // Log any unexpected panic to ~/.kinosync/logs/kinosync.log instead of silently dying
    std::panic::set_hook(Box::new(|info| {
        let msg = format!(
            "[{}] PANIC: {}\n",
            chrono::Utc::now().to_rfc3339(),
            info
        );
        eprintln!("{msg}");
        let log_path = crate::config::logs_dir().join("kinosync.log");
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
        {
            use std::io::Write;
            let _ = f.write_all(msg.as_bytes());
        }
    }));

    let args = Args::parse();

    if args.self_test {
        // Verify SQLite, QR, Crypto, and embedded UI work before updater commits swap
        let db = VaultDb::open_in_memory().expect("sqlite self-test");
        let _ = db.list_watch_history(1).expect("history self-test");
        let _ = qr::generate_svg("https://kinosync.test").expect("qr self-test");
        let (_, key) = rendezvous::derive_party_keys("test", "test");
        assert_eq!(key.len(), 32);
        println!("kinosync {APP_VERSION} self-test OK");
        return;
    }

    updater::confirm_pending_update();

    if args.install {
        match installer::install_shortcuts(true) {
            Ok(lines) => {
                for l in lines {
                    println!("{l}");
                }
            }
            Err(e) => {
                eprintln!("Install error: {e}");
                std::process::exit(1);
            }
        }
        return;
    }

    if args.uninstall {
        match installer::uninstall_shortcuts() {
            Ok(lines) => {
                for l in lines {
                    println!("{l}");
                }
            }
            Err(e) => {
                eprintln!("Uninstall error: {e}");
                std::process::exit(1);
            }
        }
        return;
    }

    if let Some(sub) = args.command {
        match sub {
            SubCmd::Link => std::process::exit(cli::print_active_link()),
            SubCmd::Status => std::process::exit(cli::print_running_status()),
            SubCmd::Stop => std::process::exit(cli::stop_running_instance()),
            SubCmd::Rollback => match updater::rollback_latest_backup() {
                Ok(p) => {
                    println!("Restored previous version from {p}");
                    return;
                }
                Err(e) => {
                    eprintln!("Rollback failed: {e}");
                    std::process::exit(1);
                }
            },
            SubCmd::Update => {
                let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
                rt.block_on(async {
                    println!("Checking GitHub Releases for KinoSync updates…");
                    match updater::check_for_update().await {
                        Ok(Some(info)) => {
                            println!(
                                "Found v{} (current v{}). Downloading & verifying SHA-256…",
                                info.latest_version, info.current_version
                            );
                            match updater::apply_update(&info).await {
                                Ok(backup) => println!(
                                    "Updated cleanly to v{}! Previous backup saved at {}",
                                    info.latest_version,
                                    backup.display()
                                ),
                                Err(e) => {
                                    eprintln!("Update failed safely: {e}");
                                    std::process::exit(1);
                                }
                            }
                        }
                        Ok(None) => println!("Already up to date (v{APP_VERSION})."),
                        Err(e) => {
                            eprintln!("Update check failed: {e}");
                            std::process::exit(1);
                        }
                    }
                });
                return;
            }
        }
    }

    let mut cfg = AppConfig::load();
    // Always default to Internet + Local Wi-Fi unless --offline was explicitly requested on this launch
    // so users can never get accidentally stuck in Offline mode from an earlier run.
    let bind_port = args.port.unwrap_or(cfg.port);
    let runtime_share_mode = if args.offline {
        ShareMode::Offline
    } else {
        cfg.share_mode = ShareMode::Internet;
        ShareMode::Internet
    };
    if let Some(tok) = args.token {
        cfg.named_tunnel_token = tok;
    }

    // Single-instance check: if KinoSync is already running on this computer,
    // never spawn a duplicate server or second browser tab!
    if args.port.is_none() {
        if let Some(existing) = config::read_runtime_state() {
            let health_url = format!("{}/api/health", existing.local_url);
            let alive = std::net::TcpStream::connect_timeout(
                &format!("127.0.0.1:{}", existing.port).parse().unwrap(),
                std::time::Duration::from_millis(250),
            )
            .is_ok();
            if alive {
                let _ = health_url;
                let lobby_url = format!("{}/", existing.local_url);
                println!("KinoSync is already running (PID {}). Opening {}", existing.pid, lobby_url);
                if !args.no_open && has_graphical_display() {
                    gui::window_launcher::open_screening_room_window(&lobby_url);
                }
                return;
            }
        }
    }

    let db_path = data_dir().join("vault.sqlite");
    let db = VaultDb::open(&db_path).expect("Failed to open KinoSync SQLite vault");
    let hub = RoomHub::new(db, &cfg);
    let rendezvous = RendezvousManager::new();

    // Start Tokio runtime on background thread so iced Native Desktop GUI owns the main UI thread cleanly
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("Failed creating Tokio runtime");

    let (bound_port, state) = rt.block_on(async {
        let mut listener = tokio::net::TcpListener::bind(("0.0.0.0", bind_port)).await;
        if listener.is_err() {
            listener = tokio::net::TcpListener::bind(("0.0.0.0", 0)).await;
        }
        let listener = listener.expect("Cannot bind local HTTP port");
        let port = listener.local_addr().unwrap().port();
        let tunnel = TunnelSupervisor::new(port);
        let state = AppState {
            hub: Arc::clone(&hub),
            tunnel: Arc::clone(&tunnel),
            rendezvous: Arc::clone(&rendezvous),
            config: Arc::new(RwLock::new(cfg.clone())),
            port,
            shutdown: Arc::new(tokio::sync::Notify::new()),
        };

        let router = build_router(state.clone());
        tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });

        // Start hosting tunnel immediately in single-window Main App & CLI modes
        if !args.control_center || args.cli || !has_graphical_display() {
            state
                .tunnel
                .start(
                    runtime_share_mode,
                    cfg.named_tunnel_token.clone(),
                    cfg.named_tunnel_url.clone(),
                )
                .await;
        }

        // Wire Tunnel events -> Room P2P broadcast + Encrypted Multi-Relay Party Code auto-publish + Runtime state file
        let ev_state = state.clone();
        tokio::spawn(async move {
            let mut rx = ev_state.tunnel.subscribe();
            let lan_ip = discover_lan_ip();
            while let Ok(ev) = rx.recv().await {
                if let TunnelStatus::Ready { ref url, .. } = ev.status {
                    ev_state.hub.broadcast_tunnel_rotated(url).await;

                    // Automatically update encrypted Party Code beacon across EMQX/HiveMQ/Mosquitto/ntfy.sh!
                    let cfg_now = ev_state.config.read().await.clone();
                    if cfg_now.rendezvous_enabled
                        && !cfg_now.party_name.trim().is_empty()
                        && !cfg_now.party_passphrase.trim().is_empty()
                    {
                        let slug = ev_state.hub.default_slug.read().await.clone();
                        let room_arc = ev_state.hub.get_or_create_room(&slug).await;
                        let (rname, has_pw) = {
                            let r = room_arc.read().await;
                            (r.name.clone(), r.password_hash.is_some())
                        };
                        let base = if !cfg_now.custom_public_url.trim().is_empty() {
                            cfg_now.custom_public_url.clone()
                        } else {
                            url.clone()
                        };
                        let full_url = format!("{}/r/{}", base.trim_end_matches('/'), slug);
                        let lan_url = Some(format!("http://{}:{}/r/{}", lan_ip, ev_state.port, slug));
                        let _ = ev_state
                            .rendezvous
                            .publish_if_changed(
                                &cfg_now.party_name,
                                &cfg_now.party_passphrase,
                                &cfg_now.rendezvous_relay_url,
                                &cfg_now.rendezvous_backup_relay_url,
                                &full_url,
                                lan_url,
                                &slug,
                                &rname,
                                has_pw,
                                false,
                            )
                            .await;
                    }
                }

                let slug = ev_state.hub.default_slug.read().await.clone();
                let viewers = ev_state.hub.total_connected_viewers().await;
                write_runtime_state(&RuntimeStateSnapshot {
                    pid: std::process::id(),
                    port: ev_state.port,
                    local_url: format!("http://127.0.0.1:{}", ev_state.port),
                    lan_url: format!("http://{}:{}", lan_ip, ev_state.port),
                    tunnel_url: ev_state.tunnel.current_url(),
                    active_room_slug: slug,
                    viewers_count: viewers,
                    updated_at: chrono::Utc::now().timestamp(),
                });
            }
        });

        // Write initial runtime state immediately for `kinosync status` & `kinosync link`
        write_runtime_state(&RuntimeStateSnapshot {
            pid: std::process::id(),
            port,
            local_url: format!("http://127.0.0.1:{port}"),
            lan_url: format!("http://{}:{port}", discover_lan_ip()),
            tunnel_url: None,
            active_room_slug: "screening".to_string(),
            viewers_count: 0,
            updated_at: chrono::Utc::now().timestamp(),
        });

        (port, state)
    });

    // By default, open JUST ONE clean KinoSync Main App window (no duplicate Control Center window!).
    // Users who explicitly want the legacy Control Center can pass `kinosync --control-center`.
    let use_control_center = args.control_center && !args.cli && has_graphical_display();

    if !use_control_center && cfg.auto_open_room && !args.no_open && has_graphical_display() {
        let open_url = format!("http://127.0.0.1:{bound_port}/");
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(350));
            gui::window_launcher::open_screening_room_window(&open_url);
        });
    }
    if use_control_center {
        let gui_state = state.clone();
        let gui_cfg = cfg.clone();
        let gui_outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
            gui::app::launch_gui(gui_state, gui_cfg)
        }));
        match gui_outcome {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                eprintln!("Control Center unavailable ({e}) — keeping server alive in Main App mode.");
                rt.block_on(cli::run_interactive_cli(state.clone(), runtime_share_mode));
            }
            Err(_) => {
                eprintln!("Control Center encountered a graphics driver issue — server stays alive at http://127.0.0.1:{bound_port} (see ~/.kinosync/logs/kinosync.log).");
                rt.block_on(cli::run_interactive_cli(state.clone(), runtime_share_mode));
            }
        }
    } else {
        rt.block_on(cli::run_interactive_cli(state.clone(), runtime_share_mode));
    }

    // Deterministic cleanup: stop cloudflared, virtual browser, and clear PID state
    rt.block_on(async {
        state.tunnel.stop().await;
        state.hub.stop_all_virtual_browsers().await;
    });
    clear_runtime_state();
}

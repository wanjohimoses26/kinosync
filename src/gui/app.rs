use crate::config::{current_rss_mb, discover_lan_ip, AppConfig, ShareMode, APP_VERSION};
use crate::db::WatchHistoryEntry;
use crate::gui::theme;
use crate::gui::window_launcher::{copy_to_clipboard, open_screening_room_window};
use crate::installer;
use crate::qr;
use crate::rendezvous::RendezvousStatus;
use crate::server::security::generate_pin;
use crate::server::sync_engine::format_timecode;
use crate::server::AppState;
use crate::tunnel::TunnelStatus;
use crate::updater::{self, UpdateInfo};
use iced::widget::{button, column, container, row, scrollable, svg, text, text_input, Space};
use iced::{Alignment, Element, Length, Subscription, Task, Theme};
use std::path::PathBuf;
use std::time::Duration;

const LOGO_SVG: &[u8] = include_bytes!("../../assets/kinosync.svg");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GuiTab {
    Welcome,
    Host,
    PartyCode,
    Vault,
    Settings,
}

#[derive(Debug, Clone)]
pub enum Message {
    Tick,
    SwitchTab(GuiTab),
    ChooseHostRole,
    ChooseJoinRole,
    ToggleQuickGuide,
    SetShareMode(ShareMode),
    StartOrRestartParty,
    StopParty,
    RotateTunnel,
    OpenScreeningRoom,
    PickMovieFile,
    OpenMoviesFolder,
    MoviePicked(Option<PathBuf>),
    MovieRegistered(Result<String, String>),
    CopyInviteLink,
    CopyInviteMessage,
    SaveQrCode,
    QrSaved(Result<String, String>),
    PinInputChanged(String),
    GeneratePin,
    ApplyPin,
    PartyNameChanged(String),
    PartyPassChanged(String),
    PublishPartyCode,
    PartyPublished(RendezvousStatus),
    JoinPartyNameChanged(String),
    JoinPartyPassChanged(String),
    JoinManualUrlChanged(String),
    FindAndJoinParty,
    JoinPartyResolved(Result<String, String>),
    ResumeHistory(WatchHistoryEntry),
    DeleteHistory(i64),
    RelayInputChanged(String),
    BackupRelayChanged(String),
    CustomPublicUrlChanged(String),
    NamedTokenChanged(String),
    NamedUrlChanged(String),
    SaveSettings,
    CheckUpdates,
    UpdateChecked(Option<UpdateInfo>),
    ApplyUpdate,
    UpdateFinished(Result<String, String>),
    DismissUpdate,
    SkipUpdateVersion,
    InstallShortcuts,
    UninstallShortcuts,
    RollbackUpdate,
    StatePolled(PolledSnapshot),
}

#[derive(Debug, Clone)]
pub struct PolledSnapshot {
    pub tunnel_status: TunnelStatus,
    pub tunnel_url: Option<String>,
    pub default_slug: String,
    pub viewers: Vec<(String, String, String)>,
    pub history: Vec<WatchHistoryEntry>,
    pub rendezvous: RendezvousStatus,
    pub rss_mb: f64,
}

pub struct KinoSyncGui {
    state: AppState,
    tab: GuiTab,
    share_mode: ShareMode,
    tunnel_status: TunnelStatus,
    tunnel_url: Option<String>,
    lan_ip: String,
    default_slug: String,
    viewers: Vec<(String, String, String)>,
    history: Vec<WatchHistoryEntry>,
    rss_mb: f64,
    selected_movie_label: String,
    pin_input: String,
    feedback: String,
    feedback_is_error: bool,
    show_guide: bool,
    publishing_party: bool,
    rotating_tunnel: bool,
    copied_flash: u8,
    room_window_opened: bool,
    // Party Code (Auto-Send Link via EMQX + HiveMQ + Mosquitto + ntfy.sh)
    party_name: String,
    party_pass: String,
    rendezvous_status: RendezvousStatus,
    join_party_name: String,
    join_party_pass: String,
    join_manual_url: String,
    join_busy: bool,
    // Settings
    relay_url: String,
    backup_relay_url: String,
    custom_public_url: String,
    named_token: String,
    named_url: String,
    // Updater
    available_update: Option<UpdateInfo>,
    updating: bool,
    // Cached SVG handles (reusing the same Handle preserves iced's raster cache across frames/keystrokes!)
    logo_handle: svg::Handle,
    qr_cached_url: String,
    qr_handle: svg::Handle,
    tick_counter: u64,
}

fn time_of_day_greeting() -> (&'static str, &'static str) {
    use chrono::Timelike;
    match chrono::Local::now().hour() {
        5..=11 => ("Good morning — how are you watching?", "Start Hosting"),
        12..=16 => ("Good afternoon — how are you watching?", "Start Hosting"),
        17..=20 => ("Good evening — how are you watching?", "Start Hosting"),
        _ => ("Late-night screening — how are you watching?", "Start Hosting"),
    }
}

impl KinoSyncGui {
    pub fn boot(state: AppState, cfg: AppConfig) -> (Self, Task<Message>) {
        let lan_ip = discover_lan_ip();
        let initial_url = format!("http://{}:{}/r/screening", lan_ip, state.port);
        let qr_bytes = qr::generate_svg(&initial_url)
            .unwrap_or_default()
            .into_bytes();

        let gui = Self {
            state: state.clone(),
            tab: GuiTab::Welcome,
            share_mode: cfg.share_mode,
            tunnel_status: state.tunnel.current_status(),
            tunnel_url: state.tunnel.current_url(),
            lan_ip,
            default_slug: "screening".to_string(),
            viewers: Vec::new(),
            history: state.hub.db.list_watch_history(20).unwrap_or_default(),
            rss_mb: current_rss_mb(),
            selected_movie_label: String::new(),
            pin_input: cfg.room_pin,
            feedback: String::new(),
            feedback_is_error: false,
            show_guide: false,
            publishing_party: false,
            rotating_tunnel: false,
            copied_flash: 0,
            room_window_opened: false,
            party_name: cfg.party_name,
            party_pass: cfg.party_passphrase,
            rendezvous_status: RendezvousStatus::default(),
            join_party_name: String::new(),
            join_party_pass: String::new(),
            join_manual_url: String::new(),
            join_busy: false,
            relay_url: cfg.rendezvous_relay_url,
            backup_relay_url: cfg.rendezvous_backup_relay_url,
            custom_public_url: cfg.custom_public_url,
            named_token: cfg.named_tunnel_token,
            named_url: cfg.named_tunnel_url,
            available_update: None,
            updating: false,
            logo_handle: svg::Handle::from_memory(LOGO_SVG),
            qr_cached_url: initial_url,
            qr_handle: svg::Handle::from_memory(qr_bytes),
            tick_counter: 0,
        };

        let check_task = Task::perform(
            async { updater::check_for_update().await.ok().flatten() },
            Message::UpdateChecked,
        );
        let poll_task = Self::poll_task(state, true);
        (gui, Task::batch([poll_task, check_task]))
    }

    fn poll_task(state: AppState, include_history: bool) -> Task<Message> {
        Task::perform(
            async move {
                let tunnel_status = state.tunnel.current_status();
                let tunnel_url = state.tunnel.current_url();
                let default_slug = state.hub.default_slug.read().await.clone();
                let viewers = state.hub.connected_viewer_names().await;
                let history = if include_history {
                    let db = state.hub.db.clone();
                    tokio::task::spawn_blocking(move || db.list_watch_history(20).unwrap_or_default())
                        .await
                        .unwrap_or_default()
                } else {
                    Vec::new()
                };
                let rendezvous = state.rendezvous.status().await;
                PolledSnapshot {
                    tunnel_status,
                    tunnel_url,
                    default_slug,
                    viewers,
                    history,
                    rendezvous,
                    rss_mb: current_rss_mb(),
                }
            },
            Message::StatePolled,
        )
    }

    pub fn title(&self) -> String {
        format!("KinoSync v{APP_VERSION} — Watch Party Control Center")
    }

    pub fn theme(&self) -> Theme {
        theme::kinosync_theme()
    }

    pub fn subscription(&self) -> Subscription<Message> {
        iced::time::every(Duration::from_millis(3000)).map(|_| Message::Tick)
    }

    fn active_invite_url(&self) -> String {
        if !self.custom_public_url.trim().is_empty() {
            return format!(
                "{}/r/{}",
                self.custom_public_url.trim().trim_end_matches('/'),
                self.default_slug
            );
        }
        if let Some(ref t) = self.tunnel_url {
            return format!("{}/r/{}", t.trim_end_matches('/'), self.default_slug);
        }
        format!("http://{}:{}/r/{}", self.lan_ip, self.state.port, self.default_slug)
    }

    fn local_room_url(&self) -> String {
        format!("http://127.0.0.1:{}/r/{}", self.state.port, self.default_slug)
    }

    fn refresh_qr_if_needed(&mut self) {
        let url = self.active_invite_url();
        if url != self.qr_cached_url {
            if let Ok(s) = qr::generate_svg(&url) {
                self.qr_cached_url = url;
                self.qr_handle = svg::Handle::from_memory(s.into_bytes());
            }
        }
    }

    pub fn update(&mut self, msg: Message) -> Task<Message> {
        match msg {
            Message::Tick => {
                self.tick_counter = self.tick_counter.wrapping_add(1);
                let fetch_hist = self.tab == GuiTab::Vault || self.tick_counter % 5 == 0;
                return Self::poll_task(self.state.clone(), fetch_hist);
            }
            Message::StatePolled(snap) => {
                self.tunnel_status = snap.tunnel_status;
                self.tunnel_url = snap.tunnel_url;
                self.default_slug = snap.default_slug;
                self.viewers = snap.viewers;
                if !snap.history.is_empty() || self.tab == GuiTab::Vault {
                    self.history = snap.history;
                }
                self.rendezvous_status = snap.rendezvous;
                self.rss_mb = snap.rss_mb;
                if self.copied_flash > 0 {
                    self.copied_flash -= 1;
                }
                if matches!(self.tunnel_status, TunnelStatus::Ready { .. } | TunnelStatus::Error { .. } | TunnelStatus::OfflineOnly) {
                    self.rotating_tunnel = false;
                }
                self.refresh_qr_if_needed();
            }
            Message::SwitchTab(t) => {
                self.tab = t;
                if t == GuiTab::Host
                    && matches!(
                        self.tunnel_status,
                        TunnelStatus::Stopped | TunnelStatus::OfflineOnly | TunnelStatus::Error { .. }
                    )
                {
                    self.share_mode = ShareMode::Internet;
                    let st = self.state.clone();
                    let tok = self.named_token.clone();
                    let url = self.named_url.clone();
                    return Task::perform(
                        async move {
                            {
                                let mut cfg = st.config.write().await;
                                cfg.share_mode = ShareMode::Internet;
                                let _ = cfg.save();
                            }
                            st.tunnel.start(ShareMode::Internet, tok, url).await;
                        },
                        |_| Message::Tick,
                    );
                }
            }
            Message::ToggleQuickGuide => self.show_guide = !self.show_guide,
            Message::ChooseHostRole => {
                self.tab = GuiTab::Host;
                self.share_mode = ShareMode::Internet;
                let st = self.state.clone();
                let tok = self.named_token.clone();
                let url = self.named_url.clone();
                // Take the user cleanly to the Host setup screen first — only open the Screening Room
                // window when THEY click "Open Screening Room" (never hijack them into a room unasked!).
                self.feedback = "Setting up your free Internet link — click Open Screening Room whenever you're ready!".to_string();
                self.feedback_is_error = false;
                return Task::perform(
                    async move {
                        if matches!(
                            st.tunnel.current_status(),
                            TunnelStatus::Stopped | TunnelStatus::OfflineOnly | TunnelStatus::Error { .. }
                        ) {
                            {
                                let mut cfg = st.config.write().await;
                                cfg.share_mode = ShareMode::Internet;
                                let _ = cfg.save();
                            }
                            st.tunnel.start(ShareMode::Internet, tok, url).await;
                        }
                    },
                    |_| Message::Tick,
                );
            }
            Message::ChooseJoinRole => {
                self.tab = GuiTab::PartyCode;
                self.feedback = "Enter the Party Name & Passphrase your friend shared (or paste their link below).".to_string();
                self.feedback_is_error = false;
            }
            Message::SetShareMode(mode) => {
                self.share_mode = mode;
                let st = self.state.clone();
                let tok = self.named_token.clone();
                let url = self.named_url.clone();
                self.feedback = match mode {
                    ShareMode::Internet => "Switching to Internet Mode (Cloudflare HTTPS)…".to_string(),
                    ShareMode::Offline => "Switched to Same Wi-Fi / Offline Mode.".to_string(),
                };
                self.feedback_is_error = false;
                return Task::perform(
                    async move {
                        {
                            let mut cfg = st.config.write().await;
                            cfg.share_mode = mode;
                            let _ = cfg.save();
                        }
                        st.tunnel.start(mode, tok, url).await;
                    },
                    |_| Message::Tick,
                );
            }
            Message::StartOrRestartParty => {
                let st = self.state.clone();
                let mode = self.share_mode;
                let tok = self.named_token.clone();
                let url = self.named_url.clone();
                self.feedback = "Starting Watch Party connection…".to_string();
                self.feedback_is_error = false;
                return Task::perform(
                    async move {
                        st.tunnel.start(mode, tok, url).await;
                    },
                    |_| Message::Tick,
                );
            }
            Message::StopParty => {
                let st = self.state.clone();
                self.feedback = "Internet link paused (local room still accessible).".to_string();
                self.feedback_is_error = false;
                return Task::perform(
                    async move {
                        st.tunnel.stop().await;
                    },
                    |_| Message::Tick,
                );
            }
            Message::RotateTunnel => {
                if self.rotating_tunnel {
                    return Task::none();
                }
                self.rotating_tunnel = true;
                let st = self.state.clone();
                let mode = self.share_mode;
                let tok = self.named_token.clone();
                let url = self.named_url.clone();
                self.feedback = "Refreshing your Internet link (takes ~4 seconds)…".to_string();
                self.feedback_is_error = false;
                return Task::perform(
                    async move {
                        if matches!(st.tunnel.current_status(), TunnelStatus::Stopped | TunnelStatus::OfflineOnly | TunnelStatus::Error { .. }) {
                            st.tunnel.start(mode, tok, url).await;
                        } else {
                            st.tunnel.rotate().await;
                        }
                    },
                    |_| Message::Tick,
                );
            }
            Message::OpenScreeningRoom => {
                let url = self.local_room_url();
                std::thread::spawn(move || open_screening_room_window(&url));
                self.feedback = "Opened Screening Room window.".to_string();
                self.feedback_is_error = false;
            }
            Message::OpenMoviesFolder => {
                let dir = crate::config::movies_library_dir();
                let label = dir.display().to_string();
                std::thread::spawn(move || {
                    let _ = open::that(&dir);
                });
                self.feedback = format!("Opened Movies Folder: {label}");
                self.feedback_is_error = false;
            }
            Message::PickMovieFile => {
                return Task::perform(
                    async move {
                        let picked = rfd::AsyncFileDialog::new()
                            .set_title("Choose Movie File for KinoSync")
                            .add_filter("Video Files", &["mp4", "mkv", "webm", "mov", "m4v", "avi"])
                            .pick_file()
                            .await;
                        picked.map(|h| h.path().to_path_buf())
                    },
                    Message::MoviePicked,
                );
            }
            Message::MoviePicked(opt_path) => {
                if let Some(path) = opt_path {
                    let st = self.state.clone();
                    let slug = self.default_slug.clone();
                    self.feedback = "Indexing movie fingerprint (192 KB instant hash)…".to_string();
                    self.feedback_is_error = false;
                    return Task::perform(
                        async move {
                            match st.hub.media_registry.register_host_file(path).await {
                                Ok(entry) => {
                                    let label = format!(
                                        "{} ({:.2} GB • {})",
                                        entry.file_name,
                                        entry.size_bytes as f64 / (1024.0 * 1024.0 * 1024.0),
                                        if entry.needs_audio_remux {
                                            format!("{} -> auto AAC fix ready", entry.audio_codec)
                                        } else {
                                            entry.audio_codec.clone()
                                        }
                                    );
                                    st.hub.set_host_selected_movie(&slug, entry, None).await;
                                    Ok(label)
                                }
                                Err(e) => Err(e),
                            }
                        },
                        Message::MovieRegistered,
                    );
                }
            }
            Message::MovieRegistered(res) => match res {
                Ok(label) => {
                    self.selected_movie_label = label;
                    self.feedback = "Movie loaded into room! Click Enter Screening Room to watch.".to_string();
                    self.feedback_is_error = false;
                }
                Err(e) => {
                    self.feedback = e;
                    self.feedback_is_error = true;
                }
            },
            Message::CopyInviteLink => {
                let url = self.active_invite_url();
                std::thread::spawn(move || {
                    let _ = copy_to_clipboard(&url);
                });
                self.copied_flash = 2;
                self.feedback = "✓ Invite link copied to clipboard!".to_string();
                self.feedback_is_error = false;
            }
            Message::CopyInviteMessage => {
                let url = self.active_invite_url();
                let pin_note = if !self.pin_input.trim().is_empty() {
                    format!("\nRoom PIN: {}", self.pin_input.trim())
                } else {
                    String::new()
                };
                let party_note = if !self.party_name.trim().is_empty() {
                    format!("\nOr use Party Name: \"{}\" with our passphrase!", self.party_name.trim())
                } else {
                    String::new()
                };
                let body = format!(
                    "Join my KinoSync Watch Party:\n{url}{pin_note}{party_note}"
                );
                std::thread::spawn(move || {
                    let _ = copy_to_clipboard(&body);
                });
                self.feedback = "Ready-to-send invite message copied!".to_string();
                self.feedback_is_error = false;
            }
            Message::SaveQrCode => {
                let url = self.active_invite_url();
                return Task::perform(
                    async move {
                        let dest = rfd::AsyncFileDialog::new()
                            .set_file_name("kinosync-invite-qr.svg")
                            .save_file()
                            .await;
                        if let Some(handle) = dest {
                            qr::save_svg(&url, handle.path())?;
                            Ok(format!("Saved QR code to {}", handle.path().display()))
                        } else {
                            Ok(String::new())
                        }
                    },
                    Message::QrSaved,
                );
            }
            Message::QrSaved(res) => match res {
                Ok(s) if !s.is_empty() => {
                    self.feedback = s;
                    self.feedback_is_error = false;
                }
                Err(e) => {
                    self.feedback = e;
                    self.feedback_is_error = true;
                }
                _ => {}
            },
            Message::PinInputChanged(v) => self.pin_input = v,
            Message::GeneratePin => {
                self.pin_input = generate_pin(6);
            }
            Message::ApplyPin => {
                let pin = self.pin_input.trim().to_string();
                let st = self.state.clone();
                self.feedback = if pin.is_empty() {
                    "Room PIN removed (invite link only).".to_string()
                } else {
                    "Room PIN updated live!".to_string()
                };
                self.feedback_is_error = false;
                return Task::perform(
                    async move {
                        {
                            let mut cfg = st.config.write().await;
                            cfg.room_pin = pin.clone();
                            let _ = cfg.save();
                        }
                        st.hub.update_default_room_pin(&pin).await;
                    },
                    |_| Message::Tick,
                );
            }
            Message::PartyNameChanged(v) => self.party_name = v,
            Message::PartyPassChanged(v) => self.party_pass = v,
            Message::PublishPartyCode => {
                if self.publishing_party {
                    return Task::none();
                }
                let pname = self.party_name.trim().to_string();
                let ppass = self.party_pass.clone();
                if pname.is_empty() || ppass.trim().is_empty() {
                    self.feedback = "Please enter both a Party Name and a Passphrase first.".to_string();
                    self.feedback_is_error = true;
                    return Task::none();
                }
                self.publishing_party = true;
                self.share_mode = ShareMode::Internet;
                let st = self.state.clone();
                let relay = self.relay_url.clone();
                let backup = self.backup_relay_url.clone();
                let custom_pub = self.custom_public_url.trim().trim_end_matches('/').to_string();
                let tok = self.named_token.clone();
                let nurl = self.named_url.clone();
                let lan_url = Some(format!("http://{}:{}/r/{}", self.lan_ip, self.state.port, self.default_slug));
                let slug = self.default_slug.clone();
                self.feedback = "Connecting free Internet link & publishing your Easy Party Code (3–10s)…".to_string();
                self.feedback_is_error = false;
                return Task::perform(
                    async move {
                        {
                            let mut cfg = st.config.write().await;
                            cfg.party_name = pname.clone();
                            cfg.party_passphrase = ppass.clone();
                            cfg.rendezvous_enabled = true;
                            cfg.share_mode = ShareMode::Internet;
                            let _ = cfg.save();
                        }

                        let mut base_url = if !custom_pub.is_empty() {
                            Some(custom_pub)
                        } else {
                            st.tunnel.current_url()
                        };

                        if base_url.is_none() {
                            if matches!(
                                st.tunnel.current_status(),
                                TunnelStatus::Stopped | TunnelStatus::OfflineOnly | TunnelStatus::Error { .. }
                            ) {
                                st.tunnel.start(ShareMode::Internet, tok, nurl).await;
                            }
                            base_url = st.tunnel.wait_for_ready_url(Duration::from_secs(18)).await;
                        }

                        let Some(base) = base_url else {
                            return RendezvousStatus {
                                enabled: true,
                                party_name: pname,
                                relay_used: "Connecting".to_string(),
                                active_relays: Vec::new(),
                                state: "pending".to_string(),
                                message: "Saved! Your Internet link is still connecting — it will publish automatically as soon as it's ready. Same Wi-Fi works right now.".to_string(),
                                last_published_url: None,
                                last_published_at: None,
                                retry_after_sec: 0,
                            };
                        };

                        let invite = format!("{}/r/{}", base.trim_end_matches('/'), slug);
                        let room_arc = st.hub.get_or_create_room(&slug).await;
                        let (rname, has_pw) = {
                            let r = room_arc.read().await;
                            (r.name.clone(), r.password_hash.is_some())
                        };
                        st.rendezvous
                            .publish_if_changed(
                                &pname, &ppass, &relay, &backup, &invite, lan_url, &slug, &rname, has_pw, true,
                            )
                            .await
                    },
                    Message::PartyPublished,
                );
            }
            Message::PartyPublished(st) => {
                self.publishing_party = false;
                self.feedback = st.message.clone();
                self.feedback_is_error = st.state == "error" || st.state == "rate_limited";
                self.rendezvous_status = st;
            }
            Message::JoinPartyNameChanged(v) => self.join_party_name = v,
            Message::JoinPartyPassChanged(v) => self.join_party_pass = v,
            Message::JoinManualUrlChanged(v) => self.join_manual_url = v,
            Message::FindAndJoinParty => {
                if self.join_manual_url.trim().starts_with("http") {
                    let u = self.join_manual_url.trim().to_string();
                    std::thread::spawn(move || open_screening_room_window(&u));
                    self.feedback = "Opened manual party link!".to_string();
                    self.feedback_is_error = false;
                    return Task::none();
                }
                self.join_busy = true;
                self.feedback = "Finding your friend's watch party…".to_string();
                self.feedback_is_error = false;
                let st = self.state.clone();
                let pname = self.join_party_name.clone();
                let ppass = self.join_party_pass.clone();
                let relay = self.relay_url.clone();
                let backup = self.backup_relay_url.clone();
                return Task::perform(
                    async move {
                        st.rendezvous
                            .resolve_party(&pname, &ppass, &relay, &backup)
                            .await
                            .map(|p| p.url)
                    },
                    Message::JoinPartyResolved,
                );
            }
            Message::JoinPartyResolved(res) => {
                self.join_busy = false;
                match res {
                    Ok(url) => {
                        let open_u = url.clone();
                        std::thread::spawn(move || open_screening_room_window(&open_u));
                        self.feedback = format!("Found friend's party! Opened {url}");
                        self.feedback_is_error = false;
                    }
                    Err(e) => {
                        self.feedback = e;
                        self.feedback_is_error = true;
                    }
                }
            }
            Message::ResumeHistory(entry) => {
                let st = self.state.clone();
                let slug = if entry.room_slug.is_empty() {
                    self.default_slug.clone()
                } else {
                    entry.room_slug.clone()
                };
                let url = format!("http://127.0.0.1:{}/r/{}", self.state.port, slug);
                if let Some(ref lp) = entry.local_path {
                    let path = PathBuf::from(lp);
                    let pos = entry.position_sec;
                    return Task::perform(
                        async move {
                            if let Ok(reg) = st.hub.media_registry.register_host_file(path).await {
                                st.hub.set_host_selected_movie(&slug, reg, Some(pos)).await;
                            }
                            open_screening_room_window(&url);
                            Ok("Resumed movie at saved timestamp!".to_string())
                        },
                        Message::MovieRegistered,
                    );
                } else {
                    open_screening_room_window(&url);
                }
            }
            Message::DeleteHistory(id) => {
                let _ = self.state.hub.db.delete_watch_history(id);
                self.history.retain(|h| h.id != id);
            }
            Message::RelayInputChanged(v) => self.relay_url = v,
            Message::BackupRelayChanged(v) => self.backup_relay_url = v,
            Message::CustomPublicUrlChanged(v) => self.custom_public_url = v,
            Message::NamedTokenChanged(v) => self.named_token = v,
            Message::NamedUrlChanged(v) => self.named_url = v,
            Message::SaveSettings => {
                let st = self.state.clone();
                let relay = self.relay_url.trim().to_string();
                let backup = self.backup_relay_url.trim().to_string();
                let custom_pub = self.custom_public_url.trim().trim_end_matches('/').to_string();
                let tok = self.named_token.trim().to_string();
                let nurl = self.named_url.trim().to_string();
                self.feedback = "Settings saved cleanly.".to_string();
                self.feedback_is_error = false;
                self.refresh_qr_if_needed();
                return Task::perform(
                    async move {
                        let mut cfg = st.config.write().await;
                        cfg.rendezvous_relay_url = relay;
                        cfg.rendezvous_backup_relay_url = backup;
                        cfg.custom_public_url = custom_pub;
                        cfg.named_tunnel_token = tok;
                        cfg.named_tunnel_url = nurl;
                        let _ = cfg.save();
                    },
                    |_| Message::Tick,
                );
            }
            Message::CheckUpdates => {
                self.feedback = "Checking GitHub Releases for updates…".to_string();
                self.feedback_is_error = false;
                return Task::perform(
                    async { updater::check_for_update().await.ok().flatten() },
                    Message::UpdateChecked,
                );
            }
            Message::UpdateChecked(info) => {
                if let Some(u) = info {
                    self.available_update = Some(u);
                } else if self.feedback.contains("Checking GitHub") {
                    self.feedback = format!("You're on the latest version (v{APP_VERSION}).");
                    self.feedback_is_error = false;
                }
            }
            Message::ApplyUpdate => {
                if !self.viewers.is_empty() {
                    self.feedback = "Pause/finish your active watch party before installing updates.".to_string();
                    self.feedback_is_error = true;
                    return Task::none();
                }
                if let Some(info) = self.available_update.clone() {
                    self.updating = true;
                    self.feedback = format!("Downloading & verifying SHA-256 for v{}…", info.latest_version);
                    self.feedback_is_error = false;
                    return Task::perform(
                        async move {
                            updater::apply_update(&info).await.map(|_| {
                                format!(
                                    "Updated to v{} (SHA-256 verified)! Close and reopen KinoSync to launch the new version.",
                                    info.latest_version
                                )
                            })
                        },
                        Message::UpdateFinished,
                    );
                }
            }
            Message::UpdateFinished(res) => {
                self.updating = false;
                match res {
                    Ok(msg) => {
                        self.available_update = None;
                        self.feedback = msg;
                        self.feedback_is_error = false;
                    }
                    Err(e) => {
                        self.feedback = e;
                        self.feedback_is_error = true;
                    }
                }
            }
            Message::DismissUpdate => {
                self.available_update = None;
            }
            Message::SkipUpdateVersion => {
                if let Some(u) = self.available_update.take() {
                    let st = self.state.clone();
                    return Task::perform(
                        async move {
                            let mut cfg = st.config.write().await;
                            cfg.skip_update_version = Some(u.latest_version);
                            let _ = cfg.save();
                        },
                        |_| Message::Tick,
                    );
                }
            }
            Message::InstallShortcuts => match installer::install_shortcuts(true) {
                Ok(lines) => {
                    self.feedback = lines.join(" • ");
                    self.feedback_is_error = false;
                }
                Err(e) => {
                    self.feedback = e;
                    self.feedback_is_error = true;
                }
            },
            Message::UninstallShortcuts => match installer::uninstall_shortcuts() {
                Ok(lines) => {
                    self.feedback = if lines.is_empty() {
                        "No installed shortcuts found.".to_string()
                    } else {
                        lines.join(" • ")
                    };
                    self.feedback_is_error = false;
                }
                Err(e) => {
                    self.feedback = e;
                    self.feedback_is_error = true;
                }
            },
            Message::RollbackUpdate => match updater::rollback_latest_backup() {
                Ok(p) => {
                    self.feedback = format!("Rolled back cleanly from {p}. Restart KinoSync.");
                    self.feedback_is_error = false;
                }
                Err(e) => {
                    self.feedback = e;
                    self.feedback_is_error = true;
                }
            },
        }
        Task::none()
    }

    pub fn view(&self) -> Element<'_, Message> {
        // Header Bar (reuse cached logo_handle so iced never re-rasterizes SVG every frame)
        let logo = svg(self.logo_handle.clone()).width(34).height(34);
        let (status_label, status_color) = match &self.tunnel_status {
            TunnelStatus::Ready { .. } => ("Internet Link Live".to_string(), theme::OK_EMERALD),
            TunnelStatus::VerifyingDns { .. } => ("Verifying DNS…".to_string(), theme::ACCENT_GOLD),
            TunnelStatus::DownloadingBinary { progress_pct, .. } => {
                (format!("Setting up helper ({progress_pct}%)…"), theme::ACCENT_GOLD)
            }
            TunnelStatus::Starting => ("Starting Tunnel…".to_string(), theme::ACCENT_GOLD),
            TunnelStatus::Reconnecting { attempt, .. } => {
                (format!("Reconnecting (#{attempt})…"), theme::WARN_AMBER)
            }
            TunnelStatus::OfflineOnly => ("Same Wi-Fi Mode".to_string(), theme::TEXT_SECONDARY),
            TunnelStatus::Stopped => ("Paused".to_string(), theme::TEXT_MUTED),
            TunnelStatus::Error { .. } => ("Tunnel Error".to_string(), theme::DANGER_CORAL),
        };

        let header = row![
            logo,
            column![
                text("KinoSync").size(18).color(theme::TEXT_PRIMARY),
                text("Virtual Screening Room & Local Movie Sync")
                    .size(11.5)
                    .color(theme::TEXT_SECONDARY)
            ]
            .spacing(1),
            Space::with_width(Length::Fill),
            container(text(status_label).size(12))
                .padding([5, 11])
                .style(theme::status_pill(status_color)),
            container(
                text(format!(
                    "{} online • {:.0} MB",
                    self.viewers.len(),
                    self.rss_mb.max(18.0)
                ))
                .size(11.5)
                .color(theme::TEXT_SECONDARY)
            )
            .padding([5, 10])
            .style(theme::card_box),
        ]
        .spacing(12)
        .align_y(Alignment::Center);

        // Navigation Tabs (Simple & Non-Technical)
        let nav = row![
            button(text("Home").size(13))
                .padding([8, 13])
                .style(theme::tab_btn(self.tab == GuiTab::Welcome))
                .on_press(Message::SwitchTab(GuiTab::Welcome)),
            button(text("Host Party").size(13))
                .padding([8, 13])
                .style(theme::tab_btn(self.tab == GuiTab::Host))
                .on_press(Message::SwitchTab(GuiTab::Host)),
            button(text("Join Party").size(13))
                .padding([8, 13])
                .style(theme::tab_btn(self.tab == GuiTab::PartyCode))
                .on_press(Message::SwitchTab(GuiTab::PartyCode)),
            button(text(format!("History ({})", self.history.len())).size(13))
                .padding([8, 13])
                .style(theme::tab_btn(self.tab == GuiTab::Vault))
                .on_press(Message::SwitchTab(GuiTab::Vault)),
            Space::with_width(Length::Fill),
            button(text("Open Room").size(13))
                .padding([8, 15])
                .style(theme::primary_btn)
                .on_press(Message::OpenScreeningRoom),
        ]
        .spacing(6)
        .align_y(Alignment::Center);

        let mut root_col = column![header, nav].spacing(14);

        // Optional Update Notification Banner
        if let Some(ref upd) = self.available_update {
            let banner = container(
                row![
                    column![
                        text(format!("Update Available: KinoSync v{}", upd.latest_version))
                            .size(13.5)
                            .color(theme::ACCENT_GOLD),
                        text(
                            upd.notes
                                .lines()
                                .take(2)
                                .collect::<Vec<_>>()
                                .join(" • ")
                        )
                        .size(11.5)
                        .color(theme::TEXT_SECONDARY)
                    ]
                    .spacing(2)
                    .width(Length::Fill),
                    button(text(if self.updating { "Updating…" } else { "Update Now" }).size(12))
                        .padding([6, 12])
                        .style(theme::primary_btn)
                        .on_press(Message::ApplyUpdate),
                    button(text("Later").size(12))
                        .padding([6, 10])
                        .style(theme::secondary_btn)
                        .on_press(Message::DismissUpdate),
                    button(text("Skip").size(12))
                        .padding([6, 10])
                        .style(theme::secondary_btn)
                        .on_press(Message::SkipUpdateVersion),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
            )
            .padding(12)
            .style(theme::accent_banner_box);
            root_col = root_col.push(banner);
        }

        let body_content: Element<'_, Message> = match self.tab {
            GuiTab::Welcome => self.view_welcome_tab(),
            GuiTab::Host => self.view_host_tab(),
            GuiTab::PartyCode => self.view_party_code_tab(),
            GuiTab::Vault => self.view_vault_tab(),
            GuiTab::Settings => self.view_settings_tab(),
        };

        root_col = root_col.push(scrollable(body_content).height(Length::Fill));

        if !self.feedback.is_empty() {
            let fb_color = if self.feedback_is_error {
                theme::DANGER_CORAL
            } else {
                theme::OK_EMERALD
            };
            root_col = root_col.push(
                container(text(&self.feedback).size(12.5).color(fb_color))
                    .width(Length::Fill)
                    .padding([8, 12])
                    .style(theme::card_box),
            );
        }

        container(root_col)
            .width(Length::Fill)
            .height(Length::Fill)
            .padding(20)
            .style(theme::canvas_box)
            .into()
    }

    fn view_welcome_tab(&self) -> Element<'_, Message> {
        let (greeting_title, host_cta) = time_of_day_greeting();
        let host_card = container(
            column![
                text("Host a Watch Party").size(17).color(theme::TEXT_PRIMARY),
                text("Start a private room on your computer, pick a movie or YouTube video, and invite your partner or friends.")
                    .size(12.5)
                    .color(theme::TEXT_SECONDARY),
                Space::with_height(8),
                button(text(host_cta).size(13.5))
                    .padding([10, 18])
                    .style(theme::primary_btn)
                    .on_press(Message::ChooseHostRole),
            ]
            .spacing(8),
        )
        .padding(20)
        .width(Length::Fill)
        .style(theme::panel_box);

        let join_card = container(
            column![
                text("Join a Friend's Party").size(17).color(theme::TEXT_PRIMARY),
                text("Your friend is already hosting? Just enter their Party Name & Passphrase, or paste the invite link they sent you.")
                    .size(12.5)
                    .color(theme::TEXT_SECONDARY),
                Space::with_height(8),
                button(text("Join a Room").size(13.5))
                    .padding([10, 18])
                    .style(theme::secondary_btn)
                    .on_press(Message::ChooseJoinRole),
            ]
            .spacing(8),
        )
        .padding(20)
        .width(Length::Fill)
        .style(theme::panel_box);

        let mut guide_box = column![
            row![
                text("New to KinoSync? Quick 30-Second Guide")
                    .size(14)
                    .color(theme::TEXT_PRIMARY)
                    .width(Length::Fill),
                button(text(if self.show_guide { "Hide Guide" } else { "Show Guide" }).size(12))
                    .padding([6, 12])
                    .style(theme::secondary_btn)
                    .on_press(Message::ToggleQuickGuide),
            ]
            .align_y(Alignment::Center),
        ]
        .spacing(10);

        if self.show_guide {
            guide_box = guide_box
                .push(text("1. Watch Local Movies in Full Quality: If both of you already downloaded the movie, each person drops their own copy into the room—zero buffering, synced Play/Pause/Seek.").size(12.5).color(theme::TEXT_SECONDARY))
                .push(text("2. Only One Person Has It? Click Transfer inside the room to stream live with zero-buffer quality or send the file before starting.").size(12.5).color(theme::TEXT_SECONDARY))
                .push(text("3. YouTube, Websites & Hangouts: Click the Activity button in the room to watch YouTube/Twitch, browse Netflix/streaming sites together, share screens, or draw on a whiteboard.").size(12.5).color(theme::TEXT_SECONDARY))
                .push(text("4. Easy Party Code: Pick one Party Name + Passphrase together once so you never have to copy and paste links again.").size(12.5).color(theme::TEXT_SECONDARY));
        }

        column![
            column![
                text(greeting_title).size(22).color(theme::TEXT_PRIMARY),
                text("Pick Host if you're creating the room, or Join if your friend invited you.")
                    .size(13)
                    .color(theme::TEXT_SECONDARY),
            ]
            .spacing(4),
            row![host_card, join_card].spacing(14),
            container(guide_box).padding(16).style(theme::panel_box),
        ]
        .spacing(16)
        .into()
    }

    fn view_host_tab(&self) -> Element<'_, Message> {
        let invite_url = self.active_invite_url();
        let lan_url = format!("http://{}:{}/r/{}", self.lan_ip, self.state.port, self.default_slug);

        // Card 1: Automatic Internet + Local Wi-Fi Status Bar
        let mode_row = row![
            column![
                text("Works on Both Internet & Same Wi-Fi Automatically")
                    .size(13.5)
                    .color(theme::TEXT_PRIMARY),
                text(if self.tunnel_url.is_some() {
                    "Your free encrypted Internet link is live — friends anywhere or on your Wi-Fi can join."
                } else {
                    "Setting up your free Internet link automatically (takes ~3–10 seconds)…"
                })
                .size(11.5)
                .color(theme::TEXT_SECONDARY),
            ]
            .spacing(2)
            .width(Length::Fill),
            button(text(if self.rotating_tunnel { "Refreshing…" } else { "Refresh Link" }).size(12))
                .padding([8, 12])
                .style(theme::secondary_btn)
                .on_press(Message::RotateTunnel),
        ]
        .spacing(8)
        .align_y(Alignment::Center);

        let movie_card = container(
            row![
                column![
                    text("Step 1 — Pick Your Movie (Optional)").size(14).color(theme::TEXT_PRIMARY),
                    text(if self.selected_movie_label.is_empty() {
                        "Drop movies in ~/KinoSync Movies, or open the room for YouTube, Netflix & screen share."
                    } else {
                        &self.selected_movie_label
                    })
                    .size(12)
                    .color(if self.selected_movie_label.is_empty() {
                        theme::TEXT_SECONDARY
                    } else {
                        theme::OK_EMERALD
                    })
                ]
                .spacing(4)
                .width(Length::Fill),
                button(text("Open Movies Folder").size(12.5))
                    .padding([9, 13])
                    .style(theme::secondary_btn)
                    .on_press(Message::OpenMoviesFolder),
                button(text("Choose Movie…").size(12.5))
                    .padding([9, 13])
                    .style(theme::secondary_btn)
                    .on_press(Message::PickMovieFile),
                button(text("Open Screening Room").size(13))
                    .padding([9, 16])
                    .style(theme::primary_btn)
                    .on_press(Message::OpenScreeningRoom),
            ]
            .spacing(10)
            .align_y(Alignment::Center),
        )
        .padding(16)
        .style(theme::panel_box);

        // Card 2: Invite & QR Code (reuse cached qr_handle — zero CPU raster lag on keystrokes!)
        let qr_widget = svg(self.qr_handle.clone())
            .width(142)
            .height(142);

        let invite_details = column![
            text("Step 2 — Share Link or QR Code").size(14).color(theme::TEXT_PRIMARY),
            text(if self.tunnel_url.is_some() {
                "Send this link (or scan QR). Works on phones & computers with zero download needed."
            } else {
                "Creating your free Internet link… Same Wi-Fi link below works right now:"
            })
            .size(12)
            .color(theme::TEXT_SECONDARY),
            container(text(invite_url).size(12.5).color(theme::ACCENT_GOLD))
                .width(Length::Fill)
                .padding([9, 11])
                .style(theme::card_box),
            row![
                button(text(if self.copied_flash > 0 { "Copied ✓" } else { "Copy Invite Link" }).size(12.5))
                    .padding([8, 14])
                    .style(theme::primary_btn)
                    .on_press(Message::CopyInviteLink),
                button(text("Copy Message for Friend").size(12.5))
                    .padding([8, 14])
                    .style(theme::secondary_btn)
                    .on_press(Message::CopyInviteMessage),
                button(text("Save QR…").size(12.5))
                    .padding([8, 12])
                    .style(theme::secondary_btn)
                    .on_press(Message::SaveQrCode),
            ]
            .spacing(8),
            text(format!("Same Wi-Fi backup: {lan_url}"))
                .size(11)
                .color(theme::TEXT_MUTED),
        ]
        .spacing(9)
        .width(Length::Fill);

        let invite_card = container(row![qr_widget, invite_details].spacing(18).align_y(Alignment::Center))
            .padding(16)
            .style(theme::panel_box);

        // Card 3: Easy Party Code (Just 2 boxes + 1 button — zero URLs or technical jargon!)
        let party_code_card = container(
            column![
                text("Step 3 — Easy Party Code (Skip Sending Links)").size(14).color(theme::TEXT_PRIMARY),
                text("Pick a Party Name & Passphrase once. Your friend clicks Join Party and types those two words—your link updates automatically.")
                    .size(12)
                    .color(theme::TEXT_SECONDARY),
                row![
                    text_input("Party Name (e.g. cozy-cinema)", &self.party_name)
                        .on_input(Message::PartyNameChanged)
                        .padding(9)
                        .style(theme::dark_input),
                    text_input("Shared Passphrase", &self.party_pass)
                        .on_input(Message::PartyPassChanged)
                        .secure(true)
                        .padding(9)
                        .style(theme::dark_input),
                    button(text(if self.publishing_party {
                        "Publishing…"
                    } else if self.rendezvous_status.state == "published" {
                        "Live ✓ (Update)"
                    } else {
                        "Enable & Publish"
                    }).size(12.5))
                        .padding([9, 15])
                        .style(theme::primary_btn)
                        .on_press(Message::PublishPartyCode),
                ]
                .spacing(8),
                text(&self.rendezvous_status.message)
                    .size(12)
                    .color(if self.rendezvous_status.state == "published" {
                        theme::OK_EMERALD
                    } else if self.rendezvous_status.state == "rate_limited" {
                        theme::WARN_AMBER
                    } else {
                        theme::TEXT_SECONDARY
                    }),
            ]
            .spacing(9),
        )
        .padding(16)
        .style(theme::panel_box);

        // Card 4: Optional Room PIN Security
        let pin_card = container(
            row![
                column![
                    text("Optional Room PIN / Password").size(13.5).color(theme::TEXT_PRIMARY),
                    text("Add a quick PIN if you want extra privacy for this screening room.")
                        .size(11.5)
                        .color(theme::TEXT_SECONDARY),
                ]
                .spacing(2)
                .width(Length::Fill),
                text_input("Leave blank for open link", &self.pin_input)
                    .on_input(Message::PinInputChanged)
                    .padding(8)
                    .width(175)
                    .style(theme::dark_input),
                button(text("Generate").size(12))
                    .padding([8, 11])
                    .style(theme::secondary_btn)
                    .on_press(Message::GeneratePin),
                button(text("Apply PIN").size(12))
                    .padding([8, 12])
                    .style(theme::primary_btn)
                    .on_press(Message::ApplyPin),
            ]
            .spacing(8)
            .align_y(Alignment::Center),
        )
        .padding(14)
        .style(theme::panel_box);

        let mut col = column![
            container(mode_row).padding(14).style(theme::panel_box),
            movie_card,
            invite_card,
            party_code_card,
            pin_card,
        ]
        .spacing(12);

        if let TunnelStatus::Error { ref message } = self.tunnel_status {
            col = col.push(
                container(
                    row![
                        text(message).size(12).color(theme::DANGER_CORAL).width(Length::Fill),
                        button(text("Retry Internet Link").size(12))
                            .padding([6, 12])
                            .style(theme::primary_btn)
                            .on_press(Message::StartOrRestartParty),
                    ]
                    .spacing(10)
                    .align_y(Alignment::Center),
                )
                .padding(12)
                .style(theme::card_box),
            );
        }

        col.into()
    }

    fn view_party_code_tab(&self) -> Element<'_, Message> {
        let partner_join_card = container(
            column![
                text("Join a Friend's Watch Party").size(16).color(theme::TEXT_PRIMARY),
                text("Type the Party Name & Passphrase your friend shared with you — KinoSync opens their screening room automatically.")
                    .size(12.5)
                    .color(theme::TEXT_SECONDARY),
                row![
                    text_input("Friend's Party Name", &self.join_party_name)
                        .on_input(Message::JoinPartyNameChanged)
                        .padding(10)
                        .style(theme::dark_input),
                    text_input("Shared Passphrase", &self.join_party_pass)
                        .on_input(Message::JoinPartyPassChanged)
                        .secure(true)
                        .padding(10)
                        .style(theme::dark_input),
                    button(text(if self.join_busy { "Finding…" } else { "Find & Join" }).size(13))
                        .padding([10, 18])
                        .style(theme::primary_btn)
                        .on_press(Message::FindAndJoinParty),
                ]
                .spacing(8),
            ]
            .spacing(12),
        )
        .padding(18)
        .style(theme::panel_box);

        let link_join_card = container(
            column![
                text("Or Open an Invite Link").size(14).color(theme::TEXT_PRIMARY),
                text("If your friend sent you a direct link in WhatsApp or chat, paste it here:")
                    .size(12)
                    .color(theme::TEXT_SECONDARY),
                row![
                    text_input("Paste invite link here…", &self.join_manual_url)
                        .on_input(Message::JoinManualUrlChanged)
                        .padding(9)
                        .style(theme::dark_input),
                    button(text("Open Link").size(12.5))
                        .padding([9, 16])
                        .style(theme::secondary_btn)
                        .on_press(Message::FindAndJoinParty),
                ]
                .spacing(8),
            ]
            .spacing(10),
        )
        .padding(16)
        .style(theme::panel_box);

        column![partner_join_card, link_join_card].spacing(14).into()
    }

    fn view_vault_tab(&self) -> Element<'_, Message> {
        let mut hist_col = column![
            text("Continue Watching Vault").size(15).color(theme::TEXT_PRIMARY),
            text("Every movie position saves automatically every 3 seconds and whenever someone drops connection.")
                .size(12)
                .color(theme::TEXT_SECONDARY),
        ]
        .spacing(8);

        if self.history.is_empty() {
            hist_col = hist_col.push(
                container(text("No watch history yet — start a movie and it will appear here automatically.").size(12.5).color(theme::TEXT_MUTED))
                    .padding(14)
                    .style(theme::card_box),
            );
        } else {
            for item in &self.history {
                let pct = if item.duration_sec > 0.0 {
                    ((item.position_sec / item.duration_sec) * 100.0).clamp(0.0, 100.0) as u32
                } else {
                    0
                };
                let subtitle = format!(
                    "Stopped at {} ({pct}%) • Room /r/{}{}",
                    format_timecode(item.position_sec),
                    item.room_slug,
                    if item.partners.is_empty() {
                        String::new()
                    } else {
                        format!(" • with {}", item.partners.join(", "))
                    }
                );
                hist_col = hist_col.push(
                    container(
                        row![
                            column![
                                text(&item.title).size(13.5).color(theme::TEXT_PRIMARY),
                                text(subtitle).size(11.5).color(theme::TEXT_SECONDARY),
                            ]
                            .spacing(2)
                            .width(Length::Fill),
                            button(text("Resume").size(12))
                                .padding([6, 12])
                                .style(theme::primary_btn)
                                .on_press(Message::ResumeHistory(item.clone())),
                            button(text("Remove").size(12))
                                .padding([6, 10])
                                .style(theme::danger_btn)
                                .on_press(Message::DeleteHistory(item.id)),
                        ]
                        .spacing(8)
                        .align_y(Alignment::Center),
                    )
                    .padding(12)
                    .style(theme::card_box),
                );
            }
        }

        let mut viewers_col = column![
            text(format!("Connected Viewers ({})", self.viewers.len()))
                .size(15)
                .color(theme::TEXT_PRIMARY),
        ]
        .spacing(8);

        if self.viewers.is_empty() {
            viewers_col = viewers_col.push(
                text("Nobody is inside a room yet. Click Enter Screening Room or share your invite link.")
                    .size(12)
                    .color(theme::TEXT_MUTED),
            );
        } else {
            for (name, slug, state) in &self.viewers {
                viewers_col = viewers_col.push(
                    container(
                        row![
                            text(name).size(13).color(theme::TEXT_PRIMARY),
                            text(format!("/r/{slug}")).size(11.5).color(theme::ACCENT_GOLD),
                            Space::with_width(Length::Fill),
                            text(state).size(12).color(theme::OK_EMERALD),
                        ]
                        .spacing(10),
                    )
                    .padding(10)
                    .style(theme::card_box),
                );
            }
        }

        let updates_card = container(
            column![
                text("App Version & Updates").size(15).color(theme::TEXT_PRIMARY),
                text(format!("Installed version: v{APP_VERSION}"))
                    .size(12)
                    .color(theme::TEXT_SECONDARY),
                row![
                    button(text("Check for Updates").size(12.5))
                        .padding([8, 14])
                        .style(theme::primary_btn)
                        .on_press(Message::CheckUpdates),
                    button(text("Install Shortcuts").size(12.5))
                        .padding([8, 14])
                        .style(theme::secondary_btn)
                        .on_press(Message::InstallShortcuts),
                    button(text("Rollback Update").size(12.5))
                        .padding([8, 14])
                        .style(theme::secondary_btn)
                        .on_press(Message::RollbackUpdate),
                ]
                .spacing(8),
            ]
            .spacing(10),
        )
        .padding(16)
        .style(theme::panel_box);

        column![
            container(hist_col).padding(16).style(theme::panel_box),
            container(viewers_col).padding(16).style(theme::panel_box),
            updates_card,
        ]
        .spacing(14)
        .into()
    }

    fn view_settings_tab(&self) -> Element<'_, Message> {
        let network_card = container(
            column![
                text("Custom Relays, Named Cloudflare Tunnel & Direct Public IP").size(15).color(theme::TEXT_PRIMARY),
                text("Optional power-user overrides — default zero-config works out of the box.")
                    .size(12)
                    .color(theme::TEXT_SECONDARY),
                row![
                    column![
                        text("Primary Custom Relay (ntfy or wss:// MQTT)").size(11.5).color(theme::TEXT_SECONDARY),
                        text_input("https://ntfy.sh", &self.relay_url)
                            .on_input(Message::RelayInputChanged)
                            .padding(8)
                            .style(theme::dark_input),
                    ]
                    .spacing(4)
                    .width(Length::Fill),
                    column![
                        text("Self-Hosted / Backup Relay URL").size(11.5).color(theme::TEXT_SECONDARY),
                        text_input("https://ntfy.yourdomain.com", &self.backup_relay_url)
                            .on_input(Message::BackupRelayChanged)
                            .padding(8)
                            .style(theme::dark_input),
                    ]
                    .spacing(4)
                    .width(Length::Fill),
                ]
                .spacing(10),
                column![
                    text("Direct Public IP / Port-Forwarded Domain (Optional — skips Cloudflare limits)").size(11.5).color(theme::TEXT_SECONDARY),
                    text_input("e.g. https://cinema.yourdomain.com or http://203.0.113.5:4280", &self.custom_public_url)
                        .on_input(Message::CustomPublicUrlChanged)
                        .padding(8)
                        .style(theme::dark_input),
                ]
                .spacing(4),
                row![
                    column![
                        text("Named Cloudflare Tunnel Token (Permanent URL)").size(11.5).color(theme::TEXT_SECONDARY),
                        text_input("Optional token...", &self.named_token)
                            .on_input(Message::NamedTokenChanged)
                            .secure(true)
                            .padding(8)
                            .style(theme::dark_input),
                    ]
                    .spacing(4)
                    .width(Length::Fill),
                    column![
                        text("Named Tunnel Public URL").size(11.5).color(theme::TEXT_SECONDARY),
                        text_input("https://watch.yourdomain.com", &self.named_url)
                            .on_input(Message::NamedUrlChanged)
                            .padding(8)
                            .style(theme::dark_input),
                    ]
                    .spacing(4)
                    .width(Length::Fill),
                ]
                .spacing(10),
                button(text("Save Network Settings").size(12.5))
                    .padding([8, 16])
                    .style(theme::primary_btn)
                    .on_press(Message::SaveSettings),
            ]
            .spacing(10),
        )
        .padding(16)
        .style(theme::panel_box);

        let system_card = container(
            column![
                text("Updates & Terminal / Desktop Shortcuts").size(15).color(theme::TEXT_PRIMARY),
                text(format!("Installed version: v{APP_VERSION} • GitHub Releases SHA-256 atomic updater"))
                    .size(12)
                    .color(theme::TEXT_SECONDARY),
                row![
                    button(text("Check for Updates").size(12.5))
                        .padding([8, 14])
                        .style(theme::primary_btn)
                        .on_press(Message::CheckUpdates),
                    button(text("Rollback Previous Version").size(12.5))
                        .padding([8, 14])
                        .style(theme::secondary_btn)
                        .on_press(Message::RollbackUpdate),
                    button(text("Install CLI & App Shortcuts").size(12.5))
                        .padding([8, 14])
                        .style(theme::secondary_btn)
                        .on_press(Message::InstallShortcuts),
                    button(text("Uninstall Shortcuts").size(12.5))
                        .padding([8, 14])
                        .style(theme::danger_btn)
                        .on_press(Message::UninstallShortcuts),
                ]
                .spacing(8),
            ]
            .spacing(10),
        )
        .padding(16)
        .style(theme::panel_box);

        column![network_card, system_card].spacing(14).into()
    }
}

pub fn launch_gui(state: AppState, cfg: AppConfig) -> Result<(), String> {
    iced::application(KinoSyncGui::title, KinoSyncGui::update, KinoSyncGui::view)
        .theme(KinoSyncGui::theme)
        .subscription(KinoSyncGui::subscription)
        .window(iced::window::Settings {
            size: iced::Size::new(920.0, 680.0),
            min_size: Some(iced::Size::new(760.0, 520.0)),
            resizable: true,
            ..Default::default()
        })
        .run_with(move || KinoSyncGui::boot(state, cfg))
        .map_err(|e| format!("Desktop GUI failed to start: {e}"))
}

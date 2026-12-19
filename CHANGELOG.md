# Changelog

All notable changes to KinoSync are documented here. Notes for the next release go under `## [Unreleased]

## [1.1.2] - 2026-12-19

### Automatic Restricted YouTube Unlock, Draggable Mobile Split Handle & Custom Cinema App Icon
- **Fixed Restricted YouTube Video Errors (Error 101 / 150 / 152 / 153):** Whenever a YouTube video (such as official Vevo music videos or studio trailers) blocks standard embedding, KinoSync now automatically resolves and streams it through a built-in byte-range synced video proxy (`/api/youtube/resolve` & `/api/youtube/stream/{id}`) — auto-provisioning standalone `yt-dlp` on first use if needed so restricted videos play seamlessly in sync for both host and remote guests with zero error popups.
- **Draggable Adjustable Split on Mobile & Portrait Tablets:** Added a touch-friendly drag divider bar between the video stage and chat/sidebar so mobile viewers can freely slide YouTube and movies from `28%` up to `86%` screen height (saved automatically), plus 1-tap **Bigger Video / 50/50** and **Full** (100% full-height video) buttons. Also fixed closing the sidebar on mobile so the stage expands to `100%` height instead of staying stuck at half-screen.
- **Custom KinoSync Cinema App Icon (No More Gear Icon):** Added crisp supersampled PNG + SVG KinoSync cinema icons (`128px`, `192px`, `256px`, `512px`) to `manifest.json`, `index.html`, and Linux desktop launchers (`hicolor` PNG/SVG + `pixmaps` + absolute `Icon=` path + matching `StartupWMClass=KinoSyncRoom` + icon cache refresh).

## [1.1.1] - 2026-12-19

### Fixed YouTube & Embeds on PCs, Realistic Theater Applause & Remembered Profiles Across Rejoins
- **Fixed YouTube (Error 153) & Embedded Players on PCs:** Changed the built-in server's `Referrer-Policy` from `no-referrer` to `strict-origin-when-cross-origin`, added the matching `<meta name="referrer">` tag, and switched YouTube playback to a direct referrer-safe `<iframe>` bound to the YouTube IFrame API (fixing YouTube, Vimeo, Twitch, Dailymotion, and SoundCloud embeds on PCs). Added smart `onError` recovery with a 1-click **Watch in Shared Browser** button whenever a video's uploader disables embedding.
- **Realistic Theater Crowd Applause & Upgraded Sound Effects:** Replaced the robotic white-noise clap loop with a pre-rendered stereo cinema audience applause engine (24 distinct clappers with 4-tap micro-slap palm transients, per-person palm-cavity formants, stereo seating spread, and warm theater room convolution reverb), plus upgraded **Dramatic Gasp**, **Popcorn Pop**, and **Door Knock**.
- **Remembered Profiles Forever (Even Across Changing Tunnel Links & Browsers):** Profiles (nickname, custom photo/avatar, ring color, status) are now saved automatically to the host's SQLite database (`POST /api/profile` & WebSocket presence). Returning host sessions auto-restore silently even in a different browser, and friends rejoining on a brand-new tunnel URL get a 1-tap **"Welcome back! Tap your saved profile to restore"** bar so they never have to re-enter their name or re-upload their photo.
- **Desktop App Window Safety:** Ensured the desktop app window launcher only picks a full graphical browser (never a downloaded headless-shell binary).

## [1.1.0] - 2026-12-18

### Real Soundboard Audio, Custom Avatars, Live Wi-Fi Signal Bars, Reliable Rooms & Universal Built-In Browser
- **Real Working Soundboard & Ambience Audio:** Rebuilt the audio engine to unlock automatically on first interaction and await `AudioContext.resume()` before synthesizing sound — added 8 punchy, audible sound effects (*Applause*, *Ba-Dum-Tss*, *Cinema Horn*, *Airhorn*, *Popcorn Pop*, *Dramatic Gasp*, *Curtain Chime*, *Door Knock*) with instant tactile click feedback and louder ambient soundscapes (*Window Rain*, *Warm Fireplace*, *35mm Projector*, *Coffee Shop*) plus 1-click **Mute All**.
- **Custom Profile Pictures + 10 Built-In Illustrated Avatars:** Upload any photo from your device (auto-cropped & compressed for instant sync) or pick from 10 crisp built-in avatars (*Cinema Cat*, *Astro*, *Retro Bot*, *Kitsune*, *Vinyl DJ*, *Cozy Panda*, *Night Owl*, *Popcorn*, *Cozy Ghost*, *Midnight Wolf*) + ring accent colors — displayed everywhere across Lobby, Top Bar, Seats, Chat, People list, and Video Hangout Grid.
- **Live Watchmate Online/Disconnected Status & 4-Bar Wi-Fi Signal Strength:** Every watchmate now displays live online/offline status plus a real-time 4-bar rising signal strength meter updated every 5 seconds (`<75ms` 4 green bars, `75–165ms` 3 green, `165–320ms` 2 amber, `>320ms` 1 red, offline slashed). Recently disconnected watchmates stay visible with a clear `"Disconnected Xs ago"` indicator and trigger a `"Back online!"` notification when they reconnect.
- **Unmistakable Disconnection & Reconnecting Banner:** Whenever a connection drops, a clear top banner explains what is happening with live retry attempt count and a 1-click **Reconnect Now** button (and shows when direct backup sync is active).
- **Reliable Saved Rooms + Delete / Forget:** Every created or visited room is now saved persistently so rooms never vanish across restarts. Hosts can delete any custom room cleanly (`DELETE /api/rooms/{slug}`), and guests can revisit or **Forget** recently joined rooms from the Lobby.
- **100% Plug-and-Play (Zero Chrome/Chromium Dependency or Jargon):** **Browse Websites Together** is always enabled and automatically downloads a compact portable browser runtime on first use if no system browser is found — with zero technical jargon anywhere in the UI.`; `./release.sh` moves them under the new version.
A line `min_version: X.Y.Z` or `critical: true` inside a release's notes makes the app show a stronger update prompt (those lines are hidden from users).

## [Unreleased]

## [1.1.2] - 2026-12-19

### Automatic Restricted YouTube Unlock, Draggable Mobile Split Handle & Custom Cinema App Icon
- **Fixed Restricted YouTube Video Errors (Error 101 / 150 / 152 / 153):** Whenever a YouTube video (such as official Vevo music videos or studio trailers) blocks standard embedding, KinoSync now automatically resolves and streams it through a built-in byte-range synced video proxy (`/api/youtube/resolve` & `/api/youtube/stream/{id}`) — auto-provisioning standalone `yt-dlp` on first use if needed so restricted videos play seamlessly in sync for both host and remote guests with zero error popups.
- **Draggable Adjustable Split on Mobile & Portrait Tablets:** Added a touch-friendly drag divider bar between the video stage and chat/sidebar so mobile viewers can freely slide YouTube and movies from `28%` up to `86%` screen height (saved automatically), plus 1-tap **Bigger Video / 50/50** and **Full** (100% full-height video) buttons. Also fixed closing the sidebar on mobile so the stage expands to `100%` height instead of staying stuck at half-screen.
- **Custom KinoSync Cinema App Icon (No More Gear Icon):** Added crisp supersampled PNG + SVG KinoSync cinema icons (`128px`, `192px`, `256px`, `512px`) to `manifest.json`, `index.html`, and Linux desktop launchers (`hicolor` PNG/SVG + `pixmaps` + absolute `Icon=` path + matching `StartupWMClass=KinoSyncRoom` + icon cache refresh).

## [1.1.1] - 2026-12-19

### Fixed YouTube & Embeds on PCs, Realistic Theater Applause & Remembered Profiles Across Rejoins
- **Fixed YouTube (Error 153) & Embedded Players on PCs:** Changed the built-in server's `Referrer-Policy` from `no-referrer` to `strict-origin-when-cross-origin`, added the matching `<meta name="referrer">` tag, and switched YouTube playback to a direct referrer-safe `<iframe>` bound to the YouTube IFrame API (fixing YouTube, Vimeo, Twitch, Dailymotion, and SoundCloud embeds on PCs). Added smart `onError` recovery with a 1-click **Watch in Shared Browser** button whenever a video's uploader disables embedding.
- **Realistic Theater Crowd Applause & Upgraded Sound Effects:** Replaced the robotic white-noise clap loop with a pre-rendered stereo cinema audience applause engine (24 distinct clappers with 4-tap micro-slap palm transients, per-person palm-cavity formants, stereo seating spread, and warm theater room convolution reverb), plus upgraded **Dramatic Gasp**, **Popcorn Pop**, and **Door Knock**.
- **Remembered Profiles Forever (Even Across Changing Tunnel Links & Browsers):** Profiles (nickname, custom photo/avatar, ring color, status) are now saved automatically to the host's SQLite database (`POST /api/profile` & WebSocket presence). Returning host sessions auto-restore silently even in a different browser, and friends rejoining on a brand-new tunnel URL get a 1-tap **"Welcome back! Tap your saved profile to restore"** bar so they never have to re-enter their name or re-upload their photo.
- **Desktop App Window Safety:** Ensured the desktop app window launcher only picks a full graphical browser (never a downloaded headless-shell binary).

## [1.1.0] - 2026-12-18

### Real Soundboard Audio, Custom Avatars, Live Wi-Fi Signal Bars, Reliable Rooms & Universal Built-In Browser
- **Real Working Soundboard & Ambience Audio:** Rebuilt the audio engine to unlock automatically on first interaction and await `AudioContext.resume()` before synthesizing sound — added 8 punchy, audible sound effects (*Applause*, *Ba-Dum-Tss*, *Cinema Horn*, *Airhorn*, *Popcorn Pop*, *Dramatic Gasp*, *Curtain Chime*, *Door Knock*) with instant tactile click feedback and louder ambient soundscapes (*Window Rain*, *Warm Fireplace*, *35mm Projector*, *Coffee Shop*) plus 1-click **Mute All**.
- **Custom Profile Pictures + 10 Built-In Illustrated Avatars:** Upload any photo from your device (auto-cropped & compressed for instant sync) or pick from 10 crisp built-in avatars (*Cinema Cat*, *Astro*, *Retro Bot*, *Kitsune*, *Vinyl DJ*, *Cozy Panda*, *Night Owl*, *Popcorn*, *Cozy Ghost*, *Midnight Wolf*) + ring accent colors — displayed everywhere across Lobby, Top Bar, Seats, Chat, People list, and Video Hangout Grid.
- **Live Watchmate Online/Disconnected Status & 4-Bar Wi-Fi Signal Strength:** Every watchmate now displays live online/offline status plus a real-time 4-bar rising signal strength meter updated every 5 seconds (`<75ms` 4 green bars, `75–165ms` 3 green, `165–320ms` 2 amber, `>320ms` 1 red, offline slashed). Recently disconnected watchmates stay visible with a clear `"Disconnected Xs ago"` indicator and trigger a `"Back online!"` notification when they reconnect.
- **Unmistakable Disconnection & Reconnecting Banner:** Whenever a connection drops, a clear top banner explains what is happening with live retry attempt count and a 1-click **Reconnect Now** button (and shows when direct backup sync is active).
- **Reliable Saved Rooms + Delete / Forget:** Every created or visited room is now saved persistently so rooms never vanish across restarts. Hosts can delete any custom room cleanly (`DELETE /api/rooms/{slug}`), and guests can revisit or **Forget** recently joined rooms from the Lobby.
- **100% Plug-and-Play (Zero Chrome/Chromium Dependency or Jargon):** **Browse Websites Together** is always enabled and automatically downloads a compact portable browser runtime on first use if no system browser is found — with zero technical jargon anywhere in the UI.

## [1.0.8] - 2026-12-16

### Mini-YouTube App & Glitch-Free Play/Pause Sync
- **Built-In Mini-YouTube Search & Browse (Just Like Kosmi):** Switching to **YouTube / Twitch / URL** now opens a full in-room Mini-YouTube browser with a search bar, quick category pills (*Movie Trailers*, *Music*, *Lofi & Chill*, *Comedy*, *Documentaries*, *Gaming*, *Anime*), thumbnail video cards with duration & views, 1-click **Play Now**, and **+ Queue** — plus pasting any YouTube, Twitch, Vimeo, Dailymotion, SoundCloud, or MP4 link works in the exact same bar. While watching, click **Browse** anytime to search & queue the next video without stopping playback.
- **Fixed Play/Pause Glitches & Sudden Self-Playback (Host & Guest):**
  - Replaced racy boolean `setTimeout` suppression windows with monotonic timestamp deadlines and authoritative `desiredPlaying` state guards across both YouTube IFrame API and HTML5 `<video>`.
  - Fixed YouTube `seekTo()` asynchronously auto-playing paused videos and broadcasting phantom `play` events back to the room.
  - Removed `serverOffsetMs` from YouTube sync `useEffect` dependencies so 5-second NTP pings never re-trigger seeks/play/pause.
  - Eliminated duplicate play/pause emissions from `togglePlayPause()` + `<video onPlay/onPause>`.

## [1.0.7] - 2026-12-16

### First-Class Remote Server / VPS Hosting
- **Dedicated `kinosync serve` Subcommand:** Run headless 24/7 servers cleanly with `--port`, `--public-url`, `--no-tunnel`, `--token`, `--party`/`--pass` (auto-publishes Easy Party Code on boot), and `--pin`.
- **Built-In `systemd` Service Manager (`kinosync service ...`):** One-command `install`, `status`, `logs -f`, `restart`, `start`, `stop`, and `uninstall` — auto-detecting root vs. user `systemd` + linger.
- **1-Command Reverse-Proxy Configs (`kinosync proxy-config caddy|nginx <domain>`):** Prints copy-paste HTTPS + WebSocket + unlimited-upload Caddy and Nginx configs.
- **One-Line VPS Installer + Docker Support:** Added `installers/install-server.sh`, `Dockerfile`, `docker-compose.yml`, and updated `README.md` with clear copy-paste install & management commands for both Desktop and Remote Servers.

## [1.0.6] - 2026-12-16

### Fixed Remote Guest Loading Hang!
- **Eliminated Infinite Guest Loading Screen:**
  - Replaced the heavily throttled `localhost.run` free-tier fallback (which stalled the 365 KB JS bundle for 55+ seconds) with **`serveo.net`** as the instant zero-config backup whenever Cloudflare Quick Tunnels hits `429` or slow DNS propagation — delivering fast full-bundle downloads and native `wss://` WebSockets in ~2 seconds.
  - Stopped exposing unverified `VerifyingDns` URLs before they are reachable, so hosts never share a half-ready link.
- **3.4× Faster Guest Page Load (Gzip Compression):** Added on-the-fly `flate2` gzip compression for embedded JS/CSS/HTML assets in the built-in server, shrinking the main bundle from 365 KB to ~109 KB.
- **Accurate Remote Guest Detection:** Fixed `is_local_request` to inspect `X-Forwarded-For`, `X-Forwarded-Host`, `X-Real-IP`, and `Host` headers so guests connecting over reverse tunnels are properly recognized as guests (not the host machine).
- **Clear Joining Screen with Retry:** Replaced the silent connecting text with a friendly joining card with 1-click **Retry Now** and **Back to Lobby** controls.

## [1.0.5] - 2026-12-16

### Simplified Launch (Single Window!)
- **One Single App Window on Launch:** Typing `kinosync` (or clicking the KinoSync app icon) now opens **only the main KinoSync App window** directly — no separate Watch Party Control Center window cluttering your desktop or creating duplicate tabs. (Power users can still pass `kinosync --control-center` if they want the legacy Control Center.)
- **Built-In Updates & Clean Quit Inside the Main App:** Added automatic update notification + 1-click **Update Now** and a clean host-only **Quit** button right in the Lobby header, plus live auto-refresh as your free Internet link connects.

## [1.0.4] - 2026-12-16

### Fixed & Polished
- **Eliminated Desktop GUI Hangs & Typing Lag:** Cached `iced` `svg::Handle` objects for the QR code and app logo so typing into password/input fields no longer re-rasterizes SVGs on every keystroke, moved clipboard (`wl-copy`) and browser/folder launchers off the UI thread so Wayland never blocks, and moved SQLite history polling to `spawn_blocking` on a gentle 3-second tick.
- **Crisp Input & Password Field Contrast (No More Darkening on Focus):** Lifted input backgrounds above panels (`#1D2028` → `#242833` on focus), sharpened borders and placeholder contrast, and added dark `color-scheme` + Chromium autofill overrides so password and text inputs brighten clearly when focused instead of turning near-black.
- **Intentional Host Flow (No Surprise Auto-Jump Into Room):** Clicking **Host a Watch Party** now opens the Host setup screen and prepares your free Internet link quietly without hijacking you into a room window until you click **Open Screening Room**.
- **Time-of-Day Aware Greetings:** Lobby and Desktop welcome headers now track your local clock (**Good morning**, **Good afternoon**, **Good evening**, **Late-night screening**) instead of assuming night time.

## [1.0.3] - 2026-12-16

### Fixed & Simplified
- **Zero Chromium Extension Errors (`ublock-origin` Manifest V2):** KinoSync now launches Chromium app windows and the Virtual Browser with `--disable-extensions` and an isolated clean profile so broken system Manifest V2 extensions never pop up errors.
- **Triple-Redundant Free Internet Tunnel (Cloudflare + `localhost.run` + `serveo.net`):** Automatically starts Cloudflare Quick Tunnels first (with 5-second delayed DNS verification so `1.1.1.1` never caches a premature `NXDOMAIN`), and seamlessly fails over in ~2.5 seconds to free zero-account HTTPS tunnels (`localhost.run` / `serveo.net`) whenever Cloudflare returns `429` rate limits or fails DNS propagation.
- **1-Click "Enable & Publish" Always Works Locally & Online:** Clicking **Enable & Publish** now automatically turns on the free Internet tunnel if it wasn't running yet, waits for the live HTTPS URL, and publishes BOTH the Internet link and Same Wi-Fi link across `broker.emqx.io`, `broker.hivemq.com`, and `ntfy.sh` in parallel—never leaving users stuck in Offline mode.
- **Zero Technical Clutter for Everyday Users:** Removed intimidating URL, Public IP, Custom Relay, and Named Tunnel Token inputs from both the Desktop Control Center and Web Invite modal. Temporary `--offline` / `--port` CLI flags no longer overwrite `~/.kinosync/config.json`.

## [1.0.2] - 2026-12-16

### Improved & Fixed
- **Welcome Choice (Host vs. Join):** Both the Native Desktop Control Center and Web Lobby now greet users cleanly with **"What would you like to do tonight?"** — letting them pick **Host a Watch Party** or **Join a Friend's Party** first (never spinning up an unused Cloudflare tunnel or forcing an empty host tab when someone just wants to join).
- **Interactive 4-Step First-Time Quick Guide:** Added a skippable, plain-English walkthrough accessible anytime from the Lobby (`How It Works`), Screening Room (`Tools -> Quick Guide`), and Desktop Home screen, and replaced technical jargon across buttons and apps with friendly human language.
- **Instant Button Feedback Everywhere:** Fixed **"Enable & Publish"** appearing unresponsive when pressed while the Internet link is still starting up or in Wi-Fi mode. All async actions (`Enable & Publish`, `Refresh Link`, `Join Now`, `Copy Invite Link`) now disable while working, show clear live progress (`Publishing…`, `Refreshing…`), and display immediate inline confirmations (`Saved & Published ✓`, `Copied ✓`, or clear guidance).
- **Dedicated `~/KinoSync Movies` Folder & Best-Connection Stream Fallback:** Auto-creates `~/KinoSync Movies`, lists movies ready inside it for 1-click loading, reports clearly when a room's movie isn't found in the folder yet, and offers instant 1-click fallback to stream live from the member with the fastest connection.
- **Mobile Permissions, Autoplay & Responsive Phone View:** Fixed CSS cascade so the Social Sidebar spans full 100% width below the stage on phones/tablets, added `100dvh` + safe-area insets, `16px` inputs (preventing iOS auto-zoom), bottom-sheet modals, mobile autoplay **"Tap to Start & Sync Movie"** unlock overlay, and plain-English HTTPS/permission guidance for mobile Mic & Camera.
- **No Duplicate Tabs:** Added single-instance startup detection so running `kinosync` while already running never opens a second server or duplicate browser tab, and removed silent background auto-launch from `install.sh`.
- **Eliminated Frequent Disconnects:** Fixed over-aggressive 25-second external tunnel health probes that were prematurely killing healthy `cloudflared` tunnels on brief ISP/NAT hiccups (now requires 4 consecutive failed checks across ~3 minutes), added 20-second native WebSocket protocol `Ping` heartbeats to keep Cloudflare proxies warm, and stabilized client WebSocket dependencies so typing passwords or changing nicknames never drops the connection.

## [1.0.1] - 2026-12-16

### Fixed
- Fixed `SIGABRT` crash on Arch Linux and diverse Wayland/X11 GPU drivers by switching the native Desktop GUI renderer from `wgpu` (Vulkan/GPU) to pure 2D `tiny-skia` (eliminating Vulkan driver panics, cutting binary size and memory footprint).
- Removed `panic = "abort"` and wrapped GUI initialization in `catch_unwind` with automatic logging to `~/.kinosync/logs/kinosync.log` and seamless fallback to live CLI/Browser mode so `localhost:4280` never goes unreachable if a desktop compositor rejects window creation.
- Improved `install.sh` launch verification to log startup output to `~/.kinosync/logs/launch.log` instead of discarding errors to `/dev/null`, and switched Linux CI builds to `ubuntu-22.04` for broad glibc compatibility across Debian, Ubuntu, Fedora, and Arch.

## [1.0.0] - 2026-12-15

### Added
- Native low-RAM Desktop Control Center GUI (`Rust + iced`) with one-click watch party hosting, native OS file picker, built-in vector QR code, live connected viewer monitor, Continue Watching vault, and automatic CLI fallback for headless terminals.
- Twin-Play Dual-Local Movie Sync: play local 4K/1080p `.mp4`/`.mkv`/`.webm` movies off each viewer's own drive with zero video upload, `<40ms` drift-compensated sync, 192 KB SHA-256 cut/edition match verification, `.mkv` AC3/DTS live audio remux helper, and one-click room subtitle sharing with `±0.1s` delay tuning.
- Resilient Cloudflare Tunnel supervisor with edge registration + `1.1.1.1` DNS propagation verification, automatic restart recovery, WebRTC P2P DataChannel tunnel-drop survival, Offline / Same-Wi-Fi LAN mode, and optional Named Tunnel tokens.
- Complete non-game Kosmi room suite: Multi-room Public/Private Lobby, "Take a Seat" virtual seating with spatial stereo audio, 6 Virtual Environments + House Lights, On-Demand Shared Virtual Browser (Chromium CDP with Privacy Login Shield), Host Local File Stream, YouTube/Web Video & DJ Queue, IPTV/HLS `.m3u` tuner, Uncapped 4K60 Multi-Screen Share, Music Jukebox, Soundboard, Collaborative Whiteboard & Pause-Frame Telestrator, Room File/Link Drop & PDF/Photo Presenter, Coworking Pomodoro/Watchlist/Polls, Voice/Video chat with Smart Auto-Ducking, and Full Host/Moderator controls.
- Watch Vault automatic resume checkpoints, partner-disconnect auto-pause with 2s rewind, scene bookmarks, cross-platform one-line installers (`install.sh`, `install.ps1`), and SHA-256 verified atomic self-updater with 3-version rollback.

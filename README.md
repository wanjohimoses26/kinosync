# KinoSync

**Virtual Screening Room, Kosmi-Style Hangout Lounge & Zero-Loss Dual-Local Movie Sync**

Watch movies already downloaded on both your computer and your partner's computer in **100% original 4K quality with zero video upload**, or hang out in customizable virtual rooms with **Shared Virtual Browser**, **Voice/Video Seats with Spatial Audio**, **Uncapped 4K60 Screen Share**, **IPTV**, **YouTube/DJ Queue**, **Whiteboard**, and **Automatic Resume** — powered by a **~25 MB RAM Native Desktop GUI** and resilient **Cloudflare Tunnel + Direct WebRTC P2P Failover**.

---

## One-Line Install (No Node.js or Python Required!)

Paste one command for your operating system:

- **Linux (Ubuntu / Debian / Mint / Pop!_OS / Fedora / Arch / openSUSE) & macOS:**
  ```bash
  curl -fsSL https://github.com/wanjohimoses26/kinosync/releases/latest/download/install.sh | bash
  ```

- **Windows (PowerShell):**
  ```powershell
  irm https://github.com/wanjohimoses26/kinosync/releases/latest/download/install.ps1 | iex
  ```

> Your **partner does not need to install anything** — they can simply open your invite link in any browser, or bookmark the GitHub Pages Magic Join Portal (`docs/index.html`) and enter your shared **Party Name + Passphrase**.

---

## Key Highlights

- **Twin-Play (Dual-Local Movie Sync):** Both computers play their own local `.mp4`/`.mkv`/`.webm` file at full native 4K bitrate while play, pause, seek, and subtitles stay locked within `<40ms`. Includes `<5ms` `192 KB` SHA-256 cut/edition mismatch detection, host-side `ffmpeg` MKV AC3/DTS audio remux fix, and one-click room `.srt`/`.vtt` subtitle sharing with `±0.1s` delay tuning (`G`/`H`).
- **Zero-Buffer Streaming & Pre-Watch Movie Transfer:** Partner doesn't have the movie yet? Stream with adaptive quality profiles (`Original Copy`, `High 1080p 8Mbps`, `Smooth 720p 3.5Mbps`), download a resumable full copy directly from the host, or send multi-GB movie files (up to 30 GB) between parties before watching with automatic disconnect resume!
- **Encrypted Magic Party Code (Never Copy Tunnel Links Again):** Share a **Party Name + Passphrase** once. KinoSync encrypts your live Cloudflare URL locally with **AES-256-GCM (PBKDF2 150k)** and publishes across **EMQX + HiveMQ + Mosquitto (MQTT-WSS Retained) + ntfy.sh** in parallel (with rate-limit cooldown protection, custom/self-hosted relay support, and manual link fallback).
- **Resilient Cloudflare Tunnel + WebRTC P2P Survival:** Waits for Cloudflare edge registration + `1.1.1.1` DNS propagation before showing links/QR codes (no `NXDOMAIN` errors). If the tunnel hiccups mid-movie, direct WebRTC P2P DataChannels keep sync, voice, and chat running uninterrupted and silently deliver the fresh tunnel URL!
- **Complete Non-Game Kosmi Room Suite:**
  - Multi-room Public/Private Lobby, Knock-to-Join waiting room, live Room PINs, and Host/Moderator controls (`kick`, `ban`, `mute`, `unseat`, `lock controls`).
  - **"Take a Seat"** virtual seating dock with **WebAudio Spatial Couch Stereo**, **Smart Movie Auto-Ducking**, Dark-Room Low-Light camera boost, and Draggable Fullscreen PiP webcam strip.
  - **6 Virtual Environments** (*35mm Grand Cinema*, *Virtual Living Room*, *Retro Drive-In*, *Cozy Coffee Shop*, *Midnight Pub*, *Pure Void*) + automatic **House Lights** dimming.
  - **11 Built-In Room Apps:** Twin-Play, On-Demand Shared Virtual Browser (Chromium CDP + Privacy Login Shield), Host Direct Stream, YouTube & DJ Queue, IPTV/HLS `.m3u` Tuner, Uncapped 4K60 Screen Share, Music Jukebox, Soundboard + Ambient Soundscapes, Collaborative Whiteboard + Pause-Frame Cinema Telestrator, Room File/Link Drop + Photo/PDF Presenter, and Coworking Pomodoro/Watchlist/Polls.
- **Never Lose Your Place:** Saves checkpoints every 3s to SQLite (`~/.kinosync/vault.sqlite`). If a partner's internet drops, playback **auto-pauses and rewinds 2 seconds** so nobody misses a scene.

---

## Terminal Shortcuts & Commands

| Command | Action |
| :--- | :--- |
| `kinosync` (or `watchparty`) | Opens the Native Desktop Control Center GUI (auto-falls back to interactive CLI over SSH) |
| `kinosync --cli` | Launch in pure terminal dashboard mode with Unicode QR code |
| `kinosync --offline` | Same Wi-Fi / LAN mode only (no Cloudflare tunnel) |
| `kinosync link` | Print and copy the active Watch Party invite link |
| `kinosync status` | Show active room URLs, viewer count, and memory usage |
| `kinosync stop` | Gracefully stop a running instance |
| `kinosync update` | Download, SHA-256 verify, self-test, and atomically apply latest GitHub Release |
| `kinosync rollback` | Restore the previous working binary from `~/.kinosync/backups` |
| `kinosync --install` / `--uninstall` | Install or remove CLI aliases and OS app launcher cleanly |

---

## Building From Source

Requires **Rust (stable)** and **Node.js 22+**:

```bash
npm --prefix web install
npm --prefix web run build
cargo build --release
./target/release/kinosync --install
```

## Maintainer Releases

Write your changes under `## [Unreleased]` in `CHANGELOG.md`, then run:

```bash
./release.sh 1.0.1
```

GitHub Actions automatically runs all tests, compiles Linux/macOS/Windows binaries with `.sha256` checksums, and publishes the release. Enable GitHub Pages from `/docs` to host your zero-install Magic Join Portal!

## License

MIT — see [LICENSE](LICENSE).

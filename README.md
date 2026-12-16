# KinoSync

**Virtual Screening Room, Kosmi-Style Hangout Lounge & Zero-Loss Dual-Local Movie Sync**

Watch movies already downloaded on both your computer and your friend's computer in **100% original 4K quality with zero video upload**, or hang out in virtual rooms with **YouTube/Twitch/Vimeo Sync**, **Shared Virtual Browser**, **Voice/Video Seats with Spatial Audio**, **Uncapped 4K60 Screen Share**, **IPTV**, **Whiteboard**, **Pre-Watch Movie Transfer**, and **Automatic Resume** — all inside a single **~13 MB standalone binary** (~12–20 MB RAM).

---

## Quick Install

### Desktop / Laptop (Personal Use)

- **Linux (Ubuntu, Debian, Mint, Pop!\_OS, Fedora, Arch, openSUSE) & macOS:**
  ```bash
  curl -fsSL https://raw.githubusercontent.com/wanjohimoses26/kinosync/main/installers/install.sh | bash
  ```
- **Windows (PowerShell):**
  ```powershell
  irm https://raw.githubusercontent.com/wanjohimoses26/kinosync/main/installers/install.ps1 | iex
  ```

Then just type `kinosync` (or `watchparty`), or click **KinoSync** in your app menu — it opens **one clean app window** with your free Internet link and Same Wi-Fi ready automatically.

> **Guests don't need to install anything** — they just open your invite link in any desktop or mobile browser, or enter your **Party Name + Passphrase**.

---

### Remote Server / VPS (24/7 Headless Hosting)

Run KinoSync 24/7 on any Linux VPS (Ubuntu, Debian, Arch, Fedora — no GUI needed, ~13 MB RAM):

#### Option 1 — Zero-Config 24/7 Server (Free Automatic HTTPS Link, No Domain Needed)
```bash
curl -fsSL https://raw.githubusercontent.com/wanjohimoses26/kinosync/main/installers/install-server.sh | bash
```

#### Option 2 — With Your Own Domain (Behind Caddy or Nginx — Fastest & Permanent)
```bash
curl -fsSL https://raw.githubusercontent.com/wanjohimoses26/kinosync/main/installers/install-server.sh | bash -s -- \
  --public-url https://watch.yourdomain.com \
  --no-tunnel
```
Then generate your copy-paste HTTPS reverse-proxy config in 1 command:
```bash
kinosync proxy-config caddy watch.yourdomain.com
# or:
kinosync proxy-config nginx watch.yourdomain.com
```

#### Option 3 — Permanent Cloudflare Named Tunnel (Zero Open Firewall Ports)
```bash
curl -fsSL https://raw.githubusercontent.com/wanjohimoses26/kinosync/main/installers/install-server.sh | bash -s -- \
  --token YOUR_CLOUDFLARE_TUNNEL_TOKEN
```

#### Option 4 — Auto-Publish an Easy Party Code on Boot
Add `--party` and `--pass` to any server install so friends join without ever pasting links:
```bash
curl -fsSL https://raw.githubusercontent.com/wanjohimoses26/kinosync/main/installers/install-server.sh | bash -s -- \
  --party our-cinema \
  --pass secret-passphrase \
  --pin 1234
```

#### Option 5 — Docker / Docker Compose
```bash
git clone https://github.com/wanjohimoses26/kinosync.git && cd kinosync
docker compose up -d
```

---

## Everyday & Server Management Commands

### Personal / Desktop Commands
| Command | Action |
| :--- | :--- |
| `kinosync` (or `watchparty`) | Opens the single KinoSync Main App window with Internet + Same Wi-Fi ready |
| `kinosync update` | Download, SHA-256 verify, self-test, and atomically update to the latest release |
| `kinosync link` | Print and copy your active invite link |
| `kinosync status` | Show live URLs, connected viewers, and RAM usage |
| `kinosync stop` | Gracefully stop a running instance |
| `kinosync rollback` | Restore the previous working binary from `~/.kinosync/backups` |
| `kinosync --offline` | Same Wi-Fi / LAN only (skip public Internet tunnel) |
| `kinosync --control-center` | Optional legacy desktop Control Center window |

### Remote Server / VPS Commands
| Command | Action |
| :--- | :--- |
| `kinosync serve [flags]` | Run headless foreground server (`--port`, `--public-url`, `--no-tunnel`, `--token`, `--party`, `--pass`, `--pin`) |
| `kinosync service install [flags]` | Install, enable on boot, and start 24/7 `systemd` service (auto-detects root vs. user systemd) |
| `kinosync service status` | Check 24/7 server health & uptime |
| `kinosync service logs -f` | Stream live server logs (`journalctl`) |
| `kinosync service restart` | Restart the background server |
| `kinosync service stop` / `start` | Stop or start the background server |
| `kinosync service uninstall` | Disable and remove the `systemd` unit cleanly |
| `kinosync proxy-config caddy <domain>` | Print a ready-to-use Caddy HTTPS reverse-proxy snippet (also supports `nginx`) |
| `kinosync update && kinosync service restart` | Update your VPS to the latest GitHub Release in one line |

---

## Key Highlights

- **Twin-Play (Dual-Local Movie Sync) + `~/KinoSync Movies` Folder:** Both people play their own downloaded `.mp4`/`.mkv`/`.webm` file at full native 4K quality with zero video upload while play, pause, seek, and subtitles stay locked within `<40ms`. Auto-scans `~/KinoSync Movies`, detects edition/cut mismatches via instant 192 KB SHA-256 hashing, auto-remuxes incompatible MKV audio via `ffmpeg`, and offers 1-click fallback to stream from the member with the fastest connection if you don't have the file yet.
- **Zero-Buffer Streaming & Pre-Watch Movie Transfer:** Stream with adaptive quality profiles (`Original`, `1080p`, `720p`) or transfer multi-GB movie files (up to 30 GB) with automatic disconnect resume before watching.
- **Encrypted Easy Party Code (Skip Pasting Links):** Share one **Party Name + Passphrase**. KinoSync encrypts your live link locally with **AES-256-GCM (PBKDF2 150k)** and publishes across **EMQX + HiveMQ + Mosquitto + ntfy.sh** in parallel, updating automatically if your tunnel rotates.
- **Resilient Triple-Fallback HTTPS Tunnel + WebRTC P2P:** Uses Cloudflare Quick Tunnels as primary with instant automatic failover to `serveo.net` (and `localhost.run` as last resort) plus `gzip` static asset compression so remote guests load fast (~2–4s) with zero hangs. Direct WebRTC DataChannels keep sync, voice, and chat alive even during tunnel reconnects.
- **Full Non-Game Kosmi Room Suite:** Multi-room Lobby, Knock-to-Join, Room PINs, Moderation, Virtual Seats with WebAudio Spatial Stereo & Movie Auto-Ducking, 6 Virtual Environments, YouTube/Twitch/Vimeo/Dailymotion/SoundCloud + DJ Queue, On-Demand Shared Virtual Browser (Chromium CDP + Privacy Shield), IPTV/HLS `.m3u` Tuner, Uncapped 4K60 Screen Share, Whiteboard + Pause-Frame Telestrator, Room File/Link Drop, Pomodoro/Polls/Watchlist, and Mobile Portrait responsive layout.
- **Never Lose Your Place:** Auto-saves checkpoints every 3s to SQLite (`~/.kinosync/vault.sqlite`) and auto-pauses + rewinds 2s if a partner disconnects.

---

## Building From Source

Requires **Rust (stable)** and **Node.js 22+**:

```bash
npm --prefix web install
npm --prefix web run build
cargo build --release
./target/release/kinosync --install
```

## License

MIT — see [LICENSE](LICENSE).

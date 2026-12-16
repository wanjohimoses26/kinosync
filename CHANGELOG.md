# Changelog

All notable changes to KinoSync are documented here. Notes for the next release go under `## [Unreleased]`; `./release.sh` moves them under the new version.
A line `min_version: X.Y.Z` or `critical: true` inside a release's notes makes the app show a stronger update prompt (those lines are hidden from users).

## [Unreleased]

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

use crate::config::{bin_dir, ShareMode};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{broadcast, watch, Mutex};
use tokio::time::{sleep, Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TunnelStatus {
    Stopped,
    DownloadingBinary { progress_pct: u8, detail: String },
    Starting,
    VerifyingDns { url: String },
    Ready { url: String, restarts: u32 },
    Reconnecting { attempt: u32, reason: String },
    OfflineOnly,
    Error { message: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TunnelEvent {
    pub status: TunnelStatus,
    pub url: Option<String>,
    pub timestamp: i64,
}

pub struct TunnelSupervisor {
    port: u16,
    status_tx: watch::Sender<TunnelStatus>,
    status_rx: watch::Receiver<TunnelStatus>,
    events_tx: broadcast::Sender<TunnelEvent>,
    control_tx: broadcast::Sender<TunnelCommand>,
    child_pid: Arc<Mutex<Option<u32>>>,
    running: Arc<Mutex<bool>>,
}

#[derive(Debug, Clone)]
enum TunnelCommand {
    Rotate,
    Stop,
}

impl TunnelSupervisor {
    pub fn new(port: u16) -> Arc<Self> {
        let (status_tx, status_rx) = watch::channel(TunnelStatus::Stopped);
        let (events_tx, _) = broadcast::channel(64);
        let (control_tx, _) = broadcast::channel(16);
        Arc::new(Self {
            port,
            status_tx,
            status_rx,
            events_tx,
            control_tx,
            child_pid: Arc::new(Mutex::new(None)),
            running: Arc::new(Mutex::new(false)),
        })
    }

    pub fn current_status(&self) -> TunnelStatus {
        self.status_rx.borrow().clone()
    }

    pub fn current_url(&self) -> Option<String> {
        match self.current_status() {
            TunnelStatus::Ready { url, .. } => Some(url),
            TunnelStatus::VerifyingDns { url } => Some(url),
            _ => None,
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<TunnelEvent> {
        self.events_tx.subscribe()
    }

    fn emit(&self, status: TunnelStatus) {
        let url = match &status {
            TunnelStatus::Ready { url, .. } | TunnelStatus::VerifyingDns { url } => Some(url.clone()),
            _ => None,
        };
        let _ = self.status_tx.send(status.clone());
        let _ = self.events_tx.send(TunnelEvent {
            status,
            url,
            timestamp: chrono::Utc::now().timestamp(),
        });
    }

    pub async fn start(
        self: &Arc<Self>,
        mode: ShareMode,
        named_token: String,
        named_url: String,
    ) {
        self.stop().await;
        if mode == ShareMode::Offline {
            self.emit(TunnelStatus::OfflineOnly);
            return;
        }

        {
            let mut r = self.running.lock().await;
            *r = true;
        }

        let sup = Arc::clone(self);
        tokio::spawn(async move {
            sup.supervise_loop(named_token, named_url).await;
        });
    }

    pub async fn rotate(&self) {
        let _ = self.control_tx.send(TunnelCommand::Rotate);
    }

    pub async fn stop(&self) {
        {
            let mut r = self.running.lock().await;
            *r = false;
        }
        let _ = self.control_tx.send(TunnelCommand::Stop);
        self.kill_active_child().await;
        self.emit(TunnelStatus::Stopped);
    }

    async fn kill_active_child(&self) {
        let pid_opt = self.child_pid.lock().await.take();
        if let Some(pid) = pid_opt {
            kill_pid(pid);
        }
    }

    async fn supervise_loop(self: Arc<Self>, named_token: String, named_url: String) {
        let binary = match self.ensure_cloudflared().await {
            Ok(p) => p,
            Err(e) => {
                self.emit(TunnelStatus::Error { message: e });
                return;
            }
        };

        let mut restarts: u32 = 0;
        let mut backoff_sec: u64 = 2;
        let mut cmd_rx = self.control_tx.subscribe();

        while *self.running.lock().await {
            self.emit(if restarts == 0 {
                TunnelStatus::Starting
            } else {
                TunnelStatus::Reconnecting {
                    attempt: restarts,
                    reason: "Establishing fresh Cloudflare edge tunnel".to_string(),
                }
            });

            let run_result = self
                .spawn_and_monitor(&binary, &named_token, &named_url, restarts, &mut cmd_rx)
                .await;

            self.kill_active_child().await;

            if !*self.running.lock().await {
                break;
            }

            match run_result {
                MonitorOutcome::ManualStop => break,
                MonitorOutcome::ManualRotate => {
                    restarts += 1;
                    backoff_sec = 1;
                    continue;
                }
                MonitorOutcome::Disconnected(reason) => {
                    restarts += 1;
                    if restarts > 20 {
                        self.emit(TunnelStatus::Error {
                            message: format!(
                                "Tunnel repeatedly disconnected ({reason}). Click Rotate Tunnel or switch to Same Wi-Fi mode."
                            ),
                        });
                        break;
                    }
                    self.emit(TunnelStatus::Reconnecting {
                        attempt: restarts,
                        reason,
                    });
                    tokio::select! {
                        _ = sleep(Duration::from_secs(backoff_sec)) => {}
                        Ok(TunnelCommand::Stop) = cmd_rx.recv() => break,
                    }
                    backoff_sec = (backoff_sec * 2).min(20);
                }
            }
        }
    }

    async fn spawn_and_monitor(
        &self,
        binary: &PathBuf,
        named_token: &str,
        named_url: &str,
        restarts: u32,
        cmd_rx: &mut broadcast::Receiver<TunnelCommand>,
    ) -> MonitorOutcome {
        let mut cmd = Command::new(binary);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        if !named_token.trim().is_empty() {
            cmd.args(["tunnel", "--no-autoupdate", "run", "--token", named_token.trim()]);
        } else {
            let target = format!("http://127.0.0.1:{}", self.port);
            cmd.args([
                "tunnel",
                "--no-autoupdate",
                "--protocol",
                "http2",
                "--url",
                &target,
            ]);
        }

        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child: Child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return MonitorOutcome::Disconnected(format!("Failed to launch cloudflared: {e}")),
        };

        if let Some(pid) = child.id() {
            *self.child_pid.lock().await = Some(pid);
        }

        let (line_tx, mut line_rx) = tokio::sync::mpsc::channel::<String>(128);
        if let Some(stderr) = child.stderr.take() {
            let tx = line_tx.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let _ = tx.send(line).await;
                }
            });
        }
        if let Some(stdout) = child.stdout.take() {
            let tx = line_tx.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let _ = tx.send(line).await;
                }
            });
        }
        drop(line_tx);

        let mut discovered_url: Option<String> = if !named_token.trim().is_empty() && !named_url.trim().is_empty() {
            Some(named_url.trim().trim_end_matches('/').to_string())
        } else {
            None
        };
        let mut edge_registered = false;
        let mut marked_ready = false;
        let mut consecutive_probe_fails: u32 = 0;
        let started_at = Instant::now();
        let mut health_tick = tokio::time::interval(Duration::from_secs(45));
        health_tick.tick().await;

        loop {
            tokio::select! {
                ctrl = cmd_rx.recv() => {
                    match ctrl {
                        Ok(TunnelCommand::Stop) => {
                            let _ = child.kill().await;
                            return MonitorOutcome::ManualStop;
                        }
                        Ok(TunnelCommand::Rotate) => {
                            let _ = child.kill().await;
                            return MonitorOutcome::ManualRotate;
                        }
                        _ => {}
                    }
                }
                maybe_line = line_rx.recv() => {
                    match maybe_line {
                        Some(line) => {
                            if discovered_url.is_none() {
                                if let Some(url) = extract_trycloudflare_url(&line) {
                                    discovered_url = Some(url.clone());
                                    self.emit(TunnelStatus::VerifyingDns { url });
                                }
                            }
                            if line.contains("Registered tunnel connection") || line.contains("Connection registered") {
                                edge_registered = true;
                            }
                            if !marked_ready && edge_registered {
                                if let Some(ref url) = discovered_url {
                                    self.emit(TunnelStatus::VerifyingDns { url: url.clone() });
                                    if verify_dns_propagated(url).await {
                                        marked_ready = true;
                                        self.emit(TunnelStatus::Ready { url: url.clone(), restarts });
                                    } else {
                                        marked_ready = true;
                                        self.emit(TunnelStatus::Ready { url: url.clone(), restarts });
                                    }
                                }
                            }
                        }
                        None => {
                            let status = child.wait().await;
                            return MonitorOutcome::Disconnected(format!("cloudflared exited ({status:?})"));
                        }
                    }
                }
                _ = health_tick.tick() => {
                    if !marked_ready && started_at.elapsed() > Duration::from_secs(35) {
                        if let Some(ref url) = discovered_url {
                            marked_ready = true;
                            self.emit(TunnelStatus::Ready { url: url.clone(), restarts });
                        } else {
                            let _ = child.kill().await;
                            return MonitorOutcome::Disconnected("Timed out waiting for Cloudflare tunnel URL".to_string());
                        }
                    } else if marked_ready {
                        // Gentle reachability check: NEVER kill a working tunnel on a single brief ISP/hairpin hiccup!
                        // Require 4 consecutive failed probes (~3 minutes down) before rotating automatically.
                        if let Some(ref url) = discovered_url {
                            if probe_tunnel_health(url).await {
                                consecutive_probe_fails = 0;
                            } else {
                                consecutive_probe_fails += 1;
                                if consecutive_probe_fails >= 4 {
                                    let _ = child.kill().await;
                                    return MonitorOutcome::Disconnected("Internet link became unreachable; creating a fresh link".to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    async fn ensure_cloudflared(&self) -> Result<PathBuf, String> {
        if let Some(existing) = find_cloudflared_binary() {
            return Ok(existing);
        }

        let (url, filename) = cloudflared_download_spec()?;
        self.emit(TunnelStatus::DownloadingBinary {
            progress_pct: 5,
            detail: "Downloading official Cloudflare Tunnel helper…".to_string(),
        });

        let client = reqwest::Client::builder()
            .user_agent("KinoSync/1.0")
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|e| e.to_string())?;

        let resp = client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("Could not download cloudflared: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("cloudflared download failed (HTTP {})", resp.status()));
        }

        let total = resp.content_length().unwrap_or(0);
        let dest = bin_dir().join(filename);
        let tmp = dest.with_extension("download");

        use futures_util::StreamExt;
        use tokio::io::AsyncWriteExt;

        let mut file = tokio::fs::File::create(&tmp)
            .await
            .map_err(|e| format!("Cannot create {}: {e}", tmp.display()))?;
        let mut downloaded: u64 = 0;
        let mut stream = resp.bytes_stream();
        let mut last_pct: u8 = 5;

        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|e| format!("Download interrupted: {e}"))?;
            file.write_all(&bytes)
                .await
                .map_err(|e| format!("Write failed: {e}"))?;
            downloaded += bytes.len() as u64;
            if total > 0 {
                let pct = ((downloaded * 95) / total).clamp(5, 98) as u8;
                if pct >= last_pct + 5 {
                    last_pct = pct;
                    self.emit(TunnelStatus::DownloadingBinary {
                        progress_pct: pct,
                        detail: format!("Downloading cloudflared ({pct}%)…"),
                    });
                }
            }
        }
        file.flush().await.map_err(|e| e.to_string())?;
        drop(file);

        // macOS official release ships as .tgz; handle extraction if needed
        let final_bin = if filename.ends_with(".tgz") {
            let extract_dir = bin_dir();
            let status = Command::new("tar")
                .args(["-xzf", tmp.to_str().unwrap_or_default(), "-C", extract_dir.to_str().unwrap_or_default()])
                .status()
                .await
                .map_err(|e| format!("Failed extracting cloudflared archive: {e}"))?;
            let _ = tokio::fs::remove_file(&tmp).await;
            if !status.success() {
                return Err("Failed to unpack cloudflared .tgz archive".to_string());
            }
            extract_dir.join("cloudflared")
        } else {
            tokio::fs::rename(&tmp, &dest)
                .await
                .map_err(|e| format!("Cannot finalize cloudflared binary: {e}"))?;
            dest
        };

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&final_bin, std::fs::Permissions::from_mode(0o755));
        }

        self.emit(TunnelStatus::DownloadingBinary {
            progress_pct: 100,
            detail: "Cloudflare Tunnel ready".to_string(),
        });
        Ok(final_bin)
    }
}

enum MonitorOutcome {
    ManualStop,
    ManualRotate,
    Disconnected(String),
}

pub fn find_cloudflared_binary() -> Option<PathBuf> {
    let exe_name = if cfg!(target_os = "windows") {
        "cloudflared.exe"
    } else {
        "cloudflared"
    };

    let local = bin_dir().join(exe_name);
    if local.is_file() {
        return Some(local);
    }

    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join(exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    if let Some(home) = dirs::home_dir() {
        for extra in [
            home.join(".local/bin").join(exe_name),
            home.join(".friendly_folder_share").join(exe_name),
            PathBuf::from("/usr/local/bin").join(exe_name),
            PathBuf::from("/opt/homebrew/bin").join(exe_name),
        ] {
            if extra.is_file() {
                return Some(extra);
            }
        }
    }

    None
}

fn cloudflared_download_spec() -> Result<(&'static str, &'static str), String> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => Ok((
            "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64",
            "cloudflared",
        )),
        ("linux", "aarch64") => Ok((
            "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64",
            "cloudflared",
        )),
        ("macos", "aarch64") => Ok((
            "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-arm64.tgz",
            "cloudflared-darwin-arm64.tgz",
        )),
        ("macos", "x86_64") => Ok((
            "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz",
            "cloudflared-darwin-amd64.tgz",
        )),
        ("windows", "x86_64") => Ok((
            "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe",
            "cloudflared.exe",
        )),
        ("windows", "aarch64") => Ok((
            "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe",
            "cloudflared.exe",
        )),
        (os, arch) => Err(format!("Unsupported platform for auto cloudflared download: {os}/{arch}")),
    }
}

pub fn extract_trycloudflare_url(line: &str) -> Option<String> {
    let idx = line.find("https://")?;
    let rest = &line[idx..];
    let end = rest
        .find(|c: char| c.is_whitespace() || c == '|' || c == '"' || c == '\'' || c == ')')
        .unwrap_or(rest.len());
    let candidate = rest[..end].trim_end_matches('/');
    if candidate.contains(".trycloudflare.com") {
        Some(candidate.to_string())
    } else {
        None
    }
}

async fn verify_dns_propagated(url: &str) -> bool {
    let host = url
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap_or("");
    if host.is_empty() {
        return false;
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
    {
        Ok(c) => c,
        Err(_) => return false,
    };

    // Query Cloudflare 1.1.1.1 DoH directly to bypass stale local ISP/OS negative DNS caches
    let doh_url = format!("https://1.1.1.1/dns-query?name={host}&type=AAAA");
    let doh_url_a = format!("https://1.1.1.1/dns-query?name={host}&type=A");

    for attempt in 0..10 {
        for q in [&doh_url_a, &doh_url] {
            if let Ok(res) = client
                .get(q.as_str())
                .header("accept", "application/dns-json")
                .send()
                .await
            {
                if let Ok(json) = res.json::<serde_json::Value>().await {
                    let status = json.get("Status").and_then(|v| v.as_i64()).unwrap_or(3);
                    let has_ans = json
                        .get("Answer")
                        .and_then(|v| v.as_array())
                        .map(|a| !a.is_empty())
                        .unwrap_or(false);
                    if status == 0 && has_ans {
                        return true;
                    }
                }
            }
        }
        sleep(Duration::from_millis(600 + attempt * 200)).await;
    }
    false
}

async fn probe_tunnel_health(url: &str) -> bool {
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .build()
    {
        Ok(c) => c,
        Err(_) => return true,
    };
    let health_url = format!("{}/api/health", url.trim_end_matches('/'));
    for _ in 0..2 {
        if let Ok(resp) = client.get(&health_url).send().await {
            if resp.status().is_success() {
                return true;
            }
        }
        sleep(Duration::from_secs(2)).await;
    }
    false
}

fn kill_pid(pid: u32) {
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/F"])
            .status();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_trycloudflare_url_from_log_line() {
        let line = "2026-12-15T22:00:00Z INF |  https://warm-amber-cinema-42.trycloudflare.com  |";
        assert_eq!(
            extract_trycloudflare_url(line).as_deref(),
            Some("https://warm-amber-cinema-42.trycloudflare.com")
        );
        assert_eq!(extract_trycloudflare_url("no url here"), None);
    }
}

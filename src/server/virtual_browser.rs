#![allow(dead_code)]
use crate::config::data_dir;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tokio::process::{Child, Command};
use tokio::sync::{broadcast, mpsc, Mutex};
use tokio::time::{sleep, Duration};
use tokio_tungstenite::tungstenite::Message;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VBrowserFrame {
    pub data_b64: String,
    pub url: String,
    pub title: String,
    pub privacy_shield: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum VBrowserInput {
    Navigate { url: String },
    Back,
    Forward,
    Reload,
    Mouse {
        event_type: String,
        x: f64,
        y: f64,
        button: String,
        click_count: i64,
        delta_x: f64,
        delta_y: f64,
    },
    Key {
        event_type: String,
        key: String,
        text: String,
        code: String,
    },
    SetPrivacyShield { enabled: bool },
}

pub struct VirtualBrowserSession {
    cmd_tx: mpsc::Sender<VBrowserInput>,
    frame_tx: broadcast::Sender<VBrowserFrame>,
    child_pid: Arc<Mutex<Option<u32>>>,
    active: Arc<Mutex<bool>>,
    current_url: Arc<Mutex<String>>,
    privacy_shield: Arc<Mutex<bool>>,
}

impl VirtualBrowserSession {
    fn portable_browser_dir() -> PathBuf {
        data_dir().join("bin").join("browser")
    }

    fn find_portable_binary() -> Option<PathBuf> {
        let base = Self::portable_browser_dir();
        let target_names: &[&str] = if cfg!(target_os = "windows") {
            &["chrome-headless-shell.exe", "chrome.exe"]
        } else {
            &["chrome-headless-shell", "chrome"]
        };
        for name in target_names {
            let direct = base.join(name);
            if direct.is_file() {
                return Some(direct);
            }
        }
        if let Ok(entries) = std::fs::read_dir(&base) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    for name in target_names {
                        let nested = p.join(name);
                        if nested.is_file() {
                            return Some(nested);
                        }
                    }
                }
            }
        }
        None
    }

    pub fn find_browser_binary() -> Option<PathBuf> {
        if let Some(portable) = Self::find_portable_binary() {
            return Some(portable);
        }
        Self::find_gui_browser_binary()
    }

    /// Finds a full graphical desktop browser (never headless-shell) for opening the app window.
    pub fn find_gui_browser_binary() -> Option<PathBuf> {

        let candidates: &[&str] = if cfg!(target_os = "windows") {
            &[
                r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
            ]
        } else if cfg!(target_os = "macos") {
            &[
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
                "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
                "/Applications/Chromium.app/Contents/MacOS/Chromium",
                "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi",
            ]
        } else {
            &[
                "chromium",
                "chromium-browser",
                "google-chrome",
                "google-chrome-stable",
                "brave-browser",
                "microsoft-edge",
                "vivaldi",
                "opera",
            ]
        };

        for c in candidates {
            let p = PathBuf::from(c);
            if p.is_file() {
                return Some(p);
            }
            if let Some(paths) = std::env::var_os("PATH") {
                for dir in std::env::split_paths(&paths) {
                    let full = dir.join(c);
                    if full.is_file() {
                        return Some(full);
                    }
                }
            }
        }
        None
    }

    pub async fn ensure_browser_binary() -> Result<PathBuf, String> {
        if let Some(existing) = Self::find_browser_binary() {
            return Ok(existing);
        }

        static DOWNLOAD_LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> =
            std::sync::OnceLock::new();
        let _guard = DOWNLOAD_LOCK
            .get_or_init(|| tokio::sync::Mutex::new(()))
            .lock()
            .await;

        if let Some(existing) = Self::find_browser_binary() {
            return Ok(existing);
        }

        let platform = if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            "linux64"
        } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            "mac-arm64"
        } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
            "mac-x64"
        } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
            "win64"
        } else {
            return Err(
                "Automatic browser setup is unavailable for this CPU architecture. Please use YouTube or Paste Link instead."
                    .to_string(),
            );
        };

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(180))
            .build()
            .map_err(|e| format!("Network setup failed: {e}"))?;

        let manifest: Value = client
            .get("https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json")
            .send()
            .await
            .map_err(|_| "Could not reach download server to set up Shared Browser. Check your internet connection.".to_string())?
            .json()
            .await
            .map_err(|_| "Could not read browser setup manifest.".to_string())?;

        let dl_url = manifest
            .pointer("/channels/Stable/downloads/chrome-headless-shell")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter().find(|entry| {
                    entry.get("platform").and_then(|p| p.as_str()) == Some(platform)
                })
            })
            .and_then(|entry| entry.get("url").and_then(|u| u.as_str()))
            .ok_or_else(|| "Could not find a portable browser download for this system.".to_string())?
            .to_string();

        let dir = Self::portable_browser_dir();
        let _ = std::fs::create_dir_all(&dir);
        let zip_path = dir.join("portable-browser.zip");

        let resp = client
            .get(&dl_url)
            .send()
            .await
            .map_err(|_| "Shared Browser download failed. Please check your internet and try again.".to_string())?;
        if !resp.status().is_success() {
            return Err("Shared Browser download server returned an error. Please try again.".to_string());
        }

        let mut file = tokio::fs::File::create(&zip_path)
            .await
            .map_err(|e| format!("Could not save Shared Browser runtime: {e}"))?;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let data = chunk.map_err(|_| "Shared Browser download was interrupted. Please try again.".to_string())?;
            tokio::io::AsyncWriteExt::write_all(&mut file, &data)
                .await
                .map_err(|e| format!("Disk write error during browser setup: {e}"))?;
        }
        drop(file);

        let dir_str = dir.to_string_lossy().to_string();
        let zip_str = zip_path.to_string_lossy().to_string();

        #[cfg(target_os = "windows")]
        let extract_ok = Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                &format!(
                    "Expand-Archive -Path '{}' -DestinationPath '{}' -Force",
                    zip_str, dir_str
                ),
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await
            .map(|s| s.success())
            .unwrap_or(false);

        #[cfg(not(target_os = "windows"))]
        let extract_ok = {
            let unzip_ok = Command::new("unzip")
                .args(["-oq", &zip_str, "-d", &dir_str])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await
                .map(|s| s.success())
                .unwrap_or(false);
            if unzip_ok {
                true
            } else {
                Command::new("python3")
                    .args(["-m", "zipfile", "-e", &zip_str, &dir_str])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .await
                    .map(|s| s.success())
                    .unwrap_or(false)
            }
        };

        let _ = std::fs::remove_file(&zip_path);
        if !extract_ok {
            return Err("Could not unpack the built-in Shared Browser. Please try again.".to_string());
        }

        let bin = Self::find_portable_binary()
            .ok_or_else(|| "Built-in Shared Browser setup finished, but executable was missing.".to_string())?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(&bin) {
                let mut perms = meta.permissions();
                perms.set_mode(0o755);
                let _ = std::fs::set_permissions(&bin, perms);
            }
        }

        Ok(bin)
    }

    pub async fn start(initial_url: String) -> Result<Arc<Self>, String> {
        let browser_bin = Self::ensure_browser_binary().await?;

        // Find an ephemeral port for local internal control
        let listener = std::net::TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("Could not reserve a local port for Shared Browser: {e}"))?;
        let cdp_port = listener.local_addr().map_err(|e| e.to_string())?.port();
        drop(listener);

        let profile_dir = data_dir().join("vbrowser-profile");
        let _ = std::fs::create_dir_all(&profile_dir);

        let safe_url = sanitize_nav_url(&initial_url);
        let is_headless_shell = browser_bin
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.contains("headless-shell"))
            .unwrap_or(false);

        let mut cmd = Command::new(&browser_bin);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        if !is_headless_shell {
            cmd.arg("--headless=new");
        }
        cmd.args([
            "--disable-extensions",
            "--disable-component-extensions-with-background-pages",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-gpu-sandbox",
            "--disable-background-timer-throttling",
            "--autoplay-policy=no-user-gesture-required",
            "--window-size=1280,720",
            &format!("--remote-debugging-port={cdp_port}"),
            &format!("--user-data-dir={}", profile_dir.display()),
            &safe_url,
        ]);

        let child: Child = cmd
            .spawn()
            .map_err(|e| format!("Could not start Shared Browser: {e}"))?;
        let pid = child.id();

        let (cmd_tx, cmd_rx) = mpsc::channel::<VBrowserInput>(64);
        let (frame_tx, _) = broadcast::channel::<VBrowserFrame>(12);

        let session = Arc::new(Self {
            cmd_tx,
            frame_tx,
            child_pid: Arc::new(Mutex::new(pid)),
            active: Arc::new(Mutex::new(true)),
            current_url: Arc::new(Mutex::new(safe_url.clone())),
            privacy_shield: Arc::new(Mutex::new(false)),
        });

        let sess_clone = Arc::clone(&session);
        tokio::spawn(async move {
            let _child_guard = child;
            if let Err(e) = sess_clone.clone().cdp_loop(cdp_port, cmd_rx).await {
                let _ = sess_clone.frame_tx.send(VBrowserFrame {
                    data_b64: String::new(),
                    url: sess_clone.current_url.lock().await.clone(),
                    title: format!("Virtual Browser stopped: {e}"),
                    privacy_shield: false,
                });
            }
            *sess_clone.active.lock().await = false;
        });

        Ok(session)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<VBrowserFrame> {
        self.frame_tx.subscribe()
    }

    pub async fn send_input(&self, input: VBrowserInput) -> Result<(), String> {
        if let VBrowserInput::SetPrivacyShield { enabled } = &input {
            *self.privacy_shield.lock().await = *enabled;
        }
        self.cmd_tx
            .send(input)
            .await
            .map_err(|_| "Virtual Browser session is closed".to_string())
    }

    #[allow(dead_code)]
    pub async fn current_url(&self) -> String {
        self.current_url.lock().await.clone()
    }

    #[allow(dead_code)]
    pub async fn is_privacy_shield(&self) -> bool {
        *self.privacy_shield.lock().await
    }

    pub async fn stop(&self) {
        *self.active.lock().await = false;
        if let Some(pid) = self.child_pid.lock().await.take() {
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
    }

    async fn cdp_loop(
        self: Arc<Self>,
        cdp_port: u16,
        mut cmd_rx: mpsc::Receiver<VBrowserInput>,
    ) -> Result<(), String> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(3))
            .build()
            .map_err(|e| e.to_string())?;

        // Poll /json/list until Chromium's CDP page target is ready
        let mut ws_url: Option<String> = None;
        for _ in 0..30 {
            if !*self.active.lock().await {
                return Ok(());
            }
            if let Ok(resp) = client
                .get(format!("http://127.0.0.1:{cdp_port}/json/list"))
                .send()
                .await
            {
                if let Ok(list) = resp.json::<Vec<Value>>().await {
                    if let Some(page) = list.iter().find(|item| {
                        item.get("type").and_then(|v| v.as_str()) == Some("page")
                            && item.get("webSocketDebuggerUrl").is_some()
                    }) {
                        ws_url = page
                            .get("webSocketDebuggerUrl")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());
                        break;
                    }
                }
            }
            sleep(Duration::from_millis(200)).await;
        }

        let ws_target = ws_url.ok_or_else(|| "Shared Browser took too long to start — please try again.".to_string())?;
        let (ws_stream, _) = tokio_tungstenite::connect_async(&ws_target)
            .await
            .map_err(|e| format!("Shared Browser connection failed: {e}"))?;
        let (mut write, mut read) = ws_stream.split();

        let mut next_id: u64 = 1;
        let mut send_cdp = |method: &str, params: Value| {
            let id = next_id;
            next_id += 1;
            Message::Text(
                json!({ "id": id, "method": method, "params": params })
                    .to_string()
                    .into(),
            )
        };

        let _ = write.send(send_cdp("Page.enable", json!({}))).await;
        let _ = write
            .send(send_cdp(
                "Emulation.setDeviceMetricsOverride",
                json!({
                    "width": 1280,
                    "height": 720,
                    "deviceScaleFactor": 1,
                    "mobile": false
                }),
            ))
            .await;
        let _ = write
            .send(send_cdp(
                "Page.startScreencast",
                json!({
                    "format": "jpeg",
                    "quality": 68,
                    "maxWidth": 1280,
                    "maxHeight": 720,
                    "everyNthFrame": 1
                }),
            ))
            .await;

        let mut title = String::from("Shared Virtual Browser");

        loop {
            if !*self.active.lock().await {
                break;
            }

            tokio::select! {
                Some(input) = cmd_rx.recv() => {
                    match input {
                        VBrowserInput::Navigate { url } => {
                            let safe = sanitize_nav_url(&url);
                            *self.current_url.lock().await = safe.clone();
                            let _ = write.send(send_cdp("Page.navigate", json!({ "url": safe }))).await;
                        }
                        VBrowserInput::Back => {
                            let _ = write.send(send_cdp("Runtime.evaluate", json!({ "expression": "window.history.back()" }))).await;
                        }
                        VBrowserInput::Forward => {
                            let _ = write.send(send_cdp("Runtime.evaluate", json!({ "expression": "window.history.forward()" }))).await;
                        }
                        VBrowserInput::Reload => {
                            let _ = write.send(send_cdp("Page.reload", json!({}))).await;
                        }
                        VBrowserInput::Mouse { event_type, x, y, button, click_count, delta_x, delta_y } => {
                            let mut params = json!({
                                "type": event_type,
                                "x": x.clamp(0.0, 1280.0),
                                "y": y.clamp(0.0, 720.0),
                                "button": button,
                                "clickCount": click_count
                            });
                            if event_type == "mouseWheel" {
                                params["deltaX"] = json!(delta_x);
                                params["deltaY"] = json!(delta_y);
                            }
                            let _ = write.send(send_cdp("Input.dispatchMouseEvent", params)).await;
                        }
                        VBrowserInput::Key { event_type, key, text, code } => {
                            let _ = write.send(send_cdp("Input.dispatchKeyEvent", json!({
                                "type": event_type,
                                "key": key,
                                "text": text,
                                "code": code
                            }))).await;
                        }
                        VBrowserInput::SetPrivacyShield { .. } => {}
                    }
                }
                msg_opt = read.next() => {
                    let Some(Ok(msg)) = msg_opt else {
                        break;
                    };
                    if let Message::Text(txt) = msg {
                        if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                            let method = val.get("method").and_then(|v| v.as_str()).unwrap_or("");
                            if method == "Page.screencastFrame" {
                                let params = val.get("params");
                                let sid = params.and_then(|p| p.get("sessionId")).and_then(|v| v.as_i64()).unwrap_or(0);
                                let _ = write.send(send_cdp("Page.screencastFrameAck", json!({ "sessionId": sid }))).await;
                                if let Some(data) = params.and_then(|p| p.get("data")).and_then(|v| v.as_str()) {
                                    let url_now = self.current_url.lock().await.clone();
                                    let shield = *self.privacy_shield.lock().await;
                                    let _ = self.frame_tx.send(VBrowserFrame {
                                        data_b64: data.to_string(),
                                        url: url_now,
                                        title: title.clone(),
                                        privacy_shield: shield,
                                    });
                                }
                            } else if method == "Page.frameNavigated" {
                                if let Some(new_url) = val.pointer("/params/frame/url").and_then(|v| v.as_str()) {
                                    if new_url.starts_with("http://") || new_url.starts_with("https://") {
                                        *self.current_url.lock().await = new_url.to_string();
                                        title = new_url.to_string();
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        let _ = write.close().await;
        Ok(())
    }
}

fn sanitize_nav_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "https://www.youtube.com".to_string();
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        trimmed.to_string()
    } else if trimmed.contains('.') && !trimmed.contains(' ') {
        format!("https://{trimmed}")
    } else {
        format!("https://duckduckgo.com/?q={}", urlencoding::encode(trimmed))
    }
}

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use hmac::Hmac;
use pbkdf2::pbkdf2;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

const PBKDF2_ROUNDS: u32 = 150_000;
const MIN_PUBLISH_INTERVAL_SECS: u64 = 15;

pub const DEFAULT_MQTT_RELAYS: &[&str] = &[
    "wss://broker.emqx.io:8084/mqtt",
    "wss://broker.hivemq.com:8884/mqtt",
    "wss://test.mosquitto.org:8081/mqtt",
];
pub const DEFAULT_NTFY_RELAY: &str = "https://ntfy.sh";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RendezvousPayload {
    pub url: String,
    pub lan_url: Option<String>,
    pub room_slug: String,
    pub room_name: String,
    pub has_password: bool,
    pub updated_at: i64,
    pub seq: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RendezvousStatus {
    pub enabled: bool,
    pub party_name: String,
    pub relay_used: String,
    pub active_relays: Vec<String>,
    pub state: String, // "idle" | "published" | "rate_limited" | "error"
    pub message: String,
    pub last_published_url: Option<String>,
    pub last_published_at: Option<i64>,
    pub retry_after_sec: u64,
}

impl Default for RendezvousStatus {
    fn default() -> Self {
        Self {
            enabled: false,
            party_name: String::new(),
            relay_used: "EMQX + HiveMQ + ntfy.sh".to_string(),
            active_relays: Vec::new(),
            state: "idle".to_string(),
            message: "Set a shared Party Name & Passphrase so your partner joins automatically without copying links.".to_string(),
            last_published_url: None,
            last_published_at: None,
            retry_after_sec: 0,
        }
    }
}

/// Deterministic key derivation identical to Browser WebCrypto (`docs/index.html`):
/// - salt = "kinosync-rendezvous-v1:" + lowercase(trim(party_name))
/// - master = PBKDF2-HMAC-SHA256(passphrase, salt, 150_000, 32 bytes)
/// - topic = "ks1-" + hex(SHA256("topic:" || master))[0..32]
/// - aes_key = SHA256("aead:" || master) (32 bytes)
pub fn derive_party_keys(party_name: &str, passphrase: &str) -> (String, [u8; 32]) {
    let norm_party = party_name.trim().to_lowercase();
    let salt = format!("kinosync-rendezvous-v1:{norm_party}");
    let mut master = [0u8; 32];
    let _ = pbkdf2::<Hmac<Sha256>>(
        passphrase.as_bytes(),
        salt.as_bytes(),
        PBKDF2_ROUNDS,
        &mut master,
    );

    let mut topic_h = Sha256::new();
    topic_h.update(b"topic:");
    topic_h.update(master);
    let topic_hex = hex::encode(topic_h.finalize());
    let topic = format!("ks1-{}", &topic_hex[..32]);

    let mut key_h = Sha256::new();
    key_h.update(b"aead:");
    key_h.update(master);
    let key_bytes: [u8; 32] = key_h.finalize().into();

    (topic, key_bytes)
}

/// Wire format: "KS1." + base64(12-byte nonce || AES-256-GCM ciphertext+tag)
pub fn encrypt_payload(payload: &RendezvousPayload, aes_key: &[u8; 32]) -> Result<String, String> {
    let json = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    let cipher = Aes256Gcm::new_from_slice(aes_key).map_err(|e| e.to_string())?;
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, json.as_ref())
        .map_err(|_| "AES-GCM encryption failed".to_string())?;
    let mut combined = Vec::with_capacity(12 + ciphertext.len());
    combined.extend_from_slice(&nonce_bytes);
    combined.extend_from_slice(&ciphertext);
    Ok(format!("KS1.{}", B64.encode(combined)))
}

pub fn decrypt_payload(blob: &str, aes_key: &[u8; 32]) -> Result<RendezvousPayload, String> {
    let body = blob
        .trim()
        .strip_prefix("KS1.")
        .ok_or_else(|| "Not a KinoSync encrypted beacon".to_string())?;
    let raw = B64.decode(body).map_err(|e| format!("Base64 decode error: {e}"))?;
    if raw.len() <= 12 {
        return Err("Ciphertext too short".to_string());
    }
    let (nonce_bytes, ct) = raw.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(aes_key).map_err(|e| e.to_string())?;
    let plain = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ct)
        .map_err(|_| "Incorrect passphrase or tampered beacon".to_string())?;
    serde_json::from_slice(&plain).map_err(|e| format!("Invalid payload JSON: {e}"))
}

/* ---------------- MINIMAL ZERO-DEPENDENCY MQTT 3.1.1 OVER WSS ---------------- */

fn mqtt_encode_varint(mut len: usize, out: &mut Vec<u8>) {
    loop {
        let mut byte = (len % 128) as u8;
        len /= 128;
        if len > 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if len == 0 {
            break;
        }
    }
}

fn mqtt_encode_str(s: &str, out: &mut Vec<u8>) {
    let b = s.as_bytes();
    out.push(((b.len() >> 8) & 0xFF) as u8);
    out.push((b.len() & 0xFF) as u8);
    out.extend_from_slice(b);
}

fn mqtt_build_connect(client_id: &str) -> Vec<u8> {
    let mut body = Vec::new();
    mqtt_encode_str("MQTT", &mut body);
    body.push(4); // Protocol level 4 = MQTT 3.1.1
    body.push(0x02); // Clean session
    body.push(0);
    body.push(30); // Keepalive 30s
    mqtt_encode_str(client_id, &mut body);
    let mut pkt = vec![0x10];
    mqtt_encode_varint(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

fn mqtt_build_publish_retained(topic: &str, payload: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    mqtt_encode_str(topic, &mut body);
    body.extend_from_slice(payload);
    // 0x31 = PUBLISH (QoS 0, RETAIN = 1)
    let mut pkt = vec![0x31];
    mqtt_encode_varint(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

fn mqtt_build_subscribe(packet_id: u16, topic: &str) -> Vec<u8> {
    let mut body = Vec::new();
    body.push(((packet_id >> 8) & 0xFF) as u8);
    body.push((packet_id & 0xFF) as u8);
    mqtt_encode_str(topic, &mut body);
    body.push(0); // QoS 0
    let mut pkt = vec![0x82];
    mqtt_encode_varint(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

fn mqtt_parse_publish_payload(frame: &[u8]) -> Option<String> {
    if frame.len() < 4 || (frame[0] & 0xF0) != 0x30 {
        return None;
    }
    let qos = (frame[0] & 0x06) >> 1;
    let mut idx = 1usize;
    let mut mult = 1usize;
    let mut rem_len = 0usize;
    loop {
        if idx >= frame.len() {
            return None;
        }
        let b = frame[idx];
        idx += 1;
        rem_len += ((b & 0x7F) as usize) * mult;
        if (b & 0x80) == 0 {
            break;
        }
        mult *= 128;
    }
    let end = (idx + rem_len).min(frame.len());
    if idx + 2 > end {
        return None;
    }
    let topic_len = ((frame[idx] as usize) << 8) | (frame[idx + 1] as usize);
    idx += 2 + topic_len;
    if qos > 0 {
        idx += 2; // packet id
    }
    if idx > end {
        return None;
    }
    String::from_utf8(frame[idx..end].to_vec()).ok()
}

async fn mqtt_wss_publish_retained(broker_url: &str, topic: &str, payload: &str) -> Result<(), String> {
    let mut req = broker_url
        .into_client_request()
        .map_err(|e| format!("Invalid MQTT URL: {e}"))?;
    req.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        "mqtt".parse().map_err(|_| "Header error".to_string())?,
    );

    let (ws, _) = timeout(Duration::from_secs(7), tokio_tungstenite::connect_async(req))
        .await
        .map_err(|_| "MQTT connect timeout".to_string())?
        .map_err(|e| format!("MQTT connect failed: {e}"))?;

    let (mut tx, mut rx) = ws.split();
    let cid = format!("ks-pub-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
    tx.send(Message::Binary(mqtt_build_connect(&cid).into()))
        .await
        .map_err(|e| e.to_string())?;

    // Wait for CONNACK (0x20)
    let ack = timeout(Duration::from_secs(5), rx.next())
        .await
        .map_err(|_| "MQTT CONNACK timeout".to_string())?;
    match ack {
        Some(Ok(Message::Binary(b))) if b.len() >= 4 && b[0] == 0x20 && b[3] == 0 => {}
        _ => return Err("MQTT broker rejected connection".to_string()),
    }

    let full_topic = format!("kinosync/v1/{topic}");
    tx.send(Message::Binary(
        mqtt_build_publish_retained(&full_topic, payload.as_bytes()).into(),
    ))
    .await
    .map_err(|e| e.to_string())?;
    let _ = tx.send(Message::Binary(vec![0xE0, 0x00].into())).await; // DISCONNECT
    let _ = tx.close().await;
    Ok(())
}

async fn mqtt_wss_fetch_retained(broker_url: &str, topic: &str) -> Result<Option<String>, String> {
    let mut req = broker_url
        .into_client_request()
        .map_err(|e| format!("Invalid MQTT URL: {e}"))?;
    req.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        "mqtt".parse().map_err(|_| "Header error".to_string())?,
    );

    let (ws, _) = timeout(Duration::from_secs(6), tokio_tungstenite::connect_async(req))
        .await
        .map_err(|_| "MQTT connect timeout".to_string())?
        .map_err(|e| format!("MQTT connect failed: {e}"))?;

    let (mut tx, mut rx) = ws.split();
    let cid = format!("ks-sub-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
    tx.send(Message::Binary(mqtt_build_connect(&cid).into()))
        .await
        .map_err(|e| e.to_string())?;

    let ack = timeout(Duration::from_secs(4), rx.next())
        .await
        .map_err(|_| "MQTT CONNACK timeout".to_string())?;
    match ack {
        Some(Ok(Message::Binary(b))) if b.len() >= 4 && b[0] == 0x20 && b[3] == 0 => {}
        _ => return Err("MQTT broker rejected subscribe".to_string()),
    }

    let full_topic = format!("kinosync/v1/{topic}");
    tx.send(Message::Binary(mqtt_build_subscribe(1, &full_topic).into()))
        .await
        .map_err(|e| e.to_string())?;

    // Wait briefly for the retained PUBLISH packet after SUBACK
    let mut found: Option<String> = None;
    let deadline = Instant::now() + Duration::from_millis(1600);
    while Instant::now() < deadline {
        let rem = deadline.saturating_duration_since(Instant::now());
        match timeout(rem, rx.next()).await {
            Ok(Some(Ok(Message::Binary(buf)))) => {
                if let Some(msg) = mqtt_parse_publish_payload(&buf) {
                    found = Some(msg);
                    break;
                }
            }
            _ => break,
        }
    }
    let _ = tx.send(Message::Binary(vec![0xE0, 0x00].into())).await;
    let _ = tx.close().await;
    Ok(found)
}

/* ---------------- MULTI-RELAY ENCRYPTED RENDEZVOUS MANAGER ---------------- */

struct PublishState {
    last_url: String,
    last_party: String,
    last_publish: Option<Instant>,
    ntfy_rate_limited_until: Option<Instant>,
    seq: u64,
    status: RendezvousStatus,
}

pub struct RendezvousManager {
    inner: Mutex<PublishState>,
    client: reqwest::Client,
}

impl RendezvousManager {
    pub fn new() -> Arc<Self> {
        let client = reqwest::Client::builder()
            .user_agent("KinoSync-Rendezvous/1.0")
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Arc::new(Self {
            inner: Mutex::new(PublishState {
                last_url: String::new(),
                last_party: String::new(),
                last_publish: None,
                ntfy_rate_limited_until: None,
                seq: 0,
                status: RendezvousStatus::default(),
            }),
            client,
        })
    }

    pub async fn status(&self) -> RendezvousStatus {
        let st = self.inner.lock().await;
        let mut out = st.status.clone();
        if let Some(until) = st.ntfy_rate_limited_until {
            let now = Instant::now();
            if until > now {
                out.retry_after_sec = until.duration_since(now).as_secs().max(1);
            }
        }
        out
    }

    /// Publishes the AES-256-GCM encrypted room link across ALL healthy relays in parallel:
    /// 1. EMQX Public MQTT-WSS (Retained, generous free tier)
    /// 2. HiveMQ Public MQTT-WSS (Retained, generous free tier)
    /// 3. ntfy.sh HTTP Cache (with strict 429 cooldown protection)
    /// 4. Mosquitto Public MQTT-WSS (Retained)
    /// 5. Any optional user-supplied self-hosted ntfy or MQTT relay!
    #[allow(clippy::too_many_arguments)]
    pub async fn publish_if_changed(
        &self,
        party_name: &str,
        passphrase: &str,
        primary_relay: &str,
        backup_relay: &str,
        url: &str,
        lan_url: Option<String>,
        room_slug: &str,
        room_name: &str,
        has_password: bool,
        force: bool,
    ) -> RendezvousStatus {
        if party_name.trim().is_empty() || passphrase.trim().is_empty() || url.trim().is_empty() {
            let mut st = self.inner.lock().await;
            st.status = RendezvousStatus::default();
            return st.status.clone();
        }

        let (seq, ntfy_cooled_down) = {
            let mut st = self.inner.lock().await;
            let now = Instant::now();
            if !force && st.last_url == url && st.last_party == party_name {
                return st.status.clone();
            }
            if !force {
                if let Some(prev) = st.last_publish {
                    if prev.elapsed() < Duration::from_secs(MIN_PUBLISH_INTERVAL_SECS) {
                        return st.status.clone();
                    }
                }
            }
            st.seq += 1;
            let cooled = st
                .ntfy_rate_limited_until
                .map(|u| u > now)
                .unwrap_or(false);
            (st.seq, cooled)
        };

        let (topic, aes_key) = derive_party_keys(party_name, passphrase);
        let payload = RendezvousPayload {
            url: url.to_string(),
            lan_url,
            room_slug: room_slug.to_string(),
            room_name: room_name.to_string(),
            has_password,
            updated_at: Utc::now().timestamp(),
            seq,
        };

        let encrypted = match encrypt_payload(&payload, &aes_key) {
            Ok(b) => b,
            Err(e) => {
                let mut st = self.inner.lock().await;
                st.status.state = "error".to_string();
                st.status.message = e;
                return st.status.clone();
            }
        };

        // Build complete multi-relay list (MQTT WSS + ntfy HTTP + optional custom)
        let mut mqtt_targets: Vec<String> = DEFAULT_MQTT_RELAYS.iter().map(|s| s.to_string()).collect();
        let mut http_targets: Vec<String> = Vec::new();
        for custom in [primary_relay.trim(), backup_relay.trim()] {
            if custom.is_empty() {
                continue;
            }
            let clean = custom.trim_end_matches('/').to_string();
            if clean.starts_with("ws://") || clean.starts_with("wss://") {
                if !mqtt_targets.contains(&clean) {
                    mqtt_targets.insert(0, clean);
                }
            } else if clean.starts_with("http://") || clean.starts_with("https://") {
                if !http_targets.contains(&clean) {
                    http_targets.push(clean);
                }
            }
        }
        if !http_targets.iter().any(|h| h == DEFAULT_NTFY_RELAY) {
            http_targets.push(DEFAULT_NTFY_RELAY.to_string());
        }

        let mut succeeded: Vec<String> = Vec::new();
        let mut rate_limit_notice: Option<u64> = None;

        // 1. Publish to high-capacity MQTT-WSS brokers in parallel
        let mut mqtt_futs = Vec::new();
        for broker in &mqtt_targets {
            let b = broker.clone();
            let t = topic.clone();
            let enc = encrypted.clone();
            mqtt_futs.push(tokio::spawn(async move {
                let r = mqtt_wss_publish_retained(&b, &t, &enc).await;
                (b, r)
            }));
        }
        for handle in mqtt_futs {
            if let Ok((b, Ok(()))) = handle.await {
                succeeded.push(short_relay_label(&b));
            }
        }

        // 2. Also publish to HTTP ntfy relays unless cooling down from 429
        for relay in &http_targets {
            if relay == DEFAULT_NTFY_RELAY && ntfy_cooled_down {
                continue;
            }
            let endpoint = format!("{relay}/{topic}");
            if let Ok(resp) = self
                .client
                .post(&endpoint)
                .header("Title", "KinoSync Encrypted Beacon")
                .header("Cache", "yes")
                .header("Priority", "min")
                .body(encrypted.clone())
                .send()
                .await
            {
                if resp.status().is_success() {
                    succeeded.push(short_relay_label(relay));
                } else if resp.status().as_u16() == 429 {
                    let wait = resp
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|s| s.parse::<u64>().ok())
                        .unwrap_or(90)
                        .clamp(30, 600);
                    rate_limit_notice = Some(wait);
                }
            }
        }

        let mut st = self.inner.lock().await;
        if let Some(wait) = rate_limit_notice {
            st.ntfy_rate_limited_until = Some(Instant::now() + Duration::from_secs(wait));
        }

        if !succeeded.is_empty() {
            st.last_url = url.to_string();
            st.last_party = party_name.to_string();
            st.last_publish = Some(Instant::now());
            let summary = succeeded.join(" + ");
            let extra = if rate_limit_notice.is_some() {
                " (ntfy.sh rate-limited — MQTT backups active!)"
            } else {
                ""
            };
            st.status = RendezvousStatus {
                enabled: true,
                party_name: party_name.to_string(),
                relay_used: summary.clone(),
                active_relays: succeeded,
                state: "published".to_string(),
                message: format!(
                    "Encrypted Party Code live on {summary}{extra} — partner just enters \"{party_name}\" + passphrase!"
                ),
                last_published_url: Some(url.to_string()),
                last_published_at: Some(Utc::now().timestamp()),
                retry_after_sec: rate_limit_notice.unwrap_or(0),
            };
        } else if let Some(wait) = rate_limit_notice {
            st.status = RendezvousStatus {
                enabled: true,
                party_name: party_name.to_string(),
                relay_used: "Manual Fallback".to_string(),
                active_relays: Vec::new(),
                state: "rate_limited".to_string(),
                message: format!(
                    "Relays temporarily rate-limited ({wait}s cooldown). Copy & paste the invite link manually for now."
                ),
                last_published_url: st.status.last_published_url.clone(),
                last_published_at: st.status.last_published_at,
                retry_after_sec: wait,
            };
        } else {
            st.status = RendezvousStatus {
                enabled: true,
                party_name: party_name.to_string(),
                relay_used: "Manual Fallback".to_string(),
                active_relays: Vec::new(),
                state: "error".to_string(),
                message: "Could not reach public relays (offline/firewall). Use Copy Invite Link or Same Wi-Fi."
                    .to_string(),
                last_published_url: st.status.last_published_url.clone(),
                last_published_at: st.status.last_published_at,
                retry_after_sec: 0,
            };
        }
        st.status.clone()
    }

    /// Partner-side lookup: queries EMQX, HiveMQ, Mosquitto (MQTT retained) AND ntfy.sh in parallel
    /// and returns the freshest valid decrypted beacon!
    pub async fn resolve_party(
        &self,
        party_name: &str,
        passphrase: &str,
        primary_relay: &str,
        backup_relay: &str,
    ) -> Result<RendezvousPayload, String> {
        if party_name.trim().is_empty() || passphrase.trim().is_empty() {
            return Err("Enter both the Party Name and Passphrase.".to_string());
        }
        let (topic, aes_key) = derive_party_keys(party_name, passphrase);

        let mut mqtt_targets: Vec<String> = DEFAULT_MQTT_RELAYS.iter().map(|s| s.to_string()).collect();
        let mut http_targets: Vec<String> = vec![DEFAULT_NTFY_RELAY.to_string()];
        for custom in [primary_relay.trim(), backup_relay.trim()] {
            let clean = custom.trim_end_matches('/').to_string();
            if clean.starts_with("ws://") || clean.starts_with("wss://") {
                if !mqtt_targets.contains(&clean) {
                    mqtt_targets.insert(0, clean);
                }
            } else if (clean.starts_with("http://") || clean.starts_with("https://"))
                && !http_targets.contains(&clean)
            {
                http_targets.insert(0, clean);
            }
        }

        let mut handles = Vec::new();
        for broker in mqtt_targets {
            let t = topic.clone();
            let key = aes_key;
            handles.push(tokio::spawn(async move {
                if let Ok(Some(blob)) = mqtt_wss_fetch_retained(&broker, &t).await {
                    decrypt_payload(&blob, &key).ok()
                } else {
                    None
                }
            }));
        }

        for relay in http_targets {
            let client = self.client.clone();
            let t = topic.clone();
            let key = aes_key;
            handles.push(tokio::spawn(async move {
                let endpoint = format!("{relay}/{t}/json?poll=1&since=12h");
                let resp = client.get(&endpoint).send().await.ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                let body = resp.text().await.ok()?;
                let mut best: Option<RendezvousPayload> = None;
                for line in body.lines() {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(line) {
                        if val.get("event").and_then(|v| v.as_str()) == Some("message") {
                            if let Some(msg) = val.get("message").and_then(|v| v.as_str()) {
                                if let Ok(p) = decrypt_payload(msg, &key) {
                                    if best.as_ref().map(|b| p.updated_at >= b.updated_at).unwrap_or(true) {
                                        best = Some(p);
                                    }
                                }
                            }
                        }
                    }
                }
                best
            }));
        }

        let mut newest: Option<RendezvousPayload> = None;
        for h in handles {
            if let Ok(Some(p)) = h.await {
                if newest.as_ref().map(|b| p.updated_at >= b.updated_at).unwrap_or(true) {
                    newest = Some(p);
                }
            }
        }

        newest.ok_or_else(|| {
            "No active party found across EMQX, HiveMQ, Mosquitto, or ntfy.sh — check Party Name & Passphrase or paste the manual link."
                .to_string()
        })
    }
}

fn short_relay_label(url: &str) -> String {
    url.trim_start_matches("wss://")
        .trim_start_matches("ws://")
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap_or(url)
        .split(':')
        .next()
        .unwrap_or(url)
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_party_beacon_and_mqtt_packets_roundtrip() {
        let (topic_a, key_a) = derive_party_keys("Cozy-Cinema", "starlight-99");
        let (topic_b, key_b) = derive_party_keys("  cozy-cinema ", "starlight-99");
        assert_eq!(topic_a, topic_b);
        assert_eq!(key_a, key_b);
        assert!(topic_a.starts_with("ks1-"));

        let payload = RendezvousPayload {
            url: "https://amber-reel.trycloudflare.com/r/screening".to_string(),
            lan_url: Some("http://192.168.1.42:4280/r/screening".to_string()),
            room_slug: "screening".to_string(),
            room_name: "Friday Cinema".to_string(),
            has_password: true,
            updated_at: 1765830000,
            seq: 1,
        };

        let blob = encrypt_payload(&payload, &key_a).unwrap();
        assert!(blob.starts_with("KS1."));
        assert!(!blob.contains("trycloudflare"));

        let decoded = decrypt_payload(&blob, &key_b).unwrap();
        assert_eq!(decoded.url, payload.url);
        assert_eq!(decoded.room_name, "Friday Cinema");

        // Verify MQTT PUBLISH packet builder & parser round-trip
        let pkt = mqtt_build_publish_retained("kinosync/v1/ks1-test", blob.as_bytes());
        let parsed = mqtt_parse_publish_payload(&pkt).expect("MQTT publish parse");
        assert_eq!(parsed, blob);

        let (_t_wrong, wrong_key) = derive_party_keys("cozy-cinema", "wrong-pass");
        assert!(decrypt_payload(&blob, &wrong_key).is_err());
    }
}

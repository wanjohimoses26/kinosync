use hmac::Hmac;
use pbkdf2::pbkdf2;
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const PBKDF2_ITERATIONS: u32 = 120_000;

pub fn hash_password(password: &str) -> String {
    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    let mut dk = [0u8; 32];
    let _ = pbkdf2::<Hmac<Sha256>>(password.as_bytes(), &salt, PBKDF2_ITERATIONS, &mut dk);
    format!("pbkdf2${}${}${}", PBKDF2_ITERATIONS, hex::encode(salt), hex::encode(dk))
}

pub fn verify_password(password: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split('$').collect();
    if parts.len() != 4 || parts[0] != "pbkdf2" {
        return false;
    }
    let Ok(iters) = parts[1].parse::<u32>() else {
        return false;
    };
    let Ok(salt) = hex::decode(parts[2]) else {
        return false;
    };
    let Ok(expected) = hex::decode(parts[3]) else {
        return false;
    };
    let mut dk = vec![0u8; expected.len()];
    let _ = pbkdf2::<Hmac<Sha256>>(password.as_bytes(), &salt, iters, &mut dk);
    constant_time_eq(&dk, &expected)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn hash_ip(ip: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"kinosync-ip-v1:");
    hasher.update(ip.as_bytes());
    hex::encode(&hasher.finalize()[..16])
}

pub fn generate_pin(len: usize) -> String {
    const CHARS: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    let mut rng = rand::thread_rng();
    let mut out = String::with_capacity(len);
    for _ in 0..len {
        let mut b = [0u8; 1];
        rng.fill_bytes(&mut b);
        out.push(CHARS[(b[0] as usize) % CHARS.len()] as char);
    }
    out
}

pub fn sanitize_slug(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else if c.is_whitespace() || c == '_' {
                '-'
            } else {
                '\0'
            }
        })
        .filter(|&c| c != '\0')
        .collect();
    let trimmed = cleaned.trim_matches('-').to_string();
    if trimmed.is_empty() {
        format!("room-{}", generate_pin(6).to_lowercase())
    } else {
        trimmed.chars().take(40).collect()
    }
}

pub struct AuthRateLimiter {
    buckets: Mutex<HashMap<String, (u32, Instant)>>,
}

impl AuthRateLimiter {
    pub fn new() -> Self {
        Self {
            buckets: Mutex::new(HashMap::new()),
        }
    }

    pub fn check_allowed(&self, key: &str) -> Result<(), u64> {
        let mut map = self.buckets.lock().unwrap();
        let now = Instant::now();
        // Prune stale buckets if map grows large
        if map.len() > 2048 {
            map.retain(|_, (_, until)| *until > now);
        }
        if let Some((fails, blocked_until)) = map.get(key) {
            if *fails >= 5 && *blocked_until > now {
                return Err(blocked_until.duration_since(now).as_secs().max(1));
            }
        }
        Ok(())
    }

    pub fn record_failure(&self, key: &str) {
        let mut map = self.buckets.lock().unwrap();
        let now = Instant::now();
        let entry = map.entry(key.to_string()).or_insert((0, now));
        entry.0 = entry.0.saturating_add(1);
        let penalty_secs = (2u64.saturating_pow(entry.0.saturating_sub(4).min(7))).min(120);
        entry.1 = now + Duration::from_secs(penalty_secs);
    }

    pub fn record_success(&self, key: &str) {
        let mut map = self.buckets.lock().unwrap();
        map.remove(key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pbkdf2_password_roundtrip_and_rate_limiter() {
        let hashed = hash_password("PopcornNight2026!");
        assert!(verify_password("PopcornNight2026!", &hashed));
        assert!(!verify_password("wrong", &hashed));

        let rl = AuthRateLimiter::new();
        for _ in 0..5 {
            assert!(rl.check_allowed("ip1").is_ok());
            rl.record_failure("ip1");
        }
        assert!(rl.check_allowed("ip1").is_err());
        rl.record_success("ip1");
        assert!(rl.check_allowed("ip1").is_ok());
    }
}

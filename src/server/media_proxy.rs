use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use reqwest::Url;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

const MAX_REDIRECT_HOPS: usize = 5;
const MAX_M3U8_BYTES: usize = 2 * 1024 * 1024; // 2 MB cap to prevent OOM on mislabeled manifests
const MAX_CONCURRENT_PROXY_STREAMS: usize = 8;
const PROXY_USER_AGENT: &str =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";

fn proxy_semaphore() -> &'static Arc<Semaphore> {
    static SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| Arc::new(Semaphore::new(MAX_CONCURRENT_PROXY_STREAMS)))
}

/// Returns true ONLY for globally routable unicast IPs (strict SSRF defense).
/// Blocks loopback, RFC1918 private, link-local, CGNAT (100.64/10), ULA (fc00::/7),
/// multicast, unspecified, broadcast, documentation/benchmarking, and IPv4-mapped IPv6.
pub fn is_globally_routable_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_globally_routable_v4(v4),
        IpAddr::V6(v6) => is_globally_routable_v6(v6),
    }
}

fn is_globally_routable_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    if ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_unspecified()
        || ip.is_documentation()
    {
        return false;
    }
    // 0.0.0.0/8 ("this network")
    if o[0] == 0 {
        return false;
    }
    // 100.64.0.0/10 (RFC 6598 CGNAT / Tailscale)
    if o[0] == 100 && (o[1] & 0b1100_0000) == 64 {
        return false;
    }
    // 192.0.0.0/24 (IETF protocol assignments)
    if o[0] == 192 && o[1] == 0 && o[2] == 0 {
        return false;
    }
    // 198.18.0.0/15 (benchmarking)
    if o[0] == 198 && (o[1] == 18 || o[1] == 19) {
        return false;
    }
    // 240.0.0.0/4 (reserved / future use)
    if o[0] >= 240 {
        return false;
    }
    true
}

fn is_globally_routable_v6(ip: Ipv6Addr) -> bool {
    let segs = ip.segments();
    // IPv4-mapped IPv6 ::ffff:a.b.c.d -> validate the mapped IPv4!
    if segs[0] == 0
        && segs[1] == 0
        && segs[2] == 0
        && segs[3] == 0
        && segs[4] == 0
        && segs[5] == 0xffff
    {
        let mapped = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return is_globally_routable_v4(mapped);
    }
    // ::/128 (unspecified), ::1/128 (loopback), multicast ff00::/8
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    // Deprecated IPv4-compatible ::a.b.c.d
    if segs[0..6] == [0, 0, 0, 0, 0, 0] {
        return false;
    }
    // ULA fc00::/7
    if (segs[0] & 0xfe00) == 0xfc00 {
        return false;
    }
    // Link-local unicast fe80::/10
    if (segs[0] & 0xffc0) == 0xfe80 {
        return false;
    }
    // Site-local deprecated fec0::/10
    if (segs[0] & 0xffc0) == 0xfec0 {
        return false;
    }
    // Documentation 2001:db8::/32
    if segs[0] == 0x2001 && segs[1] == 0x0db8 {
        return false;
    }
    // NAT64 well-known prefix 64:ff9b::/96 -> validate embedded IPv4
    if segs[0] == 0x0064 && segs[1] == 0xff9b && segs[2] == 0 && segs[3] == 0 && segs[4] == 0 && segs[5] == 0 {
        let embedded = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return is_globally_routable_v4(embedded);
    }
    true
}

async fn validate_and_resolve_url(raw: &str) -> Result<(Url, String, SocketAddr), (StatusCode, String)> {
    let parsed = Url::parse(raw.trim()).map_err(|_| {
        (
            StatusCode::BAD_REQUEST,
            "Please paste a valid http:// or https:// video link.".to_string(),
        )
    })?;

    if !matches!(parsed.scheme(), "http" | "https") {
        return Err((
            StatusCode::BAD_REQUEST,
            "Only http:// and https:// video links are supported.".to_string(),
        ));
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err((
            StatusCode::BAD_REQUEST,
            "Video links with embedded credentials are not allowed.".to_string(),
        ));
    }

    let raw_host = parsed
        .host_str()
        .ok_or_else(|| (StatusCode::BAD_REQUEST, "Video link is missing a host.".to_string()))?;
    // Strip IPv6 literal brackets (`[2606:4700::1]` -> `2606:4700::1`) for lookup_host
    let host = raw_host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    let lower_host = host.to_lowercase();
    if lower_host == "localhost" || lower_host.ends_with(".localhost") || lower_host.ends_with(".local") {
        return Err((
            StatusCode::FORBIDDEN,
            "Private or local network links cannot be proxied.".to_string(),
        ));
    }

    let port = parsed.port_or_known_default().unwrap_or(443);

    // Resolve DNS and validate EVERY returned IP before connecting (blocks private/loopback/rebinding)
    let resolved: Vec<SocketAddr> = tokio::time::timeout(
        Duration::from_secs(8),
        tokio::net::lookup_host((host.as_str(), port)),
    )
    .await
    .map_err(|_| {
        (
            StatusCode::GATEWAY_TIMEOUT,
            "Timed out looking up the video link host.".to_string(),
        )
    })?
    .map_err(|_| {
        (
            StatusCode::BAD_GATEWAY,
            "Could not resolve the video link host.".to_string(),
        )
    })?
    .collect();

    if resolved.is_empty() {
        return Err((
            StatusCode::BAD_GATEWAY,
            "Video link host did not resolve to any address.".to_string(),
        ));
    }

    for addr in &resolved {
        if !is_globally_routable_ip(addr.ip()) {
            return Err((
                StatusCode::FORBIDDEN,
                "Links pointing to local or private network addresses are blocked for safety."
                    .to_string(),
            ));
        }
    }

    // Prefer IPv4 if available for maximum compatibility, pinned to the exact validated SocketAddr
    let pinned = resolved
        .iter()
        .find(|a| a.is_ipv4())
        .copied()
        .unwrap_or(resolved[0]);

    Ok((parsed, host, pinned))
}

/// Rewrites an HLS `.m3u8` playlist so every segment, variant playlist, and `URI="..."`
/// attribute (`#EXT-X-KEY`, `#EXT-X-MEDIA`, `#EXT-X-MAP`) flows safely through `/api/media/proxy`.
pub fn rewrite_m3u8_manifest(manifest: &str, base_url: &Url) -> String {
    let mut out = String::with_capacity(manifest.len() + 512);
    for line in manifest.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            out.push('\n');
            continue;
        }
        if trimmed.starts_with('#') {
            if trimmed.contains("URI=\"") {
                out.push_str(&rewrite_uri_attributes(line, base_url));
            } else {
                out.push_str(line);
            }
            out.push('\n');
        } else if let Ok(resolved) = base_url.join(trimmed) {
            out.push_str("/api/media/proxy?url=");
            out.push_str(&urlencoding::encode(resolved.as_str()));
            out.push('\n');
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

fn rewrite_uri_attributes(line: &str, base_url: &Url) -> String {
    let mut result = String::with_capacity(line.len() + 64);
    let mut rest = line;
    while let Some(idx) = rest.find("URI=\"") {
        result.push_str(&rest[..idx + 5]);
        let after = &rest[idx + 5..];
        if let Some(end_q) = after.find('"') {
            let raw_uri = &after[..end_q];
            if let Ok(resolved) = base_url.join(raw_uri) {
                result.push_str("/api/media/proxy?url=");
                result.push_str(&urlencoding::encode(resolved.as_str()));
            } else {
                result.push_str(raw_uri);
            }
            result.push('"');
            rest = &after[end_q + 1..];
        } else {
            result.push_str(after);
            rest = "";
            break;
        }
    }
    result.push_str(rest);
    result
}

fn is_m3u8_response(url: &Url, content_type: &str) -> bool {
    let ct = content_type.to_lowercase();
    if ct.contains("mpegurl") || ct.contains("m3u8") {
        return true;
    }
    url.path().to_lowercase().ends_with(".m3u8")
}

fn guess_filename_from_url(url: &Url) -> String {
    url.path_segments()
        .and_then(|s| s.last())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && s.len() <= 140)
        .map(|s| {
            s.chars()
                .filter(|c| !matches!(c, '"' | '/' | '\\' | '\0' | '\r' | '\n'))
                .collect::<String>()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "movie.mp4".to_string())
}

/// SSRF-hardened streaming proxy with manual 5-hop redirect + DNS pinning, Range support,
/// HLS `.m3u8` rewriting, and no total request timeout (so multi-hour movies never cut off).
pub async fn proxy_remote_media(
    raw_url: &str,
    as_download: bool,
    req_headers: &HeaderMap,
) -> Response {
    let Ok(permit) = Arc::clone(proxy_semaphore()).try_acquire_owned() else {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "Too many simultaneous remote streams active — please pause one and retry.",
        )
            .into_response();
    };

    let range_header = req_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let mut current_url = raw_url.trim().to_string();
    let mut final_url: Option<Url> = None;
    let mut final_resp: Option<reqwest::Response> = None;

    for hop in 0..=MAX_REDIRECT_HOPS {
        let (parsed, host, pinned_addr) = match validate_and_resolve_url(&current_url).await {
            Ok(v) => v,
            Err((code, msg)) => return (code, msg).into_response(),
        };

        // Pin DNS resolution to the validated SocketAddr to prevent TOCTOU DNS rebinding.
        // Use connect_timeout + read_timeout ONLY (never total `.timeout()`) so long movies stream cleanly!
        let mut client_builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(30))
            .user_agent(PROXY_USER_AGENT);
        if host.parse::<IpAddr>().is_err() {
            client_builder = client_builder.resolve(&host, pinned_addr);
        }
        let client = match client_builder.build() {
            Ok(c) => c,
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        };

        let mut req = client.get(parsed.clone());
        if let Some(ref rng) = range_header {
            req = req.header(header::RANGE, rng.as_str());
        }

        let resp = match req.send().await {
            Ok(r) => r,
            Err(_) => {
                return (
                    StatusCode::BAD_GATEWAY,
                    "Could not connect to that video link. Check that the link is still active.",
                )
                    .into_response();
            }
        };

        if resp.status().is_redirection() {
            if hop == MAX_REDIRECT_HOPS {
                return (
                    StatusCode::BAD_GATEWAY,
                    "Video link redirected too many times.",
                )
                    .into_response();
            }
            let Some(loc) = resp
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
            else {
                return (
                    StatusCode::BAD_GATEWAY,
                    "Video link returned an incomplete redirect.",
                )
                    .into_response();
            };
            let next = match parsed.join(loc) {
                Ok(u) => u,
                Err(_) => {
                    return (
                        StatusCode::BAD_GATEWAY,
                        "Video link redirected to an invalid URL.",
                    )
                        .into_response();
                }
            };
            current_url = next.to_string();
            continue;
        }

        final_url = Some(parsed);
        final_resp = Some(resp);
        break;
    }

    let (Some(resolved_url), Some(upstream)) = (final_url, final_resp) else {
        return (StatusCode::BAD_GATEWAY, "Unable to reach video link.").into_response();
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::OK);
    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    let ct_lower = content_type.to_lowercase();
    if ct_lower.contains("text/html")
        || ct_lower.contains("application/xhtml")
        || ct_lower.contains("image/svg")
        || ct_lower.contains("xml")
        || ct_lower.contains("javascript")
    {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "That link returned a webpage or script, not a direct video file or stream. Paste a direct .mp4/.webm/.mkv/.m3u8 link or use YouTube.",
        )
            .into_response();
    }

    // Rewrite HLS .m3u8 playlists (capped at 2 MB to prevent OOM on mislabeled huge files)
    if !as_download && status.is_success() && is_m3u8_response(&resolved_url, &content_type) {
        let mut buf = Vec::with_capacity(16 * 1024);
        let mut stream = upstream.bytes_stream();
        while let Some(chunk_res) = stream.next().await {
            let Ok(chunk) = chunk_res else {
                return (StatusCode::BAD_GATEWAY, "Stream playlist interrupted.").into_response();
            };
            if buf.len() + chunk.len() > MAX_M3U8_BYTES {
                return (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "Playlist file is too large to process.",
                )
                    .into_response();
            }
            buf.extend_from_slice(&chunk);
        }
        drop(permit);
        let text = String::from_utf8_lossy(&buf);
        let rewritten = rewrite_m3u8_manifest(&text, &resolved_url);
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-cache")
            .header("X-Content-Type-Options", HeaderValue::from_static("nosniff"))
            .header("Content-Security-Policy", HeaderValue::from_static("sandbox"))
            .body(Body::from(rewritten))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let content_length = upstream
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let content_range = upstream
        .headers()
        .get(header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let accept_ranges = upstream
        .headers()
        .get(header::ACCEPT_RANGES)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("bytes")
        .to_string();

    let upstream_stream = upstream.bytes_stream();
    // Move `permit` into stream unfold so disconnect releases concurrency slot automatically!
    let guarded_stream = futures_util::stream::unfold(
        (upstream_stream, permit),
        |(mut s, p): (_, OwnedSemaphorePermit)| async move {
            match s.next().await {
                Some(Ok(bytes)) => Some((Ok::<bytes::Bytes, std::io::Error>(bytes), (s, p))),
                Some(Err(e)) => Some((Err(std::io::Error::other(e)), (s, p))),
                None => {
                    drop(p);
                    None
                }
            }
        },
    );

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::ACCEPT_RANGES, accept_ranges)
        .header(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"))
        .header("X-Content-Type-Options", HeaderValue::from_static("nosniff"))
        .header("Content-Security-Policy", HeaderValue::from_static("sandbox"));

    if as_download {
        let fname = guess_filename_from_url(&resolved_url);
        builder = builder.header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{fname}\""),
        );
    } else {
        builder = builder.header(header::CONTENT_DISPOSITION, HeaderValue::from_static("inline"));
    }

    if let Some(cl) = content_length {
        builder = builder.header(header::CONTENT_LENGTH, cl);
    }
    if let Some(cr) = content_range {
        builder = builder.header(header::CONTENT_RANGE, cr);
    }

    builder
        .body(Body::from_stream(guarded_stream))
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Stream error").into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_all_non_global_ips() {
        assert!(!is_globally_routable_ip("127.0.0.1".parse().unwrap()));
        assert!(!is_globally_routable_ip("10.0.0.5".parse().unwrap()));
        assert!(!is_globally_routable_ip("172.16.0.1".parse().unwrap()));
        assert!(!is_globally_routable_ip("192.168.1.92".parse().unwrap()));
        assert!(!is_globally_routable_ip("169.254.169.254".parse().unwrap()));
        assert!(!is_globally_routable_ip("100.64.0.1".parse().unwrap()));
        assert!(!is_globally_routable_ip("0.0.0.0".parse().unwrap()));
        assert!(!is_globally_routable_ip("::1".parse().unwrap()));
        assert!(!is_globally_routable_ip("fe80::1".parse().unwrap()));
        assert!(!is_globally_routable_ip("fc00::1".parse().unwrap()));
        assert!(!is_globally_routable_ip("::ffff:127.0.0.1".parse().unwrap()));
        assert!(!is_globally_routable_ip("::ffff:192.168.1.1".parse().unwrap()));
        assert!(is_globally_routable_ip("1.1.1.1".parse().unwrap()));
        assert!(is_globally_routable_ip("8.8.8.8".parse().unwrap()));
        assert!(is_globally_routable_ip("2606:4700:4700::1111".parse().unwrap()));
    }

    #[test]
    fn rewrites_m3u8_relative_segments_and_uri_attributes() {
        let base = Url::parse("https://cdn.example.com/hls/master.m3u8").unwrap();
        let raw = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"keys/k1.key\"\n#EXTINF:6.0,\nseg01.ts\nhttps://other.example.com/seg02.ts\n";
        let out = rewrite_m3u8_manifest(raw, &base);
        assert!(out.contains("URI=\"/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fkeys%2Fk1.key\""));
        assert!(out.contains("/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fseg01.ts"));
        assert!(out.contains("/api/media/proxy?url=https%3A%2F%2Fother.example.com%2Fseg02.ts"));
    }
}

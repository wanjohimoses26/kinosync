/**
 * Instant 192KB Partial SHA-256 Fingerprinting:
 * Hashes `size_bytes + ":" + first 64KB + middle 64KB + last 64KB`
 * Byte-for-byte identical to Rust's `compute_partial_sha256`, including over plain HTTP LAN
 * via a tiny pure-JS SHA-256 fallback when `crypto.subtle` is unavailable!
 */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256PureJs(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let i = 0; i < paddedLen; i += 64) {
    for (let j = 0; j < 16; j++) w[j] = view.getUint32(i + j * 4, false);
    for (let j = 16; j < 64; j++) {
      const s0 = ((w[j - 15] >>> 7) | (w[j - 15] << 25)) ^ ((w[j - 15] >>> 18) | (w[j - 15] << 14)) ^ (w[j - 15] >>> 3);
      const s1 = ((w[j - 2] >>> 17) | (w[j - 2] << 15)) ^ ((w[j - 2] >>> 19) | (w[j - 2] << 13)) ^ (w[j - 2] >>> 10);
      w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let j = 0; j < 64; j++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[j] + w[j]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export async function computePartialFileHash(file: File): Promise<string> {
  const chunk = 64 * 1024;
  const size = file.size;
  const prefix = new TextEncoder().encode(`${size}:`);

  const parts: ArrayBuffer[] = [prefix.buffer];

  if (size <= chunk * 3) {
    parts.push(await file.arrayBuffer());
  } else {
    const mid = Math.max(0, Math.floor(size / 2) - Math.floor(chunk / 2));
    const end = Math.max(0, size - chunk);
    const [b1, b2, b3] = await Promise.all([
      file.slice(0, chunk).arrayBuffer(),
      file.slice(mid, mid + chunk).arrayBuffer(),
      file.slice(end, size).arrayBuffer(),
    ]);
    parts.push(b1, b2, b3);
  }

  const totalLen = parts.reduce((acc, b) => acc + b.byteLength, 0);
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const buf of parts) {
    merged.set(new Uint8Array(buf), offset);
    offset += buf.byteLength;
  }

  if (window.crypto?.subtle) {
    try {
      const digest = await window.crypto.subtle.digest('SHA-256', merged);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // Fall through to identical pure-JS SHA-256
    }
  }

  return sha256PureJs(merged);
}

/**
 * Checks whether a loaded <video> has browser-decodable audio.
 * Works across Firefox (`mozHasAudio`), Safari (`audioTracks`), and Chrome/Edge
 * (`webkitAudioDecodedByteCount` verified after playback advances).
 */
export function detectBrowserAudioSupport(
  video: HTMLVideoElement,
  afterPlaybackCheck = false
): { hasAudio: boolean; warning: string | null } {
  const v = video as HTMLVideoElement & {
    mozHasAudio?: boolean;
    webkitAudioDecodedByteCount?: number;
    audioTracks?: { length: number };
  };

  if (typeof v.mozHasAudio === 'boolean' && !v.mozHasAudio) {
    return {
      hasAudio: false,
      warning: 'Your browser cannot decode this movie’s surround audio track — click Fix Audio to hear sound.',
    };
  }
  if (v.audioTracks && v.audioTracks.length === 0) {
    return {
      hasAudio: false,
      warning: 'No browser-playable audio track found — click Fix Audio for automatic stereo sound.',
    };
  }
  if (
    afterPlaybackCheck &&
    typeof v.webkitAudioDecodedByteCount === 'number' &&
    v.currentTime > 1.2 &&
    !v.muted &&
    v.volume > 0 &&
    v.webkitAudioDecodedByteCount === 0
  ) {
    return {
      hasAudio: false,
      warning: 'Silent audio format detected (e.g. Dolby/DTS in MKV) — click Fix Audio to restore sound.',
    };
  }
  return { hasAudio: true, warning: null };
}

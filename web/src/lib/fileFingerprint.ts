/**
 * Computes the exact 192KB partial SHA-256 fingerprint matching the Rust backend:
 * SHA256(size_bytes_utf8 || ":" || first 64KB || middle 64KB || last 64KB)
 * Uses < 200 KB of RAM even on a 35 GB 4K MKV movie!
 */
export async function computePartialFileHash(file: File): Promise<string> {
  const CHUNK = 64 * 1024;
  const prefix = new TextEncoder().encode(`${file.size}:`);
  const parts: Uint8Array[] = [prefix];

  if (file.size <= CHUNK * 3) {
    const buf = await file.arrayBuffer();
    parts.push(new Uint8Array(buf));
  } else {
    const mid = Math.max(0, Math.floor(file.size / 2) - Math.floor(CHUNK / 2));
    const tail = Math.max(0, file.size - CHUNK);
    const [b1, b2, b3] = await Promise.all([
      file.slice(0, CHUNK).arrayBuffer(),
      file.slice(mid, mid + CHUNK).arrayBuffer(),
      file.slice(tail, file.size).arrayBuffer(),
    ]);
    parts.push(new Uint8Array(b1), new Uint8Array(b2), new Uint8Array(b3));
  }

  const totalLen = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const combined = new Uint8Array(totalLen);
  let offset = 0;
  for (const p of parts) {
    combined.set(p, offset);
    offset += p.byteLength;
  }

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', combined);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  // Fallback FNV-1a hex if insecure HTTP context lacks crypto.subtle (e.g., plain LAN IP)
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < combined.length; i++) {
    h1 ^= combined[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= combined[i] + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `lan-${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function detectBrowserAudioSupport(video: HTMLVideoElement): { hasAudio: boolean; warning: string | null } {
  const v = video as HTMLVideoElement & {
    mozHasAudio?: boolean;
    webkitAudioDecodedByteCount?: number;
    audioTracks?: { length: number };
  };
  if (typeof v.mozHasAudio === 'boolean' && !v.mozHasAudio) {
    return {
      hasAudio: false,
      warning: 'No browser-playable audio detected (likely MKV AC3/EAC3/DTS). Use FFmpeg Audio Fix if host, or remux audio to AAC.',
    };
  }
  if (v.audioTracks && v.audioTracks.length === 0) {
    return {
      hasAudio: false,
      warning: 'Audio track is unsupported by browser (likely AC3/DTS in MKV). Enable Audio Remux or load an AAC/MP4 copy.',
    };
  }
  return { hasAudio: true, warning: null };
}

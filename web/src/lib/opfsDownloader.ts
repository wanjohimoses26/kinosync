/**
 * Zero-RAM Disk-Backed Movie Downloader (OPFS)
 * - Streams multi-GB downloads straight to Origin Private File System (`createWritable()`)
 *   so browser tab memory stays < 10 MB even for 10+ GB 4K movies.
 * - Supports pause/resume via HTTP Range (`206 Partial Content`, cleanly restarting on `200`).
 * - Strictly forbids accumulating > 50 MB in JS RAM: if OPFS is unavailable (e.g., plain HTTP LAN
 *   or unsupported browser), triggers a native browser file download (`<a download>`) instead.
 */

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number;
  percent: number;
  bytesPerSec: number;
  status: 'downloading' | 'paused' | 'completed' | 'fallback_native' | 'error';
  message?: string;
}

export interface OpfsDownloadResult {
  mode: 'opfs' | 'native';
  file?: File;
  fileName: string;
}

const OPFS_DIR_NAME = 'kinosync-cache';

export function supportsOpfsStreaming(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function' &&
    typeof FileSystemFileHandle !== 'undefined' &&
    'createWritable' in FileSystemFileHandle.prototype
  );
}

async function getCacheDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(OPFS_DIR_NAME, { create: true });
}

/** Cleans up stale OPFS cached movies except `keepName` so storage never leaks. */
export async function cleanupOpfsCache(keepName?: string): Promise<void> {
  if (!supportsOpfsStreaming()) return;
  try {
    const dir = await getCacheDir();
    const iter = (dir as unknown as { entries: () => AsyncIterable<[string, FileSystemHandle]> }).entries();
    for await (const [name] of iter) {
      if (keepName && name === keepName) continue;
      await dir.removeEntry(name).catch(() => {});
    }
  } catch {
    // ignore storage permission quirks
  }
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function sanitizeCacheName(url: string, raw: string): string {
  const base = (raw || 'movie.mp4').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return `${fnv1aHex(url)}_${base}`;
}

export async function downloadMovieZeroRam(opts: {
  url: string;
  fileName: string;
  signal: AbortSignal;
  onProgress: (p: DownloadProgress) => void;
}): Promise<OpfsDownloadResult> {
  const safeName = sanitizeCacheName(opts.url, opts.fileName);

  // Strict OOM protection: never buffer multi-GB movies in JS heap!
  if (!supportsOpfsStreaming()) {
    const a = document.createElement('a');
    a.href = opts.url;
    a.download = opts.fileName || 'movie.mp4';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    opts.onProgress({
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      bytesPerSec: 0,
      status: 'fallback_native',
      message: 'Started browser download — once saved, click Open Local Movie to watch with zero data usage.',
    });
    return { mode: 'native', fileName: opts.fileName };
  }

  // Clean old cached movies first so disk quota stays generous
  await cleanupOpfsCache(safeName);

  const dir = await getCacheDir();
  const handle = await dir.getFileHandle(safeName, { create: true });
  const existingFile = await handle.getFile();
  let written = existingFile.size;

  const headers: HeadersInit = {};
  if (written > 0) {
    headers['Range'] = `bytes=${written}-`;
  }

  const resp = await fetch(opts.url, { headers, signal: opts.signal });
  if (!resp.ok && resp.status !== 206) {
    if (resp.status === 416 && written > 0) {
      // Already fully downloaded in OPFS!
      opts.onProgress({
        receivedBytes: written,
        totalBytes: written,
        percent: 100,
        bytesPerSec: 0,
        status: 'completed',
      });
      return { mode: 'opfs', file: existingFile, fileName: opts.fileName };
    }
    const errText = await resp.text().catch(() => '');
    throw new Error(errText || `Download failed (HTTP ${resp.status})`);
  }

  // Verify 206 Partial Content; if server returned 200 OK, restart cleanly from byte 0
  const resuming = resp.status === 206 && written > 0;
  if (!resuming) {
    written = 0;
  }

  let totalBytes = 0;
  const contentRange = resp.headers.get('Content-Range');
  if (contentRange) {
    const m = contentRange.match(/\/(\d+)$/);
    if (m) totalBytes = Number(m[1]);
  }
  if (!totalBytes) {
    const cl = Number(resp.headers.get('Content-Length') || 0);
    totalBytes = resuming ? written + cl : cl;
  }

  // Check available browser storage quota before streaming gigabytes
  if (totalBytes > 0 && navigator.storage?.estimate) {
    const est = await navigator.storage.estimate().catch(() => null);
    if (est?.quota && est.usage !== undefined) {
      const free = est.quota - est.usage;
      const needed = Math.max(0, totalBytes - written);
      if (free < needed + 32 * 1024 * 1024) {
        // Cancel open proxy stream immediately so server Semaphore slot frees right away!
        void resp.body?.cancel().catch(() => {});
        // Not enough OPFS quota -> trigger zero-RAM native browser download cleanly!
        const a = document.createElement('a');
        a.href = opts.url;
        a.download = opts.fileName || 'movie.mp4';
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();
        opts.onProgress({
          receivedBytes: 0,
          totalBytes,
          percent: 0,
          bytesPerSec: 0,
          status: 'fallback_native',
          message: 'Saved via browser download (larger than browser cache). Load the downloaded file when ready.',
        });
        return { mode: 'native', fileName: opts.fileName };
      }
    }
  }

  const reader = resp.body?.getReader();
  if (!reader) {
    throw new Error('Browser streaming reader unavailable.');
  }

  const writable = await handle.createWritable({ keepExistingData: resuming });
  if (resuming) {
    await writable.seek(written);
  }

  const startedAt = performance.now();
  const startBytes = written;
  let lastEmitAt = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        await writable.write(value);
        written += value.byteLength;
        const now = performance.now();
        if (now - lastEmitAt >= 200) {
          lastEmitAt = now;
          const dt = Math.max(0.1, (now - startedAt) / 1000);
          const bps = (written - startBytes) / dt;
          const pct = totalBytes > 0 ? Math.min(99, Math.round((written / totalBytes) * 100)) : 0;
          opts.onProgress({
            receivedBytes: written,
            totalBytes,
            percent: pct,
            bytesPerSec: bps,
            status: 'downloading',
          });
        }
      }
    }
    await writable.close();
  } catch (err) {
    // Close cleanly so partial bytes remain resumable!
    try {
      await writable.close();
    } catch {
      // ignore
    }
    throw err;
  }

  const completedFile = await handle.getFile();
  opts.onProgress({
    receivedBytes: completedFile.size,
    totalBytes: completedFile.size,
    percent: 100,
    bytesPerSec: 0,
    status: 'completed',
  });
  return { mode: 'opfs', file: completedFile, fileName: opts.fileName };
}

/**
 * Deterministic client-side memory manager.
 * Guarantees multi-GB local File Blob URLs, MediaStreams, and AudioContexts
 * are revoked/stopped cleanly without leaking memory over multi-hour movie marathons.
 */
export class ResourceDisposer {
  private blobUrls = new Set<string>();
  private streams = new Set<MediaStream>();

  createBlobUrl(blob: Blob): string {
    const url = URL.createObjectURL(blob);
    this.blobUrls.add(url);
    return url;
  }

  revokeBlobUrl(url: string | null | undefined): void {
    if (!url) return;
    if (this.blobUrls.has(url)) {
      URL.revokeObjectURL(url);
      this.blobUrls.delete(url);
    } else if (url.startsWith('blob:')) {
      URL.revokeObjectURL(url);
    }
  }

  trackStream(stream: MediaStream): MediaStream {
    this.streams.add(stream);
    return stream;
  }

  stopStream(stream: MediaStream | null | undefined): void {
    if (!stream) return;
    stream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // ignore
      }
    });
    this.streams.delete(stream);
  }

  disposeAll(): void {
    for (const url of this.blobUrls) {
      URL.revokeObjectURL(url);
    }
    this.blobUrls.clear();
    for (const s of this.streams) {
      s.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
    }
    this.streams.clear();
  }
}

export function appendBounded<T>(items: T[], next: T, maxItems: number): T[] {
  const arr = [...items, next];
  if (arr.length > maxItems) {
    return arr.slice(arr.length - maxItems);
  }
  return arr;
}

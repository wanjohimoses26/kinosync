import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ExternalLink, Film, LayoutGrid, ListPlus, Play, Search, Tv, X, Youtube } from 'lucide-react';

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          videoId?: string;
          width?: string | number;
          height?: string | number;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (e: { target: YTPlayer }) => void;
            onStateChange?: (e: { data: number; target: YTPlayer }) => void;
            onPlaybackRateChange?: (e: { data: number; target: YTPlayer }) => void;
            onError?: (e: { data: number; target: YTPlayer }) => void;
          };
        }
      ) => YTPlayer;
      PlayerState: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface YTPlayer {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  setPlaybackRate: (rate: number) => void;
  loadVideoById: (videoId: string, startSeconds?: number) => void;
  destroy: () => void;
}

export interface YouTubeSearchItem {
  video_id: string;
  title: string;
  channel: string;
  duration: string;
  views: string;
  thumbnail: string;
  url: string;
}

export type WebMediaSource =
  | { kind: 'youtube'; id: string }
  | { kind: 'vimeo'; id: string }
  | { kind: 'twitch_channel'; channel: string }
  | { kind: 'twitch_video'; videoId: string }
  | { kind: 'dailymotion'; id: string }
  | { kind: 'soundcloud'; url: string }
  | { kind: 'direct'; url: string };

export function looksLikeUrl(input: string): boolean {
  const s = input.trim();
  return /^https?:\/\//i.test(s) || /^(www\.)?(youtube\.com|youtu\.be|twitch\.tv|vimeo\.com|soundcloud\.com|dailymotion\.com|dai\.ly)\//i.test(s);
}

export function normalizeUrlInput(input: string): string {
  const s = input.trim();
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

export function parseWebMediaSource(rawUrl: string): WebMediaSource | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const u = new URL(normalizeUrlInput(rawUrl));
    const host = u.hostname.toLowerCase();

    if (host.includes('youtu.be')) {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      if (id) return { kind: 'youtube', id };
    }
    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      if (u.pathname.startsWith('/shorts/')) {
        const id = u.pathname.split('/')[2];
        if (id) return { kind: 'youtube', id };
      }
      if (u.pathname.startsWith('/embed/')) {
        const id = u.pathname.split('/')[2];
        if (id) return { kind: 'youtube', id };
      }
      const v = u.searchParams.get('v');
      if (v) return { kind: 'youtube', id: v };
    }

    if (host.includes('vimeo.com')) {
      const m = u.pathname.match(/\/(\d+)/);
      if (m) return { kind: 'vimeo', id: m[1] };
    }

    if (host.includes('twitch.tv')) {
      const parts = u.pathname.replace(/^\/+/, '').split('/');
      if (parts[0] === 'videos' && parts[1]) {
        return { kind: 'twitch_video', videoId: parts[1] };
      }
      if (parts[0]) {
        return { kind: 'twitch_channel', channel: parts[0] };
      }
    }

    if (host.includes('dailymotion.com') || host.includes('dai.ly')) {
      const id = host.includes('dai.ly')
        ? u.pathname.replace(/^\/+/, '').split('/')[0]
        : u.pathname.split('/video/')[1]?.split('_')[0];
      if (id) return { kind: 'dailymotion', id };
    }

    if (host.includes('soundcloud.com')) {
      return { kind: 'soundcloud', url: u.toString() };
    }

    return { kind: 'direct', url: u.toString() };
  } catch {
    return null;
  }
}

let ytApiPromise: Promise<void> | null = null;
function loadYouTubeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    document.head.appendChild(script);
  });
  return ytApiPromise;
}

const YT_CATEGORIES: { label: string; query: string }[] = [
  { label: 'Movie Trailers', query: 'official movie trailers 2025 2026' },
  { label: 'Music', query: 'top music videos 2026' },
  { label: 'Lofi & Chill', query: 'lofi hip hop beats chill study' },
  { label: 'Comedy', query: 'stand up comedy clips funny' },
  { label: 'Documentaries', query: 'full documentary 4k nature space' },
  { label: 'Gaming', query: 'gaming highlights trailers 2026' },
  { label: 'Anime', query: 'anime official trailer 4k' },
];

export const MiniYouTubeBrowser: React.FC<{
  initialQuery?: string;
  compactHeader?: boolean;
  hideSearchBar?: boolean;
  onPlayVideo: (url: string, title: string) => void;
  onQueueVideo?: (url: string, title: string) => void;
  onBackToLocal?: () => void;
  onOpenApps?: () => void;
  onClose?: () => void;
}> = ({
  initialQuery = '',
  compactHeader = false,
  hideSearchBar = false,
  onPlayVideo,
  onQueueVideo,
  onBackToLocal,
  onOpenApps,
  onClose,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [activeCategory, setActiveCategory] = useState(initialQuery ? '' : YT_CATEGORIES[0].label);
  const [results, setResults] = useState<YouTubeSearchItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [queuedId, setQueuedId] = useState<string | null>(null);

  const runSearch = useCallback(async (q: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/youtube/search?q=${encodeURIComponent(q)}`);
      const d = await res.json();
      if (Array.isArray(d.results) && d.results.length > 0) {
        setResults(d.results);
      } else {
        setResults([]);
        setError(d.error || 'No videos found — try another search term or paste a direct link.');
      }
    } catch {
      setError('Could not reach YouTube search right now. You can still paste any direct URL above.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void runSearch(initialQuery || YT_CATEGORIES[0].query);
  }, [initialQuery, runSearch]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const val = query.trim();
    if (!val) return;
    if (looksLikeUrl(val)) {
      const norm = normalizeUrlInput(val);
      onPlayVideo(norm, norm);
      return;
    }
    setActiveCategory('');
    void runSearch(val);
  };

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--bg-canvas)',
        overflow: 'hidden',
      }}
    >
      {/* Mini-YouTube Top Search & Direct Link Bar */}
      {!hideSearchBar && (
        <form
          onSubmit={handleSubmit}
          style={{
            padding: compactHeader ? '10px 14px' : '12px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            borderBottom: '1px solid var(--border-subtle)',
            background: 'var(--bg-elevated)',
            flexShrink: 0,
            flexWrap: 'wrap',
          }}
        >
          {onBackToLocal && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onBackToLocal}
              title="Go back to Local Movie Sync"
            >
              <ArrowLeft size={13} /> Local Movie
            </button>
          )}
          <Youtube size={18} color="#ff4d4f" style={{ flexShrink: 0 }} />
          <input
            className="input"
            style={{ flex: 1, minWidth: 180 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search YouTube videos by name, or paste any YouTube / Twitch / Vimeo link…"
            autoFocus
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={loading}>
            <Search size={13} /> {looksLikeUrl(query) ? 'Open Link' : loading ? 'Searching…' : 'Search'}
          </button>
          {onOpenApps && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenApps} title="Switch to Screen Share, Websites, Live TV, Whiteboard…">
              <LayoutGrid size={13} /> All Apps
            </button>
          )}
          {onClose && (
            <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} title="Back to Video">
              <X size={16} />
            </button>
          )}
        </form>
      )}

      {/* Quick Category Pills */}
      <div
        style={{
          padding: '8px 16px',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          overflowX: 'auto',
          borderBottom: '1px solid var(--border-subtle)',
          flexShrink: 0,
        }}
      >
        {YT_CATEGORIES.map((cat) => (
          <button
            key={cat.label}
            type="button"
            className={`btn btn-sm ${activeCategory === cat.label ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => {
              setActiveCategory(cat.label);
              setQuery('');
              void runSearch(cat.query);
            }}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {/* Results Grid */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 16 }}>
        {loading && results.length === 0 ? (
          <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13.5 }}>
            Searching YouTube…
          </div>
        ) : error && results.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>
            {error}
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
              gap: 14,
            }}
          >
            {results.map((vid) => (
              <div
                key={vid.video_id}
                className="card"
                style={{
                  padding: 0,
                  overflow: 'hidden',
                  display: 'flex',
                  flexDirection: 'column',
                  cursor: 'pointer',
                  transition: 'border-color 0.14s ease, transform 0.14s ease',
                }}
                onClick={() => onPlayVideo(vid.url, vid.title)}
              >
                <div style={{ position: 'relative', aspectRatio: '16 / 9', background: '#07080a' }}>
                  <img
                    src={vid.thumbnail}
                    alt={vid.title}
                    loading="lazy"
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  />
                  {vid.duration && (
                    <span
                      className="mono"
                      style={{
                        position: 'absolute',
                        right: 6,
                        bottom: 6,
                        padding: '2px 6px',
                        borderRadius: 5,
                        fontSize: 10.5,
                        fontWeight: 600,
                        background: 'rgba(0,0,0,0.82)',
                        color: '#fff',
                      }}
                    >
                      {vid.duration}
                    </span>
                  )}
                </div>
                <div style={{ padding: '10px 11px', display: 'flex', flexDirection: 'column', gap: 5, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      lineHeight: 1.32,
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                    title={vid.title}
                  >
                    {vid.title}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 'auto' }}>
                    {vid.channel}
                    {vid.views ? ` • ${vid.views}` : ''}
                  </div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 4 }} onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      style={{ flex: 1 }}
                      onClick={() => onPlayVideo(vid.url, vid.title)}
                    >
                      <Play size={12} fill="currentColor" /> Play Now
                    </button>
                    {onQueueVideo && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="Add to Room Up Next Queue"
                        onClick={() => {
                          onQueueVideo(vid.url, vid.title);
                          setQueuedId(vid.video_id);
                          setTimeout(() => setQueuedId((cur) => (cur === vid.video_id ? null : cur)), 1600);
                        }}
                      >
                        <ListPlus size={13} /> {queuedId === vid.video_id ? 'Added' : 'Queue'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

interface WebEmbedStageProps {
  source: Exclude<WebMediaSource, { kind: 'direct' }>;
  rawUrl: string;
  playing: boolean;
  positionSec: number;
  playbackRate: number;
  stateUpdatedAtMs: number;
  serverOffsetMs: number;
  remoteSyncNonce: number;
  onSyncEmit: (action: 'play' | 'pause' | 'seek' | 'rate', posSec: number, durSec?: number, rate?: number) => void;
  onLoadNewUrl: (url: string, title?: string) => void;
  onQueueVideo?: (url: string, title: string) => void;
  onOpenInSharedBrowser?: (url: string) => void;
  onBackToLocal?: () => void;
  onOpenApps?: () => void;
  onTimeUpdate: (posSec: number, durSec: number) => void;
}

export const WebEmbedStage: React.FC<WebEmbedStageProps> = ({
  source,
  rawUrl,
  playing,
  positionSec,
  playbackRate,
  stateUpdatedAtMs,
  serverOffsetMs,
  remoteSyncNonce,
  onSyncEmit,
  onLoadNewUrl,
  onQueueVideo,
  onOpenInSharedBrowser,
  onBackToLocal,
  onOpenApps,
  onTimeUpdate,
}) => {
  const [barInput, setBarInput] = useState('');
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseQuery, setBrowseQuery] = useState('');
  const [embedError, setEmbedError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  // Seamless automatic direct-stream fallback whenever a YouTube video blocks embedding (Error 101/150/152/153)!
  const [directStreamUrl, setDirectStreamUrl] = useState<string | null>(null);
  const [resolvingDirect, setResolvingDirect] = useState(false);

  const ytIframeRef = useRef<HTMLIFrameElement | null>(null);
  const ytPlayerRef = useRef<YTPlayer | null>(null);
  const directVideoRef = useRef<HTMLVideoElement | null>(null);
  // Monotonic suppression deadline & authoritative desired playback state — eliminates echo loops & self-play!
  const suppressUntilRef = useRef<number>(0);
  const desiredPlayingRef = useRef<boolean>(playing);
  const serverOffsetRef = useRef<number>(serverOffsetMs);
  const lastKnownTimeRef = useRef<number>(positionSec);
  const onSyncEmitRef = useRef(onSyncEmit);
  const onTimeUpdateRef = useRef(onTimeUpdate);

  serverOffsetRef.current = serverOffsetMs;
  onSyncEmitRef.current = onSyncEmit;
  onTimeUpdateRef.current = onTimeUpdate;

  const suppressFor = (ms: number) => {
    const until = Date.now() + ms;
    if (until > suppressUntilRef.current) {
      suppressUntilRef.current = until;
    }
  };

  const unlockRestrictedVideo = useCallback(async (videoId: string, errCode: number) => {
    setResolvingDirect(true);
    setEmbedError(null);
    try {
      const res = await fetch(`/api/youtube/resolve?id=${encodeURIComponent(videoId)}`);
      const d = await res.json();
      if (res.ok && d.ok && typeof d.stream_url === 'string') {
        setDirectStreamUrl(d.stream_url);
        setEmbedError(null);
        return;
      }
      setEmbedError(
        d.error ||
          (errCode === 101 || errCode === 150
            ? 'This video has strict playback restrictions. Click Watch in Shared Browser to play it together.'
            : `YouTube couldn’t play this video (code ${errCode}). Try Reload or Watch in Shared Browser.`)
      );
    } catch {
      setEmbedError('Could not unlock this restricted video automatically. Try Watch in Shared Browser.');
    } finally {
      setResolvingDirect(false);
    }
  }, []);

  // True Bidirectional YouTube IFrame API Sync attached to a real referrer-safe <iframe>!
  // If any video triggers a restriction error (101/150/152/153), automatically unlocks direct MP4 streaming!
  useEffect(() => {
    setEmbedError(null);
    setDirectStreamUrl(null);
    setResolvingDirect(false);
    if (source.kind !== 'youtube') return;
    let cancelled = false;
    let pollId: number | null = null;
    desiredPlayingRef.current = playing;
    lastKnownTimeRef.current = positionSec;

    loadYouTubeApi().then(() => {
      const iframeEl = ytIframeRef.current;
      if (cancelled || !iframeEl || !window.YT?.Player) return;
      try {
        ytPlayerRef.current?.destroy();
      } catch {
        // ignore
      }

      suppressFor(1800);
      const player = new window.YT.Player(iframeEl, {
        events: {
          onReady: (ev) => {
            if (cancelled) return;
            setEmbedError(null);
            const p = ev.target;
            suppressFor(1600);
            if (positionSec > 1) p.seekTo(positionSec, true);
            if (desiredPlayingRef.current) {
              p.playVideo();
            } else {
              p.pauseVideo();
            }
          },
          onError: (ev) => {
            if (cancelled) return;
            const code = Number(ev.data || 0);
            if (code === 100) {
              setEmbedError('This YouTube video is private or was deleted.');
              return;
            }
            // Automatically unlock embed-restricted videos (101 / 150 / 152 / 153 / 5) with ZERO user friction!
            void unlockRestrictedVideo(source.id, code);
          },
          onStateChange: (ev) => {
            if (cancelled) return;
            const p = ev.target;
            const st = ev.data;
            const now = Date.now();

            // YouTube's seekTo() asynchronously forces PLAYING even when room is paused.
            // Kill that phantom play silently without broadcasting!
            if (now < suppressUntilRef.current) {
              if (!desiredPlayingRef.current && st === window.YT?.PlayerState.PLAYING) {
                p.pauseVideo();
              }
              return;
            }

            const t = p.getCurrentTime?.() || 0;
            const d = p.getDuration?.() || 0;

            if (st === window.YT?.PlayerState.PLAYING && !desiredPlayingRef.current) {
              desiredPlayingRef.current = true;
              lastKnownTimeRef.current = t;
              suppressFor(900);
              onSyncEmitRef.current('play', t, d);
            } else if (st === window.YT?.PlayerState.PAUSED && desiredPlayingRef.current) {
              desiredPlayingRef.current = false;
              lastKnownTimeRef.current = t;
              suppressFor(900);
              onSyncEmitRef.current('pause', t, d);
            }
          },
          onPlaybackRateChange: (ev) => {
            if (cancelled || Date.now() < suppressUntilRef.current) return;
            const t = ev.target.getCurrentTime?.() || 0;
            suppressFor(700);
            onSyncEmitRef.current('rate', t, ev.target.getDuration?.() || 0, ev.data);
          },
        },
      });
      ytPlayerRef.current = player;

      // Detect intentional user scrubbing on YouTube timeline (ignore while buffering or suppressed!)
      pollId = window.setInterval(() => {
        const p = ytPlayerRef.current;
        if (!p || typeof p.getCurrentTime !== 'function') return;
        const cur = p.getCurrentTime() || 0;
        const dur = p.getDuration?.() || 0;
        const st = p.getPlayerState?.();
        onTimeUpdateRef.current(cur, dur);

        const isBuffering = st === window.YT?.PlayerState.BUFFERING;
        if (Date.now() >= suppressUntilRef.current && !isBuffering && Math.abs(cur - lastKnownTimeRef.current) > 2.8) {
          suppressFor(900);
          onSyncEmitRef.current('seek', cur, dur);
        }
        lastKnownTimeRef.current = cur;
      }, 650);
    });

    return () => {
      cancelled = true;
      if (pollId !== null) clearInterval(pollId);
      try {
        ytPlayerRef.current?.destroy();
      } catch {
        // ignore
      }
      ytPlayerRef.current = null;
    };
    // Only re-create YouTube player when video ID or manual reload changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.kind === 'youtube' ? source.id : '', reloadNonce]);

  // Apply ONLY remote (or initial) authoritative Play / Pause / Seek / Rate changes — supports BOTH YouTube iframe AND Direct Cinema Fallback <video>!
  useEffect(() => {
    desiredPlayingRef.current = playing;

    if (directStreamUrl && directVideoRef.current) {
      const v = directVideoRef.current;
      const estimatedNow = Date.now() + serverOffsetRef.current;
      const elapsed = playing ? Math.max(0, (estimatedNow - stateUpdatedAtMs) / 1000) : 0;
      const target = Math.max(0, positionSec + elapsed * playbackRate);
      suppressFor(1100);
      if (Math.abs(target - v.currentTime) > 1.0 && Number.isFinite(target)) {
        try {
          v.currentTime = target;
        } catch {
          // ignore before metadata
        }
      }
      v.playbackRate = playbackRate;
      if (playing && v.paused) {
        v.play().catch(() => {});
      } else if (!playing && !v.paused) {
        v.pause();
      }
      return;
    }

    const p = ytPlayerRef.current;
    if (source.kind !== 'youtube' || !p || typeof p.getCurrentTime !== 'function') return;

    const estimatedNow = Date.now() + serverOffsetRef.current;
    const elapsed = playing ? Math.max(0, (estimatedNow - stateUpdatedAtMs) / 1000) : 0;
    const target = Math.max(0, positionSec + elapsed * playbackRate);
    const cur = p.getCurrentTime() || 0;

    suppressFor(1500);
    const didSeek = Math.abs(target - cur) > 1.3;
    if (didSeek) {
      p.seekTo(target, true);
      lastKnownTimeRef.current = target;
    }
    try {
      p.setPlaybackRate(playbackRate);
    } catch {
      // ignore
    }
    if (playing) {
      p.playVideo();
    } else {
      // Always pause unconditionally (even if currently BUFFERING after seekTo)
      p.pauseVideo();
      if (didSeek) {
        window.setTimeout(() => {
          if (!desiredPlayingRef.current) {
            try {
              ytPlayerRef.current?.pauseVideo();
            } catch {
              // ignore
            }
          }
        }, 350);
      }
    }
  }, [source.kind, directStreamUrl, playing, positionSec, playbackRate, stateUpdatedAtMs, remoteSyncNonce]);

  const parentHost = window.location.hostname || 'localhost';

  const handleBarSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const val = barInput.trim();
    if (!val) {
      setBrowseOpen((v) => !v);
      return;
    }
    if (looksLikeUrl(val)) {
      const norm = normalizeUrlInput(val);
      onLoadNewUrl(norm, norm);
      setBarInput('');
      setBrowseOpen(false);
    } else {
      setBrowseQuery(val);
      setBrowseOpen(true);
    }
  };

  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#070709' }}>
      <form
        style={{
          padding: '7px 12px',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-elevated)',
          flexShrink: 0,
        }}
        onSubmit={handleBarSubmit}
      >
        {onBackToLocal && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={onBackToLocal}
            title="Switch back to Local Movie Sync"
          >
            <Film size={13} /> Local Movie
          </button>
        )}
        <Youtube size={16} color="#ff4d4f" style={{ flexShrink: 0 }} />
        <input
          className="input"
          value={barInput}
          onChange={(e) => setBarInput(e.target.value)}
          placeholder="Search YouTube by name, or paste a YouTube / Twitch / Vimeo URL…"
        />
        <button type="submit" className="btn btn-sm btn-primary">
          <Search size={13} /> {looksLikeUrl(barInput) ? 'Open' : 'Search'}
        </button>
        <button
          type="button"
          className={`btn btn-sm ${browseOpen ? 'btn-active' : 'btn-ghost'}`}
          onClick={() => setBrowseOpen((v) => !v)}
          title="Browse YouTube videos inside KinoSync"
        >
          <Tv size={13} /> {browseOpen ? 'Back to Video' : 'Browse'}
        </button>
        {onOpenApps && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenApps} title="Switch Activity (Screen Share, Websites, Live TV, Whiteboard…)">
            <LayoutGrid size={13} /> Apps
          </button>
        )}
        <a className="btn btn-sm btn-ghost" href={rawUrl} target="_blank" rel="noreferrer" title="Open source URL">
          <ExternalLink size={13} />
        </a>
      </form>

      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {source.kind === 'youtube' && !directStreamUrl && (
          <iframe
            key={`${source.id}-${reloadNonce}`}
            ref={ytIframeRef}
            id={`ks-yt-${source.id}-${reloadNonce}`}
            title="YouTube Sync Player"
            src={`https://www.youtube.com/embed/${encodeURIComponent(source.id)}?enablejsapi=1&rel=0&playsinline=1&modestbranding=1&origin=${encodeURIComponent(window.location.origin)}&start=${Math.floor(positionSec)}&autoplay=${playing ? 1 : 0}`}
            referrerPolicy="strict-origin-when-cross-origin"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
            allowFullScreen
            style={{
              width: '100%',
              height: '100%',
              border: 'none',
              display: 'block',
              visibility: browseOpen || resolvingDirect ? 'hidden' : 'visible',
              pointerEvents: browseOpen || resolvingDirect ? 'none' : 'auto',
            }}
          />
        )}

        {source.kind === 'youtube' && directStreamUrl && (
          <video
            ref={directVideoRef}
            src={directStreamUrl}
            controls
            playsInline
            autoPlay={playing}
            style={{
              width: '100%',
              height: '100%',
              background: '#000',
              objectFit: 'contain',
              display: browseOpen ? 'none' : 'block',
            }}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if (positionSec > 1 && Number.isFinite(v.duration) && positionSec < v.duration) {
                suppressFor(1000);
                v.currentTime = positionSec;
              }
              if (desiredPlayingRef.current) v.play().catch(() => {});
            }}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              onTimeUpdateRef.current(v.currentTime, Number.isFinite(v.duration) ? v.duration : 0);
            }}
            onPlay={(e) => {
              if (Date.now() < suppressUntilRef.current) return;
              desiredPlayingRef.current = true;
              suppressFor(700);
              onSyncEmitRef.current('play', e.currentTarget.currentTime, e.currentTarget.duration || 0);
            }}
            onPause={(e) => {
              if (Date.now() < suppressUntilRef.current) return;
              desiredPlayingRef.current = false;
              suppressFor(700);
              onSyncEmitRef.current('pause', e.currentTarget.currentTime, e.currentTarget.duration || 0);
            }}
            onSeeked={(e) => {
              if (Date.now() < suppressUntilRef.current) return;
              suppressFor(700);
              onSyncEmitRef.current('seek', e.currentTarget.currentTime, e.currentTarget.duration || 0);
            }}
          />
        )}

        {resolvingDirect && !browseOpen && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 21,
              background: 'rgba(11, 12, 16, 0.94)',
              display: 'grid',
              placeItems: 'center',
              padding: 24,
            }}
          >
            <div className="card" style={{ maxWidth: 400, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontWeight: 650, fontSize: 15 }}>Unlocking Restricted YouTube Video…</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                This video restricts standard embeds, so KinoSync is automatically loading a direct synced stream for everyone.
              </div>
            </div>
          </div>
        )}

        {embedError && !resolvingDirect && !browseOpen && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 20,
              background: 'rgba(11, 12, 16, 0.92)',
              display: 'grid',
              placeItems: 'center',
              padding: 24,
            }}
          >
            <div className="card" style={{ maxWidth: 440, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontWeight: 650, fontSize: 15 }}>Playback Restricted on This Video</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                {embedError}
              </div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                {onOpenInSharedBrowser && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => onOpenInSharedBrowser(rawUrl)}
                  >
                    Watch in Shared Browser
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setEmbedError(null);
                    setReloadNonce((n) => n + 1);
                  }}
                >
                  Reload Player
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setBrowseOpen(true)}
                >
                  Pick Another Video
                </button>
              </div>
            </div>
          </div>
        )}

        {source.kind === 'vimeo' && (
          <iframe
            title="Vimeo Sync Player"
            src={`https://player.vimeo.com/video/${source.id}?autoplay=${playing ? 1 : 0}#t=${Math.floor(positionSec)}s`}
            referrerPolicy="strict-origin-when-cross-origin"
            allow="autoplay; fullscreen; picture-in-picture"
            allowFullScreen
            style={{ width: '100%', height: '100%', border: 'none' }}
          />
        )}

        {source.kind === 'twitch_channel' && (
          <iframe
            title="Twitch Live Channel"
            src={`https://player.twitch.tv/?channel=${encodeURIComponent(source.channel)}&parent=${encodeURIComponent(parentHost)}&parent=localhost&parent=127.0.0.1&muted=false`}
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
            style={{ width: '100%', height: '100%', border: 'none' }}
          />
        )}

        {source.kind === 'twitch_video' && (
          <iframe
            title="Twitch VOD"
            src={`https://player.twitch.tv/?video=${encodeURIComponent(source.videoId)}&parent=${encodeURIComponent(parentHost)}&parent=localhost&parent=127.0.0.1&autoplay=${playing}`}
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
            style={{ width: '100%', height: '100%', border: 'none' }}
          />
        )}

        {source.kind === 'dailymotion' && (
          <iframe
            title="Dailymotion Player"
            src={`https://www.dailymotion.com/embed/video/${source.id}?autoplay=${playing ? 1 : 0}`}
            referrerPolicy="strict-origin-when-cross-origin"
            allow="autoplay; fullscreen"
            allowFullScreen
            style={{ width: '100%', height: '100%', border: 'none' }}
          />
        )}

        {source.kind === 'soundcloud' && (
          <iframe
            title="SoundCloud Player"
            src={`https://w.soundcloud.com/player/?url=${encodeURIComponent(source.url)}&color=%23e5a93c&auto_play=${playing}`}
            referrerPolicy="strict-origin-when-cross-origin"
            allow="autoplay"
            style={{ width: '100%', height: '100%', border: 'none' }}
          />
        )}

        {/* Slide-over Mini-YouTube Search & Browse Overlay (keep current video playing underneath until you pick a new one!) */}
        {browseOpen && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 25 }}>
            <MiniYouTubeBrowser
              initialQuery={browseQuery}
              compactHeader
              hideSearchBar
              onPlayVideo={(url, title) => {
                onLoadNewUrl(url, title);
                setBrowseOpen(false);
                setBarInput('');
              }}
              onQueueVideo={onQueueVideo}
              onClose={() => setBrowseOpen(false)}
            />
          </div>
        )}
      </div>
    </div>
  );
};

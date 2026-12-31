import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  Check,
  ListPlus,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Settings2,
  Subtitles,
  X,
  Youtube,
} from 'lucide-react';
import { YtQualityOption } from '../types';
import { CinemaControlsHud } from './CinemaControlsHud';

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
  setVolume?: (vol: number) => void;
  mute?: () => void;
  unMute?: () => void;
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

export interface YouTubePlayerHandle {
  togglePlayPause: () => void;
  seekTo: (sec: number) => void;
  toggleMute: () => void;
  getCurrentTime: () => number;
}

export function looksLikeYouTubeUrl(input: string): boolean {
  const s = input.trim();
  return /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(s)
    || /^(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(s);
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();
  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(normalized);
    const host = u.hostname.toLowerCase();
    if (host.includes('youtu.be')) {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      return id || null;
    }
    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      if (u.pathname.startsWith('/shorts/') || u.pathname.startsWith('/embed/') || u.pathname.startsWith('/live/')) {
        return u.pathname.split('/')[2] || null;
      }
      return u.searchParams.get('v') || null;
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Retryable YouTube IFrame API Loader with 12s timeout:
 * Resets promise on failure so slow/flaky networks NEVER permanently poison YouTube!
 */
let ytApiPromise: Promise<void> | null = null;
function loadYouTubeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      ytApiPromise = null;
      reject(new Error('YouTube player script timed out'));
    }, 12_000);

    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timer);
      prev?.();
      resolve();
    };

    const existing = document.querySelector('script[data-ks-yt-api="1"]');
    if (existing) existing.remove();

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.dataset.ksYtApi = '1';
    script.onerror = () => {
      window.clearTimeout(timer);
      ytApiPromise = null;
      reject(new Error('YouTube script failed to load'));
    };
    document.head.appendChild(script);
  });
  return ytApiPromise;
}

const YT_CATEGORIES: { label: string; query: string }[] = [
  { label: 'Movie Trailers', query: 'official movie trailers 4k' },
  { label: 'Music', query: 'official music videos' },
  { label: 'Lofi & Chill', query: 'lofi hip hop chill beats' },
  { label: 'Comedy', query: 'stand up comedy clips' },
  { label: 'Documentaries', query: 'full documentary 4k nature space' },
  { label: 'Gaming', query: 'game trailers highlights 4k' },
  { label: 'Anime', query: 'anime official trailer 4k' },
];

export const MiniYouTubeBrowser: React.FC<{
  initialQuery?: string;
  onPlayVideo: (url: string, title: string) => void;
  onQueueVideo?: (url: string, title: string) => void;
  onClose?: () => void;
}> = ({ initialQuery = '', onPlayVideo, onQueueVideo, onClose }) => {
  const [query, setQuery] = useState(initialQuery);
  const [activeCategory, setActiveCategory] = useState(initialQuery ? '' : YT_CATEGORIES[0].label);
  const [loadingLabel, setLoadingLabel] = useState('');
  const [results, setResults] = useState<YouTubeSearchItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [queuedId, setQueuedId] = useState<string | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);

  const runSearch = useCallback(async (q: string, label?: string) => {
    searchAbortRef.current?.abort();
    const ctrl = new AbortController();
    searchAbortRef.current = ctrl;

    setLoading(true);
    setLoadingLabel(label || q);
    setError('');
    try {
      const res = await fetch(`/api/youtube/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal });
      const d = await res.json();
      if (ctrl.signal.aborted) return;
      if (Array.isArray(d.results) && d.results.length > 0) {
        setResults(d.results);
      } else {
        setResults([]);
        setError(d.error || 'No videos found — try another search or paste any YouTube link above.');
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return;
      setError('Could not reach YouTube search right now. You can still paste any YouTube URL above.');
    } finally {
      if (!ctrl.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void runSearch(initialQuery || YT_CATEGORIES[0].query, initialQuery || YT_CATEGORIES[0].label);
    return () => {
      searchAbortRef.current?.abort();
    };
  }, [initialQuery, runSearch]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const val = query.trim();
    if (!val) return;
    const vid = extractYouTubeVideoId(val);
    if (vid) {
      onPlayVideo(`https://www.youtube.com/watch?v=${vid}`, val);
      return;
    }
    setActiveCategory('');
    void runSearch(val, val);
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
      <form
        onSubmit={handleSubmit}
        style={{
          padding: '12px 16px',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-elevated)',
          flexShrink: 0,
        }}
      >
        <Youtube size={18} color="#ef5b5b" style={{ flexShrink: 0 }} />
        <div style={{ position: 'relative', flex: 1 }}>
          <input
            className="input"
            style={{ paddingRight: query ? 32 : 11 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search YouTube or paste any YouTube video link…"
            autoFocus
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              style={{
                position: 'absolute',
                right: 6,
                top: '50%',
                transform: 'translateY(-50%)',
                border: 'none',
                background: 'transparent',
                color: 'var(--text-muted)',
                display: 'grid',
                placeItems: 'center',
                padding: 4,
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
        <button type="submit" className="btn btn-sm btn-primary" disabled={!query.trim()}>
          {loading ? <Loader2 size={13} className="ks-spin" /> : <Search size={13} />}{' '}
          {looksLikeYouTubeUrl(query) ? 'Play Link' : loading ? 'Searching…' : 'Search'}
        </button>
        {onClose && (
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Back to video">
            <X size={16} />
          </button>
        )}
      </form>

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
        {YT_CATEGORIES.map((cat) => {
          const isActive = activeCategory === cat.label;
          return (
            <button
              key={cat.label}
              type="button"
              className={`btn btn-sm ${isActive ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => {
                setActiveCategory(cat.label);
                setQuery('');
                void runSearch(cat.query, cat.label);
              }}
            >
              {isActive && loading && <Loader2 size={12} className="ks-spin" />}
              {cat.label}
            </button>
          );
        })}
      </div>

      {/* Instant Slow-Internet Loading Bar & Status Strip */}
      {loading && <div className="yt-loading-bar" role="progressbar" aria-label="Searching YouTube" />}

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 16 }}>
        {loading ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--accent-hover)' }}>
              <Loader2 size={15} className="ks-spin" />
              <span>
                Searching YouTube for <strong>{loadingLabel || 'videos'}</strong>…
              </span>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                gap: 14,
              }}
            >
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="yt-skeleton-card">
                  <div className="yt-skeleton-shimmer" style={{ aspectRatio: '16 / 9', width: '100%' }} />
                  <div style={{ padding: '10px 11px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div className="yt-skeleton-shimmer" style={{ height: 13, width: '88%', borderRadius: 4 }} />
                    <div className="yt-skeleton-shimmer" style={{ height: 11, width: '55%', borderRadius: 4 }} />
                  </div>
                </div>
              ))}
            </div>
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
                  transition: 'border-color 0.14s ease',
                }}
                onClick={() => onPlayVideo(vid.url, vid.title)}
              >
                <div style={{ position: 'relative', aspectRatio: '16 / 9', background: '#07070a' }}>
                  <img
                    src={vid.thumbnail}
                    alt={vid.title}
                    width={320}
                    height={180}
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
                        background: 'rgba(0,0,0,0.84)',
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
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 'auto' }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {vid.channel}
                      {vid.views ? ` • ${vid.views}` : ''}
                    </span>
                    {onQueueVideo && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        title="Add to Up Next Queue"
                        onClick={(e) => {
                          e.stopPropagation();
                          onQueueVideo(vid.url, vid.title);
                          setQueuedId(vid.video_id);
                          setTimeout(() => setQueuedId((cur) => (cur === vid.video_id ? null : cur)), 1600);
                        }}
                      >
                        {queuedId === vid.video_id ? <Check size={13} color="var(--ok)" /> : <ListPlus size={13} />}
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

interface YouTubeSyncStageProps {
  videoId: string;
  playing: boolean;
  positionSec: number;
  durationSec: number;
  playbackRate: number;
  stateUpdatedAtMs: number;
  serverOffsetMs: number;
  remoteSyncNonce: number;
  canControl: boolean;
  subtitlesActive: boolean;
  houseLights: boolean;
  controlsVisible: boolean;
  subtitleTrackUrl?: string | null;
  onSyncEmit: (action: 'play' | 'pause' | 'seek' | 'rate', posSec: number, durSec?: number, rate?: number) => void;
  onBufferingChange: (buffering: boolean) => void;
  onLoadNewUrl: (url: string, title?: string) => void;
  onQueueVideo?: (url: string, title: string) => void;
  onOpenSubtitles: () => void;
  onToggleLights: () => void;
  onToggleFullscreen: () => void;
  onRequestPause: () => void;
  onEnded: () => void;
  onTimeUpdate: (posSec: number, durSec: number) => void;
}

/**
 * Dual-Engine Zero-Reload YouTube Sync Player:
 * - Engine A (`Auto`): Mounts an empty `<div ref={ytContainerRef} />` ONCE per videoId — NEVER mutates `iframe.src`!
 * - Engine B (`240p..1080p` or restricted-video fallback): Server-proxied progressive/DASH stream with
 *   unified KinoSync `CinemaControlsHud`, commit-on-release scrubbing, offset-aware seeking, and zero echo events on quality switch!
 */
export const YouTubeSyncStage = React.forwardRef<YouTubePlayerHandle, YouTubeSyncStageProps>(
  (
    {
      videoId,
      playing,
      positionSec,
      durationSec,
      playbackRate,
      stateUpdatedAtMs,
      serverOffsetMs,
      remoteSyncNonce,
      canControl,
      subtitlesActive,
      houseLights,
      controlsVisible,
      subtitleTrackUrl,
      onSyncEmit,
      onBufferingChange,
      onLoadNewUrl,
      onQueueVideo,
      onOpenSubtitles,
      onToggleLights,
      onToggleFullscreen,
      onRequestPause,
      onEnded,
      onTimeUpdate,
    },
    ref
  ) => {
    const [selectedQuality, setSelectedQuality] = useState<string>('auto');
    const [qualities, setQualities] = useState<YtQualityOption[]>([]);
    const [videoDuration, setVideoDuration] = useState<number>(durationSec);
    const [isLive, setIsLive] = useState(false);
    const [streamStartOffset, setStreamStartOffset] = useState<number>(0);
    const [dashSeekNonce, setDashSeekNonce] = useState<number>(0);
    const [switchingQualityLabel, setSwitchingQualityLabel] = useState<string | null>(null);
    const [showQualityMenu, setShowQualityMenu] = useState(false);
    const [browseOpen, setBrowseOpen] = useState(false);
    const [embedError, setEmbedError] = useState<string | null>(null);
    const [reloadNonce, setReloadNonce] = useState(0);
    const [currentTime, setCurrentTime] = useState(positionSec);
    const [volume, setVolume] = useState(1);
    const [muted, setMuted] = useState(false);

    const ytHostRef = useRef<HTMLDivElement | null>(null);
    const ytPlayerRef = useRef<YTPlayer | null>(null);
    const directVideoRef = useRef<HTMLVideoElement | null>(null);
    const suppressUntilRef = useRef<number>(0);
    const desiredPlayingRef = useRef<boolean>(playing);
    const positionRef = useRef<number>(positionSec);
    const playbackRateRef = useRef<number>(playbackRate);
    const stateUpdatedAtRef = useRef<number>(stateUpdatedAtMs);
    const serverOffsetRef = useRef<number>(serverOffsetMs);
    const lastKnownTimeRef = useRef<number>(positionSec);
    const streamOffsetRef = useRef<number>(0);
    const isLiveRef = useRef<boolean>(false);
    const bufferTimerRef = useRef<number | null>(null);
    const isReportingBufferRef = useRef<boolean>(false);
    const onSyncEmitRef = useRef(onSyncEmit);
    const onTimeUpdateRef = useRef(onTimeUpdate);
    const onBufferingRef = useRef(onBufferingChange);
    const onEndedRef = useRef(onEnded);

    desiredPlayingRef.current = playing;
    positionRef.current = positionSec;
    playbackRateRef.current = playbackRate;
    stateUpdatedAtRef.current = stateUpdatedAtMs;
    serverOffsetRef.current = serverOffsetMs;
    streamOffsetRef.current = streamStartOffset;
    isLiveRef.current = isLive;
    onSyncEmitRef.current = onSyncEmit;
    onTimeUpdateRef.current = onTimeUpdate;
    onBufferingRef.current = onBufferingChange;
    onEndedRef.current = onEnded;

    const suppressFor = (ms: number) => {
      const until = Date.now() + ms;
      if (until > suppressUntilRef.current) suppressUntilRef.current = until;
    };

    const computeAuthoritativeTarget = useCallback(() => {
      if (isLiveRef.current) return 0;
      const estimatedNow = Date.now() + serverOffsetRef.current;
      const elapsed = desiredPlayingRef.current
        ? Math.max(0, (estimatedNow - stateUpdatedAtRef.current) / 1000)
        : 0;
      return Math.max(0, positionRef.current + elapsed * playbackRateRef.current);
    }, []);

    const selectedQualityObj = qualities.find((q) => q.id === selectedQuality) || null;
    const isDashStream = Boolean(selectedQualityObj && selectedQualityObj.mode !== 'progressive');

    const getEffectiveCurrentTime = useCallback(() => {
      if (selectedQuality !== 'auto' && directVideoRef.current) {
        return (isDashStream ? streamOffsetRef.current : 0) + (directVideoRef.current.currentTime || 0);
      }
      if (ytPlayerRef.current && typeof ytPlayerRef.current.getCurrentTime === 'function') {
        return ytPlayerRef.current.getCurrentTime() || 0;
      }
      return lastKnownTimeRef.current;
    }, [selectedQuality, isDashStream]);

    const signalBuffering = useCallback((waiting: boolean) => {
      if (bufferTimerRef.current) {
        window.clearTimeout(bufferTimerRef.current);
        bufferTimerRef.current = null;
      }
      if (waiting) {
        bufferTimerRef.current = window.setTimeout(() => {
          if (!isReportingBufferRef.current) {
            isReportingBufferRef.current = true;
            onBufferingRef.current(true);
          }
        }, 900);
      } else if (isReportingBufferRef.current) {
        isReportingBufferRef.current = false;
        onBufferingRef.current(false);
      }
    }, []);

    // Fetch available resolutions & duration via `/api/youtube/info` on video change!
    useEffect(() => {
      setSelectedQuality('auto');
      setQualities([]);
      setEmbedError(null);
      setSwitchingQualityLabel(null);
      setStreamStartOffset(0);
      setIsLive(false);

      let active = true;
      fetch(`/api/youtube/info?id=${encodeURIComponent(videoId)}`)
        .then((r) => r.json())
        .then((d) => {
          if (!active) return;
          if (Array.isArray(d.qualities)) setQualities(d.qualities as YtQualityOption[]);
          if (typeof d.duration_sec === 'number' && d.duration_sec > 0) setVideoDuration(d.duration_sec);
          setIsLive(Boolean(d.is_live));
        })
        .catch(() => {});

      return () => {
        active = false;
      };
    }, [videoId]);

    const triggerDashSeek = useCallback((sec: number) => {
      setStreamStartOffset(Math.max(0, Math.floor(sec)));
      setDashSeekNonce((n) => n + 1);
    }, []);

    // Seamless Zero-Echo Resolution Switch (Auto <-> 240p..1080p, or 720p <-> 240p)
    const handleSelectQuality = useCallback(
      (nextQ: string) => {
        setShowQualityMenu(false);
        if (nextQ === selectedQuality) return;
        const curPos = isLiveRef.current ? 0 : Math.floor(getEffectiveCurrentTime());
        suppressFor(2400);
        setEmbedError(null);
        setSwitchingQualityLabel(nextQ === 'auto' ? 'Switching to Auto…' : `Switching to ${nextQ}…`);
        if (nextQ === 'auto') {
          setStreamStartOffset(0);
        } else {
          triggerDashSeek(curPos);
        }
        setSelectedQuality(nextQ);
      },
      [selectedQuality, getEffectiveCurrentTime, triggerDashSeek]
    );

    const fallbackToDirectStream = useCallback(
      async (reasonErrCode?: number) => {
        suppressFor(2500);
        setSwitchingQualityLabel('Unlocking synced stream…');
        try {
          const res = await fetch(`/api/youtube/info?id=${encodeURIComponent(videoId)}`);
          const d = await res.json();
          const list = Array.isArray(d.qualities) ? (d.qualities as YtQualityOption[]) : [];
          if (list.length > 0) {
            setQualities(list);
            if (typeof d.duration_sec === 'number' && d.duration_sec > 0) setVideoDuration(d.duration_sec);
            setIsLive(Boolean(d.is_live));
            const preferred =
              list.find((q) => q.id === '720p') ||
              list.find((q) => q.id === '480p') ||
              list.find((q) => q.id === '360p') ||
              list[0];
            setStreamStartOffset(d.is_live ? 0 : Math.floor(computeAuthoritativeTarget()));
            setSelectedQuality(preferred.id);
            return;
          }
          setSwitchingQualityLabel(null);
          setEmbedError(
            d.error ||
              (reasonErrCode === 100
                ? 'This YouTube video is private or unavailable.'
                : 'YouTube restricted playback on this video. Pick another video or use Screen Share.')
          );
        } catch {
          setSwitchingQualityLabel(null);
          setEmbedError('Could not load this YouTube video. Try Reload or pick another video.');
        }
      },
      [videoId, computeAuthoritativeTarget]
    );

    // Engine A: Mount YouTube IFrame Player into an empty div ONCE per videoId — ZERO src reload bug!
    useEffect(() => {
      if (selectedQuality !== 'auto') return;
      let cancelled = false;
      let pollId: number | null = null;
      let readyTimeout: number | null = null;
      let gotReady = false;

      const hostEl = ytHostRef.current;
      if (!hostEl) return;
      hostEl.innerHTML = '';
      const mountNode = document.createElement('div');
      mountNode.style.width = '100%';
      mountNode.style.height = '100%';
      hostEl.appendChild(mountNode);

      loadYouTubeApi()
        .then(() => {
          if (cancelled || !window.YT?.Player) return;
          suppressFor(2000);
          const initialStart = isLiveRef.current ? 0 : Math.floor(computeAuthoritativeTarget());

          // If YT iframe never becomes ready within 14s on a slow/blocked link, auto-fallback to proxied stream!
          readyTimeout = window.setTimeout(() => {
            if (!cancelled && !gotReady) {
              void fallbackToDirectStream();
            }
          }, 14_000);

          const player = new window.YT.Player(mountNode, {
            videoId,
            width: '100%',
            height: '100%',
            playerVars: {
              enablejsapi: 1,
              rel: 0,
              playsinline: 1,
              modestbranding: 1,
              origin: window.location.origin,
              start: initialStart,
              autoplay: desiredPlayingRef.current ? 1 : 0,
            },
            events: {
              onReady: (ev) => {
                if (cancelled) return;
                gotReady = true;
                if (readyTimeout) window.clearTimeout(readyTimeout);
                setSwitchingQualityLabel(null);
                setEmbedError(null);
                const p = ev.target;
                const liveTarget = computeAuthoritativeTarget();
                suppressFor(1800);
                if (!isLiveRef.current && liveTarget > 1) {
                  p.seekTo(liveTarget, true);
                }
                if (desiredPlayingRef.current) p.playVideo();
                else p.pauseVideo();
              },
              onError: (ev) => {
                if (cancelled) return;
                if (readyTimeout) window.clearTimeout(readyTimeout);
                const code = Number(ev.data || 0);
                if (code === 100) {
                  setSwitchingQualityLabel(null);
                  setEmbedError('This YouTube video is private or was deleted.');
                  return;
                }
                void fallbackToDirectStream(code);
              },
              onStateChange: (ev) => {
                if (cancelled) return;
                const p = ev.target;
                const st = ev.data;
                const now = Date.now();

                if (st === window.YT?.PlayerState.BUFFERING) {
                  signalBuffering(true);
                  return;
                }
                if (st === window.YT?.PlayerState.PLAYING || st === window.YT?.PlayerState.PAUSED) {
                  signalBuffering(false);
                }
                if (st === window.YT?.PlayerState.ENDED) {
                  onEndedRef.current();
                  return;
                }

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

          // 1 Hz time update + user scrub detection + continuous drift correction for YouTube IFrame!
          pollId = window.setInterval(() => {
            const p = ytPlayerRef.current;
            if (!p || typeof p.getCurrentTime !== 'function') return;
            const cur = p.getCurrentTime() || 0;
            const dur = p.getDuration?.() || 0;
            const st = p.getPlayerState?.();
            setCurrentTime(cur);
            if (dur > 0) setVideoDuration(dur);
            onTimeUpdateRef.current(cur, dur);

            const isBuf = st === window.YT?.PlayerState.BUFFERING;
            if (Date.now() >= suppressUntilRef.current && !isBuf) {
              if (!isLiveRef.current && Math.abs(cur - lastKnownTimeRef.current) > 3.2) {
                suppressFor(950);
                onSyncEmitRef.current('seek', cur, dur);
              } else if (!isLiveRef.current && desiredPlayingRef.current && st === window.YT?.PlayerState.PLAYING) {
                const target = computeAuthoritativeTarget();
                if (Math.abs(target - cur) > 2.2) {
                  suppressFor(1200);
                  p.seekTo(target, true);
                  lastKnownTimeRef.current = target;
                  return;
                }
              }
            }
            lastKnownTimeRef.current = cur;
          }, 950);
        })
        .catch(() => {
          if (!cancelled) void fallbackToDirectStream();
        });

      return () => {
        cancelled = true;
        if (readyTimeout) window.clearTimeout(readyTimeout);
        if (pollId !== null) window.clearInterval(pollId);
        signalBuffering(false);
        try {
          ytPlayerRef.current?.destroy();
        } catch {
          // ignore
        }
        ytPlayerRef.current = null;
      };
    }, [videoId, selectedQuality, reloadNonce, computeAuthoritativeTarget, fallbackToDirectStream, signalBuffering]);

    // Engine B (Direct / DASH Proxied Stream): 1 Hz Drift Controller that ALWAYS restores playbackRate = 1.0!
    useEffect(() => {
      if (selectedQuality === 'auto') return;
      const timer = window.setInterval(() => {
        const v = directVideoRef.current;
        if (!v || !desiredPlayingRef.current || v.paused || isLiveRef.current) return;
        if (Date.now() < suppressUntilRef.current) return;
        const actual = (isDashStream ? streamOffsetRef.current : 0) + v.currentTime;
        const target = computeAuthoritativeTarget();
        const diff = target - actual;

        if (Math.abs(diff) <= 0.08) {
          if (v.playbackRate !== playbackRateRef.current) v.playbackRate = playbackRateRef.current;
        } else if (Math.abs(diff) <= 0.9) {
          v.playbackRate = Math.max(0.95, Math.min(1.05, playbackRateRef.current + (diff > 0 ? 0.03 : -0.03)));
        } else if (Math.abs(diff) > 1.8) {
          suppressFor(1500);
          if (isDashStream) {
            triggerDashSeek(target);
          } else {
            try {
              v.currentTime = target;
            } catch {
              // ignore
            }
          }
        }
      }, 1000);
      return () => window.clearInterval(timer);
    }, [selectedQuality, isDashStream, computeAuthoritativeTarget]);

    // Apply authoritative remote Play / Pause / Seek / Rate to active engine!
    useEffect(() => {
      const target = computeAuthoritativeTarget();

      if (selectedQuality !== 'auto' && directVideoRef.current) {
        const v = directVideoRef.current;
        suppressFor(1200);
        if (!isLiveRef.current) {
          const actual = (isDashStream ? streamOffsetRef.current : 0) + v.currentTime;
          if (Math.abs(target - actual) > 1.2) {
            if (isDashStream) {
              triggerDashSeek(target);
            } else {
              try {
                v.currentTime = target;
              } catch {
                // ignore
              }
            }
          }
        }
        v.playbackRate = playbackRate;
        if (playing && v.paused) v.play().catch(() => {});
        else if (!playing && !v.paused) v.pause();
        return;
      }

      const p = ytPlayerRef.current;
      if (selectedQuality !== 'auto' || !p || typeof p.getCurrentTime !== 'function') return;

      const cur = p.getCurrentTime() || 0;
      suppressFor(1600);
      const didSeek = !isLiveRef.current && Math.abs(target - cur) > 1.4;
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
    }, [selectedQuality, isDashStream, playing, positionSec, playbackRate, stateUpdatedAtMs, remoteSyncNonce, computeAuthoritativeTarget]);

    // Unified Imperative Controls for Keyboard Shortcuts (Space/K/J/L/Arrows/M)!
    const handleTogglePlay = useCallback(() => {
      if (selectedQuality !== 'auto' && directVideoRef.current) {
        const v = directVideoRef.current;
        const t = (isDashStream ? streamOffsetRef.current : 0) + v.currentTime;
        suppressFor(900);
        if (v.paused) {
          desiredPlayingRef.current = true;
          v.play().catch(() => {});
          onSyncEmitRef.current('play', t, videoDuration);
        } else {
          desiredPlayingRef.current = false;
          v.pause();
          onSyncEmitRef.current('pause', t, videoDuration);
        }
        return;
      }
      const p = ytPlayerRef.current;
      if (!p || typeof p.getCurrentTime !== 'function') return;
      const t = p.getCurrentTime() || 0;
      const d = p.getDuration?.() || videoDuration;
      suppressFor(950);
      if (desiredPlayingRef.current) {
        desiredPlayingRef.current = false;
        p.pauseVideo();
        onSyncEmitRef.current('pause', t, d);
      } else {
        desiredPlayingRef.current = true;
        p.playVideo();
        onSyncEmitRef.current('play', t, d);
      }
    }, [selectedQuality, isDashStream, videoDuration]);

    const handleCommitSeek = useCallback(
      (sec: number) => {
        if (isLiveRef.current) return;
        const clamped = Math.max(0, videoDuration > 0 ? Math.min(videoDuration, sec) : sec);
        suppressFor(1200);
        setCurrentTime(clamped);
        lastKnownTimeRef.current = clamped;

        if (selectedQuality !== 'auto') {
          if (isDashStream) {
            triggerDashSeek(clamped);
          } else if (directVideoRef.current) {
            directVideoRef.current.currentTime = clamped;
          }
        } else {
          ytPlayerRef.current?.seekTo(clamped, true);
        }
        onSyncEmitRef.current('seek', clamped, videoDuration);
      },
      [selectedQuality, isDashStream, videoDuration]
    );

    const handleToggleMute = useCallback(() => {
      setMuted((prev) => {
        const next = !prev;
        if (directVideoRef.current) directVideoRef.current.muted = next;
        if (ytPlayerRef.current) {
          if (next) ytPlayerRef.current.mute?.();
          else ytPlayerRef.current.unMute?.();
        }
        return next;
      });
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        togglePlayPause: handleTogglePlay,
        seekTo: handleCommitSeek,
        toggleMute: handleToggleMute,
        getCurrentTime: getEffectiveCurrentTime,
      }),
      [handleTogglePlay, handleCommitSeek, handleToggleMute, getEffectiveCurrentTime]
    );

    useEffect(() => {
      if (!showQualityMenu) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setShowQualityMenu(false);
      };
      // Also close if user clicks into the cross-origin YouTube iframe (which triggers window blur)
      const onBlur = () => setShowQualityMenu(false);
      window.addEventListener('keydown', onKey);
      window.addEventListener('blur', onBlur);
      return () => {
        window.removeEventListener('keydown', onKey);
        window.removeEventListener('blur', onBlur);
      };
    }, [showQualityMenu]);

    const proxiedSrc =
      selectedQuality !== 'auto'
        ? `/api/youtube/stream/${encodeURIComponent(videoId)}?q=${encodeURIComponent(selectedQuality)}${
            isDashStream && streamStartOffset > 0 ? `&start=${streamStartOffset}` : ''
          }`
        : '';

    const qualityButton = (
      <div style={{ position: 'relative' }}>
        <button
          type="button"
          className={`btn btn-sm ${selectedQuality !== 'auto' ? 'btn-active' : ''}`}
          onClick={() => setShowQualityMenu((v) => !v)}
          title="Pick your own video resolution (does not affect other viewers)"
        >
          <Settings2 size={13} /> {selectedQuality === 'auto' ? 'Auto' : selectedQuality}
        </button>
        {showQualityMenu && (
          <div
            style={{
              position: 'absolute',
              top: 'calc(100% + 6px)',
              right: 0,
              minWidth: 196,
              background: '#171722',
              border: '1px solid var(--border-strong)',
              borderRadius: 11,
              padding: 6,
              boxShadow: '0 16px 40px rgba(0,0,0,0.65)',
              zIndex: 92,
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            }}
          >
              <div style={{ fontSize: 10.5, fontWeight: 650, color: 'var(--text-muted)', padding: '4px 8px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                Your Video Quality
              </div>
              <button
                type="button"
                className={`btn btn-sm ${selectedQuality === 'auto' ? 'btn-active' : 'btn-ghost'}`}
                style={{ justifyContent: 'space-between' }}
                onClick={() => handleSelectQuality('auto')}
              >
                <span>Auto (YouTube)</span>
                {selectedQuality === 'auto' && <Check size={12} />}
              </button>
              {qualities.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  className={`btn btn-sm ${selectedQuality === q.id ? 'btn-active' : 'btn-ghost'}`}
                  style={{ justifyContent: 'space-between' }}
                  onClick={() => handleSelectQuality(q.id)}
                >
                  <span>{q.label}</span>
                  {selectedQuality === q.id && <Check size={12} />}
                </button>
              ))}
              {qualities.length === 0 && (
                <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '4px 8px' }}>
                  Loading quality options…
                </div>
              )}
            </div>
        )}
      </div>
    );

    return (
      <div style={{ width: '100%', height: '100%', position: 'relative', background: '#050507' }}>
        {/* Full-stage dismiss backdrop OUTSIDE .yt-floating-hud so backdrop-filter never traps it! */}
        {showQualityMenu && !browseOpen && (
          <div
            onClick={() => setShowQualityMenu(false)}
            style={{ position: 'absolute', inset: 0, zIndex: 24, background: 'transparent' }}
          />
        )}
        {/* Sleek Floating Top-Right YouTube Controls HUD (Zero Double-Header!) */}
        {!browseOpen && (
          <div
            className={`yt-floating-hud ${
              selectedQuality === 'auto'
                ? 'iframe-pinned'
                : controlsVisible || !playing || showQualityMenu
                  ? ''
                  : 'hidden'
            }`}
          >
            {qualityButton}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setBrowseOpen(true)}
              title="Search or switch YouTube video"
            >
              <Search size={13} /> Change Video
            </button>
            {selectedQuality === 'auto' && (
              <button
                type="button"
                className={`btn btn-sm ${subtitlesActive ? 'btn-active' : 'btn-ghost'}`}
                onClick={onOpenSubtitles}
                title="Shared Subtitles"
                aria-label="Subtitles"
              >
                <Subtitles size={13} />
              </button>
            )}
          </div>
        )}

        {/* Engine A: Fixed Zero-Reload YouTube IFrame Mount */}
        {selectedQuality === 'auto' && (
          <div
            ref={ytHostRef}
            style={{
              width: '100%',
              height: '100%',
              visibility: browseOpen ? 'hidden' : 'visible',
            }}
          />
        )}

        {/* Engine B: Server-Proxied Progressive / DASH Quality Stream with Unified Cinema HUD */}
        {selectedQuality !== 'auto' && (
          <>
            <video
              ref={directVideoRef}
              key={`${videoId}-${selectedQuality}-${isDashStream ? `${streamStartOffset}-${dashSeekNonce}` : 0}`}
              src={proxiedSrc}
              className="video-el"
              muted={muted}
              playsInline
              autoPlay={playing}
              onClick={handleTogglePlay}
              style={{ display: browseOpen ? 'none' : 'block' }}
              onLoadedMetadata={(e) => {
                setSwitchingQualityLabel(null);
                const v = e.currentTarget;
                v.volume = volume;
                if (!isDashStream && !isLiveRef.current) {
                  const target = computeAuthoritativeTarget();
                  if (target > 1 && Number.isFinite(v.duration) && target < v.duration) {
                    suppressFor(1200);
                    v.currentTime = target;
                  }
                  if (Number.isFinite(v.duration) && v.duration > 0) setVideoDuration(v.duration);
                }
                if (desiredPlayingRef.current) v.play().catch(() => {});
              }}
              onTimeUpdate={(e) => {
                const v = e.currentTarget;
                const eff = (isDashStream ? streamOffsetRef.current : 0) + v.currentTime;
                setCurrentTime(eff);
                const dur = isDashStream ? videoDuration : Number.isFinite(v.duration) ? v.duration : videoDuration;
                onTimeUpdateRef.current(eff, dur);
              }}
              onWaiting={() => signalBuffering(true)}
              onCanPlay={() => {
                setSwitchingQualityLabel(null);
                signalBuffering(false);
              }}
              onPlay={() => {
                if (Date.now() < suppressUntilRef.current) return;
                if (desiredPlayingRef.current) return;
                desiredPlayingRef.current = true;
                suppressFor(800);
                onSyncEmitRef.current('play', getEffectiveCurrentTime(), videoDuration);
              }}
              onPause={() => {
                if (Date.now() < suppressUntilRef.current) return;
                if (!desiredPlayingRef.current) return;
                desiredPlayingRef.current = false;
                suppressFor(800);
                onSyncEmitRef.current('pause', getEffectiveCurrentTime(), videoDuration);
              }}
              onEnded={() => onEndedRef.current()}
              onError={() => {
                setSwitchingQualityLabel(null);
                setEmbedError(`Could not stream ${selectedQuality}. Try switching to Auto or 360p.`);
              }}
            >
              {subtitleTrackUrl && <track kind="subtitles" src={subtitleTrackUrl} label="Room Subtitles" default />}
            </video>

            {!browseOpen && (
              <CinemaControlsHud
                visible={controlsVisible}
                playing={playing}
                currentTime={currentTime}
                duration={videoDuration}
                volume={volume}
                muted={muted}
                subtitlesActive={subtitlesActive}
                houseLights={houseLights}
                canControl={canControl}
                onTogglePlay={handleTogglePlay}
                onCommitSeek={handleCommitSeek}
                onVolumeChange={(vol) => {
                  setVolume(vol);
                  setMuted(vol === 0);
                  if (directVideoRef.current) directVideoRef.current.volume = vol;
                }}
                onToggleMute={handleToggleMute}
                onOpenSubtitles={onOpenSubtitles}
                onToggleLights={onToggleLights}
                onToggleFullscreen={onToggleFullscreen}
                onRequestPause={onRequestPause}
              />
            )}
          </>
        )}

        {/* Smooth Quality Switching Overlay */}
        {switchingQualityLabel && !browseOpen && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 21,
              background: 'rgba(10, 10, 14, 0.78)',
              display: 'grid',
              placeItems: 'center',
              pointerEvents: 'none',
            }}
          >
            <div className="pill pill-accent" style={{ padding: '8px 16px', fontSize: 13 }}>
              <Loader2 size={14} className="ks-spin" /> {switchingQualityLabel}
            </div>
          </div>
        )}

        {/* Friendly Error Recovery Overlay */}
        {embedError && !switchingQualityLabel && !browseOpen && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 22,
              background: 'rgba(10, 10, 14, 0.92)',
              display: 'grid',
              placeItems: 'center',
              padding: 24,
            }}
          >
            <div className="card" style={{ maxWidth: 420, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontWeight: 650, fontSize: 15 }}>Unable to Play This Video</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.45 }}>{embedError}</div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                {selectedQuality !== 'auto' && (
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => handleSelectQuality('auto')}>
                    Try Auto Mode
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
                  <RefreshCw size={13} /> Reload
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setBrowseOpen(true)}>
                  <Play size={13} /> Pick Another
                </button>
              </div>
            </div>
          </div>
        )}

        {/* On-Demand Search Overlay */}
        {browseOpen && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 26 }}>
            <MiniYouTubeBrowser
              onPlayVideo={(url, title) => {
                onLoadNewUrl(url, title);
                setBrowseOpen(false);
              }}
              onQueueVideo={onQueueVideo}
              onClose={() => setBrowseOpen(false)}
            />
          </div>
        )}
      </div>
    );
  }
);

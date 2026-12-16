import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Link2 } from 'lucide-react';

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          videoId: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (e: { target: YTPlayer }) => void;
            onStateChange?: (e: { data: number; target: YTPlayer }) => void;
            onPlaybackRateChange?: (e: { data: number; target: YTPlayer }) => void;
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

export type WebMediaSource =
  | { kind: 'youtube'; id: string }
  | { kind: 'vimeo'; id: string }
  | { kind: 'twitch_channel'; channel: string }
  | { kind: 'twitch_video'; videoId: string }
  | { kind: 'dailymotion'; id: string }
  | { kind: 'soundcloud'; url: string }
  | { kind: 'direct'; url: string };

export function parseWebMediaSource(rawUrl: string): WebMediaSource | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const u = new URL(rawUrl.trim());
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

interface WebEmbedStageProps {
  source: Exclude<WebMediaSource, { kind: 'direct' }>;
  rawUrl: string;
  playing: boolean;
  positionSec: number;
  playbackRate: number;
  stateUpdatedAtMs: number;
  serverOffsetMs: number;
  onSyncEmit: (action: 'play' | 'pause' | 'seek' | 'rate', posSec: number, durSec?: number, rate?: number) => void;
  onLoadNewUrl: (url: string) => void;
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
  onSyncEmit,
  onLoadNewUrl,
  onTimeUpdate,
}) => {
  const [urlBar, setUrlBar] = useState(rawUrl);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayer | null>(null);
  const suppressRef = useRef(false);
  const lastKnownTimeRef = useRef(0);

  useEffect(() => {
    setUrlBar(rawUrl);
  }, [rawUrl]);

  // True Bidirectional YouTube IFrame API Sync (Play / Pause / Seek / Speed)
  useEffect(() => {
    if (source.kind !== 'youtube') return;
    let cancelled = false;
    let pollId: number | null = null;

    loadYouTubeApi().then(() => {
      if (cancelled || !ytContainerRef.current || !window.YT?.Player) return;
      ytPlayerRef.current?.destroy();
      const mount = document.createElement('div');
      ytContainerRef.current.innerHTML = '';
      ytContainerRef.current.appendChild(mount);

      const player = new window.YT.Player(mount, {
        videoId: source.id,
        playerVars: {
          autoplay: playing ? 1 : 0,
          start: Math.floor(positionSec),
          rel: 0,
          modestbranding: 1,
          enablejsapi: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: (ev) => {
            if (cancelled) return;
            const p = ev.target;
            suppressRef.current = true;
            if (positionSec > 1) p.seekTo(positionSec, true);
            if (playing) p.playVideo();
            else p.pauseVideo();
            window.setTimeout(() => {
              suppressRef.current = false;
            }, 600);
          },
          onStateChange: (ev) => {
            if (cancelled || suppressRef.current) return;
            const p = ev.target;
            const t = p.getCurrentTime?.() || 0;
            const d = p.getDuration?.() || 0;
            const st = ev.data;
            if (st === window.YT?.PlayerState.PLAYING) {
              onSyncEmit('play', t, d);
            } else if (st === window.YT?.PlayerState.PAUSED) {
              onSyncEmit('pause', t, d);
            }
          },
          onPlaybackRateChange: (ev) => {
            if (cancelled || suppressRef.current) return;
            const t = ev.target.getCurrentTime?.() || 0;
            onSyncEmit('rate', t, ev.target.getDuration?.() || 0, ev.data);
          },
        },
      });
      ytPlayerRef.current = player;

      // Detect user scrubbing on YouTube progress bar & keep parent timecode synced
      pollId = window.setInterval(() => {
        const p = ytPlayerRef.current;
        if (!p || typeof p.getCurrentTime !== 'function') return;
        const cur = p.getCurrentTime() || 0;
        const dur = p.getDuration?.() || 0;
        onTimeUpdate(cur, dur);
        if (!suppressRef.current && Math.abs(cur - lastKnownTimeRef.current) > 2.2) {
          onSyncEmit('seek', cur, dur);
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
    // Only re-create YouTube player when video ID changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.kind === 'youtube' ? source.id : '']);

  // Apply incoming remote Play / Pause / Seek / Rate to YouTube player cleanly
  useEffect(() => {
    const p = ytPlayerRef.current;
    if (source.kind !== 'youtube' || !p || typeof p.getCurrentTime !== 'function') return;

    const estimatedNow = Date.now() + serverOffsetMs;
    const elapsed = playing ? Math.max(0, (estimatedNow - stateUpdatedAtMs) / 1000) : 0;
    const target = Math.max(0, positionSec + elapsed * playbackRate);
    const cur = p.getCurrentTime() || 0;

    suppressRef.current = true;
    if (Math.abs(target - cur) > 1.2) {
      p.seekTo(target, true);
      lastKnownTimeRef.current = target;
    }
    try {
      p.setPlaybackRate(playbackRate);
    } catch {
      // ignore
    }
    const state = p.getPlayerState?.();
    if (playing && state !== window.YT?.PlayerState.PLAYING) {
      p.playVideo();
    } else if (!playing && state === window.YT?.PlayerState.PLAYING) {
      p.pauseVideo();
    }
    const tid = window.setTimeout(() => {
      suppressRef.current = false;
    }, 450);
    return () => clearTimeout(tid);
  }, [source.kind, playing, positionSec, playbackRate, stateUpdatedAtMs, serverOffsetMs]);

  const parentHost = window.location.hostname || 'localhost';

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
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (urlBar.trim()) onLoadNewUrl(urlBar.trim());
        }}
      >
        <Link2 size={14} color="var(--accent)" />
        <input
          className="input"
          value={urlBar}
          onChange={(e) => setUrlBar(e.target.value)}
          placeholder="Paste YouTube, Twitch, Vimeo, Dailymotion, SoundCloud, or direct MP4/WebM URL…"
        />
        <button type="submit" className="btn btn-sm btn-primary">
          Load
        </button>
        <a className="btn btn-sm btn-ghost" href={rawUrl} target="_blank" rel="noreferrer" title="Open source URL">
          <ExternalLink size={13} />
        </a>
      </form>

      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {source.kind === 'youtube' && (
          <div ref={ytContainerRef} style={{ width: '100%', height: '100%' }} />
        )}

        {source.kind === 'vimeo' && (
          <iframe
            title="Vimeo Sync Player"
            src={`https://player.vimeo.com/video/${source.id}?autoplay=${playing ? 1 : 0}#t=${Math.floor(positionSec)}s`}
            allow="autoplay; fullscreen; picture-in-picture"
            style={{ width: '100%', height: '100%', border: 'none' }}
          />
        )}

        {source.kind === 'twitch_channel' && (
          <iframe
            title="Twitch Live"
            src={`https://player.twitch.tv/?channel=${encodeURIComponent(source.channel)}&parent=${encodeURIComponent(parentHost)}`}
            allowFullScreen
            style={{ width: '100%', height: '100%', border: 'none' }}
          />
        )}

        {source.kind === 'twitch_video' && (
          <iframe
            title="Twitch VOD"
            src={`https://player.twitch.tv/?video=${encodeURIComponent(source.videoId)}&parent=${encodeURIComponent(parentHost)}`}
            allowFullScreen
            style={{ width: '100%', height: '100%', border: 'none' }}
          />
        )}

        {source.kind === 'dailymotion' && (
          <iframe
            title="Dailymotion"
            src={`https://www.dailymotion.com/embed/video/${encodeURIComponent(source.id)}?autoplay=${playing ? 1 : 0}&start=${Math.floor(positionSec)}`}
            allow="autoplay; fullscreen"
            style={{ width: '100%', height: '100%', border: 'none' }}
          />
        )}

        {source.kind === 'soundcloud' && (
          <div style={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center', padding: 24 }}>
            <iframe
              title="SoundCloud"
              src={`https://w.soundcloud.com/player/?url=${encodeURIComponent(source.url)}&color=%23e5a93c&auto_play=${playing}`}
              style={{ width: 'min(760px, 100%)', height: 220, border: 'none', borderRadius: 12 }}
            />
          </div>
        )}
      </div>
    </div>
  );
};

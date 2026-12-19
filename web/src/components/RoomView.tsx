import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Cast,
  CheckCircle2,
  Coffee,
  Columns,
  Film,
  FolderOpen,
  Hand,
  LayoutGrid,
  Maximize,
  Monitor,
  Music,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  PenTool,
  Play,
  Radio,
  Settings,
  Share2,
  SkipBack,
  SkipForward,
  Sparkles,
  Subtitles,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  Youtube,
  Crosshair,
} from 'lucide-react';
import {
  BookmarkEntry,
  ChatRecord,
  formatBytes,
  formatTimecode,
  QueueItemRecord,
  RoomDropFile,
  RoomSnapshot,
  SavedProfile,
  ServerStatus,
  WatchHistoryEntry,
  WhiteboardStroke,
} from '../types';
import { appendBounded, ResourceDisposer } from '../lib/resourceDisposer';
import { computePartialFileHash, detectBrowserAudioSupport } from '../lib/fileFingerprint';
import { findActiveCue, parseWebVttCues } from '../lib/subtitles';
import { AmbienceKind, SoundEngine } from '../lib/soundEngine';
import { PeerMediaState, WebRtcMesh } from '../lib/webrtcMesh';
import { SeatsBar } from './SeatsBar';
import { SocialSidebar } from './SocialSidebar';
import { AppLauncherModal, InviteModal, RoomSettingsModal, SubtitleModal } from './AppModals';
import { MovieTransferModal } from './MovieTransferModal';
import { QuickGuideModal } from './OnboardingGuide';
import { MiniYouTubeBrowser, parseWebMediaSource, WebEmbedStage } from './YouTubeSyncPlayer';
import { AvatarPicker, SignalBars, UserAvatar } from './Avatars';
import {
  CoworkingStage,
  FileDropPresenter,
  IptvControlsOverlay,
  VirtualBrowserStage,
  WhiteboardCanvas,
} from './StageApps';

interface RoomViewProps {
  slug: string;
  initialPassword?: string;
  userId: string;
  displayName: string;
  avatarColor: string;
  avatarUrl: string;
  statusText: string;
  profileRestored: boolean;
  savedProfiles: SavedProfile[];
  status: ServerStatus | null;
  onUpdateProfile: (name: string, color: string, avatarUrl?: string, statusText?: string) => void;
  onRestoreProfile: (prof: SavedProfile) => void;
  onForgetProfile: (userId: string) => void;
  onExitLobby: () => void;
}

interface ToastItem {
  id: number;
  text: string;
  level: 'info' | 'ok' | 'warn' | 'error';
}

interface LaserDot {
  userId: string;
  name: string;
  color: string;
  x: number;
  y: number;
}

export const RoomView: React.FC<RoomViewProps> = ({
  slug,
  initialPassword,
  userId,
  displayName,
  avatarColor,
  avatarUrl,
  statusText,
  profileRestored,
  savedProfiles,
  status,
  onUpdateProfile,
  onRestoreProfile,
  onForgetProfile,
  onExitLobby,
}) => {
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [isLocalHost, setIsLocalHost] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [reconnectNowTick, setReconnectNowTick] = useState(0);
  const [p2pFailoverActive, setP2pFailoverActive] = useState(false);
  const [tunnelUrl, setTunnelUrl] = useState<string | null>(status?.tunnel_url || null);
  const [passwordGate, setPasswordGate] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState(initialPassword || '');
  const [submittedPassword, setSubmittedPassword] = useState(initialPassword || '');
  const [knockWaiting, setKnockWaiting] = useState(false);
  const [kickedMsg, setKickedMsg] = useState<string | null>(null);

  // Social & Room State
  const [messages, setMessages] = useState<ChatRecord[]>([]);
  const [queue, setQueue] = useState<QueueItemRecord[]>([]);
  const [drops, setDrops] = useState<RoomDropFile[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [reactions, setReactions] = useState<{ id: number; text: string }[]>([]);
  const [resumeBanner, setResumeBanner] = useState<WatchHistoryEntry | null>(null);

  // Local Twin-Play File State
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);
  const [localFileName, setLocalFileName] = useState<string | null>(null);
  const [localAudioWarning, setLocalAudioWarning] = useState<string | null>(null);
  const [useHostRemux, setUseHostRemux] = useState(false);
  const [libraryMovies, setLibraryMovies] = useState<{ file_name: string; path: string; size_bytes: number }[]>([]);
  const [libraryFolder, setLibraryFolder] = useState<string>('~/KinoSync Movies');
  const [dragOver, setDragOver] = useState(false);
  const [webUrlInput, setWebUrlInput] = useState('');

  // Player & Sync State
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [driftMs, setDriftMs] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [isStackedLayout, setIsStackedLayout] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(max-width: 860px), (orientation: portrait) and (max-width: 1024px)').matches
      : false
  );
  const [mobileStagePct, setMobileStagePct] = useState<number>(() => {
    const saved = Number(localStorage.getItem('kinosync_mobile_split_pct'));
    return Number.isFinite(saved) && saved >= 28 && saved <= 86 ? saved : 58;
  });
  const [draggingSplit, setDraggingSplit] = useState(false);
  const roomBodyRef = useRef<HTMLDivElement | null>(null);
  const [stageLayout, setStageLayout] = useState<'cinema' | 'couch'>('cinema');
  const [houseLights, setHouseLights] = useState(true);
  const [telestratorOn, setTelestratorOn] = useState(false);
  const [laserOn, setLaserOn] = useState(false);
  const [remoteLasers, setRemoteLasers] = useState<Record<string, LaserDot>>({});

  // Voice / Cam / Soundboard State
  const [micMuted, setMicMuted] = useState(true);
  const [camOn, setCamOn] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [spatialAudio, setSpatialAudio] = useState(true);
  const [autoDucking, setAutoDucking] = useState(true);
  const [mirrorCam, setMirrorCam] = useState(true);
  const [lowLightBoost, setLowLightBoost] = useState(false);
  const [soundboardVol, setSoundboardVol] = useState(0.7);
  const [ambience, setAmbience] = useState<Record<AmbienceKind, number>>({
    rain: 0,
    fireplace: 0,
    projector: 0,
    cafe: 0,
  });
  const [peerStates, setPeerStates] = useState<Record<string, PeerMediaState>>({});
  const [localAvStream, setLocalAvStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);

  // Virtual Browser Frame
  const [vbFrame, setVbFrame] = useState('');
  const [vbUrl, setVbUrl] = useState('');
  const [vbShield, setVbShield] = useState(false);

  // Modals
  const [showAppLauncher, setShowAppLauncher] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSubtitles, setShowSubtitles] = useState(false);
  const [showMovieTransfer, setShowMovieTransfer] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(
    () => !profileRestored && !localStorage.getItem('kinosync_name_set')
  );
  const manualProfileOpenRef = useRef(false);
  const [nickDraft, setNickDraft] = useState(displayName);
  const [colorDraft, setColorDraft] = useState(avatarColor);
  const [avatarDraft, setAvatarDraft] = useState(avatarUrl);
  const [statusDraft, setStatusDraft] = useState(statusText);

  // If App auto-restored the user's saved profile from server right after mount, dismiss the initial welcome prompt automatically!
  useEffect(() => {
    if (profileRestored && !manualProfileOpenRef.current) {
      setShowProfileModal(false);
    }
  }, [profileRestored]);
  const [streamQuality, setStreamQuality] = useState<'native' | 'high' | 'smooth'>('native');
  const [bufferedAheadSec, setBufferedAheadSec] = useState(0);
  const [remoteSyncNonce, setRemoteSyncNonce] = useState(0);

  // Refs for deterministic cleanup & zero-re-render sync math
  const wsRef = useRef<WebSocket | null>(null);
  const meshRef = useRef<WebRtcMesh | null>(null);
  const disposerRef = useRef<ResourceDisposer>(new ResourceDisposer());
  const soundRef = useRef<SoundEngine>(new SoundEngine());
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<{ destroy: () => void } | null>(null);
  const serverOffsetMsRef = useRef(0);
  const lastRttRef = useRef(0);
  const suppressSyncUntilRef = useRef(0);
  const idleTimerRef = useRef<number | null>(null);
  const duckedRef = useRef(false);
  const baseVolumeRef = useRef(1);
  const autoDuckRef = useRef(true);
  const roomRef = useRef<RoomSnapshot | null>(null);
  const displayNameRef = useRef(displayName);
  const avatarColorRef = useRef(avatarColor);
  const avatarUrlRef = useRef(avatarUrl);
  const wasConnectedRef = useRef(false);
  roomRef.current = room;
  displayNameRef.current = displayName;
  avatarColorRef.current = avatarColor;
  avatarUrlRef.current = avatarUrl;
  baseVolumeRef.current = volume;
  autoDuckRef.current = autoDucking;

  // Unlock Web Audio engine on the very first user tap/click/keypress so sound effects & ambience NEVER stay silent!
  useEffect(() => {
    const unlockAudio = () => {
      soundRef.current.unlock();
    };
    window.addEventListener('pointerdown', unlockAudio, { passive: true });
    window.addEventListener('keydown', unlockAudio, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
  }, []);

  const pushToast = useCallback((text: string, level: ToastItem['level'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => appendBounded(prev, { id, text, level }, 4));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const pushReaction = useCallback((emoji: string, from: string) => {
    const id = Date.now() + Math.random();
    setReactions((prev) => appendBounded(prev, { id, text: `${emoji} ${from}` }, 20));
    window.setTimeout(() => {
      setReactions((prev) => prev.filter((r) => r.id !== id));
    }, 2600);
  }, []);

  // Send over WebSocket, OR seamlessly failover to Direct WebRTC P2P DataChannel if tunnel dropped!
  const sendEvent = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return;
    }
    if (meshRef.current?.hasOpenP2PChannel()) {
      const sent = meshRef.current.broadcastP2P({ p2p_failover: true, ...payload });
      if (sent) setP2pFailoverActive(true);
    }
  }, []);

  // Apply authoritative remote playback state to local <video> with smooth drift correction
  const applyRemotePlayback = useCallback(
    (playing: boolean, positionSec: number, playbackRate: number, serverTimeMs: number, forceHardSeek = false) => {
      const v = videoRef.current;
      if (!v || !v.src) return;

      const estimatedServerNow = Date.now() + serverOffsetMsRef.current;
      const elapsed = playing ? Math.max(0, (estimatedServerNow - serverTimeMs) / 1000) : 0;
      const targetPos = Math.max(0, positionSec + elapsed * playbackRate);
      const diff = targetPos - v.currentTime;
      setDriftMs(Math.round(diff * 1000));

      const until = Date.now() + 1000;
      if (until > suppressSyncUntilRef.current) suppressSyncUntilRef.current = until;
      if (forceHardSeek || Math.abs(diff) > 0.75) {
        if (Number.isFinite(targetPos) && (!v.duration || targetPos <= v.duration)) {
          v.currentTime = targetPos;
        }
        v.playbackRate = playbackRate;
      } else if (playing && Math.abs(diff) > 0.08) {
        // Gentle micro-drift rate bend (avoids jarring audio pops!)
        v.playbackRate = Math.max(0.95, Math.min(1.05, playbackRate + (diff > 0 ? 0.03 : -0.03)));
      } else {
        v.playbackRate = playbackRate;
      }

      if (playing && v.paused) {
        v.play()
          .then(() => setAutoplayBlocked(false))
          .catch(() => setAutoplayBlocked(true));
      } else if (!playing && !v.paused) {
        v.pause();
        setAutoplayBlocked(false);
      }
    },
    []
  );

  // Initialize WebRTC Mesh + Spatial Audio + Auto-Ducking + P2P Failover
  useEffect(() => {
    const mesh = new WebRtcMesh(userId, {
      sendSignal: (targetUserId, signal) => {
        sendEvent({ type: 'webrtc_signal', target_user_id: targetUserId, signal });
      },
      onPeerStateChange: (peers) => setPeerStates(peers),
      onVoiceActivity: (speaking) => {
        const v = videoRef.current;
        if (!v || !autoDuckRef.current) return;
        if (speaking && !duckedRef.current) {
          duckedRef.current = true;
          v.volume = Math.max(0.1, baseVolumeRef.current * 0.62);
        } else if (!speaking && duckedRef.current) {
          duckedRef.current = false;
          v.volume = baseVolumeRef.current;
        }
      },
      onP2PMessage: (_from, msg) => {
        // Handle P2P Tunnel-Drop Failover sync, chat & silent tunnel URL rotation!
        if (msg.type === 'sync_control' || msg.type === 'sync_event') {
          const action = String(msg.action || '');
          const pos = Number(msg.position_sec || 0);
          const rate = Number(msg.playback_rate || 1);
          const playing = action === 'play' ? true : action === 'pause' ? false : !!msg.playing;
          applyRemotePlayback(playing, pos, rate, Date.now() + serverOffsetMsRef.current, action === 'seek');
          pushToast(`Synced via Direct P2P (${action})`, 'ok');
        } else if (msg.type === 'tunnel_rotated' && typeof msg.new_url === 'string') {
          setTunnelUrl(msg.new_url);
          pushToast('Host tunnel refreshed automatically via P2P — zero interruption!', 'ok');
        }
      },
    });
    meshRef.current = mesh;

    return () => {
      mesh.dispose();
      meshRef.current = null;
      disposerRef.current.disposeAll();
      soundRef.current.dispose();
      hlsRef.current?.destroy();
    };
  }, [userId, sendEvent, applyRemotePlayback, pushToast]);

  // Connect WebSocket with automatic reconnect & NTP clock ping
  useEffect(() => {
    let cancelled = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let checkpointTimer: number | null = null;

    const connect = () => {
      if (cancelled) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const params = new URLSearchParams({
        user_id: userId,
        name: displayNameRef.current,
        color: avatarColorRef.current,
      });
      if (submittedPassword) params.set('password', submittedPassword);
      const url = `${proto}//${window.location.host}/ws/${encodeURIComponent(slug)}?${params.toString()}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        const hadConnectedBefore = wasConnectedRef.current;
        wasConnectedRef.current = true;
        setWsConnected(true);
        setReconnectAttempt(0);
        setP2pFailoverActive(false);
        setPasswordGate(null);
        if (hadConnectedBefore) {
          pushToast('Back online! Reconnected to the room.', 'ok');
        }
        ws.send(JSON.stringify({ type: 'ping', client_ts: Date.now(), last_rtt_ms: lastRttRef.current }));

        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', client_ts: Date.now(), last_rtt_ms: lastRttRef.current }));
          }
        }, 5000);

        checkpointTimer = window.setInterval(() => {
          const v = videoRef.current;
          if (v && !v.paused && v.currentTime > 2 && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'checkpoint', position_sec: v.currentTime }));
          }
        }, 3000);
      };

      ws.onmessage = (ev) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        const t = String(msg.type || '');

        if (t === 'pong') {
          const sent = Number(msg.client_ts || 0);
          const srv = Number(msg.server_ts || 0);
          const now = Date.now();
          const rtt = Math.max(1, now - sent);
          lastRttRef.current = rtt;
          serverOffsetMsRef.current = srv + rtt / 2 - now;
          setRoom((prev) =>
            prev
              ? {
                  ...prev,
                  participants: prev.participants.map((p) =>
                    p.user_id === userId ? { ...p, rtt_ms: rtt } : p
                  ),
                }
              : prev
          );
          return;
        }

        if (t === 'peer_rtt' && typeof msg.user_id === 'string') {
          const rtt = Number(msg.rtt_ms || 0);
          setRoom((prev) =>
            prev
              ? {
                  ...prev,
                  participants: prev.participants.map((p) =>
                    p.user_id === msg.user_id ? { ...p, rtt_ms: rtt } : p
                  ),
                }
              : prev
          );
          return;
        }

        if (t === 'welcome') {
          setKnockWaiting(false);
          setIsLocalHost(!!msg.is_local);
          const snap = msg.room as RoomSnapshot;
          setRoom(snap);
          setMessages(((msg.chat as ChatRecord[]) || []).slice(-250));
          setQueue((msg.queue as QueueItemRecord[]) || []);
          setDrops((msg.drops as RoomDropFile[]) || []);
          if (typeof msg.tunnel_url === 'string') setTunnelUrl(msg.tunnel_url);
          // Share our chosen avatar immediately so watchmates see it in seats, chat & people list
          if (avatarUrlRef.current && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'media_presence', avatar_data_url: avatarUrlRef.current }));
          }
          // Remember this room in localStorage so it never gets lost
          try {
            const raw = localStorage.getItem('kinosync_recent_rooms');
            const prev = raw ? (JSON.parse(raw) as Array<Record<string, unknown>>) : [];
            const url = window.location.href.split('?')[0];
            const key = url.replace(/\/$/, '').toLowerCase();
            const updated = [
              { key, name: snap.name, url, slug: snap.slug, lastVisited: Date.now() },
              ...prev.filter((r) => r.key !== key),
            ].slice(0, 12);
            localStorage.setItem('kinosync_recent_rooms', JSON.stringify(updated));
          } catch {
            // ignore storage errors
          }
          applyRemotePlayback(
            snap.media.playing,
            snap.media.position_sec,
            snap.media.playback_rate,
            snap.server_time_ms,
            true
          );
          // Connect WebRTC P2P mesh to peers already in room (deterministic initiator ordering)
          snap.participants.forEach((p) => {
            if (p.user_id !== userId) {
              void meshRef.current?.connectToPeer(p.user_id, userId > p.user_id);
            }
          });
          return;
        }

        if (t === 'room_state') {
          const snap = msg.room as RoomSnapshot;
          setRoom(snap);
          setVbShield(snap.media.vbrowser_privacy_shield);
          const seatPans: Record<string, number> = {};
          snap.participants.forEach((p) => {
            if (p.seat_index !== null) seatPans[p.user_id] = p.seat_index;
          });
          meshRef.current?.updateSeatPans(seatPans, snap.seat_count);
          return;
        }

        if (t === 'sync_event') {
          const playing = !!msg.playing;
          const pos = Number(msg.position_sec || 0);
          const rate = Number(msg.playback_rate || 1);
          const srvMs = Number(msg.server_time_ms || Date.now());
          const action = String(msg.action || '');
          setRoom((prev) =>
            prev
              ? {
                  ...prev,
                  media: {
                    ...prev.media,
                    playing,
                    position_sec: pos,
                    playback_rate: rate,
                    state_updated_at_ms: srvMs,
                  },
                }
              : prev
          );
          if (msg.actor_id !== userId) {
            setRemoteSyncNonce((n) => n + 1);
            applyRemotePlayback(playing, pos, rate, srvMs, action === 'seek');
            if (action === 'play' || action === 'pause') {
              pushToast(`${String(msg.actor)} ${action === 'play' ? 'resumed' : 'paused'} at ${formatTimecode(pos)}`);
            }
          }
          return;
        }

        if (t === 'partner_disconnected_pause') {
          const pos = Number(msg.position_sec || 0);
          applyRemotePlayback(false, pos, 1, Date.now(), true);
          pushToast(String(msg.message || 'Partner disconnected — auto-paused'), 'warn');
          return;
        }

        if (t === 'tunnel_rotated' && typeof msg.new_url === 'string') {
          setTunnelUrl(msg.new_url);
          meshRef.current?.broadcastP2P({ type: 'tunnel_rotated', new_url: msg.new_url });
          pushToast('Cloudflare tunnel refreshed with a new link.', 'ok');
          return;
        }

        if (t === 'resume_available' && msg.entry) {
          setResumeBanner(msg.entry as WatchHistoryEntry);
          return;
        }

        if (t === 'chat_message' && msg.message) {
          setMessages((prev) => appendBounded(prev, msg.message as ChatRecord, 250));
          return;
        }

        if (t === 'chat_cleared') {
          setMessages([]);
          return;
        }

        if (t === 'queue_updated') {
          setQueue((msg.queue as QueueItemRecord[]) || []);
          return;
        }

        if (t === 'room_drop_added' && msg.file) {
          setDrops((prev) => [msg.file as RoomDropFile, ...prev]);
          return;
        }

        if (t === 'reaction') {
          pushReaction(String(msg.emoji || '✨'), String(msg.from || ''));
          return;
        }

        if (t === 'soundboard_play') {
          const soundId = String(msg.sound_id || 'chime');
          if (msg.sender_id !== userId) {
            soundRef.current.playEffect(soundId);
          }
          pushToast(`${String(msg.from || 'Someone')} played ${soundId.replace('_', ' ')}`);
          return;
        }

        if (t === 'whiteboard_stroke' && msg.stroke) {
          setRoom((prev) =>
            prev
              ? { ...prev, whiteboard_strokes: appendBounded(prev.whiteboard_strokes, msg.stroke as WhiteboardStroke, 1200) }
              : prev
          );
          return;
        }

        if (t === 'laser_pointer') {
          const uid = String(msg.user_id || '');
          if (!msg.active) {
            setRemoteLasers((prev) => {
              const copy = { ...prev };
              delete copy[uid];
              return copy;
            });
          } else {
            setRemoteLasers((prev) => ({
              ...prev,
              [uid]: {
                userId: uid,
                name: String(msg.name || ''),
                color: String(msg.color || '#E5A93C'),
                x: Number(msg.x || 0),
                y: Number(msg.y || 0),
              },
            }));
          }
          return;
        }

        if (t === 'vbrowser_frame') {
          setVbFrame(String(msg.data_b64 || ''));
          setVbUrl(String(msg.url || ''));
          setVbShield(!!msg.privacy_shield);
          return;
        }

        if (t === 'subtitle_offset_updated') {
          const off = Number(msg.offset_sec || 0);
          setRoom((prev) => (prev ? { ...prev, media: { ...prev.media, subtitle_offset_sec: off } } : prev));
          return;
        }

        if (t === 'watchlist_updated' && typeof msg.markdown === 'string') {
          setRoom((prev) => (prev ? { ...prev, watchlist_md: String(msg.markdown) } : prev));
          return;
        }

        if (t === 'peer_joined' && typeof msg.user_id === 'string') {
          pushToast(`${String(msg.display_name)} joined the room`, 'ok');
          void meshRef.current?.connectToPeer(msg.user_id, userId > msg.user_id);
          return;
        }

        if (t === 'peer_left' && typeof msg.user_id === 'string') {
          meshRef.current?.disconnectPeer(msg.user_id);
          return;
        }

        if (t === 'webrtc_signal' && typeof msg.from_user_id === 'string') {
          void meshRef.current?.handleSignal(msg.from_user_id, (msg.signal as Record<string, unknown>) || {});
          return;
        }

        if (t === 'force_muted') {
          setMicMuted(true);
          void meshRef.current?.enableMicrophone(false);
          pushToast('A moderator muted your microphone.', 'warn');
          return;
        }

        if (t === 'pause_requested') {
          soundRef.current.playEffect('chime');
          pushToast(String(msg.message || 'Someone requested a pause'), 'warn');
          return;
        }

        if (t === 'knock_waiting') {
          setKnockWaiting(true);
          return;
        }

        if (t === 'knock_approved') {
          setKnockWaiting(false);
          ws.close();
          return;
        }

        if (t === 'knock_denied' || t === 'kicked' || t === 'error') {
          setKickedMsg(String(msg.message || 'Disconnected from room'));
          cancelled = true;
          ws.close();
          return;
        }

        if (t === 'toast') {
          pushToast(String(msg.message || ''), (msg.level as ToastItem['level']) || 'info');
        }
      };

      ws.onclose = async () => {
        setWsConnected(false);
        if (pingTimer) clearInterval(pingTimer);
        if (checkpointTimer) clearInterval(checkpointTimer);
        if (cancelled) return;

        // Check if room requires password before blindly reconnecting
        try {
          const check = await fetch(`/api/rooms/${encodeURIComponent(slug)}/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: submittedPassword || null }),
          });
          if (check.status === 401 || check.status === 429) {
            const d = await check.json().catch(() => ({}));
            setPasswordGate(d.error || 'This room requires a password / PIN.');
            return;
          }
        } catch {
          // tunnel restarting — P2P DataChannel keeps sync alive while WS retries!
        }

        if (meshRef.current?.hasOpenP2PChannel()) {
          setP2pFailoverActive(true);
        }
        setReconnectAttempt((n) => n + 1);
        reconnectTimer = window.setTimeout(connect, 2200);
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (checkpointTimer) clearInterval(checkpointTimer);
      wsRef.current?.close();
    };
  }, [slug, userId, submittedPassword, reconnectNowTick, applyRemotePlayback, pushToast, pushReaction]);

  // Load ~/KinoSync Movies library on Host computer for 1-click auto-match & fallback!
  const refreshMoviesFolder = useCallback(() => {
    fetch('/api/movies-folder')
      .then((r) => r.json())
      .then((d) => {
        if (d.folder) setLibraryFolder(d.folder);
        if (Array.isArray(d.files)) setLibraryMovies(d.files);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshMoviesFolder();
  }, [refreshMoviesFolder]);

  // Load bookmarks whenever media changes
  useEffect(() => {
    const key = room?.media.media_key;
    if (!key) return;
    fetch(`/api/bookmarks?media_key=${encodeURIComponent(key)}`)
      .then((r) => r.json())
      .then((d) => setBookmarks(d.bookmarks || []))
      .catch(() => {});
  }, [room?.media.media_key]);

  // Lazy-load HLS.js ONLY when IPTV / .m3u8 stream is active (Zero Idle RAM!)
  useEffect(() => {
    const url = room?.media.media_url;
    const app = room?.media.active_app;
    const video = videoRef.current;
    hlsRef.current?.destroy();
    hlsRef.current = null;

    if (!video || !url || (app !== 'iptv' && !url.includes('.m3u8'))) return;

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url;
      return;
    }

    let active = true;
    import('hls.js')
      .then(({ default: Hls }) => {
        if (!active || !videoRef.current) return;
        if (Hls.isSupported()) {
          const hls = new Hls({ maxBufferLength: 20, maxMaxBufferLength: 40 });
          hls.loadSource(url);
          hls.attachMedia(videoRef.current);
          hlsRef.current = hls;
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [room?.media.media_url, room?.media.active_app]);

  // Handle Twin-Play Local Movie File Load (Zero Copy, 192KB SHA-256 hash)
  const handleSelectLocalMovie = async (file: File) => {
    disposerRef.current.revokeBlobUrl(localVideoUrl);
    const url = disposerRef.current.createBlobUrl(file);
    setLocalVideoUrl(url);
    setLocalFileName(file.name);
    setLocalAudioWarning(null);
    setUseHostRemux(false);

    const fileHash = await computePartialFileHash(file);
    // Probe duration quickly via temporary metadata check once video loads
    const tempVid = document.createElement('video');
    tempVid.preload = 'metadata';
    tempVid.src = url;
    const probedDur: number = await new Promise((resolve) => {
      tempVid.onloadedmetadata = () => resolve(Number.isFinite(tempVid.duration) ? tempVid.duration : 0);
      tempVid.onerror = () => resolve(0);
      setTimeout(() => resolve(0), 2500);
    });
    tempVid.src = '';

    sendEvent({
      type: 'local_file_loaded',
      file_name: file.name,
      size_bytes: file.size,
      file_hash: fileHash,
      duration_sec: probedDur,
      has_audio: true,
    });
    pushToast(`Loaded local file: ${file.name} (${formatBytes(file.size)})`, 'ok');
  };

  // Synced Play / Pause / Seek triggers
  const emitSync = useCallback(
    (action: 'play' | 'pause' | 'seek' | 'rate', posSec?: number, rate?: number) => {
      const v = videoRef.current;
      const position = posSec !== undefined ? posSec : v ? v.currentTime : currentTime;
      const dur = v && Number.isFinite(v.duration) ? v.duration : duration;
      sendEvent({
        type: 'sync_control',
        action,
        position_sec: position,
        duration_sec: dur,
        playback_rate: rate,
      });
    },
    [currentTime, duration, sendEvent]
  );

  const togglePlayPause = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    // Suppress native onPlay/onPause echo and emit cleanly ONCE
    suppressSyncUntilRef.current = Date.now() + 800;
    if (v.paused) {
      v.play().catch(() => {});
      emitSync('play', v.currentTime);
    } else {
      v.pause();
      emitSync('pause', v.currentTime);
    }
  }, [emitSync]);

  const seekTo = useCallback(
    (sec: number) => {
      const v = videoRef.current;
      const clamped = Math.max(0, duration > 0 ? Math.min(duration, sec) : sec);
      suppressSyncUntilRef.current = Date.now() + 800;
      if (v) v.currentTime = clamped;
      setCurrentTime(clamped);
      emitSync('seek', clamped);
    },
    [duration, emitSync]
  );

  // Voice / Cam / 4K60 Screen Share Controls (with clear mobile permission guidance!)
  const explainMediaError = useCallback(
    (err: unknown, device: 'Microphone' | 'Camera' | 'Screen Share') => {
      if (!window.isSecureContext || !navigator.mediaDevices) {
        pushToast(
          `${device} needs an HTTPS link on mobile/browsers. Open the room using the Internet (HTTPS) invite link instead of http://.`,
          'warn'
        );
        return;
      }
      const name = (err as { name?: string })?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        pushToast(
          `${device} permission was blocked. Tap the lock/settings icon in your browser address bar to allow ${device.toLowerCase()}, then tap again.`,
          'warn'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        pushToast(`No ${device.toLowerCase()} detected on this device.`, 'error');
      } else if (name === 'NotReadableError') {
        pushToast(`${device} is currently being used by another app.`, 'warn');
      } else {
        pushToast(`Could not start ${device.toLowerCase()}. Please allow browser permission and try again.`, 'warn');
      }
    },
    [pushToast]
  );

  const toggleMic = useCallback(async () => {
    const nextMuted = !micMuted;
    if (!nextMuted && (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)) {
      explainMediaError(null, 'Microphone');
      return;
    }
    try {
      await meshRef.current?.enableMicrophone(!nextMuted);
      setLocalAvStream(meshRef.current?.getLocalStream() || null);
      setMicMuted(nextMuted);
      sendEvent({ type: 'media_presence', mic_muted: nextMuted });
      pushToast(nextMuted ? 'Microphone muted' : 'Microphone live', 'ok');
    } catch (err) {
      explainMediaError(err, 'Microphone');
    }
  }, [micMuted, sendEvent, pushToast, explainMediaError]);

  const toggleCam = useCallback(async () => {
    const nextOn = !camOn;
    if (nextOn && (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)) {
      explainMediaError(null, 'Camera');
      return;
    }
    try {
      await meshRef.current?.enableCamera(nextOn);
      setLocalAvStream(meshRef.current?.getLocalStream() || null);
      setCamOn(nextOn);
      sendEvent({ type: 'media_presence', cam_on: nextOn });
      pushToast(nextOn ? 'Camera turned on' : 'Camera turned off', 'ok');
    } catch (err) {
      explainMediaError(err, 'Camera');
    }
  }, [camOn, sendEvent, pushToast, explainMediaError]);

  const toggleScreenShare = async () => {
    if (screenSharing) {
      meshRef.current?.stopScreenShare();
      setLocalScreenStream(null);
      setScreenSharing(false);
      sendEvent({ type: 'media_presence', screen_sharing: false });
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      pushToast('Screen sharing is supported on desktop browsers (mobile browsers restrict system screen capture).', 'warn');
      return;
    }
    try {
      const s = await meshRef.current?.startScreenShare(true);
      if (s) {
        setLocalScreenStream(s);
        setScreenSharing(true);
        sendEvent({ type: 'switch_app', app: 'screen_share', title: `${displayName}'s Screen` });
        sendEvent({ type: 'media_presence', screen_sharing: true });
      }
    } catch (err) {
      explainMediaError(err, 'Screen Share');
    }
  };

  // Cinema Keyboard Shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'l') {
        e.preventDefault();
        seekTo((videoRef.current?.currentTime || currentTime) + 5);
      } else if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'j') {
        e.preventDefault();
        seekTo((videoRef.current?.currentTime || currentTime) - 5);
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (!document.fullscreenElement) stageRef.current?.requestFullscreen?.().catch(() => {});
        else document.exitFullscreen?.().catch(() => {});
      } else if (e.key.toLowerCase() === 'm') {
        setMuted((v) => !v);
      } else if (e.key.toLowerCase() === 'v') {
        void toggleMic();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (e.key.toLowerCase() === 'g' && room?.media.subtitle_vtt) {
        sendEvent({ type: 'subtitle_offset', offset_sec: +(room.media.subtitle_offset_sec - 0.1).toFixed(1) });
      } else if (e.key.toLowerCase() === 'h' && room?.media.subtitle_vtt) {
        sendEvent({ type: 'subtitle_offset', offset_sec: +(room.media.subtitle_offset_sec + 0.1).toFixed(1) });
      } else if (e.key.toLowerCase() === 'b' && room?.media.media_key) {
        fetch('/api/bookmarks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            media_key: room.media.media_key,
            title: room.media.title || 'Movie',
            position_sec: videoRef.current?.currentTime || currentTime,
            note: `Bookmarked scene @ ${formatTimecode(videoRef.current?.currentTime || currentTime)}`,
            author: displayName,
          }),
        })
          .then((r) => r.json())
          .then((d) => {
            if (d.bookmark) {
              setBookmarks((prev) => [...prev, d.bookmark]);
              pushToast(`Bookmarked @ ${formatTimecode(d.bookmark.position_sec)}`, 'ok');
            }
          })
          .catch(() => {});
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlayPause, seekTo, toggleMic, currentTime, room, displayName, sendEvent, pushToast]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    const mq = window.matchMedia('(max-width: 860px), (orientation: portrait) and (max-width: 1024px)');
    const onMq = () => setIsStackedLayout(mq.matches);
    onMq();
    mq.addEventListener?.('change', onMq);
    window.addEventListener('resize', onMq);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      mq.removeEventListener?.('change', onMq);
      window.removeEventListener('resize', onMq);
    };
  }, []);

  const updateMobileSplit = useCallback((pct: number) => {
    const clamped = Math.max(28, Math.min(86, Math.round(pct)));
    setMobileStagePct(clamped);
    try {
      localStorage.setItem('kinosync_mobile_split_pct', String(clamped));
    } catch {
      // ignore
    }
  }, []);

  const handleSplitPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement)?.closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingSplit(true);
  };

  const handleSplitPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingSplit || !roomBodyRef.current) return;
    const rect = roomBodyRef.current.getBoundingClientRect();
    if (rect.height <= 0) return;
    const pct = ((e.clientY - rect.top) / rect.height) * 100;
    updateMobileSplit(pct);
  };

  const handleSplitPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingSplit) return;
    setDraggingSplit(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  // Subtitle cues computation
  const parsedCues = useMemo(() => parseWebVttCues(room?.media.subtitle_vtt), [room?.media.subtitle_vtt]);
  const activeSubtitle = useMemo(
    () => findActiveCue(parsedCues, currentTime, room?.media.subtitle_offset_sec || 0),
    [parsedCues, currentTime, room?.media.subtitle_offset_sec]
  );

  // Compute active <video> src based on active app
  const activeApp = room?.media.active_app || 'twin_play';
  const hostToken = room?.media.host_media_token;
  const webSource = useMemo(
    () => (activeApp === 'web_player' || activeApp === 'jukebox' ? parseWebMediaSource(room?.media.media_url || '') : null),
    [activeApp, room?.media.media_url]
  );
  const embedSource = webSource && webSource.kind !== 'direct' ? webSource : null;

  const videoSrc = useMemo(() => {
    if (activeApp === 'twin_play') {
      if (useHostRemux && hostToken) {
        return `/media/${hostToken}/remux.mp4?start=${Math.floor(currentTime)}&quality=${streamQuality}`;
      }
      if (localVideoUrl) return localVideoUrl;
      if (isLocalHost && hostToken) {
        return room?.media.host_media_info?.needs_audio_remux || streamQuality !== 'native'
          ? `/media/${hostToken}/remux.mp4?quality=${streamQuality}`
          : `/media/${hostToken}/stream`;
      }
      return '';
    }
    if (activeApp === 'host_stream' && hostToken) {
      return useHostRemux || room?.media.host_media_info?.needs_audio_remux || streamQuality !== 'native'
        ? `/media/${hostToken}/remux.mp4?quality=${streamQuality}`
        : `/media/${hostToken}/stream`;
    }
    if ((activeApp === 'web_player' || activeApp === 'jukebox') && webSource?.kind === 'direct') {
      return webSource.url;
    }
    return '';
  }, [activeApp, useHostRemux, hostToken, localVideoUrl, isLocalHost, room?.media.host_media_info, webSource, streamQuality]);

  // Attach Screen Share stream if someone is sharing screen
  const activeScreenStream = useMemo(() => {
    if (localScreenStream) return localScreenStream;
    for (const p of Object.values(peerStates)) {
      if (p.screenStream) return p.screenStream;
    }
    return null;
  }, [localScreenStream, peerStates]);

  useEffect(() => {
    if (screenVideoRef.current && activeScreenStream) {
      screenVideoRef.current.srcObject = activeScreenStream;
    }
  }, [activeScreenStream]);

  // Countdown & Break timers
  const [tickNow, setTickNow] = useState(Date.now());
  useEffect(() => {
    if (!room?.countdown_ends_at_ms && !room?.break_ends_at_ms) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setTickNow(now);
      if (room?.countdown_ends_at_ms && now >= room.countdown_ends_at_ms && !room.media.playing) {
        setRoom((prev) => (prev ? { ...prev, countdown_ends_at_ms: null } : prev));
        if (isLocalHost || room.participants[0]?.user_id === userId) {
          emitSync('play');
        }
      }
    }, 250);
    return () => clearInterval(id);
  }, [room?.countdown_ends_at_ms, room?.break_ends_at_ms, room?.media.playing, isLocalHost, userId, emitSync]);

  const handleMouseMoveStage = () => {
    setControlsVisible(true);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(() => {
      if (roomRef.current?.media.playing) setControlsVisible(false);
    }, 2400);
  };

  // Password / Knock / Kick Gates
  if (kickedMsg) {
    return (
      <div className="modal-backdrop">
        <div className="modal-panel" style={{ maxWidth: 420, textAlign: 'center' }}>
          <AlertTriangle size={34} color="var(--danger)" style={{ margin: '0 auto' }} />
          <div style={{ fontWeight: 700, fontSize: 16 }}>{kickedMsg}</div>
          <button className="btn btn-primary" onClick={onExitLobby}>
            Back to Lobby
          </button>
        </div>
      </div>
    );
  }

  if (passwordGate) {
    return (
      <div className="modal-backdrop">
        <form
          className="modal-panel"
          style={{ maxWidth: 400 }}
          onSubmit={(e) => {
            e.preventDefault();
            setSubmittedPassword(passwordInput);
            setPasswordGate(null);
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 16 }}>Room Password Required</div>
          <div style={{ fontSize: 12, color: 'var(--warn)' }}>{passwordGate}</div>
          <input
            className="input"
            type="password"
            value={passwordInput}
            onChange={(e) => setPasswordInput(e.target.value)}
            placeholder="Enter room PIN / password…"
            autoFocus
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={onExitLobby}>
              Back
            </button>
            <button type="submit" className="btn btn-primary">
              Unlock Room
            </button>
          </div>
        </form>
      </div>
    );
  }

  if (knockWaiting) {
    return (
      <div className="modal-backdrop">
        <div className="modal-panel" style={{ maxWidth: 420, textAlign: 'center' }}>
          <Hand size={34} color="var(--accent)" style={{ margin: '0 auto' }} />
          <div style={{ fontWeight: 700, fontSize: 16 }}>Knocked on the Door…</div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Waiting for the host of <strong>{slug}</strong> to let you in.
          </div>
          <button className="btn" onClick={onExitLobby}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (!room) {
    return (
      <div style={{ height: '100%', display: 'grid', placeItems: 'center', padding: 20 }}>
        <div className="card" style={{ maxWidth: 400, width: '100%', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontWeight: 650, fontSize: 16 }}>Joining Screening Room…</div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Connecting securely to the host&apos;s room. If this takes more than a few seconds, ask the host to click <strong>Refresh Link</strong> or tap Retry below.
          </div>
          <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginTop: 4 }}>
            <button className="btn btn-sm btn-primary" onClick={() => window.location.reload()}>
              Retry Now
            </button>
            <button className="btn btn-sm" onClick={onExitLobby}>
              Back to Lobby
            </button>
          </div>
        </div>
      </div>
    );
  }

  const self = room.participants.find((p) => p.user_id === userId);
  const isMod = self?.role === 'host' || self?.role === 'mod' || isLocalHost;
  const isVideoStage = ['twin_play', 'host_stream', 'web_player', 'iptv', 'jukebox'].includes(activeApp) && !embedSource;
  const countdownSec = room.countdown_ends_at_ms
    ? Math.max(0, Math.ceil((room.countdown_ends_at_ms - tickNow) / 1000))
    : 0;
  const breakRemaining = room.break_ends_at_ms
    ? Math.max(0, Math.floor((room.break_ends_at_ms - tickNow) / 1000))
    : 0;

  return (
    <div className={`room-shell env-${room.environment} ${houseLights && room.media.playing ? 'house-lights-dim' : ''}`}>
      {/* Toast Stack */}
      <div className="toast-stack">
        {toasts.map((t) => (
          <div key={t.id} className="toast-item">
            {t.level === 'warn' && <AlertTriangle size={14} color="var(--warn)" />}
            {t.level === 'ok' && <CheckCircle2 size={14} color="var(--ok)" />}
            <span>{t.text}</span>
          </div>
        ))}
      </div>

      {/* Airy 48px Studio Top Bar (Zero Button-Box Spam) */}
      <header className="room-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
          <button className="btn btn-icon btn-ghost" onClick={onExitLobby} title="Back to Lobby">
            <ArrowLeft size={16} />
          </button>
          <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 9 }}>
            <span className="topbar-room-name" style={{ fontWeight: 600, fontSize: 13.5, letterSpacing: '-0.01em', whiteSpace: 'nowrap' }}>
              {room.name}
            </span>
            {wsConnected ? (
              <span
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-secondary)' }}
                className="mono"
                title="Online and synced with room"
              >
                <SignalBars rttMs={self?.rtt_ms || lastRttRef.current} online compact />
                {Math.abs(driftMs) > 0 ? `${Math.abs(driftMs)}ms` : 'Online'}
              </span>
            ) : p2pFailoverActive ? (
              <span
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: '#93c5fd' }}
                className="mono"
                title="Direct backup connection is keeping playback synced while reconnecting"
              >
                <span className="status-dot p2p" /> Backup Link
              </span>
            ) : (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: '#ff8085' }}>
                <SignalBars online={false} compact /> Reconnecting…
              </span>
            )}
          </div>
        </div>

        {/* Center Activity Switcher */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button className="btn btn-sm" onClick={() => setShowAppLauncher(true)} title="Switch Room Activity (Local Movie, YouTube, Screen Share, Websites, Whiteboard…)">
            <LayoutGrid size={13} />
            <span style={{ textTransform: 'capitalize' }}>{activeApp.replace('_', ' ')} ▾</span>
          </button>
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => setShowMovieTransfer(true)}
            title="Download Host's movie copy, send a movie file before watching, or pick Zero-Buffer quality"
          >
            <Film size={13} /> <span className="topbar-label-md">Transfer</span>
          </button>
          <button className="btn btn-sm btn-ghost" onClick={() => setShowSubtitles(true)} title="Shared Room Subtitles">
            <Subtitles size={13} /> <span className="topbar-label-md">{room.media.subtitle_name ? 'Subs On' : 'Subs'}</span>
          </button>
          <button
            className={`btn btn-sm ${showMoreMenu ? 'btn-active' : 'btn-ghost'}`}
            onClick={() => setShowMoreMenu((v) => !v)}
            title="Theater Tools (Break Timer, 3-2-1 Countdown, Couch Layout, Quick Guide)"
          >
            <Sparkles size={13} /> <span className="topbar-label-md">Tools</span>
          </button>
        </div>

        {/* Right Utility Actions */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <button className="btn btn-sm btn-primary" onClick={() => setShowInvite(true)}>
            <Share2 size={13} /> Invite
          </button>
          <span className="topbar-divider" />
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => {
              manualProfileOpenRef.current = true;
              setNickDraft(displayName);
              setColorDraft(avatarColor);
              setAvatarDraft(avatarUrl);
              setStatusDraft(statusText);
              setShowProfileModal(true);
            }}
            title="Edit your nickname, profile picture & status"
            style={{ gap: 7 }}
          >
            <UserAvatar name={displayName} color={avatarColor} avatarUrl={avatarUrl} size={20} />
            {displayName}
          </button>
          {isMod && (
            <button className="btn btn-icon btn-ghost" onClick={() => setShowSettings(true)} title="Room Settings">
              <Settings size={15} />
            </button>
          )}
          <button
            className="btn btn-icon btn-ghost"
            onClick={() => setSidebarOpen((v) => !v)}
            title="Toggle Sidebar (Tab)"
          >
            {sidebarOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
          </button>
        </div>
      </header>

      {showMoreMenu && (
        <>
          <div
            onClick={() => setShowMoreMenu(false)}
            style={{ position: 'fixed', inset: 0, zIndex: 84, background: 'transparent' }}
          />
          <div className="popover-menu" style={{ position: 'fixed', top: 52, right: 16, zIndex: 85 }}>
            <button
              className="btn btn-sm btn-ghost"
              style={{ justifyContent: 'flex-start' }}
              onClick={() => {
                sendEvent({ type: 'start_countdown', seconds: 3 });
                setShowMoreMenu(false);
              }}
            >
              <Sparkles size={13} /> 3-2-1 Curtain Countdown
            </button>
            <button
              className="btn btn-sm btn-ghost"
              style={{ justifyContent: 'flex-start' }}
              onClick={() => {
                sendEvent({ type: 'start_break', minutes: 3, label: 'Popcorn & Snack Break' });
                setShowMoreMenu(false);
              }}
            >
              <Coffee size={13} /> 3-Min Popcorn Break
            </button>
            <button
              className="btn btn-sm btn-ghost"
              style={{ justifyContent: 'flex-start' }}
              onClick={() => {
                setStageLayout((l) => (l === 'cinema' ? 'couch' : 'cinema'));
                setShowMoreMenu(false);
              }}
            >
              <Columns size={13} /> {stageLayout === 'cinema' ? 'Couch Side-by-Side' : 'Cinema Widescreen'}
            </button>
            <button
              className="btn btn-sm btn-ghost"
              style={{ justifyContent: 'flex-start' }}
              onClick={() => {
                setShowGuide(true);
                setShowMoreMenu(false);
              }}
            >
              <Sparkles size={13} /> Quick Guide / Tutorial
            </button>
          </div>
        </>
      )}

      {/* Unmistakable Disconnection / Reconnecting Status Banner */}
      {!wsConnected && (
        <div
          style={{
            padding: '8px 16px',
            background: p2pFailoverActive ? 'rgba(59, 130, 246, 0.16)' : 'rgba(248, 113, 113, 0.15)',
            borderBottom: p2pFailoverActive
              ? '1px solid rgba(96, 165, 250, 0.35)'
              : '1px solid rgba(248, 113, 113, 0.35)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            fontSize: 12.5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <SignalBars online={false} compact />
            <span>
              {p2pFailoverActive
                ? 'Server link paused — direct watchmate backup is keeping playback synced while reconnecting…'
                : `Connection lost — trying to reconnect automatically${reconnectAttempt > 0 ? ` (attempt #${reconnectAttempt})` : ''}…`}
            </span>
          </div>
          <button
            className="btn btn-sm btn-primary"
            onClick={() => setReconnectNowTick((n) => n + 1)}
          >
            Reconnect Now
          </button>
        </div>
      )}

      {/* Main Workspace */}
      <div ref={roomBodyRef} className={`room-body ${draggingSplit ? 'dragging-split' : ''}`}>
        <div
          className="stage-column"
          style={
            isStackedLayout
              ? sidebarOpen
                ? { height: `${mobileStagePct}%`, flex: '0 0 auto' }
                : { height: '100%', flex: '1 1 100%' }
              : undefined
          }
        >
          {/* Resume Saved Checkpoint Banner */}
          {resumeBanner && (
            <div
              style={{
                padding: '9px 16px',
                background: 'rgba(229, 169, 60, 0.14)',
                borderBottom: '1px solid rgba(229, 169, 60, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                fontSize: 13,
              }}
            >
              <span>
                Resume <strong>{resumeBanner.title}</strong> from{' '}
                <strong className="mono">{formatTimecode(resumeBanner.position_sec)}</strong>?
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    seekTo(Math.max(0, resumeBanner.position_sec - 2));
                    setResumeBanner(null);
                  }}
                >
                  Resume at {formatTimecode(Math.max(0, resumeBanner.position_sec - 2))}
                </button>
                <button className="btn btn-sm" onClick={() => setResumeBanner(null)}>
                  Start Over
                </button>
              </div>
            </div>
          )}

          {/* Twin-Play Edition Match Banner */}
          {activeApp === 'twin_play' && room.file_match.status === 'duration_mismatch' && (
            <div
              style={{
                padding: '8px 16px',
                background: 'var(--danger-soft)',
                borderBottom: '1px solid rgba(248, 113, 113, 0.3)',
                color: 'var(--danger)',
                fontSize: 12.5,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <AlertTriangle size={14} /> {room.file_match.message}
            </div>
          )}

          {/* Stage Viewport */}
          <div
            ref={stageRef}
            className={`stage-viewport ${stageLayout === 'couch' ? 'layout-couch' : ''}`}
            onMouseMove={(e) => {
              handleMouseMoveStage();
              if (laserOn) {
                const r = e.currentTarget.getBoundingClientRect();
                sendEvent({
                  type: 'laser_pointer',
                  active: true,
                  x: (e.clientX - r.left) / Math.max(1, r.width),
                  y: (e.clientY - r.top) / Math.max(1, r.height),
                });
              }
            }}
            onMouseLeave={() => {
              if (laserOn) sendEvent({ type: 'laser_pointer', active: false, x: 0, y: 0 });
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f && activeApp === 'twin_play') void handleSelectLocalMovie(f);
            }}
          >
            <div style={{ position: 'relative', width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {/* 1. VIRTUAL BROWSER APP */}
              {activeApp === 'virtual_browser' && (
                <VirtualBrowserStage
                  room={room}
                  isMod={isMod}
                  frameB64={vbFrame}
                  frameUrl={vbUrl}
                  privacyShieldActive={vbShield}
                  onStart={(url) => sendEvent({ type: 'vbrowser_start', url })}
                  onStop={() => sendEvent({ type: 'vbrowser_stop' })}
                  onInput={(input, shield) =>
                    sendEvent({
                      type: 'vbrowser_input',
                      input,
                      ...(shield !== undefined ? { privacy_shield: shield } : {}),
                    })
                  }
                />
              )}

              {/* 2. WHITEBOARD APP */}
              {activeApp === 'whiteboard' && (
                <WhiteboardCanvas
                  strokes={room.whiteboard_strokes}
                  overlay={false}
                  author={displayName}
                  onCommitStroke={(stroke) => {
                    setRoom((prev) =>
                      prev ? { ...prev, whiteboard_strokes: appendBounded(prev.whiteboard_strokes, stroke, 1200) } : prev
                    );
                    sendEvent({ type: 'whiteboard_stroke', stroke });
                  }}
                  onClear={(ov) => sendEvent({ type: 'whiteboard_clear', overlay_only: ov })}
                />
              )}

              {/* 3. FILE DROP & PHOTO/PDF PRESENTER */}
              {activeApp === 'file_presenter' && (
                <FileDropPresenter
                  slug={slug}
                  userName={displayName}
                  files={drops}
                  activeFileId={room.media.presenter_file_id}
                  activePage={room.media.presenter_page}
                  onUploaded={(f) => setDrops((prev) => [f, ...prev])}
                  onSelectPresent={(file_id, page) => sendEvent({ type: 'presenter_update', file_id, page })}
                />
              )}

              {/* 4. COWORKING POMODORO & NOTES */}
              {activeApp === 'coworking' && (
                <CoworkingStage
                  room={room}
                  onPomodoro={(action, minutes, phase) =>
                    sendEvent({ type: 'pomodoro_update', action, minutes, phase })
                  }
                  onUpdateWatchlist={(markdown) => sendEvent({ type: 'watchlist_update', markdown })}
                />
              )}

              {/* 5. 4K60 SCREEN SHARE */}
              {activeApp === 'screen_share' && (
                <div style={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center', position: 'relative' }}>
                  {activeScreenStream ? (
                    <video ref={screenVideoRef} autoPlay playsInline className="video-el" />
                  ) : (
                    <div className="dropzone">
                      <Monitor size={32} color="var(--accent)" />
                      <div style={{ fontWeight: 600, fontSize: 16 }}>Uncapped 4K60 Screen &amp; Tab Share</div>
                      <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                        Share your screen, app window, or browser tab with crystal-clear system audio over direct P2P.
                      </div>
                      <button className="btn btn-primary" onClick={() => void toggleScreenShare()}>
                        Start Screen Share
                      </button>
                    </div>
                  )}
                  {screenSharing && (
                    <button
                      className="btn btn-danger btn-sm"
                      style={{ position: 'absolute', top: 14, right: 14 }}
                      onClick={() => void toggleScreenShare()}
                    >
                      Stop Sharing Screen
                    </button>
                  )}
                </div>
              )}

              {/* 6. HANGOUT VIDEO GRID */}
              {activeApp === 'lounge' && (
                <div
                  style={{
                    width: '100%',
                    height: '100%',
                    padding: 24,
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                    gap: 14,
                    alignContent: 'center',
                  }}
                >
                  {room.participants.map((p) => (
                    <div
                      key={p.user_id}
                      className="card"
                      style={{
                        height: 210,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 10,
                      }}
                    >
                      <UserAvatar name={p.display_name} color={p.avatar_color} avatarUrl={p.avatar_data_url} size={64} />
                      <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                        {p.display_name}
                        <SignalBars rttMs={p.rtt_ms} online compact />
                      </div>
                      <span className="pill">{p.seat_index !== null ? `Seat ${p.seat_index + 1}` : 'Spectating'}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* 7. SYNCED YOUTUBE / VIMEO / TWITCH / DAILYMOTION / SOUNDCLOUD PLAYER */}
              {embedSource && (
                <WebEmbedStage
                  source={embedSource}
                  rawUrl={room.media.media_url}
                  playing={room.media.playing}
                  positionSec={room.media.position_sec}
                  playbackRate={room.media.playback_rate}
                  stateUpdatedAtMs={room.media.state_updated_at_ms}
                  serverOffsetMs={serverOffsetMsRef.current}
                  remoteSyncNonce={remoteSyncNonce}
                  onSyncEmit={(action, pos, dur, rate) => {
                    sendEvent({
                      type: 'sync_control',
                      action,
                      position_sec: pos,
                      duration_sec: dur || duration,
                      playback_rate: rate,
                    });
                  }}
                  onLoadNewUrl={(url, title) =>
                    sendEvent({ type: 'switch_app', app: 'web_player', url, title: title || url, autoplay: true })
                  }
                  onQueueVideo={(url, title) =>
                    sendEvent({ type: 'queue_add', title, url, media_type: 'youtube' })
                  }
                  onOpenInSharedBrowser={(url) => sendEvent({ type: 'vbrowser_start', url })}
                  onBackToLocal={() => sendEvent({ type: 'switch_app', app: 'twin_play', url: '', title: '' })}
                  onOpenApps={() => setShowAppLauncher(true)}
                  onTimeUpdate={(cur, dur) => {
                    setCurrentTime(cur);
                    if (dur > 0) setDuration(dur);
                  }}
                />
              )}

              {/* 8. VIDEO / TWIN-PLAY / HOST STREAM / IPTV / JUKEBOX STAGE */}
              {isVideoStage && (
                <>
                  {activeApp === 'iptv' && (
                    <IptvControlsOverlay
                      channels={room.media.iptv_channels}
                      activeUrl={room.media.media_url}
                      onSetChannels={(channels) => sendEvent({ type: 'iptv_set_channels', channels })}
                      onTune={(title, url) =>
                        sendEvent({ type: 'switch_app', app: 'iptv', title, url, autoplay: true })
                      }
                    />
                  )}

                  {videoSrc || activeApp === 'iptv' ? (
                    <video
                      ref={videoRef}
                      src={activeApp === 'iptv' ? undefined : videoSrc}
                      className="video-el"
                      muted={muted}
                      playsInline
                      onClick={togglePlayPause}
                      onLoadedMetadata={(e) => {
                        const v = e.currentTarget;
                        setDuration(Number.isFinite(v.duration) ? v.duration : 0);
                        v.volume = volume;
                        const probe = detectBrowserAudioSupport(v);
                        if (!probe.hasAudio) setLocalAudioWarning(probe.warning);
                        if (room.media.position_sec > 0.5) {
                          applyRemotePlayback(
                            room.media.playing,
                            room.media.position_sec,
                            room.media.playback_rate,
                            room.server_time_ms,
                            true
                          );
                        }
                      }}
                      onTimeUpdate={(e) => {
                        const v = e.currentTarget;
                        setCurrentTime(v.currentTime);
                        if (v.buffered.length > 0) {
                          for (let i = 0; i < v.buffered.length; i++) {
                            if (v.buffered.start(i) <= v.currentTime && v.buffered.end(i) >= v.currentTime) {
                              setBufferedAheadSec(Math.max(0, v.buffered.end(i) - v.currentTime));
                              break;
                            }
                          }
                        }
                      }}
                      onWaiting={() => sendEvent({ type: 'buffering_state', buffering: true })}
                      onCanPlay={() => sendEvent({ type: 'buffering_state', buffering: false })}
                      onPlay={() => {
                        if (Date.now() < suppressSyncUntilRef.current) return;
                        if (roomRef.current?.media.playing) return;
                        suppressSyncUntilRef.current = Date.now() + 700;
                        emitSync('play');
                      }}
                      onPause={() => {
                        if (Date.now() < suppressSyncUntilRef.current) return;
                        if (!roomRef.current?.media.playing) return;
                        suppressSyncUntilRef.current = Date.now() + 700;
                        emitSync('pause');
                      }}
                    />
                  ) : activeApp === 'web_player' ? (
                    <MiniYouTubeBrowser
                      onPlayVideo={(url, title) =>
                        sendEvent({ type: 'switch_app', app: 'web_player', url, title, autoplay: true })
                      }
                      onQueueVideo={(url, title) => {
                        sendEvent({ type: 'queue_add', title, url, media_type: 'youtube' });
                        pushToast(`Added "${title}" to Up Next queue!`, 'ok');
                      }}
                      onBackToLocal={() => sendEvent({ type: 'switch_app', app: 'twin_play', url: '', title: '' })}
                      onOpenApps={() => setShowAppLauncher(true)}
                    />
                  ) : (
                    <div className={`theater-empty-stage ${dragOver ? 'drag-over' : ''}`}>
                      {activeApp === 'twin_play' && (() => {
                        const roomMovie = room.media.title;
                        const bestStreamer = [...room.participants]
                          .filter((p) => p.local_file || (p.role === 'host' && hostToken))
                          .sort((a, b) => (a.rtt_ms || 999) - (b.rtt_ms || 999))[0];
                        const folderMatch = roomMovie
                          ? libraryMovies.find(
                              (f) => f.file_name.toLowerCase() === roomMovie.toLowerCase()
                            )
                          : null;

                        return (
                          <>
                            <div className="theater-eyebrow">Screening Stage • Local Sync</div>
                            <h2 className="theater-headline">
                              {roomMovie ? `Load "${roomMovie}"` : 'Drop a film to begin'}
                            </h2>
                            <p className="theater-sub">
                              {roomMovie && !folderMatch
                                ? `We didn't find "${roomMovie}" in your ${libraryFolder} folder yet. Move it there, open it from another folder, or stream live from ${bestStreamer ? bestStreamer.display_name : 'the host'} instead.`
                                : 'Play directly off your drive in original quality — Play, Pause & Seek stay locked with everyone in the room.'}
                            </p>

                            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
                              {folderMatch && isLocalHost ? (
                                <button
                                  className="btn btn-primary"
                                  style={{ padding: '10px 18px', fontSize: 13.5 }}
                                  onClick={async () => {
                                    const res = await fetch('/api/media/register', {
                                      method: 'POST',
                                      headers: { 'Content-Type': 'application/json' },
                                      body: JSON.stringify({ slug, path: folderMatch.path }),
                                    });
                                    if (res.ok) pushToast(`Loaded "${folderMatch.file_name}" from KinoSync Movies!`, 'ok');
                                  }}
                                >
                                  <Play size={15} fill="currentColor" /> Load Found Match From Movies Folder
                                </button>
                              ) : (
                                <label className="btn btn-primary" style={{ padding: '10px 18px', fontSize: 13.5 }}>
                                  <FolderOpen size={15} /> Open Local Movie
                                  <input
                                    type="file"
                                    accept="video/*,.mkv,.mp4,.webm,.mov,.m4v,.avi"
                                    style={{ display: 'none' }}
                                    onChange={(e) => {
                                      const f = e.target.files?.[0];
                                      if (f) void handleSelectLocalMovie(f);
                                    }}
                                  />
                                </label>
                              )}

                              {hostToken && (
                                <button
                                  className="btn"
                                  style={{ padding: '10px 15px' }}
                                  onClick={() => {
                                    sendEvent({ type: 'switch_app', app: 'host_stream' });
                                    pushToast(
                                      `Streaming live from ${bestStreamer ? bestStreamer.display_name : 'Host'} (best connection)!`,
                                      'ok'
                                    );
                                  }}
                                >
                                  Stream From {bestStreamer ? bestStreamer.display_name : 'Host'} Instead
                                </button>
                              )}

                              {isLocalHost && (
                                <button
                                  className="btn btn-ghost"
                                  onClick={() => {
                                    fetch('/api/movies-folder/open', { method: 'POST' }).catch(() => {});
                                    pushToast(`Opened ${libraryFolder} — drop movies there anytime!`, 'info');
                                  }}
                                >
                                  Open Movies Folder
                                </button>
                              )}
                            </div>

                            {/* Quick list of movies already sitting in ~/KinoSync Movies */}
                            {isLocalHost && libraryMovies.length > 0 && (
                              <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                                  Ready in {libraryFolder} ({libraryMovies.length}):
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'center' }}>
                                  {libraryMovies.slice(0, 6).map((m) => (
                                    <button
                                      key={m.path}
                                      className="btn btn-sm"
                                      onClick={async () => {
                                        const res = await fetch('/api/media/register', {
                                          method: 'POST',
                                          headers: { 'Content-Type': 'application/json' },
                                          body: JSON.stringify({ slug, path: m.path }),
                                        });
                                        if (res.ok) pushToast(`Loaded "${m.file_name}" into room!`, 'ok');
                                      }}
                                    >
                                      <Film size={12} /> {m.file_name} ({formatBytes(m.size_bytes)})
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}

                            {room.file_match.ready_count > 0 && (
                              <div style={{ fontSize: 12, color: 'var(--ok)' }} className="mono">
                                {room.file_match.message}
                              </div>
                            )}
                            <div className="quick-source-dock">
                              <button className="btn btn-sm btn-ghost" onClick={() => sendEvent({ type: 'switch_app', app: 'web_player' })}>
                                <Youtube size={13} /> YouTube / Twitch / URL
                              </button>
                              <button className="btn btn-sm btn-ghost" onClick={() => sendEvent({ type: 'switch_app', app: 'virtual_browser' })}>
                                Browse Websites
                              </button>
                              <button className="btn btn-sm btn-ghost" onClick={() => sendEvent({ type: 'switch_app', app: 'screen_share' })}>
                                <Monitor size={13} /> Share Screen / Tab
                              </button>
                              <button className="btn btn-sm btn-ghost" onClick={() => sendEvent({ type: 'switch_app', app: 'iptv' })}>
                                Live TV
                              </button>
                              <button className="btn btn-sm btn-ghost" onClick={() => sendEvent({ type: 'switch_app', app: 'whiteboard' })}>
                                <PenTool size={13} /> Whiteboard
                              </button>
                            </div>
                          </>
                        );
                      })()}

                      {activeApp === 'host_stream' && (
                        <>
                          <div className="theater-eyebrow">Host Direct Stream</div>
                          <h2 className="theater-headline">Stream from Host Computer</h2>
                          <p className="theater-sub">
                            Pick a file in KinoSync Control Center or send a movie file to stream live with adaptive zero-buffer quality.
                          </p>
                          <button className="btn btn-primary" onClick={() => setShowMovieTransfer(true)}>
                            Open Transfer &amp; Quality Settings
                          </button>
                        </>
                      )}

                      {(activeApp === 'web_player' || activeApp === 'jukebox') && (
                        <>
                          <div className="theater-eyebrow">
                            {activeApp === 'jukebox' ? 'Music Lounge' : 'Synced Web Player'}
                          </div>
                          <h2 className="theater-headline">
                            {activeApp === 'jukebox' ? 'Play Music Together' : 'Watch YouTube, Twitch & Web Video'}
                          </h2>
                          <form
                            style={{ width: 'min(480px, 100%)', display: 'flex', gap: 8 }}
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (!webUrlInput.trim()) return;
                              sendEvent({
                                type: 'switch_app',
                                app: activeApp,
                                url: webUrlInput.trim(),
                                title: webUrlInput.trim(),
                                autoplay: true,
                              });
                            }}
                          >
                            <input
                              className="input"
                              value={webUrlInput}
                              onChange={(e) => setWebUrlInput(e.target.value)}
                              placeholder={
                                activeApp === 'jukebox'
                                  ? 'Paste SoundCloud, MP3, FLAC, or Radio URL…'
                                  : 'Paste YouTube, Twitch, Vimeo, Dailymotion, or MP4 URL…'
                              }
                            />
                            <button type="submit" className="btn btn-primary">
                              Play
                            </button>
                          </form>
                          <div className="quick-source-dock">
                            <button className="btn btn-sm btn-ghost" onClick={() => sendEvent({ type: 'switch_app', app: 'twin_play' })}>
                              Back to Local Movie Sync
                            </button>
                            <button className="btn btn-sm btn-ghost" onClick={() => sendEvent({ type: 'switch_app', app: 'virtual_browser' })}>
                              Shared Virtual Browser
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {/* Audio Codec Warning Bar (MKV AC3/DTS) */}
                  {localAudioWarning && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 14,
                        left: '50%',
                        transform: 'translateX(-50%)',
                        zIndex: 22,
                        background: 'rgba(20,21,26,0.95)',
                        border: '1px solid var(--warn)',
                        borderRadius: 10,
                        padding: '8px 14px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        fontSize: 12,
                      }}
                    >
                      <AlertTriangle size={14} color="var(--warn)" />
                      <span>{localAudioWarning}</span>
                      {hostToken && (
                        <button className="btn btn-sm btn-primary" onClick={() => setUseHostRemux(true)}>
                          Fix Audio Automatically
                        </button>
                      )}
                    </div>
                  )}

                  {/* Mobile Autoplay Unlock Overlay (iOS Safari / Android Chrome require 1 tap!) */}
                  {autoplayBlocked && (
                    <div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        background: 'rgba(6, 7, 10, 0.72)',
                        display: 'grid',
                        placeItems: 'center',
                        zIndex: 28,
                      }}
                    >
                      <button
                        className="btn btn-primary"
                        style={{ padding: '14px 24px', fontSize: 15, borderRadius: 99 }}
                        onClick={() => {
                          const v = videoRef.current;
                          if (v) {
                            v.play()
                              .then(() => setAutoplayBlocked(false))
                              .catch(() => {
                                v.muted = true;
                                setMuted(true);
                                v.play().finally(() => setAutoplayBlocked(false));
                              });
                          } else {
                            setAutoplayBlocked(false);
                          }
                        }}
                      >
                        <Play size={16} fill="currentColor" /> Tap to Start &amp; Sync Movie
                      </button>
                    </div>
                  )}

                  {/* Shared Subtitle Cue Overlay */}
                  {activeSubtitle && <div className="subtitle-cue">{activeSubtitle}</div>}

                  {/* Pause-Frame Telestrator Overlay */}
                  {telestratorOn && (
                    <WhiteboardCanvas
                      strokes={room.whiteboard_strokes}
                      overlay={true}
                      author={displayName}
                      onCommitStroke={(stroke) => {
                        setRoom((prev) =>
                          prev
                            ? { ...prev, whiteboard_strokes: appendBounded(prev.whiteboard_strokes, stroke, 1200) }
                            : prev
                        );
                        sendEvent({ type: 'whiteboard_stroke', stroke });
                      }}
                      onClear={() => sendEvent({ type: 'whiteboard_clear', overlay_only: true })}
                    />
                  )}

                  {/* Remote Cinema Laser Pointers */}
                  {Object.values(remoteLasers).map((dot) => (
                    <div
                      key={dot.userId}
                      style={{
                        position: 'absolute',
                        left: `${dot.x * 100}%`,
                        top: `${dot.y * 100}%`,
                        transform: 'translate(-50%, -50%)',
                        pointerEvents: 'none',
                        zIndex: 24,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <span
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: '50%',
                          background: dot.color,
                          boxShadow: `0 0 14px ${dot.color}`,
                        }}
                      />
                      <span
                        style={{
                          fontSize: 11,
                          padding: '2px 6px',
                          borderRadius: 5,
                          background: 'rgba(0,0,0,0.75)',
                        }}
                      >
                        {dot.name}
                      </span>
                    </div>
                  ))}

                  {/* Custom Cinema Playback Controls Bar */}
                  {(videoSrc || activeApp === 'iptv') && (
                    <div className={`cinema-controls ${controlsVisible || !room.media.playing ? '' : 'hidden'}`}>
                      <input
                        type="range"
                        className="scrub-bar"
                        min={0}
                        max={duration || 100}
                        step={0.5}
                        value={currentTime}
                        onChange={(e) => seekTo(parseFloat(e.target.value))}
                      />
                      <div className="controls-row">
                        <div className="controls-group">
                          <button className="btn btn-icon btn-primary" onClick={togglePlayPause} title="Play / Pause (Space)">
                            {room.media.playing ? <Pause size={15} /> : <Play size={15} fill="currentColor" />}
                          </button>
                          <button className="btn btn-icon btn-ghost" onClick={() => seekTo(currentTime - 10)} title="-10s">
                            <SkipBack size={15} />
                          </button>
                          <button className="btn btn-icon btn-ghost" onClick={() => seekTo(currentTime + 10)} title="+10s">
                            <SkipForward size={15} />
                          </button>
                          <span className="mono" style={{ fontSize: 12, marginLeft: 4 }}>
                            {formatTimecode(currentTime)} / {formatTimecode(duration)}
                          </span>
                          <button className="btn btn-icon btn-ghost" onClick={() => setMuted((m) => !m)} title="Mute (M)">
                            {muted || volume === 0 ? <VolumeX size={15} /> : <Volume2 size={15} />}
                          </button>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={muted ? 0 : volume}
                            onChange={(e) => {
                              const next = parseFloat(e.target.value);
                              setVolume(next);
                              setMuted(next === 0);
                              if (videoRef.current) videoRef.current.volume = next;
                            }}
                            style={{ width: 72, accentColor: 'var(--accent)' }}
                          />
                        </div>

                        <div className="controls-group">
                          {room.control_mode !== 'shared' && !isMod && (
                            <button
                              className="btn btn-sm"
                              onClick={() => sendEvent({ type: 'request_pause' })}
                              title="Politely ask the host to pause"
                            >
                              <Hand size={12} /> Ask to Pause
                            </button>
                          )}
                          {activeApp === 'twin_play' && (
                            <label className="btn btn-sm btn-ghost" title="Switch local movie file">
                              <FolderOpen size={13} /> {localFileName ? 'Swap File' : 'Pick File'}
                              <input
                                type="file"
                                accept="video/*,.mkv,.mp4,.webm,.mov,.m4v,.avi"
                                style={{ display: 'none' }}
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  if (f) void handleSelectLocalMovie(f);
                                }}
                              />
                            </label>
                          )}
                          <button
                            className={`btn btn-icon ${laserOn ? 'btn-active' : 'btn-ghost'}`}
                            onClick={() => setLaserOn((v) => !v)}
                            title="Cinema Laser Pointer"
                          >
                            <Crosshair size={14} />
                          </button>
                          <button
                            className={`btn btn-icon ${telestratorOn ? 'btn-active' : 'btn-ghost'}`}
                            onClick={() => setTelestratorOn((v) => !v)}
                            title="Pause-Frame Telestrator Sketch"
                          >
                            <PenTool size={14} />
                          </button>
                          <button
                            className="btn btn-icon btn-ghost"
                            onClick={() => {
                              const v = videoRef.current as (HTMLVideoElement & { remote?: { prompt: () => Promise<void> } }) | null;
                              if (v?.remote?.prompt) v.remote.prompt().catch(() => {});
                              else pushToast('TV Cast uses browser Cast / AirPlay menu.', 'info');
                            }}
                            title="Cast to TV / Chromecast"
                          >
                            <Cast size={14} />
                          </button>
                          <button
                            className={`btn btn-sm ${houseLights ? 'btn-active' : 'btn-ghost'}`}
                            onClick={() => setHouseLights((v) => !v)}
                            title="Auto-dim room UI while playing"
                          >
                            Lights
                          </button>
                          <button
                            className="btn btn-icon btn-ghost"
                            onClick={() => {
                              if (!document.fullscreenElement) stageRef.current?.requestFullscreen?.().catch(() => {});
                              else document.exitFullscreen?.().catch(() => {});
                            }}
                            title="Fullscreen (F)"
                          >
                            <Maximize size={15} />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Curtain-Up 3-2-1 Countdown Overlay */}
              {countdownSec > 0 && (
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    background: 'rgba(6, 6, 8, 0.78)',
                    display: 'grid',
                    placeItems: 'center',
                    zIndex: 30,
                  }}
                >
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontSize: 13, letterSpacing: '0.18em', color: 'var(--accent)', textTransform: 'uppercase' }}>
                      Curtain Up
                    </div>
                    <div className="mono" style={{ fontSize: 92, fontWeight: 700, color: '#fff' }}>
                      {countdownSec}
                    </div>
                  </div>
                </div>
              )}

              {/* Popcorn / Snack Break Overlay */}
              {breakRemaining > 0 && (
                <div
                  style={{
                    position: 'absolute',
                    top: 16,
                    right: 16,
                    zIndex: 26,
                    padding: '10px 14px',
                    borderRadius: 11,
                    background: 'rgba(15, 16, 20, 0.94)',
                    border: '1px solid var(--accent)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  <Coffee size={15} color="var(--accent)" />
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>{room.break_label || 'Intermission'}</div>
                    <div className="mono" style={{ fontSize: 14, color: 'var(--accent)' }}>
                      {formatTimecode(breakRemaining)}
                    </div>
                  </div>
                  <button className="btn btn-sm" onClick={() => sendEvent({ type: 'cancel_break' })}>
                    Resume
                  </button>
                </div>
              )}

              {/* Floating Reactions Layer */}
              <div className="reactions-layer">
                {reactions.map((r) => (
                  <div key={r.id} className="reaction-float">
                    {r.text}
                  </div>
                ))}
              </div>
            </div>

            {/* Side-by-Side Couch Mode Camera Rail */}
            {stageLayout === 'couch' && (
              <div
                style={{
                  borderLeft: '1px solid var(--border-subtle)',
                  background: 'var(--bg-elevated)',
                  padding: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  overflowY: 'auto',
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>Couch Cameras</div>
                <SeatsBar
                  seatCount={room.seat_count}
                  seatsLocked={room.seats_locked}
                  participants={room.participants}
                  selfId={userId}
                  localStream={localAvStream}
                  peerStates={peerStates}
                  mirrorCam={mirrorCam}
                  lowLightBoost={lowLightBoost}
                  spatialAudio={spatialAudio}
                  autoDucking={autoDucking}
                  micMuted={micMuted}
                  camOn={camOn}
                  deafened={deafened}
                  onTakeSeat={(idx) => sendEvent({ type: 'seat_action', action: 'take', seat_index: idx })}
                  onLeaveSeat={() => sendEvent({ type: 'seat_action', action: 'leave' })}
                  onToggleMic={() => void toggleMic()}
                  onToggleCam={() => void toggleCam()}
                  onToggleDeafen={() => {
                    const next = !deafened;
                    setDeafened(next);
                    meshRef.current?.setDeafened(next);
                    sendEvent({ type: 'media_presence', deafened: next });
                  }}
                  onToggleMirror={() => setMirrorCam((v) => !v)}
                  onToggleLowLight={() => setLowLightBoost((v) => !v)}
                  onToggleSpatial={() => {
                    const next = !spatialAudio;
                    setSpatialAudio(next);
                    meshRef.current?.setSpatialEnabled(next);
                  }}
                  onToggleAutoDuck={() => setAutoDucking((v) => !v)}
                  onPeerVolume={(uid, vol) => meshRef.current?.setPeerVolume(uid, vol)}
                  compactFloating={true}
                />
              </div>
            )}

            {/* Floating Webcam Strip in True Fullscreen */}
            {isFullscreen && (
              <SeatsBar
                seatCount={room.seat_count}
                seatsLocked={room.seats_locked}
                participants={room.participants}
                selfId={userId}
                localStream={localAvStream}
                peerStates={peerStates}
                mirrorCam={mirrorCam}
                lowLightBoost={lowLightBoost}
                spatialAudio={spatialAudio}
                autoDucking={autoDucking}
                micMuted={micMuted}
                camOn={camOn}
                deafened={deafened}
                onTakeSeat={(idx) => sendEvent({ type: 'seat_action', action: 'take', seat_index: idx })}
                onLeaveSeat={() => sendEvent({ type: 'seat_action', action: 'leave' })}
                onToggleMic={() => void toggleMic()}
                onToggleCam={() => void toggleCam()}
                onToggleDeafen={() => setDeafened((v) => !v)}
                onToggleMirror={() => setMirrorCam((v) => !v)}
                onToggleLowLight={() => setLowLightBoost((v) => !v)}
                onToggleSpatial={() => setSpatialAudio((v) => !v)}
                onToggleAutoDuck={() => setAutoDucking((v) => !v)}
                onPeerVolume={(uid, vol) => meshRef.current?.setPeerVolume(uid, vol)}
                compactFloating={true}
              />
            )}
          </div>

          {/* Bottom "Take a Seat" Virtual Seating Dock */}
          {stageLayout === 'cinema' && (
            <SeatsBar
              seatCount={room.seat_count}
              seatsLocked={room.seats_locked}
              participants={room.participants}
              selfId={userId}
              localStream={localAvStream}
              peerStates={peerStates}
              mirrorCam={mirrorCam}
              lowLightBoost={lowLightBoost}
              spatialAudio={spatialAudio}
              autoDucking={autoDucking}
              micMuted={micMuted}
              camOn={camOn}
              deafened={deafened}
              onTakeSeat={(idx) => sendEvent({ type: 'seat_action', action: 'take', seat_index: idx })}
              onLeaveSeat={() => sendEvent({ type: 'seat_action', action: 'leave' })}
              onToggleMic={() => void toggleMic()}
              onToggleCam={() => void toggleCam()}
              onToggleDeafen={() => {
                const next = !deafened;
                setDeafened(next);
                meshRef.current?.setDeafened(next);
                sendEvent({ type: 'media_presence', deafened: next });
              }}
              onToggleMirror={() => setMirrorCam((v) => !v)}
              onToggleLowLight={() => setLowLightBoost((v) => !v)}
              onToggleSpatial={() => {
                const next = !spatialAudio;
                setSpatialAudio(next);
                meshRef.current?.setSpatialEnabled(next);
              }}
              onToggleAutoDuck={() => setAutoDucking((v) => !v)}
              onPeerVolume={(uid, vol) => meshRef.current?.setPeerVolume(uid, vol)}
            />
          )}
        </div>

        {/* Draggable Adjustable Split Handle on Mobile / Portrait Tablets */}
        {isStackedLayout && sidebarOpen && (
          <div
            className={`mobile-split-handle ${draggingSplit ? 'active' : ''}`}
            role="separator"
            aria-orientation="horizontal"
            aria-label="Drag to resize video and chat height"
            onPointerDown={handleSplitPointerDown}
            onPointerMove={handleSplitPointerMove}
            onPointerUp={handleSplitPointerUp}
            onPointerCancel={handleSplitPointerUp}
          >
            <span className="mobile-split-hint">Drag to resize</span>
            <span className="mobile-split-pill" />
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="mobile-split-btn"
                onClick={() => updateMobileSplit(mobileStagePct >= 70 ? 54 : 76)}
                title={mobileStagePct >= 70 ? 'Balanced split' : 'Make video larger'}
              >
                {mobileStagePct >= 70 ? '50/50' : 'Bigger Video'}
              </button>
              <button
                type="button"
                className="mobile-split-btn"
                onClick={() => setSidebarOpen(false)}
                title="Hide chat for full-height video"
              >
                Full
              </button>
            </div>
          </div>
        )}

        {/* Collapsible Social / Queue / People / Soundboard Drawer */}
        {sidebarOpen && (
          <SocialSidebar
            room={room}
            selfId={userId}
            messages={messages}
            queue={queue}
            bookmarks={bookmarks}
            currentTimeSec={currentTime}
            soundboardVol={soundboardVol}
            ambience={ambience}
            onSendChat={(content, includeTs) =>
              sendEvent({
                type: 'chat_send',
                content,
                media_timestamp: includeTs ? currentTime : null,
              })
            }
            onSeekTo={seekTo}
            onSendReaction={(emoji) => sendEvent({ type: 'reaction', emoji })}
            onPlaySound={(sound_id) => {
              soundRef.current.unlock();
              soundRef.current.playEffect(sound_id);
              sendEvent({ type: 'soundboard_play', sound_id });
            }}
            onSoundboardVol={(v) => {
              setSoundboardVol(v);
              soundRef.current.unlock();
              soundRef.current.setSoundboardVolume(v);
            }}
            onAmbienceChange={(kind, level) => {
              setAmbience((prev) => ({ ...prev, [kind]: level }));
              soundRef.current.unlock();
              soundRef.current.setAmbienceLevel(kind, level);
            }}
            onModAction={(action, target_user_id) => sendEvent({ type: 'mod_action', action, target_user_id })}
            onAddQueue={(title, url, media_type) => sendEvent({ type: 'queue_add', title, url, media_type })}
            onPlayQueueItem={(item) =>
              sendEvent({
                type: 'switch_app',
                app: item.url.includes('.m3u8') ? 'iptv' : 'web_player',
                url: item.url,
                title: item.title,
                autoplay: true,
              })
            }
            onVoteQueue={(id) => sendEvent({ type: 'queue_vote', id })}
            onRemoveQueue={(id) => sendEvent({ type: 'queue_remove', id })}
            onAddBookmark={(note) => {
              const key = room.media.media_key || `room:${room.slug}`;
              fetch('/api/bookmarks', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  media_key: key,
                  title: room.media.title || room.name,
                  position_sec: currentTime,
                  note,
                  author: displayName,
                }),
              })
                .then((r) => r.json())
                .then((d) => {
                  if (d.bookmark) setBookmarks((prev) => [...prev, d.bookmark]);
                })
                .catch(() => {});
            }}
            onDeleteBookmark={(id) => {
              fetch(`/api/bookmarks/${id}`, { method: 'DELETE' }).catch(() => {});
              setBookmarks((prev) => prev.filter((b) => b.id !== id));
            }}
            onCreatePoll={(question, options) => sendEvent({ type: 'poll_create', question, options })}
            onVotePoll={(option_id) => sendEvent({ type: 'poll_vote', option_id })}
            onClosePoll={() => sendEvent({ type: 'poll_close' })}
            onUpdateWatchlist={(markdown) => sendEvent({ type: 'watchlist_update', markdown })}
            onAddFriend={(friend_id, friend_name, friend_color) => {
              fetch('/api/friends', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ owner_id: userId, friend_id, friend_name, avatar_color: friend_color }),
              })
                .then(() => pushToast(`Added ${friend_name} to your Watch Partners!`, 'ok'))
                .catch(() => {});
            }}
          />
        )}
      </div>

      {/* Modals */}
      {showAppLauncher && (
        <AppLauncherModal
          activeApp={activeApp}
          vbrowserAvailable={status?.vbrowser_available ?? true}
          onSelect={(app) => sendEvent({ type: 'switch_app', app })}
          onClose={() => setShowAppLauncher(false)}
        />
      )}

      {showInvite && (
        <InviteModal
          room={room}
          status={status}
          tunnelUrl={tunnelUrl}
          onRotateTunnel={() => {
            fetch('/api/tunnel/rotate', { method: 'POST' })
              .then(() => pushToast('Rotating Cloudflare tunnel in background…', 'info'))
              .catch(() => {});
          }}
          onClose={() => setShowInvite(false)}
        />
      )}

      {showSettings && (
        <RoomSettingsModal
          room={room}
          onSave={(patch) => sendEvent({ type: 'room_settings', ...patch })}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showSubtitles && (
        <SubtitleModal
          room={room}
          onShareSubtitle={(name, vtt) => sendEvent({ type: 'subtitle_share', name, vtt, offset_sec: 0 })}
          onOffsetChange={(offset_sec) => sendEvent({ type: 'subtitle_offset', offset_sec })}
          onClose={() => setShowSubtitles(false)}
        />
      )}

      {showMovieTransfer && (
        <MovieTransferModal
          room={room}
          displayName={displayName}
          streamQuality={streamQuality}
          bufferedAheadSec={bufferedAheadSec}
          onChangeStreamQuality={(q) => {
            setStreamQuality(q);
            pushToast(`Switched live stream quality to ${q.toUpperCase()}`, 'ok');
          }}
          onClose={() => setShowMovieTransfer(false)}
        />
      )}

      {showGuide && <QuickGuideModal onClose={() => setShowGuide(false)} />}

      {showProfileModal && (
        <div
          className="modal-backdrop"
          onClick={() => {
            manualProfileOpenRef.current = false;
            setShowProfileModal(false);
          }}
        >
          <form
            className="modal-panel"
            style={{ maxWidth: 460 }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const clean = nickDraft.trim() || displayName;
              const cleanStatus = statusDraft.trim();
              localStorage.setItem('kinosync_name_set', '1');
              onUpdateProfile(clean, colorDraft, avatarDraft, cleanStatus);
              sendEvent({
                type: 'media_presence',
                display_name: clean,
                avatar_color: colorDraft,
                avatar_data_url: avatarDraft,
                status_text: cleanStatus,
              });
              manualProfileOpenRef.current = false;
              setShowProfileModal(false);
              pushToast(`Profile saved for ${clean}`, 'ok');
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 16 }}>Your Profile &amp; Avatar</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Your profile is remembered automatically so you don&apos;t have to set it up again when rejoining.
            </div>
            {savedProfiles.length > 0 && (
              <div
                style={{
                  padding: '9px 10px',
                  borderRadius: 10,
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                  Welcome back! Tap your saved profile to restore:
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {savedProfiles.slice(0, 8).map((sp) => (
                    <div
                      key={sp.user_id}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '3px 8px 3px 4px',
                        borderRadius: 99,
                        background: sp.user_id === userId ? 'rgba(255,255,255,0.12)' : 'var(--bg-card)',
                        border:
                          sp.user_id === userId
                            ? '1px solid rgba(255,255,255,0.5)'
                            : '1px solid var(--border-subtle)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onRestoreProfile(sp);
                          manualProfileOpenRef.current = false;
                          setShowProfileModal(false);
                          pushToast(`Welcome back, ${sp.display_name}!`, 'ok');
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--text-primary)',
                          fontSize: 12.5,
                          fontWeight: 500,
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      >
                        <UserAvatar
                          name={sp.display_name}
                          color={sp.avatar_color}
                          avatarUrl={sp.avatar_data_url}
                          size={22}
                        />
                        <span>{sp.display_name}</span>
                      </button>
                      {sp.user_id !== userId && (
                        <button
                          type="button"
                          onClick={() => onForgetProfile(sp.user_id)}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--text-muted)',
                            cursor: 'pointer',
                            padding: '0 2px',
                            fontSize: 12,
                          }}
                          title={`Forget ${sp.display_name}`}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            <AvatarPicker
              name={nickDraft || displayName}
              avatarUrl={avatarDraft}
              color={colorDraft}
              onAvatarChange={setAvatarDraft}
              onColorChange={setColorDraft}
            />
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              Nickname
              <input
                className="input"
                value={nickDraft}
                onChange={(e) => setNickDraft(e.target.value)}
                maxLength={32}
                placeholder="e.g. Alex"
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              Status Badge (optional)
              <input
                className="input"
                value={statusDraft}
                onChange={(e) => setStatusDraft(e.target.value)}
                maxLength={50}
                placeholder="e.g. Grabbing popcorn"
              />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  manualProfileOpenRef.current = false;
                  setShowProfileModal(false);
                }}
              >
                Keep Current
              </button>
              <button type="submit" className="btn btn-primary">
                Save Profile
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

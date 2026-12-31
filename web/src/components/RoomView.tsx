import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  Film,
  FolderOpen,
  Gauge,
  Hand,
  HelpCircle,
  Loader2,
  Monitor,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Settings,
  Share2,
  WifiOff,
  X,
  Youtube,
} from 'lucide-react';
import {
  ActiveApp,
  ChatRecord,
  formatBytes,
  formatTimecode,
  LocalFileInfo,
  MediaSourceKind,
  Participant,
  QueueItemRecord,
  RoomSnapshot,
  SavedProfile,
  ServerStatus,
  StreamQualityProfile,
  WatchHistoryEntry,
} from '../types';
import { appendBounded, ResourceDisposer } from '../lib/resourceDisposer';
import { computePartialFileHash, detectBrowserAudioSupport } from '../lib/fileFingerprint';
import { buildShiftedVtt, findActiveCue, parseWebVttCues } from '../lib/subtitles';
import { downloadMovieZeroRam, DownloadProgress } from '../lib/opfsDownloader';
import { PeerMediaState, ScreenSharePreset, WebRtcMesh } from '../lib/webrtcMesh';
import { SignalBars, UserAvatar } from './Avatars';
import { CinemaControlsHud } from './CinemaControlsHud';
import { MovieEmptyStage } from './MovieEmptyStage';
import { MovieTransferModal } from './MovieTransferModal';
import { SeatReactionPop, SeatsBar } from './SeatsBar';
import { SocialSidebar } from './SocialSidebar';
import {
  InviteModal,
  ProfileModal,
  RoomSettingsModal,
  ShortcutsModal,
  SubtitleModal,
} from './AppModals';
import {
  extractYouTubeVideoId,
  MiniYouTubeBrowser,
  YouTubePlayerHandle,
  YouTubeSyncStage,
} from './YouTubeSyncPlayer';

interface RoomViewProps {
  slug: string;
  initialPassword?: string;
  userId: string;
  displayName: string;
  avatarColor: string;
  avatarUrl: string;
  avatarRev?: string | null;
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

interface PartnerNotice {
  userId: string;
  name: string;
  pausedAtSec: number | null;
  atMs: number;
}

function detectInitialUltraLite(): boolean {
  try {
    const saved = localStorage.getItem('kinosync_ultra_lite');
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch {
    // ignore
  }
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') {
    return true;
  }
  return false;
}

function normalizeAppId(raw?: string): ActiveApp {
  if (raw === 'web_player' || raw === 'screen_share') return raw;
  return 'twin_play';
}

function guessNameFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const seg = u.pathname.split('/').filter(Boolean).pop();
    if (seg) return decodeURIComponent(seg).slice(0, 80);
    return u.hostname;
  } catch {
    return 'Direct Video Link';
  }
}

export const RoomView: React.FC<RoomViewProps> = ({
  slug,
  initialPassword,
  userId,
  displayName,
  avatarColor,
  avatarUrl,
  avatarRev,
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
  const [connectionStalled, setConnectionStalled] = useState(false);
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
  const [typingPeers, setTypingPeers] = useState<Record<string, { name: string; expiresAt: number }>>({});
  const [fullscreenPops, setFullscreenPops] = useState<
    { id: number; senderName: string; senderColor: string; content: string }[]
  >([]);
  const [queue, setQueue] = useState<QueueItemRecord[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [seatReactions, setSeatReactions] = useState<SeatReactionPop[]>([]);
  const [resumeBanner, setResumeBanner] = useState<WatchHistoryEntry | null>(null);
  const [partnerNotice, setPartnerNotice] = useState<PartnerNotice | null>(null);
  const [noticeTick, setNoticeTick] = useState(() => Date.now());

  // Per-Viewer Hybrid Movie Source State (Decoupled from room active_app!)
  const [viewerSourceMode, setViewerSourceMode] = useState<'none' | 'local_file' | 'direct_url' | 'host_stream'>('none');
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);
  const [localFileName, setLocalFileName] = useState<string | null>(null);
  const [directLinkUrl, setDirectLinkUrl] = useState<string | null>(null);
  const [directLinkUseProxy, setDirectLinkUseProxy] = useState(false);
  const [localAudioWarning, setLocalAudioWarning] = useState<string | null>(null);
  const [streamQuality, setStreamQuality] = useState<StreamQualityProfile>('native');
  const [remuxStartOffset, setRemuxStartOffset] = useState<number>(0);
  const [remuxSeekNonce, setRemuxSeekNonce] = useState<number>(0);
  const [useHostAudioFix, setUseHostAudioFix] = useState(false);
  const [libraryMovies, setLibraryMovies] = useState<{ file_name: string; path: string; size_bytes: number }[]>([]);
  const [libraryFolder, setLibraryFolder] = useState<string>('~/KinoSync Movies');
  const [dragOver, setDragOver] = useState(false);
  const [downloadProg, setDownloadProg] = useState<(DownloadProgress & { fileName: string; file?: File }) | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);

  // Subtitles fetched off-band via HTTP `/api/rooms/{slug}/subtitle.vtt`
  const [subtitleVtt, setSubtitleVtt] = useState<string | null>(null);
  const [subtitleTrackUrl, setSubtitleTrackUrl] = useState<string | null>(null);

  // Player & Layout State
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [seatsCollapsed, setSeatsCollapsed] = useState(false);
  const [houseLights, setHouseLights] = useState(true);
  const [ultraLiteSync, setUltraLiteSync] = useState<boolean>(detectInitialUltraLite);
  const [remoteSyncNonce, setRemoteSyncNonce] = useState(0);
  const [isStackedLayout, setIsStackedLayout] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(max-width: 860px), (orientation: portrait) and (max-width: 1024px)').matches
      : false
  );
  const [mobileStagePct, setMobileStagePct] = useState<number>(() => {
    const saved = Number(localStorage.getItem('kinosync_mobile_split_pct'));
    return Number.isFinite(saved) && saved >= 28 && saved <= 84 ? saved : 58;
  });
  const [draggingSplit, setDraggingSplit] = useState(false);

  // Voice / Cam / Screen Share
  const [micMuted, setMicMuted] = useState(true);
  const [camOn, setCamOn] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [screenPreset, setScreenPreset] = useState<ScreenSharePreset>('crisp');
  const [spatialAudio, setSpatialAudio] = useState(true);
  const [autoDucking, setAutoDucking] = useState(true);
  const [mirrorCam, setMirrorCam] = useState(true);
  const [lowLightBoost, setLowLightBoost] = useState(false);
  const [peerStates, setPeerStates] = useState<Record<string, PeerMediaState>>({});
  const [localAvStream, setLocalAvStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);

  // Native Dialog Modals
  const [showInvite, setShowInvite] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSubtitles, setShowSubtitles] = useState(false);
  const [showDeliveryModal, setShowDeliveryModal] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(
    () => !profileRestored && !localStorage.getItem('kinosync_name_set')
  );
  const manualProfileOpenRef = useRef(false);

  // Stable Refs (Zero per-render object allocations!)
  const wsRef = useRef<WebSocket | null>(null);
  const meshRef = useRef<WebRtcMesh | null>(null);
  const disposerRef = useRef<ResourceDisposer | null>(null);
  if (!disposerRef.current) disposerRef.current = new ResourceDisposer();
  const roomBodyRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const ytRef = useRef<YouTubePlayerHandle | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<{ destroy: () => void } | null>(null);

  // Clock / Sync / Watchdog Refs
  const ntpSamplesRef = useRef<{ rtt: number; offset: number }[]>([]);
  const serverOffsetMsRef = useRef(0);
  const lastRttRef = useRef(0);
  const lastServerActivityRef = useRef(Date.now());
  const localVersionRef = useRef(0);
  const suppressSyncUntilRef = useRef(0);
  const idleTimerRef = useRef<number | null>(null);
  const bufferDebounceRef = useRef<number | null>(null);
  const reportingBufferRef = useRef(false);
  const audioCheckDoneRef = useRef(false);
  const duckedRef = useRef(false);
  const baseVolumeRef = useRef(1);
  const autoDuckRef = useRef(true);
  const remuxOffsetRef = useRef(0);
  const isLiveHlsRef = useRef(false);
  const roomRef = useRef<RoomSnapshot | null>(null);
  const queueRef = useRef<QueueItemRecord[]>([]);
  const activeSourceMetaRef = useRef<LocalFileInfo | null>(null);
  const displayNameRef = useRef(displayName);
  const avatarColorRef = useRef(avatarColor);
  const avatarUrlRef = useRef(avatarUrl);
  const ultraLiteRef = useRef(ultraLiteSync);
  const micMutedRef = useRef(micMuted);
  const camOnRef = useRef(camOn);
  const deafenedRef = useRef(deafened);
  const wasConnectedRef = useRef(false);

  roomRef.current = room;
  queueRef.current = queue;
  displayNameRef.current = displayName;
  avatarColorRef.current = avatarColor;
  avatarUrlRef.current = avatarUrl;
  baseVolumeRef.current = volume;
  autoDuckRef.current = autoDucking;
  remuxOffsetRef.current = remuxStartOffset;
  ultraLiteRef.current = ultraLiteSync;
  micMutedRef.current = micMuted;
  camOnRef.current = camOn;
  deafenedRef.current = deafened;

  useEffect(() => {
    if (profileRestored && !manualProfileOpenRef.current) {
      setShowProfileModal(false);
    }
  }, [profileRestored]);

  // Resume WebRTC AudioContext on first user gesture so spatial audio is never muted
  useEffect(() => {
    const onGesture = () => {
      meshRef.current?.resumeAudio();
    };
    window.addEventListener('pointerdown', onGesture, { once: true, passive: true });
    window.addEventListener('keydown', onGesture, { once: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };
  }, []);

  // Tick partner disconnect timer every 5s when visible
  useEffect(() => {
    if (!partnerNotice) return;
    const t = window.setInterval(() => setNoticeTick(Date.now()), 5000);
    return () => clearInterval(t);
  }, [partnerNotice]);

  const pushToast = useCallback((text: string, level: ToastItem['level'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => appendBounded(prev, { id, text, level }, 4));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const pushSeatReaction = useCallback((userIdFrom: string, seatIndex: number | null, emoji: string) => {
    const id = Date.now() + Math.random();
    setSeatReactions((prev) => appendBounded(prev, { id, userId: userIdFrom, seatIndex, emoji }, 16));
    window.setTimeout(() => {
      setSeatReactions((prev) => prev.filter((r) => r.id !== id));
    }, 2300);
  }, []);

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

  const activeApp = normalizeAppId(room?.media.active_app);
  const hostToken = room?.media.host_media_token || null;
  const hostInfo = room?.media.host_media_info || null;
  const needsHostRemux = Boolean(
    useHostAudioFix ||
      hostInfo?.needs_audio_remux ||
      hostInfo?.needs_video_transcode ||
      streamQuality !== 'native'
  );
  const isUsingHostRemux =
    activeApp === 'twin_play' &&
    Boolean(hostToken) &&
    ((viewerSourceMode === 'host_stream' && needsHostRemux) ||
      (viewerSourceMode === 'none' && isLocalHost && needsHostRemux));

  // Mirror rapidly changing UI/stream flags into refs so toggling quality/fullscreen NEVER tears down the live WebSocket!
  const isUsingHostRemuxRef = useRef(isUsingHostRemux);
  isUsingHostRemuxRef.current = isUsingHostRemux;
  const isFullscreenRef = useRef(isFullscreen);
  isFullscreenRef.current = isFullscreen;
  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;

  const triggerRemuxSeek = useCallback((sec: number) => {
    setRemuxStartOffset(Math.max(0, Math.floor(sec)));
    setRemuxSeekNonce((n) => n + 1);
  }, []);

  // Auto-prune expired typing indicators every second
  useEffect(() => {
    if (Object.keys(typingPeers).length === 0) return;
    const t = window.setInterval(() => {
      const now = Date.now();
      setTypingPeers((prev) => {
        let changed = false;
        const next: Record<string, { name: string; expiresAt: number }> = {};
        for (const [uid, info] of Object.entries(prev)) {
          if (info.expiresAt > now) next[uid] = info;
          else changed = true;
        }
        return changed ? next : prev;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [typingPeers]);

  const typingNames = useMemo(() => Object.values(typingPeers).map((v) => v.name), [typingPeers]);

  const pushFullscreenPop = useCallback((msg: ChatRecord) => {
    const id = Date.now() + Math.random();
    const clean = msg.content.replace(/\|\|[^|]+\|\|/g, '[spoiler]');
    setFullscreenPops((prev) =>
      appendBounded(
        prev,
        { id, senderName: msg.sender_name, senderColor: msg.sender_color, content: clean },
        3
      )
    );
    window.setTimeout(() => {
      setFullscreenPops((prev) => prev.filter((p) => p.id !== id));
    }, 5200);
  }, []);

  const computeAuthoritativeTarget = useCallback(() => {
    const m = roomRef.current?.media;
    if (!m) return 0;
    const estNow = Date.now() + serverOffsetMsRef.current;
    const elapsed = m.playing ? Math.max(0, (estNow - m.state_updated_at_ms) / 1000) : 0;
    return Math.max(0, m.position_sec + elapsed * (m.playback_rate || 1));
  }, []);

  // Apply authoritative remote playback state to <video> (respecting remuxStartOffset!)
  const applyRemotePlayback = useCallback(
    (playing: boolean, positionSec: number, playbackRate: number, serverTimeMs: number, forceHardSeek = false) => {
      const v = videoRef.current;
      if (!v || !v.src) return;
      if (isLiveHlsRef.current) {
        if (playing && v.paused) v.play().catch(() => setAutoplayBlocked(true));
        else if (!playing && !v.paused) v.pause();
        return;
      }

      const estimatedServerNow = Date.now() + serverOffsetMsRef.current;
      const elapsed = playing ? Math.max(0, (estimatedServerNow - serverTimeMs) / 1000) : 0;
      const targetPos = Math.max(0, positionSec + elapsed * playbackRate);
      const usingRemux = isUsingHostRemuxRef.current;
      const actualPos = (usingRemux ? remuxOffsetRef.current : 0) + v.currentTime;
      const diff = targetPos - actualPos;

      const until = Date.now() + 1100;
      if (until > suppressSyncUntilRef.current) suppressSyncUntilRef.current = until;

      const hardThreshold = lastRttRef.current > 600 || ultraLiteRef.current ? 1.8 : 1.0;
      if (forceHardSeek || Math.abs(diff) > hardThreshold) {
        if (usingRemux) {
          triggerRemuxSeek(targetPos);
        } else if (Number.isFinite(targetPos) && (!v.duration || targetPos <= v.duration)) {
          try {
            v.currentTime = targetPos;
          } catch {
            // ignore before metadata
          }
        }
        v.playbackRate = playbackRate;
      } else if (playing && Math.abs(diff) > 0.12) {
        v.playbackRate = Math.max(0.96, Math.min(1.04, playbackRate + (diff > 0 ? 0.03 : -0.03)));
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
    [triggerRemuxSeek]
  );

  // 1 Hz Ref-Driven Drift Convergence Controller (ALWAYS restores playbackRate = 1.0!)
  useEffect(() => {
    const timer = window.setInterval(() => {
      const v = videoRef.current;
      const m = roomRef.current?.media;
      if (!v || !v.src || !m || !m.playing || v.paused || isLiveHlsRef.current) return;
      if (Date.now() < suppressSyncUntilRef.current) return;

      const target = computeAuthoritativeTarget();
      const usingRemux = isUsingHostRemuxRef.current;
      const actual = (usingRemux ? remuxOffsetRef.current : 0) + v.currentTime;
      const diff = target - actual;
      const rate = m.playback_rate || 1;
      const hardThreshold = lastRttRef.current > 600 || ultraLiteRef.current ? 2.0 : 1.25;

      if (Math.abs(diff) <= 0.06) {
        if (v.playbackRate !== rate) v.playbackRate = rate;
      } else if (Math.abs(diff) <= 0.9) {
        v.playbackRate = Math.max(0.96, Math.min(1.04, rate + (diff > 0 ? 0.03 : -0.03)));
      } else if (Math.abs(diff) > hardThreshold) {
        suppressSyncUntilRef.current = Date.now() + 1300;
        if (usingRemux) {
          triggerRemuxSeek(target);
        } else if (Number.isFinite(target) && (!v.duration || target <= v.duration)) {
          try {
            v.currentTime = target;
          } catch {
            // ignore
          }
        }
        v.playbackRate = rate;
      }

      // One-time Chrome/Edge audio decode check after 1.5s of active playback
      if (!audioCheckDoneRef.current && v.currentTime > 1.5) {
        audioCheckDoneRef.current = true;
        const probe = detectBrowserAudioSupport(v, true);
        if (!probe.hasAudio) setLocalAudioWarning(probe.warning);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [computeAuthoritativeTarget, triggerRemuxSeek]);

  // Helper to lazily connect WebRTC peers when Mic/Cam/Screen or normal mode is active
  const ensureMeshConnections = useCallback(
    (participants: Participant[], forceConnect = false) => {
      const shouldConnect = forceConnect || !ultraLiteRef.current || meshRef.current?.hasLocalMediaActive();
      if (!shouldConnect) return;
      for (const p of participants) {
        if (p.user_id !== userId) {
          void meshRef.current?.connectToPeer(p.user_id, userId > p.user_id);
        }
      }
    },
    [userId]
  );

  // Initialize WebRTC Mesh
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
        if (msg.type === 'sync_control' || msg.type === 'sync_event') {
          const action = String(msg.action || '');
          const pos = Number(msg.position_sec || 0);
          const rate = Number(msg.playback_rate || 1);
          const playing = action === 'play' ? true : action === 'pause' ? false : !!msg.playing;
          applyRemotePlayback(playing, pos, rate, Date.now() + serverOffsetMsRef.current, action === 'seek');
          pushToast(`Synced via Backup Link (${action})`, 'ok');
        } else if (msg.type === 'tunnel_rotated' && typeof msg.new_url === 'string') {
          setTunnelUrl(msg.new_url);
          pushToast('Internet link refreshed seamlessly — zero interruption!', 'ok');
        }
      },
    });
    meshRef.current = mesh;

    return () => {
      mesh.dispose();
      meshRef.current = null;
      disposerRef.current?.disposeAll();
      hlsRef.current?.destroy();
      downloadAbortRef.current?.abort();
    };
  }, [userId, sendEvent, applyRemotePlayback, pushToast]);

  // Connect WebSocket with Heartbeat Watchdog, Exponential Backoff + Jitter, and Delta Version Safety
  useEffect(() => {
    let cancelled = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let watchdogTimer: number | null = null;
    let checkpointTimer: number | null = null;
    let attempts = 0;

    const handleOnlineOrVisible = () => {
      if (cancelled) return;
      if (!wsRef.current || wsRef.current.readyState === WebSocket.CLOSED) {
        if (reconnectTimer) window.clearTimeout(reconnectTimer);
        attempts = 0;
        connect();
      }
    };

    window.addEventListener('online', handleOnlineOrVisible);
    const onVis = () => {
      if (document.visibilityState === 'visible') handleOnlineOrVisible();
    };
    document.addEventListener('visibilitychange', onVis);

    const checkDeltaVersion = (incomingVer: unknown, ws: WebSocket) => {
      const v = Number(incomingVer || 0);
      if (v > 0) {
        if (localVersionRef.current > 0 && v > localVersionRef.current + 1) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'resync_request' }));
          }
        }
        localVersionRef.current = Math.max(localVersionRef.current, v);
      }
    };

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
        attempts = 0;
        lastServerActivityRef.current = Date.now();
        setWsConnected(true);
        setConnectionStalled(false);
        setReconnectAttempt(0);
        setP2pFailoverActive(false);
        setPasswordGate(null);
        if (hadConnectedBefore) {
          pushToast('Back online! Reconnected to the screening room.', 'ok');
        }
        ws.send(JSON.stringify({ type: 'ping', client_ts: Date.now(), last_rtt_ms: lastRttRef.current }));

        // Ping every 8s (lightweight < 60 B)
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', client_ts: Date.now(), last_rtt_ms: lastRttRef.current }));
          }
        }, 8000);

        // Client Heartbeat Watchdog: detects half-open/dead sockets within 18–25s!
        watchdogTimer = window.setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const silentMs = Date.now() - lastServerActivityRef.current;
          const warnAt = Math.max(18_000, lastRttRef.current * 4);
          const killAt = Math.max(25_000, lastRttRef.current * 6);
          if (silentMs >= killAt) {
            setConnectionStalled(false);
            try {
              ws.close();
            } catch {
              // ignore
            }
          } else if (silentMs >= warnAt) {
            setConnectionStalled(true);
          }
        }, 2500);

        // Save Watch Vault checkpoints every 15s (works for BOTH Movie Sync AND YouTube!)
        checkpointTimer = window.setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const rNow = roomRef.current;
          if (!rNow?.media.playing) return;
          const pos =
            normalizeAppId(rNow.media.active_app) === 'web_player'
              ? ytRef.current?.getCurrentTime() || 0
              : (isUsingHostRemuxRef.current ? remuxOffsetRef.current : 0) + (videoRef.current?.currentTime || 0);
          if (pos > 3) {
            ws.send(JSON.stringify({ type: 'checkpoint', position_sec: pos }));
          }
        }, 15_000);
      };

      ws.onmessage = (ev) => {
        lastServerActivityRef.current = Date.now();
        setConnectionStalled(false);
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

          // Sliding-window Min-RTT NTP clock filter (last 8 samples)
          const samples = ntpSamplesRef.current;
          samples.push({ rtt, offset: srv + rtt / 2 - now });
          if (samples.length > 8) samples.shift();
          const best = samples.reduce((a, b) => (b.rtt < a.rtt ? b : a), samples[0]);
          serverOffsetMsRef.current = best.offset;

          // Auto-suggest Ultra-Lite Sync Mode if sustained RTT > 500ms
          if (best.rtt > 500 && !ultraLiteRef.current && localStorage.getItem('kinosync_ultra_lite') === null) {
            setUltraLiteSync(true);
          }

          setRoom((prev) =>
            prev
              ? {
                  ...prev,
                  participants: prev.participants.map((p) => (p.user_id === userId ? { ...p, rtt_ms: rtt } : p)),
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
                  participants: prev.participants.map((p) => (p.user_id === msg.user_id ? { ...p, rtt_ms: rtt } : p)),
                }
              : prev
          );
          return;
        }

        if (t === 'welcome') {
          setKnockWaiting(false);
          setIsLocalHost(!!msg.is_local);
          const snap = msg.room as RoomSnapshot;
          localVersionRef.current = snap.state_version || 1;
          setRoom(snap);
          setMessages(((msg.chat as ChatRecord[]) || []).slice(-250));
          setQueue((msg.queue as QueueItemRecord[]) || []);
          if (typeof msg.tunnel_url === 'string') setTunnelUrl(msg.tunnel_url);

          // Re-hydrate presence & active local/hybrid media source cleanly on reconnect!
          if (ws.readyState === WebSocket.OPEN) {
            const pres: Record<string, unknown> = {
              type: 'media_presence',
              mic_muted: micMutedRef.current,
              cam_on: camOnRef.current,
              deafened: deafenedRef.current,
            };
            if (avatarUrlRef.current.startsWith('data:image/')) {
              pres.avatar_data_url = avatarUrlRef.current;
            }
            ws.send(JSON.stringify(pres));

            if (activeSourceMetaRef.current) {
              ws.send(JSON.stringify({ type: 'local_file_loaded', ...activeSourceMetaRef.current }));
            }
          }

          try {
            const raw = localStorage.getItem('kinosync_recent_rooms');
            const prev = raw ? (JSON.parse(raw) as Array<Record<string, unknown>>) : [];
            const pageUrl = window.location.href.split('?')[0];
            const key = pageUrl.replace(/\/$/, '').toLowerCase();
            const updated = [
              { key, name: snap.name, url: pageUrl, slug: snap.slug, lastVisited: Date.now() },
              ...prev.filter((r) => r.key !== key),
            ].slice(0, 12);
            localStorage.setItem('kinosync_recent_rooms', JSON.stringify(updated));
          } catch {
            // ignore
          }

          applyRemotePlayback(
            snap.media.playing,
            snap.media.position_sec,
            snap.media.playback_rate,
            snap.server_time_ms,
            false
          );
          ensureMeshConnections(snap.participants);
          return;
        }

        if (t === 'room_state') {
          const snap = msg.room as RoomSnapshot;
          localVersionRef.current = snap.state_version || localVersionRef.current;
          setRoom(snap);
          const seatPans: Record<string, number> = {};
          snap.participants.forEach((p) => {
            if (p.seat_index !== null) seatPans[p.user_id] = p.seat_index;
          });
          meshRef.current?.updateSeatPans(seatPans, snap.seat_count);
          return;
        }

        if (t === 'presence_delta' && typeof msg.user_id === 'string') {
          checkDeltaVersion(msg.state_version, ws);
          setRoom((prev) =>
            prev
              ? {
                  ...prev,
                  participants: prev.participants.map((p) =>
                    p.user_id === msg.user_id
                      ? {
                          ...p,
                          ...(typeof msg.mic_muted === 'boolean' ? { mic_muted: msg.mic_muted } : {}),
                          ...(typeof msg.cam_on === 'boolean' ? { cam_on: msg.cam_on } : {}),
                          ...(typeof msg.deafened === 'boolean' ? { deafened: msg.deafened } : {}),
                          ...(typeof msg.screen_sharing === 'boolean' ? { screen_sharing: msg.screen_sharing } : {}),
                          ...(typeof msg.is_buffering === 'boolean' ? { is_buffering: msg.is_buffering } : {}),
                          ...(typeof msg.display_name === 'string' ? { display_name: msg.display_name } : {}),
                          ...(typeof msg.avatar_color === 'string' ? { avatar_color: msg.avatar_color } : {}),
                          ...(typeof msg.status_text === 'string' ? { status_text: msg.status_text } : {}),
                          ...('avatar_rev' in msg ? { avatar_rev: (msg.avatar_rev as string | null) ?? null } : {}),
                        }
                      : p
                  ),
                }
              : prev
          );
          return;
        }

        if (t === 'seat_delta' && typeof msg.user_id === 'string') {
          checkDeltaVersion(msg.state_version, ws);
          setRoom((prev) => {
            if (!prev) return prev;
            const nextParticipants = prev.participants.map((p) =>
              p.user_id === msg.user_id
                ? {
                    ...p,
                    seat_index: (msg.seat_index as number | null) ?? null,
                    ...(typeof msg.mic_muted === 'boolean' ? { mic_muted: msg.mic_muted } : {}),
                    ...(typeof msg.cam_on === 'boolean' ? { cam_on: msg.cam_on } : {}),
                  }
                : p
            );
            const seatPans: Record<string, number> = {};
            nextParticipants.forEach((p) => {
              if (p.seat_index !== null) seatPans[p.user_id] = p.seat_index;
            });
            meshRef.current?.updateSeatPans(seatPans, prev.seat_count);
            return { ...prev, participants: nextParticipants };
          });
          return;
        }

        if (t === 'source_delta' && typeof msg.user_id === 'string') {
          checkDeltaVersion(msg.state_version, ws);
          setRoom((prev) =>
            prev
              ? {
                  ...prev,
                  media: {
                    ...prev.media,
                    ...(typeof msg.media_title === 'string' && msg.media_title ? { title: msg.media_title } : {}),
                    ...(typeof msg.media_duration === 'number' && msg.media_duration > 0
                      ? { duration_sec: msg.media_duration }
                      : {}),
                  },
                  file_match: (msg.file_match as RoomSnapshot['file_match']) || prev.file_match,
                  participants: prev.participants.map((p) =>
                    p.user_id === msg.user_id ? { ...p, local_file: msg.local_file as LocalFileInfo } : p
                  ),
                }
              : prev
          );
          return;
        }

        if (t === 'sync_event') {
          const playing = !!msg.playing;
          const pos = Number(msg.position_sec || 0);
          const rate = Number(msg.playback_rate || 1);
          const srvMs = Number(msg.server_time_ms || Date.now());
          const action = String(msg.action || '');
          const pausedForBuf = Boolean(msg.paused_for_buffering);
          const bufBy = typeof msg.buffering_by === 'string' ? msg.buffering_by : null;

          setRoom((prev) =>
            prev
              ? {
                  ...prev,
                  media: {
                    ...prev.media,
                    playing,
                    paused_for_buffering: pausedForBuf,
                    buffering_by: bufBy,
                    position_sec: pos,
                    playback_rate: rate,
                    state_updated_at_ms: srvMs,
                  },
                }
              : prev
          );

          if (action === 'buffer_hold' || action === 'buffer_resume' || msg.actor_id !== userId) {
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
          setPartnerNotice({
            userId: String(msg.user_id || ''),
            name: String(msg.user_name || 'Your watchmate'),
            pausedAtSec: pos,
            atMs: Date.now(),
          });
          return;
        }

        if (t === 'peer_disconnected_notice') {
          setPartnerNotice({
            userId: String(msg.user_id || ''),
            name: String(msg.user_name || 'Your watchmate'),
            pausedAtSec: null,
            atMs: Date.now(),
          });
          return;
        }

        if (t === 'tunnel_rotated' && typeof msg.new_url === 'string') {
          setTunnelUrl(msg.new_url);
          meshRef.current?.broadcastP2P({ type: 'tunnel_rotated', new_url: msg.new_url });
          pushToast('Internet link refreshed automatically.', 'ok');
          return;
        }

        if (t === 'resume_available' && msg.entry) {
          setResumeBanner(msg.entry as WatchHistoryEntry);
          return;
        }

        if (t === 'peer_typing' && typeof msg.user_id === 'string') {
          const uid = msg.user_id;
          const isTyping = Boolean(msg.is_typing);
          const pname = String(msg.display_name || 'Someone');
          setTypingPeers((prev) => {
            if (!isTyping) {
              if (!prev[uid]) return prev;
              const next = { ...prev };
              delete next[uid];
              return next;
            }
            return { ...prev, [uid]: { name: pname, expiresAt: Date.now() + 4500 } };
          });
          return;
        }

        if (t === 'chat_message' && msg.message) {
          const chatMsg = msg.message as ChatRecord;
          setMessages((prev) => appendBounded(prev, chatMsg, 250));
          // Clear sender's typing indicator immediately
          setTypingPeers((prev) => {
            if (!prev[chatMsg.sender_id]) return prev;
            const next = { ...prev };
            delete next[chatMsg.sender_id];
            return next;
          });
          // Pop a sleek floating message toast inside the video stage when in Fullscreen or when sidebar is hidden!
          if (chatMsg.sender_id !== userId && (isFullscreenRef.current || !sidebarOpenRef.current)) {
            pushFullscreenPop(chatMsg);
          }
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

        if (t === 'reaction') {
          pushSeatReaction(
            String(msg.user_id || ''),
            typeof msg.seat_index === 'number' ? msg.seat_index : null,
            String(msg.emoji || '✨')
          );
          return;
        }

        if (t === 'subtitle_offset_updated') {
          const off = Number(msg.offset_sec || 0);
          setRoom((prev) => (prev ? { ...prev, media: { ...prev.media, subtitle_offset_sec: off } } : prev));
          return;
        }

        if (t === 'peer_joined' && typeof msg.user_id === 'string') {
          checkDeltaVersion(msg.state_version, ws);
          const joinedParticipant = msg.participant as Participant | undefined;
          if (joinedParticipant) {
            setRoom((prev) => {
              if (!prev) return prev;
              const others = prev.participants.filter((p) => p.user_id !== joinedParticipant.user_id);
              const nextP = [...others, joinedParticipant];
              return {
                ...prev,
                participants: nextP,
                disconnected_peers: prev.disconnected_peers.filter((d) => d.user_id !== joinedParticipant.user_id),
                file_match: (msg.file_match as RoomSnapshot['file_match']) || prev.file_match,
              };
            });
          }
          setPartnerNotice((cur) => (cur && cur.userId === msg.user_id ? null : cur));
          pushToast(`${String(msg.display_name)} ${msg.reconnected ? 'reconnected' : 'joined the room'}`, 'ok');
          if (!ultraLiteRef.current || meshRef.current?.hasLocalMediaActive()) {
            void meshRef.current?.connectToPeer(msg.user_id, userId > msg.user_id);
          }
          return;
        }

        if (t === 'peer_left' && typeof msg.user_id === 'string') {
          const leftUid = msg.user_id;
          meshRef.current?.disconnectPeer(leftUid);
          setTypingPeers((prev) => {
            if (!prev[leftUid]) return prev;
            const next = { ...prev };
            delete next[leftUid];
            return next;
          });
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
          pushToast(String(msg.message || 'Someone asked for a pause'), 'warn');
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
        setConnectionStalled(false);
        if (pingTimer) clearInterval(pingTimer);
        if (watchdogTimer) clearInterval(watchdogTimer);
        if (checkpointTimer) clearInterval(checkpointTimer);
        if (cancelled) return;

        // 4s strict timeout on /verify so slow/dead networks NEVER freeze reconnects!
        try {
          const ctrl = new AbortController();
          const tOut = window.setTimeout(() => ctrl.abort(), 4000);
          const check = await fetch(`/api/rooms/${encodeURIComponent(slug)}/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: submittedPassword || null }),
            signal: ctrl.signal,
          });
          window.clearTimeout(tOut);
          if (check.status === 401 || check.status === 429) {
            const d = await check.json().catch(() => ({}));
            setPasswordGate(d.error || 'This room requires a PIN / password.');
            return;
          }
        } catch {
          // Network offline or tunnel rotating — keep retrying cleanly!
        }

        if (meshRef.current?.hasOpenP2PChannel()) {
          setP2pFailoverActive(true);
        }
        attempts += 1;
        setReconnectAttempt(attempts);
        // Exponential backoff with jitter (1s -> 2s -> 4s -> 8s -> 12s max)
        const baseDelay = Math.min(12_000, 1000 * Math.pow(2, Math.min(4, attempts - 1)));
        const jitter = Math.round(Math.random() * 600);
        reconnectTimer = window.setTimeout(connect, baseDelay + jitter);
      };
    };

    connect();
    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnlineOrVisible);
      document.removeEventListener('visibilitychange', onVis);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (watchdogTimer) clearInterval(watchdogTimer);
      if (checkpointTimer) clearInterval(checkpointTimer);
      wsRef.current?.close();
    };
  }, [slug, userId, submittedPassword, reconnectNowTick, applyRemotePlayback, ensureMeshConnections, pushToast, pushSeatReaction, pushFullscreenPop]);

  // Load ~/KinoSync Movies library once on Host computer
  useEffect(() => {
    fetch('/api/movies-folder')
      .then((r) => r.json())
      .then((d) => {
        if (d.folder) setLibraryFolder(d.folder);
        if (Array.isArray(d.files)) setLibraryMovies(d.files);
      })
      .catch(() => {});
  }, []);

  // Fetch room subtitles off-band via HTTP whenever `subtitle_rev` increments!
  const subRev = room?.media.subtitle_rev || 0;
  const subName = room?.media.subtitle_name || null;
  useEffect(() => {
    if (!subName || subRev === 0) {
      setSubtitleVtt(null);
      return;
    }
    let active = true;
    fetch(`/api/rooms/${encodeURIComponent(slug)}/subtitle.vtt?v=${subRev}`)
      .then((r) => (r.ok ? r.text() : null))
      .then((txt) => {
        if (active) setSubtitleVtt(txt);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [slug, subRev, subName]);

  const parsedCues = useMemo(() => parseWebVttCues(subtitleVtt), [subtitleVtt]);
  const activeSubtitle = useMemo(
    () => findActiveCue(parsedCues, currentTime, room?.media.subtitle_offset_sec || 0),
    [parsedCues, currentTime, room?.media.subtitle_offset_sec]
  );

  // Build shifted native `<track>` Blob URL for iOS Safari fullscreen fallback
  useEffect(() => {
    if (parsedCues.length === 0) {
      setSubtitleTrackUrl((prev) => {
        disposerRef.current?.revokeBlobUrl(prev);
        return null;
      });
      return;
    }
    const vtt = buildShiftedVtt(parsedCues, room?.media.subtitle_offset_sec || 0);
    const blob = new Blob([vtt], { type: 'text/vtt' });
    const nextUrl = disposerRef.current!.createBlobUrl(blob);
    setSubtitleTrackUrl((prev) => {
      disposerRef.current?.revokeBlobUrl(prev);
      return nextUrl;
    });
  }, [parsedCues, room?.media.subtitle_offset_sec]);

  // Compute effective <video> URL for Movie Sync (Per-Viewer Hybrid!)
  const effectiveMovieSrc = useMemo(() => {
    if (activeApp !== 'twin_play') return '';
    if (viewerSourceMode === 'local_file' && localVideoUrl) {
      return localVideoUrl;
    }
    if (viewerSourceMode === 'direct_url' && directLinkUrl) {
      if (directLinkUseProxy || directLinkUrl.toLowerCase().includes('.m3u8')) {
        return `/api/media/proxy?url=${encodeURIComponent(directLinkUrl)}`;
      }
      return directLinkUrl;
    }
    if (viewerSourceMode === 'host_stream' && hostToken) {
      if (needsHostRemux) {
        return `/media/${hostToken}/remux.mp4?start=${remuxStartOffset}&quality=${streamQuality}`;
      }
      return `/media/${hostToken}/stream`;
    }
    if (viewerSourceMode === 'none' && isLocalHost && hostToken) {
      if (needsHostRemux) {
        return `/media/${hostToken}/remux.mp4?start=${remuxStartOffset}&quality=${streamQuality}`;
      }
      return `/media/${hostToken}/stream`;
    }
    return '';
  }, [
    activeApp,
    viewerSourceMode,
    localVideoUrl,
    directLinkUrl,
    directLinkUseProxy,
    hostToken,
    needsHostRemux,
    remuxStartOffset,
    streamQuality,
    isLocalHost,
  ]);

  // Lazy-load HLS.js ONLY when a Direct Link `.m3u8` stream is active!
  const isHlsMovie = Boolean(
    activeApp === 'twin_play' &&
      viewerSourceMode === 'direct_url' &&
      directLinkUrl &&
      directLinkUrl.toLowerCase().includes('.m3u8')
  );

  useEffect(() => {
    hlsRef.current?.destroy();
    hlsRef.current = null;
    isLiveHlsRef.current = false;

    const video = videoRef.current;
    if (!video || !isHlsMovie || !effectiveMovieSrc) return;

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = effectiveMovieSrc;
      return;
    }

    let active = true;
    import('hls.js')
      .then(({ default: Hls }) => {
        if (!active || !videoRef.current) return;
        if (Hls.isSupported()) {
          const hls = new Hls({ maxBufferLength: 20, maxMaxBufferLength: 40 });
          hls.on(Hls.Events.LEVEL_LOADED, (_ev, data) => {
            isLiveHlsRef.current = Boolean(data.details?.live);
          });
          hls.on(Hls.Events.ERROR, (_ev, data) => {
            if (data.fatal) {
              if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
              else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
              else pushToast('Stream encountered a playback error — check that the link is active.', 'error');
            }
          });
          hls.loadSource(effectiveMovieSrc);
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
  }, [isHlsMovie, effectiveMovieSrc, pushToast]);

  // Handle Local Movie File Selection (or OPFS Downloaded File Hot-Swap!)
  const handleSelectLocalMovie = useCallback(
    async (file: File, sourceKind: MediaSourceKind = 'local_file', isHotSwap = false) => {
      disposerRef.current?.revokeBlobUrl(localVideoUrl);
      const url = disposerRef.current!.createBlobUrl(file);
      audioCheckDoneRef.current = false;
      setLocalAudioWarning(null);
      setUseHostAudioFix(false);
      setRemuxStartOffset(0);
      setLocalVideoUrl(url);
      setLocalFileName(file.name);
      setViewerSourceMode('local_file');

      const fileHash = await computePartialFileHash(file);
      const tempVid = document.createElement('video');
      tempVid.preload = 'metadata';
      tempVid.src = url;
      const probedDur: number = await new Promise((resolve) => {
        let done = false;
        const finish = (val: number) => {
          if (done) return;
          done = true;
          window.clearTimeout(timer);
          resolve(val);
        };
        const timer = window.setTimeout(() => finish(0), 2500);
        tempVid.onloadedmetadata = () => finish(Number.isFinite(tempVid.duration) ? tempVid.duration : 0);
        tempVid.onerror = () => finish(0);
      });
      tempVid.removeAttribute('src');
      tempVid.load();

      const meta: LocalFileInfo = {
        file_name: file.name,
        size_bytes: file.size,
        file_hash: fileHash,
        duration_sec: probedDur,
        has_audio: true,
        source_kind: sourceKind,
      };
      activeSourceMetaRef.current = meta;
      sendEvent({ type: 'local_file_loaded', ...meta });
      pushToast(
        isHotSwap
          ? `Switched to local copy "${file.name}" — now using 0 KB/s video data!`
          : `Loaded local file: ${file.name} (${formatBytes(file.size)})`,
        'ok'
      );
    },
    [localVideoUrl, sendEvent, pushToast]
  );

  // Zero-RAM OPFS Download + Exact-Timestamp Hot-Swap (works for Host Copy AND Pasted Direct Links!)
  const startOpfsDownloadAndSwap = useCallback(
    async (downloadUrl: string, fileName: string) => {
      downloadAbortRef.current?.abort();
      const ctrl = new AbortController();
      downloadAbortRef.current = ctrl;

      setDownloadProg({
        fileName,
        receivedBytes: 0,
        totalBytes: 0,
        percent: 0,
        bytesPerSec: 0,
        status: 'downloading',
      });

      try {
        const res = await downloadMovieZeroRam({
          url: downloadUrl,
          fileName,
          signal: ctrl.signal,
          onProgress: (p) => setDownloadProg({ ...p, fileName }),
        });

        if (res.mode === 'opfs' && res.file) {
          suppressSyncUntilRef.current = Date.now() + 2000;
          await handleSelectLocalMovie(res.file, 'downloaded_local', true);
          setDownloadProg({
            fileName,
            file: res.file,
            receivedBytes: res.file.size,
            totalBytes: res.file.size,
            percent: 100,
            bytesPerSec: 0,
            status: 'completed',
          });
        } else {
          pushToast('Started browser download — click Open Local Movie once finished!', 'info');
          setDownloadProg(null);
        }
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') {
          setDownloadProg(null);
          pushToast('Download paused.', 'info');
          return;
        }
        setDownloadProg(null);
        pushToast(e instanceof Error ? e.message : 'Download interrupted.', 'warn');
      }
    },
    [handleSelectLocalMovie, pushToast]
  );

  // Handle Direct Video / Cloud Link (Dropbox, Google Drive, OneDrive, MP4, MKV, M3U8) in Hybrid Twin-Play
  const handleLoadDirectLink = useCallback(
    (rawUrl: string, autoDownload: boolean) => {
      let normalized = /^https?:\/\//i.test(rawUrl) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
      let needsProxyImmediately = false;
      try {
        const parsed = new URL(normalized);
        const host = parsed.hostname.toLowerCase();
        // Auto-convert Dropbox share links (`?dl=0` -> `?dl=1`) for direct streaming!
        if (host.includes('dropbox.com')) {
          parsed.searchParams.set('dl', '1');
          normalized = parsed.toString();
          needsProxyImmediately = true;
        }
        // Auto-convert Google Drive share links (`/file/d/<ID>/view`) to direct download/stream endpoint!
        if (host === 'drive.google.com') {
          const m = parsed.pathname.match(/\/file\/d\/([^/]+)/);
          const id = m?.[1] || parsed.searchParams.get('id');
          if (id) {
            normalized = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
            needsProxyImmediately = true;
          }
        }
      } catch {
        // leave as-is
      }

      const name = guessNameFromUrl(normalized);
      audioCheckDoneRef.current = false;
      setLocalAudioWarning(null);
      setDirectLinkUrl(normalized);
      setDirectLinkUseProxy(needsProxyImmediately);
      setViewerSourceMode('direct_url');
      setLocalFileName(name);

      const meta: LocalFileInfo = {
        file_name: name,
        size_bytes: 0,
        file_hash: '',
        duration_sec: 0,
        has_audio: true,
        source_kind: 'direct_url',
      };
      activeSourceMetaRef.current = meta;
      sendEvent({ type: 'local_file_loaded', ...meta });

      if (autoDownload) {
        const proxyDl = `/api/media/proxy?url=${encodeURIComponent(normalized)}&download=1`;
        void startOpfsDownloadAndSwap(proxyDl, name);
      } else {
        pushToast(`Streaming "${name}" in sync (friends with local files stay offline at 0 KB/s!).`, 'ok');
      }
    },
    [sendEvent, startOpfsDownloadAndSwap, pushToast]
  );

  const handleStreamFromHost = useCallback(() => {
    if (!hostToken) return;
    audioCheckDoneRef.current = false;
    setLocalAudioWarning(null);
    triggerRemuxSeek(computeAuthoritativeTarget());
    setViewerSourceMode('host_stream');
    const name = hostInfo?.file_name || roomRef.current?.media.title || 'Host Movie';
    setLocalFileName(name);
    const meta: LocalFileInfo = {
      file_name: name,
      size_bytes: hostInfo?.size_bytes || 0,
      file_hash: hostInfo?.file_hash || '',
      duration_sec: hostInfo?.duration_sec || 0,
      has_audio: true,
      source_kind: 'host_stream',
    };
    activeSourceMetaRef.current = meta;
    sendEvent({ type: 'local_file_loaded', ...meta });
    pushToast(`Streaming "${name}" from host (other viewers stay on their local files!).`, 'ok');
  }, [hostToken, hostInfo, computeAuthoritativeTarget, sendEvent, pushToast]);

  const handleDownloadHostCopy = useCallback(() => {
    if (!hostToken) return;
    const name = hostInfo?.file_name || 'movie.mp4';
    // Stream immediately in sync while downloading in background!
    if (viewerSourceMode === 'none') {
      handleStreamFromHost();
    }
    void startOpfsDownloadAndSwap(`/media/${hostToken}/download`, name);
  }, [hostToken, hostInfo, viewerSourceMode, handleStreamFromHost, startOpfsDownloadAndSwap]);

  // Playback Controls (Unified for Movie Sync & YouTube)
  const emitSync = useCallback(
    (action: 'play' | 'pause' | 'seek' | 'rate', posSec?: number, durSec?: number, rate?: number) => {
      const v = videoRef.current;
      const effPos =
        posSec !== undefined
          ? posSec
          : v
            ? (isUsingHostRemux ? remuxOffsetRef.current : 0) + v.currentTime
            : currentTime;
      const effDur =
        durSec !== undefined
          ? durSec
          : isUsingHostRemux
            ? hostInfo?.duration_sec || duration
            : v && Number.isFinite(v.duration)
              ? v.duration
              : duration;
      sendEvent({
        type: 'sync_control',
        action,
        position_sec: effPos,
        duration_sec: effDur,
        playback_rate: rate,
      });
    },
    [currentTime, duration, hostInfo?.duration_sec, isUsingHostRemux, sendEvent]
  );

  const togglePlayPause = useCallback(() => {
    if (activeApp === 'web_player' && ytRef.current) {
      ytRef.current.togglePlayPause();
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    suppressSyncUntilRef.current = Date.now() + 900;
    const effPos = (isUsingHostRemux ? remuxOffsetRef.current : 0) + v.currentTime;
    if (v.paused) {
      v.play().catch(() => {});
      emitSync('play', effPos);
    } else {
      v.pause();
      emitSync('pause', effPos);
    }
  }, [activeApp, emitSync, isUsingHostRemux]);

  const seekTo = useCallback(
    (sec: number) => {
      if (activeApp === 'web_player' && ytRef.current) {
        ytRef.current.seekTo(sec);
        return;
      }
      const maxDur = isUsingHostRemux ? hostInfo?.duration_sec || duration : duration;
      const clamped = Math.max(0, maxDur > 0 ? Math.min(maxDur, sec) : sec);
      suppressSyncUntilRef.current = Date.now() + 1100;
      setCurrentTime(clamped);
      if (isUsingHostRemux) {
        triggerRemuxSeek(clamped);
      } else if (videoRef.current) {
        videoRef.current.currentTime = clamped;
      }
      emitSync('seek', clamped);
    },
    [activeApp, duration, hostInfo?.duration_sec, isUsingHostRemux, emitSync, triggerRemuxSeek]
  );

  // Debounced Buffer-Hold emitter (ignores <900ms micro-stalls & local seeks)
  const reportBuffering = useCallback(
    (waiting: boolean) => {
      if (bufferDebounceRef.current) {
        window.clearTimeout(bufferDebounceRef.current);
        bufferDebounceRef.current = null;
      }
      if (waiting) {
        bufferDebounceRef.current = window.setTimeout(() => {
          if (!reportingBufferRef.current && Date.now() >= suppressSyncUntilRef.current) {
            reportingBufferRef.current = true;
            sendEvent({ type: 'buffering_state', buffering: true });
          }
        }, 900);
      } else if (reportingBufferRef.current) {
        reportingBufferRef.current = false;
        sendEvent({ type: 'buffering_state', buffering: false });
      }
    },
    [sendEvent]
  );

  // Voice / Cam / Screen Share Controls
  const explainMediaError = useCallback(
    (err: unknown, device: 'Microphone' | 'Camera' | 'Screen Share') => {
      if (!window.isSecureContext || !navigator.mediaDevices) {
        pushToast(`${device} requires an HTTPS Internet Link on mobile/browsers.`, 'warn');
        return;
      }
      const name = (err as { name?: string })?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        pushToast(`${device} permission was blocked — allow it in your browser address bar and try again.`, 'warn');
      } else if (name === 'NotFoundError') {
        pushToast(`No ${device.toLowerCase()} detected on this device.`, 'error');
      } else {
        pushToast(`Could not start ${device.toLowerCase()}. Check permissions and try again.`, 'warn');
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
      if (!nextMuted && roomRef.current) ensureMeshConnections(roomRef.current.participants, true);
      sendEvent({ type: 'media_presence', mic_muted: nextMuted });
      pushToast(nextMuted ? 'Microphone muted' : 'Microphone live', 'ok');
    } catch (err) {
      explainMediaError(err, 'Microphone');
    }
  }, [micMuted, sendEvent, pushToast, explainMediaError, ensureMeshConnections]);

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
      if (nextOn && roomRef.current) ensureMeshConnections(roomRef.current.participants, true);
      sendEvent({ type: 'media_presence', cam_on: nextOn });
      pushToast(nextOn ? 'Camera turned on' : 'Camera turned off', 'ok');
    } catch (err) {
      explainMediaError(err, 'Camera');
    }
  }, [camOn, sendEvent, pushToast, explainMediaError, ensureMeshConnections]);

  const handleToggleDeafen = useCallback(() => {
    setDeafened((prev) => {
      const next = !prev;
      meshRef.current?.setDeafened(next);
      sendEvent({ type: 'media_presence', deafened: next });
      return next;
    });
  }, [sendEvent]);

  const handleToggleSpatial = useCallback(() => {
    setSpatialAudio((prev) => {
      const next = !prev;
      meshRef.current?.setSpatialEnabled(next);
      return next;
    });
  }, []);

  const toggleScreenShare = async (preset: ScreenSharePreset = screenPreset) => {
    if (screenSharing) {
      meshRef.current?.stopScreenShare();
      setLocalScreenStream(null);
      setScreenSharing(false);
      sendEvent({ type: 'media_presence', screen_sharing: false });
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      pushToast('Screen sharing requires a desktop browser.', 'warn');
      return;
    }
    try {
      const s = await meshRef.current?.startScreenShare(preset);
      if (s) {
        setLocalScreenStream(s);
        setScreenSharing(true);
        if (roomRef.current) ensureMeshConnections(roomRef.current.participants, true);
        sendEvent({ type: 'switch_app', app: 'screen_share', title: `${displayName}'s Screen` });
        sendEvent({ type: 'media_presence', screen_sharing: true });
      }
    } catch (err) {
      explainMediaError(err, 'Screen Share');
    }
  };

  // Auto-advance Up-Next Queue when YouTube video ends!
  const handleMediaEnded = useCallback(() => {
    if (activeApp !== 'web_player') return;
    const nextItem = queueRef.current[0];
    if (!nextItem) return;
    const isHostOrMod =
      isLocalHost ||
      roomRef.current?.participants.find((p) => p.user_id === userId)?.role === 'host' ||
      roomRef.current?.participants[0]?.user_id === userId;
    if (!isHostOrMod) return;
    sendEvent({ type: 'queue_remove', id: nextItem.id });
    sendEvent({ type: 'switch_app', app: 'web_player', url: nextItem.url, title: nextItem.title, autoplay: true });
    pushToast(`Playing next in queue: ${nextItem.title}`, 'ok');
  }, [activeApp, isLocalHost, userId, sendEvent, pushToast]);

  // Keyboard Shortcuts (Works across BOTH Movie Sync AND YouTube!)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'l') {
        e.preventDefault();
        const cur = activeApp === 'web_player' ? ytRef.current?.getCurrentTime() || currentTime : currentTime;
        seekTo(cur + 5);
      } else if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'j') {
        e.preventDefault();
        const cur = activeApp === 'web_player' ? ytRef.current?.getCurrentTime() || currentTime : currentTime;
        seekTo(cur - 5);
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (!document.fullscreenElement) stageRef.current?.requestFullscreen?.().catch(() => {});
        else document.exitFullscreen?.().catch(() => {});
      } else if (e.key.toLowerCase() === 'm') {
        if (activeApp === 'web_player' && ytRef.current) ytRef.current.toggleMute();
        else setMuted((v) => !v);
      } else if (e.key.toLowerCase() === 'v') {
        void toggleMic();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (e.key.toLowerCase() === 'g' && roomRef.current?.media.subtitle_name) {
        sendEvent({
          type: 'subtitle_offset',
          offset_sec: +(roomRef.current.media.subtitle_offset_sec - 0.1).toFixed(1),
        });
      } else if (e.key.toLowerCase() === 'h' && roomRef.current?.media.subtitle_name) {
        sendEvent({
          type: 'subtitle_offset',
          offset_sec: +(roomRef.current.media.subtitle_offset_sec + 0.1).toFixed(1),
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeApp, currentTime, togglePlayPause, seekTo, toggleMic, sendEvent]);

  // Fullscreen & Responsive Split Listeners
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
    const clamped = Math.max(28, Math.min(84, Math.round(pct)));
    setMobileStagePct(clamped);
    try {
      localStorage.setItem('kinosync_mobile_split_pct', String(clamped));
    } catch {
      // ignore
    }
  }, []);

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

  const handleMouseMoveStage = () => {
    setControlsVisible(true);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(() => {
      if (roomRef.current?.media.playing) setControlsVisible(false);
    }, 2400);
  };

  // Gates: Kicked / Password / Knock / Loading
  if (kickedMsg) {
    return (
      <div style={{ height: '100%', display: 'grid', placeItems: 'center', padding: 20 }}>
        <div className="card" style={{ maxWidth: 420, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <AlertTriangle size={34} color="var(--danger)" style={{ margin: '0 auto' }} />
          <div style={{ fontWeight: 700, fontSize: 16 }}>{kickedMsg}</div>
          <button type="button" className="btn btn-primary" onClick={onExitLobby}>
            Back to Lobby
          </button>
        </div>
      </div>
    );
  }

  if (passwordGate) {
    return (
      <div style={{ height: '100%', display: 'grid', placeItems: 'center', padding: 20 }}>
        <form
          className="card"
          style={{ maxWidth: 400, width: '100%', display: 'flex', flexDirection: 'column', gap: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            setSubmittedPassword(passwordInput);
            setPasswordGate(null);
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 16 }}>Room PIN Required</div>
          <div style={{ fontSize: 12.5, color: 'var(--warn)' }}>{passwordGate}</div>
          <input
            className="input"
            type="password"
            value={passwordInput}
            onChange={(e) => setPasswordInput(e.target.value)}
            placeholder="Enter room PIN…"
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
      <div style={{ height: '100%', display: 'grid', placeItems: 'center', padding: 20 }}>
        <div className="card" style={{ maxWidth: 420, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Hand size={34} color="var(--accent)" style={{ margin: '0 auto' }} />
          <div style={{ fontWeight: 700, fontSize: 16 }}>Waiting for Host Approval</div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            The host of <strong>{slug}</strong> has been notified. You&apos;ll enter automatically as soon as they allow you in.
          </div>
          <button type="button" className="btn" onClick={onExitLobby}>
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
          <div style={{ fontWeight: 650, fontSize: 16 }}>Entering Screening Room…</div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Connecting securely to the host&apos;s room.
          </div>
          <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginTop: 4 }}>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setReconnectNowTick((n) => n + 1)}>
              Retry Now
            </button>
            <button type="button" className="btn btn-sm" onClick={onExitLobby}>
              Back to Lobby
            </button>
          </div>
        </div>
      </div>
    );
  }

  const self = room.participants.find((p) => p.user_id === userId);
  const isMod = self?.role === 'host' || self?.role === 'mod' || isLocalHost;
  const canControl =
    room.control_mode === 'shared' ||
    (room.control_mode === 'mods' && isMod) ||
    (room.control_mode === 'host_only' && (self?.role === 'host' || isLocalHost));
  const ytVideoId = activeApp === 'web_player' ? extractYouTubeVideoId(room.media.media_url) : null;
  const sceneClass =
    room.environment === 'lounge' ? 'env-lounge' : room.environment === 'void' ? 'env-void' : 'env-cinema';
  const effectiveDuration = isUsingHostRemux ? hostInfo?.duration_sec || duration : duration;

  const partnerAgoSec = partnerNotice ? Math.max(1, Math.floor((noticeTick - partnerNotice.atMs) / 1000)) : 0;
  const partnerAgoLabel = partnerAgoSec < 60 ? `${partnerAgoSec}s ago` : `${Math.floor(partnerAgoSec / 60)}m ago`;

  return (
    <div className={`room-shell ${sceneClass} ${houseLights && room.media.playing ? 'house-lights-dim' : ''}`}>
      {/* Toast Stack */}
      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast-item">
            {t.level === 'warn' && <AlertTriangle size={14} color="var(--warn)" />}
            {t.level === 'ok' && <CheckCircle2 size={14} color="var(--ok)" />}
            <span>{t.text}</span>
          </div>
        ))}
      </div>

      {/* Uncluttered Single-Row Room Topbar (Zero horizontal scroll, mobile-safe at 390px!) */}
      <header className="room-topbar">
        <div className="room-topbar-left">
          <button
            type="button"
            className="btn btn-icon btn-ghost room-topbar-chrome"
            onClick={onExitLobby}
            title="Back to Lobby"
            aria-label="Back to Lobby"
          >
            <ArrowLeft size={16} />
          </button>
          <span
            className="room-topbar-chrome hide-mobile"
            style={{
              fontWeight: 650,
              fontSize: 13.5,
              letterSpacing: '-0.01em',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              maxWidth: 180,
            }}
          >
            {room.name}
          </span>
          <span className="connection-critical" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
            {wsConnected && !connectionStalled ? (
              <>
                <SignalBars rttMs={self?.rtt_ms || lastRttRef.current} online compact />
                <span className="hide-mobile" style={{ color: 'var(--text-secondary)' }}>
                  {ultraLiteSync ? 'Ultra-Lite' : 'Synced'}
                </span>
              </>
            ) : p2pFailoverActive ? (
              <span className="pill pill-accent" style={{ fontSize: 10.5, padding: '2px 7px' }}>
                Backup Link
              </span>
            ) : (
              <span className="pill pill-danger" style={{ fontSize: 10.5, padding: '2px 7px' }}>
                <WifiOff size={11} /> <span className="hide-mobile">{connectionStalled ? 'Stalled' : 'Offline'}</span>
              </span>
            )}
          </span>
        </div>

        {/* Clean Segmented 3-Activity Switcher */}
        <nav className="room-topbar-center room-topbar-chrome" aria-label="Room activity">
          <div className="activity-segment">
            <button
              type="button"
              className={`activity-tab ${activeApp === 'twin_play' ? 'active' : ''}`}
              onClick={() => sendEvent({ type: 'switch_app', app: 'twin_play' })}
            >
              <Film size={13} /> Movie
            </button>
            <button
              type="button"
              className={`activity-tab ${activeApp === 'web_player' ? 'active' : ''}`}
              onClick={() => sendEvent({ type: 'switch_app', app: 'web_player' })}
            >
              <Youtube size={13} /> YouTube
            </button>
            <button
              type="button"
              className={`activity-tab ${activeApp === 'screen_share' ? 'active' : ''}`}
              onClick={() => sendEvent({ type: 'switch_app', app: 'screen_share' })}
            >
              <Monitor size={13} /> Screen
            </button>
          </div>
        </nav>

        {/* Right Compact Controls */}
        <div className="room-topbar-right room-topbar-chrome">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setShowInvite(true)} title="Invite watchmates">
            <Share2 size={13} /> <span className="hide-mobile">Invite</span>
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => {
              manualProfileOpenRef.current = true;
              setShowProfileModal(true);
            }}
            title="Your Profile & Avatar"
            style={{ gap: 6, paddingInline: 6 }}
          >
            <UserAvatar name={displayName} color={avatarColor} userId={userId} avatarRev={avatarRev} avatarUrl={avatarUrl} size={22} />
            <span className="hide-mobile" style={{ maxWidth: 90, overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {displayName}
            </span>
          </button>
          {isMod && (
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              onClick={() => setShowSettings(true)}
              title="Room Settings & Seats"
              aria-label="Room Settings"
            >
              <Settings size={15} />
            </button>
          )}
          <button
            type="button"
            className="btn btn-icon btn-ghost hide-mobile"
            onClick={() => setShowShortcuts(true)}
            title="Keyboard Shortcuts"
            aria-label="Keyboard Shortcuts"
          >
            <HelpCircle size={15} />
          </button>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={() => setSidebarOpen((v) => !v)}
            title="Toggle Sidebar (Tab)"
            aria-label="Toggle Sidebar"
          >
            {sidebarOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
          </button>
        </div>
      </header>

      {/* Non-Dimming Self-Disconnect / Stalled Connection Banner */}
      {(!wsConnected || connectionStalled) && (
        <div className={`status-banner disconnect-banner ${p2pFailoverActive ? 'info' : 'danger'}`} role="alert">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <WifiOff size={15} />
            <span>
              {p2pFailoverActive
                ? 'Room server interrupted — Backup Link is keeping playback synced while reconnecting…'
                : connectionStalled
                  ? 'Your internet connection stalled — checking the link now…'
                  : `Connection lost — reconnecting automatically${reconnectAttempt > 0 ? ` (attempt #${reconnectAttempt})` : ''}…`}
            </span>
          </div>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setReconnectNowTick((n) => n + 1)}>
            Reconnect Now
          </button>
        </div>
      )}

      {/* Non-Dimming Actionable Partner Disconnect Banner */}
      {partnerNotice && (
        <div className="status-banner partner-banner warn" role="status">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <WifiOff size={15} color="var(--warn)" />
            <span>
              <strong>{partnerNotice.name}</strong> disconnected {partnerAgoLabel}
              {partnerNotice.pausedAtSec !== null
                ? ` • Paused at ${formatTimecode(partnerNotice.pausedAtSec)} so they don't miss anything`
                : ' • Holding their seat while they reconnect'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {partnerNotice.pausedAtSec !== null && !room.media.playing && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  setPartnerNotice(null);
                  togglePlayPause();
                }}
              >
                Resume Anyway
              </button>
            )}
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPartnerNotice(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Workspace */}
      <div ref={roomBodyRef} className={`room-body ${draggingSplit ? 'dragging-split' : ''}`}>
        <main
          className="stage-column"
          style={
            isStackedLayout
              ? sidebarOpen
                ? { height: `${mobileStagePct}%`, flex: '0 0 auto' }
                : { height: '100%', flex: '1 1 100%' }
              : undefined
          }
        >
          {/* Resume Checkpoint Banner */}
          {resumeBanner && (
            <div className="status-banner accent">
              <span>
                Resume <strong>{resumeBanner.title}</strong> from{' '}
                <strong className="mono">{formatTimecode(resumeBanner.position_sec)}</strong>?
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    seekTo(Math.max(0, resumeBanner.position_sec - 2));
                    setResumeBanner(null);
                  }}
                >
                  Resume
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setResumeBanner(null)}>
                  Start Over
                </button>
              </div>
            </div>
          )}

          {/* Edition Mismatch Banner with 1-Click Recovery */}
          {activeApp === 'twin_play' && room.file_match.status === 'duration_mismatch' && (
            <div className="status-banner danger">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertTriangle size={14} color="var(--danger)" />
                <span>{room.file_match.message}</span>
              </div>
              {hostToken && (
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="btn btn-sm btn-primary" onClick={handleStreamFromHost}>
                    Use Host&apos;s Exact Copy
                  </button>
                  <button type="button" className="btn btn-sm" onClick={handleDownloadHostCopy}>
                    <Download size={12} /> Download Copy
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Stage Viewport */}
          <div
            ref={stageRef}
            className="stage-viewport"
            onMouseMove={handleMouseMoveStage}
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
            {/* 1. SCREEN SHARE ACTIVITY */}
            {activeApp === 'screen_share' && (
              <div style={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center', position: 'relative' }}>
                {activeScreenStream ? (
                  <video ref={screenVideoRef} autoPlay playsInline className="video-el" />
                ) : (
                  <div className="theater-empty-stage">
                    <div className="theater-eyebrow">Live Screen &amp; Tab Share</div>
                    <h2 className="theater-headline">Share Netflix, Prime, or Any Tab With Audio</h2>
                    <p className="theater-sub">
                      Pick a browser tab and check <strong>&ldquo;Also share tab audio&rdquo;</strong> so everyone hears crisp sound with zero browser crashes.
                    </p>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                      {(
                        [
                          ['saver', 'Smooth 720p (Slow Internet)'],
                          ['crisp', 'Crisp 1080p'],
                          ['high', 'High 60fps'],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          className={`btn btn-sm ${screenPreset === id ? 'btn-active' : ''}`}
                          onClick={() => setScreenPreset(id)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button type="button" className="btn btn-primary" onClick={() => void toggleScreenShare(screenPreset)}>
                      <Monitor size={15} /> Start Screen Share
                    </button>
                  </div>
                )}
                {screenSharing && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    style={{ position: 'absolute', top: 14, right: 14, zIndex: 20 }}
                    onClick={() => void toggleScreenShare()}
                  >
                    Stop Sharing
                  </button>
                )}
              </div>
            )}

            {/* 2. YOUTUBE SYNC ACTIVITY */}
            {activeApp === 'web_player' &&
              (ytVideoId ? (
                <YouTubeSyncStage
                  ref={ytRef}
                  videoId={ytVideoId}
                  playing={room.media.playing}
                  positionSec={room.media.position_sec}
                  durationSec={room.media.duration_sec}
                  playbackRate={room.media.playback_rate}
                  stateUpdatedAtMs={room.media.state_updated_at_ms}
                  serverOffsetMs={serverOffsetMsRef.current}
                  remoteSyncNonce={remoteSyncNonce}
                  canControl={canControl}
                  subtitlesActive={Boolean(room.media.subtitle_name)}
                  houseLights={houseLights}
                  controlsVisible={controlsVisible}
                  subtitleTrackUrl={subtitleTrackUrl}
                  onSyncEmit={(action, pos, dur, rate) => emitSync(action, pos, dur, rate)}
                  onBufferingChange={reportBuffering}
                  onLoadNewUrl={(url, title) =>
                    sendEvent({ type: 'switch_app', app: 'web_player', url, title: title || url, autoplay: true })
                  }
                  onQueueVideo={(url, title) => {
                    sendEvent({ type: 'queue_add', title, url, media_type: 'youtube' });
                    pushToast(`Added "${title}" to Up Next queue.`, 'ok');
                  }}
                  onOpenSubtitles={() => setShowSubtitles(true)}
                  onToggleLights={() => setHouseLights((v) => !v)}
                  onToggleFullscreen={() => {
                    if (!document.fullscreenElement) stageRef.current?.requestFullscreen?.().catch(() => {});
                    else document.exitFullscreen?.().catch(() => {});
                  }}
                  onRequestPause={() => sendEvent({ type: 'request_pause' })}
                  onEnded={handleMediaEnded}
                  onTimeUpdate={(cur, dur) => {
                    setCurrentTime(cur);
                    if (dur > 0) setDuration(dur);
                  }}
                />
              ) : (
                <MiniYouTubeBrowser
                  onPlayVideo={(url, title) =>
                    sendEvent({ type: 'switch_app', app: 'web_player', url, title, autoplay: true })
                  }
                  onQueueVideo={(url, title) => {
                    sendEvent({ type: 'queue_add', title, url, media_type: 'youtube' });
                    pushToast(`Added "${title}" to Up Next queue.`, 'ok');
                  }}
                />
              ))}

            {/* 3. MOVIE SYNC (TWIN-PLAY + HYBRID) ACTIVITY */}
            {activeApp === 'twin_play' && (
              <>
                {effectiveMovieSrc ? (
                  <>
                    <video
                      ref={videoRef}
                      key={isUsingHostRemux ? `remux-${hostToken}-${streamQuality}-${remuxStartOffset}-${remuxSeekNonce}` : 'movie-player'}
                      src={isHlsMovie ? undefined : effectiveMovieSrc}
                      className="video-el"
                      muted={muted}
                      playsInline
                      onClick={togglePlayPause}
                      onLoadedMetadata={(e) => {
                        const v = e.currentTarget;
                        if (!isUsingHostRemux && Number.isFinite(v.duration) && v.duration > 0) {
                          setDuration(v.duration);
                          // Report probed duration for Direct Video Links so edition match works in Hybrid mode!
                          if (viewerSourceMode === 'direct_url' && activeSourceMetaRef.current && activeSourceMetaRef.current.duration_sec === 0) {
                            activeSourceMetaRef.current = { ...activeSourceMetaRef.current, duration_sec: v.duration };
                            sendEvent({ type: 'local_file_loaded', ...activeSourceMetaRef.current });
                          }
                        }
                        v.volume = volume;
                        const probe = detectBrowserAudioSupport(v, false);
                        if (!probe.hasAudio) setLocalAudioWarning(probe.warning);

                        const target = computeAuthoritativeTarget();
                        if (!isUsingHostRemux && !isLiveHlsRef.current && target > 0.5 && (!v.duration || target < v.duration)) {
                          suppressSyncUntilRef.current = Date.now() + 1200;
                          try {
                            v.currentTime = target;
                          } catch {
                            // ignore
                          }
                        }
                        if (roomRef.current?.media.playing) {
                          v.play()
                            .then(() => setAutoplayBlocked(false))
                            .catch(() => setAutoplayBlocked(true));
                        }
                      }}
                      onTimeUpdate={(e) => {
                        const v = e.currentTarget;
                        const eff = (isUsingHostRemux ? remuxOffsetRef.current : 0) + v.currentTime;
                        setCurrentTime(eff);
                      }}
                      onWaiting={() => reportBuffering(true)}
                      onCanPlay={() => reportBuffering(false)}
                      onPlay={() => {
                        if (Date.now() < suppressSyncUntilRef.current) return;
                        if (roomRef.current?.media.playing) return;
                        suppressSyncUntilRef.current = Date.now() + 800;
                        emitSync('play');
                      }}
                      onPause={() => {
                        if (Date.now() < suppressSyncUntilRef.current) return;
                        if (!roomRef.current?.media.playing) return;
                        suppressSyncUntilRef.current = Date.now() + 800;
                        emitSync('pause');
                      }}
                      onError={() => {
                        // Automatic CORS / mixed-content fallback to SSRF-safe server proxy for pasted Direct Links!
                        if (viewerSourceMode === 'direct_url' && directLinkUrl && !directLinkUseProxy) {
                          setDirectLinkUseProxy(true);
                          pushToast('Routing link safely through KinoSync so your browser can play it…', 'info');
                        } else if (viewerSourceMode === 'direct_url') {
                          pushToast('Could not play that link — make sure it points directly to a video file or .m3u8 stream.', 'error');
                        }
                      }}
                    >
                      {subtitleTrackUrl && <track kind="subtitles" src={subtitleTrackUrl} label="Room Subtitles" default />}
                    </video>

                    <CinemaControlsHud
                      visible={controlsVisible}
                      playing={room.media.playing}
                      currentTime={currentTime}
                      duration={effectiveDuration}
                      volume={volume}
                      muted={muted}
                      subtitlesActive={Boolean(room.media.subtitle_name)}
                      houseLights={houseLights}
                      canControl={canControl}
                      extraRight={
                        <>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => setShowDeliveryModal(true)}
                            title="Stream quality, download copy, or send a movie"
                          >
                            <Gauge size={13} />{' '}
                            <span className="hide-mobile">
                              {viewerSourceMode === 'host_stream'
                                ? streamQuality === 'saver'
                                  ? '480p Saver'
                                  : streamQuality === 'smooth'
                                    ? '720p'
                                    : streamQuality === 'high'
                                      ? '1080p'
                                      : 'Original'
                                : 'Source'}
                            </span>
                          </button>
                          <label className="btn btn-sm btn-ghost" title="Switch local movie file">
                            <FolderOpen size={13} /> <span className="hide-mobile">{localFileName ? 'Swap' : 'Open'}</span>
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
                        </>
                      }
                      onTogglePlay={togglePlayPause}
                      onCommitSeek={seekTo}
                      onVolumeChange={(vol) => {
                        setVolume(vol);
                        setMuted(vol === 0);
                        if (videoRef.current) videoRef.current.volume = vol;
                      }}
                      onToggleMute={() => setMuted((m) => !m)}
                      onOpenSubtitles={() => setShowSubtitles(true)}
                      onToggleLights={() => setHouseLights((v) => !v)}
                      onToggleFullscreen={() => {
                        if (!document.fullscreenElement) stageRef.current?.requestFullscreen?.().catch(() => {});
                        else document.exitFullscreen?.().catch(() => {});
                      }}
                      onRequestPause={() => sendEvent({ type: 'request_pause' })}
                    />
                  </>
                ) : (
                  <MovieEmptyStage
                    room={room}
                    isLocalHost={isLocalHost}
                    dragOver={dragOver}
                    libraryMovies={libraryMovies}
                    libraryFolder={libraryFolder}
                    onSelectLocalFile={(f) => void handleSelectLocalMovie(f)}
                    onLoadLibraryMovie={async (m) => {
                      const res = await fetch('/api/media/register', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ slug, path: m.path }),
                      });
                      if (res.ok) {
                        setViewerSourceMode('none');
                        pushToast(`Loaded "${m.file_name}" — partners can now sync, stream, or download!`, 'ok');
                      }
                    }}
                    onOpenMoviesFolder={() => {
                      fetch('/api/movies-folder/open', { method: 'POST' }).catch(() => {});
                      pushToast(`Opened ${libraryFolder}`, 'info');
                    }}
                    onLoadDirectLink={handleLoadDirectLink}
                    onStreamFromHost={handleStreamFromHost}
                    onDownloadHostCopy={handleDownloadHostCopy}
                    onOpenDeliveryModal={() => setShowDeliveryModal(true)}
                  />
                )}
              </>
            )}

            {/* Non-Intrusive OPFS Download-While-Watching Progress Pill */}
            {downloadProg && downloadProg.status === 'downloading' && (
              <div
                style={{
                  position: 'absolute',
                  top: 14,
                  left: 14,
                  zIndex: 24,
                  padding: '7px 12px',
                  borderRadius: 10,
                  background: 'rgba(14, 14, 20, 0.92)',
                  border: '1px solid var(--accent-border)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 9,
                  fontSize: 12,
                }}
              >
                <Download size={14} color="var(--accent)" />
                <span>
                  Downloading local copy • <strong>{downloadProg.percent}%</strong>
                  {downloadProg.bytesPerSec > 0 ? ` • ${formatBytes(downloadProg.bytesPerSec)}/s` : ''}
                </span>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost"
                  style={{ width: 22, height: 22, minInlineSize: 22, minBlockSize: 22 }}
                  onClick={() => downloadAbortRef.current?.abort()}
                  aria-label="Cancel download"
                >
                  <X size={12} />
                </button>
              </div>
            )}

            {/* Buffer-Hold ("Waiting for [Name] to buffer…") Stage Pill */}
            {room.media.paused_for_buffering && (
              <div
                style={{
                  position: 'absolute',
                  top: 14,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  zIndex: 25,
                  padding: '7px 14px',
                  borderRadius: 99,
                  background: 'rgba(14, 14, 20, 0.92)',
                  border: '1px solid rgba(234, 179, 8, 0.45)',
                  color: '#f7ce55',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12.5,
                }}
              >
                <Loader2 size={14} className="ks-spin" />
                <span>Waiting for {room.media.buffering_by || 'watchmate'} to buffer…</span>
                {canControl && (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={togglePlayPause}>
                    Play Now
                  </button>
                )}
              </div>
            )}

            {/* Audio Compatibility Fix Bar */}
            {localAudioWarning && (
              <div
                style={{
                  position: 'absolute',
                  top: 54,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  zIndex: 24,
                  background: 'rgba(18, 18, 26, 0.96)',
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
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => {
                      setUseHostAudioFix(true);
                      setViewerSourceMode('host_stream');
                      triggerRemuxSeek(currentTime);
                      setLocalAudioWarning(null);
                    }}
                  >
                    Fix Audio
                  </button>
                )}
              </div>
            )}

            {/* Mobile Autoplay Unlock */}
            {autoplayBlocked && (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  background: 'rgba(6, 6, 9, 0.72)',
                  display: 'grid',
                  placeItems: 'center',
                  zIndex: 28,
                }}
              >
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '13px 22px', fontSize: 15, borderRadius: 99 }}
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
                  <Play size={16} fill="currentColor" /> Tap to Start &amp; Sync
                </button>
              </div>
            )}

            {/* Stage-Viewport-Level Shared Subtitles (Renders on BOTH Movie Sync AND YouTube!) */}
            {activeSubtitle && <div className="subtitle-cue">{activeSubtitle}</div>}

            {/* Floating Chat Message Pops in Fullscreen or When Chat Sidebar Is Hidden */}
            {fullscreenPops.length > 0 && (isFullscreen || !sidebarOpen) && (
              <div className="fullscreen-chat-pops" aria-live="polite">
                {fullscreenPops.map((pop) => (
                  <div
                    key={pop.id}
                    className="fullscreen-chat-pop"
                    onClick={() => {
                      setFullscreenPops((prev) => prev.filter((x) => x.id !== pop.id));
                      if (!isFullscreen) setSidebarOpen(true);
                    }}
                    title="Click to dismiss"
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 99,
                        background: pop.senderColor || 'var(--accent)',
                        marginTop: 5,
                        flexShrink: 0,
                      }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--accent-hover)' }}>
                        {pop.senderName}
                      </div>
                      <div
                        style={{
                          fontSize: 12.5,
                          color: 'var(--text-primary)',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {pop.content}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Floating Webcam Strip in Fullscreen (Properly Wired Deafen & Spatial Audio!) */}
            {isFullscreen && (
              <SeatsBar
                seatCount={room.seat_count}
                seatsLocked={room.seats_locked}
                isMod={isMod}
                participants={room.participants}
                disconnectedPeers={room.disconnected_peers}
                fileMatch={room.file_match}
                activeApp={activeApp}
                selfId={userId}
                selfLocalAvatarUrl={avatarUrl}
                localStream={localAvStream}
                peerStates={peerStates}
                seatReactions={seatReactions}
                mirrorCam={mirrorCam}
                lowLightBoost={lowLightBoost}
                spatialAudio={spatialAudio}
                autoDucking={autoDucking}
                ultraLiteSync={ultraLiteSync}
                micMuted={micMuted}
                camOn={camOn}
                deafened={deafened}
                onTakeSeat={(idx) => sendEvent({ type: 'seat_action', action: 'take', seat_index: idx })}
                onLeaveSeat={() => sendEvent({ type: 'seat_action', action: 'leave' })}
                onToggleMic={() => void toggleMic()}
                onToggleCam={() => void toggleCam()}
                onToggleDeafen={handleToggleDeafen}
                onToggleMirror={() => setMirrorCam((v) => !v)}
                onToggleLowLight={() => setLowLightBoost((v) => !v)}
                onToggleSpatial={handleToggleSpatial}
                onToggleAutoDuck={() => setAutoDucking((v) => !v)}
                onToggleUltraLite={() => setUltraLiteSync((v) => !v)}
                onPeerVolume={(uid, vol) => meshRef.current?.setPeerVolume(uid, vol)}
                compactFloating={true}
              />
            )}
          </div>

          {/* Cohesive Theater Seating Scene Row */}
          <SeatsBar
            seatCount={room.seat_count}
            seatsLocked={room.seats_locked}
            isMod={isMod}
            participants={room.participants}
            disconnectedPeers={room.disconnected_peers}
            fileMatch={room.file_match}
            activeApp={activeApp}
            selfId={userId}
            selfLocalAvatarUrl={avatarUrl}
            localStream={localAvStream}
            peerStates={peerStates}
            seatReactions={seatReactions}
            mirrorCam={mirrorCam}
            lowLightBoost={lowLightBoost}
            spatialAudio={spatialAudio}
            autoDucking={autoDucking}
            ultraLiteSync={ultraLiteSync}
            micMuted={micMuted}
            camOn={camOn}
            deafened={deafened}
            collapsed={seatsCollapsed}
            onToggleCollapse={() => setSeatsCollapsed((v) => !v)}
            onAdjustSeatCount={
              isMod
                ? (next) => sendEvent({ type: 'room_settings', seat_count: next })
                : undefined
            }
            onTakeSeat={(idx) => sendEvent({ type: 'seat_action', action: 'take', seat_index: idx })}
            onLeaveSeat={() => sendEvent({ type: 'seat_action', action: 'leave' })}
            onDismissGhost={
              isMod
                ? (uid) => sendEvent({ type: 'dismiss_disconnected', user_id: uid })
                : undefined
            }
            onModAction={(action, uid) => sendEvent({ type: 'mod_action', action, target_user_id: uid })}
            onToggleMic={() => void toggleMic()}
            onToggleCam={() => void toggleCam()}
            onToggleDeafen={handleToggleDeafen}
            onToggleMirror={() => setMirrorCam((v) => !v)}
            onToggleLowLight={() => setLowLightBoost((v) => !v)}
            onToggleSpatial={handleToggleSpatial}
            onToggleAutoDuck={() => setAutoDucking((v) => !v)}
            onToggleUltraLite={() => {
              setUltraLiteSync((prev) => {
                const next = !prev;
                try {
                  localStorage.setItem('kinosync_ultra_lite', next ? '1' : '0');
                } catch {
                  // ignore
                }
                pushToast(
                  next
                    ? 'Ultra-Lite Sync enabled — uses under 1 KB/s while watching local movies.'
                    : 'Standard Sync enabled.',
                  'ok'
                );
                return next;
              });
            }}
            onPeerVolume={(uid, vol) => meshRef.current?.setPeerVolume(uid, vol)}
          />
        </main>

        {/* Draggable Mobile Portrait Split Handle */}
        {isStackedLayout && sidebarOpen && (
          <div
            className={`mobile-split-handle ${draggingSplit ? 'active' : ''}`}
            role="separator"
            aria-orientation="horizontal"
            aria-label="Drag to resize video and chat height"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement)?.closest('button')) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDraggingSplit(true);
            }}
            onPointerMove={(e) => {
              if (!draggingSplit || !roomBodyRef.current) return;
              const rect = roomBodyRef.current.getBoundingClientRect();
              if (rect.height > 0) updateMobileSplit(((e.clientY - rect.top) / rect.height) * 100);
            }}
            onPointerUp={(e) => {
              setDraggingSplit(false);
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // ignore
              }
            }}
          >
            <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Drag to resize</span>
            <span className="mobile-split-pill" />
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                type="button"
                className="mobile-split-btn"
                onClick={() => updateMobileSplit(mobileStagePct >= 70 ? 54 : 76)}
              >
                {mobileStagePct >= 70 ? '50/50' : 'Bigger'}
              </button>
              <button type="button" className="mobile-split-btn" onClick={() => setSidebarOpen(false)}>
                Hide
              </button>
            </div>
          </div>
        )}

        {/* Clean 3-Tab Sidebar */}
        {sidebarOpen && (
          <SocialSidebar
            room={room}
            selfId={userId}
            selfLocalAvatarUrl={avatarUrl}
            messages={messages}
            typingNames={typingNames}
            queue={queue}
            currentTimeSec={currentTime}
            onSendChat={(content, includeTs) =>
              sendEvent({
                type: 'chat_send',
                content,
                media_timestamp: includeTs ? currentTime : null,
              })
            }
            onTypingChange={(isTyping) => sendEvent({ type: 'typing', is_typing: isTyping })}
            onSeekTo={seekTo}
            onSendReaction={(emoji) => sendEvent({ type: 'reaction', emoji })}
            onModAction={(action, target_user_id) => sendEvent({ type: 'mod_action', action, target_user_id })}
            onAddQueue={(title, url) => sendEvent({ type: 'queue_add', title, url, media_type: 'youtube' })}
            onPlayQueueItem={(item) =>
              sendEvent({ type: 'switch_app', app: 'web_player', url: item.url, title: item.title, autoplay: true })
            }
            onVoteQueue={(id) => sendEvent({ type: 'queue_vote', id })}
            onRemoveQueue={(id) => sendEvent({ type: 'queue_remove', id })}
          />
        )}
      </div>

      {/* Native <dialog> Modals */}
      <InviteModal
        open={showInvite}
        room={room}
        status={status}
        tunnelUrl={tunnelUrl}
        onRotateTunnel={() => {
          fetch('/api/tunnel/rotate', { method: 'POST' })
            .then(() => pushToast('Refreshing Internet Link in background…', 'info'))
            .catch(() => {});
        }}
        onClose={() => setShowInvite(false)}
      />

      <RoomSettingsModal
        open={showSettings}
        room={room}
        onSave={(patch) => sendEvent({ type: 'room_settings', ...patch })}
        onClose={() => setShowSettings(false)}
      />

      <SubtitleModal
        open={showSubtitles}
        room={room}
        onShareSubtitle={(name, vtt) => sendEvent({ type: 'subtitle_share', name, vtt, offset_sec: 0 })}
        onOffsetChange={(offset_sec) => sendEvent({ type: 'subtitle_offset', offset_sec })}
        onClose={() => setShowSubtitles(false)}
      />

      <MovieTransferModal
        open={showDeliveryModal}
        room={room}
        displayName={displayName}
        streamQuality={streamQuality}
        onChangeStreamQuality={(q) => {
          setStreamQuality(q);
          if (viewerSourceMode === 'host_stream' || (viewerSourceMode === 'none' && isLocalHost)) {
            triggerRemuxSeek(currentTime);
          }
          pushToast(
            `Switched live quality to ${
              q === 'saver' ? 'Ultra-Slow (480p)' : q === 'smooth' ? 'Smooth (720p)' : q === 'high' ? 'Sharp (1080p)' : 'Original Quality'
            }`,
            'ok'
          );
        }}
        onDownloadHostCopy={handleDownloadHostCopy}
        onClose={() => setShowDeliveryModal(false)}
      />

      <ShortcutsModal open={showShortcuts} onClose={() => setShowShortcuts(false)} />

      <ProfileModal
        open={showProfileModal}
        userId={userId}
        displayName={displayName}
        avatarColor={avatarColor}
        avatarUrl={avatarUrl}
        statusText={statusText}
        savedProfiles={savedProfiles}
        onSave={(clean, col, av, st) => {
          localStorage.setItem('kinosync_name_set', '1');
          onUpdateProfile(clean, col, av, st);
          sendEvent({
            type: 'media_presence',
            display_name: clean,
            avatar_color: col,
            avatar_data_url: av,
            status_text: st,
          });
          manualProfileOpenRef.current = false;
          pushToast(`Profile saved for ${clean}`, 'ok');
        }}
        onRestoreProfile={(sp) => {
          onRestoreProfile(sp);
          manualProfileOpenRef.current = false;
          pushToast(`Welcome back, ${sp.display_name}!`, 'ok');
        }}
        onForgetProfile={onForgetProfile}
        onClose={() => {
          manualProfileOpenRef.current = false;
          setShowProfileModal(false);
        }}
      />
    </div>
  );
};

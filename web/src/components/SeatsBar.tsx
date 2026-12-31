import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Armchair,
  ChevronDown,
  ChevronUp,
  Headphones,
  Loader2,
  Mic,
  MicOff,
  Minus,
  Plus,
  SlidersHorizontal,
  UserMinus,
  Video,
  VideoOff,
  Volume2,
  WifiOff,
  X,
} from 'lucide-react';
import { DisconnectedPeer, FileMatchSummary, Participant } from '../types';
import { PeerMediaState } from '../lib/webrtcMesh';
import { SignalBars, UserAvatar } from './Avatars';

export interface SeatReactionPop {
  id: number;
  userId: string;
  seatIndex: number | null;
  emoji: string;
}

interface SeatsBarProps {
  seatCount: number;
  seatsLocked: boolean;
  isMod: boolean;
  participants: Participant[];
  disconnectedPeers: DisconnectedPeer[];
  fileMatch: FileMatchSummary;
  activeApp: string;
  selfId: string;
  selfLocalAvatarUrl?: string;
  localStream: MediaStream | null;
  peerStates: Record<string, PeerMediaState>;
  seatReactions: SeatReactionPop[];
  mirrorCam: boolean;
  lowLightBoost: boolean;
  spatialAudio: boolean;
  autoDucking: boolean;
  ultraLiteSync: boolean;
  micMuted: boolean;
  camOn: boolean;
  deafened: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onAdjustSeatCount?: (next: number) => void;
  onTakeSeat: (seatIdx: number) => void;
  onLeaveSeat: () => void;
  onDismissGhost?: (userId: string) => void;
  onModAction?: (action: string, targetUserId: string) => void;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onToggleDeafen: () => void;
  onToggleMirror: () => void;
  onToggleLowLight: () => void;
  onToggleSpatial: () => void;
  onToggleAutoDuck: () => void;
  onToggleUltraLite: () => void;
  onPeerVolume: (uid: string, vol: number) => void;
  compactFloating?: boolean;
}

const SeatVideo: React.FC<{
  stream: MediaStream | null;
  muted: boolean;
  mirrored: boolean;
  lowLight: boolean;
}> = ({ stream, muted, mirrored, lowLight }) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (ref.current && stream) {
      ref.current.srcObject = stream;
    }
  }, [stream]);

  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      className={`seat-video ${mirrored ? 'mirrored' : ''} ${lowLight ? 'lowlight' : ''}`}
    />
  );
};

interface PopoverAnchor {
  kind: 'av' | 'self' | 'peer';
  targetId?: string;
  left: number;
  bottom: number;
}

function clampPopover(rect: DOMRect): { left: number; bottom: number } {
  const width = 248;
  const left = Math.max(10, Math.min(window.innerWidth - width - 10, rect.left + rect.width / 2 - width / 2));
  const bottom = Math.max(12, Math.min(window.innerHeight - 240, window.innerHeight - rect.top + 8));
  return { left, bottom };
}

function sourceBadgeFor(
  p: Participant,
  activeApp: string,
  fileMatch: FileMatchSummary
): { label: string; tone: 'ready' | 'buffering' | 'mismatch' | 'neutral' } | null {
  if (p.is_buffering) {
    return { label: 'Buffering…', tone: 'buffering' };
  }
  if (activeApp !== 'twin_play') return null;
  if (!p.local_file) {
    return fileMatch.ready_count > 0 ? { label: 'Waiting', tone: 'neutral' } : null;
  }
  if (fileMatch.status === 'duration_mismatch') {
    return { label: 'Mismatch', tone: 'mismatch' };
  }
  const kind = p.local_file.source_kind || 'local_file';
  if (kind === 'direct_url') return { label: 'Link ✓', tone: 'ready' };
  if (kind === 'host_stream') return { label: 'Streaming', tone: 'ready' };
  return { label: 'Local ✓', tone: 'ready' };
}

export const SeatsBar: React.FC<SeatsBarProps> = ({
  seatCount,
  seatsLocked,
  isMod,
  participants,
  disconnectedPeers,
  fileMatch,
  activeApp,
  selfId,
  selfLocalAvatarUrl,
  localStream,
  peerStates,
  seatReactions,
  mirrorCam,
  lowLightBoost,
  spatialAudio,
  autoDucking,
  ultraLiteSync,
  micMuted,
  camOn,
  deafened,
  collapsed = false,
  onToggleCollapse,
  onAdjustSeatCount,
  onTakeSeat,
  onLeaveSeat,
  onDismissGhost,
  onModAction,
  onToggleMic,
  onToggleCam,
  onToggleDeafen,
  onToggleMirror,
  onToggleLowLight,
  onToggleSpatial,
  onToggleAutoDuck,
  onToggleUltraLite,
  onPeerVolume,
  compactFloating,
}) => {
  const [popover, setPopover] = useState<PopoverAnchor | null>(null);
  const [peerVolumes, setPeerVolumes] = useState<Record<string, number>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    if (disconnectedPeers.length === 0) return;
    const t = window.setInterval(() => setNowTick(Date.now()), 5000);
    return () => clearInterval(t);
  }, [disconnectedPeers.length]);

  useEffect(() => {
    if (!popover) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopover(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [popover]);

  const self = participants.find((p) => p.user_id === selfId);

  const seatedByIdx = useMemo(() => {
    const map = new Map<number, Participant>();
    for (const p of participants) {
      if (p.seat_index !== null && p.seat_index !== undefined) {
        map.set(p.seat_index, p);
      }
    }
    return map;
  }, [participants]);

  // Keep disconnected watchmates visibly in their exact previous seat as amber ghost seats!
  const ghostByIdx = useMemo(() => {
    const map = new Map<number, DisconnectedPeer>();
    for (const dp of disconnectedPeers) {
      if (dp.seat_index !== null && dp.seat_index !== undefined && !seatedByIdx.has(dp.seat_index)) {
        map.set(dp.seat_index, dp);
      }
    }
    return map;
  }, [disconnectedPeers, seatedByIdx]);

  const openPopover = (e: React.MouseEvent<HTMLElement>, kind: PopoverAnchor['kind'], targetId?: string) => {
    e.stopPropagation();
    const pos = clampPopover(e.currentTarget.getBoundingClientRect());
    setPopover((prev) =>
      prev && prev.kind === kind && prev.targetId === targetId ? null : { kind, targetId, ...pos }
    );
  };

  if (compactFloating) {
    const active = participants.filter((p) => p.seat_index !== null);
    if (active.length === 0) return null;
    return (
      <div className="floating-cam-dock">
        {active.map((p) => {
          const isSelf = p.user_id === selfId;
          const stream = isSelf ? localStream : peerStates[p.user_id]?.stream || null;
          const hasVideo =
            !!stream && stream.getVideoTracks().some((t) => t.readyState === 'live') && p.cam_on;
          const speaking = !isSelf && !!peerStates[p.user_id]?.speaking;
          return (
            <div
              key={p.user_id}
              className={`seat-tile ${speaking ? 'speaking' : ''}`}
              style={{ width: 132, height: 74 }}
            >
              {hasVideo ? (
                <SeatVideo stream={stream} muted={isSelf} mirrored={isSelf && mirrorCam} lowLight={lowLightBoost} />
              ) : (
                <UserAvatar
                  name={p.display_name}
                  color={p.avatar_color}
                  userId={p.user_id}
                  avatarRev={p.avatar_rev}
                  avatarUrl={isSelf ? selfLocalAvatarUrl : null}
                  size={34}
                />
              )}
              <div className="seat-label">
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {p.display_name}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <SignalBars rttMs={p.rtt_ms} online compact />
                  {p.mic_muted ? <MicOff size={11} color="var(--text-muted)" /> : <Mic size={11} color="var(--ok)" />}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  const voiceCapsule = (
    <div className="voice-capsule">
      <button
        type="button"
        className={`btn btn-icon ${!micMuted ? 'btn-primary' : 'btn-ghost'}`}
        onClick={onToggleMic}
        title={micMuted ? 'Unmute Mic (V)' : 'Mute Mic (V)'}
        aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
      >
        {micMuted ? <MicOff size={15} /> : <Mic size={15} />}
      </button>
      <button
        type="button"
        className={`btn btn-icon ${camOn ? 'btn-primary' : 'btn-ghost'}`}
        onClick={onToggleCam}
        title={camOn ? 'Turn Camera Off' : 'Turn Camera On'}
        aria-label={camOn ? 'Turn camera off' : 'Turn camera on'}
      >
        {camOn ? <Video size={15} /> : <VideoOff size={15} />}
      </button>
      <button
        type="button"
        className={`btn btn-icon ${deafened ? 'btn-danger' : 'btn-ghost'}`}
        onClick={onToggleDeafen}
        title={deafened ? 'Undeafen Room Audio' : 'Deafen Room Audio'}
        aria-label={deafened ? 'Undeafen' : 'Deafen'}
      >
        <Headphones size={15} />
      </button>
      <button
        type="button"
        className={`btn btn-icon ${popover?.kind === 'av' ? 'btn-active' : 'btn-ghost'}`}
        onClick={(e) => openPopover(e, 'av')}
        title="Voice, Camera & Sync Options"
        aria-label="Voice, Camera and Sync Options"
      >
        <SlidersHorizontal size={14} />
      </button>
    </div>
  );

  const activePopoverPeer =
    popover?.kind === 'peer' && popover.targetId
      ? participants.find((p) => p.user_id === popover.targetId) || null
      : null;

  const firstOpenSeatIdx = useMemo(() => {
    for (let i = 0; i < seatCount; i++) {
      if (!seatedByIdx.has(i) && !ghostByIdx.has(i)) return i;
    }
    for (let i = 0; i < seatCount; i++) {
      if (!seatedByIdx.has(i)) return i;
    }
    return -1;
  }, [seatCount, seatedByIdx, ghostByIdx]);

  const popoverOverlay = popover ? (
    <>
      <div
        onClick={() => setPopover(null)}
        style={{ position: 'fixed', inset: 0, zIndex: 88, background: 'transparent' }}
      />
      <div
        className="popover-menu"
        style={{ left: popover.left, bottom: popover.bottom }}
        onClick={(e) => e.stopPropagation()}
      >
        {popover.kind === 'av' && (
          <>
            <div style={{ fontSize: 11, fontWeight: 650, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
              Audio, Camera &amp; Bandwidth
            </div>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, padding: '3px 2px', cursor: 'pointer' }}>
              <span>Ultra-Lite Sync Mode (&lt;1 KB/s)</span>
              <input type="checkbox" checked={ultraLiteSync} onChange={onToggleUltraLite} />
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, padding: '3px 2px', cursor: 'pointer' }}>
              <span>Spatial Seat Stereo</span>
              <input type="checkbox" checked={spatialAudio} onChange={onToggleSpatial} />
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, padding: '3px 2px', cursor: 'pointer' }}>
              <span>Lower Movie When Talking</span>
              <input type="checkbox" checked={autoDucking} onChange={onToggleAutoDuck} />
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, padding: '3px 2px', cursor: 'pointer' }}>
              <span>Low-Light Camera Boost</span>
              <input type="checkbox" checked={lowLightBoost} onChange={onToggleLowLight} />
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, padding: '3px 2px', cursor: 'pointer' }}>
              <span>Mirror My Camera</span>
              <input type="checkbox" checked={mirrorCam} onChange={onToggleMirror} />
            </label>
          </>
        )}

        {popover.kind === 'self' && (
          <>
            <div style={{ fontSize: 12, fontWeight: 650 }}>Your Seat</div>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ justifyContent: 'flex-start' }}
              onClick={() => {
                onToggleMic();
                setPopover(null);
              }}
            >
              {micMuted ? <Mic size={13} /> : <MicOff size={13} />}
              {micMuted ? 'Unmute Mic' : 'Mute Mic'}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ justifyContent: 'flex-start' }}
              onClick={() => {
                onToggleCam();
                setPopover(null);
              }}
            >
              {camOn ? <VideoOff size={13} /> : <Video size={13} />}
              {camOn ? 'Turn Camera Off' : 'Turn Camera On'}
            </button>
            <div style={{ height: 1, background: 'var(--border-subtle)', margin: '2px 0' }} />
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ justifyContent: 'flex-start', color: 'var(--text-secondary)' }}
              onClick={() => {
                onLeaveSeat();
                setPopover(null);
              }}
            >
              <Armchair size={13} /> Step away (Spectate)
            </button>
          </>
        )}

        {popover.kind === 'peer' && activePopoverPeer && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12.5, fontWeight: 650 }}>{activePopoverPeer.display_name}</span>
              <SignalBars rttMs={activePopoverPeer.rtt_ms} online showLabel />
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              <span style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Volume2 size={12} /> Voice Volume
                </span>
                <span className="mono">{Math.round((peerVolumes[activePopoverPeer.user_id] ?? 1) * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={2}
                step={0.1}
                value={peerVolumes[activePopoverPeer.user_id] ?? 1}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  setPeerVolumes((prev) => ({ ...prev, [activePopoverPeer.user_id]: val }));
                  onPeerVolume(activePopoverPeer.user_id, val);
                }}
                style={{ accentColor: 'var(--accent)' }}
              />
            </label>
            {activePopoverPeer.local_file && (
              <div style={{ fontSize: 11, color: 'var(--ok)' }} className="mono">
                {activePopoverPeer.local_file.file_name}
              </div>
            )}
            {isMod && activePopoverPeer.role !== 'host' && onModAction && (
              <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => {
                    onModAction('force_mute', activePopoverPeer.user_id);
                    setPopover(null);
                  }}
                >
                  <MicOff size={12} /> Mute
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  style={{ flex: 1 }}
                  onClick={() => {
                    onModAction('kick', activePopoverPeer.user_id);
                    setPopover(null);
                  }}
                >
                  <UserMinus size={12} /> Kick
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </>
  ) : null;

  // Collapsed Cinema Focus Mode — ALWAYS keeps Voice Capsule + Audio/Sync Popover accessible!
  if (collapsed) {
    return (
      <div className="seats-dock-collapsed">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {voiceCapsule}
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {participants.length} {participants.length === 1 ? 'person' : 'people'} in theater
            {disconnectedPeers.length > 0 && (
              <span style={{ color: '#f7ce55', marginLeft: 8 }}>
                • {disconnectedPeers.length} reconnecting
              </span>
            )}
          </span>
        </div>
        {onToggleCollapse && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onToggleCollapse}>
            <ChevronUp size={14} /> Show Seats ({seatCount})
          </button>
        )}
        {popoverOverlay}
      </div>
    );
  }

  return (
    <div className="seats-dock">
      {voiceCapsule}

      {/* Cohesive Theater Seating Row (Centered for 1..6 seats, smooth edge-faded scroll for 7..20) */}
      <div className={`seats-row-scroll ${seatCount <= 6 ? 'centered' : 'scrollable'}`}>
        {Array.from({ length: seatCount }).map((_, idx) => {
          const occupant = seatedByIdx.get(idx);
          const ghost = !occupant ? ghostByIdx.get(idx) : undefined;
          const popsForSeat = seatReactions.filter(
            (r) => r.seatIndex === idx || (occupant && r.userId === occupant.user_id)
          );

          if (ghost) {
            const agoSec = Math.max(1, Math.floor((nowTick - ghost.disconnected_at_ms) / 1000));
            const agoText = agoSec < 60 ? `${agoSec}s ago` : `${Math.floor(agoSec / 60)}m ago`;
            return (
              <div
                key={`ghost-${idx}`}
                className="seat-tile ghost"
                title={`${ghost.display_name} disconnected ${agoText} — holding their seat`}
              >
                <div className="seat-top-badges">
                  <span className="seat-source-badge buffering">
                    <WifiOff size={9} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                    {agoText}
                  </span>
                  {onDismissGhost && (
                    <button
                      type="button"
                      onClick={() => onDismissGhost(ghost.user_id)}
                      style={{
                        pointerEvents: 'auto',
                        border: 'none',
                        background: 'rgba(10,10,14,0.75)',
                        color: 'var(--text-secondary)',
                        borderRadius: 99,
                        width: 18,
                        height: 18,
                        display: 'grid',
                        placeItems: 'center',
                        padding: 0,
                      }}
                      title={`Release ${ghost.display_name}'s seat`}
                      aria-label={`Dismiss ${ghost.display_name}`}
                    >
                      <X size={10} />
                    </button>
                  )}
                </div>
                <div style={{ filter: 'grayscale(0.55)', opacity: 0.75 }}>
                  <UserAvatar
                    name={ghost.display_name}
                    color={ghost.avatar_color}
                    userId={ghost.user_id}
                    avatarRev={ghost.avatar_rev}
                    size={34}
                  />
                </div>
                <div className="seat-label">
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#f7ce55' }}>
                    {ghost.display_name}
                  </span>
                  <SignalBars online={false} compact />
                </div>
              </div>
            );
          }

          if (!occupant) {
            return (
              <button
                key={`empty-${idx}`}
                type="button"
                className="seat-tile empty"
                disabled={seatsLocked && !isMod}
                onClick={() => onTakeSeat(idx)}
                title={seatsLocked && !isMod ? 'Seats are locked by host' : `Move to Seat ${idx + 1}`}
              >
                <Armchair size={17} strokeWidth={1.6} />
                <span style={{ fontSize: 11, marginTop: 4 }}>
                  {seatsLocked && !isMod ? 'Locked' : `Seat ${idx + 1}`}
                </span>
              </button>
            );
          }

          const isSelf = occupant.user_id === selfId;
          const peer = peerStates[occupant.user_id];
          const stream = isSelf ? localStream : peer?.stream || null;
          const hasVideo =
            !!stream && stream.getVideoTracks().some((t) => t.readyState === 'live') && occupant.cam_on;
          const speaking = !isSelf && !!peer?.speaking;
          const badge = sourceBadgeFor(occupant, activeApp, fileMatch);

          return (
            <div key={`occ-${idx}`} style={{ position: 'relative', flexShrink: 0 }}>
              {popsForSeat.map((pop) => (
                <span key={pop.id} className="seat-reaction-pop" aria-hidden="true">
                  {pop.emoji}
                </span>
              ))}
              <button
                type="button"
                className={`seat-tile ${speaking ? 'speaking' : ''} ${isSelf ? 'is-self' : ''}`}
                onClick={(e) => openPopover(e, isSelf ? 'self' : 'peer', occupant.user_id)}
                title={
                  isSelf
                    ? 'Your seat — click for options'
                    : `${occupant.display_name} — click for volume & controls`
                }
                style={{ padding: 0, textAlign: 'left' }}
              >
                {hasVideo ? (
                  <SeatVideo stream={stream} muted={isSelf} mirrored={isSelf && mirrorCam} lowLight={lowLightBoost} />
                ) : (
                  <UserAvatar
                    name={occupant.display_name}
                    color={occupant.avatar_color}
                    userId={occupant.user_id}
                    avatarRev={occupant.avatar_rev}
                    avatarUrl={isSelf ? selfLocalAvatarUrl : null}
                    size={38}
                  />
                )}

                {badge && (
                  <div className="seat-top-badges">
                    <span className={`seat-source-badge ${badge.tone}`}>
                      {badge.tone === 'buffering' && (
                        <Loader2 size={9} className="ks-spin" style={{ verticalAlign: '-1px', marginRight: 3 }} />
                      )}
                      {badge.label}
                    </span>
                  </div>
                )}

                <div className="seat-label">
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {occupant.display_name}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    <SignalBars rttMs={occupant.rtt_ms} online compact />
                    {occupant.mic_muted ? (
                      <MicOff size={11} color="var(--text-muted)" />
                    ) : (
                      <Mic size={11} color="var(--ok)" />
                    )}
                  </span>
                </div>
              </button>
            </div>
          );
        })}
      </div>

      {/* Right-Side Compact Theater Seat Controls (Exact Inline Host -/+ + Hide Seats) */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        {self && self.seat_index === null && (
          <button
            type="button"
            className="btn btn-sm btn-active"
            disabled={firstOpenSeatIdx === -1 || (seatsLocked && !isMod)}
            onClick={() => {
              if (firstOpenSeatIdx >= 0) onTakeSeat(firstOpenSeatIdx);
            }}
            title={
              seatsLocked && !isMod
                ? 'Seats are locked by host'
                : firstOpenSeatIdx === -1
                  ? 'All seats are full — host can add more seats'
                  : `Take Seat ${firstOpenSeatIdx + 1}`
            }
          >
            <Armchair size={13} /> Sit
          </button>
        )}
        {isMod && onAdjustSeatCount && (
          <div className="seat-stepper hide-mobile" title="Adjust exact number of theater seats (1–20)">
            <button
              type="button"
              className="seat-stepper-btn"
              disabled={seatCount <= 1}
              onClick={() => onAdjustSeatCount(Math.max(1, seatCount - 1))}
              aria-label="Remove one seat"
            >
              <Minus size={12} />
            </button>
            <span className="mono" style={{ fontSize: 11.5, padding: '0 6px', color: 'var(--text-secondary)' }}>
              {seatCount}
            </span>
            <button
              type="button"
              className="seat-stepper-btn"
              disabled={seatCount >= 20}
              onClick={() => onAdjustSeatCount(Math.min(20, seatCount + 1))}
              aria-label="Add one seat"
            >
              <Plus size={12} />
            </button>
          </div>
        )}
        {onToggleCollapse && (
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onToggleCollapse}
            title="Hide seat tiles for edge-to-edge movie view"
            aria-label="Hide seat tiles"
          >
            <ChevronDown size={15} />
          </button>
        )}
      </div>

      {popoverOverlay}
    </div>
  );
};

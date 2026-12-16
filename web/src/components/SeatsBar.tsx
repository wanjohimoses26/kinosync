import React, { useEffect, useRef, useState } from 'react';
import {
  Armchair,
  Headphones,
  Mic,
  MicOff,
  SlidersHorizontal,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react';
import { Participant } from '../types';
import { PeerMediaState } from '../lib/webrtcMesh';

interface SeatsBarProps {
  seatCount: number;
  seatsLocked: boolean;
  participants: Participant[];
  selfId: string;
  localStream: MediaStream | null;
  peerStates: Record<string, PeerMediaState>;
  mirrorCam: boolean;
  lowLightBoost: boolean;
  spatialAudio: boolean;
  autoDucking: boolean;
  micMuted: boolean;
  camOn: boolean;
  deafened: boolean;
  onTakeSeat: (seatIdx: number) => void;
  onLeaveSeat: () => void;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onToggleDeafen: () => void;
  onToggleMirror: () => void;
  onToggleLowLight: () => void;
  onToggleSpatial: () => void;
  onToggleAutoDuck: () => void;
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

export const SeatsBar: React.FC<SeatsBarProps> = ({
  seatCount,
  seatsLocked,
  participants,
  selfId,
  localStream,
  peerStates,
  mirrorCam,
  lowLightBoost,
  spatialAudio,
  autoDucking,
  micMuted,
  camOn,
  deafened,
  onTakeSeat,
  onLeaveSeat,
  onToggleMic,
  onToggleCam,
  onToggleDeafen,
  onToggleMirror,
  onToggleLowLight,
  onToggleSpatial,
  onToggleAutoDuck,
  onPeerVolume,
  compactFloating,
}) => {
  const [showAvMenu, setShowAvMenu] = useState(false);
  const self = participants.find((p) => p.user_id === selfId);
  const seatedByIdx = new Map<number, Participant>();
  participants.forEach((p) => {
    if (p.seat_index !== null && p.seat_index !== undefined) {
      seatedByIdx.set(p.seat_index, p);
    }
  });

  if (compactFloating) {
    const active = participants.filter((p) => p.seat_index !== null);
    if (active.length === 0) return null;
    return (
      <div className="floating-cam-dock">
        {active.map((p) => {
          const isSelf = p.user_id === selfId;
          const stream = isSelf ? localStream : peerStates[p.user_id]?.stream || null;
          const hasVideo = !!stream && stream.getVideoTracks().some((t) => t.readyState === 'live') && p.cam_on;
          const speaking = !isSelf && !!peerStates[p.user_id]?.speaking;
          return (
            <div key={p.user_id} className={`seat-tile ${speaking ? 'speaking' : ''}`} style={{ width: 136, height: 78 }}>
              {hasVideo ? (
                <SeatVideo stream={stream} muted={isSelf} mirrored={isSelf && mirrorCam} lowLight={lowLightBoost} />
              ) : (
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: '50%',
                    background: p.avatar_color,
                    color: '#0b0c0e',
                    fontWeight: 700,
                    display: 'grid',
                    placeItems: 'center',
                  }}
                >
                  {p.display_name.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="seat-label">
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {p.display_name}
                </span>
                {p.mic_muted ? <MicOff size={11} color="var(--danger)" /> : <Mic size={11} color="var(--ok)" />}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="seats-dock" style={{ position: 'relative' }}>
      {/* Clean Discord-style Voice & Camera Capsule (No cluttered stacked buttons!) */}
      <div className="voice-capsule">
        <button
          className={`btn btn-icon ${!micMuted ? 'btn-primary' : 'btn-ghost'}`}
          onClick={onToggleMic}
          title={micMuted ? 'Unmute Mic (V)' : 'Mute Mic (V)'}
        >
          {micMuted ? <MicOff size={15} /> : <Mic size={15} />}
        </button>
        <button
          className={`btn btn-icon ${camOn ? 'btn-primary' : 'btn-ghost'}`}
          onClick={onToggleCam}
          title={camOn ? 'Turn Camera Off' : 'Turn Camera On'}
        >
          {camOn ? <Video size={15} /> : <VideoOff size={15} />}
        </button>
        <button
          className={`btn btn-icon ${deafened ? 'btn-danger' : 'btn-ghost'}`}
          onClick={onToggleDeafen}
          title={deafened ? 'Undeafen' : 'Deafen Room Audio'}
        >
          <Headphones size={15} />
        </button>
        <button
          className={`btn btn-icon ${showAvMenu ? 'btn-active' : 'btn-ghost'}`}
          onClick={() => setShowAvMenu((v) => !v)}
          title="Audio & Camera Options (Spatial, Auto-Duck, Low-Light, Mirror)"
        >
          <SlidersHorizontal size={14} />
        </button>
      </div>

      {showAvMenu && (
        <div className="popover-menu" style={{ position: 'fixed', bottom: 94, left: 16, zIndex: 85 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', padding: '2px 4px', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            Voice &amp; Camera
          </div>
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, padding: '4px 4px', cursor: 'pointer' }}>
            <span>Spatial Couch Stereo</span>
            <input type="checkbox" checked={spatialAudio} onChange={onToggleSpatial} />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, padding: '4px 4px', cursor: 'pointer' }}>
            <span>Movie Voice Auto-Duck</span>
            <input type="checkbox" checked={autoDucking} onChange={onToggleAutoDuck} />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, padding: '4px 4px', cursor: 'pointer' }}>
            <span>Dark-Room Low-Light Cam</span>
            <input type="checkbox" checked={lowLightBoost} onChange={onToggleLowLight} />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, padding: '4px 4px', cursor: 'pointer' }}>
            <span>Mirror Self Camera</span>
            <input type="checkbox" checked={mirrorCam} onChange={onToggleMirror} />
          </label>
        </div>
      )}

      {/* Virtual Seats Row */}
      {Array.from({ length: seatCount }).map((_, idx) => {
        const occupant = seatedByIdx.get(idx);
        if (!occupant) {
          return (
            <button
              key={idx}
              className="seat-tile empty"
              disabled={seatsLocked}
              onClick={() => onTakeSeat(idx)}
              title={seatsLocked ? 'Seats are locked by host' : `Sit in Seat ${idx + 1}`}
            >
              <Armchair size={16} strokeWidth={1.5} />
              <span style={{ fontSize: 11, marginTop: 4 }}>
                {seatsLocked ? 'Locked' : `Seat ${idx + 1}`}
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

        return (
          <div
            key={idx}
            className={`seat-tile ${speaking ? 'speaking' : ''}`}
            title={
              isSelf
                ? 'Seated'
                : `${occupant.display_name}${peer?.p2pConnected ? ' • Direct P2P active' : ''}`
            }
          >
            {hasVideo ? (
              <SeatVideo stream={stream} muted={isSelf} mirrored={isSelf && mirrorCam} lowLight={lowLightBoost} />
            ) : (
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  background: occupant.avatar_color,
                  color: '#0b0c0e',
                  fontWeight: 700,
                  fontSize: 13,
                  display: 'grid',
                  placeItems: 'center',
                }}
              >
                {occupant.display_name.slice(0, 2).toUpperCase()}
              </div>
            )}

            {!isSelf && (
              <div
                style={{
                  position: 'absolute',
                  top: 5,
                  right: 5,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 3,
                  background: 'rgba(9,9,11,0.72)',
                  padding: '2px 5px',
                  borderRadius: 6,
                }}
              >
                <Volume2 size={10} />
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.1}
                  defaultValue={1}
                  onChange={(e) => onPeerVolume(occupant.user_id, parseFloat(e.target.value))}
                  style={{ width: 38, accentColor: '#f4f4f6' }}
                  title="Per-user volume (0-200%)"
                />
              </div>
            )}

            {isSelf && (
              <button
                onClick={onLeaveSeat}
                style={{
                  position: 'absolute',
                  top: 5,
                  right: 5,
                  fontSize: 10,
                  padding: '2px 6px',
                  borderRadius: 5,
                  border: 'none',
                  background: 'rgba(9,9,11,0.72)',
                  color: 'var(--text-secondary)',
                }}
              >
                Stand
              </button>
            )}

            <div className="seat-label">
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {occupant.display_name}
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                {occupant.local_file && (
                  <span
                    style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--ok)' }}
                    title={`Loaded: ${occupant.local_file.file_name}`}
                  />
                )}
                {occupant.mic_muted ? (
                  <MicOff size={11} color="var(--text-muted)" />
                ) : (
                  <Mic size={11} color="var(--ok)" />
                )}
              </span>
            </div>
          </div>
        );
      })}

      {self && self.seat_index === null && (
        <span className="pill" style={{ marginLeft: 'auto', flexShrink: 0 }}>
          Spectating
        </span>
      )}
    </div>
  );
};

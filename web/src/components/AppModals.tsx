import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  FileUp,
  Minus,
  Plus,
  RefreshCw,
  Subtitles,
} from 'lucide-react';
import { RoomSnapshot, SavedProfile, ServerStatus, TheaterScene } from '../types';
import { convertToWebVtt } from '../lib/subtitles';
import { AvatarPicker, UserAvatar } from './Avatars';
import { ModalDialog } from './ModalDialog';

export const SeatCountStepper: React.FC<{
  value: number;
  onChange: (next: number) => void;
  id?: string;
}> = ({ value, onChange, id }) => {
  const clamp = (n: number) => Math.max(1, Math.min(20, Math.round(n || 1)));
  return (
    <div className="seat-stepper">
      <button
        type="button"
        className="seat-stepper-btn"
        disabled={value <= 1}
        onClick={() => onChange(clamp(value - 1))}
        aria-label="Decrease seats"
      >
        <Minus size={13} />
      </button>
      <input
        id={id}
        type="number"
        min={1}
        max={20}
        className="seat-stepper-input mono"
        value={value}
        onChange={(e) => {
          const parsed = parseInt(e.target.value, 10);
          if (!Number.isNaN(parsed)) onChange(clamp(parsed));
        }}
        aria-label="Exact number of seats (1 to 20)"
      />
      <button
        type="button"
        className="seat-stepper-btn"
        disabled={value >= 20}
        onClick={() => onChange(clamp(value + 1))}
        aria-label="Increase seats"
      >
        <Plus size={13} />
      </button>
    </div>
  );
};

export const InviteModal: React.FC<{
  open: boolean;
  room: RoomSnapshot;
  status: ServerStatus | null;
  tunnelUrl: string | null;
  onRotateTunnel: () => void;
  onClose: () => void;
}> = ({ open, room, status, tunnelUrl, onRotateTunnel, onClose }) => {
  const [copied, setCopied] = useState<'url' | 'msg' | null>(null);
  const [partyName, setPartyName] = useState('');
  const [partyPass, setPartyPass] = useState('');
  const [liveTunnelUrl, setLiveTunnelUrl] = useState<string | null>(tunnelUrl || status?.tunnel_url || null);
  const [beaconMsg, setBeaconMsg] = useState('');
  const [beaconState, setBeaconState] = useState<'idle' | 'pending' | 'published' | 'rate_limited' | 'error'>('idle');
  const [savingBeacon, setSavingBeacon] = useState(false);
  const [justPublished, setJustPublished] = useState(false);
  const [rotating, setRotating] = useState(false);

  useEffect(() => {
    if (tunnelUrl) setLiveTunnelUrl(tunnelUrl);
  }, [tunnelUrl]);

  useEffect(() => {
    if (!open || !status?.is_host_machine) return;
    let alive = true;
    const pollStatus = () => {
      fetch('/api/status')
        .then((r) => r.json())
        .then((d) => {
          if (alive && d.tunnel_url) setLiveTunnelUrl(d.tunnel_url);
        })
        .catch(() => {});
    };
    fetch('/api/rendezvous/status')
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        if (d.party_name) setPartyName(d.party_name);
        if (d.status?.message) setBeaconMsg(d.status.message);
        if (d.status?.state) setBeaconState(d.status.state);
      })
      .catch(() => {});
    pollStatus();
    const timer = window.setInterval(pollStatus, 4000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [open, status?.is_host_machine]);

  const effectiveBase = liveTunnelUrl || status?.tunnel_url || status?.lan_url || window.location.origin;
  const inviteUrl = `${effectiveBase.replace(/\/$/, '')}/r/${room.slug}`;
  const lanInviteUrl = status?.lan_url ? `${status.lan_url.replace(/\/$/, '')}/r/${room.slug}` : null;
  const hasInternetLink = Boolean(liveTunnelUrl || status?.tunnel_url);

  const copyText = (txt: string, kind: 'url' | 'msg') => {
    navigator.clipboard.writeText(txt).catch(() => {});
    setCopied(kind);
    setTimeout(() => setCopied(null), 1800);
  };

  const savePartyCode = async () => {
    if (!partyName.trim() || !partyPass.trim()) {
      setBeaconState('error');
      setBeaconMsg('Please enter both a Party Name and a Passphrase.');
      return;
    }
    setSavingBeacon(true);
    setJustPublished(false);
    setBeaconMsg('Connecting your Internet Link & publishing your Party Code…');
    try {
      const res = await fetch('/api/rendezvous/configure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ party_name: partyName, passphrase: partyPass, enabled: true }),
      });
      const d = await res.json();
      if (!res.ok) {
        setBeaconState('error');
        setBeaconMsg(d.error || 'Only the host computer can change Party Code settings.');
        return;
      }
      if (d.status) {
        setBeaconState(d.status.state || 'idle');
        setBeaconMsg(d.status.message || 'Saved!');
        if (d.status.state === 'published' || d.status.state === 'pending') {
          setJustPublished(true);
          setTimeout(() => setJustPublished(false), 3000);
        }
      }
    } catch {
      setBeaconState('error');
      setBeaconMsg('Could not reach the server. You can still share your invite link above.');
    } finally {
      setSavingBeacon(false);
    }
  };

  return (
    <ModalDialog open={open} title="Invite Partner & Friends" maxWidth={600} onClose={onClose}>
      <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
        <img
          src={`/api/qr?data=${encodeURIComponent(inviteUrl)}`}
          alt="Room invite QR code"
          width={142}
          height={142}
          style={{
            width: 142,
            height: 142,
            borderRadius: 12,
            border: '1px solid var(--border-strong)',
            background: '#F4F1EA',
          }}
        />
        <div style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: 9 }}>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {hasInternetLink
              ? 'Internet Link (works anywhere — Same Wi-Fi works too):'
              : 'Same Wi-Fi Link (starting your free Internet Link automatically…):'}
          </div>
          <input className="input mono" readOnly value={inviteUrl} onFocus={(e) => e.currentTarget.select()} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => copyText(inviteUrl, 'url')}>
              {copied === 'url' ? <Check size={13} /> : <Copy size={13} />}
              {copied === 'url' ? 'Copied!' : 'Copy Link'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                copyText(
                  `Join my KinoSync room "${room.name}": ${inviteUrl}${
                    room.media.title ? `\nWatching: ${room.media.title}` : ''
                  }`,
                  'msg'
                )
              }
            >
              {copied === 'msg' ? <Check size={13} /> : <Copy size={13} />}
              Copy Message
            </button>
          </div>
          {lanInviteUrl && lanInviteUrl !== inviteUrl && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }} className="mono">
              Same Wi-Fi link: {lanInviteUrl}
            </div>
          )}
        </div>
      </div>

      {status?.is_host_machine && (
        <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontWeight: 650, fontSize: 13.5 }}>Easy Party Code (Skip Pasting Links)</div>
            <span
              className={`pill ${
                beaconState === 'published'
                  ? 'pill-ok'
                  : beaconState === 'pending' || beaconState === 'rate_limited'
                    ? 'pill-warn'
                    : beaconState === 'error'
                      ? 'pill-danger'
                      : ''
              }`}
              style={{ fontSize: 11 }}
            >
              {beaconState === 'published' ? 'Live ✓' : beaconState === 'pending' ? 'Connecting…' : 'Optional'}
            </span>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Pick a Party Name and Passphrase once. Your watchmates just enter those two words from the Lobby.
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <input
              className="input"
              placeholder="Party Name (e.g. cozy-cinema)"
              value={partyName}
              onChange={(e) => setPartyName(e.target.value)}
            />
            <input
              className="input"
              type="password"
              placeholder="Shared Passphrase"
              value={partyPass}
              onChange={(e) => setPartyPass(e.target.value)}
            />
          </div>
          {beaconMsg && (
            <div style={{ fontSize: 12, color: beaconState === 'error' ? '#ff9494' : 'var(--text-secondary)' }}>
              {beaconMsg}
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-sm btn-primary" disabled={savingBeacon} onClick={() => void savePartyCode()}>
              {savingBeacon ? 'Publishing…' : justPublished ? 'Live & Published!' : 'Enable & Publish'}
            </button>
          </div>
        </div>
      )}

      {status?.is_host_machine && (
        <div
          style={{
            paddingTop: 10,
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Internet link feeling slow? Refresh it cleanly without stopping playback.
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={rotating}
            onClick={() => {
              setRotating(true);
              onRotateTunnel();
              setTimeout(() => setRotating(false), 3500);
            }}
          >
            <RefreshCw size={13} /> {rotating ? 'Refreshing…' : 'Refresh Link'}
          </button>
        </div>
      )}
    </ModalDialog>
  );
};

export const RoomSettingsModal: React.FC<{
  open: boolean;
  room: RoomSnapshot;
  onSave: (patch: Record<string, unknown>) => void;
  onClose: () => void;
}> = ({ open, room, onSave, onClose }) => {
  const [name, setName] = useState(room.name);
  const [env, setEnv] = useState<TheaterScene>(
    room.environment === 'lounge' || room.environment === 'void' ? room.environment : 'cinema'
  );
  const [vis, setVis] = useState(room.visibility);
  const [ctrl, setCtrl] = useState(room.control_mode);
  const [seats, setSeats] = useState(room.seat_count);
  const [seatsLocked, setSeatsLocked] = useState(room.seats_locked);
  const [knock, setKnock] = useState(room.knock_required);
  const [pin, setPin] = useState('');
  const [clearPin, setClearPin] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(room.name);
    setEnv(room.environment === 'lounge' || room.environment === 'void' ? room.environment : 'cinema');
    setVis(room.visibility);
    setCtrl(room.control_mode);
    setSeats(room.seat_count);
    setSeatsLocked(room.seats_locked);
    setKnock(room.knock_required);
    setPin('');
    setClearPin(false);
  }, [open, room]);

  return (
    <ModalDialog open={open} title="Room Settings & Theater Scene" maxWidth={540} onClose={onClose}>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
        Room Name
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </label>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Theater Scene</span>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          {(
            [
              ['cinema', 'Velvet Cinema', 'Warm screen glow & velvet seating'],
              ['lounge', 'Midnight Lounge', 'Cool indigo twilight ambience'],
              ['void', 'Pure Dark', 'Zero-distraction OLED black'],
            ] as const
          ).map(([id, title, desc]) => (
            <button
              key={id}
              type="button"
              onClick={() => setEnv(id)}
              style={{
                textAlign: 'left',
                padding: 10,
                borderRadius: 10,
                border: env === id ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                background: env === id ? 'var(--accent-soft)' : 'var(--bg-card)',
              }}
            >
              <div style={{ fontWeight: 650, fontSize: 12.5 }}>{title}</div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{desc}</div>
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, alignItems: 'end' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
          <label htmlFor="settings-seat-count">Theater Seats (1–20)</label>
          <SeatCountStepper id="settings-seat-count" value={seats} onChange={setSeats} />
        </div>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
          Playback Controls
          <select className="input" value={ctrl} onChange={(e) => setCtrl(e.target.value as typeof ctrl)}>
            <option value="shared">Everyone Can Play / Pause</option>
            <option value="mods">Host &amp; Moderators Only</option>
            <option value="host_only">Host Only</option>
          </select>
        </label>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
          Lobby Visibility
          <select className="input" value={vis} onChange={(e) => setVis(e.target.value as typeof vis)}>
            <option value="private">Private (Invite Link Only)</option>
            <option value="public">Visible in Lobby</option>
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
          Room PIN {room.has_password ? '(Set)' : '(Open)'}
          <input
            className="input"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="Leave blank to keep current"
          />
        </label>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
        {room.has_password && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={clearPin} onChange={(e) => setClearPin(e.target.checked)} />
            Remove Room PIN
          </label>
        )}
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={seatsLocked} onChange={(e) => setSeatsLocked(e.target.checked)} />
          Lock Seats (prevent moving or taking seats)
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={knock} onChange={(e) => setKnock(e.target.checked)} />
          Approve new guests before they enter
        </label>
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            const patch: Record<string, unknown> = {
              name,
              environment: env,
              visibility: vis,
              control_mode: ctrl,
              seat_count: seats,
              seats_locked: seatsLocked,
              knock_required: knock,
            };
            if (clearPin) patch.password = '';
            else if (pin.trim()) patch.password = pin.trim();
            onSave(patch);
            onClose();
          }}
        >
          Save Changes
        </button>
      </div>
    </ModalDialog>
  );
};

export const SubtitleModal: React.FC<{
  open: boolean;
  room: RoomSnapshot;
  onShareSubtitle: (name: string | null, vtt: string | null) => void;
  onOffsetChange: (offsetSec: number) => void;
  onClose: () => void;
}> = ({ open, room, onShareSubtitle, onOffsetChange, onClose }) => {
  const [loadingTrack, setLoadingTrack] = useState<number | null>(null);
  const [subErr, setSubErr] = useState<string | null>(null);

  const handleFile = async (file: File) => {
    setSubErr(null);
    const text = await file.text();
    const vtt = convertToWebVtt(text);
    onShareSubtitle(file.name, vtt);
  };

  const handleExtractEmbedded = async (idx: number, label: string) => {
    const token = room.media.host_media_token;
    if (!token) return;
    setLoadingTrack(idx);
    setSubErr(null);
    try {
      const res = await fetch(`/media/${token}/sub/${idx}`);
      if (res.ok) {
        const vtt = await res.text();
        onShareSubtitle(`Embedded: ${label}`, vtt);
      } else {
        setSubErr(await res.text());
      }
    } catch {
      setSubErr('Could not extract embedded subtitles.');
    } finally {
      setLoadingTrack(null);
    }
  };

  return (
    <ModalDialog open={open} title="Shared Subtitles" maxWidth={520} onClose={onClose}>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
        Load an <strong>.srt</strong>, <strong>.vtt</strong>, or <strong>.ass</strong> file — it syncs across everyone&apos;s screen (works on both Movies and YouTube).
      </div>

      <label className="btn btn-primary" style={{ width: 'fit-content' }}>
        <FileUp size={14} /> Load Subtitle File (.srt / .vtt / .ass)
        <input
          type="file"
          accept=".srt,.vtt,.ass,.ssa"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFile(f);
          }}
        />
      </label>

      {subErr && <div style={{ fontSize: 12, color: '#ff9494' }}>{subErr}</div>}

      {room.media.subtitle_name && (
        <div className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Subtitles size={14} color="var(--accent)" /> {room.media.subtitle_name}
            </span>
            <button type="button" className="btn btn-sm btn-danger" onClick={() => onShareSubtitle(null, null)}>
              Clear
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Timing Offset (G / H):</span>
            <button type="button" className="btn btn-sm" onClick={() => onOffsetChange(+(room.media.subtitle_offset_sec - 0.1).toFixed(1))}>
              -0.1s
            </button>
            <span className="mono" style={{ minWidth: 56, textAlign: 'center' }}>
              {room.media.subtitle_offset_sec >= 0 ? '+' : ''}
              {room.media.subtitle_offset_sec.toFixed(1)}s
            </span>
            <button type="button" className="btn btn-sm" onClick={() => onOffsetChange(+(room.media.subtitle_offset_sec + 0.1).toFixed(1))}>
              +0.1s
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => onOffsetChange(0)}>
              Reset
            </button>
          </div>
        </div>
      )}

      {room.media.host_media_info && room.media.host_media_info.subtitle_tracks.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
            Embedded Movie Subtitles
          </div>
          {room.media.host_media_info.subtitle_tracks.map((tr) => {
            const label = `${tr.language.toUpperCase()}${tr.title ? ` — ${tr.title}` : ''}`;
            return (
              <button
                key={tr.index}
                type="button"
                className="btn btn-sm"
                style={{ justifyContent: 'space-between' }}
                disabled={loadingTrack === tr.index}
                onClick={() => void handleExtractEmbedded(tr.index, label)}
              >
                <span>{label}</span>
                <span className="mono">{loadingTrack === tr.index ? 'Extracting…' : tr.codec}</span>
              </button>
            );
          })}
        </div>
      )}
    </ModalDialog>
  );
};

export const ProfileModal: React.FC<{
  open: boolean;
  userId: string;
  displayName: string;
  avatarColor: string;
  avatarUrl: string;
  statusText: string;
  savedProfiles: SavedProfile[];
  onSave: (name: string, color: string, avatarUrl: string, statusText: string) => void;
  onRestoreProfile: (prof: SavedProfile) => void;
  onForgetProfile: (uid: string) => void;
  onClose: () => void;
}> = ({
  open,
  userId,
  displayName,
  avatarColor,
  avatarUrl,
  statusText,
  savedProfiles,
  onSave,
  onRestoreProfile,
  onForgetProfile,
  onClose,
}) => {
  const [nickDraft, setNickDraft] = useState(displayName);
  const [colorDraft, setColorDraft] = useState(avatarColor);
  const [avatarDraft, setAvatarDraft] = useState(avatarUrl);
  const [statusDraft, setStatusDraft] = useState(statusText);

  useEffect(() => {
    if (!open) return;
    setNickDraft(displayName);
    setColorDraft(avatarColor);
    setAvatarDraft(avatarUrl);
    setStatusDraft(statusText);
  }, [open, displayName, avatarColor, avatarUrl, statusText]);

  return (
    <ModalDialog open={open} title="Your Profile & Avatar" maxWidth={470} onClose={onClose}>
      <form
        style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
        onSubmit={(e) => {
          e.preventDefault();
          const clean = nickDraft.trim() || displayName;
          onSave(clean, colorDraft, avatarDraft, statusDraft.trim());
          onClose();
        }}
      >
        {savedProfiles.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Returning watchmate? Tap to restore:</div>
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
                    background: sp.user_id === userId ? 'var(--accent-soft)' : 'var(--bg-card)',
                    border: sp.user_id === userId ? '1px solid var(--accent-border)' : '1px solid var(--border-subtle)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onRestoreProfile(sp);
                      onClose();
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      background: 'transparent',
                      border: 'none',
                      fontSize: 12,
                      padding: 0,
                    }}
                  >
                    <UserAvatar name={sp.display_name} color={sp.avatar_color} userId={sp.user_id} avatarRev={sp.avatar_rev} size={20} />
                    <span>{sp.display_name}</span>
                  </button>
                  {sp.user_id !== userId && (
                    <button
                      type="button"
                      onClick={() => onForgetProfile(sp.user_id)}
                      style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', padding: '0 2px', fontSize: 12 }}
                      aria-label={`Forget ${sp.display_name}`}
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
          <input className="input" value={nickDraft} onChange={(e) => setNickDraft(e.target.value)} maxLength={32} placeholder="Your name" />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
          Short Status (optional)
          <input className="input" value={statusDraft} onChange={(e) => setStatusDraft(e.target.value)} maxLength={50} placeholder="e.g. Ready with snacks" />
        </label>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Save Profile
          </button>
        </div>
      </form>
    </ModalDialog>
  );
};

export const ShortcutsModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => (
  <ModalDialog open={open} title="Keyboard Shortcuts" maxWidth={420} onClose={onClose}>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
      {[
        ['Space / K', 'Play or Pause'],
        ['J / L or ← / →', 'Jump back / forward 5s'],
        ['F', 'Toggle Fullscreen'],
        ['M', 'Mute / Unmute Video'],
        ['V', 'Mute / Unmute Microphone'],
        ['Tab', 'Show / Hide Chat Sidebar'],
        ['G / H', 'Adjust Subtitle Timing (-0.1s / +0.1s)'],
      ].map(([key, desc]) => (
        <div key={key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '5px 0', borderBottom: '1px solid var(--border-subtle)' }}>
          <span style={{ color: 'var(--text-secondary)' }}>{desc}</span>
          <kbd className="pill mono">{key}</kbd>
        </div>
      ))}
    </div>
  </ModalDialog>
);

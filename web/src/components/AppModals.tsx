import React, { useState } from 'react';
import {
  Check,
  Copy,
  FileUp,
  Film,
  FolderOpen,
  Globe,
  HardDrive,
  LayoutGrid,
  Monitor,
  Music,
  PenTool,
  RefreshCw,
  Subtitles,
  Timer,
  Tv,
  Users,
  X,
  Youtube,
} from 'lucide-react';
import { RoomSnapshot, ServerStatus } from '../types';
import { convertToWebVtt } from '../lib/subtitles';

export const KOSMI_APPS = [
  { id: 'twin_play', name: 'Twin-Play (Local Sync)', desc: 'Both devices play their own 4K local movie in perfect sync — zero upload!', icon: Film },
  { id: 'virtual_browser', name: 'Shared Virtual Browser', desc: 'Co-browse Netflix, Prime, Crunchyroll, or any website together with Privacy Shield', icon: Globe },
  { id: 'host_stream', name: 'Host Direct Stream', desc: 'Stream a local movie directly from the host computer when partner lacks the file', icon: HardDrive },
  { id: 'web_player', name: 'YouTube & Web Video', desc: 'Synced YouTube, Vimeo, direct MP4/WebM links & collaborative DJ queue', icon: Youtube },
  { id: 'iptv', name: 'IPTV & Live TV Tuner', desc: 'Watch .m3u8 HLS live streams or import an .m3u channel playlist together', icon: Tv },
  { id: 'screen_share', name: '4K60 Screen Share', desc: 'Uncapped 1080p/4K 60fps screen, window, or tab sharing with system audio', icon: Monitor },
  { id: 'jukebox', name: 'Music Jukebox', desc: 'Listen to local MP3/FLAC/OGG or web radio streams together in sync', icon: Music },
  { id: 'whiteboard', name: 'Collaborative Whiteboard', desc: 'Multi-user drawing canvas with pen, highlighter, laser pointer & PNG export', icon: PenTool },
  { id: 'file_presenter', name: 'File Drop & Presenter', desc: 'Share files/links in the room & flip through photos or PDFs in sync', icon: FolderOpen },
  { id: 'coworking', name: 'Coworking & Pomodoro', desc: 'Synced focus/break timer, shared watchlist notes & ambient soundscapes', icon: Timer },
  { id: 'lounge', name: 'Hangout Video Grid', desc: 'Full-stage video & spatial voice lounge when hanging out between movies', icon: Users },
];

export const AppLauncherModal: React.FC<{
  activeApp: string;
  vbrowserAvailable: boolean;
  onSelect: (appId: string) => void;
  onClose: () => void;
}> = ({ activeApp, vbrowserAvailable, onSelect, onClose }) => (
  <div className="modal-backdrop" onClick={onClose}>
    <div className="modal-panel" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 16 }}>
          <LayoutGrid size={17} color="var(--accent)" /> Launch Room Activity
        </div>
        <button className="btn btn-icon btn-ghost" onClick={onClose}>
          <X size={16} />
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(205px, 1fr))', gap: 10 }}>
        {KOSMI_APPS.map((app) => {
          const Icon = app.icon;
          const active = activeApp === app.id;
          const disabled = app.id === 'virtual_browser' && !vbrowserAvailable;
          return (
            <button
              key={app.id}
              disabled={disabled}
              onClick={() => {
                onSelect(app.id);
                onClose();
              }}
              style={{
                textAlign: 'left',
                padding: 13,
                borderRadius: 11,
                border: active ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                background: active ? 'var(--accent-soft)' : 'var(--bg-card)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                opacity: disabled ? 0.45 : 1,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}>
                <Icon size={15} color="var(--accent)" />
                {app.name}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                {disabled ? 'Requires Chromium/Chrome/Edge installed on host computer' : app.desc}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  </div>
);

export const InviteModal: React.FC<{
  room: RoomSnapshot;
  status: ServerStatus | null;
  tunnelUrl: string | null;
  onRotateTunnel: () => void;
  onClose: () => void;
}> = ({ room, status, tunnelUrl, onRotateTunnel, onClose }) => {
  const [copied, setCopied] = useState<'url' | 'msg' | null>(null);
  const [partyName, setPartyName] = useState('');
  const [partyPass, setPartyPass] = useState('');
  const [relayUrl, setRelayUrl] = useState('https://ntfy.sh');
  const [backupRelay, setBackupRelay] = useState('');
  const [customPublicUrl, setCustomPublicUrl] = useState('');
  const [beaconMsg, setBeaconMsg] = useState('');
  const [beaconState, setBeaconState] = useState<'idle' | 'published' | 'rate_limited' | 'error'>('idle');
  const [savingBeacon, setSavingBeacon] = useState(false);

  React.useEffect(() => {
    if (!status?.is_host_machine) return;
    fetch('/api/rendezvous/status')
      .then((r) => r.json())
      .then((d) => {
        if (d.party_name) setPartyName(d.party_name);
        if (d.relay_url) setRelayUrl(d.relay_url);
        if (d.backup_relay_url) setBackupRelay(d.backup_relay_url);
        if (d.custom_public_url) setCustomPublicUrl(d.custom_public_url);
        if (d.status?.message) setBeaconMsg(d.status.message);
        if (d.status?.state) setBeaconState(d.status.state);
      })
      .catch(() => {});
  }, [status?.is_host_machine]);

  const effectiveBase = customPublicUrl || tunnelUrl || status?.tunnel_url || status?.lan_url || window.location.origin;
  const inviteUrl = `${effectiveBase.replace(/\/$/, '')}/r/${room.slug}`;
  const lanInviteUrl = status?.lan_url ? `${status.lan_url.replace(/\/$/, '')}/r/${room.slug}` : null;

  const copyText = (txt: string, kind: 'url' | 'msg') => {
    navigator.clipboard.writeText(txt).catch(() => {});
    setCopied(kind);
    setTimeout(() => setCopied(null), 1800);
  };

  const saveAutoLinkBeacon = async (enabled: boolean) => {
    setSavingBeacon(true);
    try {
      const res = await fetch('/api/rendezvous/configure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          party_name: partyName,
          passphrase: partyPass,
          enabled,
          relay_url: relayUrl,
          backup_relay_url: backupRelay,
          custom_public_url: customPublicUrl,
        }),
      });
      const d = await res.json();
      if (d.status) {
        setBeaconState(d.status.state || 'idle');
        setBeaconMsg(d.status.message || '');
      }
    } finally {
      setSavingBeacon(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontWeight: 700, fontSize: 16 }}>Invite Partner &amp; Friends</div>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
          <img
            src={`/api/qr?data=${encodeURIComponent(inviteUrl)}`}
            alt="Room Invite QR Code"
            style={{
              width: 148,
              height: 148,
              borderRadius: 12,
              border: '1px solid var(--border-strong)',
              background: '#F4F1EA',
            }}
          />
          <div style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {customPublicUrl
                ? 'Direct Custom / Public IP Link:'
                : tunnelUrl || status?.tunnel_url
                  ? 'Active Cloudflare Internet Link (works anywhere):'
                  : 'Same Wi-Fi / LAN Link:'}
            </div>
            <input className="input mono" readOnly value={inviteUrl} onFocus={(e) => e.currentTarget.select()} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-primary btn-sm" onClick={() => copyText(inviteUrl, 'url')}>
                {copied === 'url' ? <Check size={13} /> : <Copy size={13} />}
                {copied === 'url' ? 'Copied!' : 'Copy Link'}
              </button>
              <button
                className="btn btn-sm"
                onClick={() =>
                  copyText(
                    `Join my KinoSync screening room "${room.name}": ${inviteUrl}${
                      room.media.title ? `\nWatching: ${room.media.title}` : ''
                    }`,
                    'msg'
                  )
                }
              >
                {copied === 'msg' ? <Check size={13} /> : <Copy size={13} />}
                Copy Invite Message
              </button>
            </div>
            {lanInviteUrl && lanInviteUrl !== inviteUrl && (
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }} className="mono">
                Same Wi-Fi backup: {lanInviteUrl}
              </div>
            )}
          </div>
        </div>

        {/* Encrypted ntfy.sh Party Code Auto-Publish (Never Text Tunnel Links Again!) */}
        {status?.is_host_machine && (
          <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                Auto-Send Link via Encrypted Party Code (ntfy.sh)
              </div>
              <span
                className={`pill ${
                  beaconState === 'published'
                    ? 'pill-ok'
                    : beaconState === 'rate_limited'
                      ? 'pill-warn'
                      : beaconState === 'error'
                        ? 'pill-danger'
                        : ''
                }`}
                style={{ fontSize: 11 }}
              >
                {beaconState === 'published'
                  ? 'Beacon Live'
                  : beaconState === 'rate_limited'
                    ? 'Rate Limited'
                    : beaconState === 'error'
                      ? 'Manual Fallback'
                      : 'Optional'}
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Share just a <strong>Party Name + Passphrase</strong> once. KinoSync encrypts your live tunnel URL with <strong>AES-256-GCM</strong> and pushes updates automatically whenever Cloudflare restarts (rate-limit safe; zero plaintext exposed).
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
            <details style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              <summary style={{ cursor: 'pointer' }}>Custom Relay / Backup Relay / Direct Public IP</summary>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}>
                <input
                  className="input"
                  placeholder="Primary relay (https://ntfy.sh)"
                  value={relayUrl}
                  onChange={(e) => setRelayUrl(e.target.value)}
                />
                <input
                  className="input"
                  placeholder="Backup/Self-hosted ntfy URL"
                  value={backupRelay}
                  onChange={(e) => setBackupRelay(e.target.value)}
                />
              </div>
              <input
                className="input"
                style={{ marginTop: 8 }}
                placeholder="Optional Direct Public IP / Domain (e.g. http://203.0.113.5:4280)"
                value={customPublicUrl}
                onChange={(e) => setCustomPublicUrl(e.target.value)}
              />
            </details>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 11.5, color: beaconState === 'rate_limited' ? 'var(--warn)' : 'var(--text-secondary)' }}>
                {beaconMsg || 'Partner joins from KinoSync Lobby or GitHub Magic Portal.'}
              </span>
              <button
                className="btn btn-sm btn-primary"
                disabled={savingBeacon || !partyName.trim() || !partyPass.trim()}
                onClick={() => void saveAutoLinkBeacon(true)}
              >
                {savingBeacon ? 'Encrypting…' : 'Enable & Publish'}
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
              Cloudflare tunnel acting slow? Rotate to a fresh edge link without stopping the movie.
            </span>
            <button className="btn btn-sm" onClick={onRotateTunnel}>
              <RefreshCw size={13} /> New Tunnel Link
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export const RoomSettingsModal: React.FC<{
  room: RoomSnapshot;
  onSave: (patch: Record<string, unknown>) => void;
  onClose: () => void;
}> = ({ room, onSave, onClose }) => {
  const [name, setName] = useState(room.name);
  const [env, setEnv] = useState(room.environment);
  const [vis, setVis] = useState(room.visibility);
  const [ctrl, setCtrl] = useState(room.control_mode);
  const [vbCtrl, setVbCtrl] = useState(room.media.vbrowser_control);
  const [seats, setSeats] = useState(room.seat_count);
  const [seatsLocked, setSeatsLocked] = useState(room.seats_locked);
  const [knock, setKnock] = useState(room.knock_required);
  const [pin, setPin] = useState('');
  const [clearPin, setClearPin] = useState(false);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontWeight: 700, fontSize: 16 }}>Room Settings &amp; Environment</div>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
          Room Name
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </label>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
            Virtual Environment
            <select className="input" value={env} onChange={(e) => setEnv(e.target.value)}>
              <option value="cinema">35mm Grand Cinema</option>
              <option value="living_room">Virtual Living Room</option>
              <option value="drive_in">Retro Drive-In Theater</option>
              <option value="coffee_shop">Cozy Coffee Shop</option>
              <option value="pub">Midnight Pub Lounge</option>
              <option value="void">Pure Void</option>
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
            Playback Control Permissions
            <select className="input" value={ctrl} onChange={(e) => setCtrl(e.target.value as typeof ctrl)}>
              <option value="shared">Shared Remote (Everyone)</option>
              <option value="mods">Host &amp; Moderators Only</option>
              <option value="host_only">Host Strictly Controls</option>
            </select>
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
            Lobby Visibility
            <select className="input" value={vis} onChange={(e) => setVis(e.target.value as typeof vis)}>
              <option value="private">Private (Invite Link Only)</option>
              <option value="public">Public (Visible in Lobby)</option>
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
            Virtual Seats ({seats})
            <select className="input" value={seats} onChange={(e) => setSeats(Number(e.target.value))}>
              <option value={2}>2 Seats</option>
              <option value={4}>4 Seats</option>
              <option value={8}>8 Seats</option>
              <option value={16}>16 Seats</option>
            </select>
          </label>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
          Virtual Browser Input Control
          <select className="input" value={vbCtrl} onChange={(e) => setVbCtrl(e.target.value as typeof vbCtrl)}>
            <option value="shared">Everyone Can Click &amp; Type</option>
            <option value="host">Host &amp; Moderators Only</option>
          </select>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
          Set New Room Password / PIN {room.has_password ? '(Currently Protected)' : '(Currently Open)'}
          <input
            className="input"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="Leave blank to keep existing"
          />
        </label>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 7, fontSize: 13 }}>
          {room.has_password && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" checked={clearPin} onChange={(e) => setClearPin(e.target.checked)} />
              Remove Room Password
            </label>
          )}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={seatsLocked} onChange={(e) => setSeatsLocked(e.target.checked)} />
            Lock Virtual Seats (Spectators cannot take a seat)
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={knock} onChange={(e) => setKnock(e.target.checked)} />
            Knock-to-Join Waiting Room (Approve new guests)
          </label>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={() => {
              const patch: Record<string, unknown> = {
                name,
                environment: env,
                visibility: vis,
                control_mode: ctrl,
                vbrowser_control: vbCtrl,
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
      </div>
    </div>
  );
};

export const SubtitleModal: React.FC<{
  room: RoomSnapshot;
  onShareSubtitle: (name: string | null, vtt: string | null) => void;
  onOffsetChange: (offsetSec: number) => void;
  onClose: () => void;
}> = ({ room, onShareSubtitle, onOffsetChange, onClose }) => {
  const [loadingTrack, setLoadingTrack] = useState<number | null>(null);

  const handleFile = async (file: File) => {
    const text = await file.text();
    const vtt = convertToWebVtt(text);
    onShareSubtitle(file.name, vtt);
  };

  const handleExtractEmbedded = async (idx: number, label: string) => {
    const token = room.media.host_media_token;
    if (!token) return;
    setLoadingTrack(idx);
    try {
      const res = await fetch(`/media/${token}/sub/${idx}`);
      if (res.ok) {
        const vtt = await res.text();
        onShareSubtitle(`Embedded: ${label}`, vtt);
      }
    } finally {
      setLoadingTrack(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 16 }}>
            <Subtitles size={17} color="var(--accent)" /> Shared Room Subtitles
          </div>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          Drop an <strong>.srt</strong>, <strong>.vtt</strong>, or <strong>.ass</strong> file on either computer — it automatically syncs to everyone in the room!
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

        {room.media.subtitle_name && (
          <div className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>Active: {room.media.subtitle_name}</span>
              <button className="btn btn-sm btn-danger" onClick={() => onShareSubtitle(null, null)}>
                Clear Subtitles
              </button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Timing Offset (G / H keys):</span>
              <button className="btn btn-sm" onClick={() => onOffsetChange(+(room.media.subtitle_offset_sec - 0.1).toFixed(1))}>
                -0.1s
              </button>
              <span className="mono" style={{ minWidth: 58, textAlign: 'center' }}>
                {room.media.subtitle_offset_sec >= 0 ? '+' : ''}
                {room.media.subtitle_offset_sec.toFixed(1)}s
              </span>
              <button className="btn btn-sm" onClick={() => onOffsetChange(+(room.media.subtitle_offset_sec + 0.1).toFixed(1))}>
                +0.1s
              </button>
              <button className="btn btn-sm btn-ghost" onClick={() => onOffsetChange(0)}>
                Reset
              </button>
            </div>
          </div>
        )}

        {room.media.host_media_info && room.media.host_media_info.subtitle_tracks.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Embedded MKV Subtitle Tracks (Instant Extract &amp; Share)
            </div>
            {room.media.host_media_info.subtitle_tracks.map((tr) => {
              const label = `${tr.language.toUpperCase()}${tr.title ? ` — ${tr.title}` : ''}`;
              return (
                <button
                  key={tr.index}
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
      </div>
    </div>
  );
};

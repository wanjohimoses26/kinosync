import React, { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  Film,
  Globe,
  KeyRound,
  Lock,
  Play,
  Plus,
  Power,
  Trash2,
  Users,
  Wifi,
} from 'lucide-react';
import {
  formatTimecode,
  RoomPublicSummary,
  SavedProfile,
  ServerStatus,
  TheaterScene,
  WatchHistoryEntry,
} from '../types';
import { UserAvatar } from './Avatars';
import { ModalDialog } from './ModalDialog';
import { ProfileModal, SeatCountStepper } from './AppModals';

interface RecentRoomEntry {
  key: string;
  name: string;
  url: string;
  slug?: string;
  lastVisited: number;
}

function loadRecentRooms(): RecentRoomEntry[] {
  try {
    const raw = localStorage.getItem('kinosync_recent_rooms');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRecentRooms(list: RecentRoomEntry[]) {
  try {
    localStorage.setItem('kinosync_recent_rooms', JSON.stringify(list.slice(0, 12)));
  } catch {
    // ignore quota errors
  }
}

interface LobbyViewProps {
  status: ServerStatus | null;
  profileName: string;
  profileColor: string;
  profileAvatarUrl: string;
  profileAvatarRev?: string | null;
  profileStatusText: string;
  savedProfiles: SavedProfile[];
  currentUserId: string;
  onUpdateProfile: (name: string, color: string, avatarUrl?: string, statusText?: string) => void;
  onRestoreProfile: (prof: SavedProfile) => void;
  onForgetProfile: (userId: string) => void;
  onEnterRoom: (slug: string, password?: string) => void;
  onRefreshStatus: () => void;
}

function getTimeContext(): { greeting: string; defaultRoomName: string } {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return { greeting: 'Good morning — ready for a screening?', defaultRoomName: 'Morning Screening' };
  if (h >= 12 && h < 17) return { greeting: 'Good afternoon — what are we watching?', defaultRoomName: 'Afternoon Cinema' };
  if (h >= 17 && h < 21) return { greeting: 'Good evening — lights down, movie up.', defaultRoomName: 'Evening Screening' };
  return { greeting: 'Late-night cinema — grab a seat.', defaultRoomName: 'Late-Night Screening' };
}

export const LobbyView: React.FC<LobbyViewProps> = ({
  status,
  profileName,
  profileColor,
  profileAvatarUrl,
  profileAvatarRev,
  profileStatusText,
  savedProfiles,
  currentUserId,
  onUpdateProfile,
  onRestoreProfile,
  onForgetProfile,
  onEnterRoom,
  onRefreshStatus,
}) => {
  const [rooms, setRooms] = useState<RoomPublicSummary[]>([]);
  const [recentRooms, setRecentRooms] = useState<RecentRoomEntry[]>(loadRecentRooms);
  const [history, setHistory] = useState<WatchHistoryEntry[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedRoomSlug, setCopiedRoomSlug] = useState<string | null>(null);
  const [updateInfo, setUpdateInfo] = useState<{ latest_version: string; notes: string } | null>(null);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateNotice, setUpdateNotice] = useState<string | null>(null);
  const [quitting, setQuitting] = useState(false);

  // Join panel state
  const [partyLookupName, setPartyLookupName] = useState('');
  const [partyLookupPass, setPartyLookupPass] = useState('');
  const [manualJoinInput, setManualJoinInput] = useState('');
  const [joinFeedback, setJoinFeedback] = useState<{ text: string; kind: 'info' | 'ok' | 'err' } | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);

  // Create room form (exact 1..20 seat count, 3 real scenes, zero unused Category field!)
  const timeCtx = getTimeContext();
  const [newName, setNewName] = useState(timeCtx.defaultRoomName);
  const [newEnv, setNewEnv] = useState<TheaterScene>('cinema');
  const [newVis, setNewVis] = useState<'private' | 'public'>('private');
  const [newPin, setNewPin] = useState('');
  const [newSeats, setNewSeats] = useState(4);
  const [newKnock, setNewKnock] = useState(false);

  const loadLobby = async () => {
    try {
      const [rRes, hRes] = await Promise.all([fetch('/api/rooms'), fetch('/api/history')]);
      if (rRes.ok) {
        const d = await rRes.json();
        setRooms(d.rooms || []);
      }
      if (hRes.ok) {
        const d = await hRes.json();
        setHistory(d.history || []);
      }
    } catch {
      // ignore transient offline
    }
  };

  useEffect(() => {
    void loadLobby();
    const id = window.setInterval(loadLobby, 10_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (status?.tunnel_url) return;
    const t = window.setInterval(() => onRefreshStatus(), 4000);
    return () => clearInterval(t);
  }, [status?.tunnel_url, onRefreshStatus]);

  useEffect(() => {
    if (!status?.is_host_machine) return;
    fetch('/api/update/check')
      .then((r) => r.json())
      .then((d) => {
        if (d.update?.latest_version) setUpdateInfo(d.update);
      })
      .catch(() => {});
  }, [status?.is_host_machine]);

  const applyAppUpdate = async () => {
    setUpdatingApp(true);
    setUpdateNotice('Downloading & verifying update…');
    try {
      const res = await fetch('/api/update/apply', { method: 'POST' });
      const d = await res.json();
      setUpdateNotice(d.message || d.error || 'Update check finished.');
      if (d.ok) setUpdateInfo(null);
    } catch {
      setUpdateNotice('Could not download update right now.');
    } finally {
      setUpdatingApp(false);
    }
  };

  const quitKinoSync = async () => {
    setQuitting(true);
    try {
      await fetch('/api/shutdown', { method: 'POST' });
      window.close();
    } catch {
      setQuitting(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/rooms/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newName,
        visibility: newVis,
        environment: newEnv,
        password: newPin || null,
        seat_count: newSeats,
        knock_required: newKnock,
        persistent: true,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setShowCreate(false);
      onEnterRoom(data.room.slug, newPin || undefined);
    }
  };

  const handleDeleteHistory = async (id: number) => {
    await fetch(`/api/history/${id}`, { method: 'DELETE' });
    setHistory((prev) => prev.filter((h) => h.id !== id));
  };

  const rememberExternalRoom = (name: string, url: string, slug?: string) => {
    const key = url.replace(/\/$/, '').toLowerCase();
    const next = [{ key, name, url, slug, lastVisited: Date.now() }, ...recentRooms.filter((r) => r.key !== key)].slice(0, 12);
    setRecentRooms(next);
    saveRecentRooms(next);
  };

  const handleDeleteRoom = async (slug: string) => {
    const res = await fetch(`/api/rooms/${encodeURIComponent(slug)}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) {
      setRooms((prev) => prev.filter((r) => r.slug !== slug));
      const nextRecent = recentRooms.filter((r) => r.slug !== slug);
      setRecentRooms(nextRecent);
      saveRecentRooms(nextRecent);
    }
  };

  const copyRoomLink = (slug: string) => {
    const base = status?.tunnel_url || status?.lan_url || window.location.origin;
    const url = `${base.replace(/\/$/, '')}/r/${encodeURIComponent(slug)}`;
    navigator.clipboard.writeText(url).catch(() => {});
    setCopiedRoomSlug(slug);
    setTimeout(() => setCopiedRoomSlug(null), 1800);
  };

  const handleJoinFriend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (manualJoinInput.trim()) {
      const val = manualJoinInput.trim();
      if (val.startsWith('http://') || val.startsWith('https://')) {
        rememberExternalRoom(val.split('/r/')[1] || 'Friend Room', val);
        setJoinFeedback({ text: 'Opening invite link…', kind: 'ok' });
        window.location.href = val;
        return;
      }
      onEnterRoom(val);
      return;
    }

    if (!partyLookupName.trim() || !partyLookupPass.trim()) {
      setJoinFeedback({ text: 'Enter both the Party Name and Passphrase, or paste a room link below.', kind: 'err' });
      return;
    }

    setJoinBusy(true);
    setJoinFeedback({ text: 'Looking up your friend’s party…', kind: 'info' });
    try {
      const res = await fetch('/api/rendezvous/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ party_name: partyLookupName, passphrase: partyLookupPass }),
      });
      const d = await res.json();
      if (res.ok && d.party?.url) {
        rememberExternalRoom(d.party.room_name || partyLookupName, d.party.url);
        setJoinFeedback({ text: `Found "${d.party.room_name}" — entering now…`, kind: 'ok' });
        setTimeout(() => {
          window.location.href = d.party.url;
        }, 400);
      } else {
        setJoinFeedback({
          text: d.error || 'Could not find that party yet. Double-check the spelling or paste the invite link.',
          kind: 'err',
        });
      }
    } catch {
      setJoinFeedback({ text: 'Network hiccup while searching. Try again or paste the invite link.', kind: 'err' });
    } finally {
      setJoinBusy(false);
    }
  };

  const inviteBase = status?.tunnel_url || status?.lan_url || window.location.origin;
  const activeInvite = `${inviteBase.replace(/\/$/, '')}/r/${status?.default_slug || 'screening'}`;
  const externalRecent = recentRooms.filter((rr) => !rooms.some((r) => r.slug === rr.slug));

  return (
    <div className="lobby-shell">
      <div className="lobby-container">
        <header className="lobby-header">
          <div className="brand-lockup">
            <div className="brand-mark">
              <Film size={18} strokeWidth={1.8} />
            </div>
            <div>
              <div className="brand-title">KinoSync</div>
              <div className="brand-sub">Private watch party &amp; ultra-lite movie sync</div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {status?.tunnel_url ? (
              <span className="pill pill-ok">
                <Globe size={12} /> Internet Link Ready
              </span>
            ) : (
              <span className="pill">
                <Wifi size={12} /> Same Wi-Fi Ready
              </span>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setShowProfile(true)}
              style={{ gap: 7 }}
              title="Edit your profile and avatar"
            >
              <UserAvatar
                name={profileName}
                color={profileColor}
                userId={currentUserId}
                avatarRev={profileAvatarRev}
                avatarUrl={profileAvatarUrl}
                size={20}
              />
              <span>{profileName}</span>
            </button>
            {status?.is_host_machine && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={quitting}
                onClick={() => void quitKinoSync()}
                title="Stop KinoSync cleanly"
              >
                <Power size={14} /> {quitting ? 'Closing…' : 'Quit'}
              </button>
            )}
          </div>
        </header>

        {updateInfo && (
          <div
            className="card"
            style={{
              padding: '10px 14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              borderColor: 'var(--accent-border)',
            }}
          >
            <div style={{ fontSize: 13 }}>
              <strong>KinoSync v{updateInfo.latest_version}</strong> is available.
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-sm btn-primary" disabled={updatingApp} onClick={() => void applyAppUpdate()}>
                <Download size={13} /> {updatingApp ? 'Updating…' : 'Update Now'}
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setUpdateInfo(null)}>
                Later
              </button>
            </div>
          </div>
        )}
        {updateNotice && (
          <div className="card" style={{ padding: '9px 14px', fontSize: 12.5, color: '#6ce3a9' }}>
            {updateNotice}
          </div>
        )}

        <main style={{ display: 'flex', flexDirection: 'column', gap: 26 }}>
          <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700, letterSpacing: '-0.03em' }}>
                {timeCtx.greeting}
              </h1>
              <p style={{ margin: '5px 0 0', fontSize: 13.5, color: 'var(--text-secondary)' }}>
                Watch local movies with almost zero data, stream YouTube with quality control, or share your screen together.
              </p>
            </div>

            <div className="hero-split">
              <div className="card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 16 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 680 }}>
                    <Play size={16} color="var(--accent)" fill="currentColor" /> Host a Watch Party
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                    Open your screening room, set the exact number of seats you need, and share one link or Party Code.
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => onEnterRoom(status?.default_slug || 'screening')}
                  >
                    Open Screening Room
                  </button>
                  <button type="button" className="btn" onClick={() => setShowCreate(true)}>
                    <Plus size={14} /> Custom Room
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      navigator.clipboard.writeText(activeInvite).catch(() => {});
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1800);
                    }}
                  >
                    {copied ? <Check size={14} color="var(--ok)" /> : <Copy size={14} />}
                    {copied ? 'Copied!' : 'Copy Link'}
                  </button>
                </div>
              </div>

              <div className="card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 14 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 680 }}>
                    <KeyRound size={16} color="var(--accent)" /> Join a Friend&apos;s Party
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                    Enter their Party Name &amp; Passphrase, or paste the invite link directly.
                  </div>
                </div>

                <form onSubmit={handleJoinFriend} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <input
                      className="input"
                      placeholder="Party Name"
                      value={partyLookupName}
                      onChange={(e) => setPartyLookupName(e.target.value)}
                    />
                    <input
                      className="input"
                      type="password"
                      placeholder="Passphrase"
                      value={partyLookupPass}
                      onChange={(e) => setPartyLookupPass(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="input"
                      placeholder="Or paste an invite link / room code…"
                      value={manualJoinInput}
                      onChange={(e) => setManualJoinInput(e.target.value)}
                    />
                    <button type="submit" className="btn btn-primary" disabled={joinBusy}>
                      {joinBusy ? 'Finding…' : 'Join'}
                    </button>
                  </div>
                  {joinFeedback && (
                    <div
                      style={{
                        fontSize: 12,
                        color:
                          joinFeedback.kind === 'ok'
                            ? '#6ce3a9'
                            : joinFeedback.kind === 'err'
                              ? '#ff9494'
                              : 'var(--text-secondary)',
                      }}
                    >
                      {joinFeedback.text}
                    </div>
                  )}
                </form>
              </div>
            </div>
          </section>

          {/* Continue Watching — ONLY shown when watch history actually exists! */}
          {history.length > 0 && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 650, fontSize: 14 }}>
                <Clock size={14} color="var(--accent)" /> Continue Watching
              </div>
              <div className="room-list">
                {history.slice(0, 6).map((item) => {
                  const pct =
                    item.duration_sec > 0
                      ? Math.min(100, Math.round((item.position_sec / item.duration_sec) * 100))
                      : 0;
                  return (
                    <div key={item.id} className="room-card">
                      <div style={{ fontWeight: 600, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.title}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }} className="mono">
                        {formatTimecode(item.position_sec)}
                        {pct > 0 ? ` • ${pct}% watched` : ''}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={() => onEnterRoom(item.room_slug || 'screening')}
                        >
                          Resume
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => void handleDeleteHistory(item.id)}
                          aria-label={`Remove ${item.title} from history`}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Saved Rooms */}
          {rooms.length > 0 && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontWeight: 650, fontSize: 14 }}>Your Screening Rooms ({rooms.length})</div>
              <div className="room-list">
                {rooms.map((r) => (
                  <div key={r.id} className="room-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div style={{ fontWeight: 650, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {r.name}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <span className="pill" style={{ fontSize: 10.5, padding: '1px 7px' }}>
                          {r.seat_count} {r.seat_count === 1 ? 'seat' : 'seats'}
                        </span>
                        {r.has_password && <Lock size={12} color="var(--text-secondary)" />}
                      </div>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {r.now_playing ? `Playing: ${r.now_playing}` : 'Ready anytime'}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2, gap: 6 }}>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
                        <Users size={12} /> {r.viewer_count} online
                      </span>
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => copyRoomLink(r.slug)} title="Copy invite link">
                          {copiedRoomSlug === r.slug ? <Check size={12} color="var(--ok)" /> : <Copy size={12} />}
                        </button>
                        {status?.is_host_machine && r.slug !== 'screening' && (
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void handleDeleteRoom(r.slug)} title="Delete room">
                            <Trash2 size={12} />
                          </button>
                        )}
                        <button type="button" className="btn btn-sm btn-primary" onClick={() => onEnterRoom(r.slug)}>
                          Enter
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Recently Joined Friend Rooms */}
          {externalRecent.length > 0 && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontWeight: 650, fontSize: 14 }}>Recently Joined Rooms</div>
              <div className="room-list">
                {externalRecent.map((rr) => (
                  <div key={rr.key} className="room-card">
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{rr.name}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {rr.url}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => {
                          const next = recentRooms.filter((x) => x.key !== rr.key);
                          setRecentRooms(next);
                          saveRecentRooms(next);
                        }}
                      >
                        Forget
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          if (rr.slug && rr.url.startsWith(window.location.origin)) onEnterRoom(rr.slug);
                          else window.location.href = rr.url;
                        }}
                      >
                        Rejoin
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </main>
      </div>

      {/* Create Custom Room Native Dialog */}
      <ModalDialog open={showCreate} title="Create a Screening Room" maxWidth={500} onClose={() => setShowCreate(false)}>
        <form style={{ display: 'flex', flexDirection: 'column', gap: 14 }} onSubmit={handleCreate}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
            Room Name
            <input className="input" value={newName} onChange={(e) => setNewName(e.target.value)} required autoFocus />
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, alignItems: 'end' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              <label htmlFor="create-seat-count">Exact Number of Seats (1–20)</label>
              <SeatCountStepper id="create-seat-count" value={newSeats} onChange={setNewSeats} />
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              Theater Scene
              <select className="input" value={newEnv} onChange={(e) => setNewEnv(e.target.value as TheaterScene)}>
                <option value="cinema">Velvet Cinema</option>
                <option value="lounge">Midnight Lounge</option>
                <option value="void">Pure Dark</option>
              </select>
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              Privacy
              <select className="input" value={newVis} onChange={(e) => setNewVis(e.target.value as 'private' | 'public')}>
                <option value="private">Private (Invite Only)</option>
                <option value="public">Visible in Lobby</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              Optional Room PIN
              <input className="input" value={newPin} onChange={(e) => setNewPin(e.target.value)} placeholder="Leave open" />
            </label>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={newKnock} onChange={(e) => setNewKnock(e.target.checked)} />
            Approve guests before letting them in
          </label>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setShowCreate(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Create &amp; Enter
            </button>
          </div>
        </form>
      </ModalDialog>

      <ProfileModal
        open={showProfile}
        userId={currentUserId}
        displayName={profileName}
        avatarColor={profileColor}
        avatarUrl={profileAvatarUrl}
        statusText={profileStatusText}
        savedProfiles={savedProfiles}
        onSave={(name, color, av, st) => {
          localStorage.setItem('kinosync_name_set', '1');
          onUpdateProfile(name, color, av, st);
        }}
        onRestoreProfile={onRestoreProfile}
        onForgetProfile={onForgetProfile}
        onClose={() => setShowProfile(false)}
      />
    </div>
  );
};

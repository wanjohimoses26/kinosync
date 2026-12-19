import React, { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  Film,
  Globe,
  HelpCircle,
  KeyRound,
  Lock,
  Play,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  Users,
  Wifi,
} from 'lucide-react';
import {
  formatTimecode,
  RoomPublicSummary,
  SavedProfile,
  ServerStatus,
  WatchHistoryEntry,
} from '../types';
import { QuickGuideModal } from './OnboardingGuide';
import { AvatarPicker, UserAvatar } from './Avatars';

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
  if (h >= 5 && h < 12) {
    return { greeting: 'Good morning — what would you like to watch?', defaultRoomName: 'Morning Screening' };
  }
  if (h >= 12 && h < 17) {
    return { greeting: 'Good afternoon — what would you like to watch?', defaultRoomName: 'Afternoon Cinema' };
  }
  if (h >= 17 && h < 21) {
    return { greeting: 'Good evening — what would you like to watch?', defaultRoomName: 'Evening Screening' };
  }
  return { greeting: 'Late-night screening — what would you like to watch?', defaultRoomName: 'Late-Night Cinema' };
}

export const LobbyView: React.FC<LobbyViewProps> = ({
  status,
  profileName,
  profileColor,
  profileAvatarUrl,
  savedProfiles,
  currentUserId,
  onUpdateProfile,
  onRestoreProfile,
  onForgetProfile,
  onEnterRoom,
  onRefreshStatus,
}) => {
  const [roleChoice, setRoleChoice] = useState<'choose' | 'host' | 'join'>('choose');
  const [showGuide, setShowGuide] = useState(() => !localStorage.getItem('kinosync_guide_seen'));
  const [rooms, setRooms] = useState<RoomPublicSummary[]>([]);
  const [recentRooms, setRecentRooms] = useState<RecentRoomEntry[]>(loadRecentRooms);
  const [roomNotice, setRoomNotice] = useState<string | null>(null);
  const [copiedRoomSlug, setCopiedRoomSlug] = useState<string | null>(null);
  const [history, setHistory] = useState<WatchHistoryEntry[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [copied, setCopied] = useState(false);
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

  // Create room form
  const timeCtx = getTimeContext();
  const [newName, setNewName] = useState(timeCtx.defaultRoomName);
  const [newCategory, setNewCategory] = useState('Movies');
  const [newEnv, setNewEnv] = useState('cinema');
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
    const id = window.setInterval(loadLobby, 8000);
    return () => clearInterval(id);
  }, []);

  // Poll status every 3s while the free Internet link is starting up so the pill flips to Ready to Share Online automatically
  useEffect(() => {
    if (status?.tunnel_url) return;
    const t = window.setInterval(() => onRefreshStatus(), 3000);
    return () => clearInterval(t);
  }, [status?.tunnel_url, onRefreshStatus]);

  // Quietly check for updates once on the host machine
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
        category: newCategory,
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
    const next = [
      { key, name, url, slug, lastVisited: Date.now() },
      ...recentRooms.filter((r) => r.key !== key),
    ].slice(0, 12);
    setRecentRooms(next);
    saveRecentRooms(next);
  };

  const handleDeleteRoom = async (slug: string, name: string) => {
    setRoomNotice(null);
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(slug)}`, { method: 'DELETE' });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.ok) {
        setRooms((prev) => prev.filter((r) => r.slug !== slug));
        const nextRecent = recentRooms.filter((r) => r.slug !== slug);
        setRecentRooms(nextRecent);
        saveRecentRooms(nextRecent);
        setRoomNotice(`Removed room "${name}".`);
        setTimeout(() => setRoomNotice(null), 3000);
      } else {
        setRoomNotice(d.error || 'Could not remove that room.');
      }
    } catch {
      setRoomNotice('Connection issue while removing room.');
    }
  };

  const handleForgetRecentRoom = (key: string) => {
    const next = recentRooms.filter((r) => r.key !== key);
    setRecentRooms(next);
    saveRecentRooms(next);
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
    setJoinFeedback({ text: 'Searching for your friend\'s party…', kind: 'info' });
    try {
      const res = await fetch('/api/rendezvous/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ party_name: partyLookupName, passphrase: partyLookupPass }),
      });
      const d = await res.json();
      if (res.ok && d.party?.url) {
        rememberExternalRoom(d.party.room_name || partyLookupName, d.party.url);
        setJoinFeedback({ text: `Found "${d.party.room_name}"! Taking you in…`, kind: 'ok' });
        setTimeout(() => {
          window.location.href = d.party.url;
        }, 450);
      } else {
        setJoinFeedback({
          text: d.error || 'Could not find that party yet. Double-check the spelling or ask your friend to share their invite link.',
          kind: 'err',
        });
      }
    } catch {
      setJoinFeedback({ text: 'Network hiccup while searching. Try again or paste the link directly.', kind: 'err' });
    } finally {
      setJoinBusy(false);
    }
  };

  const inviteBase = status?.tunnel_url || status?.lan_url || window.location.origin;
  const activeInvite = `${inviteBase.replace(/\/$/, '')}/r/${status?.default_slug || 'screening'}`;

  const copyInvite = () => {
    navigator.clipboard.writeText(activeInvite).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="lobby-shell">
      <div className="lobby-container">
        <header className="lobby-header">
          <div className="brand-lockup">
            <div className="brand-mark">
              <Film size={18} strokeWidth={1.75} />
            </div>
            <div>
              <div className="brand-title">KinoSync</div>
              <div className="brand-sub">Watch movies &amp; hang out together in sync</div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {status?.tunnel_url ? (
              <span className="pill pill-ok">
                <Globe size={12} /> Ready to Share Online
              </span>
            ) : (
              <span className="pill">
                <Wifi size={12} /> Same Wi-Fi Ready
              </span>
            )}
            <button className="btn btn-sm btn-ghost" onClick={() => setShowGuide(true)}>
              <HelpCircle size={14} /> How It Works
            </button>
            {status?.is_host_machine && (
              <button
                className="btn btn-sm btn-ghost"
                disabled={quitting}
                onClick={() => void quitKinoSync()}
                title="Stop KinoSync server and close cleanly"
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
              borderColor: 'var(--border-strong)',
            }}
          >
            <div style={{ fontSize: 13 }}>
              <strong>KinoSync v{updateInfo.latest_version}</strong> is available.
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className="btn btn-sm btn-primary"
                disabled={updatingApp}
                onClick={() => void applyAppUpdate()}
              >
                <Download size={13} /> {updatingApp ? 'Updating…' : 'Update Now'}
              </button>
              <button className="btn btn-sm btn-ghost" onClick={() => setUpdateInfo(null)}>
                Later
              </button>
            </div>
          </div>
        )}
        {updateNotice && (
          <div className="card" style={{ padding: '9px 14px', fontSize: 12.5, color: '#5cd89b' }}>
            {updateNotice}
          </div>
        )}

        {/* Clear Human First Choice: Host vs Join */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <h1 style={{ margin: 0, fontSize: 23, fontWeight: 650, letterSpacing: '-0.025em' }}>
              {timeCtx.greeting}
            </h1>
            <p style={{ margin: '4px 0 0', fontSize: 13.5, color: 'var(--text-secondary)' }}>
              Choose whether you&apos;re starting a room for your partner/friends or joining someone else&apos;s room.
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
            <div
              className="card"
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 14,
                borderColor: roleChoice === 'host' ? 'rgba(255,255,255,0.28)' : undefined,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 650 }}>
                  <Play size={16} fill="currentColor" /> Host a Watch Party
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  Open a screening room on your computer, pick a movie or YouTube video, and invite your partner with a link or Easy Party Code.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="btn btn-primary"
                  onClick={() => onEnterRoom(status?.default_slug || 'screening')}
                >
                  Open My Screening Room
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    setRoleChoice('host');
                    setShowCreate(true);
                  }}
                >
                  <Plus size={14} /> Custom Room
                </button>
                <button className="btn btn-ghost" onClick={copyInvite} title={activeInvite}>
                  {copied ? <Check size={14} color="var(--ok)" /> : <Copy size={14} />}
                  {copied ? 'Link Copied!' : 'Copy Link'}
                </button>
              </div>
            </div>

            <div
              className="card"
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 14,
                borderColor: roleChoice === 'join' ? 'rgba(255,255,255,0.28)' : undefined,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 650 }}>
                  <KeyRound size={16} /> Join a Friend&apos;s Party
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  Your friend is hosting? Type the Party Name &amp; Passphrase they picked, or paste the invite link they sent you.
                </div>
              </div>

              <form onSubmit={handleJoinFriend} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <input
                    className="input"
                    placeholder="Party Name (e.g. cozy-cinema)"
                    value={partyLookupName}
                    onFocus={() => setRoleChoice('join')}
                    onChange={(e) => setPartyLookupName(e.target.value)}
                  />
                  <input
                    className="input"
                    type="password"
                    placeholder="Shared Passphrase"
                    value={partyLookupPass}
                    onFocus={() => setRoleChoice('join')}
                    onChange={(e) => setPartyLookupPass(e.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="input"
                    placeholder="Or paste an invite link / room code…"
                    value={manualJoinInput}
                    onFocus={() => setRoleChoice('join')}
                    onChange={(e) => setManualJoinInput(e.target.value)}
                  />
                  <button type="submit" className="btn btn-primary" disabled={joinBusy}>
                    {joinBusy ? 'Finding…' : 'Join Now'}
                  </button>
                </div>
                {joinFeedback && (
                  <div
                    style={{
                      fontSize: 12,
                      color:
                        joinFeedback.kind === 'ok'
                          ? 'var(--ok)'
                          : joinFeedback.kind === 'err'
                            ? '#ff8085'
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

        {/* Your Profile & Avatar + Continue Watching Row */}
        <section className="lobby-grid">
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>Your Profile &amp; Avatar</div>
              <UserAvatar name={profileName} color={profileColor} avatarUrl={profileAvatarUrl} size={26} />
            </div>
            {savedProfiles.filter((p) => p.user_id !== currentUserId).length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Returning watchmate? Tap your saved profile to restore:
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {savedProfiles
                    .filter((p) => p.user_id !== currentUserId)
                    .slice(0, 6)
                    .map((sp) => (
                      <div
                        key={sp.user_id}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '3px 7px 3px 4px',
                          borderRadius: 99,
                          background: 'var(--bg-card)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => onRestoreProfile(sp)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--text-primary)',
                            fontSize: 12,
                            cursor: 'pointer',
                            padding: 0,
                          }}
                          title={`Switch to ${sp.display_name}`}
                        >
                          <UserAvatar
                            name={sp.display_name}
                            color={sp.avatar_color}
                            avatarUrl={sp.avatar_data_url}
                            size={20}
                          />
                          <span>{sp.display_name}</span>
                        </button>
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
                            lineHeight: 1,
                          }}
                          title={`Forget ${sp.display_name}`}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                </div>
              </div>
            )}
            <input
              className="input"
              value={profileName}
              onChange={(e) => {
                localStorage.setItem('kinosync_name_set', '1');
                onUpdateProfile(e.target.value, profileColor, profileAvatarUrl);
              }}
              placeholder="Type your nickname…"
            />
            <AvatarPicker
              name={profileName}
              avatarUrl={profileAvatarUrl}
              color={profileColor}
              compact
              onAvatarChange={(url) => {
                localStorage.setItem('kinosync_name_set', '1');
                onUpdateProfile(profileName, profileColor, url);
              }}
              onColorChange={(sw) => {
                localStorage.setItem('kinosync_name_set', '1');
                onUpdateProfile(profileName, sw, profileAvatarUrl);
              }}
            />
          </div>

          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600, fontSize: 14 }}>
                <Clock size={14} /> Continue Watching
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Saved automatically</span>
            </div>

            {history.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                Unfinished movies appear here so you never lose your spot if someone gets cut off.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7, maxHeight: 170, overflowY: 'auto' }}>
                {history.slice(0, 5).map((item) => {
                  const pct =
                    item.duration_sec > 0
                      ? Math.min(100, Math.round((item.position_sec / item.duration_sec) * 100))
                      : 0;
                  return (
                    <div
                      key={item.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '8px 10px',
                        borderRadius: 9,
                        background: 'var(--bg-card)',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 500, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.title}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)' }} className="mono">
                          {formatTimecode(item.position_sec)}
                          {pct > 0 ? ` • ${pct}%` : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button className="btn btn-sm btn-primary" onClick={() => onEnterRoom(item.room_slug || 'screening')}>
                          Resume
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => handleDeleteHistory(item.id)} title="Remove">
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Existing Rooms (Saved Permanently + Easy Delete) */}
        {rooms.length > 0 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 600, fontSize: 14 }}>Your Saved Rooms ({rooms.length})</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {roomNotice && <span style={{ fontSize: 12, color: 'var(--ok)' }}>{roomNotice}</span>}
                <button className="btn btn-sm btn-ghost" onClick={() => { void loadLobby(); onRefreshStatus(); }}>
                  <RefreshCw size={13} /> Refresh
                </button>
              </div>
            </div>
            <div className="room-list">
              {rooms.map((r) => (
                <div key={r.id} className="room-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div style={{ fontWeight: 600, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.name}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      {r.slug === 'screening' && (
                        <span className="pill" style={{ fontSize: 10, padding: '1px 6px' }}>Main</span>
                      )}
                      {r.has_password && <Lock size={12} color="var(--text-secondary)" />}
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {r.now_playing ? `Playing: ${r.now_playing}` : 'Saved & ready anytime'}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2, gap: 6 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
                      <Users size={12} /> {r.viewer_count} online
                    </span>
                    <div style={{ display: 'flex', gap: 5 }}>
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={() => copyRoomLink(r.slug)}
                        title="Copy invite link for this room"
                      >
                        {copiedRoomSlug === r.slug ? <Check size={12} color="var(--ok)" /> : <Copy size={12} />}
                      </button>
                      {status?.is_host_machine && r.slug !== 'screening' && (
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => void handleDeleteRoom(r.slug, r.name)}
                          title="Delete & forget this room"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                      <button className="btn btn-sm btn-primary" onClick={() => onEnterRoom(r.slug)}>
                        Enter
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Recently Joined Friend Rooms (Never Lost + 1-Click Forget) */}
        {recentRooms.filter((rr) => !rooms.some((r) => r.slug === rr.slug)).length > 0 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontWeight: 600, fontSize: 14 }}>Recently Joined Rooms</div>
            <div className="room-list">
              {recentRooms
                .filter((rr) => !rooms.some((r) => r.slug === rr.slug))
                .map((rr) => (
                  <div key={rr.key} className="room-card">
                    <div style={{ fontWeight: 600, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {rr.name}
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--text-muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {rr.url}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 4 }}>
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={() => handleForgetRecentRoom(rr.key)}
                        title="Forget this room"
                      >
                        <Trash2 size={12} /> Forget
                      </button>
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          if (rr.slug && rr.url.startsWith(window.location.origin)) {
                            onEnterRoom(rr.slug);
                          } else {
                            window.location.href = rr.url;
                          }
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
      </div>

      {showGuide && <QuickGuideModal onClose={() => setShowGuide(false)} />}

      {showCreate && (
        <div className="modal-backdrop" onClick={() => setShowCreate(false)}>
          <form className="modal-panel" onClick={(e) => e.stopPropagation()} onSubmit={handleCreate}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>Create a Custom Screening Room</div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              Room Name
              <input className="input" value={newName} onChange={(e) => setNewName(e.target.value)} required />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
                Room Vibe
                <select className="input" value={newEnv} onChange={(e) => setNewEnv(e.target.value)}>
                  <option value="cinema">Grand Cinema</option>
                  <option value="living_room">Cozy Living Room</option>
                  <option value="drive_in">Drive-In Theater</option>
                  <option value="coffee_shop">Coffee Shop</option>
                  <option value="pub">Midnight Lounge</option>
                  <option value="void">Pure Black (Zero Distraction)</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
                Seats
                <select className="input" value={newSeats} onChange={(e) => setNewSeats(Number(e.target.value))}>
                  <option value={2}>2 Seats (Just Us)</option>
                  <option value={4}>4 Seats (Couch)</option>
                  <option value={8}>8 Seats (Group)</option>
                  <option value={16}>16 Seats (Party)</option>
                </select>
              </label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
                Category
                <select className="input" value={newCategory} onChange={(e) => setNewCategory(e.target.value)}>
                  <option value="Movies">Movies</option>
                  <option value="Anime">Anime</option>
                  <option value="Music">Music</option>
                  <option value="Coworking">Study / Work</option>
                  <option value="Hangout">Hangout</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
                Privacy
                <select className="input" value={newVis} onChange={(e) => setNewVis(e.target.value as 'private' | 'public')}>
                  <option value="private">Private (Invite Only)</option>
                  <option value="public">Visible in Lobby</option>
                </select>
              </label>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              Optional Room PIN / Password
              <input className="input" value={newPin} onChange={(e) => setNewPin(e.target.value)} placeholder="Leave empty for open invite link" />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input type="checkbox" checked={newKnock} onChange={(e) => setNewKnock(e.target.checked)} />
              Ask my permission before letting new guests in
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
        </div>
      )}
    </div>
  );
};

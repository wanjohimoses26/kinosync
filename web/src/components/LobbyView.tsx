import React, { useEffect, useState } from 'react';
import {
  Clock,
  Film,
  Globe,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Users,
  Wifi,
  Sparkles,
  Copy,
  Check,
} from 'lucide-react';
import {
  formatTimecode,
  RoomPublicSummary,
  ServerStatus,
  WatchHistoryEntry,
} from '../types';

interface LobbyViewProps {
  status: ServerStatus | null;
  profileName: string;
  profileColor: string;
  onUpdateProfile: (name: string, color: string) => void;
  onEnterRoom: (slug: string, password?: string) => void;
  onRefreshStatus: () => void;
}

const AVATAR_SWATCHES = ['#E5A93C', '#34D399', '#60A5FA', '#F472B6', '#FB923C', '#A78BFA'];

export const LobbyView: React.FC<LobbyViewProps> = ({
  status,
  profileName,
  profileColor,
  onUpdateProfile,
  onEnterRoom,
  onRefreshStatus,
}) => {
  const [rooms, setRooms] = useState<RoomPublicSummary[]>([]);
  const [history, setHistory] = useState<WatchHistoryEntry[]>([]);
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [joinSlug, setJoinSlug] = useState('');
  const [copied, setCopied] = useState(false);
  const [partyLookupName, setPartyLookupName] = useState('');
  const [partyLookupPass, setPartyLookupPass] = useState('');
  const [partyLookupMsg, setPartyLookupMsg] = useState('');
  const [partyLookupBusy, setPartyLookupBusy] = useState(false);

  // Create room form
  const [newName, setNewName] = useState('Friday Movie Night');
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
    const id = window.setInterval(loadLobby, 6000);
    return () => clearInterval(id);
  }, []);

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

  const inviteBase = status?.tunnel_url || status?.lan_url || window.location.origin;
  const activeInvite = `${inviteBase.replace(/\/$/, '')}/r/${status?.default_slug || 'screening'}`;

  const copyInvite = () => {
    navigator.clipboard.writeText(activeInvite).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const filteredRooms = rooms.filter(
    (r) =>
      r.name.toLowerCase().includes(search.toLowerCase()) ||
      r.category.toLowerCase().includes(search.toLowerCase()) ||
      r.slug.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="lobby-shell">
      <div className="lobby-container">
        <header className="lobby-header">
          <div className="brand-lockup">
            <div className="brand-mark">
              <Film size={20} strokeWidth={1.75} />
            </div>
            <div>
              <div className="brand-title">KinoSync</div>
              <div className="brand-sub">Virtual Screening Rooms &amp; Zero-Loss Local Movie Sync</div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {status?.tunnel_url ? (
              <span className="pill pill-ok">
                <Globe size={13} /> Internet Link Ready
              </span>
            ) : (
              <span className="pill">
                <Wifi size={13} /> Local / Wi-Fi Mode
              </span>
            )}

            <button className="btn btn-sm" onClick={copyInvite} title={activeInvite}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? 'Copied Link' : 'Copy Room Link'}
            </button>

            <button className="btn btn-primary" onClick={() => onEnterRoom(status?.default_slug || 'screening')}>
              <Play size={14} fill="currentColor" /> Enter Screening Room
            </button>
          </div>
        </header>

        {/* Identity & Quick Join Row */}
        <section className="lobby-grid">
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>Your Lounge Identity</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  No account required — saved locally for instant re-entry &amp; resume
                </div>
              </div>
              <span className="pill mono" style={{ fontSize: 11 }}>
                v{status?.version || '1.0.0'}
              </span>
            </div>

            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                className="input"
                style={{ flex: 1, minWidth: 180 }}
                value={profileName}
                onChange={(e) => onUpdateProfile(e.target.value, profileColor)}
                placeholder="Your display name..."
              />
              <div style={{ display: 'flex', gap: 6 }}>
                {AVATAR_SWATCHES.map((sw) => (
                  <button
                    key={sw}
                    onClick={() => onUpdateProfile(profileName, sw)}
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: '50%',
                      background: sw,
                      border: profileColor === sw ? '2px solid #fff' : '1px solid rgba(255,255,255,0.2)',
                    }}
                    aria-label={`Color ${sw}`}
                  />
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, paddingTop: 4 }}>
              <input
                className="input"
                placeholder="Jump to a room code or slug (e.g. date-night)…"
                value={joinSlug}
                onChange={(e) => setJoinSlug(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && joinSlug.trim()) onEnterRoom(joinSlug.trim());
                }}
              />
              <button
                className="btn"
                onClick={() => joinSlug.trim() && onEnterRoom(joinSlug.trim())}
                disabled={!joinSlug.trim()}
              >
                Join
              </button>
              <button className="btn btn-primary" onClick={() => setShowCreate(true)}>
                <Plus size={14} /> New Room
              </button>
            </div>

            {/* Magic Join Partner's Party via Encrypted Party Name + Passphrase */}
            <div style={{ paddingTop: 10, borderTop: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
                Join a Partner&apos;s Party (Encrypted Party Code — No Link Needed!)
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 130 }}
                  placeholder="Party Name (e.g. cozy-cinema)"
                  value={partyLookupName}
                  onChange={(e) => setPartyLookupName(e.target.value)}
                />
                <input
                  className="input"
                  type="password"
                  style={{ flex: 1, minWidth: 130 }}
                  placeholder="Passphrase"
                  value={partyLookupPass}
                  onChange={(e) => setPartyLookupPass(e.target.value)}
                />
                <button
                  className="btn btn-sm btn-primary"
                  disabled={partyLookupBusy || !partyLookupName.trim() || !partyLookupPass.trim()}
                  onClick={async () => {
                    setPartyLookupBusy(true);
                    setPartyLookupMsg('Decrypting live tunnel link…');
                    try {
                      const res = await fetch('/api/rendezvous/resolve', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ party_name: partyLookupName, passphrase: partyLookupPass }),
                      });
                      const d = await res.json();
                      if (res.ok && d.party?.url) {
                        setPartyLookupMsg(`Found "${d.party.room_name}" — opening…`);
                        window.location.href = d.party.url;
                      } else {
                        setPartyLookupMsg(d.error || 'Party not found yet — paste link manually.');
                      }
                    } catch {
                      setPartyLookupMsg('Could not check relay — paste link manually.');
                    } finally {
                      setPartyLookupBusy(false);
                    }
                  }}
                >
                  {partyLookupBusy ? 'Finding…' : 'Find Party'}
                </button>
              </div>
              {partyLookupMsg && <div style={{ fontSize: 11.5, color: 'var(--accent)' }}>{partyLookupMsg}</div>}
            </div>
          </div>

          {/* Continue Watching Vault */}
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600, fontSize: 15 }}>
                <Clock size={15} color="var(--accent)" /> Continue Watching
              </div>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Auto-saved checkpoints</span>
            </div>

            {history.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: '14px 0' }}>
                Movies and shows you watch appear here automatically so you can pick up at the exact second if disconnected.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 190, overflowY: 'auto' }}>
                {history.slice(0, 6).map((item) => {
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
                        padding: '9px 11px',
                        borderRadius: 9,
                        background: 'var(--bg-card)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontWeight: 500,
                            fontSize: 13,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.title}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }} className="mono">
                          {formatTimecode(item.position_sec)}
                          {item.duration_sec > 0 ? ` / ${formatTimecode(item.duration_sec)} • ${pct}%` : ''}
                          {item.partners.length > 0 ? ` • with ${item.partners.join(', ')}` : ''}
                        </div>
                        {pct > 0 && (
                          <div
                            style={{
                              height: 3,
                              borderRadius: 2,
                              background: 'rgba(255,255,255,0.08)',
                              marginTop: 5,
                              overflow: 'hidden',
                            }}
                          >
                            <div style={{ width: `${pct}%`, height: '100%', background: 'var(--accent)' }} />
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button
                          className="btn btn-sm btn-primary"
                          onClick={() => onEnterRoom(item.room_slug || 'screening')}
                        >
                          Resume
                        </button>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => handleDeleteHistory(item.id)}
                          title="Remove from history"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Active & Public Rooms Lobby */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Sparkles size={15} color="var(--accent)" />
              <span style={{ fontWeight: 600, fontSize: 15 }}>Rooms &amp; Virtual Lounges</span>
              <span className="pill mono">{filteredRooms.length}</span>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                className="input"
                style={{ width: 220 }}
                placeholder="Filter rooms or tags…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <button className="btn btn-icon" onClick={() => { void loadLobby(); onRefreshStatus(); }} title="Refresh">
                <RefreshCw size={14} />
              </button>
            </div>
          </div>

          <div className="room-list">
            {filteredRooms.map((r) => (
              <div key={r.id} className="room-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{r.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }} className="mono">
                      /r/{r.slug} • {r.environment.replace('_', ' ')}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 5 }}>
                    {r.has_password && (
                      <span className="pill" title="Password protected">
                        <Lock size={11} />
                      </span>
                    )}
                    <span className="pill pill-accent">{r.category}</span>
                  </div>
                </div>

                <div style={{ fontSize: 12, color: 'var(--text-secondary)', minHeight: 18 }}>
                  {r.now_playing ? `Now: ${r.now_playing}` : `Mode: ${r.active_app.replace('_', ' ')}`}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Users size={13} /> {r.viewer_count} online • {r.seated_count}/{r.seat_count} seated
                  </span>
                  <button className="btn btn-sm btn-primary" onClick={() => onEnterRoom(r.slug)}>
                    Enter
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Create Room Modal */}
      {showCreate && (
        <div className="modal-backdrop" onClick={() => setShowCreate(false)}>
          <form className="modal-panel" onClick={(e) => e.stopPropagation()} onSubmit={handleCreate}>
            <div style={{ fontWeight: 700, fontSize: 17 }}>Create Virtual Room</div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              Room Name
              <input className="input" value={newName} onChange={(e) => setNewName(e.target.value)} required />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
                Virtual Environment
                <select className="input" value={newEnv} onChange={(e) => setNewEnv(e.target.value)}>
                  <option value="cinema">35mm Grand Cinema</option>
                  <option value="living_room">Virtual Living Room</option>
                  <option value="drive_in">Retro Drive-In Theater</option>
                  <option value="coffee_shop">Cozy Coffee Shop</option>
                  <option value="pub">Midnight Pub Lounge</option>
                  <option value="void">Pure Void (Zero Distraction)</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
                Category
                <select className="input" value={newCategory} onChange={(e) => setNewCategory(e.target.value)}>
                  <option value="Movies">Movies</option>
                  <option value="Anime">Anime</option>
                  <option value="Music">Music Lounge</option>
                  <option value="Coworking">Coworking / Study</option>
                  <option value="Hangout">Just Chatting</option>
                </select>
              </label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
                Visibility
                <select
                  className="input"
                  value={newVis}
                  onChange={(e) => setNewVis(e.target.value as 'private' | 'public')}
                >
                  <option value="private">Private (Invite Link Only)</option>
                  <option value="public">Public (Listed in Lobby)</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
                Virtual Seats
                <select
                  className="input"
                  value={newSeats}
                  onChange={(e) => setNewSeats(Number(e.target.value))}
                >
                  <option value={2}>2 Seats (Couple Loveseat)</option>
                  <option value={4}>4 Seats (Couch)</option>
                  <option value={8}>8 Seats (Theater Row)</option>
                  <option value={16}>16 Seats (Full Lounge)</option>
                </select>
              </label>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              Optional Room Password / PIN
              <input
                className="input"
                value={newPin}
                onChange={(e) => setNewPin(e.target.value)}
                placeholder="Leave blank for open invite link"
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input type="checkbox" checked={newKnock} onChange={(e) => setNewKnock(e.target.checked)} />
              Require guests to knock before entering (Waiting Room)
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

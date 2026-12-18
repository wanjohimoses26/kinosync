import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  CheckCircle2,
  Crown,
  ListMusic,
  MessageSquare,
  MicOff,
  Send,
  Shield,
  Sparkles,
  Trash2,
  UserCheck,
  UserMinus,
  Users,
  Volume2,
  AlertTriangle,
  ThumbsUp,
  BarChart2,
  Plus,
} from 'lucide-react';
import {
  BookmarkEntry,
  ChatRecord,
  formatBytes,
  formatTimecode,
  QueueItemRecord,
  RoomSnapshot,
} from '../types';
import { AmbienceKind } from '../lib/soundEngine';
import { SignalBars, UserAvatar } from './Avatars';

interface SocialSidebarProps {
  room: RoomSnapshot;
  selfId: string;
  messages: ChatRecord[];
  queue: QueueItemRecord[];
  bookmarks: BookmarkEntry[];
  currentTimeSec: number;
  soundboardVol: number;
  ambience: Record<AmbienceKind, number>;
  onSendChat: (content: string, includeTs: boolean) => void;
  onSeekTo: (sec: number) => void;
  onSendReaction: (emoji: string) => void;
  onPlaySound: (id: string) => void;
  onSoundboardVol: (v: number) => void;
  onAmbienceChange: (kind: AmbienceKind, level: number) => void;
  onModAction: (action: string, targetUserId?: string) => void;
  onAddQueue: (title: string, url: string, mediaType: string) => void;
  onPlayQueueItem: (item: QueueItemRecord) => void;
  onVoteQueue: (id: number) => void;
  onRemoveQueue: (id: number) => void;
  onAddBookmark: (note: string) => void;
  onDeleteBookmark: (id: number) => void;
  onCreatePoll: (question: string, options: string[]) => void;
  onVotePoll: (optionId: number) => void;
  onClosePoll: () => void;
  onUpdateWatchlist: (md: string) => void;
  onAddFriend: (uid: string, name: string, color: string) => void;
}

const REACTIONS = ['😂', '😮', '❤️', '🔥', '😭', '👏'];

const SOUNDBOARD_ITEMS = [
  { id: 'applause', label: '👏 Applause' },
  { id: 'rimshot', label: '🥁 Ba-Dum-Tss' },
  { id: 'cinema_horn', label: '🎺 Cinema Horn' },
  { id: 'airhorn', label: '📣 Airhorn' },
  { id: 'popcorn', label: '🍿 Popcorn Pop' },
  { id: 'gasp', label: '😲 Dramatic Gasp' },
  { id: 'chime', label: '🔔 Curtain Chime' },
  { id: 'knock', label: '🚪 Door Knock' },
];

export const SocialSidebar: React.FC<SocialSidebarProps> = ({
  room,
  selfId,
  messages,
  queue,
  bookmarks,
  currentTimeSec,
  soundboardVol,
  ambience,
  onSendChat,
  onSeekTo,
  onSendReaction,
  onPlaySound,
  onSoundboardVol,
  onAmbienceChange,
  onModAction,
  onAddQueue,
  onPlayQueueItem,
  onVoteQueue,
  onRemoveQueue,
  onAddBookmark,
  onDeleteBookmark,
  onCreatePoll,
  onVotePoll,
  onClosePoll,
  onUpdateWatchlist,
  onAddFriend,
}) => {
  const [tab, setTab] = useState<'chat' | 'people' | 'queue' | 'lounge'>('chat');
  const [chatInput, setChatInput] = useState('');
  const [tagTimestamp, setTagTimestamp] = useState(false);
  const [revealedSpoilers, setRevealedSpoilers] = useState<Set<string>>(new Set());
  const [showPollForm, setShowPollForm] = useState(false);
  const [pollQ, setPollQ] = useState('What are we watching tonight?');
  const [pollOpts, setPollOpts] = useState('Interstellar\nDune: Part Two\nSpirited Away');
  const [qTitle, setQTitle] = useState('');
  const [qUrl, setQUrl] = useState('');
  const [bmNote, setBmNote] = useState('');
  const [watchlistDraft, setWatchlistDraft] = useState(room.watchlist_md);
  const [activeSoundId, setActiveSoundId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!room.disconnected_peers || room.disconnected_peers.length === 0) return;
    const t = window.setInterval(() => setNowTick(Date.now()), 5000);
    return () => clearInterval(t);
  }, [room.disconnected_peers]);

  const avatarLookup = (uid: string) =>
    room.participants.find((p) => p.user_id === uid)?.avatar_data_url ||
    room.disconnected_peers?.find((p) => p.user_id === uid)?.avatar_data_url ||
    null;

  useEffect(() => {
    setWatchlistDraft(room.watchlist_md);
  }, [room.watchlist_md]);

  useEffect(() => {
    if (tab === 'chat') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, tab]);

  const self = room.participants.find((p) => p.user_id === selfId);
  const isMod = self?.role === 'host' || self?.role === 'mod';

  const renderMessageContent = (msgId: number, content: string) => {
    const parts = content.split(/(\|\|[^|]+\|\|)/g);
    return parts.map((part, i) => {
      if (part.startsWith('||') && part.endsWith('||') && part.length > 4) {
        const key = `${msgId}-${i}`;
        const open = revealedSpoilers.has(key);
        return (
          <span
            key={key}
            className={`chat-spoiler ${open ? 'revealed' : ''}`}
            onClick={() =>
              setRevealedSpoilers((prev) => {
                const next = new Set(prev);
                next.add(key);
                return next;
              })
            }
            title="Click to reveal spoiler"
          >
            {part.slice(2, -2)}
          </span>
        );
      }
      return <React.Fragment key={i}>{part}</React.Fragment>;
    });
  };

  return (
    <aside className="social-sidebar">
      <div className="sidebar-tabs">
        <button className={`sidebar-tab ${tab === 'chat' ? 'active' : ''}`} onClick={() => setTab('chat')}>
          <MessageSquare size={13} /> Chat
        </button>
        <button className={`sidebar-tab ${tab === 'people' ? 'active' : ''}`} onClick={() => setTab('people')}>
          <Users size={13} /> {room.participants.length}
        </button>
        <button className={`sidebar-tab ${tab === 'queue' ? 'active' : ''}`} onClick={() => setTab('queue')}>
          <ListMusic size={13} /> Queue
        </button>
        <button className={`sidebar-tab ${tab === 'lounge' ? 'active' : ''}`} onClick={() => setTab('lounge')}>
          <Sparkles size={13} /> Audio
        </button>
      </div>

      {/* CHAT TAB — Clean Discord-grade Borderless Stream */}
      {tab === 'chat' && (
        <>
          <div className="sidebar-content">
            {room.active_poll && (
              <div className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 7, marginBottom: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontWeight: 600, fontSize: 13 }}>{room.active_poll.question}</span>
                  {isMod && (
                    <button className="btn btn-sm btn-ghost" onClick={onClosePoll}>
                      Close
                    </button>
                  )}
                </div>
                {room.active_poll.options.map((o) => {
                  const total = room.active_poll!.options.reduce((a, b) => a + b.votes.length, 0);
                  const pct = total > 0 ? Math.round((o.votes.length / total) * 100) : 0;
                  const voted = o.votes.includes(selfId);
                  return (
                    <button
                      key={o.id}
                      className={`btn btn-sm ${voted ? 'btn-primary' : ''}`}
                      style={{ justifyContent: 'space-between', width: '100%' }}
                      onClick={() => onVotePoll(o.id)}
                    >
                      <span>{o.label}</span>
                      <span className="mono">{o.votes.length} ({pct}%)</span>
                    </button>
                  );
                })}
              </div>
            )}

            {messages.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 12.5, textAlign: 'center', marginTop: 32 }}>
                Room chat is quiet. Wrap plot twists in <span className="mono">||spoilers||</span>.
              </div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="chat-row">
                  <UserAvatar name={m.sender_name} color={m.sender_color} avatarUrl={avatarLookup(m.sender_id)} size={28} />
                  <div className="chat-body">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 1 }}>
                      <span style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--text-primary)' }}>
                        {m.sender_name}
                      </span>
                      {m.media_timestamp !== null && m.media_timestamp !== undefined && (
                        <button
                          className="pill mono"
                          style={{ padding: '1px 6px', fontSize: 10 }}
                          onClick={() => onSeekTo(m.media_timestamp!)}
                          title="Jump to this movie timestamp"
                        >
                          @{formatTimecode(m.media_timestamp)}
                        </button>
                      )}
                    </div>
                    <div style={{ color: '#d8dae2' }}>{renderMessageContent(m.id, m.content)}</div>
                  </div>
                </div>
              ))
            )}
            <div ref={chatEndRef} />
          </div>

          <div style={{ padding: '8px 10px 10px', borderTop: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', gap: 2 }}>
                {REACTIONS.map((em) => (
                  <button
                    key={em}
                    className="btn btn-sm btn-ghost"
                    style={{ padding: '3px 6px', fontSize: 14 }}
                    onClick={() => onSendReaction(em)}
                  >
                    {em}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 2 }}>
                <button
                  className={`btn btn-sm ${showPollForm ? 'btn-active' : 'btn-ghost'}`}
                  onClick={() => setShowPollForm((v) => !v)}
                  title="Create movie vote poll"
                >
                  <BarChart2 size={13} />
                </button>
                {isMod && (
                  <button
                    className="btn btn-sm btn-ghost"
                    onClick={() => onModAction('clear_chat')}
                    title="Clear room chat"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>

            {showPollForm && (
              <div className="card" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <input className="input" value={pollQ} onChange={(e) => setPollQ(e.target.value)} placeholder="Poll question" />
                <textarea
                  className="input"
                  rows={3}
                  value={pollOpts}
                  onChange={(e) => setPollOpts(e.target.value)}
                  placeholder="One option per line"
                />
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    onCreatePoll(
                      pollQ,
                      pollOpts.split('\n').map((s) => s.trim()).filter(Boolean)
                    );
                    setShowPollForm(false);
                  }}
                >
                  Launch Poll
                </button>
              </div>
            )}

            <form
              style={{ display: 'flex', gap: 6 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!chatInput.trim()) return;
                onSendChat(chatInput.trim(), tagTimestamp);
                setChatInput('');
              }}
            >
              <input
                className="input"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Message room…"
              />
              <button
                type="button"
                className={`btn btn-sm ${tagTimestamp ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setTagTimestamp((v) => !v)}
                title={`Attach current movie time (${formatTimecode(currentTimeSec)})`}
              >
                @
              </button>
              <button type="submit" className="btn btn-primary btn-icon" title="Send">
                <Send size={13} />
              </button>
            </form>
          </div>
        </>
      )}

      {/* PEOPLE & FILE MATCH MATRIX TAB */}
      {tab === 'people' && (
        <div className="sidebar-content">
          <div style={{ padding: '8px 10px', borderRadius: 9, background: 'rgba(255,255,255,0.03)', display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
              {room.file_match.status === 'duration_mismatch' ? (
                <AlertTriangle size={14} color="var(--danger)" />
              ) : (
                <CheckCircle2 size={14} color={room.file_match.status === 'exact_match' ? 'var(--ok)' : 'var(--text-secondary)'} />
              )}
              File Match Status
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{room.file_match.message}</div>
          </div>

          {isMod && room.pending_knocks.length > 0 && (
            <div className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 600 }}>
                Waiting to Enter ({room.pending_knocks.length})
              </div>
              {room.pending_knocks.map((k) => (
                <div key={k.user_id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13 }}>{k.display_name}</span>
                  <div style={{ display: 'flex', gap: 5 }}>
                    <button className="btn btn-sm btn-primary" onClick={() => onModAction('approve_knock', k.user_id)}>
                      Allow
                    </button>
                    <button className="btn btn-sm btn-danger" onClick={() => onModAction('deny_knock', k.user_id)}>
                      Deny
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {room.participants.map((p) => {
            const isSelf = p.user_id === selfId;
            return (
              <div
                key={p.user_id}
                style={{
                  padding: '9px 8px',
                  borderBottom: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                    <div style={{ position: 'relative' }}>
                      <UserAvatar name={p.display_name} color={p.avatar_color} avatarUrl={p.avatar_data_url} size={32} />
                      <span
                        style={{
                          position: 'absolute',
                          bottom: -1,
                          right: -1,
                          width: 9,
                          height: 9,
                          borderRadius: '50%',
                          background: '#34D399',
                          border: '2px solid var(--bg-elevated)',
                        }}
                        title="Online"
                      />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.display_name}
                        </span>
                        {isSelf && <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>(you)</span>}
                        {p.role === 'host' && <Crown size={12} color="#e5a00d" />}
                        {p.role === 'mod' && <Shield size={12} color="var(--ok)" />}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>{p.seat_index !== null ? `Seat ${p.seat_index + 1}` : 'Spectator'}</span>
                        {p.status_text && <span>• {p.status_text}</span>}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, shrink: 0 } as React.CSSProperties}>
                    <SignalBars rttMs={p.rtt_ms} online showLabel />
                    {!isSelf && (
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={() => onAddFriend(p.user_id, p.display_name, p.avatar_color)}
                        title="Save as Watch Partner"
                      >
                        <UserCheck size={13} />
                      </button>
                    )}
                  </div>
                </div>

                {p.local_file ? (
                  <div style={{ fontSize: 11, color: 'var(--ok)', paddingLeft: 35 }} className="mono">
                    {p.local_file.file_name} ({formatBytes(p.local_file.size_bytes)})
                  </div>
                ) : (
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', paddingLeft: 35 }}>No local file loaded</div>
                )}

                {isMod && !isSelf && p.role !== 'host' && (
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', paddingLeft: 35 }}>
                    <button className="btn btn-sm" onClick={() => onModAction('force_mute', p.user_id)}>
                      <MicOff size={11} /> Mute
                    </button>
                    <button className="btn btn-sm" onClick={() => onModAction('unseat', p.user_id)}>
                      Unseat
                    </button>
                    {p.role === 'member' ? (
                      <button className="btn btn-sm" onClick={() => onModAction('promote_mod', p.user_id)}>
                        Mod
                      </button>
                    ) : (
                      <button className="btn btn-sm" onClick={() => onModAction('demote_member', p.user_id)}>
                        Unmod
                      </button>
                    )}
                    <button className="btn btn-sm btn-danger" onClick={() => onModAction('kick', p.user_id)}>
                      <UserMinus size={11} /> Kick
                    </button>
                    <button className="btn btn-sm btn-danger" onClick={() => onModAction('ban', p.user_id)}>
                      Ban
                    </button>
                  </div>
                )}
              </div>
            );
          })}

          {room.disconnected_peers && room.disconnected_peers.length > 0 && (
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: '#ff8085',
                  padding: '0 4px',
                }}
              >
                Disconnected ({room.disconnected_peers.length})
              </div>
              {room.disconnected_peers.map((dp) => {
                const agoSec = Math.max(1, Math.floor((nowTick - dp.disconnected_at_ms) / 1000));
                const agoLabel =
                  agoSec < 60 ? `${agoSec}s ago` : `${Math.floor(agoSec / 60)}m ago`;
                return (
                  <div
                    key={dp.user_id}
                    style={{
                      padding: '8px',
                      borderRadius: 9,
                      background: 'rgba(248, 113, 113, 0.06)',
                      border: '1px solid rgba(248, 113, 113, 0.18)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      opacity: 0.85,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                      <div style={{ position: 'relative', filter: 'grayscale(0.5)' }}>
                        <UserAvatar name={dp.display_name} color={dp.avatar_color} avatarUrl={dp.avatar_data_url} size={30} />
                        <span
                          style={{
                            position: 'absolute',
                            bottom: -1,
                            right: -1,
                            width: 9,
                            height: 9,
                            borderRadius: '50%',
                            background: '#F87171',
                            border: '2px solid var(--bg-elevated)',
                          }}
                          title="Disconnected"
                        />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                          {dp.display_name}
                        </div>
                        <div style={{ fontSize: 11, color: '#ff8085' }}>
                          Disconnected {agoLabel}
                        </div>
                      </div>
                    </div>
                    <SignalBars online={false} showLabel />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* QUEUE, BOOKMARKS & WATCHLIST TAB */}
      {tab === 'queue' && (
        <div className="sidebar-content" style={{ gap: 10 }}>
          <div style={{ fontWeight: 600, fontSize: 12.5 }}>Up-Next Queue</div>
          <form
            style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!qUrl.trim()) return;
              onAddQueue(qTitle.trim() || qUrl.trim(), qUrl.trim(), 'web');
              setQTitle('');
              setQUrl('');
            }}
          >
            <input
              className="input"
              placeholder="YouTube, Twitch, Vimeo, MP4, or HLS URL…"
              value={qUrl}
              onChange={(e) => setQUrl(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="input"
                placeholder="Optional title"
                value={qTitle}
                onChange={(e) => setQTitle(e.target.value)}
              />
              <button type="submit" className="btn btn-primary btn-sm">
                <Plus size={13} /> Add
              </button>
            </div>
          </form>

          {queue.map((item) => (
            <div
              key={item.id}
              style={{
                padding: '8px 9px',
                borderRadius: 8,
                background: 'rgba(255,255,255,0.03)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {item.title}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>by {item.added_by}</div>
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <button className="btn btn-sm btn-ghost" onClick={() => onVoteQueue(item.id)}>
                  <ThumbsUp size={11} /> {item.votes}
                </button>
                <button className="btn btn-sm btn-primary" onClick={() => onPlayQueueItem(item)}>
                  Play
                </button>
                <button className="btn btn-sm btn-ghost" onClick={() => onRemoveQueue(item.id)}>
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}

          <div style={{ fontWeight: 600, fontSize: 12.5, marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Bookmark size={13} /> Scene Bookmarks
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="input"
              placeholder={`Save @ ${formatTimecode(currentTimeSec)}…`}
              value={bmNote}
              onChange={(e) => setBmNote(e.target.value)}
            />
            <button
              className="btn btn-sm btn-primary"
              onClick={() => {
                onAddBookmark(bmNote.trim() || `Moment at ${formatTimecode(currentTimeSec)}`);
                setBmNote('');
              }}
            >
              Save
            </button>
          </div>
          {bookmarks.map((b) => (
            <div
              key={b.id}
              style={{
                padding: '6px 8px',
                borderRadius: 7,
                background: 'rgba(255,255,255,0.03)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: 12,
              }}
            >
              <button
                className="btn btn-sm btn-ghost"
                style={{ padding: 0, textAlign: 'left', color: 'var(--text-primary)' }}
                onClick={() => onSeekTo(b.position_sec)}
              >
                <span className="mono" style={{ color: 'var(--text-secondary)', marginRight: 6 }}>
                  {formatTimecode(b.position_sec)}
                </span>
                {b.note}
              </button>
              <button className="btn btn-sm btn-ghost" onClick={() => onDeleteBookmark(b.id)}>
                <Trash2 size={12} />
              </button>
            </div>
          ))}

          <div style={{ fontWeight: 600, fontSize: 12.5, marginTop: 6 }}>Shared Watchlist</div>
          <textarea
            className="input"
            rows={5}
            value={watchlistDraft}
            onChange={(e) => setWatchlistDraft(e.target.value)}
            onBlur={() => onUpdateWatchlist(watchlistDraft)}
            placeholder="- Movies to watch next..."
          />
        </div>
      )}

      {/* SOUNDBOARD & AMBIENCE TAB */}
      {tab === 'lounge' && (
        <div className="sidebar-content" style={{ gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 600, fontSize: 12.5 }}>Soundboard</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Volume2 size={13} color="var(--text-secondary)" />
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={soundboardVol}
                onChange={(e) => onSoundboardVol(parseFloat(e.target.value))}
                style={{ width: 70, accentColor: '#f4f4f6' }}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {SOUNDBOARD_ITEMS.map((s) => {
              const active = activeSoundId === s.id;
              return (
                <button
                  key={s.id}
                  className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
                  onClick={() => {
                    setActiveSoundId(s.id);
                    onPlaySound(s.id);
                    window.setTimeout(() => {
                      setActiveSoundId((cur) => (cur === s.id ? null : cur));
                    }, 550);
                  }}
                >
                  {s.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
            <span style={{ fontWeight: 600, fontSize: 12.5 }}>Ambient Soundscapes</span>
            {Object.values(ambience).some((v) => v > 0) && (
              <button
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  (['rain', 'fireplace', 'projector', 'cafe'] as AmbienceKind[]).forEach((k) =>
                    onAmbienceChange(k, 0)
                  );
                }}
              >
                Mute All
              </button>
            )}
          </div>
          {(
            [
              ['rain', 'Window Rain'],
              ['fireplace', 'Warm Fireplace'],
              ['projector', '35mm Projector'],
              ['cafe', 'Coffee Shop'],
            ] as [AmbienceKind, string][]
          ).map(([kind, label]) => (
            <div key={kind} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-secondary)' }}>
                <span>{label}</span>
                <span className="mono">{Math.round((ambience[kind] || 0) * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={ambience[kind] || 0}
                onChange={(e) => onAmbienceChange(kind, parseFloat(e.target.value))}
                style={{ accentColor: '#f4f4f6' }}
              />
            </div>
          ))}
        </div>
      )}
    </aside>
  );
};

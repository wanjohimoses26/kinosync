import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Crown,
  ListMusic,
  MessageSquare,
  MicOff,
  Plus,
  Send,
  Shield,
  ThumbsUp,
  Trash2,
  UserMinus,
  Users,
} from 'lucide-react';
import {
  ChatRecord,
  formatBytes,
  formatTimecode,
  QueueItemRecord,
  RoomSnapshot,
} from '../types';
import { SignalBars, UserAvatar } from './Avatars';

interface SocialSidebarProps {
  room: RoomSnapshot;
  selfId: string;
  selfLocalAvatarUrl?: string;
  messages: ChatRecord[];
  typingNames: string[];
  queue: QueueItemRecord[];
  currentTimeSec: number;
  onSendChat: (content: string, includeTs: boolean) => void;
  onTypingChange: (isTyping: boolean) => void;
  onSeekTo: (sec: number) => void;
  onSendReaction: (emoji: string) => void;
  onModAction: (action: string, targetUserId?: string) => void;
  onAddQueue: (title: string, url: string) => void;
  onPlayQueueItem: (item: QueueItemRecord) => void;
  onVoteQueue: (id: number) => void;
  onRemoveQueue: (id: number) => void;
}

const REACTIONS = ['😂', '😮', '❤️', '🔥', '😭', '👏'];

/**
 * Clean 3-Tab Cinema Sidebar:
 * - Chat (spoilers, clickable @timestamp, seat-anchored quick reactions)
 * - Queue (YouTube Up-Next with voting & auto-advance)
 * - People (live sync/source status, signal bars, disconnected peers, knocks & moderation)
 */
export const SocialSidebar: React.FC<SocialSidebarProps> = ({
  room,
  selfId,
  selfLocalAvatarUrl,
  messages,
  typingNames,
  queue,
  currentTimeSec,
  onSendChat,
  onTypingChange,
  onSeekTo,
  onSendReaction,
  onModAction,
  onAddQueue,
  onPlayQueueItem,
  onVoteQueue,
  onRemoveQueue,
}) => {
  const [tab, setTab] = useState<'chat' | 'queue' | 'people'>('chat');
  const [chatInput, setChatInput] = useState('');
  const [tagTimestamp, setTagTimestamp] = useState(false);
  const [revealedSpoilers, setRevealedSpoilers] = useState<Set<string>>(new Set());
  const [qTitle, setQTitle] = useState('');
  const [qUrl, setQUrl] = useState('');
  const [nowTick, setNowTick] = useState(() => Date.now());
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const typingStopTimerRef = useRef<number | null>(null);
  const lastTypingSentAtRef = useRef<number>(0);

  const notifyTyping = (nextText: string) => {
    if (typingStopTimerRef.current) {
      window.clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }
    const trimmed = nextText.trim();
    if (!trimmed) {
      lastTypingSentAtRef.current = 0;
      onTypingChange(false);
      return;
    }
    const now = Date.now();
    if (now - lastTypingSentAtRef.current >= 2200) {
      lastTypingSentAtRef.current = now;
      onTypingChange(true);
    }
    typingStopTimerRef.current = window.setTimeout(() => {
      lastTypingSentAtRef.current = 0;
      onTypingChange(false);
    }, 3400);
  };

  useEffect(() => {
    return () => {
      if (typingStopTimerRef.current) window.clearTimeout(typingStopTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (room.disconnected_peers.length === 0) return;
    const t = window.setInterval(() => setNowTick(Date.now()), 5000);
    return () => clearInterval(t);
  }, [room.disconnected_peers.length]);

  useEffect(() => {
    if (tab === 'chat') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, tab]);

  const self = room.participants.find((p) => p.user_id === selfId);
  const isMod = self?.role === 'host' || self?.role === 'mod';

  const avatarRevFor = (uid: string) =>
    room.participants.find((p) => p.user_id === uid)?.avatar_rev ||
    room.disconnected_peers.find((p) => p.user_id === uid)?.avatar_rev ||
    null;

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
    <aside className="social-sidebar" aria-label="Room sidebar">
      <div className="sidebar-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'chat'}
          className={`sidebar-tab ${tab === 'chat' ? 'active' : ''}`}
          onClick={() => setTab('chat')}
        >
          <MessageSquare size={13} /> Chat
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'queue'}
          className={`sidebar-tab ${tab === 'queue' ? 'active' : ''}`}
          onClick={() => setTab('queue')}
        >
          <ListMusic size={13} /> Queue{queue.length > 0 ? ` (${queue.length})` : ''}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'people'}
          className={`sidebar-tab ${tab === 'people' ? 'active' : ''}`}
          onClick={() => setTab('people')}
        >
          <Users size={13} /> People ({room.participants.length})
        </button>
      </div>

      {/* CHAT TAB */}
      {tab === 'chat' && (
        <>
          <div className="sidebar-content">
            {messages.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 12.5, textAlign: 'center', marginTop: 32 }}>
                Say hello to the room. Wrap spoilers in <span className="mono">||like this||</span>.
              </div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="chat-row">
                  <UserAvatar
                    name={m.sender_name}
                    color={m.sender_color}
                    userId={m.sender_id}
                    avatarRev={avatarRevFor(m.sender_id)}
                    avatarUrl={m.sender_id === selfId ? selfLocalAvatarUrl : null}
                    size={28}
                  />
                  <div className="chat-body">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 1 }}>
                      <span style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--text-primary)' }}>
                        {m.sender_name}
                      </span>
                      {m.media_timestamp !== null && m.media_timestamp !== undefined && (
                        <button
                          type="button"
                          className="pill mono"
                          style={{ padding: '1px 6px', fontSize: 10 }}
                          onClick={() => onSeekTo(m.media_timestamp!)}
                          title="Jump to this timestamp"
                        >
                          @{formatTimecode(m.media_timestamp)}
                        </button>
                      )}
                    </div>
                    <div style={{ color: '#e2ddd4' }}>{renderMessageContent(m.id, m.content)}</div>
                  </div>
                </div>
              ))
            )}
            <div ref={chatEndRef} />
          </div>

          {typingNames.length > 0 && (
            <div className="typing-indicator" aria-live="polite">
              <span className="typing-dots" aria-hidden="true">
                <span className="typing-dot" />
                <span className="typing-dot" />
                <span className="typing-dot" />
              </span>
              <span>
                {typingNames.length === 1
                  ? `${typingNames[0]} is typing…`
                  : typingNames.length === 2
                    ? `${typingNames[0]} and ${typingNames[1]} are typing…`
                    : `${typingNames[0]} and ${typingNames.length - 1} others are typing…`}
              </span>
            </div>
          )}

          <div
            style={{
              padding: '8px 10px 10px',
              borderTop: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', gap: 2 }}>
                {REACTIONS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ padding: '3px 6px', fontSize: 14 }}
                    onClick={() => onSendReaction(em)}
                    title={`React ${em} from your seat`}
                  >
                    {em}
                  </button>
                ))}
              </div>
              {isMod && messages.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => onModAction('clear_chat')}
                  title="Clear room chat"
                  aria-label="Clear room chat"
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>

            <form
              style={{ display: 'flex', gap: 6 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!chatInput.trim()) return;
                if (typingStopTimerRef.current) {
                  window.clearTimeout(typingStopTimerRef.current);
                  typingStopTimerRef.current = null;
                }
                lastTypingSentAtRef.current = 0;
                onTypingChange(false);
                onSendChat(chatInput.trim(), tagTimestamp);
                setChatInput('');
              }}
            >
              <input
                className="input"
                value={chatInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setChatInput(val);
                  notifyTyping(val);
                }}
                onBlur={() => {
                  if (typingStopTimerRef.current) {
                    window.clearTimeout(typingStopTimerRef.current);
                    typingStopTimerRef.current = null;
                  }
                  if (lastTypingSentAtRef.current > 0) {
                    lastTypingSentAtRef.current = 0;
                    onTypingChange(false);
                  }
                }}
                placeholder="Message room…"
              />
              <button
                type="button"
                className={`btn btn-sm ${tagTimestamp ? 'btn-active' : 'btn-ghost'}`}
                onClick={() => setTagTimestamp((v) => !v)}
                title={`Tag current timestamp (${formatTimecode(currentTimeSec)})`}
              >
                @
              </button>
              <button type="submit" className="btn btn-primary btn-icon" aria-label="Send message">
                <Send size={13} />
              </button>
            </form>
          </div>
        </>
      )}

      {/* UP-NEXT QUEUE TAB */}
      {tab === 'queue' && (
        <div className="sidebar-content" style={{ gap: 10 }}>
          <form
            style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!qUrl.trim()) return;
              onAddQueue(qTitle.trim() || qUrl.trim(), qUrl.trim());
              setQTitle('');
              setQUrl('');
            }}
          >
            <input
              className="input"
              placeholder="Paste YouTube link for Up Next…"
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

          {queue.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)', textAlign: 'center', marginTop: 24 }}>
              Queue is empty. Videos added here play automatically one after another.
            </div>
          ) : (
            queue.map((item) => (
              <div
                key={item.id}
                style={{
                  padding: '9px 10px',
                  borderRadius: 9,
                  background: 'rgba(255,248,238,0.035)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 550, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.title}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Added by {item.added_by}</div>
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => onVoteQueue(item.id)} title="Vote up">
                    <ThumbsUp size={11} /> {item.votes}
                  </button>
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => onPlayQueueItem(item)}>
                    Play
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => onRemoveQueue(item.id)} aria-label="Remove from queue">
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* PEOPLE & SYNC STATUS TAB */}
      {tab === 'people' && (
        <div className="sidebar-content">
          <div
            style={{
              padding: '9px 11px',
              borderRadius: 9,
              background: 'rgba(255,248,238,0.035)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
              {room.file_match.status === 'duration_mismatch' ? (
                <AlertTriangle size={14} color="var(--danger)" />
              ) : (
                <CheckCircle2
                  size={14}
                  color={
                    room.file_match.status === 'exact_match' || room.file_match.status === 'compatible_duration'
                      ? 'var(--ok)'
                      : 'var(--text-secondary)'
                  }
                />
              )}
              Movie Match Status
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{room.file_match.message}</div>
          </div>

          {isMod && room.pending_knocks.length > 0 && (
            <div className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 650 }}>Waiting to Enter ({room.pending_knocks.length})</div>
              {room.pending_knocks.map((k) => (
                <div key={k.user_id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13 }}>{k.display_name}</span>
                  <div style={{ display: 'flex', gap: 5 }}>
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => onModAction('approve_knock', k.user_id)}>
                      Allow
                    </button>
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => onModAction('deny_knock', k.user_id)}>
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
                  padding: '9px 6px',
                  borderBottom: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                    <UserAvatar
                      name={p.display_name}
                      color={p.avatar_color}
                      userId={p.user_id}
                      avatarRev={p.avatar_rev}
                      avatarUrl={isSelf ? selfLocalAvatarUrl : null}
                      size={32}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.display_name}
                        </span>
                        {isSelf && <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>(you)</span>}
                        {p.role === 'host' && <Crown size={12} color="var(--accent)" />}
                        {p.role === 'mod' && <Shield size={12} color="var(--ok)" />}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {p.seat_index !== null ? `Seat ${p.seat_index + 1}` : 'Stepped away'}
                        {p.is_buffering ? ' • Buffering…' : ''}
                        {p.status_text ? ` • ${p.status_text}` : ''}
                      </div>
                    </div>
                  </div>
                  <SignalBars rttMs={p.rtt_ms} online showLabel />
                </div>

                {p.local_file ? (
                  <div style={{ fontSize: 11, color: 'var(--ok)', paddingLeft: 41 }} className="mono">
                    {p.local_file.source_kind === 'direct_url'
                      ? `Direct Link: ${p.local_file.file_name}`
                      : p.local_file.source_kind === 'host_stream'
                        ? `Host Stream: ${p.local_file.file_name}`
                        : `${p.local_file.file_name}${p.local_file.size_bytes > 0 ? ` (${formatBytes(p.local_file.size_bytes)})` : ''}`}
                  </div>
                ) : (
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', paddingLeft: 41 }}>No movie loaded yet</div>
                )}

                {isMod && !isSelf && p.role !== 'host' && (
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', paddingLeft: 41 }}>
                    <button type="button" className="btn btn-sm" onClick={() => onModAction('force_mute', p.user_id)}>
                      <MicOff size={11} /> Mute
                    </button>
                    {p.role === 'member' ? (
                      <button type="button" className="btn btn-sm" onClick={() => onModAction('promote_mod', p.user_id)}>
                        Make Mod
                      </button>
                    ) : (
                      <button type="button" className="btn btn-sm" onClick={() => onModAction('demote_member', p.user_id)}>
                        Remove Mod
                      </button>
                    )}
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => onModAction('kick', p.user_id)}>
                      <UserMinus size={11} /> Kick
                    </button>
                  </div>
                )}
              </div>
            );
          })}

          {room.disconnected_peers.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 11, fontWeight: 650, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#f7ce55' }}>
                Disconnected ({room.disconnected_peers.length})
              </div>
              {room.disconnected_peers.map((dp) => {
                const agoSec = Math.max(1, Math.floor((nowTick - dp.disconnected_at_ms) / 1000));
                const agoLabel = agoSec < 60 ? `${agoSec}s ago` : `${Math.floor(agoSec / 60)}m ago`;
                return (
                  <div
                    key={dp.user_id}
                    style={{
                      padding: 8,
                      borderRadius: 9,
                      background: 'rgba(234, 179, 8, 0.08)',
                      border: '1px solid rgba(234, 179, 8, 0.25)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                      <UserAvatar
                        name={dp.display_name}
                        color={dp.avatar_color}
                        userId={dp.user_id}
                        avatarRev={dp.avatar_rev}
                        size={28}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600 }}>{dp.display_name}</div>
                        <div style={{ fontSize: 11, color: '#f7ce55' }}>Disconnected {agoLabel}</div>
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
    </aside>
  );
};

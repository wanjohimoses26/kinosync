import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileText,
  Globe,
  Highlighter,
  Pause,
  Pen,
  Play,
  RefreshCw,
  RotateCcw,
  Shield,
  Trash2,
  Tv,
  Upload,
} from 'lucide-react';
import { formatBytes, formatTimecode, IptvChannel, RoomDropFile, RoomSnapshot, WhiteboardStroke } from '../types';
import { parseM3uPlaylist } from '../lib/subtitles';

/* ---------------- 1. SHARED VIRTUAL BROWSER (CHROMIUM CDP) ---------------- */
export const VirtualBrowserStage: React.FC<{
  room: RoomSnapshot;
  isMod: boolean;
  frameB64: string;
  frameUrl: string;
  privacyShieldActive: boolean;
  onStart: (url: string) => void;
  onStop: () => void;
  onInput: (input: Record<string, unknown>, privacyShield?: boolean) => void;
}> = ({ room, isMod, frameB64, frameUrl, privacyShieldActive, onStart, onStop, onInput }) => {
  const [urlInput, setUrlInput] = useState(frameUrl || room.media.vbrowser_url || 'https://www.youtube.com');
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    if (frameUrl && frameUrl !== 'Protected login screen') {
      setUrlInput(frameUrl);
    }
  }, [frameUrl]);

  const toCoords = (e: React.MouseEvent<HTMLImageElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 1280;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 720;
    return { x, y };
  };

  const canInteract = room.media.vbrowser_control === 'shared' || isMod;

  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#0b0c10' }}>
      <div
        style={{
          padding: '8px 12px',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-elevated)',
        }}
      >
        <button className="btn btn-icon btn-sm" onClick={() => onInput({ action: 'back' })} disabled={!canInteract}>
          <ArrowLeft size={14} />
        </button>
        <button className="btn btn-icon btn-sm" onClick={() => onInput({ action: 'forward' })} disabled={!canInteract}>
          <ArrowRight size={14} />
        </button>
        <button className="btn btn-icon btn-sm" onClick={() => onInput({ action: 'reload' })} disabled={!canInteract}>
          <RefreshCw size={14} />
        </button>
        <form
          style={{ flex: 1, display: 'flex', gap: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!frameB64) onStart(urlInput);
            else onInput({ action: 'navigate', url: urlInput });
          }}
        >
          <input
            className="input"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Enter website (Netflix, Disney+, Crunchyroll, Reddit, YouTube…)"
          />
          <button type="submit" className="btn btn-primary btn-sm">
            {frameB64 ? 'Go' : 'Launch Browser'}
          </button>
        </form>
        {isMod && (
          <button
            className={`btn btn-sm ${privacyShieldActive ? 'btn-active' : ''}`}
            onClick={() =>
              onInput({ action: 'set_privacy_shield', enabled: !privacyShieldActive }, !privacyShieldActive)
            }
            title="Hides the browser screen from guests while you type passwords"
          >
            {privacyShieldActive ? <EyeOff size={13} /> : <Eye size={13} />}
            {privacyShieldActive ? 'Shield On' : 'Privacy Shield'}
          </button>
        )}
        {frameB64 && isMod && (
          <button className="btn btn-sm btn-danger" onClick={onStop}>
            Stop
          </button>
        )}
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'grid',
          placeItems: 'center',
          position: 'relative',
          overflow: 'hidden',
        }}
        tabIndex={0}
        onKeyDown={(e) => {
          if (!canInteract || !frameB64) return;
          e.preventDefault();
          onInput({
            action: 'key',
            event_type: 'keyDown',
            key: e.key,
            text: e.key.length === 1 ? e.key : '',
            code: e.code,
          });
        }}
      >
        {!frameB64 ? (
          privacyShieldActive ? (
            <div className="dropzone">
              <Shield size={32} color="var(--accent)" />
              <div style={{ fontWeight: 600, fontSize: 16 }}>Privacy Login Shield Active</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                The host is signing into a streaming service privately. The shared view will reappear in a moment.
              </div>
            </div>
          ) : (
            <div className="dropzone">
              <Globe size={32} color="var(--accent)" />
              <div style={{ fontWeight: 600, fontSize: 16 }}>Shared Virtual Browser (Zero Idle RAM)</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                Launch an isolated Chromium browser on the host PC to co-browse Netflix, Crunchyroll, Prime Video, or any site together. Closes automatically when you switch apps.
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                {['https://www.youtube.com', 'https://www.netflix.com', 'https://www.twitch.tv', 'https://duckduckgo.com'].map(
                  (preset) => (
                    <button
                      key={preset}
                      className="btn btn-sm"
                      onClick={() => {
                        setUrlInput(preset);
                        onStart(preset);
                      }}
                    >
                      {preset.replace('https://www.', '').replace('https://', '')}
                    </button>
                  )
                )}
              </div>
            </div>
          )
        ) : (
          <img
            ref={imgRef}
            src={`data:image/jpeg;base64,${frameB64}`}
            alt="Shared Virtual Browser"
            draggable={false}
            style={{
              maxWidth: '100%',
              maxHeight: '100%',
              objectFit: 'contain',
              cursor: canInteract ? 'pointer' : 'default',
              userSelect: 'none',
            }}
            onMouseDown={(e) => {
              if (!canInteract) return;
              const { x, y } = toCoords(e);
              onInput({
                action: 'mouse',
                event_type: 'mousePressed',
                x,
                y,
                button: e.button === 2 ? 'right' : 'left',
                click_count: 1,
                delta_x: 0,
                delta_y: 0,
              });
            }}
            onMouseUp={(e) => {
              if (!canInteract) return;
              const { x, y } = toCoords(e);
              onInput({
                action: 'mouse',
                event_type: 'mouseReleased',
                x,
                y,
                button: e.button === 2 ? 'right' : 'left',
                click_count: 1,
                delta_x: 0,
                delta_y: 0,
              });
            }}
            onWheel={(e) => {
              if (!canInteract) return;
              const { x, y } = toCoords(e);
              onInput({
                action: 'mouse',
                event_type: 'mouseWheel',
                x,
                y,
                button: 'none',
                click_count: 0,
                delta_x: e.deltaX,
                delta_y: e.deltaY,
              });
            }}
          />
        )}
      </div>
    </div>
  );
};

/* ---------------- 2. COLLABORATIVE WHITEBOARD & PAUSE TELESTRATOR ---------------- */
export const WhiteboardCanvas: React.FC<{
  strokes: WhiteboardStroke[];
  overlay: boolean;
  author: string;
  onCommitStroke: (s: WhiteboardStroke) => void;
  onClear: (overlayOnly: boolean) => void;
}> = ({ strokes, overlay, author, onCommitStroke, onClear }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tool, setTool] = useState<'pen' | 'highlighter' | 'eraser'>('pen');
  const [color, setColor] = useState('#E5A93C');
  const drawingRef = useRef<[number, number][] | null>(null);

  const visibleStrokes = strokes.filter((s) => s.overlay === overlay);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);

    for (const s of visibleStrokes) {
      if (s.points.length < 2) continue;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = s.width;
      if (s.tool === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.strokeStyle = 'rgba(0,0,0,1)';
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = s.color;
        ctx.globalAlpha = s.tool === 'highlighter' ? 0.35 : 1;
      }
      ctx.beginPath();
      ctx.moveTo(s.points[0][0] * c.width, s.points[0][1] * c.height);
      for (let i = 1; i < s.points.length; i++) {
        ctx.lineTo(s.points[i][0] * c.width, s.points[i][1] * c.height);
      }
      ctx.stroke();
      ctx.restore();
    }
  }, [visibleStrokes]);

  const normPt = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [(e.clientX - r.left) / Math.max(1, r.width), (e.clientY - r.top) / Math.max(1, r.height)];
  };

  return (
    <div
      style={{
        position: overlay ? 'absolute' : 'relative',
        inset: overlay ? 0 : undefined,
        width: '100%',
        height: '100%',
        background: overlay ? 'transparent' : '#101216',
        zIndex: overlay ? 16 : 1,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 12,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 20,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '6px 10px',
          borderRadius: 10,
          background: 'rgba(15, 16, 20, 0.92)',
          border: '1px solid var(--border-strong)',
        }}
      >
        <button className={`btn btn-sm ${tool === 'pen' ? 'btn-active' : ''}`} onClick={() => setTool('pen')}>
          <Pen size={13} />
        </button>
        <button
          className={`btn btn-sm ${tool === 'highlighter' ? 'btn-active' : ''}`}
          onClick={() => setTool('highlighter')}
        >
          <Highlighter size={13} />
        </button>
        <button className={`btn btn-sm ${tool === 'eraser' ? 'btn-active' : ''}`} onClick={() => setTool('eraser')}>
          <Eraser size={13} />
        </button>
        {['#E5A93C', '#34D399', '#F87171', '#60A5FA', '#FFFFFF'].map((sw) => (
          <button
            key={sw}
            onClick={() => setColor(sw)}
            style={{
              width: 18,
              height: 18,
              borderRadius: '50%',
              background: sw,
              border: color === sw ? '2px solid #fff' : '1px solid rgba(255,255,255,0.2)',
            }}
          />
        ))}
        <button className="btn btn-sm btn-danger" onClick={() => onClear(overlay)}>
          <Trash2 size={13} /> Clear
        </button>
        {!overlay && (
          <button
            className="btn btn-sm"
            onClick={() => {
              const url = canvasRef.current?.toDataURL('image/png');
              if (!url) return;
              const a = document.createElement('a');
              a.href = url;
              a.download = 'kinosync-whiteboard.png';
              a.click();
            }}
          >
            <Download size={13} /> PNG
          </button>
        )}
      </div>

      <canvas
        ref={canvasRef}
        width={1280}
        height={720}
        style={{ width: '100%', height: '100%', touchAction: 'none', cursor: 'crosshair' }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drawingRef.current = [normPt(e)];
        }}
        onPointerMove={(e) => {
          if (!drawingRef.current) return;
          const pt = normPt(e);
          drawingRef.current.push(pt);
          const c = canvasRef.current;
          const ctx = c?.getContext('2d');
          if (c && ctx && drawingRef.current.length >= 2) {
            const prev = drawingRef.current[drawingRef.current.length - 2];
            ctx.save();
            ctx.lineCap = 'round';
            ctx.lineWidth = tool === 'highlighter' ? 14 : tool === 'eraser' ? 20 : 3.5;
            ctx.strokeStyle = color;
            ctx.globalAlpha = tool === 'highlighter' ? 0.35 : 1;
            if (tool === 'eraser') ctx.globalCompositeOperation = 'destination-out';
            ctx.beginPath();
            ctx.moveTo(prev[0] * c.width, prev[1] * c.height);
            ctx.lineTo(pt[0] * c.width, pt[1] * c.height);
            ctx.stroke();
            ctx.restore();
          }
        }}
        onPointerUp={() => {
          if (!drawingRef.current || drawingRef.current.length < 2) {
            drawingRef.current = null;
            return;
          }
          onCommitStroke({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            author,
            color,
            width: tool === 'highlighter' ? 14 : tool === 'eraser' ? 20 : 3.5,
            tool,
            points: drawingRef.current,
            overlay,
          });
          drawingRef.current = null;
        }}
      />
    </div>
  );
};

/* ---------------- 3. IPTV / HLS LIVE TUNER ---------------- */
export const IptvControlsOverlay: React.FC<{
  channels: IptvChannel[];
  activeUrl: string;
  onSetChannels: (ch: IptvChannel[]) => void;
  onTune: (name: string, url: string) => void;
}> = ({ channels, activeUrl, onSetChannels, onTune }) => {
  const [urlInput, setUrlInput] = useState(activeUrl || '');
  const [showList, setShowList] = useState(channels.length === 0);

  return (
    <div
      style={{
        position: 'absolute',
        top: 12,
        left: 12,
        zIndex: 18,
        maxWidth: 360,
        background: 'rgba(15, 16, 20, 0.92)',
        border: '1px solid var(--border-strong)',
        borderRadius: 12,
        padding: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: 600, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Tv size={14} color="var(--accent)" /> IPTV / HLS Live Tuner
        </span>
        <button className="btn btn-sm btn-ghost" onClick={() => setShowList((v) => !v)}>
          {showList ? 'Hide' : `Channels (${channels.length})`}
        </button>
      </div>

      {showList && (
        <>
          <form
            style={{ display: 'flex', gap: 6 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (urlInput.trim()) onTune('Live Stream', urlInput.trim());
            }}
          >
            <input
              className="input"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Paste .m3u8 stream URL…"
            />
            <button type="submit" className="btn btn-sm btn-primary">
              Tune
            </button>
          </form>

          <label className="btn btn-sm" style={{ width: 'fit-content' }}>
            <Upload size={12} /> Import .m3u Playlist
            <input
              type="file"
              accept=".m3u,.m3u8,.txt"
              style={{ display: 'none' }}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const parsed = parseM3uPlaylist(await f.text());
                if (parsed.length > 0) {
                  onSetChannels(parsed);
                  onTune(parsed[0].name, parsed[0].url);
                }
              }}
            />
          </label>

          {channels.length > 0 && (
            <div style={{ maxHeight: 200, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {channels.map((ch, idx) => (
                <button
                  key={`${ch.url}-${idx}`}
                  className={`btn btn-sm ${activeUrl === ch.url ? 'btn-active' : ''}`}
                  style={{ justifyContent: 'space-between' }}
                  onClick={() => onTune(ch.name, ch.url)}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{ch.name}</span>
                  <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{ch.group}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};

/* ---------------- 4. FILE DROP & SYNCED PHOTO/PDF PRESENTER ---------------- */
export const FileDropPresenter: React.FC<{
  slug: string;
  userName: string;
  files: RoomDropFile[];
  activeFileId: string | null | undefined;
  activePage: number;
  onUploaded: (f: RoomDropFile) => void;
  onSelectPresent: (fileId: string, page: number) => void;
}> = ({ slug, userName, files, activeFileId, activePage, onUploaded, onSelectPresent }) => {
  const [uploading, setUploading] = useState(false);
  const current = files.find((f) => f.id === activeFileId) || files[0] || null;

  const uploadFile = async (file: File) => {
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('uploaded_by', userName);
      fd.append('file', file);
      const res = await fetch(`/api/rooms/${slug}/upload`, { method: 'POST', body: fd });
      if (res.ok) {
        const d = await res.json();
        if (d.file) {
          onUploaded(d.file);
          onSelectPresent(d.file.id, 1);
        }
      }
    } finally {
      setUploading(false);
    }
  };

  return (
    <div style={{ width: '100%', height: '100%', display: 'grid', gridTemplateColumns: '260px 1fr', background: '#0c0d11' }}>
      <div
        style={{
          borderRight: '1px solid var(--border-subtle)',
          padding: 14,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          overflowY: 'auto',
        }}
      >
        <div style={{ fontWeight: 600, fontSize: 14 }}>Room File &amp; Link Drop</div>
        <label className="btn btn-primary btn-sm">
          <Upload size={13} /> {uploading ? 'Uploading…' : 'Drop Photo / PDF / File'}
          <input
            type="file"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void uploadFile(f);
            }}
          />
        </label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {files.map((f) => (
            <div
              key={f.id}
              style={{
                padding: 9,
                borderRadius: 9,
                background: current?.id === f.id ? 'var(--accent-soft)' : 'var(--bg-card)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {f.file_name}
              </div>
              <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                {formatBytes(f.size_bytes)} • by {f.uploaded_by}
              </div>
              <div style={{ display: 'flex', gap: 5 }}>
                <button className="btn btn-sm" onClick={() => onSelectPresent(f.id, 1)}>
                  Present
                </button>
                <a className="btn btn-sm btn-ghost" href={`/api/drops/${f.id}`} download={f.file_name}>
                  <Download size={12} />
                </a>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 20, position: 'relative' }}>
        {!current ? (
          <div className="dropzone">
            <FileText size={30} color="var(--accent)" />
            <div style={{ fontWeight: 600 }}>Synced Photo Lightbox &amp; PDF Presenter</div>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              Upload photos, slides, or PDFs on the left to view and flip pages together in sync.
            </div>
          </div>
        ) : current.mime_type.startsWith('image/') ? (
          <img
            src={`/api/drops/${current.id}`}
            alt={current.file_name}
            style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 8 }}
          />
        ) : current.mime_type === 'application/pdf' ? (
          <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 8, alignItems: 'center' }}>
              <button className="btn btn-sm" onClick={() => onSelectPresent(current.id, Math.max(1, activePage - 1))}>
                Prev Page
              </button>
              <span className="mono">Page {activePage}</span>
              <button className="btn btn-sm" onClick={() => onSelectPresent(current.id, activePage + 1)}>
                Next Page
              </button>
            </div>
            <iframe
              title={current.file_name}
              src={`/api/drops/${current.id}#page=${activePage}`}
              style={{ flex: 1, width: '100%', border: '1px solid var(--border-subtle)', borderRadius: 8 }}
            />
          </div>
        ) : (
          <div className="dropzone">
            <FileText size={30} color="var(--accent)" />
            <div style={{ fontWeight: 600 }}>{current.file_name}</div>
            <a className="btn btn-primary" href={`/api/drops/${current.id}`} download={current.file_name}>
              <Download size={14} /> Download File ({formatBytes(current.size_bytes)})
            </a>
          </div>
        )}
      </div>
    </div>
  );
};

/* ---------------- 5. COWORKING POMODORO & SHARED FOCUS ---------------- */
export const CoworkingStage: React.FC<{
  room: RoomSnapshot;
  onPomodoro: (action: 'start' | 'pause' | 'reset', minutes: number, phase: 'focus' | 'break') => void;
  onUpdateWatchlist: (md: string) => void;
}> = ({ room, onPomodoro, onUpdateWatchlist }) => {
  const [now, setNow] = useState(Date.now());
  const [notes, setNotes] = useState(room.watchlist_md);

  useEffect(() => {
    setNotes(room.watchlist_md);
  }, [room.watchlist_md]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);

  const remaining = room.pomodoro.running
    ? Math.max(0, Math.floor((room.pomodoro.ends_at_ms - now) / 1000))
    : room.pomodoro.remaining_sec;

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        padding: 28,
        display: 'grid',
        gridTemplateColumns: '1fr 1.2fr',
        gap: 20,
        alignItems: 'center',
        maxWidth: 960,
        margin: '0 auto',
      }}
    >
      <div className="card" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16, padding: 28 }}>
        <span className="pill pill-accent" style={{ textTransform: 'uppercase', letterSpacing: '0.08em' }}>
          {room.pomodoro.phase === 'focus' ? 'Synced Focus Session' : 'Synced Break'}
        </span>
        <div className="mono" style={{ fontSize: 56, fontWeight: 700, letterSpacing: '-0.02em' }}>
          {formatTimecode(remaining)}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {room.pomodoro.running ? (
            <button className="btn btn-primary" onClick={() => onPomodoro('pause', 25, room.pomodoro.phase)}>
              <Pause size={14} /> Pause
            </button>
          ) : (
            <button className="btn btn-primary" onClick={() => onPomodoro('start', 25, 'focus')}>
              <Play size={14} /> 25m Focus
            </button>
          )}
          <button className="btn" onClick={() => onPomodoro('start', 5, 'break')}>
            5m Break
          </button>
          <button className="btn btn-ghost" onClick={() => onPomodoro('reset', 25, 'focus')}>
            <RotateCcw size={14} />
          </button>
        </div>
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10, height: 340 }}>
        <div style={{ fontWeight: 600 }}>Shared Coworking Notes &amp; Watchlist</div>
        <textarea
          className="input"
          style={{ flex: 1, resize: 'none' }}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => onUpdateWatchlist(notes)}
          placeholder="Shared tasks, study links, or movies to watch after work…"
        />
      </div>
    </div>
  );
};

import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Film,
  Gauge,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { formatBytes, RoomSnapshot } from '../types';

interface MovieTransferModalProps {
  room: RoomSnapshot;
  displayName: string;
  streamQuality: 'native' | 'high' | 'smooth';
  bufferedAheadSec: number;
  onChangeStreamQuality: (q: 'native' | 'high' | 'smooth') => void;
  onClose: () => void;
}

export const MovieTransferModal: React.FC<MovieTransferModalProps> = ({
  room,
  displayName,
  streamQuality,
  bufferedAheadSec,
  onChangeStreamQuality,
  onClose,
}) => {
  const [sending, setSending] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [speedMbps, setSpeedMbps] = useState(0);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const abortRef = useRef(false);

  const hostToken = room.media.host_media_token;
  const hostInfo = room.media.host_media_info;

  // Adaptive chunked resumable upload (512 KB -> 8 MB) with automatic mid-transfer retry/resume!
  const handleSendMovieToHost = async (file: File) => {
    abortRef.current = false;
    setSending(true);
    setErrorMsg('');
    setStatusMsg(`Initializing resumable transfer for ${file.name} (${formatBytes(file.size)})…`);

    try {
      const initRes = await fetch(`/api/rooms/${encodeURIComponent(room.slug)}/transfer/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_name: file.name,
          total_bytes: file.size,
          sender_name: displayName,
        }),
      });
      const initData = await initRes.json();
      if (!initRes.ok || !initData.transfer) {
        throw new Error(initData.error || 'Could not initialize movie transfer');
      }

      const transferId: string = initData.transfer.transfer_id;
      let offset: number = initData.transfer.received_bytes || 0;
      let chunkSize = 1024 * 1024; // Start at 1 MB, adapt up to 8 MB on fast links
      const startedAt = performance.now();
      const startOffset = offset;

      if (offset > 0) {
        setStatusMsg(`Resuming previous transfer from ${formatBytes(offset)}…`);
      }

      while (offset < file.size) {
        if (abortRef.current) {
          setStatusMsg('Paused — re-select the same file anytime to resume from this exact byte.');
          setSending(false);
          return;
        }

        const end = Math.min(file.size, offset + chunkSize);
        const slice = file.slice(offset, end);
        const t0 = performance.now();

        let uploaded = false;
        for (let attempt = 0; attempt < 5; attempt++) {
          try {
            const resp = await fetch(
              `/api/rooms/${encodeURIComponent(room.slug)}/transfer/${transferId}/chunk?offset=${offset}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: slice,
              }
            );
            if (resp.ok) {
              uploaded = true;
              break;
            }
          } catch {
            // Query server for exact received offset on transient drop
            try {
              const stRes = await fetch(
                `/api/rooms/${encodeURIComponent(room.slug)}/transfer/${transferId}/status`
              );
              if (stRes.ok) {
                const st = await stRes.json();
                if (st.transfer?.received_bytes) {
                  offset = st.transfer.received_bytes;
                }
              }
            } catch {
              // wait and retry
            }
          }
          await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        }

        if (!uploaded) {
          throw new Error('Connection dropped repeatedly — re-select the same file to resume cleanly.');
        }

        const dtSec = Math.max(0.05, (performance.now() - t0) / 1000);
        const chunkBytes = end - offset;
        offset = end;

        // Dynamically adapt chunk size for maximum throughput without timeouts
        if (dtSec < 0.45 && chunkSize < 8 * 1024 * 1024) {
          chunkSize = Math.min(8 * 1024 * 1024, chunkSize * 2);
        } else if (dtSec > 2.5 && chunkSize > 512 * 1024) {
          chunkSize = Math.max(512 * 1024, Math.floor(chunkSize / 2));
        }

        const totalElapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
        const bytesPerSec = (offset - startOffset) / totalElapsed;
        setSpeedMbps((bytesPerSec * 8) / (1024 * 1024));
        const pct = Math.min(100, Math.round((offset / file.size) * 100));
        setProgressPct(pct);
        const etaSec = bytesPerSec > 0 ? Math.ceil((file.size - offset) / bytesPerSec) : 0;
        const etaMin = Math.floor(etaSec / 60);
        const etaRem = etaSec % 60;
        setStatusMsg(
          `Sending ${formatBytes(offset)} / ${formatBytes(file.size)} (${pct}%) • ETA ${etaMin}m ${etaRem}s`
        );
      }

      const compRes = await fetch(
        `/api/rooms/${encodeURIComponent(room.slug)}/transfer/${transferId}/complete`,
        { method: 'POST' }
      );
      if (!compRes.ok) {
        const d = await compRes.json().catch(() => ({}));
        throw new Error(d.error || 'Could not finalize transfer');
      }
      setStatusMsg('Movie transfer complete! Both computers now have full local copies for zero-buffer Twin-Play.');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Transfer error');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 16 }}>
            <Zap size={17} color="var(--accent)" /> Zero-Buffer Streaming &amp; Movie File Exchange
          </div>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {/* 1. Host -> Partner Download Copy */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontWeight: 600, fontSize: 14, display: 'flex', alignItems: 'center', gap: 7 }}>
              <Download size={15} color="var(--ok)" /> Download Host&apos;s Movie Copy (Best Quality, 0 Buffering)
            </div>
            {hostInfo && <span className="pill mono">{formatBytes(hostInfo.size_bytes)}</span>}
          </div>
          {hostToken && hostInfo ? (
            <>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                Save <strong>{hostInfo.file_name}</strong> straight to your device (supports HTTP Range resume), then load it in <strong>Twin-Play</strong> for 100% local native 4K playback with zero stalls!
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <a
                  className="btn btn-primary btn-sm"
                  href={`/media/${hostToken}/download`}
                  download={hostInfo.file_name}
                >
                  <Download size={13} /> Download Full Movie Copy
                </a>
                <span className="pill mono" style={{ fontSize: 11 }}>
                  Buffered Ahead: {Math.round(bufferedAheadSec)}s
                </span>
              </div>
            </>
          ) : (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
              When the host selects a movie from their KinoSync Desktop Control Center, a 1-click resumable download link appears here automatically.
            </div>
          )}
        </div>

        {/* 2. Live Stream Quality Profile (When streaming directly without downloading first) */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontWeight: 600, fontSize: 14, display: 'flex', alignItems: 'center', gap: 7 }}>
            <Gauge size={15} color="var(--accent)" /> Live Host-Stream Quality Profile
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Streaming live right now without waiting for a download? Choose an adaptive bitrate that matches your home upload speed so playback never stalls:
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            {(
              [
                ['native', 'Original Copy', 'Lossless direct stream (fastest LAN / fiber)'],
                ['high', 'High 1080p', '8 Mbps crisp H.264 + AAC (zero buffer on home Wi-Fi)'],
                ['smooth', 'Smooth 720p', '3.5 Mbps ultra-reliable on slow / mobile internet'],
              ] as const
            ).map(([id, title, desc]) => (
              <button
                key={id}
                onClick={() => onChangeStreamQuality(id)}
                style={{
                  textAlign: 'left',
                  padding: 10,
                  borderRadius: 9,
                  border: streamQuality === id ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                  background: streamQuality === id ? 'var(--accent-soft)' : 'var(--bg-card)',
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 12.5 }}>{title}</div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{desc}</div>
              </button>
            ))}
          </div>
        </div>

        {/* 3. Partner -> Host Resumable Multi-GB Movie Send */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontWeight: 600, fontSize: 14, display: 'flex', alignItems: 'center', gap: 7 }}>
            <Film size={15} color="var(--accent)" /> Send a Movie File Before Watching (Up to 30 GB, Auto-Resume)
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Have the movie on <strong>your</strong> computer? Send it directly to the host with adaptive chunking &amp; automatic disconnect resume. Once complete, it auto-loads into the room!
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <label className="btn btn-sm btn-primary" style={{ opacity: sending ? 0.5 : 1 }}>
              <Upload size={13} /> {sending ? 'Transferring…' : 'Choose Movie to Send'}
              <input
                type="file"
                accept="video/*,.mkv,.mp4,.webm,.mov,.m4v,.avi"
                disabled={sending}
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleSendMovieToHost(f);
                }}
              />
            </label>
            {sending && (
              <button className="btn btn-sm btn-danger" onClick={() => (abortRef.current = true)}>
                Pause Transfer
              </button>
            )}
            {speedMbps > 0 && (
              <span className="pill mono">{speedMbps.toFixed(1)} Mbps</span>
            )}
          </div>

          {(progressPct > 0 || statusMsg) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ height: 6, borderRadius: 4, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                <div style={{ width: `${progressPct}%`, height: '100%', background: 'var(--accent)', transition: 'width 0.2s' }} />
              </div>
              <div style={{ fontSize: 12, color: 'var(--ok)', display: 'flex', alignItems: 'center', gap: 6 }}>
                {progressPct === 100 && <CheckCircle2 size={13} />} {statusMsg}
              </div>
            </div>
          )}

          {errorMsg && <div style={{ fontSize: 12, color: 'var(--danger)' }}>{errorMsg}</div>}
        </div>
      </div>
    </div>
  );
};

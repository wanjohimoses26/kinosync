import React, { useRef, useState } from 'react';
import { CheckCircle2, Download, Film, Gauge, Upload } from 'lucide-react';
import { formatBytes, RoomSnapshot, StreamQualityProfile } from '../types';
import { computePartialFileHash } from '../lib/fileFingerprint';
import { ModalDialog } from './ModalDialog';

interface MovieTransferModalProps {
  open: boolean;
  room: RoomSnapshot;
  displayName: string;
  streamQuality: StreamQualityProfile;
  onChangeStreamQuality: (q: StreamQualityProfile) => void;
  onDownloadHostCopy: () => void;
  onClose: () => void;
}

/**
 * Movie Source, Quality & Resumable File Exchange Modal:
 * - Fixes retry slice corruption bug: recomputes `end` and `file.slice(offset, end)` INSIDE every retry attempt!
 * - Adapts chunks from 64 KB (slow internet) up to 4 MB (fast LAN), staying cleanly under Axum's 18 MB route cap.
 * - Verifies partial SHA-256 hash on `/complete`.
 * - Plain human language throughout (zero codec/protocol jargon).
 */
export const MovieTransferModal: React.FC<MovieTransferModalProps> = ({
  open,
  room,
  displayName,
  streamQuality,
  onChangeStreamQuality,
  onDownloadHostCopy,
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

  const handleSendMovieToHost = async (file: File) => {
    abortRef.current = false;
    setSending(true);
    setErrorMsg('');
    setStatusMsg(`Preparing resumable send for ${file.name} (${formatBytes(file.size)})…`);

    try {
      const expectedHash = await computePartialFileHash(file);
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
        throw new Error(initData.error || 'Could not start movie transfer.');
      }

      const transferId: string = initData.transfer.transfer_id;
      let offset: number = initData.transfer.received_bytes || 0;
      let chunkSize = 256 * 1024; // Start gentle at 256 KB, adapt 64 KB .. 4 MB
      const startedAt = performance.now();
      const startOffset = offset;

      if (offset > 0) {
        setStatusMsg(`Resuming previous send from ${formatBytes(offset)}…`);
      }

      while (offset < file.size) {
        if (abortRef.current) {
          setStatusMsg('Paused — select the same file anytime to resume from this exact spot.');
          setSending(false);
          return;
        }

        let uploaded = false;
        let sentEnd = offset;
        let dtSec = 1;

        for (let attempt = 0; attempt < 5; attempt++) {
          // ALWAYS compute end & slice fresh on every attempt (fixes silent corruption on retry!)
          const end = Math.min(file.size, offset + chunkSize);
          const slice = file.slice(offset, end);
          const t0 = performance.now();
          const ctrl = new AbortController();
          const chunkTimeout = window.setTimeout(() => ctrl.abort(), 35_000);

          try {
            const resp = await fetch(
              `/api/rooms/${encodeURIComponent(room.slug)}/transfer/${transferId}/chunk?offset=${offset}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: slice,
                signal: ctrl.signal,
              }
            );
            window.clearTimeout(chunkTimeout);
            if (resp.ok) {
              dtSec = Math.max(0.05, (performance.now() - t0) / 1000);
              sentEnd = end;
              uploaded = true;
              break;
            }
          } catch {
            window.clearTimeout(chunkTimeout);
          }

          // Re-sync exact server byte offset before next attempt
          try {
            const stCtrl = new AbortController();
            const stTimer = window.setTimeout(() => stCtrl.abort(), 5000);
            const stRes = await fetch(
              `/api/rooms/${encodeURIComponent(room.slug)}/transfer/${transferId}/status`,
              { signal: stCtrl.signal }
            );
            window.clearTimeout(stTimer);
            if (stRes.ok) {
              const st = await stRes.json();
              if (typeof st.transfer?.received_bytes === 'number') {
                offset = st.transfer.received_bytes;
              }
            }
          } catch {
            // wait and retry
          }

          // Step down chunk size on slow/dropping links (down to 64 KB)
          chunkSize = Math.max(64 * 1024, Math.floor(chunkSize / 2));
          await new Promise((r) => setTimeout(r, 1100 * (attempt + 1)));
        }

        if (!uploaded) {
          throw new Error('Connection dropped repeatedly — pick the same file again to resume.');
        }

        offset = sentEnd;
        if (dtSec < 0.5 && chunkSize < 4 * 1024 * 1024) {
          chunkSize = Math.min(4 * 1024 * 1024, chunkSize * 2);
        } else if (dtSec > 3.0 && chunkSize > 64 * 1024) {
          chunkSize = Math.max(64 * 1024, Math.floor(chunkSize / 2));
        }

        const totalElapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
        const bytesPerSec = (offset - startOffset) / totalElapsed;
        setSpeedMbps((bytesPerSec * 8) / (1024 * 1024));
        const pct = Math.min(100, Math.round((offset / file.size) * 100));
        setProgressPct(pct);
        const etaSec = bytesPerSec > 0 ? Math.ceil((file.size - offset) / bytesPerSec) : 0;
        setStatusMsg(
          `Sending ${formatBytes(offset)} / ${formatBytes(file.size)} (${pct}%) • ~${Math.floor(etaSec / 60)}m ${etaSec % 60}s left`
        );
      }

      const compRes = await fetch(
        `/api/rooms/${encodeURIComponent(room.slug)}/transfer/${transferId}/complete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expected_hash: expectedHash }),
        }
      );
      if (!compRes.ok) {
        const d = await compRes.json().catch(() => ({}));
        throw new Error(d.error || 'Could not verify finished movie file.');
      }
      setStatusMsg('Movie sent and verified! Both devices can now play locally with zero buffering.');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Transfer error');
    } finally {
      setSending(false);
    }
  };

  return (
    <ModalDialog open={open} title="Movie Delivery & Stream Quality" maxWidth={600} onClose={onClose}>
      {/* 1. Host Copy Download */}
      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ fontWeight: 650, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 7 }}>
            <Download size={15} color="var(--ok)" /> Download Host&apos;s Movie Copy
          </div>
          {hostInfo && <span className="pill mono">{formatBytes(hostInfo.size_bytes)}</span>}
        </div>
        {hostToken && hostInfo ? (
          <>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Download <strong>{hostInfo.file_name}</strong> straight to your device so both sides play locally using nearly 0 KB/s internet.
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  onDownloadHostCopy();
                  onClose();
                }}
              >
                <Download size={13} /> Download &amp; Auto-Switch to Local
              </button>
              <a className="btn btn-sm" href={`/media/${hostToken}/download`} download={hostInfo.file_name}>
                Save File Directly
              </a>
            </div>
          </>
        ) : (
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
            When the host loads a movie from their <strong>KinoSync Movies</strong> folder, a 1-click download option appears here automatically.
          </div>
        )}
      </div>

      {/* 2. Adaptive Live Stream Quality (Includes Ultra-Slow 480p Saver!) */}
      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontWeight: 650, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 7 }}>
          <Gauge size={15} color="var(--accent)" /> Live Stream Quality (Your Device Only)
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          Streaming from the host without waiting for a download? Pick the quality that matches your internet speed:
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(122px, 1fr))', gap: 8 }}>
          {(
            [
              ['saver', 'Ultra-Slow (480p)', 'Best for weak or mobile internet'],
              ['smooth', 'Smooth (720p)', 'Balanced everyday streaming'],
              ['high', 'Sharp (1080p)', 'Crisp HD on fast Wi-Fi'],
              ['native', 'Original Quality', 'Direct copy for fast networks'],
            ] as const
          ).map(([id, title, desc]) => (
            <button
              key={id}
              type="button"
              onClick={() => onChangeStreamQuality(id)}
              style={{
                textAlign: 'left',
                padding: 10,
                borderRadius: 9,
                border: streamQuality === id ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                background: streamQuality === id ? 'var(--accent-soft)' : 'var(--bg-card)',
              }}
            >
              <div style={{ fontWeight: 650, fontSize: 12 }}>{title}</div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{desc}</div>
            </button>
          ))}
        </div>
      </div>

      {/* 3. Send Your Movie File to Host */}
      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontWeight: 650, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 7 }}>
          <Film size={15} color="var(--accent)" /> Send Your Movie Copy to the Host
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          Have the movie on your computer? Send a copy to the host with automatic resume if your connection drops.
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <label className="btn btn-sm btn-primary" style={{ opacity: sending ? 0.5 : 1 }}>
            <Upload size={13} /> {sending ? 'Sending…' : 'Choose Movie to Send'}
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
            <button type="button" className="btn btn-sm btn-danger" onClick={() => (abortRef.current = true)}>
              Pause
            </button>
          )}
          {speedMbps > 0 && <span className="pill mono">{speedMbps.toFixed(1)} Mbps</span>}
        </div>

        {(progressPct > 0 || statusMsg) && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ height: 6, borderRadius: 4, background: 'rgba(255,248,238,0.08)', overflow: 'hidden' }}>
              <div style={{ width: `${progressPct}%`, height: '100%', background: 'var(--accent)', transition: 'width 0.2s' }} />
            </div>
            <div style={{ fontSize: 12, color: 'var(--ok)', display: 'flex', alignItems: 'center', gap: 6 }}>
              {progressPct === 100 && <CheckCircle2 size={13} />} {statusMsg}
            </div>
          </div>
        )}

        {errorMsg && <div style={{ fontSize: 12, color: '#ff9494' }}>{errorMsg}</div>}
      </div>
    </ModalDialog>
  );
};

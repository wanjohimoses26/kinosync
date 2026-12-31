import React, { useState } from 'react';
import {
  Download,
  Film,
  FolderOpen,
  Link2,
  Play,
  Radio,
  Wifi,
} from 'lucide-react';
import { formatBytes, RoomSnapshot } from '../types';

interface LibraryMovie {
  file_name: string;
  path: string;
  size_bytes: number;
}

interface MovieEmptyStageProps {
  room: RoomSnapshot;
  isLocalHost: boolean;
  dragOver: boolean;
  libraryMovies: LibraryMovie[];
  libraryFolder: string;
  onSelectLocalFile: (file: File) => void;
  onLoadLibraryMovie: (movie: LibraryMovie) => void;
  onOpenMoviesFolder: () => void;
  onLoadDirectLink: (url: string, autoDownload: boolean) => void;
  onStreamFromHost: () => void;
  onDownloadHostCopy: () => void;
  onOpenDeliveryModal: () => void;
}

/**
 * Serene Movie Sync Stage (Twin-Play + Hybrid Mode):
 * - Hero CTA: Open Local Movie (`0 KB/s video data — works on ultra-slow internet`)
 * - Sleek inline secondary input: Paste Direct Video Link (stream in sync OR download & auto-swap to local!)
 * - Contextual Host Copy controls when Host has a registered movie (per-viewer — never kicks local peers off disk!)
 */
export const MovieEmptyStage: React.FC<MovieEmptyStageProps> = ({
  room,
  isLocalHost,
  dragOver,
  libraryMovies,
  libraryFolder,
  onSelectLocalFile,
  onLoadLibraryMovie,
  onOpenMoviesFolder,
  onLoadDirectLink,
  onStreamFromHost,
  onDownloadHostCopy,
  onOpenDeliveryModal,
}) => {
  const [linkInput, setLinkInput] = useState('');
  const roomMovie = room.media.title;
  const hostToken = room.media.host_media_token;
  const hostInfo = room.media.host_media_info;

  const folderMatch = roomMovie
    ? libraryMovies.find((f) => f.file_name.toLowerCase() === roomMovie.toLowerCase())
    : null;

  const handleLinkSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = linkInput.trim();
    if (!clean) return;
    onLoadDirectLink(clean, false);
  };

  return (
    <div className={`theater-empty-stage ${dragOver ? 'drag-over' : ''}`}>
      <span className="pill pill-accent" style={{ fontSize: 11 }}>
        <Wifi size={11} /> 0 KB/s video data — works on ultra-slow internet
      </span>

      <div>
        <h2 className="theater-headline">
          {roomMovie ? `Load "${roomMovie}"` : 'Drop a movie to start watching'}
        </h2>
        <p className="theater-sub" style={{ marginTop: 6 }}>
          {roomMovie && !folderMatch
            ? 'Open your own local copy for instant 4K quality, stream a cloud or direct video link while friends play offline, or stream/download the host’s copy — everyone stays locked to the same timeline.'
            : 'Each viewer plays from their own local file or cloud/direct link while Play, Pause & Seek stay tightly synchronized.'}
        </p>
      </div>

      {/* Primary Hero CTA */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
        {folderMatch && isLocalHost ? (
          <button
            type="button"
            className="btn btn-primary"
            style={{ padding: '10px 18px', fontSize: 13.5 }}
            onClick={() => onLoadLibraryMovie(folderMatch)}
          >
            <Play size={15} fill="currentColor" /> Open Matched File
          </button>
        ) : (
          <label className="btn btn-primary" style={{ padding: '10px 18px', fontSize: 13.5 }}>
            <FolderOpen size={15} /> Open Local Movie
            <input
              type="file"
              accept="video/*,.mkv,.mp4,.webm,.mov,.m4v,.avi"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onSelectLocalFile(f);
              }}
            />
          </label>
        )}

        {hostToken && (
          <>
            <button type="button" className="btn" style={{ padding: '10px 14px' }} onClick={onStreamFromHost}>
              <Radio size={14} color="var(--accent)" /> Stream Host&apos;s Copy
            </button>
            <button type="button" className="btn" style={{ padding: '10px 14px' }} onClick={onDownloadHostCopy}>
              <Download size={14} color="var(--ok)" /> Download{hostInfo ? ` (${formatBytes(hostInfo.size_bytes)})` : ''}
            </button>
          </>
        )}
      </div>

      {/* Sleek Inline Hybrid Direct Video Link Input */}
      <form
        onSubmit={handleLinkSubmit}
        style={{
          width: '100%',
          maxWidth: 480,
          display: 'flex',
          gap: 6,
          paddingTop: 10,
          borderTop: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ position: 'relative', flex: 1 }}>
          <Link2
            size={14}
            color="var(--text-muted)"
            style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
          />
          <input
            className="input"
            style={{ paddingLeft: 30 }}
            value={linkInput}
            onChange={(e) => setLinkInput(e.target.value)}
            placeholder="Paste cloud or direct video link (Dropbox, Drive, .mp4, .mkv, .m3u8)…"
          />
        </div>
        <button type="submit" className="btn btn-sm" disabled={!linkInput.trim()}>
          Stream Link
        </button>
        {linkInput.trim() && (
          <button
            type="button"
            className="btn btn-sm btn-active"
            onClick={() => onLoadDirectLink(linkInput.trim(), true)}
            title="Stream in sync right now while saving a local copy automatically"
          >
            <Download size={13} /> Save Copy
          </button>
        )}
      </form>

      {/* Host ~/KinoSync Movies Folder Quick Pick */}
      {isLocalHost && (
        <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {libraryMovies.length > 0 ? (
            <>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                From {libraryFolder} (unlocks 1-click Partner Download &amp; Streaming):
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'center' }}>
                {libraryMovies.slice(0, 5).map((m) => (
                  <button
                    key={m.path}
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLoadLibraryMovie(m)}
                  >
                    <Film size={12} color="var(--accent)" /> {m.file_name} ({formatBytes(m.size_bytes)})
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              Tip: Place movies in{' '}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ padding: '1px 6px', minBlockSize: 22, textDecoration: 'underline' }}
                onClick={onOpenMoviesFolder}
              >
                {libraryFolder}
              </button>{' '}
              so watchmates without the file can download or stream your copy in 1 click.
            </div>
          )}
        </div>
      )}

      {!isLocalHost && !hostToken && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenDeliveryModal}>
          Need to send your movie file to the host? Open File Exchange
        </button>
      )}

      {room.file_match.ready_count > 0 && (
        <div style={{ fontSize: 12, color: '#6ce3a9' }} className="mono">
          {room.file_match.message}
        </div>
      )}
    </div>
  );
};

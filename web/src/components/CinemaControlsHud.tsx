import React, { useState } from 'react';
import {
  Hand,
  Maximize,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Subtitles,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatTimecode } from '../types';

interface CinemaControlsHudProps {
  visible: boolean;
  playing: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  subtitlesActive: boolean;
  houseLights: boolean;
  canControl: boolean;
  extraRight?: React.ReactNode;
  onTogglePlay: () => void;
  onCommitSeek: (sec: number) => void;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  onOpenSubtitles: () => void;
  onToggleLights: () => void;
  onToggleFullscreen: () => void;
  onRequestPause: () => void;
}

/**
 * Isolated Memoized Playback HUD:
 * - Implements Commit-on-Release scrubbing (`scrubDraftSec`) so dragging the timeline NEVER
 *   floods FFmpeg spawns on offset-based YouTube DASH or adaptive host streams!
 * - Keeps high-frequency scrub state completely isolated from `RoomView`.
 */
export const CinemaControlsHud: React.FC<CinemaControlsHudProps> = React.memo(
  ({
    visible,
    playing,
    currentTime,
    duration,
    volume,
    muted,
    subtitlesActive,
    houseLights,
    canControl,
    extraRight,
    onTogglePlay,
    onCommitSeek,
    onVolumeChange,
    onToggleMute,
    onOpenSubtitles,
    onToggleLights,
    onToggleFullscreen,
    onRequestPause,
  }) => {
    const [scrubDraftSec, setScrubDraftSec] = useState<number | null>(null);
    const displayTime = scrubDraftSec !== null ? scrubDraftSec : currentTime;

    const commitDraft = () => {
      if (scrubDraftSec !== null) {
        const target = scrubDraftSec;
        setScrubDraftSec(null);
        onCommitSeek(target);
      }
    };

    return (
      <div className={`cinema-controls ${visible || !playing ? '' : 'hidden'}`}>
        <input
          type="range"
          className="scrub-bar"
          aria-label="Seek timeline"
          min={0}
          max={duration > 0 ? duration : 100}
          step={0.5}
          value={Math.min(duration > 0 ? duration : 100, Math.max(0, displayTime))}
          onPointerDown={() => setScrubDraftSec(currentTime)}
          onChange={(e) => setScrubDraftSec(parseFloat(e.target.value))}
          onPointerUp={commitDraft}
          onTouchEnd={commitDraft}
          onKeyUp={commitDraft}
          onBlur={commitDraft}
        />

        <div className="controls-row">
          <div className="controls-group">
            <button
              type="button"
              className="btn btn-icon btn-primary"
              onClick={onTogglePlay}
              title={playing ? 'Pause (Space)' : 'Play (Space)'}
              aria-label={playing ? 'Pause' : 'Play'}
            >
              {playing ? <Pause size={15} /> : <Play size={15} fill="currentColor" />}
            </button>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              onClick={() => onCommitSeek(Math.max(0, currentTime - 10))}
              title="Back 10s (J)"
              aria-label="Back 10 seconds"
            >
              <SkipBack size={15} />
            </button>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              onClick={() => onCommitSeek(currentTime + 10)}
              title="Forward 10s (L)"
              aria-label="Forward 10 seconds"
            >
              <SkipForward size={15} />
            </button>
            <span className="mono" style={{ fontSize: 12, marginInline: 4, color: 'var(--text-primary)' }}>
              {formatTimecode(displayTime)}
              {duration > 0 ? ` / ${formatTimecode(duration)}` : ''}
            </span>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              onClick={onToggleMute}
              title="Mute (M)"
              aria-label={muted ? 'Unmute' : 'Mute'}
            >
              {muted || volume === 0 ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>
            <input
              type="range"
              aria-label="Volume"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
              style={{ width: 68, accentColor: 'var(--accent)' }}
              className="hide-mobile"
            />
          </div>

          <div className="controls-group">
            {!canControl && (
              <button type="button" className="btn btn-sm" onClick={onRequestPause}>
                <Hand size={12} /> Ask to Pause
              </button>
            )}
            {extraRight}
            <button
              type="button"
              className={`btn btn-sm ${subtitlesActive ? 'btn-active' : 'btn-ghost'}`}
              onClick={onOpenSubtitles}
              title="Shared Subtitles (G / H offset)"
              aria-label="Subtitles"
            >
              <Subtitles size={14} /> <span className="hide-mobile">CC</span>
            </button>
            <button
              type="button"
              className={`btn btn-icon ${houseLights ? 'btn-active' : 'btn-ghost'}`}
              onClick={onToggleLights}
              title={houseLights ? 'Dim lights while playing: On' : 'Dim lights while playing: Off'}
              aria-label="Toggle cinema lights"
            >
              <Sun size={14} />
            </button>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              onClick={onToggleFullscreen}
              title="Fullscreen (F)"
              aria-label="Toggle fullscreen"
            >
              <Maximize size={15} />
            </button>
          </div>
        </div>
      </div>
    );
  }
);

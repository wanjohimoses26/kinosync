/**
 * Universal Subtitle Parser & Converter (.srt / .vtt / .ass -> WebVTT)
 * - Supports overlapping simultaneous cues (joined with newline)
 * - Handles ASS \N, \n, \h escapes & 1- or 2-digit hours
 * - Builds shifted native <track> Blob URLs for iOS Safari native fullscreen
 */

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

export function convertToWebVtt(raw: string): string {
  const cleaned = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  if (cleaned.trimStart().startsWith('WEBVTT')) {
    return cleaned;
  }

  // ASS / SSA Dialogue lines
  if (cleaned.includes('[Events]') && cleaned.includes('Dialogue:')) {
    const lines = cleaned.split('\n');
    const out: string[] = ['WEBVTT', ''];
    for (const line of lines) {
      if (!line.startsWith('Dialogue:')) continue;
      const parts = line.slice(9).split(',');
      if (parts.length < 10) continue;
      const start = assTimeToVtt(parts[1].trim());
      const end = assTimeToVtt(parts[2].trim());
      const text = parts
        .slice(9)
        .join(',')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/g, '\n')
        .replace(/\\n/g, '\n')
        .replace(/\\h/g, ' ')
        .trim();
      if (text) {
        out.push(`${start} --> ${end}`, text, '');
      }
    }
    return out.join('\n');
  }

  // Standard SRT -> WebVTT
  const vttBody = cleaned.replace(
    /(\d{1,2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2 --> $3.$4'
  );
  return `WEBVTT\n\n${vttBody}`;
}

function assTimeToVtt(t: string): string {
  const m = t.match(/(\d{1,2}):(\d{2}):(\d{2})\.(\d{1,2})/);
  if (!m) return '00:00:00.000';
  const h = m[1].padStart(2, '0');
  const cs = m[4].padEnd(2, '0');
  return `${h}:${m[2]}:${m[3]}.${cs}0`;
}

function parseTimestamp(ts: string): number {
  const parts = ts.trim().split(':');
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return 0;
}

function formatVttTimestamp(sec: number): string {
  const safe = Math.max(0, sec);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(Math.min(999, ms)).padStart(3, '0')}`;
}

export function parseWebVttCues(vtt: string | null | undefined): SubtitleCue[] {
  if (!vtt) return [];
  const cues: SubtitleCue[] = [];
  const blocks = vtt.replace(/\r\n/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    const arrowIdx = lines.findIndex((l) => l.includes('-->'));
    if (arrowIdx === -1) continue;
    const [rawStart, rawEnd] = lines[arrowIdx].split('-->').map((s) => s.trim().split(' ')[0]);
    const text = lines
      .slice(arrowIdx + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (!text) continue;
    cues.push({
      start: parseTimestamp(rawStart),
      end: parseTimestamp(rawEnd),
      text,
    });
  }
  return cues;
}

/**
 * Returns ALL overlapping active subtitle cues joined cleanly with newlines.
 */
export function findActiveCue(cues: SubtitleCue[], currentSec: number, offsetSec: number): string {
  if (cues.length === 0) return '';
  const t = currentSec - offsetSec;
  const active: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (t >= c.start && t <= c.end) {
      active.push(c.text);
    }
  }
  return active.join('\n');
}

/**
 * Builds an offset-shifted WebVTT string suitable for a native `<track kind="subtitles">`
 * fallback (enables subtitles in iOS Safari native fullscreen).
 */
export function buildShiftedVtt(cues: SubtitleCue[], offsetSec: number): string {
  if (cues.length === 0) return '';
  const out = ['WEBVTT', ''];
  for (const c of cues) {
    const start = Math.max(0, c.start + offsetSec);
    const end = Math.max(start + 0.1, c.end + offsetSec);
    out.push(`${formatVttTimestamp(start)} --> ${formatVttTimestamp(end)}`, c.text, '');
  }
  return out.join('\n');
}

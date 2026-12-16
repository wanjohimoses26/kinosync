export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

function parseTimestamp(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':').map((p) => parseFloat(p));
  if (parts.length === 3) {
    return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
  }
  if (parts.length === 2) {
    return (parts[0] || 0) * 60 + (parts[1] || 0);
  }
  return 0;
}

export function convertToWebVtt(rawText: string): string {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (normalized.startsWith('WEBVTT')) {
    return normalized;
  }

  // Handle .ass / .ssa dialogue lines
  if (normalized.includes('[Events]') && normalized.includes('Dialogue:')) {
    const lines = normalized.split('\n');
    const cues: string[] = ['WEBVTT', ''];
    for (const line of lines) {
      if (!line.startsWith('Dialogue:')) continue;
      const parts = line.slice(9).split(',');
      if (parts.length < 10) continue;
      const start = parts[1].trim();
      const end = parts[2].trim();
      const text = parts
        .slice(9)
        .join(',')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/g, '\n')
        .trim();
      if (text) {
        cues.push(`${start.padStart(10, '0')}0 --> ${end.padStart(10, '0')}0`);
        cues.push(text);
        cues.push('');
      }
    }
    return cues.join('\n');
  }

  // Standard SRT -> VTT
  const vttBody = normalized.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${vttBody}`;
}

export function parseWebVttCues(vtt: string | null | undefined): SubtitleCue[] {
  if (!vtt) return [];
  const blocks = vtt.replace(/\r\n/g, '\n').split(/\n\n+/);
  const cues: SubtitleCue[] = [];
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    const arrowIdx = lines.findIndex((l) => l.includes('-->'));
    if (arrowIdx === -1) continue;
    const [startRaw, endRaw] = lines[arrowIdx].split('-->');
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp((endRaw || '').split(' ')[0]);
    const text = lines
      .slice(arrowIdx + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (text && end > start) {
      cues.push({ start, end, text });
    }
  }
  return cues;
}

export function findActiveCue(cues: SubtitleCue[], currentTimeSec: number, offsetSec: number): string | null {
  if (!cues.length) return null;
  const t = currentTimeSec - offsetSec;
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (t >= c.start && t <= c.end) {
      return c.text;
    }
  }
  return null;
}

export function parseM3uPlaylist(text: string): { name: string; url: string; group: string }[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const channels: { name: string; url: string; group: string }[] = [];
  let pendingName = '';
  let pendingGroup = 'Live TV';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const grpMatch = line.match(/group-title="([^"]+)"/i);
      pendingGroup = grpMatch ? grpMatch[1] : 'Live TV';
      const comma = line.lastIndexOf(',');
      pendingName = comma >= 0 ? line.slice(comma + 1).trim() : 'Channel';
    } else if (!line.startsWith('#') && (line.startsWith('http://') || line.startsWith('https://'))) {
      channels.push({
        name: pendingName || `Stream ${channels.length + 1}`,
        url: line,
        group: pendingGroup,
      });
      pendingName = '';
    }
  }
  return channels;
}

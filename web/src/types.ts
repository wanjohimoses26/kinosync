export type RoomRole = 'host' | 'mod' | 'member';

export type MediaSourceKind = 'local_file' | 'direct_url' | 'host_stream' | 'downloaded_local';

export type ActiveApp = 'twin_play' | 'web_player' | 'screen_share';

export type TheaterScene = 'cinema' | 'lounge' | 'void';

export type StreamQualityProfile = 'native' | 'high' | 'smooth' | 'saver';

export interface LocalFileInfo {
  file_name: string;
  size_bytes: number;
  file_hash: string;
  duration_sec: number;
  has_audio: boolean;
  audio_warning?: string | null;
  source_kind?: MediaSourceKind;
}

export interface SubtitleTrackInfo {
  index: number;
  language: string;
  title: string;
  codec: string;
}

export interface HostMediaEntry {
  token: string;
  file_name: string;
  size_bytes: number;
  file_hash: string;
  duration_sec: number;
  audio_codec: string;
  video_codec?: string;
  needs_audio_remux: boolean;
  needs_video_transcode?: boolean;
  subtitle_tracks: SubtitleTrackInfo[];
  mime_type: string;
}

export interface Participant {
  user_id: string;
  display_name: string;
  avatar_color: string;
  avatar_rev?: string | null;
  status_text: string;
  role: RoomRole;
  seat_index: number | null;
  mic_muted: boolean;
  cam_on: boolean;
  deafened: boolean;
  screen_sharing: boolean;
  is_buffering: boolean;
  rtt_ms: number;
  local_file: LocalFileInfo | null;
}

export interface KnockRequest {
  user_id: string;
  display_name: string;
  avatar_color: string;
  requested_at: number;
}

export interface DisconnectedPeer {
  user_id: string;
  display_name: string;
  avatar_color: string;
  avatar_rev?: string | null;
  seat_index: number | null;
  disconnected_at_ms: number;
}

export interface SavedProfile {
  user_id: string;
  display_name: string;
  avatar_color: string;
  avatar_rev?: string | null;
  status_text?: string;
  is_host?: boolean;
  last_seen?: number;
}

export interface FileMatchSummary {
  status: 'idle' | 'waiting' | 'exact_match' | 'compatible_duration' | 'duration_mismatch';
  message: string;
  max_duration_diff_sec: number;
  ready_count: number;
  total_count: number;
}

export interface MediaSyncState {
  active_app: ActiveApp | string;
  title: string;
  media_url: string;
  media_key: string;
  file_hash?: string | null;
  host_media_token?: string | null;
  host_media_info?: HostMediaEntry | null;
  playing: boolean;
  paused_for_buffering: boolean;
  buffering_by?: string | null;
  position_sec: number;
  duration_sec: number;
  playback_rate: number;
  state_updated_at_ms: number;
  subtitle_name?: string | null;
  subtitle_rev: number;
  subtitle_offset_sec: number;
}

export interface RoomSnapshot {
  state_version: number;
  id: string;
  slug: string;
  name: string;
  visibility: 'public' | 'private';
  environment: TheaterScene | string;
  has_password: boolean;
  knock_required: boolean;
  seat_count: number;
  seats_locked: boolean;
  control_mode: 'shared' | 'mods' | 'host_only';
  media: MediaSyncState;
  participants: Participant[];
  disconnected_peers: DisconnectedPeer[];
  pending_knocks: KnockRequest[];
  file_match: FileMatchSummary;
  server_time_ms: number;
}

export interface RoomPublicSummary {
  id: string;
  slug: string;
  name: string;
  visibility: 'public' | 'private';
  environment: string;
  has_password: boolean;
  knock_required: boolean;
  seat_count: number;
  seated_count: number;
  viewer_count: number;
  active_app: string;
  now_playing: string;
}

export interface WatchHistoryEntry {
  id: number;
  file_hash?: string | null;
  media_key: string;
  title: string;
  media_mode: string;
  duration_sec: number;
  position_sec: number;
  local_path?: string | null;
  room_slug: string;
  partners: string[];
  updated_at: number;
}

export interface ChatRecord {
  id: number;
  room_id: string;
  sender_id: string;
  sender_name: string;
  sender_color: string;
  content: string;
  reply_to?: number | null;
  media_timestamp?: number | null;
  created_at: number;
}

export interface QueueItemRecord {
  id: number;
  room_id: string;
  title: string;
  url: string;
  media_type: string;
  added_by: string;
  votes: number;
  created_at: number;
}

export interface YtQualityOption {
  id: string;
  height: number;
  label: string;
  mode: string;
  approx_kbps: number;
}

export interface ServerStatus {
  app: string;
  version: string;
  port: number;
  share_mode: 'internet' | 'offline';
  local_url: string;
  lan_url: string;
  tunnel_status: unknown;
  tunnel_url: string | null;
  default_slug: string;
  viewers: number;
  rss_mb: number;
  is_host_machine: boolean;
  movies_folder?: string;
  vbrowser_available: boolean;
  ffmpeg_available: boolean;
}

export function avatarEndpointUrl(userId: string, rev?: string | null): string | null {
  if (!rev) return null;
  return `/api/avatars/${encodeURIComponent(userId)}?v=${encodeURIComponent(rev)}`;
}

export function formatTimecode(sec: number): string {
  const safe = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(i >= 2 ? 2 : 0)} ${units[i]}`;
}

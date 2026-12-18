import React, { useRef, useState } from 'react';
import { Upload, X, Check } from 'lucide-react';

export interface PresetAvatar {
  id: string;
  label: string;
  dataUrl: string;
}

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg.trim())}`;
}

export const AVATAR_COLORS = [
  '#F4F4F6',
  '#34D399',
  '#60A5FA',
  '#F59E0B',
  '#F472B6',
  '#A78BFA',
  '#FB7185',
  '#2DD4BF',
];

export const DEFAULT_AVATARS: PresetAvatar[] = [
  {
    id: 'cinema-cat',
    label: 'Cinema Cat',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1E293B"/><stop offset="1" stop-color="#0F172A"/></linearGradient></defs>
        <rect width="120" height="120" rx="60" fill="url(#g)"/>
        <polygon points="28,50 36,20 55,39" fill="#E2E8F0"/>
        <polygon points="92,50 84,20 65,39" fill="#E2E8F0"/>
        <polygon points="34,46 39,27 50,40" fill="#F472B6"/>
        <polygon points="86,46 81,27 70,40" fill="#F472B6"/>
        <circle cx="60" cy="64" r="32" fill="#F1F5F9"/>
        <rect x="33" y="51" width="24" height="15" rx="4" fill="#EF4444" opacity="0.88" stroke="#0F172A" stroke-width="2.5"/>
        <rect x="63" y="51" width="24" height="15" rx="4" fill="#38BDF8" opacity="0.88" stroke="#0F172A" stroke-width="2.5"/>
        <line x1="57" y1="58" x2="63" y2="58" stroke="#0F172A" stroke-width="3"/>
        <polygon points="56,72 64,72 60,77" fill="#F472B6"/>
        <path d="M51 80 Q60 87 69 80" fill="none" stroke="#334155" stroke-width="2.6" stroke-linecap="round"/>
      </svg>
    `),
  },
  {
    id: 'astro',
    label: 'Astro',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0F172A"/><stop offset="1" stop-color="#1E1B4B"/></linearGradient></defs>
        <rect width="120" height="120" rx="60" fill="url(#g)"/>
        <circle cx="24" cy="28" r="2" fill="#FDE047"/>
        <circle cx="96" cy="30" r="2.2" fill="#93C5FD"/>
        <circle cx="88" cy="92" r="1.8" fill="#F8FAFC"/>
        <path d="M26 112 C28 88 92 88 94 112" fill="#E2E8F0"/>
        <circle cx="60" cy="58" r="31" fill="#F8FAFC"/>
        <rect x="36" y="42" width="48" height="29" rx="14" fill="#1E293B"/>
        <ellipse cx="49" cy="52" rx="7" ry="4" fill="#38BDF8" opacity="0.55" transform="rotate(-18 49 52)"/>
        <circle cx="51" cy="58" r="3" fill="#F8FAFC"/>
        <circle cx="69" cy="58" r="3" fill="#F8FAFC"/>
        <path d="M55 64 Q60 68 65 64" fill="none" stroke="#38BDF8" stroke-width="2.4" stroke-linecap="round"/>
      </svg>
    `),
  },
  {
    id: 'retro-bot',
    label: 'Retro Bot',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#18181B"/>
        <line x1="60" y1="18" x2="60" y2="33" stroke="#94A3B8" stroke-width="4" stroke-linecap="round"/>
        <circle cx="60" cy="17" r="6" fill="#34D399"/>
        <rect x="27" y="33" width="66" height="54" rx="16" fill="#CBD5E1"/>
        <rect x="35" y="42" width="50" height="28" rx="9" fill="#0F172A"/>
        <circle cx="49" cy="56" r="6" fill="#34D399"/>
        <circle cx="71" cy="56" r="6" fill="#34D399"/>
        <rect x="44" y="76" width="32" height="5" rx="2.5" fill="#475569"/>
        <rect x="19" y="51" width="8" height="18" rx="4" fill="#64748B"/>
        <rect x="93" y="51" width="8" height="18" rx="4" fill="#64748B"/>
      </svg>
    `),
  },
  {
    id: 'kitsune',
    label: 'Kitsune',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#271612"/>
        <polygon points="24,52 34,17 55,39" fill="#F97316"/>
        <polygon points="96,52 86,17 65,39" fill="#F97316"/>
        <polygon points="31,47 37,26 49,40" fill="#FED7AA"/>
        <polygon points="89,47 83,26 71,40" fill="#FED7AA"/>
        <ellipse cx="60" cy="66" rx="34" ry="30" fill="#FB923C"/>
        <path d="M29 66 Q60 99 91 66 Q76 74 60 72 Q44 74 29 66Z" fill="#FFF7ED"/>
        <circle cx="47" cy="58" r="4.2" fill="#18181B"/>
        <circle cx="73" cy="58" r="4.2" fill="#18181B"/>
        <circle cx="48.5" cy="56.5" r="1.4" fill="#FFF"/>
        <circle cx="74.5" cy="56.5" r="1.4" fill="#FFF"/>
        <polygon points="56,70 64,70 60,76" fill="#18181B"/>
      </svg>
    `),
  },
  {
    id: 'vinyl-dj',
    label: 'Vinyl DJ',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#1E1B4B"/>
        <circle cx="60" cy="60" r="42" fill="#111827" stroke="#334155" stroke-width="2"/>
        <circle cx="60" cy="60" r="32" fill="none" stroke="#1F2937" stroke-width="2"/>
        <circle cx="60" cy="60" r="24" fill="none" stroke="#1F2937" stroke-width="2"/>
        <circle cx="60" cy="60" r="16" fill="#F59E0B"/>
        <circle cx="60" cy="60" r="5" fill="#111827"/>
        <path d="M25 56 A35 35 0 0 1 95 56" fill="none" stroke="#E2E8F0" stroke-width="6" stroke-linecap="round"/>
        <rect x="17" y="50" width="12" height="24" rx="6" fill="#38BDF8"/>
        <rect x="91" y="50" width="12" height="24" rx="6" fill="#38BDF8"/>
      </svg>
    `),
  },
  {
    id: 'cozy-panda',
    label: 'Cozy Panda',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#14261C"/>
        <circle cx="34" cy="36" r="13" fill="#18181B"/>
        <circle cx="86" cy="36" r="13" fill="#18181B"/>
        <circle cx="60" cy="64" r="33" fill="#F8FAFC"/>
        <ellipse cx="46" cy="60" rx="9" ry="11" fill="#18181B" transform="rotate(-14 46 60)"/>
        <ellipse cx="74" cy="60" rx="9" ry="11" fill="#18181B" transform="rotate(14 74 60)"/>
        <circle cx="47" cy="59" r="3" fill="#FFF"/>
        <circle cx="73" cy="59" r="3" fill="#FFF"/>
        <ellipse cx="60" cy="70" rx="5.5" ry="3.8" fill="#18181B"/>
        <path d="M52 77 Q60 83 68 77" fill="none" stroke="#18181B" stroke-width="2.5" stroke-linecap="round"/>
        <circle cx="36" cy="72" r="4.5" fill="#FCA5A5" opacity="0.55"/>
        <circle cx="84" cy="72" r="4.5" fill="#FCA5A5" opacity="0.55"/>
      </svg>
    `),
  },
  {
    id: 'neon-owl',
    label: 'Night Owl',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#171728"/>
        <ellipse cx="60" cy="67" rx="34" ry="35" fill="#4338CA"/>
        <polygon points="31,42 26,24 46,35" fill="#6366F1"/>
        <polygon points="89,42 94,24 74,35" fill="#6366F1"/>
        <circle cx="46" cy="57" r="14" fill="#F8FAFC"/>
        <circle cx="74" cy="57" r="14" fill="#F8FAFC"/>
        <circle cx="47" cy="57" r="7" fill="#0F172A"/>
        <circle cx="73" cy="57" r="7" fill="#0F172A"/>
        <circle cx="49" cy="55" r="2.4" fill="#38BDF8"/>
        <circle cx="75" cy="55" r="2.4" fill="#38BDF8"/>
        <polygon points="55,67 65,67 60,77" fill="#F59E0B"/>
      </svg>
    `),
  },
  {
    id: 'popcorn-king',
    label: 'Popcorn',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#2A1215"/>
        <circle cx="42" cy="44" r="13" fill="#FEF08A"/>
        <circle cx="60" cy="36" r="15" fill="#FEF9C3"/>
        <circle cx="78" cy="44" r="13" fill="#FDE047"/>
        <circle cx="51" cy="48" r="12" fill="#FEF9C3"/>
        <circle cx="69" cy="48" r="12" fill="#FEF08A"/>
        <polygon points="32,52 88,52 80,98 40,98" fill="#EF4444"/>
        <polygon points="44,52 54,52 51,98 43,98" fill="#F8FAFC"/>
        <polygon points="66,52 76,52 74,98 66,98" fill="#F8FAFC"/>
        <circle cx="51" cy="72" r="3.4" fill="#18181B"/>
        <circle cx="69" cy="72" r="3.4" fill="#18181B"/>
        <path d="M54 81 Q60 86 66 81" fill="none" stroke="#18181B" stroke-width="2.6" stroke-linecap="round"/>
      </svg>
    `),
  },
  {
    id: 'starlight-ghost',
    label: 'Cozy Ghost',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#1F1630"/>
        <path d="M31 94 L31 54 A29 29 0 0 1 89 54 L89 94 Q80 86 73 94 Q66 86 60 94 Q54 86 47 94 Q40 86 31 94 Z" fill="#F1F5F9"/>
        <circle cx="49" cy="57" r="4.8" fill="#1E1B4B"/>
        <circle cx="71" cy="57" r="4.8" fill="#1E1B4B"/>
        <ellipse cx="60" cy="68" rx="5" ry="4" fill="#A78BFA"/>
        <circle cx="38" cy="65" r="4" fill="#F472B6" opacity="0.5"/>
        <circle cx="82" cy="65" r="4" fill="#F472B6" opacity="0.5"/>
      </svg>
    `),
  },
  {
    id: 'midnight-wolf',
    label: 'Midnight Wolf',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#0F172A"/>
        <polygon points="27,54 34,19 54,40" fill="#64748B"/>
        <polygon points="93,54 86,19 66,40" fill="#64748B"/>
        <polygon points="34,47 38,28 49,41" fill="#334155"/>
        <polygon points="86,47 82,28 71,41" fill="#334155"/>
        <ellipse cx="60" cy="65" rx="33" ry="30" fill="#64748B"/>
        <path d="M36 68 Q60 96 84 68 Q71 73 60 71 Q49 73 36 68Z" fill="#E2E8F0"/>
        <circle cx="47" cy="57" r="4.5" fill="#FBBF24"/>
        <circle cx="73" cy="57" r="4.5" fill="#FBBF24"/>
        <circle cx="47" cy="57" r="2.1" fill="#0F172A"/>
        <circle cx="73" cy="57" r="2.1" fill="#0F172A"/>
        <polygon points="55,70 65,70 60,77" fill="#0F172A"/>
      </svg>
    `),
  },
];

export function defaultAvatarForName(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash) % DEFAULT_AVATARS.length;
  return DEFAULT_AVATARS[idx].dataUrl;
}

export async function compressAvatarImage(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose an image file (PNG, JPG, WebP, or GIF).');
  }
  const imgUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read that image file.'));
      el.src = imgUrl;
    });
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image processing unavailable.');

    const minSide = Math.min(img.width, img.height);
    const sx = (img.width - minSide) / 2;
    const sy = (img.height - minSide) / 2;
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

    const webp = canvas.toDataURL('image/webp', 0.84);
    if (webp.startsWith('data:image/webp') && webp.length < 75_000) {
      return webp;
    }
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

export const UserAvatar: React.FC<{
  name: string;
  color?: string;
  avatarUrl?: string | null;
  size?: number;
}> = ({ name, color = '#E5A93C', avatarUrl, size = 32 }) => {
  const initial = (name.trim().slice(0, 2) || '?').toUpperCase();
  const [imgErr, setImgErr] = useState(false);

  const showImg = Boolean(avatarUrl && avatarUrl.startsWith('data:image/') && !imgErr);

  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        overflow: 'hidden',
        flexShrink: 0,
        display: 'grid',
        placeItems: 'center',
        userSelect: 'none',
        background: showImg ? '#151820' : color,
        boxShadow: `0 0 0 1.5px ${color}88`,
      }}
    >
      {showImg ? (
        <img
          src={avatarUrl!}
          alt={name}
          onError={() => setImgErr(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          draggable={false}
        />
      ) : (
        <span
          style={{
            fontWeight: 700,
            color: '#0D0E11',
            lineHeight: 1,
            fontSize: Math.max(10, Math.round(size * 0.38)),
          }}
        >
          {initial}
        </span>
      )}
    </div>
  );
};

export const AvatarPicker: React.FC<{
  name: string;
  avatarUrl: string;
  color: string;
  onAvatarChange: (url: string) => void;
  onColorChange: (color: string) => void;
  compact?: boolean;
}> = ({ name, avatarUrl, color, onAvatarChange, onColorChange, compact = false }) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      const dataUrl = await compressAvatarImage(file);
      onAvatarChange(dataUrl);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not load image.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? 8 : 11 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <UserAvatar name={name || 'You'} color={color} avatarUrl={avatarUrl} size={compact ? 46 : 54} />
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              onChange={handleFile}
              style={{ display: 'none' }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              className="btn btn-sm"
            >
              <Upload size={13} />
              {uploading ? 'Processing…' : 'Upload Photo'}
            </button>
            {avatarUrl && (
              <button
                type="button"
                onClick={() => onAvatarChange('')}
                className="btn btn-sm btn-ghost"
                title="Use initials instead"
              >
                <X size={13} /> Initials
              </button>
            )}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            Upload any photo or pick a built-in avatar below.
          </div>
        </div>
      </div>

      {uploadError && (
        <div
          style={{
            fontSize: 12,
            color: '#ff8085',
            background: 'rgba(248, 113, 113, 0.1)',
            border: '1px solid rgba(248, 113, 113, 0.25)',
            borderRadius: 8,
            padding: '6px 10px',
          }}
        >
          {uploadError}
        </div>
      )}

      <div>
        <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-muted)', marginBottom: 6 }}>
          Built-in Avatars
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 6 }}>
          {DEFAULT_AVATARS.map((preset) => {
            const active = avatarUrl === preset.dataUrl;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onAvatarChange(preset.dataUrl)}
                title={preset.label}
                style={{
                  position: 'relative',
                  borderRadius: 10,
                  padding: compact ? '5px 3px' : '6px 4px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 4,
                  background: active ? 'rgba(255,255,255,0.1)' : 'var(--bg-card)',
                  border: active ? '1px solid rgba(255,255,255,0.55)' : '1px solid var(--border-subtle)',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                }}
              >
                <img
                  src={preset.dataUrl}
                  alt={preset.label}
                  style={{ width: compact ? 32 : 38, height: compact ? 32 : 38, borderRadius: '50%', objectFit: 'cover' }}
                  draggable={false}
                />
                <span
                  style={{
                    fontSize: 10,
                    maxWidth: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {preset.label}
                </span>
                {active && (
                  <span
                    style={{
                      position: 'absolute',
                      top: -4,
                      right: -4,
                      width: 16,
                      height: 16,
                      borderRadius: '50%',
                      background: '#34D399',
                      color: '#0D0E11',
                      display: 'grid',
                      placeItems: 'center',
                    }}
                  >
                    <Check size={10} strokeWidth={3} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Ring color:</span>
        {AVATAR_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => onColorChange(c)}
            style={{
              width: 22,
              height: 22,
              borderRadius: '50%',
              background: c,
              border: color === c ? '2px solid #fff' : '1px solid rgba(255,255,255,0.22)',
              cursor: 'pointer',
            }}
            title={c}
            aria-label={`Color ${c}`}
          />
        ))}
      </div>
    </div>
  );
};

export const SignalBars: React.FC<{
  rttMs?: number;
  online?: boolean;
  showLabel?: boolean;
  compact?: boolean;
}> = ({ rttMs = 0, online = true, showLabel = false, compact = false }) => {
  let bars = 0;
  let activeColor = '#34D399';
  let qualityLabel = 'Offline';

  if (online) {
    if (rttMs <= 0) {
      bars = 4;
      activeColor = '#34D399';
      qualityLabel = 'Online';
    } else if (rttMs < 75) {
      bars = 4;
      activeColor = '#34D399';
      qualityLabel = `${rttMs}ms`;
    } else if (rttMs < 165) {
      bars = 3;
      activeColor = '#34D399';
      qualityLabel = `${rttMs}ms`;
    } else if (rttMs < 320) {
      bars = 2;
      activeColor = '#F59E0B';
      qualityLabel = `${rttMs}ms`;
    } else {
      bars = 1;
      activeColor = '#F87171';
      qualityLabel = `${rttMs}ms`;
    }
  }

  const w = compact ? 14 : 18;
  const h = compact ? 12 : 14;
  const titleText = online
    ? rttMs > 0
      ? `Online • Signal ${bars}/4 (${rttMs}ms)`
      : 'Online • Strong connection'
    : 'Disconnected';

  return (
    <span
      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}
      title={titleText}
    >
      <svg
        width={w}
        height={h}
        viewBox="0 0 18 14"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        style={{ flexShrink: 0 }}
      >
        <rect
          x="1"
          y="9.5"
          width="3"
          height="3.5"
          rx="1"
          fill={bars >= 1 ? activeColor : 'rgba(255,255,255,0.16)'}
        />
        <rect
          x="5.5"
          y="7"
          width="3"
          height="6"
          rx="1"
          fill={bars >= 2 ? activeColor : 'rgba(255,255,255,0.16)'}
        />
        <rect
          x="10"
          y="4.2"
          width="3"
          height="8.8"
          rx="1"
          fill={bars >= 3 ? activeColor : 'rgba(255,255,255,0.16)'}
        />
        <rect
          x="14.5"
          y="1.2"
          width="3"
          height="11.8"
          rx="1"
          fill={bars >= 4 ? activeColor : 'rgba(255,255,255,0.16)'}
        />
        {!online && (
          <line
            x1="2"
            y1="12.5"
            x2="16.5"
            y2="1.5"
            stroke="#F87171"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        )}
      </svg>
      {showLabel && (
        <span
          className="mono"
          style={{
            fontSize: 10.5,
            color: !online
              ? '#F87171'
              : bars >= 3
              ? '#34D399'
              : bars === 2
              ? '#F59E0B'
              : '#F87171',
          }}
        >
          {qualityLabel}
        </span>
      )}
    </span>
  );
};

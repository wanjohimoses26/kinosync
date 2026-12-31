import React, { useEffect, useRef, useState } from 'react';
import { Upload, X, Check } from 'lucide-react';
import { avatarEndpointUrl } from '../types';

export interface PresetAvatar {
  id: string;
  label: string;
  dataUrl: string;
}

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg.trim())}`;
}

export const AVATAR_COLORS = [
  '#e8a849',
  '#38b87c',
  '#6ea8fe',
  '#f472b6',
  '#a78bfa',
  '#fb7185',
  '#2dd4bf',
  '#f4f2ee',
];

export const DEFAULT_AVATARS: PresetAvatar[] = [
  {
    id: 'cinema-cat',
    label: 'Cinema Cat',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#1b1822"/>
        <polygon points="28,50 36,20 55,39" fill="#f1ece4"/>
        <polygon points="92,50 84,20 65,39" fill="#f1ece4"/>
        <polygon points="34,46 39,27 50,40" fill="#f472b6"/>
        <polygon points="86,46 81,27 70,40" fill="#f472b6"/>
        <circle cx="60" cy="64" r="32" fill="#f4f2ee"/>
        <rect x="33" y="51" width="24" height="15" rx="4" fill="#ef4444" opacity="0.9" stroke="#111" stroke-width="2.4"/>
        <rect x="63" y="51" width="24" height="15" rx="4" fill="#38bdf8" opacity="0.9" stroke="#111" stroke-width="2.4"/>
        <line x1="57" y1="58" x2="63" y2="58" stroke="#111" stroke-width="3"/>
        <polygon points="56,72 64,72 60,77" fill="#f472b6"/>
        <path d="M51 80 Q60 87 69 80" fill="none" stroke="#334155" stroke-width="2.6" stroke-linecap="round"/>
      </svg>
    `),
  },
  {
    id: 'astro',
    label: 'Astro',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#121629"/>
        <circle cx="24" cy="28" r="2.2" fill="#fde047"/>
        <circle cx="96" cy="30" r="2.2" fill="#93c5fd"/>
        <path d="M26 112 C28 88 92 88 94 112" fill="#e2e8f0"/>
        <circle cx="60" cy="58" r="31" fill="#f8fafc"/>
        <rect x="36" y="42" width="48" height="29" rx="14" fill="#1e293b"/>
        <circle cx="51" cy="58" r="3" fill="#f8fafc"/>
        <circle cx="69" cy="58" r="3" fill="#f8fafc"/>
        <path d="M55 64 Q60 68 65 64" fill="none" stroke="#38bdf8" stroke-width="2.4" stroke-linecap="round"/>
      </svg>
    `),
  },
  {
    id: 'kitsune',
    label: 'Kitsune',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#271612"/>
        <polygon points="24,52 34,17 55,39" fill="#f97316"/>
        <polygon points="96,52 86,17 65,39" fill="#f97316"/>
        <ellipse cx="60" cy="66" rx="34" ry="30" fill="#fb923c"/>
        <path d="M29 66 Q60 99 91 66 Q76 74 60 72 Q44 74 29 66Z" fill="#fff7ed"/>
        <circle cx="47" cy="58" r="4.2" fill="#18181b"/>
        <circle cx="73" cy="58" r="4.2" fill="#18181b"/>
        <polygon points="56,70 64,70 60,76" fill="#18181b"/>
      </svg>
    `),
  },
  {
    id: 'cozy-panda',
    label: 'Panda',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#14261c"/>
        <circle cx="34" cy="36" r="13" fill="#18181b"/>
        <circle cx="86" cy="36" r="13" fill="#18181b"/>
        <circle cx="60" cy="64" r="33" fill="#f8fafc"/>
        <ellipse cx="46" cy="60" rx="9" ry="11" fill="#18181b"/>
        <ellipse cx="74" cy="60" rx="9" ry="11" fill="#18181b"/>
        <circle cx="47" cy="59" r="3" fill="#fff"/>
        <circle cx="73" cy="59" r="3" fill="#fff"/>
        <ellipse cx="60" cy="70" rx="5.5" ry="3.8" fill="#18181b"/>
      </svg>
    `),
  },
  {
    id: 'popcorn',
    label: 'Popcorn',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#2a1215"/>
        <circle cx="42" cy="44" r="13" fill="#fef08a"/>
        <circle cx="60" cy="36" r="15" fill="#fef9c3"/>
        <circle cx="78" cy="44" r="13" fill="#fde047"/>
        <polygon points="32,52 88,52 80,98 40,98" fill="#ef4444"/>
        <polygon points="44,52 54,52 51,98 43,98" fill="#f8fafc"/>
        <polygon points="66,52 76,52 74,98 66,98" fill="#f8fafc"/>
        <circle cx="51" cy="72" r="3.4" fill="#18181b"/>
        <circle cx="69" cy="72" r="3.4" fill="#18181b"/>
      </svg>
    `),
  },
  {
    id: 'night-owl',
    label: 'Night Owl',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#171728"/>
        <ellipse cx="60" cy="67" rx="34" ry="35" fill="#4338ca"/>
        <circle cx="46" cy="57" r="14" fill="#f8fafc"/>
        <circle cx="74" cy="57" r="14" fill="#f8fafc"/>
        <circle cx="47" cy="57" r="7" fill="#0f172a"/>
        <circle cx="73" cy="57" r="7" fill="#0f172a"/>
        <polygon points="55,67 65,67 60,77" fill="#e8a849"/>
      </svg>
    `),
  },
  {
    id: 'retro-bot',
    label: 'Retro Bot',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#18181b"/>
        <line x1="60" y1="18" x2="60" y2="33" stroke="#94a3b8" stroke-width="4" stroke-linecap="round"/>
        <circle cx="60" cy="17" r="6" fill="#38b87c"/>
        <rect x="27" y="33" width="66" height="54" rx="16" fill="#cbd5e1"/>
        <rect x="35" y="42" width="50" height="28" rx="9" fill="#0f172a"/>
        <circle cx="49" cy="56" r="6" fill="#38b87c"/>
        <circle cx="71" cy="56" r="6" fill="#38b87c"/>
      </svg>
    `),
  },
  {
    id: 'vinyl-dj',
    label: 'Vinyl',
    dataUrl: svgToDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#1e1b4b"/>
        <circle cx="60" cy="60" r="40" fill="#111827" stroke="#334155" stroke-width="2"/>
        <circle cx="60" cy="60" r="16" fill="#e8a849"/>
        <circle cx="60" cy="60" r="5" fill="#111827"/>
      </svg>
    `),
  },
];

export function defaultAvatarForName(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return DEFAULT_AVATARS[Math.abs(hash) % DEFAULT_AVATARS.length].dataUrl;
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
  userId?: string;
  avatarRev?: string | null;
  avatarUrl?: string | null;
  size?: number;
}> = ({ name, color = '#e8a849', userId, avatarRev, avatarUrl, size = 32 }) => {
  const initial = (name.trim().slice(0, 2) || '?').toUpperCase();
  const resolvedSrc =
    avatarUrl && (avatarUrl.startsWith('data:image/') || avatarUrl.startsWith('/api/avatars/'))
      ? avatarUrl
      : userId && avatarRev
        ? avatarEndpointUrl(userId, avatarRev)
        : null;

  const [imgErr, setImgErr] = useState(false);
  useEffect(() => {
    setImgErr(false);
  }, [resolvedSrc]);

  const showImg = Boolean(resolvedSrc && !imgErr);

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
        background: showImg ? '#151520' : color,
        boxShadow: `0 0 0 1.5px ${color}99`,
      }}
    >
      {showImg ? (
        <img
          src={resolvedSrc!}
          alt={name}
          width={size}
          height={size}
          loading="lazy"
          onError={() => setImgErr(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          draggable={false}
        />
      ) : (
        <span
          style={{
            fontWeight: 700,
            color: '#120f08',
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
}> = ({ name, avatarUrl, color, onAvatarChange, onColorChange }) => {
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <UserAvatar name={name || 'You'} color={color} avatarUrl={avatarUrl} size={52} />
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <input ref={fileRef} type="file" accept="image/*" onChange={handleFile} style={{ display: 'none' }} />
            <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading} className="btn btn-sm">
              <Upload size={13} />
              {uploading ? 'Processing…' : 'Upload Photo'}
            </button>
            {avatarUrl && (
              <button type="button" onClick={() => onAvatarChange('')} className="btn btn-sm btn-ghost">
                <X size={13} /> Use Initials
              </button>
            )}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            Upload a photo or pick a built-in avatar.
          </div>
        </div>
      </div>

      {uploadError && <div style={{ fontSize: 12, color: '#ff9494' }}>{uploadError}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6 }}>
        {DEFAULT_AVATARS.map((preset) => {
          const active = avatarUrl === preset.dataUrl;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onAvatarChange(preset.dataUrl)}
              style={{
                position: 'relative',
                borderRadius: 10,
                padding: '6px 4px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 4,
                background: active ? 'var(--accent-soft)' : 'var(--bg-card)',
                border: active ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <img
                src={preset.dataUrl}
                alt={preset.label}
                width={36}
                height={36}
                style={{ width: 36, height: 36, borderRadius: '50%', objectFit: 'cover' }}
                draggable={false}
              />
              <span style={{ fontSize: 10.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>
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
                    background: 'var(--accent)',
                    color: 'var(--accent-ink)',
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

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Accent ring:</span>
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
            }}
            aria-label={`Select color ${c}`}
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
  let activeColor = '#38b87c';
  let qualityLabel = 'Offline';

  if (online) {
    if (rttMs <= 0) {
      bars = 4;
      activeColor = '#38b87c';
      qualityLabel = 'Online';
    } else if (rttMs < 90) {
      bars = 4;
      activeColor = '#38b87c';
      qualityLabel = `${rttMs}ms`;
    } else if (rttMs < 200) {
      bars = 3;
      activeColor = '#38b87c';
      qualityLabel = `${rttMs}ms`;
    } else if (rttMs < 420) {
      bars = 2;
      activeColor = '#eab308';
      qualityLabel = `${rttMs}ms`;
    } else {
      bars = 1;
      activeColor = '#ef5b5b';
      qualityLabel = `${rttMs}ms`;
    }
  }

  const w = compact ? 14 : 17;
  const h = compact ? 12 : 14;
  const titleText = online
    ? rttMs > 0
      ? `Connected • ${rttMs}ms`
      : 'Connected'
    : 'Disconnected';

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }} title={titleText}>
      <svg width={w} height={h} viewBox="0 0 18 14" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
        <rect x="1" y="9.5" width="3" height="3.5" rx="1" fill={bars >= 1 ? activeColor : 'rgba(255,255,255,0.16)'} />
        <rect x="5.5" y="7" width="3" height="6" rx="1" fill={bars >= 2 ? activeColor : 'rgba(255,255,255,0.16)'} />
        <rect x="10" y="4.2" width="3" height="8.8" rx="1" fill={bars >= 3 ? activeColor : 'rgba(255,255,255,0.16)'} />
        <rect x="14.5" y="1.2" width="3" height="11.8" rx="1" fill={bars >= 4 ? activeColor : 'rgba(255,255,255,0.16)'} />
        {!online && <line x1="2" y1="12.5" x2="16.5" y2="1.5" stroke="#ef5b5b" strokeWidth="1.8" strokeLinecap="round" />}
      </svg>
      {showLabel && (
        <span className="mono" style={{ fontSize: 10.5, color: !online ? '#ff9494' : activeColor }}>
          {qualityLabel}
        </span>
      )}
    </span>
  );
};

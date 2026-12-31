import React, { useCallback, useEffect, useRef, useState } from 'react';
import { avatarEndpointUrl, SavedProfile, ServerStatus } from './types';
import { LobbyView } from './components/LobbyView';
import { RoomView } from './components/RoomView';
import { defaultAvatarForName } from './components/Avatars';

function getOrCreateLocalIdentity() {
  let uid = localStorage.getItem('kinosync_uid');
  if (!uid) {
    uid = `u_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
    localStorage.setItem('kinosync_uid', uid);
  }
  const name = localStorage.getItem('kinosync_name') || `Viewer ${uid.slice(-4).toUpperCase()}`;
  const color = localStorage.getItem('kinosync_color') || '#e8a849';
  const storedAvatar = localStorage.getItem('kinosync_avatar');
  const avatarUrl = storedAvatar !== null ? storedAvatar : defaultAvatarForName(name);
  const statusText = localStorage.getItem('kinosync_status') || '';
  return { uid, name, color, avatarUrl, statusText };
}

function parseSlugFromLocation(): string | null {
  const path = window.location.pathname;
  const m = path.match(/^\/r\/([^/]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

export const App: React.FC = () => {
  const initial = getOrCreateLocalIdentity();
  const [userId, setUserId] = useState(initial.uid);
  const [displayName, setDisplayName] = useState(initial.name);
  const [avatarColor, setAvatarColor] = useState(initial.color);
  const [avatarUrl, setAvatarUrl] = useState(initial.avatarUrl);
  const [avatarRev, setAvatarRev] = useState<string | null>(null);
  const [statusText, setStatusText] = useState(initial.statusText);
  const [savedProfiles, setSavedProfiles] = useState<SavedProfile[]>([]);
  const [profileRestored, setProfileRestored] = useState(() => localStorage.getItem('kinosync_name_set') === '1');
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [activeSlug, setActiveSlug] = useState<string | null>(parseSlugFromLocation);
  const [roomPassword, setRoomPassword] = useState<string | undefined>(undefined);
  const saveTimerRef = useRef<number | null>(null);
  const syncedInitialRef = useRef(false);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/status');
      if (res.ok) {
        setStatus((await res.json()) as ServerStatus);
      }
    } catch {
      // ignore transient reconnect
    }
  }, []);

  const fetchSavedProfiles = useCallback(async () => {
    try {
      const res = await fetch('/api/profiles');
      if (res.ok) {
        const d = await res.json();
        if (Array.isArray(d.profiles)) {
          setSavedProfiles(d.profiles as SavedProfile[]);
        }
      }
    } catch {
      // ignore transient offline
    }
  }, []);

  const persistProfileToServer = useCallback(
    (uid: string, name: string, color: string, avatar: string, st: string) => {
      const clean = name.trim();
      if (!clean || clean.startsWith('Viewer ')) return;
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        fetch('/api/profile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user_id: uid,
            display_name: clean,
            avatar_color: color,
            avatar_data_url: avatar.startsWith('data:image/') ? avatar : null,
            status_text: st,
          }),
        })
          .then((r) => r.json())
          .then((d) => {
            if (d.profile?.avatar_rev) setAvatarRev(d.profile.avatar_rev);
            void fetchSavedProfiles();
          })
          .catch(() => {});
      }, 250);
    },
    [fetchSavedProfiles]
  );

  // Only poll /api/status while in the Lobby (ZERO background polling inside live screening rooms!)
  useEffect(() => {
    void fetchStatus();
    void fetchSavedProfiles();
    const onPop = () => setActiveSlug(parseSlugFromLocation());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [fetchStatus, fetchSavedProfiles]);

  useEffect(() => {
    if (activeSlug) return;
    const id = window.setInterval(fetchStatus, 10_000);
    return () => clearInterval(id);
  }, [activeSlug, fetchStatus]);

  useEffect(() => {
    if (!status || syncedInitialRef.current) return;
    syncedInitialRef.current = true;

    const alreadySet = localStorage.getItem('kinosync_name_set') === '1';
    if (alreadySet && !displayName.startsWith('Viewer ')) {
      persistProfileToServer(userId, displayName, avatarColor, avatarUrl, statusText);
      return;
    }

    const query = status.is_host_machine
      ? '/api/profile?host=1'
      : `/api/profile?user_id=${encodeURIComponent(userId)}`;

    fetch(query)
      .then((r) => r.json())
      .then((d) => {
        const prof = d.profile as SavedProfile | null;
        if (prof && prof.display_name && !prof.display_name.startsWith('Viewer ')) {
          setUserId(prof.user_id);
          setDisplayName(prof.display_name);
          setAvatarColor(prof.avatar_color || '#e8a849');
          setAvatarRev(prof.avatar_rev || null);
          const nextAv =
            avatarEndpointUrl(prof.user_id, prof.avatar_rev) || defaultAvatarForName(prof.display_name);
          setAvatarUrl(nextAv);
          setStatusText(prof.status_text || '');
          setProfileRestored(true);
          try {
            localStorage.setItem('kinosync_uid', prof.user_id);
            localStorage.setItem('kinosync_name', prof.display_name);
            localStorage.setItem('kinosync_color', prof.avatar_color || '#e8a849');
            localStorage.setItem('kinosync_status', prof.status_text || '');
            localStorage.setItem('kinosync_name_set', '1');
          } catch {
            // ignore storage errors
          }
        }
      })
      .catch(() => {});
  }, [status, userId, displayName, avatarColor, avatarUrl, statusText, persistProfileToServer]);

  const handleUpdateProfile = (
    name: string,
    color: string,
    nextAvatarUrl?: string,
    nextStatusText?: string
  ) => {
    const resolvedAvatar = nextAvatarUrl !== undefined ? nextAvatarUrl : avatarUrl;
    const resolvedStatus = nextStatusText !== undefined ? nextStatusText : statusText;
    setDisplayName(name);
    setAvatarColor(color);
    setAvatarUrl(resolvedAvatar);
    setStatusText(resolvedStatus);
    if (name.trim() && !name.trim().startsWith('Viewer ')) {
      setProfileRestored(true);
    }
    try {
      localStorage.setItem('kinosync_name', name);
      localStorage.setItem('kinosync_color', color);
      if (resolvedAvatar.startsWith('data:image/') || resolvedAvatar === '') {
        localStorage.setItem('kinosync_avatar', resolvedAvatar);
      }
      localStorage.setItem('kinosync_status', resolvedStatus);
      if (name.trim() && !name.trim().startsWith('Viewer ')) {
        localStorage.setItem('kinosync_name_set', '1');
      }
    } catch {
      // ignore storage quota errors
    }
    persistProfileToServer(userId, name, color, resolvedAvatar, resolvedStatus);
  };

  const handleRestoreProfile = (prof: SavedProfile) => {
    const nextAv =
      avatarEndpointUrl(prof.user_id, prof.avatar_rev) || defaultAvatarForName(prof.display_name);
    const nextSt = prof.status_text || '';
    setUserId(prof.user_id);
    setDisplayName(prof.display_name);
    setAvatarColor(prof.avatar_color || '#e8a849');
    setAvatarRev(prof.avatar_rev || null);
    setAvatarUrl(nextAv);
    setStatusText(nextSt);
    setProfileRestored(true);
    try {
      localStorage.setItem('kinosync_uid', prof.user_id);
      localStorage.setItem('kinosync_name', prof.display_name);
      localStorage.setItem('kinosync_color', prof.avatar_color || '#e8a849');
      localStorage.setItem('kinosync_status', nextSt);
      localStorage.setItem('kinosync_name_set', '1');
    } catch {
      // ignore
    }
  };

  const handleForgetProfile = async (uid: string) => {
    try {
      await fetch(`/api/profiles/${encodeURIComponent(uid)}`, { method: 'DELETE' });
      setSavedProfiles((prev) => prev.filter((p) => p.user_id !== uid));
    } catch {
      // ignore
    }
  };

  const handleEnterRoom = (slug: string, password?: string) => {
    setRoomPassword(password);
    setActiveSlug(slug);
    window.history.pushState({}, '', `/r/${encodeURIComponent(slug)}`);
  };

  const handleExitLobby = () => {
    setActiveSlug(null);
    setRoomPassword(undefined);
    window.history.pushState({}, '', '/');
    void fetchSavedProfiles();
  };

  if (activeSlug) {
    return (
      <RoomView
        slug={activeSlug}
        initialPassword={roomPassword}
        userId={userId}
        displayName={displayName}
        avatarColor={avatarColor}
        avatarUrl={avatarUrl}
        avatarRev={avatarRev}
        statusText={statusText}
        profileRestored={profileRestored}
        savedProfiles={savedProfiles}
        status={status}
        onUpdateProfile={handleUpdateProfile}
        onRestoreProfile={handleRestoreProfile}
        onForgetProfile={handleForgetProfile}
        onExitLobby={handleExitLobby}
      />
    );
  }

  return (
    <LobbyView
      status={status}
      profileName={displayName}
      profileColor={avatarColor}
      profileAvatarUrl={avatarUrl}
      profileAvatarRev={avatarRev}
      profileStatusText={statusText}
      savedProfiles={savedProfiles}
      currentUserId={userId}
      onUpdateProfile={handleUpdateProfile}
      onRestoreProfile={handleRestoreProfile}
      onForgetProfile={handleForgetProfile}
      onEnterRoom={handleEnterRoom}
      onRefreshStatus={() => void fetchStatus()}
    />
  );
};

import React, { useCallback, useEffect, useState } from 'react';
import { ServerStatus } from './types';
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
  const color = localStorage.getItem('kinosync_color') || '#E5A93C';
  const storedAvatar = localStorage.getItem('kinosync_avatar');
  const avatarUrl = storedAvatar !== null ? storedAvatar : defaultAvatarForName(name);
  return { uid, name, color, avatarUrl };
}

function parseSlugFromLocation(): string | null {
  const path = window.location.pathname;
  const m = path.match(/^\/r\/([^/]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

export const App: React.FC = () => {
  const initial = getOrCreateLocalIdentity();
  const [userId] = useState(initial.uid);
  const [displayName, setDisplayName] = useState(initial.name);
  const [avatarColor, setAvatarColor] = useState(initial.color);
  const [avatarUrl, setAvatarUrl] = useState(initial.avatarUrl);
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [activeSlug, setActiveSlug] = useState<string | null>(parseSlugFromLocation);
  const [roomPassword, setRoomPassword] = useState<string | undefined>(undefined);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/status');
      if (res.ok) {
        const d = (await res.json()) as ServerStatus;
        setStatus(d);
      }
    } catch {
      // ignore transient reconnect
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
    const id = window.setInterval(fetchStatus, 8000);
    const onPop = () => setActiveSlug(parseSlugFromLocation());
    window.addEventListener('popstate', onPop);
    return () => {
      clearInterval(id);
      window.removeEventListener('popstate', onPop);
    };
  }, [fetchStatus]);

  const handleUpdateProfile = (name: string, color: string, nextAvatarUrl?: string) => {
    setDisplayName(name);
    setAvatarColor(color);
    localStorage.setItem('kinosync_name', name);
    localStorage.setItem('kinosync_color', color);
    if (nextAvatarUrl !== undefined) {
      setAvatarUrl(nextAvatarUrl);
      try {
        localStorage.setItem('kinosync_avatar', nextAvatarUrl);
      } catch {
        // ignore storage quota errors
      }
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
        status={status}
        onUpdateProfile={handleUpdateProfile}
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
      onUpdateProfile={handleUpdateProfile}
      onEnterRoom={handleEnterRoom}
      onRefreshStatus={() => void fetchStatus()}
    />
  );
};

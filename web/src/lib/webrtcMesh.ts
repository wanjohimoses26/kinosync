/**
 * Hardened WebRTC P2P Mesh Engine:
 * - Semantic track tagging (`track_meta: { trackId, kind: 'camera' | 'screen' }`)
 *   so Screen Share works reliably WITH OR WITHOUT webcam enabled!
 * - Adaptive screen-share bitrate & resolution caps (`saver` 720p15, `crisp` 1080p30, `high` 1080p60)
 * - Perfect Negotiation (polite/impolite glare resolution) + ICE candidate queue + pending renegotiation
 * - Clean resource lifecycle (cached `screenStream`, disconnects `MediaStreamAudioSourceNode`, pauses voice monitor at 0 peers)
 * - Lazy connections (only opens WebRTC peer connections when voice/cam/screen or backup link is active)
 * - 1-seat spatial audio pan = 0 (centered), gesture-safe AudioContext resume
 */

export type ScreenSharePreset = 'saver' | 'crisp' | 'high';

export interface PeerMediaState {
  userId: string;
  stream: MediaStream | null;
  screenStream: MediaStream | null;
  speaking: boolean;
  p2pConnected: boolean;
}

interface PeerConnectionBundle {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  polite: boolean;
  makingOffer: boolean;
  pendingRenegotiate: boolean;
  pendingIce: RTCIceCandidateInit[];
  remoteAvStream: MediaStream;
  remoteScreenStream: MediaStream;
  trackKinds: Map<string, 'camera' | 'screen'>;
  audioEl: HTMLAudioElement;
  sourceNode: MediaStreamAudioSourceNode | null;
  gainNode: GainNode | null;
  pannerNode: StereoPannerNode | null;
  analyser: AnalyserNode | null;
  speaking: boolean;
}

export interface MeshCallbacks {
  sendSignal: (targetUserId: string, signal: unknown) => void;
  onPeerStateChange: (peers: Record<string, PeerMediaState>) => void;
  onP2PMessage: (fromUserId: string, msg: Record<string, unknown>) => void;
  onVoiceActivity: (anyPeerSpeaking: boolean) => void;
}

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
  ],
};

const SCREEN_PRESETS: Record<
  ScreenSharePreset,
  { width: number; height: number; fps: number; maxBitrate: number }
> = {
  saver: { width: 1280, height: 720, fps: 15, maxBitrate: 1_500_000 },
  crisp: { width: 1920, height: 1080, fps: 30, maxBitrate: 4_000_000 },
  high: { width: 1920, height: 1080, fps: 60, maxBitrate: 8_000_000 },
};

export class WebRtcMesh {
  private selfId: string;
  private cb: MeshCallbacks;
  private peers = new Map<string, PeerConnectionBundle>();
  private localAvStream: MediaStream | null = null;
  private localScreenStream: MediaStream | null = null;
  private screenMaxBitrate = SCREEN_PRESETS.crisp.maxBitrate;
  private audioCtx: AudioContext | null = null;
  private spatialEnabled = true;
  private deafened = false;
  private peerVolumes = new Map<string, number>();
  private peerSeatPans = new Map<string, number>();
  private speakingTimer: number | null = null;

  constructor(selfId: string, cb: MeshCallbacks) {
    this.selfId = selfId;
    this.cb = cb;
  }

  private ensureAudioCtx(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.audioCtx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctor) this.audioCtx = new Ctor();
    }
    if (this.audioCtx?.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  /** Call once on user gesture so spatial WebAudio output is never permanently silenced. */
  resumeAudio(): void {
    if (this.audioCtx?.state === 'suspended') {
      this.audioCtx
        .resume()
        .then(() => {
          for (const [uid, b] of this.peers) {
            this.applyPeerVolume(uid, b);
          }
        })
        .catch(() => {});
    }
    for (const b of this.peers.values()) {
      b.audioEl.play().catch(() => {});
    }
  }

  getLocalStream(): MediaStream | null {
    return this.localAvStream;
  }

  getLocalScreenStream(): MediaStream | null {
    return this.localScreenStream;
  }

  hasLocalMediaActive(): boolean {
    const hasMic = Boolean(this.localAvStream?.getAudioTracks().some((t) => t.enabled && t.readyState === 'live'));
    const hasCam = Boolean(this.localAvStream?.getVideoTracks().some((t) => t.readyState === 'live'));
    const hasScreen = Boolean(this.localScreenStream?.getTracks().some((t) => t.readyState === 'live'));
    return hasMic || hasCam || hasScreen;
  }

  async enableMicrophone(enabled: boolean, deviceId?: string): Promise<MediaStream | null> {
    this.resumeAudio();
    if (!enabled) {
      this.localAvStream?.getAudioTracks().forEach((t) => {
        t.enabled = false;
      });
      return this.localAvStream;
    }

    if (this.localAvStream && this.localAvStream.getAudioTracks().length > 0 && !deviceId) {
      this.localAvStream.getAudioTracks().forEach((t) => {
        t.enabled = true;
      });
      return this.localAvStream;
    }

    const audioStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    const newTrack = audioStream.getAudioTracks()[0];
    if (!this.localAvStream) {
      this.localAvStream = new MediaStream([newTrack]);
    } else {
      this.localAvStream.getAudioTracks().forEach((t) => {
        t.stop();
        this.localAvStream?.removeTrack(t);
      });
      this.localAvStream.addTrack(newTrack);
    }

    await this.syncLocalTracksToPeers();
    return this.localAvStream;
  }

  async enableCamera(enabled: boolean, deviceId?: string): Promise<MediaStream | null> {
    this.resumeAudio();
    if (!enabled) {
      this.localAvStream?.getVideoTracks().forEach((t) => {
        t.stop();
        this.localAvStream?.removeTrack(t);
      });
      await this.syncLocalTracksToPeers();
      return this.localAvStream;
    }

    const videoStream = await navigator.mediaDevices.getUserMedia({
      video: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        width: { ideal: 640 },
        height: { ideal: 360 },
        frameRate: { ideal: 24 },
      },
      audio: false,
    });

    const newTrack = videoStream.getVideoTracks()[0];
    if (!this.localAvStream) {
      this.localAvStream = new MediaStream([newTrack]);
    } else {
      this.localAvStream.getVideoTracks().forEach((t) => {
        t.stop();
        this.localAvStream?.removeTrack(t);
      });
      this.localAvStream.addTrack(newTrack);
    }

    await this.syncLocalTracksToPeers();
    return this.localAvStream;
  }

  async startScreenShare(preset: ScreenSharePreset = 'crisp'): Promise<MediaStream> {
    this.resumeAudio();
    this.stopScreenShare();
    const spec = SCREEN_PRESETS[preset];
    this.screenMaxBitrate = spec.maxBitrate;

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: spec.width, max: spec.width },
        height: { ideal: spec.height, max: spec.height },
        frameRate: { ideal: spec.fps, max: spec.fps },
      },
      audio: true,
    });
    this.localScreenStream = stream;
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      this.stopScreenShare();
    });
    await this.syncLocalTracksToPeers();
    return stream;
  }

  stopScreenShare(): void {
    if (!this.localScreenStream) return;
    this.localScreenStream.getTracks().forEach((t) => t.stop());
    this.localScreenStream = null;
    void this.syncLocalTracksToPeers();
  }

  setSpatialEnabled(enabled: boolean): void {
    this.spatialEnabled = enabled;
    for (const [uid, b] of this.peers) {
      if (b.pannerNode && this.audioCtx) {
        const pan = enabled ? (this.peerSeatPans.get(uid) ?? 0) : 0;
        b.pannerNode.pan.setTargetAtTime(pan, this.audioCtx.currentTime, 0.08);
      }
    }
  }

  setDeafened(deafened: boolean): void {
    this.deafened = deafened;
    for (const [uid, b] of this.peers) {
      this.applyPeerVolume(uid, b);
    }
  }

  setPeerVolume(userId: string, volume0to2: number): void {
    this.peerVolumes.set(userId, Math.max(0, Math.min(2, volume0to2)));
    const b = this.peers.get(userId);
    if (b) this.applyPeerVolume(userId, b);
  }

  updateSeatPans(seatPositions: Record<string, number>, totalSeats: number): void {
    for (const [uid, seatIdx] of Object.entries(seatPositions)) {
      // Fix 1-seat bug: center audio cleanly when totalSeats <= 1!
      const pan =
        totalSeats <= 1
          ? 0
          : Math.max(-0.55, Math.min(0.55, ((seatIdx / (totalSeats - 1)) * 2 - 1) * 0.55));
      this.peerSeatPans.set(uid, pan);
      const b = this.peers.get(uid);
      if (b?.pannerNode && this.audioCtx) {
        b.pannerNode.pan.setTargetAtTime(this.spatialEnabled ? pan : 0, this.audioCtx.currentTime, 0.1);
      }
    }
  }

  private applyPeerVolume(userId: string, b: PeerConnectionBundle): void {
    const vol = this.deafened ? 0 : (this.peerVolumes.get(userId) ?? 1.0);
    if (b.gainNode && this.audioCtx && this.audioCtx.state === 'running') {
      b.gainNode.gain.setTargetAtTime(vol, this.audioCtx.currentTime, 0.05);
      b.audioEl.muted = true;
    } else {
      b.audioEl.muted = this.deafened;
      b.audioEl.volume = Math.min(1, vol);
    }
  }

  async connectToPeer(remoteUserId: string, initiator: boolean): Promise<void> {
    if (remoteUserId === this.selfId) return;
    const bundle = this.ensurePeer(remoteUserId);
    this.ensureVoiceMonitor();

    if (initiator) {
      if (!bundle.dc) {
        const dc = bundle.pc.createDataChannel('sync-control', { ordered: true });
        this.wireDataChannel(remoteUserId, bundle, dc);
      }
      this.sendLocalTrackMetadata(remoteUserId);
      await this.renegotiate(remoteUserId, bundle);
    }
  }

  disconnectPeer(remoteUserId: string): void {
    const b = this.peers.get(remoteUserId);
    if (!b) return;
    try {
      b.dc?.close();
      b.pc.close();
      b.audioEl.srcObject = null;
      b.sourceNode?.disconnect();
      b.gainNode?.disconnect();
      b.pannerNode?.disconnect();
      b.analyser?.disconnect();
    } catch {
      // ignore
    }
    this.peers.delete(remoteUserId);
    if (this.peers.size === 0 && this.speakingTimer !== null) {
      clearInterval(this.speakingTimer);
      this.speakingTimer = null;
    }
    this.emitState();
  }

  broadcastP2P(msg: Record<string, unknown>): boolean {
    const payload = JSON.stringify(msg);
    let sentAny = false;
    for (const b of this.peers.values()) {
      if (b.dc && b.dc.readyState === 'open') {
        try {
          b.dc.send(payload);
          sentAny = true;
        } catch {
          // ignore
        }
      }
    }
    return sentAny;
  }

  hasOpenP2PChannel(): boolean {
    for (const b of this.peers.values()) {
      if (b.dc && b.dc.readyState === 'open') return true;
    }
    return false;
  }

  private sendLocalTrackMetadata(targetUserId: string): void {
    const tracks: Record<string, 'camera' | 'screen'> = {};
    this.localAvStream?.getVideoTracks().forEach((t) => {
      tracks[t.id] = 'camera';
    });
    this.localScreenStream?.getVideoTracks().forEach((t) => {
      tracks[t.id] = 'screen';
    });
    if (Object.keys(tracks).length > 0) {
      this.cb.sendSignal(targetUserId, { kind: 'track_meta', tracks });
    }
  }

  private classifyAndRouteVideoTrack(bundle: PeerConnectionBundle, track: MediaStreamTrack): void {
    const kind = bundle.trackKinds.get(track.id) || 'camera';
    const targetStream = kind === 'screen' ? bundle.remoteScreenStream : bundle.remoteAvStream;
    const otherStream = kind === 'screen' ? bundle.remoteAvStream : bundle.remoteScreenStream;

    if (otherStream.getTracks().some((t) => t.id === track.id)) {
      otherStream.removeTrack(track);
    }
    if (!targetStream.getTracks().some((t) => t.id === track.id)) {
      targetStream.addTrack(track);
    }
  }

  async handleSignal(fromUserId: string, signal: Record<string, unknown>): Promise<void> {
    if (fromUserId === this.selfId) return;
    const bundle = this.ensurePeer(fromUserId);
    this.ensureVoiceMonitor();
    const kind = signal.kind as string;

    try {
      if (kind === 'track_meta' && signal.tracks && typeof signal.tracks === 'object') {
        const map = signal.tracks as Record<string, 'camera' | 'screen'>;
        let reclassified = false;
        for (const [tid, tkind] of Object.entries(map)) {
          if (tkind === 'camera' || tkind === 'screen') {
            bundle.trackKinds.set(tid, tkind);
            const allTracks = [
              ...bundle.remoteAvStream.getVideoTracks(),
              ...bundle.remoteScreenStream.getVideoTracks(),
            ];
            const found = allTracks.find((t) => t.id === tid);
            if (found) {
              this.classifyAndRouteVideoTrack(bundle, found);
              reclassified = true;
            }
          }
        }
        if (reclassified) this.emitState();
        return;
      }

      if (kind === 'offer') {
        // Perfect Negotiation glare handling
        const offerCollision = bundle.makingOffer || bundle.pc.signalingState !== 'stable';
        if (offerCollision && !bundle.polite) {
          return;
        }
        if (offerCollision && bundle.polite) {
          await bundle.pc.setLocalDescription({ type: 'rollback' });
        }
        await bundle.pc.setRemoteDescription(
          new RTCSessionDescription(signal.sdp as RTCSessionDescriptionInit)
        );
        await this.flushPendingIce(bundle);
        this.attachLocalTracks(bundle);
        this.sendLocalTrackMetadata(fromUserId);
        const answer = await bundle.pc.createAnswer();
        await bundle.pc.setLocalDescription(answer);
        this.cb.sendSignal(fromUserId, { kind: 'answer', sdp: bundle.pc.localDescription });
      } else if (kind === 'answer') {
        if (bundle.pc.signalingState === 'have-local-offer') {
          await bundle.pc.setRemoteDescription(
            new RTCSessionDescription(signal.sdp as RTCSessionDescriptionInit)
          );
          await this.flushPendingIce(bundle);
          if (bundle.pendingRenegotiate) {
            bundle.pendingRenegotiate = false;
            await this.renegotiate(fromUserId, bundle);
          }
        }
      } else if (kind === 'ice' && signal.candidate) {
        const cand = signal.candidate as RTCIceCandidateInit;
        if (bundle.pc.remoteDescription) {
          await bundle.pc.addIceCandidate(new RTCIceCandidate(cand));
        } else {
          bundle.pendingIce.push(cand);
        }
      }
    } catch {
      // Ignore transient signaling races on rapid reconnects
    }
  }

  private async flushPendingIce(bundle: PeerConnectionBundle): Promise<void> {
    while (bundle.pendingIce.length > 0) {
      const next = bundle.pendingIce.shift()!;
      try {
        await bundle.pc.addIceCandidate(new RTCIceCandidate(next));
      } catch {
        // ignore stale candidate
      }
    }
  }

  private ensurePeer(remoteUserId: string): PeerConnectionBundle {
    const existing = this.peers.get(remoteUserId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(ICE_CONFIG);
    const remoteAvStream = new MediaStream();
    const remoteScreenStream = new MediaStream();
    const audioEl = new Audio();
    audioEl.autoplay = true;
    audioEl.srcObject = remoteAvStream;

    const bundle: PeerConnectionBundle = {
      pc,
      dc: null,
      polite: this.selfId < remoteUserId,
      makingOffer: false,
      pendingRenegotiate: false,
      pendingIce: [],
      remoteAvStream,
      remoteScreenStream,
      trackKinds: new Map(),
      audioEl,
      sourceNode: null,
      gainNode: null,
      pannerNode: null,
      analyser: null,
      speaking: false,
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.cb.sendSignal(remoteUserId, { kind: 'ice', candidate: ev.candidate });
      }
    };

    pc.ondatachannel = (ev) => {
      this.wireDataChannel(remoteUserId, bundle, ev.channel);
    };

    pc.ontrack = (ev) => {
      const track = ev.track;
      track.onended = () => {
        bundle.remoteAvStream.removeTrack(track);
        bundle.remoteScreenStream.removeTrack(track);
        this.emitState();
      };

      if (track.kind === 'video') {
        this.classifyAndRouteVideoTrack(bundle, track);
      } else if (track.kind === 'audio') {
        if (!bundle.remoteAvStream.getTracks().some((t) => t.id === track.id)) {
          bundle.remoteAvStream.addTrack(track);
        }
        if (!bundle.gainNode) {
          this.setupSpatialAudioPipeline(remoteUserId, bundle);
        }
        bundle.audioEl.play().catch(() => {});
      }
      this.emitState();
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.emitState();
      }
    };

    this.attachLocalTracks(bundle);
    this.peers.set(remoteUserId, bundle);
    this.emitState();
    return bundle;
  }

  private setupSpatialAudioPipeline(userId: string, bundle: PeerConnectionBundle): void {
    const ctx = this.ensureAudioCtx();
    if (!ctx) return;
    try {
      const source = ctx.createMediaStreamSource(bundle.remoteAvStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const gain = ctx.createGain();
      const panner = ctx.createStereoPanner();
      panner.pan.value = this.spatialEnabled ? (this.peerSeatPans.get(userId) ?? 0) : 0;
      source.connect(analyser).connect(gain).connect(panner).connect(ctx.destination);
      bundle.sourceNode = source;
      bundle.analyser = analyser;
      bundle.gainNode = gain;
      bundle.pannerNode = panner;
      this.applyPeerVolume(userId, bundle);
    } catch {
      // Fallback to direct Audio element
    }
  }

  private wireDataChannel(remoteUserId: string, bundle: PeerConnectionBundle, dc: RTCDataChannel): void {
    bundle.dc = dc;
    dc.onopen = () => this.emitState();
    dc.onclose = () => this.emitState();
    dc.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
        this.cb.onP2PMessage(remoteUserId, parsed);
      } catch {
        // ignore
      }
    };
  }

  private attachLocalTracks(bundle: PeerConnectionBundle): void {
    const existingIds = new Set(
      bundle.pc
        .getSenders()
        .map((s) => s.track?.id)
        .filter(Boolean) as string[]
    );
    const streams = [this.localAvStream, this.localScreenStream].filter(Boolean) as MediaStream[];
    for (const s of streams) {
      for (const track of s.getTracks()) {
        if (!existingIds.has(track.id)) {
          const sender = bundle.pc.addTrack(track, s);
          if (s === this.localScreenStream && track.kind === 'video') {
            this.applySenderBitrateCap(sender, this.screenMaxBitrate);
          }
        }
      }
    }
  }

  private applySenderBitrateCap(sender: RTCRtpSender, maxBitrate: number): void {
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = maxBitrate;
      void sender.setParameters(params).catch(() => {});
    } catch {
      // ignore unsupported browsers
    }
  }

  private async syncLocalTracksToPeers(): Promise<void> {
    for (const [uid, bundle] of this.peers) {
      const activeIds = new Set<string>();
      [this.localAvStream, this.localScreenStream].forEach((s) => {
        s?.getTracks().forEach((t) => activeIds.add(t.id));
      });
      for (const sender of bundle.pc.getSenders()) {
        if (sender.track && !activeIds.has(sender.track.id)) {
          try {
            bundle.pc.removeTrack(sender);
          } catch {
            // ignore
          }
        }
      }
      this.attachLocalTracks(bundle);
      this.sendLocalTrackMetadata(uid);
      await this.renegotiate(uid, bundle);
    }
  }

  private async renegotiate(remoteUserId: string, bundle: PeerConnectionBundle): Promise<void> {
    if (bundle.pc.signalingState !== 'stable') {
      bundle.pendingRenegotiate = true;
      return;
    }
    try {
      bundle.makingOffer = true;
      const offer = await bundle.pc.createOffer();
      await bundle.pc.setLocalDescription(offer);
      this.cb.sendSignal(remoteUserId, { kind: 'offer', sdp: bundle.pc.localDescription });
    } catch {
      // ignore
    } finally {
      bundle.makingOffer = false;
    }
  }

  private ensureVoiceMonitor(): void {
    if (this.speakingTimer !== null) return;
    const buf = new Uint8Array(64);
    this.speakingTimer = window.setInterval(() => {
      let changed = false;
      let anySpeaking = false;
      for (const b of this.peers.values()) {
        if (!b.analyser) continue;
        b.analyser.getByteFrequencyData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i];
        const nowSpeaking = sum / buf.length > 18;
        if (nowSpeaking) anySpeaking = true;
        if (nowSpeaking !== b.speaking) {
          b.speaking = nowSpeaking;
          changed = true;
        }
      }
      this.cb.onVoiceActivity(anySpeaking);
      if (changed) this.emitState();
    }, 200);
  }

  private emitState(): void {
    const map: Record<string, PeerMediaState> = {};
    for (const [uid, b] of this.peers) {
      const hasScreen = b.remoteScreenStream.getVideoTracks().some((t) => t.readyState === 'live');
      map[uid] = {
        userId: uid,
        stream: b.remoteAvStream,
        screenStream: hasScreen ? b.remoteScreenStream : null,
        speaking: b.speaking,
        p2pConnected: b.dc?.readyState === 'open',
      };
    }
    this.cb.onPeerStateChange(map);
  }

  dispose(): void {
    if (this.speakingTimer !== null) {
      clearInterval(this.speakingTimer);
      this.speakingTimer = null;
    }
    for (const uid of Array.from(this.peers.keys())) {
      this.disconnectPeer(uid);
    }
    this.localAvStream?.getTracks().forEach((t) => t.stop());
    this.localScreenStream?.getTracks().forEach((t) => t.stop());
    this.localAvStream = null;
    this.localScreenStream = null;
    this.audioCtx?.close().catch(() => {});
    this.audioCtx = null;
  }
}

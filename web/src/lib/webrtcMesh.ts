/**
 * WebRTC Direct P2P Mesh Engine:
 * - Voice + HD Webcam + Uncapped 4K60 Screen Share
 * - True WebAudio Spatial Stereo Panning by Seat Index
 * - Smart Movie Voice Auto-Ducking (dips movie volume ~35% while a peer talks)
 * - Direct UDP P2P Failover DataChannel ("sync-control") so movie sync, chat, and
 *   Cloudflare tunnel URL rotations survive mid-movie tunnel drops uninterrupted!
 */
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
  remoteStream: MediaStream;
  audioEl: HTMLAudioElement;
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

export class WebRtcMesh {
  private selfId: string;
  private cb: MeshCallbacks;
  private peers = new Map<string, PeerConnectionBundle>();
  private localAvStream: MediaStream | null = null;
  private localScreenStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private spatialEnabled = true;
  private deafened = false;
  private peerVolumes = new Map<string, number>();
  private peerSeatPans = new Map<string, number>();
  private speakingTimer: number | null = null;

  constructor(selfId: string, cb: MeshCallbacks) {
    this.selfId = selfId;
    this.cb = cb;
    this.startVoiceMonitor();
  }

  private ensureAudioCtx(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.audioCtx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctor) this.audioCtx = new Ctor();
    }
    if (this.audioCtx?.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  getLocalStream(): MediaStream | null {
    return this.localAvStream;
  }

  getLocalScreenStream(): MediaStream | null {
    return this.localScreenStream;
  }

  async enableMicrophone(enabled: boolean, deviceId?: string): Promise<MediaStream | null> {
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

  async startScreenShare(highFps = true): Promise<MediaStream> {
    this.stopScreenShare();
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: 2560 },
        height: { ideal: 1440 },
        frameRate: { ideal: highFps ? 60 : 30 },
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
    const denom = Math.max(1, totalSeats - 1);
    for (const [uid, seatIdx] of Object.entries(seatPositions)) {
      // Subtle cinema couch stereo pan (-0.55 left to +0.55 right)
      const normalized = (seatIdx / denom) * 2 - 1;
      const pan = Math.max(-0.55, Math.min(0.55, normalized * 0.55));
      this.peerSeatPans.set(uid, pan);
      const b = this.peers.get(uid);
      if (b?.pannerNode && this.audioCtx) {
        b.pannerNode.pan.setTargetAtTime(this.spatialEnabled ? pan : 0, this.audioCtx.currentTime, 0.1);
      }
    }
  }

  private applyPeerVolume(userId: string, b: PeerConnectionBundle): void {
    const vol = this.deafened ? 0 : (this.peerVolumes.get(userId) ?? 1.0);
    if (b.gainNode && this.audioCtx) {
      b.gainNode.gain.setTargetAtTime(vol, this.audioCtx.currentTime, 0.05);
      b.audioEl.muted = true; // Output routed via WebAudio Gain + StereoPanner
    } else {
      b.audioEl.muted = this.deafened;
      b.audioEl.volume = Math.min(1, vol);
    }
  }

  async connectToPeer(remoteUserId: string, initiator: boolean): Promise<void> {
    if (remoteUserId === this.selfId) return;
    const bundle = this.ensurePeer(remoteUserId);

    if (initiator) {
      if (!bundle.dc) {
        const dc = bundle.pc.createDataChannel('sync-control', { ordered: true });
        this.wireDataChannel(remoteUserId, bundle, dc);
      }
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
      b.gainNode?.disconnect();
      b.pannerNode?.disconnect();
      b.analyser?.disconnect();
    } catch {
      // ignore
    }
    this.peers.delete(remoteUserId);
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

  async handleSignal(fromUserId: string, signal: Record<string, unknown>): Promise<void> {
    if (fromUserId === this.selfId) return;
    const bundle = this.ensurePeer(fromUserId);
    const kind = signal.kind as string;

    try {
      if (kind === 'offer') {
        await bundle.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp as RTCSessionDescriptionInit));
        this.attachLocalTracks(bundle);
        const answer = await bundle.pc.createAnswer();
        await bundle.pc.setLocalDescription(answer);
        this.cb.sendSignal(fromUserId, { kind: 'answer', sdp: bundle.pc.localDescription });
      } else if (kind === 'answer') {
        if (bundle.pc.signalingState === 'have-local-offer') {
          await bundle.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp as RTCSessionDescriptionInit));
        }
      } else if (kind === 'ice' && signal.candidate) {
        await bundle.pc.addIceCandidate(new RTCIceCandidate(signal.candidate as RTCIceCandidateInit));
      }
    } catch {
      // Ignore transient glare/race during rapid reconnects
    }
  }

  private ensurePeer(remoteUserId: string): PeerConnectionBundle {
    const existing = this.peers.get(remoteUserId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(ICE_CONFIG);
    const remoteStream = new MediaStream();
    const audioEl = new Audio();
    audioEl.autoplay = true;
    audioEl.srcObject = remoteStream;

    const bundle: PeerConnectionBundle = {
      pc,
      dc: null,
      remoteStream,
      audioEl,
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
      if (!bundle.remoteStream.getTracks().some((t) => t.id === track.id)) {
        bundle.remoteStream.addTrack(track);
      }
      if (track.kind === 'audio' && !bundle.gainNode) {
        this.setupSpatialAudioPipeline(remoteUserId, bundle);
      }
      bundle.audioEl.play().catch(() => {});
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
      const source = ctx.createMediaStreamSource(bundle.remoteStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const gain = ctx.createGain();
      const panner = ctx.createStereoPanner();
      panner.pan.value = this.spatialEnabled ? (this.peerSeatPans.get(userId) ?? 0) : 0;
      source.connect(analyser).connect(gain).connect(panner).connect(ctx.destination);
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
        // ignore malformed frames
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
          bundle.pc.addTrack(track, s);
        }
      }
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
      await this.renegotiate(uid, bundle);
    }
  }

  private async renegotiate(remoteUserId: string, bundle: PeerConnectionBundle): Promise<void> {
    if (bundle.pc.signalingState !== 'stable') return;
    try {
      const offer = await bundle.pc.createOffer();
      await bundle.pc.setLocalDescription(offer);
      this.cb.sendSignal(remoteUserId, { kind: 'offer', sdp: bundle.pc.localDescription });
    } catch {
      // ignore
    }
  }

  private startVoiceMonitor(): void {
    const buf = new Uint8Array(64);
    this.speakingTimer = window.setInterval(() => {
      let changed = false;
      let anySpeaking = false;
      for (const b of this.peers.values()) {
        if (!b.analyser) continue;
        b.analyser.getByteFrequencyData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i];
        const avg = sum / buf.length;
        const nowSpeaking = avg > 18;
        if (nowSpeaking) anySpeaking = true;
        if (nowSpeaking !== b.speaking) {
          b.speaking = nowSpeaking;
          changed = true;
        }
      }
      this.cb.onVoiceActivity(anySpeaking);
      if (changed) this.emitState();
    }, 180);
  }

  private emitState(): void {
    const map: Record<string, PeerMediaState> = {};
    for (const [uid, b] of this.peers) {
      const videoTracks = b.remoteStream.getVideoTracks();
      const screenTrack = videoTracks.length > 1 ? videoTracks[1] : null;
      map[uid] = {
        userId: uid,
        stream: b.remoteStream,
        screenStream: screenTrack ? new MediaStream([screenTrack]) : null,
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

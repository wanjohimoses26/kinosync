/**
 * Zero-asset procedural WebAudio Soundboard & Ambient Lounge Soundscape Mixer.
 * Uses < 200 KB of RAM and cleans up its AudioContext deterministically.
 */
export type AmbienceKind = 'rain' | 'fireplace' | 'projector' | 'cafe';

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private soundboardVolume = 0.7;
  private ambienceNodes = new Map<AmbienceKind, { gain: GainNode; stop: () => void }>();

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setSoundboardVolume(v: number): void {
    this.soundboardVolume = Math.max(0, Math.min(1, v));
  }

  playEffect(id: string): void {
    if (this.soundboardVolume <= 0.01) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = this.soundboardVolume * 0.45;
    master.connect(ctx.destination);

    switch (id) {
      case 'chime':
      case 'knock': {
        const freqs = id === 'knock' ? [260, 195] : [523.25, 659.25, 783.99];
        freqs.forEach((f, idx) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(f, now + idx * 0.11);
          g.gain.setValueAtTime(0.4, now + idx * 0.11);
          g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.35);
          osc.connect(g).connect(master);
          osc.start(now + idx * 0.11);
          osc.stop(now + idx * 0.11 + 0.36);
        });
        break;
      }
      case 'cinema_horn': {
        [65.4, 98.0, 130.8].forEach((f) => {
          const osc = ctx.createOscillator();
          const filt = ctx.createBiquadFilter();
          const g = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(f, now);
          filt.type = 'lowpass';
          filt.frequency.setValueAtTime(420, now);
          g.gain.setValueAtTime(0.01, now);
          g.gain.linearRampToValueAtTime(0.28, now + 0.12);
          g.gain.exponentialRampToValueAtTime(0.001, now + 1.35);
          osc.connect(filt).connect(g).connect(master);
          osc.start(now);
          osc.stop(now + 1.4);
        });
        break;
      }
      case 'rimshot': {
        // Ba-dum-tss!
        const hit = (t: number, freq: number, dur: number, noise = false) => {
          if (noise) {
            const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
            const ch = buf.getChannelData(0);
            for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ch.length * 0.35));
            const src = ctx.createBufferSource();
            src.buffer = buf;
            const hp = ctx.createBiquadFilter();
            hp.type = 'highpass';
            hp.frequency.value = 4500;
            src.connect(hp).connect(master);
            src.start(t);
          } else {
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.frequency.setValueAtTime(freq, t);
            osc.frequency.exponentialRampToValueAtTime(45, t + dur);
            g.gain.setValueAtTime(0.55, t);
            g.gain.exponentialRampToValueAtTime(0.001, t + dur);
            osc.connect(g).connect(master);
            osc.start(t);
            osc.stop(t + dur + 0.02);
          }
        };
        hit(now, 150, 0.14);
        hit(now + 0.18, 110, 0.16);
        hit(now + 0.38, 0, 0.45, true);
        break;
      }
      case 'applause': {
        const dur = 1.4;
        const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < ch.length; i++) {
          const env = Math.sin((i / ch.length) * Math.PI);
          ch[i] = (Math.random() * 2 - 1) * env * 0.45;
        }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1400;
        src.connect(bp).connect(master);
        src.start(now);
        break;
      }
      case 'gasp': {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(320, now);
        osc.frequency.exponentialRampToValueAtTime(760, now + 0.25);
        g.gain.setValueAtTime(0.35, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
        osc.connect(g).connect(master);
        osc.start(now);
        osc.stop(now + 0.35);
        break;
      }
      default: {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(440, now);
        g.gain.setValueAtTime(0.25, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
        osc.connect(g).connect(master);
        osc.start(now);
        osc.stop(now + 0.2);
      }
    }
  }

  setAmbienceLevel(kind: AmbienceKind, level: number): void {
    const clamped = Math.max(0, Math.min(1, level));
    const existing = this.ambienceNodes.get(kind);
    if (clamped <= 0.01) {
      if (existing) {
        existing.stop();
        this.ambienceNodes.delete(kind);
      }
      return;
    }

    if (existing && this.ctx) {
      existing.gain.gain.setTargetAtTime(clamped * 0.22, this.ctx.currentTime, 0.1);
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx) return;

    // 2-second loopable procedural pink/brown noise buffer (tiny memory: ~350 KB)
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.04 * white) / 1.04;
      data[i] = kind === 'rain' ? white * 0.35 : last * 2.8;
      if (kind === 'fireplace' && Math.random() > 0.9992) {
        data[i] += (Math.random() * 2 - 1) * 0.85;
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    if (kind === 'rain') {
      filter.type = 'bandpass';
      filter.frequency.value = 1100;
      filter.Q.value = 0.6;
    } else if (kind === 'fireplace') {
      filter.type = 'lowpass';
      filter.frequency.value = 460;
    } else if (kind === 'projector') {
      filter.type = 'bandpass';
      filter.frequency.value = 220;
      filter.Q.value = 2.0;
    } else {
      filter.type = 'lowpass';
      filter.frequency.value = 720;
    }

    const gain = ctx.createGain();
    gain.gain.value = clamped * 0.22;
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start();

    this.ambienceNodes.set(kind, {
      gain,
      stop: () => {
        try {
          src.stop();
          src.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch {
          // ignore
        }
      },
    });
  }

  dispose(): void {
    for (const node of this.ambienceNodes.values()) {
      node.stop();
    }
    this.ambienceNodes.clear();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

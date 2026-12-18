/**
 * Zero-asset procedural WebAudio Soundboard & Ambient Lounge Soundscape Mixer.
 * Unlocks reliably on first user gesture (desktop + iOS/Android) and awaits
 * AudioContext.resume() before scheduling nodes so sound effects NEVER fail silently.
 */
export type AmbienceKind = 'rain' | 'fireplace' | 'projector' | 'cafe';

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private soundboardVolume = 0.85;
  private ambienceNodes = new Map<AmbienceKind, { gain: GainNode; stop: () => void }>();

  private getOrCreateContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor();
    }
    return this.ctx;
  }

  /** Call inside any pointerdown/click/keydown handler to unlock WebAudio on all browsers. */
  unlock(): void {
    const ctx = this.getOrCreateContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    try {
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // ignore
    }
  }

  private async ensureRunningContext(): Promise<AudioContext | null> {
    const ctx = this.getOrCreateContext();
    if (!ctx) return null;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // ignore autoplay restriction if triggered purely remotely before first click
      }
    }
    return ctx;
  }

  setSoundboardVolume(v: number): void {
    this.soundboardVolume = Math.max(0, Math.min(1, v));
  }

  playEffect(id: string): void {
    void this.playEffectAsync(id);
  }

  private async playEffectAsync(id: string): Promise<void> {
    if (this.soundboardVolume <= 0.01) return;
    const ctx = await this.ensureRunningContext();
    if (!ctx || ctx.state !== 'running') return;

    const now = ctx.currentTime + 0.01;
    const master = ctx.createGain();
    master.gain.setValueAtTime(this.soundboardVolume * 0.78, now);
    master.connect(ctx.destination);

    switch (id) {
      case 'chime': {
        // Warm cinema curtain 3-note major chime
        [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
          const t = now + idx * 0.11;
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(f, t);
          g.gain.setValueAtTime(0.001, t);
          g.gain.linearRampToValueAtTime(0.45, t + 0.015);
          g.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
          osc.connect(g).connect(master);
          osc.start(t);
          osc.stop(t + 0.58);
        });
        break;
      }
      case 'knock': {
        // Realistic 3-tap hollow wood door knock
        [0, 0.18, 0.36].forEach((offset, idx) => {
          const t = now + offset;
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(idx === 2 ? 210 : 185, t);
          osc.frequency.exponentialRampToValueAtTime(68, t + 0.09);
          g.gain.setValueAtTime(0.85, t);
          g.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
          osc.connect(g).connect(master);
          osc.start(t);
          osc.stop(t + 0.12);
        });
        break;
      }
      case 'cinema_horn': {
        // Deep Inception-style trailer brass swell
        [55.0, 82.4, 110.0, 164.8].forEach((f) => {
          const osc = ctx.createOscillator();
          const filt = ctx.createBiquadFilter();
          const g = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(f, now);
          filt.type = 'lowpass';
          filt.frequency.setValueAtTime(220, now);
          filt.frequency.linearRampToValueAtTime(780, now + 0.25);
          filt.frequency.exponentialRampToValueAtTime(180, now + 1.45);
          g.gain.setValueAtTime(0.005, now);
          g.gain.linearRampToValueAtTime(0.32, now + 0.12);
          g.gain.exponentialRampToValueAtTime(0.001, now + 1.55);
          osc.connect(filt).connect(g).connect(master);
          osc.start(now);
          osc.stop(now + 1.6);
        });
        break;
      }
      case 'airhorn': {
        // Iconic triple-burst hype airhorn (BWAH-BWAH-BWAAAAH!)
        const bursts = [
          [0, 0.13],
          [0.18, 0.13],
          [0.36, 0.55],
        ];
        bursts.forEach(([startOff, dur]) => {
          const t = now + startOff;
          [392, 466.16, 587.33].forEach((f) => {
            const osc = ctx.createOscillator();
            const filt = ctx.createBiquadFilter();
            const g = ctx.createGain();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(f * 0.96, t);
            osc.frequency.linearRampToValueAtTime(f, t + 0.03);
            filt.type = 'bandpass';
            filt.frequency.value = 1100;
            filt.Q.value = 1.4;
            g.gain.setValueAtTime(0.01, t);
            g.gain.linearRampToValueAtTime(0.35, t + 0.02);
            g.gain.setValueAtTime(0.32, t + dur - 0.03);
            g.gain.exponentialRampToValueAtTime(0.001, t + dur);
            osc.connect(filt).connect(g).connect(master);
            osc.start(t);
            osc.stop(t + dur + 0.02);
          });
        });
        break;
      }
      case 'rimshot': {
        // Punchy Ba-Dum-Tss!
        const hit = (t: number, freq: number, dur: number, noise = false) => {
          if (noise) {
            const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
            const ch = buf.getChannelData(0);
            for (let i = 0; i < ch.length; i++) {
              ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ch.length * 0.32));
            }
            const src = ctx.createBufferSource();
            src.buffer = buf;
            const hp = ctx.createBiquadFilter();
            hp.type = 'highpass';
            hp.frequency.value = 4200;
            const g = ctx.createGain();
            g.gain.value = 0.7;
            src.connect(hp).connect(g).connect(master);
            src.start(t);
          } else {
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(freq, t);
            osc.frequency.exponentialRampToValueAtTime(48, t + dur);
            g.gain.setValueAtTime(0.8, t);
            g.gain.exponentialRampToValueAtTime(0.001, t + dur);
            osc.connect(g).connect(master);
            osc.start(t);
            osc.stop(t + dur + 0.02);
          }
        };
        hit(now, 175, 0.14);
        hit(now + 0.17, 125, 0.16);
        hit(now + 0.35, 0, 0.55, true);
        break;
      }
      case 'applause': {
        // Multi-clap crowd applause
        for (let clap = 0; clap < 14; clap++) {
          const t = now + clap * 0.085 + Math.random() * 0.03;
          const dur = 0.09;
          const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
          const ch = buf.getChannelData(0);
          for (let i = 0; i < ch.length; i++) {
            ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ch.length * 0.25));
          }
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = 1100 + Math.random() * 900;
          bp.Q.value = 1.2;
          const g = ctx.createGain();
          g.gain.value = 0.45 * Math.sin(((clap + 1) / 15) * Math.PI);
          src.connect(bp).connect(g).connect(master);
          src.start(t);
        }
        break;
      }
      case 'popcorn': {
        // Crisp cinema popcorn pops
        for (let k = 0; k < 9; k++) {
          const t = now + k * 0.075 + Math.random() * 0.04;
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(260 + Math.random() * 240, t);
          osc.frequency.exponentialRampToValueAtTime(980 + Math.random() * 400, t + 0.045);
          g.gain.setValueAtTime(0.55, t);
          g.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
          osc.connect(g).connect(master);
          osc.start(t);
          osc.stop(t + 0.06);
        }
        break;
      }
      case 'gasp': {
        // Dramatic shock stinger
        [293.66, 311.13, 440.0].forEach((f) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(f, now);
          osc.frequency.exponentialRampToValueAtTime(f * 1.45, now + 0.34);
          g.gain.setValueAtTime(0.02, now);
          g.gain.linearRampToValueAtTime(0.42, now + 0.06);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
          osc.connect(g).connect(master);
          osc.start(now);
          osc.stop(now + 0.5);
        });
        break;
      }
      default: {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(520, now);
        g.gain.setValueAtTime(0.45, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc.connect(g).connect(master);
        osc.start(now);
        osc.stop(now + 0.24);
      }
    }
  }

  setAmbienceLevel(kind: AmbienceKind, level: number): void {
    void this.setAmbienceLevelAsync(kind, level);
  }

  private async setAmbienceLevelAsync(kind: AmbienceKind, level: number): Promise<void> {
    const clamped = Math.max(0, Math.min(1, level));
    const existing = this.ambienceNodes.get(kind);
    if (clamped <= 0.01) {
      if (existing) {
        existing.stop();
        this.ambienceNodes.delete(kind);
      }
      return;
    }

    const ctx = await this.ensureRunningContext();
    if (!ctx) return;

    if (existing) {
      existing.gain.gain.setTargetAtTime(clamped * 0.42, ctx.currentTime, 0.08);
      return;
    }

    // 2-second loopable procedural pink/brown noise buffer (tiny memory: ~350 KB)
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.04 * white) / 1.04;
      data[i] = kind === 'rain' ? white * 0.45 : last * 3.2;
      if (kind === 'fireplace' && Math.random() > 0.999) {
        data[i] += (Math.random() * 2 - 1) * 0.95;
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    if (kind === 'rain') {
      filter.type = 'bandpass';
      filter.frequency.value = 1200;
      filter.Q.value = 0.55;
    } else if (kind === 'fireplace') {
      filter.type = 'lowpass';
      filter.frequency.value = 500;
    } else if (kind === 'projector') {
      filter.type = 'bandpass';
      filter.frequency.value = 240;
      filter.Q.value = 1.8;
    } else {
      filter.type = 'lowpass';
      filter.frequency.value = 780;
    }

    const gain = ctx.createGain();
    gain.gain.value = clamped * 0.42;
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

/**
 * Studio-grade procedural WebAudio Soundboard & Ambient Lounge Soundscape Mixer.
 * - Unlocks reliably on first user gesture (desktop + iOS/Android) and awaits AudioContext.resume().
 * - Pre-renders realistic stereo theater crowd applause (22 individual human clappers with
 *   multi-slap hand transients, palm-cavity formants, stereo panning, and room reverb) via
 *   OfflineAudioContext and caches the buffer so playback is crisp, realistic, and glitch-free.
 */
export type AmbienceKind = 'rain' | 'fireplace' | 'projector' | 'cafe';

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private soundboardVolume = 0.85;
  private ambienceNodes = new Map<AmbienceKind, { gain: GainNode; stop: () => void }>();
  private applauseBuffer: AudioBuffer | null = null;
  private applausePromise: Promise<AudioBuffer | null> | null = null;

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
    // Warm up the realistic applause buffer quietly in the background after first gesture
    if (!this.applauseBuffer && !this.applausePromise) {
      this.applausePromise = this.renderRealisticApplause(ctx.sampleRate).then((b) => {
        this.applauseBuffer = b;
        return b;
      });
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

  /**
   * Builds a single realistic human hand clap sample:
   * 3-4 ultra-short staggered finger/palm micro-impacts (0ms, 5ms, 10ms, 17ms)
   * with a tight 22ms resonant palm decay (NO long white-noise static tail).
   */
  private createSingleClapBuffer(
    ctx: BaseAudioContext,
    tightness = 1.0
  ): AudioBuffer {
    const sr = ctx.sampleRate;
    const dur = 0.048 * tightness;
    const len = Math.max(256, Math.floor(sr * dur));
    const buf = ctx.createBuffer(1, len, sr);
    const ch = buf.getChannelData(0);

    // 4 micro-impacts mimic real fingers & cupped palms meeting slightly out of phase
    const microOffsets = [0, 0.0048, 0.0102, 0.0165];
    const microWeights = [0.75, 0.95, 1.0, 0.55];

    for (let i = 0; i < len; i++) {
      const t = i / sr;
      let env = 0;
      for (let m = 0; m < microOffsets.length; m++) {
        const dt = t - microOffsets[m];
        if (dt >= 0) {
          const decay = m === 3 ? 0.0095 * tightness : 0.0028 * tightness;
          env += microWeights[m] * Math.exp(-dt / decay);
        }
      }
      // Subtle pink-tilted impulse excitation (less harsh hiss than raw white noise)
      const n = (Math.random() * 2 - 1 + (Math.random() * 2 - 1)) * 0.5;
      ch[i] = n * Math.min(1.4, env);
    }
    return buf;
  }

  /** Generates a warm stereo theater room impulse response (early reflections + diffuse tail). */
  private createTheaterReverbIR(ctx: BaseAudioContext): AudioBuffer {
    const sr = ctx.sampleRate;
    const dur = 0.62;
    const len = Math.floor(sr * dur);
    const ir = ctx.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const data = ir.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const decay = Math.exp(-t * 6.8);
        const raw = (Math.random() * 2 - 1) * decay;
        // Warm theater lowpass damping
        lp = lp * 0.68 + raw * 0.32;
        data[i] = lp;
      }
      // Distinct early theater wall reflections (12ms–48ms)
      const reflections = c === 0 ? [0.011, 0.023, 0.037, 0.051] : [0.014, 0.027, 0.041, 0.056];
      reflections.forEach((rSec, idx) => {
        const idxSample = Math.floor(rSec * sr);
        if (idxSample < len) {
          data[idxSample] += (0.55 - idx * 0.1) * (idx % 2 === 0 ? 1 : -1);
        }
      });
    }
    return ir;
  }

  /**
   * Renders a rich 2.85-second stereo cinema audience applause track using OfflineAudioContext:
   * - 24 distinct clappers with individual palm cavity frequencies, clapping rhythms,
   *   stereo seating positions, and natural swell + taper.
   * - Passed through theater room convolution reverb + glue compression.
   */
  private async renderRealisticApplause(sampleRate: number): Promise<AudioBuffer | null> {
    if (typeof OfflineAudioContext === 'undefined') return null;
    try {
      const sr = Math.min(48000, Math.max(22050, sampleRate || 44100));
      const totalDur = 2.85;
      const offline = new OfflineAudioContext(2, Math.floor(sr * totalDur), sr);

      const dryBus = offline.createGain();
      dryBus.gain.value = 0.78;
      const wetBus = offline.createGain();
      wetBus.gain.value = 0.42;

      const convolver = offline.createConvolver();
      convolver.buffer = this.createTheaterReverbIR(offline);

      const highpass = offline.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 340;

      const lowpass = offline.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 5600;

      const comp = offline.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 4.5;
      comp.attack.value = 0.004;
      comp.release.value = 0.12;

      const outGain = offline.createGain();
      outGain.gain.value = 1.18;

      dryBus.connect(highpass);
      wetBus.connect(convolver).connect(highpass);
      highpass.connect(lowpass).connect(comp).connect(outGain).connect(offline.destination);

      // Build 5 varied clap micro-templates for natural hand diversity
      const templates = [0.85, 0.95, 1.05, 1.15, 0.9].map((t) =>
        this.createSingleClapBuffer(offline, t)
      );

      // Simulate 24 audience members seated across the stereo field
      const numClappers = 24;
      for (let person = 0; person < numClappers; person++) {
        // Close people (front row) are crisper/louder; back row blends more into room reverb
        const isFrontRow = person < 8;
        const panVal = -0.88 + (person / (numClappers - 1)) * 1.76 + (Math.random() - 0.5) * 0.12;
        const clampedPan = Math.max(-0.95, Math.min(0.95, panVal));

        // Each person's personal palm formant & finger slap frequency
        const palmFreq = 780 + Math.random() * 880; // 780–1660 Hz cupped palm resonance
        const slapFreq = 2100 + Math.random() * 1400; // 2.1–3.5 kHz finger slap
        const rateHz = 3.7 + Math.random() * 1.65; // natural 3.7–5.3 claps/sec
        const period = 1 / rateHz;

        // First 2 eager viewers start immediately, crowd swells in over 0.05–0.42s
        const startT = person < 2 ? person * 0.03 : 0.05 + Math.random() * 0.38;
        // Natural audience taper between 1.75s and 2.55s (with 1–2 trailing solo claps!)
        const endT = person === 0 ? 2.62 : 1.72 + Math.random() * 0.72;

        // Per-person filter & panner chain
        const palmFilter = offline.createBiquadFilter();
        palmFilter.type = 'bandpass';
        palmFilter.frequency.value = palmFreq;
        palmFilter.Q.value = isFrontRow ? 2.1 : 1.6;

        const slapPeak = offline.createBiquadFilter();
        slapPeak.type = 'peaking';
        slapPeak.frequency.value = slapFreq;
        slapPeak.Q.value = 1.4;
        slapPeak.gain.value = isFrontRow ? 4.5 : 1.5;

        const panner = offline.createStereoPanner();
        panner.pan.value = clampedPan;

        const personDry = offline.createGain();
        personDry.gain.value = isFrontRow ? 0.42 : 0.24;
        const personWet = offline.createGain();
        personWet.gain.value = isFrontRow ? 0.25 : 0.42;

        palmFilter.connect(slapPeak).connect(panner);
        panner.connect(personDry).connect(dryBus);
        panner.connect(personWet).connect(wetBus);

        let t = startT;
        let step = 0;
        while (t < endT) {
          const src = offline.createBufferSource();
          src.buffer = templates[(person + step) % templates.length];
          // Subtle pitch variation per clap (±8%) makes every clap uniquely organic
          src.playbackRate.value = 0.92 + Math.random() * 0.16;

          const clapGain = offline.createGain();
          // Natural swell-in and fade-out envelope
          const envIn = Math.min(1, (t - startT + 0.08) / 0.22);
          const envOut = Math.min(1, Math.max(0.15, (endT - t) / 0.42));
          const velocity = 0.65 + Math.random() * 0.55;
          clapGain.gain.setValueAtTime(envIn * envOut * velocity, t);

          src.connect(clapGain).connect(palmFilter);
          src.start(t);

          // Human micro-timing jitter + subtle deceleration as applause dies down
          const slowdown = t > 1.85 ? 1.14 : 1.0;
          t += period * slowdown + (Math.random() - 0.5) * 0.028;
          step++;
        }
      }

      const rendered = await offline.startRendering();
      // Peak-normalize to 0.92 so applause is crisp, warm, and loud without clipping
      let peak = 0.001;
      for (let c = 0; c < rendered.numberOfChannels; c++) {
        const data = rendered.getChannelData(c);
        for (let i = 0; i < data.length; i++) {
          const a = Math.abs(data[i]);
          if (a > peak) peak = a;
        }
      }
      const norm = 0.92 / peak;
      for (let c = 0; c < rendered.numberOfChannels; c++) {
        const data = rendered.getChannelData(c);
        for (let i = 0; i < data.length; i++) {
          data[i] *= norm;
        }
      }
      return rendered;
    } catch {
      return null;
    }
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
    master.gain.setValueAtTime(this.soundboardVolume * 0.82, now);
    master.connect(ctx.destination);

    switch (id) {
      case 'chime': {
        // Warm cinema curtain 4-note major chime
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
        // Realistic 3-tap hollow wooden door knock (wood cavity resonance + knuckle click)
        [0, 0.17, 0.34].forEach((offset, idx) => {
          const t = now + offset;
          // Wood body thump
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(idx === 2 ? 195 : 172, t);
          osc.frequency.exponentialRampToValueAtTime(64, t + 0.085);
          g.gain.setValueAtTime(0.88, t);
          g.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
          osc.connect(g).connect(master);
          osc.start(t);
          osc.stop(t + 0.12);

          // Crisp knuckle tap transient
          const clickBuf = this.createSingleClapBuffer(ctx, 0.45);
          const clickSrc = ctx.createBufferSource();
          clickSrc.buffer = clickBuf;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = 1450;
          bp.Q.value = 2.0;
          const cg = ctx.createGain();
          cg.gain.value = 0.52;
          clickSrc.connect(bp).connect(cg).connect(master);
          clickSrc.start(t);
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
            g.gain.value = 0.72;
            src.connect(hp).connect(g).connect(master);
            src.start(t);
          } else {
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(freq, t);
            osc.frequency.exponentialRampToValueAtTime(48, t + dur);
            g.gain.setValueAtTime(0.82, t);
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
        // Real pre-rendered stereo theater audience applause!
        let buf = this.applauseBuffer;
        if (!buf) {
          if (!this.applausePromise) {
            this.applausePromise = this.renderRealisticApplause(ctx.sampleRate).then((b) => {
              this.applauseBuffer = b;
              return b;
            });
          }
          buf = await this.applausePromise;
        }
        if (buf) {
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(master);
          src.start(ctx.currentTime + 0.01);
        }
        break;
      }
      case 'popcorn': {
        // Crisp cinema popcorn kernel pops (sharp snap + hollow shell pop)
        for (let k = 0; k < 11; k++) {
          const t = now + k * 0.068 + Math.random() * 0.045;
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(320 + Math.random() * 280, t);
          osc.frequency.exponentialRampToValueAtTime(1150 + Math.random() * 480, t + 0.028);
          g.gain.setValueAtTime(0.5, t);
          g.gain.exponentialRampToValueAtTime(0.001, t + 0.036);
          osc.connect(g).connect(master);
          osc.start(t);
          osc.stop(t + 0.04);

          const snap = this.createSingleClapBuffer(ctx, 0.3);
          const sSrc = ctx.createBufferSource();
          sSrc.buffer = snap;
          const hp = ctx.createBiquadFilter();
          hp.type = 'highpass';
          hp.frequency.value = 1800;
          const sg = ctx.createGain();
          sg.gain.value = 0.35;
          sSrc.connect(hp).connect(sg).connect(master);
          sSrc.start(t);
        }
        break;
      }
      case 'gasp': {
        // Realistic inhaled vocal gasp + subtle dramatic shock chord
        const len = Math.floor(ctx.sampleRate * 0.38);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const ch = buf.getChannelData(0);
        let prev = 0;
        for (let i = 0; i < len; i++) {
          const prog = i / len;
          // Sharp inhalation swell that cuts off cleanly at peak
          const env = prog < 0.72 ? Math.pow(prog / 0.72, 0.55) : Math.max(0, 1 - (prog - 0.72) / 0.28);
          const w = Math.random() * 2 - 1;
          prev = prev * 0.5 + w * 0.5;
          ch[i] = prev * env;
        }
        const breath = ctx.createBufferSource();
        breath.buffer = buf;
        const f1 = ctx.createBiquadFilter();
        f1.type = 'bandpass';
        f1.frequency.setValueAtTime(680, now);
        f1.frequency.exponentialRampToValueAtTime(1550, now + 0.28);
        f1.Q.value = 3.2;
        const f2 = ctx.createBiquadFilter();
        f2.type = 'peaking';
        f2.frequency.value = 2600;
        f2.gain.value = 5;
        const bg = ctx.createGain();
        bg.gain.value = 1.15;
        breath.connect(f1).connect(f2).connect(bg).connect(master);
        breath.start(now);

        // Subtle dramatic stinger undertone
        [293.66, 311.13, 440.0].forEach((f) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(f, now + 0.04);
          g.gain.setValueAtTime(0.005, now + 0.04);
          g.gain.linearRampToValueAtTime(0.18, now + 0.12);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
          osc.connect(g).connect(master);
          osc.start(now + 0.04);
          osc.stop(now + 0.48);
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
      filter.type = 'bandpass';
      filter.frequency.value = 850;
      filter.Q.value = 0.8;
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.setTargetAtTime(clamped * 0.42, ctx.currentTime, 0.12);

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
    this.ambienceNodes.forEach((n) => n.stop());
    this.ambienceNodes.clear();
    this.applauseBuffer = null;
    this.applausePromise = null;
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

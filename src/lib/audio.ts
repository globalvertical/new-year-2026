/**
 * Fully synthesised Web Audio soundscape — no audio assets.
 * Default muted; the AudioContext is only created/resumed from a user gesture.
 */
export class FireworkAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private ambientNodes: AudioNode[] = [];
  enabled = false;

  async enable(): Promise<boolean> {
    try {
      if (!this.ctx) {
        const AC: typeof AudioContext | undefined =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) return false;
        this.ctx = new AC();
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -18;
        comp.knee.value = 24;
        comp.ratio.value = 12;
        comp.attack.value = 0.003;
        comp.release.value = 0.24;
        comp.connect(this.ctx.destination);

        this.master = this.ctx.createGain();
        this.master.gain.value = 0.85;
        this.master.connect(comp);

        // Generated impulse response = open night-air echo.
        this.convolver = this.ctx.createConvolver();
        this.convolver.buffer = this.makeImpulse(2.4, 2.6);
        const wet = this.ctx.createGain();
        wet.gain.value = 0.32;
        this.convolver.connect(wet).connect(this.master);
      }
      await this.ctx.resume();
      this.enabled = this.ctx.state === 'running';
      if (this.enabled) this.startAmbient();
      return this.enabled;
    } catch {
      return false;
    }
  }

  disable(): void {
    this.enabled = false;
    this.stopAmbient();
    void this.ctx?.suspend().catch(() => undefined);
  }

  private makeImpulse(seconds: number, decay: number): AudioBuffer {
    const ctx = this.ctx!;
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const buffer = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return buffer;
  }

  private noiseBuffer(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02; // pinkish
      data[i] = last * 3.2;
    }
    return buffer;
  }

  private startAmbient(): void {
    if (!this.ctx || !this.master || this.ambientNodes.length) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(4);
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 320;
    const gain = ctx.createGain();
    gain.gain.value = 0.012; // barely-there night wind
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.006;
    lfo.connect(lfoGain).connect(gain.gain);
    src.connect(filter).connect(gain).connect(this.master);
    src.start();
    lfo.start();
    this.ambientNodes = [src, lfo, gain];
  }

  private stopAmbient(): void {
    for (const n of this.ambientNodes) {
      try {
        (n as AudioBufferSourceNode).stop?.();
      } catch {
        /* already stopped */
      }
      n.disconnect();
    }
    this.ambientNodes = [];
  }

  /** Rising whistle as the shell climbs. */
  launch(size = 1): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(620 + Math.random() * 240, t);
    osc.frequency.exponentialRampToValueAtTime(1750 + Math.random() * 500, t + 0.55);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.035 * size, t + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.62);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.7);
  }

  /** Low boom + crackle tail. `pan` -1..1, `size` scales energy. */
  explode(size = 1, pan = 0): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const out = ctx.createGain();
    out.gain.value = 1;
    let dest: AudioNode = this.master;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.8, Math.min(0.8, pan));
      panner.connect(this.master);
      if (this.convolver) panner.connect(this.convolver);
      dest = panner;
    }
    out.connect(dest);

    // Body: filtered noise burst.
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer(1.6);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900 * size, t);
    lp.frequency.exponentialRampToValueAtTime(70, t + 0.9);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.5 * size, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 1.25);
    noise.connect(lp).connect(ng).connect(out);
    noise.start(t);
    noise.stop(t + 1.4);

    // Sub thump.
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(96, t);
    sub.frequency.exponentialRampToValueAtTime(38, t + 0.55);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.42 * size, t);
    sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
    sub.connect(sg).connect(out);
    sub.start(t);
    sub.stop(t + 0.8);

    // Crackle: short highpassed ticks scattered over ~1.4s.
    const crackles = Math.floor(14 * size) + 6;
    for (let i = 0; i < crackles; i++) {
      const ct = t + 0.12 + Math.random() * 1.35;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer(0.05);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 2600 + Math.random() * 3000;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.05 + Math.random() * 0.07, ct);
      cg.gain.exponentialRampToValueAtTime(0.0001, ct + 0.045);
      src.connect(hp).connect(cg).connect(out);
      src.start(ct);
      src.stop(ct + 0.07);
    }
  }

  /** Soft tick for the final ten seconds. */
  tick(final = false): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = final ? 1320 : 880;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(final ? 0.09 : 0.05, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + (final ? 0.6 : 0.16));
    osc.connect(gain).connect(this.master);
    if (this.convolver) gain.connect(this.convolver);
    osc.start(t);
    osc.stop(t + 0.7);
  }
  /** Clear chime for each revealed character of the finale title. */
  chime(index: number): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const freq = [523.25, 587.33, 659.25, 783.99][index % 4];
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.07, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
    osc.connect(gain).connect(this.master);
    if (this.convolver) gain.connect(this.convolver);
    osc.start(t);
    osc.stop(t + 1.2);
  }

  /** Low-frequency impact for opening / ultimate salvos. */
  impact(): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(72, t);
    osc.frequency.exponentialRampToValueAtTime(30, t + 1.1);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.5, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
    osc.connect(gain).connect(this.master);
    if (this.convolver) gain.connect(this.convolver);
    osc.start(t);
    osc.stop(t + 1.5);
    this.explode(1.5, 0);
  }

}

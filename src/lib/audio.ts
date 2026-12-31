/**
 * Fully synthesised Web Audio soundscape — no audio assets, no sound UI.
 * The context starts on the first tap/click (browser autoplay policy);
 * after that every launch whistle, burst boom and crackle is scheduled
 * in sync with the picture, with distance delay/muffle/reverb by depth.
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
        this.convolver.buffer = this.makeImpulse(3.4, 2.2);
        const wet = this.ctx.createGain();
        wet.gain.value = 0.38;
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
        const tt = i / rate;
        // sparse early reflections off distant buildings, then smooth tail
        const early = tt < 0.45 && Math.random() < 0.004 ? (Math.random() * 2 - 1) * 0.7 : 0;
        data[i] = ((Math.random() * 2 - 1) * 0.6 + early) * Math.pow(1 - i / len, decay);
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

  /**
   * Mortar thump + rising whistle, timed to the shell's actual climb:
   * pitch sweeps up over `riseSeconds` and dies at the apex, exactly
   * where the burst then sounds. Far launches arrive later and duller.
   */
  launch(size = 1, depth01 = 0.35, riseSeconds = 1.0): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    const ctx = this.ctx;
    const delay = depth01 * 0.32; // speed of sound across the scene
    const t = ctx.currentTime + delay;
    const vol = size * (1 - depth01 * 0.55);
    // mortar thump
    const thump = ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(88, t);
    thump.frequency.exponentialRampToValueAtTime(42, t + 0.22);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.16 * vol, t);
    tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    thump.connect(tg).connect(this.master);
    if (this.convolver) tg.connect(this.convolver);
    thump.start(t);
    thump.stop(t + 0.35);
    // whistle: breathy band-passed noise + faint sine core, rising
    const rise = Math.max(0.45, riseSeconds);
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer(rise + 0.2);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 7;
    bp.frequency.setValueAtTime(750 + Math.random() * 250, t);
    bp.frequency.exponentialRampToValueAtTime(2300 + Math.random() * 600, t + rise);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0, t);
    ng.gain.linearRampToValueAtTime(0.05 * vol, t + rise * 0.35);
    ng.gain.linearRampToValueAtTime(0.028 * vol, t + rise * 0.85);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + rise + 0.05);
    noise.connect(bp).connect(ng).connect(this.master);
    if (this.convolver) ng.connect(this.convolver);
    noise.start(t);
    noise.stop(t + rise + 0.15);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(680 + Math.random() * 200, t);
    osc.frequency.exponentialRampToValueAtTime(1950 + Math.random() * 450, t + rise);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0, t);
    og.gain.linearRampToValueAtTime(0.016 * vol, t + rise * 0.4);
    og.gain.exponentialRampToValueAtTime(0.0001, t + rise + 0.03);
    osc.connect(og).connect(this.master);
    osc.start(t);
    osc.stop(t + rise + 0.1);
  }

  /**
   * Burst at the exact break moment: crack transient, low boom rolling
   * into the night, then star crackle that thins and fades with the
   * visual decay. Far bursts are later, quieter, muffled (air absorbs
   * highs) and wetter with reverb; near bursts hit the chest.
   */
  explode(size = 1, pan = 0, depth01 = 0.35): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    const ctx = this.ctx;
    const delay = depth01 * 0.38;
    const t = ctx.currentTime + delay;
    const vol = size * (1 - depth01 * 0.58);
    const muffle = 1 - depth01 * 0.78; // high-frequency air absorption
    const out = ctx.createGain();
    out.gain.value = 1;
    let dest: AudioNode = this.master;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.8, Math.min(0.8, pan)) * (1 - depth01 * 0.4);
      panner.connect(this.master);
      if (this.convolver) {
        const send = ctx.createGain();
        send.gain.value = 0.35 + depth01 * 0.9; // far = more night air
        panner.connect(send).connect(this.convolver);
      }
      dest = panner;
    }
    out.connect(dest);

    // crack transient (the sharp "bang" edge, gone when far)
    const crack = ctx.createBufferSource();
    crack.buffer = this.noiseBuffer(0.12);
    const chp = ctx.createBiquadFilter();
    chp.type = 'highpass';
    chp.frequency.value = 900;
    const clp = ctx.createBiquadFilter();
    clp.type = 'lowpass';
    clp.frequency.value = 900 + 5200 * muffle;
    const cg0 = ctx.createGain();
    cg0.gain.setValueAtTime(0.42 * vol * muffle, t);
    cg0.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    crack.connect(chp).connect(clp).connect(cg0).connect(out);
    crack.start(t);
    crack.stop(t + 0.14);

    // body: filtered noise bloom rolling down in frequency
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer(2.2);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime((650 + 750 * muffle) * Math.min(1.3, size), t);
    lp.frequency.exponentialRampToValueAtTime(55, t + 1.5);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.exponentialRampToValueAtTime(0.72 * vol, t + 0.018);
    ng.gain.exponentialRampToValueAtTime(0.16 * vol, t + 0.45);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 1.9);
    noise.connect(lp).connect(ng).connect(out);
    noise.start(t);
    noise.stop(t + 2.1);

    // sub thump you feel more than hear (near shells only really)
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(98 - depth01 * 22, t);
    sub.frequency.exponentialRampToValueAtTime(34, t + 0.8);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.62 * vol, t);
    sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.95);
    sub.connect(sg).connect(out);
    sub.start(t);
    sub.stop(t + 1.05);

    // star crackle: dense at first, thinning as stars die (~2.4s tail)
    const crackles = Math.floor((10 + 26 * size) * (0.35 + muffle * 0.65));
    for (let i = 0; i < crackles; i++) {
      const ct = t + 0.1 + Math.pow(Math.random(), 1.5) * 2.3;
      const fade = Math.exp(-(ct - t) * 1.15);
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer(0.05);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 2400 + Math.random() * 3400;
      const lp2 = ctx.createBiquadFilter();
      lp2.type = 'lowpass';
      lp2.frequency.value = 1400 + 6500 * muffle;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime((0.03 + Math.random() * 0.075) * vol * fade, ct);
      cg.gain.exponentialRampToValueAtTime(0.0001, ct + 0.04);
      src.connect(hp).connect(lp2).connect(cg).connect(out);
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

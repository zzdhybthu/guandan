/**
 * Procedural Web Audio API tactile foley & Japanese anime sound effects engine.
 * Zero external MP3 dependencies, instant zero-latency tactile audio feedback!
 */
class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted = false;
  private bgmEnabled = false;
  private bgmTimer: number | null = null;
  private bgmStep = 0;

  constructor() {
    try {
      const saved = localStorage.getItem('sakura_salon_muted');
      if (saved === '1') this.muted = true;
      const savedBgm = localStorage.getItem('sakura_salon_bgm');
      if (savedBgm === '1') this.bgmEnabled = true;
    } catch {
      // Ignore storage errors
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public isBgmEnabled(): boolean {
    return this.bgmEnabled;
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    if (m) this.stopBgmLoop();
    else if (this.bgmEnabled) this.startBgmLoop();
    try {
      localStorage.setItem('sakura_salon_muted', m ? '1' : '0');
    } catch {
      // ignore
    }
  }

  public setBgmEnabled(enabled: boolean): void {
    this.bgmEnabled = enabled;
    try {
      localStorage.setItem('sakura_salon_bgm', enabled ? '1' : '0');
    } catch {
      // ignore
    }
    if (enabled && !this.muted) this.startBgmLoop();
    else this.stopBgmLoop();
  }

  private stopBgmLoop(): void {
    if (this.bgmTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.bgmTimer);
      this.bgmTimer = null;
    }
  }

  /** Lively classic 欢乐斗地主-inspired cheerful card-hall folk/ragtime BGM (136 BPM) */
  public startBgmLoop(): void {
    if (this.muted || !this.bgmEnabled || typeof window === 'undefined') return;
    if (this.bgmTimer !== null) return;

    // 64-step (8-bar) upbeat C-major pentatonic syncopated melody (Hz, 0 = rest)
    // Iconic jaunty bouncing rhythm reminiscent of classic Chinese card-hall themes!
    const melody = [
      // Bar 1-2: Cheerful hopping motif (C5 - E5 - G5 - A5 - G5 - E5 - D5 - E5 - C5)
      523.25, 659.25, 783.99, 0, 880.0, 783.99, 659.25, 0,
      587.33, 659.25, 523.25, 0, 440.0, 523.25, 392.0, 0,
      // Bar 3-4: Playful rising answer (G5 - A5 - C6 - A5 - G5 - E5 - D5)
      523.25, 659.25, 783.99, 880.0, 1046.5, 0, 880.0, 783.99,
      659.25, 783.99, 587.33, 0, 587.33, 0, 0, 0,
      // Bar 5-6: Cheeky syncopated bounce (A5 - G5 - E5 - C5 - D5 - E5 - G5)
      880.0, 0, 783.99, 659.25, 523.25, 659.25, 783.99, 0,
      659.25, 587.33, 523.25, 440.0, 523.25, 659.25, 587.33, 0,
      // Bar 7-8: Bright joyful cadence back to C5!
      783.99, 880.0, 1046.5, 880.0, 783.99, 659.25, 587.33, 659.25,
      523.25, 0, 392.0, 0, 523.25, 0, 0, 0,
    ];

    // Bouncy oom-pah alternating root / fifth bassline (16 steps = 2 bars per chord cycle, repeats x4)
    const bassLine = [
      // C: C3 - G2 - C3 - G2
      130.81, 0, 196.0, 0, 130.81, 0, 196.0, 0,
      // Am: A2 - E2 - G2 - G2
      110.0, 0, 164.81, 0, 98.0, 0, 146.83, 0,
      // F -> C: F2 - C3 - C3 - G2
      87.31, 0, 130.81, 0, 130.81, 0, 196.0, 0,
      // G7 turnaround: G2 - D3 - G2 - B2
      98.0, 0, 146.83, 0, 98.0, 0, 123.47, 0,
      // F -> C: F2 - C3 - E2 - G2
      87.31, 0, 130.81, 0, 164.81, 0, 196.0, 0,
      // Dm -> G7: D3 - A2 - G2 - D3
      146.83, 0, 110.0, 0, 98.0, 0, 146.83, 0,
      // C -> G7: C3 - E2 - F2 - G2
      130.81, 0, 164.81, 0, 87.31, 0, 98.0, 0,
      // C finish: C3 - G2 - C3
      130.81, 0, 196.0, 0, 130.81, 0, 0, 0,
    ];

    // Off-beat chord stab roots for playful ragtime "pah" on odd beats (steps 2, 6, 10, 14...)
    const chordStabs: Record<number, number[]> = {
      0: [261.63, 329.63, 392.0],  // C
      1: [220.0, 261.63, 329.63],  // Am
      2: [174.61, 261.63, 349.23], // F
      3: [196.0, 246.94, 293.66],  // G
      4: [174.61, 220.0, 261.63],  // F
      5: [146.83, 220.0, 293.66],  // Dm
      6: [261.63, 329.63, 392.0],  // C
      7: [261.63, 329.63, 392.0],  // C
    };

    const tick = () => {
      if (this.muted || !this.bgmEnabled) return;
      const ctx = this.getCtx();
      if (!ctx || ctx.state !== 'running') return;
      const now = ctx.currentTime;
      const idx = this.bgmStep % melody.length;
      const note = melody[idx];
      const bassNote = bassLine[idx];
      const bar = Math.floor(idx / 8);

      // 1. Bouncy pizzicato / tuba oom-pah bass
      if (bassNote > 0) {
        const bOsc = ctx.createOscillator();
        bOsc.type = 'triangle';
        bOsc.frequency.setValueAtTime(bassNote, now);
        const bLpf = ctx.createBiquadFilter();
        bLpf.type = 'lowpass';
        bLpf.frequency.setValueAtTime(420, now);
        const bGain = ctx.createGain();
        bGain.gain.setValueAtTime(0.001, now);
        bGain.gain.linearRampToValueAtTime(0.055, now + 0.012);
        bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
        bOsc.connect(bLpf).connect(bGain).connect(ctx.destination);
        bOsc.start(now);
        bOsc.stop(now + 0.21);
      }

      // 2. Cheerful off-beat banjo/accordion chord chop on every 2nd & 4th beat (idx % 4 === 2)
      if (idx % 4 === 2) {
        const chord = chordStabs[bar] ?? chordStabs[0];
        for (const cf of chord) {
          const cOsc = ctx.createOscillator();
          cOsc.type = 'triangle';
          cOsc.frequency.setValueAtTime(cf, now);
          const cGain = ctx.createGain();
          cGain.gain.setValueAtTime(0.001, now);
          cGain.gain.linearRampToValueAtTime(0.012, now + 0.008);
          cGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.11);
          cOsc.connect(cGain).connect(ctx.destination);
          cOsc.start(now);
          cOsc.stop(now + 0.12);
        }
        // Crisp light woodblock / brush tick for lively card-table swing
        const wb = ctx.createOscillator();
        wb.type = 'sine';
        wb.frequency.setValueAtTime(980, now);
        wb.frequency.exponentialRampToValueAtTime(620, now + 0.03);
        const wGain = ctx.createGain();
        wGain.gain.setValueAtTime(0.014, now);
        wGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.035);
        wb.connect(wGain).connect(ctx.destination);
        wb.start(now);
        wb.stop(now + 0.04);
      }

      // 3. Bright plucked Chinese-folk / marimba lead melody
      if (note > 0) {
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(note, now);
        // Subtle bright harmonic overtone for lively plucked sparkle
        const hi = ctx.createOscillator();
        hi.type = 'sine';
        hi.frequency.setValueAtTime(note * 2, now);

        const lpf = ctx.createBiquadFilter();
        lpf.type = 'lowpass';
        lpf.frequency.setValueAtTime(3200, now);
        lpf.frequency.exponentialRampToValueAtTime(950, now + 0.24);

        const g = ctx.createGain();
        g.gain.setValueAtTime(0.001, now);
        g.gain.linearRampToValueAtTime(0.036, now + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0008, now + 0.25);

        const gHi = ctx.createGain();
        gHi.gain.setValueAtTime(0.001, now);
        gHi.gain.linearRampToValueAtTime(0.01, now + 0.006);
        gHi.gain.exponentialRampToValueAtTime(0.0005, now + 0.12);

        osc.connect(lpf).connect(g).connect(ctx.destination);
        hi.connect(gHi).connect(ctx.destination);
        osc.start(now);
        hi.start(now);
        osc.stop(now + 0.27);
        hi.stop(now + 0.14);
      }
      this.bgmStep++;
    };

    tick();
    this.bgmTimer = window.setInterval(tick, 220);
  }

  private getCtx(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      this.ctx = new Ctx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private createNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  /** Crisp paper card slide off the draw deck */
  public playDraw(): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, 0.09);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2400, now);
    filter.frequency.exponentialRampToValueAtTime(1100, now + 0.085);
    filter.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

    noise.connect(filter).connect(gain).connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.09);
  }

  /** Satisfying snap when slotting a card into your hand */
  public playSlot(): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(180, now + 0.045);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);

    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  /** Light fingertip flick when selecting/deselecting a card */
  public playSelect(selected: boolean): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(selected ? 680 : 480, now);
    osc.frequency.exponentialRampToValueAtTime(selected ? 920 : 340, now + 0.04);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.075, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);

    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  /** Tactile card slap onto tabletop felt */
  public playCardSlap(cardCount = 1): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const bursts = Math.min(4, Math.max(1, cardCount));

    for (let i = 0; i < bursts; i++) {
      const t = now + i * 0.022;
      const noise = ctx.createBufferSource();
      noise.buffer = this.createNoiseBuffer(ctx, 0.06);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1800 - i * 140, t);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.22 / Math.sqrt(bursts), t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.055);

      noise.connect(filter).connect(gain).connect(ctx.destination);
      noise.start(t);
      noise.stop(t + 0.06);

      // Subtle low table thud
      const thud = ctx.createOscillator();
      thud.type = 'sine';
      thud.frequency.setValueAtTime(150, t);
      thud.frequency.exponentialRampToValueAtTime(55, t + 0.06);
      const tGain = ctx.createGain();
      tGain.gain.setValueAtTime(0.14 / bursts, t);
      tGain.gain.exponentialRampToValueAtTime(0.001, t + 0.065);
      thud.connect(tGain).connect(ctx.destination);
      thud.start(t);
      thud.stop(t + 0.07);
    }
  }

  /** Understated wooden tap for Pass */
  public playPass(): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(290, now);
    osc.frequency.exponentialRampToValueAtTime(190, now + 0.08);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  /** Dramatic anime bomb impact */
  public playBomb(): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Deep sub-bass drop
    const sub = ctx.createOscillator();
    sub.type = 'sawtooth';
    sub.frequency.setValueAtTime(140, now);
    sub.frequency.exponentialRampToValueAtTime(34, now + 0.42);
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.setValueAtTime(420, now);
    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.28, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    sub.connect(lpf).connect(subGain).connect(ctx.destination);
    sub.start(now);
    sub.stop(now + 0.46);

    // Impact crack noise
    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, 0.3);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.26, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    noise.connect(nGain).connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.3);

    // Dramatic Japanese power chord shimmer
    [220, 330, 440, 659.25].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + 0.02 * idx);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.07, now + 0.02 * idx);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
      osc.connect(g).connect(ctx.destination);
      osc.start(now + 0.02 * idx);
      osc.stop(now + 0.46);
    });
  }

  /** Japanese pentatonic koto chime for Straight Flush / Declare / Catch Wind */
  public playChime(): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Yo-scale Japanese pentatonic: D5, E5, G5, A5, D6
    const notes = [587.33, 659.25, 783.99, 880.0, 1174.66];
    notes.forEach((freq, i) => {
      const t = now + i * 0.055;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
      osc.connect(g).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.4);
    });
  }

  /** Playful rapid "得得得得得得得得" bouncy comedic trill for ultra-high win rate */
  public playDededeJingle(): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 587.33, 783.99, 659.25, 880, 783.99, 1046.5, 987.77, 1174.66];
    notes.forEach((freq, i) => {
      const t = now + i * 0.068;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
      osc.connect(g).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.095);
    });
  }

  /** Comedic descending sigh jingle when AI estimates very low win rate */
  public playDespairJingle(): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [392.0, 369.99, 349.23, 311.13];
    notes.forEach((freq, i) => {
      const t = now + i * 0.16;
      const dur = i === notes.length - 1 ? 0.45 : 0.15;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);
      if (i === notes.length - 1) {
        osc.frequency.linearRampToValueAtTime(freq * 0.91, t + dur);
      }
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 900;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.065, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(lpf).connect(g).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    });
  }

  /** Café jazz maj7 chord + soft espresso steam hiss for "给阿姨倒一杯卡布奇诺！" */
  public playCappuccinoJingle(): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Warm jazz Fmaj9 arpeggio
    const chord = [349.23, 440.0, 523.25, 659.25, 783.99, 1046.5];
    chord.forEach((freq, i) => {
      const t = now + i * 0.055;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
      osc.connect(g).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.68);
    });

    // Subtle steaming milk froth whoosh
    const steam = ctx.createBufferSource();
    steam.buffer = this.createNoiseBuffer(ctx, 0.45);
    const bpf = ctx.createBiquadFilter();
    bpf.type = 'highpass';
    bpf.frequency.value = 3200;
    const sGain = ctx.createGain();
    sGain.gain.setValueAtTime(0.001, now);
    sGain.gain.linearRampToValueAtTime(0.045, now + 0.12);
    sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
    steam.connect(bpf).connect(sGain).connect(ctx.destination);
    steam.start(now);
    steam.stop(now + 0.45);
  }

  /** Victory fanfare */
  public playVictory(won: boolean): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = won
      ? [523.25, 659.25, 783.99, 1046.5, 1318.5]
      : [440, 392, 349.23, 329.63];
    notes.forEach((freq, i) => {
      const t = now + i * 0.09;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.12, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
      osc.connect(g).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.58);
    });
  }
}

export const soundEngine = new SoundEngine();

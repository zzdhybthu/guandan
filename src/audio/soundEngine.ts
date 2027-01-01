import { cryptoShuffle, runtimeRandom } from '../engine/core/random';
import { assetUrl } from '../ui/assetUrl';

export interface BgmTrack {
  id: string;
  title: string;
  jpTitle: string;
  file: string;
}

/**
 * 7 classic Yosuga no Sora (缘之空) instrumental OST tracks played in true
 * current-time-seeded shuffle-bag order (never repeating back-to-back).
 */
export const YOSUGA_BGM_TRACKS: readonly BgmTrack[] = [
  { id: 'old-memory', title: 'Old Memory', jpTitle: 'Old Memory', file: 'assets/bgm/old-memory.mp3' },
  { id: 'kioku', title: '记忆', jpTitle: 'ヨスガノソラ メインテーマ ―記憶―', file: 'assets/bgm/kioku.mp3' },
  { id: 'sabishii-yoru', title: '寂静的夜', jpTitle: '寂しい夜', file: 'assets/bgm/sabishii-yoru.mp3' },
  { id: 'inori', title: '祈愿', jpTitle: 'ヨスガノソラ メインテーマ ―祈り―', file: 'assets/bgm/inori.mp3' },
  { id: 'egao-no-yukue', title: '笑颜的行方', jpTitle: '笑顔の行方', file: 'assets/bgm/egao-no-yukue.mp3' },
  { id: 'toui-sora-e', title: '飞向遥远的天空', jpTitle: 'ヨスガノソラ メインテーマ ―遠い空へ―', file: 'assets/bgm/toui-sora-e.mp3' },
  { id: 'negai', title: '愿景', jpTitle: 'ヨスガノソラ メインテーマ ―願い―', file: 'assets/bgm/negai.mp3' },
];

const BGM_TARGET_VOLUME = 0.36;

/**
 * Audio engine with strictly decoupled Sound Effects (SFX) and Background Music (BGM):
 *  - `sfxMuted`: controls tactile Web Audio card foley + voice pack ONLY.
 *  - `bgmEnabled`: controls the 7-track Yosuga no Sora instrumental BGM shuffle player ONLY.
 * Either channel can be toggled ON or OFF independently at any time.
 */
class SoundEngine {
  private ctx: AudioContext | null = null;
  private sfxMuted = false;
  private bgmEnabled = true;

  private bgmAudio: HTMLAudioElement | null = null;
  private bgmQueue: BgmTrack[] = [];
  private currentTrack: BgmTrack | null = null;
  private bgmFadeTimer: number | null = null;
  private unlockBound = false;

  constructor() {
    try {
      const savedSfxMuted =
        localStorage.getItem('fools_salon_sfx_muted') ??
        localStorage.getItem('sakura_salon_muted');
      if (savedSfxMuted === '1') this.sfxMuted = true;

      const savedBgm =
        localStorage.getItem('fools_salon_bgm') ??
        localStorage.getItem('sakura_salon_bgm');
      if (savedBgm === '0') this.bgmEnabled = false;
      else if (savedBgm === '1') this.bgmEnabled = true;
    } catch {
      // Ignore storage errors
    }

    if (this.bgmEnabled && typeof window !== 'undefined') {
      this.bindAutoplayUnlock();
    }
  }

  public isMuted(): boolean {
    return this.sfxMuted;
  }

  public isSfxMuted(): boolean {
    return this.sfxMuted;
  }

  public isBgmEnabled(): boolean {
    return this.bgmEnabled;
  }

  /** Toggle Sound Effects (and Voice Pack) independently of BGM. */
  public setMuted(m: boolean): void {
    this.sfxMuted = m;
    try {
      localStorage.setItem('fools_salon_sfx_muted', m ? '1' : '0');
      localStorage.setItem('sakura_salon_muted', m ? '1' : '0');
    } catch {
      // ignore
    }
  }

  /** Toggle Background Music independently of Sound Effects. */
  public setBgmEnabled(enabled: boolean): void {
    this.bgmEnabled = enabled;
    try {
      localStorage.setItem('fools_salon_bgm', enabled ? '1' : '0');
      localStorage.setItem('sakura_salon_bgm', enabled ? '1' : '0');
    } catch {
      // ignore
    }
    if (enabled) {
      this.startBgmLoop();
    } else {
      this.stopBgmLoop();
    }
  }

  private bindAutoplayUnlock(): void {
    if (this.unlockBound || typeof window === 'undefined') return;
    this.unlockBound = true;
    const onGesture = () => {
      this.unlockBound = false;
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
      if (this.bgmEnabled) {
        this.startBgmLoop();
      }
    };
    window.addEventListener('pointerdown', onGesture, { once: true, passive: true });
    window.addEventListener('keydown', onGesture, { once: true, passive: true });
  }

  private clearFade(): void {
    if (this.bgmFadeTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.bgmFadeTimer);
      this.bgmFadeTimer = null;
    }
  }

  private fadeInAudio(audio: HTMLAudioElement): void {
    this.clearFade();
    audio.volume = 0.02;
    if (typeof window === 'undefined') {
      audio.volume = BGM_TARGET_VOLUME;
      return;
    }
    const steps = 16;
    let step = 0;
    this.bgmFadeTimer = window.setInterval(() => {
      step++;
      if (!this.bgmEnabled || this.bgmAudio !== audio) {
        this.clearFade();
        return;
      }
      const ratio = Math.min(1, step / steps);
      audio.volume = Math.min(BGM_TARGET_VOLUME, 0.02 + (BGM_TARGET_VOLUME - 0.02) * ratio);
      if (ratio >= 1) this.clearFade();
    }, 45);
  }

  private drawNextTrack(): BgmTrack {
    if (this.bgmQueue.length === 0) {
      const fresh = cryptoShuffle(YOSUGA_BGM_TRACKS);
      // Avoid playing the exact same track twice in a row across shuffle boundaries
      if (this.currentTrack && fresh.length > 1 && fresh[0].id === this.currentTrack.id) {
        const swap = 1 + Math.floor(runtimeRandom() * (fresh.length - 1));
        const tmp = fresh[0];
        fresh[0] = fresh[swap];
        fresh[swap] = tmp;
      }
      this.bgmQueue = fresh;
    }
    return this.bgmQueue.shift()!;
  }

  private ensureBgmAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (!this.bgmAudio) {
      const audio = new Audio();
      audio.preload = 'none';
      audio.loop = false;
      audio.addEventListener('ended', () => {
        if (this.bgmEnabled) {
          this.playTrack(this.drawNextTrack());
        }
      });
      audio.addEventListener('error', () => {
        // Gracefully skip to next track if a network fetch glitches
        if (this.bgmEnabled && this.bgmQueue.length > 0) {
          this.playTrack(this.drawNextTrack());
        }
      });
      this.bgmAudio = audio;
    }
    return this.bgmAudio;
  }

  private playTrack(track: BgmTrack): void {
    const audio = this.ensureBgmAudio();
    if (!audio || !this.bgmEnabled) return;
    this.currentTrack = track;

    const url = assetUrl(track.file);
    if (audio.src !== new URL(url, window.location.href).href) {
      audio.src = url;
    }
    audio.currentTime = 0;
    this.fadeInAudio(audio);

    const p = audio.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        // Autoplay gated before first user gesture: retry seamlessly on first interaction
        this.bindAutoplayUnlock();
      });
    }
  }

  /** Start or resume random Yosuga no Sora instrumental BGM (independent of SFX mute). */
  public startBgmLoop(): void {
    if (!this.bgmEnabled || typeof window === 'undefined') return;
    const audio = this.ensureBgmAudio();
    if (!audio) return;

    if (this.currentTrack && audio.src) {
      if (!audio.paused && !audio.ended) return;
      this.fadeInAudio(audio);
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => this.bindAutoplayUnlock());
      }
      return;
    }

    this.playTrack(this.drawNextTrack());
  }

  public stopBgmLoop(): void {
    this.clearFade();
    if (this.bgmAudio) {
      this.bgmAudio.pause();
    }
  }

  private getCtx(): AudioContext | null {
    if (this.sfxMuted || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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
      data[i] = runtimeRandom() * 2 - 1;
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

    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, 0.3);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.26, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    noise.connect(nGain).connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.3);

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

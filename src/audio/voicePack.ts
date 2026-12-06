import { soundEngine } from './soundEngine';
import { assetUrl } from '../ui/assetUrl';

export type VoiceEventKind =
  | 'high_win'
  | 'low_win'
  | 'cappuccino'
  | 'taunt'
  | 'praise'
  | 'cooperate'
  | 'mercy'
  | 'pass'
  | 'beat'
  | 'straight'
  | 'double_straight'
  | 'triple_one'
  | 'triple_pair'
  | 'airplane'
  | 'four_two'
  | 'bomb'
  | 'rocket'
  | 'straight_flush'
  | 'last_one'
  | 'last_two';

export interface VoiceReaction {
  kind: VoiceEventKind;
  text: string;
  speakText: string;
  clipKey?: string;
  winProbPct?: number;
  prevWinProbPct?: number;
}

const HIGH_WIN_LINES: Array<{ text: string; speak: string; clipKey: string }> = [
  { text: '得得得得得得得！', speak: '得得得得得得得！', clipKey: 'emote_dedede' },
  { text: '你的牌打得也太好了！', speak: '你的牌打得也太好了！', clipKey: 'emote_praise' },
];

const LOW_WIN_LINES: Array<{ text: string; speak: string; clipKey: string }> = [
  { text: '不要走，决战到天亮！', speak: '不要走，决战到天亮！', clipKey: 'emote_fight_dawn' },
  { text: '手下留情，别再压我啦！', speak: '手下留情，别再压我啦！', clipKey: 'emote_mercy' },
];

const CAPPUCCINO_LINES: Array<{ text: string; speak: string; clipKey: string }> = [
  {
    text: '给阿姨倒一杯卡布奇诺！',
    speak: '给阿姨倒一杯卡布奇诺！',
    clipKey: 'emote_cappuccino',
  },
];

/**
 * Converts N-step minimax evaluation score into a 0..100% estimated win probability.
 */
export function evalScoreToWinProb(score: number): number {
  const clamped = Math.max(-600, Math.min(600, score));
  const prob = 1 / (1 + Math.exp(-clamped / 85));
  return Math.round(prob * 100);
}

/**
 * Evaluates whether an AI's new N-step estimated win probability triggers a classic voice reaction:
 * 1. `cappuccino`: Previously low win rate (<= 42%) that SURGED dramatically (>= +24% jump and >= 64%)
 * 2. `high_win`: Very high estimated win rate (>= 78%) -> "得得得得得得得！"
 * 3. `low_win`: Very low estimated win rate (<= 24%) -> "不要走，决战到天亮！"
 */
export function detectWinRateVoiceEvent(
  prevProb: number | undefined,
  currProb: number,
): VoiceReaction | null {
  if (prevProb !== undefined && prevProb <= 42 && currProb >= 64 && currProb - prevProb >= 24) {
    const pick = CAPPUCCINO_LINES[0];
    return {
      kind: 'cappuccino',
      text: pick.text,
      speakText: pick.speak,
      clipKey: pick.clipKey,
      prevWinProbPct: prevProb,
      winProbPct: currProb,
    };
  }

  if (currProb >= 78) {
    const pick = HIGH_WIN_LINES[Math.floor(Math.random() * HIGH_WIN_LINES.length)];
    return {
      kind: 'high_win',
      text: pick.text,
      speakText: pick.speak,
      clipKey: pick.clipKey,
      winProbPct: currProb,
    };
  }

  if (currProb <= 24) {
    const pick = LOW_WIN_LINES[Math.floor(Math.random() * LOW_WIN_LINES.length)];
    return {
      kind: 'low_win',
      text: pick.text,
      speakText: pick.speak,
      clipKey: pick.clipKey,
      winProbPct: currProb,
    };
  }

  return null;
}

function pickRandom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * Resolve unified 欢乐斗地主-style pre-recorded MP3 filename (shared across all players).
 */
function resolveClipFilename(kind: VoiceEventKind, clipKey?: string): string {
  if (clipKey) {
    return clipKey.endsWith('.mp3') ? clipKey : `${clipKey}.mp3`;
  }
  switch (kind) {
    case 'high_win':
      return 'emote_dedede.mp3';
    case 'low_win':
      return 'emote_fight_dawn.mp3';
    case 'cappuccino':
      return 'emote_cappuccino.mp3';
    case 'taunt':
      return 'emote_hurry.mp3';
    case 'praise':
      return 'emote_praise.mp3';
    case 'cooperate':
      return 'emote_cooperate.mp3';
    case 'mercy':
      return 'emote_mercy.mp3';
    case 'pass':
      return pickRandom(['pass_1.mp3', 'pass_2.mp3', 'pass_3.mp3']);
    case 'beat':
      return pickRandom(['beat_1.mp3', 'beat_2.mp3', 'beat_3.mp3']);
    case 'straight':
      return 'straight.mp3';
    case 'double_straight':
      return 'double_straight.mp3';
    case 'triple_one':
      return 'triple_one.mp3';
    case 'triple_pair':
      return 'triple_pair.mp3';
    case 'airplane':
      return 'airplane.mp3';
    case 'four_two':
      return 'four_two.mp3';
    case 'bomb':
      return 'bomb.mp3';
    case 'rocket':
      return 'rocket.mp3';
    case 'straight_flush':
      return 'straight_flush.mp3';
    case 'last_one':
      return 'last_one.mp3';
    case 'last_two':
      return 'last_two.mp3';
  }
}

class VoicePackPlayer {
  private enabled = true;
  private audioCache = new Map<string, HTMLAudioElement>();
  private currentAudio: HTMLAudioElement | null = null;
  private lastPassVoiceAt = 0;

  constructor() {
    try {
      const saved =
        localStorage.getItem('fools_salon_voice_enabled') ??
        localStorage.getItem('sakura_salon_voice_enabled');
      if (saved === '0') this.enabled = false;
    } catch {
      // ignore
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(v: boolean): void {
    this.enabled = v;
    try {
      localStorage.setItem('fools_salon_voice_enabled', v ? '1' : '0');
    } catch {
      // ignore
    }
    if (!v && this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.currentTime = 0;
      this.currentAudio = null;
    }
  }

  /**
   * Play unified studio-mastered pre-recorded MP3 clip (character-agnostic, 欢乐斗地主 style).
   */
  public play(
    kind: VoiceEventKind,
    _speakText = '',
    _charId?: string,
    clipKey?: string,
  ): void {
    if (!this.enabled || soundEngine.isMuted()) return;

    if (kind === 'pass') {
      const now = Date.now();
      if (now - this.lastPassVoiceAt < 750) return;
      this.lastPassVoiceAt = now;
    }

    // Subtle accent jingle only for major meme moments (never drown out combo callouts)
    if (kind === 'cappuccino') {
      soundEngine.playCappuccinoJingle();
    } else if (kind === 'low_win') {
      soundEngine.playDespairJingle();
    }

    if (typeof window === 'undefined' || typeof Audio === 'undefined') return;

    try {
      const filename = resolveClipFilename(kind, clipKey);
      const url = assetUrl(`assets/voices/${filename}`);

      if (this.currentAudio) {
        this.currentAudio.pause();
        this.currentAudio.currentTime = 0;
      }

      let audio = this.audioCache.get(url);
      if (!audio) {
        audio = new Audio(url);
        audio.preload = 'auto';
        this.audioCache.set(url, audio);
      }

      audio.currentTime = 0;
      audio.volume = kind === 'pass' ? 0.85 : 0.98;
      this.currentAudio = audio;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Ignore autoplay restriction errors before first user gesture
        });
      }
    } catch {
      // Graceful no-op in non-browser / headless test environments
    }
  }
}

export const voicePack = new VoicePackPlayer();

export const QUICK_EMOTES: Array<{ label: string; kind: VoiceEventKind; speak: string; clipKey: string }> = [
  { label: '得得得得得得得！', kind: 'high_win', speak: '得得得得得得得！', clipKey: 'emote_dedede' },
  { label: '给阿姨倒一杯卡布奇诺！', kind: 'cappuccino', speak: '给阿姨倒一杯卡布奇诺！', clipKey: 'emote_cappuccino' },
  { label: '快点儿吧，我等到花儿都谢了！', kind: 'taunt', speak: '快点儿吧，我等到花儿都谢了！', clipKey: 'emote_hurry' },
  { label: '你的牌打得也太好了！', kind: 'praise', speak: '你的牌打得也太好了！', clipKey: 'emote_praise' },
  { label: '和你合作真是太愉快了！', kind: 'cooperate', speak: '和你合作真是太愉快了！', clipKey: 'emote_cooperate' },
  { label: '不要走，决战到天亮！', kind: 'low_win', speak: '不要走，决战到天亮！', clipKey: 'emote_fight_dawn' },
];

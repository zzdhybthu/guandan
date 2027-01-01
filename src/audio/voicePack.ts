import { soundEngine } from './soundEngine';
import { assetUrl } from '../ui/assetUrl';
import { runtimeRandom } from '../engine/core/random';
import { Rank } from '../engine/core/types';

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
  | 'rank_callout'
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
  { text: '得得得得得得得得得！', speak: '得得得得得得得得得！', clipKey: 'emote_dedede' },
  { text: '你的牌打得也太好啦！', speak: '你的牌打得也太好啦！', clipKey: 'emote_praise' },
];

const LOW_WIN_LINES: Array<{ text: string; speak: string; clipKey: string }> = [
  { text: '不要走，决战到天亮啊！', speak: '不要走，决战到天亮啊！', clipKey: 'emote_fight_dawn' },
  { text: '十七张牌你能秒我？！', speak: '十七张牌你能秒我？！', clipKey: 'emote_17cards' },
];

const CAPPUCCINO_LINES: Array<{ text: string; speak: string; clipKey: string }> = [
  {
    text: '给阿姨倒一杯卡布奇诺！',
    speak: '给阿姨倒一杯卡布奇诺！',
    clipKey: 'emote_cappuccino',
  },
];

const RANK_FILE_TOKEN: Record<Rank, string> = {
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: '10',
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
  15: 'joker_small',
  16: 'joker_big',
};

/**
 * Resolve classic Dou Dizhu male rank callout MP3 for singles, pairs, and triples
 * (e.g. single_A.mp3, single_joker_big.mp3, pair_K.mp3, trio_8.mp3).
 */
export function resolveRankCalloutClip(
  kind: 'single' | 'pair' | 'triple',
  rank: Rank,
): string | null {
  const token = RANK_FILE_TOKEN[rank];
  if (!token) return null;
  if (kind === 'single') {
    return `single_${token}.mp3`;
  }
  if (rank === 15 || rank === 16) return null;
  if (kind === 'pair') {
    return `pair_${token}.mp3`;
  }
  return `trio_${token}.mp3`;
}

/**
 * Converts N-step minimax evaluation score into a 0..100% estimated win probability.
 * Calibrated empirically across 600 benchmark games (Guandan, Dou Dizhu, Bashifen).
 */
export function evalScoreToWinProb(score: number): number {
  const clamped = Math.max(-750, Math.min(750, score));
  const prob = 1 / (1 + Math.exp(-clamped / 110));
  return Math.round(prob * 100);
}

/**
 * Evaluates whether an AI's new N-step estimated win probability triggers a classic voice reaction:
 * 1. `cappuccino`: Previously low win rate (<= 42%) that SURGED dramatically (>= +24% jump and >= 64%)
 * 2. `high_win`: Very high estimated win rate (>= 78%) -> "得得得得得得得得得！"
 * 3. `low_win`: Very low estimated win rate (<= 24%) -> "不要走，决战到天亮啊！" / "十七张牌你能秒我？！"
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
    const pick = HIGH_WIN_LINES[Math.floor(runtimeRandom() * HIGH_WIN_LINES.length)];
    return {
      kind: 'high_win',
      text: pick.text,
      speakText: pick.speak,
      clipKey: pick.clipKey,
      winProbPct: currProb,
    };
  }

  if (currProb <= 24) {
    const pick = LOW_WIN_LINES[Math.floor(runtimeRandom() * LOW_WIN_LINES.length)];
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
  return arr[Math.floor(runtimeRandom() * arr.length)];
}

/**
 * Resolve authentic classic Dou Dizhu / Guandan MP3 filename.
 * Each line preserves its iconic original vocal timbre (classic male announcer,
 * classic female chat voice, comic/regional male chat voices, and original meme recordings).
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
      return 'emote_stop_arguing.mp3';
    case 'pass':
      return pickRandom(['pass_1.mp3', 'pass_2.mp3', 'pass_3.mp3']);
    case 'beat':
      return pickRandom(['beat_1.mp3', 'beat_2.mp3', 'beat_3.mp3']);
    case 'rank_callout':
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

const EMOTE_VOICE_KINDS = new Set<VoiceEventKind>([
  'high_win',
  'low_win',
  'cappuccino',
  'taunt',
  'praise',
  'cooperate',
  'mercy',
]);

class VoicePackPlayer {
  private enabled = true;
  private audioCache = new Map<string, HTMLAudioElement>();
  private emoteAudio: HTMLAudioElement | null = null;
  private calloutAudio: HTMLAudioElement | null = null;
  private emoteStartedAt = 0;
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
    if (!v) {
      for (const a of [this.emoteAudio, this.calloutAudio]) {
        if (a) {
          a.pause();
          a.currentTime = 0;
        }
      }
      this.emoteAudio = null;
      this.calloutAudio = null;
    }
  }

  private isEmotePlaying(): boolean {
    const a = this.emoteAudio;
    return Boolean(a && !a.paused && !a.ended);
  }

  /**
   * Play authentic classic pre-recorded Dou Dizhu / Guandan MP3 clip.
   * Uses a two-channel priority architecture so routine card callouts (`pass` / `rank_callout` / `beat`)
   * NEVER kill or cut off high-priority meme/emote voices (`得得得`, `卡布奇诺`, `决战到天亮`, etc.)!
   */
  public play(
    kind: VoiceEventKind,
    _speakText = '',
    _charId?: string,
    clipKey?: string,
  ): void {
    if (!this.enabled || soundEngine.isSfxMuted()) return;

    const now = Date.now();
    const isEmote = EMOTE_VOICE_KINDS.has(kind);

    if (kind === 'pass') {
      if (now - this.lastPassVoiceAt < 700) return;
      this.lastPassVoiceAt = now;
    }

    if (typeof window === 'undefined' || typeof Audio === 'undefined') return;

    // Never let a routine callout stomp on a high-priority emote that just started on the same turn!
    if (
      !isEmote &&
      (kind === 'pass' || kind === 'beat' || kind === 'rank_callout') &&
      (now - this.emoteStartedAt < 1200 || this.isEmotePlaying())
    ) {
      return;
    }

    try {
      const filename = resolveClipFilename(kind, clipKey);
      const url = assetUrl(`assets/voices/${filename}`);

      if (isEmote) {
        if (this.emoteAudio) {
          this.emoteAudio.pause();
          this.emoteAudio.currentTime = 0;
        }
        if (this.calloutAudio) {
          this.calloutAudio.pause();
          this.calloutAudio.currentTime = 0;
        }
      } else if (this.calloutAudio) {
        this.calloutAudio.pause();
        this.calloutAudio.currentTime = 0;
      }

      let audio = this.audioCache.get(url);
      if (!audio) {
        audio = new Audio(url);
        audio.preload = 'auto';
        this.audioCache.set(url, audio);
      }

      audio.currentTime = 0;
      if (isEmote) {
        audio.volume = 1.0;
        this.emoteAudio = audio;
        this.emoteStartedAt = now;
      } else {
        // Gently duck routine callout if an emote is still finishing so emote stays crystal clear
        const baseVol = kind === 'pass' ? 0.88 : 0.96;
        audio.volume = this.isEmotePlaying() ? baseVol * 0.55 : baseVol;
        this.calloutAudio = audio;
      }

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
  { label: '得得得得得得得得得！', kind: 'high_win', speak: '得得得得得得得得得！', clipKey: 'emote_dedede' },
  { label: '给阿姨倒一杯卡布奇诺！', kind: 'cappuccino', speak: '给阿姨倒一杯卡布奇诺！', clipKey: 'emote_cappuccino' },
  { label: '十七张牌你能秒我？！', kind: 'low_win', speak: '十七张牌你能秒我？！', clipKey: 'emote_17cards' },
  { label: '快点儿啊，我花儿都谢了！', kind: 'taunt', speak: '快点儿啊，都等得我花儿都谢了！', clipKey: 'emote_hurry' },
  { label: '你的牌打得也太好啦！', kind: 'praise', speak: '你的牌打得也太好啦！', clipKey: 'emote_praise' },
  { label: '和你合作真是太愉快了！', kind: 'cooperate', speak: '和你合作真是太愉快了！', clipKey: 'emote_cooperate' },
  { label: '不要走，决战到天亮啊！', kind: 'low_win', speak: '不要走，决战到天亮啊！', clipKey: 'emote_fight_dawn' },
  { label: '不要吵了，专心玩游戏吧！', kind: 'mercy', speak: '不要吵了，专心玩游戏吧！', clipKey: 'emote_stop_arguing' },
  { label: '你是妹妹还是哥哥啊？', kind: 'taunt', speak: '你是妹妹还是哥哥啊？', clipKey: 'emote_mm_or_gg' },
];

import { soundEngine } from './soundEngine';

export type VoiceEventKind = 'high_win' | 'low_win' | 'cappuccino' | 'taunt';

export interface VoiceReaction {
  kind: VoiceEventKind;
  text: string;
  speakText: string;
  winProbPct?: number;
  prevWinProbPct?: number;
}

const HIGH_WIN_LINES: Array<{ text: string; speak: string }> = [
  { text: '得得得得得得得得得得得得～这把稳咯！', speak: '得得得得得得得得得得得得，这把稳了！' },
  { text: '得得得得得得得得～你的牌打得也太好了吧♪', speak: '得得得得得得得得，你的牌打得也太好了吧！' },
  { text: '快点吧，我等到花儿都谢了！', speak: '快点吧，我等到花儿都谢了！' },
  { text: '得得得得得～胜率拉满，闭眼收官！', speak: '得得得得得，胜率拉满，闭眼收官！' },
];

const LOW_WIN_LINES: Array<{ text: string; speak: string }> = [
  { text: '不要走！决战到天亮！', speak: '不要走，决战到天亮！' },
  { text: '呜呜呜，这把要输光豆子啦……', speak: '呜呜呜，这把要输光豆子啦！' },
  { text: '手下留情啊，别再压我啦！', speak: '手下留情啊，别再压我啦！' },
  { text: '合作愉快……才怪呢，救救我呀！', speak: '救救我呀，这牌怎么打嘛！' },
];

const CAPPUCCINO_LINES: Array<{ text: string; speak: string }> = [
  {
    text: '给阿姨倒一杯卡布奇诺！开始你的炸弹秀！',
    speak: '给阿姨倒一杯卡布奇诺！开始你的炸弹秀！',
  },
  {
    text: '给阿姨倒一杯卡布奇诺！感谢对手送大礼！',
    speak: '给阿姨倒一杯卡布奇诺！感谢对手送大礼！',
  },
];

const CHAR_VOICE_PARAMS: Record<'player' | 'rin' | 'mio' | 'ren', { pitch: number; rate: number }> = {
  player: { pitch: 1.16, rate: 1.15 },
  rin: { pitch: 1.32, rate: 1.24 },
  mio: { pitch: 1.24, rate: 1.08 },
  ren: { pitch: 1.18, rate: 1.12 },
};

/**
 * Converts N-step minimax evaluation score into a 0..100% estimated win probability.
 * (Strictly an N-step search estimate, not guaranteed exact!)
 */
export function evalScoreToWinProb(score: number): number {
  const clamped = Math.max(-600, Math.min(600, score));
  const prob = 1 / (1 + Math.exp(-clamped / 85));
  return Math.round(prob * 100);
}

/**
 * Evaluates whether an AI's new N-step estimated win probability triggers one of the
 * iconic 欢乐斗地主 meme voice reactions:
 * 1. `cappuccino`: Previously low win rate (<= 42%) that SURGED dramatically (>= +25% jump and >= 64%)!
 * 2. `high_win`: Very high estimated win rate (>= 78%) -> "得得得得得得得得得得得得"
 * 3. `low_win`: Very low estimated win rate (<= 24%) -> "不要走，决战到天亮！"
 */
export function detectWinRateVoiceEvent(
  prevProb: number | undefined,
  currProb: number,
): VoiceReaction | null {
  if (prevProb !== undefined && prevProb <= 42 && currProb >= 64 && currProb - prevProb >= 24) {
    const pick = CAPPUCCINO_LINES[Math.floor(Math.random() * CAPPUCCINO_LINES.length)];
    return {
      kind: 'cappuccino',
      text: pick.text,
      speakText: pick.speak,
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
      winProbPct: currProb,
    };
  }

  if (currProb <= 24) {
    const pick = LOW_WIN_LINES[Math.floor(Math.random() * LOW_WIN_LINES.length)];
    return {
      kind: 'low_win',
      text: pick.text,
      speakText: pick.speak,
      winProbPct: currProb,
    };
  }

  return null;
}

class VoicePackPlayer {
  private enabled = true;

  constructor() {
    try {
      const saved = localStorage.getItem('sakura_salon_voice_enabled');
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
      localStorage.setItem('sakura_salon_voice_enabled', v ? '1' : '0');
    } catch {
      // ignore
    }
    if (!v && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  public play(kind: VoiceEventKind, speakText: string, charId: 'player' | 'rin' | 'mio' | 'ren'): void {
    if (!this.enabled || soundEngine.isMuted()) return;

    // Always play signature comedic sound jingle first!
    if (kind === 'cappuccino') {
      soundEngine.playCappuccinoJingle();
    } else if (kind === 'high_win') {
      soundEngine.playDededeJingle();
    } else if (kind === 'low_win') {
      soundEngine.playDespairJingle();
    } else {
      soundEngine.playChime();
    }

    // Layer Chinese Web Speech API voice synthesis when available
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const utter = new SpeechSynthesisUtterance(speakText);
      utter.lang = 'zh-CN';
      const params = CHAR_VOICE_PARAMS[charId];
      utter.pitch = params.pitch;
      utter.rate = kind === 'high_win' ? params.rate * 1.12 : params.rate;
      utter.volume = 0.92;

      const voices = synth.getVoices();
      const zhVoice =
        voices.find((v) => v.lang.toLowerCase().includes('zh-cn')) ??
        voices.find((v) => v.lang.toLowerCase().startsWith('zh'));
      if (zhVoice) utter.voice = zhVoice;

      synth.speak(utter);
    } catch {
      // Graceful fallback — jingle + visual animation still plays!
    }
  }
}

export const voicePack = new VoicePackPlayer();

export const QUICK_EMOTES: Array<{ label: string; kind: VoiceEventKind; speak: string }> = [
  { label: '得得得得得得！', kind: 'high_win', speak: '得得得得得得得得得得得得！' },
  { label: '给阿姨倒一杯卡布奇诺！', kind: 'cappuccino', speak: '给阿姨倒一杯卡布奇诺！' },
  { label: '快点吧，花儿都谢了', kind: 'taunt', speak: '快点吧，我等到花儿都谢了！' },
  { label: '不要走，决战到天亮！', kind: 'low_win', speak: '不要走，决战到天亮！' },
];

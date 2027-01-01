import type { AnyGameState } from '..';
import type { GameMove } from '../core/registry';
import { runtimeRandom } from '../core/random';
import { analyzeBashifenPlay, getCardPoints } from '../games/bashifen/rules';

export interface HumanDelayContext {
  state: AnyGameState;
  seat: number;
  move: GameMove;
  legalMoveCount?: number;
  computeElapsedMs: number;
  rng?: () => number;
}

/**
 * Right-skewed human reaction-time multiplier centered near 1.0:
 * real card players cluster tightly around a comfortable rhythm, occasionally
 * making a snappy snap-play (~0.74x) and occasionally pausing a beat longer (~1.45x).
 */
function sampleHumanJitter(rng: () => number): number {
  // Triangular bell in [0.76, 1.24]
  const bell = 0.76 + 0.24 * (rng() + rng());
  const tailRoll = rng();
  if (tailRoll < 0.1) {
    // Occasional brisk snap-play
    return bell * (0.76 + 0.1 * rng());
  }
  if (tailRoll > 0.88) {
    // Occasional thoughtful extra beat
    return bell * (1.2 + 0.3 * rng());
  }
  return bell;
}

/** Subtle per-character personality pacing factor so the 3 AI seats don't feel identical. */
function seatTempoFactor(state: AnyGameState, seat: number): number {
  const charId = state.players[seat]?.characterId;
  switch (charId) {
    case 'rin':
      return 0.93; // 苍月 凛: brisk, decisive strategist
    case 'mio':
      return 1.06; // 白羽 澪: calm, unhurried partner
    case 'ren':
      return 1.02; // 黑崎 岚: analytical, deliberate
    default:
      return 1.0;
  }
}

function isBigPowerPlay(state: AnyGameState, move: GameMove): boolean {
  if (move.type !== 'play') return false;
  if (state.gameId === 'guandan') {
    const combo = move.meta?.combo as { type?: string } | undefined;
    return (
      combo?.type === 'bomb' ||
      combo?.type === 'straight_flush' ||
      combo?.type === 'four_kings'
    );
  }
  if (state.gameId === 'doudizhu') {
    const combo = move.meta?.combo as { type?: string } | undefined;
    return combo?.type === 'bomb' || combo?.type === 'rocket';
  }
  if (state.gameId === 'bashifen' && move.cards && move.cards.length > 0) {
    const an = analyzeBashifenPlay(move.cards, state.currentLevel, state.trumpSuit);
    const isLead = state.currentTrick.length === 0;
    const isRuff =
      !isLead &&
      state.currentTrick[0].analysis.effectiveSuit !== 'trump' &&
      an.effectiveSuit === 'trump';
    const isThrow = isLead && an.components.length > 1;
    return isRuff || isThrow || (an.components.some((c) => c.type === 'tractor') && move.cards.length >= 4);
  }
  return false;
}

function isTableBigBomb(state: AnyGameState): boolean {
  if (state.gameId === 'guandan') {
    const tc = state.tableCombo;
    return Boolean(tc && (tc.type === 'bomb' || tc.type === 'straight_flush' || tc.type === 'four_kings'));
  }
  if (state.gameId === 'doudizhu') {
    const tc = state.tableCombo;
    return Boolean(tc && (tc.type === 'bomb' || tc.type === 'rocket'));
  }
  return false;
}

function isHighStakesSituation(state: AnyGameState, seat: number): boolean {
  if (state.gameId === 'bashifen') {
    // High points on the current trick or final 3 tricks (kitty-capture endgame!)
    const tablePts = state.currentTrick.reduce(
      (sum, tp) => sum + tp.cards.reduce((s, c) => s + getCardPoints(c), 0),
      0,
    );
    return tablePts >= 15 || state.hands[seat].length <= 4;
  }
  // Shedding games: any opponent is down to <= 4 cards (alarm / endgame tension)
  for (let s = 0; s < 4; s++) {
    if (s === seat) continue;
    const n = state.hands[s]?.length ?? 0;
    if (n > 0 && n <= 4) return true;
  }
  return false;
}

/**
 * Computes a realistic human-like remaining wait delay (in ms) before committing an AI's move.
 *
 * Adapts dynamically to:
 *  - Forced/single legal actions (fast glance & click, ~350–700ms)
 *  - Voluntary passes vs passing under a bomb
 *  - Bidding, burying 8 cards, and tribute/return-tribute deliberation
 *  - Leading vs following branching complexity (legalMoveCount & hand size)
 *  - Bomb/rocket/ruff/throw dramatic pauses & high-stakes endgame pressure
 *  - Confident fast finish when emptying the hand
 *  - Right-skewed live runtime randomness & per-character tempo
 *  - Subtracts actual Worker compute time so perceived delay matches target think time.
 */
export function computeHumanThinkDelayMs(ctx: HumanDelayContext): number {
  const { state, seat, move, computeElapsedMs } = ctx;
  const rng = ctx.rng ?? runtimeRandom;
  const legalCount = Math.max(1, ctx.legalMoveCount ?? 2);
  const myHandLen = state.hands[seat]?.length ?? 0;
  const playedLen = move.cards?.length ?? 0;

  let baseMs: number;

  if (move.type === 'bid') {
    // Dou Dizhu bidding: scanning 25 cards to evaluate landlord strength
    const bidVal = Number(move.meta?.bid ?? 0);
    baseMs = bidVal === 3 ? 880 : bidVal === 0 ? 1020 : 1140;
  } else if (move.type === 'bury') {
    // Bashifen burying 8 kitty cards out of 33
    baseMs = 1580;
  } else if (move.type === 'tribute') {
    // Guandan forced largest-card tribute
    baseMs = 660;
  } else if (move.type === 'return_tribute') {
    // Guandan return-tribute takes real structural deliberation
    baseMs = 1120;
  } else if (legalCount <= 1) {
    // Forced single legal move (cannot beat / forced single follow)
    baseMs = move.type === 'pass' ? 470 : 510;
  } else if (move.type === 'pass') {
    // Voluntary pass (had a legal beat but chose to hold back or yield)
    baseMs = isTableBigBomb(state) ? 560 : 840;
  } else {
    // Active play with >= 2 choices
    const isFinalFinish = myHandLen > 0 && playedLen >= myHandLen;
    const isTinyEndgame = myHandLen - playedLen <= 2 && state.gameId !== 'bashifen';
    const isLead =
      state.gameId === 'bashifen'
        ? state.currentTrick.length === 0
        : state.tableCombo === null;

    if (isFinalFinish) {
      // Slapping down the final winning hand briskly!
      baseMs = 460;
    } else if (isBigPowerPlay(state, move)) {
      // Dropping a bomb, rocket, straight flush, ruff, or multi-component throw
      baseMs = 1220;
    } else if (isTinyEndgame) {
      baseMs = 600;
    } else if (isLead) {
      // Leading a fresh turn: scales gently with branching factor
      const complexity = Math.min(340, Math.log2(legalCount) * 65);
      baseMs = 860 + complexity;
    } else {
      // Following / beating an active table play
      const complexity = Math.min(260, Math.log2(legalCount) * 58);
      baseMs = 690 + complexity;
    }

    if (!isFinalFinish && isHighStakesSituation(state, seat)) {
      baseMs *= 1.16;
    }
  }

  const tempo = seatTempoFactor(state, seat);
  const jitter = sampleHumanJitter(rng);
  const targetTotalMs = Math.max(300, Math.min(2750, baseMs * tempo * jitter));
  const remainingMs = Math.round(targetTotalMs - Math.max(0, computeElapsedMs));

  return Math.max(120, remainingMs);
}

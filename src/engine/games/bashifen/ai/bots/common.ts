/**
 * Shared strictly fair (zero-peeking) helpers and state adapters for open-source
 * Bashifen (八十分 / 升级 / 拖拉机) AIs.
 *
 * CRITICAL ZERO-PEEKING INVARIANT:
 *   Never inspect `state.hands[otherSeat]` (only `state.hands[seat]` and public lengths)
 *   and never expose `state.bottomCards` unless `seat === state.bankerSeat && state.phase === 'playing'`
 *   (the banker's own buried 8 cards).
 */

import type { GameMove } from '../../../../core/registry';
import type { Card, Rank, Suit } from '../../../../core/types';
import {
  analyzeBashifenPlay,
  getAvailableDeclarations,
  getCardPoints,
  getEffectiveSuit,
  isLegalBashifenFollow,
} from '../../rules';
import type { BashifenDeclaration, BashifenState } from '../../types';

export type Suit80 = 'S' | 'H' | 'D' | 'C' | 'X';

export interface Card80 {
  suit: Suit80;
  rank: number; // 2..14, 15=SJ, 16=BJ
  id: number;   // 0..107
}

export interface View80 {
  phase: 'deal' | 'discard' | 'lead' | 'follow';
  seat: number;
  myTeam: 0 | 1;
  hand: Card80[];
  trumpRank: number;
  trump: { suit: 'S' | 'H' | 'D' | 'C' | null; rank: number };
  declSeat: number;
  curDecl: { seat: number; suit: 'S' | 'H' | 'D' | 'C' | null; strength: number } | null;
  decl: { seat: number; suit: 'S' | 'H' | 'D' | 'C' | null; strength: number } | null;
  declLog: Array<{ seat: number; suit: 'S' | 'H' | 'D' | 'C' | null; strength: number }>;
  rebelHappened: boolean;
  dealerKnown: boolean;
  dealer: number;
  firstTaker: number;
  levels: [number, number];
  played: [number, number];
  gates: number[];
  round: number;
  kittySize: number;
  trickNo: number;
  history: Array<{ seat: number; cards: Card80[] }>;
  buriedKnown: Card80[];
}

const SUIT_TO_80: Record<Suit, Suit80> = {
  spade: 'S',
  heart: 'H',
  diamond: 'D',
  club: 'C',
  joker: 'X',
};

const SUIT_IDX_80: Record<Suit, number> = {
  spade: 0,
  heart: 1,
  diamond: 2,
  club: 3,
  joker: 4,
};

export const SUIT80_TO_OURS: Record<'S' | 'H' | 'D' | 'C', Suit> = {
  S: 'spade',
  H: 'heart',
  D: 'diamond',
  C: 'club',
};

export function cardTo80(c: Card): Card80 {
  const type = c.rank === 15 ? 52 : c.rank === 16 ? 53 : SUIT_IDX_80[c.suit] * 13 + (c.rank - 2);
  return {
    suit: SUIT_TO_80[c.suit],
    rank: c.rank,
    id: (c.deckIndex & 1) * 54 + type,
  };
}

export function trumpSuitTo80(trumpSuit: Suit | null): 'S' | 'H' | 'D' | 'C' | null {
  if (!trumpSuit || trumpSuit === 'joker') return null;
  return SUIT_TO_80[trumpSuit] as 'S' | 'H' | 'D' | 'C';
}

/**
 * Build a strictly fair ChannonTian/80fen `view` object from our `BashifenState`.
 * `includeCurrentTrickInHistory`: true for 80fen-contest & v0.x engines (matches contest README §2),
 * false if caller passes plays separately without trailing trick duplication (nn-rl3 handles both).
 */
export function buildView80(
  state: BashifenState,
  seat: number,
  includeCurrentTrickInHistory = true,
): { view: View80; plays80: Array<{ seat: number; cards: Card80[] }>; idMap: Map<number, Card> } {
  const idMap = new Map<number, Card>();
  const hand80 = state.hands[seat].map((c) => {
    const c80 = cardTo80(c);
    idMap.set(c80.id, c);
    return c80;
  });

  // Extract strictly public completed + current trick plays from state.history
  const playHistory: Array<{ seat: number; cards: Card80[] }> = [];
  for (const ev of state.history) {
    if (ev.actionType === 'play' && ev.cards.length > 0) {
      playHistory.push({ seat: ev.seat, cards: ev.cards.map(cardTo80) });
    }
  }

  const plays80 = state.currentTrick.map((p) => ({
    seat: p.seat,
    cards: p.cards.map(cardTo80),
  }));

  // Ensure history ends cleanly with either completed tricks only or completed + current trick
  const curLen = plays80.length;
  const completedCount = playHistory.length - curLen;
  const history = includeCurrentTrickInHistory
    ? playHistory
    : playHistory.slice(0, Math.max(0, completedCount));

  const trump80 = { suit: trumpSuitTo80(state.trumpSuit), rank: state.currentLevel };
  const declObj = state.declaration
    ? {
        seat: state.declaration.seat,
        suit: trumpSuitTo80(state.declaration.suit),
        strength: state.declaration.strength,
      }
    : null;

  // Banker knows the 8 cards they themselves buried; other seats NEVER see bottomCards!
  const buriedKnown =
    state.phase === 'playing' && seat === state.bankerSeat
      ? state.bottomCards.map(cardTo80)
      : [];

  const phase: View80['phase'] =
    state.phase === 'burying'
      ? 'discard'
      : state.phase === 'drawing' || state.phase === 'declaring'
        ? 'deal'
        : curLen === 0
          ? 'lead'
          : 'follow';

  const view: View80 = {
    phase,
    seat,
    myTeam: (seat % 2) as 0 | 1,
    hand: hand80,
    trumpRank: state.currentLevel,
    trump: trump80,
    declSeat: state.bankerSeat,
    curDecl: declObj,
    decl: declObj,
    declLog: declObj ? [declObj] : [],
    rebelHappened: false,
    dealerKnown: !state.isFirstRound,
    dealer: state.isFirstRound ? -1 : state.bankerSeat,
    firstTaker: state.starterSeat,
    levels: [state.teamLevels[0], state.teamLevels[1]],
    played: [-1, -1],
    gates: [2, 5, 10, 13],
    round: Math.max(0, state.roundNumber - 1),
    kittySize: 8,
    trickNo: Math.floor(Math.max(0, completedCount) / 4),
    history,
    buriedKnown,
  };

  return { view, plays80, idMap };
}

/** Map selected 80fen cards back to exact `Card` instances in `state.hands[seat]`. */
export function resolveCards80(
  selected: ReadonlyArray<{ id?: number; suit?: string; rank?: number }> | null | undefined,
  hand: readonly Card[],
  idMap: Map<number, Card>,
): Card[] | null {
  if (!selected || selected.length === 0) return null;
  const used = new Set<string>();
  const out: Card[] = [];
  for (const sc of selected) {
    let matched: Card | undefined;
    if (typeof sc.id === 'number') {
      const cand = idMap.get(sc.id);
      if (cand && !used.has(cand.id)) matched = cand;
    }
    if (!matched && sc.suit && typeof sc.rank === 'number') {
      const suitOur: Suit =
        sc.suit === 'X' ? 'joker' : SUIT80_TO_OURS[sc.suit as 'S' | 'H' | 'D' | 'C'] ?? 'joker';
      matched = hand.find((c) => !used.has(c.id) && c.suit === suitOur && c.rank === sc.rank);
    }
    if (!matched) return null;
    used.add(matched.id);
    out.push(matched);
  }
  return out;
}

/**
 * Convert an AI's chosen `cards` into a guaranteed-legal `GameMove` on `BashifenPlugin`.
 * Validates against `BashifenPlugin`'s exact bury / lead / follow rules; falls back smoothly
 * to the closest legal move in `legalMoves` if an external engine hits a subtle rule dialect difference.
 */
export function buildLegalBashifenMove(
  state: BashifenState,
  seat: number,
  chosenCards: Card[] | null,
  legalMoves: GameMove[],
): GameMove {
  const hand = state.hands[seat];

  if (state.phase === 'burying') {
    if (chosenCards && chosenCards.length === 8) {
      const uniq = new Set(chosenCards.map((c) => c.id));
      const inHand = new Set(hand.map((c) => c.id));
      if (uniq.size === 8 && chosenCards.every((c) => inHand.has(c.id))) {
        return {
          type: 'bury',
          seat,
          cards: chosenCards,
          label: '扣底 8 张',
        };
      }
    }
    return legalMoves[0];
  }

  if (chosenCards && chosenCards.length > 0) {
    // Fast exact match against legalMoves first
    const key = chosenCards
      .map((c) => c.id)
      .sort()
      .join(',');
    const exact = legalMoves.find(
      (m) =>
        m.cards &&
        m.cards.length === chosenCards.length &&
        m.cards
          .map((c) => c.id)
          .sort()
          .join(',') === key,
    );
    if (exact) return exact;

    // Otherwise validate directly against BashifenPlugin rules (legalMoves may prune some valid combos)
    const level = state.currentLevel;
    const trump = state.trumpSuit;
    const inHand = new Set(hand.map((c) => c.id));
    const uniq = new Set(chosenCards.map((c) => c.id));
    if (uniq.size === chosenCards.length && chosenCards.every((c) => inHand.has(c.id))) {
      if (state.currentTrick.length === 0) {
        const analysis = analyzeBashifenPlay(chosenCards, level, trump);
        if (analysis.valid) {
          return {
            type: 'play',
            seat,
            cards: chosenCards,
            label: analysis.label,
            meta: { analysis },
          };
        }
      } else {
        const leadAnalysis = state.currentTrick[0].analysis;
        const check = isLegalBashifenFollow(chosenCards, hand, leadAnalysis, level, trump);
        if (check.legal) {
          const analysis = analyzeBashifenPlay(chosenCards, level, trump);
          return {
            type: 'play',
            seat,
            cards: chosenCards,
            label: analysis.label || '垫牌',
            meta: { analysis },
          };
        }
      }
    }

    // Closest fallback in legalMoves by card overlap
    let best = legalMoves[0];
    let bestOverlap = -1;
    const chosenFaces = new Map<string, number>();
    for (const c of chosenCards) {
      const k = `${c.suit}:${c.rank}`;
      chosenFaces.set(k, (chosenFaces.get(k) ?? 0) + 1);
    }
    for (const m of legalMoves) {
      if (!m.cards) continue;
      let ov = 0;
      const rem = new Map(chosenFaces);
      for (const c of m.cards) {
        const k = `${c.suit}:${c.rank}`;
        const n = rem.get(k) ?? 0;
        if (n > 0) {
          ov++;
          rem.set(k, n - 1);
        }
      }
      if (ov > bestOverlap) {
        bestOverlap = ov;
        best = m;
      }
    }
    return best;
  }

  return legalMoves[0];
}

/** Shared sensible fallback declaration recommender (strictly zero-peeking on own hand). */
export function chooseHeuristicDeclaration(
  state: BashifenState,
  seat: number,
  hand: readonly Card[],
): BashifenDeclaration | null {
  const options = getAvailableDeclarations(hand, seat, state.currentLevel, state.declaration);
  if (options.length === 0) return null;

  const isReinforce =
    state.declaration &&
    state.declaration.seat === seat &&
    options.some((o) => o.suit === state.declaration!.suit && o.strength > state.declaration!.strength);
  if (isReinforce) {
    return options.find((o) => o.suit === state.declaration!.suit) ?? options[0];
  }

  // Don't override teammate unless upgrading to pair/jokers with huge hand
  if (state.declaration && state.declaration.seat % 2 === seat % 2 && state.declaration.seat !== seat) {
    const bigOverride = options.find((o) => o.strength >= 3);
    if (!bigOverride) return null;
  }

  let best: BashifenDeclaration | null = null;
  let bestScore = -Infinity;
  const level = state.currentLevel;

  for (const opt of options) {
    let sc = opt.strength * 3.2;
    if (opt.suit === 'joker') {
      let lvCnt = 0;
      let aces = 0;
      for (const c of hand) {
        if (c.rank === level) lvCnt++;
        else if (c.rank === 14) aces++;
      }
      sc += lvCnt * 1.4 + aces * 1.2 - 3.5;
    } else {
      let trumpCnt = 0;
      let pts = 0;
      for (const c of hand) {
        if (getEffectiveSuit(c, level, opt.suit) === 'trump') trumpCnt++;
        else pts += getCardPoints(c);
      }
      sc += trumpCnt * 1.1 - pts * 0.02;
    }
    if (sc > bestScore) {
      bestScore = sc;
      best = opt;
    }
  }

  const threshold = hand.length >= 22 ? 6.5 : 8.0;
  return best && bestScore >= threshold ? best : null;
}

/** Dequantize our Q8G64 flat Float32 binary container (`NRL3` / `NBEL`) into an exact Float32Array ArrayBuffer. */
export function dequantizeFlatQ8G64(ab: ArrayBuffer, expectedMagic: string): ArrayBuffer {
  const dv = new DataView(ab);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== expectedMagic) {
    throw new Error(`Invalid model magic: expected ${expectedMagic}, got ${magic}`);
  }
  const headerLen = dv.getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 12, headerLen))) as {
    totalFloats: number;
    tensors: Array<{
      dtype: 'F32' | 'Q8G64';
      shape: number[];
      dstOffset: number;
      n: number;
      offset: number;
      length: number;
      gsize?: number;
      groups?: number;
      scaleOffset?: number;
    }>;
  };
  const dataStart = 12 + headerLen;
  const out = new Float32Array(header.totalFloats);

  for (const t of header.tensors) {
    if (t.dtype === 'F32') {
      out.set(new Float32Array(ab, dataStart + t.offset, t.n), t.dstOffset);
    } else {
      const [m, k] = t.shape;
      const gsize = t.gsize ?? 64;
      const groups = t.groups ?? Math.ceil(k / gsize);
      const scales = new Float32Array(ab, dataStart + t.scaleOffset!, m * groups);
      const q = new Int8Array(ab, dataStart + t.offset, m * k);
      for (let r = 0; r < m; r++) {
        const srcRow = r * k;
        const dstRow = t.dstOffset + srcRow;
        const sRow = r * groups;
        for (let g = 0; g < groups; g++) {
          const sc = scales[sRow + g];
          const c0 = g * gsize;
          const c1 = Math.min(k, c0 + gsize);
          for (let c = c0; c < c1; c++) {
            out[dstRow + c] = q[srcRow + c] * sc;
          }
        }
      }
    }
  }
  return out.buffer;
}

/** Deterministic PRNG helper seeded purely from public state (for engines needing a seed). */
export function publicBashifenHash(state: BashifenState, seat: number): number {
  let h = 2166136261 >>> 0;
  h = Math.imul(h ^ (state.roundNumber + 7), 16777619) >>> 0;
  h = Math.imul(h ^ (state.turnCounter + 13), 16777619) >>> 0;
  h = Math.imul(h ^ (seat + 3), 16777619) >>> 0;
  h = Math.imul(h ^ (state.defenderPoints + 19), 16777619) >>> 0;
  for (const c of state.hands[seat]) {
    const c80 = cardTo80(c);
    h = Math.imul(h ^ c80.id, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function suitOfRankList(level: Rank): number {
  return level;
}

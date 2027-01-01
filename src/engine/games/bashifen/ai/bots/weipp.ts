/**
 * Faithful zero-peeking TypeScript port of Weipp7/ShengJi-room (`packages/bot/src/play.ts`).
 * Source: https://github.com/Weipp7/ShengJi-room
 *
 * Implements hypergeometric card-distribution inference:
 *  - Exact `probabilityNoSuccess` & `probabilityAllInZone` hypergeometric calculators over
 *    remaining eligible seats + unknown kitty
 *  - Probable-throw (甩牌) probability evaluator (leads throw if success prob >= 0.72)
 *  - Singleton-Ace / King-establishment / Tractor / Strong-pair lead priorities
 *  - Minimal-point-win, secure-trump-ruff, and partner point-feeding follow tactics.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank, Suit } from '../../../../core/types';
import {
  analyzeBashifenPlay,
  determineBashifenTrickWinner,
  getBashifenOrderValue,
  getCardPoints,
  getEffectiveSuit,
  sumPoints,
} from '../../rules';
import type { BashifenState, BashifenTrickPlay, EffectiveSuit } from '../../types';
import { buildLegalBashifenMove } from './common';

const PLAIN_SUITS: Suit[] = ['spade', 'heart', 'club', 'diamond'];

function probNoSuccess(total: number, successes: number, draws: number): number {
  if (successes <= 0 || draws <= 0) return 1;
  if (total <= 0 || draws > total || total - successes < draws) return 0;
  let p = 1;
  for (let i = 0; i < draws; i++) p *= (total - successes - i) / (total - i);
  return Math.max(0, Math.min(1, p));
}

function probAllInZone(total: number, draws: number, k: number): number {
  if (k <= 0) return 1;
  if (draws < k || total < k) return 0;
  let p = 1;
  for (let i = 0; i < k; i++) p *= (draws - i) / (total - i);
  return Math.max(0, Math.min(1, p));
}

function buildHyperMemory(state: BashifenState, seat: number) {
  const level = state.currentLevel;
  const trump = state.trumpSuit;
  const seenKey = new Map<string, number>();
  const addSeen = (c: Card) => {
    const k = `${c.suit}:${c.rank}`;
    seenKey.set(k, (seenKey.get(k) ?? 0) + 1);
  };
  for (const c of state.hands[seat]) addSeen(c);
  const knowsKitty = seat === state.bankerSeat && state.phase === 'playing';
  if (knowsKitty) {
    for (const c of state.bottomCards) addSeen(c);
  }
  const playEvents = state.history.filter((e) => e.actionType === 'play' && e.cards.length > 0);
  for (const ev of playEvents) {
    for (const c of ev.cards) addSeen(c);
  }

  const voids: Array<Set<EffectiveSuit>> = [new Set(), new Set(), new Set(), new Set()];
  const completedLen = Math.max(0, playEvents.length - state.currentTrick.length);
  for (let i = 0; i + 4 <= completedLen; i += 4) {
    const leadEs = getEffectiveSuit(playEvents[i].cards[0], level, trump);
    for (let k = 1; k < 4; k++) {
      const ev = playEvents[i + k];
      if (ev.cards.some((c) => getEffectiveSuit(c, level, trump) !== leadEs)) {
        voids[ev.seat].add(leadEs);
      }
    }
  }
  if (state.currentTrick.length > 1) {
    const leadEs = state.currentTrick[0].analysis.effectiveSuit;
    if (leadEs !== 'mixed') {
      for (let k = 1; k < state.currentTrick.length; k++) {
        const p = state.currentTrick[k];
        if (p.cards.some((c) => getEffectiveSuit(c, level, trump) !== leadEs)) {
          voids[p.seat].add(leadEs);
        }
      }
    }
  }

  const handCounts = [
    state.hands[0].length,
    state.hands[1].length,
    state.hands[2].length,
    state.hands[3].length,
  ];
  const unknownKittyCount = knowsKitty ? 0 : 8;

  const eligiblePool = (es: EffectiveSuit) => {
    const seats = [0, 1, 2, 3].filter((s) => s !== seat && !voids[s].has(es));
    const total = unknownKittyCount + seats.reduce((a, s) => a + handCounts[s], 0);
    return { seats, total };
  };

  // Unseen cards matching effective suit + order value
  const unseenInSuit = (es: EffectiveSuit): Array<{ ov: number; count: number }> => {
    const out: Array<{ ov: number; count: number }> = [];
    for (const s of PLAIN_SUITS) {
      for (let r = 2; r <= 14; r++) {
        const d: Card = { id: '', deckIndex: 0, suit: s, rank: r as Rank };
        if (getEffectiveSuit(d, level, trump) !== es) continue;
        const rem = Math.max(0, 2 - (seenKey.get(`${s}:${r}`) ?? 0));
        if (rem > 0) out.push({ ov: getBashifenOrderValue(d, level, trump), count: rem });
      }
    }
    if (es === 'trump') {
      for (const jr of [15, 16] as const) {
        const d: Card = { id: '', deckIndex: 0, suit: 'joker', rank: jr };
        const rem = Math.max(0, 2 - (seenKey.get(`joker:${jr}`) ?? 0));
        if (rem > 0) out.push({ ov: getBashifenOrderValue(d, level, trump), count: rem });
      }
    }
    return out;
  };

  const oppBeatProb = (es: EffectiveSuit, ov: number, isPair: boolean): number => {
    const pool = eligiblePool(es);
    const items = unseenInSuit(es);
    const opps = [(seat + 1) % 4, (seat + 3) % 4].filter((s) => !voids[s].has(es));
    if (opps.length === 0 || pool.total <= 0) return 0;

    if (!isPair) {
      const higherCnt = items.filter((x) => x.ov > ov).reduce((a, x) => a + x.count, 0);
      if (higherCnt === 0) return 0;
      let noneOpp = 1;
      for (const op of opps) {
        noneOpp *= probNoSuccess(pool.total, higherCnt, handCounts[op]);
      }
      return 1 - noneOpp;
    }

    const higherPairs = items.filter((x) => x.ov > ov && x.count >= 2).length;
    if (higherPairs === 0) return 0;
    let noneOpp = 1;
    for (const op of opps) {
      let opNone = 1;
      for (let i = 0; i < higherPairs; i++) {
        opNone *= 1 - probAllInZone(pool.total, handCounts[op], 2);
      }
      noneOpp *= opNone;
    }
    return 1 - noneOpp;
  };

  const oppRuffProb = (es: EffectiveSuit): number => {
    if (es === 'trump') return 0;
    let pNone = 1;
    const trPool = eligiblePool('trump');
    const trCount = unseenInSuit('trump').reduce((a, x) => a + x.count, 0);
    for (const op of [(seat + 1) % 4, (seat + 3) % 4]) {
      if (voids[op].has(es) && !voids[op].has('trump')) {
        const hasTr = 1 - probNoSuccess(trPool.total, trCount, handCounts[op]);
        pNone *= 1 - hasTr;
      }
    }
    return 1 - pNone;
  };

  return { voids, oppBeatProb, oppRuffProb, handCounts };
}

function buryWeipp(state: BashifenState, seat: number, legalMoves: GameMove[]): GameMove {
  const hand = state.hands[seat].slice();
  const level = state.currentLevel;
  const trump = state.trumpSuit;
  const suitCnt = new Map<EffectiveSuit, number>();
  const exactCnt = new Map<string, number>();
  for (const c of hand) {
    const es = getEffectiveSuit(c, level, trump);
    suitCnt.set(es, (suitCnt.get(es) ?? 0) + 1);
    const k = `${c.suit}:${c.rank}`;
    exactCnt.set(k, (exactCnt.get(k) ?? 0) + 1);
  }
  const scored = hand
    .map((c) => {
      const es = getEffectiveSuit(c, level, trump);
      const ov = getBashifenOrderValue(c, level, trump);
      const pts = getCardPoints(c);
      const pair = (exactCnt.get(`${c.suit}:${c.rank}`) ?? 0) >= 2;
      let keep = 0;
      if (es === 'trump') keep = 200 + ov * 6;
      else {
        const len = suitCnt.get(es) ?? 0;
        keep = ov * 3.2 + (ov === 12 ? 28 : 0) + (pair ? 22 : 0) + pts * 2.2;
        if (len <= 3 && ov < 12 && !pair) keep -= 35;
      }
      return { c, keep };
    })
    .sort((a, b) => a.keep - b.keep);
  return buildLegalBashifenMove(
    state,
    seat,
    scored.slice(0, 8).map((x) => x.c),
    legalMoves,
  );
}

export function createWeippHypergeoBot(): GameBot<BashifenState> {
  return {
    id: 'bf-weipp-hypergeo',
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'burying') {
        return { move: buryWeipp(state, seat, legalMoves), score: 0 };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const level = state.currentLevel;
      const trump = state.trumpSuit;
      const hand = state.hands[seat];
      const mem = buildHyperMemory(state, seat);
      const isLead = state.currentTrick.length === 0;
      const scored: Array<{ move: GameMove; score: number }> = [];

      if (isLead) {
        const suitLen = new Map<EffectiveSuit, number>();
        for (const c of hand) {
          const es = getEffectiveSuit(c, level, trump);
          suitLen.set(es, (suitLen.get(es) ?? 0) + 1);
        }
        for (const m of legalMoves) {
          const cards = m.cards ?? [];
          const an = analyzeBashifenPlay(cards, level, trump);
          const es = an.effectiveSuit === 'mixed' ? 'trump' : an.effectiveSuit;
          const ruffP = mem.oppRuffProb(es);
          const pts = sumPoints(cards);
          let s = 0;

          if (an.structureType === 'throw') {
            let safeP = 1 - ruffP;
            for (const cp of an.components) {
              const bp = mem.oppBeatProb(es, cp.orderValue, cp.type !== 'single');
              safeP *= 1 - bp;
            }
            // Probable-throw threshold from Weipp7 (`>= 0.72`)
            s = safeP >= 0.72 ? 60 + safeP * 40 + cards.length * 4 : -60;
          } else if (an.structureType === 'tractor') {
            const bp = mem.oppBeatProb(es, an.topValue, true);
            const winP = (1 - bp) * (1 - ruffP);
            s = 35 + winP * 45 + an.tractorLen * 14 - pts * (1 - winP) * 1.5;
          } else if (an.structureType === 'pair') {
            const bp = mem.oppBeatProb(es, an.topValue, true);
            const winP = (1 - bp) * (1 - ruffP);
            s = 24 + winP * 38 - pts * (1 - winP) * 1.8;
          } else {
            const bp = mem.oppBeatProb(es, an.topValue, false);
            const winP = (1 - bp) * (1 - ruffP);
            // Singleton-Ace & King-establishment bonuses
            const singletonAce = es !== 'trump' && an.topValue === 12 && (suitLen.get(es) ?? 0) === 1;
            const estKing = es !== 'trump' && an.topValue === 11 && bp < 0.25;
            s = 12 + winP * 30 + (singletonAce ? 18 : 0) + (estKing ? 10 : 0) - pts * (1 - winP) * 2.0;
            if (es === 'trump' && (suitLen.get('trump') ?? 0) < 6 && bp > 0.3) s -= 15;
          }
          scored.push({ move: m, score: s });
        }
      } else {
        const leadAn = state.currentTrick[0].analysis;
        const leadEs = leadAn.effectiveSuit === 'mixed' ? 'trump' : leadAn.effectiveSuit;
        const prevWinner = state.currentTrick[determineBashifenTrickWinner(state.currentTrick)].seat;
        const mateWin = prevWinner === (seat + 2) % 4;
        const isLast = state.currentTrick.length === 3;
        const tablePts = state.currentTrick.reduce((a, tp) => a + sumPoints(tp.cards), 0);
        const ruffRiskLater = isLast ? 0 : mem.oppRuffProb(leadEs);

        for (const m of legalMoves) {
          const cards = m.cards ?? [];
          const an = analyzeBashifenPlay(cards, level, trump);
          const isRuff = leadEs !== 'trump' && an.effectiveSuit === 'trump';
          const simTrick: BashifenTrickPlay[] = [
            ...state.currentTrick,
            { seat, cards, analysis: an, isRuff },
          ];
          const win = simTrick[determineBashifenTrickWinner(simTrick)].seat === seat;
          const pts = sumPoints(cards);
          const strength = cards.reduce((a, c) => a + getBashifenOrderValue(c, level, trump), 0);
          const trumps = cards.filter((c) => getEffectiveSuit(c, level, trump) === 'trump').length;

          let s = 0;
          if (mateWin && (isLast || ruffRiskLater < 0.35)) {
            // Support teammate: feed points cheaply without overtaking
            s = (win ? -15 : 10) + pts * 4.0 - strength * 0.6 - (leadEs !== 'trump' ? trumps * 15 : 0);
          } else if (win) {
            const beatProb = isLast
              ? 0
              : mem.oppBeatProb(
                  an.effectiveSuit === 'mixed' ? 'trump' : an.effectiveSuit,
                  an.topValue,
                  an.structureType === 'pair' || an.structureType === 'tractor',
                );
            const holdP = (1 - beatProb) * (isRuff ? 1 : 1 - ruffRiskLater);
            s =
              20 +
              holdP * (22 + (tablePts + pts) * 2.4) -
              (1 - holdP) * pts * 2.2 -
              strength * 0.9 -
              (isRuff && tablePts === 0 ? 14 : 0);
          } else {
            // Avoid points strictly (`avoidScore`)
            s = -pts * 4.0 - strength * 0.7 - (leadEs !== 'trump' ? trumps * 14 : 0);
          }
          scored.push({ move: m, score: s });
        }
      }

      scored.sort((a, b) => b.score - a.score);
      return {
        move: scored[0].move,
        score: scored[0].score,
        topCandidates: scored.slice(0, 4).map((x) => ({
          label: x.move.label,
          score: Number(x.score.toFixed(1)),
        })),
      };
    },
  };
}

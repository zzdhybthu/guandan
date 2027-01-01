/**
 * Faithful zero-peeking TypeScript port of Asimovzz/TractorBot (`heu_train_bot.py`)
 * AND jerryyyu/open-shengji (`examples/greedy_bot.py`).
 * Sources:
 *  - https://github.com/Asimovzz/TractorBot
 *  - https://github.com/jerryyyu/open-shengji
 *
 * Exposes two clean lower/mid open-source Bashifen baselines:
 *  - `bf-asimov-heubot`: TractorBot heuristic (trump-first lead preference, cheap-win/point-feed follow)
 *  - `bf-openshengji-greedy`: Open-Shengji greedy bot (strong plain pair/tractor or Ace lead, cheap-cost follow)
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
import type { BashifenState, BashifenTrickPlay } from '../../types';
import { buildLegalBashifenMove } from './common';

function asimovRankWeight(c: Card, level: Rank, trump: Suit | null): number {
  if (c.rank === 16) return 200;
  if (c.rank === 15) return 190;
  if (c.rank === level) return c.suit === trump ? 180 : 170;
  const ov = getBashifenOrderValue(c, level, trump);
  if (trump && trump !== 'joker' && c.suit === trump) return 100 + ov;
  return ov;
}

function burySimple(state: BashifenState, seat: number, legalMoves: GameMove[], keepPts: boolean): GameMove {
  const hand = state.hands[seat].slice();
  const level = state.currentLevel;
  const trump = state.trumpSuit;
  const suitLen = new Map<string, number>();
  const exactCnt = new Map<string, number>();
  for (const c of hand) {
    const es = getEffectiveSuit(c, level, trump);
    suitLen.set(es, (suitLen.get(es) ?? 0) + 1);
    const k = `${c.suit}:${c.rank}`;
    exactCnt.set(k, (exactCnt.get(k) ?? 0) + 1);
  }
  hand.sort((a, b) => {
    const ta = getEffectiveSuit(a, level, trump) === 'trump' ? 1 : 0;
    const tb = getEffectiveSuit(b, level, trump) === 'trump' ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (keepPts) {
      const pa = getCardPoints(a) > 0 ? 1 : 0;
      const pb = getCardPoints(b) > 0 ? 1 : 0;
      if (pa !== pb) return pa - pb;
    }
    const pairA = (exactCnt.get(`${a.suit}:${a.rank}`) ?? 0) >= 2 ? 1 : 0;
    const pairB = (exactCnt.get(`${b.suit}:${b.rank}`) ?? 0) >= 2 ? 1 : 0;
    if (pairA !== pairB) return pairA - pairB;
    const lenA = suitLen.get(getEffectiveSuit(a, level, trump)) ?? 0;
    const lenB = suitLen.get(getEffectiveSuit(b, level, trump)) ?? 0;
    if (lenA !== lenB) return lenA - lenB;
    return getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump);
  });
  return buildLegalBashifenMove(state, seat, hand.slice(0, 8), legalMoves);
}

export function createAsimovHeuBot(): GameBot<BashifenState> {
  return {
    id: 'bf-asimov-heubot',
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'burying') {
        return { move: burySimple(state, seat, legalMoves, false), score: 0 };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const level = state.currentLevel;
      const trump = state.trumpSuit;
      const isLead = state.currentTrick.length === 0;
      let bestMove = legalMoves[0];
      let bestScore = -Infinity;

      if (isLead) {
        for (const m of legalMoves) {
          const cards = m.cards ?? [];
          const es = getEffectiveSuit(cards[0], level, trump);
          const w = asimovRankWeight(cards[0], level, trump);
          const pts = sumPoints(cards);
          let score = 0;
          if (es === 'trump') {
            score += 500 + (w > 150 ? 50 : 0) + (cards.length > 1 ? 200 * cards.length : 0);
          } else {
            if (w > 10) score += 100;
            if (cards.length > 1) score += 150 * cards.length;
            if (pts > 0 && w < 10) score -= 200;
          }
          if (score > bestScore) {
            bestScore = score;
            bestMove = m;
          }
        }
      } else {
        const leadEs = state.currentTrick[0].analysis.effectiveSuit;
        const prevWinner = state.currentTrick[determineBashifenTrickWinner(state.currentTrick)].seat;
        const weWinning = prevWinner % 2 === seat % 2;
        const pot = state.currentTrick.reduce((a, tp) => a + sumPoints(tp.cards), 0);

        for (const m of legalMoves) {
          const cards = m.cards ?? [];
          const an = analyzeBashifenPlay(cards, level, trump);
          const isRuff = leadEs !== 'trump' && an.effectiveSuit === 'trump';
          const simTrick: BashifenTrickPlay[] = [
            ...state.currentTrick,
            { seat, cards, analysis: an, isRuff },
          ];
          const canBeat = simTrick[determineBashifenTrickWinner(simTrick)].seat === seat;
          const pts = sumPoints(cards);
          const w = asimovRankWeight(cards[0], level, trump);
          let score = 0;
          if (weWinning) {
            score = pts * 20 - w * 0.5 - (canBeat ? 30 : 0);
          } else if (canBeat) {
            score = 300 + pot * 15 + pts * 10 - w;
          } else {
            score = -pts * 25 - w;
          }
          if (score > bestScore) {
            bestScore = score;
            bestMove = m;
          }
        }
      }

      return { move: bestMove, score: bestScore };
    },
  };
}

export function createOpenShengjiGreedyBot(): GameBot<BashifenState> {
  return {
    id: 'bf-openshengji-greedy',
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'burying') {
        return { move: burySimple(state, seat, legalMoves, true), score: 0 };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const level = state.currentLevel;
      const trump = state.trumpSuit;
      const costOf = (cards: readonly Card[]) => {
        const pts = sumPoints(cards);
        const tr = cards.filter((c) => getEffectiveSuit(c, level, trump) === 'trump').length;
        const lvSum = cards.reduce((a, c) => a + getBashifenOrderValue(c, level, trump), 0);
        return pts * 1000 + tr * 100 + lvSum;
      };

      if (state.currentTrick.length === 0) {
        // Strong plain pair/tractor (top >= 10), else plain Ace, else cheapest single
        const shaped = legalMoves.filter((m) => {
          const cards = m.cards ?? [];
          if (cards.length < 2) return false;
          const an = analyzeBashifenPlay(cards, level, trump);
          return (
            an.effectiveSuit !== 'trump' &&
            (an.structureType === 'pair' || an.structureType === 'tractor') &&
            an.topValue >= 10
          );
        });
        if (shaped.length > 0) {
          shaped.sort((a, b) => {
            const lenDiff = (b.cards?.length ?? 0) - (a.cards?.length ?? 0);
            if (lenDiff !== 0) return lenDiff;
            const anA = analyzeBashifenPlay(a.cards ?? [], level, trump);
            const anB = analyzeBashifenPlay(b.cards ?? [], level, trump);
            return anB.topValue - anA.topValue;
          });
          return { move: shaped[0], score: 50 };
        }
        const aces = legalMoves.filter(
          (m) =>
            m.cards?.length === 1 &&
            getEffectiveSuit(m.cards[0], level, trump) !== 'trump' &&
            getBashifenOrderValue(m.cards[0], level, trump) === 12,
        );
        if (aces.length > 0) return { move: aces[0], score: 40 };

        const singles = legalMoves.filter((m) => m.cards?.length === 1);
        const pool = singles.length > 0 ? singles : legalMoves;
        pool.sort((a, b) => costOf(a.cards ?? []) - costOf(b.cards ?? []));
        return { move: pool[0], score: 10 };
      }

      // Follow
      const leadEs = state.currentTrick[0].analysis.effectiveSuit;
      const prevPlay = state.currentTrick[determineBashifenTrickWinner(state.currentTrick)];
      const prevWinner = prevPlay.seat;
      const isLast = state.currentTrick.length === 3;
      const onTable = state.currentTrick.reduce((a, tp) => a + sumPoints(tp.cards), 0);
      const strong = prevPlay.analysis.effectiveSuit === 'trump' || prevPlay.analysis.topValue >= 10;

      if (prevWinner === (seat + 2) % 4 && (isLast || strong)) {
        const sorted = legalMoves.slice().sort((a, b) => {
          const pDiff = sumPoints(b.cards ?? []) - sumPoints(a.cards ?? []);
          if (pDiff !== 0) return pDiff;
          const la = (a.cards ?? []).reduce((s, c) => s + getBashifenOrderValue(c, level, trump), 0);
          const lb = (b.cards ?? []).reduce((s, c) => s + getBashifenOrderValue(c, level, trump), 0);
          return la - lb;
        });
        return { move: sorted[0], score: 20 };
      }

      const winning = legalMoves.filter((m) => {
        const cards = m.cards ?? [];
        const an = analyzeBashifenPlay(cards, level, trump);
        const isRuff = leadEs !== 'trump' && an.effectiveSuit === 'trump';
        const simTrick: BashifenTrickPlay[] = [
          ...state.currentTrick,
          { seat, cards, analysis: an, isRuff },
        ];
        return simTrick[determineBashifenTrickWinner(simTrick)].seat === seat;
      });
      if (
        winning.length > 0 &&
        (onTable >= 10 ||
          isLast ||
          getEffectiveSuit(winning[0].cards![0], level, trump) !== 'trump')
      ) {
        winning.sort((a, b) => {
          const ta = (a.cards ?? []).filter((c) => getEffectiveSuit(c, level, trump) === 'trump').length;
          const tb = (b.cards ?? []).filter((c) => getEffectiveSuit(c, level, trump) === 'trump').length;
          if (ta !== tb) return ta - tb;
          const la = (a.cards ?? []).reduce((s, c) => s + getBashifenOrderValue(c, level, trump), 0);
          const lb = (b.cards ?? []).reduce((s, c) => s + getBashifenOrderValue(c, level, trump), 0);
          return la - lb;
        });
        return { move: winning[0], score: 30 };
      }

      const cheapest = legalMoves.slice().sort((a, b) => costOf(a.cards ?? []) - costOf(b.cards ?? []));
      return { move: cheapest[0], score: 0 };
    },
  };
}

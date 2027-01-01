/**
 * Faithful zero-peeking TypeScript port of jding92/shengji-online (`packages/engine/src/bot/{lead,follow,bury,score,knowledge}.ts`).
 * Source: https://github.com/jding92/shengji-online
 *
 * Implements the Expert bot policy:
 *  - Public card knowledge & void inference across all 4 seats
 *  - Safe multi-component throw detection (every component verified as unseen boss)
 *  - Teammate control & later-void-opponent ruff risk estimation when following
 *  - Last-trick kitty protection & point-weighted trick expected-value scoring.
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

function deriveKnowledge(state: BashifenState, seat: number) {
  const level = state.currentLevel;
  const trump = state.trumpSuit;
  const seen = new Map<string, number>();
  const mark = (c: Card) => {
    const k = `${c.suit}:${c.rank}`;
    seen.set(k, (seen.get(k) ?? 0) + 1);
  };
  for (const c of state.hands[seat]) mark(c);
  if (seat === state.bankerSeat && state.phase === 'playing') {
    for (const c of state.bottomCards) mark(c);
  }
  const voids: Array<Set<EffectiveSuit>> = [new Set(), new Set(), new Set(), new Set()];
  const playEvents = state.history.filter((e) => e.actionType === 'play' && e.cards.length > 0);
  for (const ev of playEvents) {
    for (const c of ev.cards) mark(c);
  }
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

  const isKnownBoss = (c: Card): boolean => {
    const es = getEffectiveSuit(c, level, trump);
    const ov = getBashifenOrderValue(c, level, trump);
    for (const s of PLAIN_SUITS) {
      for (let r = 2; r <= 14; r++) {
        const d: Card = { id: '', deckIndex: 0, suit: s, rank: r as Rank };
        if (getEffectiveSuit(d, level, trump) !== es) continue;
        if (getBashifenOrderValue(d, level, trump) > ov && (seen.get(`${s}:${r}`) ?? 0) < 2) {
          return false;
        }
      }
    }
    if (es === 'trump') {
      for (const jr of [15, 16] as const) {
        const d: Card = { id: '', deckIndex: 0, suit: 'joker', rank: jr };
        if (getBashifenOrderValue(d, level, trump) > ov && (seen.get(`joker:${jr}`) ?? 0) < 2) {
          return false;
        }
      }
    }
    return true;
  };

  return { voids, isKnownBoss };
}

function buryJding(state: BashifenState, seat: number, legalMoves: GameMove[]): GameMove {
  const hand = state.hands[seat].slice();
  const level = state.currentLevel;
  const trump = state.trumpSuit;
  const suitLen = new Map<EffectiveSuit, number>();
  const exactCnt = new Map<string, number>();
  for (const c of hand) {
    const es = getEffectiveSuit(c, level, trump);
    suitLen.set(es, (suitLen.get(es) ?? 0) + 1);
    const k = `${c.suit}:${c.rank}`;
    exactCnt.set(k, (exactCnt.get(k) ?? 0) + 1);
  }
  const scored = hand
    .map((c) => {
      const es = getEffectiveSuit(c, level, trump);
      const ov = getBashifenOrderValue(c, level, trump);
      const pts = getCardPoints(c);
      const isPair = (exactCnt.get(`${c.suit}:${c.rank}`) ?? 0) >= 2;
      let keep = es === 'trump' ? 140 + ov * 5 : ov * 3.5 + (isPair ? 16 : 0);
      if (es !== 'trump') {
        const len = suitLen.get(es) ?? 0;
        if (len <= 4 && ov < 12 && !isPair) keep -= 24;
        keep += pts * 1.6;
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

export function createJdingExpertBot(): GameBot<BashifenState> {
  return {
    id: 'bf-jding-expert',
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'burying') {
        return { move: buryJding(state, seat, legalMoves), score: 0 };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const level = state.currentLevel;
      const trump = state.trumpSuit;
      const hand = state.hands[seat];
      const partner = (seat + 2) % 4;
      const { voids, isKnownBoss } = deriveKnowledge(state, seat);
      const isLead = state.currentTrick.length === 0;
      const scored: Array<{ move: GameMove; score: number }> = [];

      if (isLead) {
        for (const m of legalMoves) {
          const cards = m.cards ?? [];
          const an = analyzeBashifenPlay(cards, level, trump);
          const es = an.effectiveSuit === 'mixed' ? 'trump' : an.effectiveSuit;
          const boss = cards.every((c) => isKnownBoss(c));
          if (an.structureType === 'throw' && !boss) {
            scored.push({ move: m, score: -50 });
            continue;
          }
          const strength =
            cards.reduce((a, c) => a + getBashifenOrderValue(c, level, trump), 0) /
            Math.max(1, cards.length * 14);
          const teammateCanRuff = es !== 'trump' && voids[partner].has(es);
          const voidOpps =
            es === 'trump'
              ? 0
              : (voids[(seat + 1) % 4].has(es) ? 1 : 0) + (voids[(seat + 3) % 4].has(es) ? 1 : 0);
          const voidLeadValue = (teammateCanRuff ? 0.9 : 0) - voidOpps * 0.55;
          const winProb = boss ? 0.96 : 0.25 + strength * 0.45;
          const pts = sumPoints(cards);
          const isLastTrick = hand.length === cards.length;
          const spendCost =
            cards.reduce(
              (a, c) =>
                a +
                getBashifenOrderValue(c, level, trump) *
                  (getEffectiveSuit(c, level, trump) === 'trump' ? 0.12 : 0.05),
              0,
            ) / Math.max(1, cards.length);
          const score =
            winProb * (1.8 + pts * 0.08 + (isLastTrick ? 2.5 : 0)) -
            (1 - winProb) * (pts * 0.12) +
            cards.length * 0.15 +
            voidLeadValue -
            spendCost;
          scored.push({ move: m, score });
        }
      } else {
        const leadAn = state.currentTrick[0].analysis;
        const leadEs = leadAn.effectiveSuit === 'mixed' ? 'trump' : leadAn.effectiveSuit;
        const prevWinner = state.currentTrick[determineBashifenTrickWinner(state.currentTrick)].seat;
        const curWinnerIsMate = prevWinner === partner;
        const matePlay = curWinnerIsMate
          ? state.currentTrick.find((p) => p.seat === partner)
          : undefined;
        const laterSeats: number[] = [];
        for (let off = 1; off < 4 - state.currentTrick.length; off++) {
          laterSeats.push((seat + off) % 4);
        }
        const laterVoidOpps =
          leadEs === 'trump'
            ? 0
            : laterSeats.filter((s) => s % 2 !== seat % 2 && voids[s].has(leadEs)).length;
        const mateControl =
          !!matePlay && matePlay.cards.length > 0 && matePlay.cards.every((c) => isKnownBoss(c));
        const mateSecure =
          curWinnerIsMate && (laterSeats.length === 0 || (mateControl && laterVoidOpps === 0));
        const tablePts = state.currentTrick.reduce((a, tp) => a + sumPoints(tp.cards), 0);
        const actsLast = state.currentTrick.length === 3;

        for (const m of legalMoves) {
          const cards = m.cards ?? [];
          const an = analyzeBashifenPlay(cards, level, trump);
          const isRuff = leadEs !== 'trump' && an.effectiveSuit === 'trump';
          const simTrick: BashifenTrickPlay[] = [
            ...state.currentTrick,
            { seat, cards, analysis: an, isRuff },
          ];
          const winSeat = simTrick[determineBashifenTrickWinner(simTrick)].seat;
          const wins = winSeat === seat;
          const mateWins = winSeat === partner;
          const givesToUs = wins || mateWins;
          const controlled = cards.every((c) => isKnownBoss(c));
          const baseWinProb = wins ? (actsLast ? 1 : controlled ? 0.98 : 0.58) : mateWins ? 0.6 : 0;
          const ruffRisk = wins ? laterVoidOpps * 0.3 : 0;
          const effWinProb = Math.max(0, baseWinProb - ruffRisk);
          const pts = sumPoints(cards);
          const totalTrickPts = tablePts + pts;
          const spendCost =
            cards.reduce(
              (a, c) =>
                a +
                getBashifenOrderValue(c, level, trump) *
                  (getEffectiveSuit(c, level, trump) === 'trump' ? 0.14 : 0.05),
              0,
            ) / Math.max(1, cards.length);
          let score =
            (givesToUs ? effWinProb * (1.6 + totalTrickPts * 0.11) : -totalTrickPts * 0.11) -
            spendCost;
          if (mateSecure && wins) score -= 1.4; // avoid overtaking secure partner
          if (mateSecure && !wins) score += pts * 0.14; // feed points to secure partner
          scored.push({ move: m, score });
        }
      }

      scored.sort((a, b) => b.score - a.score);
      return {
        move: scored[0].move,
        score: scored[0].score,
        topCandidates: scored.slice(0, 4).map((x) => ({
          label: x.move.label,
          score: Number(x.score.toFixed(2)),
        })),
      };
    },
  };
}

/**
 * Faithful zero-peeking TypeScript port of xushuodawawang/guandan-ai-lab (`policies.py` + `search.py`).
 * Source: https://github.com/xushuodawawang/guandan-ai-lab
 *
 * Implements `HybridPolicy`:
 *  - Structural hand-cost improvement (`before.cost - after.cost`) + team cooperation + enemy threat
 *  - Bounded determinized endgame search over sampled fair public-consistent allocations
 *    when total remaining cards <= 20.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank } from '../../../../core/types';
import { isGuandanWildcard } from '../../rules';
import { GuandanPlugin } from '../../plugin';
import type { GuandanState } from '../../types';
import {
  chooseSmartTributeMove,
  comboOf,
  getPublicCounts,
  getPublicPlayedCards,
} from './common';

function handFeatures(hand: readonly Card[], level: Rank): { cost: number; estTurns: number } {
  if (hand.length === 0) return { cost: 0, estTurns: 0 };
  const cnt = new Map<number, number>();
  let wilds = 0;
  let highCards = 0;
  for (const c of hand) {
    if (isGuandanWildcard(c, level)) {
      wilds++;
      continue;
    }
    cnt.set(c.rank, (cnt.get(c.rank) ?? 0) + 1);
    if (c.rank >= 14 || c.rank === level) highCards++;
  }
  let singles = 0;
  let pairs = 0;
  let triples = 0;
  let bombs = 0;
  for (const n of cnt.values()) {
    if (n >= 4) bombs++;
    else if (n === 3) triples++;
    else if (n === 2) pairs++;
    else singles++;
  }
  const matchedPairs = Math.min(triples, pairs);
  const estTurns = Math.max(1, bombs + triples + (pairs - matchedPairs) + singles - wilds * 0.6);
  const cost = estTurns * 2.4 + singles * 0.9 - bombs * 2.2 - wilds * 1.4 - highCards * 0.25;
  return { cost, estTurns };
}

function scoreXushuoAction(state: GuandanState, seat: number, move: GameMove): number {
  const hand = state.hands[seat];
  const level = state.currentLevel;
  const counts = getPublicCounts(state);
  const teammate = (seat + 2) % 4;
  const leadingMate = state.tableCombo !== null && state.tableComboSeat === teammate;
  const oppLeft = counts[(seat + 1) % 4] || 99;
  const oppRight = counts[(seat + 3) % 4] || 99;
  const threat = Math.min(oppLeft, oppRight) <= 2;

  if (move.type === 'pass') {
    return (leadingMate ? 18.0 : -2.0) - (threat && !leadingMate ? 9.0 : 0);
  }

  const cards = move.cards ?? [];
  const idSet = new Set(cards.map((c) => c.id));
  const remaining = hand.filter((c) => !idSet.has(c.id));
  if (remaining.length === 0) return 10000.0;

  const before = handFeatures(hand, level);
  const after = handFeatures(remaining, level);
  const c = comboOf(move)!;

  let score = cards.length + 1.1 * (before.cost - after.cost);
  if (leadingMate) score -= 18;
  score -= Math.max(0, c.mainValue - 11) * 0.6;
  const wildUsed = cards.filter((x) => isGuandanWildcard(x, level)).length;
  score -= 1.2 * wildUsed;
  if (c.bombPower > 0) score -= 9;
  if (threat && !leadingMate) score += 12 + c.mainValue * 0.15;
  if (counts[teammate] > 0 && counts[teammate] <= 2 && !leadingMate) score += 2;
  return score;
}

function sampleWorld(state: GuandanState, seat: number, rng: () => number): GuandanState {
  const playedIds = new Set(getPublicPlayedCards(state).map((c) => c.id));
  const ownIds = new Set(state.hands[seat].map((c) => c.id));
  const unseen: Card[] = [];
  const suits: Array<Card['suit']> = ['spade', 'heart', 'club', 'diamond'];
  for (let d = 0; d < 2; d++) {
    for (const suit of suits) {
      for (let r = 2; r <= 14; r++) {
        const id = `d${d}-${suit}-${r}`;
        if (!playedIds.has(id) && !ownIds.has(id)) {
          unseen.push({ id, deckIndex: d, suit, rank: r as Rank });
        }
      }
    }
    for (const jr of [15, 16] as const) {
      const id = `d${d}-joker-${jr}`;
      if (!playedIds.has(id) && !ownIds.has(id)) {
        unseen.push({ id, deckIndex: d, suit: 'joker', rank: jr });
      }
    }
  }
  for (let i = unseen.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = unseen[i];
    unseen[i] = unseen[j];
    unseen[j] = tmp;
  }
  const counts = getPublicCounts(state);
  const hands: Card[][] = [[], [], [], []];
  let cur = 0;
  for (let s = 0; s < 4; s++) {
    if (s === seat) hands[s] = state.hands[seat].slice();
    else {
      hands[s] = unseen.slice(cur, cur + counts[s]);
      cur += counts[s];
    }
  }
  return { ...state, hands };
}

function evalEndgameState(state: GuandanState, myTeam: number): number {
  if (state.phase === 'round_over' && state.roundResult) {
    return state.roundResult.winningTeam === myTeam ? 50 : -50;
  }
  const lv = state.currentLevel;
  let score = 0;
  for (let s = 0; s < 4; s++) {
    const sign = s % 2 === myTeam ? 1 : -1;
    if (state.hands[s].length === 0) {
      const pos = state.finishOrder.indexOf(s);
      score += sign * (pos === 0 ? 22 : pos === 1 ? 10 : 3);
    } else {
      score -= sign * handFeatures(state.hands[s], lv).cost;
    }
  }
  return score;
}

function endgameMinimax(
  state: GuandanState,
  myTeam: number,
  depth: number,
  alpha: number,
  beta: number,
  budget: { nodes: number },
): number {
  if (state.phase === 'round_over' || depth <= 0 || budget.nodes-- <= 0) {
    return evalEndgameState(state, myTeam);
  }
  const seat = state.currentTurnSeat;
  const isMax = seat % 2 === myTeam;
  const legal = GuandanPlugin.generateLegalMoves(state, seat);
  if (legal.length === 0) return evalEndgameState(state, myTeam);

  const ordered = legal
    .map((m) => ({ m, s: scoreXushuoAction(state, seat, m) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 5);

  let best = isMax ? -Infinity : Infinity;
  for (const { m } of ordered) {
    const next = GuandanPlugin.applyMove(state, m);
    const val = endgameMinimax(next, myTeam, depth - 1, alpha, beta, budget);
    if (isMax) {
      if (val > best) best = val;
      if (best > alpha) alpha = best;
    } else {
      if (val < best) best = val;
      if (best < beta) beta = best;
    }
    if (beta <= alpha) break;
  }
  return best;
}

export function createXushuoHybridBot(): GameBot<GuandanState> {
  return {
    id: 'gd-xushuo-hybrid',
    chooseMove(
      state: GuandanState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };
      if (state.phase === 'tribute') {
        return { move: chooseSmartTributeMove(state, seat, legalMoves), score: 0 };
      }

      const scored = legalMoves
        .map((move) => ({ move, score: scoreXushuoAction(state, seat, move) }))
        .sort((a, b) => b.score - a.score);

      if (scored[0].score >= 9999) {
        return { move: scored[0].move, score: scored[0].score, winProb: 0.99 };
      }

      const counts = getPublicCounts(state);
      const totalLeft = counts[0] + counts[1] + counts[2] + counts[3];
      if (totalLeft <= 20 && scored.length > 1) {
        const roots = scored.slice(0, 5);
        const samples = 3;
        const sums = new Float64Array(roots.length);
        const myTeam = seat % 2;

        for (let k = 0; k < samples; k++) {
          const world = sampleWorld(state, seat, rng);
          for (let i = 0; i < roots.length; i++) {
            const next = GuandanPlugin.applyMove(world, roots[i].move);
            sums[i] += endgameMinimax(next, myTeam, 3, -100, 100, { nodes: 220 });
          }
        }
        let bestI = 0;
        for (let i = 1; i < roots.length; i++) {
          if (sums[i] > sums[bestI]) bestI = i;
        }
        return {
          move: roots[bestI].move,
          score: sums[bestI] / samples,
          topCandidates: roots.slice(0, 4).map((r, i) => ({
            label: r.move.label,
            score: Number((sums[i] / samples).toFixed(2)),
          })),
        };
      }

      return {
        move: scored[0].move,
        score: scored[0].score,
        topCandidates: scored.slice(0, 4).map((r) => ({
          label: r.move.label,
          score: Number(r.score.toFixed(2)),
        })),
      };
    },
  };
}

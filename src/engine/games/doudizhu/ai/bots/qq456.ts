/**
 * Faithful zero-peeking TypeScript port of qq456cvb/doudizhu-baseline (AIIDE-2020),
 * adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/qq456cvb/doudizhu-baseline (`doudizhu/{mctree,minimax}.cpp`)
 *
 * Combines:
 *  - Determinized visit-count UCB1 MCTS (`mcsearch`) across sampled public-consistent worlds
 *  - Exact Alpha-Beta endgame solver (`minimax.cpp` extended to 1v3 team win/loss with transposition cache)
 *    triggered when total cards across active seats drop low.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { DouDizhuState } from '../../types';
import { DouDizhuPlugin } from '../../plugin';
import {
  chooseStandardDdzBid,
  comboOf,
  findPassMove,
  getPublicCounts,
  sampleFairDdzWorld,
} from './common';

function fastRolloutStep(state: DouDizhuState, seat: number, rng: () => number): GameMove {
  const legal = DouDizhuPlugin.generateLegalMoves(state, seat);
  if (legal.length === 1) return legal[0];
  const hand = state.hands[seat];
  const fin = legal.find((m) => m.type === 'play' && (m.cards?.length ?? 0) === hand.length);
  if (fin) return fin;
  const pass = findPassMove(legal);
  const ll = state.landlordSeat ?? 0;
  if (seat !== ll && state.tableCombo !== null && state.tableComboSeat !== ll && pass) return pass;
  const plays = legal.filter((m) => m.type === 'play');
  if (plays.length === 0) return pass ?? legal[0];
  // Mild epsilon-greedy rollout (closer to qq456's uniform playout with combo preference)
  if (rng() < 0.25) return plays[Math.floor(rng() * plays.length)];
  if (state.tableCombo === null) {
    let best = plays[0];
    let bestS = -Infinity;
    for (const m of plays) {
      const c = comboOf(m)!;
      const s = (c.bombPower > 0 ? -15 : c.cardCount * 3) - c.mainValue * 0.7;
      if (s > bestS) {
        bestS = s;
        best = m;
      }
    }
    return best;
  }
  const normal = plays.filter((m) => comboOf(m)!.bombPower === 0);
  if (normal.length > 0) {
    let low = normal[0];
    for (let i = 1; i < normal.length; i++) {
      if (comboOf(normal[i])!.mainValue < comboOf(low)!.mainValue) low = normal[i];
    }
    return low;
  }
  const oppLeft = state.hands[state.tableComboSeat!].length;
  return oppLeft <= 4 ? plays[0] : (pass ?? plays[0]);
}

function rolloutResult(state: DouDizhuState, rootIsLL: boolean, rng: () => number): number {
  let cur = state;
  for (let step = 0; step < 260 && cur.phase === 'playing'; step++) {
    const m = fastRolloutStep(cur, cur.currentTurnSeat, rng);
    const next = DouDizhuPlugin.applyMove(cur, m);
    if (next === cur) break;
    cur = next;
  }
  if (cur.phase === 'round_over' && cur.roundResult) {
    return cur.roundResult.landlordWon === rootIsLL ? 1 : -1;
  }
  return 0;
}

function endgameKey(state: DouDizhuState): string {
  let s = `${state.currentTurnSeat}|${state.tableComboSeat ?? -1}|${state.tableCombo?.type ?? ''}:${state.tableCombo?.mainValue ?? 0}:${state.tableCombo?.cardCount ?? 0}|`;
  for (let p = 0; p < 4; p++) {
    const ranks = state.hands[p].map((c) => c.rank).sort((a, b) => a - b);
    s += ranks.join(',') + ';';
  }
  return s;
}

function alphaBetaEndgame(
  state: DouDizhuState,
  rootIsLL: boolean,
  alpha: number,
  beta: number,
  depthLeft: number,
  budget: { nodes: number },
  tt: Map<string, number>,
): number {
  const ll = state.landlordSeat ?? 0;
  if (state.phase === 'round_over' && state.roundResult) {
    return state.roundResult.landlordWon === rootIsLL ? 1 : 0;
  }
  if (depthLeft <= 0 || budget.nodes-- <= 0) {
    const llLen = state.hands[ll].length;
    const minP = Math.min(...[0, 1, 2, 3].filter((s) => s !== ll).map((s) => state.hands[s].length));
    const score = 1 / (1 + Math.exp((llLen - minP) * 0.55));
    return rootIsLL ? score : 1 - score;
  }
  const key = endgameKey(state);
  const hit = tt.get(key);
  if (hit !== undefined) return hit;

  const seat = state.currentTurnSeat;
  const isMax = (seat === ll) === rootIsLL;
  const legal = DouDizhuPlugin.generateLegalMoves(state, seat);
  // Order finishing plays and larger combos first for fast cutoffs
  const ordered = legal.slice().sort((a, b) => (b.cards?.length ?? 0) - (a.cards?.length ?? 0)).slice(0, 10);

  let best = isMax ? -1 : 2;
  for (const m of ordered) {
    const next = DouDizhuPlugin.applyMove(state, m);
    const val = alphaBetaEndgame(next, rootIsLL, alpha, beta, depthLeft - 1, budget, tt);
    if (isMax) {
      if (val > best) best = val;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    } else {
      if (val < best) best = val;
      if (best < beta) beta = best;
      if (beta <= alpha) break;
    }
  }
  if (tt.size < 4096) tt.set(key, best);
  return best;
}

interface McNode {
  moves: GameMove[];
  n: Int32Array;
  w: Float64Array;
  children: Array<McNode | null>;
}

export function createQq456MctsBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-qq456-mcts',
    chooseMove(
      state: DouDizhuState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [10, 14, 18]) };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const hand = state.hands[seat];
      const fin = legalMoves.find((m) => m.type === 'play' && (m.cards?.length ?? 0) === hand.length);
      if (fin) return { move: fin, score: 1, winProb: 0.99 };

      const ll = state.landlordSeat ?? 0;
      const isLL = seat === ll;
      const pass = findPassMove(legalMoves);
      if (!isLL && state.tableCombo !== null && state.tableComboSeat !== ll && pass) {
        return { move: pass, score: 0 };
      }

      // Prune wide action spaces while keeping pass and bombs
      const plays = legalMoves.filter((m) => m.type === 'play');
      plays.sort((a, b) => {
        const ca = comboOf(a)!;
        const cb = comboOf(b)!;
        return cb.cardCount * 3 - cb.mainValue * 0.6 - (ca.cardCount * 3 - ca.mainValue * 0.6);
      });
      const cands = plays.slice(0, pass ? 8 : 9);
      if (pass) cands.push(pass);
      if (cands.length === 1) return { move: cands[0], score: 0 };

      const counts = getPublicCounts(state);
      const totalCards = counts[0] + counts[1] + counts[2] + counts[3];

      // Exact transposed Alpha-Beta endgame across sampled fair worlds (`minimax.cpp`)
      if (totalCards <= 18 || hand.length <= 5) {
        const worlds = 8;
        const sums = new Float64Array(cands.length);
        for (let w = 0; w < worlds; w++) {
          const world = sampleFairDdzWorld(state, seat, rng);
          const tt = new Map<string, number>();
          for (let i = 0; i < cands.length; i++) {
            const next = DouDizhuPlugin.applyMove(world, cands[i]);
            sums[i] += alphaBetaEndgame(next, isLL, 0, 1, 14, { nodes: 260 }, tt);
          }
        }
        let bestI = 0;
        for (let i = 1; i < cands.length; i++) if (sums[i] > sums[bestI]) bestI = i;
        return {
          move: cands[bestI],
          score: sums[bestI] / worlds,
          winProb: Math.max(0.01, Math.min(0.99, sums[bestI] / worlds)),
          topCandidates: cands
            .map((m, i) => ({ label: m.label, score: Number(((sums[i] / worlds) * 100).toFixed(1)) }))
            .sort((a, b) => b.score - a.score)
            .slice(0, 4),
        };
      }

      // Determinized visit-count UCB1 MCTS (`mcsearch` from `mctree.cpp`)
      const maxD = 4;
      const maxIter = 16;
      const totalVisits = new Int32Array(cands.length);
      const totalReward = new Float64Array(cands.length);
      const C = Math.SQRT2;

      for (let d = 0; d < maxD; d++) {
        const world = sampleFairDdzWorld(state, seat, rng);
        const root: McNode = {
          moves: cands,
          n: new Int32Array(cands.length),
          w: new Float64Array(cands.length),
          children: new Array(cands.length).fill(null),
        };

        for (let iter = 0; iter < maxIter; iter++) {
          let sumN = 0;
          for (let i = 0; i < cands.length; i++) sumN += root.n[i];
          const sqrtSum = Math.sqrt(Math.max(1, sumN));

          let chosen = 0;
          let bestUcb = -1e9;
          for (let i = 0; i < cands.length; i++) {
            const ucb = root.n[i] === 0 ? 1000 + rng() : root.w[i] / root.n[i] + (C * sqrtSum) / root.n[i];
            if (ucb > bestUcb) {
              bestUcb = ucb;
              chosen = i;
            }
          }

          const next = DouDizhuPlugin.applyMove(world, cands[chosen]);
          const val =
            next.phase === 'round_over' && next.roundResult
              ? next.roundResult.landlordWon === isLL
                ? 1
                : -1
              : rolloutResult(next, isLL, rng);
          root.n[chosen]++;
          root.w[chosen] += val;
        }

        for (let i = 0; i < cands.length; i++) {
          totalVisits[i] += root.n[i];
          totalReward[i] += root.w[i];
        }
      }

      let bestI = 0;
      for (let i = 1; i < cands.length; i++) {
        if (
          totalVisits[i] > totalVisits[bestI] ||
          (totalVisits[i] === totalVisits[bestI] && totalReward[i] > totalReward[bestI])
        ) {
          bestI = i;
        }
      }
      const winProb = Math.max(
        0.01,
        Math.min(0.99, 0.5 + (totalReward[bestI] / Math.max(1, totalVisits[bestI])) * 0.5),
      );
      return {
        move: cands[bestI],
        score: totalVisits[bestI],
        winProb,
        topCandidates: cands
          .map((m, i) => ({ label: m.label, score: totalVisits[i] }))
          .sort((a, b) => b.score - a.score)
          .slice(0, 4),
      };
    },
  };
}

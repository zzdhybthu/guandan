/**
 * Faithful zero-peeking TypeScript port of AtaraxosAI/doudizhu (`Kagami` search, MIT),
 * adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/AtaraxosAI/doudizhu (`kagami/search/{local_subgame,update_equivalent}.py`)
 *
 * Implements:
 *  - KL-anchored Predictive CFR (`PolicyAnchoredPcfrSolver`) over a 2-ply sampled tabular subgame
 *  - Update-Equivalent Policy Search (`π_new ∝ π_old · exp(β Q)`) over publicly consistent belief particles
 *  - Powered by a fast hand-partitioning prior + YunCheng/rollout value estimator.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { DouDizhuState } from '../../types';
import { getDdzStrength } from '../../rules';
import { DouDizhuPlugin } from '../../plugin';
import {
  chooseStandardDdzBid,
  comboOf,
  findPassMove,
  getPublicCounts,
  minMovesCounts,
  sampleFairDdzWorld,
  strengthCounts,
} from './common';
import { calcYunChengPower } from './yuncheng';

function softmaxProbs(logits: number[], temp = 1.0): number[] {
  const n = logits.length;
  if (n === 0) return [];
  let maxL = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = logits[i] / temp;
    if (v > maxL) maxL = v;
  }
  const exps = new Array<number>(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const e = Math.exp(Math.max(-40, logits[i] / temp - maxL));
    exps[i] = e;
    sum += e;
  }
  if (sum <= 0) return new Array<number>(n).fill(1 / n);
  for (let i = 0; i < n; i++) exps[i] /= sum;
  return exps;
}

/** KL-anchored strategy around prior: `softmax(log(prior) + beta * advantages)`. */
function klAnchoredStrategy(prior: number[], advantages: number[], beta: number): number[] {
  const n = prior.length;
  if (beta <= 0) return prior.slice();
  let maxAdv = -Infinity;
  for (let i = 0; i < n; i++) if (advantages[i] > maxAdv) maxAdv = advantages[i];
  const logits = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    logits[i] = Math.log(Math.max(1e-12, prior[i])) + beta * (advantages[i] - maxAdv);
  }
  return softmaxProbs(logits, 1.0);
}

/** Prior policy logits over pruned legal moves for any seat in 4p2d Dou Dizhu. */
function priorOverMoves(
  state: DouDizhuState,
  seat: number,
  legal: GameMove[],
  cap: number,
): { moves: GameMove[]; prior: number[] } {
  const hand = state.hands[seat];
  const fin = legal.find((m) => m.type === 'play' && (m.cards?.length ?? 0) === hand.length);
  if (fin) return { moves: [fin], prior: [1] };

  const landlord = state.landlordSeat ?? 0;
  const isLL = seat === landlord;
  const follows = state.tableCombo !== null && state.tableComboSeat !== seat;
  const pass = findPassMove(legal);
  if (follows && !isLL && state.tableComboSeat !== landlord && pass) {
    return { moves: [pass], prior: [1] };
  }

  const counts = getPublicCounts(state);
  const minOpp = isLL
    ? Math.min(...[0, 1, 2, 3].filter((s) => s !== seat).map((s) => counts[s]))
    : counts[landlord];

  const handCnt = strengthCounts(hand);
  const baseTurns = minMovesCounts(handCnt, hand.length);

  const scored: Array<{ m: GameMove; logit: number }> = [];
  for (const m of legal) {
    if (m.type === 'pass') continue;
    const c = comboOf(m)!;
    const after = handCnt.slice();
    for (const card of m.cards ?? []) after[getDdzStrength(card.rank)]--;
    const afterLen = hand.length - (m.cards?.length ?? 0);
    const afterTurns = minMovesCounts(after, afterLen);
    let logit = (baseTurns - afterTurns) * 1.8 - (c.mainValue - 3) * (follows ? 0.14 : 0.08);
    if (c.bombPower > 0) logit -= minOpp <= 4 || afterTurns <= 1 ? 0.4 : 3.2;
    if (afterTurns === 0) logit += 10;
    scored.push({ m, logit });
  }
  scored.sort((a, b) => b.logit - a.logit);
  const kept = scored.slice(0, pass ? cap - 1 : cap);
  if (pass) {
    const passLogit = minOpp <= 2 ? -2.2 : minOpp <= 5 ? -0.6 : 0.25;
    kept.push({ m: pass, logit: passLogit });
  }
  const moves = kept.map((x) => x.m);
  const prior = softmaxProbs(
    kept.map((x) => x.logit),
    1.0,
  );
  return { moves, prior };
}

/** Smooth landlord-perspective leaf value in [-1, +1] combining YunCheng power & card progress. */
function leafValueLL(state: DouDizhuState): number {
  const ll = state.landlordSeat ?? 0;
  if (state.phase === 'round_over' && state.roundResult) {
    return state.roundResult.landlordWon ? 1 : -1;
  }
  const llPower = calcYunChengPower(strengthCounts(state.hands[ll]), state.hands[ll].length);
  let bestPeasant = -Infinity;
  for (let s = 0; s < 4; s++) {
    if (s === ll) continue;
    const p = calcYunChengPower(strengthCounts(state.hands[s]), state.hands[s].length);
    if (p > bestPeasant) bestPeasant = p;
  }
  // Tempo bonus for whoever holds free lead
  const tempo =
    state.tableCombo === null
      ? state.currentTurnSeat === ll
        ? 110
        : -110
      : state.tableComboSeat === ll
        ? 55
        : -55;
  const diff = llPower - bestPeasant + tempo;
  return Math.tanh(diff / 520);
}

/** Fast rollout leaf estimator (6 plies of greedy-prior play + YunCheng terminal value). */
function estimateRolloutLL(state: DouDizhuState, plies: number): number {
  let cur = state;
  for (let p = 0; p < plies && cur.phase === 'playing'; p++) {
    const seat = cur.currentTurnSeat;
    const legal = DouDizhuPlugin.generateLegalMoves(cur, seat);
    if (legal.length === 1) {
      cur = DouDizhuPlugin.applyMove(cur, legal[0]);
      continue;
    }
    const { moves } = priorOverMoves(cur, seat, legal, 4);
    const next = DouDizhuPlugin.applyMove(cur, moves[0]);
    if (next === cur) break;
    cur = next;
  }
  return leafValueLL(cur);
}

export function createAtaraxosPcfrBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-ataraxos-pcfr',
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

      const landlord = state.landlordSeat ?? 0;
      const isLL = seat === landlord;
      const { moves: rootMoves, prior: rootPrior } = priorOverMoves(state, seat, legalMoves, 7);
      if (rootMoves.length === 1) return { move: rootMoves[0], score: 1 };

      // Build 2-ply sampled tabular subgame over B belief particles (AtaraxosAI `_SampledSubgameBuilder`)
      const numParticles = hand.length <= 12 ? 8 : 5;
      const rolloutPlies = hand.length <= 12 ? 10 : 6;
      const nRoot = rootMoves.length;

      interface ChildTable {
        isLL: boolean;
        prior: number[];
        cumAdv: number[];
        lastAdv: number[];
        qLL: number[]; // expected landlord payoff per child action
        weight: number;
      }

      // Per root edge: accumulate terminal/leaf values and aggregate next-player response tables
      const rootDirectLL = new Float64Array(nRoot);
      const rootDirectCnt = new Int32Array(nRoot);
      const childTables: Array<ChildTable[]> = Array.from({ length: nRoot }, () => []);

      for (let b = 0; b < numParticles; b++) {
        const world = sampleFairDdzWorld(state, seat, rng);
        for (let i = 0; i < nRoot; i++) {
          const s1 = DouDizhuPlugin.applyMove(world, rootMoves[i]);
          if (s1.phase === 'round_over') {
            rootDirectLL[i] += leafValueLL(s1);
            rootDirectCnt[i]++;
            continue;
          }
          const respSeat = s1.currentTurnSeat;
          const respLegal = DouDizhuPlugin.generateLegalMoves(s1, respSeat);
          const { moves: respMoves, prior: respPrior } = priorOverMoves(s1, respSeat, respLegal, 4);
          if (respMoves.length === 1) {
            const s2 = DouDizhuPlugin.applyMove(s1, respMoves[0]);
            rootDirectLL[i] += estimateRolloutLL(s2, rolloutPlies);
            rootDirectCnt[i]++;
            continue;
          }
          const qLL = new Array<number>(respMoves.length);
          for (let j = 0; j < respMoves.length; j++) {
            const s2 = DouDizhuPlugin.applyMove(s1, respMoves[j]);
            qLL[j] = estimateRolloutLL(s2, rolloutPlies);
          }
          childTables[i].push({
            isLL: respSeat === landlord,
            prior: respPrior,
            cumAdv: new Array<number>(respMoves.length).fill(0),
            lastAdv: new Array<number>(respMoves.length).fill(0),
            qLL,
            weight: 1 / numParticles,
          });
        }
      }

      // Run Policy-Anchored Predictive CFR (`PolicyAnchoredPcfrSolver`, 24 iterations, beta=3.5)
      const searchBeta = 3.5;
      const iterations = 24;
      const rootCumAdv = new Array<number>(nRoot).fill(0);
      const rootLastAdv = new Array<number>(nRoot).fill(0);
      const rootStratSum = new Array<number>(nRoot).fill(0);
      let stratWeightSum = 0;
      const finalQ = new Array<number>(nRoot).fill(0);

      for (let iter = 1; iter <= iterations; iter++) {
        const predRootAdv = rootCumAdv.map((v, i) => v + rootLastAdv[i]);
        const rootStrat = klAnchoredStrategy(rootPrior, predRootAdv, searchBeta);

        const edgeValForRoot = new Array<number>(nRoot).fill(0);
        for (let i = 0; i < nRoot; i++) {
          let sumLL = rootDirectLL[i];
          const tables = childTables[i];
          for (let t = 0; t < tables.length; t++) {
            const ct = tables[t];
            const predChild = ct.cumAdv.map((v, j) => v + ct.lastAdv[j]);
            const childStrat = klAnchoredStrategy(ct.prior, predChild, searchBeta);
            let childValLL = 0;
            for (let j = 0; j < childStrat.length; j++) childValLL += childStrat[j] * ct.qLL[j];
            const sign = ct.isLL ? 1 : -1;
            for (let j = 0; j < childStrat.length; j++) {
              const inst = sign * (ct.qLL[j] - childValLL);
              ct.cumAdv[j] += inst;
              ct.lastAdv[j] = inst;
            }
            sumLL += childValLL;
          }
          const avgLL = sumLL / numParticles;
          edgeValForRoot[i] = isLL ? avgLL : -avgLL;
          finalQ[i] = edgeValForRoot[i];
        }

        let nodeVal = 0;
        for (let i = 0; i < nRoot; i++) nodeVal += rootStrat[i] * edgeValForRoot[i];
        for (let i = 0; i < nRoot; i++) {
          const inst = edgeValForRoot[i] - nodeVal;
          rootCumAdv[i] += inst;
          rootLastAdv[i] = inst;
          rootStratSum[i] += iter * rootStrat[i];
        }
        stratWeightSum += iter;
      }

      // Final Update-Equivalent / average PCFR strategy selection
      let bestIdx = 0;
      for (let i = 1; i < nRoot; i++) {
        if (rootStratSum[i] > rootStratSum[bestIdx]) bestIdx = i;
      }
      const winProb = Math.max(0.01, Math.min(0.99, 0.5 + finalQ[bestIdx] * 0.5));
      const ranked = rootMoves
        .map((m, i) => ({
          label: m.label,
          score: Number(((rootStratSum[i] / Math.max(1e-9, stratWeightSum)) * 100).toFixed(1)),
        }))
        .sort((a, b) => b.score - a.score);
      return {
        move: rootMoves[bestIdx],
        score: finalQ[bestIdx],
        winProb,
        topCandidates: ranked.slice(0, 4),
      };
    },
  };
}

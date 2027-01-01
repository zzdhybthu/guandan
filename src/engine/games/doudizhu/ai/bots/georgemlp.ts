/**
 * Faithful zero-peeking TypeScript port of GeorgeMLP/fighting-the-landlord-bot (MIT),
 * adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/GeorgeMLP/fighting-the-landlord-bot (`Fighting the Landlord Bot.cpp`)
 *
 * Uses Determinized UCB1 Monte Carlo Tree Search (PIMC-MCTS) over publicly consistent worlds
 * (strictly honoring `remainingLandlordCards` & unseen counts) with fast hand-structure rollouts.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { DouDizhuState } from '../../types';
import { DouDizhuPlugin } from '../../plugin';
import { evaluateDdzHand } from '../../moves';
import {
  chooseStandardDdzBid,
  comboOf,
  findPassMove,
  getPublicCounts,
  sampleFairDdzWorld,
} from './common';

/** Fast rollout policy used inside MCTS simulations (inspired by GeorgeMLP's combo-weight playout). */
function fastRolloutMove(state: DouDizhuState, seat: number): GameMove {
  const legal = DouDizhuPlugin.generateLegalMoves(state, seat);
  if (legal.length === 1) return legal[0];
  const hand = state.hands[seat];
  const finish = legal.find((m) => m.type === 'play' && (m.cards?.length ?? 0) === hand.length);
  if (finish) return finish;

  const plays = legal.filter((m) => m.type === 'play');
  const pass = legal.find((m) => m.type === 'pass');
  const landlord = state.landlordSeat ?? 0;
  const isLandlord = seat === landlord;

  if (state.tableCombo === null) {
    // Lead: prefer longest non-bomb, lowest mainValue
    const normal = plays.filter((m) => (comboOf(m)?.bombPower ?? 0) === 0);
    const pool = normal.length > 0 ? normal : plays;
    let best = pool[0];
    let bestS = -Infinity;
    for (const m of pool) {
      const c = comboOf(m)!;
      const s = c.cardCount * 3.2 - c.mainValue * 0.9 - (c.mainValue >= 15 ? 4 : 0);
      if (s > bestS) {
        bestS = s;
        best = m;
      }
    }
    return best;
  }

  // Follow: yield to peasant teammate
  if (!isLandlord && state.tableComboSeat !== landlord && pass) {
    return pass;
  }

  const oppLeft = state.hands[state.tableComboSeat!].length;
  const normal = plays.filter((m) => (comboOf(m)?.bombPower ?? 0) === 0);
  if (normal.length > 0) {
    normal.sort((a, b) => comboOf(a)!.mainValue - comboOf(b)!.mainValue);
    const best = normal[0];
    const bc = comboOf(best)!;
    if (pass && oppLeft > 5 && bc.mainValue >= 15 && bc.mainValue - state.tableCombo.mainValue >= 5) {
      return pass;
    }
    return best;
  }
  if (oppLeft <= 4 && plays.length > 0) {
    plays.sort((a, b) => comboOf(a)!.cardCount - comboOf(b)!.cardCount || comboOf(a)!.mainValue - comboOf(b)!.mainValue);
    return plays[0];
  }
  return pass ?? plays[0];
}

function rolloutValue(state: DouDizhuState, rootIsLandlord: boolean, maxSteps: number): number {
  let cur = state;
  for (let step = 0; step < maxSteps && cur.phase === 'playing'; step++) {
    const m = fastRolloutMove(cur, cur.currentTurnSeat);
    const next = DouDizhuPlugin.applyMove(cur, m);
    if (next === cur) break;
    cur = next;
  }
  if (cur.phase === 'round_over' && cur.roundResult) {
    return cur.roundResult.landlordWon === rootIsLandlord ? 1 : 0;
  }
  // Heuristic evaluation if rollout hit step cap
  const ll = cur.landlordSeat ?? 0;
  const llScore = evaluateDdzHand(cur.hands[ll]);
  let bestPeasant = -Infinity;
  for (let s = 0; s < 4; s++) {
    if (s === ll) continue;
    const sc = evaluateDdzHand(cur.hands[s]);
    if (sc > bestPeasant) bestPeasant = sc;
  }
  const diff = rootIsLandlord ? llScore - bestPeasant : bestPeasant - llScore;
  return 1 / (1 + Math.exp(-diff / 25));
}

export function createGeorgeMlpMctsBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-georgemlp-mcts',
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
      const finish = legalMoves.find((m) => m.type === 'play' && (m.cards?.length ?? 0) === hand.length);
      if (finish) return { move: finish, score: 1, winProb: 0.99 };

      const landlord = state.landlordSeat ?? 0;
      const isLandlord = seat === landlord;
      const passMove = findPassMove(legalMoves);
      const counts = getPublicCounts(state);

      // Peasant never beats teammate's play (unless finishing, handled above)
      if (!isLandlord && state.tableCombo !== null && state.tableComboSeat !== landlord && passMove) {
        if (counts[landlord] > 2 || state.tableCombo.mainValue >= 13) {
          return { move: passMove, score: 0.55 };
        }
      }

      // Pre-filter top 8 candidate moves by hand structure + pass
      const scoredPlays = legalMoves
        .filter((m) => m.type === 'play')
        .map((m) => {
          const used = new Set((m.cards ?? []).map((c) => c.id));
          const rem = hand.filter((c) => !used.has(c.id));
          const c = comboOf(m)!;
          const prior = evaluateDdzHand(rem) - (c.bombPower > 0 ? 14 : 0) - c.mainValue * 0.4;
          return { m, prior };
        })
        .sort((a, b) => b.prior - a.prior);

      const candidates: GameMove[] = scoredPlays.slice(0, 5).map((x) => x.m);
      if (passMove) candidates.push(passMove);
      if (candidates.length === 1) return { move: candidates[0], score: 0.5 };

      // UCB1 Determinized MCTS: 24 playouts across freshly sampled fair worlds
      const K = candidates.length;
      const TOTAL_SIMS = Math.min(28, Math.max(14, K * 4));
      const visits = new Int32Array(K);
      const rewards = new Float64Array(K);
      const C = 1.15;

      for (let sim = 0; sim < TOTAL_SIMS; sim++) {
        // Pick arm by UCB1 (explore every arm at least once first)
        let arm = 0;
        if (sim < K) {
          arm = sim;
        } else {
          let bestUcb = -Infinity;
          const logN = Math.log(sim + 1);
          for (let i = 0; i < K; i++) {
            const ucb = rewards[i] / visits[i] + C * Math.sqrt(logN / visits[i]);
            if (ucb > bestUcb) {
              bestUcb = ucb;
              arm = i;
            }
          }
        }

        const world = sampleFairDdzWorld(state, seat, rng);
        const next = DouDizhuPlugin.applyMove(world, candidates[arm]);
        const val = rolloutValue(next, isLandlord, 36);
        visits[arm]++;
        rewards[arm] += val;
      }

      // Select arm with highest empirical win rate (with tie-break by visits)
      let bestIdx = 0;
      let bestMean = -1;
      for (let i = 0; i < K; i++) {
        const mean = visits[i] > 0 ? rewards[i] / visits[i] : 0;
        if (mean > bestMean || (mean === bestMean && visits[i] > visits[bestIdx])) {
          bestMean = mean;
          bestIdx = i;
        }
      }

      return {
        move: candidates[bestIdx],
        score: bestMean,
        winProb: bestMean,
        topCandidates: candidates
          .map((m, i) => ({
            label: m.label,
            score: Number((visits[i] > 0 ? rewards[i] / visits[i] : 0).toFixed(3)),
          }))
          .sort((a, b) => b.score - a.score)
          .slice(0, 4),
      };
    },
  };
}

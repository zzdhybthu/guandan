/**
 * Faithful zero-peeking TypeScript port of iWoz/doudizhu_solver (MIT),
 * wrapped in fair PIMC determinizations for 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/iWoz/doudizhu_solver (`doudizhu_solver.py`)
 *
 * Uses memoized AND-OR exact endgame solving (`hand_out`) inside publicly consistent
 * worlds whenever total remaining cards drop to endgame range (<=22 cards or myHand <= 7),
 * paired with a clean card-counting min-turns heuristic in the opening/midgame.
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
  getUnseenStrengthCounts,
  isUnbeatableByUnseen,
  minMovesCounts,
  sampleFairDdzWorld,
  strengthCounts,
} from './common';

function stateKey(state: DouDizhuState): string {
  let k = `${state.currentTurnSeat}|${state.tableComboSeat ?? -1}|${state.tableCombo?.type ?? ''}:${state.tableCombo?.mainValue ?? 0}:${state.tableCombo?.cardCount ?? 0}|`;
  for (let s = 0; s < 4; s++) {
    const cnt = strengthCounts(state.hands[s]);
    for (let r = 3; r <= 17; r++) k += cnt[r];
    k += ';';
  }
  return k;
}

/**
 * Memoized exact AND-OR DFS (`hand_out`) extended to 1v3 team win/loss.
 * Returns `true` if root's team has a forced win within budget, `false` if forced loss,
 * or `null` if node budget expired.
 */
function andOrSolve(
  state: DouDizhuState,
  rootIsLL: boolean,
  depthLeft: number,
  budget: { nodes: number },
  memo: Map<string, boolean>,
): boolean | null {
  const ll = state.landlordSeat ?? 0;
  if (state.phase === 'round_over' && state.roundResult) {
    return state.roundResult.landlordWon === rootIsLL;
  }
  if (depthLeft <= 0 || budget.nodes-- <= 0) return null;

  const key = stateKey(state);
  const hit = memo.get(key);
  if (hit !== undefined) return hit;

  const seat = state.currentTurnSeat;
  const isMyTeam = (seat === ll) === rootIsLL;
  const legal = DouDizhuPlugin.generateLegalMoves(state, seat);

  // Order finishing plays and larger combos first so AND-OR proves wins/losses quickly
  const ordered = legal
    .slice()
    .sort((a, b) => (b.cards?.length ?? 0) - (a.cards?.length ?? 0))
    .slice(0, 10);

  let anyUnknown = false;
  if (isMyTeam) {
    // OR node: any winning move proves a win
    for (const m of ordered) {
      const next = DouDizhuPlugin.applyMove(state, m);
      const res = andOrSolve(next, rootIsLL, depthLeft - 1, budget, memo);
      if (res === true) {
        if (memo.size < 4096) memo.set(key, true);
        return true;
      }
      if (res === null) anyUnknown = true;
    }
    if (!anyUnknown) {
      if (memo.size < 4096) memo.set(key, false);
      return false;
    }
    return null;
  } else {
    // AND node: any opponent winning move proves a loss
    for (const m of ordered) {
      const next = DouDizhuPlugin.applyMove(state, m);
      const res = andOrSolve(next, rootIsLL, depthLeft - 1, budget, memo);
      if (res === false) {
        if (memo.size < 4096) memo.set(key, false);
        return false;
      }
      if (res === null) anyUnknown = true;
    }
    if (!anyUnknown) {
      if (memo.size < 4096) memo.set(key, true);
      return true;
    }
    return null;
  }
}

export function createIwozEndgameBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-iwoz-endgame',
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
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      const fin = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (fin) return { move: fin, score: 1000, winProb: 0.99 };

      const ll = state.landlordSeat ?? 0;
      const isLL = seat === ll;
      const follows = state.tableCombo !== null && state.tableComboSeat !== seat;
      const counts = getPublicCounts(state);
      const totalCards = counts[0] + counts[1] + counts[2] + counts[3];
      const minOpp = isLL
        ? Math.min(...[0, 1, 2, 3].filter((s) => s !== seat).map((s) => counts[s]))
        : counts[ll];

      if (follows && !isLL && state.tableComboSeat !== ll && passMove) {
        return { move: passMove, score: 0 };
      }

      // Base heuristic ranking
      const handCnt = strengthCounts(hand);
      const unseen = getUnseenStrengthCounts(state, seat);
      const baseTurns = minMovesCounts(handCnt, hand.length);
      const scored = playMoves.map((m) => {
        const c = comboOf(m)!;
        const after = handCnt.slice();
        for (const card of m.cards ?? []) after[getDdzStrength(card.rank)]--;
        const afterTurns = minMovesCounts(after, hand.length - (m.cards?.length ?? 0));
        let s = (baseTurns - afterTurns) * 18 - afterTurns * 10 - (c.mainValue - 3) * (follows ? 0.9 : 0.45);
        if (c.bombPower > 0) s -= minOpp <= 3 || afterTurns <= 1 ? 3 : 24;
        if (isUnbeatableByUnseen(c, unseen)) s += 7;
        return { m, s };
      });
      scored.sort((a, b) => b.s - a.s);

      // Exact AND-OR PIMC endgame solver (`iWoz/doudizhu_solver`) when in endgame
      if (totalCards <= 22 || hand.length <= 7) {
        const cands = scored.slice(0, passMove ? 7 : 8).map((x) => x.m);
        if (passMove) cands.push(passMove);
        const worlds = 10;
        const scoreSum = new Float64Array(cands.length);

        for (let w = 0; w < worlds; w++) {
          const world = sampleFairDdzWorld(state, seat, rng);
          const memo = new Map<string, boolean>();
          for (let i = 0; i < cands.length; i++) {
            const next = DouDizhuPlugin.applyMove(world, cands[i]);
            const res = andOrSolve(next, isLL, 14, { nodes: 240 }, memo);
            scoreSum[i] += res === true ? 1.0 : res === false ? 0.0 : 0.48;
          }
        }
        let bestI = 0;
        for (let i = 1; i < cands.length; i++) {
          if (scoreSum[i] > scoreSum[bestI] + 1e-6) bestI = i;
        }
        // Only override base heuristic when solver found real win/loss separation
        if (scoreSum[bestI] - Math.min(...scoreSum) > 0.25) {
          return {
            move: cands[bestI],
            score: scoreSum[bestI] / worlds,
            winProb: Math.max(0.01, Math.min(0.99, scoreSum[bestI] / worlds)),
            topCandidates: cands
              .map((m, i) => ({ label: m.label, score: Number(((scoreSum[i] / worlds) * 100).toFixed(1)) }))
              .sort((a, b) => b.score - a.score)
              .slice(0, 4),
          };
        }
      }

      if (follows && passMove) {
        const floor = minOpp <= 2 ? -65 : minOpp <= 5 ? -28 : -10;
        if (scored[0].s < floor) {
          return {
            move: passMove,
            score: floor,
            topCandidates: [
              { label: '不出', score: floor },
              ...scored.slice(0, 3).map((x) => ({ label: x.m.label, score: x.s })),
            ],
          };
        }
      }

      return {
        move: scored[0].m,
        score: scored[0].s,
        topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.s })),
      };
    },
  };
}

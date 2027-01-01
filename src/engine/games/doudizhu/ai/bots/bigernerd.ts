/**
 * Faithful zero-peeking TypeScript port of bigerbigernerd/chinese-table-games (MIT),
 * adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/bigerbigernerd/chinese-table-games (`doudizhu/ai.js`)
 *
 * Key ideas:
 *  - Straight-search minimum-plays decomposition planner (`plan()`)
 *  - Gatekeeper / follower peasant role specialization (seat after landlord blocks cheap
 *    singles/pairs; seat before landlord acts as last chance stopper; partner feeding when <= 2)
 *  - Cost-of-deviation (`afterMoves - (baseMoves - 1)`) follow evaluation
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { DouDizhuState } from '../../types';
import {
  chooseStandardDdzBid,
  comboOf,
  findPassMove,
  getPublicCounts,
  minMovesCounts,
  strengthCounts,
} from './common';

export function createBigerNerdBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-bigernerd',
    chooseMove(
      state: DouDizhuState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [10, 14, 18]) };
      }

      const hand = state.hands[seat];
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      const out = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (out) return { move: out, score: 1000 };

      const landlord = state.landlordSeat ?? 0;
      const farmer = seat !== landlord;
      const counts = getPublicCounts(state);
      const enemies = farmer ? [landlord] : [0, 1, 2, 3].filter((s) => s !== seat);
      const enemyMin = Math.min(...enemies.map((s) => counts[s]));
      const handCnt = strengthCounts(hand);
      const baseMoves = minMovesCounts(handCnt, hand.length);

      const turnsAfter = (m: GameMove): number => {
        const after = handCnt.slice();
        for (const card of m.cards ?? []) {
          const s = card.rank === 2 ? 15 : card.rank === 15 ? 16 : card.rank === 16 ? 17 : card.rank;
          after[s]--;
        }
        return minMovesCounts(after, hand.length - (m.cards?.length ?? 0));
      };

      // LEAD
      if (state.tableCombo === null) {
        const normal = playMoves.filter((m) => (comboOf(m)?.bombPower ?? 0) === 0);
        if (normal.length === 0) {
          const sorted = playMoves.slice().sort((a, b) => comboOf(a)!.mainValue - comboOf(b)!.mainValue);
          return { move: sorted[0], score: 0 };
        }

        // Help a teammate who is down to 1 or 2 cards
        if (farmer) {
          const mates = [0, 1, 2, 3].filter((s) => s !== seat && s !== landlord);
          const nearMate = mates.find((s) => counts[s] > 0 && counts[s] <= 2);
          if (nearMate !== undefined) {
            const wantType = counts[nearMate] === 1 ? 'single' : 'pair';
            const feed = normal
              .filter((m) => comboOf(m)?.type === wantType)
              .sort((a, b) => comboOf(a)!.mainValue - comboOf(b)!.mainValue);
            if (feed.length > 0) return { move: feed[0], score: 20 };
          }
        }

        // Filter to plan-optimal leads (cost <= 0, i.e. turnsAfter <= baseMoves - 1)
        const planned = normal.filter((m) => turnsAfter(m) <= baseMoves - 1);
        const basePool = planned.length > 0 ? planned : normal;

        const risky = (m: GameMove) => {
          const t = comboOf(m)!.type;
          return (enemyMin === 1 && t === 'single') || (enemyMin === 2 && t === 'pair');
        };
        let pool = basePool.filter((m) => !risky(m));
        if (pool.length === 0) {
          const big = basePool.slice().sort((a, b) => comboOf(b)!.mainValue - comboOf(a)!.mainValue);
          return { move: big[0], score: 0 };
        }

        const isControl = (m: GameMove) => {
          const c = comboOf(m)!;
          return (c.type === 'single' || c.type === 'pair') && c.mainValue >= 15 ? 1 : 0;
        };
        pool.sort((a, b) => {
          const ca = comboOf(a)!;
          const cb = comboOf(b)!;
          return isControl(a) - isControl(b) || ca.mainValue - cb.mainValue || cb.cardCount - ca.cardCount;
        });

        // Farmer leading right before landlord avoids feeding cheap singles
        if (farmer && (seat + 1) % 4 === landlord) {
          const sets = pool.filter((m) => comboOf(m)!.type !== 'single' && !isControl(m));
          if (sets.length > 0) return { move: sets[0], score: 0 };
          const mid = pool.filter(
            (m) => comboOf(m)!.type === 'single' && comboOf(m)!.mainValue >= 9 && !isControl(m),
          );
          if (mid.length > 0) return { move: mid[0], score: 0 };
        }

        return {
          move: pool[0],
          score: 0,
          topCandidates: pool.slice(0, 4).map((m, idx) => ({ label: m.label, score: -(idx + 1) })),
        };
      }

      // FOLLOW
      const lastSeat = state.tableComboSeat!;
      const lastCombo = state.tableCombo!;
      const mateLed = farmer && lastSeat !== landlord;
      if (mateLed && passMove) {
        const landlordNext = (seat + 1) % 4 === landlord;
        if (
          landlordNext &&
          counts[landlord] <= 2 &&
          (lastCombo.type === 'single' || lastCombo.type === 'pair') &&
          lastCombo.mainValue < 13
        ) {
          const nonBombs = playMoves
            .filter((m) => (comboOf(m)?.bombPower ?? 0) === 0)
            .sort((a, b) => comboOf(a)!.mainValue - comboOf(b)!.mainValue);
          if (nonBombs.length > 0) return { move: nonBombs[nonBombs.length - 1], score: 10 };
        }
        return { move: passMove, score: 0 };
      }

      const vsLandlord = farmer && lastSeat === landlord;
      const llCards = counts[landlord];
      const nonBombs = playMoves.filter((m) => (comboOf(m)?.bombPower ?? 0) === 0);
      const bombs = playMoves.filter((m) => (comboOf(m)?.bombPower ?? 0) > 0);

      // Gatekeeper: farmer directly after landlord blocks cheap singles/pairs with strong card
      if (
        vsLandlord &&
        seat === (landlord + 1) % 4 &&
        (lastCombo.type === 'single' || lastCombo.type === 'pair') &&
        lastCombo.mainValue < 13
      ) {
        const strong = nonBombs
          .filter((m) => comboOf(m)!.mainValue >= Math.min(14, lastCombo.mainValue + 4))
          .sort((a, b) => comboOf(a)!.mainValue - comboOf(b)!.mainValue);
        if (strong.length > 0 && (llCards <= 10 || rng() < 0.5)) {
          return { move: strong[0], score: 5 };
        }
      }

      const lastChance = vsLandlord && seat === (landlord + 3) % 4;
      let best: { m: GameMove; v: number; cost: number } | null = null;
      for (const m of nonBombs) {
        const cost = turnsAfter(m) - (baseMoves - 1);
        const v = cost * 100 + comboOf(m)!.mainValue;
        if (!best || v < best.v) best = { m, v, cost };
      }

      const urgent = enemyMin <= (vsLandlord ? 4 : 3) || (lastCombo.cardCount >= 4 && enemyMin <= 6);
      if (best) {
        const pricey =
          comboOf(best.m)!.mainValue >= 15 && lastCombo.mainValue <= 10 && hand.length > 8;
        if (best.cost <= 0 && !(pricey && !urgent && rng() < 0.6)) {
          return { move: best.m, score: -best.v };
        }
        if (
          urgent ||
          (best.cost <= 1 && (enemyMin <= 8 || vsLandlord)) ||
          (vsLandlord && best.cost <= 2 && (llCards <= 10 || lastChance)) ||
          (best.cost <= 1 && rng() < 0.35)
        ) {
          return { move: best.m, score: -best.v };
        }
      }

      if (bombs.length > 0) {
        bombs.sort((a, b) => comboOf(a)!.bombPower - comboOf(b)!.bombPower || comboOf(a)!.mainValue - comboOf(b)!.mainValue);
        const p = bombs[0];
        const after = turnsAfter(p);
        if (urgent || after <= 2 || (vsLandlord && llCards <= (lastChance ? 8 : 6))) {
          return { move: p, score: -50 };
        }
      }

      if (urgent && best) return { move: best.m, score: -best.v };
      return { move: passMove ?? playMoves[0], score: 0 };
    },
  };
}

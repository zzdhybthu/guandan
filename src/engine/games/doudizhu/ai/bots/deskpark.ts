/**
 * Faithful zero-peeking TypeScript port of solitern/DeskPark (MIT), adapted to 4p 2-deck Dou Dizhu.
 * Source: https://github.com/solitern/DeskPark (`packages/engine/src/games/doudizhu/bot.ts`)
 *
 * Uses 1-ply lookahead on minimum turns (`minMovesCounts`), threat escalation when opponents
 * have <= 2/4/6 cards, partner non-suppression (with low-single override if landlord is next & <= 2),
 * and partner 1-card feeding on lead.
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

export function createDeskParkBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-deskpark',
    chooseMove(
      state: DouDizhuState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [11, 15, 19]) };
      }

      const hand = state.hands[seat];
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      const finisher = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (finisher) return { move: finisher, score: 1000 };

      const landlord = state.landlordSeat ?? 0;
      const isLandlord = seat === landlord;
      const nextSeat = (seat + 1) % 4;
      const counts = getPublicCounts(state);
      const opps = isLandlord ? [0, 1, 2, 3].filter((s) => s !== seat) : [landlord];
      const minOpp = Math.min(...opps.map((s) => counts[s]));

      const handCnt = strengthCounts(hand);
      const baseTurns = minMovesCounts(handCnt, hand.length);
      const isLeading = state.tableCombo === null;

      // LEAD
      if (isLeading) {
        const normal = playMoves.filter((m) => (comboOf(m)?.bombPower ?? 0) === 0);
        const bombs = playMoves.filter((m) => (comboOf(m)?.bombPower ?? 0) > 0);

        if (normal.length === 0) return { move: bombs[0], score: 0 };

        // Feed next teammate if they have 1 card left
        if (!isLandlord && nextSeat !== landlord && counts[nextSeat] === 1) {
          const singles = normal
            .filter((m) => comboOf(m)?.type === 'single')
            .sort((a, b) => comboOf(a)!.mainValue - comboOf(b)!.mainValue);
          if (singles.length > 0) return { move: singles[0], score: 10 };
        }

        // If down to 2 turns and we have a bomb, play bomb first to guarantee lead
        if (baseTurns <= 2 && bombs.length > 0) {
          const bombLead = bombs.find((m) => {
            const after = handCnt.slice();
            for (const c of m.cards ?? []) after[c.rank === 2 ? 15 : c.rank === 15 ? 16 : c.rank === 16 ? 17 : c.rank]--;
            return minMovesCounts(after, hand.length - (m.cards?.length ?? 0)) <= 1;
          });
          if (bombLead) return { move: bombLead, score: 50 };
        }

        let pool = normal;
        if (minOpp === 1) {
          const nonSingle = pool.filter((m) => comboOf(m)?.type !== 'single');
          if (nonSingle.length > 0) pool = nonSingle;
          else {
            const biggest = pool.slice().sort((a, b) => comboOf(b)!.mainValue - comboOf(a)!.mainValue);
            return { move: biggest[0], score: 0 };
          }
        } else if (minOpp === 2) {
          const nonPair = pool.filter((m) => comboOf(m)?.type !== 'pair');
          if (nonPair.length > 0) pool = nonPair;
        }

        // Score by resulting turns + mainValue - cardCount * 0.45
        const scored = pool.map((m) => {
          const c = comboOf(m)!;
          const after = handCnt.slice();
          for (const card of m.cards ?? []) {
            const s = card.rank === 2 ? 15 : card.rank === 15 ? 16 : card.rank === 16 ? 17 : card.rank;
            after[s]--;
          }
          const tAfter = minMovesCounts(after, hand.length - c.cardCount);
          const cost =
            tAfter * 10 +
            c.mainValue * 0.8 -
            Math.min(c.cardCount, 8) * 0.55 +
            (c.mainValue >= 15 && c.cardCount <= 2 ? 4 : 0) +
            rng() * 0.05;
          return { m, cost };
        });
        scored.sort((a, b) => a.cost - b.cost);
        return {
          move: scored[0].m,
          score: -scored[0].cost,
          topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: -x.cost })),
        };
      }

      // FOLLOW
      const lastSeat = state.tableComboSeat!;
      const teammatePlayed = !isLandlord && lastSeat !== landlord;
      if (teammatePlayed && passMove) {
        const landlordNext = nextSeat === landlord;
        const small = state.tableCombo!.mainValue <= 11 && state.tableCombo!.type === 'single';
        if (!(landlordNext && counts[landlord] <= 2 && small)) {
          return { move: passMove, score: 0 };
        }
      }

      const threat = minOpp <= 2 ? 100 : minOpp <= 4 ? 18 : minOpp <= 6 ? 6 : 0;
      let bestMove: GameMove | null = null;
      let bestCost = baseTurns * 10 + threat;

      const scoredList: Array<{ label: string; score: number }> = [
        { label: '不出', score: -bestCost },
      ];

      for (const m of playMoves) {
        const c = comboOf(m)!;
        const after = handCnt.slice();
        for (const card of m.cards ?? []) {
          const s = card.rank === 2 ? 15 : card.rank === 15 ? 16 : card.rank === 16 ? 17 : card.rank;
          after[s]--;
        }
        let cost = minMovesCounts(after, hand.length - c.cardCount) * 10;
        if (c.bombPower > 0) cost += threat >= 18 ? 4 : 22;
        if (c.mainValue >= 15 && c.type === 'single') cost += 3;
        if (c.mainValue >= 14 && c.type === 'pair') cost += 3;
        cost += c.mainValue * 0.12 + rng() * 0.05;
        scoredList.push({ label: m.label, score: -cost });
        if (cost < bestCost) {
          bestCost = cost;
          bestMove = m;
        }
      }

      scoredList.sort((a, b) => b.score - a.score);
      return {
        move: bestMove ?? passMove ?? playMoves[0],
        score: -bestCost,
        topCandidates: scoredList.slice(0, 4),
      };
    },
  };
}

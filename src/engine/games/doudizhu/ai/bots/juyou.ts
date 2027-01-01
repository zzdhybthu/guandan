/**
 * Faithful zero-peeking TypeScript port of fornow330/juyou-qipai (ISC).
 * Source: https://github.com/fornow330/juyou-qipai (`src/games/doudizhu/engine.ts`, native 4p 2-deck!)
 *
 * A/B-tested 4-player 2-deck heuristic:
 *  - Calibrated 25-card `handPower` -> `bidLevel` (10/14/18)
 *  - Lead: prefer shedding >= 6-card combos first, else smallest normal play
 *  - Follow: never suppress peasant teammates; rank beats by combo-split loss + high-card guard;
 *    avoid overshooting small plays (<= 10) with 2/Jokers; bomb only when opponent <= 5 cards.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { DouDizhuState } from '../../types';
import {
  chooseStandardDdzBid,
  comboOf,
  findPassMove,
  getPublicCounts,
  strengthCounts,
} from './common';

export function createJuyouBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-juyou',
    chooseMove(state: DouDizhuState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [10, 14, 18]) };
      }

      const hand = state.hands[seat];
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      // Immediate finish
      const finish = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (finish) return { move: finish, score: 1000 };

      const counts = getPublicCounts(state);
      const isLeading = state.tableCombo === null;

      if (isLeading) {
        const cand = playMoves
          .filter((m) => (comboOf(m)?.bombPower ?? 0) === 0)
          .sort((a, b) => {
            const ca = comboOf(a)!;
            const cb = comboOf(b)!;
            return ca.mainValue - cb.mainValue || cb.cardCount - ca.cardCount;
          });
        const long6 = cand.find((m) => (comboOf(m)?.cardCount ?? 0) >= 6);
        const pick =
          long6 ??
          (hand.length <= 8
            ? cand.find((m) => (comboOf(m)?.cardCount ?? 0) >= 5) ?? cand[0]
            : cand[0]);
        if (pick) return { move: pick, score: 0 };
        const sortedBombs = playMoves.slice().sort((a, b) => {
          const ca = comboOf(a)!;
          const cb = comboOf(b)!;
          return ca.cardCount - cb.cardCount || ca.mainValue - cb.mainValue;
        });
        return { move: sortedBombs[0], score: 0 };
      }

      // FOLLOW
      const lastSeat = state.tableComboSeat!;
      const sameSide = state.landlordSeat !== seat && state.landlordSeat !== lastSeat;
      if (sameSide && passMove) {
        return { move: passMove, score: 0 };
      }

      const need = state.tableCombo!;
      const oppLeft = counts[lastSeat];
      const handCnt = strengthCounts(hand);

      const lossOf = (move: GameMove): number => {
        const used = strengthCounts(move.cards ?? []);
        let loss = 0;
        for (let r = 3; r <= 17; r++) {
          const u = used[r];
          if (!u) continue;
          const have = handCnt[r];
          const left = have - u;
          if (left <= 0) continue;
          if (left === 1 && have > 1) loss += 2;
          else if (have > u) loss += 1;
        }
        return loss;
      };

      const weight = (m: GameMove): number => {
        const c = comboOf(m)!;
        return lossOf(m) * 3 + (c.mainValue >= 15 ? 4 : 0);
      };

      const cheapCmp = (a: GameMove, b: GameMove): number => {
        const ca = comboOf(a)!;
        const cb = comboOf(b)!;
        return weight(a) - weight(b) || ca.mainValue - cb.mainValue || ca.cardCount - cb.cardCount;
      };

      const safe = playMoves.filter((m) => (comboOf(m)?.bombPower ?? 0) === 0);
      if (safe.length > 0) {
        safe.sort(cheapCmp);
        const best = safe[0];
        const bc = comboOf(best)!;
        // No-overshoot conservation rule from juyou-qipai
        if (
          passMove &&
          bc.mainValue >= 15 &&
          bc.mainValue - need.mainValue >= (need.mainValue <= 10 ? 4 : 6) &&
          oppLeft > 5
        ) {
          return { move: passMove, score: 0 };
        }
        return {
          move: best,
          score: -weight(best),
          topCandidates: safe.slice(0, 4).map((m) => ({ label: m.label, score: -weight(m) })),
        };
      }

      // Only bombs can beat: fire if opponent has <= 5 cards
      if (oppLeft <= 5) {
        const bombs = playMoves.slice().sort(cheapCmp);
        return { move: bombs[0], score: -weight(bombs[0]) };
      }

      return { move: passMove ?? playMoves[0], score: 0 };
    },
  };
}

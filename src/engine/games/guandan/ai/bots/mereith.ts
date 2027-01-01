/**
 * Faithful zero-peeking TypeScript port of Mereithhh/guandan-lab (`lib/game/ai.ts`).
 * Source: https://github.com/Mereithhh/guandan-lab
 *
 * Exposes two distinct personas from the original repo:
 *  - `gd-mereith-tempo` ("林姐 / 效率突围"): sheds the most cards per play while guarding bombs.
 *  - `gd-mereith-control` ("王总 / 稳健控场"): pair-tempo preference + escalates rank pressure under opponent threat.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { GuandanState } from '../../types';
import { chooseSmartTributeMove, comboOf, findPassMove, getPublicCounts } from './common';

export type MereithStyle = 'tempo' | 'control';

export function createMereithBot(style: MereithStyle): GameBot<GuandanState> {
  const yieldAt = style === 'control' ? 2 : 1;
  return {
    id: style === 'control' ? 'gd-mereith-control' : 'gd-mereith-tempo',
    chooseMove(state: GuandanState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };
      if (state.phase === 'tribute') {
        return { move: chooseSmartTributeMove(state, seat, legalMoves), score: 0 };
      }

      const hand = state.hands[seat];
      const finish = legalMoves.find((m) => m.type === 'play' && m.cards?.length === hand.length);
      if (finish) return { move: finish, score: 100, winProb: 0.99 };

      const counts = getPublicCounts(state);
      const partner = (seat + 2) % 4;
      const passMove = findPassMove(legalMoves);

      if (state.tableCombo && state.tableComboSeat === partner && counts[partner] <= yieldAt && passMove) {
        return { move: passMove, score: 0 };
      }

      const plays = legalMoves.filter((m) => m.type === 'play');
      if (plays.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      const opponentThreat = counts[(seat + 1) % 4] <= 2 || counts[(seat + 3) % 4] <= 2;

      const sorted = plays.slice().sort((a, b) => {
        const ca = comboOf(a)!;
        const cb = comboOf(b)!;
        const bombA = ca.bombPower > 0 ? 1 : 0;
        const bombB = cb.bombPower > 0 ? 1 : 0;
        if (bombA !== bombB) return bombA - bombB;

        if (style === 'control') {
          if (opponentThreat) {
            if (cb.mainValue !== ca.mainValue) return cb.mainValue - ca.mainValue;
          } else {
            const distA = Math.abs(ca.cardCount - 2);
            const distB = Math.abs(cb.cardCount - 2);
            if (distA !== distB) return distA - distB;
          }
          if (ca.mainValue !== cb.mainValue) return ca.mainValue - cb.mainValue;
          return cb.cardCount - ca.cardCount;
        }

        // tempo: maximize card count first, minimize main rank second
        if (cb.cardCount !== ca.cardCount) return cb.cardCount - ca.cardCount;
        return ca.mainValue - cb.mainValue;
      });

      // Partner lead soft yield if only expensive plays/bombs remain
      if (state.tableCombo && state.tableComboSeat === partner && passMove) {
        const best = comboOf(sorted[0])!;
        if (best.bombPower > 0 || best.mainValue >= 13) {
          return { move: passMove, score: 0 };
        }
      }

      return { move: sorted[0], score: 0 };
    },
  };
}

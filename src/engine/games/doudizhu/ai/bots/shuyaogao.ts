/**
 * Strictly fair (zero-peeking) adapter for ShuyaoGao/four-player-doudizhu-rl (MIT).
 * Source: https://github.com/ShuyaoGao/four-player-doudizhu-rl (`play/js/ddz4.js`)
 *
 * Implements `GreedyAgent` natively engineered for 4-player 2-deck Dou Dizhu:
 * lead longest-then-smallest non-bomb; follow smallest non-bomb; bomb only when hand <= 8.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { DouDizhuState } from '../../types';
import { comboOf, findPassMove, strengthCounts } from './common';

function chooseShuyaoBid(state: DouDizhuState, seat: number, legalMoves: GameMove[]): GameMove {
  const cnt = strengthCounts(state.hands[seat]);
  let bombs = 0;
  for (let r = 3; r <= 15; r++) if (cnt[r] >= 4) bombs++;
  const s = cnt[15] + 2 * cnt[16] + 2 * cnt[17] + 2 * bombs;
  const want = s >= 7 ? 3 : s >= 5 ? 2 : s >= 2 ? 1 : 0;
  const bid = want > state.highestBid ? want : 0;
  return legalMoves.find((m) => Number(m.meta?.bid ?? 0) === bid) ?? legalMoves[0];
}

export function createShuyaoGreedyBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-shuyaogao-greedy',
    chooseMove(state: DouDizhuState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseShuyaoBid(state, seat, legalMoves) };
      }

      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      const normal = playMoves.filter((m) => (comboOf(m)?.bombPower ?? 0) === 0);
      const leading = state.tableCombo === null;

      if (leading) {
        const pool = normal.length > 0 ? normal : playMoves;
        const sorted = pool.slice().sort((a, b) => {
          const ca = comboOf(a)!;
          const cb = comboOf(b)!;
          return cb.cardCount - ca.cardCount || ca.mainValue - cb.mainValue;
        });
        return { move: sorted[0], score: 0 };
      }

      if (normal.length > 0) {
        const sorted = normal.slice().sort((a, b) => {
          const ca = comboOf(a)!;
          const cb = comboOf(b)!;
          return ca.mainValue - cb.mainValue || ca.cardCount - cb.cardCount;
        });
        return { move: sorted[0], score: 0 };
      }

      if (state.hands[seat].length <= 8) {
        const sorted = playMoves.slice().sort((a, b) => {
          const ca = comboOf(a)!;
          const cb = comboOf(b)!;
          return ca.cardCount - cb.cardCount || ca.mainValue - cb.mainValue;
        });
        return { move: sorted[0], score: 0 };
      }

      return { move: passMove ?? playMoves[0], score: 0 };
    },
  };
}

/**
 * Faithful zero-peeking TypeScript port of TypeThe0ry/CardRoomPro (`static/js/smart-ai.js`, MIT),
 * adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/TypeThe0ry/CardRoomPro (`static/js/smart-ai.js`)
 *
 * Implements CardRoomPro's "hard" scoring heuristic:
 *  - Remaining min-turn cost (`turns * 52`) + control-card expenditure cost (`controlCost`)
 *  - Post-move residual hand-power bonus (`evaluateDoudizhuHand`)
 *  - Partner 1-card feed & opponent 1-2 card blocking penalties.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { Card } from '../../../../core/types';
import type { DouDizhuState } from '../../types';
import { getDdzStrength } from '../../rules';
import { evaluateDdzHand } from '../../moves';
import {
  chooseStandardDdzBid,
  comboOf,
  findPassMove,
  getPublicCounts,
  getUnseenStrengthCounts,
  minMovesCounts,
  strengthCounts,
} from './common';

function controlCostCardRoom(cards: readonly Card[], unseen: Int8Array): number {
  let highestUnseen = 2;
  for (let s = 3; s <= 17; s++) {
    if (unseen[s] > 0) highestUnseen = s;
  }
  let sum = 0;
  for (const c of cards) {
    const v = getDdzStrength(c.rank);
    if (v >= 16) sum += 18;
    else if (v === 15) sum += 10;
    else if (v >= highestUnseen) sum += 8;
    else sum += Math.max(0, v - 11) * 1.5;
  }
  return sum;
}

export function createCardRoomBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-cardroom-hard',
    chooseMove(state: DouDizhuState, seat: number, legalMoves: GameMove[]): BotChoice {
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

      const landlord = state.landlordSeat ?? 0;
      const isLL = seat === landlord;
      const leadMode = state.tableCombo === null || state.tableComboSeat === seat;
      const counts = getPublicCounts(state);
      const opponentMin = isLL
        ? Math.min(...[0, 1, 2, 3].filter((s) => s !== seat).map((s) => counts[s]))
        : counts[landlord];
      const partnerMin = isLL
        ? 99
        : Math.min(...[0, 1, 2, 3].filter((s) => s !== seat && s !== landlord).map((s) => counts[s]));

      if (!leadMode && !isLL && state.tableComboSeat !== landlord && passMove) {
        return { move: passMove, score: 0 };
      }

      const handCnt = strengthCounts(hand);
      const unseen = getUnseenStrengthCounts(state, seat);

      // Lower cost = better (exact sign convention from `doudizhuCandidateScore`)
      const scored: Array<{ m: GameMove; cost: number }> = [];
      for (const m of playMoves) {
        const c = comboOf(m)!;
        const usedIds = new Set((m.cards ?? []).map((x) => x.id));
        const remCards = hand.filter((x) => !usedIds.has(x.id));
        const remCnt = handCnt.slice();
        for (const card of m.cards ?? []) remCnt[getDdzStrength(card.rank)]--;

        const turns = minMovesCounts(remCnt, remCards.length);
        let cost = turns * 52 + remCards.length * 0.8 + controlCostCardRoom(m.cards ?? [], unseen);
        cost += c.mainValue * (leadMode ? 0.16 : 0.45);
        if (c.type === 'bomb') cost += opponentMin <= 2 ? 12 : 115;
        if (c.type === 'rocket') cost += opponentMin <= 2 ? 12 : 90;
        if (leadMode) cost -= c.cardCount * 5;
        if (leadMode && opponentMin <= 1 && c.type === 'single') cost += 45;
        if (leadMode && partnerMin === 1 && c.type === 'single') cost -= 26;
        if (!leadMode && opponentMin <= 2) cost -= c.cardCount * 3;

        // Hard-mode post-move hand power evaluation
        const remPower = evaluateDdzHand(remCards);
        cost += (42 - remPower) * 0.45;
        if (!leadMode && opponentMin <= 2 && c.bombPower > 0) cost -= 22;
        if (leadMode && c.bombPower > 0 && opponentMin > 2) cost += 16;

        scored.push({ m, cost });
      }
      scored.sort((a, b) => a.cost - b.cost);

      if (!leadMode && passMove) {
        const baseCost = minMovesCounts(handCnt, hand.length) * 52 + hand.length * 0.8;
        const passLimit = opponentMin <= 2 ? baseCost + 110 : opponentMin <= 5 ? baseCost + 38 : baseCost + 12;
        if (scored[0].cost > passLimit) {
          return {
            move: passMove,
            score: -passLimit,
            topCandidates: [
              { label: '不出', score: -passLimit },
              ...scored.slice(0, 3).map((x) => ({ label: x.m.label, score: -x.cost })),
            ],
          };
        }
      }

      return {
        move: scored[0].m,
        score: -scored[0].cost,
        topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: -x.cost })),
      };
    },
  };
}

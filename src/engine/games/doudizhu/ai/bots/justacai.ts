/**
 * Faithful zero-peeking TypeScript port of justa-cai/doudizhu (MIT), adapted to 4p 2-deck Dou Dizhu.
 * Source: https://github.com/justa-cai/doudizhu (`js/ai/engine.js`)
 *
 * Scoring axis (1 hand = 1000 pts):
 *  - `-handsAfter * 1000 - cardCost * 8`
 *  - `+400` FREE_PLAY_BONUS if `handsAfter <= handsBefore`
 *  - `-2500` BOMB_COST for bomb / rocket
 *  - `+400` TOP_BONUS when card-counting proves move is unbeatable on lead
 *  - Endgame solo penalty (`-1500`) when opponent has 1 card left
 *  - Pass candidate: `-handsBefore * 1000` + `+900` TEAM_PASS_BONUS (teammate leads)
 *    or `-2200` DANGER_PENALTY (opp <= 2) / `-733` (opp <= 4).
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { DouDizhuState } from '../../types';
import { getDdzStrength } from '../../rules';
import {
  chooseStandardDdzBid,
  comboOf,
  findPassMove,
  getPublicCounts,
  getUnseenStrengthCounts,
  isUnbeatableByUnseen,
  minMovesCounts,
  strengthCounts,
} from './common';

const HAND_UNIT = 1000;
const FREE_PLAY_BONUS = 400;
const BOMB_COST = 2500;
const TOP_BONUS = 400;
const TEAM_PASS_BONUS = 900;
const DANGER_PENALTY = 2200;
const LEAD_SOLO_PENALTY = 1500;

export function createJustaCaiBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-justacai',
    chooseMove(state: DouDizhuState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [10, 14, 18]) };
      }

      const hand = state.hands[seat];
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      const finisher = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (finisher) return { move: finisher, score: 100_000 };

      const landlord = state.landlordSeat ?? 0;
      const isLandlord = seat === landlord;
      const counts = getPublicCounts(state);
      const oppSeats = isLandlord ? [0, 1, 2, 3].filter((s) => s !== seat) : [landlord];
      const oppMin = Math.min(...oppSeats.map((s) => counts[s]));

      const myCnt = strengthCounts(hand);
      const handsBefore = minMovesCounts(myCnt, hand.length);
      const unseen = getUnseenStrengthCounts(state, seat);
      const leading = state.tableCombo === null;

      const scored: Array<{ move: GameMove; score: number }> = [];

      for (const m of playMoves) {
        const c = comboOf(m)!;
        const cards = m.cards ?? [];
        const after = myCnt.slice();
        let cardCostSum = 0;
        for (const card of cards) {
          const s = getDdzStrength(card.rank);
          after[s]--;
          cardCostSum += s - 2; // 1..15 matching justa-cai rank+1
        }
        const hAfter = minMovesCounts(after, hand.length - cards.length);
        let score = -hAfter * HAND_UNIT - cardCostSum * 8;
        if (hAfter <= handsBefore) score += FREE_PLAY_BONUS;
        if (c.bombPower > 0) score -= BOMB_COST;
        if (leading && isUnbeatableByUnseen(c, unseen)) score += TOP_BONUS;

        if (leading && oppMin <= 1) {
          if (c.type === 'single') {
            score -= LEAD_SOLO_PENALTY;
            score += (c.mainValue - 3) * 30;
          } else {
            score += 300;
          }
        }
        scored.push({ move: m, score });
      }

      if (!leading && passMove) {
        const leaderIsTeammate = !isLandlord && state.tableComboSeat !== landlord;
        let ps = -handsBefore * HAND_UNIT;
        if (leaderIsTeammate) {
          ps += TEAM_PASS_BONUS;
        } else {
          if (oppMin <= 2) ps -= DANGER_PENALTY;
          else if (oppMin <= 4) ps -= DANGER_PENALTY / 3;
        }
        scored.push({ move: passMove, score: ps });
      }

      scored.sort((a, b) => b.score - a.score);
      return {
        move: scored[0].move,
        score: scored[0].score,
        topCandidates: scored.slice(0, 4).map((x) => ({ label: x.move.label, score: x.score })),
      };
    },
  };
}

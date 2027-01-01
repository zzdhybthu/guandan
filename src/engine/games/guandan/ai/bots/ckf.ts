/**
 * Faithful zero-peeking TypeScript port of ckfhwph4pw-art/guandan-assistant (`src/engine/advisor.ts`).
 * Source: https://github.com/ckfhwph4pw-art/guandan-assistant
 *
 * Implements the v2.2 6-factor linear advisor:
 *   control(0.20) + tempo(0.08) + risk(0.10) + endgame(0.12) + coop(0.30) + suppress(0.20)
 * using strictly public unplayed card counting to evaluate post-play control cards.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank } from '../../../../core/types';
import { getGuandanRankStrength } from '../../rules';
import type { GuandanState } from '../../types';
import {
  chooseSmartTributeMove,
  comboOf,
  findPassMove,
  getPublicCounts,
  getPublicPlayedCards,
} from './common';

const W_CONTROL = 0.2;
const W_TEMPO = 0.08;
const W_RISK = 0.1;
const W_ENDGAME = 0.12;
const W_COOP = 0.3;
const W_SUPPRESS = 0.2;

function countUnseenAtLeast(state: GuandanState, seat: number, thresholdStr: number): number {
  const level = state.currentLevel;
  // Total 2-deck cards per rank: 8 for 2..14, 2 for SJ(15), 2 for BJ(16)
  const seenByStr = new Int32Array(20);
  for (const c of state.hands[seat]) {
    seenByStr[getGuandanRankStrength(c.rank, level)]++;
  }
  for (const c of getPublicPlayedCards(state)) {
    seenByStr[getGuandanRankStrength(c.rank, level)]++;
  }
  let rivals = 0;
  for (let r = 2; r <= 16; r++) {
    const str = getGuandanRankStrength(r as Rank, level);
    if (str >= thresholdStr) {
      const cap = r >= 15 ? 2 : 8;
      rivals += Math.max(0, cap - seenByStr[str]);
    }
  }
  return rivals;
}

function hasControlCard(handAfter: readonly Card[], state: GuandanState, seat: number): boolean {
  if (handAfter.length === 0) return false;
  const level = state.currentLevel;
  for (const c of handAfter) {
    if (c.rank >= 15) return true;
    const str = getGuandanRankStrength(c.rank, level);
    if (countUnseenAtLeast(state, seat, str) < 8) return true;
  }
  return false;
}

function exposesBig(cards: readonly Card[], level: Rank): boolean {
  for (const c of cards) {
    if (c.rank === 16 || c.rank === level || c.rank === 14) return true;
  }
  return false;
}

export function createCkfAdvisorBot(): GameBot<GuandanState> {
  return {
    id: 'gd-ckf-advisor',
    chooseMove(state: GuandanState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };
      if (state.phase === 'tribute') {
        return { move: chooseSmartTributeMove(state, seat, legalMoves), score: 0 };
      }

      const hand = state.hands[seat];
      const finish = legalMoves.find((m) => m.type === 'play' && m.cards?.length === hand.length);
      if (finish) return { move: finish, score: 100, winProb: 0.99 };

      const level = state.currentLevel;
      const selfRemaining = hand.length;
      const counts = getPublicCounts(state);
      const partner = (seat + 2) % 4;
      const isLead = state.tableCombo === null || state.tableComboSeat === seat;
      const requiredByPartner = !isLead && state.tableComboSeat === partner;
      const requiredByEnemy = !isLead && state.tableComboSeat !== null && state.tableComboSeat !== partner;
      const reqMain = state.tableCombo?.mainValue ?? 0;

      // Precompute control thresholds per strength once per move
      const ctrlByStr = new Uint8Array(20);
      for (let s = 1; s <= 17; s++) {
        ctrlByStr[s] = countUnseenAtLeast(state, seat, s) < 8 ? 1 : 0;
      }

      let bestMove = legalMoves[0];
      let bestScore = -Infinity;
      const scoredList: Array<{ move: GameMove; score: number }> = [];

      for (const m of legalMoves) {
        const isPass = m.type === 'pass';
        const c = isPass ? undefined : comboOf(m);
        const usedBomb = !!c && c.bombPower > 0;
        const cards = m.cards ?? [];

        // 1. Control
        let control: number;
        if (usedBomb && selfRemaining > 6) control = -8;
        else if (usedBomb && selfRemaining <= 6) control = 6;
        else control = 2;

        // 2. Tempo
        let tempo = 0;
        if (!isPass) {
          const idSet = new Set(cards.map((x) => x.id));
          const handAfter = hand.filter((x) => !idSet.has(x.id));
          if (handAfter.length === 0) tempo = 8;
          else {
            let hasCtrl = false;
            for (const remC of handAfter) {
              if (remC.rank >= 15 || ctrlByStr[getGuandanRankStrength(remC.rank, level)] === 1) {
                hasCtrl = true;
                break;
              }
            }
            tempo = hasCtrl ? 5 : 1;
          }
        }

        // 3. Risk
        let risk = 0;
        if (!isPass && selfRemaining > 10 && exposesBig(cards, level)) {
          risk = -5;
        }

        // 4. Endgame
        let endgame = 0;
        if (!isPass && selfRemaining <= 6 && c) {
          if (c.cardCount <= 2 && c.mainValue <= 10) endgame += 6;
          if (!usedBomb) endgame += 4;
        }

        // 5. Coop
        let coop = 0;
        if (requiredByPartner && !isPass) coop = -10;
        else if (requiredByPartner && isPass) coop = 8;
        else if (requiredByEnemy && !isPass) coop = 5;

        // 6. Suppress (plus mild multi-card shedding tiebreaker on lead)
        let suppress = 0;
        if (!isLead && !isPass && c) {
          const surplus = c.mainValue - reqMain;
          suppress = Math.max(0, Math.min(6, 6 - surplus));
        } else if (isLead && c) {
          // Tie-break leads by shedding larger low-rank combos
          suppress = Math.min(5, c.cardCount * 0.7 - c.mainValue * 0.12);
        }

        // Urgent enemy threat override if enemy <= 2 cards
        const oppMin = Math.min(
          counts[(seat + 1) % 4] || 99,
          counts[(seat + 3) % 4] || 99,
        );
        const threatAdj = oppMin <= 2 && requiredByEnemy ? (isPass ? -3.0 : 1.5) : 0;

        const total =
          W_CONTROL * control +
          W_TEMPO * tempo +
          W_RISK * risk +
          W_ENDGAME * endgame +
          W_COOP * coop +
          W_SUPPRESS * suppress +
          threatAdj;

        scoredList.push({ move: m, score: total });
        if (total > bestScore) {
          bestScore = total;
          bestMove = m;
        }
      }

      // Avoid unused helper warning
      void hasControlCard;
      void findPassMove;

      scoredList.sort((a, b) => b.score - a.score);
      return {
        move: bestMove,
        score: bestScore,
        topCandidates: scoredList.slice(0, 4).map((x) => ({
          label: x.move.label,
          score: Number(x.score.toFixed(2)),
        })),
      };
    },
  };
}

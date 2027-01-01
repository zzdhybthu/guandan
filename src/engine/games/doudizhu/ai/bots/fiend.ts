/**
 * Faithful zero-peeking TypeScript port of klaviernox/fiend (`fiend/bots/heuristic_bot.py`, MIT),
 * natively engineered for 4-player 2-deck Dou Dizhu (108 cards, 1v3, 4..8 bombs, 4-joker rocket).
 * Source: https://github.com/klaviernox/fiend (`fiend/bots/heuristic_bot.py`)
 *
 * Uses FIEND's native 2-deck continuous turn estimator (`_estimate_hand_turns`):
 *   `singles*1.05 + pairs*0.95 + triples*0.90 - paired_triples*0.65 - adj_pairs*0.18
 *    - bombs*1.35 - extra_bomb_cards*0.30 + jokers*0.20 - 4joker*2.40 - 0.25*control`
 * paired with FIEND's 1v3 peasant cooperation (protecting teammate's strong moves/low hand)
 * and urgency-scaled bomb/control conservation.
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
  strengthCounts,
} from './common';

const CONTROL_WEIGHTS = [
  0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.02, 0.04, 0.08, 0.16, 0.3, 0.45, 0.6,
];

function estimateFiendTurns(cnt: Int8Array): number {
  let singles = 0;
  let pairs = 0;
  let triples = 0;
  let bombs = 0;
  let extraBombCards = 0;
  let adjPairs = 0;
  let control = 0;

  for (let i = 0; i < 13; i++) {
    const k = cnt[i + 3];
    if (k === 1) singles++;
    else if (k === 2) pairs++;
    else if (k === 3) triples++;
    else if (k >= 4) {
      bombs++;
      extraBombCards += k - 4;
    }
    if (i < 11 && k >= 2 && cnt[i + 4] >= 2) adjPairs++; // 3..A adjacent pairs
    control += k * CONTROL_WEIGHTS[i];
  }
  const sj = cnt[16];
  const bj = cnt[17];
  control += sj * CONTROL_WEIGHTS[13] + bj * CONTROL_WEIGHTS[14];
  const pairedTriples = Math.min(triples, pairs);
  const jokerBomb = sj >= 2 && bj >= 2 ? 1 : 0;

  return (
    singles * 1.05 +
    pairs * 0.95 +
    triples * 0.9 -
    pairedTriples * 0.65 -
    adjPairs * 0.18 -
    bombs * 1.35 -
    extraBombCards * 0.3 +
    (sj + bj) * 0.2 -
    jokerBomb * 2.4 -
    0.25 * control
  );
}

export function createFiend4pBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-fiend-4p',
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
      if (fin) return { move: fin, score: 100, winProb: 0.99 };

      const ll = state.landlordSeat ?? 0;
      const isLL = seat === ll;
      const isFree = state.tableCombo === null || state.tableComboSeat === seat;
      const counts = getPublicCounts(state);
      const handCnt = strengthCounts(hand);
      const baseTurns = estimateFiendTurns(handCnt);

      if (isFree) {
        let bestMove = playMoves[0];
        let bestCost = Infinity;
        const ranked: Array<{ label: string; score: number }> = [];

        for (const m of playMoves) {
          const c = comboOf(m)!;
          const after = handCnt.slice();
          for (const card of m.cards ?? []) after[getDdzStrength(card.rank)]--;
          const postTurns = estimateFiendTurns(after);
          const rankIdx = c.mainValue - 3;
          let cost = postTurns + 0.08 * rankIdx - 0.06 * c.cardCount;
          if (c.bombPower > 0) {
            cost += postTurns <= 1.2 ? 0.4 : 4.5;
            if (c.type === 'rocket') cost += 1.2;
          } else if (c.cardCount >= 4) {
            cost -= 0.25;
          }
          ranked.push({ label: m.label, score: Number((-cost).toFixed(2)) });
          if (cost < bestCost) {
            bestCost = cost;
            bestMove = m;
          }
        }
        ranked.sort((a, b) => b.score - a.score);
        return { move: bestMove, score: -bestCost, topCandidates: ranked.slice(0, 4) };
      }

      // Follow state
      const lp = state.tableComboSeat!;
      const lm = state.tableCombo!;
      const isTeammate = !isLL && lp !== ll;
      const enemyMin = isLL
        ? Math.min(...[0, 1, 2, 3].filter((s) => s !== seat).map((s) => counts[s]))
        : counts[ll];

      if (isTeammate && passMove) {
        const tmCards = counts[lp];
        const lv = lm.mainValue - 3;
        const strongTm =
          lm.bombPower > 0 ||
          tmCards <= 5 ||
          (lm.type === 'single' && lv >= 11) ||
          (lm.type === 'pair' && lv >= 10) ||
          ((lm.type === 'triple' || lm.type === 'triple_one' || lm.type === 'triple_pair') && lv >= 9) ||
          ((lm.type === 'straight' || lm.type === 'double_straight' || lm.type === 'airplane') && lv >= 5);
        if (strongTm) return { move: passMove, score: 0 };

        // Only overtake teammate with cheap non-bomb move that improves our hand
        const normal = playMoves.filter((m) => comboOf(m)!.bombPower === 0);
        if (normal.length === 0) return { move: passMove, score: 0 };
        let bestMove = normal[0];
        let bestCost = Infinity;
        for (const m of normal) {
          const c = comboOf(m)!;
          const after = handCnt.slice();
          for (const card of m.cards ?? []) after[getDdzStrength(card.rank)]--;
          const cost = estimateFiendTurns(after) - baseTurns + 0.12 * (c.mainValue - 3) - 0.04 * c.cardCount;
          if (cost < bestCost) {
            bestCost = cost;
            bestMove = m;
          }
        }
        return bestCost < -0.15 ? { move: bestMove, score: -bestCost } : { move: passMove, score: 0 };
      }

      // Enemy played
      const urgent = enemyMin <= 6;
      const veryUrgent = enemyMin <= 3;
      let bestMove = playMoves[0];
      let bestCost = Infinity;

      for (const m of playMoves) {
        const c = comboOf(m)!;
        const after = handCnt.slice();
        for (const card of m.cards ?? []) after[getDdzStrength(card.rank)]--;
        const postTurns = estimateFiendTurns(after);
        let cost = postTurns - baseTurns + 0.11 * (c.mainValue - 3) - 0.05 * c.cardCount;
        if (c.bombPower > 0) {
          const bPen = veryUrgent
            ? postTurns <= 2.5 ? 0.2 : 1.0
            : urgent
              ? postTurns <= 2.0 ? 0.3 : 1.8
              : postTurns <= 1.2 ? 0.3 : 3.8;
          cost += bPen + (c.type === 'rocket' ? 1.0 : 0.25 * c.cardCount);
        }
        if (cost < bestCost) {
          bestCost = cost;
          bestMove = m;
        }
      }

      const threshold = veryUrgent ? 10.0 : urgent ? 3.0 : 1.45;
      if (passMove && bestCost >= threshold) {
        return { move: passMove, score: -threshold };
      }
      return { move: bestMove, score: -bestCost };
    },
  };
}

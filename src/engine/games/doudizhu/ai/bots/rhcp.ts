/**
 * Faithful zero-peeking TypeScript port of tansongchen/awesome-landlord-bot (MIT),
 * adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/tansongchen/awesome-landlord-bot (`src/strategy/`)
 *
 * Uses the classic Botzone RHCP (Recursive Hand Cards Partitioning) hand-value function:
 *   `score = sum(comboValue(hand_i)) - 7 * numRounds`
 * where each combo's value follows `simple_evaluator.cpp` (Rocket +20, Bomb +rank+7,
 * Singles/Pairs/Triples `rank - 7`, Chains `rank - 6`, Airplanes `(rank+1)/2`),
 * paired with staged attack/defend selectors and peasant cooperation.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { DdzCombo, DouDizhuState } from '../../types';
import { getDdzStrength } from '../../rules';
import {
  chooseStandardDdzBid,
  comboOf,
  findPassMove,
  getPublicCounts,
  getUnseenStrengthCounts,
  isUnbeatableByUnseen,
  strengthCounts,
} from './common';

/** Convert strength 3..17 to tansongchen's 0..14 level index. */
function lvl(strength: number): number {
  return strength - 3;
}

/** Exact `simple_evaluator.cpp` combo value extended cleanly to 4..8 bombs & 4-joker rocket. */
function rhcpComboValue(c: DdzCombo): number {
  if (c.type === 'rocket') return 24;
  if (c.type === 'bomb') return lvl(c.mainValue) + 7 + (c.cardCount - 4) * 5;
  if (c.type === 'four_two_singles' || c.type === 'four_two_pairs') return lvl(c.mainValue) / 2;
  if (c.type === 'airplane' || c.type === 'airplane_singles' || c.type === 'airplane_pairs') {
    return (lvl(c.mainValue) + 1) / 2;
  }
  if (c.type === 'straight' || c.type === 'double_straight') {
    return lvl(c.mainValue) - 6;
  }
  // single, pair, triple, triple_one, triple_pair
  return lvl(c.mainValue) - 7;
}

/**
 * Evaluate remaining hand via RHCP greedy+structural partitioning:
 * `sum(comboValue) - 7 * rounds` (exact `Pair::score()` from `strategy.cpp`).
 */
function evaluateRhcpCounts(cnt0: Int8Array): { value: number; rounds: number; score: number } {
  const cnt = cnt0.slice();
  let value = 0;
  let rounds = 0;

  // Rocket
  if (cnt[16] >= 2 && cnt[17] >= 2) {
    cnt[16] -= 2;
    cnt[17] -= 2;
    value += 24;
    rounds++;
  }
  // Bombs (4..8)
  for (let s = 3; s <= 15; s++) {
    if (cnt[s] >= 4) {
      value += lvl(s) + 7 + (cnt[s] - 4) * 5;
      cnt[s] = 0;
      rounds++;
    }
  }
  // Airplanes (2+ consecutive triples)
  let absorbers = 0;
  for (let s = 3; s <= 13; ) {
    if (cnt[s] === 3 && cnt[s + 1] === 3) {
      let e = s + 1;
      while (e + 1 <= 14 && cnt[e + 1] === 3) e++;
      for (let x = s; x <= e; x++) cnt[x] = 0;
      value += (lvl(e) + 1) / 2;
      rounds++;
      absorbers += e - s + 1;
      s = e + 1;
    } else {
      s++;
    }
  }
  // Double straights (3+ consecutive pairs)
  for (let s = 3; s <= 12; ) {
    if (cnt[s] >= 2 && cnt[s + 1] >= 2 && cnt[s + 2] >= 2) {
      let e = s + 2;
      while (e + 1 <= 14 && cnt[e + 1] >= 2) e++;
      for (let x = s; x <= e; x++) cnt[x] -= 2;
      value += lvl(e) - 6;
      rounds++;
      s = e + 1;
    } else {
      s++;
    }
  }
  // Straights (5+ consecutive)
  let found = true;
  while (found) {
    found = false;
    for (let s = 3; s <= 10; s++) {
      let e = s;
      while (e <= 14 && cnt[e] >= 1) e++;
      if (e - s >= 5) {
        let singles = 0;
        for (let x = s; x < e; x++) if (cnt[x] === 1) singles++;
        if (singles >= 2) {
          for (let x = s; x < e; x++) cnt[x]--;
          value += lvl(e - 1) - 6;
          rounds++;
          found = true;
          break;
        }
      }
    }
  }
  // Triples, pairs, singles
  const looseVals: number[] = [];
  for (let s = 3; s <= 17; s++) {
    if (cnt[s] === 3) {
      value += lvl(s) - 7;
      rounds++;
      absorbers++;
    } else if (cnt[s] === 2 || cnt[s] === 1) {
      looseVals.push(lvl(s) - 7);
    }
  }
  // Lowest loose singles/pairs get absorbed by triples/airplanes (saving a round!)
  looseVals.sort((a, b) => a - b);
  const absorbed = Math.min(absorbers, looseVals.length);
  for (let i = absorbed; i < looseVals.length; i++) {
    value += looseVals[i];
    rounds++;
  }

  return { value, rounds, score: value - 7 * rounds };
}

export function createTansongchenRhcpBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-tansongchen-rhcp',
    chooseMove(state: DouDizhuState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [10, 14, 18]) };
      }

      const hand = state.hands[seat];
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      // Stage 1: One-shot selector
      const oneShot = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (oneShot) return { move: oneShot, score: 1000 };

      const landlord = state.landlordSeat ?? 0;
      const isLandlord = seat === landlord;
      const counts = getPublicCounts(state);
      const opps = isLandlord ? [0, 1, 2, 3].filter((s) => s !== seat) : [landlord];
      const minOpp = Math.min(...opps.map((s) => counts[s]));
      const handCnt = strengthCounts(hand);
      const unseen = getUnseenStrengthCounts(state, seat);
      const baseEval = evaluateRhcpCounts(handCnt);

      const evalAfter = (m: GameMove) => {
        const after = handCnt.slice();
        for (const c of m.cards ?? []) after[getDdzStrength(c.rank)]--;
        return evaluateRhcpCounts(after);
      };

      // ATTACK (free lead)
      if (state.tableCombo === null) {
        // Stage 2: Absolute dominant selector (if 2 rounds left and one is unbeatable, lead it!)
        if (baseEval.rounds <= 2) {
          const dom = playMoves.find((m) => {
            const c = comboOf(m)!;
            return isUnbeatableByUnseen(c, unseen) && evalAfter(m).rounds <= 1;
          });
          if (dom) return { move: dom, score: 200 };
        }

        // Stage 3: Normal RHCP selector — maximize remaining hand RHCP score, prefer shedding low combos
        const scored = playMoves.map((m) => {
          const c = comboOf(m)!;
          const after = evalAfter(m);
          let score = after.score - rhcpComboValue(c) * 0.35;
          if (c.bombPower > 0) score -= baseEval.rounds <= 2 ? 1 : 18;
          if (minOpp === 1 && c.type === 'single') score -= 14 - lvl(c.mainValue) * 0.7;
          if (minOpp === 2 && c.type === 'pair') score -= 8 - lvl(c.mainValue) * 0.4;
          return { m, score };
        });
        scored.sort((a, b) => b.score - a.score);
        return {
          move: scored[0].m,
          score: scored[0].score,
          topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.score })),
        };
      }

      // DEFEND (follow)
      const lastSeat = state.tableComboSeat!;
      const teammateLed = !isLandlord && lastSeat !== landlord;
      if (teammateLed && passMove) {
        return { move: passMove, score: baseEval.score };
      }

      // Defend bomb/rocket selector vs same-category selector vs pass
      const passThreshold =
        minOpp <= 2 ? baseEval.score - 22 : minOpp <= 5 ? baseEval.score - 11 : baseEval.score - 4.5;

      const scored = playMoves.map((m) => {
        const c = comboOf(m)!;
        const after = evalAfter(m);
        let score = after.score;
        if (c.bombPower > 0) {
          // Only spend bomb if opponent is close, answering a bomb, or winning in <= 2 turns
          const bombPen = minOpp <= 4 || state.tableCombo!.bombPower > 0 || after.rounds <= 1 ? 3 : 16;
          score -= bombPen;
        } else {
          // Slight tie-break favoring smaller cards to follow
          score -= lvl(c.mainValue) * 0.15;
        }
        if (isUnbeatableByUnseen(c, unseen)) score += 3;
        return { m, score };
      });
      scored.sort((a, b) => b.score - a.score);

      if (passMove && scored[0].score < passThreshold) {
        return {
          move: passMove,
          score: passThreshold,
          topCandidates: [
            { label: '不出', score: passThreshold },
            ...scored.slice(0, 3).map((x) => ({ label: x.m.label, score: x.score })),
          ],
        };
      }

      return {
        move: scored[0].m,
        score: scored[0].score,
        topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.score })),
      };
    },
  };
}

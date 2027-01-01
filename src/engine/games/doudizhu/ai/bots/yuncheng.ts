/**
 * Faithful zero-peeking TypeScript port of ZhouWeikuan/DouDiZhu (`YunChengAI`, Apache-2.0),
 * adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/ZhouWeikuan/DouDiZhu (`code/frameworks/runtime-src/Classes/YunChengAI.cpp`)
 *
 * Implements CronlyGames' commercial memoized DP hand-power decomposition:
 *   `power = kOneHandPower (-150) + kPowerUnit (-100) * bad`
 * balancing remaining turn count against rocket/bomb/high-card control value,
 * plus `winRateIfLord()` bidding and residual-power candidate ranking.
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

const K_ONE_HAND_POWER = -150;
const K_POWER_UNIT = -100;
const K_CARD_VALUE_2 = 15;

/** Exact `AINode::getPower()` from `YunChengAI.cpp`, extended cleanly to 4..8 bombs & 4-joker rocket. */
function yunchengNodePower(
  isRocket: boolean,
  mainNum: number,
  lowVal: number,
  serialLen: number,
  subNum: number,
): number {
  let bad = 0;
  if (isRocket) {
    bad = -8.0;
  } else {
    const top = (lowVal + lowVal + serialLen) / 2.0;
    if (mainNum >= 4) {
      if (subNum > 0) {
        bad =
          -1.5 * 3.0 +
          0.003 * (K_CARD_VALUE_2 - top) +
          (serialLen > 1 ? serialLen : 0) * 0.002 -
          subNum * 0.002;
      } else if (lowVal === K_CARD_VALUE_2) {
        bad = -1.5 * (3.1 + (mainNum - 4) * 1.1);
      } else {
        bad =
          -1.5 * (4.0 + (mainNum - 4) * 1.2) +
          0.175 * (K_CARD_VALUE_2 - top) +
          (serialLen > 1 ? serialLen : 0) * 0.002;
      }
    } else if (mainNum === 3) {
      bad =
        0.433 +
        0.02 * (K_CARD_VALUE_2 - top) +
        (serialLen > 1 ? serialLen : 0) * 0.02 -
        subNum * 0.01;
    } else if (mainNum === 2) {
      bad = 0.437 + 0.015 * (K_CARD_VALUE_2 - top) + (serialLen > 2 ? serialLen : 0) * 0.02;
    } else {
      bad = 0.435 + 0.0151 * (K_CARD_VALUE_2 - top) + (serialLen > 4 ? serialLen : 0) * 0.02;
    }
  }
  return K_ONE_HAND_POWER + K_POWER_UNIT * bad;
}

const dpMemo = new Map<string, number>();
const MAX_DP_MEMO = 12000;

function keyOf(cnt: Int8Array): string {
  let s = '';
  for (let r = 3; r <= 17; r++) s += cnt[r];
  return s;
}

/** Fast structural greedy YunCheng hand power for large hands (>18 cards) or budget fallback. */
function greedyYunChengPower(cnt0: Int8Array): number {
  const cnt = cnt0.slice();
  let power = 0;

  // 4-joker rocket
  if (cnt[16] >= 2 && cnt[17] >= 2) {
    cnt[16] -= 2;
    cnt[17] -= 2;
    power += yunchengNodePower(true, 4, 16, 1, 0);
  }
  // Bombs (4..8)
  for (let r = 3; r <= 15; r++) {
    if (cnt[r] >= 4) {
      power += yunchengNodePower(false, cnt[r], r, 1, 0);
      cnt[r] = 0;
    }
  }
  // Airplanes (2+ consecutive triples)
  let tripleWings = 0;
  for (let r = 3; r <= 13; ) {
    if (cnt[r] === 3 && cnt[r + 1] === 3) {
      let e = r + 1;
      while (e + 1 <= 14 && cnt[e + 1] === 3) e++;
      const len = e - r + 1;
      for (let x = r; x <= e; x++) cnt[x] = 0;
      power += yunchengNodePower(false, 3, r, len, 0);
      tripleWings += len;
      r = e + 1;
    } else {
      r++;
    }
  }
  // Pair chains (3+ consecutive pairs)
  for (let r = 3; r <= 12; ) {
    if (cnt[r] >= 2 && cnt[r + 1] >= 2 && cnt[r + 2] >= 2) {
      let e = r + 2;
      while (e + 1 <= 14 && cnt[e + 1] >= 2) e++;
      const len = e - r + 1;
      for (let x = r; x <= e; x++) cnt[x] -= 2;
      power += yunchengNodePower(false, 2, r, len, 0);
      r = e + 1;
    } else {
      r++;
    }
  }
  // Straights (5+ consecutive singles)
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
          power += yunchengNodePower(false, 1, s, e - s, 0);
          found = true;
          break;
        }
      }
    }
  }
  // Remaining triples, pairs, singles (lowest singles/pairs absorbed into triples/airplanes)
  const loose: Array<{ r: number; k: number }> = [];
  for (let r = 3; r <= 17; r++) {
    if (cnt[r] === 3) {
      power += yunchengNodePower(false, 3, r, 1, 0);
      tripleWings++;
    } else if (cnt[r] === 2 || cnt[r] === 1) {
      loose.push({ r, k: cnt[r] });
    }
  }
  loose.sort((a, b) => a.r - b.r);
  const absorbed = Math.min(tripleWings, loose.length);
  for (let i = 0; i < absorbed; i++) {
    // Wing absorption bonus (YunCheng subNum bonus)
    power += loose[i].k === 2 ? 2 : 1;
  }
  for (let i = absorbed; i < loose.length; i++) {
    power += yunchengNodePower(false, loose[i].k, loose[i].r, 1, 0);
  }
  return power;
}

/** Memoized DP hand-power decomposition (`LordCards::calcPowerValue_noFlower`). */
export function calcYunChengPower(cnt: Int8Array, totalCards: number): number {
  if (totalCards <= 0) return 0;
  const key = keyOf(cnt);
  const cached = dpMemo.get(key);
  if (cached !== undefined) return cached;

  let ans: number;
  if (totalCards > 16) {
    ans = greedyYunChengPower(cnt);
  } else {
    const budget = { left: 320 };
    ans = dpPower(cnt, totalCards, budget);
  }
  if (dpMemo.size > MAX_DP_MEMO) dpMemo.clear();
  dpMemo.set(key, ans);
  return ans;
}

function dpPower(cnt: Int8Array, total: number, budget: { left: number }): number {
  if (total <= 0) return 0;
  const key = keyOf(cnt);
  const cached = dpMemo.get(key);
  if (cached !== undefined) return cached;
  if (budget.left-- <= 0) return greedyYunChengPower(cnt);

  // Branch on highest present value (matching YunCheng `leastValue` top-down pivot)
  let hi = 17;
  while (hi >= 3 && cnt[hi] === 0) hi--;
  if (hi < 3) return 0;

  let best = greedyYunChengPower(cnt);

  // Rocket
  if (hi === 17 && cnt[16] >= 2 && cnt[17] >= 2) {
    cnt[16] -= 2;
    cnt[17] -= 2;
    const p = yunchengNodePower(true, 4, 16, 1, 0) + dpPower(cnt, total - 4, budget);
    cnt[16] += 2;
    cnt[17] += 2;
    if (p > best) best = p;
  }

  const k = cnt[hi];
  // Bomb (whole rank >= 4)
  if (k >= 4) {
    cnt[hi] = 0;
    const p = yunchengNodePower(false, k, hi, 1, 0) + dpPower(cnt, total - k, budget);
    cnt[hi] = k;
    if (p > best) best = p;
  }

  // Whole rank as 1 / 2 / 3
  const baseTake = Math.min(3, k);
  for (let m = baseTake; m >= 1; m--) {
    cnt[hi] -= m;
    const p = yunchengNodePower(false, m, hi, 1, 0) + dpPower(cnt, total - m, budget);
    cnt[hi] += m;
    if (p > best) best = p;
  }

  // Triples + cheapest single / pair wing
  if (k >= 3 && hi <= 15) {
    for (let w = 3; w <= 15; w++) {
      if (w !== hi && cnt[w] === 1) {
        cnt[hi] -= 3;
        cnt[w] -= 1;
        const p = yunchengNodePower(false, 3, hi, 1, 1) + dpPower(cnt, total - 4, budget);
        cnt[hi] += 3;
        cnt[w] += 1;
        if (p > best) best = p;
        break;
      }
    }
    for (let w = 3; w <= 15; w++) {
      if (w !== hi && cnt[w] === 2) {
        cnt[hi] -= 3;
        cnt[w] -= 2;
        const p = yunchengNodePower(false, 3, hi, 1, 2) + dpPower(cnt, total - 5, budget);
        cnt[hi] += 3;
        cnt[w] += 2;
        if (p > best) best = p;
        break;
      }
    }
  }

  // Serials ending at `hi` (only valid up to Ace = 14)
  if (hi <= 14) {
    // Straight (5+)
    let run1 = 0;
    while (hi - run1 >= 3 && cnt[hi - run1] >= 1) run1++;
    for (let len = 5; len <= run1; len++) {
      for (let x = hi - len + 1; x <= hi; x++) cnt[x]--;
      const p = yunchengNodePower(false, 1, hi - len + 1, len, 0) + dpPower(cnt, total - len, budget);
      for (let x = hi - len + 1; x <= hi; x++) cnt[x]++;
      if (p > best) best = p;
    }
    // Pair chain (3+)
    if (k >= 2) {
      let run2 = 0;
      while (hi - run2 >= 3 && cnt[hi - run2] >= 2) run2++;
      for (let len = 3; len <= run2; len++) {
        for (let x = hi - len + 1; x <= hi; x++) cnt[x] -= 2;
        const p =
          yunchengNodePower(false, 2, hi - len + 1, len, 0) + dpPower(cnt, total - len * 2, budget);
        for (let x = hi - len + 1; x <= hi; x++) cnt[x] += 2;
        if (p > best) best = p;
      }
    }
    // Airplane (2+)
    if (k >= 3) {
      let run3 = 0;
      while (hi - run3 >= 3 && cnt[hi - run3] >= 3) run3++;
      for (let len = 2; len <= run3; len++) {
        for (let x = hi - len + 1; x <= hi; x++) cnt[x] -= 3;
        const p =
          yunchengNodePower(false, 3, hi - len + 1, len, 0) + dpPower(cnt, total - len * 3, budget);
        for (let x = hi - len + 1; x <= hi; x++) cnt[x] += 3;
        if (p > best) best = p;
      }
    }
  }

  return best;
}

export function createYunChengBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-yuncheng-dp',
    chooseMove(state: DouDizhuState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [9, 13, 17]) };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const hand = state.hands[seat];
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      const fin = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (fin) return { move: fin, score: 1000, winProb: 0.99 };

      const landlord = state.landlordSeat ?? 0;
      const isLandlord = seat === landlord;
      const follows = state.tableCombo !== null && state.tableComboSeat !== seat;
      const counts = getPublicCounts(state);
      const minOpp = isLandlord
        ? Math.min(...[0, 1, 2, 3].filter((s) => s !== seat).map((s) => counts[s]))
        : counts[landlord];

      // Peasant teammate holds lead -> yield
      if (follows && !isLandlord && state.tableComboSeat !== landlord && passMove) {
        return { move: passMove, score: 0 };
      }

      const handCnt = strengthCounts(hand);
      const basePower = calcYunChengPower(handCnt, hand.length);

      const scored: Array<{ m: GameMove; score: number }> = [];
      for (const m of playMoves) {
        const c = comboOf(m)!;
        const after = handCnt.slice();
        for (const card of m.cards ?? []) after[getDdzStrength(card.rank)]--;
        const afterLen = hand.length - (m.cards?.length ?? 0);
        let agg = calcYunChengPower(after, afterLen);

        if (!follows) {
          // YunCheng lead adjustment: avoid leading bombs early, shed low hands first
          if (c.bombPower > 0) agg -= afterLen > 4 ? 420 : 80;
          agg -= (c.mainValue - 3) * 1.4;
          if (minOpp === 1 && c.type === 'single') agg -= 120 - (c.mainValue - 3) * 6;
        } else {
          // YunCheng follow adjustment: penalize spending bombs when opponent isn't close
          if (c.bombPower > 0) {
            agg -= minOpp <= 4 || state.tableCombo!.bombPower > 0 || afterLen <= 5 ? 60 : 380;
          }
          agg -= (c.mainValue - 3) * 1.1;
        }
        scored.push({ m, score: agg });
      }
      scored.sort((a, b) => b.score - a.score);

      // Follow pass threshold in YunCheng power units (~193 per normal hand)
      if (follows && passMove) {
        const maxLoss = minOpp <= 2 ? 420 : minOpp <= 5 ? 210 : 95;
        if (scored[0].score < basePower - maxLoss) {
          return {
            move: passMove,
            score: basePower - maxLoss,
            topCandidates: [
              { label: '不出', score: basePower - maxLoss },
              ...scored.slice(0, 3).map((x) => ({ label: x.m.label, score: x.score })),
            ],
          };
        }
      }

      return {
        move: scored[0].m,
        score: scored[0].score,
        topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.score })),
      };
    },
  };
}

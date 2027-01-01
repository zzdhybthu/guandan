/**
 * Faithful zero-peeking TypeScript port of changjiuxiong/ddz (`src/doudizhu/AI.js`, Apache-2.0),
 * adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/changjiuxiong/ddz (`src/doudizhu/AI.js`)
 *
 * Implements the pure-JS expert system:
 *  - Structural hand classification (`getClassifyObj`: bombs, triples/airplanes, pair chains,
 *    straights incl. single+pair merging, loose pairs/singles, and control reserve 2/Jokers)
 *  - Public unseen card-counting dominance (`isPlayerCanNotGetOne`)
 *  - Role-aware 1-card blocking and controlled combo-splitting penalties.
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
  strengthCounts,
} from './common';

interface HandSplit {
  bombs: number;
  airplanes: number;
  pairChains: number;
  straights: number;
  triples: number;
  pairs: number;
  singles: number;
  controls: number; // 2s + jokers
  totalHands: number;
}

/** Faithful adaptation of `AI.getClassifyObj()` for 2-deck counts. */
function classifyHandExpert(cnt0: Int8Array): HandSplit {
  const cnt = cnt0.slice();
  const controls = cnt[15] + cnt[16] + cnt[17];
  let bombs = 0;
  let airplanes = 0;
  let pairChains = 0;
  let straights = 0;
  let triples = 0;
  let pairs = 0;
  let singles = 0;

  // Rocket
  if (cnt[16] >= 2 && cnt[17] >= 2) {
    cnt[16] -= 2;
    cnt[17] -= 2;
    bombs++;
  }
  // Bombs (4..8)
  for (let s = 3; s <= 15; s++) {
    if (cnt[s] >= 4) {
      cnt[s] = 0;
      bombs++;
    }
  }
  // Airplanes (consecutive triples 3..A)
  for (let s = 3; s <= 13; ) {
    if (cnt[s] === 3 && cnt[s + 1] === 3) {
      let e = s + 1;
      while (e + 1 <= 14 && cnt[e + 1] === 3) e++;
      for (let x = s; x <= e; x++) cnt[x] = 0;
      airplanes++;
      s = e + 1;
    } else {
      s++;
    }
  }
  // Double straights (3+ consecutive pairs 3..A)
  for (let s = 3; s <= 12; ) {
    if (cnt[s] >= 2 && cnt[s + 1] >= 2 && cnt[s + 2] >= 2) {
      let e = s + 2;
      while (e + 1 <= 14 && cnt[e + 1] >= 2) e++;
      for (let x = s; x <= e; x++) cnt[x] -= 2;
      pairChains++;
      s = e + 1;
    } else {
      s++;
    }
  }
  // Merge singles + pairs into 5+ straights (exact `combine one two together` rule: < 4 pairs broken)
  let merged = true;
  while (merged) {
    merged = false;
    for (let s = 3; s <= 10; s++) {
      let e = s;
      while (e <= 14 && (cnt[e] === 1 || cnt[e] === 2)) e++;
      if (e - s >= 5) {
        let pairBroken = 0;
        for (let x = s; x < e; x++) if (cnt[x] === 2) pairBroken++;
        if (pairBroken < 4) {
          for (let x = s; x < e; x++) cnt[x]--;
          straights++;
          merged = true;
          break;
        }
      }
    }
  }

  for (let s = 3; s <= 17; s++) {
    if (cnt[s] === 3) triples++;
    else if (cnt[s] === 2) pairs++;
    else if (cnt[s] === 1) singles++;
  }

  const wingAbsorb = Math.min(triples + airplanes * 2, singles + pairs);
  const totalHands = bombs + airplanes + pairChains + straights + triples + Math.max(0, singles + pairs - wingAbsorb);
  return { bombs, airplanes, pairChains, straights, triples, pairs, singles, controls, totalHands };
}

export function createChangjiuxiongBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-changjiuxiong',
    chooseMove(state: DouDizhuState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [11, 15, 19]) };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const hand = state.hands[seat];
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      const fin = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (fin) return { move: fin, score: 500, winProb: 0.99 };

      const landlord = state.landlordSeat ?? 0;
      const isLL = seat === landlord;
      const follows = state.tableCombo !== null && state.tableComboSeat !== seat;
      const counts = getPublicCounts(state);
      const opps = isLL ? [0, 1, 2, 3].filter((s) => s !== seat) : [landlord];
      const minOpp = Math.min(...opps.map((s) => counts[s]));
      const nextSeat = (seat + 1) % 4;
      const nextIsOpp = isLL || nextSeat === landlord;
      const nextIsTeammate = !isLL && nextSeat !== landlord;

      // Cooperative yield when peasant teammate leads (unless opponent is at 1 card and teammate played small single)
      if (follows && !isLL && state.tableComboSeat !== landlord && passMove) {
        const lm = state.tableCombo!;
        const teammateAlmostOut = counts[state.tableComboSeat!] <= 2;
        if (teammateAlmostOut || lm.mainValue >= 12 || lm.type !== 'single') {
          return { move: passMove, score: 0 };
        }
      }

      const handCnt = strengthCounts(hand);
      const baseSplit = classifyHandExpert(handCnt);
      const unseen = getUnseenStrengthCounts(state, seat);

      const scored: Array<{ m: GameMove; score: number }> = [];
      for (const m of playMoves) {
        const c = comboOf(m)!;
        const afterCnt = handCnt.slice();
        for (const card of m.cards ?? []) afterCnt[getDdzStrength(card.rank)]--;
        const afterSplit = classifyHandExpert(afterCnt);

        // Expert scoring: reduce total hand count, preserve bombs & controls, shed multi-card structures
        let score = (baseSplit.totalHands - afterSplit.totalHands) * 24 - afterSplit.totalHands * 12;
        score += c.cardCount * (follows ? 1.4 : 2.8);
        score -= (c.mainValue - 3) * (follows ? 1.35 : 0.95);

        // Unbeatable dominance bonus (`isPlayerCanNotGetOne`)
        if (isUnbeatableByUnseen(c, unseen)) {
          score += afterSplit.totalHands <= 2 ? 28 : 8;
        }

        // Preserve bombs and high control cards unless opponent threatens
        if (c.bombPower > 0) {
          score -= minOpp <= 3 || afterSplit.totalHands <= 1 ? 6 : 42;
        }
        if (c.mainValue >= 15 && c.bombPower === 0 && minOpp > 4) {
          score -= 10;
        }

        // Penalty for splitting intact pairs/triples/bombs
        const used = strengthCounts(m.cards ?? []);
        for (let r = 3; r <= 17; r++) {
          if (used[r] > 0 && used[r] < handCnt[r]) {
            score -= handCnt[r] >= 4 ? 36 : (handCnt[r] - used[r]) * 7;
          }
        }

        if (!follows) {
          // 1-card blocking against next opponent (`next.length === 1`)
          if (nextIsOpp && counts[nextSeat] === 1 && c.type === 'single') {
            score -= 30 - (c.mainValue - 3) * 1.6;
          }
          // Feed lowest single/pair to next peasant teammate who is about to go out
          if (nextIsTeammate && counts[nextSeat] === 1 && c.type === 'single' && c.mainValue <= 10) {
            score += 24;
          }
          if (nextIsTeammate && counts[nextSeat] === 2 && c.type === 'pair' && c.mainValue <= 10) {
            score += 20;
          }
          // Prefer leading multi-card combos (straights, pair chains, triples) before loose singles
          if (c.type === 'straight' || c.type === 'double_straight' || c.type === 'airplane' || c.type === 'airplane_singles' || c.type === 'airplane_pairs') {
            score += 8;
          }
        } else {
          // Gatekeeper blocking when landlord plays small single
          if (!isLL && state.tableComboSeat === landlord && state.tableCombo!.type === 'single' && c.mainValue >= 11 && c.mainValue <= 14) {
            score += 6;
          }
        }
        scored.push({ m, score });
      }
      scored.sort((a, b) => b.score - a.score);

      if (follows && passMove) {
        const best = scored[0];
        const bc = comboOf(best.m)!;
        const passFloor = minOpp <= 2 ? -95 : minOpp <= 5 ? -45 : -18;
        if (best.score < passFloor || (bc.bombPower > 0 && minOpp > 4 && best.score < 20)) {
          return {
            move: passMove,
            score: passFloor,
            topCandidates: [
              { label: '不出', score: passFloor },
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

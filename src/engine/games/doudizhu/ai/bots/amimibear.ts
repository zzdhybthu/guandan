/**
 * Faithful zero-peeking TypeScript port of amimibear/FightTheLandlord (Top 8 / 223 in 10th PKU Botzone),
 * adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/amimibear/FightTheLandlord (`bug59_decoded.cpp`)
 *
 * Implements:
 *  - PKU `getvalue()` combo valuation (singles Q-=-1, 2=+0.3, SJ=+0.5, BJ=+1; pairs Q-=-1, A=+0.4, 2=+1;
 *    straights `-1 - 0.1*len + 0.1*top`; double straights `-1.6 + 0.1*top`; bombs/rocket bonuses)
 *  - `isbest()` public unseen boss-check & `notbest <= 1` guaranteed-win trigger
 *  - Upper-peasant gatekeeping (`门板挡地主`, blocking landlord singles with J..A) & teammate yielding.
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

/** Exact `getvalue(CardCombo)` from `bug59_decoded.cpp` (strength 3..17 -> level 0..14). */
function pkuComboValue(type: DdzCombo['type'], strength: number, chainLen: number, cardCount: number): number {
  const lv = strength - 3;
  switch (type) {
    case 'single':
      if (lv <= 9) return -1.0; // 3..Q
      if (lv <= 11) return 0.0; // K, A
      if (lv === 12) return 0.3; // 2
      if (lv === 13) return 0.5; // SJ
      return 1.0; // BJ
    case 'pair':
      if (lv <= 9) return -1.0;
      if (lv === 10) return 0.0; // K
      if (lv === 11) return 0.4; // A
      if (lv === 12) return 1.0; // 2
      return 1.4; // pair of jokers in 2 decks
    case 'straight':
      return -1.0 - chainLen * 0.1 + lv * 0.1;
    case 'double_straight':
      return -1.6 + lv * 0.1;
    case 'triple':
    case 'triple_one':
    case 'triple_pair':
      return lv <= 8 ? -0.6 : lv <= 11 ? 0.1 : 0.7;
    case 'airplane':
    case 'airplane_singles':
    case 'airplane_pairs':
      return -0.4 + lv * 0.12;
    case 'bomb':
      return 2.0 + (cardCount - 4) * 1.4 + lv * 0.08;
    case 'rocket':
      return 4.5;
    default:
      return -0.5;
  }
}

/** Fast structural `fenpai` + `calValue` + `notbest` counter from `bug59_decoded.cpp`. */
function evalPkuHand(cnt0: Int8Array, unseen: Int8Array): { val: number; notBest: number; hands: number } {
  const cnt = cnt0.slice();
  let val = 0;
  let notBest = 0;
  let hands = 0;

  if (cnt[16] >= 2 && cnt[17] >= 2) {
    cnt[16] -= 2;
    cnt[17] -= 2;
    val += pkuComboValue('rocket', 17, 1, 4);
    hands++;
  }
  for (let s = 3; s <= 15; s++) {
    if (cnt[s] >= 4) {
      const k = cnt[s];
      val += pkuComboValue('bomb', s, 1, k);
      const synth: DdzCombo = { type: 'bomb', mainValue: s, cardCount: k, chainLength: 1, bombPower: k * 100 + s, cards: [], label: '' };
      if (!isUnbeatableByUnseen(synth, unseen)) notBest++;
      cnt[s] = 0;
      hands++;
    }
  }
  let wings = 0;
  for (let s = 3; s <= 13; ) {
    if (cnt[s] === 3 && cnt[s + 1] === 3) {
      let e = s + 1;
      while (e + 1 <= 14 && cnt[e + 1] === 3) e++;
      const len = e - s + 1;
      for (let x = s; x <= e; x++) cnt[x] = 0;
      val += pkuComboValue('airplane', e, len, len * 3);
      notBest++;
      hands++;
      wings += len;
      s = e + 1;
    } else s++;
  }
  for (let s = 3; s <= 12; ) {
    if (cnt[s] >= 2 && cnt[s + 1] >= 2 && cnt[s + 2] >= 2) {
      let e = s + 2;
      while (e + 1 <= 14 && cnt[e + 1] >= 2) e++;
      const len = e - s + 1;
      for (let x = s; x <= e; x++) cnt[x] -= 2;
      val += pkuComboValue('double_straight', e, len, len * 2);
      notBest++;
      hands++;
      s = e + 1;
    } else s++;
  }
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
          val += pkuComboValue('straight', e - 1, e - s, e - s);
          notBest++;
          hands++;
          found = true;
          break;
        }
      }
    }
  }
  const loose: Array<{ type: 'single' | 'pair'; s: number; v: number; boss: boolean }> = [];
  for (let s = 3; s <= 17; s++) {
    if (cnt[s] === 3) {
      val += pkuComboValue('triple', s, 1, 3);
      const synth: DdzCombo = { type: 'triple', mainValue: s, cardCount: 3, chainLength: 1, bombPower: 0, cards: [], label: '' };
      if (!isUnbeatableByUnseen(synth, unseen)) notBest++;
      hands++;
      wings++;
    } else if (cnt[s] === 2) {
      const synth: DdzCombo = { type: 'pair', mainValue: s, cardCount: 2, chainLength: 1, bombPower: 0, cards: [], label: '' };
      loose.push({ type: 'pair', s, v: pkuComboValue('pair', s, 1, 2), boss: isUnbeatableByUnseen(synth, unseen) });
    } else if (cnt[s] === 1) {
      const synth: DdzCombo = { type: 'single', mainValue: s, cardCount: 1, chainLength: 1, bombPower: 0, cards: [], label: '' };
      loose.push({ type: 'single', s, v: pkuComboValue('single', s, 1, 1), boss: isUnbeatableByUnseen(synth, unseen) });
    }
  }
  loose.sort((a, b) => a.s - b.s);
  const absorbed = Math.min(wings, loose.length);
  for (let i = absorbed; i < loose.length; i++) {
    val += loose[i].v;
    if (!loose[i].boss) notBest++;
    hands++;
  }
  return { val, notBest, hands };
}

export function createAmimibearBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-amimibear-pku',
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
      const follows = state.tableCombo !== null && state.tableComboSeat !== seat;
      const counts = getPublicCounts(state);
      const minOpp = isLL
        ? Math.min(...[0, 1, 2, 3].filter((s) => s !== seat).map((s) => counts[s]))
        : counts[ll];
      const iAmGatekeeper = !isLL && seat === (ll + 3) % 4;

      const handCnt = strengthCounts(hand);
      const unseen = getUnseenStrengthCounts(state, seat);
      const base = evalPkuHand(handCnt, unseen);

      // Evaluate all legal plays
      const evals = playMoves.map((m) => {
        const c = comboOf(m)!;
        const after = handCnt.slice();
        for (const card of m.cards ?? []) after[getDdzStrength(card.rank)]--;
        const post = evalPkuHand(after, unseen);
        const boss = isUnbeatableByUnseen(c, unseen);
        return { m, c, post, boss };
      });

      // Exact PKU `isbest() && notbest(rem) <= 1` guaranteed-win trigger
      const killer = evals.find((e) => e.boss && e.post.notBest <= 1);
      if (killer) return { move: killer.m, score: 50, winProb: 0.95 };

      if (!follows) {
        // Free lead: maximize post-hand PKU value; avoid opening bombs; respect 1-card threat
        const scored = evals.map((e) => {
          let s = e.post.val - pkuComboValue(e.c.type, e.c.mainValue, e.c.chainLength, e.c.cardCount) * 0.25;
          if (e.c.bombPower > 0) s -= 6.5;
          if (minOpp === 1 && e.c.type === 'single') s -= 4.5 - (e.c.mainValue - 3) * 0.3;
          return { e, s };
        });
        scored.sort((a, b) => b.s - a.s);
        return {
          move: scored[0].e.m,
          score: scored[0].s,
          topCandidates: scored.slice(0, 4).map((x) => ({ label: x.e.m.label, score: Number(x.s.toFixed(2)) })),
        };
      }

      // Follow
      const lp = state.tableComboSeat!;
      const lm = state.tableCombo!;
      const mateLed = !isLL && lp !== ll;

      // PKU teammate non-overtaking rules
      if (mateLed && passMove) {
        if (counts[lp] <= 3 || lm.bombPower > 0) return { move: passMove, score: base.val };
        if (lm.type === 'single' && lm.mainValue >= 14) return { move: passMove, score: base.val };
        if (lm.type === 'pair' && lm.mainValue >= 12) return { move: passMove, score: base.val };
        if (lm.type !== 'single' && lm.type !== 'pair') return { move: passMove, score: base.val };
      }

      // PKU `门板挡地主`: gatekeeper blocks small singles with J..A (strength 11..14)
      if (iAmGatekeeper && lm.type === 'single' && lm.mainValue < 11) {
        const blocks = evals.filter(
          (e) => e.c.type === 'single' && e.c.mainValue >= 11 && e.c.mainValue <= 14,
        );
        if (blocks.length > 0) {
          blocks.sort((a, b) => b.post.val - a.post.val);
          return { move: blocks[0].m, score: blocks[0].post.val };
        }
      }

      const normal = evals.filter((e) => e.c.bombPower === 0);
      if (normal.length > 0) {
        normal.sort((a, b) => b.post.val + (b.boss ? 0.5 : 0) - (a.post.val + (a.boss ? 0.5 : 0)));
        const best = normal[0];
        const score = best.post.val + 0.7 + (best.boss ? 0.5 : 0);
        if (isLL && lm.type === 'single' && minOpp === 1) {
          return { move: best.m, score };
        }
        if (passMove && score < base.val - (minOpp <= 3 ? 2.5 : 0)) {
          return { move: passMove, score: base.val };
        }
        return { move: best.m, score };
      }

      // Bombs only vs enemies when urgent or strong hand
      if (!mateLed && (minOpp <= 4 || base.val >= 0)) {
        const bombs = evals.filter((e) => e.c.bombPower > 0);
        if (bombs.length > 0) {
          bombs.sort((a, b) => a.c.bombPower - b.c.bombPower);
          return { move: bombs[0].m, score: bombs[0].post.val };
        }
      }

      return { move: passMove ?? evals[0].m, score: base.val };
    },
  };
}

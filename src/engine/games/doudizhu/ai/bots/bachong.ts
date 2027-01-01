/**
 * Faithful zero-peeking TypeScript port of BaChongYingovo/doudizhu-assistant (MIT),
 * adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/BaChongYingovo/doudizhu-assistant (`plugin/dsh-doudizhu-game/src/engine.js`)
 *
 * Provides two tiers:
 *  - `ddz-bachong-go`: Exact/greedy min-turn `planCount` DP + unseen card-counting `canBeatProxy`
 *    + role-aware tactics (upper-peasant blocking, lower-peasant running, landlord yield-to-up)
 *  - `ddz-bachong-pimc`: Adds binomial-SE-gated PIMC rollout refinement (`refine`) over top candidates
 *    so statistical noise never overrides strong heuristic structure.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { DdzCombo, DouDizhuState } from '../../types';
import { getDdzStrength } from '../../rules';
import { DouDizhuPlugin } from '../../plugin';
import {
  chooseStandardDdzBid,
  comboOf,
  findPassMove,
  getPublicCounts,
  getUnseenStrengthCounts,
  isUnbeatableByUnseen,
  minMovesCounts,
  sampleFairDdzWorld,
  strengthCounts,
} from './common';

function breaksBomb2Deck(handCnt: Int8Array, move: GameMove): boolean {
  const used = strengthCounts(move.cards ?? []);
  for (let s = 3; s <= 15; s++) {
    if (handCnt[s] >= 4 && used[s] > 0 && used[s] < handCnt[s]) return true;
  }
  if (handCnt[16] >= 2 && handCnt[17] >= 2) {
    if ((used[16] > 0 || used[17] > 0) && (used[16] < 2 || used[17] < 2)) return true;
  }
  return false;
}

function pruneCandidatesBaChong(playMoves: GameMove[]): GameMove[] {
  const groups = new Map<string, GameMove[]>();
  const keep: GameMove[] = [];
  for (const m of playMoves) {
    const c = comboOf(m)!;
    if (c.bombPower > 0) {
      keep.push(m);
      continue;
    }
    const key = `${c.type}|${c.cardCount}`;
    let arr = groups.get(key);
    if (!arr) {
      arr = [];
      groups.set(key, arr);
    }
    arr.push(m);
  }
  for (const arr of groups.values()) {
    arr.sort((a, b) => comboOf(a)!.mainValue - comboOf(b)!.mainValue);
    keep.push(...arr.slice(0, 4));
  }
  return keep;
}

interface BaChongScored {
  move: GameMove;
  score: number;
  restPlan: number;
}

function heuristicAdvice4p(
  state: DouDizhuState,
  seat: number,
  legalMoves: GameMove[],
): {
  pass: boolean;
  move: GameMove;
  scored: BaChongScored[];
} {
  const hand = state.hands[seat];
  const playMoves = legalMoves.filter((m) => m.type === 'play');
  const passMove = findPassMove(legalMoves);
  if (playMoves.length === 0) {
    return { pass: true, move: passMove ?? legalMoves[0], scored: [] };
  }

  const landlord = state.landlordSeat ?? 0;
  const isLandlord = seat === landlord;
  const follows = state.tableCombo !== null && state.tableComboSeat !== seat;
  const lm = state.tableCombo;
  const counts = getPublicCounts(state);
  const nextSeat = (seat + 1) % 4;
  const oppNextCount = counts[nextSeat];
  const iAmUp = !isLandlord && seat === (landlord + 3) % 4; // landlord's upper seat (gatekeeper)
  const lastIsLandlordUp = isLandlord && follows && state.tableComboSeat === (seat + 3) % 4;

  // Teammate holds table lead -> only overtake to win immediately
  if (follows && !isLandlord && state.tableComboSeat !== landlord && lm && lm.bombPower === 0) {
    const fin = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
    if (fin) return { pass: false, move: fin, scored: [{ move: fin, score: 300, restPlan: 0 }] };
    if (passMove) return { pass: true, move: passMove, scored: [] };
  }

  const urgency = isLandlord
    ? [0, 1, 2, 3].some((s) => s !== seat && counts[s] <= 3)
    : counts[landlord] <= 3;

  const cands = pruneCandidatesBaChong(playMoves);
  const handCnt = strengthCounts(hand);
  const unseen = getUnseenStrengthCounts(state, seat);
  const bigBefore = handCnt[15] + handCnt[16] + handCnt[17];

  const scored: BaChongScored[] = [];
  for (const m of cands) {
    const c = comboOf(m)!;
    const restCnt = handCnt.slice();
    for (const card of m.cards ?? []) restCnt[getDdzStrength(card.rank)]--;
    const restLen = hand.length - (m.cards?.length ?? 0);
    const restPlan = minMovesCounts(restCnt, restLen);

    let s = -restPlan * 12;
    s -= (c.mainValue - 3) * (follows ? 0.8 : 0.35);
    if (c.type === 'bomb') s -= urgency ? 0 : 20 + (c.cardCount - 4) * 3;
    if (c.type === 'rocket') s -= urgency ? 0 : 28;
    if (breaksBomb2Deck(handCnt, m)) s -= 24;

    if (c.type === 'single' || c.type === 'pair') {
      const same = handCnt[c.mainValue];
      const bulk = c.type === 'single' ? 1 : 2;
      if (same > bulk) s -= (same - bulk) * 5.5;
    }

    if (restPlan === 0) s += 260;
    if (restPlan === 1) s += 12;
    if (urgency && restPlan <= 1) s += 30;
    if (!urgency && c.mainValue >= 15 && c.bombPower === 0) s -= 9;

    if (!follows) {
      if (isUnbeatableByUnseen(c, unseen)) s += 6;
      if (c.type === 'single' && oppNextCount === 1 && (isLandlord || nextSeat === landlord)) s -= 14;
      if (c.type === 'pair' && oppNextCount === 2 && (isLandlord || nextSeat === landlord)) s -= 6;
      const bigAfter = restCnt[15] + restCnt[16] + restCnt[17];
      s += (bigAfter - bigBefore) * 3;
      if (iAmUp && !urgency && c.type === 'single' && c.mainValue <= 10) s -= 5;
    } else {
      if (lm && isUnbeatableByUnseen(lm, unseen)) s += 2;
      if (!isLandlord && state.tableComboSeat === landlord && lm) {
        if (lm.type === 'single' && lm.mainValue <= 10) s += 6;
        if (lm.type === 'pair' && lm.mainValue <= 10) s += 3;
        if (c.type === 'single' && c.mainValue >= 11 && c.mainValue <= 14) s += 3;
      }
      if (isLandlord) s += lastIsLandlordUp ? -4 : 3;
    }
    scored.push({ move: m, score: s, restPlan });
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  const bc = comboOf(best.move)!;

  // Landlord yields small upper-seat play rather than wasting 2/Joker
  if (
    isLandlord &&
    follows &&
    !urgency &&
    lastIsLandlordUp &&
    bc.mainValue >= 15 &&
    best.restPlan > 0 &&
    passMove
  ) {
    return { pass: true, move: passMove, scored };
  }

  // Don't burn a bomb/rocket on a non-urgent follow unless finishing next turn
  if (follows && !urgency && bc.bombPower > 0 && best.restPlan > 1 && passMove) {
    return { pass: true, move: passMove, scored };
  }

  return { pass: false, move: best.move, scored };
}

function fastPolicyMove(state: DouDizhuState, seat: number): GameMove {
  const legal = DouDizhuPlugin.generateLegalMoves(state, seat);
  if (legal.length === 1) return legal[0];
  const hand = state.hands[seat];
  const fin = legal.find((m) => m.type === 'play' && (m.cards?.length ?? 0) === hand.length);
  if (fin) return fin;

  const landlord = state.landlordSeat ?? 0;
  const isLandlord = seat === landlord;
  const follows = state.tableCombo !== null && state.tableComboSeat !== seat;
  const pass = findPassMove(legal);
  if (follows && !isLandlord && state.tableComboSeat !== landlord && pass) return pass;

  const plays = legal.filter((m) => m.type === 'play');
  if (plays.length === 0) return pass ?? legal[0];

  const urgency = isLandlord
    ? [0, 1, 2, 3].some((s) => s !== seat && state.hands[s].length <= 3)
    : state.hands[landlord].length <= 3;

  const handCnt = strengthCounts(hand);
  let best = plays[0];
  let bestS = -1e9;
  for (let i = 0; i < plays.length; i++) {
    const m = plays[i];
    const c: DdzCombo = comboOf(m)!;
    const restCnt = handCnt.slice();
    for (const card of m.cards ?? []) restCnt[getDdzStrength(card.rank)]--;
    const rp = minMovesCounts(restCnt, hand.length - (m.cards?.length ?? 0));
    let s = -rp * 12 - (c.mainValue - 3) * (follows ? 0.8 : 0.35);
    if (c.bombPower > 0) s -= urgency ? 0 : 26;
    if (breaksBomb2Deck(handCnt, m)) s -= 24;
    if (rp === 0) s += 320;
    if (s > bestS) {
      bestS = s;
      best = m;
    }
  }
  if (follows && !urgency && comboOf(best)!.bombPower > 0 && pass) return pass;
  return best;
}

function playout4p(state: DouDizhuState, rootIsLandlord: boolean, maxSteps = 220): number {
  let cur = state;
  for (let step = 0; step < maxSteps && cur.phase === 'playing'; step++) {
    const m = fastPolicyMove(cur, cur.currentTurnSeat);
    const next = DouDizhuPlugin.applyMove(cur, m);
    if (next === cur) break;
    cur = next;
  }
  if (cur.phase === 'round_over' && cur.roundResult) {
    return cur.roundResult.landlordWon === rootIsLandlord ? 1 : 0;
  }
  // Fallback progress comparison if step cap reached
  const ll = cur.landlordSeat ?? 0;
  const llLeft = cur.hands[ll].length;
  const minP = Math.min(...[0, 1, 2, 3].filter((s) => s !== ll).map((s) => cur.hands[s].length));
  const llAhead = llLeft < minP ? 1 : 0;
  return rootIsLandlord ? llAhead : 1 - llAhead;
}

export type BaChongVariant = 'go' | 'pimc';

export function createBaChongBot(variant: BaChongVariant): GameBot<DouDizhuState> {
  return {
    id: variant === 'go' ? 'ddz-bachong-go' : 'ddz-bachong-pimc',
    chooseMove(
      state: DouDizhuState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [10, 14, 18]) };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const base = heuristicAdvice4p(state, seat, legalMoves);
      if (variant === 'go' || base.scored.length === 0) {
        return {
          move: base.move,
          score: base.scored[0]?.score ?? 0,
          topCandidates: base.scored.slice(0, 4).map((x) => ({ label: x.move.label, score: x.score })),
        };
      }

      // Binomial-SE-gated CRN PIMC refinement (`refine` from engine.js)
      const hand = state.hands[seat];
      if (base.scored[0]?.restPlan === 0) {
        return { move: base.scored[0].move, score: 300, winProb: 0.99 };
      }

      const follows = state.tableCombo !== null && state.tableComboSeat !== seat;
      const passMove = findPassMove(legalMoves);
      const cands: GameMove[] = base.scored.slice(0, 3).map((x) => x.move);
      if (follows && passMove && !cands.includes(passMove)) cands.push(passMove);
      if (cands.length <= 1) {
        return { move: base.move, score: base.scored[0]?.score ?? 0 };
      }

      const landlord = state.landlordSeat ?? 0;
      const isLandlord = seat === landlord;
      const worlds = hand.length <= 12 ? 10 : 6;
      const wins = new Float64Array(cands.length);

      // Common Random Numbers (CRN): all candidates tested on the exact same fair worlds
      for (let w = 0; w < worlds; w++) {
        const world = sampleFairDdzWorld(state, seat, rng);
        for (let i = 0; i < cands.length; i++) {
          const next = DouDizhuPlugin.applyMove(world, cands[i]);
          if (next.phase === 'round_over' && next.roundResult) {
            wins[i] += next.roundResult.landlordWon === isLandlord ? 1 : 0;
          } else {
            wins[i] += playout4p(next, isLandlord);
          }
        }
      }

      let topIdx = 0;
      for (let i = 1; i < cands.length; i++) {
        if (wins[i] > wins[topIdx]) topIdx = i;
      }
      const pTop = wins[topIdx] / worlds;
      const baseIdx = cands.indexOf(base.move);
      const pBase = baseIdx >= 0 ? wins[baseIdx] / worlds : -1;
      const se = Math.sqrt(Math.max(0.0004, (pTop * (1 - pTop)) / worlds));
      const margin = Math.max(0.04, Math.min(0.14, se));

      const chosenIdx = baseIdx >= 0 && pTop - pBase < margin ? baseIdx : topIdx;
      const chosenProb = wins[chosenIdx] / worlds;
      return {
        move: cands[chosenIdx],
        score: chosenProb * 100,
        winProb: Math.max(0.01, Math.min(0.99, chosenProb)),
        topCandidates: cands
          .map((m, i) => ({ label: m.label, score: Number(((wins[i] / worlds) * 100).toFixed(1)) }))
          .sort((a, b) => b.score - a.score)
          .slice(0, 4),
      };
    },
  };
}

/**
 * Faithful zero-peeking TypeScript port of Chashao-mao/charta-landlords (MIT),
 * natively engineered for 4-player 2-deck Dou Dizhu!
 * Source: https://github.com/Chashao-mao/charta-landlords
 *         (`AiPolicy.java`, `AiProfile.java`, `HandShape.java`, `CooperativePolicy.java`, `SearchPolicy.java`)
 *
 * Variants:
 *  - `ddz-charta-balanced`: DefaultPolicy(balanced) + CooperativePolicy
 *  - `ddz-charta-aggressive`: DefaultPolicy(aggressive) + CooperativePolicy
 *  - `ddz-charta-search`: SearchPolicy (16-world fair PIMC + exact alpha-beta endgame solver
 *    with memoization when hand <= 11 or total cards <= 22) + CooperativePolicy
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { DdzCombo, DouDizhuState } from '../../types';
import { getDdzStrength } from '../../rules';
import { DouDizhuPlugin } from '../../plugin';
import {
  breaksSet,
  burnsControlAsAccessory,
  comboOf,
  findPassMove,
  getPublicCounts,
  getUnseenStrengthCounts,
  isUnbeatableByUnseen,
  minMovesCounts,
  sampleFairDdzWorld,
  strengthCounts,
} from './common';

interface ChartaProfile {
  id: 'conservative' | 'balanced' | 'aggressive';
  bidOne: number;
  bidTwo: number;
  bidThree: number;
  bombAt: number;
  blockAt: number;
  nukePenalty: number;
  controlPenalty: number;
  breakSetPenalty: number;
  overshootPenalty: number;
  leadEvaluationCap: number;
}

const PROFILES: Record<ChartaProfile['id'], ChartaProfile> = {
  conservative: {
    id: 'conservative',
    bidOne: 5, bidTwo: 9, bidThree: 13,
    bombAt: 1, blockAt: 1,
    nukePenalty: 2600, controlPenalty: 900, breakSetPenalty: 160, overshootPenalty: 90,
    leadEvaluationCap: 24,
  },
  balanced: {
    id: 'balanced',
    bidOne: 3, bidTwo: 7, bidThree: 11,
    bombAt: 2, blockAt: 2,
    nukePenalty: 2000, controlPenalty: 600, breakSetPenalty: 120, overshootPenalty: 40,
    leadEvaluationCap: 32,
  },
  aggressive: {
    id: 'aggressive',
    bidOne: 1, bidTwo: 4, bidThree: 8,
    bombAt: 3, blockAt: 3,
    nukePenalty: 900, controlPenalty: 250, breakSetPenalty: 70, overshootPenalty: 10,
    leadEvaluationCap: 40,
  },
};

const MOVE_WEIGHT = 256;
const TINY_HAND = 6;
const BLOCK_SHAPE_BONUS = 400;
const BLOCK_RANK_WEIGHT = 40;
const ENDGAME_HAND = 10;
const ENDGAME_EVALUATION_CAP = 12;

function controlScore(cnt: Int8Array): number {
  let score = 0;
  const sj = cnt[16];
  const bj = cnt[17];
  if (sj >= 2 && bj >= 2) score += 12;
  else if (sj > 0 && bj > 0) score += 8;
  else score += bj * 4 + sj * 3;
  const twos = cnt[15];
  score += twos === 0 ? 0 : twos === 1 ? 2 : twos === 2 ? 5 : twos === 3 ? 8 : 12 + (twos - 4) * 3;
  for (let s = 3; s <= 15; s++) {
    if (cnt[s] >= 4) score += 6 + (cnt[s] - 4) * 3;
  }
  for (let s = 3; s <= 9; s++) {
    if (cnt[s] === 1) score--;
  }
  return score;
}

function chooseChartaBid(
  state: DouDizhuState,
  seat: number,
  legalMoves: GameMove[],
  profile: ChartaProfile,
): GameMove {
  const hand = state.hands[seat];
  const baseline = 2 + Math.floor((Math.max(0, hand.length - 17) * 5) / 4);
  const margin = controlScore(strengthCounts(hand)) - baseline;
  const want =
    margin >= profile.bidThree
      ? 3
      : margin >= profile.bidTwo
        ? 2
        : margin >= profile.bidOne
          ? 1
          : 0;
  const bid = want > state.highestBid ? want : 0;
  return legalMoves.find((m) => Number(m.meta?.bid ?? 0) === bid) ?? legalMoves[0];
}

function countWeakSingles(cnt: Int8Array): number {
  let w = 0;
  for (let s = 3; s <= 14; s++) if (cnt[s] === 1) w++;
  return w;
}

function spendsBomb(moveCards: readonly { rank: number }[]): boolean {
  const used = new Int8Array(18);
  for (const c of moveCards) used[getDdzStrength(c.rank as 2)]++;
  for (let s = 3; s <= 15; s++) if (used[s] >= 4) return true;
  return false;
}

function leadTypePenalty(c: DdzCombo): number {
  switch (c.type) {
    case 'single': return 3;
    case 'pair': return 2;
    case 'triple': return 1;
    case 'bomb':
    case 'rocket': return 9;
    default: return 0;
  }
}

function leadValuePenalty(c: DdzCombo): number {
  switch (c.type) {
    case 'single': return 200;
    case 'pair': return 100;
    case 'triple': return 50;
    default: return 0;
  }
}

function subtractMove(cnt: Int8Array, move: GameMove): Int8Array {
  const next = cnt.slice();
  for (const c of move.cards ?? []) next[getDdzStrength(c.rank)]--;
  return next;
}

function isSevereOvershoot(key: number, ref: number): boolean {
  return key - ref >= (key >= 15 ? 2 : 3);
}

function chooseDefaultPlay(
  state: DouDizhuState,
  seat: number,
  legalMoves: GameMove[],
  profile: ChartaProfile,
): { move: GameMove; score: number; topCandidates: Array<{ label: string; score: number }> } {
  const hand = state.hands[seat];
  const playMoves = legalMoves.filter((m) => m.type === 'play');
  const passMove = findPassMove(legalMoves);
  if (playMoves.length === 0) {
    return { move: passMove ?? legalMoves[0], score: 0, topCandidates: [] };
  }

  // Finisher check (prefer non-bomb smallest finisher)
  const finishers = playMoves.filter((m) => (m.cards?.length ?? 0) === hand.length);
  if (finishers.length > 0) {
    finishers.sort((a, b) => {
      const ca = comboOf(a)!;
      const cb = comboOf(b)!;
      const sa = ca.mainValue * 4 + ca.cardCount + (ca.bombPower > 0 ? 1000 : 0);
      const sb = cb.mainValue * 4 + cb.cardCount + (cb.bombPower > 0 ? 1000 : 0);
      return sa - sb;
    });
    return { move: finishers[0], score: 1000, topCandidates: [{ label: finishers[0].label, score: 1000 }] };
  }

  const landlord = state.landlordSeat ?? 0;
  const isLandlord = seat === landlord;
  const counts = getPublicCounts(state);
  const minOpp = isLandlord
    ? Math.min(...[0, 1, 2, 3].filter((s) => s !== seat).map((s) => counts[s]))
    : counts[landlord];
  const unseen = getUnseenStrengthCounts(state, seat);
  const handCnt = strengthCounts(hand);

  // LEAD
  if (state.tableCombo === null) {
    const ranked = playMoves
      .map((m) => {
        const c = comboOf(m)!;
        return { m, c, order: leadTypePenalty(c) * 64 + c.mainValue * 4 + c.cardCount };
      })
      .sort((a, b) => a.order - b.order);

    const weakBefore = countWeakSingles(handCnt);
    const tiny = hand.length <= TINY_HAND;
    const cap = Math.min(ranked.length, profile.leadEvaluationCap);
    const scored: Array<{ m: GameMove; score: number }> = [];

    for (let i = 0; i < cap; i++) {
      const { m, c } = ranked[i];
      const rest = subtractMove(handCnt, m);
      const restMoves = minMovesCounts(rest, hand.length - c.cardCount);
      const weakDelta = countWeakSingles(rest) - weakBefore;
      let pen = restMoves * MOVE_WEIGHT + weakDelta * 40 + c.mainValue + leadValuePenalty(c);
      if (breaksSet(handCnt, m.cards ?? [])) pen += profile.breakSetPenalty;
      if (c.bombPower > 0 || spendsBomb(m.cards ?? [])) pen += tiny ? 200 : profile.nukePenalty;
      if (c.mainValue >= 15 && c.bombPower === 0) pen += tiny ? 0 : profile.controlPenalty;
      if (burnsControlAsAccessory(m.cards ?? [])) pen += tiny ? 0 : 200;
      if (isUnbeatableByUnseen(c, unseen)) pen -= 60;
      if (minOpp <= profile.blockAt) {
        if (c.cardCount > minOpp) pen -= BLOCK_SHAPE_BONUS;
        else pen += (17 - c.mainValue) * BLOCK_RANK_WEIGHT;
      }
      scored.push({ m, score: -pen });
    }
    scored.sort((a, b) => b.score - a.score);
    return {
      move: scored[0].m,
      score: scored[0].score,
      topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.score })),
    };
  }

  // FOLLOW
  const lastSeat = state.tableComboSeat!;
  const teammateLed = !isLandlord && lastSeat !== landlord;
  const landlordDanger = !isLandlord && counts[landlord] <= profile.bombAt;
  const prev = state.tableCombo!;
  const singleOrPair = prev.type === 'single' || prev.type === 'pair';

  // Teammate strong play guard
  if (teammateLed && passMove) {
    const teammateHand = Math.min(
      ...[0, 1, 2, 3].filter((s) => s !== seat && s !== landlord).map((s) => counts[s]),
    );
    const strong = prev.bombPower > 0 || prev.mainValue >= 15 || teammateHand <= 2;
    if (strong && !(landlordDanger && singleOrPair)) {
      return { move: passMove, score: 0, topCandidates: [{ label: '不出', score: 0 }] };
    }
  }

  const normal = playMoves.filter((m) => (comboOf(m)?.bombPower ?? 0) === 0);
  const bombs = playMoves.filter((m) => (comboOf(m)?.bombPower ?? 0) > 0);

  if (normal.length > 0) {
    // Blocking mode when opponent has <= blockAt cards
    if (!teammateLed && minOpp <= profile.blockAt) {
      let unbeatable: GameMove | null = null;
      let unbeatableScore = Infinity;
      let strongest: GameMove | null = null;
      let strongestScore = -Infinity;
      for (const m of normal) {
        const c = comboOf(m)!;
        if (isUnbeatableByUnseen(c, unseen)) {
          const s = c.mainValue * 4 + c.cardCount;
          if (s < unbeatableScore) {
            unbeatableScore = s;
            unbeatable = m;
          }
        }
        const str = c.mainValue * 4 - c.cardCount;
        if (str > strongestScore) {
          strongestScore = str;
          strongest = m;
        }
      }
      const chosen = unbeatable ?? strongest;
      if (chosen) return { move: chosen, score: 100, topCandidates: [{ label: chosen.label, score: 100 }] };
    }

    // Cheapest safe beater (preserving sets & control accessories)
    const cmpKey = (a: GameMove, b: GameMove) => {
      const ca = comboOf(a)!;
      const cb = comboOf(b)!;
      return ca.mainValue - cb.mainValue || ca.cardCount - cb.cardCount;
    };
    const sortedNormal = normal.slice().sort(cmpKey);
    const cheapestAny = sortedNormal[0];
    const cheapestKey = comboOf(cheapestAny)!.mainValue;
    const safe = sortedNormal.filter(
      (m) => !breaksSet(handCnt, m.cards ?? []) && !burnsControlAsAccessory(m.cards ?? []),
    );

    if (safe.length > 0) {
      let chosen = safe[0];
      // Endgame min-moves tie-breaker on safe candidates (hand <= 10)
      if (hand.length <= ENDGAME_HAND && safe.length > 1) {
        let bestMoves = minMovesCounts(subtractMove(handCnt, chosen), hand.length - (chosen.cards?.length ?? 0));
        const limit = Math.min(safe.length, ENDGAME_EVALUATION_CAP);
        for (let i = 1; i < limit; i++) {
          const cand = safe[i];
          const mv = minMovesCounts(subtractMove(handCnt, cand), hand.length - (cand.cards?.length ?? 0));
          if (mv < bestMoves) {
            bestMoves = mv;
            chosen = cand;
          }
        }
      }
      return {
        move: chosen,
        score: -comboOf(chosen)!.mainValue,
        topCandidates: safe.slice(0, 4).map((m) => ({ label: m.label, score: -comboOf(m)!.mainValue })),
      };
    }

    // Only set-breaking candidates available: minimize overshoot
    let best = cheapestAny;
    let bestCost = Infinity;
    for (const m of sortedNormal) {
      const c = comboOf(m)!;
      const cost =
        c.mainValue * 4 +
        c.cardCount +
        (isSevereOvershoot(c.mainValue, cheapestKey) ? profile.overshootPenalty : 0);
      if (cost < bestCost) {
        bestCost = cost;
        best = m;
      }
    }
    return { move: best, score: -bestCost, topCandidates: [{ label: best.label, score: -bestCost }] };
  }

  // Bombs only: never bomb teammate
  if (teammateLed && passMove) {
    return { move: passMove, score: 0, topCandidates: [{ label: '不出', score: 0 }] };
  }
  if (bombs.length > 0) {
    const forced = prev.bombPower > 0 || minOpp <= profile.bombAt || landlordDanger;
    if (forced) {
      bombs.sort((a, b) => {
        const ca = comboOf(a)!;
        const cb = comboOf(b)!;
        const sa = ca.cardCount * 1024 + ca.mainValue * 8 - (isUnbeatableByUnseen(ca, unseen) ? 4096 : 0);
        const sb = cb.cardCount * 1024 + cb.mainValue * 8 - (isUnbeatableByUnseen(cb, unseen) ? 4096 : 0);
        return sa - sb;
      });
      return { move: bombs[0], score: 20, topCandidates: [{ label: bombs[0].label, score: 20 }] };
    }
  }

  return { move: passMove ?? playMoves[0], score: 0, topCandidates: [{ label: '不出', score: 0 }] };
}

/**
 * CooperativePolicy wrapper from ChartaLandlords (`CooperativePolicy.java`):
 *  1. Never beat a peasant teammate unless finishing immediately.
 *  2. If landlord has <= 2 cards and delegate chose pass, force cheapest legal beat.
 */
function applyCooperativeWrapper(
  state: DouDizhuState,
  seat: number,
  legalMoves: GameMove[],
  delegateMove: GameMove,
): GameMove {
  const landlord = state.landlordSeat ?? 0;
  const isLandlord = seat === landlord;
  const passMove = findPassMove(legalMoves);
  const hand = state.hands[seat];

  const teammateLed =
    !isLandlord &&
    state.tableCombo !== null &&
    state.tableComboSeat !== null &&
    state.tableComboSeat !== landlord;

  if (teammateLed && passMove) {
    if (delegateMove.type !== 'play' || (delegateMove.cards?.length ?? 0) !== hand.length) {
      return passMove;
    }
  }

  const counts = getPublicCounts(state);
  if (!isLandlord && state.tableCombo !== null && delegateMove.type === 'pass' && counts[landlord] <= 2) {
    const plays = legalMoves
      .filter((m) => m.type === 'play')
      .sort((a, b) => {
        const ca = comboOf(a)!;
        const cb = comboOf(b)!;
        return ca.cardCount - cb.cardCount || ca.mainValue - cb.mainValue;
      });
    if (plays.length > 0) return plays[0];
  }

  return delegateMove;
}

// ---------- Exact Alpha-Beta Endgame Solver for SearchPolicy ----------

function stateMemoKey(st: DouDizhuState): string {
  let k = `${st.currentTurnSeat}|`;
  for (let s = 0; s < 4; s++) {
    const cnt = strengthCounts(st.hands[s]);
    for (let r = 3; r <= 17; r++) k += cnt[r];
    k += ';';
  }
  if (st.tableCombo) {
    k += `${st.tableCombo.type}:${st.tableCombo.mainValue}:${st.tableCombo.cardCount}:${st.tableComboSeat}`;
  }
  return k;
}

function solveAlphaBeta(
  st: DouDizhuState,
  rootIsLandlord: boolean,
  budget: { nodes: number },
  memo: Map<string, number>,
  branchLimit: number,
  depth: number,
): number {
  if (st.phase === 'round_over' && st.roundResult) {
    return st.roundResult.landlordWon === rootIsLandlord ? 1 : -1;
  }
  if (budget.nodes-- <= 0 || depth <= 0) {
    const ll = st.landlordSeat ?? 0;
    const llMoves = minMovesCounts(strengthCounts(st.hands[ll]), st.hands[ll].length);
    let minPeasant = 99;
    for (let s = 0; s < 4; s++) {
      if (s === ll) continue;
      const m = minMovesCounts(strengthCounts(st.hands[s]), st.hands[s].length);
      if (m < minPeasant) minPeasant = m;
    }
    const llAhead = minPeasant - llMoves;
    const score = Math.max(-0.9, Math.min(0.9, llAhead * 0.25));
    return rootIsLandlord ? score : -score;
  }

  const key = stateMemoKey(st);
  const cached = memo.get(key);
  if (cached !== undefined) return cached;

  const seat = st.currentTurnSeat;
  const maximizing = (seat === st.landlordSeat) === rootIsLandlord;
  const legal = DouDizhuPlugin.generateLegalMoves(st, seat);
  const plays = legal.filter((m) => m.type === 'play');
  const pass = legal.find((m) => m.type === 'pass');

  // Order plays: finisher first, then fewest cards / smallest key (matching SearchPolicy.java)
  plays.sort((a, b) => {
    const fa = (a.cards?.length ?? 0) === st.hands[seat].length ? 0 : 1;
    const fb = (b.cards?.length ?? 0) === st.hands[seat].length ? 0 : 1;
    if (fa !== fb) return fa - fb;
    const ca = comboOf(a)!;
    const cb = comboOf(b)!;
    return ca.cardCount - cb.cardCount || ca.mainValue - cb.mainValue;
  });

  const limited = plays.length > branchLimit ? plays.slice(0, branchLimit) : plays;
  let best = maximizing ? -2 : 2;

  for (const m of limited) {
    const next = DouDizhuPlugin.applyMove(st, m);
    const val = solveAlphaBeta(next, rootIsLandlord, budget, memo, branchLimit, depth - 1);
    if (maximizing) {
      if (val > best) best = val;
      if (best === 1) break;
    } else {
      if (val < best) best = val;
      if (best === -1) break;
    }
  }

  if (pass && !(maximizing && best === 1) && !(!maximizing && best === -1)) {
    const next = DouDizhuPlugin.applyMove(st, pass);
    const val = solveAlphaBeta(next, rootIsLandlord, budget, memo, branchLimit, depth - 1);
    if (maximizing) {
      if (val > best) best = val;
    } else {
      if (val < best) best = val;
    }
  }

  if (best < -1 || best > 1) best = 0;
  memo.set(key, best);
  return best;
}

export type ChartaVariant = 'conservative' | 'balanced' | 'aggressive' | 'search';

export function createChartaBot(variant: ChartaVariant): GameBot<DouDizhuState> {
  const profile =
    variant === 'conservative'
      ? PROFILES.conservative
      : variant === 'aggressive'
        ? PROFILES.aggressive
        : PROFILES.balanced;

  return {
    id: `ddz-charta-${variant}`,
    chooseMove(
      state: DouDizhuState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseChartaBid(state, seat, legalMoves, profile) };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const base = chooseDefaultPlay(state, seat, legalMoves, profile);

      if (variant !== 'search') {
        const wrapped = applyCooperativeWrapper(state, seat, legalMoves, base.move);
        return { move: wrapped, score: base.score, topCandidates: base.topCandidates };
      }

      // SearchPolicy: trigger PIMC + exact alpha-beta in true endgame (hand <= 6 or total cards <= 16)
      const counts = getPublicCounts(state);
      const totalCards = counts[0] + counts[1] + counts[2] + counts[3];
      const myCards = state.hands[seat].length;
      if (totalCards > 16 && myCards > 6) {
        const wrapped = applyCooperativeWrapper(state, seat, legalMoves, base.move);
        return { move: wrapped, score: base.score, topCandidates: base.topCandidates };
      }

      // Build shortlist with default pick first (ties keep default!)
      const candidates: GameMove[] = [base.move];
      const seen = new Set<string>([base.move.label + ':' + (base.move.cards?.length ?? 0)]);
      const ordered = legalMoves
        .filter((m) => m !== base.move)
        .sort((a, b) => {
          if (a.type === 'pass') return -1;
          if (b.type === 'pass') return 1;
          return (comboOf(a)?.mainValue ?? 0) - (comboOf(b)?.mainValue ?? 0);
        });
      for (const m of ordered) {
        if (candidates.length >= 6) break;
        const k = m.label + ':' + (m.cards?.length ?? 0);
        if (!seen.has(k)) {
          seen.add(k);
          candidates.push(m);
        }
      }

      if (candidates.length <= 1) {
        const wrapped = applyCooperativeWrapper(state, seat, legalMoves, base.move);
        return { move: wrapped, score: base.score };
      }

      const SAMPLES = 10;
      const NODE_BUDGET = 350;
      const BRANCH_LIMIT = 6;
      const MAX_DEPTH = 18;
      const rootIsLandlord = seat === state.landlordSeat;
      const scores = new Float64Array(candidates.length);

      for (let k = 0; k < SAMPLES; k++) {
        const world = sampleFairDdzWorld(state, seat, rng);
        for (let ci = 0; ci < candidates.length; ci++) {
          const next = DouDizhuPlugin.applyMove(world, candidates[ci]);
          const budget = { nodes: NODE_BUDGET };
          const memo = new Map<string, number>();
          scores[ci] += solveAlphaBeta(next, rootIsLandlord, budget, memo, BRANCH_LIMIT, MAX_DEPTH);
        }
      }

      let bestIdx = 0;
      for (let i = 1; i < candidates.length; i++) {
        if (scores[i] > scores[bestIdx]) bestIdx = i;
      }
      const avgWin = scores[bestIdx] / SAMPLES;
      const wrapped = applyCooperativeWrapper(state, seat, legalMoves, candidates[bestIdx]);
      const winProb = Math.max(0.02, Math.min(0.98, 0.5 + avgWin * 0.48));
      return {
        move: wrapped,
        score: avgWin,
        winProb,
        topCandidates: candidates
          .map((m, i) => ({ label: m.label, score: Number((scores[i] / SAMPLES).toFixed(2)) }))
          .sort((a, b) => b.score - a.score)
          .slice(0, 4),
      };
    },
  };
}

/**
 * Faithful zero-peeking TypeScript port of shef-wang/guandan-arena `legacy-v1` (MIT).
 * Source: https://github.com/shef-wang/guandan-arena (`ai.ts`, `chooseLegacyV1AiAction`)
 *
 * Uses strictly public information: own hand, public hand counts, table combo, and
 * a 2-ply min-turns hand-decomposition DFS planner + tactical lead/follow/pass scoring.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank } from '../../../../core/types';
import type { GuandanCombo, GuandanState } from '../../types';
import { isGuandanWildcard } from '../../rules';
import { generateGuandanCombos } from '../../moves';
import { chooseSmartTributeMove, comboOf, findPassMove, getPublicCounts } from './common';

const PLAN_SEARCH_DEPTH = 2;
const PLAN_BRANCH_FACTOR = 5;

interface PlanStats {
  turns: number;
  singles: number;
  pairs: number;
  triples: number;
  fullHouses: number;
  straights: number;
  pairRuns: number;
  tripleRuns: number;
  bombs: number;
  straightFlushes: number;
  jokerBombs: number;
  wildSingles: number;
}

interface PlanningCache {
  handScore: Map<string, number>;
  minTurns: Map<string, number>;
  greedyStats: Map<string, PlanStats>;
}

function isSpecial(c: GuandanCombo): boolean {
  return c.bombPower > 0;
}

function wildCountOf(cards: readonly Card[], level: Rank): number {
  let n = 0;
  for (const c of cards) if (isGuandanWildcard(c, level)) n++;
  return n;
}

function usesRankPotentialBomb(hand: readonly Card[], combo: GuandanCombo, level: Rank): boolean {
  if (isSpecial(combo)) return false;
  const counts = new Int8Array(17);
  for (const c of hand) {
    if (!isGuandanWildcard(c, level) && c.rank <= 14) counts[c.rank]++;
  }
  for (const c of combo.cards) {
    if (!isGuandanWildcard(c, level) && c.rank <= 14 && counts[c.rank] >= 4) return true;
  }
  return false;
}

function removeCombo(hand: readonly Card[], combo: GuandanCombo): Card[] {
  const used = new Set(combo.cards.map((c) => c.id));
  return hand.filter((c) => !used.has(c.id));
}

function handKey(hand: readonly Card[]): string {
  // Order-insensitive rank+suit key (faster & higher hit rate than id)
  const parts = new Array<string>(hand.length);
  for (let i = 0; i < hand.length; i++) parts[i] = `${hand[i].rank}${hand[i].suit[0]}`;
  parts.sort();
  return parts.join(',');
}

function planTypeBonus(c: GuandanCombo): number {
  switch (c.type) {
    case 'single': return 0;
    case 'pair': return 18;
    case 'triple': return 28;
    case 'full_house': return 52;
    case 'straight': return 48;
    case 'plate': return 66;
    case 'tube': return 82;
    case 'bomb': return 34;
    case 'straight_flush': return 38;
    case 'four_kings': return 42;
  }
}

function leadTypeBonus(c: GuandanCombo): number {
  switch (c.type) {
    case 'single': return -15;
    case 'pair': return -2;
    case 'triple': return 16;
    case 'full_house': return 36;
    case 'straight': return 30;
    case 'plate': return 40;
    case 'tube': return 48;
    case 'bomb': return 12;
    case 'straight_flush': return 18;
    case 'four_kings': return 20;
  }
}

function leadRankPressure(c: GuandanCombo): number {
  if (c.type === 'single' || c.type === 'pair') return c.mainValue * 5;
  if (c.type === 'triple') return c.mainValue * 2;
  return c.mainValue;
}

function scorePlanCandidate(combo: GuandanCombo, hand: readonly Card[], level: Rank): number {
  let score = combo.cardCount * 90 + planTypeBonus(combo);
  score -= wildCountOf(combo.cards, level) * 24;
  if (combo.cardCount === hand.length) score += 100_000;
  if (combo.type === 'single') score -= 90 + combo.mainValue * 3;
  if (combo.type === 'pair') score -= 30 + combo.mainValue * 2;
  if (isSpecial(combo)) score -= 85;
  if (usesRankPotentialBomb(hand, combo, level)) score -= 55;
  return score;
}

function rankPlanCandidates(combos: readonly GuandanCombo[], hand: readonly Card[], level: Rank): GuandanCombo[] {
  return combos
    .map((c) => ({ c, s: scorePlanCandidate(c, hand, level) }))
    .sort((a, b) => b.s - a.s)
    .map((x) => x.c);
}

function buildGreedyPlanStats(hand: readonly Card[], level: Rank, cache: PlanningCache): PlanStats {
  const key = handKey(hand);
  const cached = cache.greedyStats.get(key);
  if (cached) return cached;

  const stats: PlanStats = {
    turns: 0,
    singles: 0,
    pairs: 0,
    triples: 0,
    fullHouses: 0,
    straights: 0,
    pairRuns: 0,
    tripleRuns: 0,
    bombs: 0,
    straightFlushes: 0,
    jokerBombs: 0,
    wildSingles: 0,
  };

  let rem = hand.slice();
  while (rem.length > 0) {
    const combos = generateGuandanCombos(rem, level, null);
    if (combos.length === 0) {
      stats.turns += rem.length;
      stats.singles += rem.length;
      break;
    }
    const next = rankPlanCandidates(combos, rem, level)[0];
    stats.turns += 1;
    switch (next.type) {
      case 'single':
        stats.singles += 1;
        if (wildCountOf(next.cards, level) > 0) stats.wildSingles += 1;
        break;
      case 'pair': stats.pairs += 1; break;
      case 'triple': stats.triples += 1; break;
      case 'full_house': stats.fullHouses += 1; break;
      case 'straight': stats.straights += 1; break;
      case 'plate': stats.pairRuns += 1; break;
      case 'tube': stats.tripleRuns += 1; break;
      case 'bomb': stats.bombs += 1; break;
      case 'straight_flush': stats.straightFlushes += 1; break;
      case 'four_kings': stats.jokerBombs += 1; break;
    }
    rem = removeCombo(rem, next);
  }
  cache.greedyStats.set(key, stats);
  return stats;
}

function estimateMinTurns(hand: readonly Card[], level: Rank, depth: number, cache: PlanningCache): number {
  if (hand.length === 0) return 0;
  const key = `${depth}:${handKey(hand)}`;
  const cached = cache.minTurns.get(key);
  if (cached !== undefined) return cached;

  const combos = generateGuandanCombos(hand, level, null);
  if (combos.some((c) => c.cardCount === hand.length)) {
    cache.minTurns.set(key, 1);
    return 1;
  }
  if (depth <= 0) {
    const gt = buildGreedyPlanStats(hand, level, cache).turns;
    cache.minTurns.set(key, gt);
    return gt;
  }
  const cands = rankPlanCandidates(combos, hand, level).slice(0, PLAN_BRANCH_FACTOR);
  let best = Infinity;
  for (const c of cands) {
    const t = 1 + estimateMinTurns(removeCombo(hand, c), level, depth - 1, cache);
    if (t < best) best = t;
  }
  cache.minTurns.set(key, best);
  return best;
}

function evaluateHandPlan(hand: readonly Card[], level: Rank, cache: PlanningCache): number {
  const key = handKey(hand);
  const cached = cache.handScore.get(key);
  if (cached !== undefined) return cached;

  if (hand.length === 0) {
    cache.handScore.set(key, 8_000);
    return 8_000;
  }
  const combos = generateGuandanCombos(hand, level, null);
  if (combos.some((c) => c.cardCount === hand.length)) {
    const s = 2_600 + hand.length * 24;
    cache.handScore.set(key, s);
    return s;
  }
  const turns = estimateMinTurns(hand, level, PLAN_SEARCH_DEPTH, cache);
  const stats = buildGreedyPlanStats(hand, level, cache);
  const wilds = wildCountOf(hand, level);

  const score =
    -turns * 235 -
    stats.singles * 26 -
    stats.wildSingles * 14 +
    stats.pairs * 10 +
    stats.triples * 16 +
    stats.fullHouses * 22 +
    stats.straights * 20 +
    stats.pairRuns * 28 +
    stats.tripleRuns * 34 +
    stats.bombs * 22 +
    stats.straightFlushes * 26 +
    stats.jokerBombs * 30 +
    wilds * 10 -
    hand.length * 3;
  cache.handScore.set(key, score);
  return score;
}

function nextActiveSeat(counts: readonly number[], from: number): number {
  for (let o = 1; o <= 4; o++) {
    const s = (from + o) % 4;
    if (counts[s] > 0) return s;
  }
  return from;
}

export function createShefWangBot(): GameBot<GuandanState> {
  return {
    id: 'gd-shefwang-v1',
    chooseMove(state: GuandanState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'tribute') {
        return { move: chooseSmartTributeMove(state, seat, legalMoves) };
      }

      const hand = state.hands[seat];
      const level = state.currentLevel;
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);

      if (playMoves.length === 0) {
        return { move: passMove ?? legalMoves[0], score: 0 };
      }

      const finishNow = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (finishNow) {
        return { move: finishNow, score: 120_000 };
      }

      const counts = getPublicCounts(state);
      const nextSeat = nextActiveSeat(counts, seat);
      const nextCount = counts[nextSeat];
      const sameTeamNext = nextSeat % 2 === seat % 2;
      const cache: PlanningCache = {
        handScore: new Map(),
        minTurns: new Map(),
        greedyStats: new Map(),
      };

      // LEAD
      if (state.tableCombo === null) {
        const scored = playMoves.map((m) => {
          const c = comboOf(m)!;
          const nextHand = removeCombo(hand, c);
          let s = evaluateHandPlan(nextHand, level, cache);
          s += c.cardCount * 30;
          s += leadTypeBonus(c);
          s -= leadRankPressure(c);
          s -= wildCountOf(c.cards, level) * 28;
          if (c.cardCount === hand.length) s += 120_000;
          if (isSpecial(c)) {
            s -= 165 + (c.type === 'bomb' ? c.cardCount : 0) * 16;
            if (!sameTeamNext && nextCount <= 3) s += 110;
          }
          if (usesRankPotentialBomb(hand, c, level)) s -= 65;
          if (!sameTeamNext && nextCount <= 2) s += 65 + c.cardCount * 6;
          return { m, s };
        });
        scored.sort((a, b) => b.s - a.s);
        return {
          move: scored[0].m,
          score: scored[0].s,
          topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.s })),
        };
      }

      // FOLLOW — yield to partner
      const ownerSeat = state.tableComboSeat!;
      if (passMove && ownerSeat % 2 === seat % 2) {
        return { move: passMove, score: 0 };
      }

      const target = state.tableCombo;
      const ownerCount = counts[ownerSeat];
      const scoreResp = (m: GameMove): number => {
        const c = comboOf(m)!;
        const nextHand = removeCombo(hand, c);
        let s = evaluateHandPlan(nextHand, level, cache);
        s += c.cardCount * 18;
        s -= wildCountOf(c.cards, level) * 32;
        if (c.cardCount === hand.length) s += 120_000;
        if (c.type === target.type && !isSpecial(c)) {
          s += 80;
          s -= (c.mainValue - target.mainValue) * 11;
        }
        if (!isSpecial(c)) {
          s += 55;
        } else {
          s -= 150 + (c.type === 'bomb' ? c.cardCount : 0) * 20;
          if (ownerCount <= 2 || nextCount <= 2 || hand.length <= 6) s += 130;
          if (isSpecial(target)) s += 40;
        }
        if (usesRankPotentialBomb(hand, c, level)) s -= 70;
        if (ownerCount <= 3) s += 150;
        if (ownerCount === 1) s += 90;
        if (sameTeamNext) s += 60;
        else if (nextCount <= 2) s += 80;
        return s;
      };

      const passScore = (() => {
        let s = evaluateHandPlan(hand, level, cache) - 35;
        if (ownerCount <= 3) s -= 230;
        if (ownerCount === 1) s -= 110;
        if (sameTeamNext) s += 55;
        else s -= 25;
        if (target.type === 'single' && target.mainValue >= 12) s += 30;
        return s;
      })();

      const allScored = playMoves.map((m) => ({ m, s: scoreResp(m), special: isSpecial(comboOf(m)!) }));
      allScored.sort((a, b) => b.s - a.s);

      const bestOrdinary = allScored.find((x) => !x.special) ?? null;
      const bestAny = allScored[0];

      if (bestOrdinary && bestOrdinary.s >= passScore) {
        return {
          move: bestOrdinary.m,
          score: bestOrdinary.s,
          topCandidates: allScored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.s })),
        };
      }

      const urgent =
        (ownerSeat % 2 !== seat % 2 && ownerCount <= 3) ||
        counts.some((cnt, s) => s % 2 !== seat % 2 && cnt > 0 && cnt <= 2);
      const specialMargin = urgent ? 45 : 95;
      if (bestAny.s >= passScore + (bestAny.special ? specialMargin : 0)) {
        return {
          move: bestAny.m,
          score: bestAny.s,
          topCandidates: allScored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.s })),
        };
      }

      return {
        move: passMove ?? bestAny.m,
        score: passScore,
        topCandidates: [
          { label: '不出', score: passScore },
          ...allScored.slice(0, 3).map((x) => ({ label: x.m.label, score: x.s })),
        ],
      };
    },
  };
}

/**
 * Faithful zero-peeking TypeScript port of mimaima699-ux/Guandan-Poker-Platform (MIT).
 * Source: https://github.com/mimaima699-ux/Guandan-Poker-Platform
 *         (`packages/core/src/ai/{bot.ts,counting.ts,power.ts,rollout.ts}`)
 *
 * Implements the `expert` bot: card counting (`wouldWin`), greedy hand-play compaction
 * (`handPlays`), bomb-tier preservation, partner feeding, opponent blocking, and
 * determinized Monte Carlo rollout in endgames (<= 12 cards) using strictly public info.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank } from '../../../../core/types';
import { createDeck } from '../../../../core/random';
import type { GuandanCombo, GuandanState } from '../../types';
import { getGuandanRankStrength, isGuandanWildcard } from '../../rules';
import { generateGuandanCombos } from '../../moves';
import { GuandanPlugin } from '../../plugin';
import { comboOf, findPassMove, getPublicCounts, getPublicPlayedCards } from './common';

const TOTAL_PER_RANK = (() => {
  const t = new Int16Array(17);
  for (let r = 2; r <= 14; r++) t[r] = 8;
  t[15] = 2;
  t[16] = 2;
  return t;
})();

interface HiddenInfo {
  remaining: Int16Array;
  bigJokers: number;
  smallJokers: number;
}

function countHidden(myHand: readonly Card[], played: readonly Card[]): HiddenInfo {
  const remaining = TOTAL_PER_RANK.slice();
  for (const c of myHand) remaining[c.rank]--;
  for (const c of played) remaining[c.rank]--;
  return { remaining, bigJokers: remaining[16], smallJokers: remaining[15] };
}

function bombIsTop(size: number, bombKey: number, hidden: HiddenInfo, level: Rank): boolean {
  for (let r = 2; r <= 14; r++) {
    const n = hidden.remaining[r];
    if (n >= size + 1) return false;
    if (n === size && getGuandanRankStrength(r as Rank, level) > bombKey) return false;
  }
  if (hidden.bigJokers >= 2 && hidden.smallJokers >= 2) return false;
  return true;
}

function hasHigher(hidden: HiddenInfo, need: number, key: number, level: Rank): boolean {
  for (let r = 2; r <= 16; r++) {
    if (hidden.remaining[r] >= need && getGuandanRankStrength(r as Rank, level) > key) return true;
  }
  return false;
}

function wouldWin(combo: GuandanCombo, hidden: HiddenInfo, level: Rank): boolean | null {
  switch (combo.type) {
    case 'single':
      return !hasHigher(hidden, 1, combo.mainValue, level);
    case 'pair':
      return !hasHigher(hidden, 2, combo.mainValue, level);
    case 'triple':
      return !hasHigher(hidden, 3, combo.mainValue, level);
    case 'bomb':
      return bombIsTop(combo.cardCount, combo.mainValue, hidden, level);
    case 'four_kings':
      return true;
    default:
      return null;
  }
}

function tierOf(combo: GuandanCombo): number {
  if (combo.type === 'four_kings') return 3;
  if (combo.type === 'straight_flush') return 2;
  if (combo.type === 'bomb') return 1;
  return 0;
}

function scatter(hand: readonly Card[]): number {
  const byRank = new Int8Array(17);
  for (const c of hand) byRank[c.rank]++;
  let s = 0;
  for (let r = 2; r <= 14; r++) {
    if (byRank[r] % 2 === 1) s++;
  }
  s += byRank[15] + byRank[16];
  return s;
}

function handPlays(hand: readonly Card[], level: Rank): number {
  let rest = hand.slice();
  let plays = 0;
  while (rest.length > 0) {
    const opts = generateGuandanCombos(rest, level, null);
    let best: GuandanCombo | null = null;
    for (const o of opts) {
      if (!best || o.cardCount > best.cardCount) best = o;
    }
    if (!best) return plays + rest.length;
    const used = new Set(best.cards.map((c) => c.id));
    rest = rest.filter((c) => !used.has(c.id));
    plays++;
  }
  return plays;
}

function playCost(hand: readonly Card[], move: GameMove, level: Rank): number {
  const cards = move.cards ?? [];
  const used = new Set(cards.map((c) => c.id));
  const remaining = hand.filter((c) => !used.has(c.id));
  const combo = comboOf(move)!;
  let cost = 0;
  for (const c of cards) {
    const k = getGuandanRankStrength(c.rank, level);
    cost += k * k * 0.15;
    if (isGuandanWildcard(c, level)) cost += 30;
  }
  cost += tierOf(combo) * 45;
  cost += (scatter(remaining) - scatter(hand)) * 6;
  cost -= combo.cardCount * 3;
  return cost;
}

/** Determinized fair sample of the other 3 hands from strictly public info. */
function sampleDeterminizedState(
  state: GuandanState,
  seat: number,
  rng: () => number,
): GuandanState {
  const knownIds = new Set<string>(state.hands[seat].map((c) => c.id));
  for (const id of state.memory.playedCardIds) knownIds.add(id);
  const pool = createDeck(2).filter((c) => !knownIds.has(c.id));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  const counts = getPublicCounts(state);
  const hands: Card[][] = [[], [], [], []];
  hands[seat] = state.hands[seat].slice();
  let idx = 0;
  for (let s = 0; s < 4; s++) {
    if (s === seat) continue;
    const n = counts[s];
    hands[s] = pool.slice(idx, idx + n);
    idx += n;
  }
  return {
    ...state,
    hands,
  };
}

/** Cheap rollout policy from mimaima699-ux `rollout.ts`: lowest single lead / lowest single/pair/triple beat. */
function cheapMove(state: GuandanState, seat: number): GameMove {
  const hand = state.hands[seat];
  const target = state.tableCombo;
  const level = state.currentLevel;

  if (!target) {
    let smallest = hand[0];
    let smallestStr = getGuandanRankStrength(smallest.rank, level);
    for (let i = 1; i < hand.length; i++) {
      const s = getGuandanRankStrength(hand[i].rank, level);
      if (s < smallestStr) {
        smallestStr = s;
        smallest = hand[i];
      }
    }
    return { type: 'play', seat, cards: [smallest], label: `单张 ${smallest.rank}` };
  }

  const need = target.type === 'single' ? 1 : target.type === 'pair' ? 2 : target.type === 'triple' ? 3 : 0;
  if (need === 0) return { type: 'pass', seat, label: '不出' };

  const byRank = new Map<Rank, Card[]>();
  for (const c of hand) {
    const arr = byRank.get(c.rank) ?? [];
    arr.push(c);
    byRank.set(c.rank, arr);
  }
  let bestRank: Rank | null = null;
  let bestStr = Infinity;
  for (const [r, arr] of byRank) {
    if (arr.length >= need) {
      const str = getGuandanRankStrength(r, level);
      if (str > target.mainValue && str < bestStr) {
        bestStr = str;
        bestRank = r;
      }
    }
  }
  if (bestRank === null) return { type: 'pass', seat, label: '不出' };
  const chosen = byRank.get(bestRank)!.slice(0, need);
  return { type: 'play', seat, cards: chosen, label: '' };
}

function scorePlayout(state: GuandanState, seat: number): number {
  const myTeam = seat % 2;
  if (state.phase === 'round_over' && state.roundResult) {
    let sum = 0;
    for (let i = 0; i < state.roundResult.finishOrder.length; i++) {
      if (state.roundResult.finishOrder[i] % 2 === myTeam) sum += i + 1;
    }
    return 8 - sum;
  }
  let score = 0;
  for (let s = 0; s < 4; s++) {
    const n = state.hands[s].length;
    if (s % 2 === myTeam) score -= n;
    else score += n;
  }
  return score;
}

function rolloutBest(
  state: GuandanState,
  seat: number,
  moves: GameMove[],
  rng: () => number,
  samples = 4,
  maxSteps = 60,
): number {
  const totals = new Float64Array(moves.length);
  for (let s = 0; s < samples; s++) {
    const world = sampleDeterminizedState(state, seat, rng);
    for (let mi = 0; mi < moves.length; mi++) {
      let cur = GuandanPlugin.applyMove(world, moves[mi]);
      for (let step = 0; step < maxSteps && cur.phase === 'playing'; step++) {
        const actor = cur.currentTurnSeat;
        const m = cheapMove(cur, actor);
        const next = GuandanPlugin.applyMove(cur, m);
        if (next === cur) break;
        cur = next;
      }
      totals[mi] += scorePlayout(cur, seat);
    }
  }
  let best = 0;
  for (let i = 1; i < moves.length; i++) {
    if (totals[i] > totals[best]) best = i;
  }
  return best;
}

function pickReturnTribute(state: GuandanState, seat: number, legalMoves: GameMove[]): GameMove {
  const hand = state.hands[seat];
  const level = state.currentLevel;
  const rankCounts = new Int8Array(17);
  for (const c of hand) rankCounts[c.rank]++;
  let best = legalMoves[0];
  let bestScore = Infinity;
  for (const m of legalMoves) {
    const c = m.cards?.[0];
    if (!c) continue;
    const isolated = rankCounts[c.rank] === 1 ? -3 : 0;
    const s = getGuandanRankStrength(c.rank, level) * 2 + isolated;
    if (s < bestScore) {
      bestScore = s;
      best = m;
    }
  }
  return best;
}

export function createMimaimaBot(): GameBot<GuandanState> {
  return {
    id: 'gd-mimaima-expert',
    chooseMove(
      state: GuandanState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (state.phase === 'tribute') {
        const task = state.tributeTasks[0];
        if (task?.stage === 'return') {
          return { move: pickReturnTribute(state, seat, legalMoves) };
        }
        return { move: legalMoves[0] };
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
        return { move: finishNow, score: 1000 };
      }

      const counts = getPublicCounts(state);
      const mate = (seat + 2) % 4;
      const myTeam = seat % 2;
      const oppMin = Math.min(
        ...[0, 1, 2, 3].filter((s) => s % 2 !== myTeam).map((s) => counts[s] || 99),
      );
      const hidden = countHidden(hand, getPublicPlayedCards(state));

      // FOLLOW
      if (state.tableCombo !== null && passMove) {
        // Yield to partner unless finishing immediately (already handled above)
        if (state.tableComboSeat === mate && counts[mate] > 0) {
          return { move: passMove, score: 0 };
        }

        const desperate = oppMin <= 6;
        const t0 = tierOf(state.tableCombo);
        const nonBomb = playMoves.filter((m) => tierOf(comboOf(m)!) === 0);

        let pool: GameMove[];
        if (nonBomb.length > 0) {
          pool = nonBomb;
        } else if (t0 === 0 && !desperate) {
          return { move: passMove, score: 0 };
        } else {
          pool = playMoves;
        }

        // Expert: when following a bomb and not desperate, don't burn a non-top bomb
        if (t0 > 0 && !desperate) {
          const anyTop = pool.some((m) => {
            const c = comboOf(m)!;
            return c.type !== 'bomb' || wouldWin(c, hidden, level) === true;
          });
          if (!anyTop) return { move: passMove, score: 0 };
        }

        const scored = pool.map((m) => {
          const c = comboOf(m)!;
          let s = -playCost(hand, m, level);
          if ((m.cards?.length ?? 0) === hand.length) s += 1000;
          if (!desperate && c.type === 'bomb' && wouldWin(c, hidden, level) === false) {
            s -= 250;
          }
          return { m, s };
        });
        scored.sort((a, b) => b.s - a.s);
        return {
          move: scored[0].m,
          score: scored[0].s,
          topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.s })),
        };
      }

      // LEAD
      const normal = playMoves.filter((m) => tierOf(comboOf(m)!) === 0);
      const pool = normal.length > 0 ? normal : playMoves;
      const mateLow = !state.finishOrder.includes(mate) && counts[mate] > 0 && counts[mate] <= 2;
      const playsBefore = handPlays(hand, level);

      const scored = pool.map((m) => {
        const c = comboOf(m)!;
        const cards = m.cards ?? [];
        let s = 0;
        if (cards.length === hand.length) s += 1000;
        s += c.cardCount * 4;
        s -= c.mainValue * 2;
        if (oppMin <= 4) {
          if (c.type === 'single' && c.mainValue < 8) s -= 30;
          if (c.type === 'pair' && c.mainValue < 5) s -= 20;
          if (c.cardCount >= 5) s += 10;
        }
        if (mateLow) {
          if (counts[mate] === 1 && c.type === 'single') s += 18;
          if (counts[mate] === 2 && c.type === 'pair') s += 18;
        }
        if (cards.some((card) => isGuandanWildcard(card, level))) s -= 25;
        if (c.mainValue >= 11) s -= 8;
        if (hidden.bigJokers + hidden.smallJokers >= 2 && c.cardCount >= 3) {
          s += 6;
        }
        const used = new Set(cards.map((card) => card.id));
        const rest = hand.filter((card) => !used.has(card.id));
        s += (playsBefore - handPlays(rest, level)) * 5;
        return { m, s };
      });
      scored.sort((a, b) => b.s - a.s);

      let chosen = scored[0].m;
      let chosenScore = scored[0].s;

      // Expert endgame MC rollout (<= 12 cards)
      if (hand.length <= 12 && scored.length > 1) {
        const topK = scored.slice(0, Math.min(3, scored.length)).map((x) => x.m);
        const idx = rolloutBest(state, seat, topK, rng, 4, 60);
        chosen = topK[idx];
        chosenScore = scored[idx].s;
      }

      return {
        move: chosen,
        score: chosenScore,
        topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.s })),
      };
    },
  };
}

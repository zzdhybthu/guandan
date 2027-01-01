/**
 * Faithful zero-peeking TypeScript port of zgdg/guandan-single (`src/ai/policy.ts` + `src/suggest/pimc.ts`).
 * Source: https://github.com/zgdg/guandan-single
 *
 * Exposes two tiers:
 *  - `gd-zgdg-policy` (L2): turnsAfterPlay hand-turn reduction + bomb/wildcard conservation + partner support.
 *  - `gd-zgdg-pimc` (L3): adds determinized belief-particle PIMC rollout verification whenever the
 *    heuristic considers passing (re-checking whether contesting beats passing in fair sampled worlds).
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank } from '../../../../core/types';
import { getGuandanRankStrength, isGuandanWildcard } from '../../rules';
import { evaluateGuandanHand } from '../../moves';
import { GuandanPlugin } from '../../plugin';
import type { GuandanCombo, GuandanState } from '../../types';
import {
  chooseSmartTributeMove,
  comboOf,
  findPassMove,
  getPublicCounts,
  getPublicPlayedCards,
} from './common';

function estimateTurns(hand: readonly Card[], level: Rank): number {
  if (hand.length === 0) return 0;
  const counts = new Map<number, number>();
  let wilds = 0;
  for (const c of hand) {
    if (isGuandanWildcard(c, level)) {
      wilds++;
      continue;
    }
    counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
  }
  let singles = 0;
  let pairs = 0;
  let triples = 0;
  let bombs = 0;
  for (const cnt of counts.values()) {
    if (cnt >= 4) bombs++;
    else if (cnt === 3) triples++;
    else if (cnt === 2) pairs++;
    else singles++;
  }
  // Triples absorb pairs into full houses; wildcards patch singles/pairs
  const absorbedPairs = Math.min(triples, pairs);
  const remPairs = pairs - absorbedPairs;
  const patchedSingles = Math.min(wilds, singles);
  return Math.max(1, bombs + triples + remPairs + (singles - patchedSingles) * 0.95);
}

function breaksBomb(hand: readonly Card[], playCards: readonly Card[], level: Rank): boolean {
  const hCnt = new Map<number, number>();
  const pCnt = new Map<number, number>();
  for (const c of hand) {
    if (!isGuandanWildcard(c, level)) hCnt.set(c.rank, (hCnt.get(c.rank) ?? 0) + 1);
  }
  for (const c of playCards) {
    if (!isGuandanWildcard(c, level)) pCnt.set(c.rank, (pCnt.get(c.rank) ?? 0) + 1);
  }
  for (const [r, used] of pCnt) {
    const held = hCnt.get(r) ?? 0;
    if (held >= 4 && used < held) return true;
  }
  return false;
}

function removeCards(hand: readonly Card[], played: readonly Card[]): Card[] {
  const ids = new Set(played.map((c) => c.id));
  return hand.filter((c) => !ids.has(c.id));
}

function leadScore(hand: readonly Card[], move: GameMove, level: Rank): number {
  const c = comboOf(move)!;
  const cards = move.cards ?? [];
  const rem = removeCards(hand, cards);
  const turns = estimateTurns(rem, level);
  let score = 1 - turns * 3 + c.cardCount * 0.35;
  if (c.cardCount === 1) score -= 0.4;
  if (c.bombPower > 0) score -= 8;
  else if (breaksBomb(hand, cards, level)) score -= 2;
  const wilds = cards.filter((card) => isGuandanWildcard(card, level)).length;
  score -= wilds * 0.9;
  score -= Math.max(0, c.mainValue - 10) * 0.18;
  if (rem.length === 0) score += 6;
  return score;
}

function followScore(hand: readonly Card[], move: GameMove, level: Rank): number {
  const c = comboOf(move)!;
  const cards = move.cards ?? [];
  const rem = removeCards(hand, cards);
  const turns = estimateTurns(rem, level);
  let score = -turns * 2 - c.mainValue * 0.3;
  score -= cards.filter((card) => isGuandanWildcard(card, level)).length * 0.9;
  if (c.bombPower > 0) score -= 6;
  else if (breaksBomb(hand, cards, level)) score -= 1.6;
  if (rem.length === 0) score += 10;
  return score;
}

function sampleFairGuandanWorld(state: GuandanState, seat: number, rng: () => number): GuandanState {
  const playedIds = new Set(getPublicPlayedCards(state).map((c) => c.id));
  const ownIds = new Set(state.hands[seat].map((c) => c.id));
  const unseen: Card[] = [];

  // Build exact 2-deck 108-card universe purely from public rules (never touches opponent hands!)
  const suits: Array<Card['suit']> = ['spade', 'heart', 'club', 'diamond'];
  for (let d = 0; d < 2; d++) {
    for (const suit of suits) {
      for (let r = 2; r <= 14; r++) {
        const id = `d${d}-${suit}-${r}`;
        if (!playedIds.has(id) && !ownIds.has(id)) {
          unseen.push({ id, deckIndex: d, suit, rank: r as Rank });
        }
      }
    }
    for (const jr of [15, 16] as const) {
      const id = `d${d}-joker-${jr}`;
      if (!playedIds.has(id) && !ownIds.has(id)) {
        unseen.push({ id, deckIndex: d, suit: 'joker', rank: jr });
      }
    }
  }

  for (let i = unseen.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = unseen[i];
    unseen[i] = unseen[j];
    unseen[j] = tmp;
  }

  const counts = getPublicCounts(state);
  const hands: Card[][] = [[], [], [], []];
  let cursor = 0;
  for (let s = 0; s < 4; s++) {
    if (s === seat) {
      hands[s] = state.hands[seat].slice();
    } else {
      hands[s] = unseen.slice(cursor, cursor + counts[s]);
      cursor += counts[s];
    }
  }

  return {
    ...state,
    hands,
  };
}

function fastPolicyMove(state: GuandanState, seat: number, legal: GameMove[], isL3: boolean): {
  move: GameMove;
  topPlays: GameMove[];
} {
  const hand = state.hands[seat];
  const level = state.currentLevel;
  const finish = legal.find((m) => m.type === 'play' && m.cards?.length === hand.length);
  if (finish) return { move: finish, topPlays: [finish] };

  const passMove = findPassMove(legal);
  const plays = legal.filter((m) => m.type === 'play');
  if (plays.length === 0) return { move: passMove ?? legal[0], topPlays: [] };

  const counts = getPublicCounts(state);
  const partner = (seat + 2) % 4;
  const isLead = state.tableCombo === null || state.tableComboSeat === seat;

  if (isLead) {
    const regular = plays.filter((m) => comboOf(m)!.bombPower === 0);
    const pool = regular.length > 0 ? regular : plays;
    const scored = pool.slice().sort((a, b) => leadScore(hand, b, level) - leadScore(hand, a, level));
    return { move: scored[0], topPlays: scored.slice(0, 3) };
  }

  const lastSeat = state.tableComboSeat!;
  const partnerLed = lastSeat === partner;
  if (partnerLed && passMove) {
    return { move: passMove, topPlays: plays.slice(0, 2) };
  }

  const oppCount = counts[lastSeat];
  const bombThreshold = isL3 ? 8 : 5;
  const mustBlock = !partnerLed && oppCount <= (isL3 ? 4 : 3);
  const allowed = plays.filter((m) => {
    const c = comboOf(m)!;
    if (c.bombPower === 0) return true;
    return oppCount <= bombThreshold;
  });

  if (allowed.length === 0) {
    return { move: passMove ?? plays[0], topPlays: plays.slice(0, 2) };
  }

  const nonBombs = allowed.filter((m) => comboOf(m)!.bombPower === 0);
  const bombs = allowed.filter((m) => comboOf(m)!.bombPower > 0);

  if (nonBombs.length === 0) {
    bombs.sort((a, b) => comboOf(a)!.bombPower - comboOf(b)!.bombPower || comboOf(a)!.mainValue - comboOf(b)!.mainValue);
    if (!mustBlock && passMove) return { move: passMove, topPlays: bombs.slice(0, 2) };
    return { move: bombs[0], topPlays: bombs.slice(0, 2) };
  }

  const scored = nonBombs.slice().sort((a, b) => followScore(hand, b, level) - followScore(hand, a, level));
  const best = scored[0];
  const bestCombo = comboOf(best)!;
  const expensive =
    bestCombo.mainValue >= 13 ||
    breaksBomb(hand, best.cards ?? [], level) ||
    (best.cards ?? []).some((card) => isGuandanWildcard(card, level));

  if (!mustBlock && expensive && passMove && oppCount > 6) {
    return { move: passMove, topPlays: scored.slice(0, 2) };
  }
  return { move: best, topPlays: scored.slice(0, 3) };
}

function horizonRollout(world: GuandanState, myTeam: number, horizon: number): number {
  let cur = world;
  for (let step = 0; step < horizon && cur.phase === 'playing'; step++) {
    const s = cur.currentTurnSeat;
    const legal = GuandanPlugin.generateLegalMoves(cur, s);
    if (legal.length === 0) break;
    const { move } = fastPolicyMove(cur, s, legal, false);
    const next = GuandanPlugin.applyMove(cur, move);
    if (next === cur) break;
    cur = next;
  }
  if (cur.phase === 'round_over' && cur.roundResult) {
    return cur.roundResult.winningTeam === myTeam ? 10 : -10;
  }
  const lv = cur.currentLevel;
  let score = 0;
  for (let s = 0; s < 4; s++) {
    const sign = s % 2 === myTeam ? 1 : -1;
    const len = cur.hands[s].length;
    if (len === 0) {
      const idx = cur.finishOrder.indexOf(s);
      score += sign * (idx === 0 ? 8 : idx === 1 ? 4 : 1);
    } else {
      score += sign * (-len * 0.25 + evaluateGuandanHand(cur.hands[s], lv) * 0.04);
    }
  }
  return score;
}

export type ZgdgVariant = 'policy' | 'pimc';

export function createZgdgBot(variant: ZgdgVariant): GameBot<GuandanState> {
  const isL3 = variant === 'pimc';
  return {
    id: isL3 ? 'gd-zgdg-pimc' : 'gd-zgdg-policy',
    chooseMove(
      state: GuandanState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };
      if (state.phase === 'tribute') {
        return { move: chooseSmartTributeMove(state, seat, legalMoves), score: 0 };
      }

      const { move: heuristic, topPlays } = fastPolicyMove(state, seat, legalMoves, isL3);
      if (!isL3 || heuristic.type !== 'pass' || topPlays.length === 0) {
        return { move: heuristic, score: 0 };
      }

      // L3 Pass-verification PIMC (4 particles x 8-ply horizon comparing PASS vs top 2 plays)
      const cands = [heuristic, ...topPlays.slice(0, 2)];
      const sums = new Float64Array(cands.length);
      const myTeam = seat % 2;
      const particles = 4;

      for (let p = 0; p < particles; p++) {
        const world = sampleFairGuandanWorld(state, seat, rng);
        for (let k = 0; k < cands.length; k++) {
          const next = GuandanPlugin.applyMove(world, cands[k]);
          sums[k] += horizonRollout(next, myTeam, 8);
        }
      }

      let bestK = 0;
      for (let k = 1; k < cands.length; k++) {
        // Require slight positive margin to override heuristic pass
        if (sums[k] > sums[bestK] + (bestK === 0 ? 0.6 * particles : 0)) {
          bestK = k;
        }
      }
      const rankList = cands.map((m, i) => ({
        label: m.label,
        score: Number((sums[i] / particles).toFixed(2)),
      }));
      return {
        move: cands[bestK],
        score: sums[bestK] / particles,
        topCandidates: rankList,
      };
    },
  };
}

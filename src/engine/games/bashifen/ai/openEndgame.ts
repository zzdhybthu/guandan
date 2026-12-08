import { getSeatVision } from '../../../ai/epistemic';
import type { GameMove } from '../../../core/registry';
import type { Card } from '../../../core/types';
import {
  analyzeBashifenPlay, getBashifenTrickStrength, getBottomMultiplier, getEffectiveSuit, isLegalBashifenFollow,
  sumPoints
} from '../rules';
import type { BashifenPlayAnalysis, BashifenState, BashifenTrickPlay } from '../types';
import { heldBottomMultiplier } from './scoreBounds';
import { defenderAward } from './value';

interface Subset extends BashifenTrickPlay {
  mask: number;
  points: number;
  bottomMultiplier: number;
}

export function canSolveOpenTractor(state: BashifenState, depth: number) {
  return state.phase === 'playing' && state.hands.every(h => h.length <= 7) &&
    state.hands.reduce((n, hand) => n + hand.length, 0) <= depth;
}

/** A distant cooperative line can rely on a partner finding a play from
 * cards that only the deciding seat can see. */
export function useCooperativeTractor(state: BashifenState, depth: number) {
  return canSolveOpenTractor(state, depth) && (state.hands.reduce((n, h) => n + h.length, 0) <= 18 ||
    getSeatVision(state.players[(state.currentTurnSeat + 2) % 4]) === 'all');
}

/** Double-dummy play. At the start of a trick the four remaining hands and
 * the leader determine future defender points, regardless of earlier tricks.
 * The site's settlement value is monotone in total defender points. */
function searchTractor(state: BashifenState, moves: GameMove[], depth: number, deadline: number, independent: boolean, keepProvenWins = false) {
  if (!canSolveOpenTractor(state, depth) || !moves.length || performance.now() >= deadline) return;
  const level = state.currentLevel, trump = state.trumpSuit;
  const defenders = 1 - state.bankerSeat % 2, kitty = sumPoints(state.bottomCards);
  const masks = state.hands.map(hand => (1 << hand.length) - 1);
  const subsets = state.hands.map((hand, seat) => Array.from({ length: masks[seat] + 1 }, (_, mask): Subset => {
    const cards = hand.filter((_, i) => mask & (1 << i));
    const bottomMultiplier = kitty && seat % 2 === defenders ? heldBottomMultiplier(state, cards) : 0;
    return { seat, cards, mask, analysis: analyzeBashifenPlay(cards, level, trump), points: sumPoints(cards), bottomMultiplier, isRuff: false };
  }));
  const cardBits = state.hands.map(hand => new Map(hand.map((c, i) => [c.id, 1 << i])));
  function maskOf(seat: number, cards: Card[]) {
    return cards.reduce((mask, c) => mask | cardBits[seat].get(c.id)!, 0);
  }
  const leads = new Map<number, Subset[]>();
  const follows = new WeakMap<BashifenPlayAnalysis, Map<number, Subset[]>>();
  function options(seat: number, lead?: BashifenPlayAnalysis) {
    const mask = masks[seat], key = seat * 128 + mask;
    let cache = lead ? follows.get(lead) : leads;
    if (!cache) follows.set(lead!, cache = new Map());
    const hit = cache.get(key);
    if (hit) return hit;
    const hand = subsets[seat][mask].cards;
    const plays: Subset[] = [];
    for (let bits = mask; bits; bits = (bits - 1) & mask) {
      const play = subsets[seat][bits];
      if (lead ? isLegalBashifenFollow(play.cards, hand, lead, level, trump).legal : play.analysis.valid) plays.push(play);
    }
    cache.set(key, plays);
    return plays;
  }

  const suitMasks = state.hands.map(hand => {
    const suits = new Map<string, number>();
    hand.forEach((card, i) => {
      const suit = getEffectiveSuit(card, level, trump);
      suits.set(suit, (suits.get(suit) ?? 0) | (1 << i));
    });
    return suits;
  });
  // A failed throw reduces to the smallest component that another player
  // can beat. Subsets already contain the decomposition of each remaining
  // suited holding, including pairs of different off-suit level cards.
  const covers = new Map<string, Uint8Array[]>();
  function canCover(suit: string, pairs: number, top: number) {
    const key = [suit, pairs, top].join('/');
    let table = covers.get(key);
    if (!table) {
      table = subsets.map((hand, seat) => {
        const suited = suitMasks[seat].get(suit) ?? 0;
        return Uint8Array.from(hand, (_, mask) => Number(hand[mask & suited].analysis.components
          .some(c => c.tractorLen >= pairs && c.orderValue > top)));
      });
      covers.set(key, table);
    }
    return table;
  }
  const throwParts = new WeakMap<Subset, { mask: number; covers: Uint8Array[] }[]>();
  function resolveLead(play: Subset) {
    if (play.analysis.structureType !== 'throw') return play;
    let parts = throwParts.get(play);
    if (!parts) {
      parts = play.analysis.components.slice().sort((a, b) => a.cards.length - b.cards.length || a.orderValue - b.orderValue)
        .map(c => ({ mask: maskOf(play.seat, c.cards), covers: canCover(play.analysis.effectiveSuit, c.tractorLen, c.orderValue) }));
      throwParts.set(play, parts);
    }
    for (const part of parts) for (let other = 0; other < 4; other++) {
      if (other !== play.seat && part.covers[other][masks[other]]) return subsets[play.seat][part.mask];
    }
    return play;
  }
  const strengths = new WeakMap<BashifenPlayAnalysis, WeakMap<BashifenPlayAnalysis, number>>();
  function strength(play: BashifenPlayAnalysis, lead: BashifenPlayAnalysis) {
    let values = strengths.get(lead);
    if (!values) {
      values = new WeakMap();
      strengths.set(lead, values);
    }
    let value = values.get(play);
    if (value === undefined) {
      value = getBashifenTrickStrength(play, lead);
      values.set(play, value);
    }
    return value;
  }

  const starts = new Map<number, { score: number; bound: 'upper' | 'lower' | 'exact' }>();
  const timeout = Symbol();
  let nodes = 0, plies = 0;
  const partner = (state.currentTurnSeat + 2) % 4;
  // Once the leader has emptied their hand, every remaining response
  // consists of that seat's entire hand, even after a successful throw.
  function lastTrick(trick: BashifenTrickPlay[], pot: number, ply: number) {
    const lead = trick[0];
    let winner = lead, best = strength(lead.analysis, lead.analysis);
    for (let i = 1; i < 4; i++) {
      const seat = (lead.seat + i) % 4;
      const next = trick[i] ?? subsets[seat][masks[seat]];
      if (i >= trick.length) pot += subsets[seat][masks[seat]].points;
      const value = strength(next.analysis, lead.analysis);
      if (value > best) { winner = next; best = value; }
    }
    plies = Math.max(plies, ply + 4 - trick.length);
    return winner.seat % 2 === defenders ? pot + kitty * getBottomMultiplier(winner.analysis) : 0;
  }
  function after(play: Subset, trick: BashifenTrickPlay[], pot: number, ply: number, alpha: number, beta: number): number {
    const seat = play.seat;
    masks[seat] ^= play.mask;
    trick.push(play);
    let score: number;
    if (masks[trick[0].seat] === 0) {
      score = lastTrick(trick, pot + play.points, ply);
    } else if (trick.length === 4) {
      const lead = trick[0].analysis;
      let winner = trick[0], best = strength(lead, lead);
      for (let i = 1; i < 4; i++) {
        const next = trick[i], value = strength(next.analysis, lead);
        if (value > best) { winner = next; best = value; }
      }
      const defending = winner.seat % 2 === defenders;
      const captured = defending ? pot + play.points : 0;
      score = captured + visit(winner.seat, [], 0, ply + 1, alpha - captured, beta - captured);
    } else {
      score = visit((seat + 1) % 4, trick, pot + play.points, ply + 1, alpha, beta);
    }
    trick.pop();
    masks[seat] ^= play.mask;
    return score;
  }
  function visit(seat: number, trick: BashifenTrickPlay[], pot: number, ply: number, alpha: number, beta: number): number {
    if ((++nodes & 31) === 0 && performance.now() >= deadline) throw timeout;
    plies = Math.max(plies, ply - 1);
    // Future tricks can only add defender points. The last winning pattern
    // is still in a defender's hand or already on this trick.
    if (beta <= 0) return 0;
    if (alpha >= 0) {
      let live = pot, multiplier = 2;
      for (let s = 0; s < 4; s++) {
        const held = subsets[s][masks[s]];
        live += held.points;
        multiplier = Math.max(multiplier, held.bottomMultiplier);
      }
      const maximum = live + kitty * multiplier;
      if (maximum <= alpha) return maximum;
    }
    const key = trick.length ? -1 : masks.reduce((n, mask) => 128 * n + mask, seat);
    const hit = key < 0 ? undefined : starts.get(key);
    if (hit) {
      if (hit.bound === 'exact') return hit.score;
      if (hit.bound === 'lower') alpha = Math.max(alpha, hit.score);
      else beta = Math.min(beta, hit.score);
      if (alpha >= beta) return hit.score;
    }
    const low = alpha, high = beta;
    const maximize = independent && seat === partner ? seat % 2 !== defenders : seat % 2 === defenders;
    let best = maximize ? -Infinity : Infinity;
    for (const move of options(seat, trick[0]?.analysis)) {
      // A failed throw is identical to directly leading its forced component.
      if (!trick.length && resolveLead(move) !== move) continue;
      const score = after(move, trick, pot, ply, alpha, beta);
      if (maximize) { best = Math.max(best, score); alpha = Math.max(alpha, best); }
      else { best = Math.min(best, score); beta = Math.min(beta, best); }
      if (alpha >= beta) break;
    }
    if (key >= 0) starts.set(key, { score: best, bound: best <= low ? 'upper' : best >= high ? 'lower' : 'exact' });
    return best;
  }

  const trick = state.currentTrick.slice(), seat = state.currentTurnSeat;
  const pot = trick.reduce((n, p) => n + sumPoints(p.cards), 0);
  const scores = new Map<GameMove, number>();
  const resolvedScores = new Map<number, number>();
  try {
    for (const move of moves) {
      if (performance.now() >= deadline) throw timeout;
      let play = subsets[seat][maskOf(seat, move.cards!)];
      if (!trick.length) play = resolveLead(play);
      // Independent safety only asks which side reaches 80. A null-window
      // search can cut off as soon as either side of that threshold is proved.
      const needed = 80 - state.defenderPoints;
      let extra = resolvedScores.get(play.mask);
      if (extra === undefined) {
        extra = after(play, trick, pot, 1, independent ? needed - 1 : -Infinity, independent ? needed : Infinity);
        resolvedScores.set(play.mask, extra);
      }
      const award = defenderAward(state, state.defenderPoints + extra);
      scores.set(move, seat % 2 === defenders ? award : -award);
    }
  } catch (error) {
    if (error !== timeout) throw error;
    // A finished winning root is safe even when other roots are unresolved.
    if (!keepProvenWins || ![...scores.values()].some(score => score > 0)) return;
  }
  return { scores, nodes, plies };
}

export function solveOpenTractor(state: BashifenState, moves: GameMove[], depth: number, deadline: number) {
  return searchTractor(state, moves, depth, deadline, false);
}

/** Winning scores are conservative bounds. Only their sign is exact. */
export function independentTractorWins(state: BashifenState, moves: GameMove[], depth: number, deadline: number, keepProvenWins = false) {
  return searchTractor(state, moves, depth, deadline, true, keepProvenWins);
}

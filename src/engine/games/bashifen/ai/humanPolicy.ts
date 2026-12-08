import type { GameMove } from '../../../core/registry';
import { createDeck } from '../../../core/random';
import {
  analyzeBashifenPlay, determineBashifenTrickWinner, exactCardKey, getBashifenOrderValue,
  getEffectiveSuit, sumPoints
} from '../rules';
import type { BashifenPlayAnalysis, BashifenState } from '../types';

const deck = createDeck(2);
export function tractorFeatures(s: BashifenState, seat: number) {
  const hand = s.hands[seat], trick = s.currentTrick, level = s.currentLevel, trump = s.trumpSuit;
  const ownFaces = new Map<string, number>();
  const ownSuits = new Map<string, number>();
  for (const c of hand) {
    const face = exactCardKey(c), suit = getEffectiveSuit(c, level, trump);
    ownFaces.set(face, 1 + (ownFaces.get(face) ?? 0));
    ownSuits.set(suit, 1 + (ownSuits.get(suit) ?? 0));
  }
  const known = new Set([...s.memory.playedCardIds, ...hand.map(c => c.id)]);
  if (s.bankerSeat === seat || s.bottomRevealed) for (const c of s.bottomCards) known.add(c.id);
  const outside = new Map<string, number>();
  for (const c of deck) if (!known.has(c.id)) {
    const suit = getEffectiveSuit(c, level, trump), v = getBashifenOrderValue(c, level, trump);
    outside.set(suit, Math.max(outside.get(suit) ?? -1, v));
  }
  const stake = sumPoints(trick.flatMap(p => p.cards)) / 10;
  const fourth = trick.length === 3;
  const allyHolds = trick.length && trick[determineBashifenTrickWinner(trick)].seat % 2 === seat % 2;
  return (m: GameMove) => {
    const cards = m.cards!;
    const a = m.meta?.analysis as BashifenPlayAnalysis ?? analyzeBashifenPlay(cards, level, trump);
    const ruff = Boolean(m.meta?.isRuff);
    const winner = trick.length ? [...trick, { seat, cards, analysis: a, isRuff: ruff }] : [];
    const us = !trick.length || winner[determineBashifenTrickWinner(winner)].seat % 2 === seat % 2;
    const lead = Number(!trick.length), follow = 1 - lead;
    const pts = sumPoints(cards) / 10;
    let value = 0, trumps = 0, split = 0, top = 0;
    const used = new Set<string>();
    for (const c of cards) {
      const face = exactCardKey(c), suit = getEffectiveSuit(c, level, trump), v = getBashifenOrderValue(c, level, trump);
      trumps += Number(suit === 'trump');
      value += v / 12;
      top += Number(v >= (outside.get(suit) ?? -1));
      if (ownFaces.get(face) === 2) split += used.has(face) ? -1 : 1;
      used.add(face);
    }
    const length = cards.length, gets = Number(us), late = hand.length <= 8 ? 1 : 0;
    const voids = Number(a.effectiveSuit !== 'trump' && ownSuits.get(a.effectiveSuit) === length);
    return [lead * length, lead * pts, lead * trumps, lead * value, lead * top, lead * voids, lead * Number(a.structureType === 'throw'),
    follow * pts, follow * value, follow * trumps, follow * top, follow * gets, follow * gets * pts, follow * gets * stake,
    Number(fourth) * gets * pts, Number(fourth) * gets * stake, Number(allyHolds) * Number(ruff),
      split, follow * voids, late * trumps, late * gets * value];
  };
}

// Conditional log odds fitted on the earliest public Tractor sessions.
const weights = [0.0232, -0.12924, -0.48053, -0.27335, 0.41854, 0.24188, -0.64799, -0.40584, -0.94429, -0.10486, -0.28122, 0.35927, 0.65468, 0.33538, 0.14099, 0.20252, -0.00724, -0.68274, 0.05669, -0.11113, -0.22701];
// Fitted on ranked versions outside all the top-four holdout matches.
const rankedWeights = [-0.21457, -0.14634, -0.19566, 0.00744, 0.52478, 0.03479, -0.87859,
-0.34971, -0.71096, -0.10953, -0.08646, 0.65063, 0.89233, 0.34119, 0.34264, 0.16673,
-0.03213, -0.31268, 0.08872, -0.11544, -0.09821];
export function tractorLogit(state: BashifenState, seat: number, experienced = false) {
  const features = tractorFeatures(state, seat);
  const chosen = experienced ? rankedWeights : weights;
  return (m: GameMove) => features(m).reduce((sum, value, i) => sum + value * chosen[i], 0);
}

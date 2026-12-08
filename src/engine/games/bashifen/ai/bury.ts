import { getVisibleSeats } from '../../../core/memory';
import type { BashifenState } from '../types';
import type { Card, Rank, Suit, VisionMode } from '../../../core/types';
import { exactCardKey, getEffectiveSuit, getCardPoints } from '../rules';

// Pairwise ranking of the 8 buried cards against the 25 kept by the banker.
// Coefficients use separate matches from the late human and top-four test sets.
const weights = [-1.529273, -0.409589, -0.089057, -0.573346, -0.383014, -0.292720,
-0.071234, -0.820826, -0.919288, 0.453354, 0.482382, 0.365987, -0.000796, 0.038667, -0.382494];

export function buryFeatures(hand: readonly Card[], level: Rank, trump: Suit | null) {
  const lengths = new Map<string, number>(), faces = new Map<string, number>();
  const sideAces = new Set(hand.filter(card => card.rank === 14).map(card => card.suit));
  for (const card of hand) {
    const suit = getEffectiveSuit(card, level, trump), face = exactCardKey(card);
    lengths.set(suit, (lengths.get(suit) ?? 0) + 1);
    faces.set(face, (faces.get(face) ?? 0) + 1);
  }
  const shortest = Math.min(...[...lengths].filter(([suit]) => suit !== 'trump').map(([, n]) => n));
  const trumpLength = ((lengths.get('trump') ?? 0) - 9) / 6;
  return hand.map(card => {
    const suit = getEffectiveSuit(card, level, trump);
    const isTrump = suit === 'trump', size = lengths.get(suit)!;
    const short = isTrump ? 0 : (8 - size) / 8;
    const pair = Number(faces.get(exactCardKey(card)) === 2), point = Number(getCardPoints(card) > 0);
    return [Number(isTrump), Number(card.rank === level), Number(card.suit === 'joker'),
    Number(card.rank === 14), Number(card.rank === 13), Number(card.rank === 10), Number(card.rank === 5),
    card.rank / 14, pair, short, Number(!isTrump && size === shortest),
    Number(!isTrump && !sideAces.has(card.suit)), point * short, pair * short, point * trumpLength];
  });
}

export function buryPreference(hand: readonly Card[], level: Rank, trump: Suit | null) {
  const features = buryFeatures(hand, level, trump);
  const scores = new Map(hand.map((card, i) => [card.id,
  features[i].reduce((sum, x, j) => sum + x * weights[j], 0)]));
  return (card: Card) => scores.get(card.id)!;
}

// Weight used by the public-card allocator before any evidence about the
// banker's choice. The posterior below corrects relative to this same prior.
export function initialBuryWeight(card: Card, level: Rank, trump: Suit | null) {
  return getEffectiveSuit(card, level, trump) === 'trump' ? 0.15 :
    card.rank === 14 ? 0.25 : getCardPoints(card) ? 0.55 : 2.5;
}

/** Conditional log probability of a specific labeled eight-card subset. The
 * recurrence sums the weights of every subset without enumerating them. */
function logBuryProbability(weights: number[]) {
  const totals = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  let selected = 0;
  for (let i = 0; i < weights.length; i++) {
    const weight = weights[i];
    if (i < 8) selected += Math.log(weight);
    for (let size = 8; size > 0; size--) totals[size] += totals[size - 1] * weight;
  }
  return selected - Math.log(totals[8]);
}

export function hiddenBuryEvidence(state: BashifenState, seat: number, vision: VisionMode) {
  if (state.phase !== 'playing' || state.bottomRevealed || state.bottomCards.length !== 8 ||
    getVisibleSeats(seat, state.players.map(p => p.team), vision).has(state.bankerSeat)) return;
  const played = state.history.filter(entry => entry.actionType === 'play' && entry.seat === state.bankerSeat)
    .flatMap(entry => entry.cards);
  if (played.length + state.hands[state.bankerSeat].length !== 25) return;
  return (world: BashifenState) => {
    // All private faces come from the proposed layout. Public banker plays
    // restore the full 33 cards held at the moment the eight cards were buried.
    const original = [...world.bottomCards, ...world.hands[state.bankerSeat], ...played];
    const preference = buryPreference(original, state.currentLevel, state.trumpSuit);
    const learned = logBuryProbability(original.map(c => Math.exp(preference(c))));
    const prior = logBuryProbability(original.map(c => initialBuryWeight(c, state.currentLevel, state.trumpSuit)));
    return learned - prior;
  };
}

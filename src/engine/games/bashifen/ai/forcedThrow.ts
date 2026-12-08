import { getVisibleSeats } from '../../../core/memory';
import { createDeck } from '../../../core/random';
import type { VisionMode, Card } from '../../../core/types';
import type { GameMove } from '../../../core/registry';
import { getEffectiveSuit, getBashifenOrderValue, validateBashifenThrow } from '../rules';
import type { BashifenState, BashifenPlayAnalysis } from '../types';

const deck = createDeck(2);
const cardsKey = (cards: readonly Card[]) => cards.map(c => c.id).sort().join(',');

/** A failed throw and the direct lead of its forced component reach the
 * same position. Use only blockers that this player can actually locate,
 * or count more higher singles than can possibly fit in the unknown kitty. */
export function forcedThrowAlternatives(state: BashifenState, seat: number, vision: VisionMode, moves: GameMove[]) {
  if (state.phase !== 'playing' || state.currentTrick.length) return;
  const throws = moves.filter(m => (m.meta?.analysis as BashifenPlayAnalysis)?.structureType === 'throw');
  if (!throws.length) return;
  const visible = getVisibleSeats(seat, state.players.map(p => p.team), vision);
  const { currentLevel: level, trumpSuit: trump } = state;
  const hands = state.hands.map((hand, s) => visible.has(s) ? hand : []);
  const knowsKitty = state.bottomRevealed || visible.has(state.bankerSeat);
  // Sparse imported positions sometimes lack the complete outside deck.
  // Visible blockers remain valid even on these positions.
  const counted = state.memory.playedCardIds.length + state.bottomCards.length +
    state.hands.reduce((n, h) => n + h.length, 0) === 108;
  let outside: Card[] | undefined;
  const direct = new Set(moves.filter(m => (m.meta?.analysis as BashifenPlayAnalysis)?.structureType !== 'throw').map(m => cardsKey(m.cards!)));
  const redundant = new Set<GameMove>();
  for (const move of throws) {
    const cards = move.cards!, analysis = move.meta!.analysis as BashifenPlayAnalysis;
    const known = validateBashifenThrow(cards, seat, hands, level, trump);
    const smallest = analysis.components.reduce((a, b) => b.cards.length < a.cards.length ||
      b.cards.length === a.cards.length && b.orderValue < a.orderValue ? b : a);
    const smallestKey = cardsKey(smallest.cards);
    if (!known.succeeded && (visible.size === 4 || cardsKey(known.forcedCards) === smallestKey)) {
      if (direct.has(cardsKey(known.forcedCards))) redundant.add(move);
      continue;
    }
    if (!counted || smallest.type !== 'single' || !direct.has(smallestKey)) continue;
    if (!outside) {
      const seen = new Set([...state.memory.playedCardIds, ...hands.flat().map(c => c.id)]);
      if (knowsKitty) for (const c of state.bottomCards) seen.add(c.id);
      outside = deck.filter(c => !seen.has(c.id));
    }
    const higher = outside.reduce((n, c) => n + Number(getEffectiveSuit(c, level, trump) === analysis.effectiveSuit &&
      getBashifenOrderValue(c, level, trump) > smallest.orderValue), 0);
    if (higher > (knowsKitty ? 0 : state.bottomCards.length)) redundant.add(move);
  }
  return redundant.size ? redundant : undefined;
}

import { Card, CardMemory, Rank, Suit } from './types';
import { createDeck } from './random';

/**
 * Builds the exact public CardMemory (记牌器) from public game history and remaining hand sizes.
 * Strictly contains ONLY public information (never leaks unseen private hands).
 */
export function createEmptyCardMemory(deckCount: 1 | 2, seatCount: number): CardMemory {
  const playedBySeat: Record<number, Card[]> = {};
  const remainingCountsBySeat: Record<number, number> = {};
  const voidSuitsBySeat: Record<number, Array<Suit | 'trump'>> = {};
  const passedOnRanksBySeat: Record<number, number[]> = {};
  for (let i = 0; i < seatCount; i++) {
    playedBySeat[i] = [];
    remainingCountsBySeat[i] = 0;
    voidSuitsBySeat[i] = [];
    passedOnRanksBySeat[i] = [];
  }
  return {
    deckCount,
    playedCardIds: [],
    playedBySeat,
    remainingCountsBySeat,
    voidSuitsBySeat,
    passedOnRanksBySeat,
  };
}

/**
 * Computes exact counts of cards STILL UNSEEN (or remaining outside played cards)
 * for display in the player's 记牌器.
 */
export function getRemainingPool(
  deckCount: 1 | 2,
  knownCards: readonly Card[],
  playedCardIds: readonly string[],
): Card[] {
  const exclude = new Set<string>(playedCardIds);
  for (const c of knownCards) exclude.add(c.id);
  return createDeck(deckCount).filter((c) => !exclude.has(c.id));
}

export function countByRank(cards: readonly Card[]): Record<Rank, number> {
  const counts: Record<Rank, number> = {
    2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0, 11: 0, 12: 0, 13: 0, 14: 0, 15: 0, 16: 0,
  };
  for (const c of cards) {
    counts[c.rank]++;
  }
  return counts;
}

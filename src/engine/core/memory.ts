import { Card, CardMemory, Rank, Suit, VisionMode } from './types';
import { createDeck, createFastRng } from './random';

/**
 * Builds the exact public CardMemory (记牌器) from public game history and remaining hand sizes.
 * Strictly contains ONLY public information (never leaks unseen private hands).
 */
export function createEmptyCardMemory(deckCount: 1 | 2, seatCount: number): CardMemory {
  const playedBySeat: Record<number, Card[]> = {};
  const remainingCountsBySeat: Record<number, number> = {};
  const voidSuitsBySeat: Record<number, Suit[]> = {};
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
 * for display in the player's 记牌器 or AI belief model.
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

/**
 * Strictly computes which seat hands an AI at `observerSeat` is permitted to see
 * under the configured `vision` mode.
 *
 * - 'none': ONLY `observerSeat` (pure card counting!)
 * - 'teammate': `observerSeat` AND any seat sharing the same `team`
 * - 'all': ALL seats (full omniscience)
 */
export function getVisibleSeats(
  observerSeat: number,
  teamsBySeat: readonly (0 | 1)[],
  vision: VisionMode,
): Set<number> {
  const visible = new Set<number>([observerSeat]);
  if (vision === 'all') {
    for (let s = 0; s < teamsBySeat.length; s++) visible.add(s);
    return visible;
  }
  if (vision === 'teammate') {
    const myTeam = teamsBySeat[observerSeat];
    for (let s = 0; s < teamsBySeat.length; s++) {
      if (teamsBySeat[s] === myTeam) visible.add(s);
    }
  }
  return visible;
}

/**
 * Determinizes (samples) hidden hands consistently with CardMemory:
 * - Visible seats keep their EXACT true hands.
 * - Hidden seats receive a random consistent assignment of the exact remaining unseen card pool
 *   matching each seat's exact remaining card count and respecting known void suits (e.g. Bashifen).
 *
 * Crucially, this function does NOT read hidden seats' true cards at all — we pass ONLY
 * `visibleHands: Record<number, Card[]>` so information isolation is enforced structurally!
 */
export function determinizeHands(params: {
  deckCount: 1 | 2;
  seatCount: number;
  visibleHands: Record<number, readonly Card[]>;
  remainingCountsBySeat: Record<number, number>;
  playedCardIds: readonly string[];
  extraKnownHiddenCards?: readonly Card[]; // e.g., buried bottom cards if known to banker
  voidSuitsBySeat?: Record<number, Suit[]>;
  isTrumpSuitFn?: (card: Card) => boolean;
  seed?: number;
}): Card[][] {
  const {
    deckCount,
    seatCount,
    visibleHands,
    remainingCountsBySeat,
    playedCardIds,
    extraKnownHiddenCards = [],
    voidSuitsBySeat = {},
    seed,
  } = params;

  const knownCards: Card[] = [...extraKnownHiddenCards];
  for (const seatStr of Object.keys(visibleHands)) {
    knownCards.push(...visibleHands[Number(seatStr)]);
  }

  const pool = getRemainingPool(deckCount, knownCards, playedCardIds);
  const rng = createFastRng(seed);

  // Shuffle unseen pool
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  const hiddenSeats: number[] = [];
  const result: Card[][] = Array.from({ length: seatCount }, () => []);
  for (let s = 0; s < seatCount; s++) {
    if (visibleHands[s]) {
      result[s] = visibleHands[s].slice();
    } else {
      hiddenSeats.push(s);
    }
  }

  // Assign cards to hidden seats, preferring to respect void suits when possible
  const unassigned: Card[] = [];
  const need: Record<number, number> = {};
  for (const s of hiddenSeats) {
    need[s] = remainingCountsBySeat[s] ?? 0;
  }

  // Sort hidden seats by most void constraints first for greedy satisfaction
  const orderedHidden = hiddenSeats.slice().sort(
    (a, b) => (voidSuitsBySeat[b]?.length ?? 0) - (voidSuitsBySeat[a]?.length ?? 0),
  );

  for (const card of pool) {
    let placed = false;
    for (const s of orderedHidden) {
      if (need[s] <= 0) continue;
      const voids = voidSuitsBySeat[s];
      if (!voids || !voids.includes(card.suit)) {
        result[s].push(card);
        need[s]--;
        placed = true;
        break;
      }
    }
    if (!placed) unassigned.push(card);
  }

  // Fallback fill if constraints were tight (e.g. trump vs natural suit overlap)
  let uIdx = 0;
  for (const s of hiddenSeats) {
    while (need[s] > 0 && uIdx < unassigned.length) {
      result[s].push(unassigned[uIdx++]);
      need[s]--;
    }
  }

  return result;
}

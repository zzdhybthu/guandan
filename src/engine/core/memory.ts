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

export interface DeterminizeWorldParams {
  deckCount: 1 | 2;
  seatCount: number;
  visibleHands: Record<number, readonly Card[]>;
  remainingCountsBySeat: Record<number, number>;
  playedCardIds: readonly string[];
  /** Known cards that are NOT in any player's hand (e.g., Bashifen buried bottom cards when known to banker/teammate) */
  extraKnownHiddenCards?: readonly Card[];
  /** Number of unknown hidden cards outside player hands that must be sampled from the unseen pool (e.g., 8 buried cards in Bashifen for defenders) */
  unknownBottomCount?: number;
  /** Publicly known cards pinned inside a hidden seat's hand (e.g., still-unplayed revealed bottom cards in Dou Dizhu) */
  pinnedHiddenCardsBySeat?: Record<number, readonly Card[]>;
  voidSuitsBySeat?: Record<number, Suit[]>;
  isTrumpSuitFn?: (card: Card) => boolean;
  /** Optional soft card-counting inference: highest single strength a hidden seat passed on (against enemy) */
  passedMaxSingleStrengthBySeat?: Record<number, number>;
  cardSingleStrengthFn?: (card: Card) => number;
  seed?: number;
}

export interface DeterminizeWorldResult {
  hands: Card[][];
  sampledBottom: Card[];
}

/**
 * Determinizes (samples) hidden hands (and hidden buried bottom cards when unknown) consistently with CardMemory:
 * - Visible seats keep their EXACT true hands.
 * - Hidden seats receive a random consistent assignment of the exact remaining unseen card pool
 *   matching each seat's exact remaining card count, respecting effective-suit voids (distinguishing trump!)
 *   and publicly pinned cards (e.g., revealed unplayed bottom cards).
 * - When `unknownBottomCount > 0`, hidden bottom cards are sampled from the SAME pool so total conservation
 *   (visible + sampled hidden + sampled bottom + played = exact full deck) holds with ZERO duplicate IDs
 *   and ZERO leakage of real private hands or real buried bottom cards!
 */
export function determinizeWorld(params: DeterminizeWorldParams): DeterminizeWorldResult {
  const {
    deckCount,
    seatCount,
    visibleHands,
    remainingCountsBySeat,
    playedCardIds,
    extraKnownHiddenCards = [],
    unknownBottomCount = 0,
    pinnedHiddenCardsBySeat = {},
    voidSuitsBySeat = {},
    isTrumpSuitFn,
    passedMaxSingleStrengthBySeat = {},
    cardSingleStrengthFn,
    seed,
  } = params;

  const knownCards: Card[] = [...extraKnownHiddenCards];
  for (const seatStr of Object.keys(visibleHands)) {
    knownCards.push(...visibleHands[Number(seatStr)]);
  }

  const hiddenSeats: number[] = [];
  const result: Card[][] = Array.from({ length: seatCount }, () => []);
  const need: Record<number, number> = {};

  for (let s = 0; s < seatCount; s++) {
    if (visibleHands[s]) {
      result[s] = visibleHands[s].slice();
      need[s] = 0;
    } else {
      hiddenSeats.push(s);
      const targetCount = remainingCountsBySeat[s] ?? 0;
      const pinned = (pinnedHiddenCardsBySeat[s] ?? []).slice(0, targetCount);
      result[s] = pinned.slice();
      knownCards.push(...pinned);
      need[s] = Math.max(0, targetCount - pinned.length);
    }
  }

  const pool = getRemainingPool(deckCount, knownCards, playedCardIds);
  const rng = createFastRng(seed);

  // Fisher-Yates shuffle of unseen pool
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  // Reserve `unknownBottomCount` cards from the shuffled unseen pool first (if hidden buried bottom exists)
  const sampledBottom: Card[] = [];
  const seatPool: Card[] = [];
  if (unknownBottomCount > 0) {
    // Only take what leaves exact sum of hidden seat needs!
    const totalSeatNeed = hiddenSeats.reduce((acc, s) => acc + need[s], 0);
    const takeBottom = Math.min(unknownBottomCount, Math.max(0, pool.length - totalSeatNeed));
    for (let i = 0; i < takeBottom; i++) sampledBottom.push(pool[i]);
    for (let i = takeBottom; i < pool.length; i++) seatPool.push(pool[i]);
  } else {
    seatPool.push(...pool);
  }

  const isSuitDisallowed = (seat: number, card: Card): boolean => {
    const voids = voidSuitsBySeat[seat];
    if (!voids || voids.length === 0) return false;
    // If card is trump (e.g., level card of a void natural suit in Bashifen), it is NOT of that natural suit!
    if (isTrumpSuitFn && isTrumpSuitFn(card)) return false;
    return voids.includes(card.suit);
  };

  const isSoftDisfavored = (seat: number, card: Card): boolean => {
    const maxPassed = passedMaxSingleStrengthBySeat[seat];
    if (maxPassed === undefined || !cardSingleStrengthFn) return false;
    return cardSingleStrengthFn(card) > maxPassed;
  };

  // Order hidden seats by most constraints first (void suits + pass signals) for clean satisfaction
  const orderedHidden = hiddenSeats.slice().sort((a, b) => {
    const cA = (voidSuitsBySeat[a]?.length ?? 0) * 3 + (passedMaxSingleStrengthBySeat[a] !== undefined ? 1 : 0);
    const cB = (voidSuitsBySeat[b]?.length ?? 0) * 3 + (passedMaxSingleStrengthBySeat[b] !== undefined ? 1 : 0);
    return cB - cA;
  });

  // Pass 1: assign cards respecting BOTH hard void constraints AND soft pass signals
  const deferredSoft: Card[] = [];
  for (const card of seatPool) {
    let placed = false;
    for (const s of orderedHidden) {
      if (need[s] <= 0) continue;
      if (!isSuitDisallowed(s, card) && !isSoftDisfavored(s, card)) {
        result[s].push(card);
        need[s]--;
        placed = true;
        break;
      }
    }
    if (!placed) deferredSoft.push(card);
  }

  // Pass 2: assign remaining cards respecting hard void constraints (relaxing soft pass signal)
  const unassigned: Card[] = [];
  for (const card of deferredSoft) {
    let placed = false;
    for (const s of orderedHidden) {
      if (need[s] <= 0) continue;
      if (!isSuitDisallowed(s, card)) {
        result[s].push(card);
        need[s]--;
        placed = true;
        break;
      }
    }
    if (!placed) unassigned.push(card);
  }

  // Pass 3: swap-repair or fallback fill if hard constraints were over-constrained
  let uIdx = 0;
  for (const s of hiddenSeats) {
    while (need[s] > 0 && uIdx < unassigned.length) {
      result[s].push(unassigned[uIdx++]);
      need[s]--;
    }
  }

  return { hands: result, sampledBottom };
}

/**
 * Backwards-compatible wrapper returning sampled hands only.
 */
export function determinizeHands(params: DeterminizeWorldParams): Card[][] {
  return determinizeWorld(params).hands;
}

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
  /** Relative prior for a card being buried, after enforcing public constraints. */
  bottomWeight?: (card: Card) => number;
  /** Publicly known cards pinned inside a hidden seat's hand (e.g., still-unplayed revealed bottom cards in Dou Dizhu) */
  pinnedHiddenCardsBySeat?: Record<number, readonly Card[]>;
  /** Known possible owners, e.g. a declared banker card can also be buried (-1). */
  possibleOwners?: ReadonlyMap<string, readonly number[]>;
  voidSuitsBySeat?: CardMemory['voidSuitsBySeat'];
  /** A forced shortfall when following pairs proves no pair remains in that suit. */
  pairlessSuitsBySeat?: ReadonlyArray<ReadonlySet<Suit | 'trump'>>;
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
    bottomWeight,
    pinnedHiddenCardsBySeat = {},
    possibleOwners,
    voidSuitsBySeat = {},
    pairlessSuitsBySeat,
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

  // Deal the bottom in the same matching as the seats. Reserving it first can
  // strand a card that every remaining seat is publicly known to be void in.
  const seats = hiddenSeats.filter((s) => need[s] > 0);
  const capacity = seats.map((s) => need[s]);
  const totalNeeded = capacity.reduce((sum, n) => sum + n, 0);
  const bottomSize = Math.min(unknownBottomCount, Math.max(0, pool.length - totalNeeded));
  if (bottomSize > 0) {
    seats.push(-1);
    capacity.push(bottomSize);
  }
  const buckets = seats.map((): Card[] => []);
  const suitOf = (card: Card) => isTrumpSuitFn?.(card) ? 'trump' : card.suit;
  const pairless = seats.map(s => pairlessSuitsBySeat?.[s]);
  const sameFace = (a: Card, b: Card) => a.suit === b.suit && a.rank === b.rank;
  const allows = (i: number, c: Card) => {
    const owners = possibleOwners?.get(c.id);
    return (!owners || owners.includes(seats[i])) && !voidSuitsBySeat[seats[i]]?.includes(suitOf(c));
  };
  const constrained = Boolean(possibleOwners?.size) || seats.some((s) => voidSuitsBySeat[s]?.length);
  const eligibleCount = (card: Card) => seats.reduce((n, _, i) => n + Number(allows(i, card)), 0);
  if (constrained) pool.sort((a, b) => eligibleCount(a) - eligibleCount(b));

  function clash(i: number, c: Card) {
    if (!pairless[i]?.has(suitOf(c))) return -1;
    return buckets[i].findIndex(other => sameFace(other, c));
  }
  // An ownership slot with a pair restriction has capacity one per face.
  // Augment through its existing twin or through a full seat. Track the two
  // kinds of nodes separately, as one seat can participate in both ways.
  const relocate = (card: Card, fullSeats: Set<number>, faceSlots: Set<string>, visited: Set<string>): boolean => {
    if (visited.has(card.id)) return false;
    visited.add(card.id);
    for (let i = 0; i < seats.length; i++) {
      if (!allows(i, card)) continue;
      if (pairless[i]?.has(suitOf(card))) {
        if (result[seats[i]].some(c => sameFace(c, card))) continue;
        const key = i + '/' + card.suit + card.rank;
        if (faceSlots.has(key)) continue;
        faceSlots.add(key);
        const twin = clash(i, card);
        if (twin >= 0) {
          if (relocate(buckets[i][twin], fullSeats, faceSlots, visited)) {
            buckets[i][twin] = card;
            return true;
          }
          continue;
        }
      }
      if (fullSeats.has(i)) continue;
      fullSeats.add(i);
      if (buckets[i].length < capacity[i]) {
        buckets[i].push(card);
        return true;
      }
      for (let j = 0; j < buckets[i].length; j++) {
        if (relocate(buckets[i][j], fullSeats, faceSlots, visited)) {
          buckets[i][j] = card;
          return true;
        }
      }
    }
    return false;
  };

  const slots = totalNeeded + bottomSize;
  for (const card of pool.slice(0, slots)) {
    let weightSum = 0;
    let destination = -1;
    for (let i = 0; i < seats.length; i++) {
      const free = capacity[i] - buckets[i].length;
      if (!free || (constrained && !allows(i, card))) continue;
      if (pairless[i]?.has(suitOf(card)) &&
          (clash(i, card) >= 0 || result[seats[i]].some(c => sameFace(c, card)))) continue;
      const passed = passedMaxSingleStrengthBySeat[seats[i]];
      // Passing is optional. Even a seat which passed on a low single can
      // hold a higher single, e.g. as part of a bomb or to keep an entry.
      const discouraged = passed !== undefined && cardSingleStrengthFn && cardSingleStrengthFn(card) > passed;
      const weight = free * (discouraged ? 0.72 : 1) * (seats[i] === -1 && bottomWeight ? bottomWeight(card) : 1);
      weightSum += weight;
      if (rng() * weightSum < weight) destination = i;
    }
    if (destination >= 0) buckets[destination].push(card);
    else if (!relocate(card, new Set(), new Set(), new Set())) throw new Error('No deal satisfies the public card constraints and remaining counts');
  }
  seats.forEach((s, i) => {
    if (s >= 0) result[s].push(...buckets[i]);
  });
  return { hands: result, sampledBottom: bottomSize ? buckets[buckets.length - 1] : [] };
}

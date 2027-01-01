import {
  Card,
  CardRank,
  LevelRank,
  RulesConfig,
  Seat,
  Suit,
  Team,
  WinType,
} from './types.js';

export const SUITS: Suit[] = ['S', 'H', 'D', 'C'];
export const SUIT_SYMBOLS: Record<Suit, string> = {
  S: '♠',
  H: '♥',
  D: '♦',
  C: '♣',
  J: '★',
};

export const RANK_NAMES: Record<CardRank, string> = {
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: '10',
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
  15: 'BJ',
  16: 'RJ',
};

export const SEAT_NAMES: Record<Seat, string> = {
  0: 'South',
  1: 'East',
  2: 'North',
  3: 'West',
};

export function seatTeam(seat: Seat): Team {
  return (seat % 2) as Team;
}

export function partnerSeat(seat: Seat): Seat {
  return ((seat + 2) % 4) as Seat;
}

/** Counterclockwise order per Pagat.com: South(0) -> East(1) -> North(2) -> West(3) -> South(0) */
export function nextSeatCCW(seat: Seat): Seat {
  return ((seat + 1) % 4) as Seat;
}

export function prevSeatCCW(seat: Seat): Seat {
  return ((seat + 3) % 4) as Seat;
}

export function isJoker(card: Card): boolean {
  return card.rank === 15 || card.rank === 16;
}

export function isWildCard(card: Card, level: LevelRank): boolean {
  return card.suit === 'H' && card.rank === level;
}

/**
 * Pagat Level Order mapping to dense integers 2..16:
 * - Natural non-level cards keep their relative order in 2..13
 * - Current level rank maps to 14 (beats Ace, below Black Joker)
 * - Black Joker (15) -> 15
 * - Red Joker (16) -> 16
 */
export function levelOrderValue(rank: CardRank, level: LevelRank): number {
  if (rank === 16) return 16;
  if (rank === 15) return 15;
  if (rank === level) return 14;
  if (rank > level) return rank - 1;
  return rank;
}

/** Inverse of levelOrderValue: given a level-order value (2..16), returns natural CardRank */
export function rankFromLevelOrder(orderVal: number, level: LevelRank): CardRank {
  if (orderVal === 16) return 16;
  if (orderVal === 15) return 15;
  if (orderVal === 14) return level;
  if (orderVal >= level) return (orderVal + 1) as CardRank;
  return orderVal as CardRank;
}

export function formatCard(card: Card): string {
  if (card.rank === 15) return 'BJ';
  if (card.rank === 16) return 'RJ';
  return `${RANK_NAMES[card.rank]}${SUIT_SYMBOLS[card.suit]}`;
}

export function formatRank(rank: number): string {
  if (rank === 1) return 'A';
  return RANK_NAMES[rank as CardRank] ?? String(rank);
}

/** Create the full 108-card Guan Dan double deck (2x52 + 2 BJ + 2 RJ) */
export function createDeck(): Card[] {
  const deck: Card[] = [];
  let id = 0;
  for (let d = 0 as 0 | 1; d <= 1; d = (d + 1) as 0 | 1) {
    for (const suit of SUITS) {
      for (let rank = 2; rank <= 14; rank++) {
        deck.push({
          id: id++,
          rank: rank as CardRank,
          suit,
          deck: d,
        });
      }
    }
    deck.push({ id: id++, rank: 15, suit: 'J', deck: d });
    deck.push({ id: id++, rank: 16, suit: 'J', deck: d });
  }
  return deck;
}

/** Deterministic or Math.random Fisher-Yates shuffle */
export function shuffleCards<T>(items: T[], rng: () => number = Math.random): T[] {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/** Sort a hand high-to-low by level order, with wilds grouped prominently next to level cards */
export function sortHand(hand: Card[], level: LevelRank): Card[] {
  const suitOrder: Record<Suit, number> = { J: 5, H: 4, S: 3, D: 2, C: 1 };
  return hand.slice().sort((a, b) => {
    const wa = isWildCard(a, level) ? 1 : 0;
    const wb = isWildCard(b, level) ? 1 : 0;
    const va = levelOrderValue(a.rank, level);
    const vb = levelOrderValue(b.rank, level);
    if (va !== vb) return vb - va;
    if (wa !== wb) return wb - wa;
    if (suitOrder[a.suit] !== suitOrder[b.suit]) {
      return suitOrder[b.suit] - suitOrder[a.suit];
    }
    return a.id - b.id;
  });
}

/**
 * Highest legal tribute card(s) from a hand per Pagat:
 * "highest ranked single card other than a wild card"
 */
export function getLegalTributeCards(hand: Card[], level: LevelRank): Card[] {
  const nonWilds = hand.filter((c) => !isWildCard(c, level));
  if (nonWilds.length === 0) return hand.slice();
  let maxVal = -1;
  for (const c of nonWilds) {
    const v = levelOrderValue(c.rank, level);
    if (v > maxVal) maxVal = v;
  }
  return nonWilds.filter((c) => levelOrderValue(c.rank, level) === maxVal);
}

/**
 * Legal return-tribute cards per Pagat:
 * Main rule: any card different from the tribute card received.
 * Variant (`returnTributeMaxTen`): natural rank <= 10 (and not wild or joker; falls back to any non-tribute if none).
 */
export function getLegalReturnTributeCards(
  hand: Card[],
  receivedCardId: number,
  level: LevelRank,
  rules: RulesConfig
): Card[] {
  const candidates = hand.filter((c) => c.id !== receivedCardId);
  if (!rules.returnTributeMaxTen) return candidates;
  const maxTen = candidates.filter(
    (c) => c.rank <= 10 && !isWildCard(c, level) && !isJoker(c)
  );
  return maxTen.length > 0 ? maxTen : candidates;
}

/** Check Pagat promotion amount for a win type */
export function getPromotionAmount(winType: WinType, rules: RulesConfig): number {
  switch (winType) {
    case '1-2':
      return rules.promotion12; // 4 per Pagat main rule, 3 per variant
    case '1-3':
      return 2;
    case '1-4':
      return 1;
  }
}

export function advanceLevel(current: LevelRank, delta: number): LevelRank {
  return Math.min(14, current + delta) as LevelRank;
}

/** Count Red Jokers in a hand */
export function countRedJokers(hand: Card[]): number {
  let n = 0;
  for (const c of hand) {
    if (c.rank === 16) n++;
  }
  return n;
}

/** Parse shorthand text cards like "RJ BJ AS AH 10D 2H" against a 108-card pool */
export function parseCardTokens(input: string): Card[] {
  const deck = createDeck();
  const used = new Set<number>();
  const tokens = input
    .toUpperCase()
    .replace(/[,;]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const result: Card[] = [];
  for (const raw of tokens) {
    const tok = raw
      .replace('♠', 'S')
      .replace('♥', 'H')
      .replace('♦', 'D')
      .replace('♣', 'C');
    let match: Card | undefined;
    if (tok === 'RJ' || tok === 'REDJOKER' || tok === 'BIGJOKER') {
      match = deck.find((c) => c.rank === 16 && !used.has(c.id));
    } else if (tok === 'BJ' || tok === 'BLACKJOKER' || tok === 'SMALLJOKER') {
      match = deck.find((c) => c.rank === 15 && !used.has(c.id));
    } else {
      const m = tok.match(/^(10|[2-9TJQKA])([SHDC])?$/);
      if (m) {
        const rankStr = m[1];
        const suitStr = (m[2] as Suit | undefined);
        const rankMap: Record<string, CardRank> = {
          '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
          '10': 10, T: 10, J: 11, Q: 12, K: 13, A: 14,
        };
        const r = rankMap[rankStr];
        match = deck.find(
          (c) => c.rank === r && (!suitStr || c.suit === suitStr) && !used.has(c.id)
        );
      }
    }
    if (match) {
      used.add(match.id);
      result.push(match);
    }
  }
  return result;
}

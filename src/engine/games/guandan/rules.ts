import { Card, RANK_LABELS, Rank, SUIT_SYMBOLS, Suit } from '../../core/types';
import { GuandanCombo } from './types';

const NATURAL_SUITS: Suit[] = ['spade', 'heart', 'club', 'diamond'];
const NON_JOKER_RANKS: Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

/**
 * Is this card a 逢人配 (Heart level card wildcard)?
 */
export function isGuandanWildcard(card: Card, level: Rank): boolean {
  return card.suit === 'heart' && card.rank === level;
}

/**
 * Returns comparison strength of a rank in Guandan given `currentLevel`:
 * Regular ranks 2..A (excluding level) -> 1..12
 * Level rank -> 13
 * Small Joker (15) -> 14
 * Big Joker (16) -> 15
 */
export function getGuandanRankStrength(rank: Rank, level: Rank): number {
  if (rank === 16) return 15;
  if (rank === 15) return 14;
  if (rank === level) return 13;
  return rank < level ? rank - 1 : rank - 2;
}

/**
 * Sequence rank windows for Straights (len 5), Plates (len 3 pairs), Tubes (len 2 triples).
 * Ace can be low (1) or high (14)!
 */
const STRAIGHT_WINDOWS: { ranks: Rank[]; high: number; label: string }[] = [
  { ranks: [14, 2, 3, 4, 5], high: 5, label: 'A-2-3-4-5' },
  { ranks: [2, 3, 4, 5, 6], high: 6, label: '2-3-4-5-6' },
  { ranks: [3, 4, 5, 6, 7], high: 7, label: '3-4-5-6-7' },
  { ranks: [4, 5, 6, 7, 8], high: 8, label: '4-5-6-7-8' },
  { ranks: [5, 6, 7, 8, 9], high: 9, label: '5-6-7-8-9' },
  { ranks: [6, 7, 8, 9, 10], high: 10, label: '6-7-8-9-10' },
  { ranks: [7, 8, 9, 10, 11], high: 11, label: '7-8-9-10-J' },
  { ranks: [8, 9, 10, 11, 12], high: 12, label: '8-9-10-J-Q' },
  { ranks: [9, 10, 11, 12, 13], high: 13, label: '9-10-J-Q-K' },
  { ranks: [10, 11, 12, 13, 14], high: 14, label: '10-J-Q-K-A' },
];

const PLATE_WINDOWS: { ranks: Rank[]; high: number; label: string }[] = [
  { ranks: [14, 2, 3], high: 3, label: 'AA2233' },
  { ranks: [2, 3, 4], high: 4, label: '223344' },
  { ranks: [3, 4, 5], high: 5, label: '334455' },
  { ranks: [4, 5, 6], high: 6, label: '445566' },
  { ranks: [5, 6, 7], high: 7, label: '556677' },
  { ranks: [6, 7, 8], high: 8, label: '667788' },
  { ranks: [7, 8, 9], high: 9, label: '778899' },
  { ranks: [8, 9, 10], high: 10, label: '88991010' },
  { ranks: [9, 10, 11], high: 11, label: '991010JJ' },
  { ranks: [10, 11, 12], high: 12, label: '1010JJQQ' },
  { ranks: [11, 12, 13], high: 13, label: 'JJQQKK' },
  { ranks: [12, 13, 14], high: 14, label: 'QQKKAA' },
];

const TUBE_WINDOWS: { ranks: Rank[]; high: number; label: string }[] = [
  { ranks: [14, 2], high: 2, label: 'AAA222' },
  { ranks: [2, 3], high: 3, label: '222333' },
  { ranks: [3, 4], high: 4, label: '333444' },
  { ranks: [4, 5], high: 5, label: '444555' },
  { ranks: [5, 6], high: 6, label: '555666' },
  { ranks: [6, 7], high: 7, label: '666777' },
  { ranks: [7, 8], high: 8, label: '777888' },
  { ranks: [8, 9], high: 9, label: '888999' },
  { ranks: [9, 10], high: 10, label: '999101010' },
  { ranks: [10, 11], high: 11, label: '101010JJJ' },
  { ranks: [11, 12], high: 12, label: 'JJJQQQ' },
  { ranks: [12, 13], high: 13, label: 'QQQKKK' },
  { ranks: [13, 14], high: 14, label: 'KKKAAA' },
];

/**
 * Compares two Guandan combos: returns true if `challenger` strictly beats `target`.
 */
export function canGuandanBeat(challenger: GuandanCombo, target: GuandanCombo | null): boolean {
  if (!target) return true;
  if (challenger.bombPower > 0 || target.bombPower > 0) {
    if (challenger.bombPower !== target.bombPower) {
      return challenger.bombPower > target.bombPower;
    }
    return challenger.mainValue > target.mainValue;
  }
  return challenger.type === target.type && challenger.mainValue > target.mainValue;
}

/**
 * Analyzes an arbitrary selection of cards and returns ALL valid GuandanCombo interpretations
 * (handling 0, 1, or 2 逢人配 wildcards with full accuracy), ordered strongest first.
 */
export function analyzeGuandanCombo(cards: readonly Card[], level: Rank): GuandanCombo[] {
  const n = cards.length;
  if (n === 0) return [];

  const wilds = cards.filter((c) => isGuandanWildcard(c, level));
  const normals = cards.filter((c) => !isGuandanWildcard(c, level));
  const w = wilds.length;

  const hasJoker = normals.some((c) => c.suit === 'joker');
  const results: GuandanCombo[] = [];
  const seenKeys = new Set<string>();

  const push = (combo: GuandanCombo) => {
    if (!seenKeys.has(combo.interpretationKey)) {
      seenKeys.add(combo.interpretationKey);
      results.push(combo);
    }
  };

  // 1. Single
  if (n === 1) {
    const c = cards[0];
    const str = getGuandanRankStrength(c.rank, level);
    push({
      type: 'single',
      mainValue: str,
      bombPower: 0,
      cardCount: 1,
      cards: cards.slice(),
      label: `单张 ${RANK_LABELS[c.rank]}`,
      interpretationKey: `single:${c.rank}`,
    });
    return results;
  }

  // 2. Four Kings (天王炸: 2 Small Jokers + 2 Big Jokers, wildcards CANNOT be jokers)
  if (n === 4 && w === 0) {
    const sj = normals.filter((c) => c.rank === 15).length;
    const bj = normals.filter((c) => c.rank === 16).length;
    if (sj === 2 && bj === 2) {
      push({
        type: 'four_kings',
        mainValue: 99,
        bombPower: 99,
        cardCount: 4,
        cards: cards.slice(),
        label: '天王炸 · 四王',
        interpretationKey: 'four_kings',
      });
      return results;
    }
  }

  // Count natural ranks among non-wild cards
  const rankCounts = new Map<Rank, number>();
  for (const c of normals) {
    rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
  }

  // 3. Pair (2 cards)
  if (n === 2) {
    if (w === 2) {
      // Two wildcards -> pair of level cards
      push({
        type: 'pair',
        mainValue: getGuandanRankStrength(level, level),
        bombPower: 0,
        cardCount: 2,
        cards: cards.slice(),
        label: `对子 ${RANK_LABELS[level]}${RANK_LABELS[level]}`,
        interpretationKey: `pair:${level}`,
      });
    } else if (w === 1) {
      const other = normals[0];
      if (other.suit !== 'joker') {
        push({
          type: 'pair',
          mainValue: getGuandanRankStrength(other.rank, level),
          bombPower: 0,
          cardCount: 2,
          cards: cards.slice(),
          label: `对子 ${RANK_LABELS[other.rank]}${RANK_LABELS[other.rank]}`,
          interpretationKey: `pair:${other.rank}`,
        });
      }
    } else if (normals[0].rank === normals[1].rank) {
      const r = normals[0].rank;
      push({
        type: 'pair',
        mainValue: getGuandanRankStrength(r, level),
        bombPower: 0,
        cardCount: 2,
        cards: cards.slice(),
        label: `对子 ${RANK_LABELS[r]}`,
        interpretationKey: `pair:${r}`,
      });
    }
    return results;
  }

  // 4. Triple (3 cards, non-joker)
  if (n === 3 && !hasJoker) {
    if (rankCounts.size === 1) {
      const r = normals[0].rank;
      push({
        type: 'triple',
        mainValue: getGuandanRankStrength(r, level),
        bombPower: 0,
        cardCount: 3,
        cards: cards.slice(),
        label: `三张 ${RANK_LABELS[r]}`,
        interpretationKey: `triple:${r}`,
      });
    }
  }

  // 5. Bomb (4..10 of same non-joker rank)
  if (n >= 4 && n <= 10 && !hasJoker) {
    if (rankCounts.size === 1) {
      const r = normals[0].rank;
      push({
        type: 'bomb',
        mainValue: getGuandanRankStrength(r, level),
        bombPower: n,
        cardCount: n,
        cards: cards.slice(),
        label: `${n}张 ${RANK_LABELS[r]} 炸弹`,
        interpretationKey: `bomb:${n}:${r}`,
      });
    } else if (rankCounts.size === 0 && w >= 4) {
      // Impossible in 2 decks (max 2 wilds), kept for completeness
      push({
        type: 'bomb',
        mainValue: getGuandanRankStrength(level, level),
        bombPower: n,
        cardCount: n,
        cards: cards.slice(),
        label: `${n}张 ${RANK_LABELS[level]} 炸弹`,
        interpretationKey: `bomb:${n}:${level}`,
      });
    }
  }

  // 6. Five-card combos: Full House (三带二), Straight (顺子), Straight Flush (同花顺)
  if (n === 5) {
    // 6a. Full House (Triple + Pair; pair MAY be 2 Small Jokers or 2 Big Jokers if no wild fills jokers)
    const distinctRanks = Array.from(rankCounts.keys());
    if (distinctRanks.length <= 2) {
      // Candidate triple ranks: any non-joker rank present (or level if only jokers+wilds)
      const tripleCandidates: Rank[] = [];
      for (const r of distinctRanks) {
        if (r < 15) tripleCandidates.push(r);
      }
      if (distinctRanks.length === 1 && distinctRanks[0] >= 15) {
        // e.g. 2 jokers + 3 wilds (not possible with 2 wilds, safe guard)
        tripleCandidates.push(level);
      }
      // If 1 non-joker rank with 2 wilds (e.g. 3 of K + 2 wilds), could be Full House K-K-K + A-A?
      // Actually 3 of K + 2 wilds is a 5-Bomb (already handled), AND could also be Full House if someone wanted,
      // though 5-Bomb strictly dominates; still support standard 2-rank full houses:
      if (distinctRanks.length === 2) {
        const [rA, rB] = distinctRanks;
        const cA = rankCounts.get(rA)!;
        const cB = rankCounts.get(rB)!;
        // Try rA as triple, rB as pair
        if (rA < 15) {
          const needTriple = Math.max(0, 3 - cA);
          const needPair = rB >= 15 ? (cB === 2 ? 0 : 99) : Math.max(0, 2 - cB);
          if (cA <= 3 && cB <= 2 && needTriple + needPair === w) {
            push({
              type: 'full_house',
              mainValue: getGuandanRankStrength(rA, level),
              bombPower: 0,
              cardCount: 5,
              cards: cards.slice(),
              label: `三带二 · ${RANK_LABELS[rA]}带${RANK_LABELS[rB]}`,
              interpretationKey: `fh:${rA}:${rB}`,
            });
          }
        }
        // Try rB as triple, rA as pair
        if (rB < 15) {
          const needTriple = Math.max(0, 3 - cB);
          const needPair = rA >= 15 ? (cA === 2 ? 0 : 99) : Math.max(0, 2 - cA);
          if (cB <= 3 && cA <= 2 && needTriple + needPair === w) {
            push({
              type: 'full_house',
              mainValue: getGuandanRankStrength(rB, level),
              bombPower: 0,
              cardCount: 5,
              cards: cards.slice(),
              label: `三带二 · ${RANK_LABELS[rB]}带${RANK_LABELS[rA]}`,
              interpretationKey: `fh:${rB}:${rA}`,
            });
          }
        }
      }
    }

    // 6b. Straight & Straight Flush (no jokers, all normal cards distinct ranks)
    if (!hasJoker && rankCounts.size === normals.length) {
      const normalSuits = new Set(normals.map((c) => c.suit));
      const canBeFlush = normalSuits.size <= 1;
      const flushSuit: Suit | undefined =
        normalSuits.size === 1 ? (Array.from(normalSuits)[0] as Suit) : 'heart';

      for (const win of STRAIGHT_WINDOWS) {
        let allInWindow = true;
        for (const r of rankCounts.keys()) {
          if (!win.ranks.includes(r)) {
            allInWindow = false;
            break;
          }
        }
        if (!allInWindow) continue;
        // Since all normal cards have distinct ranks inside the 5-rank window,
        // missing count is 5 - normals.length === w!
        if (canBeFlush && flushSuit) {
          push({
            type: 'straight_flush',
            mainValue: win.high,
            bombPower: 5.5, // Strictly beats 5-Bomb, loses to 6-Bomb
            cardCount: 5,
            cards: cards.slice(),
            suit: flushSuit,
            label: `同花顺 · ${SUIT_SYMBOLS[flushSuit]}${win.label}`,
            interpretationKey: `sf:${flushSuit}:${win.high}`,
          });
        } else {
          push({
            type: 'straight',
            mainValue: win.high,
            bombPower: 0,
            cardCount: 5,
            cards: cards.slice(),
            label: `顺子 · ${win.label}`,
            interpretationKey: `st:${win.high}`,
          });
        }
      }
    }
  }

  // 7. Six-card combos: Plate (三连对 / 木板) and Tube (钢板 / 三同连张)
  if (n === 6 && !hasJoker) {
    // 7a. Plate (3 consecutive pairs)
    for (const win of PLATE_WINDOWS) {
      let ok = true;
      let needed = 0;
      for (const [r, cnt] of rankCounts.entries()) {
        if (!win.ranks.includes(r) || cnt > 2) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      for (const r of win.ranks) {
        needed += 2 - (rankCounts.get(r) ?? 0);
      }
      if (needed === w) {
        push({
          type: 'plate',
          mainValue: win.high,
          bombPower: 0,
          cardCount: 6,
          cards: cards.slice(),
          label: `连对 · ${win.label}`,
          interpretationKey: `plate:${win.high}`,
        });
      }
    }

    // 7b. Tube (2 consecutive triples)
    for (const win of TUBE_WINDOWS) {
      let ok = true;
      let needed = 0;
      for (const [r, cnt] of rankCounts.entries()) {
        if (!win.ranks.includes(r) || cnt > 3) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      for (const r of win.ranks) {
        needed += 3 - (rankCounts.get(r) ?? 0);
      }
      if (needed === w) {
        push({
          type: 'tube',
          mainValue: win.high,
          bombPower: 0,
          cardCount: 6,
          cards: cards.slice(),
          label: `钢板 · ${win.label}`,
          interpretationKey: `tube:${win.high}`,
        });
      }
    }
  }

  // Sort strongest interpretation first
  results.sort((a, b) => {
    if (b.bombPower !== a.bombPower) return b.bombPower - a.bombPower;
    return b.mainValue - a.mainValue;
  });

  return results;
}

/**
 * Helper to advance a Guandan level by `gain` (capped at Ace=14).
 */
export function advanceGuandanLevel(current: Rank, gain: number): Rank {
  const next = Math.min(14, current + gain);
  return next as Rank;
}

/**
 * Finds the highest non-wildcard card(s) eligible for tribute (进贡).
 * In standard Guandan, you MUST tribute your single largest card excluding 逢人配 (heart level card).
 */
export function getEligibleTributeCards(hand: readonly Card[], level: Rank): Card[] {
  const nonWild = hand.filter((c) => !isGuandanWildcard(c, level));
  if (nonWild.length === 0) return hand.slice();
  let bestStr = -1;
  for (const c of nonWild) {
    const s = getGuandanRankStrength(c.rank, level);
    if (s > bestStr) bestStr = s;
  }
  return nonWild.filter((c) => getGuandanRankStrength(c.rank, level) === bestStr);
}

/**
 * Finds cards eligible for return tribute (还贡): any card with natural rank <= 10 (excluding current level card & jokers).
 * If a player holds no cards <= 10, any non-joker card is allowed.
 */
export function getEligibleReturnCards(hand: readonly Card[], level: Rank): Card[] {
  const eligible = hand.filter(
    (c) => c.rank <= 10 && c.rank !== level && !isGuandanWildcard(c, level),
  );
  if (eligible.length > 0) return eligible;
  const fallback = hand.filter((c) => c.suit !== 'joker');
  return fallback.length > 0 ? fallback : hand.slice();
}

export function sortGuandanHand(cards: readonly Card[], level: Rank, mode: 'rank' | 'suit' = 'rank'): Card[] {
  const suitOrder: Record<Suit, number> = { joker: 5, spade: 4, heart: 3, club: 2, diamond: 1 };
  return cards.slice().sort((a, b) => {
    if (mode === 'suit') {
      const wildA = isGuandanWildcard(a, level) ? 1 : 0;
      const wildB = isGuandanWildcard(b, level) ? 1 : 0;
      if (wildA !== wildB) return wildB - wildA;
      if (suitOrder[a.suit] !== suitOrder[b.suit]) return suitOrder[b.suit] - suitOrder[a.suit];
      return getGuandanRankStrength(b.rank, level) - getGuandanRankStrength(a.rank, level);
    }
    const strA = getGuandanRankStrength(a.rank, level);
    const strB = getGuandanRankStrength(b.rank, level);
    if (strA !== strB) return strB - strA;
    const wildA = isGuandanWildcard(a, level) ? 1 : 0;
    const wildB = isGuandanWildcard(b, level) ? 1 : 0;
    if (wildA !== wildB) return wildB - wildA;
    if (suitOrder[a.suit] !== suitOrder[b.suit]) return suitOrder[b.suit] - suitOrder[a.suit];
    return a.id.localeCompare(b.id);
  });
}

export { NATURAL_SUITS, NON_JOKER_RANKS, STRAIGHT_WINDOWS, PLATE_WINDOWS, TUBE_WINDOWS };

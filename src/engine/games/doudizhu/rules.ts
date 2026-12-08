import { Card, RANK_LABELS, Rank, Suit } from '../../core/types';
import { createDeck } from '../../core/random';
import { DdzCombo, type DouDizhuState } from './types';

export function publicLandlordCards(state: DouDizhuState): readonly Card[] {
  if (!state.bottomCardsRevealed) return [];
  if (state.rolePref === 'bid' || state.bottomCards.some(c => c.id === state.landlordCard.id)) return state.bottomCards;
  return [...state.bottomCards, state.landlordCard];
}

const deckById = new Map(createDeck(2).map(card => [card.id, card]));
const knownRemaining = new WeakMap<DouDizhuState, readonly Card[]>();
const faceOf = (card: Card) => card.suit + '/' + card.rank;

/** The table shows rank and suit. A landlord play consumes a known face
 * even when the engine happened to remove the other physical copy. */
export function remainingLandlordCards(state: DouDizhuState): readonly Card[] {
  if (!state.bottomCardsRevealed || state.landlordSeat === null) return [];
  const cached = knownRemaining.get(state);
  if (cached) return cached;
  const exposed = publicLandlordCards(state), known = new Map<string, number>();
  for (const c of exposed) known.set(faceOf(c), (known.get(faceOf(c)) ?? 0) + 1);
  function consume(c: Card) {
    const face = faceOf(c), n = known.get(face);
    if (n) known.set(face, n - 1);
  }
  for (const c of state.memory.playedBySeat[state.landlordSeat]) consume(c);
  const history = Object.values(state.memory.playedBySeat);
  // Some saved puzzle positions record played faces without their seat.
  if (history.reduce((n, cards) => n + cards.length, 0) < state.memory.playedCardIds.length) {
    const recorded = new Set(history.flatMap(cards => cards.map(c => c.id)));
    for (const id of state.memory.playedCardIds) {
      const c = deckById.get(id);
      if (c && !recorded.has(id)) consume(c);
    }
  }
  const played = new Set(state.memory.playedCardIds);
  const result = exposed.filter(c => {
    const face = faceOf(c), count = known.get(face) ?? 0;
    if (played.has(c.id) || count <= 0) return false;
    known.set(face, count - 1);
    return true;
  });
  knownRemaining.set(state, result);
  return result;
}

/**
 * 4-Player 2-Deck Dou Dizhu rank strength:
 * 3..14 (3..A) -> 3..14
 * 2 -> 15
 * Small Joker (15) -> 16
 * Big Joker (16) -> 17
 */
export function getDdzStrength(rank: Rank): number {
  if (rank === 2) return 15;
  if (rank === 15) return 16;
  if (rank === 16) return 17;
  return rank;
}

export function ddzStrengthToLabel(str: number): string {
  if (str === 15) return '2';
  if (str === 16) return '小王';
  if (str === 17) return '大王';
  return RANK_LABELS[str as Rank] ?? String(str);
}

export function canDdzBeat(challenger: DdzCombo, target: DdzCombo | null): boolean {
  if (!target) return true;
  if (challenger.bombPower > 0 || target.bombPower > 0) {
    if (challenger.bombPower !== target.bombPower) {
      return challenger.bombPower > target.bombPower;
    }
    return challenger.mainValue > target.mainValue;
  }
  return (
    challenger.type === target.type &&
    challenger.chainLength === target.chainLength &&
    challenger.cardCount === target.cardCount &&
    challenger.mainValue > target.mainValue
  );
}

function isConsecutive(sortedAsc: number[]): boolean {
  for (let i = 1; i < sortedAsc.length; i++) {
    if (sortedAsc[i] !== sortedAsc[i - 1] + 1) return false;
  }
  return true;
}

/**
 * Analyzes an arbitrary selection of cards in 4-Player 2-Deck Dou Dizhu.
 * Supports 4..8-card bombs and Four-Joker 天王炸 (2 Small + 2 Big Jokers).
 */
export function analyzeDdzCombo(cards: readonly Card[]): DdzCombo | null {
  const n = cards.length;
  if (n === 0) return null;

  const counts = new Map<number, number>();
  for (const c of cards) {
    const s = getDdzStrength(c.rank);
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }

  const entries = Array.from(counts.entries()).sort((a, b) => a[0] - b[0]);
  const byCount = (cnt: number) => entries.filter(([, c]) => c === cnt).map(([v]) => v);
  const byMinCount = (cnt: number) => entries.filter(([, c]) => c >= cnt).map(([v]) => v);
  const hasJoker = counts.has(16) || counts.has(17);

  // 1. Single
  if (n === 1) {
    const v = entries[0][0];
    return {
      type: 'single',
      mainValue: v,
      chainLength: 1,
      bombPower: 0,
      cardCount: 1,
      cards: cards.slice(),
      label: `单张 ${ddzStrengthToLabel(v)}`,
    };
  }

  // 2. Pair (includes pair of Small Jokers or pair of Big Jokers in 2-deck Dou Dizhu)
  if (n === 2) {
    if (entries.length === 1) {
      const v = entries[0][0];
      return {
        type: 'pair',
        mainValue: v,
        chainLength: 1,
        bombPower: 0,
        cardCount: 2,
        cards: cards.slice(),
        label: `对子 ${ddzStrengthToLabel(v)}`,
      };
    }
    return null;
  }

  // 3. Triple (non-joker)
  if (n === 3 && entries.length === 1 && !hasJoker) {
    const v = entries[0][0];
    return {
      type: 'triple',
      mainValue: v,
      chainLength: 1,
      bombPower: 0,
      cardCount: 3,
      cards: cards.slice(),
      label: `三张 ${ddzStrengthToLabel(v)}`,
    };
  }

  // 4. Four-Joker 天王炸 (2 Small + 2 Big Jokers)
  if (n === 4 && counts.get(16) === 2 && counts.get(17) === 2) {
    return {
      type: 'rocket',
      mainValue: 99,
      chainLength: 1,
      bombPower: 99,
      cardCount: 4,
      cards: cards.slice(),
      label: '天王炸 · 四王',
    };
  }

  // 5. Multi-Card Bomb (4..8 of a kind, non-joker)
  if (n >= 4 && n <= 8 && entries.length === 1 && !hasJoker) {
    const v = entries[0][0];
    return {
      type: 'bomb',
      mainValue: v,
      chainLength: 1,
      bombPower: n,
      cardCount: n,
      cards: cards.slice(),
      label: `${n}张 ${ddzStrengthToLabel(v)} 炸弹`,
    };
  }

  // 6. Triple + 1
  if (n === 4) {
    const triples = byCount(3);
    if (triples.length === 1 && triples[0] <= 15) {
      const v = triples[0];
      return {
        type: 'triple_one',
        mainValue: v,
        chainLength: 1,
        bombPower: 0,
        cardCount: 4,
        cards: cards.slice(),
        label: `三带一 · ${ddzStrengthToLabel(v)}`,
      };
    }
    return null;
  }

  // 7. Triple + Pair
  if (n === 5) {
    const triples = byCount(3);
    const pairs = byCount(2);
    if (triples.length === 1 && pairs.length === 1 && triples[0] <= 15) {
      return {
        type: 'triple_pair',
        mainValue: triples[0],
        chainLength: 1,
        bombPower: 0,
        cardCount: 5,
        cards: cards.slice(),
        label: `三带二 · ${ddzStrengthToLabel(triples[0])}`,
      };
    }
  }

  // 8. Straight (5..12 consecutive singles, 3..A)
  if (n >= 5 && entries.length === n) {
    const vals = entries.map(([v]) => v);
    if (vals[vals.length - 1] <= 14 && isConsecutive(vals)) {
      return {
        type: 'straight',
        mainValue: vals[vals.length - 1],
        chainLength: n,
        bombPower: 0,
        cardCount: n,
        cards: cards.slice(),
        label: `顺子 ${ddzStrengthToLabel(vals[0])}-${ddzStrengthToLabel(vals[vals.length - 1])}`,
      };
    }
  }

  // 9. Double Straight (连对: 3+ consecutive pairs, 3..A)
  if (n >= 6 && n % 2 === 0) {
    const pairs = byCount(2);
    if (pairs.length === n / 2 && pairs[pairs.length - 1] <= 14 && isConsecutive(pairs)) {
      return {
        type: 'double_straight',
        mainValue: pairs[pairs.length - 1],
        chainLength: pairs.length,
        bombPower: 0,
        cardCount: n,
        cards: cards.slice(),
        label: `连对 ${ddzStrengthToLabel(pairs[0])}-${ddzStrengthToLabel(pairs[pairs.length - 1])}`,
      };
    }
  }

  // 10. Four + 2 singles (6 cards) or Four + 2 pairs (8 cards)
  const fours = byCount(4);
  if (fours.length === 1 && n === 6 && fours[0] <= 15) {
    return {
      type: 'four_two_singles',
      mainValue: fours[0],
      chainLength: 1,
      bombPower: 0,
      cardCount: 6,
      cards: cards.slice(),
      label: `四带二 · ${ddzStrengthToLabel(fours[0])}`,
    };
  }
  if (fours.length === 1 && n === 8 && fours[0] <= 15) {
    const pairs = byCount(2);
    if (pairs.length === 2) {
      return {
        type: 'four_two_pairs',
        mainValue: fours[0],
        chainLength: 1,
        bombPower: 0,
        cardCount: 8,
        cards: cards.slice(),
        label: `四带两对 · ${ddzStrengthToLabel(fours[0])}`,
      };
    }
  }

  // 11. Airplanes (pure, +singles, +pairs)
  const triCandidates = byMinCount(3).filter((v) => v <= 14);
  if (triCandidates.length >= 2) {
    if (n % 3 === 0) {
      const k = n / 3;
      const exactTris = byCount(3).filter((v) => v <= 14);
      if (exactTris.length === k && isConsecutive(exactTris)) {
        return {
          type: 'airplane',
          mainValue: exactTris[exactTris.length - 1],
          chainLength: k,
          bombPower: 0,
          cardCount: n,
          cards: cards.slice(),
          label: `飞机 ${ddzStrengthToLabel(exactTris[0])}-${ddzStrengthToLabel(exactTris[k - 1])}`,
        };
      }
    }

    if (n % 4 === 0) {
      const k = n / 4;
      for (let i = triCandidates.length - k; i >= 0; i--) {
        const slice = triCandidates.slice(i, i + k);
        if (slice.length === k && isConsecutive(slice)) {
          return {
            type: 'airplane_singles',
            mainValue: slice[k - 1],
            chainLength: k,
            bombPower: 0,
            cardCount: n,
            cards: cards.slice(),
            label: `飞机带翅膀 · ${ddzStrengthToLabel(slice[0])}-${ddzStrengthToLabel(slice[k - 1])}`,
          };
        }
      }
    }

    if (n % 5 === 0) {
      const k = n / 5;
      const exactTris = byCount(3).filter((v) => v <= 14);
      if (exactTris.length >= k) {
        for (let i = exactTris.length - k; i >= 0; i--) {
          const slice = exactTris.slice(i, i + k);
          if (!isConsecutive(slice)) continue;
          const triSet = new Set(slice);
          let pairSlots = 0;
          let validWings = true;
          for (const [v, cnt] of entries) {
            if (triSet.has(v)) continue;
            if (cnt === 2) pairSlots += 1;
            else if (cnt === 4) pairSlots += 2;
            else {
              validWings = false;
              break;
            }
          }
          if (validWings && pairSlots === k) {
            return {
              type: 'airplane_pairs',
              mainValue: slice[k - 1],
              chainLength: k,
              bombPower: 0,
              cardCount: n,
              cards: cards.slice(),
              label: `飞机带对 · ${ddzStrengthToLabel(slice[0])}-${ddzStrengthToLabel(slice[k - 1])}`,
            };
          }
        }
      }
    }
  }

  return null;
}

export function sortDdzHand(cards: readonly Card[], mode: 'rank' | 'suit' = 'rank'): Card[] {
  const suitOrder: Record<Suit, number> = { joker: 5, spade: 4, heart: 3, club: 2, diamond: 1 };
  return cards.slice().sort((a, b) => {
    if (mode === 'suit') {
      if (suitOrder[a.suit] !== suitOrder[b.suit]) return suitOrder[b.suit] - suitOrder[a.suit];
      return getDdzStrength(b.rank) - getDdzStrength(a.rank);
    }
    const sa = getDdzStrength(a.rank);
    const sb = getDdzStrength(b.rank);
    if (sa !== sb) return sb - sa;
    if (suitOrder[a.suit] !== suitOrder[b.suit]) return suitOrder[b.suit] - suitOrder[a.suit];
    return a.id.localeCompare(b.id);
  });
}

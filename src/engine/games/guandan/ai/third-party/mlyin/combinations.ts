import {
  Card,
  CardRank,
  Combo,
  ComboType,
  LevelRank,
  PAGAT_MAIN_RULES,
  RulesConfig,
  Suit,
  WildAssignment,
} from './types.js';
import {
  formatRank,
  isJoker,
  isWildCard,
  levelOrderValue,
  SUIT_SYMBOLS,
  SUITS,
} from './rules.js';

export const BOMB_TIER: Record<ComboType, number> = {
  SINGLE: 0,
  PAIR: 0,
  TRIPLE: 0,
  FULL_HOUSE: 0,
  STRAIGHT: 0,
  TUBE: 0,
  PLATE: 0,
  BOMB_4: 1,
  BOMB_5: 2,
  STRAIGHT_FLUSH: 3,
  BOMB_6: 4,
  BOMB_7: 5,
  BOMB_8: 6,
  BOMB_9: 7,
  BOMB_10: 8,
  FOUR_JOKERS: 9,
};

export function isBombType(type: ComboType): boolean {
  return BOMB_TIER[type] > 0;
}

/** Check if `candidate` legally beats `target` per Pagat rules */
export function canBeat(candidate: Combo, target: Combo | null): boolean {
  if (!target) return true;
  if (candidate.bombTier > 0) {
    if (target.bombTier === 0) return true;
    if (candidate.bombTier !== target.bombTier) {
      return candidate.bombTier > target.bombTier;
    }
    return candidate.primaryRank > target.primaryRank;
  }
  if (target.bombTier > 0) return false;
  if (candidate.type !== target.type) return false;
  return candidate.primaryRank > target.primaryRank;
}

/** Check whether a combo consists entirely of Aces (Pagat Level A demotion rule) */
export function isAllAcesCombo(combo: Combo): boolean {
  const validTypes: ComboType[] = [
    'SINGLE', 'PAIR', 'TRIPLE',
    'BOMB_4', 'BOMB_5', 'BOMB_6', 'BOMB_7', 'BOMB_8', 'BOMB_9', 'BOMB_10',
  ];
  return validTypes.includes(combo.type) && combo.declaredRank === 14;
}

function makeSequenceWindows(
  length: number,
  acesHighOnly: boolean
): { ranks: CardRank[]; topRank: number }[] {
  const windows: { ranks: CardRank[]; topRank: number }[] = [];
  if (!acesHighOnly) {
    const low: CardRank[] = [14];
    for (let r = 2; r < 2 + length - 1; r++) low.push(r as CardRank);
    windows.push({ ranks: low, topRank: low[low.length - 1] });
  }
  for (let start = 2; start <= 15 - length; start++) {
    const seq: CardRank[] = [];
    for (let i = 0; i < length; i++) seq.push((start + i) as CardRank);
    windows.push({ ranks: seq, topRank: seq[seq.length - 1] });
  }
  return windows;
}

function buildComboLabel(
  type: ComboType,
  declaredRank: number,
  secondaryRank?: number,
  flushSuit?: Suit
): string {
  const rName = formatRank(declaredRank);
  switch (type) {
    case 'SINGLE':
      return `Single ${rName}`;
    case 'PAIR':
      return `Pair ${rName}${rName}`;
    case 'TRIPLE':
      return `Triple ${rName}${rName}${rName}`;
    case 'FULL_HOUSE':
      return `Full House ${rName}s over ${formatRank(secondaryRank ?? 2)}s`;
    case 'STRAIGHT': {
      const low = declaredRank === 5 ? 'A' : formatRank(declaredRank - 4);
      return `Straight ${low}–${rName}`;
    }
    case 'TUBE': {
      const low = declaredRank === 3 ? 'A' : formatRank(declaredRank - 2);
      return `Tube ${low}–${rName}`;
    }
    case 'PLATE': {
      const low = declaredRank === 2 ? 'A' : formatRank(declaredRank - 1);
      return `Plate ${low}–${rName}`;
    }
    case 'STRAIGHT_FLUSH': {
      const low = declaredRank === 5 ? 'A' : formatRank(declaredRank - 4);
      const sym = flushSuit ? SUIT_SYMBOLS[flushSuit] : '';
      return `Straight Flush ${low}–${rName}${sym}`;
    }
    case 'FOUR_JOKERS':
      return 'Four-Joker Bomb';
    default: {
      const sz = Number(type.split('_')[1]);
      return `${sz}-Bomb of ${rName}s`;
    }
  }
}

/**
 * Classify a selected array of cards into ALL legal Pagat interpretations.
 * Handles 0, 1, or 2 Heart level wild cards, returning every distinct legal declaration
 * (e.g. 4♥ 4♥ 8 8 9 9 at level 4 -> Tube 778899, Tube 8899TT, Plate 888999).
 */
export function classifyCards(
  cards: Card[],
  level: LevelRank,
  rules: RulesConfig = PAGAT_MAIN_RULES
): Combo[] {
  const n = cards.length;
  if (n === 0 || n > 10) return [];

  const wilds = cards.filter((c) => isWildCard(c, level));
  const naturals = cards.filter((c) => !isWildCard(c, level));

  // Optional Pagat variant: strictWildAsSelf
  // If cards without treating wilds as wild form a valid combo, wilds must stand for themselves.
  if (rules.strictWildAsSelf && wilds.length > 0) {
    const asSelf = classifyInternal(cards, [], cards, level, rules);
    if (asSelf.length > 0) return asSelf;
  }

  return classifyInternal(cards, wilds, naturals, level, rules);
}

function classifyInternal(
  cards: Card[],
  wilds: Card[],
  naturals: Card[],
  level: LevelRank,
  rules: RulesConfig
): Combo[] {
  const n = cards.length;
  const wCount = wilds.length;
  const results: Combo[] = [];
  const hasJoker = naturals.some(isJoker);

  // 1. SINGLE
  if (n === 1) {
    const c = cards[0];
    const r = isWildCard(c, level) ? level : c.rank;
    results.push({
      type: 'SINGLE',
      cards,
      primaryRank: levelOrderValue(r, level),
      declaredRank: r,
      bombTier: 0,
      wildAssignments: [],
      label: buildComboLabel('SINGLE', r),
    });
    return results;
  }

  // 2. PAIR
  if (n === 2) {
    if (wCount === 2) {
      results.push({
        type: 'PAIR',
        cards,
        primaryRank: levelOrderValue(level, level),
        declaredRank: level,
        bombTier: 0,
        wildAssignments: wilds.map((w) => ({ cardId: w.id, asRank: level })),
        label: buildComboLabel('PAIR', level),
      });
    } else if (wCount === 1) {
      if (!hasJoker) {
        const r = naturals[0].rank;
        results.push({
          type: 'PAIR',
          cards,
          primaryRank: levelOrderValue(r, level),
          declaredRank: r,
          bombTier: 0,
          wildAssignments: [{ cardId: wilds[0].id, asRank: r }],
          label: buildComboLabel('PAIR', r),
        });
      }
    } else if (naturals[0].rank === naturals[1].rank) {
      const r = naturals[0].rank;
      results.push({
        type: 'PAIR',
        cards,
        primaryRank: levelOrderValue(r, level),
        declaredRank: r,
        bombTier: 0,
        wildAssignments: [],
        label: buildComboLabel('PAIR', r),
      });
    }
    return results;
  }

  // 3. TRIPLE
  if (n === 3) {
    if (!hasJoker && naturals.length > 0) {
      const r = naturals[0].rank;
      if (naturals.every((c) => c.rank === r)) {
        results.push({
          type: 'TRIPLE',
          cards,
          primaryRank: levelOrderValue(r, level),
          declaredRank: r,
          bombTier: 0,
          wildAssignments: wilds.map((w) => ({ cardId: w.id, asRank: r })),
          label: buildComboLabel('TRIPLE', r),
        });
      }
    }
    return results;
  }

  // 4. FOUR_JOKERS or BOMB_4
  if (n === 4) {
    if (wCount === 0) {
      const bj = naturals.filter((c) => c.rank === 15).length;
      const rj = naturals.filter((c) => c.rank === 16).length;
      if (bj === 2 && rj === 2) {
        results.push({
          type: 'FOUR_JOKERS',
          cards,
          primaryRank: 16,
          declaredRank: 16,
          bombTier: BOMB_TIER.FOUR_JOKERS,
          wildAssignments: [],
          label: buildComboLabel('FOUR_JOKERS', 16),
        });
        return results;
      }
    }
    if (!hasJoker && naturals.length > 0) {
      const r = naturals[0].rank;
      if (naturals.every((c) => c.rank === r)) {
        results.push({
          type: 'BOMB_4',
          cards,
          primaryRank: levelOrderValue(r, level),
          declaredRank: r,
          bombTier: BOMB_TIER.BOMB_4,
          wildAssignments: wilds.map((w) => ({ cardId: w.id, asRank: r })),
          label: buildComboLabel('BOMB_4', r),
        });
      }
    }
    return results;
  }

  // 5. BOMB_5, FULL_HOUSE, STRAIGHT, STRAIGHT_FLUSH
  if (n === 5) {
    // 5a. BOMB_5
    if (!hasJoker && naturals.length > 0) {
      const r = naturals[0].rank;
      if (naturals.every((c) => c.rank === r)) {
        results.push({
          type: 'BOMB_5',
          cards,
          primaryRank: levelOrderValue(r, level),
          declaredRank: r,
          bombTier: BOMB_TIER.BOMB_5,
          wildAssignments: wilds.map((w) => ({ cardId: w.id, asRank: r })),
          label: buildComboLabel('BOMB_5', r),
        });
      }
    }

    // 5b. FULL_HOUSE (triple + pair, different ranks; triple cannot be jokers; pair may be BJ+BJ or RJ+RJ)
    const rankCounts = new Map<CardRank, number>();
    for (const c of naturals) {
      rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
    }
    const distinctRanks = Array.from(rankCounts.keys());
    if (distinctRanks.length === 2) {
      const [rA, rB] = distinctRanks;
      const cA = rankCounts.get(rA)!;
      const cB = rankCounts.get(rB)!;
      // Try rA as triple, rB as pair
      if (rA <= 14 && cA <= 3 && cB <= 2 && !(rB >= 15 && cB < 2)) {
        const needA = 3 - cA;
        const needB = 2 - cB;
        if (needA + needB === wCount) {
          const wa: WildAssignment[] = [];
          let wi = 0;
          for (let i = 0; i < needA; i++) wa.push({ cardId: wilds[wi++].id, asRank: rA });
          for (let i = 0; i < needB; i++) wa.push({ cardId: wilds[wi++].id, asRank: rB });
          results.push({
            type: 'FULL_HOUSE',
            cards,
            primaryRank: levelOrderValue(rA, level),
            declaredRank: rA,
            secondaryRank: rB,
            bombTier: 0,
            wildAssignments: wa,
            label: buildComboLabel('FULL_HOUSE', rA, rB),
          });
        }
      }
      // Try rB as triple, rA as pair
      if (rB <= 14 && cB <= 3 && cA <= 2 && !(rA >= 15 && cA < 2)) {
        const needB = 3 - cB;
        const needA = 2 - cA;
        if (needA + needB === wCount) {
          const wa: WildAssignment[] = [];
          let wi = 0;
          for (let i = 0; i < needB; i++) wa.push({ cardId: wilds[wi++].id, asRank: rB });
          for (let i = 0; i < needA; i++) wa.push({ cardId: wilds[wi++].id, asRank: rA });
          results.push({
            type: 'FULL_HOUSE',
            cards,
            primaryRank: levelOrderValue(rB, level),
            declaredRank: rB,
            secondaryRank: rA,
            bombTier: 0,
            wildAssignments: wa,
            label: buildComboLabel('FULL_HOUSE', rB, rA),
          });
        }
      }
    } else if (distinctRanks.length === 1 && wCount === 2) {
      // 3 naturals of rank rA + 2 wilds -> can be FULL_HOUSE (rA triple + level pair), in addition to BOMB_5 above
      const rA = distinctRanks[0];
      if (rA <= 14) {
        const pairRank: CardRank = rA === level ? (rA === 2 ? 3 : 2) : level;
        results.push({
          type: 'FULL_HOUSE',
          cards,
          primaryRank: levelOrderValue(rA, level),
          declaredRank: rA,
          secondaryRank: pairRank,
          bombTier: 0,
          wildAssignments: wilds.map((w) => ({ cardId: w.id, asRank: pairRank })),
          label: buildComboLabel('FULL_HOUSE', rA, pairRank),
        });
      }
    }

    // 5c. STRAIGHT & STRAIGHT_FLUSH
    if (!hasJoker) {
      const natRanks = new Set<CardRank>();
      let duplicateNaturalRank = false;
      for (const c of naturals) {
        if (natRanks.has(c.rank)) {
          duplicateNaturalRank = true;
          break;
        }
        natRanks.add(c.rank);
      }
      if (!duplicateNaturalRank) {
        const natSuits = new Set(naturals.map((c) => c.suit));
        const allNaturalsSameSuit = natSuits.size <= 1;
        const flushSuit: Suit = allNaturalsSameSuit
          ? (naturals[0]?.suit ?? 'H')
          : 'S';

        for (const win of makeSequenceWindows(5, rules.acesHighOnly)) {
          const winSet = new Set(win.ranks);
          let allInWin = true;
          for (const r of natRanks) {
            if (!winSet.has(r)) {
              allInWin = false;
              break;
            }
          }
          if (!allInWin) continue;

          const missingRanks = win.ranks.filter((r) => !natRanks.has(r));
          if (missingRanks.length !== wCount) continue;

          if (allNaturalsSameSuit) {
            // Straight Flush!
            const sfWa: WildAssignment[] = wilds.map((w, idx) => ({
              cardId: w.id,
              asRank: missingRanks[idx],
              asSuit: flushSuit,
            }));
            results.push({
              type: 'STRAIGHT_FLUSH',
              cards,
              primaryRank: win.topRank,
              declaredRank: win.topRank,
              flushSuit,
              bombTier: BOMB_TIER.STRAIGHT_FLUSH,
              wildAssignments: sfWa,
              label: buildComboLabel('STRAIGHT_FLUSH', win.topRank, undefined, flushSuit),
            });
          }

          // Ordinary Straight: valid if naturals are NOT all same suit, OR if wild >= 1 (wild can declare a different suit)
          if (!allNaturalsSameSuit || wCount > 0) {
            const diffSuit: Suit = flushSuit === 'S' ? 'D' : 'S';
            const stWa: WildAssignment[] = wilds.map((w, idx) => ({
              cardId: w.id,
              asRank: missingRanks[idx],
              asSuit: diffSuit,
            }));
            results.push({
              type: 'STRAIGHT',
              cards,
              primaryRank: win.topRank,
              declaredRank: win.topRank,
              bombTier: 0,
              wildAssignments: stWa,
              label: buildComboLabel('STRAIGHT', win.topRank),
            });
          }
        }
      }
    }

    return sortInterpretations(results);
  }

  // 6. BOMB_6, TUBE, PLATE
  if (n === 6) {
    if (!hasJoker && naturals.length > 0) {
      // 6a. BOMB_6
      const r0 = naturals[0].rank;
      if (naturals.every((c) => c.rank === r0)) {
        results.push({
          type: 'BOMB_6',
          cards,
          primaryRank: levelOrderValue(r0, level),
          declaredRank: r0,
          bombTier: BOMB_TIER.BOMB_6,
          wildAssignments: wilds.map((w) => ({ cardId: w.id, asRank: r0 })),
          label: buildComboLabel('BOMB_6', r0),
        });
      }

      const rankCounts = new Map<CardRank, number>();
      for (const c of naturals) {
        rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
      }

      // 6b. TUBE (3 consecutive pairs)
      for (const win of makeSequenceWindows(3, rules.acesHighOnly)) {
        const winSet = new Set(win.ranks);
        let ok = true;
        for (const [r, cnt] of rankCounts) {
          if (!winSet.has(r) || cnt > 2) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        const wa: WildAssignment[] = [];
        let wi = 0;
        for (const r of win.ranks) {
          const need = 2 - (rankCounts.get(r) ?? 0);
          for (let k = 0; k < need; k++) {
            wa.push({ cardId: wilds[wi++].id, asRank: r });
          }
        }
        if (wi === wCount) {
          results.push({
            type: 'TUBE',
            cards,
            primaryRank: win.topRank,
            declaredRank: win.topRank,
            bombTier: 0,
            wildAssignments: wa,
            label: buildComboLabel('TUBE', win.topRank),
          });
        }
      }

      // 6c. PLATE (2 consecutive triples)
      for (const win of makeSequenceWindows(2, rules.acesHighOnly)) {
        const winSet = new Set(win.ranks);
        let ok = true;
        for (const [r, cnt] of rankCounts) {
          if (!winSet.has(r) || cnt > 3) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        const wa: WildAssignment[] = [];
        let wi = 0;
        for (const r of win.ranks) {
          const need = 3 - (rankCounts.get(r) ?? 0);
          for (let k = 0; k < need; k++) {
            wa.push({ cardId: wilds[wi++].id, asRank: r });
          }
        }
        if (wi === wCount) {
          results.push({
            type: 'PLATE',
            cards,
            primaryRank: win.topRank,
            declaredRank: win.topRank,
            bombTier: 0,
            wildAssignments: wa,
            label: buildComboLabel('PLATE', win.topRank),
          });
        }
      }
    }
    return sortInterpretations(results);
  }

  // 7..10: BOMB_7 .. BOMB_10
  if (n >= 7 && n <= rules.maxBombSize) {
    if (!hasJoker && naturals.length > 0) {
      const r0 = naturals[0].rank;
      if (naturals.every((c) => c.rank === r0)) {
        const bType = `BOMB_${n}` as ComboType;
        results.push({
          type: bType,
          cards,
          primaryRank: levelOrderValue(r0, level),
          declaredRank: r0,
          bombTier: BOMB_TIER[bType],
          wildAssignments: wilds.map((w) => ({ cardId: w.id, asRank: r0 })),
          label: buildComboLabel(bType, r0),
        });
      }
    }
    return results;
  }

  return results;
}

/** Sort multiple interpretations strongest-first (bombs first, then higher primary rank) */
function sortInterpretations(combos: Combo[]): Combo[] {
  return combos.sort((a, b) => {
    if (a.bombTier !== b.bombTier) return b.bombTier - a.bombTier;
    if (a.primaryRank !== b.primaryRank) return b.primaryRank - a.primaryRank;
    return a.type.localeCompare(b.type);
  });
}

/**
 * Pick `count` non-wild cards of `rank` from `hand` while trying to spare cards
 * that belong to strong same-suit straight-flush runs.
 */
function pickNaturalCopies(
  rankCards: Card[],
  count: number,
  flushScoreByCardId: Map<number, number>
): Card[] {
  if (rankCards.length <= count) return rankCards.slice(0, count);
  return rankCards
    .slice()
    .sort((a, b) => (flushScoreByCardId.get(a.id) ?? 0) - (flushScoreByCardId.get(b.id) ?? 0))
    .slice(0, count);
}

/** Score each card by how many same-suit cards it has within +-4 natural ranks (to preserve straight flushes) */
function computeFlushAffinity(naturals: Card[]): Map<number, number> {
  const bySuitRank = new Map<string, number>();
  for (const c of naturals) {
    if (c.rank <= 14) {
      const k = `${c.suit}:${c.rank}`;
      bySuitRank.set(k, (bySuitRank.get(k) ?? 0) + 1);
    }
  }
  const scores = new Map<number, number>();
  for (const c of naturals) {
    if (c.rank > 14) {
      scores.set(c.id, 0);
      continue;
    }
    let neighbors = 0;
    for (let d = -4; d <= 4; d++) {
      if (d === 0) continue;
      let nr = c.rank + d;
      if (nr === 1) nr = 14;
      if (nr >= 2 && nr <= 14 && bySuitRank.has(`${c.suit}:${nr}`)) {
        neighbors++;
      }
    }
    scores.set(c.id, neighbors);
  }
  return scores;
}

/**
 * Generate all strategically distinct legal moves from `hand` that beat `target`
 * (or all legal leading moves when `target === null`).
 * Deduplicates trivial suit/copy permutations while preserving ALL combo types,
 * ranks, bombs, straight flushes, and wildcard uses.
 */
export function generateLegalMoves(
  hand: Card[],
  target: Combo | null,
  level: LevelRank,
  rules: RulesConfig = PAGAT_MAIN_RULES
): Combo[] {
  if (hand.length === 0) return [];

  const wilds = hand.filter((c) => isWildCard(c, level));
  const naturals = hand.filter((c) => !isWildCard(c, level));
  const wCount = wilds.length;
  const flushAffinity = computeFlushAffinity(naturals);

  const byRank = new Map<CardRank, Card[]>();
  for (const c of naturals) {
    const arr = byRank.get(c.rank);
    if (arr) arr.push(c);
    else byRank.set(c.rank, [c]);
  }

  const moves: Combo[] = [];
  const seenKey = new Set<string>();

  const addMove = (combo: Combo) => {
    if (!canBeat(combo, target)) return;
    // Key by type + primaryRank + secondaryRank + wildCount + bombTier (plus flushSuit for SF)
    const wildUsed = combo.cards.filter((c) => isWildCard(c, level)).length;
    const key = `${combo.type}|${combo.primaryRank}|${combo.secondaryRank ?? ''}|${combo.flushSuit ?? ''}|w${wildUsed}`;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      moves.push(combo);
    }
  };

  const wantOrdinary = (t: ComboType) => target === null || (target.bombTier === 0 && target.type === t);

  // --- ORDINARY COMBOS ---

  // 1. SINGLE
  if (wantOrdinary('SINGLE')) {
    for (const [r, cards] of byRank) {
      const picked = pickNaturalCopies(cards, 1, flushAffinity);
      addMove({
        type: 'SINGLE',
        cards: picked,
        primaryRank: levelOrderValue(r, level),
        declaredRank: r,
        bombTier: 0,
        wildAssignments: [],
        label: buildComboLabel('SINGLE', r),
      });
    }
    if (wCount > 0 && !byRank.has(level)) {
      addMove({
        type: 'SINGLE',
        cards: [wilds[0]],
        primaryRank: levelOrderValue(level, level),
        declaredRank: level,
        bombTier: 0,
        wildAssignments: [],
        label: buildComboLabel('SINGLE', level),
      });
    }
  }

  // 2. PAIR
  if (wantOrdinary('PAIR')) {
    for (const [r, cards] of byRank) {
      if (cards.length >= 2) {
        const picked = pickNaturalCopies(cards, 2, flushAffinity);
        addMove({
          type: 'PAIR',
          cards: picked,
          primaryRank: levelOrderValue(r, level),
          declaredRank: r,
          bombTier: 0,
          wildAssignments: [],
          label: buildComboLabel('PAIR', r),
        });
      } else if (cards.length === 1 && wCount >= 1 && r <= 14) {
        addMove({
          type: 'PAIR',
          cards: [cards[0], wilds[0]],
          primaryRank: levelOrderValue(r, level),
          declaredRank: r,
          bombTier: 0,
          wildAssignments: [{ cardId: wilds[0].id, asRank: r }],
          label: buildComboLabel('PAIR', r),
        });
      }
    }
    if (wCount === 2) {
      addMove({
        type: 'PAIR',
        cards: [wilds[0], wilds[1]],
        primaryRank: levelOrderValue(level, level),
        declaredRank: level,
        bombTier: 0,
        wildAssignments: wilds.map((w) => ({ cardId: w.id, asRank: level })),
        label: buildComboLabel('PAIR', level),
      });
    }
  }

  // 3. TRIPLE
  if (wantOrdinary('TRIPLE')) {
    for (const [r, cards] of byRank) {
      if (r > 14) continue;
      const need = Math.max(0, 3 - cards.length);
      if (need <= wCount) {
        const picked = [
          ...pickNaturalCopies(cards, Math.min(3, cards.length), flushAffinity),
          ...wilds.slice(0, need),
        ];
        addMove({
          type: 'TRIPLE',
          cards: picked,
          primaryRank: levelOrderValue(r, level),
          declaredRank: r,
          bombTier: 0,
          wildAssignments: wilds.slice(0, need).map((w) => ({ cardId: w.id, asRank: r })),
          label: buildComboLabel('TRIPLE', r),
        });
      }
    }
  }

  // 4. FULL_HOUSE
  if (wantOrdinary('FULL_HOUSE')) {
    // Collect candidate triples and candidate pairs
    const tripleCandidates: { rank: CardRank; natCount: number; wildNeed: number }[] = [];
    const pairCandidates: { rank: CardRank; natCount: number; wildNeed: number }[] = [];

    for (const [r, cards] of byRank) {
      if (r <= 14) {
        const needT = Math.max(0, 3 - cards.length);
        if (needT <= wCount) {
          tripleCandidates.push({ rank: r, natCount: Math.min(3, cards.length), wildNeed: needT });
        }
      }
      const needP = Math.max(0, 2 - cards.length);
      if (needP === 0 || (needP <= wCount && r <= 14)) {
        pairCandidates.push({ rank: r, natCount: Math.min(2, cards.length), wildNeed: needP });
      }
    }
    // Sort pair candidates ascending by levelOrderValue so we keep best low pairs + limit explosion
    pairCandidates.sort(
      (a, b) =>
        a.wildNeed - b.wildNeed ||
        levelOrderValue(a.rank, level) - levelOrderValue(b.rank, level)
    );

    for (const tr of tripleCandidates) {
      const trVal = levelOrderValue(tr.rank, level);
      if (target && target.type === 'FULL_HOUSE' && trVal <= target.primaryRank) continue;

      let pairsAddedForTriple = 0;
      for (const pr of pairCandidates) {
        if (pr.rank === tr.rank) continue;
        if (tr.wildNeed + pr.wildNeed > wCount) continue;
        // Prefer natural pairs (no wild waste on pair unless few choices)
        if (pr.wildNeed > 0 && pairsAddedForTriple >= 2) continue;

        const tCards = pickNaturalCopies(byRank.get(tr.rank)!, tr.natCount, flushAffinity);
        const pCards = pickNaturalCopies(byRank.get(pr.rank)!, pr.natCount, flushAffinity);
        const usedWilds = wilds.slice(0, tr.wildNeed + pr.wildNeed);
        const wa: WildAssignment[] = [];
        for (let i = 0; i < tr.wildNeed; i++) {
          wa.push({ cardId: usedWilds[i].id, asRank: tr.rank });
        }
        for (let i = 0; i < pr.wildNeed; i++) {
          wa.push({ cardId: usedWilds[tr.wildNeed + i].id, asRank: pr.rank });
        }
        addMove({
          type: 'FULL_HOUSE',
          cards: [...tCards, ...pCards, ...usedWilds],
          primaryRank: trVal,
          declaredRank: tr.rank,
          secondaryRank: pr.rank,
          bombTier: 0,
          wildAssignments: wa,
          label: buildComboLabel('FULL_HOUSE', tr.rank, pr.rank),
        });
        pairsAddedForTriple++;
        // Keep up to 4 cheapest pair attachments per triple to prevent combinatorial blowup in ML
        if (pairsAddedForTriple >= 4) break;
      }
    }
  }

  // 5. STRAIGHT (ordinary, 5 consecutive not all same suit)
  if (wantOrdinary('STRAIGHT')) {
    for (const win of makeSequenceWindows(5, rules.acesHighOnly)) {
      if (target && target.type === 'STRAIGHT' && win.topRank <= target.primaryRank) continue;
      const missing: CardRank[] = [];
      const present: CardRank[] = [];
      for (const r of win.ranks) {
        if ((byRank.get(r)?.length ?? 0) > 0) present.push(r);
        else missing.push(r);
      }
      if (missing.length > wCount) continue;

      // Pick 1 copy per present rank, ensuring NOT all same suit if wCount === 0
      const picked: Card[] = present.map((r) => pickNaturalCopies(byRank.get(r)!, 1, flushAffinity)[0]);
      if (missing.length === 0) {
        const suits = new Set(picked.map((c) => c.suit));
        if (suits.size === 1) {
          // Try swapping one card to a different suit so it's a Straight rather than Straight Flush
          let swapped = false;
          for (let i = 0; i < present.length; i++) {
            const alt = byRank.get(present[i])!.find((c) => c.suit !== picked[0].suit);
            if (alt) {
              picked[i] = alt;
              swapped = true;
              break;
            }
          }
          if (!swapped) continue; // Only exists as Straight Flush!
        }
      }
      const usedWilds = wilds.slice(0, missing.length);
      const wa: WildAssignment[] = usedWilds.map((w, idx) => ({
        cardId: w.id,
        asRank: missing[idx],
      }));
      addMove({
        type: 'STRAIGHT',
        cards: [...picked, ...usedWilds],
        primaryRank: win.topRank,
        declaredRank: win.topRank,
        bombTier: 0,
        wildAssignments: wa,
        label: buildComboLabel('STRAIGHT', win.topRank),
      });
    }
  }

  // 6. TUBE (3 consecutive pairs)
  if (wantOrdinary('TUBE')) {
    for (const win of makeSequenceWindows(3, rules.acesHighOnly)) {
      if (target && target.type === 'TUBE' && win.topRank <= target.primaryRank) continue;
      let wildNeed = 0;
      for (const r of win.ranks) {
        const have = Math.min(2, byRank.get(r)?.length ?? 0);
        wildNeed += 2 - have;
      }
      if (wildNeed > wCount) continue;
      const picked: Card[] = [];
      const wa: WildAssignment[] = [];
      let wi = 0;
      for (const r of win.ranks) {
        const list = byRank.get(r) ?? [];
        const take = Math.min(2, list.length);
        picked.push(...pickNaturalCopies(list, take, flushAffinity));
        for (let k = take; k < 2; k++) {
          const w = wilds[wi++];
          picked.push(w);
          wa.push({ cardId: w.id, asRank: r });
        }
      }
      addMove({
        type: 'TUBE',
        cards: picked,
        primaryRank: win.topRank,
        declaredRank: win.topRank,
        bombTier: 0,
        wildAssignments: wa,
        label: buildComboLabel('TUBE', win.topRank),
      });
    }
  }

  // 7. PLATE (2 consecutive triples)
  if (wantOrdinary('PLATE')) {
    for (const win of makeSequenceWindows(2, rules.acesHighOnly)) {
      if (target && target.type === 'PLATE' && win.topRank <= target.primaryRank) continue;
      let wildNeed = 0;
      for (const r of win.ranks) {
        const have = Math.min(3, byRank.get(r)?.length ?? 0);
        wildNeed += 3 - have;
      }
      if (wildNeed > wCount) continue;
      const picked: Card[] = [];
      const wa: WildAssignment[] = [];
      let wi = 0;
      for (const r of win.ranks) {
        const list = byRank.get(r) ?? [];
        const take = Math.min(3, list.length);
        picked.push(...pickNaturalCopies(list, take, flushAffinity));
        for (let k = take; k < 3; k++) {
          const w = wilds[wi++];
          picked.push(w);
          wa.push({ cardId: w.id, asRank: r });
        }
      }
      addMove({
        type: 'PLATE',
        cards: picked,
        primaryRank: win.topRank,
        declaredRank: win.topRank,
        bombTier: 0,
        wildAssignments: wa,
        label: buildComboLabel('PLATE', win.topRank),
      });
    }
  }

  // --- BOMBS (All 9 Pagat Tiers) ---

  // N-of-a-kind bombs (4..rules.maxBombSize)
  for (const [r, cards] of byRank) {
    if (r > 14) continue;
    const maxN = Math.min(rules.maxBombSize, cards.length + wCount);
    for (let sz = 4; sz <= maxN; sz++) {
      const bType = `BOMB_${sz}` as ComboType;
      const tier = BOMB_TIER[bType];
      if (target && target.bombTier > tier) continue;
      const pRank = levelOrderValue(r, level);
      if (target && target.bombTier === tier && pRank <= target.primaryRank) continue;

      const natTake = Math.min(sz, cards.length);
      const wildNeed = sz - natTake;
      const picked = [
        ...pickNaturalCopies(cards, natTake, flushAffinity),
        ...wilds.slice(0, wildNeed),
      ];
      addMove({
        type: bType,
        cards: picked,
        primaryRank: pRank,
        declaredRank: r,
        bombTier: tier,
        wildAssignments: wilds.slice(0, wildNeed).map((w) => ({ cardId: w.id, asRank: r })),
        label: buildComboLabel(bType, r),
      });
    }
  }

  // STRAIGHT_FLUSH (Bomb Tier 3)
  if (!target || target.bombTier <= BOMB_TIER.STRAIGHT_FLUSH) {
    for (const suit of SUITS) {
      const bySuitRank = new Map<CardRank, Card>();
      for (const c of naturals) {
        if (c.suit === suit && c.rank <= 14 && !bySuitRank.has(c.rank)) {
          bySuitRank.set(c.rank, c);
        }
      }
      for (const win of makeSequenceWindows(5, rules.acesHighOnly)) {
        if (
          target &&
          target.bombTier === BOMB_TIER.STRAIGHT_FLUSH &&
          win.topRank <= target.primaryRank
        ) {
          continue;
        }
        const picked: Card[] = [];
        const missing: CardRank[] = [];
        for (const r of win.ranks) {
          const found = bySuitRank.get(r);
          if (found) picked.push(found);
          else missing.push(r);
        }
        if (missing.length <= wCount) {
          const usedWilds = wilds.slice(0, missing.length);
          const wa: WildAssignment[] = usedWilds.map((w, idx) => ({
            cardId: w.id,
            asRank: missing[idx],
            asSuit: suit,
          }));
          addMove({
            type: 'STRAIGHT_FLUSH',
            cards: [...picked, ...usedWilds],
            primaryRank: win.topRank,
            declaredRank: win.topRank,
            flushSuit: suit,
            bombTier: BOMB_TIER.STRAIGHT_FLUSH,
            wildAssignments: wa,
            label: buildComboLabel('STRAIGHT_FLUSH', win.topRank, undefined, suit),
          });
        }
      }
    }
  }

  // FOUR_JOKERS (Bomb Tier 9)
  const bjs = byRank.get(15) ?? [];
  const rjs = byRank.get(16) ?? [];
  if (bjs.length === 2 && rjs.length === 2) {
    addMove({
      type: 'FOUR_JOKERS',
      cards: [...bjs, ...rjs],
      primaryRank: 16,
      declaredRank: 16,
      bombTier: BOMB_TIER.FOUR_JOKERS,
      wildAssignments: [],
      label: buildComboLabel('FOUR_JOKERS', 16),
    });
  }

  return moves;
}

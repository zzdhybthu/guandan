import { Card, Rank, Suit } from '../../core/types';
import { GameMove } from '../../core/registry';
import { BashifenState, EffectiveSuit } from './types';
import {
  analyzeBashifenPlay,
  canRuffLead,
  decomposeSameSuit,
  getBashifenOrderValue,
  getCardPoints,
  getEffectiveSuit,
  isLegalBashifenFollow,
  isTrumpCard,
} from './rules';

/**
 * Generates tactically complete legal candidate moves for Bashifen (burying 8 cards or trick play).
 */
export function generateBashifenMoves(state: BashifenState, seat: number): GameMove[] {
  // Burying phase: Banker chooses 8 cards to bury
  if (state.phase === 'burying') {
    if (seat !== state.bankerSeat) return [];
    const hand = state.hands[seat];
    if (hand.length <= 8) return [];
    const buryCandidates = generateSmartBuryCandidates(hand, state.currentLevel, state.trumpSuit);
    return buryCandidates.map((cards, idx) => ({
      type: 'bury',
      seat,
      cards,
      label: idx === 0 ? '稳健扣底（8张）' : `造绝门扣底方案 ${idx + 1}`,
    }));
  }

  if (state.phase !== 'playing' || state.currentTurnSeat !== seat) return [];
  const hand = state.hands[seat];
  if (hand.length === 0) return [];

  const level = state.currentLevel;
  const trump = state.trumpSuit;

  // Leading a trick
  if (state.currentTrick.length === 0) {
    return generateBashifenLeadMoves(hand, seat, level, trump);
  }

  // Following a trick
  return generateBashifenFollowMoves(state, hand, seat, level, trump);
}

function generateSmartBuryCandidates(hand: readonly Card[], level: Rank, trump: Suit | null): Card[][] {
  const nonTrump = hand.filter((c) => !isTrumpCard(c, level, trump));

  // Count non-trump suits and pair membership so we don't needlessly split Aces/pairs/tractors
  const bySuit = new Map<Suit, Card[]>();
  const exactCount = new Map<string, number>();
  for (const c of hand) {
    const k = `${c.suit}:${c.rank}`;
    exactCount.set(k, (exactCount.get(k) ?? 0) + 1);
  }
  for (const c of nonTrump) {
    const arr = bySuit.get(c.suit) ?? [];
    arr.push(c);
    bySuit.set(c.suit, arr);
  }

  const scoreForBury = (c: Card, opts?: { voidSuit?: Suit; allowSmallPoints?: boolean; keepPairs?: boolean }): number => {
    let s = 0;
    if (isTrumpCard(c, level, trump)) s += 240; // Never bury trumps unless forced
    if (c.rank === 14) s += 75; // Keep Aces!
    const pts = getCardPoints(c);
    s += pts * (opts?.allowSmallPoints ? 1.2 : 4.2);
    if (opts?.keepPairs && (exactCount.get(`${c.suit}:${c.rank}`) ?? 0) >= 2) {
      s += 28;
    }
    s += getBashifenOrderValue(c, level, trump) * 2;
    if (opts?.voidSuit && c.suit === opts.voidSuit) s -= 52;
    return s;
  };

  const candidates: Card[][] = [];
  const seen = new Set<string>();
  const addCandidate = (cards: Card[]) => {
    if (cards.length !== 8) return;
    const sig = cards.map((c) => c.id).sort().join(',');
    if (!seen.has(sig)) {
      seen.add(sig);
      candidates.push(cards);
    }
  };

  // Candidate 1: Lowest non-point non-trump cards (preserving pairs & Aces)
  addCandidate(
    hand.slice().sort((a, b) => scoreForBury(a, { keepPairs: true }) - scoreForBury(b, { keepPairs: true })).slice(0, 8),
  );

  // Candidate 2: Pure lowest non-point non-trump cards
  addCandidate(hand.slice().sort((a, b) => scoreForBury(a) - scoreForBury(b)).slice(0, 8));

  // Candidates 3..5: Void each viable short non-trump suit (length <= 8)
  const shortSuits = Array.from(bySuit.entries())
    .filter(([, arr]) => arr.length >= 1 && arr.length <= 8)
    .sort((a, b) => a[1].length - b[1].length);

  for (const [voidSuit] of shortSuits.slice(0, 3)) {
    addCandidate(
      hand
        .slice()
        .sort((a, b) => scoreForBury(a, { voidSuit, keepPairs: true }) - scoreForBury(b, { voidSuit, keepPairs: true }))
        .slice(0, 8),
    );
    addCandidate(
      hand
        .slice()
        .sort((a, b) => scoreForBury(a, { voidSuit, allowSmallPoints: true }) - scoreForBury(b, { voidSuit, allowSmallPoints: true }))
        .slice(0, 8),
    );
  }

  return candidates;
}

function generateBashifenLeadMoves(
  hand: readonly Card[],
  seat: number,
  level: Rank,
  trump: Suit | null,
): GameMove[] {
  const byEff = new Map<EffectiveSuit, Card[]>();
  for (const c of hand) {
    const es = getEffectiveSuit(c, level, trump);
    const arr = byEff.get(es) ?? [];
    arr.push(c);
    byEff.set(es, arr);
  }

  const moves: GameMove[] = [];
  const seen = new Set<string>();

  const pushMove = (cards: Card[]) => {
    const analysis = analyzeBashifenPlay(cards, level, trump);
    if (!analysis.valid) return;
    const key = `${analysis.effectiveSuit}:${analysis.structureType}:${analysis.topValue}:${cards.length}`;
    if (seen.has(key)) return;
    seen.add(key);
    moves.push({
      type: 'play',
      seat,
      cards,
      meta: { analysis },
      label: analysis.label,
    });
  };

  for (const [, suitCards] of byEff.entries()) {
    const comps = decomposeSameSuit(suitCards, level, trump);
    for (const comp of comps) {
      pushMove(comp.cards);
      // From tractors, also allow leading individual pairs if useful
      if (comp.type === 'tractor') {
        pushMove(comp.cards.slice(0, 2));
        pushMove(comp.cards.slice(comp.cards.length - 2));
      }
      // From pairs, also allow leading single
      if (comp.type === 'pair') {
        pushMove([comp.cards[0]]);
      }
    }
    // Also consider leading lowest / highest single in suit
    const sorted = suitCards
      .slice()
      .sort((a, b) => getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump));
    if (sorted.length > 0) {
      pushMove([sorted[0]]);
      pushMove([sorted[sorted.length - 1]]);
    }
    // Consider high-card multi-component Throw (甩牌) when holding dominant top cards of a suit
    if (comps.length >= 2) {
      const topComps = comps
        .slice()
        .sort((a, b) => b.orderValue - a.orderValue)
        .filter((c) => c.orderValue >= 11);
      if (topComps.length >= 2) {
        const throwCards = topComps.slice(0, 2).flatMap((c) => c.cards);
        pushMove(throwCards);
      }
    }
  }

  return moves;
}

function generateBashifenFollowMoves(
  state: BashifenState,
  hand: readonly Card[],
  seat: number,
  level: Rank,
  trump: Suit | null,
): GameMove[] {
  const lead = state.currentTrick[0];
  const leadAnalysis = lead.analysis;
  const leadCount = lead.cards.length;
  const ledSuit = leadAnalysis.effectiveSuit as EffectiveSuit;

  const handInSuit = hand.filter((c) => getEffectiveSuit(c, level, trump) === ledSuit);
  const handOther = hand.filter((c) => getEffectiveSuit(c, level, trump) !== ledSuit);

  const candidateCardSets: Card[][] = [];

  if (leadCount === 1) {
    // Following a single
    if (handInSuit.length > 0) {
      const sorted = handInSuit
        .slice()
        .sort((a, b) => getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump));
      // Pick distinct rank representatives (lowest, point cards, minimal winner, highest)
      const seenVal = new Set<number>();
      for (const c of sorted) {
        const v = getBashifenOrderValue(c, level, trump);
        if (!seenVal.has(v)) {
          seenVal.add(v);
          candidateCardSets.push([c]);
        }
      }
    } else {
      // Void in led suit: can ruff with trump OR discard off-suit (low non-point or high point to feed teammate)
      const trumps = handOther
        .filter((c) => getEffectiveSuit(c, level, trump) === 'trump')
        .sort((a, b) => getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump));
      const nonTrumps = handOther
        .filter((c) => getEffectiveSuit(c, level, trump) !== 'trump')
        .sort((a, b) => getCardPoints(a) - getCardPoints(b) || getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump));

      if (trumps.length > 0) {
        candidateCardSets.push([trumps[0]]); // Smallest ruff
        if (trumps.length > 1) candidateCardSets.push([trumps[Math.floor(trumps.length / 2)]]);
        candidateCardSets.push([trumps[trumps.length - 1]]); // Largest ruff
      }
      if (nonTrumps.length > 0) {
        candidateCardSets.push([nonTrumps[0]]); // Smallest non-point discard
        const pointCard = nonTrumps.find((c) => getCardPoints(c) > 0);
        if (pointCard) candidateCardSets.push([pointCard]); // Feed points to winning teammate!
      }
      if (candidateCardSets.length === 0 && hand.length > 0) {
        candidateCardSets.push([hand[0]]);
      }
    }
  } else {
    // Following multi-card lead (pair, tractor, or throw)
    if (handInSuit.length >= leadCount) {
      // Must play exclusively from handInSuit respecting forced pairs/tractors
      const comps = decomposeSameSuit(handInSuit, level, trump);
      const pairs = comps.filter((c) => c.type === 'pair').map((c) => c.cards);
      const tractors = comps.filter((c) => c.type === 'tractor').map((c) => c.cards);
      const singlesAsc = handInSuit
        .slice()
        .sort((a, b) => getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump));

      // Try exact tractor matches
      for (const tr of tractors) {
        if (tr.length === leadCount) candidateCardSets.push(tr);
        else if (tr.length > leadCount) {
          candidateCardSets.push(tr.slice(0, leadCount));
          candidateCardSets.push(tr.slice(tr.length - leadCount));
        }
      }

      // Try exact pair matches (for pair leads)
      if (leadCount === 2) {
        for (const pr of pairs) candidateCardSets.push(pr);
      }

      // Build compliant followings: take required tractors/pairs first, fill remainder low, high, or point-rich!
      const buildCompliant = (mode: 'low' | 'high' | 'points'): Card[] => {
        const chosen: Card[] = [];
        const usedIds = new Set<string>();
        const add = (cs: Card[]) => {
          for (const c of cs) {
            if (!usedIds.has(c.id) && chosen.length < leadCount) {
              usedIds.add(c.id);
              chosen.push(c);
            }
          }
        };

        const orderedTractors = mode === 'high' ? tractors.slice().reverse() : tractors.slice();
        const orderedPairs = mode === 'high' ? pairs.slice().reverse() : pairs.slice();
        const leadHasTractor = leadAnalysis.components.some((c) => c.type === 'tractor');
        const leadHasPair = leadAnalysis.components.some((c) => c.type === 'pair' || c.type === 'tractor');

        if (leadHasTractor) {
          for (const tr of orderedTractors) {
            if (chosen.length + tr.length <= leadCount) add(tr);
            else if (chosen.length < leadCount) add(tr.slice(0, leadCount - chosen.length));
          }
        }
        if (leadHasPair) {
          for (const pr of orderedPairs) {
            if (chosen.length + 2 <= leadCount) add(pr);
          }
          // Also pull pairs from tractors if more pairs needed
          for (const tr of orderedTractors) {
            for (let i = 0; i + 1 < tr.length && chosen.length + 2 <= leadCount; i += 2) {
              add([tr[i], tr[i + 1]]);
            }
          }
        }
        const remPool =
          mode === 'high'
            ? singlesAsc.slice().reverse()
            : mode === 'points'
              ? singlesAsc
                  .slice()
                  .sort(
                    (a, b) =>
                      getCardPoints(b) - getCardPoints(a) ||
                      getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump),
                  )
              : singlesAsc;
        add(remPool);
        return chosen;
      };

      candidateCardSets.push(buildCompliant('low'));
      candidateCardSets.push(buildCompliant('high'));
      candidateCardSets.push(buildCompliant('points'));
    } else if (handInSuit.length === 0) {
      // Completely void in led suit: try trump ruff (if structure matches) + off-suit discards!
      const trumps = handOther.filter((c) => getEffectiveSuit(c, level, trump) === 'trump');
      if (trumps.length >= leadCount && ledSuit !== 'trump') {
        const tComps = decomposeSameSuit(trumps, level, trump);
        const tPairs = tComps.filter((c) => c.type === 'pair').map((c) => c.cards);
        const tTractors = tComps.filter((c) => c.type === 'tractor').map((c) => c.cards);
        const tLow = trumps
          .slice()
          .sort((a, b) => getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump));

        for (const tr of tTractors) {
          if (tr.length === leadCount) {
            const an = analyzeBashifenPlay(tr, level, trump);
            if (canRuffLead(an, leadAnalysis)) candidateCardSets.push(tr);
          }
        }
        if (leadCount === 2) {
          for (const pr of tPairs) {
            const an = analyzeBashifenPlay(pr, level, trump);
            if (canRuffLead(an, leadAnalysis)) candidateCardSets.push(pr);
          }
        }
        // General ruff builder
        const ruff: Card[] = [];
        const used = new Set<string>();
        const addR = (cs: Card[]) => {
          for (const c of cs) {
            if (!used.has(c.id) && ruff.length < leadCount) {
              used.add(c.id);
              ruff.push(c);
            }
          }
        };
        for (const tr of tTractors) if (ruff.length + tr.length <= leadCount) addR(tr);
        for (const pr of tPairs) if (ruff.length + 2 <= leadCount) addR(pr);
        addR(tLow);
        if (ruff.length === leadCount) {
          const an = analyzeBashifenPlay(ruff, level, trump);
          if (canRuffLead(an, leadAnalysis)) candidateCardSets.push(ruff);
        }
      }

      // Non-ruff discard: lowest non-point cards
      const lowDiscard = handOther
        .slice()
        .sort(
          (a, b) =>
            (isTrumpCard(a, level, trump) ? 100 : 0) - (isTrumpCard(b, level, trump) ? 100 : 0) ||
            getCardPoints(a) - getCardPoints(b) ||
            getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump),
        )
        .slice(0, leadCount);
      candidateCardSets.push(lowDiscard);

      // Point-feeding discard (when teammate is winning!)
      const pointDiscard = handOther
        .slice()
        .sort(
          (a, b) =>
            (isTrumpCard(a, level, trump) ? 100 : 0) - (isTrumpCard(b, level, trump) ? 100 : 0) ||
            getCardPoints(b) - getCardPoints(a) ||
            getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump),
        )
        .slice(0, leadCount);
      candidateCardSets.push(pointDiscard);
    } else {
      // Partial suit: MUST include all handInSuit, pad rest with off-suit discards
      const needMore = leadCount - handInSuit.length;
      const lowPad = handOther
        .slice()
        .sort(
          (a, b) =>
            (isTrumpCard(a, level, trump) ? 100 : 0) - (isTrumpCard(b, level, trump) ? 100 : 0) ||
            getCardPoints(a) - getCardPoints(b) ||
            getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump),
        )
        .slice(0, needMore);
      candidateCardSets.push([...handInSuit, ...lowPad]);

      const pointPad = handOther
        .slice()
        .sort(
          (a, b) =>
            (isTrumpCard(a, level, trump) ? 100 : 0) - (isTrumpCard(b, level, trump) ? 100 : 0) ||
            getCardPoints(b) - getCardPoints(a) ||
            getBashifenOrderValue(a, level, trump) - getBashifenOrderValue(b, level, trump),
        )
        .slice(0, needMore);
      candidateCardSets.push([...handInSuit, ...pointPad]);
    }
  }

  // Filter strictly legal & deduplicate
  const moves: GameMove[] = [];
  const seen = new Set<string>();
  for (const cs of candidateCardSets) {
    if (cs.length !== leadCount) continue;
    const sig = cs
      .map((c) => c.id)
      .sort()
      .join(',');
    if (seen.has(sig)) continue;
    const check = isLegalBashifenFollow(cs, hand, leadAnalysis, level, trump);
    if (!check.legal) continue;
    seen.add(sig);
    const analysis = analyzeBashifenPlay(cs, level, trump);
    const isRuff = canRuffLead(analysis, leadAnalysis);
    moves.push({
      type: 'play',
      seat,
      cards: cs,
      meta: { analysis, isRuff },
      label: isRuff ? `毙牌 · ${analysis.label}` : analysis.label || '垫牌',
    });
  }

  // Absolute safety fallback: guaranteed legal move if hand has valid combo
  if (moves.length === 0) {
    const fallback = [...handInSuit.slice(0, leadCount)];
    for (const c of handOther) {
      if (fallback.length >= leadCount) break;
      fallback.push(c);
    }
    const analysis = analyzeBashifenPlay(fallback, level, trump);
    moves.push({
      type: 'play',
      seat,
      cards: fallback,
      meta: { analysis, isRuff: false },
      label: analysis.label || '跟牌',
    });
  }

  return moves;
}

import { Card, Rank, Suit } from '../../core/types';
import { GameMove } from '../../core/registry';
import { buryPreference } from './ai/bury';
import { BashifenState, EffectiveSuit } from './types';
import {
  analyzeBashifenPlay,
  canRuffLead,
  decomposeSameSuit,
  getBashifenOrderValue,
  getCardPoints,
  exactCardKey,
  getEffectiveSuit,
  isLegalBashifenFollow,
  isTrumpCard,
} from './rules';

/**
 * Generates tactically complete legal candidate moves for Bashifen (burying 8 cards or trick play).
 */
export function generateBashifenMoves(state: BashifenState, seat: number, expand = true): GameMove[] {
  // Burying phase: Banker chooses 8 cards to bury
  if (state.phase === 'burying') {
    if (seat !== state.bankerSeat) return [];
    const hand = state.hands[seat];
    if (hand.length <= 8) return [];
    const candidates = generateSmartBuryCandidates(hand, state.currentLevel, state.trumpSuit);
    const moves: GameMove[] = candidates.map((cards, index) => ({
      type: 'bury', seat, cards,
      label: index === 0 ? '稳健扣底（8张）' : `扣底方案 ${index + 1}`,
    }));
    const preference = buryPreference(hand, state.currentLevel, state.trumpSuit);
    const suggested = hand.slice().sort((a, b) => preference(b) - preference(a)).slice(0, 8);
    const faces = (cards: Card[]) => cards.map(exactCardKey).sort().join(',');
    const signature = faces(suggested);
    if (!candidates.some(cards => faces(cards) === signature)) {
      moves.push({ type: 'bury', seat, cards: suggested, label: '牌谱扣底（8张）' });
    }
    return moves;
  }

  if (state.phase !== 'playing' || state.currentTurnSeat !== seat) return [];
  const hand = state.hands[seat];
  if (hand.length === 0) return [];

  const level = state.currentLevel;
  const trump = state.trumpSuit;

  // In the last four tricks every physical subset is cheap to check. Two
  // discards with the same top rank can leave different points or a pair
  // for the last trick and change the bottom multiplier.
  if (hand.length <= 4 || hand.length <= 8 && state.hands.reduce((n, h) => n + h.length, 0) <= 18) {
    return smallHandMoves(state, seat);
  }

  // Leading a trick
  if (state.currentTrick.length === 0) {
    return generateBashifenLeadMoves(hand, seat, level, trump, expand);
  }

  // Following a trick
  return generateBashifenFollowMoves(state, hand, seat, level, trump, expand);
}

/** All distinct legal plays for a short hand, including mixed-suit discards. */
export function smallHandMoves(state: BashifenState, seat: number): GameMove[] {
  const hand = state.hands[seat], level = state.currentLevel, trump = state.trumpSuit;
  const lead = state.currentTrick[0]?.analysis;
  const moves: GameMove[] = [];
  const seen = new Set<string>();
  for (let mask = 1; mask < 2 ** hand.length; mask++) {
    const cards = hand.filter((_, i) => (mask & (1 << i)) !== 0);
    const faces = cards.map((c) => c.suit + c.rank).sort().join('/');
    if (seen.has(faces)) continue;
    seen.add(faces);
    const analysis = analyzeBashifenPlay(cards, level, trump);
    if (lead ? !isLegalBashifenFollow(cards, hand, lead, level, trump).legal : !analysis.valid) continue;
    moves.push({
      type: 'play', seat, cards, label: analysis.label || '跟牌',
      meta: { analysis, isRuff: Boolean(lead && canRuffLead(analysis, lead)) }
    });
  }
  return moves;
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
  expand: boolean,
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
    const key = cards.map(exactCardKey).sort().join('/');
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
    if (expand) {
      // Equal-strength level cards can preserve different pairs. A long
      // tractor also offers interior pairs and shorter consecutive tractors.
      for (const c of suitCards) pushMove([c]);
      for (const tractor of comps.filter(c => c.type === 'tractor')) {
        for (let i = 0; i < tractor.cards.length; i += 2) {
          for (let j = i + 2; j <= tractor.cards.length; j += 2) pushMove(tractor.cards.slice(i, j));
        }
      }
      // An ordinary rank can become a winner once both higher copies have
      // been played. Let the search price the risk of a failed throw.
      const strongest = comps.slice().sort((a, b) => b.orderValue - a.orderValue);
      for (let k = 2; k <= strongest.length; k++) pushMove(strongest.slice(0, k).flatMap(c => c.cards));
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
  expand: boolean,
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
      const seenVal = new Set<string>();
      for (const c of sorted) {
        const v = exactCardKey(c);
        if (!seenVal.has(v)) {
          seenVal.add(v);
          candidateCardSets.push([c]);
        }
      }
    } else {
      const faces = new Set<string>();
      for (const card of handOther) {
        const face = `${card.suit}:${card.rank}`;
        if (faces.has(face)) continue;
        faces.add(face);
        candidateCardSets.push([card]);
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

  // When short of the led suit, a legal two-card discard can preserve a
  // particular pair, void a suit or feed two different point cards. The
  // low/high templates above routinely miss these plays in recorded games.
  if (expand && leadCount >= 2) {
    const fixed = handInSuit.length <= leadCount ? handInSuit : [];
    const pool = fixed === handInSuit ? handOther : handInSuit;
    const needed = leadCount - fixed.length;
    let combinations = 1;
    for (let k = 1; k <= Math.min(needed, pool.length - needed) && combinations <= 320; k++) combinations *= (pool.length - k + 1) / k;
    if (combinations <= 320) {
      const chosen = [...fixed];
      function enumerate(start: number) {
        if (chosen.length === leadCount) { candidateCardSets.push(chosen.slice()); return; }
        const seenFaces = new Set<string>();
        for (let j = start; j <= pool.length - (leadCount - chosen.length); j++) {
          const face = exactCardKey(pool[j]);
          if (seenFaces.has(face)) continue;
          seenFaces.add(face);
          chosen.push(pool[j]);
          enumerate(j + 1);
          chosen.pop();
        }
      }
      enumerate(0);
    }
  }
  // Filter strictly legal & deduplicate
  const moves: GameMove[] = [];
  const seen = new Set<string>();
  for (const cs of candidateCardSets) {
    if (cs.length !== leadCount) continue;
    const sig = cs
      .map(exactCardKey)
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

/** A loose single between two winning pairs need not be included in a throw.
 * When short of the led suit, the reserve kept in a side suit matters just as
 * much as the points discarded in the present trick. Only propose these extra
 * choices at the decision root, where the search can compare their replies. */
export function addTractorPlans(state: BashifenState, seat: number, moves: GameMove[]) {
  const hand = state.hands[seat], lead = state.currentTrick[0]?.analysis;
  const leadCount = state.currentTrick[0]?.cards.length ?? 0;
  if (state.phase !== 'playing' || hand.length < 6 || lead && (leadCount < 3 || lead.effectiveSuit === 'mixed')) return moves;
  const level = state.currentLevel, trump = state.trumpSuit;
  const suits = new Map<EffectiveSuit, Card[]>();
  for (const card of hand) {
    const suit = getEffectiveSuit(card, level, trump);
    const group = suits.get(suit);
    if (group) group.push(card);
    else suits.set(suit, [card]);
  }
  if (lead && (suits.get(lead.effectiveSuit as EffectiveSuit)?.length ?? 0) >= leadCount) return moves;
  const key = (cards: Card[]) => cards.map(exactCardKey).sort().join(',');
  const seen = new Set(moves.map(m => key(m.cards!)));
  const expanded = moves.slice();
  function propose(cards: Card[]) {
    const signature = key(cards);
    if (seen.has(signature)) return;
    seen.add(signature);
    const analysis = analyzeBashifenPlay(cards, level, trump);
    if (lead ? !isLegalBashifenFollow(cards, hand, lead, level, trump).legal : !analysis.valid) return;
    const isRuff = Boolean(lead && canRuffLead(analysis, lead));
    expanded.push({ type: 'play', seat, cards, meta: { analysis, isRuff }, label: analysis.label || '垫牌' });
  }
  if (!lead) {
    for (const group of suits.values()) {
      if (group.length < 3) continue;
      const ordered = decomposeSameSuit(group, level, trump).sort((a, b) => b.orderValue - a.orderValue);
      const pairs = ordered.filter(c => c.type !== 'single');
      const singles = ordered.filter(c => c.type === 'single');
      const together: Card[] = [];
      for (const component of pairs) {
        together.push(...component.cards);
        if (together.length > component.cards.length) propose(together.slice());
        if (singles.length) propose([...together, ...singles[0].cards]);
      }
    }
  } else {
    const required = suits.get(lead.effectiveSuit as EffectiveSuit) ?? [];
    const extras = hand.filter(c => getEffectiveSuit(c, level, trump) !== lead.effectiveSuit);
    const count = leadCount - required.length;
    const copies = new Map<string, number>();
    for (const c of extras) copies.set(exactCardKey(c), (copies.get(exactCardKey(c)) ?? 0) + 1);
    // Keep a second order for feeding points when the partner holds the trick.
    for (const feed of [false, true]) {
      const cost = (c: Card) => 40 * Number(isTrumpCard(c, level, trump)) + 10 * Number(copies.get(exactCardKey(c)) === 2)
        + getBashifenOrderValue(c, level, trump) + (feed ? -4 : 3) * getCardPoints(c);
      const ordered = extras.slice().sort((a, b) => cost(a) - cost(b));
      for (const [suit, group] of suits) {
        if (suit === 'trump' || suit === lead.effectiveSuit || group.length > count) continue;
        const others = ordered.filter(c => getEffectiveSuit(c, level, trump) !== suit);
        propose([...required, ...group, ...others.slice(0, count - group.length)]);
      }
    }
  }
  return expanded;
}

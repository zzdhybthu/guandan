import { Card } from '../../core/types';
import { GameMove } from '../../core/registry';
import { DdzCombo, DouDizhuState } from './types';
import { analyzeDdzCombo, canDdzBeat, getDdzStrength } from './rules';

export function generateDdzCombos(hand: readonly Card[], target: DdzCombo | null): DdzCombo[] {
  const byStr = new Map<number, Card[]>();
  for (const c of hand) {
    const s = getDdzStrength(c.rank);
    const arr = byStr.get(s) ?? [];
    arr.push(c);
    byStr.set(s, arr);
  }
  const sortedStrs = Array.from(byStr.keys()).sort((a, b) => a - b);
  const combos: DdzCombo[] = [];
  const seen = new Set<string>();

  const tryAdd = (cards: Card[]) => {
    const combo = analyzeDdzCombo(cards);
    if (combo && canDdzBeat(combo, target)) {
      const cardSig = cards
        .map((c) => getDdzStrength(c.rank))
        .sort((a, b) => a - b)
        .join(',');
      const key = `${combo.type}:${combo.mainValue}:${combo.chainLength}:${cardSig}`;
      if (!seen.has(key)) {
        seen.add(key);
        combos.push(combo);
      }
    }
  };

  // Smart kicker preference: isolated singles / pure pairs FIRST, NEVER break a 4+ bomb unless no other kickers exist!
  const singleKickerPool = sortedStrs
    .map((s) => ({ s, c: byStr.get(s)![0], cnt: byStr.get(s)!.length }))
    .sort((a, b) => {
      const aPen = a.cnt >= 4 ? 100 : a.cnt === 3 ? 40 : a.cnt === 2 ? 15 : 0;
      const bPen = b.cnt >= 4 ? 100 : b.cnt === 3 ? 40 : b.cnt === 2 ? 15 : 0;
      return aPen - bPen || a.s - b.s;
    });

  const pairKickerPool = sortedStrs
    .filter((s) => byStr.get(s)!.length >= 2)
    .map((s) => ({ s, cards: byStr.get(s)!.slice(0, 2), cnt: byStr.get(s)!.length }))
    .sort((a, b) => {
      const aPen = a.cnt >= 4 ? 100 : a.cnt === 3 ? 35 : 0;
      const bPen = b.cnt >= 4 ? 100 : b.cnt === 3 ? 35 : 0;
      return aPen - bPen || a.s - b.s;
    });

  const wantType = target && target.bombPower === 0 ? target.type : null;
  const free = target === null;

  // Singles
  if (free || wantType === 'single') {
    for (const s of sortedStrs) tryAdd([byStr.get(s)![0]]);
  }

  // Pairs (includes pair of Small Jokers or Big Jokers)
  if (free || wantType === 'pair') {
    for (const s of sortedStrs) {
      const arr = byStr.get(s)!;
      if (arr.length >= 2) tryAdd(arr.slice(0, 2));
    }
  }

  // Triples
  if (free || wantType === 'triple') {
    for (const s of sortedStrs) {
      if (s >= 16) continue;
      const arr = byStr.get(s)!;
      if (arr.length >= 3) tryAdd(arr.slice(0, 3));
    }
  }

  // Triple + 1
  if (free || wantType === 'triple_one') {
    for (const s of sortedStrs) {
      if (s >= 16) continue;
      const arr = byStr.get(s)!;
      if (arr.length < 3) continue;
      let added = 0;
      for (const k of singleKickerPool) {
        if (k.s === s) continue;
        // Avoid breaking a 4+ bomb as kicker unless it finishes hand or no non-bomb kicker exists
        const isLastCards = hand.length === 4;
        if (k.cnt >= 4 && added > 0 && !isLastCards) continue;
        tryAdd([...arr.slice(0, 3), k.c]);
        if (++added >= 4) break;
      }
    }
  }

  // Triple + Pair
  if (free || wantType === 'triple_pair') {
    for (const s of sortedStrs) {
      if (s >= 16) continue;
      const arr = byStr.get(s)!;
      if (arr.length < 3) continue;
      let added = 0;
      for (const p of pairKickerPool) {
        if (p.s === s) continue;
        const isLastCards = hand.length === 5;
        if (p.cnt >= 4 && added > 0 && !isLastCards) continue;
        tryAdd([...arr.slice(0, 3), ...p.cards]);
        if (++added >= 4) break;
      }
    }
  }

  // Straights (5..12)
  if (free || wantType === 'straight') {
    const seqStrs = sortedStrs.filter((s) => s <= 14);
    for (let i = 0; i < seqStrs.length; i++) {
      const run: Card[] = [byStr.get(seqStrs[i])![0]];
      for (let j = i + 1; j < seqStrs.length; j++) {
        if (seqStrs[j] !== seqStrs[j - 1] + 1) break;
        run.push(byStr.get(seqStrs[j])![0]);
        if (run.length >= 5) {
          if (!target || run.length === target.chainLength) {
            tryAdd(run.slice());
          }
        }
      }
    }
  }

  // Double Straights (3+ consecutive pairs)
  if (free || wantType === 'double_straight') {
    const pairStrs = sortedStrs.filter((s) => s <= 14 && byStr.get(s)!.length >= 2);
    for (let i = 0; i < pairStrs.length; i++) {
      const run: Card[] = [...byStr.get(pairStrs[i])!.slice(0, 2)];
      for (let j = i + 1; j < pairStrs.length; j++) {
        if (pairStrs[j] !== pairStrs[j - 1] + 1) break;
        run.push(...byStr.get(pairStrs[j])!.slice(0, 2));
        const pairsLen = j - i + 1;
        if (pairsLen >= 3) {
          if (!target || pairsLen === target.chainLength) {
            tryAdd(run.slice());
          }
        }
      }
    }
  }

  // Airplanes (pure, +singles, +pairs)
  if (free || wantType === 'airplane' || wantType === 'airplane_singles' || wantType === 'airplane_pairs') {
    const triStrs = sortedStrs.filter((s) => s <= 14 && byStr.get(s)!.length >= 3);
    for (let i = 0; i < triStrs.length; i++) {
      const runStrs = [triStrs[i]];
      for (let j = i + 1; j < triStrs.length; j++) {
        if (triStrs[j] !== triStrs[j - 1] + 1) break;
        runStrs.push(triStrs[j]);
        const k = runStrs.length;
        const base = runStrs.flatMap((s) => byStr.get(s)!.slice(0, 3));
        if (free || wantType === 'airplane') {
          if (!target || k === target.chainLength) tryAdd(base);
        }
        if (free || wantType === 'airplane_singles') {
          if (!target || k === target.chainLength) {
            const nonBombKickers = singleKickerPool.filter((x) => !runStrs.includes(x.s) && x.cnt < 4);
            const fallbackKickers = singleKickerPool.filter((x) => !runStrs.includes(x.s));
            const chosen = (nonBombKickers.length >= k ? nonBombKickers : fallbackKickers)
              .slice(0, k)
              .map((x) => x.c);
            if (chosen.length === k) tryAdd([...base, ...chosen]);
          }
        }
        if (free || wantType === 'airplane_pairs') {
          if (!target || k === target.chainLength) {
            const nonBombPairs = pairKickerPool.filter((x) => !runStrs.includes(x.s) && x.cnt < 4);
            const fallbackPairs = pairKickerPool.filter((x) => !runStrs.includes(x.s));
            const chosen = (nonBombPairs.length >= k ? nonBombPairs : fallbackPairs)
              .slice(0, k)
              .flatMap((x) => x.cards);
            if (chosen.length === k * 2) tryAdd([...base, ...chosen]);
          }
        }
      }
    }
  }

  // Four + 2 singles / 2 pairs
  if (free || wantType === 'four_two_singles' || wantType === 'four_two_pairs') {
    for (const s of sortedStrs) {
      if (s >= 16) continue;
      const arr = byStr.get(s)!;
      if (arr.length < 4) continue;
      if (free || wantType === 'four_two_singles') {
        const nonBomb = singleKickerPool.filter((x) => x.s !== s && x.cnt < 4);
        const ks = (nonBomb.length >= 2 ? nonBomb : singleKickerPool.filter((x) => x.s !== s))
          .slice(0, 2)
          .map((x) => x.c);
        if (ks.length === 2) tryAdd([...arr.slice(0, 4), ...ks]);
      }
      if (free || wantType === 'four_two_pairs') {
        const nonBomb = pairKickerPool.filter((x) => x.s !== s && x.cnt < 4);
        const ps = (nonBomb.length >= 2 ? nonBomb : pairKickerPool.filter((x) => x.s !== s))
          .slice(0, 2)
          .flatMap((x) => x.cards);
        if (ps.length === 4) tryAdd([...arr.slice(0, 4), ...ps]);
      }
    }
  }

  // 2-Deck Bombs (4..8 of a kind)
  for (const s of sortedStrs) {
    if (s >= 16) continue;
    const arr = byStr.get(s)!;
    if (arr.length >= 4) {
      for (let len = 4; len <= arr.length; len++) {
        tryAdd(arr.slice(0, len));
      }
    }
  }

  // Four-Joker 天王炸
  const sj = byStr.get(16);
  const bj = byStr.get(17);
  if (sj && bj && sj.length === 2 && bj.length === 2) {
    tryAdd([...sj, ...bj]);
  }

  return combos;
}

/**
 * Structurally-aware O(n) hand evaluator for 4-player 2-deck Dou Dizhu:
 * Explicitly extracts Rocket, 4..8 Bombs, Airplanes (飞机), Double Straights (连对),
 * Straights (顺子), Triples (absorbing kickers), Pairs, and Singles!
 */
export function evaluateDdzHand(hand: readonly Card[]): number {
  if (hand.length === 0) return 240;
  const rem = new Map<number, number>();
  for (const c of hand) {
    const s = getDdzStrength(c.rank);
    rem.set(s, (rem.get(s) ?? 0) + 1);
  }
  const dec = (s: number, k: number) => {
    const next = (rem.get(s) ?? 0) - k;
    if (next <= 0) rem.delete(s);
    else rem.set(s, next);
  };

  let control = 0;
  let turns = 0;

  // 1. Four-Joker 天王炸
  const sj = rem.get(16) ?? 0;
  const bj = rem.get(17) ?? 0;
  if (sj === 2 && bj === 2) {
    control += 92;
    turns += 1;
  } else {
    control += bj * 15 + sj * 10;
    if (bj > 0) turns += 1;
    if (sj > 0) turns += 1;
  }
  rem.delete(16);
  rem.delete(17);

  // 2. Extract 4..8-card Bombs (calibrated to protect bombs in early/midgame while spending to finish/block!)
  for (const [s, cnt] of Array.from(rem.entries())) {
    if (cnt >= 4) {
      control += 44 + (cnt - 4) * 18 + (s - 3) * 0.7;
      turns += 1;
      rem.delete(s);
    }
  }

  // 3. Extract Airplanes (2+ consecutive triples in 3..A, i.e. strength 3..14)
  let absorbedByAirplane = 0;
  let sCur = 3;
  while (sCur <= 13) {
    if ((rem.get(sCur) ?? 0) === 3 && (rem.get(sCur + 1) ?? 0) === 3) {
      let end = sCur + 1;
      while (end + 1 <= 14 && (rem.get(end + 1) ?? 0) === 3) end++;
      const len = end - sCur + 1;
      for (let x = sCur; x <= end; x++) dec(x, 3);
      turns += 1;
      absorbedByAirplane += len;
      control += 5 + len * 2.5 + (end - 3) * 0.3;
      sCur = end + 1;
    } else {
      sCur++;
    }
  }

  // 4. Extract Double Straights (3+ consecutive pairs in 3..14)
  sCur = 3;
  while (sCur <= 12) {
    if ((rem.get(sCur) ?? 0) >= 2 && (rem.get(sCur + 1) ?? 0) >= 2 && (rem.get(sCur + 2) ?? 0) >= 2) {
      let end = sCur + 2;
      while (end + 1 <= 14 && (rem.get(end + 1) ?? 0) >= 2) end++;
      // Only extract if not breaking multiple triples
      let triHit = 0;
      for (let x = sCur; x <= end; x++) if ((rem.get(x) ?? 0) === 3) triHit++;
      if (triHit <= 1) {
        for (let x = sCur; x <= end; x++) dec(x, 2);
        turns += 1;
        control += 3 + (end - sCur + 1) * 1.2;
        sCur = end + 1;
        continue;
      }
    }
    sCur++;
  }

  // 5. Extract Straights (5+ consecutive singles/cards in 3..14)
  let foundStraight = true;
  while (foundStraight) {
    foundStraight = false;
    for (let start = 3; start <= 10; start++) {
      let end = start;
      while (end <= 14 && (rem.get(end) ?? 0) >= 1) end++;
      const runLen = end - start;
      if (runLen >= 5) {
        let singlesUsed = 0;
        let triplesHit = 0;
        for (let x = start; x < end; x++) {
          const c = rem.get(x) ?? 0;
          if (c === 1) singlesUsed++;
          else if (c === 3) triplesHit++;
        }
        if (singlesUsed >= 3 || (singlesUsed >= 2 && triplesHit === 0)) {
          for (let x = start; x < end; x++) dec(x, 1);
          turns += 1;
          control += 2 + (runLen - 5) * 0.8 + (end - 4) * 0.2;
          foundStraight = true;
          break;
        }
      }
    }
  }

  // 6. Remaining Triples, Pairs, Singles
  let triples = 0;
  let pairs = 0;
  let singles = 0;
  for (const [s, cnt] of rem.entries()) {
    if (cnt === 3) {
      triples++;
      if (s === 15) control += 14;
      else if (s === 14) control += 7;
    } else if (cnt === 2) {
      pairs++;
      if (s === 15) control += 10;
      else if (s === 14) control += 4;
    } else {
      singles++;
      if (s === 15) control += 6;
      else if (s === 14) control += 2.5;
    }
  }

  const totalAbsorbers = triples + absorbedByAirplane;
  const absorbed = Math.min(totalAbsorbers, singles + pairs);
  turns += triples + Math.max(0, singles + pairs - absorbed);
  return 120 - turns * 11.5 - hand.length * 1.4 + control;
}

export function generateDdzMoves(state: DouDizhuState, seat: number): GameMove[] {
  if (state.phase === 'bidding') {
    if (state.currentTurnSeat !== seat) return [];
    const moves: GameMove[] = [{ type: 'bid', seat, meta: { bid: 0 }, label: '不叫' }];
    for (let b = state.highestBid + 1; b <= 3; b++) {
      moves.push({ type: 'bid', seat, meta: { bid: b }, label: `叫 ${b} 分` });
    }
    return moves;
  }

  if (state.phase !== 'playing' || state.currentTurnSeat !== seat) return [];
  const hand = state.hands[seat];
  if (hand.length === 0) return [];

  const combos = generateDdzCombos(hand, state.tableCombo);
  const moves: GameMove[] = combos.map((combo) => ({
    type: 'play',
    seat,
    cards: combo.cards,
    meta: { combo },
    label: combo.label,
  }));

  if (state.tableCombo !== null) {
    moves.push({ type: 'pass', seat, label: '不出' });
  }
  return moves;
}

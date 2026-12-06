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

  const tryAdd = (cards: Card[]) => {
    const combo = analyzeDdzCombo(cards);
    if (combo && canDdzBeat(combo, target)) {
      combos.push(combo);
    }
  };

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
    const singles = sortedStrs.map((s) => ({ s, c: byStr.get(s)![0], cnt: byStr.get(s)!.length }));
    singles.sort((a, b) => a.cnt - b.cnt || a.s - b.s);
    for (const s of sortedStrs) {
      if (s >= 16) continue;
      const arr = byStr.get(s)!;
      if (arr.length < 3) continue;
      let added = 0;
      for (const k of singles) {
        if (k.s === s) continue;
        tryAdd([...arr.slice(0, 3), k.c]);
        if (++added >= 3) break;
      }
    }
  }

  // Triple + Pair
  if (free || wantType === 'triple_pair') {
    const pairs = sortedStrs.filter((s) => byStr.get(s)!.length >= 2);
    for (const s of sortedStrs) {
      if (s >= 16) continue;
      const arr = byStr.get(s)!;
      if (arr.length < 3) continue;
      let added = 0;
      for (const p of pairs) {
        if (p === s) continue;
        tryAdd([...arr.slice(0, 3), ...byStr.get(p)!.slice(0, 2)]);
        if (++added >= 3) break;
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
            const kickers = sortedStrs
              .filter((s) => !runStrs.includes(s))
              .flatMap((s) => byStr.get(s)!.slice(0, 1))
              .slice(0, k);
            if (kickers.length === k) tryAdd([...base, ...kickers]);
          }
        }
        if (free || wantType === 'airplane_pairs') {
          if (!target || k === target.chainLength) {
            const pairKickers = sortedStrs
              .filter((s) => !runStrs.includes(s) && byStr.get(s)!.length >= 2)
              .slice(0, k)
              .flatMap((s) => byStr.get(s)!.slice(0, 2));
            if (pairKickers.length === k * 2) tryAdd([...base, ...pairKickers]);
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
        const ks = sortedStrs.filter((x) => x !== s).map((x) => byStr.get(x)![0]).slice(0, 2);
        if (ks.length === 2) tryAdd([...arr.slice(0, 4), ...ks]);
      }
      if (free || wantType === 'four_two_pairs') {
        const ps = sortedStrs
          .filter((x) => x !== s && byStr.get(x)!.length >= 2)
          .slice(0, 2)
          .flatMap((x) => byStr.get(x)!.slice(0, 2));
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

export function evaluateDdzHand(hand: readonly Card[]): number {
  if (hand.length === 0) return 220;
  const counts = new Map<number, number>();
  for (const c of hand) {
    const s = getDdzStrength(c.rank);
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  let control = 0;
  let turns = 0;
  const sj = counts.get(16) ?? 0;
  const bj = counts.get(17) ?? 0;
  if (sj === 2 && bj === 2) {
    control += 52;
    turns += 1;
  } else {
    control += bj * 15 + sj * 10;
    if (bj > 0) turns += 1;
    if (sj > 0) turns += 1;
  }

  let triples = 0;
  let pairs = 0;
  let singles = 0;
  for (const [s, cnt] of counts.entries()) {
    if (s >= 16) continue;
    if (cnt >= 4) {
      control += 22 + (cnt - 4) * 14 + (s - 3) * 0.5;
      turns += 1;
    } else if (cnt === 3) {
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

  const absorbed = Math.min(triples, singles + pairs);
  turns += triples + Math.max(0, singles + pairs - absorbed);
  return 115 - turns * 11 - hand.length * 1.45 + control;
}

export function generateDdzMoves(state: DouDizhuState, seat: number): GameMove[] {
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

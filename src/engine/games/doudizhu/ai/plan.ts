import type { Card } from '../../../core/types';
import type { GameMove } from '../../../core/registry';
import { generateDdzCombos } from '../moves';

/** Compare ways to partition this player's hand into legal leads. Each
 * subproblem covers a fixed remaining rank, so different play orders do not
 * create different plans. The winning race still depends on regaining lead. */
export function planDdzLeads(hand: readonly Card[], depthN = 1) {
  const counts = new Uint8Array(17), place = Array<number>(17).fill(0);
  for (const c of hand) counts[c.rank]++;
  let stride = 1, whole = 0;
  for (let r = 2; r <= 16; r++) {
    place[r] = stride;
    whole += stride * counts[r];
    stride *= 1 + counts[r];
  }
  // The product of the rank multiplicities bounds all distinct subhands.
  // A dense hand with repeated ranks can be easier than a shorter spread.
  const fullLimit = depthN >= 48 ? 32768 : depthN >= 16 ? 12288 : depthN >= 8 ? 6144 : depthN >= 4 ? 3072 : 0;
  const compact = hand.length <= 12 || hand.length <= 20 && stride <= fullLimit;
  const shapes = generateDdzCombos(hand, null, compact).map(combo => {
    const ranks = new Map<number, number>();
    for (const c of combo.cards) ranks.set(c.rank, (ranks.get(c.rank) ?? 0) + 1);
    return { ranks: [...ranks], size: combo.cardCount, code: combo.cards.reduce((n, c) => n + place[c.rank], 0) };
  }).sort((a, b) => b.size - a.size);
  const byRank = Array.from({ length: 17 }, (_, r) => shapes.filter(s => s.ranks.some(([k]) => k === r)));
  const order = [...new Set(hand.map(c => c.rank))].sort((a, b) => byRank[a].length - byRank[b].length || a - b);
  const memo = new Map<number, number>();
  function turns(key: number, size: number, depth: number): number {
    if (!key) return 0;
    const id = compact ? key : key * 4 + depth;
    const known = memo.get(id);
    if (known !== undefined) return known;
    const pivot = order.find(r => counts[r])!;
    let best = size, tried = 0;
    for (const shape of byRank[pivot]) {
      if (shape.size > size || shape.ranks.some(([r, n]) => n > counts[r])) continue;
      if (shape.size === size) { best = 1; break; }
      for (const [r, n] of shape.ranks) counts[r] -= n;
      best = Math.min(best, 1 + turns(key - shape.code, size - shape.size, Math.max(0, depth - 1)));
      for (const [r, n] of shape.ranks) counts[r] += n;
      if (best === 2 || (!compact && ++tried >= (depth ? 4 : 1))) break;
    }
    memo.set(id, best);
    return best;
  }
  const before = turns(whole, hand.length, 2);
  return (move: GameMove) => {
    if (!move.cards?.length) return 0;
    let key = whole;
    for (const c of move.cards) { counts[c.rank]--; key -= place[c.rank]; }
    const after = turns(key, hand.length - move.cards.length, 2);
    for (const c of move.cards) counts[c.rank]++;
    return 16 * (before - after);
  };
}

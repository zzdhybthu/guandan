import { getRemainingPool } from '../../../core/memory';
import type { GameMove } from '../../../core/registry';
import type { Card, VisionMode } from '../../../core/types';
import { analyzeDdzCombo, canDdzBeat, remainingLandlordCards } from '../rules';
import type { DdzCombo, DouDizhuState } from '../types';

function combinations(cards: Card[], deadline: number) {
  const plays: { mask: number; combo: DdzCombo }[] = [];
  for (let mask = 1; mask < 1 << cards.length; mask++) {
    if ((mask & 63) === 0 && performance.now() >= deadline) return;
    const combo = analyzeDdzCombo(cards.filter((_, i) => mask & (1 << i)));
    if (combo) plays.push({ mask, combo });
  }
  return plays.sort((a, b) => b.combo.cardCount - a.combo.cardCount);
}

/** The actor chooses one continuation for every public history. Other seats
 * can use any remaining cards consistent with public ownership and capacity.
 * A Shanghai pass is always voluntary, so it never rules out an assignment. */
export function hiddenLandlordWins(st: DouDizhuState, seat: number, vision: VisionMode, depth: number, moves: GameMove[], deadline: number) {
  const owner = st.landlordSeat, own = st.hands[seat];
  if (st.phase !== 'playing' || owner === null || depth < 8 || vision === 'all' || vision === 'teammate' && seat !== owner ||
    moves.length < 2 || own.length > 8) return;
  const sizes = st.hands.map(h => h.length);
  const unknownCount = sizes.reduce((a, b) => a + b, 0) - own.length;
  if (unknownCount > 10 || unknownCount + own.length > 16 || sizes.some(n => n < 1)) return;
  const pool = getRemainingPool(2, own, st.memory.playedCardIds);
  if (pool.length !== unknownCount) return;
  const bottom = new Set(remainingLandlordCards(st).map(c => c.id));
  const pinned = owner === seat ? 0 : pool.reduce((mask, c, i) => bottom.has(c.id) ? mask | (1 << i) : mask, 0);
  const duplicatePins = pool.flatMap((card, i) => {
    if (pinned & (1 << i)) return [];
    const known = pool.findIndex((c, j) => Boolean(pinned & (1 << j)) && c.rank === card.rank && c.suit === card.suit);
    return known < 0 ? [] : [{ other: 1 << i, known: 1 << known }];
  });
  const counts = new Uint8Array(1 << pool.length);
  for (let i = 1; i < counts.length; i++) counts[i] = counts[i >> 1] + (i & 1);
  if (counts[pinned] > sizes[owner]) return;

  const ownPlays = combinations(own, deadline), hiddenPlays = combinations(pool, deadline);
  if (!ownPlays || !hiddenPlays) return;
  const ownIds = new Map(own.map((c, i) => [c.id, 1 << i]));
  const sizeBits = sizes.reduce((bits, n, s) => bits | (n << (4 * s)), 0);
  const targets = new Map<string, number>();
  const shapeId = new WeakMap<DdzCombo, number>();
  function identify(combo: DdzCombo | null) {
    if (!combo) return 0;
    const previous = shapeId.get(combo);
    if (previous !== undefined) return previous;
    const key = [combo.type, combo.mainValue, combo.cardCount, combo.chainLength, combo.bombPower].join('/');
    const id = targets.get(key) ?? targets.size + 1;
    targets.set(key, id);
    shapeId.set(combo, id);
    return id;
  }
  const memo = new Map<number, Map<number, boolean>>();
  let nodes = 0, deepest = 0, expired = false;
  const forUs = (s: number) => (s === owner) === (seat === owner);

  function wins(actor: number, mine: number, hidden: number, sizes: number, target: DdzCombo | null, holder: number, left: number): boolean {
    nodes++;
    deepest = Math.max(deepest, depth - left);
    if (!left || expired) return false;
    if ((nodes & 31) === 0 && performance.now() >= deadline) { expired = true; return false; }
    // A shedding round can contain at most three passes between plays.
    // Once the remaining horizon covers that bound, transpositions at
    // different depths describe the same complete information-set game.
    const horizon = left >= 4 * (counts[hidden] + ((sizes >> (4 * seat)) & 15)) + 3 ? 0 : left;
    const context = ((identify(target) * 121 + horizon) * 5 + holder + 1) * 4 + actor;
    let table = memo.get(context);
    if (!table) { table = new Map(); memo.set(context, table); }
    const key = (sizes * (1 << pool.length) + hidden) * (1 << own.length) + mine;
    const cached = table.get(key);
    if (cached !== undefined) return cached;
    const self = actor === seat, next = (actor + 1) % 4, size = (sizes >> (4 * actor)) & 15;
    const available = self ? mine : hidden, fixed = hidden & pinned;
    // The actor needs one successful move. Every move of every other player,
    // including either farmer partner, must lead to a win for this coalition.
    let result = !self;
    if (target) {
      const passes = wins(next, mine, hidden, sizes, next === holder ? null : target, next === holder ? -1 : holder, left - 1);
      if (expired) return false;
      if (passes === self) { table.set(key, passes); return passes; }
    }
    for (const { mask, combo } of self ? ownPlays! : hiddenPlays!) {
      const used = combo.cardCount;
      if ((mask & available) !== mask || used > size || !canDdzBeat(combo, target)) continue;
      if (!self && (actor === owner ? counts[fixed & ~mask] > size - used : (mask & fixed) !== 0)) continue;
      if (actor === owner && duplicatePins.some(pair => (mask & pair.other) && (fixed & ~mask & pair.known))) continue;
      const success = used === size ? forUs(actor) :
        wins(next, self ? mine ^ mask : mine, self ? hidden : hidden ^ mask, sizes - (used << (4 * actor)), combo, actor, left - 1);
      if (expired) return false;
      if (success === self) { result = success; break; }
    }
    table.set(key, result);
    return result;
  }

  const retained = new Set<GameMove>();
  const mine = (1 << own.length) - 1, hidden = (1 << pool.length) - 1, next = (seat + 1) % 4;
  for (const move of moves) {
    if (performance.now() >= deadline) { expired = true; break; }
    const ids = move.cards ?? [];
    const used = ids.reduce((mask, c) => mask | ownIds.get(c.id)!, 0);
    const combo = move.meta?.combo as DdzCombo | undefined;
    const clears = move.type === 'pass' && next === st.tableComboSeat;
    if (ids.length === own.length || wins(next, mine ^ used, hidden, sizeBits - (ids.length << (4 * seat)),
      combo ?? (clears ? null : st.tableCombo), combo ? seat : clears ? -1 : st.tableComboSeat ?? -1, depth - 1)) retained.add(move);
    if (expired) break;
  }
  if (!retained.size || retained.size === moves.length) return;
  const factorial = (n: number): number => n > 1 ? n * factorial(n - 1) : 1;
  const layouts = sizes.reduce((n, size, s) => s === seat ? n : n / factorial(size - (s === owner ? counts[pinned] : 0)),
    factorial(pool.length - counts[pinned]));
  return { retained, nodes, plies: Math.min(depth, deepest + 1), layouts: Math.round(layouts), score: 1200, complete: !expired };
}

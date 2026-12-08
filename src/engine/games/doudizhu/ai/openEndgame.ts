import type { GameMove } from '../../../core/registry';
import type { Card } from '../../../core/types';
import { analyzeDdzCombo, canDdzBeat } from '../rules';
import type { DdzCombo, DouDizhuState } from '../types';

interface Play {
  amount: number;
  required: number;
  combo: DdzCombo;
  target: number;
}

/** Each rank has its own radix. Subtraction removes cards without a borrow.
 * A separate unary mask tests whether a play is contained in the hand. */
function rankHand(cards: readonly Card[], deadline: number, identify: (combo: DdzCombo) => number) {
  const groups = new Map<number, Card[]>();
  for (const card of cards) {
    const group = groups.get(card.rank);
    if (group) group.push(card);
    else groups.set(card.rank, [card]);
  }
  let states = 1;
  const place = new Uint16Array(17);
  const ranks = [...groups.values()].map(copies => {
    const stride = states;
    states *= copies.length + 1;
    place[copies[0].rank] = stride;
    return { copies, stride };
  });
  const masks = new Uint16Array(states);
  const plays: Play[] = [];
  for (let code = 1; code < states; code++) {
    if (code % 64 === 0 && performance.now() >= deadline) return;
    const subset: Card[] = [];
    let shift = 0;
    for (const { copies, stride } of ranks) {
      const count = Math.floor(code / stride) % (copies.length + 1);
      masks[code] |= ((1 << count) - 1) << shift;
      for (let i = 0; i < count; i++) subset.push(copies[i]);
      shift += copies.length;
    }
    const combo = analyzeDdzCombo(subset);
    if (combo) plays.push({ amount: code, required: masks[code], combo, target: identify(combo) });
  }
  plays.sort((a, b) => b.combo.cardCount - a.combo.cardCount || a.combo.bombPower - b.combo.bombPower ||
    a.combo.mainValue - b.combo.mainValue);
  const replies = new Map<number, Play[]>([[0, plays]]);
  function choices(target: number, combo: DdzCombo | null) {
    let found = replies.get(target);
    if (!found) {
      found = plays.filter(play => canDdzBeat(play.combo, combo));
      replies.set(target, found);
    }
    return found;
  }
  return { states, masks, choices, amount: (move: GameMove) => (move.cards ?? []).reduce((n, c) => n + place[c.rank], 0) };
}

/** Win/loss over complete legal rank multisets. A farmer first tries to
 * secure a win with any choices by the other two farmers. All branches
 * still settle immediately when any farmer empties their hand. */
export function openLandlordWins(st: DouDizhuState, seat: number, depth: number, moves: GameMove[], deadline: number) {
  const owner = st.landlordSeat;
  if (st.phase !== 'playing' || depth < 16 || moves.length < 2 || owner === null) return;
  const total = st.hands.reduce((n, hand) => n + hand.length, 0);
  if (total <= 10 || total > 36 || st.hands.some(h => !h.length || h.length > 12)) return;

  const shapes: (DdzCombo | null)[] = [null];
  const identifiers = new Map<string, number>();
  function identify(combo: DdzCombo) {
    const key = [combo.type, combo.cardCount, combo.mainValue, combo.chainLength, combo.bombPower].join('/');
    const saved = identifiers.get(key);
    if (saved !== undefined) return saved;
    const id = shapes.length;
    shapes.push(combo);
    identifiers.set(key, id);
    return id;
  }
  const hands = [];
  for (const cards of st.hands) {
    if (performance.now() >= deadline) return;
    const hand = rankHand(cards, deadline, identify);
    if (!hand) return;
    hands.push(hand);
  }
  const models = hands;
  const start = models.map(h => h.states - 1);
  // At most 36 binary cards gives at most 2^36 layouts. A double holds
  // the layout and all four turn/holder bits exactly.
  const strides = [1];
  for (let s = 1; s < 4; s++) strides.push(strides[s - 1] * models[s - 1].states);
  const packed = start.reduce((sum, held, i) => sum + held * strides[i], 0);
  const rootTarget = st.tableCombo ? identify(st.tableCombo) : 0;
  const root = moves.map(move => {
    const combo = move.meta?.combo as DdzCombo | undefined;
    const amount = models[seat].amount(move);
    return {
      move, amount, size: move.cards?.length ?? 0, target: combo ? identify(combo) : rootTarget,
      holder: combo ? seat : st.tableComboSeat ?? -1
    };
  });
  const ourTeam = (s: number) => (s === owner) === (seat === owner);
  let nodes = 0, deepest = 1;

  function prove(solo: boolean, stop: number) {
    const current = start.slice();
    const memo = new Map<number, Map<number, number>>();
    let expired = false;
    function visit(actor: number, holder: number, target: number, left: number, cards: number, layout: number): number {
      nodes++;
      deepest = Math.max(deepest, depth - left);
      if (nodes % 32 === 0 && performance.now() >= stop) expired = true;
      if (!left || expired) return 0;
      // Once every possible continuation fits, depth is irrelevant to the result.
      const horizon = left >= 4 * cards + 3 ? 0 : left;
      const context = target + shapes.length * horizon;
      let table = memo.get(context);
      if (!table) { table = new Map(); memo.set(context, table); }
      const key = layout * 20 + (holder + 1) * 4 + actor;
      const saved = table.get(key);
      if (saved !== undefined) return saved;
      const sign = (solo ? actor === seat : ourTeam(actor)) ? 1 : -1;
      const hand = models[actor], held = current[actor], mask = hand.masks[held], next = (actor + 1) % 4;
      let best = -sign;
      for (const play of hand.choices(target, shapes[target])) {
        if ((mask & play.required) !== play.required) continue;
        let value;
        if (held === play.amount) value = ourTeam(actor) ? 1 : -1;
        else {
          current[actor] = held - play.amount;
          value = visit(next, actor, play.target, left - 1, cards - play.combo.cardCount, layout - play.amount * strides[actor]);
          current[actor] = held;
        }
        if (expired) return 0;
        if (value * sign > best * sign) best = value;
        if (best === sign) break;
      }
      if (target && best !== sign) {
        const clear = next === holder;
        const value = visit(next, clear ? -1 : holder, clear ? 0 : target, left - 1, cards, layout);
        if (value * sign > best * sign) best = value;
      }
      if (!expired) table.set(key, best);
      return best;
    }
    const wins = new Set<GameMove>(), losses = new Set<GameMove>();
    for (const { move, amount, size, target, holder } of root) {
      if (performance.now() >= stop) { expired = true; break; }
      if (size === st.hands[seat].length) { wins.add(move); continue; }
      current[seat] = start[seat] - amount;
      const next = (seat + 1) % 4, clear = next === holder;
      const score = visit(next, clear ? -1 : holder, clear ? 0 : target, depth - 1, total - size, packed - amount * strides[seat]);
      current[seat] = start[seat];
      if (expired) break;
      if (score === 1) wins.add(move);
      if (score === -1) losses.add(move);
    }
    return { wins, losses, expired };
  }
  function result(retained: Set<GameMove>) {
    if (retained.size && retained.size < moves.length) return { retained, score: 1200, nodes, plies: deepest, layouts: 1 };
  }
  const bombOverPartner = st.tableComboSeat !== null && st.tableComboSeat !== owner &&
    st.hands[owner].length <= 2 && (st.tableCombo?.cardCount ?? 0) > st.hands[owner].length &&
    moves.every(move => move.type === 'pass' || (move.meta?.combo as DdzCombo | undefined)?.bombPower);
  let soloLosses: Set<GameMove> | undefined;
  if (seat !== owner) {
    const now = performance.now();
    const solo = prove(true, now + 0.55 * (deadline - now));
    if (solo.wins.size) return result(solo.wins);
    if (bombOverPartner) soloLosses = solo.losses;
  }
  const team = prove(false, deadline);
  // An incomplete coalition search could exclude a farmer's unexamined solo
  // win. For the landlord, any established win already meets the full objective.
  if (seat === owner || !team.expired) {
    // Among proved coalition wins, prefer a line for which a win without
    // help is still possible. A horizon leaf or timeout cannot refute it.
    if (soloLosses?.size) {
      const possible = new Set([...team.wins].filter(move => !soloLosses.has(move)));
      if (possible.size) return result(possible);
    }
    return result(team.wins);
  }
}

// Label four-player Shanghai afterstates by enumerating every physical subset of each hand.
// The exact solver only reads rules and settlements. Seat-local strategies generate the prefixes.
import { writeFileSync } from 'node:fs';
import { createFastRng } from '../../../src/engine/core/random';
import type { DouDizhuState, DdzCombo } from '../../../src/engine/games/doudizhu/types';
import { analyzeDdzCombo, canDdzBeat } from '../../../src/engine/games/doudizhu/rules';
import { DouDizhuPlugin as game } from '../../../src/engine/games/doudizhu/plugin';
import { makeDdzDeal } from '../lib/deals';
import { behavior } from '../lib/table-policy';
import { shortTableFeatures } from '../../../src/engine/games/doudizhu/ai/shortTable';
import { winUtility } from '../../../src/engine/games/doudizhu/ai/value';

const first = Number(process.env.LANDLORD_FIRST ?? 0), count = Number(process.env.LANDLORD_CASES ?? 256);
const style = ['table', 'aggressive', 'cautious', 'erratic'] as const, profile = { vision: 'none' as const, depthN: 8 };
const timeout = Symbol();
function solve(st: DouDizhuState, until: number, farmer: number) {
  const memo = new Map<number, Map<number, boolean>>(), ids = new Map<string, number>();
  const shapes: (DdzCombo | null)[] = [null];
  function id(combo: DdzCombo | null) {
    if (!combo) return 0;
    const k = [combo.type, combo.mainValue, combo.cardCount, combo.chainLength, combo.bombPower].join('/');
    let i = ids.get(k); if (i === undefined) { i = shapes.length; ids.set(k, i); shapes.push(combo); } return i;
  }
  const hands = st.hands.map(hand => {
    const choices: { mask: number; id: number; combo: DdzCombo }[] = [];
    for (let mask = 1; mask < 1 << hand.length; mask++) {
      const combo = analyzeDdzCombo(hand.filter((_, j) => mask >> j & 1));
      if (combo) choices.push({ mask, id: id(combo), combo });
    }
    choices.sort((a, b) => b.combo.cardCount - a.combo.cardCount || a.combo.bombPower - b.combo.bombPower);
    const cache = new Map<number, typeof choices>();
    return (target: number) => {
      let a = cache.get(target); if (!a) { a = target ? choices.filter(p => canDdzBeat(p.combo, shapes[target])) : choices; cache.set(target, a); } return a;
    };
  });
  const held = st.hands.map(h => (1 << h.length) - 1), shift = [1];
  for (let s = 1; s < 4; s++)shift[s] = shift[s - 1] * (1 << st.hands[s - 1].length);
  let visits = 0;
  function win(actor: number, holder: number, target: number, layout: number): boolean {
    if (++visits % 256 === 0 && performance.now() >= until) throw timeout;
    const k = layout * 20 + 4 * (holder + 1) + actor;
    let bucket = memo.get(target); if (!bucket) { bucket = new Map(); memo.set(target, bucket); }
    const prev = bucket.get(k); if (prev !== undefined) return prev;
    const self = farmer < 0 ? actor === st.landlordSeat : actor !== farmer, next = (actor + 1) % 4, old = held[actor];
    for (const p of hands[actor](target)) {
      if ((old & p.mask) !== p.mask) continue;
      let y = actor === st.landlordSeat;
      if (old !== p.mask) { held[actor] = old ^ p.mask; y = win(next, actor, p.id, layout - p.mask * shift[actor]); held[actor] = old; }
      if (y === self) { bucket.set(k, y); return y; }
    }
    const clear = next === holder;
    const y = target ? win(next, clear ? -1 : holder, clear ? 0 : target, layout) : !self;
    bucket.set(k, y); return y;
  }
  return win(st.currentTurnSeat, st.tableComboSeat ?? -1, id(st.tableCombo), held.reduce((n, m, s) => n + m * shift[s], 0));
}
const rows = []; let attempts = 0, timeouts = 0;
for (let i = first; i < first + count; i++) {
  const seed = 73309223 + i * 307, rng = createFastRng(seed), owner = i % 4;
  let st = makeDdzDeal(seed, owner, 0, profile, profile);
  const target = 8 + Math.floor(rng() * 17), synthetic = i % 3 === 0, styleIndex = Math.floor(i / 4) % 4;
  if (synthetic) {
    const hands = st.hands.map(h => h.slice(0, 1 + Math.floor(rng() * Math.min(8, target / 2))));
    st = { ...st, hands };
  } else {
    while (!game.isTerminal(st) && st.hands.flat().length > target) {
      const s = st.currentTurnSeat; st = game.applyMove(st, behavior(st, game.generateLegalMoves(st, s), style[(styleIndex + (i % 7 === 0 ? s : 0)) % 4], rng));
    }
  }
  if (st.roundResult || st.hands.some(h => h.length > 8) || st.hands.flat().length > 26) continue;
  for (let step = 0; step < 4 && !st.roundResult; step++) {
    if (st.hands.flat().length <= 5) break;
    attempts++;
    try {
      const y = +solve(st, performance.now() + 70, -1);
      const resistant = [];
      for (let r = 1; r <= 3; r++) {
        if (!process.env.LANDLORD_INDIVIDUAL) break;
        if (y) { resistant.push(0); continue; }
        try { resistant.push(+!solve(st, performance.now() + 70, (owner + r) % 4)); }
        catch (e) { if (e !== timeout) throw e; resistant.push(null); }
      }
      const raw = game.evaluateState(st, 1), base = winUtility(st, 1, st, raw) / 240;
      rows.push({ i, step, synthetic, style: styleIndex, y, resistant, base, x: shortTableFeatures(st) });
    } catch (e) { if (e !== timeout) throw e; timeouts++; }
    const actor = st.currentTurnSeat, m = game.generateLegalMoves(st, actor);
    st = game.applyMove(st, step % 2 ? behavior(st, m, style[styleIndex], rng) : m[Math.floor(rng() * m.length)]);
  }
}
writeFileSync(process.env.LANDLORD_FEATURES!, JSON.stringify({ count, attempts, timeouts, rows }));

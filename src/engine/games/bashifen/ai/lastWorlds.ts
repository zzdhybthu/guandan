import { getRemainingPool, getVisibleSeats } from '../../../core/memory';
import { createFastRng } from '../../../core/random';
import type { Card, VisionMode } from '../../../core/types';
import { analyzeBashifenPlay, getEffectiveSuit, isLegalBashifenFollow } from '../rules';
import type { BashifenPlayAnalysis, BashifenState } from '../types';

const face = (c: Card) => c.suit + '/' + c.rank;

/** Every remaining hand must satisfy the public follow obligations. With an
 * unknown kitty, the unallocated cards go into it. The latter layouts can
 * certify dominance but do not estimate how a human banker chose to bury. */
export function smallTractorWorlds(state: BashifenState, observer: number, vision: VisionMode, seed: number,
  limits?: { deadline: number; maxLayouts: number }) {
  const visible = getVisibleSeats(observer, state.players.map(p => p.team), vision);
  const unknownKitty = !state.bottomRevealed && !visible.has(state.bankerSeat);
  if (vision === 'all' || state.phase !== 'playing' || unknownKitty && !limits ||
    state.hands.some(h => h.length > (unknownKitty ? 2 : 3))) return;
  const hidden = state.players.map(p => p.seat).filter(s => !visible.has(s));
  const count = hidden.reduce((n, s) => n + state.hands[s].length, 0);
  if (count > 6) return;
  const known = [...visible].flatMap(s => state.hands[s]);
  if (!unknownKitty) known.push(...state.bottomCards);
  const pool = getRemainingPool(2, known, state.memory.playedCardIds);
  if (pool.length !== count + (unknownKitty ? state.bottomCards.length : 0) || pool.length > 14) return;

  // A repeated announcement of one card need not reveal a second copy.
  // A banker can bury their shown card. Public plays consume known faces.
  const shown = state.players.map(() => new Map<string, number>());
  function announce(s: number, cards: readonly Card[]) {
    const counts = new Map<string, number>();
    for (const c of cards) counts.set(face(c), (counts.get(face(c)) ?? 0) + 1);
    for (const [f, n] of counts) shown[s].set(f, Math.max(n, shown[s].get(f) ?? 0));
  }
  for (const entry of state.history) if (entry.actionType === 'declare') announce(entry.seat, entry.cards);
  if (state.declaration) announce(state.declaration.seat, state.declaration.cards);
  if (state.isFirstRound && state.starterCard) announce(state.starterSeat, [state.starterCard]);
  // Older restored games may lack the seat attribution for public cards.
  // Any of those plays could have consumed an announced face.
  const attributed = new Set(Object.values(state.memory.playedBySeat).flat().map(c => c.id));
  if (state.memory.playedCardIds.some(id => !attributed.has(id))) {
    for (const counts of shown) counts.clear();
  }
  for (const p of state.players) for (const c of state.memory.playedBySeat[p.seat] ?? []) {
    const n = shown[p.seat].get(face(c));
    if (n) shown[p.seat].set(face(c), n - 1);
  }
  if (!unknownKitty) for (const c of state.bottomCards) {
    const n = shown[state.bankerSeat].get(face(c));
    if (n) shown[state.bankerSeat].set(face(c), n - 1);
  }
  function hasShown(s: number, cards: Card[]) {
    for (const [f, n] of shown[s]) if (n > 0 && cards.reduce((sum, c) => sum + Number(face(c) === f), 0) < n) return false;
    return true;
  }

  const plays = state.history.filter(e => e.actionType === 'play');
  const obligations = hidden.map(() => [] as { played: Card[]; since: Card[]; lead: BashifenPlayAnalysis }[]);
  const later = state.players.map(() => [] as Card[]);
  for (let i = plays.length - 1; i >= 0; i--) {
    const entry = plays[i], h = hidden.indexOf(entry.seat);
    later[entry.seat] = entry.cards.concat(later[entry.seat]);
    if (h < 0 || i % 4 === 0 || entry.cards.length === 1) continue;
    const lead = analyzeBashifenPlay(plays[i - i % 4].cards, state.currentLevel, state.trumpSuit);
    obligations[h].push({ played: entry.cards, since: later[entry.seat], lead });
  }
  const choices = hidden.map((s, i) => {
    const result: { mask: number; hand: Card[] }[] = [];
    function choose(start: number, mask: number, hand: Card[]) {
      if (hand.length === state.hands[s].length) {
        if ((!unknownKitty || s !== state.bankerSeat) && !hasShown(s, hand)) return;
        if (obligations[i].every(({ played, since, lead }) =>
          isLegalBashifenFollow(played, hand.concat(since), lead, state.currentLevel, state.trumpSuit).legal)) result.push({ mask, hand });
        return;
      }
      for (let j = start; j <= pool.length - (state.hands[s].length - hand.length); j++) {
        const c = pool[j];
        if (!state.memory.voidSuitsBySeat[s]?.includes(getEffectiveSuit(c, state.currentLevel, state.trumpSuit)))
          choose(j + 1, mask | (1 << j), [...hand, c]);
      }
    }
    choose(0, 0, []);
    return result;
  });
  const worlds: BashifenState[] = [];
  let interrupted = false;
  function assign(i: number, used: number, hands: Card[][]) {
    if (interrupted) return;
    if (limits && performance.now() >= limits.deadline) { interrupted = true; return; }
    if (i === hidden.length) {
      const bottom = unknownKitty ? pool.filter((_, j) => !(used & (1 << j))) : state.bottomCards;
      if (unknownKitty && !hasShown(state.bankerSeat, hands[state.bankerSeat].concat(bottom))) return;
      if (limits && worlds.length >= limits.maxLayouts) { interrupted = true; return; }
      worlds.push({ ...state, hands, bottomCards: bottom });
      return;
    }
    for (const candidate of choices[i]) if (!(candidate.mask & used)) {
      const next = hands.slice(); next[hidden[i]] = candidate.hand;
      assign(i + 1, used | candidate.mask, next);
      if (interrupted) return;
    }
  }
  assign(0, 0, state.hands.map((h, s) => visible.has(s) ? h : []));
  if (interrupted || !worlds.length) return;
  const rng = createFastRng(seed);
  for (let i = worlds.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [worlds[i], worlds[j]] = [worlds[j], worlds[i]];
  }
  return worlds;
}

import { createDeck } from '../../../core/random';
import type { Card } from '../../../core/types';
import { getGuandanRankStrength, isGuandanWildcard } from '../rules';
import type { GuandanState } from '../types';

const deck = createDeck(2);
const byId = new Map(deck.map(c => [c.id, c]));
const cache = new WeakMap<GuandanState, Map<number, Map<string, number[]>>>();

export function tributeOwners(state: GuandanState, visible: Set<number>) {
  const mask = [...visible].reduce((bits, s) => bits | (1 << s), 0);
  const cached = cache.get(state)?.get(mask);
  if (cached) return cached;
  const owners = new Map<string, number[]>();
  const transfers = state.tributeTransfers ?? [];
  const knows = (t: typeof transfers[number]) => t.kind === 'tribute' || visible.has(t.giverSeat) || visible.has(t.receiverSeat);
  if (state.starterCard && !visible.has(state.starterSeat) && !transfers.length && state.phase === 'playing') {
    owners.set(state.starterCard.id, [state.starterSeat]);
  }
  for (const t of transfers) {
    if (knows(t)) owners.set(t.card.id, [t.receiverSeat]);
    else for (const [id, seats] of owners) {
      if (seats.includes(t.giverSeat) && byId.get(id)?.suit !== 'joker' && !seats.includes(t.receiverSeat)) {
        owners.set(id, [...seats, t.receiverSeat]);
      }
    }
  }
  // A sampled player's view can omit the private return event. The public
  // gift alone cannot pin a non-joker to the recipient after that exchange.
  if (state.phase === 'playing') for (const t of transfers) {
    if (t.kind !== 'tribute' || t.card.suit === 'joker' || visible.has(t.giverSeat) || visible.has(t.receiverSeat)) continue;
    const paired = transfers.some(r => r.kind === 'return_tribute' && r.giverSeat === t.receiverSeat && r.receiverSeat === t.giverSeat);
    if (!paired) owners.set(t.card.id, [t.giverSeat, t.receiverSeat]);
  }
  const hidden = state.players.map(p => p.seat).filter(s => !visible.has(s));
  const level = state.currentLevel;
  const low = (c: Card) => c.rank <= 10 && c.rank !== level;
  if (state.phase === 'playing') for (const [i, t] of transfers.entries()) {
    if (t.kind !== 'tribute' || visible.has(t.giverSeat)) continue;
    const after = transfers.slice(i + 1), incoming = after.filter(x => x.receiverSeat === t.giverSeat);
    const visibleReceipts = new Set(incoming.filter(knows).map(x => x.card.id));
    const returns = incoming.filter(x => !knows(x));
    // A simulation may carry only the transfers this observer saw. Allow
    // the reciprocal gift if its rank was omitted from the projected state.
    const missingReturn = !incoming.some(x => x.kind === 'return_tribute' && x.giverSeat === t.receiverSeat);
    const returners = [...returns.map(x => x.giverSeat), ...(missingReturn ? [t.receiverSeat] : [])];
    const canReturnHigh = returners.some(s => {
      // A later public play of a low non-level card proves a low return was
      // available unless that player could have received it after returning.
      const j = transfers.findIndex((x, k) => k > i && x.kind === 'return_tribute' && x.giverSeat === s && x.receiverSeat === t.giverSeat);
      if (j < 0) return true;
      const later = transfers.slice(j + 1).filter(x => x.receiverSeat === s);
      if (later.some(x => !knows(x))) return true;
      const gained = new Set(later.map(x => x.card.id));
      const witnessed = [...state.memory.playedBySeat[s], ...(visible.has(s) ? state.hands[s] : [])];
      return !witnessed.some(c => low(c) && !gained.has(c.id));
    });
    const ceiling = getGuandanRankStrength(t.card.rank, level);
    const forbidden = (c: Card) => !isGuandanWildcard(c, level) && getGuandanRankStrength(c.rank, level) > ceiling &&
      !visibleReceipts.has(c.id) && !(returners.length && c.suit !== 'joker' && (low(c) || canReturnHigh));
    if (state.memory.playedBySeat[t.giverSeat].some(forbidden)) continue;
    for (const c of deck) if (forbidden(c)) {
      const seats = owners.get(c.id) ?? hidden;
      if (seats.includes(t.giverSeat)) owners.set(c.id, seats.filter(s => s !== t.giverSeat));
    }
  }
  for (const id of state.memory.playedCardIds) owners.delete(id);
  for (const s of visible) for (const c of state.hands[s]) owners.delete(c.id);
  let group = cache.get(state);
  if (!group) { group = new Map(); cache.set(state, group); }
  group.set(mask, owners);
  return owners;
}

export function inferredTributeHand(state: GuandanState, visible: Set<number>, seat: number) {
  const size = state.hands[seat].length;
  if (size > 2 || !size) return;
  const cards: Card[] = [];
  for (const [id, seats] of tributeOwners(state, visible)) if (seats.length === 1 && seats[0] === seat) cards.push(byId.get(id)!);
  return cards.length === size ? cards : undefined;
}

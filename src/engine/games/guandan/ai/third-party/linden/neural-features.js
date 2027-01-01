// Feature encoding for the Neural AI (dist/neural-ai.js), a network trained by
// self-play in LindenWang1/guandan-model. This copy must match the one the
// network was trained with (agents/features.mjs there), number for number.
//
// A decision is described by two vectors, both seen from the acting seat:
//   state  (STATE_DIM numbers): own hand, unseen cards, what each other seat
//          has played, card counts, the level and the trick on the table.
//   action (ACTION_DIM numbers): the move's shape and rank, the cards it uses
//          and the hand that would be left after it. Passing is an action too.
// Every number is in [0, 1], so a sample can be stored as one byte per value.
//
// Like the built-in AIs, the encoding uses only what a real player knows:
// its own cards, public card counts and the cards already played.

import { deck, wild } from "./engine.js";

export const TYPES = [
  "Single",
  "Pair",
  "Triple",
  "Full house",
  "Straight",
  "Tube",
  "Plate",
  "bomb", // 4- to 10-card bombs of one rank
  "Straight flush",
  "Four-joker bomb",
];
export const typeIndex = (type) =>
  type.endsWith("-card bomb") ? 7 : TYPES.indexOf(type);

const SUIT_ORDER = ["♠", "♥", "♣", "♦"];
const COUNT_DIM = 110; // 13 ranks x 8 + 2 jokers x 2 + wilds x 2

// Thermometer code of a card multiset: for ranks 2..A, bits "at least 1..8";
// for each joker "at least 1..2"; then "at least 1..2" wild hearts.
function counts(cards, level) {
  const n = new Array(17).fill(0);
  let wilds = 0;
  for (const c of cards) {
    if (wild(c, level)) wilds++;
    else n[c.r]++;
  }
  return { n, wilds };
}
function thermometer({ n, wilds }, out, o) {
  for (let r = 2; r <= 14; r++)
    for (let k = 1; k <= 8; k++) out[o++] = n[r] >= k ? 1 : 0;
  for (let r = 15; r <= 16; r++)
    for (let k = 1; k <= 2; k++) out[o++] = n[r] >= k ? 1 : 0;
  for (let k = 1; k <= 2; k++) out[o++] = wilds >= k ? 1 : 0;
  return o;
}
// Plain counts, scaled to [0, 1]: ranks 2..A out of 8, jokers and wilds out of 2.
function scaledCounts({ n, wilds }, out, o) {
  for (let r = 2; r <= 14; r++) out[o++] = n[r] / 8;
  out[o++] = n[15] / 2;
  out[o++] = n[16] / 2;
  out[o++] = wilds / 2;
  return o;
}
function seatCount(len, out, o) {
  out[o++] = len / 27;
  out[o++] = len === 0 ? 1 : 0;
  out[o++] = len === 1 ? 1 : 0;
  out[o++] = len === 2 ? 1 : 0;
  out[o++] = len === 3 ? 1 : 0;
  out[o++] = len > 0 && len <= 5 ? 1 : 0;
  out[o++] = len > 0 && len <= 10 ? 1 : 0;
  return o;
}
function moveShape(m, out, o) {
  const t = typeIndex(m.type);
  for (let i = 0; i < TYPES.length; i++) out[o++] = i === t ? 1 : 0;
  out[o++] = Math.min(m.value, 20) / 20;
  out[o++] = m.bomb / 12;
  out[o++] = m.cards.length / 10;
  return o;
}

export const STATE_DIM =
  COUNT_DIM + // own hand
  COUNT_DIM + // unseen cards (held by the other three seats)
  52 + // own hand by suit (ranks 2..A), for straight flushes
  3 * 16 + // cards played so far by partner, next and previous opponent
  3 * 7 + // card counts of partner, next and previous opponent
  13 + // level (2..A)
  1 + // own card count
  21; // the trick: leading?, its shape, owner, passes, owner's count
export const ACTION_DIM =
  1 + // pass
  TYPES.length +
  3 + // shape, rank, bomb size, length
  16 + // cards used
  COUNT_DIM + // hand left after the move
  1; // size of that hand

const relative = (p) => [(p + 2) % 4, (p + 1) % 4, (p + 3) % 4]; // partner, next, previous
const FULL_DECK = deck();

// Every card the player cannot see, and the cards each seat has played so far.
function cardHistory(g, hand) {
  const known = new Set(hand.map((c) => c.id));
  const playedBy = [[], [], [], []];
  for (const e of g.playedCards || [])
    for (const c of e.move.cards) {
      known.add(c.id);
      playedBy[e.player].push(c);
    }
  return { unseen: FULL_DECK.filter((c) => !known.has(c.id)), playedBy };
}
// Own natural cards by suit and rank (2..A), for straight flushes.
function suitPlane(hand, level, out, o) {
  for (const c of hand)
    if (!wild(c, level) && c.r <= 14)
      out[o + SUIT_ORDER.indexOf(c.s) * 13 + (c.r - 2)] += 0.5;
  return o + 52;
}
// The trick being followed: leading?, its shape, owner, passes, owner's count.
function trickFeatures(g, seats, out, o) {
  const trick = g.trick;
  out[o++] = trick ? 0 : 1;
  if (!trick) return o + TYPES.length + 3 + 3 + 3 + 1;
  moveShape(trick.move, out, o);
  o += TYPES.length + 3;
  const owner = seats.indexOf(trick.player);
  if (owner >= 0) out[o + owner] = 1;
  o += 3;
  out[o + Math.min(g.passes, 2)] = 1;
  o += 3;
  out[o++] = g.hands[trick.player].length / 27;
  return o;
}

export function encodeState(g, p, out = new Float32Array(STATE_DIM)) {
  out.fill(0);
  const level = g.level,
    hand = g.hands[p];
  const { unseen, playedBy } = cardHistory(g, hand);
  let o = 0;
  o = thermometer(counts(hand, level), out, o);
  o = thermometer(counts(unseen, level), out, o);
  o = suitPlane(hand, level, out, o);
  const seats = relative(p);
  for (const q of seats) o = scaledCounts(counts(playedBy[q], level), out, o);
  for (const q of seats) o = seatCount(g.hands[q].length, out, o);
  out[o + level - 2] = 1;
  o += 13;
  out[o++] = hand.length / 27;
  o = trickFeatures(g, seats, out, o);
  if (o !== STATE_DIM) throw Error(`state encoding size ${o}`);
  return out;
}

export function encodeAction(g, p, m, out = new Float32Array(ACTION_DIM)) {
  out.fill(0);
  const level = g.level,
    hand = g.hands[p];
  let o = 0;
  if (!m) {
    out[o++] = 1;
    o += TYPES.length + 3 + 16;
    o = thermometer(counts(hand, level), out, o);
    out[o++] = hand.length / 27;
  } else {
    o++;
    o = moveShape(m, out, o);
    o = scaledCounts(counts(m.cards, level), out, o);
    const used = new Set(m.cards.map((c) => c.id));
    const left = hand.filter((c) => !used.has(c.id));
    o = thermometer(counts(left, level), out, o);
    out[o++] = left.length / 27;
  }
  if (o !== ACTION_DIM) throw Error(`action encoding size ${o}`);
  return out;
}

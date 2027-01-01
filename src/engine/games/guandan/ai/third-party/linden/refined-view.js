// What the Neural AI's network sees: whole numbers about the table and about
// each move it may choose. They must match the ones it was trained with
// (describe() of agents/kernel/rollout.c in LindenWang1/guandan-model), number
// for number and in the same order.
//
// Everything here is what a person at the table knows: the player's own hand,
// the cards already played, who passed on what, and how many cards are left.

import { strength, wild } from "./engine.js";

// Natural cards of each rank, wild hearts, and the number of cards.
export function countCards(cards, level) {
  const natural = Array(17).fill(0);
  let wilds = 0;
  for (const c of cards) {
    if (wild(c, level)) wilds++;
    else natural[c.r]++;
  }
  return { natural, wilds, size: cards.length };
}
export const without = (hand, used) => ({
  natural: hand.natural.map((n, r) => n - used.natural[r]),
  wilds: hand.wilds - used.wilds,
  size: hand.size - used.size,
});
const isBombRank = (n, r) => r <= 14 && n >= 4;
const bombsIn = ({ natural }) =>
  natural.filter(isBombRank).length +
  (natural[15] === 2 && natural[16] === 2 ? 1 : 0);

const FORMS = [
  "Single",
  "Pair",
  "Triple",
  "Full house",
  "Straight",
  "Tube",
  "Plate",
];
export const formOf = (move) => FORMS.indexOf(move.type); // -1 for a bomb

// ---------- who passed on what ----------

// The seats that had their turn and passed after play i. The game keeps the
// plays of a hand but not the passes; they follow from the order of the plays.
// One case is unclear: a player goes out and the partner plays next. It is read
// as everyone passing and the partner leading, as in training.
function passedAfter(plays, i, g, isOut) {
  const { player } = plays[i],
    next = plays[i + 1]?.player,
    partnerLeads = isOut(player, i) && next === (player + 2) % 4,
    closed = next === undefined ? !g.trick : next === player || partnerLeads,
    stop = closed ? player : (next ?? g.turn);
  const seats = [];
  for (let s = (player + 1) % 4; s !== stop && s !== player; s = (s + 1) % 4)
    if (!isOut(s, i)) seats.push(s);
  return seats;
}
const MOST_EVENTS = 256;
// weak[seat][form]: 20 less the lowest play of that form the seat has let an
// opponent keep, or 0 if there was none.
export function passesSoFar(g) {
  const plays = g.playedCards ?? [],
    lastPlay = [-1, -1, -1, -1],
    weak = [0, 1, 2, 3].map(() => FORMS.map(() => 0));
  plays.forEach((e, i) => (lastPlay[e.player] = i));
  const isOut = (seat, i) => g.order.includes(seat) && lastPlay[seat] <= i;
  const events = plays.flatMap(({ player, move }, i) => [
    null, // the play itself
    ...passedAfter(plays, i, g, isOut).map((seat) => ({ seat, player, move })),
  ]);
  for (const pass of events.slice(-MOST_EVENTS)) {
    if (!pass || pass.seat % 2 === pass.player % 2) continue;
    const form = formOf(pass.move);
    if (form < 0) continue;
    const seen = weak[pass.seat];
    seen[form] = Math.max(seen[form], 20 - pass.move.value);
  }
  return weak;
}

// ---------- the numbers ----------

// The network was trained on whole numbers of one byte.
function whole(x) {
  if (x > 127) return 127;
  if (x < -127) return -127;
  return Math.trunc(x < 0 ? x - 0.5 : x + 0.5);
}
const flag = (yes) => (yes ? 1 : 0);
const oneOf = (index, length) =>
  Array.from({ length }, (_, i) => flag(i === index));
const topValue = (move) => Math.min(move.value, 20);
const ranksOf = ({ natural }) => natural.slice(2);

const countFlags = (n) => [
  flag(n === 0),
  flag(n === 1),
  flag(n === 2),
  flag(n >= 3 && n <= 5),
];
function trickNumbers(trick) {
  if (!trick) return [0, 0, ...oneOf(-1, FORMS.length)];
  const { move } = trick;
  return [topValue(move), move.bomb, ...oneOf(formOf(move), FORMS.length)];
}
const PASSES_SHOWN = 5; // singles to straights
// view: what refined-ai.js works out once for the player to move.
export function tableNumbers(view) {
  const { hand, unseen, level, trick, seats, counts, now, weak } = view;
  return [
    flag(!trick),
    ...seats.map((s) => flag(trick?.player === s)),
    hand.size,
    ...counts,
    ...counts.flatMap(countFlags),
    whole(now.score / 4),
    now.plays,
    bombsIn(hand),
    hand.wilds,
    hand.natural[15] + hand.natural[16],
    unseen.natural[16],
    unseen.natural[15],
    unseen.wilds,
    unseen.natural[level],
    level === 14 ? 0 : unseen.natural[14],
    unseen.natural.filter(isBombRank).length,
    ...trickNumbers(trick),
    level,
    ...ranksOf(hand),
    ...ranksOf(unseen),
    ...seats.flatMap((s) => weak[s].slice(0, PASSES_SHOWN)),
  ];
}

const passNumbers = ({ hand, now }) => {
  const numbers = Array(MOVE_NUMBERS - 2).fill(0);
  numbers[0] = 1;
  numbers[2] = now.plays;
  numbers[18] = hand.size;
  return numbers;
};
// Whether each other seat has passed on something no higher of this form.
const hasPassedOn = ({ seats, weak }, form, value) =>
  seats.map((s) => {
    const low = form < 0 ? 0 : weak[s][form];
    return flag(low && 20 - low <= value);
  });
// Ranks still hidden, as often as this play needs them, that beat it.
const NEEDED = [1, 2, 3, 3];
function hiddenAbove({ unseen, level }, form, value) {
  if (form < 0 || form > 3) return 0;
  const highest = form < 2 ? 16 : 14;
  let n = 0;
  for (let r = 2; r <= highest; r++)
    if (strength(r, level) > value && unseen.natural[r] >= NEEDED[form]) n++;
  return n;
}
// Cards of the play's main rank that stay behind; runs do not count.
const leftBehind = (rest, move) =>
  new Set(move.ranks).size === 1 || move.type === "Full house"
    ? rest.natural[move.ranks[0]]
    : 0;
// option: { move, used, rest, plan, boss } as refined-ai.js makes it.
function playNumbers(view, { move, used, rest, plan, boss }) {
  const { hand, counts, level, now } = view,
    form = formOf(move),
    size = move.cards.length,
    [partner, next, previous] = counts;
  return [
    0,
    whole((plan.score - now.score) / 4),
    plan.plays,
    flag(plan.plays === 1),
    flag(plan.plays === 2),
    flag(plan.plays === 3),
    ...oneOf(form, FORMS.length),
    flag(move.bomb),
    move.bomb,
    flag(move.type === "Straight flush"),
    topValue(move),
    size,
    rest.size,
    flag(boss),
    used.wilds,
    used.natural[15] + used.natural[16],
    bombsIn(rest) - bombsIn(hand),
    flag(boss && plan.plays === 1),
    flag(!boss && size === next),
    flag(!boss && size === previous),
    flag(size === partner),
    flag(!move.bomb && move.value >= 14),
    ...hasPassedOn(view, form, move.value),
    hiddenAbove(view, form, move.value),
    leftBehind(rest, move),
    used.natural[level],
  ];
}
// Each option's numbers: how far its score is behind the best, whether it is
// the best, and then what it does. An option without a move is a pass.
export function optionNumbers(view, options) {
  const lowest = Math.min(...options.map((o) => o.score)),
    first = options.findIndex((o) => o.score === lowest);
  return options.map((option, i) => [
    whole(option.score - lowest),
    flag(i === first),
    ...(option.move ? playNumbers(view, option) : passNumbers(view)),
  ]);
}

export const TABLE_NUMBERS = 86;
export const MOVE_NUMBERS = 36;

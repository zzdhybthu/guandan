// The Neural AI: Expert's way of choosing a move, with numbers tuned by
// self-play and a small network that adjusts them, also trained by self-play.
//
// It was made in LindenWang1/guandan-model, where it is the "refined Expert"
// (ml/DEEP.md). There it won 842 of 1,000 matches against DanZero, a
// published Guandan AI, under a plan fixed before the first match. This is the
// same player written for the browser: refined-ai.test.mjs replays its hands.
//
// 1. Score. Every legal move gets a score from the hand it leaves
//    (refined-plan.js) and from the table: who is close to finishing, what the
//    play gives away, what a bomb costs. The 65 numbers were set by self-play.
// 2. Adjust. The 24 moves that leave the best hands, and passing, go through a
//    network (86 numbers about the table and 36 about the move -> 64 -> 16 ->
//    1) that learned from millions of such choices how they tend to end. Its
//    answer is combined with the score, and the highest total is played.
//
// Like every level it sees only what a person would: its own hand, the card
// counts and the cards already played. Its numbers load on first use
// (loadRefined), so the other levels never pay for them.

import { moves, partnerWinning } from "./engine.js";
import { unseenCards } from "./expert-ai.js";
import { highRanks, makePlanner } from "./refined-plan.js";
import {
  MOVE_NUMBERS,
  TABLE_NUMBERS,
  countCards,
  formOf,
  optionNumbers,
  passesSoFar,
  tableNumbers,
  without,
} from "./refined-view.js";

const CONSIDERED = 24; // moves the network looks at, besides passing

// ---------- 1. the scores: lower is better ----------
// The sums keep the order of choose() in rollout.c, so that both round alike.

const LEAD_WEIGHTS = [
  "leadSingle",
  "leadPair",
  "leadTriple",
  "leadFull",
  "leadStraight",
  "leadTube",
  "leadPlate",
];
// A bomb counts as 20, above every ordinary play.
const height = (move) => (move.bomb ? 20 : move.value);
function bombCost(move, W) {
  const size = (move.cards.length - 4) * W.bombLength;
  return move.type.endsWith("-card bomb")
    ? size + move.value * W.bombHeight
    : size;
}
const nextIsClose = ({ counts: [, next] }) => next > 0 && next <= 5;

// Once two plays or fewer would be left, whether anything can beat this one.
const NEARLY_DONE = {
  lead: { sure: "leadLastBoss", open: "leadLast", sureOfTwo: "leadTwoBoss" },
  follow: {
    sure: "followLastBoss",
    open: "followLast",
    sureOfTwo: "followTwoBoss",
  },
};
function nearlyDone({ plan, boss }, names, W) {
  if (plan.plays > 2) return 0;
  if (plan.plays === 2) return boss ? W[names.sureOfTwo] : 0;
  return W[boss ? names.sure : names.open];
}
// A small shape that a partner who is nearly out can follow with their last.
const feedsPartner = (move, partner) =>
  partner > 0 && partner <= 2 && move.cards.length === partner && !move.bomb;

// An opponent holding just as many cards could go out on it.
function feedingOpponents(score, size, { W, counts: [, ...opponents] }) {
  for (const count of opponents) if (count === size) score += W.feedOpponent;
  return score;
}

function leadShape(move, { W, late }) {
  const cost = move.bomb ? bombCost(move, W) : W[LEAD_WEIGHTS[formOf(move)]];
  return height(move) * W.leadHeightLate * late + cost;
}
function leadScore(option, view) {
  const { move, rest, plan, boss } = option,
    { W, counts, danger } = view,
    size = move.cards.length,
    t = height(move);
  let score = plan.score + t * W.leadHeight;
  score += leadShape(move, view);
  if (move.bomb) score += danger ? W.leadBombDanger : W.leadBomb;
  score -= size * W.leadLength;
  if (boss) score -= rest.size <= 12 ? W.leadBoss : W.leadBossEarly;
  if (!move.bomb && nextIsClose(view)) score -= t * W.leadNear;
  score -= nearlyDone(option, NEARLY_DONE.lead, W);
  if (feedsPartner(move, counts[0])) score -= W.feedPartner - t * 0.4;
  return boss ? score : feedingOpponents(score, size, view);
}

function followShape({ move, plan }, { W, trick, late }) {
  if (!move.bomb) return move.value * W.followHeightLate * late;
  const overPlay = trick.move.bomb ? 0 : trick.move.value * W.bombTrick;
  return bombCost(move, W) + overPlay + plan.score * W.bombPlan;
}
// Unlike the other levels, it may take a trick from its own partner.
function overPartner({ move }, { W, trick, partnerLeads }) {
  if (!partnerLeads) return 0;
  if (move.bomb) return W.overPartnerBomb;
  return W.overPartner + trick.move.value * W.overPartnerHeight;
}
function followBombCost({ rest }, { W, danger }) {
  if (danger) return W.followBombDanger;
  if (rest.size <= 6) return W.followBombClose;
  return W.followBomb + rest.size * W.followBombRest;
}
const ACE = 14;
function followScore(option, view) {
  const { move, rest, plan, boss } = option,
    { W, trick } = view;
  let score = plan.score + height(move) * W.followHeight;
  score += followShape(option, view);
  if (!move.bomb && nextIsClose(view)) score -= move.value * W.followNear;
  score -= nearlyDone(option, NEARLY_DONE.follow, W);
  score += overPartner(option, view);
  if (move.bomb) {
    score += followBombCost(option, view);
    return trick.move.bomb ? score - 2 : score;
  }
  if (boss) return score - (rest.size <= 10 ? W.followBoss : 2);
  return move.value >= ACE ? score + W.followHigh : score;
}

// Letting an opponent keep the trick costs more the closer they are to going out.
function yieldTo(score, { W, seats, trick, trickCount, closest }) {
  if (trickCount > 0 && trickCount <= 6) score += W.passDanger - trickCount * 3;
  if (trickCount === 0 || closest <= 2) score += W.passCritical;
  // The next player holds the trick, so the partner has passed on it already.
  if (trick.player === seats[1]) score += W.passLast;
  return score;
}
function yieldShape({ W, trick, closest }) {
  const near = closest < 10 ? (10 - closest) * W.passNear : 0;
  return trick.move.value * W.passHeight + near;
}
function passScore(view) {
  const { W, hand, now, counts, partnerLeads } = view,
    [partner] = counts;
  let score = now.score + W.passBase;
  if (now.plays === 1) score += W.passLastPlay;
  if (!partnerLeads) score = yieldTo(score, view);
  score += hand.size * W.passCards + (partnerLeads ? 0 : yieldShape(view));
  if (partner && partner < 10) score += (10 - partner) * W.passPartnerNear;
  if (partner === 1 || partner === 2) score += W.passPartner;
  return score;
}

// ---------- 2. the network ----------

const HIDDEN = 64,
  SECOND = 16;
// All arithmetic is in 32-bit floats, as in training: every product is rounded
// before it is added, and a Float32Array rounds each sum.
const float = Math.fround;
function addRows(sums, inputs, weights) {
  const width = sums.length;
  inputs.forEach((x, i) => {
    if (!x) return;
    for (let j = 0, at = i * width; j < width; j++, at++)
      sums[j] += float(x * weights[at]);
  });
}
const positive = (sums) => sums.map((x) => (x > 0 ? x : 0));

function networkScore(net, table, option) {
  const first = table.slice();
  addRows(first, option, net.option);
  const second = net.secondBase.slice();
  addRows(second, positive(first), net.second);
  let out = 0;
  second.forEach((x, i) => {
    if (x > 0) out = float(out + float(x * net.out[i]));
  });
  return out;
}
// The option with the highest total of the network's answer and its own score.
function bestOption(net, view, options) {
  const table = net.tableBase.slice();
  addRows(table, tableNumbers(view), net.table);
  const numbers = optionNumbers(view, options),
    lowest = Math.min(...options.map((o) => o.score));
  let best = null,
    highest = -Infinity;
  options.forEach((option, i) => {
    const total =
      networkScore(net, table, numbers[i]) -
      net.scoreWeight * (option.score - lowest);
    if (total > highest) [best, highest] = [option, total];
  });
  return best;
}

// ---------- the choice ----------

// Nothing outside the player's hand can beat it, bombs aside.
const nothingBeats = (move, unseen, level) =>
  !move.bomb && !moves(unseen, level, move).some((other) => !other.bomb);

function viewFrom(ai, g, p) {
  const { level, trick } = g,
    hand = countCards(g.hands[p], level),
    hidden = unseenCards(g, p),
    unseen = countCards(hidden, level),
    seats = [(p + 2) % 4, (p + 1) % 4, (p + 3) % 4], // partner, next, previous
    counts = seats.map((s) => g.hands[s].length),
    closest = Math.min(counts[1] || Infinity, counts[2] || Infinity),
    high = highRanks(unseen, level),
    planner = (ai.planners[level] ??= makePlanner(level, ai.weights)),
    plan = (cards) => planner(cards, high);
  return {
    W: ai.weights,
    level,
    trick,
    trickCount: trick && g.hands[trick.player].length,
    partnerLeads: partnerWinning(g, p),
    hand,
    hidden,
    unseen,
    seats,
    counts,
    closest,
    danger: closest <= ai.weights.dangerAt,
    late: 1 - hand.size / 27,
    plan,
    now: plan(hand),
    weak: passesSoFar(g),
  };
}
// The moves worth a closer look: those that leave the best hands.
function shortlist(view, legal) {
  return legal
    .map((move) => {
      const used = countCards(move.cards, view.level),
        rest = without(view.hand, used);
      return { move, used, rest, plan: view.plan(rest) };
    })
    .sort((a, b) => a.plan.score - b.plan.score)
    .slice(0, CONSIDERED);
}

// The AI's move for seat p: a move from engine.moves, or null to pass.
export function chooseRefined(ai, g, p) {
  const legal = moves(g.hands[p], g.level, g.trick?.move);
  if (!legal.length) return null;
  const finish = legal.find((m) => m.cards.length === g.hands[p].length);
  if (finish) return finish;
  const view = viewFrom(ai, g, p),
    scoreOf = g.trick ? followScore : leadScore;
  const plays = shortlist(view, legal).map((option) => {
    const boss = nothingBeats(option.move, view.hidden, g.level);
    const known = { ...option, boss };
    return { ...known, score: scoreOf(known, view) };
  });
  const pass = { move: null, score: g.trick ? passScore(view) : 0 };
  return bestOption(ai.net, view, g.trick ? [pass, ...plays] : plays).move;
}

// Tuned Expert without the neural refiner: chooses solely by the 65 self-play-tuned weights.
export function chooseTuned(ai, g, p) {
  const legal = moves(g.hands[p], g.level, g.trick?.move);
  if (!legal.length) return null;
  const finish = legal.find((m) => m.cards.length === g.hands[p].length);
  if (finish) return finish;
  const view = viewFrom(ai, g, p),
    scoreOf = g.trick ? followScore : leadScore;
  const plays = shortlist(view, legal).map((option) => {
    const boss = nothingBeats(option.move, view.hidden, g.level);
    const known = { ...option, boss };
    return { ...known, score: scoreOf(known, view) };
  });
  const all = g.trick ? [{ move: null, score: passScore(view) }, ...plays] : plays;
  let best = all[0];
  for (let i = 1; i < all.length; i++) if (all[i].score < best.score) best = all[i];
  return best.move;
}

// data: the module written by ai/build-refined.mjs. The network's numbers come
// in one list, in this order.
export function readRefined({ weights, net }) {
  const bytes = Uint8Array.from(atob(net), (c) => c.charCodeAt(0)),
    numbers = new Float32Array(bytes.buffer);
  let at = 0;
  const take = (n) => numbers.subarray(at, (at += n));
  const parts = {
    scoreWeight: take(1)[0],
    table: take(TABLE_NUMBERS * HIDDEN),
    option: take(MOVE_NUMBERS * HIDDEN),
    tableBase: take(HIDDEN),
    second: take(HIDDEN * SECOND),
    secondBase: take(SECOND),
    out: take(SECOND),
  };
  if (at !== numbers.length)
    throw Error(`A network of ${numbers.length} numbers, not ${at}.`);
  return { weights, net: parts, planners: {} };
}

let loading = null;
// Loads the bundled numbers once; resolves to the AI. A failed load is
// forgotten, so it can be tried again; some browsers need a reload for that.
export function loadRefined() {
  loading ||= import("./refined-weights.js").then(
    (m) => readRefined(m.default),
    (error) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

// Expert practice AI.
//
// Uses only information a real player has: its own hand, the public card
// counts, and every card already played this hand (g.playedCards). It never
// reads opponents' or its partner's card faces.
//
// 1. Plan. Split the hand into the fewest plays (straights, tubes, plates,
//    full houses, bombs...) and score that plan: fewer plays is better, bombs
//    and high "control" cards are worth keeping, wilds stay flexible.
// 2. Track. Cards not in this hand and not yet played are "unseen". A move no
//    unseen non-bomb combination can beat is a sure way to win the lead.
// 3. Choose. Every legal move (and passing) is scored as "plan of the cards
//    left after it" plus table context: help a partner who is almost out,
//    avoid feeding an opponent who is almost out, save bombs until needed.

import {
  deck,
  moves,
  partnerWinning,
  returnableCards,
  strength,
  wild,
} from "./engine.js";

// Every tunable number in one place. A training/tuning script can pass its own
// object to chooseExpert(g, p, weights) and compare win rates in ai/arena.mjs.
export const DEFAULT_WEIGHTS = Object.freeze({
  play: 10, // cost of each play still needed to empty the hand
  bombKeep: 9, // value of holding a bomb in reserve
  control: 3, // value of a high single/pair/triple (A, level card, joker)
  spareWild: 4, // value of an unused wild card
  leadHeight: 0.6, // leading: prefer low cards
  leadBomb: 18, // leading with a bomb when no opponent is close to finishing
  leadBombDanger: 4, // ... and when one is
  leadLength: 0.8, // leading: prefer shedding long combinations
  leadBoss: 8, // leading a combination nobody can beat, near the end
  feedPartner: 14, // leading a shape a nearly-finished partner can follow
  feedOpponent: 16, // leading a shape a nearly-finished opponent can follow
  passBase: 3, // giving up the trick
  passDanger: 30, // ... when its owner is close to finishing
  passCritical: 12, // ... when an opponent has finished or holds 1-2 cards
  followHeight: 0.35, // following: prefer low cards
  followBomb: 22, // bombing an ordinary trick
  followBombDanger: 2, // bombing when an opponent is close to finishing
  followBombClose: 6, // bombing when we are close to finishing
  followBoss: 6, // following with a combination nobody can beat, near the end
});

// ---------- 1. hand planning ----------

function countsOf(cards, level) {
  const counts = Array(17).fill(0);
  let wilds = 0;
  for (const c of cards) {
    if (wild(c, level)) wilds++;
    else counts[c.r]++;
  }
  return { counts, wilds };
}

// Runs use natural order, A may be low (index 1) or high (14).
const runRank = (i) => (i === 1 ? 14 : i);

// Adds one rank's leftover count to the tally of plays still needed.
function tallyRank(tally, count, high) {
  if (!count) return;
  tally.plays++;
  if (count >= 4) {
    tally.bombs++;
    return;
  }
  if (high) tally.controls++;
  if (count === 3) tally.triples++;
  else if (count === 2) tally.pairs++;
  else tally.singles++;
}
// Jokers: four of them are the top bomb; otherwise same-colour pairs or singles.
function tallyJokers(tally, counts) {
  if (counts[15] === 2 && counts[16] === 2) {
    tally.bombs += 2; // worth more than an ordinary bomb
    tally.plays++;
    return;
  }
  for (const r of [15, 16]) {
    if (!counts[r]) continue;
    tally.plays++;
    tally.controls += counts[r] === 2 ? 2 : 1;
  }
}

function leftoverScore(counts, wilds, level, runs, W) {
  const tally = {
    plays: runs,
    bombs: 0,
    controls: 0,
    singles: 0,
    pairs: 0,
    triples: 0,
  };
  for (let r = 2; r <= 14; r++)
    tallyRank(tally, counts[r], strength(r, level) >= 14);
  tallyJokers(tally, counts);
  // A triple carries a pair as a full house: one play instead of two.
  let plays = tally.plays - Math.min(tally.triples, tally.pairs);
  // Each wild turns a loose single into a pair (or tops up a run), saving a play.
  const used = Math.min(wilds, tally.singles);
  plays -= used;
  const spareWilds = wilds - used;
  return (
    plays * W.play -
    tally.bombs * W.bombKeep -
    tally.controls * W.control -
    spareWilds * W.spareWild
  );
}

// Run shapes the planner tries to lift out: [length, copies per rank].
const PLAN_RUNS = [
  [5, 1],
  [3, 2],
  [2, 3],
];
// Never break a bomb to make a run.
function runFits(counts, start, length, copies) {
  for (let i = 0; i < length; i++) {
    const c = counts[runRank(start + i)];
    if (c < copies || c >= 4) return false;
  }
  return true;
}
function shiftRun(counts, start, length, change) {
  for (let i = 0; i < length; i++) counts[runRank(start + i)] += change;
}

function planScore(cards, level, W = DEFAULT_WEIGHTS) {
  const { counts, wilds } = countsOf(cards, level);
  const memo = new Map();
  // The best score reachable by lifting one more run out of the hand.
  const bestWithAnotherRun = (runs, depth) => {
    let best = Infinity;
    for (const [length, copies] of PLAN_RUNS)
      for (let start = 1; start + length - 1 <= 14; start++) {
        if (!runFits(counts, start, length, copies)) continue;
        shiftRun(counts, start, length, -copies);
        best = Math.min(best, search(runs + 1, depth + 1));
        shiftRun(counts, start, length, copies);
      }
    return best;
  };
  const search = (runs, depth) => {
    const key = counts.join(",") + "|" + runs;
    if (memo.has(key)) return memo.get(key);
    let best = leftoverScore(counts, wilds, level, runs, W);
    if (depth < 4) best = Math.min(best, bestWithAnotherRun(runs, depth));
    memo.set(key, best);
    return best;
  };
  return search(0, 0);
}

// ---------- 2. card tracking ----------

export function unseenCards(g, p) {
  const known = new Set(g.hands[p].map((c) => c.id));
  for (const entry of g.playedCards || [])
    for (const c of entry.move.cards) known.add(c.id);
  return deck().filter((c) => !known.has(c.id));
}

// True when no unseen cards can form a non-bomb combination that beats m.
function isBoss(m, unseen, level) {
  if (m.bomb) return false;
  return !moves(unseen, level, m).some((x) => !x.bomb);
}

// ---------- 3. move choice ----------

const without = (hand, m) => {
  const used = new Set(m.cards.map((c) => c.id));
  return hand.filter((c) => !used.has(c.id));
};
const memoize = (keyOf, compute) => {
  const cache = new Map();
  return (m) => {
    const key = keyOf(m);
    if (!cache.has(key)) cache.set(key, compute(m));
    return cache.get(key);
  };
};
const cardsKey = (m) =>
  m.cards
    .map((c) => c.id)
    .sort()
    .join();
const top = (m) => (m.bomb ? 20 : m.value);

// Everything the scoring below needs to know about the table, worked out once.
function expertContext(g, p, hand, W) {
  const level = g.level,
    count = (i) => g.hands[i].length,
    opponents = [(p + 1) % 4, (p + 3) % 4],
    oppMin = Math.min(...opponents.map((i) => count(i) || Infinity)),
    unseen = unseenCards(g, p);
  return {
    g,
    hand,
    level,
    W,
    count,
    partner: (p + 2) % 4,
    opponents,
    oppMin,
    danger: oppMin <= 6,
    boss: memoize(
      (m) => m.key,
      (m) => isBoss(m, unseen, level),
    ),
    after: memoize(cardsKey, (m) => planScore(without(hand, m), level, W)),
    rest: (m) => hand.length - m.cards.length,
  };
}

// Feed a partner who is nearly out with a small, matching shape.
function feedsPartner(m, ctx) {
  const pc = ctx.count(ctx.partner);
  return pc > 0 && pc <= 2 && m.cards.length === pc && !m.bomb;
}
// Do not hand an almost-finished opponent an easy matching shape.
function addOpponentFeeding(score, m, ctx) {
  for (const o of ctx.opponents) {
    const oc = ctx.count(o);
    if (oc > 0 && oc === m.cards.length && !ctx.boss(m))
      score += ctx.W.feedOpponent;
  }
  return score;
}
function leadScore({ m, s }, ctx) {
  const { W } = ctx;
  let score = s + top(m) * W.leadHeight;
  if (m.bomb) score += ctx.danger ? W.leadBombDanger : W.leadBomb;
  // Shed long combinations early; they are hard to play later.
  score -= m.cards.length * W.leadLength;
  // A lead nobody can beat keeps control, most valuable near the end.
  if (ctx.rest(m) <= 12 && ctx.boss(m)) score -= W.leadBoss;
  if (feedsPartner(m, ctx)) score -= W.feedPartner - top(m) * 0.4;
  return addOpponentFeeding(score, m, ctx);
}
function bestLead(ranked, ctx) {
  let best = null;
  for (const item of ranked) {
    const score = leadScore(item, ctx);
    if (!best || score < best.score) best = { m: item.m, score };
  }
  return best.m;
}

// Giving up the trick costs more when its owner is close to finishing.
function passScore(ctx) {
  const { W } = ctx,
    leaderCards = ctx.count(ctx.g.trick.player);
  let score = planScore(ctx.hand, ctx.level, W) + W.passBase;
  if (leaderCards > 0 && leaderCards <= 6)
    score += W.passDanger - leaderCards * 3;
  if (leaderCards === 0 || ctx.oppMin <= 2) score += W.passCritical;
  return score;
}
// Bombs are for stopping a near-finished opponent or closing out.
function followBombCost(m, ctx) {
  const { W } = ctx;
  if (ctx.danger) return W.followBombDanger;
  return ctx.rest(m) <= 6 ? W.followBombClose : W.followBomb;
}
function followScore({ m, s }, ctx) {
  const { W } = ctx;
  let score = s + top(m) * W.followHeight;
  if (m.bomb) {
    score += followBombCost(m, ctx);
    if (ctx.g.trick.move.bomb) score -= 2;
  }
  if (ctx.boss(m)) score -= ctx.rest(m) <= 10 ? W.followBoss : 2;
  return score;
}
// Following an opponent's combination: compare playing with passing.
function bestFollow(ranked, ctx) {
  let best = { m: null, score: passScore(ctx) };
  for (const item of ranked) {
    const score = followScore(item, ctx);
    if (score < best.score) best = { m: item.m, score };
  }
  return best.m;
}

export function chooseExpert(g, p, W = DEFAULT_WEIGHTS) {
  const hand = g.hands[p],
    options = moves(hand, g.level, g.trick?.move);
  if (!options.length) return null;
  const finish = options.find((m) => m.cards.length === hand.length);
  if (finish) return finish;
  // Partner is winning the trick: let it stand.
  if (partnerWinning(g, p)) return null;
  const ctx = expertContext(g, p, hand, W);
  // Pre-filter: only examine the most plan-friendly candidates in depth.
  const ranked = options
    .map((m) => ({ m, s: ctx.after(m) }))
    .sort((a, b) => a.s - b.s)
    .slice(0, 24);
  return g.trick ? bestFollow(ranked, ctx) : bestLead(ranked, ctx);
}

// Which card to hand back after receiving tribute: the one whose loss hurts
// the hand plan least, preferring low cards.
export function chooseTributeReturn(hand, receivedId, level) {
  let best = null;
  const allowed = returnableCards(hand, receivedId);
  for (const c of allowed) {
    if (wild(c, level)) continue;
    const rest = hand.filter((x) => x.id !== c.id);
    const score = planScore(rest, level) + strength(c.r, level) * 1.5;
    if (!best || score < best.score) best = { c, score };
  }
  return best?.c ?? allowed[0];
}

export const _test = { planScore, isBoss };

// How good a hand is, for the Neural AI (refined-ai.js): the best way to split
// it into plays, scored by the tuned weights. Lower is better.
//
// This is planScore() of agents/kernel/rollout.c in LindenWang1/guandan-model,
// where the weights were tuned. It adds the same numbers in the same order, so
// both reach exactly the same score.
//
// Up to four runs (straights, tubes, plates) are taken out of the hand in every
// possible way and what is left is scored rank by rank. A bomb is never broken
// up, so every other rank has 0 to 3 cards: two bits each in one number, with
// 2 in the lowest bits and the Ace in the highest. Everything about three ranks
// at a time is then one lookup, and shifts find every run at once.

// The low bit of every rank, with the Ace below the 2 as well as at the top.
const WITH_LOW_ACE = 0x5555555;
const MOST_RUNS = 4;

function bitCount(x) {
  let n = 0;
  for (; x; x &= x - 1) n++;
  return n;
}

const isLow = (r, level) => r <= 10 && r !== level;
const LOOSE = [null, "lowSingle", "lowPair", "lowTriple"];
// One rank with `count` cards, 1 to 3, left over as its own play.
function addLoose(part, r, count, level, W) {
  part.score += W.play;
  if (r === 14 || r === level) part.score -= W.control;
  if (r === level) part.score -= W.ctrlLevel;
  if (isLow(r, level)) part.score += W[LOOSE[count]];
  part.ranks++;
  if (count === 3) part.triples++;
  else if (count === 2) part.pairs++;
  else part.singles++;
}
// parts[t][x]: what the ranks 2 + 3t to 4 + 3t count for, holding the cards x.
function buildParts(level, W) {
  return Array.from({ length: 5 }, (_, t) =>
    Array.from({ length: 64 }, (_, x) => {
      const part = { score: 0, triples: 0, pairs: 0, singles: 0, ranks: 0 };
      for (let i = 0; i < 3; i++) {
        const r = 2 + 3 * t + i,
          count = (x >> (2 * i)) & 3;
        if (count && r <= 14) addLoose(part, r, count, level, W);
      }
      return part;
    }),
  );
}

// Each kind of run: where one can start in the ranks e (Ace low and high), its
// cards from the first rank on, and the weight for playing it.
const RUNS = [
  {
    starts(e) {
      const held = (e | (e >> 1)) & WITH_LOW_ACE,
        two = held & (held >> 2);
      return two & (two >> 4) & (held >> 8);
    },
    cards: 0x155,
    weight: "runStraight",
  },
  {
    starts(e) {
      const held = (e >> 1) & WITH_LOW_ACE;
      return held & (held >> 2) & (held >> 4);
    },
    cards: 0x2a,
    weight: "runTube",
  },
  {
    starts(e) {
      const held = e & (e >> 1) & WITH_LOW_ACE;
      return held & (held >> 2);
    },
    cards: 0xf,
    weight: "runPlate",
  },
];
const withLowAce = (x) => (x << 2) | (x >> 24);
const withoutRun = (x, out) => x - (out >> 2) - ((out & 3) << 24);

// A hand by rank: natural cards of each rank, and wild hearts.
function bombsOf({ natural }) {
  let bombs = 0,
    extra = 0, // cards of bombs above four
    rest = 0; // the other ranks, two bits each
  for (let r = 2; r <= 14; r++) {
    if (natural[r] >= 4) {
      bombs++;
      extra += natural[r] - 4;
    } else rest |= natural[r] << (2 * (r - 2));
  }
  return { bombs, extra, rest };
}
// Jokers: all four are the top bomb; otherwise each colour is one play.
function jokerPlan(small, big, W) {
  if (small === 2 && big === 2)
    return { plays: 1, score: W.play - 2 * W.bombKeep };
  const plays = (small > 0) + (big > 0);
  return {
    plays,
    score:
      plays * W.play -
      (small + big) * W.control -
      small * W.ctrlSmall -
      big * W.ctrlBig,
  };
}

// A planner for one level. plan(hand, high) gives the hand's score and the
// fewest plays any split of it needs. high: the ranks almost nothing hidden
// can top (highRanks below), which are worth ctrlTop each.
export function makePlanner(level, W) {
  const parts = buildParts(level, W);
  let wilds = 0,
    high = 0,
    fewest = 0;
  // What is left once `runs` runs are out: pairs ride on triples in full
  // houses, and wild hearts complete loose singles.
  function leftover(x, runs) {
    const a = parts[0][x & 63],
      b = parts[1][(x >> 6) & 63],
      c = parts[2][(x >> 12) & 63],
      d = parts[3][(x >> 18) & 63],
      e = parts[4][x >> 24];
    const triples = a.triples + b.triples + c.triples + d.triples + e.triples,
      pairs = a.pairs + b.pairs + c.pairs + d.pairs + e.pairs,
      singles = a.singles + b.singles + c.singles + d.singles + e.singles,
      ranks = a.ranks + b.ranks + c.ranks + d.ranks + e.ranks;
    const riding = Math.min(triples, pairs),
      used = Math.min(wilds, singles);
    fewest = Math.min(fewest, runs + ranks - riding - used);
    let score =
      a.score +
      b.score +
      c.score +
      d.score +
      e.score +
      (runs - riding - used) * W.play -
      (wilds - used) * W.spareWild;
    if (high) score -= bitCount((x | (x >> 1)) & high) * W.ctrlTop;
    return score;
  }
  // Runs come out in one fixed order (straights, tubes, plates, each from the
  // lowest), so every set of runs is tried once.
  function best(x, kind, from, runs) {
    let score = leftover(x, runs);
    if (runs === MOST_RUNS) return score;
    const e = withLowAce(x);
    for (; kind < RUNS.length; kind++, from = 0) {
      const run = RUNS[kind];
      let starts = (run.starts(e) >> from) << from;
      for (; starts; starts &= starts - 1) {
        const at = 31 - Math.clz32(starts & -starts),
          rest = withoutRun(x, run.cards << at);
        const other = best(rest, kind, at, runs + 1) + W[run.weight];
        if (other < score) score = other;
      }
    }
    return score;
  }
  return function plan(hand, highBits = 0) {
    const { bombs, extra, rest } = bombsOf(hand),
      jokers = jokerPlan(hand.natural[15], hand.natural[16], W);
    wilds = hand.wilds;
    high = highBits;
    fewest = 99;
    let score = bombs * W.play - bombs * W.bombKeep - extra * W.bombSize;
    score += jokers.score;
    score += best(rest, 0, 0, 0);
    return { score, plays: fewest + bombs + jokers.plays };
  };
}

// The ranks, two bits each, that no more than two hidden cards beat as singles.
export function highRanks(unseen, level) {
  let above = unseen.natural[16] + unseen.natural[15],
    high = 0;
  const falling = [level];
  for (let r = 14; r >= 2; r--) if (r !== level) falling.push(r);
  for (const r of falling) {
    if (above > 2) break;
    high |= 1 << (2 * (r - 2));
    above += unseen.natural[r] + (r === level ? unseen.wilds : 0);
  }
  return high;
}

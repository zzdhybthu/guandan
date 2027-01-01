import { emptyScorebook, promotionFor, recordScore } from "./scorebook.js";
import { chooseExpert } from "./expert-ai.js";
// A move the rules do not allow. Its message is written for the player.
export class RuleError extends Error {
  name = "RuleError";
}
export const SUITS = ["♠", "♥", "♣", "♦"];
export const names = ["You", "River", "Jade", "Lotus"];
export const rankName = (r) =>
  ({ 11: "J", 12: "Q", 13: "K", 14: "A", 15: "Small Joker", 16: "Big Joker" })[
    r
  ] || String(r);
export const wild = (c, l) => c.r === l && c.s === "♥";
export const strength = (r, l) => (r >= 15 ? r + 2 : r === l ? 16 : r);
// Standard tribute rule: the card handed back must be a 10 or lower. A hand
// with no such card may return any card.
export const RETURN_MAX = 10;
export function returnableCards(hand, receivedId = null) {
  const others = hand.filter((c) => c.id !== receivedId);
  const low = others.filter((c) => c.r <= RETURN_MAX);
  return low.length ? low : others.length ? others : hand;
}
// The card handed back when nobody chooses: the lowest one the rule allows.
export const lowestReturnable = (hand, receivedId, level) =>
  sorted(returnableCards(hand, receivedId), level)[0];
export function deck() {
  let a = [];
  for (let d = 0; d < 2; d++) {
    for (let r = 2; r <= 14; r++)
      for (const s of SUITS) a.push({ id: `${d}-${r}-${s}`, r, s });
    for (let r = 15; r <= 16; r++) a.push({ id: `${d}-${r}`, r, s: "★" });
  }
  return a;
}
export function shuffled(random = Math.random) {
  let a = deck();
  for (let i = a.length - 1; i > 0; i--) {
    let j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
export function sorted(cards, l, suit = false) {
  return [...cards].sort(
    (a, b) =>
      (suit ? SUITS.indexOf(a.s) - SUITS.indexOf(b.s) : 0) ||
      strength(a.r, l) - strength(b.r, l) ||
      SUITS.indexOf(a.s) - SUITS.indexOf(b.s) ||
      a.id.localeCompare(b.id),
  );
}
const templateCache = new Map();
// How many cards of each rank a template takes, kept beside the templates so
// it never travels with a move.
const rankNeeds = new WeakMap();
function rankTally(ranks) {
  const tally = new Map();
  for (const r of ranks) tally.set(r, (tally.get(r) || 0) + 1);
  return tally;
}
// Bomb tiers: 4 and 5 of a kind sit below a straight flush (6), so 6 or more
// of a kind start one tier higher.
const bombTier = (n) => (n < 6 ? n : n + 1);
// Run shapes: [type, ranks in a row, copies of each rank].
const RUN_SHAPES = [
  ["Straight", 5, 1],
  ["Tube", 3, 2],
  ["Plate", 2, 3],
];
// Runs use natural order; a start of 1 means the Ace plays low.
const runRanks = (start, length, copies) =>
  Array.from({ length }, (_, i) => (start + i === 1 ? 14 : start + i)).flatMap(
    (r) => Array(copies).fill(r),
  );
function addRankTemplates(add, r, l) {
  const value = strength(r, l);
  add("Single", [r], value);
  add("Pair", [r, r], value);
  if (r > 14) return;
  add("Triple", [r, r, r], value);
  for (let p = 2; p <= 16; p++)
    if (p !== r) add("Full house", [r, r, r, p, p], value);
  for (let n = 4; n <= 10; n++)
    add(`${n}-card bomb`, Array(n).fill(r), value, bombTier(n));
}
function addRunTemplates(add, [type, length, copies]) {
  for (let start = 1; start <= 15 - length; start++) {
    const ranks = runRanks(start, length, copies),
      top = start + length - 1;
    add(type, ranks, top);
    if (type === "Straight")
      for (const s of SUITS) add("Straight flush", ranks, top, 6, s);
  }
}
export function templates(l) {
  if (templateCache.has(l)) return templateCache.get(l);
  const t = [];
  const add = (type, ranks, value, bomb = 0, suit = null) => {
    const template = { type, ranks, value, bomb, suit };
    rankNeeds.set(template, [...rankTally(ranks)]);
    t.push(template);
  };
  for (let r = 2; r <= 16; r++) addRankTemplates(add, r, l);
  for (const shape of RUN_SHAPES) addRunTemplates(add, shape);
  add("Four-joker bomb", [15, 15, 16, 16], 99, 12);
  templateCache.set(l, t);
  return t;
}
// A natural card of the rank (and suit, for a flush), else a wild heart.
// Wild hearts never stand in for a joker.
function cardFor(r, t, natural, wilds, used) {
  const match = natural.find(
    (c) => c.r === r && (!t.suit || c.s === t.suit) && !used.has(c.id),
  );
  if (match || r >= 15) return match;
  return wilds.find((c) => !used.has(c.id));
}
function assignCards(hand, t, l) {
  const wilds = hand.filter((c) => wild(c, l)),
    natural = hand.filter((c) => !wild(c, l));
  const used = new Set(),
    cards = [],
    as = [];
  for (const r of t.ranks) {
    const c = cardFor(r, t, natural, wilds, used);
    if (!c) return null;
    used.add(c.id);
    cards.push(c);
    as.push({ r, s: t.suit || c.s });
  }
  return { cards, as, natural, used };
}
// A wild alone, or a pair of wilds, can only be the level rank itself.
function wildsOnlyAsLevel(t, cards, l) {
  if (t.ranks[0] === l) return true;
  if (t.type === "Single") return !wild(cards[0], l);
  return t.type !== "Pair" || !cards.every((c) => wild(c, l));
}
// A plain straight must mix suits, or it would be a straight flush. Returns
// false when the hand cannot make the mixed version.
function mixStraightSuits(t, { cards, as, natural, used }, l) {
  if (t.type !== "Straight" || new Set(as.map((c) => c.s)).size !== 1)
    return true;
  const wildIndex = cards.findIndex((c) => wild(c, l));
  if (wildIndex >= 0) {
    as[wildIndex].s = SUITS.find((s) => s !== as[0].s);
    return true;
  }
  // A hand may contain both a flush and a mixed-suit straight of the same ranks.
  const alternate = natural.find(
    (c) => t.ranks.includes(c.r) && c.s !== as[0].s && !used.has(c.id),
  );
  if (!alternate) return false;
  const index = t.ranks.indexOf(alternate.r);
  cards[index] = alternate;
  as[index] = { r: alternate.r, s: alternate.s };
  return true;
}
const moveKey = (t) =>
  `${t.type}/${t.value}/${t.suit || ""}${t.type === "Full house" ? "/" + t.ranks[3] : ""}`;
function fill(hand, t, l) {
  if (t.ranks.length > hand.length) return null;
  const picked = assignCards(hand, t, l);
  if (!picked || !wildsOnlyAsLevel(t, picked.cards, l)) return null;
  if (!mixStraightSuits(t, picked, l)) return null;
  return { ...t, cards: picked.cards, as: picked.as, key: moveKey(t) };
}
export function beats(a, b) {
  if (!b) return true;
  if (a.bomb || b.bomb)
    return (
      a.bomb > b.bomb || (a.bomb === b.bomb && a.bomb > 0 && a.value > b.value)
    );
  return a.type === b.type && a.value > b.value;
}
// A quick count that rules out most templates before any cards are assigned:
// wild hearts can cover missing ranks, but never jokers.
function rankSupply(hand, l) {
  const natural = Array(17).fill(0);
  let wilds = 0;
  for (const c of hand) {
    if (wild(c, l)) wilds++;
    else natural[c.r]++;
  }
  return (t) => {
    let spare = wilds;
    for (const [r, needed] of rankNeeds.get(t)) {
      const missing = needed - natural[r];
      if (missing > 0 && (r >= 15 || (spare -= missing) < 0)) return false;
    }
    return true;
  };
}
export function moves(hand, l, previous = null, exact = false) {
  const canSupply = rankSupply(hand, l);
  return templates(l)
    .filter(
      (t) =>
        t.ranks.length <= hand.length &&
        (!exact || t.ranks.length === hand.length) &&
        beats(t, previous) &&
        canSupply(t),
    )
    .map((t) => fill(hand, t, l))
    .filter((m) => m && beats(m, previous));
}
export function label(m) {
  if (!m) return "";
  // Display names in Title Case; m.type itself stays the internal id.
  const name = m.type.replace(
    /(^|[\s-])([a-z])/g,
    (_, gap, c) => gap + c.toUpperCase(),
  );
  return `${name}${m.type === "Four-joker bomb" ? "" : ` · ${rankName(m.ranks[0])}${["Straight", "Straight flush", "Tube", "Plate"].includes(m.type) ? "–" + rankName(m.value) : ""}`}`;
}
// A combination with its suit, as named on a group heading.
export const suitedLabel = (m) => `${label(m)}${m.suit ? " " + m.suit : ""}`;
// A choice between readings of the same cards: the full house names its pair.
export const declarationLabel = (m) =>
  `${suitedLabel(m)}${m.type === "Full house" ? ` + ${rankName(m.ranks[3])} Pair` : ""}`;
// The partner of player p played the combination currently on the table.
export const partnerWinning = (g, p) =>
  !!g.trick && g.trick.player % 2 === p % 2;
const opponentNearlyOut = (g, p) =>
  g.hands.some((h, i) => i % 2 !== p % 2 && h.length > 0 && h.length <= 5);
const rankCounts = (cards) => rankTally(cards.map((c) => c.r));
// Cost of what is left of one rank after a play: loose singles, broken bombs
// and broken pairs all make the rest of the hand harder to play.
function leftoverCost(r, count, had) {
  const looseSingle = count === 1 && r < 15 ? 3 : 0;
  if (had >= 4 && count < 4) return looseSingle + 16;
  if (had >= 2 && count === 1) return looseSingle + 4;
  return looseSingle;
}
// Hard uses only this player's cards and public counts, never opponents' faces.
function shapeCost(hand, m) {
  const used = new Set(m.cards.map((c) => c.id));
  const before = rankCounts(hand),
    after = rankCounts(hand.filter((c) => !used.has(c.id)));
  let cost = 0;
  for (const [r, count] of after) cost += leftoverCost(r, count, before.get(r));
  return cost;
}
// Lower is better. Beginner, Medium and Hard share this score; Hard adds shape.
function simpleScorer(g, p, difficulty) {
  const hand = g.hands[p],
    bombCost = opponentNearlyOut(g, p) ? 22 : 85,
    lengthWeight = g.trick ? 1 : 5,
    withShape = difficulty === "hard";
  return (m) => {
    const wildCost = m.cards.filter((c) => wild(c, g.level)).length * 5;
    return (
      (withShape ? shapeCost(hand, m) : 0) +
      (m.bomb ? bombCost : 0) +
      m.value * 0.65 -
      m.cards.length * lengthWeight +
      wildCost
    );
  };
}
function lowestScoring(options, score) {
  let best = options[0],
    bestScore = score(best);
  for (const candidate of options.slice(1)) {
    const candidateScore = score(candidate);
    if (candidateScore < bestScore) {
      best = candidate;
      bestScore = candidateScore;
    }
  }
  return best;
}
// Beginner plays a random legal move 60% of the time.
const randomPick = (options, random) =>
  options[Math.min(options.length - 1, Math.floor(random() * options.length))];
export function chooseAI(g, p, difficulty = "normal", random = Math.random) {
  const hand = g.hands[p],
    options = moves(hand, g.level, g.trick?.move);
  if (!options.length) return null;
  const finish = options.find((m) => m.cards.length === hand.length);
  if (finish) return finish;
  if (difficulty === "expert") return chooseExpert(g, p);
  if (partnerWinning(g, p)) return null;
  if (difficulty === "easy" && random() < 0.6)
    return randomPick(options, random);
  return lowestScoring(options, simpleScorer(g, p, difficulty));
}
export class Game {
  constructor({
    random = Math.random,
    manualTribute = false,
    playerNames = names,
  } = {}) {
    this.manualTribute = manualTribute;
    this.names = [...playerNames];
    this.random = random;
    this.levels = [2, 2];
    this.failures = [0, 0];
    this.declarer = 0;
    this.round = 0;
    this.history = [];
    this.playedCards = [];
    this.phase = "ready";
    this.hands = [[], [], [], []];
    this.level = 2;
    this.turn = 0;
    this.order = [];
    this.trick = null;
    this.passes = 0;
    this.lastMoves = ["", "", "", ""];
    this.result = null;
    this.scorebook = emptyScorebook();
    this.returns = [];
    // What changed hands in this hand's tribute, for the seat markers:
    // { kind: "pay" | "return", from, to, card } or { kind: "resist", from }.
    this.tributes = [];
    this.finishMoves = [null, null, null, null];
    // The date of a Daily Deal ("2026-12-18"), or null for ordinary practice.
    this.daily = null;
  }
  log(message) {
    if (this.history.length >= 500) this.history.shift();
    this.history.push(`Hand ${this.round} · ${message}`);
  }
  // chooseReturn: see tribute() below.
  deal({ chooseReturn } = {}) {
    if (!["ready", "round-over"].includes(this.phase))
      throw new RuleError("Finish this hand first.");
    this.round++;
    this.level = this.levels[this.declarer];
    this.hands = [[], [], [], []];
    const cards = shuffled(this.random);
    const drawFirst = this.result?.order[3] ?? Math.floor(this.random() * 4);
    cards.forEach((c, i) => this.hands[(drawFirst + i) % 4].push(c));
    this.order = [];
    this.trick = null;
    this.passes = 0;
    this.lastMoves = ["", "", "", ""];
    this.lastActualMove = null;
    this.playedCards = [];
    this.finishMoves = [null, null, null, null];
    this.returns = [];
    this.tributes = [];
    this.phase = "playing";
    this.turn = this.result?.order[0] ?? Math.floor(this.random() * 4);
    this.log(
      `Playing ${rankName(this.level)}. ${rankName(this.level)}♥ is wild.`,
    );
    if (this.result) this.tribute(chooseReturn);
    this.hands = this.hands.map((h) => sorted(h, this.level));
    return this;
  }
  // chooseReturn(hand, receivedId, level, seat): the card an AI player hands
  // back in practice; the lowest one unless told otherwise.
  tribute(chooseReturn = lowestReturnable) {
    const order = this.result.order;
    let losers = this.result.partnerPlace === 2 ? order.slice(2) : [order[3]];
    let reds = losers.reduce(
      (n, p) => n + this.hands[p].filter((c) => c.r === 16).length,
      0,
    );
    if (reds === 2) {
      this.tributes = losers.map((p) => ({ kind: "resist", from: p }));
      this.log("Tribute resisted: losing side holds both Big Jokers.");
      this.turn = order[0];
      return;
    }
    const tributes = losers
      .map((p) => ({
        p,
        card: [...this.hands[p]]
          .filter((c) => !wild(c, this.level))
          .sort(
            (a, b) => strength(b.r, this.level) - strength(a.r, this.level),
          )[0],
      }))
      .sort(
        (a, b) =>
          strength(b.card.r, this.level) - strength(a.card.r, this.level) ||
          ((a.p - order[0] + 4) % 4) - ((b.p - order[0] + 4) % 4),
      );
    this.turn = tributes[0].p;
    tributes.forEach((t, i) => {
      let receiver = order[i];
      this.hands[t.p] = this.hands[t.p].filter((c) => c.id !== t.card.id);
      this.hands[receiver].push(t.card);
      this.tributes.push({
        kind: "pay",
        from: t.p,
        to: receiver,
        card: t.card,
      });
      this.log(
        `${this.names[t.p]} pays ${rankName(t.card.r)}${t.card.s} to ${this.names[receiver]}.`,
      );
      if (receiver === 0 || this.manualTribute)
        this.returns.push({ from: receiver, to: t.p, received: t.card.id });
      else {
        const back = chooseReturn(
          this.hands[receiver],
          t.card.id,
          this.level,
          receiver,
        );
        this.hands[receiver] = this.hands[receiver].filter(
          (c) => c.id !== back.id,
        );
        this.hands[t.p].push(back);
        this.tributes.push({
          kind: "return",
          from: receiver,
          to: t.p,
          card: back,
        });
        this.log(
          `${this.names[receiver]} returns ${rankName(back.r)}${back.s} to ${this.names[t.p]}.`,
        );
      }
    });
    if (this.returns.length) this.phase = "tribute";
  }
  returnTribute(id, p = 0) {
    if (this.phase !== "tribute") throw new RuleError("No tribute to return.");
    const ix = this.returns.findIndex((x) => (x.from ?? 0) === p);
    if (ix < 0) throw new RuleError("You have no tribute to return.");
    const c = this.hands[p].find((c) => c.id === id);
    if (!c) throw new RuleError("Select one card from your hand.");
    // Same rule the AI uses: a low card other than the tribute just received.
    const received = this.returns[ix].received;
    if (!returnableCards(this.hands[p], received).some((x) => x.id === id))
      throw new RuleError("Return a card of 10 or lower.");
    const [item] = this.returns.splice(ix, 1);
    this.hands[p] = this.hands[p].filter((c) => c.id !== id);
    this.hands[item.to].push(c);
    (this.tributes ??= []).push({
      kind: "return",
      from: p,
      to: item.to,
      card: c,
    });
    this.log(
      `${this.names[p]} returns ${rankName(c.r)}${c.s} to ${this.names[item.to]}.`,
    );
    if (!this.returns.length) this.phase = "playing";
  }
  // The combination player p's chosen cards make; a RuleError says why not.
  chosenMove(p, ids, key) {
    if (this.phase !== "playing" || this.turn !== p || !this.hands[p].length)
      throw new RuleError("It is not your turn.");
    if (new Set(ids).size !== ids.length)
      throw new RuleError("A card cannot be used twice.");
    const cards = ids.map((id) => this.hands[p].find((c) => c.id === id));
    if (!ids.length || cards.some((c) => !c))
      throw new RuleError("Choose cards from your hand.");
    const legal = moves(cards, this.level, this.trick?.move, true);
    const move = key ? legal.find((m) => m.key === key) : legal[0];
    if (!move) throw new RuleError("That combination cannot beat the table.");
    return move;
  }
  play(p, ids, key) {
    const move = this.chosenMove(p, ids, key);
    this.hands[p] = this.hands[p].filter((c) => !ids.includes(c.id));
    const led = !this.trick;
    this.trick = { player: p, move };
    this.lastActualMove = { player: p, move };
    this.playedCards.push({ player: p, move, led });
    this.passes = 0;
    this.lastMoves[p] = label(move);
    this.log(`${this.names[p]} plays ${label(move)}.`);
    if (!this.hands[p].length && this.goOut(p, move)) return move;
    this.turn = (p + 1) % 4;
    this.skipFinished();
    return move;
  }
  // Player p has emptied their hand. Returns true when that ends the hand,
  // which happens once both partners of one team are out.
  goOut(p, move) {
    this.finishMoves[p] = move;
    this.order.push(p);
    this.log(
      `${this.names[p]} finishes ${this.order.length}${["", "st", "nd", "rd", "th"][this.order.length]}.`,
    );
    if (!this.order.some((i) => this.order.includes((i + 2) % 4))) return false;
    this.endRound();
    return true;
  }
  pass(p) {
    if (this.phase !== "playing" || this.turn !== p)
      throw new RuleError("It is not your turn.");
    if (!this.trick)
      throw new RuleError(
        "Lead a combination; you cannot pass on an empty table.",
      );
    this.doPass(p);
    this.skipFinished();
  }
  doPass(p) {
    this.lastMoves[p] = this.hands[p].length ? "Pass" : "Finished";
    this.passes++;
    if (this.passes === 3) {
      const leader = this.trick.player;
      this.turn = this.hands[leader].length ? leader : (leader + 2) % 4;
      this.trick = null;
      this.passes = 0;
      this.lastMoves = ["", "", "", ""];
      this.log(`${this.names[this.turn]} leads the next trick.`);
    } else this.turn = (p + 1) % 4;
  }
  skipFinished() {
    let guard = 0;
    while (
      this.phase === "playing" &&
      !this.hands[this.turn].length &&
      guard++ < 8
    ) {
      if (!this.trick) {
        this.turn = (this.turn + 2) % 4;
        break;
      }
      this.doPass(this.turn);
    }
  }
  // A failed attempt at Ace by the level team. Returns true when it sends
  // them back to 2: after three failures, or when the other side went out
  // first with a play made entirely of aces.
  failAce(winner, firstOut) {
    const team = this.declarer;
    this.failures[team]++;
    const allAces =
      winner !== team &&
      this.finishMoves[firstOut]?.as.every((c) => c.r === 14);
    if (this.failures[team] < 3 && !allAces) return false;
    this.levels[team] = 2;
    this.failures[team] = 0;
    return true;
  }
  // Winners always climb from their own level; a demoted Ace team that
  // still won the hand stays on 2 rather than climbing straight back.
  promote(winner, delta, demotion) {
    if (winner !== this.declarer || !demotion)
      this.levels[winner] = Math.min(14, this.levels[winner] + delta);
    this.declarer = winner;
  }
  endRound() {
    const order = [
        ...this.order,
        ...[0, 1, 2, 3].filter((p) => !this.order.includes(p)),
      ],
      winner = order[0] % 2,
      partnerPlace = order.indexOf((order[0] + 2) % 4) + 1,
      delta = promotionFor(partnerPlace),
      atAce = this.level === 14,
      levelTeam = this.declarer,
      levelsBefore = [...this.levels];
    const gameWon = winner === this.declarer && atAce && partnerPlace <= 3;
    const demotion = atAce && !gameWon && this.failAce(winner, order[0]);
    if (!gameWon) this.promote(winner, delta, demotion);
    this.result = {
      order,
      winner,
      partnerPlace,
      delta,
      gameWon,
      demotion,
      levelTeam,
      levelsBefore,
    };
    this.scorebook = recordScore(this.scorebook, this.result, this.round);
    this.phase = gameWon ? "game-over" : "round-over";
    const outcome = gameWon
      ? " and wins the game!"
      : `. Now level ${rankName(this.levels[winner])}.`;
    this.log(`${this.teamName(winner)} wins 1–${partnerPlace}${outcome}`);
    if (demotion) this.log("Failed Ace team returns to level 2.");
  }
  // Online tables name teams A and B; practice names them from your side.
  teamName(team) {
    const names = this.manualTribute
      ? ["Team A", "Team B"]
      : ["Your team", "Opponents"];
    return names[team];
  }
}

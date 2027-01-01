// Levels (and scoreboard points) the winning team earns, by where the
// first-place player's partner finished: 1st–2nd +3, 1st–3rd +2, 1st–4th +1.
const PROMOTION_BY_PARTNER_PLACE = { 2: 3, 3: 2, 4: 1 };
export const promotionFor = (partnerPlace) =>
  PROMOTION_BY_PARTNER_PLACE[partnerPlace];
export const emptyScorebook = () => ({
  matchNumber: 1,
  hands: 0,
  points: [0, 0],
  handWins: [0, 0],
  matchWins: [0, 0],
  firsts: [0, 0, 0, 0],
  lastRound: null,
});
const validCount = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 100000000;
// Per-team tallies have two entries; first places are counted per seat.
const TALLY_LENGTHS = { points: 2, handWins: 2, matchWins: 2, firsts: 4 };
const validTallies = (value) =>
  Object.entries(TALLY_LENGTHS).every(
    ([key, length]) =>
      Array.isArray(value[key]) &&
      value[key].length === length &&
      value[key].every(validCount),
  );
const sum = (list) => list.reduce((a, b) => a + b, 0);
const MOST_POINTS_PER_HAND = promotionFor(2);
// Every hand has one winning team and one first place and earns that team 1
// to 3 points; a match can only be won by a team that has won hands.
const consistentTotals = (value) =>
  sum(value.handWins) === value.hands &&
  sum(value.firsts) === value.hands &&
  value.points.every(
    (p, i) =>
      p >= value.handWins[i] && p <= value.handWins[i] * MOST_POINTS_PER_HAND,
  ) &&
  value.matchWins.every((m, i) => m <= value.handWins[i]);
const validLastRound = (round) =>
  round === null || (typeof round === "string" && /^\d+:\d+$/.test(round));
const validScorebook = (value) =>
  !!value &&
  validCount(value.matchNumber) &&
  value.matchNumber > 0 &&
  validCount(value.hands) &&
  validTallies(value) &&
  consistentTotals(value) &&
  validLastRound(value.lastRound);
export function readScorebook(value) {
  if (!validScorebook(value)) return emptyScorebook();
  return {
    matchNumber: value.matchNumber,
    hands: value.hands,
    points: [...value.points],
    handWins: [...value.handWins],
    matchWins: [...value.matchWins],
    firsts: [...value.firsts],
    lastRound: value.lastRound,
  };
}
export function recordScore(book, result, round) {
  const next = readScorebook(book),
    key = `${next.matchNumber}:${round}`;
  if (next.lastRound === key) return next;
  const points = promotionFor(result.partnerPlace);
  next.hands++;
  next.points[result.winner] += points;
  next.handWins[result.winner]++;
  next.firsts[result.order[0]]++;
  if (result.gameWon) next.matchWins[result.winner]++;
  next.lastRound = key;
  return next;
}
export function nextMatchScorebook(book) {
  const next = readScorebook(book);
  next.matchNumber++;
  next.lastRound = null;
  return next;
}
export function rotateScorebook(book, seat) {
  const next = readScorebook(book);
  if (seat % 2)
    for (const key of ["points", "handWins", "matchWins"]) next[key].reverse();
  next.firsts = [0, 1, 2, 3].map((i) => next.firsts[(i + seat) % 4]);
  return next;
}

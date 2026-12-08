import type { DouDizhuState } from '../types';
import { estimateDdzTurns } from '../moves';
import { analyzeDdzCombo, canDdzBeat, getDdzStrength } from '../rules';

const bombsByHand = new WeakMap<DouDizhuState['hands'][number], number>();
function countBombs(hand: DouDizhuState['hands'][number]) {
  const saved = bombsByHand.get(hand);
  if (saved !== undefined) return saved;
  const ranks = new Uint8Array(17);
  for (const c of hand) ranks[c.rank]++;
  let count = Number(ranks[15] + ranks[16] === 4);
  for (const num of ranks) if (num >= 4) count++;
  bombsByHand.set(hand, count);
  return count;
}

/** Landlord perspective within an observation-compatible simulated world. */
export function settlementFeatures(state: DouDizhuState, handAdvantage: number) {
  const owner = state.landlordSeat!;
  const sizes = state.hands.map(h => h.length);
  const mine = sizes[owner];
  const farmers = sizes.filter((_, i) => i !== owner);
  const front = Math.min(...farmers);
  const leader = state.tableComboSeat ?? state.currentTurnSeat;
  const close = (n: number) => Math.max(0, 6 - n) / 5;
  const bombs = state.hands.map(countBombs);
  return [1, handAdvantage / 90, mine / 25, front / 20, farmers.reduce((a, b) => a + b, 0) / 75,
    close(mine), close(front), Number(leader === owner), Number(state.currentTurnSeat === owner),
    Number(state.playCountBySeat[owner] <= 1), Number(sizes.every((_, seat) => seat === owner || state.playCountBySeat[seat] === 0)),
    bombs[owner], bombs.reduce((a, b) => a + b, 0) - bombs[owner]];
}

// Fitted on samples of real settlements from three independent policy families.
const winWeights = [-0.343962, 1.801925, -0.236574, 0.029634, -0.289329, -1.549629, 0.568006, 0.237357, 0.068823, 0.134969, -0.249926, -0.404303, -0.043842];

export function landlordBaseLogit(state: DouDizhuState, landlordRaw: number) {
  return settlementFeatures(state, landlordRaw).reduce((sum, x, i) => sum + x * winWeights[i], 0);
}

type Hand = DouDizhuState['hands'][number];
function countControls(hand: Hand) {
  const rank = new Uint8Array(18);
  for (const c of hand) rank[getDdzStrength(c.rank)]++;
  const highest = [0, 0, 0, 0];
  let bomb = rank[16] + rank[17] === 4 ? 200 : 0;
  for (let r = 3; r <= 17; r++) {
    for (let size = 1; size <= 3 && size <= rank[r]; size++) highest[size] = r;
    if (rank[r] >= 4) bomb = Math.max(bomb, 18 * rank[r] + r);
  }
  const exit = hand.length <= 16 ? analyzeDdzCombo(hand) : null;
  return { highest, bomb, exit, turns: exit ? 1 : estimateDdzTurns(hand) };
}
const controls = new WeakMap<Hand, ReturnType<typeof countControls>>();
function control(hand: Hand) {
  const saved = controls.get(hand);
  if (saved) return saved;
  const result = countControls(hand);
  controls.set(hand, result);
  return result;
}

/** Which side can actually cash a short hand? A farmer with one legal
 * combination and a partner on lead is a different threat from a farmer
 * with the same number of cards who must first take the lead from landlord. */
export function landlordRaceFeatures(st: DouDizhuState) {
  const owner = st.landlordSeat!, turn = st.currentTurnSeat;
  const holding = st.tableComboSeat ?? turn;
  const hands = st.hands.map(control), mine = hands[owner];
  const farmer = hands.filter((_, s) => s !== owner);
  const next = hands[turn];
  const theirTurns = Math.min(...farmer.map(p => p.turns));
  const farmExit = farmer.filter(p => p.exit).length;
  const family = st.tableCombo?.type;
  const width = family === 'single' ? 1 : family === 'pair' ? 2 : family === 'triple' ? 3 : 0;
  const opportunity = (turn === owner ? 1 : -1) * Number(!!next.exit && canDdzBeat(next.exit, st.tableCombo));
  const theirs = Math.max(...farmer.map(p => p.bomb));
  const teamOnLead = holding === owner ? 1 : -1;
  const top = (n: number) => Math.sign(mine.highest[n] - Math.max(...farmer.map(p => p.highest[n])));
  return [1, (theirTurns - mine.turns) / 5, 1 / mine.turns, 1 / theirTurns, farmer.reduce((n, p) => n + 1 / p.turns, 0),
    Number(!!mine.exit), farmExit, Number(!!mine.exit && holding === owner), Number(!!farmExit && holding !== owner),
    opportunity, top(1), top(2), top(3), Math.sign(mine.bomb - theirs), Number(!!mine.bomb && !theirs),
    Number(!mine.bomb && !!theirs), teamOnLead / hands[holding].turns,
    width ? teamOnLead * Number(hands.every((p, s) => (s === owner) === (holding === owner) ||
      !p.bomb && p.highest[width] <= st.tableCombo!.mainValue)) : 0];
}

export function winUtility(state: DouDizhuState, team: 0 | 1, _root: DouDizhuState, raw: number) {
  const sign = team === 1 ? 1 : -1;
  if (state.roundResult) return sign * (state.roundResult.landlordWon ? 240 : -240);
  const residual = landlordRaceFeatures(state).reduce((sum, x, i) => sum + x * raceWeights[i], 0);
  const logit = landlordBaseLogit(state, sign * raw) + 0.5 * residual;
  return sign * 240 * Math.tanh(logit / 2);
}

/** In a minimax leaf the player on turn can always take a legal one-hand exit. */
export function endgameUtility(state: DouDizhuState, team: 0 | 1, raw: number) {
  if (state.roundResult) return raw;
  const actor = state.currentTurnSeat;
  const hand = state.hands[actor];
  const exit = hand.length <= 16 ? control(hand).exit : analyzeDdzCombo(hand);
  if (exit && canDdzBeat(exit, state.tableCombo)) return state.players[actor].team === team ? 1200 : -1200;
  const base = winUtility(state, team, state, raw);
  if (state.phase !== 'playing' || state.hands.some(h => h.length > 8 || !h.length) ||
    state.hands.reduce((n, h) => n + h.length, 0) > 26) return base;
  // Shallow minimax can spend the last high card just to hold the lead at
  // its horizon. Estimate the remaining coalition win from solved boards.
  const sign = team === 1 ? 1 : -1;
  const probability = Math.min(0.995, Math.max(0.005, (1 + sign * base / 240) / 2));
  const adjustment = feedForward(shortTableFeatures(state), shortTableModel)[0];
  return sign * 240 * Math.tanh((Math.log(probability / (1 - probability)) + adjustment) / 2);
}

// Fitted to distinct full deals split by deal ID. Search vs mixed tables
// have equal training mass, independently of the number of actions per deal.
const raceWeights = [0.392740, 0.693243, 0.626009, 0.047903, -0.470429, 0.227214,
  -0.075355, 0.177004, 0.071113, 0.813175, 0.433501, 0.085207, 0.081812, -0.092655,
  0.249277, -0.567766, 0.390635, 0.363270];
import { feedForward } from '../../../ai/feedForward';
import { shortTableFeatures } from './shortTable';
import shortTableModel from '../models/short-table-model.json';

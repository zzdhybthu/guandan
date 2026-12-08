import type { Card, Rank } from '../../../core/types';
import { feedForward } from '../../../ai/feedForward';
import { analyzeGuandanCombo, canGuandanBeat, getGuandanRankStrength } from '../rules';
import type { GuandanState } from '../types';
import { compressed, promotionAward } from './settlementValue';
import network from '../models/endgame-model.json';

interface HandProfile {
  level: Rank;
  strengths: number[];
  pair: number;
  wild: number;
  exits: ReturnType<typeof analyzeGuandanCombo>;
}

const profiles = new WeakMap<Card[], HandProfile>();
function handProfile(hand: Card[], level: Rank) {
  const old = profiles.get(hand);
  if (old?.level === level) return old;
  const strengths = hand.map(c => getGuandanRankStrength(c.rank, level)).sort((a, b) => b - a);
  const pair = strengths.find((rank, i) => rank === strengths[i + 1]) ?? 0;
  const result = {
    level, strengths, pair, wild: hand.filter(c => c.suit === 'heart' && c.rank === level).length,
    exits: hand.length ? analyzeGuandanCombo(hand, level) : []
  };
  profiles.set(hand, result);
  return result;
}

const types = ['single', 'pair', 'triple', 'full_house', 'straight', 'plate', 'tube', 'bomb', 'straight_flush', 'four_kings'];
export function endgameFeatures(state: GuandanState) {
  const actor = state.currentTurnSeat, hands = state.hands.map(h => handProfile(h, state.currentLevel));
  const ranks = [...new Set(hands.flatMap(h => h.strengths))].sort((a, b) => a - b);
  const relative = (rank: number) => rank ? (1 + ranks.indexOf(rank)) / ranks.length : 0;
  const table = state.tableCombo;
  const features: number[] = [];
  for (let step = 0; step < 4; step++) {
    const seat = (actor + step) % 4, h = hands[seat];
    features.push(h.strengths.length / 5, Number(table !== null && state.tableComboSeat === seat),
      Number(state.finishOrder[0] === seat), Number(state.finishOrder[1] === seat), Number(h.exits.length > 0),
      Number(h.exits.some(combo => canGuandanBeat(combo, table))), h.wild / 2, h.pair / 15, relative(h.pair));
    for (let i = 0; i < 5; i++) features.push(relative(h.strengths[i] ?? 0));
    features.push((h.strengths[0] ?? 0) / 15, new Set(h.strengths).size / 5);
  }
  for (const type of types) features.push(Number(table?.type === type));
  features.push(Number(!table), (table?.mainValue ?? 0) / 15, Number(!!table?.bombPower));
  return features;
}

const payouts = [-1750, -1500, -1250, 1250, 1500, 1750];
/** Trained on exhaustive ordinary-round values. Only the small, visible
 * positions use its six finish-order classes. Passing ace or resetting the
 * bankers changes the payout of a class without reversing outcome order. */
export function predictedEndgame(state: GuandanState, team: 0 | 1, rollout = false) {
  if (state.hands.some(h => h.length > 5) ||
    state.hands.reduce((n, h) => n + h.length, 0) > 10) return;
  const logits = feedForward(endgameFeatures(state), network);
  const actorTeam = state.currentTurnSeat % 2, head = state.finishOrder[0];
  const allowed = payouts.map(value => (head === undefined || (head % 2 === actorTeam) === (value > 0)) &&
    (state.finishOrder.length < 2 || Math.abs(value) < 1750));
  const max = Math.max(...logits.map((x, i) => allowed[i] ? x : -Infinity));
  let mass = 0, total = 0;
  for (let i = 0; i < payouts.length; i++) {
    if (!allowed[i]) continue;
    const weight = Math.exp(logits[i] - max);
    mass += weight;
    const ordinary = payouts[i], onAce = state.currentLevel === 14 && state.teamLevels[state.bankerTeam] === 14;
    let award = ordinary;
    if (onAce) {
      const winner = ordinary > 0 ? actorTeam : 1 - actorTeam;
      award = promotionAward(state, winner, (Math.abs(ordinary) - 1000) / 250) * (actorTeam === 0 ? 1 : -1);
    }
    // With head known, even short learned continuations must stay between
    // the lowest and highest awards that this partnership can still earn.
    const settled = onAce || head !== undefined ? compressed(award) : 290 * award / 1500;
    total += weight * (rollout ? settled : award);
  }
  return (actorTeam === team ? 1 : -1) * total / mass;
}

export function estimateEndgame(state: GuandanState, team: 0 | 1, baseline: number) {
  const predicted = predictedEndgame(state, team);
  return predicted === undefined ? baseline : 0.88 * predicted + 0.12 * baseline;
}

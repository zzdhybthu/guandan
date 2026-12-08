import { compressed, promotionAward } from './settlementValue';
import { feedForward } from '../../../ai/feedForward';
import { partnerRaceFeatures } from './partnerRace';
import partnerModel from '../models/partner-race-model.json';
import { predictedEndgame } from './endgameValue';
import { evaluateGuandanHand } from '../moves';
import type { GuandanState } from '../types';

/** Evaluated on one observation-compatible deal. Every difference changes sign
 * when the two partnerships are exchanged, including the lead and the tempo. */
export function raceFeatures(state: GuandanState) {
  const strength = state.hands.map(h => evaluateGuandanHand(h, state.currentLevel) / 75);
  const size = state.hands.map(h => h.length);
  const threat = size.map(n => n > 0 ? 1 / n : 1);
  const holder = state.tableComboSeat ?? state.currentTurnSeat;
  function partnership(s: number) {
    const t = s + 2;
    return [Math.max(strength[s], strength[t]), Math.min(strength[s], strength[t]),
    Math.min(size[s], size[t]) / 15, Math.max(size[s], size[t]) / 15,
    Math.max(threat[s], threat[t]), Math.min(threat[s], threat[t]),
    Number(holder % 2 === s), Number(state.currentTurnSeat % 2 === s),
    holder % 2 === s ? threat[holder] : 0, state.currentTurnSeat % 2 === s ? threat[state.currentTurnSeat] : 0,
    Number(size[s] === 0) + Number(size[t] === 0)];
  }
  const other = partnership(1);
  return partnership(0).map((x, i) => x - other[i]);
}

// Fitted by match on KSCB regular round outcomes.
const headWeights = [1.483892, 0.895317, -0.64732, 0.131277, -0.425617, -0.574922, 0.200693, 0.093041, 1.367348, 0.186306, 0.0];
const twoWeights = [0.622314, 0.339427, 1.032315, 0.463418, 0.457749, 0.095948, -0.39146, 0.172692, 0.041479, 0.584165, 0.171372, -0.463376];
const threeWeights = [-0.299267, 0.512614, 0.942788, 0.431577, 0.215351, 0.083068, -0.492011, 0.147892, 0.039449, 0.69968, 0.199735, -0.717393];

function chance(x: number[], weights: number[], side: number, intercept = false) {
  const offset = Number(intercept);
  let logit = intercept ? weights[0] : 0;
  for (let i = 0; i < x.length; i++) logit += x[i] * weights[i + offset] * side;
  return 1 / (1 + Math.exp(-logit));
}

function expectedPromotion(state: GuandanState, features: number[], winner: number) {
  const side = winner === 0 ? 1 : -1;
  const two = chance(features, twoWeights, side, true);
  const three = Math.min(two, chance(features, threeWeights, side, true));
  function award(gain: number) {
    return compressed(promotionAward(state, winner, gain));
  }
  return (1 - two) * award(1) + (two - three) * award(2) + three * award(3);
}

function knownHeadAward(state: GuandanState, compress: boolean) {
  const winner = state.finishOrder[0] % 2;
  const scores = feedForward(partnerRaceFeatures(state), partnerModel);
  if (state.finishOrder.length > 1) scores[2] = -Infinity;
  const maximum = Math.max(...scores);
  let mass = 0, total = 0;
  for (let i = 0; i < scores.length; i++) {
    const weight = Math.exp(scores[i] - maximum);
    const award = promotionAward(state, winner, i + 1);
    total += weight * (compress ? compressed(award) : award);
    mass += weight;
  }
  return total / mass;
}

export function remainingPromotion(state: GuandanState, team: 0 | 1) {
  const estimate = knownHeadAward(state, false);
  return team === 0 ? estimate : -estimate;
}

function promotionScale(root: GuandanState) {
  const head = root.finishOrder[0];
  if (head === undefined) return 1;
  const side = head % 2;
  const first = compressed(promotionAward(root, side, 1));
  const last = compressed(promotionAward(root, side, root.finishOrder.length >= 2 ? 2 : 3));
  return Math.min(8, 150 / Math.max(1, Math.abs(last - first)));
}

export function raceUtility(state: GuandanState, team: 0 | 1, root: GuandanState, raw: number) {
  const scale = promotionScale(root);
  if (state.roundResult) return scale * compressed(raw);
  let baseline: number;
  if (state.finishOrder.length) {
    const expected = knownHeadAward(state, true);
    baseline = team === 0 ? expected : -expected;
  } else {
    const x = raceFeatures(state);
    const p = chance(x, headWeights, 1);
    const expected = p * expectedPromotion(state, x, 0) + (1 - p) * expectedPromotion(state, x, 1);
    // The pre-head human head probability is tempered by the tactical value,
    // which accounts for a visible partner's immediate exit.
    baseline = 0.8 * 220 * Math.tanh(raw / 220) + 0.2 * (team === 0 ? expected : -expected);
  }
  // This is the observation-compatible world sampled by the search. Future
  // seats still choose actions using their own information and table style.
  const predicted = predictedEndgame(state, team, true);
  return scale * (predicted === undefined ? baseline : 0.65 * baseline + 0.35 * predicted);
}

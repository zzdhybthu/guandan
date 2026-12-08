import { defenderScoreCeiling, securedTrickPoints } from './scoreBounds';
import type { BashifenState } from '../types';
import { feedForward } from '../../../ai/feedForward';
import settlementModel from '../models/settlement-model.json';
import { determineBashifenTrickWinner, exactCardKey, getBashifenLevelGain, getBashifenOrderValue, getEffectiveSuit, sumPoints } from '../rules';

/** Defender perspective on one observable or sampled deal. The root actor's
 * real hidden hands are never passed to the rollout evaluator. */
export function tractorValueFeatures(s: BashifenState) {
  const defending = 1 - s.bankerSeat % 2;
  const staked = sumPoints(s.currentTrick.flatMap(p => p.cards));
  const leader = s.currentTrick.length ? s.currentTrick[determineBashifenTrickWinner(s.currentTrick)].seat : s.currentTurnSeat;
  const lead = leader % 2 === defending ? 1 : -1;
  const sizes = s.hands.reduce((n, h) => n + h.length, 0) / 4;
  const scale = 8 + sizes * 1.5;
  let live = staked, trump = 0, trumpPower = 0, sideAces = 0, pairs = 0, voids = 0, entries = 0;
  const highTrump = [-1, -1];
  for (const [seat, hand] of s.hands.entries()) {
    const sign = seat % 2 === defending ? 1 : -1;
    const suits = new Set(), faces = new Set<string>();
    let trumpCount = 0, aces = 0;
    for (const c of hand) {
      const suit = getEffectiveSuit(c, s.currentLevel, s.trumpSuit);
      const rank = getBashifenOrderValue(c, s.currentLevel, s.trumpSuit);
      if (suit === 'trump') {
        trumpCount++; trumpPower += sign * rank / 14;
        highTrump[seat % 2] = Math.max(highTrump[seat % 2], rank);
      } else { suits.add(suit); aces += Number(rank === 12); }
      const face = exactCardKey(c);
      if (faces.has(face)) pairs += sign;
      faces.add(face);
    }
    live += sumPoints(hand);
    trump += sign * trumpCount;
    sideAces += sign * aces;
    voids += trumpCount ? sign * (Number(s.trumpSuit === 'joker' ? 4 : 3) - suits.size) : 0;
    entries += sign * Number(aces > 0 && trumpCount > 0);
  }
  const buried = sumPoints(s.bottomCards);
  const lastTrump = Math.sign(highTrump[defending] - highTrump[1 - defending]);
  return [1, (s.defenderPoints + live * 0.5 - 80) / scale, s.defenderPoints / 80, sizes / 25, live / 160,
    lead, staked * lead / scale, buried / scale, buried * lastTrump / scale,
    trump / 6, trumpPower / 6, sideAces / 3, pairs / 5, voids / 3, entries / 2, lastTrump,
    lastTrump / (1 + sizes), Number(s.defenderPoints === 0)];
}

// Residual log-odds of collecting 80, fitted to complete rated-bot and
// human-interface deals. The existing evaluation still prices level gains.
const bankWeights = [-0.114149, 0.172547, -0.197121, 0.188301, 0.142143, -0.046157,
  0.020443, 0.113883, 0.134061, -0.052865, -0.041032, 0.017916, 0.265825, 0.208455,
-0.134253, 0.261269, 0.102502, 0.283833];
const sigmoid = (logit: number) => 1 / (1 + Math.exp(-logit));

export function tractorSettlementUtility(raw: number) {
  return Math.sign(raw) * (240 + 65 * Math.log1p(Math.abs(raw) / 900));
}

export function defenderAward(state: BashifenState, points: number) {
  if (points < 80 && state.currentLevel === 14 && state.teamLevels[state.bankerSeat % 2] === 14) return -5000;
  const value = 1000 + 200 * getBashifenLevelGain(points) + 2 * Math.abs(points - 80);
  return points < 80 ? -value : value;
}

const scoreCeilings = [5, 40, 80, 120, 160, 200, 240, Infinity];
// Mean settled points in each training band. The last band uses its lower
// bound because no training game reached it. Impossible bands get zero mass.
const bandPoints = [0, 22.46, 58.40, 96.69, 134.71, 170.44, 203.85, 240];
function expectedSettlement(state: BashifenState, features: number[], defenderRaw: number) {
  const logits = feedForward([...features, defenderRaw / 180], settlementModel);
  const low = scoreCeilings.findIndex(ceiling => ceiling > state.defenderPoints);
  const max = Math.max(...logits.slice(low));
  let total = 0, mass = 0;
  for (let i = low; i < logits.length; i++) {
    const points = Math.max(bandPoints[i], state.defenderPoints), weight = Math.exp(logits[i] - max);
    total += weight * tractorSettlementUtility(defenderAward(state, points));
    mass += weight;
  }
  return total / mass;
}

export function tractorUtility(state: BashifenState, team: 0 | 1, _root: BashifenState, raw: number) {
  if (state.roundResult) return tractorSettlementUtility(raw);
  const tactical = 220 * Math.tanh(raw / 220);
  if (state.phase !== 'playing') return tactical;
  const sign = team === state.bankerSeat % 2 ? -1 : 1;
  const baseLogit = 0.229187 + 2.263318 * sign * raw / 150;
  const features = tractorValueFeatures(state);
  const adjustment = features.reduce((sum, x, i) => sum + x * bankWeights[i], 0);
  const change = state.defenderPoints >= 80 ? 0 : sigmoid(baseLogit + 0.5 * adjustment) - sigmoid(baseLogit);
  const previous = Math.max(-230, Math.min(230, tactical + sign * 480 * change));
  let defender = 0.55 * sign * previous + 0.45 * expectedSettlement(state, features, sign * raw);
  // A simulated hand can have a settled banking outcome even with full
  // tricks left. Its value must lie in the range of its legal settlements.
  const live = features[4] * 160, bottom = sumPoints(state.bottomCards);
  const staked = Math.round(Math.abs(features[6]) * (8 + features[3] * 25 * 1.5));
  // Only inspect the remaining seats if ownership of this pot could settle
  // banking, increase an already secured award, or tighten its loss bound.
  const checkPot = state.defenderPoints + staked >= 80 || state.defenderPoints + live + 2 * bottom - staked < 80;
  const secured = checkPot ? securedTrickPoints(state) : 0;
  const minimum = state.defenderPoints + Math.max(0, secured);
  if (minimum >= 80) {
    defender = Math.max(defender, tractorSettlementUtility(defenderAward(state, minimum)));
  } else if (state.defenderPoints + live + Math.min(0, secured) + 2 * bottom < 80) {
    const maximum = defenderScoreCeiling(state, live, bottom) + Math.min(0, secured);
    if (maximum < 80) defender = Math.min(defender, tractorSettlementUtility(defenderAward(state, maximum)));
  }
  return sign * defender;
}

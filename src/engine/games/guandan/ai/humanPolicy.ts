import { GameMove } from '../../../core/registry';
import { analyzeGuandanCombo, canGuandanBeat, isGuandanWildcard } from '../rules';
import { GuandanCombo, GuandanState } from '../types';

/** Conditional choice model. All inputs are available at the table to the
 * acting seat. The replay evaluator fits its coefficients by complete match. */
export function humanFeatures(state: GuandanState, seat: number) {
  const hand = state.hands[seat];
  const counts = new Array<number>(17).fill(0);
  for (const card of hand) if (!isGuandanWildcard(card, state.currentLevel)) counts[card.rank]++;
  const partner = (seat + 2) % 4;
  const partnerSize = state.hands[partner].length;
  const foes = [(seat + 1) % 4, (seat + 3) % 4].map((s) => state.hands[s].length).filter(Boolean);
  const danger = Math.min(...foes) <= 4;
  const lead = !state.tableCombo;
  const ally = state.tableComboSeat === partner;
  return (move: GameMove): number[] => {
    const cards = move.cards ?? [];
    const c = move.meta?.combo as GuandanCombo | undefined;
    const pass = move.type === 'pass';
    const bomb = (c?.bombPower ?? 0) > 0;
    const size = cards.length;
    const left = hand.length - size;
    let wild = 0, splitPair = 0, splitTriple = 0, splitBomb = 0, highCards = 0;
    const used = new Map<number, number>();
    for (const card of cards) {
      if (isGuandanWildcard(card, state.currentLevel)) wild++;
      else used.set(card.rank, (used.get(card.rank) ?? 0) + 1);
      if (card.rank >= 14 || card.rank === state.currentLevel) highCards++;
    }
    for (const [rank, n] of used) {
      if (counts[rank] <= n) continue;
      if (counts[rank] === 2) splitPair++;
      else if (counts[rank] === 3) splitTriple++;
      else splitBomb++;
    }
    const strength = (c?.mainValue ?? 0) / 15;
    return [
      Number(pass), Number(pass && ally), Number(pass && danger), Number(pass && ally && partnerSize <= 5),
      Number(pass && (state.tableCombo?.bombPower ?? 0) > 0),
      Number(bomb), Number(bomb && lead), Number(bomb && danger), Number(bomb && left <= 5),
      Number(c?.type === 'single'), Number(c?.type === 'pair'), Number(c?.type === 'triple'),
      Number(c?.type === 'full_house'), Number(c?.type === 'straight'), Number(c?.type === 'plate' || c?.type === 'tube'),
      strength, strength * Number(lead), strength * Number(danger),
      size / 5, Number(size > 0 && left <= 2), Number(left === 0),
      wild, splitPair, splitTriple, splitBomb, highCards, Number(lead && size === partnerSize && partnerSize <= 2),
      Number(lead && size === Math.min(...foes) && danger),
      Number(bomb && ally && left > 0), Number(pass && !ally && (state.tableCombo?.cardCount ?? 0) > 1),
      Number(bomb && !lead && !ally && !danger && left > 5),
    ];
  };
}

// Coefficient order follows humanFeatures. The fitting script reports held-out
// log loss and decision coverage separately from playing strength.
export const humanWeights = [-1.53063, 2.53039, 0.18817, -0.00677, -1.12417, -1.69791, 0.00657, 0.78392, 0.56791, -0.00606, 0.02135, -0.55247, -0.32137, 2.34306, 1.74401, -0.45306, -1.86901, 0.99826, -0.78656, 1.15677, 2.90765, -2.36637, -0.3142, -0.87323, -2.18892, -0.1193, 0.59211, -1.39496, -1.74898, -0.08834, -0.37289];
export function humanLogit(features: number[], weights: readonly number[] = humanWeights): number {
  return weights.reduce((sum, value, i) => sum + value * features[i], 0);
}

/** Evidence available before this player replies. Count only their past
 * actions in this deal, including any earlier turns when they led. */
export function passResponseFeatures(state: GuandanState, seat: number): number[] {
  const table = state.tableCombo!;
  const holder = state.tableComboSeat!;
  const partner = (seat + 2) % 4;
  const ally = Number(holder === partner);
  const strength = table.mainValue / 15;
  const nearExit = (s: number) => state.hands[s].length ? 1 / Math.sqrt(state.hands[s].length) : 0;
  let passes = 0, turns = 0;
  for (let i = state.history.length - 1; turns < 6 && i >= 0; i--) {
    const entry = state.history[i];
    if (entry.seat !== seat || (entry.actionType !== 'pass' && entry.actionType !== 'play')) continue;
    passes += Number(entry.actionType === 'pass');
    turns++;
  }
  const recent = (passes - 0.55 * turns) / (turns + 3);
  return [1, ally, strength, ally * strength, Number(table.bombPower > 0),
    Number(table.type === 'single'), Number(table.type === 'pair'), Math.min(10, table.cardCount) / 5,
    nearExit(partner), Math.max(nearExit((seat + 1) % 4), nearExit((seat + 3) % 4)),
    Number(!state.hands[holder].length), nearExit(seat), recent, ally * recent];
}

// Offset to the log odds of passing versus the legal covers, fitted on
// 913 KSCB matches. The individual cover probabilities retain their ratios.
const passWeights = [0.684313, -0.609616, -0.498134, 0.982855, -0.145019, 0.089426, 0.051772,
  0.318041, -0.383725, -0.832013, -0.291785, -0.416567, 0.508286, -0.152489];
const finishWeights = [0.956879, -0.368960, -1.601331, 1.381352, 2.590535, -0.266435, 0.766596, -1.015187];

export function finishResponseFeatures(state: GuandanState, seat: number) {
  const hand = state.hands[seat], partner = (seat + 2) % 4;
  const bomb = hand.length >= 4 && analyzeGuandanCombo(hand, state.currentLevel)
    .some(combo => combo.bombPower > 0 && canGuandanBeat(combo, state.tableCombo));
  const rivalNear = [(seat + 1) % 4, (seat + 3) % 4].some(s => state.hands[s].length > 0 && state.hands[s].length <= 3);
  return [1, Number(!state.finishOrder.length), Number(state.tableComboSeat === partner), Number(!state.hands[partner].length),
    Number(!state.tableCombo), Number(rivalNear), Number(bomb), Math.min(hand.length, 8) / 5];
}

export function humanResponsePolicy(state: GuandanState, seat: number, includeFinish = true) {
  const encode = humanFeatures(state, seat);
  const adjustment = state.tableCombo ? humanLogit(passResponseFeatures(state, seat), passWeights) : 0;
  let finishBonus: number | undefined;
  return (move: GameMove) => {
    const base = humanLogit(encode(move));
    if (move.type === 'pass') return base + adjustment;
    if (includeFinish && move.cards?.length === state.hands[seat].length) {
      finishBonus ??= humanLogit(finishResponseFeatures(state, seat), finishWeights);
      return base + finishBonus;
    }
    return base;
  };
}

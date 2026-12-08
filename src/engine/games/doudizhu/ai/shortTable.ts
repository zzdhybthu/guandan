import type { Card } from '../../../core/types';
import type { DouDizhuState } from '../types';
import { analyzeDdzCombo, canDdzBeat, getDdzStrength } from '../rules';
import { estimateDdzTurns } from '../moves';

function summarize(hand: Card[]) {
  const counts = new Uint8Array(18);
  for (const card of hand) counts[getDdzStrength(card.rank)]++;
  const high = [0, 0, 0, 0], low = [0, 0, 0, 0], ranks = [0, 0, 0, 0];
  let bomb = 0;
  for (let rank = 3; rank <= 17; rank++) {
    for (let width = 1; width <= 3 && width <= counts[rank]; width++) {
      high[width] = rank;
      if (!low[width]) low[width] = rank;
      ranks[width]++;
    }
    if (counts[rank] >= 4) bomb = Math.max(bomb, 18 * counts[rank] + rank);
  }
  if (counts[16] + counts[17] === 4) bomb = 200;
  return { high, low, ranks, bomb, turns: estimateDdzTurns(hand), exit: analyzeDdzCombo(hand) };
}

const cache = new WeakMap<Card[], ReturnType<typeof summarize>>();
function featuresOf(hand: Card[]) {
  const saved = cache.get(hand);
  if (saved) return saved;
  const features = summarize(hand);
  cache.set(hand, features);
  return features;
}

/** Clockwise from the landlord. Each seat can take or transfer the lead
 * before a different subset of the other three has another turn. */
export function shortTableFeatures(state: DouDizhuState) {
  const owner = state.landlordSeat!, target = state.tableCombo, holder = state.tableComboSeat ?? state.currentTurnSeat;
  const hands = Array.from({ length: 4 }, (_, i) => state.hands[(owner + i) % 4]);
  const info = hands.map(featuresOf);
  const width = target?.type === 'single' ? 1 : target?.type === 'pair' ? 2 : target?.type === 'triple' ? 3 : 0;
  const features = [Number(!target), Number(width === 1), Number(width === 2), (target?.cardCount ?? 0) / 8, (target?.mainValue ?? 0) / 17];
  for (const [relative, hand] of info.entries()) {
    const seat = (owner + relative) % 4;
    const rivals = relative === 0 ? info.slice(1) : [info[0]];
    const threat = (n: number) => Math.max(...rivals.map(other => other.high[n]));
    features.push(Number(seat === state.currentTurnSeat), Number(seat === holder), hands[relative].length / 8,
      hand.turns / 5, 1 / hand.turns, hand.high[1] / 17, hand.low[1] / 17, hand.high[2] / 17, hand.high[3] / 17,
      hand.ranks[1] / 6, hand.ranks[2] / 4, hand.bomb / 90, Number(hand.high[1] >= threat(1)),
      Number(hand.high[2] > 0 && hand.high[2] >= threat(2)), Number(hand.ranks[1] > 1 && hand.low[1] >= threat(1)),
      Number(!!hand.exit), Number(!!hand.exit && canDdzBeat(hand.exit, target)), Number(!!hand.exit && seat === holder),
      Number(!!target && (hand.high[width] > target.mainValue || hand.bomb > 0)));
  }
  return features;
}

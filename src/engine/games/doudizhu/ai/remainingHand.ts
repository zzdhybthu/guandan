import type { Card, VisionMode } from '../../../core/types';
import { estimateDdzTurns } from '../moves';
import { analyzeDdzCombo, getDdzStrength } from '../rules';
import type { DouDizhuState } from '../types';

/** Features of a hypothesized remaining Landlord hand. The trick and counts
 * are public, the card faces come only from the sampled world. */
export function remainingLandlordFeatures(st: DouDizhuState, hand: readonly Card[]) {
  const counts = new Uint8Array(18);
  for (const card of hand) counts[getDdzStrength(card.rank)]++;
  let pairs = 0, triples = 0, bombs = Number(counts[16] + counts[17] === 4), singles = 0;
  let high = 0, topPair = 0, repeatedLead = 0;
  const lead = st.tableComboSeat === st.landlordSeat ? st.tableCombo : null;
  const repeated = lead && (lead.type === 'single' || lead.type === 'pair') ? lead.mainValue : 0;
  for (let rank = 3; rank <= 17; rank++) {
    const n = counts[rank];
    singles += Number(n === 1);
    pairs += Number(n >= 2);
    triples += Number(n >= 3);
    bombs += Number(n >= 4);
    if (rank >= 14) high += n;
    if (n >= 2) topPair = rank;
    if (rank === repeated) repeatedLead = n;
  }
  const cheap = hand.filter(c => getDdzStrength(c.rank) <= 8).length;
  const short = Math.max(0, 10 - hand.length) / 9;
  const exit = Number(!!analyzeDdzCombo(hand));
  const turns = estimateDdzTurns(hand);
  return [bombs, triples, pairs, singles / 3, high / 3, cheap / 3, (counts[16] + counts[17]) / 2,
    topPair / 17, exit, turns / 4, repeatedLead, short * bombs, short * triples, short * high / 3,
    Number(!!lead) * exit, Number(!!lead) * turns / 4];
}

// Conditional-logit fit on 11,549 independent Shanghai simulation deals.
// Each row compared the actual remaining hand with twelve legal alternatives.
const weights: readonly number[] = [1.34439, 0.581969, -0.490954, -0.789726, 0.584699, -0.228484, 1.370465, -0.433844, 0.513682, -0.210538, -0.656707, 2.170552, -0.158736, 0.663203, 0.513682, -0.210538];

export function landlordHandLikelihood(state: DouDizhuState, observer: number, vision: VisionMode) {
  const owner = state.landlordSeat;
  if (state.phase !== 'playing' || vision !== 'none' || owner === null || owner === observer ||
    state.tableComboSeat !== owner) return;
  const size = state.memory.remainingCountsBySeat[owner];
  if (size < 2 || size > 16) return;
  return (world: Pick<DouDizhuState, 'hands'>) => {
    const features = remainingLandlordFeatures(state, world.hands[owner]);
    const logWeight = features.reduce((sum, value, index) => sum + value * weights[index], 0);
    return Math.exp(logWeight);
  };
}

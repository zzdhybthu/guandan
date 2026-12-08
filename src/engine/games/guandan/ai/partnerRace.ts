import type { Card, Rank } from '../../../core/types';
import { evaluateGuandanHand } from '../moves';
import { analyzeGuandanCombo, canGuandanBeat } from '../rules';
import type { GuandanState } from '../types';

const handProfiles = new WeakMap<Card[], {
  level: Rank;
  strength: number;
  exits: ReturnType<typeof analyzeGuandanCombo>;
}>();

/** After head, it is the remaining partner's rank among the three live
 * seats which sets the award. Keep their actual relative seating order. */
export function partnerRaceFeatures(state: GuandanState) {
  const head = state.finishOrder[0];
  const features = [Number(state.finishOrder.length === 2), Number(!state.tableCombo),
  Number(state.tableComboSeat === head)];
  for (let step = 1; step <= 3; step++) {
    const seat = (head + step) % 4;
    const hand = state.hands[seat];
    let profile = handProfiles.get(hand);
    if (profile?.level !== state.currentLevel) {
      profile = {
        level: state.currentLevel,
        strength: hand.length ? evaluateGuandanHand(hand, state.currentLevel) / 75 : 0,
        exits: hand.length && hand.length <= 10 ? analyzeGuandanCombo(hand, state.currentLevel) : [],
      };
      handProfiles.set(hand, profile);
    }
    const holds = state.tableComboSeat === seat;
    const acts = state.currentTurnSeat === seat;
    const canExit = profile.exits.some(combo => canGuandanBeat(combo, state.tableCombo));
    features.push(hand.length / 15, hand.length ? 1 / hand.length : 0, profile.strength,
      Number(holds), Number(acts), Number(profile.exits.length > 0), Number(canExit),
      Number(acts && canExit), Number(hand.length === 0));
  }
  return features;
}

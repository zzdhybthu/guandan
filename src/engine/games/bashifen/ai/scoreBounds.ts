import type { Card } from '../../../core/types';
import { determineBashifenTrickWinner, exactCardKey, getBashifenOrderValue, getBottomMultiplier, getEffectiveSuit, sumPoints } from '../rules';
import type { BashifenState, EffectiveSuit } from '../types';

/** An opponent cannot gain a pair or a tractor by playing cards. Every
 * possible bottom winner is still in a defender's hand, or already on
 * the table in the last trick. Count consecutive ranks within one suit. */
export function heldBottomMultiplier(state: BashifenState, cards: readonly Card[]) {
  const seen = new Set<string>(), pairs = new Map<EffectiveSuit, number>();
  for (const card of cards) {
    const face = exactCardKey(card);
    if (seen.has(face)) {
      const suit = getEffectiveSuit(card, state.currentLevel, state.trumpSuit);
      const rank = getBashifenOrderValue(card, state.currentLevel, state.trumpSuit);
      pairs.set(suit, (pairs.get(suit) ?? 0) | 1 << rank);
    }
    seen.add(face);
  }
  let maximum = 2;
  for (let mask of pairs.values()) {
    let multiplier = 2;
    while (mask) { multiplier *= 2; mask &= mask >> 1; }
    maximum = Math.max(maximum, multiplier);
  }
  return maximum;
}

function bottomMultiplierBound(state: BashifenState) {
  let maximum = 2;
  for (const play of state.currentTrick) {
    if (play.seat % 2 !== state.bankerSeat % 2) maximum = Math.max(maximum, getBottomMultiplier(play.analysis));
  }
  for (let seat = 1 - state.bankerSeat % 2; seat < 4; seat += 2) {
    maximum = Math.max(maximum, heldBottomMultiplier(state, state.hands[seat]));
  }
  return maximum;
}

export function defenderScoreCeiling(state: BashifenState, live?: number, kitty?: number) {
  const points = live ?? (state.hands.reduce((v, h) => v + sumPoints(h), 0) + state.currentTrick.reduce((v, p) => v + sumPoints(p.cards), 0));
  const bottom = kitty ?? sumPoints(state.bottomCards);
  return state.defenderPoints + points + (bottom ? bottom * bottomMultiplierBound(state) : 0);
}

/** In a sampled layout, a single or pair already on the table can have a
 * guaranteed winning side. Each remaining rival must follow the led suit.
 * A teammate overtaking the current winner can only make it harder to beat. */
export function securedTrickPoints(state: BashifenState): number {
  const trick = state.currentTrick, lead = trick[0]?.analysis;
  if (!lead || (lead.structureType !== 'single' && lead.structureType !== 'pair')) return 0;
  const points = sumPoints(trick.flatMap(p => p.cards));
  if (!points) return 0;
  const winner = trick[determineBashifenTrickWinner(trick)];
  const team = winner.seat % 2, pair = lead.structureType === 'pair';
  const winnerSuit = winner.analysis.effectiveSuit, value = winner.analysis.topValue;
  for (let t = 0; t < 4 - trick.length; t++) {
    const seat = (state.currentTurnSeat + t) % 4;
    if (seat % 2 === team) continue;
    const hand = state.hands[seat];
    const follows = hand.some(c => getEffectiveSuit(c, state.currentLevel, state.trumpSuit) === lead.effectiveSuit);
    const suit = follows ? lead.effectiveSuit : 'trump';
    if (suit !== 'trump' && winnerSuit === 'trump') continue;
    const seen = new Set<string>();
    for (const card of hand) {
      if (getEffectiveSuit(card, state.currentLevel, state.trumpSuit) !== suit) continue;
      if (suit === winnerSuit && getBashifenOrderValue(card, state.currentLevel, state.trumpSuit) <= value) continue;
      if (!pair) return 0;
      const face = exactCardKey(card);
      if (seen.has(face)) return 0;
      seen.add(face);
    }
  }
  return team === state.bankerSeat % 2 ? -points : points;
}

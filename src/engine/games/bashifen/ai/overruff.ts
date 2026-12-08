import type { Card, VisionMode } from '../../../core/types';
import { getBashifenOrderValue, getEffectiveSuit, sumPoints } from '../rules';
import type { BashifenState } from '../types';

/** The penultimate player and the opponent behind are both void in the
 * led suit. Count overruffs before spending a trump to protect partner. */
export function exposedOverruff(state: BashifenState, seat: number) {
  const trick = state.currentTrick;
  if (trick.length !== 2 || trick[0].cards.length !== 1 || trick[0].seat % 2 !== seat % 2) return false;
  const suit = trick[0].analysis.effectiveSuit;
  if (suit === 'trump' || suit === 'mixed' || !state.memory.voidSuitsBySeat[(seat + 1) % 4].includes(suit)) return false;
  if (trick[1].isRuff || trick[1].analysis.effectiveSuit === suit && trick[1].analysis.topValue > trick[0].analysis.topValue) return false;
  return trick.some(play => sumPoints(play.cards) > 0) &&
    state.hands[seat].every(c => getEffectiveSuit(c, state.currentLevel, state.trumpSuit) !== suit);
}

export function overruffSurvival(state: BashifenState, seat: number, vision: VisionMode, deck: readonly Card[]) {
  const last = (seat + 1) % 4, voids = state.memory.voidSuitsBySeat[last];
  const { currentLevel, trumpSuit } = state;
  if (vision === 'all' || voids.includes('trump')) return;
  const known = new Set(state.memory.playedCardIds);
  for (const card of state.hands[seat]) known.add(card.id);
  if (vision === 'teammate') for (const card of state.hands[(seat + 2) % 4]) known.add(card.id);
  if (state.bottomRevealed || seat === state.bankerSeat || (vision === 'teammate' && seat % 2 === state.bankerSeat % 2)) {
    for (const card of state.bottomCards) known.add(card.id);
  }
  const ranks: number[] = [];
  let pool = 0;
  for (const card of deck) {
    if (known.has(card.id)) continue;
    const suit = getEffectiveSuit(card, currentLevel, trumpSuit);
    if (voids.includes(suit)) continue;
    pool++;
    if (suit === 'trump') ranks.push(getBashifenOrderValue(card, currentLevel, trumpSuit));
  }
  const handSize = state.hands[last].length;
  const probabilities = new Map<number, number>();
  return (card: Card) => {
    const rank = getEffectiveSuit(card, currentLevel, trumpSuit) === 'trump'
      ? getBashifenOrderValue(card, currentLevel, trumpSuit) : 0;
    const cached = probabilities.get(rank);
    if (cached !== undefined) return cached;
    const higher = ranks.filter(r => r > rank).length;
    let probability = 1;
    for (let i = 0; i < handSize && probability > 0; i++) {
      probability *= Math.max(0, pool - higher - i) / Math.max(1, pool - i);
    }
    probabilities.set(rank, probability);
    return probability;
  };
}

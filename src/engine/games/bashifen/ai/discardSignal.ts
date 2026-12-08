import type { Card, VisionMode } from '../../../core/types';
import { getCardPoints, getEffectiveSuit } from '../rules';
import type { BashifenState } from '../types';

/** A fourth-seat single can reveal whether an expendable point card, or
 * an inexpensive alternative to a donated point, was likely available. */
export function lastDiscardSignal(state: BashifenState, observer: number, vision: VisionMode) {
  const trick = state.lastCompletedTrick;
  if (trick?.plays.length !== 4 || vision === 'all' || trick.plays[0].cards.length !== 1) return;
  const last = trick.plays[3];
  const seat = last.seat;
  if (seat === observer || seat === trick.winnerSeat || (vision === 'teammate' && seat % 2 === observer % 2)) return;
  const card = last.cards[0];
  const suit = getEffectiveSuit(trick.plays[0].cards[0], state.currentLevel, state.trumpSuit);
  if (suit === 'trump' || getEffectiveSuit(card, state.currentLevel, state.trumpSuit) !== suit) return;
  const keptByPartner = trick.winnerSeat % 2 === seat % 2;
  if (keptByPartner === (getCardPoints(card) > 0)) return;
  const winner = trick.plays.find(play => play.seat === trick.winnerSeat)!;
  const top = winner.analysis.effectiveSuit === 'trump' ? Infinity : winner.cards[0].rank;
  const since = state.currentTrick.find(play => play.seat === seat)?.cards ?? [];
  function betterDiscard(world: BashifenState) {
    const hand = since.length ? world.hands[seat].concat(since) : world.hands[seat];
    const better = (c: Card) => c.suit === suit && c.rank !== state.currentLevel && c.rank <= top &&
      (keptByPartner ? getCardPoints(c) > 0 : c.rank <= 9 && getCardPoints(c) === 0);
    // Keeping a pair is an independent reason to decline a free transfer.
    return hand.some(c => better(c) && !hand.some(other => other !== c && other.rank === c.rank && other.suit === c.suit));
  }
  return { seat, keptByPartner, betterDiscard };
}

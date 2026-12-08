import { getVisibleSeats } from '../../../core/memory';
import { createDeck } from '../../../core/random';
import type { GameMove } from '../../../core/registry';
import type { VisionMode } from '../../../core/types';
import type { BashifenState, BashifenPlayAnalysis } from '../types';
import {
  analyzeBashifenPlay, canRuffLead, determineBashifenTrickWinner, getBottomMultiplier,
  getCardPoints, sumPoints
} from '../rules';
import { heldBottomMultiplier } from './scoreBounds';
import { defenderAward } from './value';

const deck = createDeck(2);

/** Last to a trick sees its winner immediately. Compare the worst settlement
 * of one legal reply with the best another can ever reach, across all hands
 * consistent with this seat's observations. */
export function lastSeatSettlement(state: BashifenState, seat: number, vision: VisionMode, moves: GameMove[]) {
  const trick = state.currentTrick;
  if (state.phase !== 'playing' || trick.length !== 3 || moves.length < 2) return;
  const played = new Set(state.memory.playedCardIds);
  if (played.size + state.hands.reduce((n, h) => n + h.length, 0) + state.bottomCards.length !== deck.length) return;
  const remaining = deck.filter(c => !played.has(c.id));
  const visible = getVisibleSeats(seat, state.players.map(p => p.team), vision);
  const bottomKnown = state.bottomRevealed || visible.has(state.bankerSeat);
  const known = new Set([...visible].flatMap(s => state.hands[s].map(c => c.id)));
  if (bottomKnown) for (const c of state.bottomCards) known.add(c.id);
  const unknown = remaining.filter(c => !known.has(c.id));
  const bottomMax = bottomKnown ? sumPoints(state.bottomCards) :
    unknown.map(getCardPoints).sort((a, b) => b - a).slice(0, state.bottomCards.length).reduce((a, b) => a + b, 0);
  const defending = 1 - state.bankerSeat % 2;
  const sign = seat % 2 === defending ? 1 : -1;
  const pot = sumPoints(trick.flatMap(p => p.cards)), live = sumPoints(remaining);
  const lead = trick[0].analysis;
  const isFinal = state.hands[seat].length === trick[0].cards.length;
  let multiplier = 2;
  if (!isFinal && bottomMax) {
    for (let player = defending; player < 4; player += 2) {
      // Including a card about to be played only enlarges the upper bound.
      const held = visible.has(player) ? state.hands[player] : unknown;
      const maxPairs = Math.floor(state.hands[player].length / 2);
      multiplier = Math.max(multiplier, Math.min(2 ** (1 + maxPairs), heldBottomMultiplier(state, held)));
    }
  }
  const intervals = moves.map(move => {
    const cards = move.cards!, parsed = move.meta?.analysis as BashifenPlayAnalysis | undefined;
    const analysis = parsed ?? analyzeBashifenPlay(cards, state.currentLevel, state.trumpSuit);
    const completed = [...trick, { seat, cards, analysis, isRuff: canRuffLead(analysis, lead) }];
    const winner = completed[determineBashifenTrickWinner(completed)];
    const won = winner.seat % 2 === defending;
    const points = sumPoints(cards);
    let low = state.defenderPoints + (won ? pot + points : 0);
    const stillLive = live - points;
    let high = low + stillLive + (multiplier - 1) * bottomMax;
    if (isFinal) {
      // Every unplayed point is now in the kitty, including with hidden bottom.
      if (won) low += stillLive * getBottomMultiplier(winner.analysis);
      high = low;
    }
    const from = sign * defenderAward(state, low), to = sign * defenderAward(state, high);
    return { move, low: Math.min(from, to), high: Math.max(from, to) };
  });
  const bestFloor = Math.max(...intervals.map(x => x.low));
  const retained = new Set(intervals.filter(x => x.high >= bestFloor).map(x => x.move));
  if (retained.size === moves.length) return;
  return { retained, intervals, nodes: moves.length, layouts: 0, plies: 1 };
}

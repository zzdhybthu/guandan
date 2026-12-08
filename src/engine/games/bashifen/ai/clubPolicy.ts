import { createDeck } from '../../../core/random';
import type { GameMove } from '../../../core/registry';
import {
  analyzeBashifenPlay, determineBashifenTrickWinner, exactCardKey, getBashifenOrderValue,
  getEffectiveSuit, sumPoints
} from '../rules';
import type { BashifenState, BashifenPlayAnalysis, EffectiveSuit } from '../types';

const deck = createDeck(2);

/** Count single and pair masters separately. A missing higher single does
 * not defeat a pair. A known void behind the actor can still threaten a
 * side-suit winner. All counts use the replying player's observations. */
export function clubCountFeatures(state: BashifenState, seat: number) {
  const { currentLevel: level, trumpSuit: trump, currentTrick: trick } = state;
  const hand = state.hands[seat];
  const known = new Set([...state.memory.playedCardIds, ...hand.map(c => c.id)]);
  if (state.bankerSeat === seat || state.bottomRevealed) {
    for (const c of state.bottomCards) known.add(c.id);
  }
  const faces = new Map<string, number>();
  const outside = new Map<EffectiveSuit, number>();
  const highestSingle = new Map<EffectiveSuit, number>(), highestPair = new Map<EffectiveSuit, number>();
  for (const card of deck) {
    if (known.has(card.id)) continue;
    const suit = getEffectiveSuit(card, level, trump), rank = getBashifenOrderValue(card, level, trump);
    const face = exactCardKey(card), copies = (faces.get(face) ?? 0) + 1;
    faces.set(face, copies);
    outside.set(suit, (outside.get(suit) ?? 0) + 1);
    highestSingle.set(suit, Math.max(highestSingle.get(suit) ?? -1, rank));
    if (copies === 2) highestPair.set(suit, Math.max(highestPair.get(suit) ?? -1, rank));
  }
  const lengths = new Map<EffectiveSuit, number>();
  for (const card of hand) {
    const suit = getEffectiveSuit(card, level, trump);
    lengths.set(suit, (lengths.get(suit) ?? 0) + 1);
  }
  const lead = trick.length === 0, partner = (seat + 2) % 4;
  const banker = state.bankerSeat === seat, partnerBank = state.bankerSeat === partner;
  const pot = sumPoints(trick.flatMap(p => p.cards)) / 10;
  const previousWinner = lead ? -1 : trick[determineBashifenTrickWinner(trick)].seat;
  return (move: GameMove) => {
    const cards = move.cards!, suit = getEffectiveSuit(cards[0], level, trump);
    const analysis = move.meta?.analysis as BashifenPlayAnalysis ?? analyzeBashifenPlay(cards, level, trump);
    const after = [...trick, { seat, cards, analysis, isRuff: Boolean(move.meta?.isRuff) }];
    const winner = after[determineBashifenTrickWinner(after)];
    const ally = Number(winner.seat % 2 === seat % 2), last = Number(trick.length === 3);
    const shape = winner.analysis.structureType, winningSuit = winner.analysis.effectiveSuit;
    const high = winningSuit === 'mixed' ? Infinity : (shape === 'pair' ? highestPair : highestSingle).get(winningSuit) ?? -1;
    const master = (shape === 'single' || shape === 'pair') && winner.analysis.topValue >= high;
    const ledSuit = after[0].analysis.effectiveSuit;
    let exposed = false;
    for (let step = 1; step < 4 - trick.length; step += 2) {
      const voids = state.memory.voidSuitsBySeat[(seat + step) % 4];
      if (ledSuit !== 'mixed' && ledSuit !== 'trump' && voids.includes(ledSuit) && !voids.includes('trump')) exposed = true;
    }
    const secure = Number(master && !exposed || last);
    const remaining = lengths.get(suit) ?? 0, trumps = lengths.get('trump') ?? 0;
    const points = sumPoints(cards) / 10, isTrump = suit === 'trump';
    const leadTrump = Number(lead && isTrump), winning = Number(lead && master);
    return [winning, winning * Number(shape === 'pair'), winning * points, winning * Number(exposed),
      Number(lead && shape === 'pair'), leadTrump * Number(banker), leadTrump * Number(partnerBank),
      leadTrump * (trumps - 7) / 5, Number(lead && !isTrump) * (outside.get(suit) ?? 0) / 16,
      Number(lead && !isTrump && cards.length === remaining), Number(!lead) * ally * secure * points,
      Number(!lead) * ally * secure * pot, Number(!lead) * ally * (1 - secure) * points,
      Number(!lead && winner.seat === seat && previousWinner === partner),
      Number(!lead && winner.seat === seat) * points * last,
      Number(!lead && isTrump && Boolean(move.meta?.isRuff) && banker), Number(!lead && remaining === 1) * points];
  };
}

// Conditional log odds fitted on 79 complete public OurGame hands.
const weights = [0.017355, 0.043591, 0.145148, -0.072509, 0.370672, 0.101229, -0.065783, -0.146221, -0.254679,
  0.309274, 0.040805, 0.072303, 0.010681, 0.053796, -0.043899, 0.048428, 0.016813];
export function clubResponse(state: BashifenState, seat: number) {
  const features = clubCountFeatures(state, seat);
  return (move: GameMove) => features(move).reduce((sum, x, i) => sum + x * weights[i], 0);
}

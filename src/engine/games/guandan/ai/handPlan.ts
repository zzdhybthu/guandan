import type { GameMove } from '../../../core/registry';
import type { Card, Rank } from '../../../core/types';
import { analyzeGuandanCombo, isGuandanWildcard } from '../rules';
import type { GuandanState } from '../types';

/** Ordinary cards of one rank are interchangeable when counting free leads.
 * A straight flush still takes one lead. Heart level cards form a separate
 * group because a wildcard can complete shapes across different ranks. */
export function partitionGuandanHand(hand: readonly Card[], level: Rank, maxStates: number) {
  if (hand.length < 5 || hand.length > 17) return;
  const byRank = new Map<number, Card[]>();
  for (const card of hand) {
    const rank = isGuandanWildcard(card, level) ? 17 : card.rank;
    const group = byRank.get(rank);
    if (group) group.push(card);
    else byRank.set(rank, [card]);
  }

  // A mixed-radix key identifies the number of copies left in each group.
  // The unary masks allow a single subset check for every possible lead.
  const groups = [...byRank.values()];
  const strides: number[] = [], offsets: number[] = [];
  const cardStride = new Map<string, number>();
  let stateCount = 1, nextOffset = 0;
  for (const group of groups) {
    strides.push(stateCount);
    offsets.push(nextOffset);
    for (const card of group) cardStride.set(card.id, stateCount);
    stateCount *= group.length + 1;
    nextOffset += group.length;
  }
  if (stateCount > maxStates) return;

  const masks = new Uint32Array(stateCount), lengths = new Uint8Array(stateCount);
  const leads: { key: number; mask: number }[][] = groups.map(() => []);
  const counts = new Uint8Array(groups.length);
  const wildGroup = groups.findIndex(group => isGuandanWildcard(group[0], level));
  for (let key = 1; key < stateCount; key++) {
    let length = 0, mask = 0, naturalRanks = 0;
    for (let i = 0; i < groups.length; i++) {
      const count = Math.floor(key / strides[i]) % (1 + groups[i].length);
      counts[i] = count;
      length += count;
      mask |= ((1 << count) - 1) << offsets[i];
      if (count && i !== wildGroup) naturalRanks++;
    }
    lengths[key] = length;
    masks[key] = mask;
    // A seven- to ten-card lead must be a same-rank bomb.
    if (length > 10 || (length >= 7 && naturalRanks > 1)) continue;
    const cards: Card[] = [];
    for (let i = 0; i < groups.length; i++) {
      for (let k = 0; k < counts[i]; k++) cards.push(groups[i][k]);
    }
    if (!analyzeGuandanCombo(cards, level).length) continue;
    const lead = { key, mask };
    for (let i = 0; i < groups.length; i++) {
      if (counts[i]) leads[i].push(lead);
    }
  }

  for (const choices of leads) choices.sort((a, b) => lengths[b.key] - lengths[a.key]);
  const order = groups.map((_, i) => i).sort((a, b) => leads[a].length - leads[b].length);
  const memo = new Uint8Array(stateCount);
  function turns(key: number): number {
    if (!key || memo[key]) return memo[key];
    const mask = masks[key];
    const pivot = order.find(i => mask & (1 << offsets[i]))!;
    let best = lengths[key];
    for (const lead of leads[pivot]) {
      if ((mask & lead.mask) !== lead.mask) continue;
      if (key === lead.key) { best = 1; break; }
      best = Math.min(best, 1 + turns(key - lead.key));
      if (best === 2) break;
    }
    memo[key] = best;
    return best;
  }
  const whole = stateCount - 1, before = turns(whole);
  return {
    before, gain(move: GameMove) {
      const used = move.cards?.reduce((key, card) => key + cardStride.get(card.id)!, 0) ?? 0;
      return before - turns(whole - used);
    }
  };
}

/** Fit to KSCB choices conditional on the previous root policy. */
export function structurePreference(state: GuandanState, seat: number, depth: number) {
  if (depth < 4) return;
  const maxStates = depth >= 96 ? 4096 : depth >= 48 ? 2048 : depth >= 16 ? 1024 : depth >= 8 ? 512 : 256;
  const planner = partitionGuandanHand(state.hands[seat], state.currentLevel, maxStates);
  if (!planner) return;
  const partner = (seat + 2) % 4;
  const weight = 0.988703 + 0.839160 * Number(!state.tableCombo) + 0.077632 * Number(state.tableComboSeat === partner)
    + 0.018398 * Number(state.hands[seat].length <= 9) + 0.038108 * Number(state.hands[partner].length <= 3);
  return (move: GameMove) => weight * planner.gain(move) - 0.197921 * Number(move.type === 'play');
}

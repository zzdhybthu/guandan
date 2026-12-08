import { feedForward } from '../../../ai/feedForward';
import type { GameMove } from '../../../core/registry';
import { humanFeatures } from './humanPolicy';
import { evaluateGuandanHand } from '../moves';
import { analyzeGuandanCombo, getGuandanRankStrength } from '../rules';
import type { GuandanCombo, GuandanState } from '../types';
import network from '../models/action-model.json';

/** Public decision features for distilling an independent neural opponent.
 * Each hypothetical hand is the acting player's own hand after this play. */
export function expertFeatures(st: GuandanState, seat: number) {
  const encodeHuman = humanFeatures(st, seat);
  const hand = st.hands[seat], partner = (seat + 2) % 4;
  const level = st.currentLevel;
  const before = evaluateGuandanHand(hand, level);
  const danger = Math.min(...[(seat + 1) % 4, (seat + 3) % 4].map(s => st.hands[s].length || 28));
  const last = st.tableCombo;
  const ally = st.tableComboSeat === partner;
  return (m: GameMove) => {
    const combo = m.meta?.combo as GuandanCombo | undefined;
    const used = new Set((m.cards ?? []).map(c => c.id));
    const rest = used.size ? hand.filter(c => !used.has(c.id)) : hand;
    const after = evaluateGuandanHand(rest, level);
    const exit = Number(rest.length > 0 && rest.length <= 10 && analyzeGuandanCombo(rest, level).length > 0);
    const strength = (combo?.mainValue ?? 0) / 15;
    const controls = rest.reduce((n, c) => n + Number(getGuandanRankStrength(c.rank, level) >= 13), 0);
    return [...encodeHuman(m),
    hand.length / 27, st.hands[partner].length / 27, danger / 27, Number(ally), Number(!last),
    (after - before) / 60, after / 100, exit, Number(!rest.length), controls / 5,
    (last?.mainValue ?? 0) / 15, (last?.cardCount ?? 0) / 6,
    (combo?.bombPower ?? 0) > 0 ? Math.min(8, combo!.bombPower) / 6 : 0,
    strength * Number(rest.length <= 5), strength * Number(ally), Number(st.finishOrder[0] === partner),
    used.size / Math.max(1, hand.length), Number(rest.length > 0 && rest.length === st.hands[partner].length)];
  };
}

/** This compact network estimates differences between action values. Only
 * differences within one decision are used by the search. */
export function expertPreference(st: GuandanState, seat: number) {
  const encode = expertFeatures(st, seat);
  return (move: GameMove) => feedForward(encode(move), network)[0];
}

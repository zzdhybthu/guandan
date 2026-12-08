import type { GuandanState } from '../types';

/** Winning head fixes the partnership but leaves three possible promotion
 * awards. A failed third attempt at ace can also reset the banker to two. */
export function promotionAward(state: GuandanState, winner: number, gain: number) {
  const sign = winner === 0 ? 1 : -1;
  const onAce = state.currentLevel === 14 && state.teamLevels[state.bankerTeam] === 14;
  if (onAce && winner === state.bankerTeam && gain >= 2) return sign * 5000;
  const resets = onAce && (state.aceAttempts?.[state.bankerTeam] ?? 0) >= 2;
  const reset = resets ? (state.bankerTeam === 0 ? -2200 : 2200) : 0;
  return sign * (1000 + 250 * gain) + reset;
}

export const compressed = (raw: number) => Math.sign(raw) * (240 + 65 * Math.log1p(Math.abs(raw) / 900));

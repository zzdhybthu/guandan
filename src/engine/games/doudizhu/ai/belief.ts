import type { Card } from '../../../core/types';
import { analyzeDdzCombo, canDdzBeat } from '../rules';
import type { DdzCombo, DouDizhuState } from '../types';

interface Opportunity { seat: number; target: DdzCombo | null; restored: Card[] }
const cache = new WeakMap<DouDizhuState, Opportunity[]>();

// In win-only Shanghai, a player who can legally empty their hand wins
// immediately, even if another farmer owns the table. A world in which a
// hidden actor declined that win is possible but less likely.
function recentOpportunities(st: DouDizhuState) {
  const found = cache.get(st);
  if (found) return found;
  const seen: { seat: number; cards: Card[]; target: DdzCombo | null | undefined }[] = [];
  let holder: number | undefined, combo: DdzCombo | undefined;
  for (const entry of st.history.slice(-24)) {
    if (entry.actionType !== 'pass' && entry.actionType !== 'play') continue;
    seen.push({ seat: entry.seat, cards: entry.cards, target: entry.seat === holder ? null : combo });
    if (entry.actionType === 'play') {
      holder = entry.seat;
      combo = analyzeDdzCombo(entry.cards) ?? undefined;
    }
  }
  const spent: Card[][] = [[], [], [], []], counts = [0, 0, 0, 0], result: Opportunity[] = [];
  for (let i = seen.length - 1; i >= 0; i--) {
    const { seat, cards, target } = seen[i];
    spent[seat].push(...cards);
    const size = st.hands[seat].length + spent[seat].length;
    if (target === undefined || counts[seat] >= 2 || size > 12) continue;
    if (target && size !== target.cardCount && (size < 4 || size > 8)) continue;
    result.push({ seat, target, restored: spent[seat].slice() });
    counts[seat]++;
  }
  cache.set(st, result);
  return result;
}

export function declinedExitLikelihood(st: DouDizhuState, visible: Set<number>) {
  if (st.phase !== 'playing' || !st.hands.some((h, s) => h.length <= 12 && !visible.has(s))) return;
  const checks = recentOpportunities(st).filter(o => !visible.has(o.seat));
  if (!checks.length) return;
  return (hands: Card[][]) => {
    let chance = 1;
    for (const { seat, restored, target } of checks) {
      const exit = analyzeDdzCombo(restored.length ? hands[seat].concat(restored) : hands[seat]);
      if (!exit || !canDdzBeat(exit, target)) continue;
      const actor = st.players[seat];
      chance = Math.min(chance, actor.isHuman || (actor.aiConfig?.depthN ?? 1) < 8 ? 0.20 : 0.06);
    }
    return chance;
  };
}

import type { Card } from '../../../core/types';
import { getDdzStrength, analyzeDdzCombo } from '../rules';
import type { DouDizhuState } from '../types';

interface StraightLead { seat: number; low: number; high: number; restored: number[] }
const observed = new WeakMap<DouDizhuState, StraightLead[]>();

function recentStraightLeads(state: DouDizhuState) {
  const saved = observed.get(state);
  if (saved) return saved;
  const tail = state.history.slice(-20);
  const fullHistory = tail.length === state.history.length && state.memory.playedCardIds.length ===
    tail.reduce((n, e) => n + (e.actionType === 'play' ? e.cards.length : 0), 0);
  const found: StraightLead[] = [];
  let holder = -1;
  for (const entry of tail) {
    if (entry.actionType !== 'play') continue;
    for (const lead of found) {
      if (lead.seat === entry.seat) lead.restored.push(...entry.cards.map(c => getDdzStrength(c.rank)));
    }
    const freeLead = holder === entry.seat || holder < 0 && fullHistory && entry.seat === state.landlordSeat;
    if (freeLead && entry.cards.length >= 5 && entry.cards.length <= 11) {
      const combo = analyzeDdzCombo(entry.cards);
      if (combo?.type === 'straight') {
        found.unshift({ seat: entry.seat, low: combo.mainValue - combo.cardCount, high: combo.mainValue + 1, restored: [] });
      }
    }
    holder = entry.seat;
  }
  observed.set(state, found);
  return found;
}

const logWeights = [0, -1.084234, -0.263639, 0.113670, 0.270640];

/** When holding just one adjacent rank, a player can cheaply extend a
 * straight on a free lead. Keeping a pair, triple or bomb is a different
 * decision. The selected length on a forced reply provides no such signal. */
export function straightSignal(state: DouDizhuState, visible: Set<number>) {
  if (state.phase !== 'playing' || visible.size === 4) return;
  const lead = recentStraightLeads(state).find(s => !visible.has(s.seat));
  if (!lead) return;
  const edges = [lead.low, lead.high].filter(rank => rank >= 3 && rank <= 14);
  const restored = edges.map(rank => lead.restored.filter(r => r === rank).length);
  function counts(hand: readonly Card[]) {
    return edges.map((rank, i) => hand.reduce((n, c) => n + Number(getDdzStrength(c.rank) === rank), restored[i]));
  }
  return {
    seat: lead.seat, edges, counts,
    likelihood: (hands: Card[][]) => Math.exp(counts(hands[lead.seat]).reduce((sum, n) => sum + logWeights[Math.min(4, n)], 0))
  };
}

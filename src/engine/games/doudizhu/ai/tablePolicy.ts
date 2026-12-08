import { naturalRankCounts } from '../../../ai/observed';
import type { GameMove } from '../../../core/registry';
import type { DouDizhuState, DdzCombo } from '../types';

/** Behavioural prior for an unobserved Shanghai-style opponent. These are
 * hand-written preferences from published examples, not fitted human odds.
 * The normal search also simulates opponents who do not follow these conventions. */
export function landlordTablePolicy(st: DouDizhuState, seat: number) {
  if (st.phase !== 'playing') return;
  const hand = st.hands[seat], counts = naturalRankCounts(hand);
  const owner = st.landlordSeat!;
  const ally = st.tableComboSeat !== null && st.players[st.tableComboSeat].team === st.players[seat].team;
  const rivalSize = seat === owner ? Math.min(...st.hands.filter((_, s) => s !== owner).map(h => h.length)) : st.hands[owner].length;
  const holderSize = st.tableComboSeat === null ? 33 : st.hands[st.tableComboSeat].length;
  const beforeLandlord = (seat + 1) % 4 === owner;
  const lead = !st.tableCombo;
  return (m: GameMove) => {
    if (m.type === 'pass') {
      if (ally) return holderSize <= 5 ? 5.5 : beforeLandlord && st.tableCombo!.type === 'single' && st.tableCombo!.mainValue < 9 ? 0.4 : 3.7;
      return rivalSize <= 3 ? -2.3 : 0.4;
    }
    const c = m.meta!.combo as DdzCombo;
    const left = hand.length - c.cardCount;
    if (!left) return 12;
    let logit = 1.6 + 0.50 * Math.min(10, c.cardCount) - 0.24 * c.mainValue;
    const spent = new Map<number, number>();
    for (const card of c.cards) spent.set(card.rank, 1 + (spent.get(card.rank) ?? 0));
    for (const [rank, n] of spent) {
      const held = counts.get(rank)!;
      if (n < held) logit -= held >= 4 ? 3.8 : held === 3 ? 1.25 : 0.85;
    }
    if (c.type === 'triple_pair' && lead) logit += 0.8;
    if (c.bombPower > 0) logit -= ally ? 7 : rivalSize <= 4 ? 1.6 : lead ? 6 : 4.5;
    if (beforeLandlord && c.type === 'single' && st.tableCombo?.type === 'single' && st.tableCombo.mainValue < 9) {
      logit += 1.3 - Math.abs(c.mainValue - 10) * 0.26;
    }
    if (left <= 2) logit += 1.3;
    return logit;
  };
}

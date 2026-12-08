import type { GameMove } from '../../../core/registry';
import type { Card } from '../../../core/types';
import { responseCache } from '../../../ai/observed';
import { generateGuandanCombos } from '../moves';
import { analyzeGuandanCombo, canGuandanBeat } from '../rules';
import type { GuandanCombo, GuandanState } from '../types';

export const guandanReplies = responseCache((hand, level) =>
  generateGuandanCombos(hand, level as GuandanState['currentLevel'], null));

/** Compare two- and three-lead exits in the same possible deals. An opponent
 * who can beat us in suit is different from one who must spend a bomb.
 * The last lead only needs to be legal: playing it empties our hand. */
export function guandanRunoutPlan(state: GuandanState, seat: number, depth: number,
  sample: (index: number) => GuandanState, worlds: number) {
  const hand = state.hands[seat], level = state.currentLevel;
  if (state.phase !== 'playing' || depth < 4 || hand.length < 3 || hand.length > 16) return;
  const bits = new Map(hand.map((c, i) => [c.id, 1 << i]));
  const whole = (1 << hand.length) - 1;
  const mask = (cards: Card[]) => cards.reduce((id, c) => id | bits.get(c.id)!, 0);
  const cardsAt = (id: number) => hand.filter((_, i) => (id & (1 << i)) !== 0);
  const exits = new Map<number, boolean>();
  function isExit(id: number) {
    const saved = exits.get(id);
    if (saved !== undefined) return saved;
    const cards = cardsAt(id);
    const yes = cards.length <= 10 && analyzeGuandanCombo(cards, level).length > 0;
    exits.set(id, yes);
    return yes;
  }
  const tables = Array.from({ length: worlds }, (_, i) => {
    const deal = sample(i);
    return [(seat + 1) % 4, (seat + 3) % 4].map(s => guandanReplies(deal.hands[s], level));
  });
  const odds = new Map<string, number[]>();
  function hold(c: GuandanCombo) {
    const key = c.type + '/' + c.mainValue + '/' + c.bombPower;
    const saved = odds.get(key);
    if (saved) return saved;
    const values = tables.map(foes => {
      let chance = 1;
      for (const f of foes) {
        const ordinary = f.strongest.get(c.type + '/' + c.cardCount);
        if (ordinary && canGuandanBeat(ordinary, c)) return 0;
        if (f.bomb && canGuandanBeat(f.bomb, c)) chance *= 0.25;
      }
      return chance;
    });
    odds.set(key, values);
    return values;
  }
  return (m: GameMove) => {
    const lead = m.meta?.combo as GuandanCombo | undefined;
    if (!lead || lead.cardCount === hand.length) return 0;
    const rest = whole ^ mask(lead.cards);
    const first = hold(lead);
    const retained = first.reduce((sum, p) => sum + p, 0) / worlds;
    if (!retained) return 0;
    if (isExit(rest)) return 75 * retained;
    if (depth < 12 || hand.length - lead.cardCount > 13) return 0;
    let best = 0;
    for (const second of generateGuandanCombos(cardsAt(rest), level, null)) {
      const last = rest ^ mask(second.cards);
      if (!last || !isExit(last)) continue;
      const next = hold(second);
      const chance = first.reduce((sum, p, i) => sum + p * next[i], 0) / worlds;
      best = Math.max(best, chance);
      if (best === retained) break;
    }
    return 48 * best;
  };
}

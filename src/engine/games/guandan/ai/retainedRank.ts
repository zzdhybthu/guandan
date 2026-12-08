import type { Card } from '../../../core/types';
import { isGuandanWildcard } from '../rules';
import type { GuandanState } from '../types';

/** Reconstruct what the acting player kept when showing a natural single,
 * pair or triple. Later plays by that seat are public and must be restored. */
export function lastShownRank(state: GuandanState, visible: Set<number>) {
  if (state.phase !== 'playing' || visible.size === 4) return;
  const later: Card[][] = [[], [], [], []];
  const start = Math.max(0, state.history.length - 12);
  for (let i = state.history.length - 1; i >= start; i--) {
    const event = state.history[i];
    if (event.actionType !== 'play' || visible.has(event.seat)) continue;
    const { seat, cards } = event;
    const rank = cards[0]?.rank;
    if (rank !== undefined && cards.length <= 3 && state.hands[seat].length &&
      cards.every(c => c.rank === rank && !isGuandanWildcard(c, state.currentLevel))) {
      const restored = later[seat].filter(c => c.rank === rank).length;
      const count = (hand: readonly Card[]) => hand.reduce((n, c) => n + Number(c.rank === rank), restored);
      const high = Number(rank >= 14 || rank === state.currentLevel);
      const short = Number(state.hands[seat].length + later[seat].length <= 8);
      return { seat, rank, shown: cards.length, high, short, count };
    }
    later[seat].push(...cards);
  }
}

const logWeights = [
  [0.0, -1.05986, -1.929708, -2.893826],
  [0.0, -0.210989, -0.439976, -0.365285],
  [0.0, -0.250358, -0.641847, -0.947128],
  [0.0, 0.335059, 0.468293, 0.201346],
  [0.0, -1.191003, -2.643665, -2.472069],
  [0.0, -0.878023, -1.38863, -0.485802],
  [0.0, -0.812141, -0.973862, -1.216169],
  [0.0, -0.337813, -0.411984, 0.199665],
  [0.0, -2.219518, -2.712381, -2.03862],
  [0.0, -1.385006, -1.244226, -0.430717],
  [0.0, -1.744482, -2.08202, -2.120577],
  [0.0, 0.197256, -0.374136, 0.0],
];

export function retainedRankLikelihood(state: GuandanState, visible: Set<number>) {
  const signal = lastShownRank(state, visible);
  if (!signal) return;
  const weights = logWeights[(signal.shown - 1) * 4 + signal.high * 2 + signal.short];
  // Paired-draw power selected on separate complete matches.
  const odds = weights.map(w => Math.exp(3 * w));
  return (world: GuandanState) => odds[Math.min(3, signal.count(world.hands[signal.seat]))];
}

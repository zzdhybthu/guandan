import type { AnyGameState } from '../../../src/engine';
import type { GameMove } from '../../../src/engine/core/registry';
import { humanFeatures, humanLogit } from '../../../src/engine/games/guandan/ai/humanPolicy';
import { determineBashifenTrickWinner, getCardPoints } from '../../../src/engine/games/bashifen/rules';
import type { BashifenPlayAnalysis } from '../../../src/engine/games/bashifen/types';

export type Policy = 'cautious' | 'aggressive' | 'erratic' | 'table';

// Independent stochastic opponents. All use their hand and the public table.
// The random policy sometimes makes a uniformly sampled legal play.
export function behavior(st: AnyGameState, moves: GameMove[], policy: Policy, rng: () => number): GameMove {
  if (moves.length === 1) return moves[0];
  if (policy === 'erratic' && rng() < 0.30) return moves[Math.floor(rng() * moves.length)];
  const seat = st.currentTurnSeat;
  const learned = policy === 'table' && st.gameId === 'guandan' ? humanFeatures(st, seat) : undefined;
  const actor = st.players[seat];
  let pick = moves[0], high = -Infinity;
  for (const m of moves) {
    const cards = m.cards ?? [];
    let value: number;
    if (learned) value = humanLogit(learned(m));
    else if (st.gameId === 'bashifen') {
      const points = cards.reduce((n, c) => n + getCardPoints(c), 0);
      if (m.type === 'bury') value = -points - cards.filter((c) => c.rank >= 14 || c.suit === st.trumpSuit).length * 8;
      else {
        const analysis = m.meta!.analysis as BashifenPlayAnalysis;
        const trick = [...st.currentTrick, { cards, analysis, seat, isRuff: Boolean(m.meta?.isRuff) }];
        const win = trick[determineBashifenTrickWinner(trick)].seat % 2 === seat % 2;
        value = st.currentTrick.length ? (win ? 10 + points : -points) - analysis.topValue * 0.4
          : cards.length * 3 + analysis.topValue - points;
        if (policy === 'aggressive') value += (win ? 3 : 0) + analysis.topValue * 0.5;
        if (policy === 'table') {
          const priorPoints = st.currentTrick.flatMap((p) => p.cards).reduce((s, c) => s + getCardPoints(c), 0);
          const likelySecure = win && (st.currentTrick.length === 3 || analysis.topValue >= 12);
          value = st.currentTrick.length ? Number(win) * (3 + priorPoints * 0.6) +
            (likelySecure ? points : -points) - analysis.topValue * 0.4 : cards.length * 4 + analysis.topValue * 0.6 - points;
        }
      }
    } else {
      const ally = st.tableComboSeat !== null && st.players[st.tableComboSeat].team === st.players[seat].team;
      const combo = m.meta?.combo as { bombPower: number; mainValue: number } | undefined;
      value = m.type === 'pass' ? (ally ? 40 : 0) : 12 + 4 * cards.length - (combo?.mainValue ?? 0) * 0.7;
      if (cards.length === st.hands[seat].length) value += 500;
      if (combo?.bombPower) value -= policy === 'aggressive' ? 9 : 38;
      if (policy === 'table') {
        const enemySize = Math.min(...st.players.filter((p) => p.team !== actor.team && st.hands[p.seat].length).map((p) => st.hands[p.seat].length));
        const lowAlly = st.players.some((p) => p.seat !== seat && p.team === actor.team && st.hands[p.seat].length <= 2);
        if (m.type === 'pass') value += lowAlly && ally ? 18 : enemySize < 3 && !ally ? -18 : 0;
        else if (combo?.bombPower && enemySize <= 4 && !ally) value += 33;
        else if (!st.tableCombo && cards.length === enemySize) value -= 12;
      }
    }
    value += learned ? -Math.log(-Math.log(Math.max(1e-10, rng()))) : rng() * (policy === 'erratic' ? 32 : policy === 'table' ? 15 : 9);
    if (value > high) { high = value; pick = m; }
  }
  return pick;
}

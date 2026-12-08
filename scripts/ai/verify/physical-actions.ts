import type { AnyGameState } from '../../../src/engine';
import type { GameMove } from '../../../src/engine/core/registry';
import { analyzeGuandanCombo, canGuandanBeat } from '../../../src/engine/games/guandan/rules';
import { analyzeDdzCombo, canDdzBeat } from '../../../src/engine/games/doudizhu/rules';
import { analyzeBashifenPlay, isLegalBashifenFollow } from '../../../src/engine/games/bashifen/rules';

/** Legal physical subsets, enumerated independently of the production move generator. */
export function physicalActions(state: AnyGameState): GameMove[] {
  const seat = state.currentTurnSeat, hand = state.hands[seat];
  const out: GameMove[] = [];
  if (state.gameId !== 'bashifen' && state.tableCombo) out.push({ type: 'pass', seat, label: '不出' });
  for (let mask = 1; mask < 2 ** hand.length; mask++) {
    const cards = hand.filter((_, i) => mask & (1 << i));
    const play = { type: 'play' as const, seat, cards, label: 'play' };
    if (state.gameId === 'guandan') {
      for (const combo of analyzeGuandanCombo(cards, state.currentLevel)) {
        if (canGuandanBeat(combo, state.tableCombo)) out.push({ ...play, meta: { combo } });
      }
    } else if (state.gameId === 'doudizhu') {
      const combo = analyzeDdzCombo(cards);
      if (combo && canDdzBeat(combo, state.tableCombo)) out.push({ ...play, meta: { combo } });
    } else if (state.currentTrick.length ? isLegalBashifenFollow(cards, hand, state.currentTrick[0].analysis,
      state.currentLevel, state.trumpSuit).legal : analyzeBashifenPlay(cards, state.currentLevel, state.trumpSuit).valid) out.push(play);
  }
  return out;
}

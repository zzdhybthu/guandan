// Compare the site's first choice in each view with a physical-card minimax.
import { getGamePlugin, type AnyGameState } from '../../../src/engine';
import { getMoveKey, solveBestMove } from '../../../src/engine/ai/solver';
import { createFastRng } from '../../../src/engine/core/random';
import type { GameId } from '../../../src/engine/core/types';
import { makeBashifenDeal, makeDdzDeal, makeGuandanDeal } from '../lib/deals';
import { withSearchWork } from '../lib/search-work';
import { physicalActions } from './physical-actions';

const [gameName, first = '0', count = '24'] = process.argv.slice(2);
const deals = { guandan: makeGuandanDeal, doudizhu: makeDdzDeal, bashifen: makeBashifenDeal };
if (!Object.hasOwn(deals, gameName)) throw Error('Choose guandan, doudizhu or bashifen');
const game = gameName as GameId, plugin = getGamePlugin(game);
const profile = { vision: 'none' as const, depthN: 8 };

function solvePosition(state: AnyGameState) {
  const team = plugin.getTeams(state)[state.currentTurnSeat];
  function score(s: AnyGameState): number {
    if (plugin.isTerminal(s)) return plugin.evaluateState(s, team);
    const scores = physicalActions(s).map(move => score(plugin.applyMove(s, move)));
    if (!scores.length) throw Error('No physical move');
    return plugin.getTeams(s)[s.currentTurnSeat] === team ? Math.max(...scores) : Math.min(...scores);
  }
  return new Map(physicalActions(state).map(move => [getMoveKey(move), score(plugin.applyMove(state, move))]));
}

function position(index: number) {
  for (let attempt = 0; attempt < 2000; attempt++) {
    const seed = 41397211 + index * 2003 + attempt, rng = createFastRng(seed);
    let state: AnyGameState = deals[game](seed, (index + attempt) % 4, 0, profile, profile);
    while (!plugin.isTerminal(state)) {
      const actor = state.currentTurnSeat, moves = plugin.generateLegalMoves(state, actor);
      if (moves.length > 1 && state.phase === 'playing' && state.hands.flat().length <= 9 &&
        state.hands.every(h => h.length <= 5)) {
        const values = solvePosition(state);
        if (new Set(values.values()).size > 1) return { seed, state, values };
      }
      state = plugin.applyMove(state, moves[Math.floor(rng() * moves.length)]);
    }
  }
  throw Error('Could not find a distinguishing endgame for ' + index);
}

for (let i = Number(first); i < Number(first) + Number(count); i++) {
  const { seed, state, values } = position(i), best = Math.max(...values.values());
  const views = ['none', 'teammate', 'all'] as const;
  const hits = views.map(vision => Array.from({ length: 120 }, (_, j) => {
    const choice = withSearchWork(seed, () => solveBestMove(plugin, state, state.currentTurnSeat, {
      vision, depthN: j + 1, baseSeed: seed, timeBudgetMs: 125,
    }));
    const actual = values.get(getMoveKey(choice.move));
    if (actual === undefined) throw Error('Unverified first move on ' + seed);
    return Number(actual === best);
  }).join(''));
  console.log(JSON.stringify({ game, seed, turn: state.turnCounter, hits }));
}

// A single seat plays both sides of each deal. The other seats use only their hand and public play.
import { getGamePlugin, type AnyGameState } from '../../src/engine';
import { createFastRng } from '../../src/engine/core/random';
import type { GameId, VisionMode } from '../../src/engine/core/types';
import { recordDecision } from '../../src/engine/ai/replay';
import { solveBestMove } from '../../src/engine/ai/solver';
import { makeBashifenDeal, makeDdzDeal, makeGuandanDeal } from './lib/deals';
import { withSearchWork } from './lib/search-work';
import { behavior, type Policy } from './lib/table-policy';
import { openLalala } from './opponents/lalala';
import { openShanghai } from './opponents/shanghai';
import { openTractorNetwork } from './opponents/tractor-network';
import { checkDecision } from './verify/replay';

const [name, first, count, depthList] = process.argv.slice(2);
const deals = { guandan: makeGuandanDeal, doudizhu: makeDdzDeal, bashifen: makeBashifenDeal };
if (!Object.hasOwn(deals, name)) throw Error('Unknown game ' + name);
const game = name as GameId;
const plugin = getGamePlugin(game);
const depths = depthList.split(',').map(Number);
const views: VisionMode[] = ['none', 'teammate', 'all'];
const rivals = ['peer', 'table', 'aggressive', 'peer'] as const;
const styles: Policy[] = ['table', 'cautious', 'aggressive', 'erratic'];
const lalala = game === 'guandan' && process.env.BENCH_LALALA ? openLalala() : undefined;
const shanghai = game === 'doudizhu' && process.env.BENCH_SHANGHAI_CLASSES ? openShanghai() : undefined;
const tractor = game === 'bashifen' && process.env.BENCH_TRACTOR_NET
  ? await openTractorNetwork(process.env.BENCH_TRACTOR_NET) : undefined;
const peerName = lalala ? 'lalala' : shanghai ? 'Shanghai' : tractor ? '80fen' : 'cautious';

async function opponent(state: AnyGameState, seed: number) {
  if (shanghai && state.gameId === 'doudizhu') return (await shanghai(state, 'none', seed)).move;
  const legal = plugin.generateLegalMoves(state, state.currentTurnSeat);
  if (lalala && state.gameId === 'guandan') {
    return legal.length === 1 ? legal[0] : (await lalala(state, legal, seed)).move;
  }
  if (tractor && state.gameId === 'bashifen') {
    const advice = tractor(state);
    if (advice.move) return advice.move;
    const ranked = legal.map(move => ({ move, p: advice.probability?.(move) ?? -1 })).sort((a, b) => b.p - a.p);
    if (ranked[0].p >= 0) return ranked[0].move;
    return behavior(state, legal, 'table', createFastRng(seed));
  }
  return behavior(state, legal, 'cautious', createFastRng(seed));
}

async function play(index: number, depthN: number, vision: VisionMode, team: 0 | 1) {
  const seed = 731865311 + index * 211;
  let state: AnyGameState = deals[game](seed, index % 4, team, { depthN, vision }, { depthN: 32, vision: 'none' });
  const allies = state.players.filter(p => p.team === team);
  const opponents = state.players.filter(p => p.team !== team);
  const focal = allies[index % allies.length].seat;
  const rival = opponents[index % opponents.length].seat;
  const otherStyle = styles[Math.floor(index / 4) % styles.length];
  const rivalStyle = rivals[index % rivals.length];
  for (const p of state.players) {
    if (p.seat === focal) continue;
    p.aiConfig = { ...p.aiConfig!, depthN: 32, vision: 'none' };
    p.isHuman = !(p.seat === rival && rivalStyle === 'peer' && (lalala || shanghai || tractor));
  }

  let maxMs = 0;
  while (!plugin.isTerminal(state)) {
    if (state.turnCounter >= 450) throw Error('Unfinished deal ' + seed);
    const actor = state.currentTurnSeat;
    const key = (Math.imul(seed, 733) + state.turnCounter * 211 + actor) | 0;
    let move;
    if (actor === focal) {
      const start = performance.now();
      move = withSearchWork(seed, () => solveBestMove(plugin, state, actor, {
        depthN, vision, baseSeed: key, timeBudgetMs: Math.min(125, (48 + 8 * depthN) * 0.16),
      })).move;
      maxMs = Math.max(maxMs, performance.now() - start);
    } else if (actor === rival && rivalStyle === 'peer') {
      move = await opponent(state, key);
    } else {
      const style = actor === rival && rivalStyle !== 'peer' ? rivalStyle : otherStyle;
      move = behavior(state, plugin.generateLegalMoves(state, actor), style, createFastRng(key));
    }
    const next = plugin.applyMove(state, checkDecision(state, recordDecision(state, move)));
    if (next.turnCounter !== state.turnCounter + 1) throw Error('Illegal move on ' + seed);
    state = next;
  }
  const result = state.roundResult!;
  const winningTeam = 'landlordWon' in result ? Number(result.landlordWon) : result.winningTeam;
  const won = winningTeam === team;
  const gain = 'landlordWon' in result ? 1 : result.levelGain;
  return { won: Number(won), margin: won ? gain : -gain, maxMs: Math.ceil(maxMs) };
}

try {
  for (let i = Number(first); i < Number(first) + Number(count); i++) {
    const cells = [];
    for (const vision of views) {
      for (const depthN of depths) {
        const a = await play(i, depthN, vision, 0);
        const b = await play(i, depthN, vision, 1);
        cells.push({ vision, depthN, wins: [a.won, b.won], margin: a.margin + b.margin, maxMs: Math.max(a.maxMs, b.maxMs) });
      }
    }
    const rival = rivals[i % rivals.length];
    console.log(JSON.stringify({
      game, seed: 731865311 + i * 211, opponent: rival === 'peer' ? peerName : rival,
      otherSeats: styles[Math.floor(i / 4) % styles.length], cells,
    }));
  }
} finally {
  lalala?.close();
  shanghai?.close();
}

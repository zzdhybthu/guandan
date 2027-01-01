import type { AnyGameState } from '..';
import { getGamePlugin } from '..';
import { createRuntimeRng } from '../core/random';
import type { GameMove } from '../core/registry';
import type { AISearchStats, GameId } from '../core/types';
import type { GameBot } from './botTypes';
import { getAITierMeta } from './tierMeta';
import { getGuandanBot } from '../games/guandan/ai/roster';
import { getDouDizhuBot } from '../games/doudizhu/ai/roster';
import { getBashifenBot } from '../games/bashifen/ai/roster';

export {
  getAITierMeta,
  getDefaultHintTier,
  getDefaultSeatTiers,
  getGameAITiers,
  normalizeGameConfigForMode,
  recommendBashifenDeclarationFair,
} from './tierMeta';

export interface TierSolveResult {
  move: GameMove;
  stats: AISearchStats;
  legalMoveCount: number;
}

export function getGameBot(gameId: GameId, tierId: string): GameBot<AnyGameState> {
  switch (gameId) {
    case 'guandan':
      return getGuandanBot(tierId) as GameBot<AnyGameState>;
    case 'doudizhu':
      return getDouDizhuBot(tierId) as GameBot<AnyGameState>;
    case 'bashifen':
      return getBashifenBot(tierId) as GameBot<AnyGameState>;
  }
}

export async function preloadGameTier(gameId: GameId, tierId: string): Promise<void> {
  const bot = getGameBot(gameId, tierId);
  if (bot.preload) {
    await bot.preload();
  }
}

export async function solveWithGameTier(
  gameId: GameId,
  tierId: string,
  state: AnyGameState,
  seat: number,
  rng?: () => number,
): Promise<TierSolveResult> {
  const plugin = getGamePlugin(gameId);
  const meta = getAITierMeta(gameId, tierId);
  const bot = getGameBot(gameId, meta.id);

  if (bot.preload) {
    await bot.preload();
  }

  const legalMoves = plugin.generateLegalMoves(state, seat);
  if (legalMoves.length === 0) {
    throw new Error(`No legal moves for seat ${seat} in ${gameId}`);
  }

  const activeRng = rng ?? createRuntimeRng();
  const t0 = performance.now();
  const choice = bot.chooseMove(state, seat, legalMoves, activeRng);
  const elapsedMs = Math.max(0, Math.round(performance.now() - t0));

  return {
    move: choice.move,
    legalMoveCount: legalMoves.length,
    stats: {
      seat,
      aiTierId: meta.id,
      aiTierName: meta.name,
      aiTierRank: meta.rank,
      aiWinRate: meta.winRate,
      score: typeof choice.score === 'number' && Number.isFinite(choice.score) ? Number(choice.score.toFixed(2)) : 0,
      winProb: choice.winProb,
      elapsedMs,
      chosenLabel: choice.move.label,
      topCandidates: (choice.topCandidates ?? [{ label: choice.move.label, score: 0 }]).slice(0, 4),
    },
  };
}

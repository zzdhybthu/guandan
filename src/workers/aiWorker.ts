import type { AnyGameState } from '../engine';
import { preloadGameTier, solveWithGameTier, type TierSolveResult } from '../engine/ai/roster';
import { createRuntimeRng } from '../engine/core/random';
import type { GameId } from '../engine/core/types';

export type AIWorkerRequest =
  | {
      type: 'solve';
      requestId: number;
      gameId: GameId;
      aiTierId: string;
      state: AnyGameState;
      seat: number;
    }
  | {
      type: 'preload';
      requestId: number;
      gameId: GameId;
      aiTierId: string;
    };

export type AIWorkerResponse =
  | { requestId: number; result: TierSolveResult }
  | { requestId: number; preloaded: true }
  | { requestId: number; error: string };

self.onmessage = async (event: MessageEvent<AIWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'preload') {
      await preloadGameTier(req.gameId, req.aiTierId);
      const resp: AIWorkerResponse = { requestId: req.requestId, preloaded: true };
      self.postMessage(resp);
      return;
    }

    const result = await solveWithGameTier(
      req.gameId,
      req.aiTierId,
      req.state,
      req.seat,
      createRuntimeRng(),
    );
    const resp: AIWorkerResponse = { requestId: req.requestId, result };
    self.postMessage(resp);
  } catch (error) {
    const resp: AIWorkerResponse = {
      requestId: req.requestId,
      error: error instanceof Error ? error.message : String(error),
    };
    self.postMessage(resp);
  }
};

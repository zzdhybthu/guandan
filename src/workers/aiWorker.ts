import { getGamePlugin, type AnyGameState } from '../engine';
import { evaluateRootShard, type ShardWorkResult, type ShardWorkSpec } from '../engine/ai/solver';
import type { GameId } from '../engine/core/types';
import { setTractorWeights } from '../engine/games/bashifen/ai/networkWeights.browser';

export interface AIWorkerRequest {
  requestId: number;
  gameId: GameId;
  state: AnyGameState;
  seat: number;
  deadline: number;
  spec: ShardWorkSpec;
  tractorModel?: Parameters<typeof setTractorWeights>[0];
}

export type AIWorkerResponse =
  | { requestId: number; shardResult: ShardWorkResult }
  | { requestId: number; error: string };

self.onmessage = (event: MessageEvent<AIWorkerRequest>) => {
  const { requestId, gameId, state, seat, deadline, spec, tractorModel } = event.data;
  let response: AIWorkerResponse;
  try {
    if (tractorModel) setTractorWeights(tractorModel);
    const shardResult = evaluateRootShard(getGamePlugin(gameId), state, seat, {
      ...spec, timeBudgetMs: Math.max(1, deadline - Date.now()),
    });
    response = { requestId, shardResult };
  } catch (error) {
    response = { requestId, error: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(response);
};

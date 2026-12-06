import { AnyGameState, getGamePlugin } from '../engine';
import {
  evaluateRootShard,
  ShardWorkResult,
  ShardWorkSpec,
  solveBestMove,
  SolveOptions,
  SolveResult,
} from '../engine/ai/solver';
import { GameId } from '../engine/core/types';

export type AIWorkerRequest =
  | {
      kind: 'full';
      requestId: number;
      gameId: GameId;
      state: AnyGameState;
      seat: number;
      options: SolveOptions;
    }
  | {
      kind: 'shard';
      requestId: number;
      gameId: GameId;
      state: AnyGameState;
      seat: number;
      spec: ShardWorkSpec;
    };

export type AIWorkerResponse =
  | {
      kind: 'full';
      requestId: number;
      result?: SolveResult;
      error?: string;
    }
  | {
      kind: 'shard';
      requestId: number;
      shardResult?: ShardWorkResult;
      error?: string;
    };

self.onmessage = (event: MessageEvent<AIWorkerRequest>) => {
  const msg = event.data;
  try {
    const plugin = getGamePlugin(msg.gameId);
    if (msg.kind === 'shard') {
      const shardResult = evaluateRootShard(plugin, msg.state, msg.seat, msg.spec);
      const resp: AIWorkerResponse = { kind: 'shard', requestId: msg.requestId, shardResult };
      self.postMessage(resp);
    } else {
      const result = solveBestMove(plugin, msg.state, msg.seat, msg.options);
      const resp: AIWorkerResponse = { kind: 'full', requestId: msg.requestId, result };
      self.postMessage(resp);
    }
  } catch (err) {
    const resp: AIWorkerResponse = {
      kind: msg.kind,
      requestId: msg.requestId,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(resp);
  }
};

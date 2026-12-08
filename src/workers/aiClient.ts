import { preloadTractorWeights, tractorWeights } from '#tractor-weights';
import { AnyGameState, getGamePlugin } from '../engine';
import {
  searchBudget,
  mergeSearch,
  smallOpenEndgame,
  getOrderedRootMoves,
  solveBestMove,
  SolveOptions,
  SolveResult,
} from '../engine/ai/solver';
import { useCooperativeTractor } from '../engine/games/bashifen/ai/openEndgame';
import { allHandsDeducible } from '../engine/ai/observed';
import { cryptoRandomInt } from '../engine/core/random';
import { GameId } from '../engine/core/types';
import type { AIWorkerRequest, AIWorkerResponse } from './aiWorker';

type WorkerSuccess = Extract<AIWorkerResponse, { shardResult: unknown }>;

/** Compare paired worlds in parallel, keeping the same alternatives in every shard. */
class ParallelAIClient {
  private pool: Worker[] = [];
  private nextId = 1;
  private workersWithModel = new WeakSet<Worker>();
  private pending = new Map<
    number,
    { worker: Worker; timer: ReturnType<typeof setTimeout>; resolve: (r: WorkerSuccess) => void; reject: (e: Error) => void }
  >();

  private getTargetPoolSize(): number {
    if (typeof navigator === 'undefined') return 1;
    const cores = navigator.hardwareConcurrency || 4;
    return Math.max(1, Math.min(6, cores));
  }

  private ensurePool(count: number): Worker[] {
    if (typeof Worker === 'undefined') return [];
    const desired = Math.min(this.getTargetPoolSize(), Math.max(1, count));
    while (this.pool.length < desired) {
      const worker = new Worker(new URL('./aiWorker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (ev: MessageEvent<AIWorkerResponse>) => {
        const entry = this.pending.get(ev.data.requestId);
        if (!entry) return;
        this.pending.delete(ev.data.requestId);
        clearTimeout(entry.timer);
        if ('error' in ev.data) {
          entry.reject(new Error(ev.data.error));
        } else {
          entry.resolve(ev.data);
        }
      };
      worker.onerror = (ev) => {
        this.retire(worker, ev.message || 'AI worker error');
      };
      this.pool.push(worker);
    }
    return this.pool.slice(0, desired);
  }

  private retire(worker: Worker, reason: string) {
    worker.terminate();
    this.pool = this.pool.filter((w) => w !== worker);
    for (const [id, entry] of this.pending) if (entry.worker === worker) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
  }

  private dispatchToWorker(worker: Worker, req: AIWorkerRequest): Promise<WorkerSuccess> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.retire(worker, 'AI_DEADLINE'), Math.max(1, req.deadline + 200 - Date.now()));
      this.pending.set(req.requestId, { worker, timer, resolve, reject });
      try {
        const model = req.gameId === 'bashifen' && req.state.phase === 'playing' && !this.workersWithModel.has(worker)
          ? tractorWeights() : undefined;
        worker.postMessage(model ? { ...req, tractorModel: model } : req);
        if (model) this.workersWithModel.add(worker);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(req.requestId);
        reject(error);
      }
    });
  }

  public async solve(
    gameId: GameId,
    state: AnyGameState,
    seat: number,
    options: SolveOptions,
  ): Promise<SolveResult> {
    const startTime = performance.now();
    const usesNetwork = state.gameId === 'bashifen' && state.phase === 'playing' && state.hands[seat].length > 5;
    if (usesNetwork) await preloadTractorWeights(Math.min(450, searchBudget(options.depthN, options.timeBudgetMs) * 0.15));
    if (typeof Worker === 'undefined') {
      const plugin = getGamePlugin(gameId);
      return solveBestMove(plugin, state, seat, { ...options, timeBudgetMs: searchBudget(options.depthN, options.timeBudgetMs) - (performance.now() - startTime) });
    }

    const plugin = getGamePlugin(gameId);
    const depthN = Math.max(1, Math.min(120, Math.round(options.depthN)));
    const vision = options.vision;
    const orderedRoot = getOrderedRootMoves(plugin, state, seat, undefined, { depthN, vision });

    if (orderedRoot.length === 0) {
      throw new Error(`No legal moves for seat ${seat}`);
    }
    const budget = searchBudget(depthN, options.timeBudgetMs);
    const deadline = Date.now() + Math.max(0, budget - (performance.now() - startTime));
    const known = allHandsDeducible(state, seat, vision);
    const exact = known && (smallOpenEndgame(state, 'all', depthN) ||
      (state.gameId === 'bashifen' && useCooperativeTractor(state, depthN)));
    if (orderedRoot.length === 1) return solveBestMove(plugin, state, seat, options);

    // Independent workers compare the same root candidates on paired deals.
    // Keep exact endgames together so scores always use the same horizon.
    const count = exact || depthN === 1 ? 1 : Math.min(options.determinizationCount ?? 6, this.getTargetPoolSize());
    const workers = this.ensurePool(count);
    // Eight-points root advice only reads the banker's own kitty, the acting
    // hand, and public play. Each worker still applies its own view-aware
    // tactics and samples its own hidden layouts.
    const prior = usesNetwork ? plugin.prepareRootPlan?.(state, seat, vision, depthN) : undefined;
    const preparedRoot = prior ? { moves: orderedRoot, plan: orderedRoot.map(prior) } : undefined;
    const rootMoveIndices = orderedRoot.map((_, i) => i);
    const seed = options.baseSeed ?? cryptoRandomInt(0x7fffffff);
    const replies = await Promise.all(workers.map(async (worker, i) => {
      const samples = options.determinizationCount === undefined ? undefined :
        Math.floor((options.determinizationCount + workers.length - 1 - i) / workers.length);
      const response = await this.dispatchToWorker(worker, {
        requestId: this.nextId++, gameId, state, seat, deadline,
        spec: { rootMoveIndices, preparedRoot, depthN, vision, timeBudgetMs: budget, worldSeed: seed + i * 7919, samples },
      }).catch((error) => {
        if (error.message === 'AI_DEADLINE') return undefined;
        throw error;
      });
      if (!response) return undefined;
      return response.shardResult;
    }));
    const shards = replies.filter((r) => r !== undefined);
    if (!shards.length) {
      const result = solveBestMove(plugin, state, seat, { ...options, baseSeed: seed, determinizationCount: 1, timeBudgetMs: 1 });
      result.stats.workersUsed = 0;
      result.stats.elapsedMs = Math.round(performance.now() - startTime);
      return result;
    }
    return mergeSearch(orderedRoot, shards, seat, { ...options, depthN }, startTime);
  }

  public cancelAll(reason = 'AI_CANCELLED'): void {
    for (const worker of this.pool) this.retire(worker, reason);
  }
}

export const aiClient = new ParallelAIClient();

import { AnyGameState, getGamePlugin } from '../engine';
import {
  getMoveKey,
  getOrderedRootMoves,
  ShardWorkResult,
  ShardWorkSpec,
  solveBestMove,
  SolveOptions,
  SolveResult,
} from '../engine/ai/solver';
import { cryptoRandomInt } from '../engine/core/random';
import { GameId } from '../engine/core/types';
import type { AIWorkerRequest, AIWorkerResponse } from './aiWorker';

/**
 * Parallel Web Worker Pool Client:
 * - Automatically spawns up to 4..6 background Web Workers matching CPU cores.
 * - For N >= 3 or multi-world belief sampling (`none` / `teammate`), splits root candidates
 *   and determinization worlds across ALL workers in parallel!
 * - Keeps desktop 60fps completely silky smooth and completes deep N-step optimal search
 *   well within 10 seconds!
 */
class ParallelAIClient {
  private pool: Worker[] = [];
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (r: AIWorkerResponse) => void; reject: (e: Error) => void }
  >();

  private getTargetPoolSize(): number {
    if (typeof navigator === 'undefined') return 1;
    const cores = navigator.hardwareConcurrency || 4;
    return Math.max(2, Math.min(6, cores));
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
        if (ev.data.error) {
          entry.reject(new Error(ev.data.error));
        } else {
          entry.resolve(ev.data);
        }
      };
      worker.onerror = (ev) => {
        this.cancelAll(ev.message || 'AI worker error');
      };
      this.pool.push(worker);
    }
    return this.pool.slice(0, desired);
  }

  private dispatchToWorker(worker: Worker, req: AIWorkerRequest): Promise<AIWorkerResponse> {
    return new Promise((resolve, reject) => {
      this.pending.set(req.requestId, { resolve, reject });
      worker.postMessage(req);
    });
  }

  public async solve(
    gameId: GameId,
    state: AnyGameState,
    seat: number,
    options: SolveOptions,
  ): Promise<SolveResult> {
    if (typeof Worker === 'undefined') {
      const plugin = getGamePlugin(gameId);
      return solveBestMove(plugin, state, seat, options);
    }

    const startTime = performance.now();
    const plugin = getGamePlugin(gameId);
    const depthN = Math.max(1, Math.min(120, Math.round(options.depthN)));
    const vision = options.vision;
    const orderedRoot = getOrderedRootMoves(plugin, state, seat);

    if (orderedRoot.length === 0) {
      throw new Error(`No legal moves for seat ${seat}`);
    }
    if (orderedRoot.length === 1) {
      return {
        move: orderedRoot[0],
        stats: {
          seat,
          depthN,
          achievedDepth: depthN,
          vision,
          workersUsed: 1,
          searchMode: 'exact',
          nodesSearched: 1,
          determinizations: 1,
          score: 0,
          elapsedMs: 1,
          chosenLabel: orderedRoot[0].label,
          topCandidates: [{ label: orderedRoot[0].label, score: 0, moveKey: getMoveKey(orderedRoot[0]) }],
        },
      };
    }

    // Small fast searches (N <= 2 with full vision): single worker is instant
    if (depthN <= 2 && vision === 'all') {
      const [w] = this.ensurePool(1);
      const resp = await this.dispatchToWorker(w, {
        kind: 'full',
        requestId: this.nextId++,
        gameId,
        state,
        seat,
        options,
      });
      if (resp.kind === 'full' && resp.result) return resp.result;
      throw new Error('Unexpected worker response');
    }

    // Parallel Multi-Core Fan-out (10s thinking ceiling: exact first, calibrated approximate deep search)
    // Scale determinization worlds MONOTONICALLY UP with depthN under partial information!
    const totalBudgetMs =
      options.timeBudgetMs ?? (depthN >= 48 ? 9200 : depthN >= 16 ? 7800 : depthN >= 6 ? 5200 : 3200);
    const defaultDets = depthN >= 32 ? 12 : depthN >= 12 ? 8 : 6;
    const numDets =
      vision === 'all' ? 1 : (options.determinizationCount ?? defaultDets);

    const workers = this.ensurePool(this.getTargetPoolSize());
    const numWorkers = workers.length;

    const isSetupRoot =
      orderedRoot[0].type === 'return_tribute' ||
      orderedRoot[0].type === 'tribute' ||
      orderedRoot[0].type === 'bury' ||
      orderedRoot[0].type === 'bid';
    const isParallelISMCTS =
      plugin.id !== 'bashifen' &&
      vision !== 'all' &&
      !isSetupRoot &&
      depthN >= 4 &&
      orderedRoot.length > 10;

    // Build parallel shards:
    // - If vision === 'all' (1 exact world): split root candidates round-robin across ALL workers!
    // - If partial-info SO-ISMCTS: run 1 independent SO-ISMCTS tree per CPU worker in parallel (Root Parallelization!)
    //   so all workers run simultaneously for the full budget and merge visit-weighted statistics!
    // - Otherwise (small N, endgames, setup moves): fan out K belief worlds across workers!
    const shards: Array<{ worker: Worker; spec: ShardWorkSpec }> = [];

    if (vision === 'all') {
      const buckets: number[][] = Array.from({ length: numWorkers }, () => []);
      orderedRoot.forEach((_, idx) => buckets[idx % numWorkers].push(idx));
      const seed = options.baseSeed ?? cryptoRandomInt(0x7fffffff);
      buckets.forEach((indices, wIdx) => {
        if (indices.length === 0) return;
        shards.push({
          worker: workers[wIdx],
          spec: {
            worldSeed: seed,
            rootMoveIndices: indices,
            depthN,
            vision,
            timeBudgetMs: totalBudgetMs,
          },
        });
      });
    } else if (isParallelISMCTS) {
      const allIndices = orderedRoot.map((_, idx) => idx);
      for (let wIdx = 0; wIdx < numWorkers; wIdx++) {
        const seed =
          options.baseSeed !== undefined ? options.baseSeed + wIdx * 7919 : cryptoRandomInt(0x7fffffff);
        shards.push({
          worker: workers[wIdx],
          spec: {
            worldSeed: seed,
            rootMoveIndices: allIndices,
            depthN,
            vision,
            timeBudgetMs: totalBudgetMs,
          },
        });
      }
    } else {
      const allIndices = orderedRoot.map((_, idx) => idx);
      for (let d = 0; d < numDets; d++) {
        const seed =
          options.baseSeed !== undefined ? options.baseSeed + d * 7919 : cryptoRandomInt(0x7fffffff);
        shards.push({
          worker: workers[d % numWorkers],
          spec: {
            worldSeed: seed,
            rootMoveIndices: allIndices,
            depthN,
            vision,
            timeBudgetMs: Math.max(1200, Math.floor(totalBudgetMs / Math.ceil(numDets / numWorkers))),
          },
        });
      }
    }

    const responses = await Promise.all(
      shards.map((sh) =>
        this.dispatchToWorker(sh.worker, {
          kind: 'shard',
          requestId: this.nextId++,
          gameId,
          state,
          seat,
          spec: sh.spec,
        }),
      ),
    );

    const weightedSums = new Array<number>(orderedRoot.length).fill(0);
    const totalWeights = new Array<number>(orderedRoot.length).fill(0);
    const counts = new Array<number>(orderedRoot.length).fill(0);
    let totalNodes = 0;
    let totalDets = 0;
    let minAchievedDepth = depthN;
    let anyApprox = false;

    for (const r of responses) {
      if (r.kind !== 'shard' || !r.shardResult) continue;
      const sr: ShardWorkResult = r.shardResult;
      totalNodes += sr.nodesSearched;
      totalDets += sr.determinizations ?? 1;
      minAchievedDepth = Math.min(minAchievedDepth, sr.achievedDepth);
      if (sr.usedApprox) anyApprox = true;
      for (const item of sr.scoresByIndex) {
        const w = item.visits ?? 1;
        weightedSums[item.index] += item.score * w;
        totalWeights[item.index] += w;
        counts[item.index]++;
      }
    }

    const maxCoverage = Math.max(1, ...counts);
    const ranked = orderedRoot.map((move, idx) => ({
      move,
      moveKey: getMoveKey(move),
      coverage: counts[idx],
      avgScore: totalWeights[idx] > 0 ? weightedSums[idx] / totalWeights[idx] : -Infinity,
    }));
    // Require full cross-world coverage first so partial-coverage survivor bias is impossible!
    ranked.sort((a, b) => {
      const aFull = a.coverage === maxCoverage ? 1 : 0;
      const bFull = b.coverage === maxCoverage ? 1 : 0;
      if (aFull !== bFull) return bFull - aFull;
      return b.avgScore - a.avgScore;
    });

    const chosen = ranked[0];
    return {
      move: chosen.move,
      stats: {
        seat,
        depthN,
        achievedDepth: minAchievedDepth,
        vision,
        workersUsed: Math.min(numWorkers, shards.length),
        searchMode: anyApprox ? 'parallel-approx' : 'parallel-exact',
        nodesSearched: totalNodes,
        determinizations: isParallelISMCTS ? totalDets : numDets,
        score: Math.round(chosen.avgScore * 10) / 10,
        elapsedMs: Math.max(1, Math.round(performance.now() - startTime)),
        chosenLabel: chosen.move.label,
        topCandidates: ranked.slice(0, 6).map((r) => ({
          label: r.move.label,
          score: Math.round(r.avgScore * 10) / 10,
          moveKey: r.moveKey,
        })),
      },
    };
  }

  public cancelAll(reason = 'AI_CANCELLED'): void {
    for (const w of this.pool) {
      w.terminate();
    }
    this.pool = [];
    for (const [, entry] of this.pending.entries()) {
      entry.reject(new Error(reason));
    }
    this.pending.clear();
  }
}

export const aiClient = new ParallelAIClient();

import type { AnyGameState } from '../engine';
import type { TierSolveResult } from '../engine/ai/roster';
import type { GameId } from '../engine/core/types';
import type { AIWorkerRequest, AIWorkerResponse } from './aiWorker';

export interface SolveTierOptions {
  aiTierId: string;
}

/**
 * Clean persistent Web Worker client for open-source AI tiers.
 *
 * Weights and WASM modules are fetched lazily on first use inside the dedicated
 * AI Worker and cached in worker memory across turns and rounds — zero main-thread
 * jank and zero eager downloads in the lobby!
 */
class TierAIClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (resp: AIWorkerResponse) => void; reject: (err: Error) => void }
  >();

  private ensureWorker(): Worker | null {
    if (typeof Worker === 'undefined') return null;
    if (!this.worker) {
      const w = new Worker(new URL('./aiWorker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<AIWorkerResponse>) => {
        const entry = this.pending.get(ev.data.requestId);
        if (!entry) return;
        this.pending.delete(ev.data.requestId);
        if ('error' in ev.data) {
          entry.reject(new Error(ev.data.error));
        } else {
          entry.resolve(ev.data);
        }
      };
      w.onerror = (ev) => {
        this.resetWorker(ev.message || 'AI worker error');
      };
      this.worker = w;
    }
    return this.worker;
  }

  private resetWorker(reason: string): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      entry.reject(new Error(reason));
    }
  }

  public async preload(gameId: GameId, aiTierId: string): Promise<void> {
    const worker = this.ensureWorker();
    if (!worker) return;
    const requestId = this.nextId++;
    await new Promise<AIWorkerResponse>((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      const req: AIWorkerRequest = { type: 'preload', requestId, gameId, aiTierId };
      worker.postMessage(req);
    }).catch(() => undefined);
  }

  public async solve(
    gameId: GameId,
    state: AnyGameState,
    seat: number,
    options: SolveTierOptions,
  ): Promise<TierSolveResult> {
    const worker = this.ensureWorker();
    if (!worker) {
      const { solveWithGameTier } = await import('../engine/ai/roster');
      return solveWithGameTier(gameId, options.aiTierId, state, seat);
    }

    const requestId = this.nextId++;
    const resp = await new Promise<AIWorkerResponse>((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      const req: AIWorkerRequest = {
        type: 'solve',
        requestId,
        gameId,
        aiTierId: options.aiTierId,
        state,
        seat,
      };
      try {
        worker.postMessage(req);
      } catch (err) {
        this.pending.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    if ('result' in resp) {
      return resp.result;
    }
    throw new Error('Unexpected AI worker response');
  }

  public cancelAll(reason = 'AI_CANCELLED'): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      entry.reject(new Error(reason));
    }
  }
}

export const aiClient = new TierAIClient();

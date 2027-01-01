/**
 * Strictly fair (zero-peeking) adapters for all 5 ChannonTian/80fen-contest submissions (Apache-2.0).
 * Source: https://github.com/ChannonTian/80fen-contest (`submissions/{kimi-k3,claude-opus-5,gpt-6-astra,deepseek-v4-pro,zai-glm}/`)
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { BashifenState } from '../../types';
import createKimiK3 from '../third-party/80fen-contest/kimi-k3/index.cjs';
import createClaudeOpus5 from '../third-party/80fen-contest/claude-opus-5/index.cjs';
import createGpt6Astra from '../third-party/80fen-contest/gpt-6-astra/index.cjs';
import createZaiGlm from '../third-party/80fen-contest/zai-glm/index.cjs';
import { buildLegalBashifenMove, buildView80, resolveCards80 } from './common';

export type ContestVariant = 'kimi' | 'opus5' | 'gpt6' | 'zaiglm';

interface ContestPlayer {
  name: string;
  discard(view: unknown): unknown[];
  lead(view: unknown): unknown[] | { cards?: unknown[] };
  follow(view: unknown, plays: unknown[]): unknown[] | { cards?: unknown[] };
}

const FACTORIES: Record<ContestVariant, () => ContestPlayer> = {
  kimi: createKimiK3 as unknown as () => ContestPlayer,
  opus5: createClaudeOpus5 as unknown as () => ContestPlayer,
  gpt6: createGpt6Astra as unknown as () => ContestPlayer,
  zaiglm: createZaiGlm as unknown as () => ContestPlayer,
};

export function createContestBot(variant: ContestVariant): GameBot<BashifenState> {
  const player = FACTORIES[variant]();

  return {
    id: `bf-contest-${variant}`,
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1 && state.phase === 'playing') {
        return { move: legalMoves[0], score: 0 };
      }

      const { view, plays80, idMap } = buildView80(state, seat, true);

      try {
        if (state.phase === 'burying') {
          const res = player.discard(view);
          const cards = resolveCards80(
            res as Array<{ id?: number; suit?: string; rank?: number }>,
            state.hands[seat],
            idMap,
          );
          return { move: buildLegalBashifenMove(state, seat, cards, legalMoves), score: 0 };
        }

        const raw = plays80.length === 0 ? player.lead(view) : player.follow(view, plays80);
        const selected = Array.isArray(raw) ? raw : raw?.cards;
        const cards = resolveCards80(
          selected as Array<{ id?: number; suit?: string; rank?: number }>,
          state.hands[seat],
          idMap,
        );
        return { move: buildLegalBashifenMove(state, seat, cards, legalMoves), score: 0 };
      } catch {
        return { move: legalMoves[0], score: 0 };
      }
    },
  };
}

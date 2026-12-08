import type { AnyGameState } from '..';
import type { GameMove } from '../core/registry';
import type { HintConfig } from '../core/types';

export interface RecordedDecision {
  seat: number;
  type: GameMove['type'];
  cardIds: string[];
  interpretation?: string;
  bid?: number;
  policy?: HintConfig;
  hint?: { config: HintConfig; moveKey: string };
}

export interface TableReplay {
  format: 'table-round-v1';
  initial: AnyGameState;
  actions: RecordedDecision[];
  result: AnyGameState['roundResult'];
}

export function recordDecision(state: AnyGameState, move: GameMove, hint?: RecordedDecision['hint']): RecordedDecision {
  const actor = state.players[move.seat];
  const policy = actor.aiConfig;
  return {
    seat: move.seat, type: move.type, cardIds: (move.cards ?? []).map((c) => c.id),
    interpretation: (move.meta?.combo as { interpretationKey?: string })?.interpretationKey,
    bid: move.type === 'bid' ? Number(move.meta?.bid) : undefined,
    policy: !actor.isHuman && policy ? { depthN: policy.depthN, vision: policy.vision } : undefined,
    hint: actor.isHuman ? hint : undefined,
  };
}

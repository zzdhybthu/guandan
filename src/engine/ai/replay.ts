import type { AnyGameState } from '..';
import type { GameMove } from '../core/registry';
import type { HintConfig } from '../core/types';

export interface RecordedDecision {
  seat: number;
  type: GameMove['type'];
  cardIds: string[];
  interpretation?: string;
  bid?: number;
  aiTierId?: string;
  hint?: { config: HintConfig; moveKey: string };
}

export interface TableReplay {
  format: 'table-round-v2';
  initial: AnyGameState;
  actions: RecordedDecision[];
  result: AnyGameState['roundResult'];
}

export function recordDecision(
  state: AnyGameState,
  move: GameMove,
  hint?: RecordedDecision['hint'],
): RecordedDecision {
  const actor = state.players[move.seat];
  const policy = actor.aiConfig;
  return {
    seat: move.seat,
    type: move.type,
    cardIds: (move.cards ?? []).map((c) => c.id),
    interpretation: (move.meta?.combo as { interpretationKey?: string })?.interpretationKey,
    bid: move.type === 'bid' ? Number(move.meta?.bid) : undefined,
    aiTierId: !actor.isHuman && policy ? policy.aiTierId : undefined,
    hint: actor.isHuman ? hint : undefined,
  };
}

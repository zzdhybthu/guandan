import { Card, CardMemory, GameConfig, GameId, PlayerMeta } from './types';

export interface GameMove {
  type: 'play' | 'pass' | 'bid' | 'declare' | 'bury' | 'tribute' | 'return_tribute';
  seat: number;
  cards?: Card[];
  /** Game-specific metadata (e.g. bid score 0..3, declared suit, wildcard assignment key) */
  meta?: Record<string, unknown>;
  label: string;
}

/** Deterministic unique key identifying a move within a turn. */
export function getMoveKey(move: GameMove): string {
  const ids = (move.cards ?? [])
    .map((c) => c.id)
    .slice()
    .sort()
    .join(',');
  const interp = (move.meta?.combo as { interpretationKey?: string } | undefined)?.interpretationKey ?? '';
  const bid = move.meta?.bid ?? '';
  return `${move.type}|${move.seat}|${ids}|${interp}|${bid}`;
}

export interface PublicGameSnapshot {
  gameId: GameId;
  phase: 'drawing' | 'bidding' | 'declaring' | 'burying' | 'tribute' | 'playing' | 'round_over';
  currentTurnSeat: number;
  players: PlayerMeta[];
  hands: Card[][];
  memory: CardMemory;
}

/**
 * Clean GamePlugin contract covering rules, dealing, legal move generation,
 * and pure state transitions across Guandan, Dou Dizhu, and Bashifen.
 */
export interface GamePlugin<TState> {
  readonly id: GameId;
  readonly nameZh: string;
  readonly subtitleZh: string;
  readonly seatCount: number;
  readonly deckCount: 1 | 2;
  readonly handSize: number;

  /** Create a fresh round state with CSPRNG shuffled draw pile */
  createInitialState(config: GameConfig, carryOver?: unknown): TState;

  /** Who acts right now (or -1 if none / waiting for draw / round over) */
  getCurrentSeat(state: TState): number;

  /** Team index (0 or 1) for each seat */
  getTeams(state: TState): (0 | 1)[];

  /** Is the round finished? */
  isTerminal(state: TState): boolean;

  /** Generate legal moves for `seat` in `state` */
  generateLegalMoves(state: TState, seat: number): GameMove[];

  /** Pure state transition: returns new state after applying `move` */
  applyMove(state: TState, move: GameMove): TState;
}

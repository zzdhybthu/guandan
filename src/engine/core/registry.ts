import { Card, CardMemory, GameConfig, GameId, PlayerMeta, VisionMode } from './types';

export interface GameMove {
  type: 'play' | 'pass' | 'bid' | 'declare' | 'bury' | 'tribute' | 'return_tribute';
  seat: number;
  cards?: Card[];
  /** Game-specific metadata (e.g. bid score 0..3, declared suit, wildcard assignment key) */
  meta?: Record<string, unknown>;
  label: string;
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
 * Extensible GamePlugin contract.
 * Any card game (Guandan, Dou Dizhu, Bashifen, or future games like Big Two, Tractor, etc.)
 * implements this interface so the N-step AI solver, Web Worker, Card Counter, and Tabletop UI
 * automatically work across all games!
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

  /**
   * Generate tactically relevant legal moves for `seat` in `state`.
   * Used by both the UI Hint button and the N-step Optimal AI solver.
   */
  generateLegalMoves(state: TState, seat: number): GameMove[];

  /** Pure state transition: returns new state after applying `move` */
  applyMove(state: TState, move: GameMove): TState;

  /**
   * Static evaluation score from the perspective of `perspectiveTeam` (0 or 1).
   * Higher is better for `perspectiveTeam`; strictly symmetric zero-sum between Team 0 and Team 1.
   */
  evaluateState(state: TState, perspectiveTeam: 0 | 1): number;

  /**
   * Construct a determinized clone of `state` for AI search under `vision` mode.
   * Crucially strips hidden hands before sampling so `none` and `teammate` visions CANNOT cheat.
   */
  createDeterminizedState(state: TState, observerSeat: number, vision: VisionMode, seed: number): TState;

  /** Compact hash string for Alpha-Beta transposition table */
  hashState(state: TState): string;

  /** Quick move ordering heuristic score (higher = search first for better alpha-beta cutoffs) */
  scoreMoveForOrdering(state: TState, move: GameMove): number;
}

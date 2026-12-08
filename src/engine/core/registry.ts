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
  /** A sampled layout is available inside search. A false or omitted flag
   * does not authorize treating unseen cards as a known final trick. */
  evaluateEndgame?(state: TState, perspectiveTeam: 0 | 1, knownBoard?: boolean | 'sampled', deadline?: number): number;

  /**
   * Construct a determinized clone of `state` for AI search under `vision` mode.
   * Crucially strips hidden hands before sampling so `none` and `teammate` visions CANNOT cheat.
   */
  createDeterminizedState(state: TState, observerSeat: number, vision: VisionMode, seed: number): TState;

  /** Exact terminal minimax scores when all hands and the kitty are known. */
  solveKnownEndgame?(state: TState, moves: GameMove[], depth: number, deadline: number): { scores: Map<GameMove, number>; nodes: number; plies: number } | undefined;

  /** Compact hash string for Alpha-Beta transposition table */
  hashState(state: TState): string;

  /** Fast representative actions for actors in a sampled continuation. */
  generatePolicyMoves?(state: TState, seat: number): GameMove[];

  /** Optional tactical adjustments computed from exactly this actor's observations. */
  prepareTactics?(state: TState, seat: number, vision: VisionMode): (move: GameMove) => number;

  /** Proof of the best reachable settlement against every legal reply within N plies. */
  proveRunout?(state: TState, seat: number, vision: VisionMode, depth: number): (((move: GameMove) => number) & {
    settlementScore?: number;
    /** The acting seat can force the win even if its partners make mistakes. */
    winsAlone?: (plies: number) => boolean;
    contested?: (move: GameMove) => boolean;
    responseChoices?: (move: GameMove) => number;
  }) | undefined;

  /** More expensive hand planning performed once at the real decision root. */
  prepareRootPlan?(state: TState, seat: number, vision: VisionMode, depth: number): ((move: GameMove) => number) | undefined;

  /** Likelihood of public actions conditional on a proposed hidden deal. */
  prepareBelief?(state: TState, seat: number, vision: VisionMode): (((world: TState) => number) & { coupled?: boolean }) | undefined;
  /** Attempts that the rules will reduce to an already listed direct play. */
  equivalentAttempts?(state: TState, seat: number, vision: VisionMode, moves: GameMove[]): Set<GameMove> | undefined;

  /** All physical assignments consistent with public play when few enough remain. */
  smallWorlds?(state: TState, seat: number, vision: VisionMode, seed: number): TState[] | undefined;
  /** Retain proven alternatives for this game’s objective using only available
   * information. Each game defines the guarantee and required cooperation. */
  pruneEndgame?(state: TState, seat: number, vision: VisionMode, depth: number, moves: GameMove[], deadline: number): { retained: Set<GameMove>; layouts: number; nodes: number; plies: number; score?: number; complete?: boolean; independentWin?: boolean } | undefined;

  /** Bounded search utility for a terminal result or estimated continuation. */
  rolloutUtility?(state: TState, team: 0 | 1, root: TState, raw: number): number;

  /** Paired role and settlement estimates before coalitions have formed. */
  evaluateAuction?(world: TState, seat: number, bids: readonly number[], rng: () => number): { scores: number[]; weight: number; maxPly: number };

  /** Log probabilities up to a common offset, conditional on public play and own cards. */
  prepareHumanPolicy?(state: TState, seat: number, experienced?: boolean, consultExpert?: boolean): ((move: GameMove) => number) | undefined;

  /** Optional extra legal root proposal, evaluated alongside the regular action generator. */
  expandRootMoves?(state: TState, seat: number, moves: GameMove[], search?: { vision: VisionMode; depthN: number }): GameMove[];
  /** Optional additional proposals used only by an experienced simulated seat. */
  expandPolicyMoves?(state: TState, seat: number, moves: GameMove[]): GameMove[];


  /** Quick move ordering heuristic score (higher = search first for better alpha-beta cutoffs) */
  scoreMoveForOrdering(state: TState, move: GameMove): number;
}

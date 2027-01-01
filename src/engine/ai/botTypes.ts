import type { GameMove } from '../core/registry';
import type { GameId } from '../core/types';

export interface AITierMeta {
  /** Stable tier ID persisted in config & UI, e.g. "gd-wlx7-rl" */
  id: string;
  gameId: GameId;
  /** 1-based rank ordered strictly weakest (1) -> strongest (N) from round-robin Elo */
  rank: number;
  /** Short Chinese difficulty label, e.g. "入门" / "进阶" / "大师" / "宗师" */
  tierLabel: string;
  /** Short display name shown in seat pills & selectors */
  name: string;
  /** Open-source repository attribution, e.g. "wlx7/guandan-rl" */
  sourceRepo: string;
  /** SPDX license identifier, e.g. "MIT" | "Apache-2.0" | "ISC" */
  license: string;
  /** Concise algorithm description */
  algorithm: string;
  /** One-line Chinese player-facing playstyle summary */
  summary: string;
  /** Empirically measured Bradley-Terry Elo from mirrored round-robin */
  elo: number;
  /** Empirically measured average pairwise win rate (0..1) across the game's full roster */
  winRate: number;
  /** Empirically measured average pairwise win rate (0..100) across the game's full roster */
  avgWinRate: number;
  /** Average decision latency in ms during benchmark */
  avgMs: number;
  /** Optional lazy-loaded weight footprint in KB (0 = pure JS/TS zero weights) */
  weightKB?: number;
}

export interface BotChoice {
  move: GameMove;
  /** Optional numeric score / Q-value for telemetry & voice probability cues */
  score?: number;
  /** Optional normalized 0..1 win probability estimate for voice pack */
  winProb?: number;
  /** Optional top candidate breakdown for telemetry inspector */
  topCandidates?: Array<{ label: string; score: number; moveKey?: string }>;
}

export interface GameBot<TState = unknown> {
  readonly id: string;
  /** Optional async preload for lazy-loaded weights / WASM */
  preload?(): Promise<void>;
  /** Strictly fair move selector (must only use own hand + public game state) */
  chooseMove(
    state: TState,
    seat: number,
    legalMoves: GameMove[],
    rng?: () => number,
  ): BotChoice;
}

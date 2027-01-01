/**
 * Lightweight main-thread AI tier metadata & config helpers.
 * Intentionally imports ZERO bot implementations or third-party AI engines so the
 * browser's main bundle stays lean while heavy bot code lives strictly in the AI Worker!
 */

import type { GameConfig, GameId } from '../core/types';
import type { AITierMeta } from './botTypes';
import {
  DEFAULT_GUANDAN_HINT_TIER,
  DEFAULT_GUANDAN_SEAT_TIERS,
  GUANDAN_AI_TIERS,
} from '../games/guandan/ai/tiers';
import {
  DEFAULT_DOUDIZHU_HINT_TIER,
  DEFAULT_DOUDIZHU_SEAT_TIERS,
  DOUDIZHU_AI_TIERS,
} from '../games/doudizhu/ai/tiers';
import {
  BASHIFEN_AI_TIERS,
  DEFAULT_BASHIFEN_HINT_TIER,
  DEFAULT_BASHIFEN_SEAT_TIERS,
} from '../games/bashifen/ai/tiers';
import { chooseHeuristicDeclaration } from '../games/bashifen/ai/bots/common';
import type { BashifenDeclaration, BashifenState } from '../games/bashifen/types';

export function getGameAITiers(gameId: GameId): readonly AITierMeta[] {
  switch (gameId) {
    case 'guandan':
      return GUANDAN_AI_TIERS;
    case 'doudizhu':
      return DOUDIZHU_AI_TIERS;
    case 'bashifen':
      return BASHIFEN_AI_TIERS;
  }
}

export function getDefaultSeatTiers(gameId: GameId): [string, string, string] {
  switch (gameId) {
    case 'guandan':
      return DEFAULT_GUANDAN_SEAT_TIERS;
    case 'doudizhu':
      return DEFAULT_DOUDIZHU_SEAT_TIERS;
    case 'bashifen':
      return DEFAULT_BASHIFEN_SEAT_TIERS;
  }
}

export function getDefaultHintTier(gameId: GameId): string {
  switch (gameId) {
    case 'guandan':
      return DEFAULT_GUANDAN_HINT_TIER;
    case 'doudizhu':
      return DEFAULT_DOUDIZHU_HINT_TIER;
    case 'bashifen':
      return DEFAULT_BASHIFEN_HINT_TIER;
  }
}

export function getAITierMeta(gameId: GameId, tierId?: string): AITierMeta {
  const tiers = getGameAITiers(gameId);
  const found = tierId ? tiers.find((t) => t.id === tierId) : undefined;
  if (found) return found;
  const fallbackId = getDefaultHintTier(gameId);
  return tiers.find((t) => t.id === fallbackId) ?? tiers[tiers.length - 1];
}

export function normalizeGameConfigForMode(config: GameConfig, nextGameId: GameId): GameConfig {
  const prevTiers = getGameAITiers(config.gameId);
  const nextTiers = getGameAITiers(nextGameId);
  const defaultSeats = getDefaultSeatTiers(nextGameId);

  const mapTierId = (oldId: string | undefined, fallbackId: string): string => {
    if (oldId && nextTiers.some((t) => t.id === oldId)) return oldId;
    const oldMeta = oldId ? prevTiers.find((t) => t.id === oldId) : undefined;
    if (oldMeta) {
      // Preserve relative percentile rank cleanly across games with different uncapped roster sizes
      const ratio =
        prevTiers.length <= 1 ? 1 : (oldMeta.rank - 1) / (prevTiers.length - 1);
      const idx = Math.max(0, Math.min(nextTiers.length - 1, Math.round(ratio * (nextTiers.length - 1))));
      return nextTiers[idx].id;
    }
    return fallbackId;
  };

  return {
    ...config,
    gameId: nextGameId,
    aiConfigs: config.aiConfigs.map((ai, i) => ({
      ...ai,
      aiTierId: mapTierId(ai.aiTierId, defaultSeats[i] ?? defaultSeats[0]),
    })),
    hintConfig: {
      aiTierId: mapTierId(config.hintConfig?.aiTierId, getDefaultHintTier(nextGameId)),
    },
  };
}

/** Fair zero-peeking Bashifen trump declaration recommender (only inspects seat's own drawn hand). */
export function recommendBashifenDeclarationFair(
  state: BashifenState,
  seat: number,
): BashifenDeclaration | null {
  return chooseHeuristicDeclaration(state, seat, state.hands[seat]);
}

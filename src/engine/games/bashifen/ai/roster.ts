import type { GameBot } from '../../../ai/botTypes';
import type { BashifenState } from '../types';
import { BASHIFEN_CANDIDATE_BOTS } from './bots';
import { BASHIFEN_AI_TIERS, DEFAULT_BASHIFEN_HINT_TIER } from './tiers';

export { BASHIFEN_AI_TIERS, DEFAULT_BASHIFEN_HINT_TIER, DEFAULT_BASHIFEN_SEAT_TIERS } from './tiers';

const botInstances = new Map<string, GameBot<BashifenState>>();

export function getBashifenBot(tierId: string): GameBot<BashifenState> {
  const resolved = BASHIFEN_AI_TIERS.some((t) => t.id === tierId)
    ? tierId
    : DEFAULT_BASHIFEN_HINT_TIER;
  let bot = botInstances.get(resolved);
  if (!bot) {
    const spec =
      BASHIFEN_CANDIDATE_BOTS.find((b) => b.id === resolved) ??
      BASHIFEN_CANDIDATE_BOTS.find((b) => b.id === DEFAULT_BASHIFEN_HINT_TIER) ??
      BASHIFEN_CANDIDATE_BOTS[BASHIFEN_CANDIDATE_BOTS.length - 1];
    bot = spec.create();
    botInstances.set(resolved, bot);
  }
  return bot;
}

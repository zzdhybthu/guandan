import type { GameBot } from '../../../ai/botTypes';
import type { GuandanState } from '../types';
import { GUANDAN_CANDIDATE_BOTS } from './bots';
import { DEFAULT_GUANDAN_HINT_TIER, GUANDAN_AI_TIERS } from './tiers';

export { DEFAULT_GUANDAN_HINT_TIER, DEFAULT_GUANDAN_SEAT_TIERS, GUANDAN_AI_TIERS } from './tiers';

const botInstances = new Map<string, GameBot<GuandanState>>();

export function getGuandanBot(tierId: string): GameBot<GuandanState> {
  const resolved = GUANDAN_AI_TIERS.some((t) => t.id === tierId)
    ? tierId
    : DEFAULT_GUANDAN_HINT_TIER;
  let bot = botInstances.get(resolved);
  if (!bot) {
    const spec =
      GUANDAN_CANDIDATE_BOTS.find((b) => b.id === resolved) ??
      GUANDAN_CANDIDATE_BOTS.find((b) => b.id === DEFAULT_GUANDAN_HINT_TIER) ??
      GUANDAN_CANDIDATE_BOTS[GUANDAN_CANDIDATE_BOTS.length - 1];
    bot = spec.create();
    botInstances.set(resolved, bot);
  }
  return bot;
}

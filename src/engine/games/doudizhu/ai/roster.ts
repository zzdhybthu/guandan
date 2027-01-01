import type { GameBot } from '../../../ai/botTypes';
import type { DouDizhuState } from '../types';
import { DOUDIZHU_CANDIDATE_BOTS } from './bots';
import { DEFAULT_DOUDIZHU_HINT_TIER, DOUDIZHU_AI_TIERS } from './tiers';

export { DEFAULT_DOUDIZHU_HINT_TIER, DEFAULT_DOUDIZHU_SEAT_TIERS, DOUDIZHU_AI_TIERS } from './tiers';

const botInstances = new Map<string, GameBot<DouDizhuState>>();

export function getDouDizhuBot(tierId: string): GameBot<DouDizhuState> {
  const resolved = DOUDIZHU_AI_TIERS.some((t) => t.id === tierId)
    ? tierId
    : DEFAULT_DOUDIZHU_HINT_TIER;
  let bot = botInstances.get(resolved);
  if (!bot) {
    const spec =
      DOUDIZHU_CANDIDATE_BOTS.find((b) => b.id === resolved) ??
      DOUDIZHU_CANDIDATE_BOTS.find((b) => b.id === DEFAULT_DOUDIZHU_HINT_TIER) ??
      DOUDIZHU_CANDIDATE_BOTS[DOUDIZHU_CANDIDATE_BOTS.length - 1];
    bot = spec.create();
    botInstances.set(resolved, bot);
  }
  return bot;
}

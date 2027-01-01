import { describe, expect, it } from 'vitest';
import { createDeck } from '../core/random';
import type { Card, GameConfig, GameId } from '../core/types';
import { getMoveKey } from '../core/registry';
import {
  getDefaultHintTier,
  getDefaultSeatTiers,
  getGameAITiers,
  getGameBot,
  normalizeGameConfigForMode,
  solveWithGameTier,
} from '../ai/roster';
import { GuandanPlugin, finalizeGuandanDeal } from '../games/guandan/plugin';
import type { GuandanState } from '../games/guandan/types';
import { DouDizhuPlugin, finalizeDdzDeal } from '../games/doudizhu/plugin';
import type { DouDizhuState } from '../games/doudizhu/types';
import { BashifenPlugin } from '../games/bashifen/plugin';
import type { BashifenState } from '../games/bashifen/types';

function makePrng(seed: number): () => number {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function shuffledDeck(seed: number): Card[] {
  const rng = makePrng(seed);
  const deck = createDeck(2);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

function permuteUnseenHands(hands: Card[][], actingSeat: number): Card[][] {
  const out = hands.map((h) => h.slice());
  const pool: Card[] = [];
  for (let s = 0; s < 4; s++) {
    if (s !== actingSeat) pool.push(...out[s]);
  }
  pool.reverse();
  let offset = 0;
  for (let s = 0; s < 4; s++) {
    if (s !== actingSeat) {
      out[s] = pool.slice(offset, offset + hands[s].length);
      offset += hands[s].length;
    }
  }
  return out;
}

function makeGuandanSample(seed: number): GuandanState {
  const deck = shuffledDeck(seed);
  const st = GuandanPlugin.createInitialState({ gameId: 'guandan', aiConfigs: [], startingLevel: 5, enableTribute: false });
  st.drawPile = [];
  st.hands = [deck.slice(0, 27), deck.slice(27, 54), deck.slice(54, 81), deck.slice(81, 108)];
  st.starterCard = deck[0];
  st.starterSeat = 0;
  return finalizeGuandanDeal(st);
}

function makeDdzSample(seed: number): DouDizhuState {
  const deck = shuffledDeck(seed);
  const st = DouDizhuPlugin.createInitialState({ gameId: 'doudizhu', aiConfigs: [], ddzRolePref: 'draw' });
  st.drawPile = [];
  st.bottomCards = deck.slice(100, 108);
  st.hands = [deck.slice(0, 25), deck.slice(25, 50), deck.slice(50, 75), deck.slice(75, 100)];
  st.landlordSeat = 0;
  st.landlordCard = st.hands[0][0];
  return finalizeDdzDeal(st);
}

function makeBashifenSample(seed: number): BashifenState {
  const deck = shuffledDeck(seed);
  const st = BashifenPlugin.createInitialState({ gameId: 'bashifen', aiConfigs: [], startingLevel: 5 });
  st.drawPile = [];
  st.bottomCards = deck.slice(100, 108);
  st.hands = [deck.slice(0, 25), deck.slice(25, 50), deck.slice(50, 75), deck.slice(75, 100)];
  st.hands[0] = [...st.hands[0], ...st.bottomCards];
  st.bankerSeat = 0;
  st.starterSeat = 0;
  st.trumpSuit = 'spade';
  st.declaration = { seat: 0, suit: 'spade', strength: 1, cards: [] };
  st.phase = 'burying';
  st.currentTurnSeat = 0;
  st.trickLeaderSeat = 0;
  return st;
}

describe('Uncapped Multi-Tier Roster & Non-Uniform 0-1 Win-Rate Slider Invariants', () => {
  const games: GameId[] = ['guandan', 'doudizhu', 'bashifen'];

  it('maintains ranked tiers per game with strictly non-decreasing 0..1 win rates centered around 0.50', () => {
    for (const gameId of games) {
      const tiers = getGameAITiers(gameId);
      expect(tiers.length).toBeGreaterThanOrEqual(10);
      expect(new Set(tiers.map((t) => t.id)).size).toBe(tiers.length);

      for (let i = 0; i < tiers.length; i++) {
        expect(tiers[i].rank).toBe(i + 1);
        expect(tiers[i].winRate).toBeGreaterThan(0);
        expect(tiers[i].winRate).toBeLessThan(1);
        if (i > 0) {
          expect(tiers[i].winRate).toBeGreaterThanOrEqual(tiers[i - 1].winRate);
          expect(tiers[i].elo).toBeGreaterThanOrEqual(tiers[i - 1].elo);
        }
      }
      const meanWr = tiers.reduce((acc, t) => acc + t.winRate, 0) / tiers.length;
      expect(meanWr).toBeGreaterThan(0.45);
      expect(meanWr).toBeLessThan(0.55);
    }
  });

  it('preserves relative seat tier percentile cleanly when switching games', () => {
    const gdTiers = getGameAITiers('guandan');
    const cfg: GameConfig = {
      gameId: 'guandan',
      hintConfig: { aiTierId: gdTiers[gdTiers.length - 1].id },
      aiConfigs: [
        { seatIndex: 1, name: '苍月 凛', characterId: 'rin', aiTierId: gdTiers[0].id }, // Weakest
        { seatIndex: 2, name: '白羽 澪', characterId: 'mio', aiTierId: gdTiers[Math.floor(gdTiers.length / 2)].id }, // Mid
        { seatIndex: 3, name: '黑崎 岚', characterId: 'ren', aiTierId: gdTiers[gdTiers.length - 1].id }, // Strongest
      ],
    };

    const asDdz = normalizeGameConfigForMode(cfg, 'doudizhu');
    const ddzTiers = getGameAITiers('doudizhu');
    expect(asDdz.aiConfigs[0].aiTierId).toBe(ddzTiers[0].id);
    expect(asDdz.aiConfigs[2].aiTierId).toBe(ddzTiers[ddzTiers.length - 1].id);
    expect(asDdz.hintConfig?.aiTierId).toBe(ddzTiers[ddzTiers.length - 1].id);

    const asBf = normalizeGameConfigForMode(asDdz, 'bashifen');
    const bfTiers = getGameAITiers('bashifen');
    expect(asBf.aiConfigs[0].aiTierId).toBe(bfTiers[0].id);
    expect(asBf.aiConfigs[2].aiTierId).toBe(bfTiers[bfTiers.length - 1].id);
  });
});

describe('Strict Zero-Peeking Invariance Audit across ALL Integrated Open-Source AI Tiers', () => {
  it('Guandan: all integrated tiers are 100% invariant to permuting all unseen hands', async () => {
    const base = makeGuandanSample(101);
    const legal0 = GuandanPlugin.generateLegalMoves(base, 0);
    // Advance 1 turn to also test non-lead follow decisions
    const after0 = GuandanPlugin.applyMove(base, legal0[0]);
    const legal1 = GuandanPlugin.generateLegalMoves(after0, 1);

    for (const tier of getGameAITiers('guandan')) {
      const bot = getGameBot('guandan', tier.id);
      if (bot.preload) await bot.preload();

      // Lead decision invariance
      const r1 = bot.chooseMove(base, 0, legal0, makePrng(77));
      const r2 = bot.chooseMove({ ...base, hands: permuteUnseenHands(base.hands, 0) }, 0, legal0, makePrng(77));
      expect(getMoveKey(r1.move), `${tier.id} lead leaked unseen hand`).toBe(getMoveKey(r2.move));

      // Follow decision invariance
      const f1 = bot.chooseMove(after0, 1, legal1, makePrng(88));
      const f2 = bot.chooseMove({ ...after0, hands: permuteUnseenHands(after0.hands, 1) }, 1, legal1, makePrng(88));
      expect(getMoveKey(f1.move), `${tier.id} follow leaked unseen hand`).toBe(getMoveKey(f2.move));
    }
  }, 60000);

  it('Dou Dizhu: all integrated tiers are 100% invariant to permuting all unseen hands', async () => {
    const base = makeDdzSample(202);
    const legal0 = DouDizhuPlugin.generateLegalMoves(base, 0);
    const after0 = DouDizhuPlugin.applyMove(base, legal0[0]);
    const legal1 = DouDizhuPlugin.generateLegalMoves(after0, 1);

    for (const tier of getGameAITiers('doudizhu')) {
      const bot = getGameBot('doudizhu', tier.id);
      if (bot.preload) await bot.preload();

      const r1 = bot.chooseMove(base, 0, legal0, makePrng(77));
      const r2 = bot.chooseMove({ ...base, hands: permuteUnseenHands(base.hands, 0) }, 0, legal0, makePrng(77));
      expect(getMoveKey(r1.move), `${tier.id} lead leaked unseen hand`).toBe(getMoveKey(r2.move));

      const f1 = bot.chooseMove(after0, 1, legal1, makePrng(88));
      const f2 = bot.chooseMove({ ...after0, hands: permuteUnseenHands(after0.hands, 1) }, 1, legal1, makePrng(88));
      expect(getMoveKey(f1.move), `${tier.id} follow leaked unseen hand`).toBe(getMoveKey(f2.move));
    }
  }, 60000);

  it('Bashifen: all integrated tiers are 100% invariant to permuting all unseen hands', async () => {
    const buryState = makeBashifenSample(303);
    const buryLegal = BashifenPlugin.generateLegalMoves(buryState, 0);
    const playState = BashifenPlugin.applyMove(buryState, buryLegal[0]);
    const leadLegal = BashifenPlugin.generateLegalMoves(playState, 0);
    const followState = BashifenPlugin.applyMove(playState, leadLegal[0]);
    const followLegal = BashifenPlugin.generateLegalMoves(followState, 1);

    for (const tier of getGameAITiers('bashifen')) {
      const bot = getGameBot('bashifen', tier.id);
      if (bot.preload) await bot.preload();

      const l1 = bot.chooseMove(playState, 0, leadLegal, makePrng(77));
      const l2 = bot.chooseMove({ ...playState, hands: permuteUnseenHands(playState.hands, 0) }, 0, leadLegal, makePrng(77));
      expect(getMoveKey(l1.move), `${tier.id} lead leaked unseen hand`).toBe(getMoveKey(l2.move));

      const f1 = bot.chooseMove(followState, 1, followLegal, makePrng(88));
      const f2 = bot.chooseMove(
        { ...followState, hands: permuteUnseenHands(followState.hands, 1) },
        1,
        followLegal,
        makePrng(88),
      );
      expect(getMoveKey(f1.move), `${tier.id} follow leaked unseen hand`).toBe(getMoveKey(f2.move));
    }
  }, 60000);

  it('supports mixed-tier tables with distinct tiers per seat in solveWithGameTier', async () => {
    for (const gameId of ['guandan', 'doudizhu', 'bashifen'] as GameId[]) {
      const tiers = getGameAITiers(gameId);
      const seatDefaults = getDefaultSeatTiers(gameId);
      expect(seatDefaults.every((id) => tiers.some((t) => t.id === id))).toBe(true);
      expect(tiers.some((t) => t.id === getDefaultHintTier(gameId))).toBe(true);
    }

    const st = makeDdzSample(404);
    const res = await solveWithGameTier('doudizhu', 'ddz-bigernerd', st, 0, makePrng(9));
    expect(res.stats.aiTierId).toBe('ddz-bigernerd');
    expect(res.stats.aiWinRate).toBeGreaterThan(0);
    expect(res.stats.aiWinRate).toBeLessThan(1);
  });
});

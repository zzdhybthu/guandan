import { describe, expect, it } from 'vitest';
import { createDeck, cryptoShuffle, runtimeRandom, runtimeRandomSeed } from '../core/random';
import { Card, GameConfig, Rank, Suit } from '../core/types';
import { getDefaultHintTier, getDefaultSeatTiers, solveWithGameTier } from '../ai/roster';
import { computeHumanThinkDelayMs } from '../ai/humanDelay';
import { soundEngine, YOSUGA_BGM_TRACKS } from '../../audio/soundEngine';
import {
  advanceGuandanLevel,
  analyzeGuandanCombo,
  canGuandanBeat,
  getGuandanRankStrength,
} from '../games/guandan/rules';
import {
  drawOneGuandanCard,
  GuandanPlugin,
  placeHumanGuandanDraw,
} from '../games/guandan/plugin';
import { chooseSmartTributeMove } from '../games/guandan/ai/bots/common';
import { analyzeDdzCombo, canDdzBeat } from '../games/doudizhu/rules';
import {
  DouDizhuPlugin,
  drawOneDdzCard,
  placeHumanDdzDraw,
} from '../games/doudizhu/plugin';
import {
  analyzeBashifenPlay,
  canRuffLead,
  determineBashifenTrickWinner,
  getBottomMultiplier,
  isLegalBashifenFollow,
  validateBashifenThrow,
} from '../games/bashifen/rules';
import {
  BashifenPlugin,
  drawOneBashifenCard,
  placeHumanBashifenDraw,
} from '../games/bashifen/plugin';
import { detectWinRateVoiceEvent, evalScoreToWinProb } from '../../audio/voicePack';

function mk(suit: Suit, rank: Rank, deck = 0): Card {
  return { id: `d${deck}-${suit}-${rank}`, deckIndex: deck, suit, rank };
}

function makeConfig(gameId: GameConfig['gameId']): GameConfig {
  const seatTiers = getDefaultSeatTiers(gameId);
  return {
    gameId,
    startingLevel: 2,
    enableTribute: true,
    hintConfig: { aiTierId: getDefaultHintTier(gameId) },
    aiConfigs: [
      { seatIndex: 1, name: '苍月 凛', characterId: 'rin', aiTierId: seatTiers[0] },
      { seatIndex: 2, name: '白羽 澪', characterId: 'mio', aiTierId: seatTiers[1] },
      { seatIndex: 3, name: '黑崎 岚', characterId: 'ren', aiTierId: seatTiers[2] },
    ],
  };
}

describe('CSPRNG Shuffler & Core Integrity', () => {
  it('produces unbiased full permutations with zero duplicates', () => {
    const deck = createDeck(2);
    expect(deck.length).toBe(108);
    const s1 = cryptoShuffle(deck);
    const s2 = cryptoShuffle(deck);
    expect(s1.length).toBe(108);
    expect(new Set(s1.map((c) => c.id)).size).toBe(108);
    const samePos = s1.filter((c, i) => c.id === s2[i].id).length;
    expect(samePos).toBeLessThan(20);
  });
});

describe('Guandan Rules Engine', () => {
  it('ranks level cards above Ace and below Jokers', () => {
    expect(getGuandanRankStrength(2, 2)).toBe(13);
    expect(getGuandanRankStrength(14, 2)).toBe(12);
    expect(getGuandanRankStrength(15, 2)).toBe(14);
    expect(getGuandanRankStrength(16, 2)).toBe(15);
    expect(getGuandanRankStrength(5, 5)).toBe(13);
    expect(getGuandanRankStrength(14, 5)).toBe(12);
  });

  it('recognizes all Guandan combos including 逢人配 wildcards and bomb hierarchy', () => {
    const wild = mk('heart', 2, 0);
    const wild2 = mk('heart', 2, 1);

    const bomb4 = analyzeGuandanCombo([mk('spade', 9, 0), mk('heart', 9, 0), mk('club', 9, 0), mk('diamond', 9, 0)], 2)[0];
    const bomb5 = analyzeGuandanCombo([mk('spade', 3, 0), mk('heart', 3, 0), mk('club', 3, 0), mk('diamond', 3, 0), wild], 2)[0];
    const sf = analyzeGuandanCombo([mk('spade', 4, 0), mk('spade', 5, 0), mk('spade', 6, 0), mk('spade', 7, 0), wild], 2)
      .find((c) => c.type === 'straight_flush')!;
    const bomb6 = analyzeGuandanCombo([mk('spade', 3, 0), mk('heart', 3, 0), mk('club', 3, 0), mk('diamond', 3, 0), wild, wild2], 2)[0];
    const kings = analyzeGuandanCombo([mk('joker', 15, 0), mk('joker', 15, 1), mk('joker', 16, 0), mk('joker', 16, 1)], 2)[0];

    expect(bomb4.type).toBe('bomb');
    expect(bomb5.type).toBe('bomb');
    expect(bomb5.bombPower).toBe(5);
    expect(sf.type).toBe('straight_flush');
    expect(bomb6.bombPower).toBe(6);
    expect(kings.type).toBe('four_kings');

    expect(canGuandanBeat(bomb5, bomb4)).toBe(true);
    expect(canGuandanBeat(sf, bomb5)).toBe(true);
    expect(canGuandanBeat(bomb5, sf)).toBe(false);
    expect(canGuandanBeat(bomb6, sf)).toBe(true);
    expect(canGuandanBeat(kings, bomb6)).toBe(true);

    const tube = analyzeGuandanCombo([mk('spade', 8, 0), mk('club', 8, 0), mk('diamond', 8, 0), mk('spade', 9, 0), mk('club', 9, 0), wild], 2)
      .find((c) => c.type === 'tube');
    expect(tube).toBeDefined();

    const plate = analyzeGuandanCombo([mk('spade', 14, 0), mk('club', 14, 0), mk('spade', 2, 0), mk('club', 2, 0), mk('spade', 3, 0), mk('heart', 5, 0)], 5)
      .find((c) => c.type === 'plate');
    expect(plate).toBeDefined();

    // Wildcard CANNOT substitute for Joker
    expect(analyzeGuandanCombo([mk('joker', 16, 0), wild], 2).length).toBe(0);
  });

  it('clamps level advancement at A (14) and smartly preserves pairs on return tribute', () => {
    expect(advanceGuandanLevel(12, 3)).toBe(14);
    expect(advanceGuandanLevel(14, 2)).toBe(14);

    // Return tribute must return an isolated low single (♠5) instead of splitting pair (♠3, ♥3)!
    const state = GuandanPlugin.createInitialState(makeConfig('guandan'));
    const hand: Card[] = [
      mk('spade', 3, 0), mk('heart', 3, 0), // intact pair of 3s
      mk('spade', 5, 0),                    // isolated low single 5
      mk('spade', 8, 0), mk('heart', 8, 0), mk('club', 8, 0), mk('diamond', 8, 0), // bomb
    ];
    state.phase = 'tribute';
    state.hands[0] = hand;
    const moves = [mk('spade', 3, 0), mk('spade', 5, 0), mk('spade', 8, 0)].map((c) => ({
      type: 'return_tribute' as const,
      seat: 0,
      cards: [c],
      label: '还贡',
    }));
    const picked = chooseSmartTributeMove(state, 0, moves);
    expect(picked.cards?.[0].rank).toBe(5);
  });

  it('plays a complete 4-player Guandan round from 1-by-1 deal to round_over via open-source AI tiers', async () => {
    let state = GuandanPlugin.createInitialState(makeConfig('guandan'));
    while (state.phase === 'drawing') {
      state = drawOneGuandanCard(state);
      if (state.pendingHumanDraw) {
        state = placeHumanGuandanDraw(state, state.hands[0].length);
      }
    }
    expect(state.phase).toBe('playing');
    expect(state.hands.every((h) => h.length === 27)).toBe(true);

    let safety = 0;
    while (!GuandanPlugin.isTerminal(state) && safety < 350) {
      const seat = GuandanPlugin.getCurrentSeat(state);
      const { move } = await solveWithGameTier('guandan', 'gd-linden-expert', state, seat);
      state = GuandanPlugin.applyMove(state, move);
      safety++;
    }
    expect(state.phase).toBe('round_over');
    expect(state.roundResult).not.toBeNull();
    expect(state.roundResult!.finishOrder.length).toBe(4);
    expect([1, 2, 3]).toContain(state.roundResult!.levelGain);
  });
});

describe('4-Player 2-Deck Dou Dizhu Rules Engine', () => {
  it('recognizes 2-deck combos (4..8 bombs, 4-joker 天王炸) and completes a full 4-player round', async () => {
    const rocket = analyzeDdzCombo([mk('joker', 15, 0), mk('joker', 15, 1), mk('joker', 16, 0), mk('joker', 16, 1)])!;
    const bomb5 = analyzeDdzCombo([mk('spade', 14, 0), mk('heart', 14, 0), mk('club', 14, 0), mk('diamond', 14, 0), mk('spade', 14, 1)])!;
    const bomb4 = analyzeDdzCombo([mk('spade', 13, 0), mk('heart', 13, 0), mk('club', 13, 0), mk('diamond', 13, 0)])!;
    const airplane = analyzeDdzCombo([
      mk('spade', 7), mk('heart', 7), mk('club', 7),
      mk('spade', 8), mk('heart', 8), mk('club', 8),
      mk('spade', 3), mk('heart', 4),
    ])!;
    expect(rocket.type).toBe('rocket');
    expect(bomb5.type).toBe('bomb');
    expect(bomb5.bombPower).toBe(5);
    expect(airplane.type).toBe('airplane_singles');
    expect(canDdzBeat(bomb5, bomb4)).toBe(true);
    expect(canDdzBeat(rocket, bomb5)).toBe(true);

    let state = DouDizhuPlugin.createInitialState(makeConfig('doudizhu'));
    while (state.phase === 'drawing') {
      state = drawOneDdzCard(state);
      if (state.pendingHumanDraw) state = placeHumanDdzDraw(state, 0);
    }
    expect(state.phase).toBe('playing');
    expect(state.landlordSeat).not.toBeNull();
    expect(state.hands[state.landlordSeat!].length).toBe(33);
    expect(state.bottomCards.length).toBe(8);

    let safety = 0;
    while (!DouDizhuPlugin.isTerminal(state) && safety < 320) {
      const seat = DouDizhuPlugin.getCurrentSeat(state);
      const { move } = await solveWithGameTier('doudizhu', 'ddz-tansongchen-rhcp', state, seat);
      state = DouDizhuPlugin.applyMove(state, move);
      safety++;
    }
    expect(state.phase).toBe('round_over');
    expect(state.roundResult).not.toBeNull();

    // Explicit role preferences ('landlord' and 'peasant')
    let forceLandlord = DouDizhuPlugin.createInitialState({ ...makeConfig('doudizhu'), ddzRolePref: 'landlord' });
    while (forceLandlord.phase === 'drawing') {
      forceLandlord = drawOneDdzCard(forceLandlord);
      if (forceLandlord.pendingHumanDraw) forceLandlord = placeHumanDdzDraw(forceLandlord, 0);
    }
    expect(forceLandlord.landlordSeat).toBe(0);
    expect(forceLandlord.hands[0].length).toBe(33);

    let forcePeasant = DouDizhuPlugin.createInitialState({ ...makeConfig('doudizhu'), ddzRolePref: 'peasant' });
    while (forcePeasant.phase === 'drawing') {
      forcePeasant = drawOneDdzCard(forcePeasant);
      if (forcePeasant.pendingHumanDraw) forcePeasant = placeHumanDdzDraw(forcePeasant, 0);
    }
    expect(forcePeasant.landlordSeat).not.toBe(0);
    expect(forcePeasant.hands[0].length).toBe(25);
  });
});

describe('Bashifen (80-Points / Tractor) Rules Engine', () => {
  it('recognizes tractors, ruffing, throw validation, forced pair follow, and 抠底 multipliers', () => {
    const tractor = analyzeBashifenPlay(
      [mk('spade', 4, 0), mk('spade', 4, 1), mk('spade', 6, 0), mk('spade', 6, 1)],
      5,
      'heart',
    );
    expect(tractor.valid).toBe(true);
    expect(tractor.structureType).toBe('tractor');
    expect(tractor.tractorLen).toBe(2);

    const trumpTractor = analyzeBashifenPlay(
      [mk('heart', 8, 0), mk('heart', 8, 1), mk('heart', 9, 0), mk('heart', 9, 1)],
      5,
      'heart',
    );
    expect(canRuffLead(trumpTractor, tractor)).toBe(true);

    const leadPair = analyzeBashifenPlay([mk('club', 14, 0), mk('club', 14, 1)], 2, 'spade');
    const handWithPair = [mk('club', 7, 0), mk('club', 7, 1), mk('club', 9, 0), mk('club', 10, 0)];
    expect(isLegalBashifenFollow([mk('club', 9, 0), mk('club', 10, 0)], handWithPair, leadPair, 2, 'spade').legal).toBe(false);
    expect(isLegalBashifenFollow([mk('club', 7, 0), mk('club', 7, 1)], handWithPair, leadPair, 2, 'spade').legal).toBe(true);

    const tv = validateBashifenThrow(
      [mk('diamond', 14, 0), mk('diamond', 10, 0)],
      0,
      [[mk('diamond', 14, 0), mk('diamond', 10, 0)], [mk('diamond', 13, 0)], [], []],
      2,
      'spade',
    );
    expect(tv.succeeded).toBe(false);
    expect(tv.forcedCards[0].rank).toBe(10);

    const p0 = { seat: 0, cards: [mk('diamond', 14, 0)], analysis: analyzeBashifenPlay([mk('diamond', 14, 0)], 2, 'spade'), isRuff: false };
    const p1 = { seat: 1, cards: [mk('spade', 4, 0)], analysis: analyzeBashifenPlay([mk('spade', 4, 0)], 2, 'spade'), isRuff: true };
    const p2 = { seat: 2, cards: [mk('spade', 2, 0)], analysis: analyzeBashifenPlay([mk('spade', 2, 0)], 2, 'spade'), isRuff: true };
    const p3 = { seat: 3, cards: [mk('diamond', 3, 0)], analysis: analyzeBashifenPlay([mk('diamond', 3, 0)], 2, 'spade'), isRuff: false };
    expect(determineBashifenTrickWinner([p0, p1, p2, p3])).toBe(2);

    const single = analyzeBashifenPlay([mk('spade', 14, 0)], 2, 'heart');
    const pair = analyzeBashifenPlay([mk('spade', 14, 0), mk('spade', 14, 1)], 2, 'heart');
    expect(getBottomMultiplier(single)).toBe(2);
    expect(getBottomMultiplier(pair)).toBe(4);
    expect(getBottomMultiplier(tractor)).toBe(8);
  });

  it('plays a complete 4-player Bashifen round from 1-by-1 deal + burying to round_over', async () => {
    let state = BashifenPlugin.createInitialState(makeConfig('bashifen'));
    while (state.phase === 'drawing') {
      state = drawOneBashifenCard(state);
      if (state.pendingHumanDraw) state = placeHumanBashifenDraw(state, state.hands[0].length);
    }
    expect(state.phase).toBe('burying');
    expect(state.hands[state.bankerSeat].length).toBe(33);

    let safety = 0;
    while (!BashifenPlugin.isTerminal(state) && safety < 220) {
      const seat = BashifenPlugin.getCurrentSeat(state);
      const { move } = await solveWithGameTier('bashifen', 'bf-contest-opus5', state, seat);
      state = BashifenPlugin.applyMove(state, move);
      safety++;
    }
    expect(state.phase).toBe('round_over');
    expect(state.roundResult).not.toBeNull();
    expect(state.hands.every((h) => h.length === 0)).toBe(true);
  });
});

describe('Dynamic Win-Rate Voice Pack', () => {
  it('triggers high_win, low_win, and Cappuccino reversal voice events', () => {
    expect(evalScoreToWinProb(0)).toBe(50);
    expect(evalScoreToWinProb(200)).toBeGreaterThan(85);
    expect(evalScoreToWinProb(-200)).toBeLessThan(15);

    expect(detectWinRateVoiceEvent(65, 84)?.kind).toBe('high_win');
    expect(detectWinRateVoiceEvent(40, 18)?.kind).toBe('low_win');
    const cap = detectWinRateVoiceEvent(32, 72);
    expect(cap?.kind).toBe('cappuccino');
    expect(cap?.text).toContain('卡布奇诺');
  });
});

describe('Independent SFX/BGM Controls, Human-Like AI Delay & Time-Seeded Randomness', () => {
  it('provides all 7 Yosuga no Sora instrumental BGM tracks and decouples SFX from BGM', () => {
    const titles = YOSUGA_BGM_TRACKS.map((t) => t.title);
    expect(titles).toEqual([
      'Old Memory',
      '记忆',
      '寂静的夜',
      '祈愿',
      '笑颜的行方',
      '飞向遥远的天空',
      '愿景',
    ]);

    const prevMuted = soundEngine.isSfxMuted();
    const prevBgm = soundEngine.isBgmEnabled();

    soundEngine.setBgmEnabled(true);
    soundEngine.setMuted(true);
    expect(soundEngine.isSfxMuted()).toBe(true);
    expect(soundEngine.isBgmEnabled()).toBe(true);

    soundEngine.setMuted(false);
    soundEngine.setBgmEnabled(false);
    expect(soundEngine.isSfxMuted()).toBe(false);
    expect(soundEngine.isBgmEnabled()).toBe(false);

    soundEngine.setMuted(prevMuted);
    soundEngine.setBgmEnabled(prevBgm);
  });

  it('computes situational human-like AI think delays with natural variance and elapsed subtraction', () => {
    const gd = GuandanPlugin.createInitialState(makeConfig('guandan'));
    gd.phase = 'playing';
    gd.hands = [
      createDeck(1).slice(0, 14),
      createDeck(1).slice(14, 28),
      createDeck(1).slice(28, 42),
      createDeck(1).slice(42, 54),
    ];

    // Fixed midpoint RNG to verify situational ordering cleanly
    const midRng = () => 0.5;
    const forcedPassMs = computeHumanThinkDelayMs({
      state: gd,
      seat: 1,
      move: { type: 'pass', seat: 1, label: '不出' },
      legalMoveCount: 1,
      computeElapsedMs: 10,
      rng: midRng,
    });
    const complexLeadMs = computeHumanThinkDelayMs({
      state: gd,
      seat: 1,
      move: { type: 'play', seat: 1, cards: [gd.hands[1][0]], label: '单张' },
      legalMoveCount: 24,
      computeElapsedMs: 10,
      rng: midRng,
    });
    const bombMs = computeHumanThinkDelayMs({
      state: gd,
      seat: 1,
      move: {
        type: 'play',
        seat: 1,
        cards: gd.hands[1].slice(0, 4),
        label: '炸弹',
        meta: { combo: { type: 'bomb' } },
      },
      legalMoveCount: 12,
      computeElapsedMs: 10,
      rng: midRng,
    });
    const buryMs = computeHumanThinkDelayMs({
      state: BashifenPlugin.createInitialState(makeConfig('bashifen')),
      seat: 1,
      move: { type: 'bury', seat: 1, cards: createDeck(1).slice(0, 8), label: '扣底' },
      legalMoveCount: 1,
      computeElapsedMs: 10,
      rng: midRng,
    });

    expect(forcedPassMs).toBeLessThan(complexLeadMs);
    expect(complexLeadMs).toBeLessThan(bombMs);
    expect(bombMs).toBeLessThan(buryMs);

    // Subtracting heavy compute time reduces remaining sleep while keeping >= 120ms visual floor
    const afterSlowCompute = computeHumanThinkDelayMs({
      state: gd,
      seat: 1,
      move: { type: 'pass', seat: 1, label: '不出' },
      legalMoveCount: 1,
      computeElapsedMs: 5000,
      rng: midRng,
    });
    expect(afterSlowCompute).toBe(120);

    // Live runtime calls exhibit natural stochastic variance
    const samples = new Set(
      Array.from({ length: 16 }, () =>
        computeHumanThinkDelayMs({
          state: gd,
          seat: 1,
          move: { type: 'play', seat: 1, cards: [gd.hands[1][0]], label: '单张' },
          legalMoveCount: 10,
          computeElapsedMs: 5,
        }),
      ),
    );
    expect(samples.size).toBeGreaterThan(5);
  });

  it('produces fresh non-repeating runtime randomness seeded from live time + CSPRNG', () => {
    const seeds = new Set(Array.from({ length: 32 }, () => runtimeRandomSeed()));
    expect(seeds.size).toBe(32);

    const vals = Array.from({ length: 64 }, () => runtimeRandom());
    expect(vals.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(new Set(vals).size).toBeGreaterThan(55);
  });
});

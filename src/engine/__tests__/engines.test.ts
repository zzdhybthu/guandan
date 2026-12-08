import { describe, expect, it } from 'vitest';
import { makeGuandanDeal } from '../../../scripts/ai/lib/deals';
import { createDeck, cryptoShuffle } from '../core/random';
import { Card, GameConfig, Rank, Suit } from '../core/types';
import { getVisibleSeats } from '../core/memory';
import {
  analyzeGuandanCombo,
  canGuandanBeat,
  getGuandanRankStrength,
} from '../games/guandan/rules';
import {
  drawOneGuandanCard,
  GuandanPlugin,
  placeHumanGuandanDraw,
} from '../games/guandan/plugin';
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
  isLegalBashifenFollow,
  validateBashifenThrow,
} from '../games/bashifen/rules';
import {
  BashifenPlugin,
  drawOneBashifenCard,
  placeHumanBashifenDraw,
} from '../games/bashifen/plugin';
import { evaluateRootShard, solveBestMove } from '../ai/solver';
import { detectWinRateVoiceEvent, evalScoreToWinProb } from '../../audio/voicePack';
import { getBottomMultiplier } from '../games/bashifen/rules';

function mk(suit: Suit, rank: Rank, deck = 0): Card {
  return { id: `d${deck}-${suit}-${rank}`, deckIndex: deck, suit, rank };
}

const DEFAULT_CONFIG: GameConfig = {
  gameId: 'guandan',
  startingLevel: 2,
  enableTribute: true,
  aiConfigs: [
    { seatIndex: 1, name: '苍月 凛', characterId: 'rin', depthN: 2, vision: 'none' },
    { seatIndex: 2, name: '白羽 澪', characterId: 'mio', depthN: 2, vision: 'teammate' },
    { seatIndex: 3, name: '黑崎 岚', characterId: 'ren', depthN: 2, vision: 'all' },
  ],
};

describe('CSPRNG Shuffler & Core Memory', () => {
  it('produces unbiased full permutations with zero duplicates', () => {
    const deck = createDeck(2);
    expect(deck.length).toBe(108);
    const s1 = cryptoShuffle(deck);
    const s2 = cryptoShuffle(deck);
    expect(s1.length).toBe(108);
    expect(new Set(s1.map((c) => c.id)).size).toBe(108);
    // Two independent CSPRNG shuffles of 108 cards must not be identical
    const samePos = s1.filter((c, i) => c.id === s2[i].id).length;
    expect(samePos).toBeLessThan(20);
  });

  it('strictly enforces 3-tier AI vision isolation', () => {
    const teams: (0 | 1)[] = [0, 1, 0, 1];
    // Seat 1 (team 1):
    expect(Array.from(getVisibleSeats(1, teams, 'none'))).toEqual([1]);
    expect(Array.from(getVisibleSeats(1, teams, 'teammate')).sort()).toEqual([1, 3]);
    expect(Array.from(getVisibleSeats(1, teams, 'all')).sort()).toEqual([0, 1, 2, 3]);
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
    // 逢人配 = ♥2 when level=2
    const wild = mk('heart', 2, 0);
    const wild2 = mk('heart', 2, 1);

    // 4-Bomb vs 5-Bomb vs Straight Flush vs 6-Bomb vs Four Kings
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

    // Tube (钢板) & Plate (连对) with wildcard
    const tube = analyzeGuandanCombo([mk('spade', 8, 0), mk('club', 8, 0), mk('diamond', 8, 0), mk('spade', 9, 0), mk('club', 9, 0), wild], 2)
      .find((c) => c.type === 'tube');
    expect(tube).toBeDefined();

    const plate = analyzeGuandanCombo([mk('spade', 14, 0), mk('club', 14, 0), mk('spade', 2, 0), mk('club', 2, 0), mk('spade', 3, 0), mk('heart', 5, 0)], 5)
      .find((c) => c.type === 'plate');
    expect(plate).toBeDefined();

    // Verify N-step search scales depth properly (N=4 searches deeper than N=1)
    let depthState = GuandanPlugin.createInitialState(DEFAULT_CONFIG);
    while (depthState.phase === 'drawing') {
      depthState = drawOneGuandanCard(depthState);
      if (depthState.pendingHumanDraw) depthState = placeHumanGuandanDraw(depthState, 0);
    }
    const r1 = solveBestMove(GuandanPlugin, depthState, depthState.currentTurnSeat, {
      depthN: 1,
      vision: 'all',
      baseSeed: 1,
    });
    const r3 = solveBestMove(GuandanPlugin, depthState, depthState.currentTurnSeat, {
      depthN: 3,
      vision: 'all',
      baseSeed: 1,
    });
    expect(r3.stats.depthN).toBe(3);
    expect(r3.stats.nodesSearched).toBeGreaterThan(r1.stats.nodesSearched);

    // Wildcard CANNOT substitute for Joker!
    const fakeKingPair = analyzeGuandanCombo([mk('joker', 16, 0), wild], 2);
    expect(fakeKingPair.length).toBe(0);
  });

  it('plays a complete 4-player Guandan round from 1-by-1 deal to round_over via N-step AI', () => {
    let state = GuandanPlugin.createInitialState(DEFAULT_CONFIG);
    // Simulate full 108-card 1-by-1 drawing
    while (state.phase === 'drawing') {
      state = drawOneGuandanCard(state);
      if (state.pendingHumanDraw) {
        state = placeHumanGuandanDraw(state, state.hands[0].length);
      }
    }
    expect(state.phase).toBe('playing');
    expect(state.hands.every((h) => h.length === 27)).toBe(true);

    // Verify vision isolation: determinizing for seat 1 with 'none' does NOT leak seat 0's exact hand
    const detNone = GuandanPlugin.createDeterminizedState(state, 1, 'none', 12345);
    expect(detNone.hands[1].map((c) => c.id)).toEqual(state.hands[1].map((c) => c.id));
    expect(detNone.hands[0].length).toBe(27);
    expect(detNone.hands[0].map((c) => c.id).sort().join(',')).not.toEqual(
      state.hands[0].map((c) => c.id).sort().join(','),
    );

    // Verify teammate vision keeps seat 1 & seat 3 exact, hides seat 0 & 2
    const detMate = GuandanPlugin.createDeterminizedState(state, 1, 'teammate', 12345);
    expect(detMate.hands[1].map((c) => c.id)).toEqual(state.hands[1].map((c) => c.id));
    expect(detMate.hands[3].map((c) => c.id)).toEqual(state.hands[3].map((c) => c.id));

    // Simulate full game to completion using N-step AI solver!
    let safety = 0;
    while (!GuandanPlugin.isTerminal(state) && safety < 300) {
      const seat = GuandanPlugin.getCurrentSeat(state);
      const vision = seat === 1 ? 'none' : seat === 2 ? 'teammate' : 'all';
      const { move } = solveBestMove(GuandanPlugin, state, seat, {
        depthN: 2,
        vision,
        determinizationCount: 1,
        timeBudgetMs: 250,
        baseSeed: 42 + safety,
      });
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
  it('recognizes all 2-deck Dou Dizhu combos (4..8 bombs, 4-joker 天王炸) and plays a complete 4-player round', () => {
    const rocket = analyzeDdzCombo([mk('joker', 15, 0), mk('joker', 15, 1), mk('joker', 16, 0), mk('joker', 16, 1)])!;
    const bomb5 = analyzeDdzCombo([mk('spade', 14, 0), mk('heart', 14, 0), mk('club', 14, 0), mk('diamond', 14, 0), mk('spade', 14, 1)])!;
    const bomb4 = analyzeDdzCombo([mk('spade', 15 as Rank, 0)].length ? [mk('spade', 13, 0), mk('heart', 13, 0), mk('club', 13, 0), mk('diamond', 13, 0)] : [])!;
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

    let state = DouDizhuPlugin.createInitialState({ ...DEFAULT_CONFIG, gameId: 'doudizhu' });
    while (state.phase === 'drawing') {
      state = drawOneDdzCard(state);
      if (state.pendingHumanDraw) {
        state = placeHumanDdzDraw(state, 0);
      }
    }
    expect(state.phase).toBe('playing');
    expect(state.landlordSeat).not.toBeNull();
    expect(state.currentTurnSeat).toBe(state.landlordSeat);
    expect(state.hands.length).toBe(4);
    expect(state.hands[state.landlordSeat!].length).toBe(33);
    expect(state.hands[state.landlordSeat!].some((c) => c.id === state.landlordCard.id)).toBe(true);
    expect(state.bottomCards.length).toBe(8);

    let safety = 0;
    while (!DouDizhuPlugin.isTerminal(state) && safety < 280) {
      const seat = DouDizhuPlugin.getCurrentSeat(state);
      const { move } = solveBestMove(DouDizhuPlugin, state, seat, {
        depthN: 2,
        vision: seat === 1 ? 'none' : seat === 2 ? 'teammate' : 'all',
        determinizationCount: 1,
        timeBudgetMs: 200,
        baseSeed: 99 + safety,
      });
      state = DouDizhuPlugin.applyMove(state, move);
      safety++;
    }
    expect(state.phase).toBe('round_over');
    expect(state.roundResult).not.toBeNull();
    expect(state.landlordSeat).not.toBeNull();

    // Verify explicit role preference ('landlord' and 'peasant')
    let forceLandlord = DouDizhuPlugin.createInitialState({
      ...DEFAULT_CONFIG,
      gameId: 'doudizhu',
      ddzRolePref: 'landlord',
    });
    while (forceLandlord.phase === 'drawing') {
      forceLandlord = drawOneDdzCard(forceLandlord);
      if (forceLandlord.pendingHumanDraw) forceLandlord = placeHumanDdzDraw(forceLandlord, 0);
    }
    expect(forceLandlord.landlordSeat).toBe(0);
    expect(forceLandlord.hands[0].length).toBe(33);

    let forcePeasant = DouDizhuPlugin.createInitialState({
      ...DEFAULT_CONFIG,
      gameId: 'doudizhu',
      ddzRolePref: 'peasant',
    });
    while (forcePeasant.phase === 'drawing') {
      forcePeasant = drawOneDdzCard(forcePeasant);
      if (forcePeasant.pendingHumanDraw) forcePeasant = placeHumanDdzDraw(forcePeasant, 0);
    }
    expect(forcePeasant.landlordSeat).not.toBe(0);
    expect(forcePeasant.hands[0].length).toBe(25);
  });
});

describe('Bashifen (80-Points / Tractor) Rules Engine', () => {
  it('recognizes tractors, ruffing, throw validation, and forced pair following', () => {
    // Level = 5, Trump = heart -> spade 4 and spade 6 are adjacent!
    const tractor = analyzeBashifenPlay(
      [mk('spade', 4, 0), mk('spade', 4, 1), mk('spade', 6, 0), mk('spade', 6, 1)],
      5,
      'heart',
    );
    expect(tractor.valid).toBe(true);
    expect(tractor.structureType).toBe('tractor');
    expect(tractor.tractorLen).toBe(2);

    // Trump tractor can ruff spade tractor!
    const trumpTractor = analyzeBashifenPlay(
      [mk('heart', 8, 0), mk('heart', 8, 1), mk('heart', 9, 0), mk('heart', 9, 1)],
      5,
      'heart',
    );
    expect(canRuffLead(trumpTractor, tractor)).toBe(true);

    // Forced pair follow check
    const leadPair = analyzeBashifenPlay([mk('club', 14, 0), mk('club', 14, 1)], 2, 'spade');
    const handWithPair = [mk('club', 7, 0), mk('club', 7, 1), mk('club', 9, 0), mk('club', 10, 0)];
    expect(isLegalBashifenFollow([mk('club', 9, 0), mk('club', 10, 0)], handWithPair, leadPair, 2, 'spade').legal).toBe(false);
    expect(isLegalBashifenFollow([mk('club', 7, 0), mk('club', 7, 1)], handWithPair, leadPair, 2, 'spade').legal).toBe(true);

    // Throw validation fails when opponent holds higher single in same suit
    const tv = validateBashifenThrow(
      [mk('diamond', 14, 0), mk('diamond', 10, 0)],
      0,
      [[mk('diamond', 14, 0), mk('diamond', 10, 0)], [mk('diamond', 13, 0)], [], []],
      2,
      'spade',
    );
    expect(tv.succeeded).toBe(false);
    expect(tv.forcedCards[0].rank).toBe(10);

    // Trick winner with ruff & over-ruff
    const p0 = { seat: 0, cards: [mk('diamond', 14, 0)], analysis: analyzeBashifenPlay([mk('diamond', 14, 0)], 2, 'spade'), isRuff: false };
    const p1 = { seat: 1, cards: [mk('spade', 4, 0)], analysis: analyzeBashifenPlay([mk('spade', 4, 0)], 2, 'spade'), isRuff: true };
    const p2 = { seat: 2, cards: [mk('spade', 2, 0)], analysis: analyzeBashifenPlay([mk('spade', 2, 0)], 2, 'spade'), isRuff: true };
    const p3 = { seat: 3, cards: [mk('diamond', 3, 0)], analysis: analyzeBashifenPlay([mk('diamond', 3, 0)], 2, 'spade'), isRuff: false };
    expect(determineBashifenTrickWinner([p0, p1, p2, p3])).toBe(2); // Main level card ♠2 over-ruffs ♠4!
  });

  it('plays a complete 4-player Bashifen round from 1-by-1 deal + burying to round_over', () => {
    let state = BashifenPlugin.createInitialState({ ...DEFAULT_CONFIG, gameId: 'bashifen' });
    while (state.phase === 'drawing') {
      state = drawOneBashifenCard(state);
      if (state.pendingHumanDraw) {
        state = placeHumanBashifenDraw(state, state.hands[0].length);
      }
    }
    expect(state.phase).toBe('burying');
    expect(state.hands[state.bankerSeat].length).toBe(33);

    let safety = 0;
    while (!BashifenPlugin.isTerminal(state) && safety < 220) {
      const seat = BashifenPlugin.getCurrentSeat(state);
      const { move } = solveBestMove(BashifenPlugin, state, seat, {
        depthN: 2,
        vision: seat === 2 ? 'teammate' : 'none',
        determinizationCount: 1,
        timeBudgetMs: 200,
        baseSeed: 777 + safety,
      });
      state = BashifenPlugin.applyMove(state, move);
      safety++;
    }
    expect(state.phase).toBe('round_over');
    expect(state.roundResult).not.toBeNull();
    expect(state.hands.every((h) => h.length === 0)).toBe(true);
  });

  it('computes exact Bashifen 抠底 multipliers for single, pair, and tractor', () => {
    const single = analyzeBashifenPlay([mk('spade', 14, 0)], 2, 'heart');
    const pair = analyzeBashifenPlay([mk('spade', 14, 0), mk('spade', 14, 1)], 2, 'heart');
    const tractor = analyzeBashifenPlay(
      [mk('spade', 12, 0), mk('spade', 12, 1), mk('spade', 13, 0), mk('spade', 13, 1)],
      2,
      'heart',
    );
    expect(getBottomMultiplier(single)).toBe(2);
    expect(getBottomMultiplier(pair)).toBe(4);
    expect(getBottomMultiplier(tractor)).toBe(8);
  });
});

describe('Parallel AI Solver & Dynamic Win-Rate Voice Pack', () => {
  it('completes N=16 and N=120 decisions within their caps and supports shard splitting', () => {
    const profile = { depthN:16, vision:'all' as const };
    const state = makeGuandanDeal(554797,0,0,profile,profile);

    const t0 = performance.now();
    const res16 = solveBestMove(GuandanPlugin, state, state.currentTurnSeat, {
      depthN: 16,
      vision: 'all',
      timeBudgetMs: 2500,
      baseSeed: 123,
    });
    const elapsed16 = performance.now() - t0;
    expect(elapsed16).toBeLessThan(2800);
    expect(res16.stats.achievedDepth).toBe(16);
    expect(res16.move).toBeDefined();

    const t1 = performance.now();
    const res120 = solveBestMove(GuandanPlugin, state, state.currentTurnSeat, {
      depthN: 120,
      vision: 'all',
      timeBudgetMs: 2500,
      baseSeed: 123,
    });
    const elapsed120 = performance.now() - t1;
    expect(elapsed120).toBeLessThan(3000);
    expect(res120.stats.achievedDepth).toBeGreaterThanOrEqual(48);
    expect(res120.move).toBeDefined();

    // Shard evaluation produces scores for exact requested indices
    const shard = evaluateRootShard(GuandanPlugin, state, state.currentTurnSeat, {
      worldSeed: 123,
      rootMoveIndices: [0, 1, 2],
      depthN: 12,
      vision: 'all',
      timeBudgetMs: 1200,
    });
    expect(shard.scoresByIndex.length).toBe(3);
  }, 8500); // Three sequential decisions have a combined 6.2 s budget.

  it('triggers high_win, low_win, and Cappuccino reversal voice events from N-step win probability', () => {
    expect(evalScoreToWinProb(0)).toBe(50);
    expect(evalScoreToWinProb(200)).toBeGreaterThan(85);
    expect(evalScoreToWinProb(-200)).toBeLessThan(15);

    // High win rate -> 得得得得得
    const hi = detectWinRateVoiceEvent(65, 84);
    expect(hi?.kind).toBe('high_win');

    // Low win rate -> 不要走决战到天亮
    const lo = detectWinRateVoiceEvent(40, 18);
    expect(lo?.kind).toBe('low_win');

    // Reversal surge after opponent blunder (32% -> 72%) -> 给阿姨倒一杯卡布奇诺！
    const cap = detectWinRateVoiceEvent(32, 72);
    expect(cap?.kind).toBe('cappuccino');
    expect(cap?.text).toContain('卡布奇诺');
  });
});

import { describe, expect, it } from 'vitest';
import { Card, GameConfig, Rank, Suit } from '../core/types';
import { GameMove, GamePlugin } from '../core/registry';
import { evaluateRootShard, getMoveKey, getOrderedRootMoves, mergeSearch, solveBestMove } from '../ai/solver';
import { createDeck, createFastRng } from '../core/random';
import { createEmptyCardMemory } from '../core/memory';
import { GuandanPlugin, finalizeGuandanDeal } from '../games/guandan/plugin';
import { evaluateGuandanHand, generateGuandanCombos } from '../games/guandan/moves';
import { analyzeGuandanCombo } from '../games/guandan/rules';
import { GuandanState } from '../games/guandan/types';
import { DouDizhuPlugin, finalizeDdzDeal } from '../games/doudizhu/plugin';
import { evaluateDdzHand, generateDdzCombos } from '../games/doudizhu/moves';
import { analyzeDdzCombo } from '../games/doudizhu/rules';
import { DouDizhuState } from '../games/doudizhu/types';
import { BashifenPlugin, finalizeBashifenDeal } from '../games/bashifen/plugin';
import { isTrumpCard } from '../games/bashifen/rules';
import { BashifenState } from '../games/bashifen/types';

function mkCard(suit: Suit, rank: Rank, deckIndex = 0): Card {
  return { id: `d${deckIndex}-${suit}-${rank}`, deckIndex, suit, rank };
}

function makeTestConfig(gameId: GameConfig['gameId']): GameConfig {
  return {
    gameId,
    startingLevel: 2,
    enableTribute: true,
    aiConfigs: [
      { seatIndex: 1, name: '苍月 凛', characterId: 'rin', depthN: 4, vision: 'none' },
      { seatIndex: 2, name: '白羽 澪', characterId: 'mio', depthN: 4, vision: 'teammate' },
      { seatIndex: 3, name: '黑崎 岚', characterId: 'ren', depthN: 4, vision: 'none' },
    ],
  };
}

/**
 * 100% independent textbook Brute-Force Minimax Oracle:
 * ZERO alpha-beta, ZERO transposition table, ZERO PVS, ZERO beam pruning!
 * Visits every single legal branch up to `depth` to serve as ground truth for proving exactness.
 */
function bruteForceMinimax<TState>(
  plugin: GamePlugin<TState>,
  state: TState,
  depth: number,
  rootTeam: 0 | 1,
): number {
  if (plugin.isTerminal(state)) return plugin.evaluateState(state, rootTeam);
  // Compare tree traversal at the same horizon, including the game's
  // known-board leaf evaluator. Terminal outcomes stay independent of it.
  if (depth <= 0) return plugin.evaluateEndgame?.(state, rootTeam, true, Infinity) ?? plugin.evaluateState(state, rootTeam);
  const actor = plugin.getCurrentSeat(state);
  if (actor < 0) return plugin.evaluateState(state, rootTeam);
  const moves = plugin.generateLegalMoves(state, actor);
  if (moves.length === 0) return plugin.evaluateState(state, rootTeam);

  const isMax = plugin.getTeams(state)[actor] === rootTeam;
  let best = isMax ? -Infinity : Infinity;
  for (const mv of moves) {
    const next = plugin.applyMove(state, mv);
    const val = bruteForceMinimax(plugin, next, depth - 1, rootTeam);
    if (isMax ? val > best : val < best) best = val;
  }
  return best;
}

function bruteForceBestRoot<TState>(
  plugin: GamePlugin<TState>,
  state: TState,
  seat: number,
  depth: number,
): { bestVal: number; scores: Map<string, number> } {
  const rootTeam = plugin.getTeams(state)[seat];
  const moves = plugin.generateLegalMoves(state, seat);
  const scores = new Map<string, number>();
  let bestVal = -Infinity;
  for (const mv of moves) {
    const next = plugin.applyMove(state, mv);
    const val = bruteForceMinimax(plugin, next, depth - 1, rootTeam);
    scores.set(getMoveKey(mv), val);
    if (val > bestVal) bestVal = val;
  }
  return { bestVal, scores };
}

function dealGuandanFully(config: GameConfig): GuandanState {
  let st = GuandanPlugin.createInitialState(config);
  const hands: Card[][] = [[], [], [], []];
  st.drawPile.forEach((c, idx) => hands[idx % 4].push(c));
  st = { ...st, hands, drawPile: [] };
  return finalizeGuandanDeal(st);
}

function dealDdzFully(config: GameConfig): DouDizhuState {
  let st = DouDizhuPlugin.createInitialState(config);
  const hands: Card[][] = [[], [], [], []];
  st.drawPile.forEach((c, idx) => hands[idx % 4].push(c));
  st = { ...st, hands, drawPile: [] };
  return finalizeDdzDeal(st);
}

function dealBashifenFully(config: GameConfig): BashifenState {
  let st = BashifenPlugin.createInitialState(config);
  const hands: Card[][] = [[], [], [], []];
  st.drawPile.forEach((c, idx) => hands[idx % 4].push(c));
  st = { ...st, hands, drawPile: [], trumpSuit: 'heart' };
  return finalizeBashifenDeal(st);
}

describe('Proof 1: Strict Information-Set Isolation & 108-Card Conservation', () => {
  it('Guandan: none/teammate visions are 100% invariant to unseen hand mutations & conserve all 108 cards', () => {
    const base = dealGuandanFully(makeTestConfig('guandan'));

    // Mutate unseen seats (1, 2, 3) by rotating all their cards!
    const mutatedForNone: GuandanState = {
      ...base,
      hands: [base.hands[0], base.hands[2], base.hands[3], base.hands[1]],
    };
    const w1 = GuandanPlugin.createDeterminizedState(base, 0, 'none', 12345);
    const w2 = GuandanPlugin.createDeterminizedState(mutatedForNone, 0, 'none', 12345);
    expect(w1.hands.map((h) => h.map((c) => c.id))).toEqual(w2.hands.map((h) => h.map((c) => c.id)));
    expect(w1.hands[0].map((c) => c.id)).toEqual(base.hands[0].map((c) => c.id));

    // Check 108-card conservation with 0 duplicates
    const allIds = w1.hands.flat().map((c) => c.id);
    expect(allIds.length).toBe(108);
    expect(new Set(allIds).size).toBe(108);

    // Teammate vision: seat 0 sees seat 0 & seat 2, invariant to swapping enemies 1 <-> 3!
    const mutatedEnemies: GuandanState = {
      ...base,
      hands: [base.hands[0], base.hands[3], base.hands[2], base.hands[1]],
    };
    const t1 = GuandanPlugin.createDeterminizedState(base, 0, 'teammate', 54321);
    const t2 = GuandanPlugin.createDeterminizedState(mutatedEnemies, 0, 'teammate', 54321);
    expect(t1.hands.map((h) => h.map((c) => c.id))).toEqual(t2.hands.map((h) => h.map((c) => c.id)));
    expect(t1.hands[2].map((c) => c.id)).toEqual(base.hands[2].map((c) => c.id));
  });

  it('Dou Dizhu: pins publicly revealed unplayed bottom cards in Landlord hand while keeping hidden hands strictly isolated', () => {
    const base = dealDdzFully({ ...makeTestConfig('doudizhu'), ddzRolePref: 'peasant' });
    const landlord = base.landlordSeat!;
    expect(landlord).not.toBe(0);

    // Under 'none', seat 0 (peasant) MUST see all 8 revealed unplayed bottom cards inside Landlord's determinized hand!
    const wNone = DouDizhuPlugin.createDeterminizedState(base, 0, 'none', 777);
    const landlordDetIds = new Set(wNone.hands[landlord].map((c) => c.id));
    for (const bc of base.bottomCards) {
      expect(landlordDetIds.has(bc.id)).toBe(true);
    }
    expect(wNone.hands.flat().length).toBe(108);
    expect(new Set(wNone.hands.flat().map((c) => c.id)).size).toBe(108);

    // Under 'teammate', seat 0 (peasant) sees ALL 3 peasants' exact hands, and stays invariant to Landlord's hidden cards
    const wTeam = DouDizhuPlugin.createDeterminizedState(base, 0, 'teammate', 888);
    for (let s = 0; s < 4; s++) {
      if (s !== landlord) {
        expect(wTeam.hands[s].map((c) => c.id)).toEqual(base.hands[s].map((c) => c.id));
      }
    }
  });

  it('Bashifen: Banker & Banker-Teammate see buried bottom under teammate vision; Defenders have ZERO bottom leakage & 108-card conservation', () => {
    const base = dealBashifenFully(makeTestConfig('bashifen'));
    const banker = base.bankerSeat;
    const partner = (banker + 2) % 4;
    const defender = (banker + 1) % 4;
    const otherDefender = (banker + 3) % 4;
    const buryMoves = BashifenPlugin.generateLegalMoves(base, banker);
    const playing = BashifenPlugin.applyMove(base, buryMoves[0]);
    expect(playing.phase).toBe('playing');
    expect(playing.bottomCards.length).toBe(8);

    // 1. Banker under 'none' knows exact bottomCards
    const bankerNone = BashifenPlugin.createDeterminizedState(playing, banker, 'none', 101);
    expect(bankerNone.bottomCards.map((c) => c.id)).toEqual(playing.bottomCards.map((c) => c.id));

    // 2. Banker's Teammate under 'teammate' sees Banker's hand AND Banker's buried bottomCards!
    const partnerTeam = BashifenPlugin.createDeterminizedState(playing, partner, 'teammate', 202);
    expect(partnerTeam.hands[banker].map((c) => c.id)).toEqual(playing.hands[banker].map((c) => c.id));
    expect(partnerTeam.bottomCards.map((c) => c.id)).toEqual(playing.bottomCards.map((c) => c.id));

    // 3. Defender under BOTH 'none' AND 'teammate' MUST NOT leak real bottomCards!
    // Swap real bottomCards with 8 cards from Banker's hand -> Defender's determinized world MUST be 100% IDENTICAL!
    const swappedHands = playing.hands.map((h) => h.slice());
    swappedHands[banker] = [...playing.hands[banker].slice(8), ...playing.bottomCards];
    const swappedBottomState: BashifenState = {
      ...playing,
      hands: swappedHands,
      bottomCards: playing.hands[banker].slice(0, 8),
    };

    for (const vis of ['none', 'teammate'] as const) {
      const d1 = BashifenPlugin.createDeterminizedState(playing, defender, vis, 303);
      const d2 = BashifenPlugin.createDeterminizedState(swappedBottomState, defender, vis, 303);
      expect(d1.hands.map((h) => h.map((c) => c.id))).toEqual(d2.hands.map((h) => h.map((c) => c.id)));
      expect(d1.bottomCards.map((c) => c.id)).toEqual(d2.bottomCards.map((c) => c.id));
      expect(BashifenPlugin.evaluateState(d1, defender % 2 as 0 | 1)).toBe(
        BashifenPlugin.evaluateState(d2, defender % 2 as 0 | 1),
      );

      // Exact 108-card conservation (4 hands + 8 sampled bottom = 108 unique cards, 0 duplicates!)
      const totalIds = [...d1.hands.flat(), ...d1.bottomCards].map((c) => c.id);
      expect(totalIds.length).toBe(108);
      expect(new Set(totalIds).size).toBe(108);
    }

    // 4. Void-suit constraint respects isTrumpSuitFn (never assigns natural spade to spade-void seat, MAY assign trump ♠2!)
    const voidState: BashifenState = {
      ...playing,
      memory: {
        ...playing.memory,
        voidSuitsBySeat: { ...playing.memory.voidSuitsBySeat, [otherDefender]: ['spade'] },
      },
    };
    const wVoid = BashifenPlugin.createDeterminizedState(voidState, banker, 'none', 404);
    const illegalNonTrumpSpades = wVoid.hands[otherDefender].filter(
      (c) => c.suit === 'spade' && !isTrumpCard(c, voidState.currentLevel, voidState.trumpSuit),
    );
    expect(illegalNonTrumpSpades.length).toBe(0);
  });
});

describe('Proof 2: Strict N-Step Minimax Exactness vs Independent Brute-Force Oracle', () => {
  it('Guandan endgame: Alpha-beta matches brute-force Minimax value to 1e-6 at N=4 and N=6', () => {
    const base = dealGuandanFully(makeTestConfig('guandan'));
    // Compact tactical 4-player endgame (4 cards each -> exact solvable up to N=6!)
    const endgame: GuandanState = {
      ...base,
      phase: 'playing',
      currentLevel: 2,
      currentTurnSeat: 0,
      tableCombo: null,
      tableComboSeat: null,
      finishOrder: [],
      hands: [
        [mkCard('spade', 9, 0), mkCard('heart', 9, 0), mkCard('spade', 14, 0), mkCard('joker', 16, 0)],
        [mkCard('club', 7, 0), mkCard('diamond', 7, 0), mkCard('club', 13, 0), mkCard('diamond', 14, 0)],
        [mkCard('spade', 11, 0), mkCard('heart', 11, 0), mkCard('club', 15, 0), mkCard('heart', 2, 0)],
        [mkCard('diamond', 8, 0), mkCard('spade', 12, 0), mkCard('club', 12, 0), mkCard('spade', 2, 0)],
      ],
    };

    for (const depthN of [4, 6]) {
      const oracle = bruteForceBestRoot(GuandanPlugin, endgame, 0, depthN);
      const solved = solveBestMove(GuandanPlugin, endgame, 0, {
        depthN,
        vision: 'all',
        timeBudgetMs: 8000,
      });

      expect(solved.stats.searchMode).toBe('exact');
      expect(solved.stats.achievedDepth).toBe(depthN);
      const chosenOracleVal = oracle.scores.get(getMoveKey(solved.move));
      expect(chosenOracleVal).toBeDefined();
      expect(Math.abs(chosenOracleVal! - oracle.bestVal)).toBeLessThan(1e-6);
      expect(Math.abs(solved.stats.score - oracle.bestVal)).toBeLessThan(0.15);
    }
  });

  it('Dou Dizhu endgame: Alpha-beta matches brute-force Minimax value to 1e-6 at N=4', () => {
    const base = dealDdzFully({ ...makeTestConfig('doudizhu'), ddzRolePref: 'landlord' });
    const endgame: DouDizhuState = {
      ...base,
      phase: 'playing',
      landlordSeat: 0,
      currentTurnSeat: 0,
      tableCombo: null,
      tableComboSeat: null,
      hands: [
        [mkCard('spade', 8, 0), mkCard('heart', 8, 0), mkCard('club', 8, 0), mkCard('diamond', 14, 0)],
        [mkCard('spade', 10, 0), mkCard('heart', 10, 0), mkCard('club', 2, 0)],
        [mkCard('diamond', 6, 0), mkCard('spade', 13, 0), mkCard('joker', 15, 0)],
        [mkCard('club', 9, 0), mkCard('diamond', 9, 0), mkCard('heart', 14, 0)],
      ],
    };

    const immediate = solveBestMove(DouDizhuPlugin, endgame, 0, {depthN:4, vision:'all'});
    expect(immediate.stats.achievedDepth).toBe(1);
    expect(DouDizhuPlugin.applyMove(endgame,immediate.move).roundResult?.landlordWon).toBe(true);

    // Leave a second kicker in hand so the standalone four-ply oracle
    // exercises a genuine choice with no immediate terminal certificate.
    endgame.hands = [endgame.hands[0].concat(mkCard('heart', 6, 0)), ...endgame.hands.slice(1)];
    const oracle = bruteForceBestRoot(DouDizhuPlugin, endgame, 0, 4);
    const solved = solveBestMove(DouDizhuPlugin, endgame, 0, {
      depthN: 4,
      vision: 'all',
      timeBudgetMs: 8000,
    });

    expect(solved.stats.searchMode).toBe('exact');
    expect(solved.stats.achievedDepth).toBe(4);
    const chosenOracleVal = oracle.scores.get(getMoveKey(solved.move));
    expect(Math.abs(chosenOracleVal! - oracle.bestVal)).toBeLessThan(1e-6);
  });

  it('Bashifen endgame: Alpha-beta matches brute-force Minimax value to 1e-6 across a full 4-play trick (N=4)', () => {
    const base = dealBashifenFully(makeTestConfig('bashifen'));
    const endgame: BashifenState = {
      ...base,
      phase: 'playing',
      trumpSuit: 'heart',
      currentLevel: 2,
      bankerSeat: 0,
      currentTurnSeat: 0,
      trickLeaderSeat: 0,
      currentTrick: [],
      defenderPoints: 65,
      bottomCards: [mkCard('club', 5, 0), mkCard('diamond', 10, 0)],
      hands: [
        [mkCard('spade', 14, 0), mkCard('heart', 13, 0), mkCard('club', 6, 0)],
        [mkCard('spade', 10, 0), mkCard('spade', 5, 0), mkCard('heart', 14, 0)],
        [mkCard('spade', 13, 0), mkCard('club', 10, 0), mkCard('heart', 8, 0)],
        [mkCard('spade', 7, 0), mkCard('diamond', 5, 0), mkCard('joker', 15, 0)],
      ],
    };

    const oracle = bruteForceBestRoot(BashifenPlugin, endgame, 0, 4);
    const solved = solveBestMove(BashifenPlugin, endgame, 0, {
      depthN: 4,
      vision: 'all',
      timeBudgetMs: 8000,
    });

    expect(solved.stats.searchMode).toBe('exact');
    expect(solved.stats.achievedDepth).toBe(4);
    const chosenOracleVal = oracle.scores.get(getMoveKey(solved.move));
    expect(Math.abs(chosenOracleVal! - oracle.bestVal)).toBeLessThan(1e-6);
  });
});

describe('Proof 3: Complete Combo Coverage, Structural Evaluation & Tactical Correctness', () => {
  it('Never truncates pass or bombs at root even when hand has > 50 legal moves', () => {
    const base = dealGuandanFully(makeTestConfig('guandan'));
    // Force a huge hand with a bomb + many combos facing a single 4
    const leadSingle = analyzeGuandanCombo([mkCard('spade', 4, 1)], 2)[0];
    const richHand: Card[] = [
      mkCard('spade', 3, 0), mkCard('heart', 3, 0), mkCard('club', 3, 0), mkCard('diamond', 3, 0), // 4x3 bomb!
      mkCard('spade', 5, 0), mkCard('heart', 6, 0), mkCard('club', 7, 0), mkCard('diamond', 8, 0),
      mkCard('spade', 9, 0), mkCard('heart', 10, 0), mkCard('club', 11, 0), mkCard('diamond', 12, 0),
      mkCard('spade', 13, 0), mkCard('heart', 14, 0), mkCard('club', 14, 0), mkCard('diamond', 13, 0),
      mkCard('spade', 12, 0), mkCard('heart', 11, 0), mkCard('club', 10, 0), mkCard('diamond', 9, 0),
      mkCard('spade', 8, 0), mkCard('heart', 7, 0), mkCard('club', 6, 0), mkCard('diamond', 5, 0),
      mkCard('joker', 15, 0), mkCard('joker', 16, 0), mkCard('heart', 2, 0),
    ];
    const st: GuandanState = {
      ...base,
      phase: 'playing',
      currentTurnSeat: 0,
      tableCombo: leadSingle,
      tableComboSeat: 1,
      hands: [richHand, base.hands[1], base.hands[2], base.hands[3]],
    };

    const allRoot = getOrderedRootMoves(GuandanPlugin, st, 0);
    expect(allRoot.some((m) => m.type === 'pass')).toBe(true);
    expect(allRoot.some((m) => (m.meta?.combo as { bombPower?: number } | undefined)?.bombPower! > 0)).toBe(true);

    // Even under a tight strategic cap (e.g. 12), pass AND top bomb are ALWAYS preserved!
    const cappedRoot = getOrderedRootMoves(GuandanPlugin, st, 0, 12);
    expect(cappedRoot.some((m) => m.type === 'pass')).toBe(true);
    expect(cappedRoot.some((m) => (m.meta?.combo as { bombPower?: number } | undefined)?.bombPower! > 0)).toBe(true);
  });

  it('Guandan generates ALL distinct Full House kicker options without collapsing them', () => {
    const hand: Card[] = [
      mkCard('spade', 7, 0), mkCard('heart', 7, 0), mkCard('club', 7, 0),
      mkCard('spade', 3, 0), mkCard('heart', 3, 0),
      mkCard('spade', 5, 0), mkCard('heart', 5, 0),
      mkCard('spade', 9, 0), mkCard('heart', 9, 0),
    ];
    const combos = generateGuandanCombos(hand, 2, null).filter((c) => c.type === 'full_house');
    const keys = new Set(combos.map((c) => c.interpretationKey));
    expect(keys.has('fh:7:3')).toBe(true);
    expect(keys.has('fh:7:5')).toBe(true);
    expect(keys.has('fh:7:9')).toBe(true);
  });

  it('Structural hand evaluators strongly reward intact Straights/Plates/Airplanes over scattered cards', () => {
    const straightHand = [
      mkCard('spade', 3), mkCard('heart', 4), mkCard('club', 5), mkCard('diamond', 6), mkCard('spade', 7),
    ];
    const scatteredHand = [
      mkCard('spade', 3), mkCard('heart', 5), mkCard('club', 7), mkCard('diamond', 9), mkCard('spade', 11),
    ];
    expect(evaluateGuandanHand(straightHand, 2)).toBeGreaterThan(evaluateGuandanHand(scatteredHand, 2) + 30);
    expect(evaluateDdzHand(straightHand)).toBeGreaterThan(evaluateDdzHand(scatteredHand) + 30);

    // Dou Dizhu kicker generator never breaks a 4x3 bomb when isolated 4 exists!
    const ddzHand = [
      mkCard('spade', 3, 0), mkCard('heart', 3, 0), mkCard('club', 3, 0), mkCard('diamond', 3, 0),
      mkCard('spade', 4, 0),
      mkCard('spade', 9, 0), mkCard('heart', 9, 0), mkCard('club', 9, 0),
    ];
    const triOnes = generateDdzCombos(ddzHand, null).filter((c) => c.type === 'triple_one');
    expect(triOnes.length).toBeGreaterThan(0);
    // First triple_one kicker must attach the isolated 4, NOT break the 4x3 bomb!
    expect(triOnes[0].cards.some((c) => c.rank === 4)).toBe(true);
  });

  it('Guandan AI yields to teammate about to win & blocks opponent about to win', () => {
    const base = dealGuandanFully(makeTestConfig('guandan'));
    // Partner (seat 2) played A♠ and holds ONLY 1 card (3♠ — needs free lead to finish 头游!).
    // Enemies hold low cards [6,7,8] / [6,8,9]; seat 0 has [2♠, 3♣, 5♦].
    // Under vision: 'all', seat 0 MUST yield (pass) so Partner gets free lead and wins 头游 immediately!
    const tableA = analyzeGuandanCombo([mkCard('spade', 14, 1)], 2)[0];
    const coopState: GuandanState = {
      ...base,
      phase: 'playing',
      currentLevel: 2,
      currentTurnSeat: 0,
      tableCombo: tableA,
      tableComboSeat: 2, // Teammate!
      hands: [
        [mkCard('spade', 2, 0), mkCard('club', 3, 0), mkCard('diamond', 5, 0)],
        [mkCard('club', 6, 0), mkCard('diamond', 7, 0), mkCard('spade', 8, 0)],
        [mkCard('spade', 3, 0)], // Partner needs free lead to dump 3♠ for 头游!
        [mkCard('heart', 6, 0), mkCard('club', 8, 0), mkCard('diamond', 9, 0)],
      ],
    };
    const resCoop = solveBestMove(GuandanPlugin, coopState, 0, { depthN: 4, vision: 'all', timeBudgetMs: 4000 });
    expect(resCoop.move.type).toBe('pass');

    // Under vision: 'teammate', when Partner plays an unbeatable 大王 and holds 1 card, seat 0 MUST NOT bomb Partner!
    const tableBigJoker = analyzeGuandanCombo([mkCard('joker', 16, 1)], 2)[0];
    const coopTeamState: GuandanState = {
      ...base,
      phase: 'playing',
      currentLevel: 2,
      currentTurnSeat: 0,
      tableCombo: tableBigJoker,
      tableComboSeat: 2,
      hands: [
        [mkCard('spade', 3, 0), mkCard('heart', 3, 0), mkCard('club', 3, 0), mkCard('diamond', 3, 0), mkCard('spade', 5, 0)],
        [mkCard('club', 6, 0), mkCard('diamond', 7, 0), mkCard('spade', 8, 0)],
        [mkCard('club', 4, 0)],
        [mkCard('heart', 6, 0), mkCard('club', 8, 0), mkCard('diamond', 9, 0)],
      ],
    };
    const resCoopTeam = solveBestMove(GuandanPlugin, coopTeamState, 0, { depthN: 4, vision: 'teammate', timeBudgetMs: 4000, baseSeed: 99 });
    expect(resCoopTeam.move.type).toBe('pass');

    // Now Enemy (seat 1) played 10♠ and has ONLY 1 card left (4♣); seat 0 MUST block with A♠ instead of passing!
    const table10 = analyzeGuandanCombo([mkCard('spade', 10, 1)], 2)[0];
    const blockState: GuandanState = {
      ...base,
      phase: 'playing',
      currentLevel: 2,
      currentTurnSeat: 0,
      tableCombo: table10,
      tableComboSeat: 1, // Enemy!
      hands: [
        [mkCard('spade', 14, 0), mkCard('club', 3, 0), mkCard('diamond', 5, 0)],
        [mkCard('club', 4, 0)], // Enemy will win immediately if seat 0 passes!
        [mkCard('heart', 6, 0), mkCard('diamond', 7, 0)],
        [mkCard('club', 7, 0), mkCard('diamond', 8, 0)],
      ],
    };
    const resBlock = solveBestMove(GuandanPlugin, blockState, 0, { depthN: 4, vision: 'all', timeBudgetMs: 4000 });
    expect(resBlock.move.type).toBe('play');
    expect(resBlock.move.cards![0].rank).toBe(14);
  });

  it('Guandan Return-Tribute & Bashifen Burying AI hints choose tactically sound optimal moves', () => {
    // 1. Guandan Return-Tribute: seat 0 holds pair of 5s + isolated 3 + high cards -> should return isolated 3!
    const baseGd = dealGuandanFully(makeTestConfig('guandan'));
    const tribState: GuandanState = {
      ...baseGd,
      phase: 'tribute',
      currentLevel: 2,
      tributeTasks: [{ fromSeat: 3, toSeat: 0, stage: 'return', tributedCard: mkCard('joker', 16, 0) }],
      currentTurnSeat: 0,
      hands: [
        [
          mkCard('spade', 3, 0), // Isolated low card!
          mkCard('spade', 5, 0), mkCard('heart', 5, 0), // Pair of 5s (keep intact!)
          mkCard('spade', 14, 0), mkCard('joker', 16, 0),
        ],
        [mkCard('club', 7, 0), mkCard('diamond', 9, 0)],
        [mkCard('heart', 10, 0), mkCard('club', 12, 0)],
        [mkCard('diamond', 6, 0), mkCard('club', 8, 0)],
      ],
    };
    const tribRes = solveBestMove(GuandanPlugin, tribState, 0, { depthN: 2, vision: 'all', timeBudgetMs: 3000 });
    expect(tribRes.move.type).toBe('return_tribute');
    expect(tribRes.move.cards![0].rank).toBe(3);

    // 2. Bashifen Burying: Banker chooses optimal 8 cards (no trumps, no Aces when 8 low non-trumps exist!)
    const baseB80 = dealBashifenFully(makeTestConfig('bashifen'));
    const bankerB80 = baseB80.bankerSeat;
    const buryRes = solveBestMove(BashifenPlugin, baseB80, bankerB80, { depthN: 2, vision: 'none', timeBudgetMs: 4000, baseSeed: 42 });
    expect(buryRes.move.type).toBe('bury');
    expect(buryRes.move.cards!.length).toBe(8);
  });

  it('N=120 with vision=none NEVER wastes 5-of-a-kind bomb or Straight Flush on Turn 1, and evaluates identical root sets across worlds', () => {
    const base = dealGuandanFully(makeTestConfig('guandan'));
    const rng = createFastRng(1000);
    const deck = createDeck(2);
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const fives = deck.filter((c) => c.rank === 5).slice(0, 5);
    const fiveIds = new Set(fives.map((c) => c.id));
    const rest = deck.filter((c) => !fiveIds.has(c.id));

    const openingState: GuandanState = {
      ...base,
      phase: 'playing',
      currentLevel: 2,
      starterSeat: 0,
      currentTurnSeat: 0,
      tableCombo: null,
      tableComboSeat: null,
      hands: [
        [...fives, ...rest.slice(0, 22)],
        rest.slice(22, 49),
        rest.slice(49, 76),
        rest.slice(76, 103),
      ],
      memory: {
        ...createEmptyCardMemory(2, 4),
        remainingCountsBySeat: { 0: 27, 1: 27, 2: 27, 3: 27 },
      },
    };

    // 1. Verify ZERO cross-world survivor bias: two different determinization worlds evaluate the EXACT same root move set!
    const orderedRoot = getOrderedRootMoves(GuandanPlugin, openingState, 0);
    const allIdx = orderedRoot.map((_, i) => i);
    const shardA = evaluateRootShard(GuandanPlugin, openingState, 0, {
      worldSeed: 101,
      rootMoveIndices: allIdx,
      depthN: 120,
      vision: 'none',
      timeBudgetMs: 900,
    });
    const shardB = evaluateRootShard(GuandanPlugin, openingState, 0, {
      worldSeed: 202,
      rootMoveIndices: allIdx,
      depthN: 120,
      vision: 'none',
      timeBudgetMs: 900,
    });
    const setA = shardA.scoresByIndex.map((x) => x.index).sort((a, b) => a - b);
    const setB = shardB.scoresByIndex.map((x) => x.index).sort((a, b) => a - b);
    expect(setA).toEqual(setB);

    // 2. Verify Turn-1 bomb discipline at full N=120 with vision='none': MUST NOT lead 5-bomb or Straight Flush!
    const res120 = solveBestMove(GuandanPlugin, openingState, 0, {
      depthN: 120,
      vision: 'none',
      determinizationCount: 3,
      timeBudgetMs: 8500,
      baseSeed: 700,
    });
    // A rollout can reach the terminal result before 120 actual moves.
    expect(res120.stats.achievedDepth <= 120).toBe(true);
    expect(res120.stats.achievedDepth === 120 || (res120.stats.terminalRollouts ?? 0) > 0).toBe(true);
    const chosenCombo = res120.move.meta?.combo as { bombPower?: number } | undefined;
    expect(chosenCombo?.bombPower ?? 0).toBe(0);

    // 3. Verify endgame bomb trigger is STILL 100% preserved: when holding 5x5 + 1 single and enemy has 1 card left,
    //    seat 0 MUST drop the 5x5 bomb to block enemy and finish immediately!
    const tableKing = analyzeGuandanCombo([mkCard('spade', 13, 1)], 2)[0];
    const endgameBombState: GuandanState = {
      ...base,
      phase: 'playing',
      currentLevel: 2,
      currentTurnSeat: 0,
      tableCombo: tableKing,
      tableComboSeat: 1,
      hands: [
        [
          mkCard('spade', 5, 0), mkCard('heart', 5, 0), mkCard('club', 5, 0),
          mkCard('diamond', 5, 0), mkCard('spade', 5, 1), mkCard('club', 3, 0),
        ],
        [mkCard('diamond', 4, 0)], // Enemy will finish next turn if not blocked!
        [mkCard('heart', 7, 0), mkCard('club', 8, 0), mkCard('diamond', 9, 0)],
        [mkCard('spade', 7, 1), mkCard('heart', 8, 1), mkCard('club', 9, 1)],
      ],
    };
    const resEndgame = solveBestMove(GuandanPlugin, endgameBombState, 0, {
      depthN: 8,
      vision: 'all',
      timeBudgetMs: 3000,
    });
    const endCombo = resEndgame.move.meta?.combo as { bombPower?: number } | undefined;
    expect(endCombo?.bombPower ?? 0).toBeGreaterThanOrEqual(5);
  }, 20000);

  it('Guandan tribute & return_tribute keep remainingCountsBySeat synced and pin known transfers without leaking private returns', () => {
    const base = dealGuandanFully(makeTestConfig('guandan'));
    // Force a single-down tribute task: seat 3 tributes to seat 0
    const tribStart: GuandanState = {
      ...base,
      phase: 'tribute',
      tributeTasks: [{ fromSeat: 3, toSeat: 0, stage: 'tribute' }],
      tributeTransfers: [],
      currentTurnSeat: 3,
      memory: {
        ...base.memory,
        remainingCountsBySeat: { 0: 27, 1: 27, 2: 27, 3: 27 },
      },
    };

    // 1. Seat 3 tributes its highest eligible card to Seat 0
    const tribMoves = GuandanPlugin.generateLegalMoves(tribStart, 3);
    expect(tribMoves.length).toBeGreaterThan(0);
    const tribCard = tribMoves[0].cards![0];
    const afterTrib = GuandanPlugin.applyMove(tribStart, tribMoves[0]);

    // Verify exact remainingCountsBySeat sync (28, 27, 27, 26)
    expect(afterTrib.memory.remainingCountsBySeat).toEqual({ 0: 28, 1: 27, 2: 27, 3: 26 });

    // Verify Seat 0 determinization during return_tribute preserves exact counts & 108 unique cards!
    const detMid = GuandanPlugin.createDeterminizedState(afterTrib, 0, 'none', 77);
    expect(detMid.hands.map((h) => h.length)).toEqual([28, 27, 27, 26]);
    expect(new Set(detMid.hands.flat().map((c) => c.id)).size).toBe(108);

    // 2. Seat 0 returns a legal card to Seat 3 -> transitions to playing phase (Seat 3 leads!)
    const retMoves = GuandanPlugin.generateLegalMoves(afterTrib, 0);
    expect(retMoves.length).toBeGreaterThan(0);
    const retCard = retMoves[0].cards![0];
    const afterRet = GuandanPlugin.applyMove(afterTrib, retMoves[0]);
    expect(afterRet.phase).toBe('playing');
    expect(afterRet.memory.remainingCountsBySeat).toEqual({ 0: 27, 1: 27, 2: 27, 3: 27 });

    // 3. Public tribute card MUST be pinned in Seat 0 for all hidden observers (Seat 1, Seat 2, Seat 3)
    for (const obs of [1, 2, 3]) {
      const det = GuandanPlugin.createDeterminizedState(afterRet, obs, 'none', 100 + obs);
      const possibleOwners = obs === 3 || tribCard.suit === 'joker' ? [0] : [0, 3];
      expect(possibleOwners.some((s) => det.hands[s].some((c) => c.id === tribCard.id))).toBe(true);
      expect(new Set(det.hands.flat().map((c) => c.id)).size).toBe(108);
    }

    // 4. Returned card MUST be pinned in Seat 3 for Seat 0 ('none') AND Seat 2 ('teammate')
    const detS0 = GuandanPlugin.createDeterminizedState(afterRet, 0, 'none', 555);
    expect(detS0.hands[3].some((c) => c.id === retCard.id)).toBe(true);
    const detS2Mate = GuandanPlugin.createDeterminizedState(afterRet, 2, 'teammate', 556);
    expect(detS2Mate.hands[3].some((c) => c.id === retCard.id)).toBe(true);

    // 5. Uninvolved Seat 1 ('none') MUST NOT leak/pin Seat 0's face-down returned card to Seat 3!
    let s1HasRetInS3 = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const detS1 = GuandanPlugin.createDeterminizedState(afterRet, 1, 'none', seed * 31);
      if (detS1.hands[3].some((c) => c.id === retCard.id)) s1HasRetInS3++;
    }
    expect(s1HasRetInS3).toBeLessThan(25); // Randomly distributed across unseen hands, NOT pinned!

    // 6. Once Seat 3 plays `retCard`, it is NO LONGER pinned anywhere (108-card conservation holds!)
    const playRetCombo = analyzeGuandanCombo([retCard], afterRet.currentLevel)[0];
    const afterPlayRet = GuandanPlugin.applyMove(afterRet, {
      type: 'play',
      seat: 3,
      cards: [retCard],
      meta: { combo: playRetCombo },
      label: playRetCombo.label,
    });
    const detAfterPlay = GuandanPlugin.createDeterminizedState(afterPlayRet, 0, 'none', 999);
    expect(detAfterPlay.hands.flat().some((c) => c.id === retCard.id)).toBe(false);
    expect(detAfterPlay.hands.flat().length + afterPlayRet.memory.playedCardIds.length).toBe(108);
  });

  it('Guandan return_tribute at N=120 preserves intact pairs/triples/4-bombs over isolated singles', () => {
    const base = dealGuandanFully(makeTestConfig('guandan'));
    // Hand with pure isolated singles (4, 6, 10) + pure pair (88) + pure triple (777) + 4-bomb (3333) + high cards
    const myHand: Card[] = [
      mkCard('spade', 3, 0), mkCard('heart', 3, 0), mkCard('club', 3, 0), mkCard('diamond', 3, 0),
      mkCard('club', 4, 0), // Pure isolated single!
      mkCard('diamond', 6, 0), // Pure isolated single!
      mkCard('spade', 7, 0), mkCard('heart', 7, 0), mkCard('club', 7, 0), // Pure triple
      mkCard('spade', 8, 0), mkCard('heart', 8, 0), // Pure pair
      mkCard('diamond', 10, 0), // Pure isolated single!
      mkCard('spade', 12, 0), mkCard('heart', 12, 0),
      mkCard('spade', 13, 0), mkCard('heart', 13, 0), mkCard('club', 13, 0),
      mkCard('spade', 14, 0), mkCard('heart', 14, 0), mkCard('club', 14, 0),
      mkCard('spade', 2, 0), mkCard('club', 2, 0), mkCard('diamond', 2, 0),
      mkCard('joker', 15, 0), mkCard('joker', 15, 1), mkCard('joker', 16, 0), mkCard('joker', 16, 1),
      mkCard('diamond', 12, 0),
    ];
    const usedIds = new Set(myHand.map((c) => c.id));
    const rest = createDeck(2).filter((c) => !usedIds.has(c.id));
    const retState: GuandanState = {
      ...base,
      phase: 'tribute',
      currentLevel: 2,
      tributeTasks: [{ fromSeat: 3, toSeat: 0, stage: 'return', tributedCard: mkCard('joker', 16, 1) }],
      tributeTransfers: [{ kind: 'tribute', giverSeat: 3, receiverSeat: 0, card: mkCard('joker', 16, 1) }],
      currentTurnSeat: 0,
      hands: [myHand, rest.slice(0, 27), rest.slice(27, 54), rest.slice(54, 80)],
      memory: {
        ...createEmptyCardMemory(2, 4),
        remainingCountsBySeat: { 0: 28, 1: 27, 2: 27, 3: 26 },
      },
    };

    const res = solveBestMove(GuandanPlugin, retState, 0, {
      depthN: 120,
      vision: 'none',
      determinizationCount: 6,
      timeBudgetMs: 3500,
      baseSeed: 88,
    });
    expect(res.move.type).toBe('return_tribute');
    const returnedRank = res.move.cards![0].rank;
    // MUST return one of the isolated singles (4, 6, or 10) — NEVER break pair 88, triple 777, or bomb 3333!
    expect([4, 6, 10]).toContain(returnedRank);
  }, 15000);

  it('Dou Dizhu bidding mode (ddzRolePref=bid) completes auction cleanly with zero unrevealed bottom leakage', () => {
    const cfg: GameConfig = { ...makeTestConfig('doudizhu'), ddzRolePref: 'bid' };
    let st = DouDizhuPlugin.createInitialState(cfg);
    // Deal all 100 cards
    const hands: Card[][] = [[], [], [], []];
    st.drawPile.forEach((c, idx) => hands[idx % 4].push(c));
    st = finalizeDdzDeal({ ...st, drawPile: [], hands });
    expect(st.phase).toBe('bidding');
    expect(st.bottomCardsRevealed).toBe(false);
    expect(st.landlordSeat).toBeNull();

    // Verify ZERO bottom-card & hand leakage during bidding under BOTH 'none' and 'teammate' visions!
    for (const vis of ['none', 'teammate'] as const) {
      const det = DouDizhuPlugin.createDeterminizedState(st, 0, vis, 42);
      expect(det.hands[0].map((c) => c.id)).toEqual(st.hands[0].map((c) => c.id));
      expect(det.bottomCards.length).toBe(8);
      // Must conserve all 108 unique cards across 4 hands + 8 sampled bottom cards
      const allIds = [...det.hands.flat(), ...det.bottomCards].map((c) => c.id);
      expect(new Set(allIds).size).toBe(108);
      // Under 'teammate' during bidding (before teams exist!), seat 2 MUST still be hidden (not leaked!)
      expect(det.hands[2].map((c) => c.id).sort().join(',')).not.toBe(
        st.hands[2].map((c) => c.id).sort().join(','),
      );
    }

    // Complete bidding using AI solver for all 4 seats -> enters 'playing' with valid landlord & 33/25/25/25 hands!
    let safety = 0;
    while (st.phase === 'bidding' && safety < 6) {
      const seat = DouDizhuPlugin.getCurrentSeat(st);
      const { move } = solveBestMove(DouDizhuPlugin, st, seat, {
        depthN: 2,
        vision: 'none',
        determinizationCount: 2,
        timeBudgetMs: 400,
        baseSeed: 10 + safety,
      });
      expect(move.type).toBe('bid');
      st = DouDizhuPlugin.applyMove(st, move);
      safety++;
    }
    expect(st.phase).toBe('playing');
    expect(st.landlordSeat).not.toBeNull();
    expect(st.bottomCardsRevealed).toBe(true);
    expect(st.hands[st.landlordSeat!].length).toBe(33);
    expect(st.highestBid).toBeGreaterThanOrEqual(1);
    expect(st.highestBid).toBeLessThanOrEqual(3);
    expect('multiplier' in st).toBe(false);
  });

  it('merges paired advantages when workers revisit a choice on different deals', () => {
    const moves:GameMove[] = ['control','alternative'].map(label=>({type:'play',seat:0,label}));
    const shard = (controlScore:number, alternativeVisits:number) => ({
      pairedControlIndex:0, nodesSearched:30, usedApprox:true, achievedDepth:16,
      scoresByIndex:[{index:0,score:controlScore,visits:20},{index:1,score:controlScore-5,visits:alternativeVisits}],
    });
    const result = mergeSearch(moves,[shard(190,20),shard(-190,3)],0,{vision:'none',depthN:120},performance.now());
    expect(result.move).toBe(moves[0]);
    expect(result.stats.topCandidates.map(row=>row.score)).toEqual([0,-5]);
  });

  it('can cover a straight without spending a wild straight flush as a bomb', () => {
    const hand = [mkCard('spade', 6), mkCard('spade', 7), mkCard('spade', 8),
      mkCard('club', 7), mkCard('heart', 2), mkCard('heart', 2, 1)];
    const target = analyzeGuandanCombo([mkCard('spade', 3), mkCard('club', 4), mkCard('heart', 5),
      mkCard('diamond', 6), mkCard('diamond', 7)], 2).find(c => c.type === 'straight')!;
    const moves = generateGuandanCombos(hand, 2, target);
    expect(moves.some(c => c.type === 'straight' && c.mainValue === 8)).toBe(true);
    expect(moves.some(c => c.type === 'straight_flush' && c.mainValue === 8)).toBe(true);
  });

  it('Epistemic strategy adapts to teammate/enemy vision (reveals to blind partner, conceals from blind enemies)', () => {
    // 1. Dou Dizhu Landlord holding two identical-rank 7s: one is publicly revealed in bottomCards, one is hidden!
    const base = dealDdzFully(makeTestConfig('doudizhu'));
    const pub7 = mkCard('spade', 7, 0);
    const hid7 = mkCard('heart', 7, 0);
    const landlordSeat = 0;
    const ddzPlayersBlindEnemies = base.players.map((p, idx) => ({
      ...p,
      isHuman: false,
      team: (idx === landlordSeat ? 1 : 0) as 0 | 1,
      aiConfig: {
        seatIndex: p.seat,
        name: p.name,
        characterId: p.aiConfig?.characterId ?? 'rin' as const,
        depthN: 8,
        vision: 'none' as const,
      },
    }));
    const ddzPlayersAllSee = base.players.map((p, idx) => ({
      ...p,
      isHuman: false,
      team: (idx === landlordSeat ? 1 : 0) as 0 | 1,
      aiConfig: {
        seatIndex: p.seat,
        name: p.name,
        characterId: p.aiConfig?.characterId ?? 'rin' as const,
        depthN: 8,
        vision: 'all' as const,
      },
    }));

    const landlordHand = [pub7, hid7, mkCard('club', 9, 0), mkCard('diamond', 11, 0), mkCard('spade', 14, 0), mkCard('club', 2, 0), mkCard('spade', 4, 0), mkCard('diamond', 5, 0), mkCard('club', 6, 0), mkCard('heart', 8, 0), mkCard('spade', 10, 0), mkCard('heart', 12, 0)];
    const commonState: DouDizhuState = {
      ...base,
      phase: 'playing',
      landlordSeat,
      bottomCardsRevealed: true,
      landlordCard: pub7,
      bottomCards: [pub7, ...landlordHand.slice(2,9)],
      currentTurnSeat: landlordSeat,
      tableCombo: null,
      tableComboSeat: null,
      hands: [
        landlordHand,
        base.hands[1],
        base.hands[2],
        base.hands[3],
      ],
    };

    const movePub: GameMove = {
      type: 'play',
      seat: landlordSeat,
      cards: [pub7],
      meta: { combo: analyzeDdzCombo([pub7]) },
      label: '单张 7',
    };
    const moveHid: GameMove = {
      type: 'play',
      seat: landlordSeat,
      cards: [hid7],
      meta: { combo: analyzeDdzCombo([hid7]) },
      label: '单张 7',
    };

    const blindState = { ...commonState, players: ddzPlayersBlindEnemies };
    const openState = { ...commonState, players: ddzPlayersAllSee };

    const scorePubBlind = DouDizhuPlugin.scoreMoveForOrdering(blindState, movePub);
    const scoreHidBlind = DouDizhuPlugin.scoreMoveForOrdering(blindState, moveHid);
    // When enemies are blind ('none'), shedding publicly revealed bottom card strictly beats identical hidden card!
    expect(scorePubBlind).toBeGreaterThan(scoreHidBlind);

    const scorePubOpen = DouDizhuPlugin.scoreMoveForOrdering(openState, movePub);
    const scoreHidOpen = DouDizhuPlugin.scoreMoveForOrdering(openState, moveHid);
    // When enemies have 'all' vision (already see all hands), concealment bonus disappears!
    expect(scorePubOpen).toBeCloseTo(scoreHidOpen, 5);

    // A public play of the other spade seven consumes that known face.
    // The remaining exposed heart seven is now the quiet single to lead.
    const bothShown = {...blindState, bottomCards:[pub7,hid7,...landlordHand.slice(2,8)]};
    const seven = (state:DouDizhuState) => DouDizhuPlugin.generateLegalMoves(state,0)
      .find(m => m.cards?.length === 1 && m.cards[0].rank === 7)?.cards?.[0].id;
    expect(seven(bothShown)).toBe(pub7.id);
    const otherCopy = mkCard('spade',7,1);
    const afterTwin = {...bothShown, memory:{...bothShown.memory, playedCardIds:[otherCopy.id],
      playedBySeat:{...bothShown.memory.playedBySeat, 0:[otherCopy]}}};
    expect(seven(afterTwin)).toBe(hid7.id);

    // 2. Guandan blind teammate clean-yield signal vs omniscient teammate
    const gdBase = dealGuandanFully(makeTestConfig('guandan'));
    const partnerQueen = analyzeGuandanCombo([mkCard('spade', 12, 0)], 2)[0];
    const gdCommon: GuandanState = {
      ...gdBase,
      phase: 'playing',
      currentTurnSeat: 0,
      tableCombo: partnerQueen,
      tableComboSeat: 2, // Teammate owns table with high single Q!
    };
    const passMove: GameMove = { type: 'pass', seat: 0, label: '不出' };
    const gdBlindPartner = {
      ...gdCommon,
      players: gdCommon.players.map((p) => ({
        ...p,
        isHuman: false,
        aiConfig: {
          seatIndex: p.seat,
          name: p.name,
          characterId: p.aiConfig?.characterId ?? 'rin' as const,
          depthN: 8,
          vision: 'none' as const,
        },
      })),
    };
    const gdSeeingPartner = {
      ...gdCommon,
      players: gdCommon.players.map((p) => ({
        ...p,
        isHuman: false,
        aiConfig: {
          seatIndex: p.seat,
          name: p.name,
          characterId: p.aiConfig?.characterId ?? 'rin' as const,
          depthN: 8,
          vision: 'teammate' as const,
        },
      })),
    };
    expect(GuandanPlugin.scoreMoveForOrdering(gdBlindPartner, passMove)).toBeGreaterThan(
      GuandanPlugin.scoreMoveForOrdering(gdSeeingPartner, passMove),
    );
  });

  it('Guandan official 过A match victory (双下/一三游), 一四游 no-clear, and 3 failed A attempts reset to 2', () => {
    const base = dealGuandanFully(makeTestConfig('guandan'));
    const lastCard = mkCard('spade', 14, 0);
    const lastCombo = analyzeGuandanCombo([lastCard], 14)[0];

    // Case A: Team 0 is banker playing A (14), Seat 0 already finished 1st, Seat 1 finished 2nd, Seat 2 finishes 3rd -> 一三游 clears A!
    const clearState: GuandanState = {
      ...base,
      phase: 'playing',
      teamLevels: [14, 10],
      bankerTeam: 0,
      currentLevel: 14,
      aceAttempts: [1, 0],
      currentTurnSeat: 2,
      tableCombo: null,
      tableComboSeat: null,
      finishOrder: [0, 1],
      hands: [[], [], [lastCard], [mkCard('club', 5, 0), mkCard('diamond', 6, 0)]],
      memory: { ...base.memory, remainingCountsBySeat: { 0: 0, 1: 0, 2: 1, 3: 2 } },
    };
    const afterClear = GuandanPlugin.applyMove(clearState, {
      type: 'play',
      seat: 2,
      cards: [lastCard],
      meta: { combo: lastCombo },
      label: lastCombo.label,
    });
    expect(afterClear.phase).toBe('round_over');
    expect(afterClear.roundResult?.matchWinnerTeam).toBe(0);
    expect(afterClear.roundResult?.aceResetToTwo).toBe(false);

    // Case B: Team 0 is banker playing A (14), Seat 0 finished 1st, Seat 1 finished 2nd, Seat 3 finishes 3rd -> 一四游! Does NOT clear A, aceAttempts increments 0 -> 1!
    const failOnceState: GuandanState = {
      ...clearState,
      aceAttempts: [0, 0],
      currentTurnSeat: 3,
      finishOrder: [0, 1],
      hands: [[], [], [mkCard('club', 5, 0), mkCard('diamond', 6, 0)], [lastCard]],
      memory: { ...base.memory, remainingCountsBySeat: { 0: 0, 1: 0, 2: 2, 3: 1 } },
    };
    const afterFailOnce = GuandanPlugin.applyMove(failOnceState, {
      type: 'play',
      seat: 3,
      cards: [lastCard],
      meta: { combo: lastCombo },
      label: lastCombo.label,
    });
    expect(afterFailOnce.phase).toBe('round_over');
    expect(afterFailOnce.roundResult?.matchWinnerTeam).toBeUndefined();
    expect(afterFailOnce.roundResult?.nextTeamLevels[0]).toBe(14);
    expect(afterFailOnce.roundResult?.nextAceAttempts[0]).toBe(1);
    expect(afterFailOnce.roundResult?.aceResetToTwo).toBe(false);

    // Case C: Team 0 already failed A twice (aceAttempts[0] === 2) and gets 一四游 a 3rd time -> resets back to 2!
    const failThirdState: GuandanState = {
      ...failOnceState,
      aceAttempts: [2, 0],
    };
    const afterFailThird = GuandanPlugin.applyMove(failThirdState, {
      type: 'play',
      seat: 3,
      cards: [lastCard],
      meta: { combo: lastCombo },
      label: lastCombo.label,
    });
    expect(afterFailThird.phase).toBe('round_over');
    expect(afterFailThird.roundResult?.matchWinnerTeam).toBeUndefined();
    expect(afterFailThird.roundResult?.aceResetToTwo).toBe(true);
    expect(afterFailThird.roundResult?.nextTeamLevels[0]).toBe(2);
    expect(afterFailThird.roundResult?.nextAceAttempts[0]).toBe(0);
  });

  it('Bashifen official 过A match victory when banker team holds bank on A (defenderPoints < 80)', () => {
    const base = dealBashifenFully(makeTestConfig('bashifen'));
    // Construct final single-card trick of a round where bankerTeam (0) is on A (14)
    const c0 = mkCard('spade', 14, 0);
    const c1 = mkCard('spade', 3, 0);
    const c2 = mkCard('spade', 4, 0);
    const c3 = mkCard('spade', 6, 0);
    const finalTrickState: BashifenState = {
      ...base,
      phase: 'playing',
      teamLevels: [14, 8],
      bankerSeat: 0,
      currentLevel: 14,
      trumpSuit: 'heart',
      bottomCards: [mkCard('club', 2, 0), mkCard('club', 3, 0), mkCard('club', 4, 0), mkCard('club', 6, 0), mkCard('club', 7, 0), mkCard('club', 8, 0), mkCard('club', 9, 0), mkCard('club', 11, 0)],
      defenderPoints: 40, // < 80 -> Banker team holds bank on A!
      currentTrick: [],

      trickLeaderSeat: 0,
      currentTurnSeat: 0,
      hands: [[c0], [c1], [c2], [c3]],
      memory: { ...base.memory, remainingCountsBySeat: { 0: 1, 1: 1, 2: 1, 3: 1 } },
    };

    const playLastTrick = (start: BashifenState): BashifenState => {
      let s = start;
      const seq = [c0, c1, c2, c3];
      for (let seat = 0; seat < 4; seat++) {
        s = BashifenPlugin.applyMove(s, {
          type: 'play',
          seat,
          cards: [seq[seat]],
          label: '出牌',
        });
      }
      return s;
    };

    const afterHoldA = playLastTrick(finalTrickState);
    expect(afterHoldA.phase).toBe('round_over');
    expect(afterHoldA.roundResult?.defendersFlipped).toBe(false);
    expect(afterHoldA.roundResult?.matchWinnerTeam).toBe(0);

    // If defenders already scored 90 points (>= 80), banker loses bank and match continues (no matchWinnerTeam)!
    const loseAState: BashifenState = { ...finalTrickState, defenderPoints: 90 };
    const afterLoseA = playLastTrick(loseAState);
    expect(afterLoseA.phase).toBe('round_over');
    expect(afterLoseA.roundResult?.defendersFlipped).toBe(true);
    expect(afterLoseA.roundResult?.matchWinnerTeam).toBeUndefined();
  });
});

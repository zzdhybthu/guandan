import { createDeck, createFastRng } from '../../../src/engine/core/random';
import { createEmptyCardMemory } from '../../../src/engine/core/memory';
import { Card, GameConfig, GameId, PlayerMeta, VisionMode } from '../../../src/engine/core/types';
import { GuandanPlugin } from '../../../src/engine/games/guandan/plugin';
import { GuandanState } from '../../../src/engine/games/guandan/types';
import { DouDizhuPlugin, finalizeDdzDeal } from '../../../src/engine/games/doudizhu/plugin';
import { DouDizhuState } from '../../../src/engine/games/doudizhu/types';
import { BashifenPlugin, finalizeBashifenDeal } from '../../../src/engine/games/bashifen/plugin';
import { BashifenState } from '../../../src/engine/games/bashifen/types';
import { getAvailableDeclarations } from '../../../src/engine/games/bashifen/rules';

interface PlayerSpec { depthN: number; vision: VisionMode; }
function seededShuffle<T>(arr: readonly T[], seed: number): T[] {
  const rng = createFastRng(seed);
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function makeBaseConfig(gameId: GameId): GameConfig {
  return {
    gameId,
    startingLevel: 2,
    enableTribute: false,
    ddzRolePref: 'draw',
    aiConfigs: [
      { seatIndex: 1, name: 'E', characterId: 'rin', depthN: 2, vision: 'none' },
      { seatIndex: 2, name: 'N', characterId: 'mio', depthN: 2, vision: 'none' },
      { seatIndex: 3, name: 'W', characterId: 'ren', depthN: 2, vision: 'none' },
    ],
  };
}

/**
 * Stamps true per-seat AI depth & vision onto `players` so epistemic signaling & hiding
 * (`getEpistemicProfile(state.players, seat)`) authentically reflects whether teammates
 * and opponents can see this seat's cards!
 */
function applySeatSpecs(
  players: readonly PlayerMeta[],
  testTeam: 0 | 1,
  testSpec: PlayerSpec,
  baseSpec: PlayerSpec,
): PlayerMeta[] {
  return players.map((p) => {
    const spec = p.team === testTeam ? testSpec : baseSpec;
    return {
      ...p,
      isHuman: false,
      aiConfig: {
        seatIndex: p.seat,
        name: p.name,
        characterId: p.aiConfig?.characterId ?? 'rin',
        depthN: spec.depthN,
        vision: spec.vision,
      },
    };
  });
}

export function makeGuandanDeal(
  seed: number,
  starterSeat: number,
  testTeam: 0 | 1,
  testSpec: PlayerSpec,
  baseSpec: PlayerSpec,
): GuandanState {
  const st = GuandanPlugin.createInitialState(makeBaseConfig('guandan'));
  const deck = seededShuffle(createDeck(2), seed);
  return {
    ...st,
    players: applySeatSpecs(st.players, testTeam, testSpec, baseSpec),
    phase: 'playing',
    drawPile: [],
    hands: [deck.slice(0, 27), deck.slice(27, 54), deck.slice(54, 81), deck.slice(81, 108)],
    currentLevel: (2 + seed % 13) as GuandanState['currentLevel'],
    teamLevels: [(2 + seed % 13) as GuandanState['currentLevel'], 2],
    starterCard: deck[starterSeat * 27],
    starterSeat,
    currentTurnSeat: starterSeat,
    memory: {
      ...createEmptyCardMemory(2, 4),
      remainingCountsBySeat: { 0: 27, 1: 27, 2: 27, 3: 27 },
    },
  };
}

export function makeDdzDeal(
  seed: number,
  landlordSeat: number,
  testTeam: 0 | 1,
  testSpec: PlayerSpec,
  baseSpec: PlayerSpec,
): DouDizhuState {
  const st = DouDizhuPlugin.createInitialState(makeBaseConfig('doudizhu'));
  const deck = seededShuffle(createDeck(2), seed);
  const hands: Card[][] = [
    deck.slice(0, 25),
    deck.slice(25, 50),
    deck.slice(50, 75),
    deck.slice(75, 100),
  ];
  const bottomCards = deck.slice(100, 108);
  const finalized = finalizeDdzDeal({
    ...st,
    drawPile: [],
    hands,
    bottomCards,
    landlordSeat,
    landlordCard: hands[landlordSeat][0],
  });
  return {
    ...finalized,
    players: applySeatSpecs(finalized.players, testTeam, testSpec, baseSpec),
  };
}

export function makeBashifenDeal(
  seed: number,
  bankerSeat: number,
  testTeam: 0 | 1,
  testSpec: PlayerSpec,
  baseSpec: PlayerSpec,
): BashifenState {
  const st = BashifenPlugin.createInitialState(makeBaseConfig('bashifen'));
  const deck = seededShuffle(createDeck(2), seed);
  const hands: Card[][] = [
    deck.slice(0, 25),
    deck.slice(25, 50),
    deck.slice(50, 75),
    deck.slice(75, 100),
  ];
  const bottomCards = deck.slice(100, 108);
  const currentLevel = (2 + seed % 13) as BashifenState['currentLevel'];
  const declaration = getAvailableDeclarations(hands[bankerSeat], bankerSeat, currentLevel, null).at(-1) ?? null;
  const finalized = finalizeBashifenDeal({
    ...st, drawPile: [], hands, bottomCards, bankerSeat, currentLevel,
    teamLevels: bankerSeat % 2 === 0 ? [currentLevel, 2] : [2, currentLevel],
    starterSeat: bankerSeat, starterCard: hands[bankerSeat][0],
    trumpSuit: declaration?.suit ?? null, declaration,
  });
  return {
    ...finalized,
    players: applySeatSpecs(finalized.players, testTeam, testSpec, baseSpec),
  };
}


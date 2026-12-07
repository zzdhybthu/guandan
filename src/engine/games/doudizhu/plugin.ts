import { createDeck, cryptoRandomInt, cryptoShuffle } from '../../core/random';
import { createEmptyCardMemory, determinizeWorld, getVisibleSeats } from '../../core/memory';
import { Card, GameConfig, PlayerMeta, RANK_LABELS, SUIT_SYMBOLS, VisionMode } from '../../core/types';
import { GameMove, GamePlugin } from '../../core/registry';
import { DdzCombo, DouDizhuState } from './types';
import { analyzeDdzCombo, canDdzBeat, getDdzStrength } from './rules';
import { evaluateDdzHand, generateDdzMoves } from './moves';

export function buildDdzPlayers(config: GameConfig): PlayerMeta[] {
  const aiBySeat = new Map(config.aiConfigs.map((a) => [a.seatIndex, a]));
  return [
    {
      seat: 0,
      position: 'south',
      name: '你',
      isHuman: true,
      characterId: 'player',
      team: 0,
    },
    {
      seat: 1,
      position: 'east',
      name: aiBySeat.get(1)?.name ?? '苍月 凛',
      isHuman: false,
      characterId: aiBySeat.get(1)?.characterId ?? 'rin',
      team: 0,
      aiConfig: aiBySeat.get(1),
    },
    {
      seat: 2,
      position: 'north',
      name: aiBySeat.get(2)?.name ?? '白羽 澪',
      isHuman: false,
      characterId: aiBySeat.get(2)?.characterId ?? 'mio',
      team: 0,
      aiConfig: aiBySeat.get(2),
    },
    {
      seat: 3,
      position: 'west',
      name: aiBySeat.get(3)?.name ?? '黑崎 岚',
      isHuman: false,
      characterId: aiBySeat.get(3)?.characterId ?? 'ren',
      team: 0,
      aiConfig: aiBySeat.get(3),
    },
  ];
}

function formatCardTag(card: Card): string {
  return card.suit === 'joker' ? RANK_LABELS[card.rank] : `${SUIT_SYMBOLS[card.suit]}${RANK_LABELS[card.rank]}`;
}

export function finalizeDdzDeal(state: DouDizhuState): DouDizhuState {
  // Determine Landlord strictly from whoever drew `landlordCard`
  let landlordSeat = state.landlordSeat;
  if (landlordSeat === null) {
    const owner = state.hands.findIndex((h) => h.some((c) => c.id === state.landlordCard.id));
    landlordSeat = owner >= 0 ? owner : 0;
  }
  return assignLandlord(state, landlordSeat);
}

export function drawOneDdzCard(state: DouDizhuState): DouDizhuState {
  if (state.phase !== 'drawing' || state.drawPile.length === 0) {
    return finalizeDdzDeal(state);
  }
  const card = state.drawPile[0];
  const restPile = state.drawPile.slice(1);
  const seat = state.drawTurnSeat;
  const hitLandlordCard = card.id === state.landlordCard.id;

  if (seat === 0) {
    return {
      ...state,
      drawPile: restPile,
      pendingHumanDraw: card,
      landlordSeat: hitLandlordCard ? 0 : state.landlordSeat,
      lastEventBanner: hitLandlordCard
        ? `你抽中地主牌 ${formatCardTag(card)}，本局成为地主！`
        : state.lastEventBanner,
    };
  }

  const hands = state.hands.map((h, i) => (i === seat ? [...h, card] : h));
  const updated: DouDizhuState = {
    ...state,
    drawPile: restPile,
    hands,
    drawTurnSeat: (seat + 1) % 4,
    landlordSeat: hitLandlordCard ? seat : state.landlordSeat,
    lastEventBanner: hitLandlordCard
      ? `${state.players[seat].name} 抽中地主牌 ${formatCardTag(card)}，本局成为地主！`
      : state.lastEventBanner,
    memory: {
      ...state.memory,
      remainingCountsBySeat: {
        ...state.memory.remainingCountsBySeat,
        [seat]: hands[seat].length,
      },
    },
  };
  if (restPile.length === 0) return finalizeDdzDeal(updated);
  return updated;
}

export function placeHumanDdzDraw(state: DouDizhuState, insertIndex: number): DouDizhuState {
  if (!state.pendingHumanDraw) return state;
  const drawn = state.pendingHumanDraw;
  const myHand = state.hands[0].slice();
  const idx = Math.max(0, Math.min(insertIndex, myHand.length));
  myHand.splice(idx, 0, drawn);
  const hands = state.hands.map((h, i) => (i === 0 ? myHand : h));
  const hitLandlordCard = drawn.id === state.landlordCard.id;
  const updated: DouDizhuState = {
    ...state,
    hands,
    pendingHumanDraw: null,
    drawTurnSeat: 1,
    landlordSeat: hitLandlordCard ? 0 : state.landlordSeat,
    memory: {
      ...state.memory,
      remainingCountsBySeat: {
        ...state.memory.remainingCountsBySeat,
        0: myHand.length,
      },
    },
  };
  if (updated.drawPile.length === 0) return finalizeDdzDeal(updated);
  return updated;
}

function assignLandlord(state: DouDizhuState, landlordSeat: number): DouDizhuState {
  const players = state.players.map((p) => ({
    ...p,
    team: (p.seat === landlordSeat ? 1 : 0) as 0 | 1,
  }));
  const hands = state.hands.map((h, idx) =>
    idx === landlordSeat ? [...h, ...state.bottomCards] : h.slice(),
  );
  return {
    ...state,
    phase: 'playing',
    pendingHumanDraw: null,
    players,
    hands,
    landlordSeat,
    highestBid: 1,
    multiplier: 1,
    bottomCardsRevealed: true,
    currentTurnSeat: landlordSeat,
    lastPlayBySeat: { 0: null, 1: null, 2: null, 3: null },
    lastEventBanner: `${players[landlordSeat].name} 抽中 ${formatCardTag(state.landlordCard)} 成为地主，收入 8 张底牌并先出！`,
    memory: {
      ...state.memory,
      remainingCountsBySeat: {
        0: hands[0].length,
        1: hands[1].length,
        2: hands[2].length,
        3: hands[3].length,
      },
    },
  };
}

export const DouDizhuPlugin: GamePlugin<DouDizhuState> = {
  id: 'doudizhu',
  nameZh: '四人斗地主',
  subtitleZh: '4人双副牌 · 1地主对3农民 · 8张底牌多炸翻倍',
  seatCount: 4,
  deckCount: 2,
  handSize: 25,

  createInitialState(config: GameConfig, carryOver?: unknown): DouDizhuState {
    const co = carryOver as { roundNumber?: number } | undefined;
    const shuffled = cryptoShuffle(createDeck(2));
    const drawPile = shuffled.slice(0, 100);
    const bottomCards = shuffled.slice(100, 108);
    const rolePref = config.ddzRolePref ?? 'draw';
    let landlordIdx: number;
    if (rolePref === 'landlord') {
      // Seat 0 receives indices 0, 4, 8, ..., 96 during round-robin 1-by-1 dealing
      landlordIdx = cryptoRandomInt(25) * 4;
    } else if (rolePref === 'peasant') {
      // Seats 1, 2, 3 receive indices with offset 1, 2, or 3
      landlordIdx = cryptoRandomInt(25) * 4 + 1 + cryptoRandomInt(3);
    } else {
      landlordIdx = cryptoRandomInt(drawPile.length);
    }
    const landlordCard = drawPile[landlordIdx];

    return {
      gameId: 'doudizhu',
      phase: 'drawing',
      roundNumber: co?.roundNumber ?? 1,
      players: buildDdzPlayers(config),
      drawPile,
      bottomCards,
      bottomCardsRevealed: false,
      drawTurnSeat: 0,
      pendingHumanDraw: null,
      landlordCard,
      hands: [[], [], [], []],
      highestBid: 1,
      landlordSeat: null,
      multiplier: 1,
      currentTurnSeat: 0,
      tableCombo: null,
      tableComboSeat: null,
      lastPlayBySeat: { 0: null, 1: null, 2: null, 3: null },
      playCountBySeat: { 0: 0, 1: 0, 2: 0, 3: 0 },
      lastEventBanner: `抽牌定地主：抽中 ${formatCardTag(landlordCard)} 者成为地主`,
      memory: createEmptyCardMemory(2, 4),
      history: [],
      turnCounter: 0,
      roundResult: null,
    };
  },

  getCurrentSeat(state: DouDizhuState): number {
    if (state.phase === 'round_over') return -1;
    if (state.phase === 'drawing') return state.drawTurnSeat;
    return state.currentTurnSeat;
  },

  getTeams(state: DouDizhuState): (0 | 1)[] {
    return state.players.map((p) => p.team);
  },

  isTerminal(state: DouDizhuState): boolean {
    return state.phase === 'round_over';
  },

  generateLegalMoves(state: DouDizhuState, seat: number): GameMove[] {
    return generateDdzMoves(state, seat);
  },

  applyMove(state: DouDizhuState, move: GameMove): DouDizhuState {
    // Playing phase
    if (state.phase !== 'playing' || move.seat !== state.currentTurnSeat) return state;

    const hands = state.hands.map((h) => h.slice());
    const lastPlayBySeat = { ...state.lastPlayBySeat };
    const playCountBySeat = { ...state.playCountBySeat };
    const playedCardIds = state.memory.playedCardIds.slice();
    const playedBySeat: Record<number, Card[]> = {
      0: state.memory.playedBySeat[0].slice(),
      1: state.memory.playedBySeat[1].slice(),
      2: state.memory.playedBySeat[2].slice(),
      3: state.memory.playedBySeat[3].slice(),
    };
    const passedOnRanksBySeat: Record<number, number[]> = {
      0: state.memory.passedOnRanksBySeat[0].slice(),
      1: state.memory.passedOnRanksBySeat[1].slice(),
      2: state.memory.passedOnRanksBySeat[2].slice(),
      3: state.memory.passedOnRanksBySeat[3].slice(),
    };

    let multiplier = state.multiplier;
    let tableCombo = state.tableCombo;
    let tableComboSeat = state.tableComboSeat;
    let eventBanner: string | null = null;
    let nextSeat = (move.seat + 1) % 4;

    if (move.type === 'play' && move.cards && move.cards.length > 0) {
      const combo = (move.meta?.combo as DdzCombo | undefined) ?? analyzeDdzCombo(move.cards);
      if (!combo || !canDdzBeat(combo, state.tableCombo)) return state;

      if (state.tableCombo === null) {
        lastPlayBySeat[0] = null;
        lastPlayBySeat[1] = null;
        lastPlayBySeat[2] = null;
        lastPlayBySeat[3] = null;
      }

      const removeIds = new Set(move.cards.map((c) => c.id));
      hands[move.seat] = hands[move.seat].filter((c) => !removeIds.has(c.id));
      playCountBySeat[move.seat]++;

      for (const c of move.cards) {
        playedCardIds.push(c.id);
        playedBySeat[move.seat].push(c);
      }

      if (combo.bombPower > 0) {
        multiplier *= 2;
        eventBanner = combo.type === 'rocket' ? '天王炸翻倍！' : `${combo.label} 翻倍！`;
      }

      tableCombo = combo;
      tableComboSeat = move.seat;
      lastPlayBySeat[move.seat] = { type: 'play', combo, label: combo.label };

      // Check victory
      if (hands[move.seat].length === 0) {
        const landlordWon = move.seat === state.landlordSeat;
        const landlordPlays = playCountBySeat[state.landlordSeat ?? 0];
        const peasantPlays = [0, 1, 2, 3]
          .filter((s) => s !== state.landlordSeat)
          .reduce((acc, s) => acc + playCountBySeat[s], 0);
        const isSpring = (landlordWon && peasantPlays === 0) || (!landlordWon && landlordPlays === 1);
        if (isSpring) multiplier *= 2;

        return {
          ...state,
          phase: 'round_over',
          hands,
          tableCombo,
          tableComboSeat,
          lastPlayBySeat,
          playCountBySeat,
          multiplier,
          lastEventBanner: isSpring
            ? landlordWon
              ? '春天！地主大胜！'
              : '反春！农民逆转！'
            : landlordWon
              ? '地主获胜！'
              : '农民阵营获胜！',
          roundResult: {
            winnerSeat: move.seat,
            landlordWon,
            isSpring,
            multiplier,
            baseBid: state.highestBid,
            summary: `${landlordWon ? '地主' : '农民阵营'}获胜 · 总倍数 ×${multiplier}${isSpring ? '（春天）' : ''}`,
          },
          memory: {
            ...state.memory,
            playedCardIds,
            playedBySeat,
            remainingCountsBySeat: {
              0: hands[0].length,
              1: hands[1].length,
              2: hands[2].length,
              3: hands[3].length,
            },
          },
          history: [
            ...state.history,
            {
              turn: state.turnCounter + 1,
              seat: move.seat,
              actionType: 'play',
              cards: move.cards,
              label: combo.label,
              timestamp: Date.now(),
            },
          ],
          turnCounter: state.turnCounter + 1,
        };
      }
    } else {
      if (state.tableCombo === null) return state;
      lastPlayBySeat[move.seat] = { type: 'pass', label: '不出' };
      // Record enemy-single pass signal for card counting
      if (
        state.tableCombo.type === 'single' &&
        state.tableComboSeat !== null &&
        state.players[state.tableComboSeat].team !== state.players[move.seat].team
      ) {
        passedOnRanksBySeat[move.seat].push(state.tableCombo.mainValue);
      }
      if (nextSeat === tableComboSeat) {
        tableCombo = null;
        tableComboSeat = null;
      }
    }

    return {
      ...state,
      hands,
      currentTurnSeat: nextSeat,
      tableCombo,
      tableComboSeat,
      lastPlayBySeat,
      playCountBySeat,
      multiplier,
      lastEventBanner: eventBanner,
      memory: {
        ...state.memory,
        playedCardIds,
        playedBySeat,
        passedOnRanksBySeat,
        remainingCountsBySeat: {
          0: hands[0].length,
          1: hands[1].length,
          2: hands[2].length,
          3: hands[3].length,
        },
      },
      history: [
        ...state.history,
        {
          turn: state.turnCounter + 1,
          seat: move.seat,
          actionType: move.type === 'play' ? 'play' : 'pass',
          cards: move.cards ?? [],
          label: move.label,
          timestamp: Date.now(),
        },
      ],
      turnCounter: state.turnCounter + 1,
    };
  },

  evaluateState(state: DouDizhuState, perspectiveTeam: 0 | 1): number {
    if (state.phase === 'round_over' && state.roundResult) {
      const winnerTeam: 0 | 1 = state.roundResult.landlordWon ? 1 : 0;
      return (winnerTeam === perspectiveTeam ? 1 : -1) * (1200 + state.roundResult.multiplier * 40);
    }

    const landlord = state.landlordSeat ?? 0;
    const landlordHand = state.hands[landlord];
    const landlordUrgency = landlordHand.length > 0 && landlordHand.length <= 4 ? (5 - landlordHand.length) * 12 : 0;
    const landlordVal = evaluateDdzHand(landlordHand) + landlordUrgency;

    const peasants = [0, 1, 2, 3].filter((s) => s !== landlord);
    const pVals = peasants
      .map((s) => {
        const h = state.hands[s];
        const urg = h.length > 0 && h.length <= 4 ? (5 - h.length) * 11 : 0;
        return evaluateDdzHand(h) + urg;
      })
      .sort((a, b) => b - a);

    // 3 Peasants win as soon as ANY Peasant empties hand -> strongly weight closest Peasant
    let team1Score = landlordVal * 1.28;
    let team0Score = pVals[0] * 0.9 + pVals[1] * 0.32 + pVals[2] * 0.14;

    if (state.tableCombo === null && state.currentTurnSeat >= 0) {
      const tempo = state.hands[state.currentTurnSeat].length <= 5 ? 24 : 16;
      if (state.currentTurnSeat === landlord) team1Score += tempo;
      else team0Score += tempo;
    } else if (state.tableComboSeat !== null) {
      const ctrl = state.hands[state.tableComboSeat].length <= 4 ? 14 : 7;
      if (state.tableComboSeat === landlord) team1Score += ctrl;
      else team0Score += ctrl;
    }

    const diff = team0Score - team1Score;
    return perspectiveTeam === 0 ? diff : -diff;
  },

  createDeterminizedState(
    state: DouDizhuState,
    observerSeat: number,
    vision: VisionMode,
    seed: number,
  ): DouDizhuState {
    if (vision === 'all') return state;

    const teams = state.players.map((p) => p.team);
    const visibleSeats = getVisibleSeats(observerSeat, teams, vision);
    const visibleHands: Record<number, readonly Card[]> = {};
    for (const s of visibleSeats) {
      visibleHands[s] = state.hands[s];
    }

    // Publicly revealed 8 bottom cards are known to ALL players once revealed;
    // whichever of them have NOT been played yet are publicly known to still be in Landlord's hand!
    const pinnedHiddenCardsBySeat: Record<number, readonly Card[]> = {};
    if (
      state.bottomCardsRevealed &&
      state.landlordSeat !== null &&
      !visibleSeats.has(state.landlordSeat)
    ) {
      const playedSet = new Set(state.memory.playedCardIds);
      const stillHeldBottom = state.bottomCards.filter((c) => !playedSet.has(c.id));
      if (stillHeldBottom.length > 0) {
        pinnedHiddenCardsBySeat[state.landlordSeat] = stillHeldBottom;
      }
    }

    const passedMaxSingleStrengthBySeat: Record<number, number> = {};
    for (let s = 0; s < 4; s++) {
      if (visibleSeats.has(s)) continue;
      const arr = state.memory.passedOnRanksBySeat[s];
      if (arr && arr.length > 0) {
        passedMaxSingleStrengthBySeat[s] = Math.min(...arr);
      }
    }

    const world = determinizeWorld({
      deckCount: 2,
      seatCount: 4,
      visibleHands,
      remainingCountsBySeat: state.memory.remainingCountsBySeat,
      playedCardIds: state.memory.playedCardIds,
      extraKnownHiddenCards: state.bottomCardsRevealed ? [] : state.bottomCards,
      pinnedHiddenCardsBySeat,
      passedMaxSingleStrengthBySeat,
      cardSingleStrengthFn: (c) => getDdzStrength(c.rank),
      seed,
    });

    return {
      ...state,
      hands: world.hands,
    };
  },

  hashState(state: DouDizhuState): string {
    const h = state.hands.map((hand) => hand.map((c) => c.rank).sort((a, b) => a - b).join(','));
    const tc = state.tableCombo
      ? `${state.tableCombo.type}:${state.tableCombo.mainValue}:${state.tableCombo.chainLength}:${state.tableCombo.bombPower}:${state.tableComboSeat}`
      : 'free';
    return `ddz4|${state.phase}|${state.currentTurnSeat}|${state.multiplier}|${tc}|${h.join('|')}`;
  },

  scoreMoveForOrdering(state: DouDizhuState, move: GameMove): number {
    if (move.type === 'pass') {
      if (
        state.tableComboSeat !== null &&
        state.players[state.tableComboSeat].team === state.players[move.seat].team &&
        state.tableCombo
      ) {
        const partnerCards = state.hands[state.tableComboSeat].length;
        if (
          state.tableCombo.bombPower > 0 ||
          state.tableCombo.cardCount >= 2 ||
          state.tableCombo.mainValue >= 12 ||
          partnerCards <= 5
        ) {
          return 90;
        }
        return 54;
      }
      return 32;
    }
    const combo = move.meta?.combo as DdzCombo | undefined;
    if (!combo) return 50;
    const myCards = state.hands[move.seat].length;
    if (move.cards && move.cards.length === myCards) return 1000;

    const myTeam = state.players[move.seat].team;
    const enemyUrgent = [0, 1, 2, 3].some(
      (s) => state.players[s].team !== myTeam && state.hands[s].length > 0 && state.hands[s].length <= 5,
    );
    const partnerOwnsTable =
      state.tableComboSeat !== null && state.players[state.tableComboSeat].team === myTeam;

    if (combo.bombPower > 0) {
      if (partnerOwnsTable) return -50 - combo.bombPower;
      if (state.tableCombo === null) {
        return myCards <= 8 ? 46 - combo.bombPower * 0.8 : 10 - combo.bombPower;
      }
      if (enemyUrgent) return 78 - combo.bombPower * 0.8;
      if (myCards <= 9 && (state.tableCombo.cardCount >= 5 || state.tableCombo.mainValue >= 15)) {
        return 38 - combo.bombPower * 0.8;
      }
      return 18 - combo.bombPower * 0.8;
    }
    if (state.tableCombo === null) return 64 + combo.cardCount * 6 - combo.mainValue * 1.4;
    if (enemyUrgent && combo.type === 'single') return 74 + combo.mainValue * 1.2;
    return 72 - combo.mainValue * 1.8 + combo.cardCount * 3;
  },
};

import { createDeck, cryptoRandomInt, cryptoShuffle } from '../../core/random';
import { createEmptyCardMemory } from '../../core/memory';
import { Card, GameConfig, PlayerMeta, RANK_LABELS, SUIT_SYMBOLS } from '../../core/types';
import { GameMove, GamePlugin } from '../../core/registry';
import { DdzCombo, DouDizhuState } from './types';
import { analyzeDdzCombo, canDdzBeat, getDdzStrength } from './rules';
import { generateDdzMoves } from './moves';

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
  if (state.rolePref === 'bid') {
    const starter = state.bidStarterSeat ?? 0;
    return {
      ...state,
      phase: 'bidding',
      pendingHumanDraw: null,
      currentTurnSeat: starter,
      highestBid: 0,
      highestBidderSeat: null,
      bidsBySeat: { 0: null, 1: null, 2: null, 3: null },
      lastPlayBySeat: { 0: null, 1: null, 2: null, 3: null },
      lastEventBanner: `发牌完成！由 ${state.players[starter].name} 先叫地主（1~3分）`,
      memory: {
        ...state.memory,
        remainingCountsBySeat: {
          0: state.hands[0].length,
          1: state.hands[1].length,
          2: state.hands[2].length,
          3: state.hands[3].length,
        },
      },
    };
  }
  // Determine Landlord strictly from whoever drew `landlordCard`
  let landlordSeat = state.landlordSeat;
  if (landlordSeat === null) {
    const owner = state.hands.findIndex((h) => h.some((c) => c.id === state.landlordCard.id));
    landlordSeat = owner >= 0 ? owner : 0;
  }
  return assignLandlord(state, landlordSeat, 1);
}

export function drawOneDdzCard(state: DouDizhuState): DouDizhuState {
  if (state.phase !== 'drawing' || state.drawPile.length === 0) {
    return finalizeDdzDeal(state);
  }
  const card = state.drawPile[0];
  const restPile = state.drawPile.slice(1);
  const seat = state.drawTurnSeat;
  const hitLandlordCard = state.rolePref !== 'bid' && card.id === state.landlordCard.id;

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
  const hitLandlordCard = state.rolePref !== 'bid' && drawn.id === state.landlordCard.id;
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

function assignLandlord(
  state: DouDizhuState,
  landlordSeat: number,
  bidAmount = 1,
  customBanner?: string,
): DouDizhuState {
  const players = state.players.map((p) => ({
    ...p,
    team: (p.seat === landlordSeat ? 1 : 0) as 0 | 1,
  }));
  const hands = state.hands.map((h, idx) =>
    idx === landlordSeat ? [...h, ...state.bottomCards] : h.slice(),
  );
  const safeBid = Math.max(1, Math.min(3, bidAmount));
  return {
    ...state,
    phase: 'playing',
    pendingHumanDraw: null,
    players,
    hands,
    landlordSeat,
    highestBid: safeBid,
    bottomCardsRevealed: true,
    currentTurnSeat: landlordSeat,
    lastPlayBySeat: { 0: null, 1: null, 2: null, 3: null },
    lastEventBanner:
      customBanner ??
      (state.rolePref === 'bid'
        ? `${players[landlordSeat].name} 以 ${safeBid} 分成为地主，收入 8 张底牌并先出！`
        : `${players[landlordSeat].name} 抽中 ${formatCardTag(state.landlordCard)} 成为地主，收入 8 张底牌并先出！`),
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
  subtitleZh: '4人双副牌 · 1地主对3农民 · 8张底牌 · 先走完者胜',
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
    const bidStarterSeat = cryptoRandomInt(4);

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
      rolePref,
      landlordCard,
      hands: [[], [], [], []],
      bidStarterSeat,
      bidsBySeat: { 0: null, 1: null, 2: null, 3: null },
      highestBidderSeat: null,
      highestBid: rolePref === 'bid' ? 0 : 1,
      landlordSeat: null,
      currentTurnSeat: 0,
      tableCombo: null,
      tableComboSeat: null,
      lastPlayBySeat: { 0: null, 1: null, 2: null, 3: null },
      playCountBySeat: { 0: 0, 1: 0, 2: 0, 3: 0 },
      lastEventBanner:
        rolePref === 'bid'
          ? '发牌完成后进入叫地主（1~3分）'
          : `抽牌定地主：抽中 ${formatCardTag(landlordCard)} 者成为地主`,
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
    if (state.phase === 'bidding') {
      return state.players.map((p) => (p.seat === (state.highestBidderSeat ?? state.bidStarterSeat ?? 0) ? 1 : 0));
    }
    return state.players.map((p) => p.team);
  },

  isTerminal(state: DouDizhuState): boolean {
    return state.phase === 'round_over';
  },

  generateLegalMoves(state: DouDizhuState, seat: number): GameMove[] {
    return generateDdzMoves(state, seat);
  },

  applyMove(state: DouDizhuState, move: GameMove): DouDizhuState {
    // Bidding phase (叫地主 1~3 分)
    if (state.phase === 'bidding' && move.type === 'bid' && move.seat === state.currentTurnSeat) {
      const bid = Number(move.meta?.bid ?? 0);
      if (bid !== 0 && (bid <= state.highestBid || bid > 3)) return state;

      const bidsBySeat: Record<number, number | null> = {
        ...(state.bidsBySeat ?? { 0: null, 1: null, 2: null, 3: null }),
        [move.seat]: bid,
      };
      const highestBid = bid > state.highestBid ? bid : state.highestBid;
      const highestBidderSeat = bid > state.highestBid ? move.seat : (state.highestBidderSeat ?? null);
      const nextHistory = [
        ...state.history,
        {
          turn: state.turnCounter + 1,
          seat: move.seat,
          actionType: 'bid' as const,
          cards: [],
          label: bid === 0 ? '不叫' : `叫 ${bid} 分`,
          timestamp: Date.now(),
        },
      ];
      const baseNext: DouDizhuState = {
        ...state,
        bidsBySeat,
        highestBid,
        highestBidderSeat,
        history: nextHistory,
        turnCounter: state.turnCounter + 1,
      };

      // Immediate Landlord on 3-point call!
      if (bid === 3) {
        return assignLandlord(baseNext, move.seat, 3);
      }

      // Check if all 4 players have acted
      const allActed = [0, 1, 2, 3].every((s) => bidsBySeat[s] !== null && bidsBySeat[s] !== undefined);
      if (allActed) {
        if (highestBidderSeat !== null && highestBid > 0) {
          return assignLandlord(baseNext, highestBidderSeat, highestBid);
        }
        const fallbackSeat = state.bidStarterSeat ?? 0;
        return assignLandlord(
          baseNext,
          fallbackSeat,
          1,
          `四家均不叫，由先叫者 ${state.players[fallbackSeat].name} 1分成为地主！`,
        );
      }

      const nextSeat = (move.seat + 1) % 4;
      return {
        ...baseNext,
        currentTurnSeat: nextSeat,
        lastEventBanner: `${state.players[move.seat].name}${bid === 0 ? '不叫' : `叫 ${bid} 分`}，轮到 ${state.players[nextSeat].name} 叫分`,
      };
    }

    // Playing phase
    if (state.phase !== 'playing' || move.seat !== state.currentTurnSeat) return state;

    const hands = state.hands.slice();
    const lastPlayBySeat = { ...state.lastPlayBySeat };
    const playCountBySeat = { ...state.playCountBySeat };
    let { playedCardIds, playedBySeat, passedOnRanksBySeat } = state.memory;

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

      playedCardIds = playedCardIds.slice();
      playedBySeat = { ...playedBySeat, [move.seat]: playedBySeat[move.seat].slice() };
      for (const c of move.cards) {
        playedCardIds.push(c.id);
        playedBySeat[move.seat].push(c);
      }

      if (combo.bombPower > 0) {
        eventBanner = combo.label;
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

        return {
          ...state,
          phase: 'round_over',
          hands,
          tableCombo,
          tableComboSeat,
          lastPlayBySeat,
          playCountBySeat,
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
            baseBid: state.highestBid,
            summary: `${landlordWon ? '地主' : '农民阵营'}获胜${isSpring ? '（春天）' : ''}`,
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
        passedOnRanksBySeat = { ...passedOnRanksBySeat, [move.seat]: [...passedOnRanksBySeat[move.seat], state.tableCombo.mainValue] };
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

};

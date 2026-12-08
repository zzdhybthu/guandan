import { landlordTablePolicy } from './ai/tablePolicy';
import { landlordRunout } from './ai/runout';
import { openLandlordWins } from './ai/openEndgame';
import { hiddenLandlordWins } from './ai/hiddenEndgame';
import { landlordHandLikelihood } from './ai/remainingHand';
import { straightSignal } from './ai/straightSignal';
import { declinedExitLikelihood } from './ai/belief';
import { planDdzLeads } from './ai/plan';
import { endgameUtility, winUtility } from './ai/value';
import { auctionValues } from './ai/auction';
import { allHandsDeducible, naturalRankCounts, responseCache, sheddingTactics } from '../../ai/observed';
import { createDeck, createFastRng, cryptoRandomInt, cryptoShuffle } from '../../core/random';
import { createEmptyCardMemory, determinizeWorld, getVisibleSeats, type DeterminizeWorldParams } from '../../core/memory';
import { Card, GameConfig, PlayerMeta, RANK_LABELS, SUIT_SYMBOLS, VisionMode } from '../../core/types';
import { GameMove, GamePlugin } from '../../core/registry';
import { DdzCombo, DouDizhuState } from './types';
import { remainingLandlordCards, analyzeDdzCombo, canDdzBeat, getDdzStrength } from './rules';
import { evaluateDdzHand, generateDdzCombos, generateDdzMoves } from './moves';
import { computeEpistemicMoveBonus } from '../../ai/epistemic';

const knownReplies = responseCache((hand) => generateDdzCombos(hand, null));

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

  evaluateState(state: DouDizhuState, perspectiveTeam: 0 | 1): number {
    if (state.phase === 'round_over' && state.roundResult) {
      const winnerTeam: 0 | 1 = state.roundResult.landlordWon ? 1 : 0;
      return (winnerTeam === perspectiveTeam ? 1 : -1) * 1200;
    }

    if (state.phase === 'bidding') {
      const provLandlord = state.highestBidderSeat ?? state.bidStarterSeat ?? 0;
      const provLandlordHand = [...state.hands[provLandlord], ...state.bottomCards];
      const landlordVal = evaluateDdzHand(provLandlordHand);
      const peasants = [0, 1, 2, 3].filter((s) => s !== provLandlord);
      const pVals = peasants.map((s) => evaluateDdzHand(state.hands[s])).sort((a, b) => b - a);
      const landlordAdv = landlordVal * 1.24 - (pVals[0] * 0.9 + pVals[1] * 0.32 + pVals[2] * 0.14) - 24;
      return perspectiveTeam === 1 ? landlordAdv : -landlordAdv;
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
    // Balanced 1.34 vs (0.88 + 0.32 + 0.14 = 1.34) total weight so static eval has ZERO team bias!
    let team1Score = landlordVal * 1.34;
    let team0Score = pVals[0] * 0.88 + pVals[1] * 0.32 + pVals[2] * 0.14;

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

    // During bidding, no teams exist yet -> `teammate` vision MUST ONLY see observerSeat (zero leakage!)
    const teams = state.players.map((p) => p.team);
    const visibleSeats =
      state.phase === 'bidding' ? new Set<number>([observerSeat]) : getVisibleSeats(observerSeat, teams, vision);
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
      const stillHeldBottom = remainingLandlordCards(state);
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

    // When bottom cards are NOT yet revealed (e.g. during bidding!), sample 8 unknown bottom cards
    // from the unseen pool so real unrevealed bottom cards are NEVER leaked!
    const params: DeterminizeWorldParams = {
      deckCount: 2,
      seatCount: 4,
      visibleHands,
      remainingCountsBySeat: state.memory.remainingCountsBySeat,
      playedCardIds: state.memory.playedCardIds,
      extraKnownHiddenCards: [],
      unknownBottomCount: state.bottomCardsRevealed ? 0 : state.bottomCards.length,
      pinnedHiddenCardsBySeat,
      passedMaxSingleStrengthBySeat,
      cardSingleStrengthFn: (c) => getDdzStrength(c.rank),
      seed,
    };
    const exitLikelihood = declinedExitLikelihood(state, visibleSeats);
    function draw(drawSeed: number) {
      let candidate = determinizeWorld({ ...params, seed: drawSeed });
      if (exitLikelihood) {
        const rng = createFastRng(drawSeed ^ 0x5b19de77);
        for (let i = 1; i <= 4 && rng() > exitLikelihood(candidate.hands); i++) {
          candidate = determinizeWorld({ ...params, seed: drawSeed + Math.imul(i, 0x9e3779b1) });
        }
      }
      return candidate;
    }
    let world = draw(seed);
    const handLikelihood = landlordHandLikelihood(state, observerSeat, vision);
    if (handLikelihood) {
      const rng = createFastRng(seed ^ 0x4c38a1bf);
      const alternative = draw(Math.floor(rng() * 0xffffffff));
      const a = handLikelihood(world), b = handLikelihood(alternative);
      if (b > a && rng() * (a + b) < b - a) world = alternative;
    }

    return {
      ...state,
      hands: world.hands,
      bottomCards: state.bottomCardsRevealed ? state.bottomCards : world.sampledBottom,
    };
  },

  hashState(state: DouDizhuState): string {
    const h = state.hands.map((hand) => hand.map((c) => c.rank).sort((a, b) => a - b).join(','));
    const tc = state.tableCombo
      ? `${state.tableCombo.type}:${state.tableCombo.mainValue}:${state.tableCombo.chainLength}:${state.tableCombo.bombPower}:${state.tableComboSeat}`
      : 'free';
    const bidSig =
      state.phase === 'bidding'
        ? `b:${state.highestBid}:${state.highestBidderSeat}:${[0, 1, 2, 3].map((s) => state.bidsBySeat?.[s] ?? '_').join(',')}`
        : '';
    // Identical remaining cards can result from one large play or several
    // smaller ones. The learned cutoff value uses these opening-play counts.
    const owner = state.landlordSeat;
    const opening = owner === null ? '' : Math.min(2, state.playCountBySeat[owner]) + '/' +
      Number(state.players.some(p => p.seat !== owner && state.playCountBySeat[p.seat] > 0));
    return `ddz4|${state.phase}|${state.currentTurnSeat}|${tc}|${bidSig}|${opening}|${h.join('|')}`;
  },

  expandRootMoves(state, seat, moves) {
    if (state.hands.reduce((n, h) => n + h.length, 0) <= 26 ||
      !moves.some(m => { const c = m.meta?.combo as DdzCombo | undefined; return c?.type === 'airplane_pairs' && c.chainLength === 2; })) return moves;
    return generateDdzMoves(state, seat, true);
  },
  prepareBelief(state, seat, vision) {
    if (vision === 'all' || state.phase !== 'playing') return;
    const visible = getVisibleSeats(seat, state.players.map(p => p.team), vision);
    const signal = straightSignal(state, visible);
    if (signal) return world => signal.likelihood(world.hands);
  },
  pruneEndgame(state, seat, vision, depth, moves, deadline) {
    if (!allHandsDeducible(state, seat, vision)) return hiddenLandlordWins(state, seat, vision, depth, moves, deadline);
    const total = state.hands.reduce((n, h) => n + h.length, 0);
    if (depth < 16 || state.phase !== 'playing' || total <= 10 || total > 36 || state.hands.some(h => h.length > 12)) return;
    const known = vision === 'all' ? state : DouDizhuPlugin.createDeterminizedState(state, seat, vision, 0x13579bdf);
    return openLandlordWins(known, seat, depth, moves, deadline);
  },
  evaluateAuction: auctionValues,
  rolloutUtility: winUtility,
  evaluateEndgame: (state, team) => endgameUtility(state, team, DouDizhuPlugin.evaluateState(state, team)),

  proveRunout: landlordRunout,
  prepareHumanPolicy: (state, seat, experienced) => experienced ? undefined : landlordTablePolicy(state, seat),
  prepareRootPlan: (state, seat, _vision, depth) => state.phase === 'playing' ? planDdzLeads(state.hands[seat], depth) : () => 0,

  prepareTactics(state, seat, vision) {
    if (state.phase !== 'playing') return () => 0;
    return sheddingTactics(state, seat, vision, (hand) => {
      const combo = analyzeDdzCombo(hand);
      return combo ? [combo] : [];
    }, (hand) => knownReplies(hand, 0), canDdzBeat);
  },

  scoreMoveForOrdering(state: DouDizhuState, move: GameMove): number {
    if (move.type === 'bid') {
      const bid = Number(move.meta?.bid ?? 0);
      const handVal = evaluateDdzHand(state.hands[move.seat]);
      // Rough strength thresholds for ordering (search evaluates exact EV!)
      if (handVal >= 95) return bid === 3 ? 95 : bid === 2 ? 80 : bid === 1 ? 65 : 20;
      if (handVal >= 65) return bid === 2 ? 90 : bid === 1 ? 82 : bid === 3 ? 55 : 40;
      if (handVal >= 40) return bid === 1 ? 88 : bid === 0 ? 78 : 30;
      return bid === 0 ? 95 : 25 - bid * 5;
    }
    if (move.type === 'pass') {
      const myTeam = state.players[move.seat].team;
      const partnerOwns =
        state.tableComboSeat !== null &&
        state.players[state.tableComboSeat].team === myTeam &&
        state.tableCombo !== null;
      const partnerCards = partnerOwns && state.tableComboSeat !== null ? state.hands[state.tableComboSeat].length : 25;
      const epPass = computeEpistemicMoveBonus({
        gameId: 'doudizhu',
        players: state.players,
        seat: move.seat,
        move,
        myHand: state.hands[move.seat],
        isFreeLead: false,
        partnerOwnsTable: partnerOwns,
        partnerCardCount: partnerCards,
        minEnemyCardCount: Math.min(
          ...[0, 1, 2, 3]
            .filter((s) => state.players[s].team !== myTeam && state.hands[s].length > 0)
            .map((s) => state.hands[s].length),
          33,
        ),
        cardCount: state.tableCombo?.cardCount ?? 0,
        mainValue: state.tableCombo?.mainValue ?? 0,
      });
      if (partnerOwns && state.tableCombo) {
        if (
          state.tableCombo.bombPower > 0 ||
          state.tableCombo.cardCount >= 2 ||
          state.tableCombo.mainValue >= 11 ||
          partnerCards <= 8
        ) {
          return 94 + epPass;
        }
        return 58 + epPass;
      }
      return 32 + epPass;
    }
    const combo = move.meta?.combo as DdzCombo | undefined;
    if (!combo) return 50;
    const hand = state.hands[move.seat];
    const myCards = hand.length;
    if (move.cards && move.cards.length === myCards) return 1000;

    // Count rank multiplicities so playouts NEVER recklessly dismantle 4+ bombs (e.g. via 四带二!)
    const rankCounts = naturalRankCounts(hand);

    const myTeam = state.players[move.seat].team;
    const minEnemyCards = Math.min(
      ...[0, 1, 2, 3]
        .filter((s) => state.players[s].team !== myTeam && state.hands[s].length > 0)
        .map((s) => state.hands[s].length),
      33,
    );
    const enemyUrgent = minEnemyCards <= 5;
    const partnerOwnsTable =
      state.tableComboSeat !== null && state.players[state.tableComboSeat].team === myTeam;
    const partnerCards =
      partnerOwnsTable && state.tableComboSeat !== null ? state.hands[state.tableComboSeat].length : 25;

    let publicOwnIds: Set<string> | undefined;
    if (state.bottomCardsRevealed && state.landlordSeat === move.seat) {
      const known = remainingLandlordCards(state).slice();
      publicOwnIds = new Set();
      for (const card of move.cards ?? []) {
        const i = known.findIndex(c => c.rank === card.rank && c.suit === card.suit);
        if (i >= 0) { known.splice(i, 1); publicOwnIds.add(card.id); }
      }
    }

    const epistemicBonus = computeEpistemicMoveBonus({
      gameId: 'doudizhu',
      players: state.players,
      seat: move.seat,
      move,
      myHand: hand,
      isFreeLead: state.tableCombo === null,
      partnerOwnsTable,
      partnerCardCount: partnerCards,
      minEnemyCardCount: minEnemyCards,
      publiclyKnownOwnCardIds: publicOwnIds,
      bombPower: combo.bombPower,
      cardCount: combo.cardCount,
      mainValue: combo.mainValue,
    });

    if (combo.bombPower > 0) {
      if (partnerOwnsTable) return -50 - combo.bombPower;
      if (state.tableCombo === null) {
        return (myCards <= 8 ? 46 - combo.bombPower * 0.8 : 10 - combo.bombPower) + epistemicBonus;
      }
      if (enemyUrgent) return 78 - combo.bombPower * 0.8;
      if (myCards <= 9 && (state.tableCombo.cardCount >= 5 || state.tableCombo.mainValue >= 15)) {
        return 38 - combo.bombPower * 0.8 + epistemicBonus * 0.5;
      }
      return 18 - combo.bombPower * 0.8 + epistemicBonus;
    }

    // Structural integrity penalties (critical for strong playouts & priors!)
    let penalty = 0;
    const cardsUsed = move.cards ?? [];
    if (cardsUsed.some((c) => (rankCounts.get(c.rank) ?? 0) >= 4)) {
      // Never tear apart a 4..8-card bomb to play 四带二 / straight / single unless endgame sprint!
      penalty += myCards <= 9 ? 20 : 55;
    }
    const attached = combo.type === 'triple_one' || combo.type === 'triple_pair' ||
      combo.type.startsWith('four_two') || combo.type.startsWith('airplane_');
    if (attached) {
      const bottom = combo.mainValue - combo.chainLength + 1;
      let entryCost = 0;
      for (const card of cardsUsed) {
        const strength = getDdzStrength(card.rank);
        if (strength >= bottom && strength <= combo.mainValue) continue;
        entryCost += strength === 17 ? 23 : strength === 16 ? 18 : strength === 15 ? 14 : strength === 14 ? 5 : 0;
      }
      penalty += entryCost * (myCards - combo.cardCount <= 2 ? 0.35 : 1);
    }
    if (combo.type === 'four_two_singles' || combo.type === 'four_two_pairs') {
      penalty += myCards <= 10 ? 10 : 35;
    }
    if (combo.type === 'single' && myCards > 6 && cardsUsed.length === 1) {
      const cnt = rankCounts.get(cardsUsed[0].rank) ?? 1;
      if (cnt === 2) penalty += 16;
      else if (cnt === 3) penalty += 24;
    }
    if (combo.type === 'pair' && myCards > 6 && cardsUsed.length === 2) {
      if ((rankCounts.get(cardsUsed[0].rank) ?? 2) === 3) penalty += 14;
    }

    // The farmer immediately before the landlord gets the last chance to
    // raise an inexpensive single. Covering with a middle card saves the
    // partner's controls; breaking the middle of a double straight costs an exit.
    if (state.landlordSeat === (move.seat + 1) % 4 && state.tableCombo?.type === 'single' &&
      state.tableCombo.mainValue < 10 && combo.type === 'single' && partnerCards > 4 && !enemyUrgent) {
      const rank = cardsUsed[0].rank, value = combo.mainValue;
      const pairRun = (r: number) => r >= 3 && r <= 14 && (rankCounts.get(r) ?? 0) >= 2;
      const inRun = (rankCounts.get(rank) ?? 0) === 2 && pairRun(rank) &&
        ((pairRun(rank - 2) && pairRun(rank - 1)) || (pairRun(rank - 1) && pairRun(rank + 1)) ||
          (pairRun(rank + 1) && pairRun(rank + 2)));
      // Removing one of a triple still leaves the pair available.
      const cost = rankCounts.get(rank) === 3 ? penalty * 0.45 : penalty;
      return 83 - 3.5 * Math.abs(value - 11) - cost - Number(inRun) * 14 + epistemicBonus;
    }
    if (state.tableCombo === null) {
      // Peasant 顶牌 (blocking): when Landlord sits immediately next and is low on cards, avoid feeding tiny singles!
      const nextSeat = (move.seat + 1) % 4;
      const landlordNextUrgent =
        myTeam === 0 &&
        state.landlordSeat === nextSeat &&
        state.hands[nextSeat].length <= 6;
      if (landlordNextUrgent && combo.type === 'single') {
        return 60 + combo.mainValue * 1.4 - penalty + epistemicBonus;
      }
      return 64 + combo.cardCount * 5.5 - combo.mainValue * 1.5 - penalty + epistemicBonus;
    }
    if (enemyUrgent && combo.type === 'single') return 74 + combo.mainValue * 1.2 - penalty * 0.5 + epistemicBonus;
    return 72 - combo.mainValue * 1.8 + combo.cardCount * 3 - penalty + epistemicBonus;
  },
};

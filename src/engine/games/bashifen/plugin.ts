import { createDeck, cryptoRandomInt, cryptoShuffle } from '../../core/random';
import { createEmptyCardMemory, determinizeWorld, getVisibleSeats } from '../../core/memory';
import { Card, GameConfig, PlayerMeta, RANK_LABELS, Rank, SUIT_NAMES_ZH, SUIT_SYMBOLS, Suit, VisionMode } from '../../core/types';
import { GameMove, GamePlugin } from '../../core/registry';
import {
  BashifenCarryOver,
  BashifenDeclaration,
  BashifenRoundResult,
  BashifenState,
  BashifenTrickPlay,
  EffectiveSuit,
} from './types';
import {
  analyzeBashifenPlay,
  canRuffLead,
  determineBashifenTrickWinner,
  getAvailableDeclarations,
  getBashifenOrderValue,
  getBottomMultiplier,
  getCardPoints,
  getEffectiveSuit,
  isLegalBashifenFollow,
  isTrumpCard,
  sumPoints,
  validateBashifenThrow,
} from './rules';
import { generateBashifenMoves } from './moves';

export function buildBashifenPlayers(config: GameConfig): PlayerMeta[] {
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
      team: 1,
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
      team: 1,
      aiConfig: aiBySeat.get(3),
    },
  ];
}

/**
 * Applies a Trump Declaration (亮主 / 反主) during drawing or declaring phase!
 */
export function applyBashifenDeclaration(state: BashifenState, decl: BashifenDeclaration): BashifenState {
  const suitName = decl.suit === 'joker' ? '无主' : SUIT_NAMES_ZH[decl.suit];
  const actionName = state.declaration ? '反主' : '亮主';
  const bankerSeat = state.isFirstRound ? decl.seat : state.bankerSeat;
  return {
    ...state,
    trumpSuit: decl.suit,
    declaration: decl,
    bankerSeat,
    lastEventBanner: `${state.players[decl.seat].name} ${actionName} · ${suitName}！`,
    history: [
      ...state.history,
      {
        turn: state.turnCounter + 1,
        seat: decl.seat,
        actionType: 'declare',
        cards: decl.cards,
        label: `${actionName} ${suitName}`,
        timestamp: Date.now(),
      },
    ],
    turnCounter: state.turnCounter + 1,
  };
}

/**
 * AI automatic check during drawing: if AI draws a level card and has a strong suit, may declare/counter-declare trump!
 */
function maybeAiAutoDeclare(state: BashifenState, seat: number): BashifenState {
  if (seat === 0) return state;
  const hand = state.hands[seat];
  const opts = getAvailableDeclarations(hand, seat, state.currentLevel, state.declaration);
  if (opts.length === 0) return state;

  // Prefer declaring if AI has >= 4 cards in that suit (or pair level card)
  for (const opt of opts.slice().reverse()) {
    if (opt.strength >= 2) {
      return applyBashifenDeclaration(state, opt);
    }
    const suitLen = hand.filter((c) => c.suit === opt.suit).length;
    if (!state.declaration && suitLen >= 4) {
      return applyBashifenDeclaration(state, opt);
    }
  }
  return state;
}

/**
 * After all 100 cards are drawn, finalize trump (flip bottom card if nobody declared)
 * and give 8 bottom cards to Banker to enter `burying` phase!
 */
function formatCardTag(card: Card): string {
  return card.suit === 'joker' ? RANK_LABELS[card.rank] : `${SUIT_SYMBOLS[card.suit]}${RANK_LABELS[card.rank]}`;
}

export function finalizeBashifenDeal(state: BashifenState): BashifenState {
  let trumpSuit = state.trumpSuit;
  let bankerSeat = state.bankerSeat;
  let starterSeat = state.starterSeat;
  if (state.isFirstRound && state.starterCard) {
    const owner = state.hands.findIndex((h) => h.some((c) => c.id === state.starterCard!.id));
    if (owner >= 0) starterSeat = owner;
    if (!state.declaration) {
      bankerSeat = starterSeat;
    }
  }
  let banner = '';

  if (!trumpSuit) {
    // Flip first non-joker card in bottomCards to decide trump suit
    const firstNatural = state.bottomCards.find((c) => c.suit !== 'joker');
    trumpSuit = firstNatural ? firstNatural.suit : 'spade';
    banner = state.isFirstRound && state.starterCard
      ? `无人亮主 · 翻底定主：${SUIT_NAMES_ZH[trumpSuit]}（${state.players[bankerSeat].name} 抽中 ${formatCardTag(state.starterCard)} 坐庄）`
      : `无人亮主 · 翻底定主：${SUIT_NAMES_ZH[trumpSuit]}！`;
  } else {
    banner = `${state.players[bankerSeat].name} 坐庄，获得 8 张底牌并扣底`;
  }

  const hands = state.hands.map((h, i) =>
    i === bankerSeat ? [...h, ...state.bottomCards] : h.slice(),
  );

  return {
    ...state,
    phase: 'burying',
    pendingHumanDraw: null,
    trumpSuit,
    bankerSeat,
    starterSeat,
    hands,
    currentTurnSeat: bankerSeat,
    trickLeaderSeat: bankerSeat,
    lastEventBanner: banner,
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

export function drawOneBashifenCard(state: BashifenState): BashifenState {
  if (state.phase !== 'drawing' || state.drawPile.length === 0) {
    return finalizeBashifenDeal(state);
  }
  const card = state.drawPile[0];
  const restPile = state.drawPile.slice(1);
  const seat = state.drawTurnSeat;
  const hitStarter = state.isFirstRound && state.starterCard !== null && card.id === state.starterCard.id;

  if (seat === 0) {
    return {
      ...state,
      drawPile: restPile,
      pendingHumanDraw: card,
      starterSeat: hitStarter ? 0 : state.starterSeat,
      bankerSeat: hitStarter && !state.declaration ? 0 : state.bankerSeat,
      lastEventBanner:
        hitStarter && !state.declaration
          ? `你抽中定庄牌 ${formatCardTag(card)}（未亮主则由你坐庄）`
          : state.lastEventBanner,
    };
  }

  const hands = state.hands.map((h, i) => (i === seat ? [...h, card] : h));
  let updated: BashifenState = {
    ...state,
    drawPile: restPile,
    hands,
    drawTurnSeat: (seat + 1) % 4,
    starterSeat: hitStarter ? seat : state.starterSeat,
    bankerSeat: hitStarter && !state.declaration ? seat : state.bankerSeat,
    lastEventBanner:
      hitStarter && !state.declaration
        ? `${state.players[seat].name} 抽中定庄牌 ${formatCardTag(card)}`
        : state.lastEventBanner,
    memory: {
      ...state.memory,
      remainingCountsBySeat: {
        ...state.memory.remainingCountsBySeat,
        [seat]: hands[seat].length,
      },
    },
  };
  updated = maybeAiAutoDeclare(updated, seat);
  if (restPile.length === 0) return finalizeBashifenDeal(updated);
  return updated;
}

export function placeHumanBashifenDraw(state: BashifenState, insertIndex: number): BashifenState {
  if (!state.pendingHumanDraw) return state;
  const drawn = state.pendingHumanDraw;
  const myHand = state.hands[0].slice();
  const idx = Math.max(0, Math.min(insertIndex, myHand.length));
  myHand.splice(idx, 0, drawn);
  const hands = state.hands.map((h, i) => (i === 0 ? myHand : h));
  const hitStarter = state.isFirstRound && state.starterCard !== null && drawn.id === state.starterCard.id;
  const updated: BashifenState = {
    ...state,
    hands,
    pendingHumanDraw: null,
    drawTurnSeat: 1,
    starterSeat: hitStarter ? 0 : state.starterSeat,
    bankerSeat: hitStarter && !state.declaration ? 0 : state.bankerSeat,
    memory: {
      ...state.memory,
      remainingCountsBySeat: {
        ...state.memory.remainingCountsBySeat,
        0: myHand.length,
      },
    },
  };
  if (updated.drawPile.length === 0) return finalizeBashifenDeal(updated);
  return updated;
}

function advanceLevel(lv: Rank, gain: number): Rank {
  return Math.min(14, lv + gain) as Rank;
}

function finalizeBashifenRound(
  state: BashifenState,
  lastWinningPlay: BashifenTrickPlay,
): BashifenRoundResult {
  const bankerTeam: 0 | 1 = (state.bankerSeat % 2) as 0 | 1;
  const defenderTeam: 0 | 1 = (1 - bankerTeam) as 0 | 1;
  const lastWinnerTeam = lastWinningPlay.seat % 2;

  let bottomBonus = 0;
  let bottomMultiplier = 0;
  if (lastWinnerTeam === defenderTeam) {
    bottomMultiplier = getBottomMultiplier(lastWinningPlay.analysis);
    bottomBonus = sumPoints(state.bottomCards) * bottomMultiplier;
  }

  const totalDefenderPoints = state.defenderPoints + bottomBonus;
  const defendersFlipped = totalDefenderPoints >= 80;
  const winningTeam: 0 | 1 = defendersFlipped ? defenderTeam : bankerTeam;

  let levelGain = 0;
  let nextBankerSeat = state.bankerSeat;
  const nextLevels: [Rank, Rank] = [state.teamLevels[0], state.teamLevels[1]];

  if (!defendersFlipped) {
    // Banker team wins and levels up!
    if (totalDefenderPoints === 0) levelGain = 3;
    else if (totalDefenderPoints < 40) levelGain = 2;
    else levelGain = 1;
    nextLevels[bankerTeam] = advanceLevel(nextLevels[bankerTeam], levelGain);
    nextBankerSeat = (state.bankerSeat + 2) % 4; // Partner takes banker seat
  } else {
    // Defenders take over!
    levelGain = Math.floor((totalDefenderPoints - 80) / 40);
    nextLevels[defenderTeam] = advanceLevel(nextLevels[defenderTeam], levelGain);
    nextBankerSeat = (state.bankerSeat + 1) % 4; // Right-hand defender becomes banker
  }

  const teamLabel = winningTeam === 0 ? '我方（南/北）' : '敌方（东/西）';
  const summary = defendersFlipped
    ? `闲家抓满 ${totalDefenderPoints} 分上台！${teamLabel}升 ${levelGain} 级${bottomBonus > 0 ? `（抠底 ×${bottomMultiplier} 得 ${bottomBonus} 分）` : ''}`
    : `庄家守庄成功（闲家仅得 ${totalDefenderPoints} 分）！${teamLabel}连升 ${levelGain} 级`;

  return {
    defenderPoints: totalDefenderPoints,
    bottomBonus,
    bottomMultiplier,
    defendersFlipped,
    winningTeam,
    levelGain,
    nextTeamLevels: nextLevels,
    nextBankerSeat,
    summary,
  };
}

export const BashifenPlugin: GamePlugin<BashifenState> = {
  id: 'bashifen',
  nameZh: '打八十分',
  subtitleZh: '4人双副牌 · 亮主扣底 · 拖拉机抓分升级',
  seatCount: 4,
  deckCount: 2,
  handSize: 25,

  createInitialState(config: GameConfig, carryOver?: unknown): BashifenState {
    const co = carryOver as BashifenCarryOver | undefined;
    const startLv: Rank = config.startingLevel ?? 2;
    const teamLevels: [Rank, Rank] = co?.teamLevels ?? [startLv, startLv];
    const isFirstRound = !co;
    const bankerSeat = co?.bankerSeat ?? 0;
    const bankerTeam = (bankerSeat % 2) as 0 | 1;
    const currentLevel = teamLevels[bankerTeam];
    const shuffled = cryptoShuffle(createDeck(2));
    const drawPile = shuffled.slice(0, 100);
    const bottomCards = shuffled.slice(100, 108);
    const starterCard = isFirstRound ? drawPile[cryptoRandomInt(drawPile.length)] : null;

    return {
      gameId: 'bashifen',
      phase: 'drawing',
      roundNumber: co?.roundNumber ?? 1,
      players: buildBashifenPlayers(config),
      teamLevels,
      bankerSeat,
      currentLevel,
      isFirstRound,
      trumpSuit: null,
      declaration: null,
      drawPile,
      bottomCards,
      bottomRevealed: false,
      drawTurnSeat: 0,
      pendingHumanDraw: null,
      starterCard,
      starterSeat: bankerSeat,
      hands: [[], [], [], []],
      currentTurnSeat: bankerSeat,
      trickLeaderSeat: bankerSeat,
      currentTrick: [],
      lastCompletedTrick: null,
      lastPlayBySeat: { 0: null, 1: null, 2: null, 3: null },
      defenderPoints: 0,
      capturedPointCards: [],
      lastEventBanner: starterCard
        ? `首局抽牌定庄：抽中 ${formatCardTag(starterCard)} 者为默认庄家（亦可亮主抢庄）`
        : null,
      memory: createEmptyCardMemory(2, 4),
      history: [],
      turnCounter: 0,
      roundResult: null,
    };
  },

  getCurrentSeat(state: BashifenState): number {
    if (state.phase === 'round_over') return -1;
    if (state.phase === 'drawing') return state.drawTurnSeat;
    if (state.phase === 'burying') return state.bankerSeat;
    return state.currentTurnSeat;
  },

  getTeams(state: BashifenState): (0 | 1)[] {
    return state.players.map((p) => p.team);
  },

  isTerminal(state: BashifenState): boolean {
    return state.phase === 'round_over';
  },

  generateLegalMoves(state: BashifenState, seat: number): GameMove[] {
    return generateBashifenMoves(state, seat);
  },

  applyMove(state: BashifenState, move: GameMove): BashifenState {
    // Burying phase
    if (state.phase === 'burying' && move.type === 'bury' && move.seat === state.bankerSeat) {
      if (!move.cards || move.cards.length !== 8) return state;
      const buryIds = new Set(move.cards.map((c) => c.id));
      const newHand = state.hands[move.seat].filter((c) => !buryIds.has(c.id));
      if (newHand.length !== 25) return state;
      const hands = state.hands.map((h, i) => (i === move.seat ? newHand : h.slice()));
      return {
        ...state,
        phase: 'playing',
        hands,
        bottomCards: move.cards.slice(),
        currentTurnSeat: state.bankerSeat,
        trickLeaderSeat: state.bankerSeat,
        lastEventBanner: `${state.players[state.bankerSeat].name} 扣底完成，先出首轮牌！`,
        memory: {
          ...state.memory,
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
            actionType: 'bury',
            cards: [], // Keep buried cards private in public history!
            label: '扣底 8 张',
            timestamp: Date.now(),
          },
        ],
        turnCounter: state.turnCounter + 1,
      };
    }

    // Playing phase
    if (state.phase !== 'playing' || move.seat !== state.currentTurnSeat || !move.cards || move.cards.length === 0) {
      return state;
    }

    const level = state.currentLevel;
    const trump = state.trumpSuit;
    let actualCards = move.cards.slice();
    let eventBanner: string | null = null;

    const isLead = state.currentTrick.length === 0;
    if (isLead) {
      const check = analyzeBashifenPlay(actualCards, level, trump);
      if (!check.valid) return state;
      if (check.structureType === 'throw') {
        const tv = validateBashifenThrow(actualCards, move.seat, state.hands, level, trump);
        if (!tv.succeeded) {
          actualCards = tv.forcedCards;
          eventBanner = `${state.players[move.seat].name} 甩牌失败！强制出最小牌`;
        }
      }
    } else {
      const leadAnalysis = state.currentTrick[0].analysis;
      const check = isLegalBashifenFollow(actualCards, state.hands[move.seat], leadAnalysis, level, trump);
      if (!check.legal) return state;
    }

    const analysis = analyzeBashifenPlay(actualCards, level, trump);
    const isRuff = !isLead && canRuffLead(analysis, state.currentTrick[0].analysis);

    const removeIds = new Set(actualCards.map((c) => c.id));
    const hands = state.hands.map((h, i) =>
      i === move.seat ? h.filter((c) => !removeIds.has(c.id)) : h.slice(),
    );

    const playedCardIds = state.memory.playedCardIds.slice();
    const playedBySeat: Record<number, Card[]> = {
      0: state.memory.playedBySeat[0].slice(),
      1: state.memory.playedBySeat[1].slice(),
      2: state.memory.playedBySeat[2].slice(),
      3: state.memory.playedBySeat[3].slice(),
    };
    const voidSuitsBySeat: Record<number, Suit[]> = {
      0: state.memory.voidSuitsBySeat[0].slice(),
      1: state.memory.voidSuitsBySeat[1].slice(),
      2: state.memory.voidSuitsBySeat[2].slice(),
      3: state.memory.voidSuitsBySeat[3].slice(),
    };

    for (const c of actualCards) {
      playedCardIds.push(c.id);
      playedBySeat[move.seat].push(c);
    }

    // Legal public CardMemory inference: if player failed to follow a non-trump suit, mark that suit void!
    if (!isLead) {
      const ledSuit = state.currentTrick[0].analysis.effectiveSuit;
      if (ledSuit !== 'trump' && ledSuit !== 'mixed') {
        const hadNonLed = actualCards.some((c) => getEffectiveSuit(c, level, trump) !== ledSuit);
        if (hadNonLed && !voidSuitsBySeat[move.seat].includes(ledSuit)) {
          voidSuitsBySeat[move.seat].push(ledSuit);
        }
      }
    }

    const lastPlayBySeat: Record<number, { cards: Card[]; label: string; isRuff?: boolean } | null> = isLead
      ? { 0: null, 1: null, 2: null, 3: null }
      : { ...state.lastPlayBySeat };

    const trickPlay: BashifenTrickPlay = {
      seat: move.seat,
      cards: actualCards,
      analysis,
      isRuff,
    };
    lastPlayBySeat[move.seat] = {
      cards: actualCards,
      label: isRuff ? `毙牌 · ${analysis.label}` : analysis.label || '垫牌',
      isRuff,
    };

    const currentTrick = [...state.currentTrick, trickPlay];

    // If trick has < 4 plays, move to next seat
    if (currentTrick.length < 4) {
      return {
        ...state,
        hands,
        currentTrick,
        lastPlayBySeat,
        currentTurnSeat: (move.seat + 1) % 4,
        lastEventBanner: isRuff ? `${state.players[move.seat].name} 主牌毙牌！` : eventBanner,
        memory: {
          ...state.memory,
          playedCardIds,
          playedBySeat,
          voidSuitsBySeat,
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
            cards: actualCards,
            label: lastPlayBySeat[move.seat]!.label,
            timestamp: Date.now(),
          },
        ],
        turnCounter: state.turnCounter + 1,
      };
    }

    // Complete trick (4 plays)!
    const winnerIdx = determineBashifenTrickWinner(currentTrick);
    const winningPlay = currentTrick[winnerIdx];
    const winnerSeat = winningPlay.seat;
    const allTrickCards = currentTrick.flatMap((p) => p.cards);
    const trickPointCards = allTrickCards.filter((c) => getCardPoints(c) > 0);
    const trickPoints = sumPoints(trickPointCards);

    const bankerTeam = state.bankerSeat % 2;
    const defendersWonTrick = winnerSeat % 2 !== bankerTeam;
    const newDefenderPoints = state.defenderPoints + (defendersWonTrick ? trickPoints : 0);
    const newCapturedPoints = defendersWonTrick
      ? [...state.capturedPointCards, ...trickPointCards]
      : state.capturedPointCards;

    const allEmpty = hands.every((h) => h.length === 0);

    const nextStateBase: BashifenState = {
      ...state,
      hands,
      currentTrick: [],
      lastCompletedTrick: {
        plays: currentTrick,
        winnerSeat,
        pointsWon: defendersWonTrick ? trickPoints : 0,
      },
      lastPlayBySeat,
      currentTurnSeat: winnerSeat,
      trickLeaderSeat: winnerSeat,
      defenderPoints: newDefenderPoints,
      capturedPointCards: newCapturedPoints,
      lastEventBanner:
        trickPoints > 0 && defendersWonTrick
          ? `${state.players[winnerSeat].name} 赢墩！闲家抓分 +${trickPoints}`
          : `${state.players[winnerSeat].name} 赢得本墩`,
      memory: {
        ...state.memory,
        playedCardIds,
        playedBySeat,
        voidSuitsBySeat,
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
          cards: actualCards,
          label: lastPlayBySeat[move.seat]!.label,
          timestamp: Date.now(),
        },
      ],
      turnCounter: state.turnCounter + 1,
    };

    if (allEmpty) {
      const result = finalizeBashifenRound(nextStateBase, winningPlay);
      return {
        ...nextStateBase,
        phase: 'round_over',
        bottomRevealed: true,
        defenderPoints: result.defenderPoints,
        roundResult: result,
        lastEventBanner: result.summary,
      };
    }

    return nextStateBase;
  },

  evaluateState(state: BashifenState, perspectiveTeam: 0 | 1): number {
    const bankerTeam: 0 | 1 = (state.bankerSeat % 2) as 0 | 1;
    const defenderTeam: 0 | 1 = (1 - bankerTeam) as 0 | 1;

    if (state.phase === 'round_over' && state.roundResult) {
      const sign = state.roundResult.winningTeam === perspectiveTeam ? 1 : -1;
      return sign * (1000 + state.roundResult.levelGain * 200 + Math.abs(state.roundResult.defenderPoints - 80) * 2);
    }

    // Score from Defender's perspective first, then flip if perspectiveTeam === bankerTeam
    let defenderScore = (state.defenderPoints - 40) * 6.5;
    // Reward crossing Bashifen level-up thresholds (40 / 80 / 120 / 160 points!)
    if (state.defenderPoints >= 80) defenderScore += 75;
    if (state.defenderPoints >= 120) defenderScore += 45;
    if (state.defenderPoints >= 160) defenderScore += 45;
    if (state.defenderPoints >= 40) defenderScore += 25;

    // Evaluate partial trick control & live points on table
    if (state.currentTrick.length > 0) {
      const winIdx = determineBashifenTrickWinner(state.currentTrick);
      const winSeat = state.currentTrick[winIdx].seat;
      const trickPts = sumPoints(state.currentTrick.flatMap((p) => p.cards));
      if (winSeat % 2 === defenderTeam) {
        defenderScore += trickPts * 5 + 9;
      } else {
        defenderScore -= trickPts * 5 + 9;
      }
    } else if (state.trickLeaderSeat % 2 === defenderTeam) {
      defenderScore += 11;
    } else {
      defenderScore -= 11;
    }

    // Hand trump, high-card, pair, and void-suit ruffing differential
    for (let s = 0; s < 4; s++) {
      let handStr = 0;
      const sideSuitCounts: Record<string, number> = { spade: 0, heart: 0, club: 0, diamond: 0 };
      const exactCounts = new Map<string, number>();
      let trumpCount = 0;
      for (const c of state.hands[s]) {
        const ek = `${c.suit}:${c.rank}`;
        exactCounts.set(ek, (exactCounts.get(ek) ?? 0) + 1);
        if (isTrumpCard(c, state.currentLevel, state.trumpSuit)) {
          trumpCount++;
          handStr += 4 + getBashifenOrderValue(c, state.currentLevel, state.trumpSuit) * 0.65;
        } else {
          sideSuitCounts[c.suit]++;
          if (c.rank === 14) handStr += 5.5;
          else if (c.rank === 13) handStr += 1.5;
        }
      }
      // Bonus for exact pairs (hard to beat & great for 抠底!)
      for (const [, cnt] of exactCounts.entries()) {
        if (cnt >= 2) handStr += 3.5;
      }
      // Bonus for side-suit voids when holding trumps (造绝门毙牌!)
      if (trumpCount >= 4 && state.trumpSuit !== 'joker') {
        for (const st of ['spade', 'heart', 'club', 'diamond'] as const) {
          if (st !== state.trumpSuit && sideSuitCounts[st] === 0) {
            handStr += 7;
          }
        }
      }
      if (s % 2 === defenderTeam) defenderScore += handStr;
      else defenderScore -= handStr;
    }

    // Bottom card points risk (100% leak-free: `state.bottomCards` is determinized/sampled when hidden!)
    const bottomPts = sumPoints(state.bottomCards);
    if (bottomPts > 0) {
      // Risk grows as game approaches final trick (抠底 multiplier risk)
      const cardsLeft = state.hands[0].length;
      const urgency = cardsLeft <= 6 ? 1.1 : 0.45;
      defenderScore += bottomPts * urgency;
    }

    return perspectiveTeam === defenderTeam ? defenderScore : -defenderScore;
  },

  createDeterminizedState(
    state: BashifenState,
    observerSeat: number,
    vision: VisionMode,
    seed: number,
  ): BashifenState {
    if (vision === 'all') return state;

    const teams = state.players.map((p) => p.team);
    const visibleSeats = getVisibleSeats(observerSeat, teams, vision);
    const visibleHands: Record<number, readonly Card[]> = {};
    for (const s of visibleSeats) {
      visibleHands[s] = state.hands[s];
    }

    // Information-set rule for buried bottom cards:
    // - 'none': ONLY the Banker (or everyone once bottomRevealed) knows the buried 8 bottom cards
    // - 'teammate': Banker AND Banker's teammate know the buried 8 bottom cards; defenders do NOT!
    // - 'all': handled above (everyone knows everything)
    const knowsBottom =
      state.bottomRevealed ||
      observerSeat === state.bankerSeat ||
      (vision === 'teammate' && observerSeat % 2 === state.bankerSeat % 2);

    const world = determinizeWorld({
      deckCount: 2,
      seatCount: 4,
      visibleHands,
      remainingCountsBySeat: state.memory.remainingCountsBySeat,
      playedCardIds: state.memory.playedCardIds,
      extraKnownHiddenCards: knowsBottom ? state.bottomCards : [],
      unknownBottomCount: knowsBottom ? 0 : state.bottomCards.length,
      voidSuitsBySeat: state.memory.voidSuitsBySeat,
      isTrumpSuitFn: (c) => isTrumpCard(c, state.currentLevel, state.trumpSuit),
      seed,
    });

    return {
      ...state,
      hands: world.hands,
      bottomCards: knowsBottom ? state.bottomCards : world.sampledBottom,
    };
  },

  hashState(state: BashifenState): string {
    // 100% collision-free hash: encodes exact sorted card multisets of all 4 hands + current trick + points!
    const trickSig = state.currentTrick
      .map((p) => `${p.seat}:${p.cards.map((c) => `${c.suit[0]}${c.rank}`).sort().join('.')}`)
      .join('/');
    const hSig = state.hands
      .map((h) => h.map((c) => `${c.suit[0]}${c.rank}`).sort().join(','))
      .join('|');
    const bPts = sumPoints(state.bottomCards);
    return `b80|${state.phase}|${state.currentTurnSeat}|${state.trickLeaderSeat}|${state.defenderPoints}|${bPts}|${trickSig}|${hSig}`;
  },

  scoreMoveForOrdering(state: BashifenState, move: GameMove): number {
    if (move.type === 'bury') return 100;
    const cards = move.cards ?? [];
    const pts = sumPoints(cards);
    const isLead = state.currentTrick.length === 0;
    const bankerTeam = state.bankerSeat % 2;
    const myTeam = move.seat % 2;

    if (isLead) {
      // Leading Aces, pairs, or tractors scores high; avoid leading unprotected point cards (5/10/K)!
      const lenBonus = cards.length * 12;
      const highBonus = cards.some((c) => c.rank === 14 && !isTrumpCard(c, state.currentLevel, state.trumpSuit)) ? 22 : 0;
      return 52 + lenBonus + highBonus - pts * 2.5;
    }

    // Check who is currently winning the trick and how many points are on the table!
    const winIdx = determineBashifenTrickWinner(state.currentTrick);
    const curWinner = state.currentTrick[winIdx].seat;
    const trickPts = sumPoints(state.currentTrick.flatMap((p) => p.cards));
    const teammateWinning = curWinner % 2 === myTeam;
    if (teammateWinning) {
      // Feed points to winning teammate (if defenders, or save points / dump low non-points if banker)
      return 64 + (myTeam !== bankerTeam ? pts * 5 : -pts * 2.5);
    }
    const isRuff = Boolean(move.meta?.isRuff);
    // Reward ruffing / beating when trick already holds points; strictly penalize feeding points to enemy!
    return (isRuff ? 76 + trickPts * 1.8 : 54) - pts * 4.5;
  },
};

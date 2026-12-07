import { createDeck, cryptoRandomInt, cryptoShuffle } from '../../core/random';
import { createEmptyCardMemory, determinizeWorld, getVisibleSeats } from '../../core/memory';
import { Card, GameConfig, PlayerMeta, RANK_LABELS, Rank, SUIT_SYMBOLS, VisionMode } from '../../core/types';
import { GameMove, GamePlugin } from '../../core/registry';
import {
  GuandanCarryOver,
  GuandanCombo,
  GuandanRoundResult,
  GuandanState,
  GuandanTributeTask,
} from './types';
import {
  advanceGuandanLevel,
  analyzeGuandanCombo,
  canGuandanBeat,
  getGuandanRankStrength,
} from './rules';
import { evaluateGuandanHand, generateGuandanMoves } from './moves';

export function buildGuandanPlayers(config: GameConfig): PlayerMeta[] {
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

function formatCardTag(card: Card): string {
  return card.suit === 'joker' ? RANK_LABELS[card.rank] : `${SUIT_SYMBOLS[card.suit]}${RANK_LABELS[card.rank]}`;
}

function nextActiveSeat(fromSeat: number, hands: Card[][]): number {
  for (let offset = 1; offset <= 4; offset++) {
    const s = (fromSeat + offset) % 4;
    if (hands[s].length > 0) return s;
  }
  return -1;
}

/**
 * Transitions from drawing phase into either tribute phase (round 2+) or playing phase.
 */
export function finalizeGuandanDeal(
  state: GuandanState,
  prevFinishOrder?: number[],
): GuandanState {
  const next: GuandanState = {
    ...state,
    pendingHumanDraw: null,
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

  // Handle tribute for round 2+ if enabled and previous finish order exists
  if (state.enableTribute && prevFinishOrder && prevFinishOrder.length >= 2) {
    const first = prevFinishOrder[0];
    const second = prevFinishOrder[1];
    const third = prevFinishOrder[2] ?? [0, 1, 2, 3].find((s) => !prevFinishOrder.includes(s))!;
    const fourth = prevFinishOrder[3] ?? [0, 1, 2, 3].find((s) => s !== first && s !== second && s !== third)!;
    const isDoubleDown = (first % 2) === (second % 2);

    if (isDoubleDown) {
      // Anti-tribute if losing team holds 2 Big Jokers combined
      const bigJokers =
        state.hands[third].filter((c) => c.rank === 16).length +
        state.hands[fourth].filter((c) => c.rank === 16).length;
      if (bigJokers >= 2) {
        next.phase = 'playing';
        next.currentTurnSeat = first;
        next.antiTributeMessage = '双大王抗贡！免去进贡，头游先出！';
        next.lastEventBanner = '抗贡成功！';
        return next;
      }
      // Both losers tribute to winners (higher tribute card goes to 1st, lower to 2nd — simplified sequentially)
      const tasks: GuandanTributeTask[] = [
        { fromSeat: fourth, toSeat: first, stage: 'tribute' },
        { fromSeat: third, toSeat: second, stage: 'tribute' },
      ];
      next.phase = 'tribute';
      next.tributeTasks = tasks;
      next.currentTurnSeat = tasks[0].fromSeat;
      next.lastEventBanner = '双下进贡阶段';
      return next;
    } else {
      // Single down: 4th tributes to 1st unless 4th holds 2 Big Jokers
      const bigJokers = state.hands[fourth].filter((c) => c.rank === 16).length;
      if (bigJokers >= 2) {
        next.phase = 'playing';
        next.currentTurnSeat = first;
        next.antiTributeMessage = '双大王抗贡！免去进贡，头游先出！';
        next.lastEventBanner = '抗贡成功！';
        return next;
      }
      const tasks: GuandanTributeTask[] = [
        { fromSeat: fourth, toSeat: first, stage: 'tribute' },
      ];
      next.phase = 'tribute';
      next.tributeTasks = tasks;
      next.currentTurnSeat = fourth;
      next.lastEventBanner = '单下进贡阶段';
      return next;
    }
  }

  // Round 1 (or tribute disabled): whoever drew `starterCard` leads first!
  let starterSeat = state.starterSeat;
  if (state.starterCard) {
    const owner = state.hands.findIndex((h) => h.some((c) => c.id === state.starterCard!.id));
    if (owner >= 0) starterSeat = owner;
  }
  next.phase = 'playing';
  next.starterSeat = starterSeat;
  next.currentTurnSeat = starterSeat;
  next.lastEventBanner = state.starterCard
    ? `${state.players[starterSeat].name} 抽中先手牌 ${formatCardTag(state.starterCard)}，本局率先出牌！`
    : `${state.players[starterSeat].name} 率先出牌！`;
  return next;
}

/**
 * Draw 1 card from drawPile for `state.drawTurnSeat`.
 * For human (seat 0), places card in `pendingHumanDraw` so player can manually slot it!
 * For AI (seats 1..3), immediately adds to their hand and advances drawTurnSeat.
 */
export function drawOneGuandanCard(state: GuandanState, prevFinishOrder?: number[]): GuandanState {
  if (state.phase !== 'drawing' || state.drawPile.length === 0) {
    return finalizeGuandanDeal(state, prevFinishOrder);
  }
  const card = state.drawPile[0];
  const restPile = state.drawPile.slice(1);
  const seat = state.drawTurnSeat;
  const hitStarter = state.starterCard !== null && card.id === state.starterCard.id;

  if (seat === 0) {
    return {
      ...state,
      drawPile: restPile,
      pendingHumanDraw: card,
      starterSeat: hitStarter ? 0 : state.starterSeat,
      lastEventBanner: hitStarter
        ? `你抽中先手牌 ${formatCardTag(card)}，本局率先出牌！`
        : state.lastEventBanner,
    };
  }

  const hands = state.hands.map((h, i) => (i === seat ? [...h, card] : h));
  const nextSeat = (seat + 1) % 4;
  const updated: GuandanState = {
    ...state,
    drawPile: restPile,
    hands,
    drawTurnSeat: nextSeat,
    starterSeat: hitStarter ? seat : state.starterSeat,
    lastEventBanner: hitStarter
      ? `${state.players[seat].name} 抽中先手牌 ${formatCardTag(card)}，本局率先出牌！`
      : state.lastEventBanner,
    memory: {
      ...state.memory,
      remainingCountsBySeat: {
        ...state.memory.remainingCountsBySeat,
        [seat]: hands[seat].length,
      },
    },
  };

  if (restPile.length === 0) {
    return finalizeGuandanDeal(updated, prevFinishOrder);
  }
  return updated;
}

/**
 * Player places their `pendingHumanDraw` card at exact `insertIndex` in their hand!
 */
export function placeHumanGuandanDraw(
  state: GuandanState,
  insertIndex: number,
  prevFinishOrder?: number[],
): GuandanState {
  if (!state.pendingHumanDraw) return state;
  const card = state.pendingHumanDraw;
  const myHand = state.hands[0].slice();
  const idx = Math.max(0, Math.min(insertIndex, myHand.length));
  myHand.splice(idx, 0, card);
  const hitStarter = state.starterCard !== null && card.id === state.starterCard.id;

  const hands = state.hands.map((h, i) => (i === 0 ? myHand : h));
  const updated: GuandanState = {
    ...state,
    hands,
    pendingHumanDraw: null,
    drawTurnSeat: 1,
    starterSeat: hitStarter ? 0 : state.starterSeat,
    memory: {
      ...state.memory,
      remainingCountsBySeat: {
        ...state.memory.remainingCountsBySeat,
        0: myHand.length,
      },
    },
  };

  if (updated.drawPile.length === 0) {
    return finalizeGuandanDeal(updated, prevFinishOrder);
  }
  return updated;
}

function checkGuandanRoundOver(state: GuandanState): GuandanRoundResult | null {
  const { finishOrder, teamLevels } = state;
  if (finishOrder.length < 2) return null;

  const team0Finished = finishOrder.filter((s) => s % 2 === 0).length;
  const team1Finished = finishOrder.filter((s) => s % 2 === 1).length;

  // Round ends as soon as BOTH players of one team have finished (2 or 3 finishers)
  if (team0Finished < 2 && team1Finished < 2) return null;

  const fullOrder = finishOrder.slice();
  for (let s = 0; s < 4; s++) {
    if (!fullOrder.includes(s)) fullOrder.push(s);
  }

  const firstSeat = fullOrder[0];
  const winningTeam: 0 | 1 = (firstSeat % 2) as 0 | 1;
  const partnerSeat = (firstSeat + 2) % 4;
  const partnerPos = fullOrder.indexOf(partnerSeat); // 1 -> 双下 (+3), 2 -> +2, 3 -> +1

  let levelGain: 1 | 2 | 3 = 1;
  let isDoubleDown = false;
  if (partnerPos === 1) {
    levelGain = 3;
    isDoubleDown = true;
  } else if (partnerPos === 2) {
    levelGain = 2;
  } else {
    levelGain = 1;
  }

  const nextLevels: [Rank, Rank] = [teamLevels[0], teamLevels[1]];
  nextLevels[winningTeam] = advanceGuandanLevel(nextLevels[winningTeam], levelGain);

  const teamName = winningTeam === 0 ? '我方（南/北）' : '敌方（东/西）';
  const desc = isDoubleDown ? '双下！连升 3 级！' : levelGain === 2 ? '一三游！连升 2 级！' : '一四游！升 1 级！';

  return {
    finishOrder: fullOrder,
    winningTeam,
    levelGain,
    isDoubleDown,
    nextTeamLevels: nextLevels,
    nextBankerTeam: winningTeam,
    summary: `${teamName}获胜 · ${desc}`,
  };
}

export const GuandanPlugin: GamePlugin<GuandanState> = {
  id: 'guandan',
  nameZh: '掼蛋',
  subtitleZh: '4人双副牌 · 逢人配 · 升级对抗',
  seatCount: 4,
  deckCount: 2,
  handSize: 27,

  createInitialState(config: GameConfig, carryOver?: unknown): GuandanState {
    const co = carryOver as GuandanCarryOver | undefined;
    const startLv: Rank = config.startingLevel ?? 2;
    const teamLevels: [Rank, Rank] = co?.teamLevels ?? [startLv, startLv];
    const bankerTeam: 0 | 1 = co?.bankerTeam ?? 0;
    const currentLevel = teamLevels[bankerTeam];
    const players = buildGuandanPlayers(config);
    const shuffled = cryptoShuffle(createDeck(2));
    const roundNumber = co?.roundNumber ?? 1;
    const enableTribute = co?.enableTribute ?? config.enableTribute ?? true;
    const needsDrawStarter = roundNumber === 1 || !enableTribute || !co?.prevFinishOrder?.length;
    const starterCard = needsDrawStarter ? shuffled[cryptoRandomInt(shuffled.length)] : null;

    return {
      gameId: 'guandan',
      phase: 'drawing',
      roundNumber,
      players,
      teamLevels,
      bankerTeam,
      currentLevel,
      enableTribute,
      drawPile: shuffled,
      drawTurnSeat: 0,
      pendingHumanDraw: null,
      starterCard,
      starterSeat: 0,
      hands: [[], [], [], []],
      tributeTasks: [],
      tributeTransfers: [],
      antiTributeMessage: null,
      currentTurnSeat: 0,
      tableCombo: null,
      tableComboSeat: null,
      lastPlayBySeat: { 0: null, 1: null, 2: null, 3: null },
      finishOrder: [],
      lastEventBanner: starterCard
        ? `抽牌定先手：抽中 ${formatCardTag(starterCard)} 者率先出牌`
        : null,
      memory: createEmptyCardMemory(2, 4),
      history: [],
      turnCounter: 0,
      roundResult: null,
    };
  },

  getCurrentSeat(state: GuandanState): number {
    if (state.phase === 'round_over') return -1;
    if (state.phase === 'drawing') return state.drawTurnSeat;
    if (state.phase === 'tribute') {
      const task = state.tributeTasks[0];
      if (!task) return -1;
      return task.stage === 'tribute' ? task.fromSeat : task.toSeat;
    }
    return state.currentTurnSeat;
  },

  getTeams(state: GuandanState): (0 | 1)[] {
    return state.players.map((p) => p.team);
  },

  isTerminal(state: GuandanState): boolean {
    return state.phase === 'round_over';
  },

  generateLegalMoves(state: GuandanState, seat: number): GameMove[] {
    return generateGuandanMoves(state, seat);
  },

  applyMove(state: GuandanState, move: GameMove): GuandanState {
    // Handle tribute & return tribute
    if (state.phase === 'tribute' && (move.type === 'tribute' || move.type === 'return_tribute')) {
      const task = state.tributeTasks[0];
      if (!task || !move.cards || move.cards.length !== 1) return state;
      const card = move.cards[0];
      const hands = state.hands.map((h) => h.slice());
      const tasks = state.tributeTasks.map((t) => ({ ...t }));

      if (move.type === 'tribute') {
        hands[task.fromSeat] = hands[task.fromSeat].filter((c) => c.id !== card.id);
        hands[task.toSeat].push(card);
        tasks[0].stage = 'return';
        tasks[0].tributedCard = card;
        return {
          ...state,
          hands,
          tributeTasks: tasks,
          tributeTransfers: [
            ...(state.tributeTransfers ?? []),
            { kind: 'tribute', giverSeat: task.fromSeat, receiverSeat: task.toSeat, card },
          ],
          currentTurnSeat: tasks[0].toSeat,
          lastEventBanner: `${state.players[task.fromSeat].name} 进贡`,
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
              actionType: 'tribute',
              cards: [card],
              label: move.label,
              timestamp: Date.now(),
            },
          ],
          turnCounter: state.turnCounter + 1,
        };
      } else {
        hands[task.toSeat] = hands[task.toSeat].filter((c) => c.id !== card.id);
        hands[task.fromSeat].push(card);
        const finishedTask = tasks.shift()!;
        const allDone = tasks.length === 0;
        const firstLeadSeat = finishedTask.fromSeat; // In Guandan, the player who tributed highest card leads first
        return {
          ...state,
          hands,
          tributeTasks: tasks,
          tributeTransfers: [
            ...(state.tributeTransfers ?? []),
            { kind: 'return_tribute', giverSeat: task.toSeat, receiverSeat: task.fromSeat, card },
          ],
          phase: allDone ? 'playing' : 'tribute',
          currentTurnSeat: allDone ? firstLeadSeat : tasks[0].fromSeat,
          lastEventBanner: allDone ? '进贡完成 · 对局开始！' : '还贡完成',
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
              actionType: 'return_tribute',
              cards: [card],
              label: move.label,
              timestamp: Date.now(),
            },
          ],
          turnCounter: state.turnCounter + 1,
        };
      }
    }

    // Playing phase
    if (state.phase !== 'playing' || move.seat !== state.currentTurnSeat) return state;

    const hands = state.hands.map((h) => h.slice());
    const lastPlayBySeat = { ...state.lastPlayBySeat };
    const finishOrder = state.finishOrder.slice();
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

    let tableCombo = state.tableCombo;
    let tableComboSeat = state.tableComboSeat;
    let eventBanner: string | null = null;
    let nextSeat: number;

    if (move.type === 'play' && move.cards && move.cards.length > 0) {
      let combo = move.meta?.combo as GuandanCombo | undefined;
      if (!combo) {
        const analyzed = analyzeGuandanCombo(move.cards, state.currentLevel);
        combo = analyzed.find((c) => canGuandanBeat(c, state.tableCombo));
      }
      if (!combo || !canGuandanBeat(combo, state.tableCombo)) return state;

      // Clear previous trick markers if starting a new lead
      if (state.tableCombo === null) {
        lastPlayBySeat[0] = null;
        lastPlayBySeat[1] = null;
        lastPlayBySeat[2] = null;
        lastPlayBySeat[3] = null;
      }

      const removeIds = new Set(move.cards.map((c) => c.id));
      hands[move.seat] = hands[move.seat].filter((c) => !removeIds.has(c.id));

      for (const c of move.cards) {
        playedCardIds.push(c.id);
        playedBySeat[move.seat].push(c);
      }

      tableCombo = combo;
      tableComboSeat = move.seat;
      lastPlayBySeat[move.seat] = { type: 'play', combo, label: combo.label };

      if (hands[move.seat].length === 0 && !finishOrder.includes(move.seat)) {
        finishOrder.push(move.seat);
        const rankTitles = ['头游！', '二游！', '三游！'];
        eventBanner = `${state.players[move.seat].name} ${rankTitles[finishOrder.length - 1] ?? '出完！'}`;
      }

      // Check round over immediately
      const tentative: GuandanState = {
        ...state,
        hands,
        finishOrder,
      };
      const result = checkGuandanRoundOver(tentative);
      if (result) {
        return {
          ...state,
          phase: 'round_over',
          hands,
          tableCombo,
          tableComboSeat,
          lastPlayBySeat,
          finishOrder: result.finishOrder,
          lastEventBanner: result.summary,
          roundResult: result,
          turnCounter: state.turnCounter + 1,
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
            passedOnRanksBySeat,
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
        };
      }

      nextSeat = nextActiveSeat(move.seat, hands);
    } else {
      // PASS
      if (state.tableCombo === null) return state; // Cannot pass on free lead
      lastPlayBySeat[move.seat] = { type: 'pass', label: '不出' };

      // Record public card-counting inference ONLY when passing on an ENEMY single
      // (passing on a teammate's single is cooperative yielding, NOT lack of higher cards!)
      if (
        state.tableCombo.type === 'single' &&
        state.tableComboSeat !== null &&
        state.tableComboSeat % 2 !== move.seat % 2
      ) {
        passedOnRanksBySeat[move.seat].push(state.tableCombo.mainValue);
      }

      // Advance to next active seat; detect if trick returned to tableComboSeat (or 接风!)
      let cursor = (move.seat + 1) % 4;
      let returnedToOwner = false;
      for (let step = 0; step < 4; step++) {
        if (cursor === tableComboSeat) {
          returnedToOwner = true;
          break;
        }
        if (hands[cursor].length > 0) {
          break;
        }
        cursor = (cursor + 1) % 4;
      }

      if (returnedToOwner && tableComboSeat !== null) {
        // Trick cleared!
        tableCombo = null;
        if (hands[tableComboSeat].length > 0) {
          nextSeat = tableComboSeat;
        } else {
          // 接风! Lead passes directly to finished player's partner!
          const partner = (tableComboSeat + 2) % 4;
          nextSeat = hands[partner].length > 0 ? partner : nextActiveSeat(tableComboSeat, hands);
          eventBanner = `接风！由队友 ${state.players[nextSeat].name} 获得出牌权`;
        }
        tableComboSeat = null;
      } else {
        nextSeat = cursor;
      }
    }

    return {
      ...state,
      hands,
      currentTurnSeat: nextSeat,
      tableCombo,
      tableComboSeat,
      lastPlayBySeat,
      finishOrder,
      lastEventBanner: eventBanner,
      turnCounter: state.turnCounter + 1,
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
        passedOnRanksBySeat,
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
    };
  },

  evaluateState(state: GuandanState, perspectiveTeam: 0 | 1): number {
    if (state.phase === 'round_over' && state.roundResult) {
      const sign = state.roundResult.winningTeam === perspectiveTeam ? 1 : -1;
      return sign * (1000 + state.roundResult.levelGain * 250);
    }

    const seatVals = [0, 1, 2, 3].map((s) => {
      const hand = state.hands[s];
      const base = evaluateGuandanHand(hand, state.currentLevel);
      const finishIdx = state.finishOrder.indexOf(s);
      const finishBonus = finishIdx === 0 ? 220 : finishIdx === 1 ? 95 : 0;
      // Endgame sprint bonus: getting down to 1..4 cards threatens imminent 头游/二游!
      const sprintBonus =
        hand.length > 0 && hand.length <= 4 ? (5 - hand.length) * 9 : 0;
      return base + finishBonus + sprintBonus;
    });

    // Team evaluation weights the leading racer (closer to finishing) slightly higher
    // to encourage teammate feeding/yielding for 头游 while still valuing partner support!
    const t0Lead = Math.max(seatVals[0], seatVals[2]);
    const t0Sup = Math.min(seatVals[0], seatVals[2]);
    const t1Lead = Math.max(seatVals[1], seatVals[3]);
    const t1Sup = Math.min(seatVals[1], seatVals[3]);

    let team0Score = t0Lead * 1.15 + t0Sup * 0.85;
    let team1Score = t1Lead * 1.15 + t1Sup * 0.85;

    // Tempo & initiative bonus (amplified when initiative holder is close to finishing!)
    if (state.tableCombo === null && state.currentTurnSeat >= 0) {
      const holderCards = state.hands[state.currentTurnSeat].length;
      const tempo = holderCards <= 5 ? 24 : 16;
      if (state.currentTurnSeat % 2 === 0) team0Score += tempo;
      else team1Score += tempo;
    } else if (state.tableComboSeat !== null) {
      const holderCards = state.hands[state.tableComboSeat].length;
      const ctrl = holderCards <= 4 ? 14 : 7;
      if (state.tableComboSeat % 2 === 0) team0Score += ctrl;
      else team1Score += ctrl;
    }

    const diff = team0Score - team1Score;
    return perspectiveTeam === 0 ? diff : -diff;
  },

  createDeterminizedState(
    state: GuandanState,
    observerSeat: number,
    vision: VisionMode,
    seed: number,
  ): GuandanState {
    if (vision === 'all') {
      return state; // Full omniscience uses exact state directly
    }

    const teams = state.players.map((p) => p.team);
    const visibleSeats = getVisibleSeats(observerSeat, teams, vision);
    const visibleHands: Record<number, readonly Card[]> = {};
    for (const s of visibleSeats) {
      visibleHands[s] = state.hands[s];
    }

    // Soft public card-counting inference from recorded enemy-single passes
    const passedMaxSingleStrengthBySeat: Record<number, number> = {};
    for (let s = 0; s < 4; s++) {
      if (visibleSeats.has(s)) continue;
      const arr = state.memory.passedOnRanksBySeat[s];
      if (arr && arr.length > 0) {
        // Use the lowest single strength they passed on against an enemy as soft upper bound
        passedMaxSingleStrengthBySeat[s] = Math.min(...arr);
      }
    }

    // Strict information-set pinning of known unplayed tribute / return-tribute cards:
    // - `tribute` is revealed face-up to all 4 seats -> every observer remembers receiver holds it until played.
    // - `return_tribute` is handed directly from giver to receiver -> ONLY giver (or giver's teammate under
    //   `vision: 'teammate'`, i.e., `visibleSeats.has(giverSeat)`) remembers receiver holds it!
    const playedSet = new Set(state.memory.playedCardIds);
    const visibleCardIds = new Set<string>();
    for (const s of visibleSeats) {
      for (const c of state.hands[s]) visibleCardIds.add(c.id);
    }
    const latestTransferByCard = new Map<string, NonNullable<GuandanState['tributeTransfers']>[number]>();
    for (const tr of state.tributeTransfers ?? []) {
      latestTransferByCard.set(tr.card.id, tr);
    }
    const pinnedHiddenCardsBySeat: Record<number, Card[]> = {};
    for (const tr of latestTransferByCard.values()) {
      if (playedSet.has(tr.card.id)) continue;
      if (visibleSeats.has(tr.receiverSeat)) continue;
      if (visibleCardIds.has(tr.card.id)) continue;
      const observerKnows = tr.kind === 'tribute' || visibleSeats.has(tr.giverSeat);
      if (!observerKnows) continue;
      if (!pinnedHiddenCardsBySeat[tr.receiverSeat]) pinnedHiddenCardsBySeat[tr.receiverSeat] = [];
      pinnedHiddenCardsBySeat[tr.receiverSeat].push(tr.card);
    }

    const world = determinizeWorld({
      deckCount: 2,
      seatCount: 4,
      visibleHands,
      remainingCountsBySeat: state.memory.remainingCountsBySeat,
      playedCardIds: state.memory.playedCardIds,
      pinnedHiddenCardsBySeat,
      passedMaxSingleStrengthBySeat,
      cardSingleStrengthFn: (c) => getGuandanRankStrength(c.rank, state.currentLevel),
      seed,
    });

    return {
      ...state,
      hands: world.hands,
    };
  },

  hashState(state: GuandanState): string {
    // Include suit initial + rank so Straight Flushes & 逢人配 wildcards are 100% collision-free!
    const hParts = state.hands.map((h) =>
      h
        .map((c) => `${c.suit[0]}${c.rank}`)
        .sort()
        .join(','),
    );
    const tc = state.tableCombo
      ? `${state.tableCombo.type}:${state.tableCombo.mainValue}:${state.tableCombo.bombPower}:${state.tableComboSeat}`
      : 'free';
    const trib =
      state.phase === 'tribute'
        ? state.tributeTasks.map((t) => `${t.fromSeat}>${t.toSeat}:${t.stage}`).join(';')
        : '';
    return `gd|${state.phase}|${state.currentTurnSeat}|${tc}|${state.finishOrder.join(',')}|${trib}|${hParts.join('|')}`;
  },

  scoreMoveForOrdering(state: GuandanState, move: GameMove): number {
    if (move.type === 'tribute' || move.type === 'return_tribute') {
      const card = move.cards?.[0];
      if (!card) return 50;
      // Directly evaluate exact post-removal hand structure (protects pairs, triples, straights, SF, bombs!)
      // plus gentle preference for returning weaker cards so opponents gain less from receiving it.
      const remaining = state.hands[move.seat].filter((c) => c.id !== card.id);
      const structVal = evaluateGuandanHand(remaining, state.currentLevel);
      const str = getGuandanRankStrength(card.rank, state.currentLevel);
      return structVal - str * 1.1;
    }

    if (move.type === 'pass') {
      if (state.tableComboSeat !== null && state.tableComboSeat % 2 === move.seat % 2 && state.tableCombo) {
        const partnerCards = state.hands[state.tableComboSeat].length;
        // Yielding to teammate when they played multi-card combo, high single, bomb, or are close to finishing!
        if (
          state.tableCombo.bombPower > 0 ||
          state.tableCombo.cardCount >= 2 ||
          state.tableCombo.mainValue >= 10 ||
          partnerCards <= 5
        ) {
          return 92;
        }
        return 55;
      }
      return 32;
    }

    const combo = move.meta?.combo as GuandanCombo | undefined;
    if (!combo) return 50;

    const hand = state.hands[move.seat];
    const myCards = hand.length;
    // Immediate finish move is top priority!
    if (move.cards && move.cards.length === myCards) {
      return 1000;
    }

    // Count non-wildcard rank multiplicities so playouts never break bombs or waste 逢人配 wildcards early!
    const rankCounts = new Map<number, number>();
    for (const c of hand) {
      if (!(c.suit === 'heart' && c.rank === state.currentLevel)) {
        rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
      }
    }

    // Check if an opponent is dangerously close to finishing (<= 5 cards)
    const enemyUrgent = [0, 1, 2, 3].some(
      (s) => s % 2 !== move.seat % 2 && state.hands[s].length > 0 && state.hands[s].length <= 5,
    );
    const partnerOwnsTable =
      state.tableComboSeat !== null && state.tableComboSeat % 2 === move.seat % 2;

    if (combo.bombPower > 0) {
      // Never bomb your own teammate unless finishing (handled above)!
      if (partnerOwnsTable) return -50 - combo.bombPower;
      // On a free lead, NEVER waste a bomb early — only consider in endgame sprint (<= 8 cards)!
      if (state.tableCombo === null) {
        return myCards <= 8 ? 46 - combo.bombPower * 0.8 : 10 - combo.bombPower;
      }
      // Following an opponent: prioritize bombs ONLY to stop an urgent enemy or close out an endgame!
      if (enemyUrgent) {
        return 78 - combo.bombPower * 0.8;
      }
      if (myCards <= 9 && (state.tableCombo.cardCount >= 5 || state.tableCombo.mainValue >= 13)) {
        return 38 - combo.bombPower * 0.8;
      }
      // Early/midgame non-urgent follow: strictly BELOW `pass` (32) so rollouts preserve bombs!
      return 18 - combo.bombPower * 0.8;
    }

    // Structural integrity penalties (protect bombs, 逢人配 wildcards, pairs & triples in playouts!)
    let penalty = 0;
    const cardsUsed = move.cards ?? [];
    let wildsUsed = 0;
    let breaksBomb = false;
    for (const c of cardsUsed) {
      if (c.suit === 'heart' && c.rank === state.currentLevel) wildsUsed++;
      else if ((rankCounts.get(c.rank) ?? 0) >= 4) breaksBomb = true;
    }
    if (breaksBomb) penalty += myCards <= 9 ? 20 : 52;
    if (wildsUsed > 0) penalty += (myCards <= 8 ? 10 : 28) * wildsUsed;
    if (combo.type === 'single' && myCards > 6 && cardsUsed.length === 1 && wildsUsed === 0) {
      const cnt = rankCounts.get(cardsUsed[0].rank) ?? 1;
      if (cnt === 2) penalty += 15;
      else if (cnt === 3) penalty += 22;
    }
    if (combo.type === 'pair' && myCards > 6 && cardsUsed.length === 2 && wildsUsed === 0) {
      if ((rankCounts.get(cardsUsed[0].rank) ?? 2) === 3) penalty += 14;
    }

    // Free lead: prefer multi-card low-to-mid combos (shedding straights/plates/tubes/full-houses cleanly)
    if (state.tableCombo === null) {
      return 62 + combo.cardCount * 6.5 - combo.mainValue * 1.4 - penalty;
    }

    // Following: prefer smallest winning combo (or high blocking single if enemy urgent)
    if (enemyUrgent && combo.type === 'single') {
      return 74 + combo.mainValue * 1.2 - penalty * 0.5;
    }
    return 72 - combo.mainValue * 1.8 + combo.cardCount * 3 - penalty;
  },
};

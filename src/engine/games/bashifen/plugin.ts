import { lastSeatSettlement } from './ai/lastSeat';
import { defenderScoreCeiling } from './ai/scoreBounds';
import { includeNetworkProposal, tractorNetworkAdvice } from './ai/networkPolicy';
import { clubResponse } from './ai/clubPolicy';
import { forcedThrowAlternatives } from './ai/forcedThrow';
import { buryPreference, hiddenBuryEvidence, initialBuryWeight } from './ai/bury';
import { createDeck, cryptoRandomInt, cryptoShuffle } from '../../core/random';
import { createEmptyCardMemory, determinizeWorld, getVisibleSeats, type DeterminizeWorldParams } from '../../core/memory';
import { Card, GameConfig, PlayerMeta, RANK_LABELS, Rank, SUIT_NAMES_ZH, SUIT_SYMBOLS, Suit, VisionMode } from '../../core/types';
import { GameMove, GamePlugin } from '../../core/registry';
import {
  BashifenCarryOver,
  BashifenDeclaration,
  BashifenRoundResult,
  BashifenState,
  BashifenPlayAnalysis,
  BashifenTrickPlay,
  EffectiveSuit,
} from './types';
import {
  analyzeBashifenPlay,
  canRuffLead,
  determineBashifenTrickWinner,
  getAvailableDeclarations,
  getBashifenOrderValue,
  getBashifenLevelGain,
  getBottomMultiplier,
  getCardPoints,
  getEffectiveSuit,
  isLegalBashifenFollow,
  isTrumpCard,
  sumPoints,
  validateBashifenThrow,
} from './rules';
import { tractorLogit } from './ai/humanPolicy';
import { defenderAward, tractorSettlementUtility, tractorUtility } from './ai/value';
import { smallTractorWorlds } from './ai/lastWorlds';
import { lastDiscardSignal } from './ai/discardSignal';
import { exposedOverruff, overruffSurvival } from './ai/overruff';
import { addTractorPlans, generateBashifenMoves, smallHandMoves } from './moves';
import { canSolveOpenTractor, independentTractorWins, solveOpenTractor, useCooperativeTractor } from './ai/openEndgame';
import { computeEpistemicMoveBonus, getSeatVision } from '../../ai/epistemic';

const countingDeck = createDeck(2);

interface PairFacts {
  suits: Set<EffectiveSuit>[];
  spentFaces: Set<string>[];
  shortTractors: { seat: number; cards: Card[]; lead: BashifenPlayAnalysis; since: Card[] }[];
}
const pairFacts = new WeakMap<BashifenState['history'], PairFacts>();

function publiclyPairlessSuits(state: BashifenState) {
  const saved = pairFacts.get(state.history);
  if (saved) return saved;
  const suits = Array.from({ length: 4 }, () => new Set<EffectiveSuit>());
  const spentFaces = Array.from({ length: 4 }, () => new Set<string>());
  const played: Card[][] = [[], [], [], []];
  const short: { seat: number; cards: Card[]; lead: BashifenPlayAnalysis; offset: number }[] = [];
  let position = 0, leadPairs = 0;
  let tractorLead: BashifenPlayAnalysis | undefined;
  let suit: EffectiveSuit = 'trump';
  for (const entry of state.history) {
    if (entry.actionType !== 'play') continue;
    if (position === 0) suit = getEffectiveSuit(entry.cards[0], state.currentLevel, state.trumpSuit);
    if (position === 0 || leadPairs) {
      const faces = new Set<string>();
      let pairs = 0;
      for (const c of entry.cards) {
        if (getEffectiveSuit(c, state.currentLevel, state.trumpSuit) !== suit) continue;
        const face = c.suit + c.rank;
        if (faces.has(face)) pairs++;
        faces.add(face);
      }
      if (position === 0) {
        leadPairs = pairs;
        const lead = pairs >= 2 ? analyzeBashifenPlay(entry.cards, state.currentLevel, state.trumpSuit) : undefined;
        tractorLead = lead?.components.some(c => c.type === 'tractor') ? lead : undefined;
      }
      else if (pairs < leadPairs) suits[entry.seat].add(suit);
      if (position && tractorLead && entry.cards.every(c => getEffectiveSuit(c, state.currentLevel, state.trumpSuit) === suit)) {
        const follow = analyzeBashifenPlay(entry.cards, state.currentLevel, state.trumpSuit);
        const length = (p: BashifenPlayAnalysis) => Math.max(0, ...p.components.map(c => c.tractorLen));
        if (length(follow) < length(tractorLead)) {
          short.push({ seat: entry.seat, cards: entry.cards, lead: tractorLead, offset: played[entry.seat].length });
        }
      }
    }
    // Once a seat showed all its pairs in a suit, each subsequent card
    // from that suit (including this follow) exhausts that exact face.
    if (suits[entry.seat].size) {
      for (const c of entry.cards) if (suits[entry.seat].has(getEffectiveSuit(c, state.currentLevel, state.trumpSuit))) {
        spentFaces[entry.seat].add(c.suit + c.rank);
      }
    }
    played[entry.seat].push(...entry.cards);
    position = (position + 1) % 4;
  }
  const shortTractors = short.map(({ seat, cards, lead, offset }) => ({ seat, cards, lead, since: played[seat].slice(offset) }));
  const result = { suits, spentFaces, shortTractors };
  pairFacts.set(state.history, result);
  return result;
}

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
export function recommendBashifenDeclaration(state: BashifenState, seat: number, vision: VisionMode, depth: number) {
  const opts = getAvailableDeclarations(state.hands[seat], seat, state.currentLevel, state.declaration);
  if (!opts.length) return undefined;
  const visible = getVisibleSeats(seat, state.players.map(p => p.team), vision);
  const known = new Set<string>();
  for (const s of visible) for (const c of state.hands[s]) known.add(c.id);
  for (const event of state.history) if (event.actionType === 'declare') for (const c of event.cards) known.add(c.id);
  const remaining = new Map<string, number>();
  for (const c of countingDeck) if (!known.has(c.id)) {
    const face = c.suit + c.rank;
    remaining.set(face, (remaining.get(face) ?? 0) + 1);
  }
  const scores = new Map<Suit, number>();
  function strength(suit: Suit) {
    const cached = scores.get(suit);
    if (cached !== undefined) return cached;
    let score = 0;
    for (const s of visible) {
      const weight = s === seat ? 1 : s % 2 === seat % 2 ? 0.55 : -0.40;
      const faces = new Map<string, number>();
      const hand = state.hands[s];
      for (const c of hand) if (isTrumpCard(c, state.currentLevel, suit)) {
        const face = c.suit + c.rank;
        faces.set(face, (faces.get(face) ?? 0) + 1);
        score += weight * (1 + getBashifenOrderValue(c, state.currentLevel, suit) / 16);
      }
      // A particular unseen twin reaches this hand with probability draws/unseen.
      // This uses known faces and counts, including earlier public countercalls.
      const draws = Math.min(25 - hand.length, Math.floor(depth / 4));
      const chance = draws / Math.max(1, countingDeck.length - known.size);
      for (const [face, n] of faces) score += weight * 2.2 * (n >= 2 ? 1 : chance * (remaining.get(face) ?? 0));
    }
    scores.set(suit, score);
    return score;
  }
  const incumbent = state.declaration;
  const allyDeclared = incumbent && incumbent.seat % 2 === seat % 2;
  const threshold = incumbent ? strength(incumbent.suit) + (allyDeclared ? 2 : -1) : 5;
  const best = opts.map(decl => ({
    decl, value: strength(decl.suit) +
      (state.isFirstRound && incumbent && !allyDeclared ? 2 : 0)
  }))
    .sort((a, b) => b.value - a.value || b.decl.strength - a.decl.strength)[0];
  return best.value >= threshold ? best.decl : undefined;
}

function maybeAiAutoDeclare(state: BashifenState, seat: number) {
  if (seat === 0) return state;
  const spec = state.players[seat].aiConfig;
  const choice = recommendBashifenDeclaration(state, seat, spec?.vision ?? 'none', spec?.depthN ?? 1);
  return choice ? applyBashifenDeclaration(state, choice) : state;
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
    i === bankerSeat ? [...h, ...state.bottomCards] : h,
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

  const levelGain = getBashifenLevelGain(totalDefenderPoints);
  let nextBankerSeat = state.bankerSeat;
  const nextLevels: [Rank, Rank] = [state.teamLevels[0], state.teamLevels[1]];
  let matchWinnerTeam: 0 | 1 | undefined;

  if (!defendersFlipped) {
    // Banker team wins and levels up!
    if (state.currentLevel === 14 && state.teamLevels[bankerTeam] === 14) {
      // Official Bashifen rule: holding bank on A clears A -> full match victory!
      matchWinnerTeam = bankerTeam;
    } else {
      nextLevels[bankerTeam] = advanceLevel(nextLevels[bankerTeam], levelGain);
    }
    nextBankerSeat = (state.bankerSeat + 2) % 4; // Partner takes banker seat
  } else {
    // Defenders take over!
    nextLevels[defenderTeam] = advanceLevel(nextLevels[defenderTeam], levelGain);
    nextBankerSeat = (state.bankerSeat + 1) % 4; // Right-hand defender becomes banker
  }

  const teamLabel = winningTeam === 0 ? '我方（南/北）' : '敌方（东/西）';
  const summary =
    matchWinnerTeam !== undefined
      ? `庄家打 A 守庄成功（闲家仅得 ${totalDefenderPoints} 分）！${teamLabel}成功过 A，整场大胜！`
      : defendersFlipped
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
    matchWinnerTeam,
    summary,
  };
}

/** Once the leader plays their whole hand, every follow consists of the
 * follower's whole hand. A sampled world then fixes the bottom multiplier,
 * the last trick and the settlement, even at a shallow search cutoff. */
function forcedLastResult(state: BashifenState): BashifenRoundResult | undefined {
  if (state.phase !== 'playing') return;
  const lead = state.currentTrick[0];
  if (lead ? state.hands[lead.seat].length !== 0 : state.hands[state.currentTurnSeat].length !== 1) return;
  const trick = state.currentTrick.slice();
  let seat = state.currentTurnSeat;
  while (trick.length < 4) {
    const cards = state.hands[seat];
    const analysis = analyzeBashifenPlay(cards, state.currentLevel, state.trumpSuit);
    trick.push({ seat, cards, analysis, isRuff: trick.length > 0 && canRuffLead(analysis, trick[0].analysis) });
    seat = (seat + 1) % 4;
  }
  const winner = trick[determineBashifenTrickWinner(trick)];
  const captured = winner.seat % 2 !== state.bankerSeat % 2 ? sumPoints(trick.flatMap(p => p.cards)) : 0;
  return finalizeBashifenRound({ ...state, defenderPoints: state.defenderPoints + captured }, winner);
}

function settlementValue(result: BashifenRoundResult, team: 0 | 1) {
  if (result.matchWinnerTeam !== undefined) return result.matchWinnerTeam === team ? 5000 : -5000;
  const sign = result.winningTeam === team ? 1 : -1;
  return sign * (1000 + result.levelGain * 200 + Math.abs(result.defenderPoints - 80) * 2);
}

/** With two cards at the start of this trick, only its plays are choices.
 * Each branch then has either settled or has a forced last trick. */
function twoCardSettlement(state: BashifenState, team: 0 | 1, deadline: number): number | undefined {
  const lead = state.currentTrick[0];
  const originalSize = lead ? state.hands[lead.seat].length + lead.cards.length : state.hands[state.currentTurnSeat].length;
  if (state.phase !== 'playing' || originalSize !== 2) return;

  function value(cur: BashifenState, alpha: number, beta: number): number | undefined {
    if (performance.now() >= deadline) return;
    const terminal = cur.roundResult ?? forcedLastResult(cur);
    if (terminal) return settlementValue(terminal, team);
    const actor = cur.currentTurnSeat;
    const maximize = actor % 2 === team;
    let best = maximize ? -Infinity : Infinity;
    for (const move of generateBashifenMoves(cur, actor)) {
      const score = value(BashifenPlugin.applyMove(cur, move), alpha, beta);
      if (score === undefined) return;
      best = maximize ? Math.max(best, score) : Math.min(best, score);
      if (maximize) alpha = Math.max(alpha, best);
      else beta = Math.min(beta, best);
      if (alpha >= beta) break;
    }
    return best;
  }
  return value(state, -Infinity, Infinity);
}

/** For each possible private layout, compare the best and worst settlement
 * of each play. Both extrema allow every seat to play any legal move. */
function pruneTractorEndgame(state: BashifenState, seat: number, vision: VisionMode,
  depth: number, moves: GameMove[], deadline: number) {
  if (vision === 'all' && canSolveOpenTractor(state, depth) && getSeatVision(state.players[(seat + 2) % 4]) !== 'all') {
    const proof = independentTractorWins(state, moves, depth, deadline, state.hands.some(hand => hand.length === 7));
    if (proof) {
      const retained = new Set(moves.filter(move => proof.scores.get(move)! > 0));
      if (retained.size && retained.size < moves.length) return {
        retained, independentWin: true, nodes: proof.nodes, plies: proof.plies, layouts: 1,
        score: Math.min(...[...retained].map(move => proof.scores.get(move)!)),
      };
    }
  }
  if (depth >= 4 && state.currentTrick.length === 3 && (vision === 'all' || state.hands.some(h => h.length > 3))) {
    const proof = lastSeatSettlement(state, seat, vision, moves);
    if (proof) return proof;
  }
  if (vision === 'all' || depth < 8 || state.phase !== 'playing' || moves.length < 2 || performance.now() >= deadline ||
    state.hands.some(h => h.length > Math.min(3, Math.floor(depth / 4)))) return;
  // Fourth to the penultimate single, each other seat holds one card.
  // Even with eight unknown buried cards there are at most 11*10*9 deals.
  // Every response forces the last trick, so compare all compatible deals
  // within the deadline without limiting their count to the ply horizon.
  const forcedFinish = state.currentTrick.length === 3 && state.hands[seat].length === 2 &&
    state.hands.every((hand, s) => s === seat || hand.length === 1);
  const maxLayouts = forcedFinish ? 11 * 10 * 9 : depth;
  const worlds = smallTractorWorlds(state, seat, vision, 0x345678, { deadline, maxLayouts });
  if (!worlds) return;
  const team = (seat % 2) as 0 | 1;
  type Bounds = [number, number];
  const memo = new Map<string, Bounds>();
  let nodes = 0, plies = 0;
  function bounds(cur: BashifenState): Bounds | undefined {
    if (++nodes % 32 === 0 && performance.now() >= deadline) return;
    const result = cur.roundResult ?? forcedLastResult(cur);
    if (result) {
      plies = Math.max(plies, cur.turnCounter - state.turnCounter + (cur.roundResult ? 0 : 4 - cur.currentTrick.length));
      const score = settlementValue(result, team);
      return [score, score];
    }
    const key = BashifenPlugin.hashState(cur), hit = memo.get(key);
    if (hit) return hit;
    let low = Infinity, high = -Infinity;
    for (const move of generateBashifenMoves(cur, cur.currentTurnSeat)) {
      const child = bounds(BashifenPlugin.applyMove(cur, move));
      if (!child) return;
      low = Math.min(low, child[0]);
      high = Math.max(high, child[1]);
    }
    const value: Bounds = [low, high];
    memo.set(key, value);
    return value;
  }
  const scores: Bounds[][] = [];
  for (const world of worlds) {
    const row: Bounds[] = [];
    for (const move of moves) {
      const value = bounds(BashifenPlugin.applyMove(world, move));
      if (!value) return;
      row.push(value);
    }
    scores.push(row);
  }
  const retained = new Set(moves.filter((_, j) => !moves.some((_, i) =>
    i !== j && scores.every(row => row[i][0] >= row[j][1]) && scores.some(row => row[i][1] > row[j][0]))));
  if (retained.size === moves.length) return;
  return { retained, nodes, layouts: worlds.length, plies };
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

  generatePolicyMoves(state, seat) { return generateBashifenMoves(state, seat, false); },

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
      i === move.seat ? h.filter((c) => !removeIds.has(c.id)) : h,
    );

    const playedCardIds = state.memory.playedCardIds.slice();
    const playedBySeat: Record<number, Card[]> = {
      0: state.memory.playedBySeat[0].slice(),
      1: state.memory.playedBySeat[1].slice(),
      2: state.memory.playedBySeat[2].slice(),
      3: state.memory.playedBySeat[3].slice(),
    };
    const voidSuitsBySeat: BashifenState['memory']['voidSuitsBySeat'] = {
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
      if (ledSuit !== 'mixed') {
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

  rolloutUtility(state, team, root, raw) {
    const last = forcedLastResult(state);
    if (!last) return tractorUtility(state, team, root, raw);
    return tractorSettlementUtility(settlementValue(last, team));
  },
  evaluateEndgame(state, team, knownBoard, deadline = Infinity) {
    const last = knownBoard && forcedLastResult(state);
    if (last) return settlementValue(last, team);
    // A forced follow cannot change anyone's choice. Resolve up to a trick
    // to identify the point winner before scoring the depth-limited leaf.
    if (knownBoard === true) {
      const twoCards = twoCardSettlement(state, team, deadline);
      if (twoCards !== undefined) return twoCards;
      for (let i = 0; i < 4 && state.phase === 'playing' && performance.now() < deadline; i++) {
        const seat = state.currentTurnSeat;
        if (state.hands[seat].length > 8) break;
        const legal = generateBashifenMoves(state, seat);
        if (legal.length !== 1) break;
        state = BashifenPlugin.applyMove(state, legal[0]);
      }
      const forced = forcedLastResult(state);
      if (forced) return settlementValue(forced, team);
      if (state.phase === 'playing' && state.hands.every(hand => hand.length <= 3)) {
        const defender = 1 - state.bankerSeat % 2;
        const upper = defenderScoreCeiling(state);
        if (state.defenderPoints >= 80 || upper < 80) {
          const low = defenderAward(state, state.defenderPoints), high = defenderAward(state, upper);
          const raw = BashifenPlugin.evaluateState(state, defender as 0 | 1);
          const value = low + (high - low) * (.5 + .5 * Math.tanh(raw / 220));
          return defender === team ? value : -value;
        }
      }
    }
    return BashifenPlugin.evaluateState(state, team);
  },
  evaluateState(state: BashifenState, perspectiveTeam: 0 | 1): number {
    const bankerTeam: 0 | 1 = (state.bankerSeat % 2) as 0 | 1;
    const defenderTeam: 0 | 1 = (1 - bankerTeam) as 0 | 1;

    if (state.roundResult) return settlementValue(state.roundResult, perspectiveTeam);

    // Score from Defender's perspective first, then flip if perspectiveTeam === bankerTeam
    const livePoints = state.hands.reduce((total, h) => total + sumPoints(h), 0);
    let defenderScore = (state.defenderPoints + livePoints * 0.42 - 80) * 4;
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
        defenderScore -= 9;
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

    const possibleOwners = new Map<string, number[]>();
    const recordShown = (shower: number, cards: readonly Card[]) => {
      // The banker could subsequently have buried any card they showed.
      const locations = shower === state.bankerSeat && state.phase !== 'burying' ? [shower, -1] : [shower];
      for (const card of cards) possibleOwners.set(card.id, locations);
    };
    for (const entry of state.history) {
      if (entry.actionType === 'declare') recordShown(entry.seat, entry.cards);
    }
    if (state.declaration) recordShown(state.declaration.seat, state.declaration.cards);
    if (state.starterCard && state.isFirstRound) recordShown(state.starterSeat, [state.starterCard]);
    const facts = publiclyPairlessSuits(state);
    for (let s = 0; s < 4; s++) {
      if (visibleSeats.has(s) || !facts.spentFaces[s].size) continue;
      for (const c of countingDeck) {
        if (!facts.spentFaces[s].has(c.suit + c.rank)) continue;
        const previous = possibleOwners.get(c.id) ?? [-1, 0, 1, 2, 3];
        possibleOwners.set(c.id, previous.filter(owner => owner !== s));
      }
    }

    const params: DeterminizeWorldParams = {
      deckCount: 2,
      seatCount: 4,
      visibleHands,
      remainingCountsBySeat: state.memory.remainingCountsBySeat,
      playedCardIds: state.memory.playedCardIds,
      extraKnownHiddenCards: knowsBottom ? state.bottomCards : [],
      unknownBottomCount: knowsBottom ? 0 : state.bottomCards.length,
      bottomWeight: card => initialBuryWeight(card, state.currentLevel, state.trumpSuit),
      possibleOwners,
      voidSuitsBySeat: state.memory.voidSuitsBySeat,
      pairlessSuitsBySeat: facts.suits,
      isTrumpSuitFn: (c) => isTrumpCard(c, state.currentLevel, state.trumpSuit),
      seed,
    };
    let world = determinizeWorld(params);
    if (facts.shortTractors.length) {
      // A shorter tractor can also rule out combinations across ranks.
      // Replay the public follow against the hypothetical holding at that
      // time before accepting it. Bound re-sampling for the browser budget.
      const constraints = facts.shortTractors.filter(t => !visibleSeats.has(t.seat));
      function violations(hands: Card[][]) {
        return constraints.reduce((n, t) => n + Number(!isLegalBashifenFollow(t.cards,
          hands[t.seat].concat(t.since), t.lead, state.currentLevel, state.trumpSuit).legal), 0);
      }
      let best = violations(world.hands);
      for (let i = 1; best && i <= 12; i++) {
        const candidate = determinizeWorld({ ...params, seed: seed + Math.imul(i, 0x9e3779b1) });
        const remaining = violations(candidate.hands);
        if (remaining < best) { best = remaining; world = candidate; }
      }
    }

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

  prepareHumanPolicy(state, seat, experienced, consultExpert) {
    if (state.phase !== 'playing') return;
    const local = tractorLogit(state, seat, experienced);
    const advice = consultExpert && state.hands[seat].length > 5 && tractorNetworkAdvice(state, seat);
    if (!advice || !advice.best) return local;
    const club = clubResponse(state, seat);
    // Count the exposed outside pairs, the seats still able to ruff and
    // the point transfer before sampling the strong player's response.
    return move => {
      const score = advice.score(move);
      return local(move) + club(move) + 0.182015 * Math.max(-12, score ?? -5) - (score === undefined ? 2.704364 : 0);
    };
  },
  prepareBelief(state, seat, vision) {
    const signal = lastDiscardSignal(state, seat, vision);
    // Fitted on earlier public and non-top-four rated deals; a player can
    // still keep an apparently free point or donate one deliberately.
    const bury = hiddenBuryEvidence(state, seat, vision);
    if (bury || signal) return world => {
      const discard = signal?.betterDiscard(world) ? 0.0616 : 1;
      // In two-proposal sampling, this temperature gave the lowest buried
      // face error on both early human tables and non-top-four program tables.
      return discard * (bury ? Math.exp(Math.max(-120, Math.min(120, 2 * bury(world)))) : 1);
    };
  },
  expandRootMoves(state, seat, moves, search) {
    const proposed = addTractorPlans(state, seat, includeNetworkProposal(state, seat, moves));
    const limit = search?.vision === 'all' && canSolveOpenTractor(state, search.depthN) ? 7 : 6;
    if (state.phase !== 'playing' || state.hands[seat].length <= 4 || state.hands.some(h => h.length > limit) ||
      state.hands.reduce((n, h) => n + h.length, 0) <= 18) return proposed;
    // Preserve the usual root order for budget-limited searches.
    const faces = (move: GameMove) => move.cards!.map(c => c.suit + c.rank).sort().join('/');
    const seen = new Set(proposed.map(faces));
    return proposed.concat(smallHandMoves(state, seat).filter(m => !seen.has(faces(m))));
  },
  expandPolicyMoves: includeNetworkProposal,
  equivalentAttempts: forcedThrowAlternatives,
  solveKnownEndgame(state, moves, depth, deadline) {
    if (useCooperativeTractor(state, depth)) return solveOpenTractor(state, moves, depth, deadline);
  },
  smallWorlds: smallTractorWorlds,
  pruneEndgame: pruneTractorEndgame,
  prepareRootPlan(state, seat) {
    if (state.phase === 'burying') {
      const preference = buryPreference(state.hands[seat], state.currentLevel, state.trumpSuit);
      return move => 3 * (move.cards ?? []).reduce((sum, card) => sum + preference(card), 0);
    }
    if (state.phase !== 'playing') return;
    const ranked = tractorLogit(state, seat, true);
    const actor = state.hands[seat].length > 5 ? tractorNetworkAdvice(state, seat) : undefined;
    if (!actor?.best) return move => 4 * ranked(move);
    return move => 4 * ranked(move) + 32 * Math.max(-12, actor.score(move) ?? -5);
  },

  prepareTactics(state, seat, vision) {
    if (state.phase !== 'playing') return () => 0;
    const visible = getVisibleSeats(seat, state.players.map((p) => p.team), vision);
    const { currentLevel, trumpSuit, currentTrick } = state;
    if (vision !== 'all' && exposedOverruff(state, seat)) {
      const survives = overruffSurvival(state, seat, vision, countingDeck);
      if (survives) {
        const pot = currentTrick.reduce((n, play) => n + sumPoints(play.cards), 0);
        return move => {
          const card = move.cards?.[0];
          return card ? (2 * survives(card) - 1) * (12 + 2 * (pot + getCardPoints(card))) : 0;
        };
      }
    }
    // For single-card tricks, compute the highest legal response each visible
    // player still to act could contribute, including a ruff only when void.
    const remaining = Array.from({ length: 3 - currentTrick.length }, (_, i) => (seat + i + 1) % 4);
    // In a late trick a card counter can identify a promoted winner even
    // without seeing any other hand. Ignore unknown faces of the real deal.
    const unseen = new Map<EffectiveSuit, number[]>();
    const countPublic = vision !== 'all' && state.hands[seat].length <= 12;
    if (countPublic) {
      const seen = new Set(state.memory.playedCardIds);
      for (const s of visible) for (const c of state.hands[s]) seen.add(c.id);
      if (visible.has(state.bankerSeat)) for (const c of state.bottomCards) seen.add(c.id);
      for (const c of countingDeck) if (!seen.has(c.id)) {
        const suit = getEffectiveSuit(c, currentLevel, trumpSuit);
        const ranks = unseen.get(suit) ?? [];
        ranks.push(getBashifenOrderValue(c, currentLevel, trumpSuit) + (suit === 'trump' ? 20 : 0));
        unseen.set(suit, ranks);
      }
    }
    let unseenForThrow: Card[] | undefined;
    function throwRisk(cards: Card[]) {
      const knownHands = state.hands.map((h, s) => visible.has(s) ? h : []);
      const certain = validateBashifenThrow(cards, seat, knownHands, currentLevel, trumpSuit);
      if (!certain.succeeded) return -12 * (cards.length - certain.forcedCards.length) - 24;
      if (vision === 'all') return 8;
      if (!unseenForThrow) {
        const seen = new Set([...state.memory.playedCardIds, ...knownHands.flat().map(c => c.id)]);
        if (visible.has(state.bankerSeat)) for (const c of state.bottomCards) seen.add(c.id);
        unseenForThrow = countingDeck.filter(c => !seen.has(c.id));
      }
      // Even pooling the hidden cards in one hand cannot beat a safe throw.
      const worst = validateBashifenThrow(cards, 0, [[], unseenForThrow, [], []], currentLevel, trumpSuit);
      return worst.succeeded ? 8 : -9 * (cards.length - worst.forcedCards.length) - 9;
    }
    if (vision === 'none' && !countPublic && currentTrick.length) return () => 0;
    const pairs = remaining.map(() => new Map<EffectiveSuit, number>());
    const best = remaining.map((s, i) => {
      if (!visible.has(s)) return undefined;
      const bySuit = new Map<EffectiveSuit, number>();
      const seenFaces = new Set<string>();
      for (const c of state.hands[s]) {
        const suit = getEffectiveSuit(c, currentLevel, trumpSuit);
        const strength = getBashifenOrderValue(c, currentLevel, trumpSuit) + (suit === 'trump' ? 20 : 0);
        bySuit.set(suit, Math.max(bySuit.get(suit) ?? -1, strength));
        const face = c.suit + c.rank;
        if (seenFaces.has(face)) pairs[i].set(suit, Math.max(pairs[i].get(suit) ?? -1, strength));
        seenFaces.add(face);
      }
      return bySuit;
    });
    return (move) => {
      if (!move.cards?.length) return 0;
      const analysis = move.meta?.analysis as BashifenTrickPlay['analysis'] | undefined;
      if (!currentTrick.length && analysis?.structureType === 'throw') return throwRisk(move.cards);
      if (vision === 'none' && !countPublic) return 0;
      const shape = currentTrick[0]?.analysis.structureType ?? (move.meta?.analysis as BashifenTrickPlay['analysis'])?.structureType;
      if (shape !== 'single' && shape !== 'pair') return 0;
      const card = move.cards[0];
      const led = (currentTrick[0]?.analysis.effectiveSuit ?? getEffectiveSuit(card, currentLevel, trumpSuit)) as EffectiveSuit;
      let holder = -1;
      let high = -1;
      const consider = (s: number, strength: number) => {
        if (strength > high) { holder = s; high = strength; }
      };
      for (const play of [...currentTrick, { seat, cards: move.cards }]) {
        if (shape === 'pair' && (play.cards[0].rank !== play.cards[1].rank || play.cards[0].suit !== play.cards[1].suit)) continue;
        const c = play.cards[0];
        const suit = getEffectiveSuit(c, currentLevel, trumpSuit);
        if (suit === led || suit === 'trump') consider(play.seat, getBashifenOrderValue(c, currentLevel, trumpSuit) + (suit === 'trump' ? 20 : 0));
      }
      best.forEach((cards, i) => {
        if (!cards) return;
        const available = shape === 'pair' ? pairs[i] : cards;
        const suit = cards.has(led) ? led : 'trump';
        consider(remaining[i], available.get(suit) ?? -1);
      });
      const points = sumPoints(move.cards) + currentTrick.reduce((n, play) => n + sumPoints(play.cards), 0);
      const teamHolds = holder % 2 === seat % 2;
      const stake = 12 + 2 * points;
      let certainty = 1;
      for (const s of remaining) {
        if (visible.has(s) || (s % 2 === seat % 2) === teamHolds) continue;
        if (!countPublic || shape !== 'single') { certainty *= 0.45; continue; }
        const voids = state.memory.voidSuitsBySeat[s];
        const ledRanks = unseen.get(led) ?? [];
        const canRuff = led !== 'trump' && !voids.includes('trump');
        const higher = voids.includes(led) ? 0 : ledRanks.filter((v) => v > high).length;
        const trumps = canRuff ? (unseen.get('trump') ?? []).filter((v) => v > high).length : 0;
        const mayBeVoid = voids.includes(led) || !ledRanks.length ? 1 : 1 / (1 + ledRanks.length);
        certainty *= 1 / (1 + higher * 0.55 + trumps * mayBeVoid * 0.55);
      }
      return (teamHolds ? 1 : -1) * stake * certainty;
    };
  },

  scoreMoveForOrdering(state: BashifenState, move: GameMove): number {
    if (move.type === 'bury') return 100;
    const cards = move.cards ?? [];
    const pts = sumPoints(cards);
    const isLead = state.currentTrick.length === 0;
    const myTeam = move.seat % 2;

    if (isLead) {
      // Leading Aces, pairs, or tractors scores high; avoid leading unprotected point cards (5/10/K)!
      const lenBonus = cards.length * 12;
      const isSideAceLead = cards.some((c) => c.rank === 14 && !isTrumpCard(c, state.currentLevel, state.trumpSuit));
      const highBonus = isSideAceLead ? 22 : 0;
      const epBonus = computeEpistemicMoveBonus({
        gameId: 'bashifen',
        players: state.players,
        seat: move.seat,
        move,
        myHand: state.hands[move.seat],
        isFreeLead: true,
        partnerOwnsTable: false,
        partnerCardCount: state.hands[(move.seat + 2) % 4].length,
        minEnemyCardCount: state.hands[(move.seat + 1) % 4].length,
        isSideAceLead,
      });
      return 52 + lenBonus + highBonus - pts * 2.5 + epBonus;
    }

    // Check who is currently winning the trick and how many points are on the table!
    const winIdx = determineBashifenTrickWinner(state.currentTrick);
    const curWinner = state.currentTrick[winIdx].seat;
    const trickPts = sumPoints(state.currentTrick.flatMap((p) => p.cards));
    const teammateWinning = curWinner % 2 === myTeam;
    const isRuff = Boolean(move.meta?.isRuff);
    const analysis = (move.meta?.analysis as BashifenTrickPlay['analysis'] | undefined)
      ?? analyzeBashifenPlay(cards, state.currentLevel, state.trumpSuit);
    const after = [...state.currentTrick, { seat: move.seat, cards, analysis, isRuff }];
    const winner = after[determineBashifenTrickWinner(after)].seat;
    const winning = winner % 2 === myTeam;
    const last = after.length === 4;
    const controlCost = cards.reduce((n, c) => n + getBashifenOrderValue(c, state.currentLevel, state.trumpSuit)
      * (isTrumpCard(c, state.currentLevel, state.trumpSuit) ? 1.3 : 0.65), 0);
    const epBonus = computeEpistemicMoveBonus({
      gameId: 'bashifen',
      players: state.players,
      seat: move.seat,
      move,
      myHand: state.hands[move.seat],
      isFreeLead: false,
      partnerOwnsTable: teammateWinning,
      partnerCardCount: state.hands[(move.seat + 2) % 4].length,
      minEnemyCardCount: state.hands[(move.seat + 1) % 4].length,
      isZeroPointRuff: isRuff && trickPts === 0 && pts === 0,
      pointsFedToPartner: winning && winner !== move.seat ? pts : 0,
    });
    // On fourth hand the trick is settled. A king fed to a winning banker
    // saves the same ten points that a defender captures with it.
    const pointValue = (winning ? 1 : -1) * (last ? 4 : 2) * (pts + trickPts);
    const initiative = winning ? 14 : 0;
    const overtake = teammateWinning && winner === move.seat && last ? 5 : 0;
    return 52 + pointValue + initiative - controlCost - overtake + epBonus;
  },
};

/**
 * Strictly fair (zero-peeking) adapters for peterkuo/tractor (MIT).
 * Source: https://github.com/peterkuo/tractor (`tractor-core.js`, `tractor-ai.js`)
 *
 * Provides:
 *  - `bf-peterkuo-lv3`: Lv.3 heuristic rule & hand-structure planner
 *  - `bf-peterkuo-lv6`: Lv.6 Common-Random-Numbers PIMC tactical search
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { Card, Suit } from '../../../../core/types';
import type { BashifenState } from '../../types';
import TractorCore from '../third-party/peterkuo-tractor/tractor-core.cjs';
import TractorAI from '../third-party/peterkuo-tractor/tractor-ai.cjs';
import { buildLegalBashifenMove } from './common';

// peterkuo suit order: 0=club('C'), 1=diamond('D'), 2=heart('H'), 3=spade('S'), 4=NT
const SUIT_TO_PK: Record<Suit, number> = {
  club: 0,
  diamond: 1,
  heart: 2,
  spade: 3,
  joker: 4,
};

// peterkuo face: 0=A(14), 1=2, ..., 12=K(13)
function rankToPkFace(rank: number): number {
  return rank === 14 ? 0 : rank - 1;
}

function cardToPkUid(c: Card): number {
  if (c.rank === 15) return (c.deckIndex & 1) * 54 + 52;
  if (c.rank === 16) return (c.deckIndex & 1) * 54 + 53;
  const cid = SUIT_TO_PK[c.suit] * 13 + rankToPkFace(c.rank);
  return (c.deckIndex & 1) * 54 + cid;
}

function trumpToPk(trumpSuit: Suit | null): number {
  if (!trumpSuit || trumpSuit === 'joker') return 4;
  return SUIT_TO_PK[trumpSuit];
}

function levelToPkIdx(rank: number): number {
  return Math.max(0, Math.min(12, rank - 2));
}

function buildPeterKuoVis(state: BashifenState, seat: number): { vis: unknown; uidMap: Map<number, Card> } {
  const uidMap = new Map<number, Card>();
  const myHand = state.hands[seat].map((c) => {
    const uid = cardToPkUid(c);
    uidMap.set(uid, c);
    return uid;
  });

  const trumpSuit = trumpToPk(state.trumpSuit);
  const levelIdx = levelToPkIdx(state.currentLevel);
  const levelFace = rankToPkFace(state.currentLevel);

  const playEvents = state.history.filter((e) => e.actionType === 'play' && e.cards.length > 0);
  const completedCount = Math.max(0, playEvents.length - state.currentTrick.length);
  const playedUids: number[] = [];
  const exposedVoids = [new Set<number>(), new Set<number>(), new Set<number>(), new Set<number>()];
  const tricks: Array<{
    index: number;
    leadSeat: number;
    winner: number;
    points: number;
    plays: Array<{ seat: number; uids: number[]; pattern: unknown }>;
  }> = [];

  for (let i = 0; i + 4 <= completedCount; i += 4) {
    const slice = playEvents.slice(i, i + 4);
    const leadUids = slice[0].cards.map(cardToPkUid);
    const leadEff = TractorCore.effectiveSuit(leadUids[0], trumpSuit, levelFace);
    const plays = slice.map((ev) => {
      const uids = ev.cards.map(cardToPkUid);
      for (const u of uids) playedUids.push(u);
      if (ev !== slice[0] && uids.some((u) => TractorCore.effectiveSuit(u, trumpSuit, levelFace) !== leadEff)) {
        exposedVoids[ev.seat].add(leadEff);
      }
      return {
        seat: ev.seat,
        uids,
        pattern: TractorCore.analyzePattern(uids, trumpSuit, levelFace),
      };
    });
    tricks.push({
      index: tricks.length,
      leadSeat: slice[0].seat,
      winner: slice[0].seat,
      points: TractorCore.sumPoints(plays.flatMap((p) => p.uids)),
      plays,
    });
  }

  const currentTrick = state.currentTrick.map((p) => {
    const uids = p.cards.map(cardToPkUid);
    for (const u of uids) playedUids.push(u);
    return {
      seat: p.seat,
      uids,
      pattern: TractorCore.analyzePattern(uids, trumpSuit, levelFace),
    };
  });
  if (currentTrick.length > 0) {
    const leadEff = TractorCore.effectiveSuit(currentTrick[0].uids[0], trumpSuit, levelFace);
    for (let k = 1; k < currentTrick.length; k++) {
      const p = currentTrick[k];
      if (p.uids.some((u) => TractorCore.effectiveSuit(u, trumpSuit, levelFace) !== leadEff)) {
        exposedVoids[p.seat].add(leadEff);
      }
    }
  }

  const leadPattern =
    currentTrick.length > 0
      ? TractorCore.analyzePattern(currentTrick[0].uids, trumpSuit, levelFace)
      : null;

  const vis = {
    rules: {
      scoring: 'standard',
      mustPlay510K: false,
      allowChaoDi: false,
      allowNoTrump: true,
      throwPenalty: true,
    },
    phase: state.phase === 'burying' ? 'bury' : 'play',
    isRoundActive: true,
    seq: state.turnCounter,
    controllerEpoch: 0,
    roundNo: state.roundNumber,
    isFirstRound: state.isFirstRound,
    dealer: state.bankerSeat,
    viewerSeat: seat,
    turnSeat: seat,
    initialLevels: [levelToPkIdx(state.teamLevels[0]), levelToPkIdx(state.teamLevels[1])],
    levelIdx,
    levelFace,
    trumpSuit,
    myHand,
    handCounts: [
      state.hands[0].length,
      state.hands[1].length,
      state.hands[2].length,
      state.hands[3].length,
    ],
    currentBid: null,
    bidHistory: [],
    legalBids: [],
    bottomCount: 8,
    bottom:
      state.phase === 'playing' && seat === state.bankerSeat
        ? state.bottomCards.map(cardToPkUid)
        : null,
    flippedBottomCard: null,
    currentTrick,
    leadSeat: state.trickLeaderSeat,
    leadPattern,
    tricksPlayed: tricks.length,
    tricks,
    playedUids,
    exposedVoids: exposedVoids.map((s) => Array.from(s)),
    defenderPoints: state.defenderPoints,
    penaltyToDef: 0,
    chaoUsed: [false, false, false, false],
    cryptoVerified: false,
  };

  return { vis, uidMap };
}

export function createPeterKuoBot(level: 3 | 6): GameBot<BashifenState> {
  return {
    id: `bf-peterkuo-lv${level}`,
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1 && state.phase === 'playing') {
        return { move: legalMoves[0], score: 0 };
      }

      const { vis, uidMap } = buildPeterKuoVis(state, seat);
      try {
        const chosenUids: number[] =
          state.phase === 'burying'
            ? TractorAI.chooseBury(vis, level)
            : TractorAI.choosePlay(vis, level);
        const cards = chosenUids
          .map((u) => uidMap.get(u))
          .filter((c): c is Card => Boolean(c));
        return { move: buildLegalBashifenMove(state, seat, cards, legalMoves), score: 0 };
      } catch {
        return { move: legalMoves[0], score: 0 };
      }
    },
  };
}

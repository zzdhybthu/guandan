/**
 * Faithful zero-peeking TypeScript port of x13502239474-oss/shuang-shengji-pwa (`src/game/ai/agent.ts`).
 * Source: https://github.com/x13502239474-oss/shuang-shengji-pwa
 *
 * Implements the "Master" tracker-driven Bashifen AI:
 *  - Void-creating short-suit kitty burying (protecting Aces, pairs & high points)
 *  - Public card tracker: unseen higher-card boss detection + opponent void detection + trump pull
 *  - Safe multi-component throw (甩牌) when every component is a guaranteed unseen boss
 *  - Partner point-feeding & last-seat cheap-win / ruff logic.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank, Suit } from '../../../../core/types';
import {
  analyzeBashifenPlay,
  determineBashifenTrickWinner,
  getBashifenOrderValue,
  getCardPoints,
  getEffectiveSuit,
  sumPoints,
} from '../../rules';
import type { BashifenState, BashifenTrickPlay, EffectiveSuit } from '../../types';
import { buildLegalBashifenMove } from './common';

const PLAIN_SUITS: Suit[] = ['spade', 'heart', 'club', 'diamond'];

function buildPublicTracker(state: BashifenState, seat: number) {
  const level = state.currentLevel;
  const trump = state.trumpSuit;
  const seenKey = new Map<string, number>();
  const addSeen = (c: Card) => {
    const k = `${c.suit}:${c.rank}`;
    seenKey.set(k, (seenKey.get(k) ?? 0) + 1);
  };
  for (const c of state.hands[seat]) addSeen(c);
  if (seat === state.bankerSeat && state.phase === 'playing') {
    for (const c of state.bottomCards) addSeen(c);
  }
  const voids: Array<Set<EffectiveSuit>> = [new Set(), new Set(), new Set(), new Set()];
  const playEvents = state.history.filter((e) => e.actionType === 'play' && e.cards.length > 0);
  for (const ev of playEvents) {
    for (const c of ev.cards) addSeen(c);
  }
  const completedLen = Math.max(0, playEvents.length - state.currentTrick.length);
  for (let i = 0; i + 4 <= completedLen; i += 4) {
    const leadEs = getEffectiveSuit(playEvents[i].cards[0], level, trump);
    for (let k = 1; k < 4; k++) {
      const ev = playEvents[i + k];
      if (ev.cards.some((c) => getEffectiveSuit(c, level, trump) !== leadEs)) {
        voids[ev.seat].add(leadEs);
      }
    }
  }
  if (state.currentTrick.length > 1) {
    const leadEs = state.currentTrick[0].analysis.effectiveSuit;
    if (leadEs !== 'mixed') {
      for (let k = 1; k < state.currentTrick.length; k++) {
        const p = state.currentTrick[k];
        if (p.cards.some((c) => getEffectiveSuit(c, level, trump) !== leadEs)) {
          voids[p.seat].add(leadEs);
        }
      }
    }
  }

  // Count unseen higher cards strictly within the same effective suit
  const countUnseenHigher = (card: Card): number => {
    const es = getEffectiveSuit(card, level, trump);
    const ov = getBashifenOrderValue(card, level, trump);
    let higher = 0;
    for (const s of PLAIN_SUITS) {
      for (let r = 2; r <= 14; r++) {
        const dummy: Card = { id: '', deckIndex: 0, suit: s, rank: r as Rank };
        if (getEffectiveSuit(dummy, level, trump) !== es) continue;
        if (getBashifenOrderValue(dummy, level, trump) > ov) {
          higher += Math.max(0, 2 - (seenKey.get(`${s}:${r}`) ?? 0));
        }
      }
    }
    if (es === 'trump') {
      for (const jr of [15, 16] as const) {
        const dummy: Card = { id: '', deckIndex: 0, suit: 'joker', rank: jr };
        if (getBashifenOrderValue(dummy, level, trump) > ov) {
          higher += Math.max(0, 2 - (seenKey.get(`joker:${jr}`) ?? 0));
        }
      }
    }
    return higher;
  };

  let unseenTrumps = 0;
  for (const s of PLAIN_SUITS) {
    for (let r = 2; r <= 14; r++) {
      const dummy: Card = { id: '', deckIndex: 0, suit: s, rank: r as Rank };
      if (getEffectiveSuit(dummy, level, trump) === 'trump') {
        unseenTrumps += Math.max(0, 2 - (seenKey.get(`${s}:${r}`) ?? 0));
      }
    }
  }
  unseenTrumps += Math.max(0, 2 - (seenKey.get('joker:15') ?? 0));
  unseenTrumps += Math.max(0, 2 - (seenKey.get('joker:16') ?? 0));

  const isAnyOppVoid = (es: EffectiveSuit): boolean =>
    voids[(seat + 1) % 4].has(es) || voids[(seat + 3) % 4].has(es);

  return { countUnseenHigher, unseenTrumps, voids, isAnyOppVoid };
}

function buryShuangMaster(state: BashifenState, seat: number, legalMoves: GameMove[]): GameMove {
  const hand = state.hands[seat].slice();
  const level = state.currentLevel;
  const trump = state.trumpSuit;

  const viceGroups = new Map<Suit, Card[]>();
  for (const s of PLAIN_SUITS) {
    if (s !== trump) viceGroups.set(s, []);
  }
  const exactCnt = new Map<string, number>();
  for (const c of hand) {
    const k = `${c.suit}:${c.rank}`;
    exactCnt.set(k, (exactCnt.get(k) ?? 0) + 1);
    const es = getEffectiveSuit(c, level, trump);
    if (es !== 'trump') viceGroups.get(es as Suit)?.push(c);
  }

  const voidSuits = new Set<Suit>();
  const cands = Array.from(viceGroups.entries())
    .filter(([, arr]) => arr.length > 0 && arr.length <= 5)
    .map(([suit, arr]) => {
      const pts = sumPoints(arr);
      const hasAce = arr.some((c) => c.rank === 14);
      let pairs = 0;
      const seen = new Set<string>();
      for (const c of arr) {
        const k = `${c.suit}:${c.rank}`;
        if ((exactCnt.get(k) ?? 0) >= 2 && !seen.has(k)) {
          pairs++;
          seen.add(k);
        }
      }
      return { suit, len: arr.length, cost: arr.length * 10 + (hasAce ? 18 : 0) + pairs * 12 + pts * 0.5 };
    })
    .sort((a, b) => a.cost - b.cost);

  let budget = 8;
  for (const item of cands) {
    if (item.len <= budget && item.cost < 55) {
      voidSuits.add(item.suit);
      budget -= item.len;
    }
  }

  const scored = hand
    .map((c) => {
      const es = getEffectiveSuit(c, level, trump);
      const ord = getBashifenOrderValue(c, level, trump);
      const pts = getCardPoints(c);
      const isPair = (exactCnt.get(`${c.suit}:${c.rank}`) ?? 0) >= 2;
      let keep = 0;
      if (es === 'trump') {
        keep = 120 + ord * 8;
      } else {
        keep = ord * 4 + (c.rank === 14 ? 32 : 0) + (isPair ? 18 : 0) + pts * 2.4;
        if (voidSuits.has(es as Suit)) keep -= 45;
      }
      return { c, keep };
    })
    .sort((a, b) => a.keep - b.keep);

  return buildLegalBashifenMove(
    state,
    seat,
    scored.slice(0, 8).map((x) => x.c),
    legalMoves,
  );
}

export function createShuangMasterBot(): GameBot<BashifenState> {
  return {
    id: 'bf-shuang-master',
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'burying') {
        return { move: buryShuangMaster(state, seat, legalMoves), score: 0 };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const level = state.currentLevel;
      const trump = state.trumpSuit;
      const hand = state.hands[seat];
      const tracker = buildPublicTracker(state, seat);
      const isDealerTeam = seat % 2 === state.bankerSeat % 2;
      const myTrumps = hand.filter((c) => getEffectiveSuit(c, level, trump) === 'trump').length;
      const isEndgame = hand.length <= 5;

      const isLead = state.currentTrick.length === 0;
      const scored: Array<{ move: GameMove; score: number }> = [];

      if (isLead) {
        for (const m of legalMoves) {
          const cards = m.cards ?? [];
          const an = analyzeBashifenPlay(cards, level, trump);
          const es = an.effectiveSuit === 'mixed' ? 'trump' : an.effectiveSuit;
          const isTrump = es === 'trump';
          const oppVoid = !isTrump && tracker.isAnyOppVoid(es);
          const pts = sumPoints(cards);
          let s = 0;

          if (an.structureType === 'throw') {
            const allBoss = an.components.every((cp) =>
              tracker.countUnseenHigher(cp.cards[cp.cards.length - 1]) === 0,
            );
            s = allBoss && !oppVoid ? 72 + cards.length * 4 : -40;
          } else if (an.structureType === 'tractor') {
            const topCard = cards[cards.length - 1];
            const unseenH = tracker.countUnseenHigher(topCard);
            s = 45 + an.tractorLen * 16 + (unseenH === 0 ? 24 : 0);
            if (oppVoid) s -= 40;
            if (isTrump && tracker.unseenTrumps > 0 && myTrumps >= 7) s += 22;
            if (isEndgame && !isDealerTeam && isTrump && hand.length > cards.length) s -= 18;
          } else if (an.structureType === 'pair') {
            const unseenH = tracker.countUnseenHigher(cards[0]);
            s = 30 + an.topValue * 1.4 + (unseenH === 0 ? 26 : pts > 0 ? -15 : 0);
            if (oppVoid) s -= 32;
            if (isTrump) {
              if (tracker.unseenTrumps > 0 && myTrumps >= 6) s += 14;
              else if (tracker.unseenTrumps === 0 && !isEndgame) s -= 10;
            }
          } else {
            const c = cards[0];
            const unseenH = tracker.countUnseenHigher(c);
            s = 18;
            if (unseenH === 0) {
              s += isTrump ? 24 : 32;
              if (oppVoid) s -= 30;
              if (c.rank === 16 && !isEndgame && tracker.unseenTrumps > 2) s -= 12;
            } else {
              s += (12 - an.topValue) * 0.9 - pts * 1.8;
              if (isTrump && myTrumps < 5) s -= 16;
            }
          }
          scored.push({ move: m, score: s });
        }
      } else {
        const leadAn = state.currentTrick[0].analysis;
        const leadEs = leadAn.effectiveSuit === 'mixed' ? 'trump' : leadAn.effectiveSuit;
        const prevWinner = state.currentTrick[determineBashifenTrickWinner(state.currentTrick)].seat;
        const mateWinning = prevWinner % 2 === seat % 2;
        const isLast = state.currentTrick.length === 3;
        const trickPts = state.currentTrick.reduce((a, tp) => a + sumPoints(tp.cards), 0);

        for (const m of legalMoves) {
          const cards = m.cards ?? [];
          const an = analyzeBashifenPlay(cards, level, trump);
          const isRuff = leadEs !== 'trump' && an.effectiveSuit === 'trump';
          const simTrick: BashifenTrickPlay[] = [
            ...state.currentTrick,
            { seat, cards, analysis: an, isRuff },
          ];
          const win = simTrick[determineBashifenTrickWinner(simTrick)].seat === seat;
          const pts = sumPoints(cards);
          const avgOrd =
            cards.reduce((a, c) => a + getBashifenOrderValue(c, level, trump), 0) /
            Math.max(1, cards.length);
          const trumpCnt = cards.filter((c) => getEffectiveSuit(c, level, trump) === 'trump').length;

          let s = 0;
          if (mateWinning && (isLast || !tracker.isAnyOppVoid(leadEs))) {
            // Feed points to partner safely without overtaking unnecessarily
            s = (win ? -6 : 12) + pts * 2.5 - avgOrd * 0.8 - (leadEs !== 'trump' ? trumpCnt * 12 : 0);
          } else if (win) {
            const topBoss = cards.every((c) => tracker.countUnseenHigher(c) === 0);
            s =
              25 +
              trickPts * 1.8 +
              pts * (isLast || topBoss ? 2.2 : 0.4) -
              avgOrd * 1.2 -
              (isRuff && trickPts === 0 ? 12 : 0);
          } else {
            s = -pts * 2.6 - avgOrd * 0.9 - (leadEs !== 'trump' ? trumpCnt * 14 : 0);
          }
          scored.push({ move: m, score: s });
        }
      }

      scored.sort((a, b) => b.score - a.score);
      return {
        move: scored[0].move,
        score: scored[0].score,
        topCandidates: scored.slice(0, 4).map((x) => ({
          label: x.move.label,
          score: Number(x.score.toFixed(1)),
        })),
      };
    },
  };
}

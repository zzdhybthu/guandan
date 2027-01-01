/**
 * Faithful zero-peeking TypeScript port of maohuajie1114/shengji (`src/strategy.cpp` + `models/champion.txt`).
 * Source: https://github.com/maohuajie1114/shengji
 *
 * Uses the exact 62 curriculum-trained self-play weights (`champion.txt`) across:
 *  - Lead valuation: unseen top-card / top-pair / tractor breakability, suit void & round exposure,
 *    split-pair penalty, endgame urgency & point risk
 *  - Follow valuation: position-aware point feeding, protected-win boss check, ruff cost,
 *    suit clearing bonus, and attacker/defender trump balance.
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
} from '../../rules';
import type { BashifenState, BashifenTrickPlay, EffectiveSuit } from '../../types';
import { buildLegalBashifenMove } from './common';

// Exact 62 curriculum-trained weights from `maohuajie1114/shengji/models/champion.txt`
const W: readonly number[] = [
  -2.78165851302909, 1.69904261940751, -1.46125207574221, 2.57761528861626, -0.586147390392098,
  -1.78377962964839, -2.8, 1.78513526605153, 2.8, -0.561659657785146, 1.8654831149265,
  0.248895102187366, 1.0201810004944, -0.713250731752139, 2.8, 1.96480488352884, 2.8,
  2.79289847170864, 0.703196218800053, 2.46572433692278, 2.8, -2.56127023894658, 2.72169745214881,
  1.02354193013687, 2.8, -1.59005948158679, 1.14656630664168, 2.31289056660135, 2.22522115537022,
  1.56186558025876, 0.351576563951871, 2.64078088973516, 1.72944198655362, 0.200453940384996,
  -0.403111076151276, -1.32555302975825, 2.58489922700606, 2.32771846382483, -2.8,
  -1.73501817677918, -2.70477157090601, 1.33355295524812, 2.78527737002621, -2.8, 1.16081367468963,
  -1.16160369393634, -0.390272400117308, 1.14498813798049, 0.0614396514947018, -0.564562283165656,
  0.104936922651071, -2.5197821047946, 1.19303249098807, -2.47169962189604, -2.8,
  -1.8735631798442, -1.76173655736677, 1.12575386511175, -2.60417687647708, -0.364245705619993,
  -0.0143903425650004, -0.339937683813125,
];

const SUIT_IDX: Record<Suit, number> = {
  spade: 0,
  heart: 1,
  club: 2,
  diamond: 3,
  joker: -1,
};

function cardKind(c: Card): number {
  if (c.rank === 15) return 52;
  if (c.rank === 16) return 53;
  return SUIT_IDX[c.suit] * 13 + (c.rank - 2);
}

function doorOf(c: Card, level: Rank, trump: Suit | null): number {
  const es = getEffectiveSuit(c, level, trump);
  if (es === 'trump') return 4;
  return SUIT_IDX[es];
}

function effSuitToDoor(es: EffectiveSuit | 'mixed'): number {
  if (es === 'trump' || es === 'mixed') return 4;
  return SUIT_IDX[es];
}

function cardFromKind(k: number): Card {
  if (k === 52) return { id: 'k52', deckIndex: 0, suit: 'joker', rank: 15 };
  if (k === 53) return { id: 'k53', deckIndex: 0, suit: 'joker', rank: 16 };
  const suits: Suit[] = ['spade', 'heart', 'club', 'diamond'];
  return {
    id: `k${k}`,
    deckIndex: 0,
    suit: suits[Math.floor(k / 13)],
    rank: ((k % 13) + 2) as Rank,
  };
}

function chooseBuryMaohuajie(state: BashifenState, seat: number, legalMoves: GameMove[]): GameMove {
  const hand = state.hands[seat].slice();
  const level = state.currentLevel;
  const trump = state.trumpSuit;
  const kindCnt = new Int32Array(54);
  const doorCnt = new Int32Array(5);
  for (const c of hand) {
    kindCnt[cardKind(c)]++;
    doorCnt[doorOf(c, level, trump)]++;
  }
  const ranked = hand
    .map((c) => {
      const d = doorOf(c, level, trump);
      const ov = getBashifenOrderValue(c, level, trump);
      const pts = getCardPoints(c);
      const isPair = kindCnt[cardKind(c)] >= 2;
      // Prefer burying voidable short off-suits (non-Ace, non-pair) while keeping trump & Aces
      let keepScore = 0;
      if (d === 4) keepScore += 100 + ov * 4;
      else {
        keepScore += ov * 2.1 + (ov >= 12 ? 18 : 0);
        if (isPair) keepScore += 14;
        if (doorCnt[d] <= 3) keepScore -= 12; // short-suit void creation!
        keepScore -= pts * 0.4; // avoid burying too many points unless safe
      }
      return { c, keepScore };
    })
    .sort((a, b) => a.keepScore - b.keepScore);
  return buildLegalBashifenMove(
    state,
    seat,
    ranked.slice(0, 8).map((x) => x.c),
    legalMoves,
  );
}

export function createMaohuajieBot(): GameBot<BashifenState> {
  return {
    id: 'bf-maohuajie-champ',
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'burying') {
        return { move: chooseBuryMaohuajie(state, seat, legalMoves), score: 0 };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const level = state.currentLevel;
      const trump = state.trumpSuit;
      const isNoTrump = trump === 'joker' || trump === null;
      const hand = state.hands[seat];
      const left = hand.length;

      // Reconstruct strictly public card tracking
      const own = new Int32Array(54);
      const length = new Int32Array(5);
      for (const c of hand) {
        own[cardKind(c)]++;
        length[doorOf(c, level, trump)]++;
      }

      const seen = new Int32Array(54);
      const dead = new Int32Array(54);
      if (seat === state.bankerSeat) {
        for (const c of state.bottomCards) dead[cardKind(c)]++;
      }

      const voids = [
        new Uint8Array(5),
        new Uint8Array(5),
        new Uint8Array(5),
        new Uint8Array(5),
      ];
      const rounds = new Int32Array(5);
      const playEvents = state.history.filter((e) => e.actionType === 'play' && e.cards.length > 0);
      for (const ev of playEvents) {
        for (const c of ev.cards) seen[cardKind(c)]++;
      }
      const completedLen = Math.max(0, playEvents.length - state.currentTrick.length);
      for (let i = 0; i + 4 <= completedLen; i += 4) {
        const leadD = doorOf(playEvents[i].cards[0], level, trump);
        rounds[leadD]++;
        for (let k = 1; k < 4; k++) {
          const ev = playEvents[i + k];
          if (ev.cards.some((c) => doorOf(c, level, trump) !== leadD)) {
            voids[ev.seat][leadD] = 1;
          }
        }
      }
      if (state.currentTrick.length > 1) {
        const leadD = effSuitToDoor(state.currentTrick[0].analysis.effectiveSuit);
        for (let k = 1; k < state.currentTrick.length; k++) {
          const p = state.currentTrick[k];
          if (p.cards.some((c) => doorOf(c, level, trump) !== leadD)) {
            voids[p.seat][leadD] = 1;
          }
        }
      }

      const unknown = new Int32Array(54);
      const unseen = new Int32Array(5);
      const top = [-1, -1, -1, -1, -1];
      const topPair = [-1, -1, -1, -1, -1];
      const cardPower = new Int32Array(54);
      const cardDoor = new Int32Array(54);

      for (let k = 0; k < 54; k++) {
        const dummy = cardFromKind(k);
        const d = doorOf(dummy, level, trump);
        const pwr = getBashifenOrderValue(dummy, level, trump);
        cardDoor[k] = d;
        cardPower[k] = pwr;
        const n = Math.max(0, 2 - own[k] - seen[k] - dead[k]);
        unknown[k] = n;
        if (n > 0) {
          unseen[d] += n;
          if (pwr > top[d]) top[d] = pwr;
          if (n === 2 && pwr > topPair[d]) topPair[d] = pwr;
        }
      }

      const strengthOf = (k: number) =>
        cardPower[k] / (cardDoor[k] !== 4 ? 12 : isNoTrump ? 15 : 16);

      const attack = ((seat ^ state.bankerSeat) & 1) !== 0;
      const end = Math.max(0, (9 - left) / 8);
      const pot = state.currentTrick.reduce(
        (acc, tp) => acc + tp.cards.reduce((s, c) => s + getCardPoints(c), 0),
        0,
      );
      const threshold =
        state.defenderPoints < 80
          ? 80
          : 120 + 40 * Math.floor((state.defenderPoints - 80) / 40);
      let urgency =
        (state.teamLevels[seat & 1] >= 13 ? 1 : 0) +
        (threshold - state.defenderPoints <= pot + 10 ? 0.5 : 0);
      if (seat === state.bankerSeat && state.bottomCards.some((c) => getCardPoints(c) > 0)) {
        urgency += end;
      }

      const isLead = state.currentTrick.length === 0;
      const pos = state.currentTrick.length; // 0..3
      const prevWinnerPlay = isLead
        ? null
        : state.currentTrick[determineBashifenTrickWinner(state.currentTrick)];
      const prevWinner = prevWinnerPlay ? prevWinnerPlay.seat : seat;

      const scores: Array<{ move: GameMove; score: number }> = [];
      let bestMove = legalMoves[0];
      let bestScore = -Infinity;

      for (const m of legalMoves) {
        const cards = m.cards ?? [];
        const n = cards.length;
        const an = analyzeBashifenPlay(cards, level, trump);
        let v = 0;

        if (isLead) {
          const c0 = cardKind(cards[0]);
          const d = cardDoor[c0];
          const tr = d === 4;
          const pair = n === 2 && cardKind(cards[0]) === cardKind(cards[1]);
          let split = n === 1 && own[c0] === 2;
          let secure = cardPower[c0] >= (pair ? topPair[d] : top[d]);
          const throwing = an.structureType === 'throw';
          const tractor = an.structureType === 'tractor';
          let high = strengthOf(c0);

          if (n > 1 && !pair) {
            secure = true;
            for (const cp of an.components) {
              const cpHigh = cp.orderValue;
              if (cp.type === 'single') {
                if (top[d] > cpHigh) secure = false;
                if (own[cardKind(cp.cards[0])] === 2) split = true;
              } else {
                if (topPair[d] > cpHigh) secure = false;
              }
              for (const x of cp.cards) {
                const st = strengthOf(cardKind(x));
                if (st > high) high = st;
              }
            }
            if (throwing && !secure) {
              v = -30 - n;
              scores.push({ move: m, score: v });
              if (v > bestScore) {
                bestScore = v;
                bestMove = m;
              }
              continue;
            }
          }

          const exposed = tr ? 0 : voids[(seat + 1) % 4][d] + voids[(seat + 3) % 4][d];
          const shortfall = tr ? 0 : Math.max(0, (3 * n - unseen[d]) / (3 * n));
          const risk = Math.min(1, exposed + 0.16 * rounds[d] + shortfall);
          const price = cards.reduce((s, c) => s + getCardPoints(c), 0) / 10;

          if (secure) v += 4.1 + 1.3 * W[0];
          if (pair) v += 1.8 + 1.2 * W[1] + high * (1 + W[2]);
          if (tractor) v += 3.9 + 1.45 * W[3] + 0.45 * n;
          if (throwing) v += 1.8 + 0.5 * n + 1.3 * W[4];
          if (tr) {
            v += -1.1 + 1.4 * W[5] + (length[4] / Math.max(1, left) - 0.38) * (5 + 2 * W[6]);
            v += (attack ? -1 : 1) * (0.6 + W[7]);
            v -= high * (1.2 + W[8]) * (1 - end);
            if (unseen[4] === 0 && n !== left) v -= 4;
          } else {
            v -= risk * (2.7 + 1.2 * W[9]);
            if (length[d] === n) v += 0.6 + 0.9 * W[10];
            v += high * (1 + 1.4 * W[11]);
          }
          if (split) v -= 3 + W[12];
          v -= price * (secure ? risk : 1) * (1.2 + 0.6 * W[13]);
          if (n === left) v += 6 + urgency;
          if (left > n && secure && tr) v -= end * (2.8 + 1.8 * W[14] + urgency);

          if (!tr) {
            v += W[32] * voids[seat ^ 2][d] + W[33] * exposed;
            v += W[34] * (rounds[d] === 0 ? 1 : 0) * high + (W[35] * length[d]) / 6;
            v += W[36] * (secure ? 1 : 0) * (1 - risk) + W[37] * price * (secure ? 1 : 0);
          } else {
            v += W[38] * (secure ? 1 : 0) + W[39] * (unseen[4] / Math.max(1, 3 * left));
            v += W[40] * (pair || tractor ? 1 : 0) + W[41] * (high < 0.5 && !secure ? 1 : 0);
          }
          v += W[43] * end * (pair || tractor ? 1 : 0);
        } else {
          // Follow
          const leadD = effSuitToDoor(state.currentTrick[0].analysis.effectiveSuit);
          const mate = prevWinner === (seat + 2) % 4;
          const isRuff = leadD !== 4 && an.effectiveSuit === 'trump';
          const simTrick: BashifenTrickPlay[] = [
            ...state.currentTrick,
            { seat, cards, analysis: an, isRuff },
          ];
          const newWin = simTrick[determineBashifenTrickWinner(simTrick)].seat;
          const beats = newWin === seat;
          const us = mate || beats;

          let tr = 0;
          let split = 0;
          let clears = 0;
          let cost = 0;
          let peak = 0;
          const used = new Int32Array(5);
          const usedKind = new Int32Array(54);
          for (const card of cards) {
            const k = cardKind(card);
            usedKind[k]++;
            const sd = cardDoor[k];
            if (sd === 4) tr++;
            used[sd]++;
            const pwr = strengthOf(k);
            cost += pwr + (pwr > 0.99 ? 0.42 : 0);
            if (pwr > peak) peak = pwr;
          }
          for (let sd = 0; sd < 4; sd++) {
            if (sd !== leadD && used[sd] > 0 && used[sd] === length[sd]) clears++;
          }
          for (let k = 0; k < 54; k++) {
            if (usedKind[k] === 1 && own[k] === 2) split++;
          }

          const last = pos === 3;
          const cut = leadD !== 4 && tr === n;
          let protectedWin = last;
          if (us && !last) {
            const bestCards = beats ? cards : prevWinnerPlay!.cards;
            const b = doorOf(bestCards[0], level, trump);
            const bk0 = cardKind(bestCards[0]);
            const boss =
              n === 1
                ? cardPower[bk0] >= top[b]
                : n === 2 && bk0 === cardKind(bestCards[1]) && cardPower[bk0] >= topPair[b];
            protectedWin = boss && (b === 4 || voids[(seat + 1) % 4][leadD] === 0);
          }

          const stake = pot / 10;
          const gift = cards.reduce((s, c) => s + getCardPoints(c), 0) / 10;
          v = -cost * (1 + 0.36 * W[15]) - split * (1.5 + 0.65 * W[16]);
          v += clears * (0.65 + 0.55 * W[17]);
          if (leadD !== 4) v -= tr * (1.65 + 0.72 * W[18]);
          if (beats && !mate) {
            v += 2.5 + 0.95 * W[19] + stake * (1.25 + 0.53 * W[20]) + end * (1.7 + urgency);
            if (!last) v += peak * (0.8 + 0.8 * W[21]);
            if (cut && pot === 0) v -= 0.65;
            if (protectedWin) v += 0.8;
          } else if (beats && mate) {
            v -= last ? 1.5 : 0.3;
          }
          if (us) v += gift * (protectedWin ? 3.2 : 0.55 + 0.75 * W[22]);
          else v -= gift * (last || pos === 2 ? 3.2 : 1.25 + 0.7 * W[23]);

          if (us) {
            v +=
              gift *
              (W[44] * (last ? 1 : 0) +
                W[45] * (!last && mate ? 1 : 0) +
                W[46] * (!last && !mate ? 1 : 0) +
                W[47] * (!last && protectedWin ? 1 : 0));
          } else {
            v += gift * (W[48] * (pos === 1 ? 1 : 0) + W[49] * (pos === 2 ? 1 : 0));
          }
          if (beats) {
            v +=
              W[50] * (mate ? 1 : 0) +
              W[51] * (last ? 1 : 0) +
              W[52] * (cut ? 1 : 0) +
              W[53] * (leadD === 4 ? 1 : 0) +
              W[54] * (stake === 0 ? 1 : 0) +
              W[55] * end +
              W[56] * (pos === 1 && protectedWin ? 1 : 0) +
              W[57] * (pos === 2 && !protectedWin ? 1 : 0) * peak;
          }
          if (!last && voids[(seat + 1) % 4][leadD]) v += W[58] * gift;
          v += W[59] * end * tr + W[60] * end * split + W[61] * (attack ? 1 : -1) * tr;
        }

        scores.push({ move: m, score: v });
        if (v > bestScore) {
          bestScore = v;
          bestMove = m;
        }
      }

      scores.sort((a, b) => b.score - a.score);
      return {
        move: bestMove,
        score: bestScore,
        topCandidates: scores.slice(0, 4).map((x) => ({
          label: x.move.label,
          score: Number(x.score.toFixed(2)),
        })),
      };
    },
  };
}

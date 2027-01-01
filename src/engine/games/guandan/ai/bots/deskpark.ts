/**
 * Faithful zero-peeking TypeScript port of solitern/DeskPark Guandan AI (MIT).
 * Source: https://github.com/solitern/DeskPark (`packages/engine/src/games/guandan/bot.ts`)
 *
 * Uses greedy/structural hand planning (`evaluateGuandanHand` / min-plays decomposition),
 * 1-ply lookahead on remaining turns, bomb/wild preservation, partner yielding (including 接风),
 * and partner 1-card feeding.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank } from '../../../../core/types';
import type { GuandanState } from '../../types';
import { getGuandanRankStrength, isGuandanWildcard } from '../../rules';
import { evaluateGuandanHand, generateGuandanCombos } from '../../moves';
import { comboOf, findPassMove, getPublicCounts } from './common';

function estimateTurns(hand: readonly Card[], level: Rank): number {
  if (hand.length === 0) return 0;
  // Convert structural hand score back into approximate plays remaining (matches DeskPark's planHand.turns)
  // Fast greedy plays count capped cleanly
  let rest = hand.slice();
  let turns = 0;
  while (rest.length > 0 && turns < 28) {
    const combos = generateGuandanCombos(rest, level, null);
    if (combos.length === 0) return turns + rest.length;
    let best = combos[0];
    let bestScore = -Infinity;
    for (const c of combos) {
      if (c.cardCount === rest.length) return turns + 1;
      const wilds = c.cards.filter((x) => isGuandanWildcard(x, level)).length;
      const s = c.cardCount * 12 - (c.bombPower > 0 ? 18 : 0) - wilds * 8 - c.mainValue * 0.25;
      if (s > bestScore) {
        bestScore = s;
        best = c;
      }
    }
    const used = new Set(best.cards.map((c) => c.id));
    rest = rest.filter((c) => !used.has(c.id));
    turns++;
  }
  return turns;
}

function chooseDeskParkReturn(state: GuandanState, seat: number, legalMoves: GameMove[]): GameMove {
  const hand = state.hands[seat];
  const level = state.currentLevel;
  const counts = new Int8Array(17);
  for (const c of hand) counts[c.rank]++;
  return legalMoves
    .slice()
    .sort((a, b) => {
      const ca = a.cards![0];
      const cb = b.cards![0];
      const pa = counts[ca.rank] > 1 ? 1 : 0;
      const pb = counts[cb.rank] > 1 ? 1 : 0;
      if (pa !== pb) return pa - pb;
      return getGuandanRankStrength(ca.rank, level) - getGuandanRankStrength(cb.rank, level);
    })[0];
}

export function createDeskParkGuandanBot(): GameBot<GuandanState> {
  return {
    id: 'gd-deskpark',
    chooseMove(
      state: GuandanState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (state.phase === 'tribute') {
        if (state.tributeTasks[0]?.stage === 'return') {
          return { move: chooseDeskParkReturn(state, seat, legalMoves) };
        }
        return { move: legalMoves[0] };
      }

      const hand = state.hands[seat];
      const level = state.currentLevel;
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      const finish = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (finish) return { move: finish, score: 1000 };

      const counts = getPublicCounts(state);
      const partner = (seat + 2) % 4;
      const opps = [(seat + 1) % 4, (seat + 3) % 4].filter((s) => !state.finishOrder.includes(s));
      const minOpp = opps.length > 0 ? Math.min(...opps.map((s) => counts[s])) : 99;

      // LEAD
      if (state.tableCombo === null) {
        const normal = playMoves.filter((m) => (comboOf(m)?.bombPower ?? 0) === 0);
        const bombs = playMoves.filter((m) => (comboOf(m)?.bombPower ?? 0) > 0);

        if (normal.length === 0) return { move: bombs[0], score: 0 };

        // Partner has 1 card left and opponents > 1 -> feed smallest single
        const partnerCount = state.finishOrder.includes(partner) ? 99 : counts[partner];
        if (partnerCount === 1 && minOpp > 1) {
          const singles = normal
            .filter((m) => comboOf(m)?.type === 'single' && !isGuandanWildcard(m.cards![0], level))
            .sort((a, b) => comboOf(a)!.mainValue - comboOf(b)!.mainValue);
          if (singles.length > 0) return { move: singles[0], score: 20 };
        }

        // Only 2 turns left and holds a bomb -> lead bomb first
        const baseTurns = estimateTurns(hand, level);
        if (baseTurns <= 2 && bombs.length > 0) {
          const bombOut = bombs.find((m) => {
            const used = new Set((m.cards ?? []).map((c) => c.id));
            return estimateTurns(hand.filter((c) => !used.has(c.id)), level) <= 1;
          });
          if (bombOut) return { move: bombOut, score: 50 };
        }

        let pool = normal;
        if (minOpp === 1) {
          const multi = pool.filter((m) => comboOf(m)?.type !== 'single');
          if (multi.length > 0) pool = multi;
          else {
            const big = pool.slice().sort((a, b) => comboOf(b)!.mainValue - comboOf(a)!.mainValue);
            return { move: big[0], score: 0 };
          }
        } else if (minOpp === 2) {
          const nonPair = pool.filter((m) => comboOf(m)?.type !== 'pair');
          if (nonPair.length > 0) pool = nonPair;
        }

        const scored = pool.map((m) => {
          const c = comboOf(m)!;
          const used = new Set((m.cards ?? []).map((x) => x.id));
          const rest = hand.filter((x) => !used.has(x.id));
          const wilds = (m.cards ?? []).filter((x) => isGuandanWildcard(x, level)).length;
          // Combine remaining hand evaluation with DeskPark's lead preference
          const score =
            evaluateGuandanHand(rest, level) -
            c.mainValue * 1.1 +
            Math.min(c.cardCount, 6) * 0.8 -
            wilds * 7 +
            rng() * 0.1;
          return { m, score };
        });
        scored.sort((a, b) => b.score - a.score);
        return {
          move: scored[0].m,
          score: scored[0].score,
          topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.score })),
        };
      }

      // FOLLOW — never beat partner (allows 接风 when partner finishes!)
      if (passMove && state.tableComboSeat === partner) {
        return { move: passMove, score: 0 };
      }

      const base = estimateTurns(hand, level);
      const lastCount = counts[state.tableComboSeat!];
      const danger = Math.min(minOpp, lastCount);
      const threat = danger <= 2 ? 120 : danger <= 5 ? 20 : danger <= 9 ? 6 : 0;

      let bestMove: GameMove | null = null;
      let bestCost = base * 10 + threat;

      for (const m of playMoves) {
        const c = comboOf(m)!;
        const used = new Set((m.cards ?? []).map((x) => x.id));
        const rest = hand.filter((x) => !used.has(x.id));
        const wilds = (m.cards ?? []).filter((x) => isGuandanWildcard(x, level)).length;
        let cost = estimateTurns(rest, level) * 10 + wilds * 6;
        if (c.bombPower > 0) {
          const big = c.type === 'four_kings' || c.cardCount >= 6 || c.type === 'straight_flush';
          cost += threat >= 20 ? (big ? 8 : 3) : big ? 40 : 24;
        } else if (c.type === 'single' && c.mainValue >= 13) {
          cost += 4;
        }
        cost += c.mainValue * 0.15 + rng() * 0.1;
        if (cost < bestCost) {
          bestCost = cost;
          bestMove = m;
        }
      }

      return { move: bestMove ?? passMove ?? playMoves[0], score: -bestCost };
    },
  };
}

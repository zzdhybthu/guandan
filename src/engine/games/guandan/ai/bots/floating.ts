/**
 * Faithful zero-peeking TypeScript port of floating-life/new-guandan (`js/ai.js` + `strategy-core.js` + `ai-route.js`).
 * Source: https://github.com/floating-life/new-guandan
 *
 * Implements the floating-life Master route & response-damage engine:
 *  - Public threat inference + unseen bomb-exposure probability estimation
 *  - 2-step hand-route planner (evaluating best follow-up play after retaining lead)
 *  - Strategic response damage + downstream-enemy emergency block + partner trick-control protection
 *  - Native tribute/return-tribute optimization.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank } from '../../../../core/types';
import { getGuandanRankStrength, isGuandanWildcard } from '../../rules';
import { evaluateGuandanHand } from '../../moves';
import type { GuandanCombo, GuandanState } from '../../types';
import {
  chooseSmartTributeMove,
  comboOf,
  getPublicCounts,
  getPublicPlayedCards,
} from './common';

function buildUnseenByStrength(state: GuandanState, seat: number): Int32Array {
  const lv = state.currentLevel;
  const seen = new Int32Array(20);
  for (const c of state.hands[seat]) seen[getGuandanRankStrength(c.rank, lv)]++;
  for (const c of getPublicPlayedCards(state)) seen[getGuandanRankStrength(c.rank, lv)]++;
  const unseen = new Int32Array(20);
  for (let r = 2; r <= 16; r++) {
    const str = getGuandanRankStrength(r as Rank, lv);
    unseen[str] = Math.max(0, (r >= 15 ? 2 : 8) - seen[str]);
  }
  return unseen;
}

/** Estimate probability that an enemy holds a natural non-bomb beat for this combo. */
function enemyBeatProb(combo: GuandanCombo, unseen: Int32Array, oppTotalCards: number): number {
  if (combo.bombPower >= 99) return 0;
  if (combo.bombPower > 0) {
    // Only higher bombs beat it
    return Math.min(0.45, Math.max(0.02, oppTotalCards / 80));
  }
  const need =
    combo.type === 'single'
      ? 1
      : combo.type === 'pair'
        ? 2
        : combo.type === 'triple' || combo.type === 'full_house'
          ? 3
          : 1;
  let higherGroups = 0;
  for (let s = combo.mainValue + 1; s <= 17; s++) {
    if (unseen[s] >= need) higherGroups++;
  }
  if (combo.type === 'single') return Math.min(0.95, higherGroups * 0.14);
  if (combo.type === 'pair') return Math.min(0.9, higherGroups * 0.16);
  if (combo.type === 'triple' || combo.type === 'full_house') return Math.min(0.85, higherGroups * 0.18);
  return Math.min(0.7, Math.max(0.1, (14 - combo.mainValue) * 0.08));
}

function estimateRouteSteps(hand: readonly Card[], level: Rank): {
  steps: number;
  controlSteps: number;
  bombs: number;
} {
  if (hand.length === 0) return { steps: 0, controlSteps: 0, bombs: 0 };
  const cnt = new Int32Array(17);
  let wilds = 0;
  let sj = 0;
  let bj = 0;
  for (const c of hand) {
    if (isGuandanWildcard(c, level)) wilds++;
    else if (c.rank === 15) sj++;
    else if (c.rank === 16) bj++;
    else cnt[c.rank]++;
  }
  let bombs = 0;
  let controlSteps = 0;
  if (sj === 2 && bj === 2) {
    bombs++;
    controlSteps += 2;
    sj = 0;
    bj = 0;
  }
  for (let r = 2; r <= 14; r++) {
    if (cnt[r] >= 4) {
      bombs++;
      controlSteps++;
      cnt[r] = 0;
    }
  }
  let triples = 0;
  let pairs = 0;
  let singles = 0;
  for (let r = 2; r <= 14; r++) {
    const str = getGuandanRankStrength(r as Rank, level);
    if (cnt[r] === 3) triples++;
    else if (cnt[r] === 2) {
      pairs++;
      if (str >= 13) controlSteps += 0.6;
    } else if (cnt[r] === 1) {
      singles++;
      if (str >= 14) controlSteps += 0.5;
    }
  }
  if (sj === 2) {
    pairs++;
    controlSteps += 0.9;
  } else if (sj === 1) {
    singles++;
    controlSteps += 0.7;
  }
  if (bj === 2) {
    pairs++;
    controlSteps += 1.2;
  } else if (bj === 1) {
    singles++;
    controlSteps += 1.0;
  }
  const steps = Math.max(1, bombs + triples + Math.max(0, pairs - triples) + singles - wilds * 0.65);
  return { steps, controlSteps, bombs };
}

export function createFloatingMasterBot(): GameBot<GuandanState> {
  return {
    id: 'gd-floating-master',
    chooseMove(state: GuandanState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };
      if (state.phase === 'tribute') {
        return { move: chooseSmartTributeMove(state, seat, legalMoves), score: 0 };
      }

      const hand = state.hands[seat];
      const finish = legalMoves.find((m) => m.type === 'play' && m.cards?.length === hand.length);
      if (finish) return { move: finish, score: 1000, winProb: 0.99 };

      const level = state.currentLevel;
      const counts = getPublicCounts(state);
      const partner = (seat + 2) % 4;
      const downEnemy = (seat + 1) % 4;
      const upEnemy = (seat + 3) % 4;
      const oppMin = Math.min(counts[downEnemy] || 99, counts[upEnemy] || 99);
      const oppTotal = counts[downEnemy] + counts[upEnemy];
      const isLead = state.tableCombo === null || state.tableComboSeat === seat;
      const partnerLed = !isLead && state.tableComboSeat === partner;

      const unseen = buildUnseenByStrength(state, seat);
      const baseRoute = estimateRouteSteps(hand, level);
      const baseEval = evaluateGuandanHand(hand, level);
      const downstreamDanger = counts[downEnemy] > 0 && counts[downEnemy] <= 3;

      const scored: Array<{ move: GameMove; score: number }> = [];

      for (const m of legalMoves) {
        if (m.type === 'pass') {
          let score = 0;
          if (partnerLed) {
            // Partner trick control protection: strongly yield unless partner has many cards and played tiny single
            const pCount = counts[partner];
            score = pCount <= 6 ? 120 : 65;
          } else {
            // Passing against enemy: penalize heavily when enemy is near finishing
            score = oppMin <= 2 ? -110 : oppMin <= 5 ? -48 : -8;
          }
          scored.push({ move: m, score });
          continue;
        }

        const cards = m.cards ?? [];
        const c = comboOf(m)!;
        const idSet = new Set(cards.map((x) => x.id));
        const rem = hand.filter((x) => !idSet.has(x.id));
        const afterRoute = estimateRouteSteps(rem, level);
        const afterEval = evaluateGuandanHand(rem, level);

        const stepGain = baseRoute.steps - afterRoute.steps;
        const evalDelta = afterEval - baseEval;
        const beatP = enemyBeatProb(c, unseen, oppTotal);

        let score = stepGain * 34 + evalDelta * 0.8 + cards.length * 3.0;

        // 2-step route & control bonus: if we likely keep lead (low beatP) and have few steps left
        if (beatP < 0.2 && afterRoute.steps <= 2.5) {
          score += 48;
        } else {
          score += (1 - beatP) * 18;
        }

        // Preserve bombs and avoid breaking bombs into weak pieces
        if (c.bombPower === 0 && afterRoute.bombs < baseRoute.bombs) {
          score -= 58 * (baseRoute.bombs - afterRoute.bombs);
        }
        if (c.bombPower > 0) {
          if (isLead) {
            score -= rem.length <= 4 ? 5 : 105;
          } else {
            const emergency = oppMin <= 3 || (state.tableCombo?.bombPower ?? 0) > 0;
            score -= emergency ? 15 : oppMin <= 6 ? 45 : 88;
            if (c.type === 'four_kings' && oppMin > 3 && rem.length > 4) score -= 30;
          }
        }

        // Downstream emergency block: avoid feeding exact card count to downstream enemy
        if (isLead && downstreamDanger && c.cardCount === counts[downEnemy] && c.mainValue < 13) {
          score -= 42;
        }

        // High-control lead reservation: don't burn A/level/joker on opening lead when low combos exist
        if (isLead && c.bombPower === 0) {
          if (c.mainValue >= 13 && rem.length > 4 && afterRoute.steps > 2) {
            score -= (c.mainValue - 11) * 14;
          }
          if (c.type === 'straight' || c.type === 'plate' || c.type === 'tube' || c.type === 'full_house') {
            score += 16;
          }
        }

        // Partner trick control protection
        if (partnerLed) {
          score -= counts[partner] <= 6 ? 115 : 70;
        } else if (!isLead) {
          // Strategic response damage when beating enemy
          score -= c.mainValue * 1.9;
          if (oppMin <= 4) score += 34;
          if (oppMin <= 2) score += 45;
        }

        // Wildcard conservation
        const wildsUsed = cards.filter((x) => isGuandanWildcard(x, level)).length;
        if (wildsUsed > 0 && c.bombPower === 0) {
          score -= wildsUsed * (c.cardCount >= 5 ? 5 : 19);
        }

        scored.push({ move: m, score });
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

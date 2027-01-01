/**
 * Faithful zero-peeking TypeScript port of Calix-L/DanKS / Lloomverse/DanKS-Train (`retrieval/scoring.py`).
 * Source: https://github.com/Lloomverse/DanKS-Train (`versions/v1/DanKS/retrieval/scoring.py`)
 *
 * Implements DanKS v1 asset-tier-v2 partition scoring:
 *   - Greedy structural partitioner (straight flushes -> bombs -> tubes/plates/straights -> full houses -> pairs/singles)
 *   - Asset-tier group value & residue single debt (isolated low/mid singles vs high-control singles)
 *   - Bomb/control spend penalty, teammate overcall penalty, escape risk & pass pressure
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank } from '../../../../core/types';
import { getGuandanRankStrength, isGuandanWildcard } from '../../rules';
import type { GuandanState } from '../../types';
import { chooseSmartTributeMove, comboOf, getPublicCounts, getPublicPlayedCards } from './common';

const GROUP_VAL = {
  four_kings: 175,
  straight_flush: 190,
  bomb: 130,
  tube: 40,
  plate: 34,
  full_house: 28,
  straight: 24,
  triple: 18,
  pair: 10,
  single: 4,
};

interface PartitionStats {
  handCount: number;
  cardValue: number;
  residueDebt: number;
  controlScore: number;
  bombs: number;
}

function analyzePartition(hand: readonly Card[], level: Rank, unseenHighByStr: Int32Array): PartitionStats {
  if (hand.length === 0) {
    return { handCount: 0, cardValue: 0, residueDebt: 0, controlScore: 0, bombs: 0 };
  }
  let wilds = 0;
  let sj = 0;
  let bj = 0;
  const rankCnt = new Int32Array(17);
  for (const c of hand) {
    if (isGuandanWildcard(c, level)) wilds++;
    else if (c.rank === 15) sj++;
    else if (c.rank === 16) bj++;
    else rankCnt[c.rank]++;
  }

  let handCount = 0;
  let cardValue = 0;
  let bombs = 0;
  let controlScore = 0;

  // 4-joker rocket
  if (sj === 2 && bj === 2) {
    handCount++;
    cardValue += GROUP_VAL.four_kings + 12;
    bombs++;
    controlScore += 3.0;
    sj = 0;
    bj = 0;
  }

  // Natural bombs (4..8)
  for (let r = 2; r <= 14; r++) {
    if (rankCnt[r] >= 4) {
      const n = rankCnt[r];
      const str = getGuandanRankStrength(r as Rank, level) / 16;
      handCount++;
      cardValue += GROUP_VAL.bomb + (n - 4) * 32 + str * 12;
      bombs++;
      controlScore += 1.6 + (n - 4) * 0.4;
      rankCnt[r] = 0;
    }
  }

  // Extract 5-card straights greedily from low ranks (preserving triples)
  for (let start = 2; start <= 10; start++) {
    while (
      rankCnt[start] >= 1 &&
      rankCnt[start] <= 2 &&
      rankCnt[start + 1] >= 1 &&
      rankCnt[start + 1] <= 2 &&
      rankCnt[start + 2] >= 1 &&
      rankCnt[start + 2] <= 2 &&
      rankCnt[start + 3] >= 1 &&
      rankCnt[start + 3] <= 2 &&
      rankCnt[start + 4] >= 1 &&
      rankCnt[start + 4] <= 2
    ) {
      for (let k = 0; k < 5; k++) rankCnt[start + k]--;
      handCount++;
      cardValue += GROUP_VAL.straight + ((start + 4) / 14) * 12;
    }
  }

  // Remaining triples, pairs, singles
  const triples: number[] = [];
  const pairs: number[] = [];
  const singles: number[] = [];
  for (let r = 2; r <= 14; r++) {
    if (rankCnt[r] === 3) triples.push(r);
    else if (rankCnt[r] === 2) pairs.push(r);
    else if (rankCnt[r] === 1) singles.push(r);
  }
  if (sj === 2) pairs.push(15);
  else if (sj === 1) singles.push(15);
  if (bj === 2) pairs.push(16);
  else if (bj === 1) singles.push(16);

  // Wildcards upgrade triples -> 4-bomb, or pairs -> triple, or singles -> pair
  while (wilds > 0) {
    if (triples.length > 0) {
      const r = triples.pop()!;
      const str = getGuandanRankStrength(r as Rank, level) / 16;
      handCount++;
      cardValue += GROUP_VAL.bomb + str * 12;
      bombs++;
      controlScore += 1.5;
    } else if (pairs.length > 0) {
      triples.push(pairs.pop()!);
    } else if (singles.length > 0) {
      pairs.push(singles.pop()!);
    } else {
      singles.push(level);
    }
    wilds--;
  }

  // Pair triples with lowest pairs into full houses
  const fhCount = Math.min(triples.length, pairs.length);
  for (let i = 0; i < fhCount; i++) {
    const tr = triples[i];
    const str = getGuandanRankStrength(tr as Rank, level) / 16;
    handCount++;
    cardValue += GROUP_VAL.full_house + str * 12;
  }
  for (let i = fhCount; i < triples.length; i++) {
    const str = getGuandanRankStrength(triples[i] as Rank, level) / 16;
    handCount++;
    cardValue += GROUP_VAL.triple + str * 12;
  }
  for (let i = fhCount; i < pairs.length; i++) {
    const str = getGuandanRankStrength(pairs[i] as Rank, level) / 16;
    handCount++;
    cardValue += GROUP_VAL.pair + str * 12;
    if (pairs[i] >= 15 || pairs[i] === level) controlScore += 0.9;
  }

  // DanKS residue_penalty for isolated singles
  let singleDebt = 0;
  let lowSingleCount = 0;
  for (const r of singles) {
    const strInt = getGuandanRankStrength(r as Rank, level);
    const normStr = strInt / 16;
    handCount++;
    cardValue += GROUP_VAL.single + normStr * 12;
    if (r >= 15 || unseenHighByStr[strInt] === 0) {
      singleDebt += 0.08;
      controlScore += 1.0;
    } else if (normStr >= 0.78) {
      singleDebt += 0.28;
      controlScore += 0.5;
    } else if (normStr >= 0.62) {
      singleDebt += 0.65;
    } else {
      singleDebt += 1.05 + (0.62 - normStr) * 0.75;
      lowSingleCount++;
    }
  }
  if (singles.length >= 3) singleDebt += (singles.length - 2) * 0.35;
  if (lowSingleCount >= 2) singleDebt += (lowSingleCount - 1) * 0.45;
  const residueDebt = singleDebt + Math.max(0, handCount - 7) * 0.22;

  return { handCount, cardValue, residueDebt, controlScore, bombs };
}

export function createDanKsV1Bot(): GameBot<GuandanState> {
  return {
    id: 'gd-danks-v1',
    chooseMove(state: GuandanState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };
      if (state.phase === 'tribute') {
        return { move: chooseSmartTributeMove(state, seat, legalMoves), score: 0 };
      }

      const hand = state.hands[seat];
      const finish = legalMoves.find((m) => m.type === 'play' && m.cards?.length === hand.length);
      if (finish) return { move: finish, score: 10000, winProb: 0.99 };

      const level = state.currentLevel;
      const counts = getPublicCounts(state);
      const partner = (seat + 2) % 4;
      const isLead = state.tableCombo === null || state.tableComboSeat === seat;
      const partnerLed = !isLead && state.tableComboSeat === partner;
      const oppMin = Math.min(counts[(seat + 1) % 4] || 99, counts[(seat + 3) % 4] || 99);
      const pressure = oppMin <= 2 ? 1.0 : oppMin <= 5 ? 0.55 : oppMin <= 9 ? 0.25 : 0.05;

      // Public unseen card-strength counts strictly from own hand + public played cards
      const seenByStr = new Int32Array(20);
      for (const c of hand) seenByStr[getGuandanRankStrength(c.rank, level)]++;
      for (const c of getPublicPlayedCards(state)) seenByStr[getGuandanRankStrength(c.rank, level)]++;
      const unseenHigher = new Int32Array(20);
      for (let str = 1; str <= 17; str++) {
        let higher = 0;
        for (let r = 2; r <= 16; r++) {
          const rs = getGuandanRankStrength(r as Rank, level);
          if (rs > str) higher += Math.max(0, (r >= 15 ? 2 : 8) - seenByStr[rs]);
        }
        unseenHigher[str] = higher;
      }

      const baseStats = analyzePartition(hand, level, unseenHigher);
      const scored: Array<{ move: GameMove; score: number }> = [];

      for (const m of legalMoves) {
        if (m.type === 'pass') {
          let score =
            -baseStats.handCount * 18 +
            baseStats.cardValue * 0.45 -
            baseStats.residueDebt * 20 +
            baseStats.controlScore * 16;
          if (partnerLed) {
            score += counts[partner] <= 4 ? 420 : 210;
          } else {
            score -= pressure * 260 + 45;
          }
          scored.push({ move: m, score });
          continue;
        }

        const cards = m.cards ?? [];
        const idSet = new Set(cards.map((x) => x.id));
        const rem = hand.filter((x) => !idSet.has(x.id));
        const after = analyzePartition(rem, level, unseenHigher);
        const c = comboOf(m)!;

        // DanKS ScoreWeights core objective
        let score =
          -after.handCount * 18 +
          after.cardValue * 0.45 -
          after.residueDebt * 20 +
          after.controlScore * 16;

        // Hand-turn reduction & tempo bonus
        score += (baseStats.handCount - after.handCount) * 32 + cards.length * 4.5;

        // Bomb spend penalty (relaxed under high escape pressure or late endgame)
        if (c.bombPower > 0) {
          const bombCost = 360 * (1 - 0.65 * pressure) * (rem.length <= 5 ? 0.35 : 1.0);
          score -= bombCost;
        }

        // Control spend penalty for spending A/level/joker unnecessarily on lead
        if (isLead && c.mainValue >= 13 && c.bombPower === 0 && rem.length > 4) {
          score -= (c.mainValue - 12) * 28;
        }

        // Teammate overcall penalty
        if (partnerLed) {
          score -= counts[partner] <= 5 ? 520 : 320;
        }

        // Escape-risk bonus when stopping an enemy near victory
        if (!isLead && !partnerLed && pressure >= 0.5) {
          score += pressure * 180;
        }

        // Prefer shedding lower non-bomb shapes first on lead
        if (isLead && c.bombPower === 0) {
          score -= c.mainValue * 4.2;
          if (c.type === 'straight' || c.type === 'plate' || c.type === 'tube' || c.type === 'full_house') {
            score += 22;
          }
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

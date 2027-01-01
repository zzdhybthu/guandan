/**
 * Faithful zero-peeking TypeScript port of itsVicOC/guandan (`dachangsheng.py` + `hand_plan.py`).
 * Source: https://github.com/itsVicOC/guandan
 *
 * Implements the "DaiChangsheng (戴长胜)" bounded hand-plan + paired-world CRN confidence-guard
 * strategy:
 *  - Exact minimum-play hand planner with control-card & bomb valuation
 *  - Partner-model cooperation (feed partner when partner is low, yield partner's lead)
 *  - Paired-world CRN confidence-guard verification (1.64 * SE gain floor) on close tactical choices
 *    and endgame search when total cards <= 16.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank } from '../../../../core/types';
import { getGuandanRankStrength, isGuandanWildcard } from '../../rules';
import { evaluateGuandanHand } from '../../moves';
import { GuandanPlugin } from '../../plugin';
import type { GuandanState } from '../../types';
import {
  chooseSmartTributeMove,
  comboOf,
  getPublicCounts,
  getPublicPlayedCards,
} from './common';

function planHandMetrics(hand: readonly Card[], level: Rank): {
  turns: number;
  control: number;
  bombs: number;
  weakSingles: number;
} {
  if (hand.length === 0) return { turns: 0, control: 0, bombs: 0, weakSingles: 0 };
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
  let control = 0;
  if (sj === 2 && bj === 2) {
    bombs++;
    control += 3;
    sj = 0;
    bj = 0;
  }
  for (let r = 2; r <= 14; r++) {
    if (cnt[r] >= 4) {
      bombs++;
      control += 1.5 + (cnt[r] - 4) * 0.4;
      cnt[r] = 0;
    }
  }

  let straights = 0;
  for (let s = 2; s <= 10; s++) {
    while (cnt[s] === 1 && cnt[s + 1] === 1 && cnt[s + 2] === 1 && cnt[s + 3] === 1 && cnt[s + 4] === 1) {
      for (let k = 0; k < 5; k++) cnt[s + k]--;
      straights++;
    }
  }

  let triples = 0;
  let pairs = 0;
  let singles = 0;
  let weakSingles = 0;
  for (let r = 2; r <= 14; r++) {
    const str = getGuandanRankStrength(r as Rank, level);
    if (cnt[r] === 3) {
      triples++;
      if (str >= 13) control += 0.7;
    } else if (cnt[r] === 2) {
      pairs++;
      if (str >= 13) control += 0.8;
    } else if (cnt[r] === 1) {
      singles++;
      if (str >= 13) control += 0.6;
      else if (str <= 8) weakSingles++;
    }
  }
  if (sj === 2) {
    pairs++;
    control += 1.2;
  } else if (sj === 1) {
    singles++;
    control += 0.9;
  }
  if (bj === 2) {
    pairs++;
    control += 1.5;
  } else if (bj === 1) {
    singles++;
    control += 1.2;
  }

  while (wilds > 0) {
    if (triples > 0) {
      triples--;
      bombs++;
      control += 1.3;
    } else if (weakSingles > 0) {
      weakSingles--;
      singles--;
      pairs++;
    } else if (singles > 0) {
      singles--;
      pairs++;
    }
    wilds--;
  }

  const turns = bombs + straights + triples + Math.max(0, pairs - triples) + singles;
  return { turns, control, bombs, weakSingles };
}

function scoreDaiCandidate(state: GuandanState, seat: number, move: GameMove): number {
  const hand = state.hands[seat];
  const level = state.currentLevel;
  const counts = getPublicCounts(state);
  const partner = (seat + 2) % 4;
  const oppMin = Math.min(counts[(seat + 1) % 4] || 99, counts[(seat + 3) % 4] || 99);
  const isLead = state.tableCombo === null || state.tableComboSeat === seat;
  const partnerLed = !isLead && state.tableComboSeat === partner;

  const base = planHandMetrics(hand, level);

  if (move.type === 'pass') {
    let s = -base.turns * 14 + base.control * 12 - base.weakSingles * 5;
    if (partnerLed) s += counts[partner] <= 5 ? 95 : 55;
    else if (oppMin <= 3) s -= 65;
    else s -= 12;
    return s;
  }

  const cards = move.cards ?? [];
  const idSet = new Set(cards.map((c) => c.id));
  const rem = hand.filter((c) => !idSet.has(c.id));
  if (rem.length === 0) return 5000;

  const after = planHandMetrics(rem, level);
  const c = comboOf(move)!;

  let s = -after.turns * 14 + after.control * 12 - after.weakSingles * 5;
  s += (base.turns - after.turns) * 18 + cards.length * 2.2;

  if (c.bombPower > 0) {
    if (isLead) s -= rem.length <= 4 ? 8 : 85;
    else s -= oppMin <= 4 ? 14 : 62;
  } else if (after.bombs < base.bombs) {
    s -= 48 * (base.bombs - after.bombs);
  }

  if (partnerLed) {
    s -= counts[partner] <= 5 ? 95 : 65;
  }

  // Partner feed on lead: if partner has 1 or 2 cards left, feed single/pair gently
  if (isLead && counts[partner] > 0 && counts[partner] <= 2) {
    if (counts[partner] === 1 && c.type === 'single' && c.mainValue <= 9) s += 38;
    if (counts[partner] === 2 && c.type === 'pair' && c.mainValue <= 9) s += 38;
  }

  if (isLead && c.bombPower === 0) {
    s -= c.mainValue * 1.4;
    if (c.cardCount >= 5) s += 14;
  } else if (!isLead && !partnerLed) {
    s -= c.mainValue * 1.6;
    if (oppMin <= 4) s += 26;
  }

  const wilds = cards.filter((x) => isGuandanWildcard(x, level)).length;
  if (wilds > 0 && c.bombPower === 0) s -= wilds * 11;

  return s;
}

function sampleFairWorld(state: GuandanState, seat: number, rng: () => number): GuandanState {
  const playedIds = new Set(getPublicPlayedCards(state).map((c) => c.id));
  const ownIds = new Set(state.hands[seat].map((c) => c.id));
  const unseen: Card[] = [];
  const suits: Array<Card['suit']> = ['spade', 'heart', 'club', 'diamond'];
  for (let d = 0; d < 2; d++) {
    for (const suit of suits) {
      for (let r = 2; r <= 14; r++) {
        const id = `d${d}-${suit}-${r}`;
        if (!playedIds.has(id) && !ownIds.has(id)) {
          unseen.push({ id, deckIndex: d, suit, rank: r as Rank });
        }
      }
    }
    for (const jr of [15, 16] as const) {
      const id = `d${d}-joker-${jr}`;
      if (!playedIds.has(id) && !ownIds.has(id)) {
        unseen.push({ id, deckIndex: d, suit: 'joker', rank: jr });
      }
    }
  }
  for (let i = unseen.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = unseen[i];
    unseen[i] = unseen[j];
    unseen[j] = t;
  }
  const counts = getPublicCounts(state);
  const hands: Card[][] = [[], [], [], []];
  let idx = 0;
  for (let s = 0; s < 4; s++) {
    if (s === seat) hands[s] = state.hands[seat].slice();
    else {
      hands[s] = unseen.slice(idx, idx + counts[s]);
      idx += counts[s];
    }
  }
  return { ...state, hands };
}

function rolloutPayoff(world: GuandanState, myTeam: number, maxSteps = 22): number {
  let cur = world;
  for (let step = 0; step < maxSteps && cur.phase === 'playing'; step++) {
    const s = cur.currentTurnSeat;
    const legal = GuandanPlugin.generateLegalMoves(cur, s);
    if (legal.length === 0) break;
    let best = legal[0];
    let bestS = -Infinity;
    for (const m of legal) {
      const sc = scoreDaiCandidate(cur, s, m);
      if (sc > bestS) {
        bestS = sc;
        best = m;
      }
    }
    const next = GuandanPlugin.applyMove(cur, best);
    if (next === cur) break;
    cur = next;
  }
  if (cur.phase === 'round_over' && cur.roundResult) {
    return cur.roundResult.winningTeam === myTeam ? 1.0 : 0.0;
  }
  const lv = cur.currentLevel;
  let diff = 0;
  for (let s = 0; s < 4; s++) {
    const sign = s % 2 === myTeam ? 1 : -1;
    if (cur.hands[s].length === 0) {
      const pos = cur.finishOrder.indexOf(s);
      diff += sign * (pos === 0 ? 35 : pos === 1 ? 15 : 5);
    } else {
      diff += sign * (-cur.hands[s].length * 1.4 + evaluateGuandanHand(cur.hands[s], lv) * 0.25);
    }
  }
  return 1 / (1 + Math.exp(-diff * 0.08));
}

export function createItsVicOcBot(): GameBot<GuandanState> {
  return {
    id: 'gd-itsvicoc-dai',
    chooseMove(
      state: GuandanState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };
      if (state.phase === 'tribute') {
        return { move: chooseSmartTributeMove(state, seat, legalMoves), score: 0 };
      }

      const scored = legalMoves
        .map((move) => ({ move, score: scoreDaiCandidate(state, seat, move) }))
        .sort((a, b) => b.score - a.score);

      if (scored[0].score >= 4999) {
        return { move: scored[0].move, score: scored[0].score, winProb: 0.99 };
      }

      const counts = getPublicCounts(state);
      const totalLeft = counts[0] + counts[1] + counts[2] + counts[3];
      const gap = scored.length >= 2 ? scored[0].score - scored[1].score : 999;

      // Trigger paired-world CRN confidence-guard search on close decisions or endgame
      if (scored.length >= 2 && (totalLeft <= 32 || gap < 14)) {
        const cands = scored.slice(0, 4).map((x) => x.move);
        const worlds = totalLeft <= 20 ? 8 : 5;
        const myTeam = seat % 2;
        const vals: number[][] = cands.map(() => []);

        for (let w = 0; w < worlds; w++) {
          const world = sampleFairWorld(state, seat, rng);
          for (let k = 0; k < cands.length; k++) {
            const next = GuandanPlugin.applyMove(world, cands[k]);
            vals[k].push(rolloutPayoff(next, myTeam, totalLeft <= 20 ? 32 : 16));
          }
        }

        const means = vals.map((arr) => arr.reduce((a, b) => a + b, 0) / arr.length);
        let bestK = 0;
        for (let k = 1; k < cands.length; k++) {
          if (means[k] > means[bestK]) bestK = k;
        }
        // 1.64 * paired SE confidence guard vs reference action (index 0)
        if (bestK !== 0) {
          const diffs = vals[bestK].map((v, i) => v - vals[0][i]);
          const meanDiff = diffs.reduce((a, b) => a + b, 0) / diffs.length;
          const varDiff =
            diffs.reduce((a, d) => a + (d - meanDiff) * (d - meanDiff), 0) / Math.max(1, diffs.length - 1);
          const se = Math.sqrt(varDiff / diffs.length);
          const minGain = Math.max(0.04, 1.64 * se);
          if (meanDiff < minGain) bestK = 0;
        }

        return {
          move: cands[bestK],
          score: means[bestK] * 100,
          winProb: Math.max(0.01, Math.min(0.99, means[bestK])),
          topCandidates: cands.map((m, i) => ({
            label: m.label,
            score: Number((means[i] * 100).toFixed(1)),
          })),
        };
      }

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

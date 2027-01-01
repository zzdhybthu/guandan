/**
 * Faithful zero-peeking TypeScript port of TianyiQ/Doudizhu-MCTS ("组合爆炸", Botzone #1 non-RL),
 * adapted to 4-player 2-deck Dou Dizhu (108 cards, 1v3, 4..8 bombs, 4-joker rocket).
 * Source: https://github.com/TianyiQ/Doudizhu-MCTS (`source/main.cpp`)
 *
 * Implements:
 *  - Rectangular prefix-sum hand structure evaluator (`rectScoresPresum`) + exponential rank power
 *    (`levelWeight_E = 1.145248`) + control/tempo bonus (`playedScore`, `myStt_D`, `myCrd_D`)
 *  - Heuristic-prior Determinized UCT-MCTS (`DetMCTS`) with pseudo-count initialization
 *    (`iniWeight = iniWeight_B * sVal * iniWeight_E^progress`) and adaptive simulations-per-world
 *    (`SoverD = SoverD_B * SoverD_E^progress`).
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import type { GameMove } from '../../../../core/registry';
import type { DdzCombo, DouDizhuState } from '../../types';
import { getDdzStrength } from '../../rules';
import { DouDizhuPlugin } from '../../plugin';
import {
  chooseStandardDdzBid,
  comboOf,
  findPassMove,
  getPublicCounts,
  sampleFairDdzWorld,
  strengthCounts,
} from './common';

// Evolutionary-tuned constants from TianyiQ/Doudizhu-MCTS `namespace PARA` (TiroR28)
const C_UCT = 13.274828;
const INI_WEIGHT_B = 0.015963;
const INI_WEIGHT_E = 0.404209;
const STRUCT_WEIGHT = 8.933963;
const PLAYED_WEIGHT = 0.421146;
const MY_CRD_D = 16.047952;
const MY_STT_D = 8.880167;
const LEVEL_WEIGHT_E = 1.145248;

const MAX_RECT_WIDTH = 6;
const RECT_SCORES_PRESUM: readonly (readonly number[])[] = [
  [0, 1, 3, 8],
  [0, 0, 2, 2],
  [0, 2, 5, 5],
  [0, 0, 0, 0],
  [3, 3, 3, 3],
  [-1, -1, -1, -1],
];

const PLAYED_SCORE_B: readonly (readonly number[])[] = [
  [0.9, 1.5, 6, 12],
  [0, 0, 12, 12],
  [0, 10, 12, 12],
  [0, 12, 12, 12],
  [10, 12, 12, 12],
];

const PLAYED_SCORE_IE: readonly (readonly number[])[] = [
  [1, 1, 2, 4],
  [0, 0, 6, 8],
  [0, 4, 9, 12],
  [0, 7, 12, 16],
  [3, 9, 15, 20],
];

function comboPlayedScore(combo: DdzCombo): number {
  if (combo.type === 'rocket') return 16;
  if (combo.type === 'bomb') {
    const lev = combo.mainValue - 3;
    const extra = Math.max(0, combo.cardCount - 4);
    return (12 + extra * 5) * Math.pow(LEVEL_WEIGHT_E, lev / 4);
  }
  const w = Math.max(1, combo.chainLength || 1);
  const h =
    combo.type === 'single' || combo.type === 'straight'
      ? 1
      : combo.type === 'pair' || combo.type === 'double_straight'
        ? 2
        : combo.type === 'four_two_singles' || combo.type === 'four_two_pairs'
          ? 4
          : 3;
  const lev = Math.max(0, combo.mainValue - 3 - w + 1);
  const hh = Math.min(4, h) - 1;
  if (w > 5) {
    const denom = PLAYED_SCORE_IE[4][hh] + h * (w - 5);
    return 8 * Math.pow(LEVEL_WEIGHT_E, denom > 0 ? lev / denom : 0);
  }
  const denom = PLAYED_SCORE_IE[w - 1][hh];
  const base = PLAYED_SCORE_B[w - 1][hh];
  return base * Math.pow(LEVEL_WEIGHT_E, denom > 0 ? lev / denom : 0);
}

/**
 * Exact 4-player 2-deck adaptation of TianyiQ `State::estimate()`.
 * Returns landlord win probability in [0, 1] and normalized value in [-2, +2] for landlord.
 */
export function estimateTianyiQState(state: DouDizhuState): {
  landlordWinProb: number;
  landlordScore: number;
} {
  const ll = state.landlordSeat ?? 0;
  if (state.phase === 'round_over' && state.roundResult) {
    return state.roundResult.landlordWon
      ? { landlordWinProb: 1, landlordScore: 2 }
      : { landlordWinProb: 0, landlordScore: -2 };
  }

  const competency = [0, 0, 0, 0];
  for (let seat = 0; seat < 4; seat++) {
    const hand = state.hands[seat];
    if (hand.length === 0) {
      return seat === ll
        ? { landlordWinProb: 1, landlordScore: 2 }
        : { landlordWinProb: 0, landlordScore: -2 };
    }
    const cnt = strengthCounts(hand); // indices 3..17 -> levels 0..14

    // First isolated single (level 0..14)
    let first = 15;
    for (let lv = 0; lv <= 14; lv++) {
      if (cnt[lv + 3] === 1) {
        first = lv;
        break;
      }
    }

    // Rectangular prefix-sum structure score (handles 2-deck heights 1..8 cleanly)
    let structScore = 0;
    for (let mxLev = 12; mxLev >= 0; mxLev--) {
      const lowerBnd = mxLev > 11 ? mxLev : Math.max(0, mxLev - MAX_RECT_WIDTH + 1);
      let height = cnt[mxLev + 3];
      for (let mnLev = mxLev; height > 0 && mnLev >= lowerBnd; mnLev--) {
        if (mnLev < mxLev) height = Math.min(height, cnt[mnLev + 3]);
        if (height <= 0) break;
        const w = mxLev - mnLev;
        const hCap = Math.min(4, height);
        structScore += RECT_SCORES_PRESUM[w][hCap - 1];
        if (w === 0 && height > 4) {
          // 5..8-card bomb bonus in 2-deck Dou Dizhu
          structScore += (height - 4) * 5;
        }
      }
    }
    // 4-joker rocket (or partial big joker pair bonus in 2 decks)
    if (cnt[16] >= 2 && cnt[17] >= 2) {
      structScore += 14;
    } else if (cnt[16] >= 1 && cnt[17] >= 1) {
      structScore += 3;
    }

    // Exponential rank value score
    let levelScore = 0;
    for (let lv = 14; lv >= 0; lv--) {
      levelScore *= LEVEL_WEIGHT_E;
      levelScore += cnt[lv + 3] / (lv === first ? 2.0 : 1.0);
    }

    // Tempo / control score
    let playedScore = 0;
    if (seat === state.currentTurnSeat && state.tableCombo === null) {
      playedScore = MY_STT_D;
    } else if (state.tableCombo !== null && state.tableComboSeat === seat) {
      playedScore = comboPlayedScore(state.tableCombo) + MY_CRD_D;
    }

    const raw = levelScore + STRUCT_WEIGHT * structScore + PLAYED_WEIGHT * playedScore;
    const firstCnt = first <= 14 ? cnt[first + 3] : 0;
    const effCards = Math.max(1, hand.length - firstCnt * 0.5);
    competency[seat] = Math.max(0.001, raw / (effCards * effCards));
  }

  // In 1v3, peasants win if ANY peasant finishes first -> weight both max peasant & total peasant pressure
  let sumPeasant = 0;
  let maxPeasant = 0;
  for (let s = 0; s < 4; s++) {
    if (s === ll) continue;
    sumPeasant += competency[s];
    if (competency[s] > maxPeasant) maxPeasant = competency[s];
  }
  const peasantEff = 0.65 * sumPeasant + 0.35 * maxPeasant * 2.2;
  const llProb = competency[ll] / (competency[ll] + peasantEff);
  return { landlordWinProb: llProb, landlordScore: (2 * llProb - 1) * 2 };
}

function fastPruneMoves(state: DouDizhuState, seat: number, legal: GameMove[], cap: number): GameMove[] {
  if (legal.length <= cap) return legal;
  const hand = state.hands[seat];
  const finish = legal.find((m) => m.type === 'play' && (m.cards?.length ?? 0) === hand.length);
  if (finish) return [finish];

  const pass = findPassMove(legal);
  const landlord = state.landlordSeat ?? 0;
  const isLandlord = seat === landlord;
  const teammateLed = !isLandlord && state.tableCombo !== null && state.tableComboSeat !== landlord;
  if (teammateLed && pass) return [pass];

  const handCnt = strengthCounts(hand);
  const scored: Array<{ m: GameMove; s: number }> = [];
  for (const m of legal) {
    if (m.type !== 'play') continue;
    const c = comboOf(m)!;
    let s = c.cardCount * 3.1 - (c.mainValue - 3) * 0.85;
    if (c.bombPower > 0) s -= 6;
    // Penalize splitting intact pairs/triples/bombs
    const used = strengthCounts(m.cards ?? []);
    for (let r = 3; r <= 17; r++) {
      if (used[r] > 0 && used[r] < handCnt[r]) s -= (handCnt[r] - used[r]) * 2.2;
    }
    scored.push({ m, s });
  }
  scored.sort((a, b) => b.s - a.s);
  const out = scored.slice(0, pass ? cap - 1 : cap).map((x) => x.m);
  if (pass) out.push(pass);
  return out;
}

interface MctNode {
  curPlayer: number;
  nEval: number;
  iniWeight: number;
  iniValLL: number; // landlord-perspective heuristic prior in [-2, +2]
  evalSumLL: number;
  moves: GameMove[];
  children: Array<MctNode | null>;
  expanded: boolean;
}

function makeNode(curPlayer: number, iniWeight: number, iniValLL: number): MctNode {
  return {
    curPlayer,
    nEval: 0,
    iniWeight,
    iniValLL,
    evalSumLL: 0,
    moves: [],
    children: [],
    expanded: false,
  };
}

function nodeExScore(node: MctNode, forLandlord: boolean): number {
  const denom = node.iniWeight + node.nEval;
  if (denom <= 0) return 0;
  const llVal = (node.iniValLL * node.iniWeight + node.evalSumLL) / denom;
  return forLandlord ? llVal : -llVal;
}

function expandNode(
  node: MctNode,
  state: DouDizhuState,
  sVal: number,
  progress: number,
  branchCap: number,
): void {
  if (node.expanded) return;
  node.expanded = true;
  node.curPlayer = state.currentTurnSeat;
  const legal = DouDizhuPlugin.generateLegalMoves(state, state.currentTurnSeat);
  node.moves = fastPruneMoves(state, state.currentTurnSeat, legal, branchCap);
  const childIniW = INI_WEIGHT_B * sVal * Math.pow(INI_WEIGHT_E, progress);
  node.children = new Array(node.moves.length);
  for (let i = 0; i < node.moves.length; i++) {
    const next = DouDizhuPlugin.applyMove(state, node.moves[i]);
    const est = estimateTianyiQState(next);
    node.children[i] = makeNode(next.currentTurnSeat, childIniW, est.landlordScore);
  }
}

function rolloutToEval(state: DouDizhuState, maxPlies: number): number {
  let cur = state;
  for (let ply = 0; ply < maxPlies && cur.phase === 'playing'; ply++) {
    const seat = cur.currentTurnSeat;
    const legal = DouDizhuPlugin.generateLegalMoves(cur, seat);
    if (legal.length === 1) {
      cur = DouDizhuPlugin.applyMove(cur, legal[0]);
      continue;
    }
    const hand = cur.hands[seat];
    const finish = legal.find((m) => m.type === 'play' && (m.cards?.length ?? 0) === hand.length);
    if (finish) {
      cur = DouDizhuPlugin.applyMove(cur, finish);
      break;
    }
    const pass = findPassMove(legal);
    const ll = cur.landlordSeat ?? 0;
    const isLL = seat === ll;
    if (!isLL && cur.tableCombo !== null && cur.tableComboSeat !== ll && pass) {
      cur = DouDizhuPlugin.applyMove(cur, pass);
      continue;
    }
    const plays = legal.filter((m) => m.type === 'play');
    let best = plays[0] ?? legal[0];
    if (cur.tableCombo === null) {
      let bestS = -Infinity;
      for (const m of plays) {
        const c = comboOf(m)!;
        const s = (c.bombPower > 0 ? -12 : c.cardCount * 3.2) - c.mainValue * 0.85;
        if (s > bestS) {
          bestS = s;
          best = m;
        }
      }
    } else {
      const oppLeft = cur.hands[cur.tableComboSeat!].length;
      let bestNormal: GameMove | null = null;
      let bestNormalVal = Infinity;
      let bestBomb: GameMove | null = null;
      let bestBombVal = Infinity;
      for (const m of plays) {
        const c = comboOf(m)!;
        if (c.bombPower > 0) {
          const v = c.cardCount * 20 + c.mainValue;
          if (v < bestBombVal) {
            bestBombVal = v;
            bestBomb = m;
          }
        } else if (c.mainValue < bestNormalVal) {
          bestNormalVal = c.mainValue;
          bestNormal = m;
        }
      }
      if (bestNormal) {
        const bc = comboOf(bestNormal)!;
        if (pass && oppLeft > 5 && bc.mainValue >= 15 && bc.mainValue - cur.tableCombo.mainValue >= 5) {
          best = pass;
        } else {
          best = bestNormal;
        }
      } else if (bestBomb && oppLeft <= 5) {
        best = bestBomb;
      } else {
        best = pass ?? plays[0];
      }
    }
    const next = DouDizhuPlugin.applyMove(cur, best);
    if (next === cur) break;
    cur = next;
  }
  return estimateTianyiQState(cur).landlordScore;
}

export type TianyiQVariant = 'eval' | 'mcts';

export function createTianyiQBot(variant: TianyiQVariant): GameBot<DouDizhuState> {
  return {
    id: variant === 'eval' ? 'ddz-tianyiq-eval' : 'ddz-tianyiq-mcts',
    chooseMove(
      state: DouDizhuState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [10, 14, 18]) };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const hand = state.hands[seat];
      const finish = legalMoves.find((m) => m.type === 'play' && (m.cards?.length ?? 0) === hand.length);
      if (finish) return { move: finish, score: 2, winProb: 0.99 };

      const landlord = state.landlordSeat ?? 0;
      const isLandlord = seat === landlord;
      const passMove = findPassMove(legalMoves);

      // Pure cooperative shortcut when peasant teammate holds lead (unless finishing)
      if (!isLandlord && state.tableCombo !== null && state.tableComboSeat !== landlord && passMove) {
        return { move: passMove, score: 0 };
      }

      const candidates = fastPruneMoves(state, seat, legalMoves, variant === 'eval' ? 14 : 9);
      if (candidates.length === 1) return { move: candidates[0], score: 0 };

      const counts = getPublicCounts(state);
      const totalRem = counts[0] + counts[1] + counts[2] + counts[3];
      const progress = Math.max(0, Math.min(1, 1 - totalRem / 108));

      // 1-ply TianyiQ rectangular-structure heuristic averaged over fair worlds
      if (variant === 'eval') {
        const worlds = 3;
        const sums = new Float64Array(candidates.length);
        for (let w = 0; w < worlds; w++) {
          const world = sampleFairDdzWorld(state, seat, rng);
          for (let i = 0; i < candidates.length; i++) {
            const next = DouDizhuPlugin.applyMove(world, candidates[i]);
            const est = estimateTianyiQState(next);
            sums[i] += isLandlord ? est.landlordScore : -est.landlordScore;
          }
        }
        let bestIdx = 0;
        for (let i = 1; i < candidates.length; i++) {
          if (sums[i] > sums[bestIdx]) bestIdx = i;
        }
        const ranked = candidates
          .map((m, i) => ({ label: m.label, score: sums[i] / worlds }))
          .sort((a, b) => b.score - a.score);
        return {
          move: candidates[bestIdx],
          score: sums[bestIdx] / worlds,
          topCandidates: ranked.slice(0, 4),
        };
      }

      // Full Determinized UCT-MCTS with TianyiQ heuristic priors (`DetMCTS`)
      const numWorlds = totalRem <= 32 ? 6 : 4;
      const simsPerWorld = totalRem <= 32 ? 32 : 20;
      const maxRolloutPlies = totalRem <= 32 ? 28 : 16;
      const exScores = new Float64Array(candidates.length);
      const iniW = INI_WEIGHT_B * simsPerWorld * Math.pow(INI_WEIGHT_E, progress);

      for (let w = 0; w < numWorlds; w++) {
        const world = sampleFairDdzWorld(state, seat, rng);
        const root = makeNode(seat, iniW, estimateTianyiQState(world).landlordScore);
        root.expanded = true;
        root.moves = candidates;
        root.children = new Array(candidates.length);
        for (let i = 0; i < candidates.length; i++) {
          const next = DouDizhuPlugin.applyMove(world, candidates[i]);
          const est = estimateTianyiQState(next);
          root.children[i] = makeNode(next.currentTurnSeat, iniW, est.landlordScore);
        }

        for (let sim = 0; sim < simsPerWorld; sim++) {
          let curState = world;
          let curNode = root;
          const path: MctNode[] = [root];

          for (let depth = 0; depth < 6 && curState.phase === 'playing'; depth++) {
            if (!curNode.expanded) {
              expandNode(curNode, curState, simsPerWorld, progress, 6);
            }
            if (curNode.moves.length === 0) break;

            const curIsLL = curNode.curPlayer === landlord;
            let uTotal = curNode.nEval + curNode.moves.length;
            for (let i = 0; i < curNode.children.length; i++) {
              uTotal += curNode.children[i]!.iniWeight;
            }
            const logU = Math.log(Math.max(1.01, uTotal));

            let bestI = 0;
            let bestUct = -Infinity;
            // Random offset breaks ties without sorting/shuffling
            const off = Math.floor(rng() * curNode.moves.length);
            for (let k = 0; k < curNode.moves.length; k++) {
              const i = (off + k) % curNode.moves.length;
              const ch = curNode.children[i]!;
              const uct =
                nodeExScore(ch, curIsLL) +
                C_UCT * Math.sqrt(logU / (ch.iniWeight + ch.nEval + 1));
              if (uct > bestUct) {
                bestUct = uct;
                bestI = i;
              }
            }

            const chosenMove = curNode.moves[bestI];
            curState = DouDizhuPlugin.applyMove(curState, chosenMove);
            curNode = curNode.children[bestI]!;
            path.push(curNode);
            if (curNode.nEval === 0) break;
          }

          const valLL =
            curState.phase === 'round_over'
              ? estimateTianyiQState(curState).landlordScore
              : rolloutToEval(curState, maxRolloutPlies);

          for (let p = 0; p < path.length; p++) {
            path[p].nEval++;
            path[p].evalSumLL += valLL;
          }
        }

        for (let i = 0; i < candidates.length; i++) {
          exScores[i] += nodeExScore(root.children[i]!, isLandlord);
        }
      }

      let bestIdx = 0;
      for (let i = 1; i < candidates.length; i++) {
        if (exScores[i] > exScores[bestIdx]) bestIdx = i;
      }
      const ranked = candidates
        .map((m, i) => ({ label: m.label, score: exScores[i] / numWorlds }))
        .sort((a, b) => b.score - a.score);
      const bestScore = exScores[bestIdx] / numWorlds;
      return {
        move: candidates[bestIdx],
        score: bestScore,
        winProb: Math.max(0.01, Math.min(0.99, 0.5 + bestScore * 0.25)),
        topCandidates: ranked.slice(0, 4),
      };
    },
  };
}

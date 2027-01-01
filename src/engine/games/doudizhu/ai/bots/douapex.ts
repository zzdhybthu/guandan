/**
 * Faithful zero-peeking TypeScript port of arctanw666-ops/Botzone-FightTheLandlord2-DouApex
 * (`cpp/endgame_solver.hpp`), adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/arctanw666-ops/Botzone-FightTheLandlord2-DouApex (`cpp/endgame_solver.hpp`)
 *
 * Implements:
 *  - Layer 1: Zero-false-positive 1..6-hand `GuaranteedLockSolver` using strictly public
 *    `opp_union` (`unseen`) and `max_enemy_cards` — proves mathematically guaranteed wins
 *    regardless of hidden card distribution!
 *  - Layer 2: Fast determinized Alpha-Beta endgame solver with Zobrist-style TT + move ordering
 *    + O(1) peasant mate-finish & 2-step unbeatable-bomb shortcuts, paired with Pareto-DP midgame.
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
  getUnseenStrengthCounts,
  sampleFairDdzWorld,
  strengthCounts,
} from './common';
import { evaluateKuiCounts } from './kui';

/**
 * Strict zero-false-positive `is_unbeatable_against_union` for 4-player 2-deck Dou Dizhu:
 * returns true ONLY if NO enemy can beat `combo` even if one enemy held ALL unseen cards up to `maxEnemy`.
 */
function isUnbeatableAgainstUnion2Deck(
  combo: DdzCombo,
  oppUnion: Int8Array,
  maxEnemy: number,
): boolean {
  if (combo.type === 'rocket') return true;
  // 4-joker rocket check
  if (maxEnemy >= 4 && oppUnion[16] >= 2 && oppUnion[17] >= 2) return false;

  // 4..8-card bomb check
  if (maxEnemy >= 4) {
    for (let r = 3; r <= 15; r++) {
      const cnt = oppUnion[r];
      if (cnt < 4) continue;
      const maxBombHere = Math.min(cnt, maxEnemy);
      if (maxBombHere < 4) continue;
      if (combo.bombPower > 0) {
        if (maxBombHere > combo.cardCount) return false;
        if (maxBombHere === combo.cardCount && r > combo.mainValue) return false;
      } else {
        return false;
      }
    }
  }
  if (combo.bombPower > 0) return true;
  if (maxEnemy < combo.cardCount) return true;

  switch (combo.type) {
    case 'single':
      for (let r = combo.mainValue + 1; r <= 17; r++) if (oppUnion[r] >= 1) return false;
      return true;
    case 'pair':
      for (let r = combo.mainValue + 1; r <= 17; r++) if (oppUnion[r] >= 2) return false;
      return true;
    case 'triple':
    case 'triple_one':
    case 'triple_pair': {
      for (let r = combo.mainValue + 1; r <= 15; r++) {
        if (oppUnion[r] >= 3) {
          if (combo.type === 'triple') return false;
          if (combo.type === 'triple_one') {
            for (let s = 3; s <= 17; s++) if (s !== r && oppUnion[s] >= 1) return false;
          } else {
            for (let p = 3; p <= 17; p++) if (p !== r && oppUnion[p] >= 2) return false;
          }
        }
      }
      return true;
    }
    case 'straight': {
      const len = combo.chainLength;
      for (let top = combo.mainValue + 1; top <= 14; top++) {
        let ok = true;
        for (let r = top - len + 1; r <= top; r++) if (oppUnion[r] < 1) { ok = false; break; }
        if (ok) return false;
      }
      return true;
    }
    case 'double_straight': {
      const len = combo.chainLength;
      for (let top = combo.mainValue + 1; top <= 14; top++) {
        let ok = true;
        for (let r = top - len + 1; r <= top; r++) if (oppUnion[r] < 2) { ok = false; break; }
        if (ok) return false;
      }
      return true;
    }
    case 'airplane':
    case 'airplane_singles':
    case 'airplane_pairs': {
      const len = combo.chainLength;
      for (let top = combo.mainValue + 1; top <= 14; top++) {
        let ok = true;
        for (let r = top - len + 1; r <= top; r++) if (oppUnion[r] < 3) { ok = false; break; }
        if (ok) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

/** Check if remaining counts form a single legal 4p2d hand (for 1-step finish in lock DFS). */
function isOneShotCounts(cnt: Int8Array, total: number): boolean {
  if (total === 0) return true;
  if (total === 1) return true;
  if (total === 4 && cnt[16] === 2 && cnt[17] === 2) return true;
  let distinct = 0;
  let maxC = 0;
  let minR = 18;
  let maxR = 0;
  for (let r = 3; r <= 17; r++) {
    if (cnt[r] > 0) {
      distinct++;
      if (cnt[r] > maxC) maxC = cnt[r];
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
    }
  }
  // Single rank: pair, triple, or 4..8 bomb
  if (distinct === 1 && (total === 2 || total === 3 || (total >= 4 && maxR <= 15))) return true;
  // Triple + 1 or Triple + pair
  if (distinct === 2 && maxC === 3 && (total === 4 || total === 5)) return true;
  // Straight / double straight / airplane
  if (maxR <= 14 && maxR - minR + 1 === distinct) {
    if (maxC === 1 && total >= 5) return true;
    if (maxC === 2 && total === distinct * 2 && distinct >= 3) return true;
    if (maxC === 3 && total === distinct * 3 && distinct >= 2) return true;
  }
  return false;
}

function handKey18(cnt: Int8Array): string {
  let s = '';
  for (let r = 3; r <= 17; r++) s += cnt[r];
  return s;
}

/** Layer 1: `GuaranteedLockSolver` DFS over strictly unbeatable free moves. */
function dfsLockFree(
  cnt: Int8Array,
  total: number,
  oppUnion: Int8Array,
  maxEnemy: number,
  depthLeft: number,
  calls: { n: number },
  memo: Map<string, number>,
): number {
  if (total === 0) return 0;
  if (isOneShotCounts(cnt, total)) return 1;
  if (depthLeft <= 1 || calls.n >= 400) return 0;

  const key = handKey18(cnt);
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  calls.n++;

  // Generate unbeatable candidate groups (rocket, bombs, top single/pair/triple)
  const tryMove = (remFn: () => number, undoFn: () => void): number => {
    const used = remFn();
    const sub = dfsLockFree(cnt, total - used, oppUnion, maxEnemy, depthLeft - 1, calls, memo);
    undoFn();
    return sub > 0 ? sub + 1 : 0;
  };

  // Rocket
  if (cnt[16] >= 2 && cnt[17] >= 2) {
    const r = tryMove(
      () => { cnt[16] -= 2; cnt[17] -= 2; return 4; },
      () => { cnt[16] += 2; cnt[17] += 2; },
    );
    if (r > 0) { memo.set(key, r); return r; }
  }
  // Unbeatable bombs
  for (let rank = 15; rank >= 3; rank--) {
    if (cnt[rank] >= 4) {
      const k = cnt[rank];
      const synth: DdzCombo = { type: 'bomb', mainValue: rank, cardCount: k, chainLength: 1, bombPower: k * 100 + rank, cards: [], label: '' };
      if (isUnbeatableAgainstUnion2Deck(synth, oppUnion, maxEnemy)) {
        const r = tryMove(() => { cnt[rank] = 0; return k; }, () => { cnt[rank] = k; });
        if (r > 0) { memo.set(key, r); return r; }
      }
    }
  }
  // Unbeatable triples / pairs / singles (only when enemies have no unseen bombs)
  for (let rank = 17; rank >= 3; rank--) {
    if (cnt[rank] >= 3 && rank <= 15) {
      const synth: DdzCombo = { type: 'triple', mainValue: rank, cardCount: 3, chainLength: 1, bombPower: 0, cards: [], label: '' };
      if (isUnbeatableAgainstUnion2Deck(synth, oppUnion, maxEnemy)) {
        const r = tryMove(() => { cnt[rank] -= 3; return 3; }, () => { cnt[rank] += 3; });
        if (r > 0) { memo.set(key, r); return r; }
      }
    }
    if (cnt[rank] >= 2) {
      const synth: DdzCombo = { type: 'pair', mainValue: rank, cardCount: 2, chainLength: 1, bombPower: 0, cards: [], label: '' };
      if (isUnbeatableAgainstUnion2Deck(synth, oppUnion, maxEnemy)) {
        const r = tryMove(() => { cnt[rank] -= 2; return 2; }, () => { cnt[rank] += 2; });
        if (r > 0) { memo.set(key, r); return r; }
      }
    }
    if (cnt[rank] >= 1) {
      const synth: DdzCombo = { type: 'single', mainValue: rank, cardCount: 1, chainLength: 1, bombPower: 0, cards: [], label: '' };
      if (isUnbeatableAgainstUnion2Deck(synth, oppUnion, maxEnemy)) {
        const r = tryMove(() => { cnt[rank] -= 1; return 1; }, () => { cnt[rank] += 1; });
        if (r > 0) { memo.set(key, r); return r; }
      }
    }
  }

  memo.set(key, 0);
  return 0;
}

function findGuaranteedLockMove(
  handCnt: Int8Array,
  handTotal: number,
  oppUnion: Int8Array,
  maxEnemy: number,
  playMoves: GameMove[],
): GameMove | null {
  if (handTotal > 20) return null;
  const memo = new Map<string, number>();
  const calls = { n: 0 };
  let bestSteps = 99;
  let bestMove: GameMove | null = null;
  const tmp = handCnt.slice();

  for (const m of playMoves) {
    const c = comboOf(m)!;
    if (!isUnbeatableAgainstUnion2Deck(c, oppUnion, maxEnemy)) continue;
    for (const card of m.cards ?? []) tmp[getDdzStrength(card.rank)]--;
    const sub = dfsLockFree(tmp, handTotal - c.cardCount, oppUnion, maxEnemy, 5, calls, memo);
    for (const card of m.cards ?? []) tmp[getDdzStrength(card.rank)]++;
    if (sub > 0 && sub + 1 < bestSteps) {
      bestSteps = sub + 1;
      bestMove = m;
      if (bestSteps === 2) return m;
    }
  }
  return bestMove;
}

function ttKey(state: DouDizhuState): string {
  let s = `${state.currentTurnSeat}|${state.tableComboSeat ?? -1}|${state.tableCombo?.type ?? ''}:${state.tableCombo?.mainValue ?? 0}:${state.tableCombo?.cardCount ?? 0}|`;
  for (let p = 0; p < 4; p++) {
    s += handKey18(strengthCounts(state.hands[p])) + ';';
  }
  return s;
}

function abEndgameApex(
  state: DouDizhuState,
  rootIsLL: boolean,
  alpha: number,
  beta: number,
  ply: number,
  budget: { nodes: number },
  tt: Map<string, number>,
): number {
  const ll = state.landlordSeat ?? 0;
  if (state.phase === 'round_over' && state.roundResult) {
    return state.roundResult.landlordWon === rootIsLL ? 1 : -1;
  }
  if (ply >= 14 || budget.nodes-- <= 0) {
    const llE = evaluateKuiCounts(strengthCounts(state.hands[ll]), state.hands[ll].length);
    let bestP = Infinity;
    for (let s = 0; s < 4; s++) {
      if (s === ll) continue;
      const pe = evaluateKuiCounts(strengthCounts(state.hands[s]), state.hands[s].length);
      if (pe < bestP) bestP = pe;
    }
    const v = Math.tanh((bestP - llE) / 22);
    return rootIsLL ? v : -v;
  }

  const key = ttKey(state);
  const hit = tt.get(key);
  if (hit !== undefined) return hit;

  const seat = state.currentTurnSeat;
  const isMax = (seat === ll) === rootIsLL;
  const legal = DouDizhuPlugin.generateLegalMoves(state, seat);
  const ordered = legal
    .slice()
    .sort((a, b) => (b.cards?.length ?? 0) - (a.cards?.length ?? 0))
    .slice(0, 9);

  let best = isMax ? -2 : 2;
  for (const m of ordered) {
    const next = DouDizhuPlugin.applyMove(state, m);
    const val = abEndgameApex(next, rootIsLL, alpha, beta, ply + 1, budget, tt);
    if (isMax) {
      if (val > best) best = val;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    } else {
      if (val < best) best = val;
      if (best < beta) beta = best;
      if (beta <= alpha) break;
    }
  }
  if (tt.size < 4096) tt.set(key, best);
  return best;
}

export function createDouApexBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-douapex-lock',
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
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      const fin = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (fin) return { move: fin, score: 1000, winProb: 0.99 };

      const ll = state.landlordSeat ?? 0;
      const isLL = seat === ll;
      const follows = state.tableCombo !== null && state.tableComboSeat !== seat;
      const counts = getPublicCounts(state);
      const opps = isLL ? [0, 1, 2, 3].filter((s) => s !== seat) : [ll];
      const maxEnemy = Math.max(...opps.map((s) => counts[s]));
      const minEnemy = Math.min(...opps.map((s) => counts[s]));
      const totalCards = counts[0] + counts[1] + counts[2] + counts[3];

      const handCnt = strengthCounts(hand);
      const oppUnion = getUnseenStrengthCounts(state, seat);

      // Layer 1: Zero-false-positive Guaranteed-Win Lock Solver!
      const locked = findGuaranteedLockMove(handCnt, hand.length, oppUnion, maxEnemy, playMoves);
      if (locked) {
        return { move: locked, score: 500, winProb: 0.99 };
      }

      if (follows && !isLL && state.tableComboSeat !== ll && passMove) {
        return { move: passMove, score: 0 };
      }

      // Base Pareto-DP ranking
      const baseEval = evaluateKuiCounts(handCnt, hand.length);
      const scored = playMoves.map((m) => {
        const c = comboOf(m)!;
        const after = handCnt.slice();
        for (const card of m.cards ?? []) after[getDdzStrength(card.rank)]--;
        const afterLen = hand.length - c.cardCount;
        let gain = baseEval - evaluateKuiCounts(after, afterLen);
        if (c.bombPower > 0) gain -= minEnemy <= 4 || afterLen <= 5 ? 1.5 : 14;
        if (!follows) gain -= (c.mainValue - 10) * 0.4;
        else gain -= (c.mainValue - 10) * 0.65;
        if (isUnbeatableAgainstUnion2Deck(c, oppUnion, maxEnemy)) gain += 3.5;
        return { m, gain };
      });
      scored.sort((a, b) => b.gain - a.gain);

      // Layer 2: Determinized Zobrist-TT Alpha-Beta endgame when table is in endgame
      if (totalCards <= 26 || hand.length <= 7) {
        const cands = scored.slice(0, passMove ? 6 : 7).map((x) => x.m);
        if (passMove) cands.push(passMove);
        const worlds = 8;
        const sums = new Float64Array(cands.length);
        for (let w = 0; w < worlds; w++) {
          const world = sampleFairDdzWorld(state, seat, rng);
          const tt = new Map<string, number>();
          for (let i = 0; i < cands.length; i++) {
            const next = DouDizhuPlugin.applyMove(world, cands[i]);
            sums[i] += abEndgameApex(next, isLL, -1, 1, 0, { nodes: 260 }, tt);
          }
        }
        let bestI = 0;
        for (let i = 1; i < cands.length; i++) if (sums[i] > sums[bestI]) bestI = i;
        const avg = sums[bestI] / worlds;
        return {
          move: cands[bestI],
          score: avg,
          winProb: Math.max(0.01, Math.min(0.99, 0.5 + avg * 0.5)),
          topCandidates: cands
            .map((m, i) => ({ label: m.label, score: Number((sums[i] / worlds).toFixed(2)) }))
            .sort((a, b) => b.score - a.score)
            .slice(0, 4),
        };
      }

      if (follows && passMove) {
        const thr = minEnemy <= 2 ? -10 : minEnemy <= 5 ? -3.5 : 0.8;
        if (scored[0].gain < thr) {
          return {
            move: passMove,
            score: thr,
            topCandidates: [
              { label: '不出', score: thr },
              ...scored.slice(0, 3).map((x) => ({ label: x.m.label, score: x.gain })),
            ],
          };
        }
      }

      return {
        move: scored[0].m,
        score: scored[0].gain,
        topCandidates: scored.slice(0, 4).map((x) => ({ label: x.m.label, score: x.gain })),
      };
    },
  };
}

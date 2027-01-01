/**
 * Faithful zero-peeking TypeScript port of KUI123555/doudizhu (`ai_hard.py`),
 * adapted to 4-player 2-deck Dou Dizhu (108 cards, 1v3, 4..8 bombs, 4-joker rocket).
 * Source: https://github.com/KUI123555/doudizhu (`ai_hard.py`)
 *
 * Provides two tiers:
 *  - `ddz-kui-dp`: Exact Pareto-frontier memoized DP hand decomposition (`_solve(c)` over
 *    `(e, cost)` tracking wing balance), public-pool `is_boss()` + `_winning_line()` killer,
 *    and gain-threshold follow / partner-feed tactics.
 *  - `ddz-kui-search`: Adds CRN determinized Monte Carlo rollout search (`search_play`) over
 *    fair worlds (with unplayed bottom cards pinned to landlord), rolling out with `hard_play`.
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

const W = 7; // Cost per extra hand turn

interface ParetoEntry {
  cost: number;
  type: 'single' | 'pair' | 'triple' | 'bomb' | 'rocket' | 'straight' | 'dstraight' | 'plane';
  main: number; // strength 3..17 (or top strength for chains)
  len: number;
  cardCount: number;
  eSub: number;
  childKey: string;
}

const paretoMemo = new Map<string, Map<number, ParetoEntry>>();
const MAX_PARETO_MEMO = 40000;

function keyFromArr(c: Int8Array): string {
  let s = '';
  for (let i = 0; i < 15; i++) s += c[i];
  return s;
}

function toCounts15(cnt18: Int8Array): Int8Array {
  const c = new Int8Array(15);
  for (let i = 0; i < 15; i++) c[i] = cnt18[i + 3];
  return c;
}

function solvePareto(c: Int8Array, key: string): Map<number, ParetoEntry> {
  const hit = paretoMemo.get(key);
  if (hit) return hit;

  let i = -1;
  for (let k = 0; k < 15; k++) {
    if (c[k] > 0) {
      i = k;
      break;
    }
  }
  if (i === -1) {
    const empty = new Map<number, ParetoEntry>();
    empty.set(0, { cost: 0, type: 'single', main: 0, len: 0, cardCount: 0, eSub: 0, childKey: '' });
    return empty;
  }

  const raw = new Map<number, ParetoEntry>();
  const consider = (
    type: ParetoEntry['type'],
    main: number,
    len: number,
    cardCount: number,
    turns: number,
    de: number,
    val: number,
    nextC: Int8Array,
  ) => {
    const add = W * turns - val;
    const ck = keyFromArr(nextC);
    const sub = solvePareto(nextC, ck);
    for (const [e, ent] of sub) {
      const k = e + de;
      const v = ent.cost + add;
      const cur = raw.get(k);
      if (!cur || v < cur.cost) {
        raw.set(k, { cost: v, type, main, len, cardCount, eSub: e, childKey: ck });
      }
    }
  };

  const rank = i + 3;
  const n = c[i];

  if (i === 13) {
    // Small joker: 4-joker rocket or pair or single
    if (n >= 2 && c[14] >= 2) {
      const nc = c.slice();
      nc[13] -= 2;
      nc[14] -= 2;
      consider('rocket', 17, 1, 4, 1, 0, 14.0, nc);
    }
    if (n >= 2) {
      const nc = c.slice();
      nc[13] -= 2;
      consider('pair', 16, 1, 2, 1, 0, 9.0, nc);
    }
    const nc1 = c.slice();
    nc1[13] -= 1;
    consider('single', 16, 1, 1, 1, 0, 6.0, nc1);
  } else if (i === 14) {
    if (n >= 2) {
      const nc = c.slice();
      nc[14] -= 2;
      consider('pair', 17, 1, 2, 1, 0, 11.0, nc);
    }
    const nc1 = c.slice();
    nc1[14] -= 1;
    consider('single', 17, 1, 1, 1, 0, 7.0, nc1);
  } else if (n >= 4) {
    // Take whole bomb (4..8 cards)
    const nc = c.slice();
    nc[i] = 0;
    consider('bomb', rank, 1, n, 1, 0, 9.0 + (n - 4) * 3.5 + (rank - 3) * 0.12, nc);
    // Also allow keeping a 4-bomb and taking excess only when n >= 5? Rarely needed; taking whole bomb keeps DP tiny & fast!
  } else {
    const small = i <= 11; // 3..A can be wings; 2 is control
    const v = rank - 10.0;
    {
      const nc = c.slice();
      nc[i] -= 1;
      consider('single', rank, 1, 1, small ? 0 : 1, small ? 1 : 0, v, nc);
    }
    if (n >= 2) {
      const nc = c.slice();
      nc[i] -= 2;
      consider('pair', rank, 1, 2, small ? 0 : 1, small ? 1 : 0, 2 * v, nc);
    }
    if (n >= 3) {
      const nc = c.slice();
      nc[i] -= 3;
      consider('triple', rank, 1, 3, 1, -1, v, nc);
    }
    if (i <= 11) {
      // Straights (len >= 5), Double Straights (len >= 3), Airplanes (len >= 2)
      const specs: Array<[number, number, 'straight' | 'dstraight' | 'plane', number]> = [
        [1, 5, 'straight', 1.0],
        [2, 3, 'dstraight', 1.0],
        [3, 2, 'plane', 2.0],
      ];
      for (const [sz, minL, typ, bonus] of specs) {
        let j = i;
        while (j <= 11 && c[j] >= sz && c[j] < 4) {
          j++;
          const L = j - i;
          if (L >= minL) {
            const nc = c.slice();
            for (let x = i; x < j; x++) nc[x] -= sz;
            const top = i + L - 1 + 3;
            const de = typ === 'plane' ? -L : 0;
            consider(typ, top, L, L * sz, 1, de, top - 10.0 + bonus, nc);
          }
        }
      }
    }
  }

  // Retain strictly improving Pareto frontier in ascending order of `e`
  const keys = Array.from(raw.keys()).sort((a, b) => a - b);
  const res = new Map<number, ParetoEntry>();
  let best = Infinity;
  for (const k of keys) {
    const ent = raw.get(k)!;
    if (ent.cost < best) {
      res.set(k, ent);
      best = ent.cost;
    }
  }
  if (paretoMemo.size > MAX_PARETO_MEMO) paretoMemo.clear();
  paretoMemo.set(key, res);
  return res;
}

/** Exact Pareto-DP hand evaluation (lower is better; empty hand = -100). */
export function evaluateKuiCounts(cnt18: Int8Array, totalCards: number): number {
  if (totalCards <= 0) return -100;
  const c = toCounts15(cnt18);
  const res = solvePareto(c, keyFromArr(c));
  let best = Infinity;
  for (const [e, ent] of res) {
    const v = ent.cost + W * Math.max(e, 0);
    if (v < best) best = v;
  }
  return best;
}

/** Extract optimal Pareto-DP combo list for boss / loose-count analysis. */
function decomposeKui(cnt18: Int8Array, totalCards: number): ParetoEntry[] {
  if (totalCards <= 0) return [];
  const c = toCounts15(cnt18);
  let curKey = keyFromArr(c);
  const res = solvePareto(c, curKey);
  let bestE = 0;
  let bestVal = Infinity;
  for (const [e, ent] of res) {
    const v = ent.cost + W * Math.max(e, 0);
    if (v < bestVal) {
      bestVal = v;
      bestE = e;
    }
  }
  const out: ParetoEntry[] = [];
  let e = bestE;
  while (curKey.length > 0) {
    const tab = paretoMemo.get(curKey);
    if (!tab) break;
    const ent = tab.get(e);
    if (!ent || ent.cardCount === 0) break;
    out.push(ent);
    curKey = ent.childKey;
    e = ent.eSub;
  }
  return out;
}

/** Public-pool `is_boss()` check (ignoring unseen bombs for non-bomb combos, exact for bombs). */
function isBossCombo(combo: DdzCombo, unseen: Int8Array, enemyMax: number): boolean {
  if (combo.type === 'rocket') return true;
  if (combo.bombPower > 0) {
    if (enemyMax >= 4 && unseen[16] >= 2 && unseen[17] >= 2) return false;
    for (let r = 3; r <= 15; r++) {
      if (unseen[r] > combo.cardCount && enemyMax >= unseen[r]) return false;
      if (unseen[r] === combo.cardCount && r > combo.mainValue && enemyMax >= combo.cardCount) return false;
    }
    return true;
  }
  if (combo.cardCount > enemyMax) return true;
  if (combo.type === 'single') {
    for (let r = combo.mainValue + 1; r <= 17; r++) if (unseen[r] >= 1) return false;
    return true;
  }
  if (combo.type === 'pair') {
    for (let r = combo.mainValue + 1; r <= 17; r++) if (unseen[r] >= 2) return false;
    return true;
  }
  if (combo.type === 'triple' || combo.type === 'triple_one' || combo.type === 'triple_pair') {
    for (let r = combo.mainValue + 1; r <= 15; r++) if (unseen[r] >= 3) return false;
    return true;
  }
  if (combo.type === 'straight') {
    const len = combo.chainLength;
    for (let top = combo.mainValue + 1; top <= 14; top++) {
      let ok = true;
      for (let r = top - len + 1; r <= top; r++) if (unseen[r] < 1) { ok = false; break; }
      if (ok) return false;
    }
    return true;
  }
  if (combo.type === 'double_straight') {
    const len = combo.chainLength;
    for (let top = combo.mainValue + 1; top <= 14; top++) {
      let ok = true;
      for (let r = top - len + 1; r <= top; r++) if (unseen[r] < 2) { ok = false; break; }
      if (ok) return false;
    }
    return true;
  }
  if (combo.type === 'airplane' || combo.type === 'airplane_singles' || combo.type === 'airplane_pairs') {
    const len = combo.chainLength;
    for (let top = combo.mainValue + 1; top <= 14; top++) {
      let ok = true;
      for (let r = top - len + 1; r <= top; r++) if (unseen[r] < 3) { ok = false; break; }
      if (ok) return false;
    }
    return true;
  }
  return false;
}

function isBossEntry(ent: ParetoEntry, unseen: Int8Array, enemyMax: number): boolean {
  const synth: DdzCombo = {
    type:
      ent.type === 'dstraight'
        ? 'double_straight'
        : ent.type === 'plane'
          ? 'airplane'
          : ent.type,
    mainValue: ent.main,
    cardCount: ent.cardCount,
    chainLength: ent.len,
    bombPower: ent.type === 'rocket' ? 999 : ent.type === 'bomb' ? ent.cardCount * 100 + ent.main : 0,
    cards: [],
    label: '',
  };
  return isBossCombo(synth, unseen, enemyMax);
}

/** Count how many decomposed hands are NOT boss plays (after absorbing wings into triples/planes). */
function looseCountAfter(cnt18: Int8Array, totalCards: number, unseen: Int8Array, enemyMax: number): number {
  if (totalCards <= 0) return 0;
  const parts = decomposeKui(cnt18, totalCards);
  let wingCap = 0;
  const nonBoss: ParetoEntry[] = [];
  for (const p of parts) {
    if (p.type === 'triple') wingCap += 1;
    else if (p.type === 'plane') wingCap += p.len;
    if (!isBossEntry(p, unseen, enemyMax)) nonBoss.push(p);
  }
  let absorbable = 0;
  for (const p of nonBoss) {
    if ((p.type === 'single' || p.type === 'pair') && p.main <= 14) absorbable++;
  }
  return Math.max(0, nonBoss.length - Math.min(wingCap, absorbable));
}

function hardPlayMove(state: DouDizhuState, seat: number, legalMoves: GameMove[]): {
  move: GameMove;
  candidates: GameMove[];
  score: number;
} {
  if (legalMoves.length <= 1) return { move: legalMoves[0], candidates: legalMoves, score: 0 };

  const hand = state.hands[seat];
  const playMoves = legalMoves.filter((m) => m.type === 'play');
  const passMove = findPassMove(legalMoves);
  if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], candidates: legalMoves, score: 0 };

  const fin = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
  if (fin) return { move: fin, candidates: [fin], score: 500 };

  const landlord = state.landlordSeat ?? 0;
  const isLL = seat === landlord;
  const follows = state.tableCombo !== null && state.tableComboSeat !== seat;
  const counts = getPublicCounts(state);
  const opps = isLL ? [0, 1, 2, 3].filter((s) => s !== seat) : [landlord];
  const enemyMin = Math.min(...opps.map((s) => counts[s]));
  const enemyMax = Math.max(...opps.map((s) => counts[s]));
  const nextSeat = (seat + 1) % 4;
  const nextIsMate = !isLL && nextSeat !== landlord;
  const nextIsLandlord = !isLL && nextSeat === landlord;

  const handCnt = strengthCounts(hand);
  const unseen = getUnseenStrengthCounts(state, seat);
  const baseEval = evaluateKuiCounts(handCnt, hand.length);

  interface EvalMove {
    m: GameMove;
    c: DdzCombo;
    gain: number;
    boss: boolean;
    restLoose: number;
    isWinLine: boolean;
  }

  const evals: EvalMove[] = [];
  for (const m of playMoves) {
    const c = comboOf(m)!;
    const after = handCnt.slice();
    for (const card of m.cards ?? []) after[getDdzStrength(card.rank)]--;
    const afterLen = hand.length - (m.cards?.length ?? 0);
    const afterEval = evaluateKuiCounts(after, afterLen);
    const gain = baseEval - afterEval;
    const boss = isBossCombo(c, unseen, enemyMax);
    const restLoose =
      boss || afterLen <= 14 ? looseCountAfter(after, afterLen, unseen, enemyMax) : 9;
    const isWinLine = boss && restLoose <= 1;
    evals.push({ m, c, gain, boss, restLoose, isWinLine });
  }

  // Winning line check: boss play leaving <= 1 non-boss hand!
  const winLines = evals.filter((e) => e.isWinLine);
  if (winLines.length > 0) {
    winLines.sort((a, b) => (a.c.bombPower > 0 ? 1 : 0) - (b.c.bombPower > 0 ? 1 : 0) || b.gain - a.gain);
    return {
      move: winLines[0].m,
      candidates: [winLines[0].m],
      score: 200 + winLines[0].gain,
    };
  }

  if (!follows) {
    // LEAD
    // Feed next peasant teammate on 1 or 2 cards
    if (nextIsMate && counts[nextSeat] === 1) {
      const singles = evals.filter((e) => e.c.type === 'single');
      if (singles.length > 0) {
        singles.sort((a, b) => a.c.mainValue - b.c.mainValue);
        return { move: singles[0].m, candidates: [singles[0].m], score: 60 };
      }
    }
    if (nextIsMate && counts[nextSeat] === 2) {
      const lowPairs = evals.filter((e) => e.c.type === 'pair' && e.c.mainValue < 14);
      if (lowPairs.length > 0) {
        lowPairs.sort((a, b) => a.c.mainValue - b.c.mainValue);
        return { move: lowPairs[0].m, candidates: [lowPairs[0].m], score: 50 };
      }
    }

    const normal = evals.filter((e) => e.c.bombPower === 0);
    let pool = normal.length > 0 ? normal : evals;

    if (enemyMin === 1) {
      const multi = pool.filter((e) => e.c.cardCount > 1);
      if (multi.length > 0) pool = multi;
      else {
        const bosses = pool.filter((e) => e.boss);
        if (bosses.length > 0) pool = bosses;
        else {
          pool.sort((a, b) => b.c.mainValue - a.c.mainValue);
          return { move: pool[0].m, candidates: pool.slice(0, 5).map((x) => x.m), score: pool[0].gain };
        }
      }
    } else if (enemyMin === 2) {
      const safe = pool.filter((e) => e.c.type !== 'pair' || e.boss);
      if (safe.length > 0) pool = safe;
    }

    // Score leads: maximize Pareto DP gain, shed non-boss low-value plays first, save boss plays to close
    const ranked = pool
      .map((e) => {
        let s = e.gain - (e.c.mainValue - 10) * 0.55 + e.c.cardCount * 0.35;
        if (e.boss && e.restLoose > 1) s -= 2.8;
        if (e.c.bombPower > 0) s -= 16;
        return { e, s };
      })
      .sort((a, b) => b.s - a.s);

    return {
      move: ranked[0].e.m,
      candidates: ranked.slice(0, 6).map((x) => x.e.m),
      score: ranked[0].s,
    };
  }

  // FOLLOW
  const lp = state.tableComboSeat!;
  const lm = state.tableCombo!;
  const normal = evals.filter((e) => e.c.bombPower === 0);
  const bombs = evals.filter((e) => e.c.bombPower > 0);
  normal.sort((a, b) => b.gain - a.gain || a.c.mainValue - b.c.mainValue);
  bombs.sort((a, b) => b.gain - a.gain || a.c.bombPower - b.c.bombPower);

  const searchCands: GameMove[] = [
    ...normal.slice(0, 4).map((x) => x.m),
    ...(bombs.length > 0 ? [bombs[0].m] : []),
    ...(passMove ? [passMove] : []),
  ];

  // Peasant teammate led
  if (!isLL && lp !== landlord && passMove) {
    if (counts[lp] <= 3 || isBossCombo(lm, unseen, enemyMax) || lm.mainValue >= 13) {
      return { move: passMove, candidates: [passMove], score: 0 };
    }
    if (nextIsLandlord && normal.length > 0) {
      const best = normal[0];
      if (best.gain >= W - 1 && best.c.mainValue <= 14) {
        return { move: best.m, candidates: searchCands, score: best.gain };
      }
    }
    return { move: passMove, candidates: [passMove], score: 0 };
  }

  const danger = counts[lp] <= 2 || enemyMin <= 2;
  if (normal.length > 0) {
    const best = normal[0];
    const usesControl = best.c.mainValue >= 15;
    let thr = 1.0;
    if (usesControl && enemyMin > 8) thr = 3.0;
    if (enemyMin <= 5) thr = -4.0;
    if (danger) {
      const bosses = normal.filter((e) => e.boss);
      const pick = bosses.length > 0 ? bosses[0] : best;
      return { move: pick.m, candidates: searchCands, score: pick.gain };
    }
    if (best.gain >= thr) {
      return { move: best.m, candidates: searchCands, score: best.gain };
    }
  }
  if (bombs.length > 0) {
    const b = bombs[0];
    if (danger || enemyMin <= 4 || b.restLoose <= 2) {
      return { move: b.m, candidates: searchCands, score: b.gain };
    }
  }

  return { move: passMove ?? evals[0].m, candidates: searchCands, score: 0 };
}

function kuiRollout(state: DouDizhuState, rootIsLL: boolean, maxSteps = 220): number {
  let cur = state;
  for (let step = 0; step < maxSteps && cur.phase === 'playing'; step++) {
    const seat = cur.currentTurnSeat;
    const legal = DouDizhuPlugin.generateLegalMoves(cur, seat);
    const { move } = hardPlayMove(cur, seat, legal);
    const next = DouDizhuPlugin.applyMove(cur, move);
    if (next === cur) break;
    cur = next;
  }
  if (cur.phase === 'round_over' && cur.roundResult) {
    return cur.roundResult.landlordWon === rootIsLL ? 1 : 0;
  }
  const ll = cur.landlordSeat ?? 0;
  const llE = evaluateKuiCounts(strengthCounts(cur.hands[ll]), cur.hands[ll].length);
  let bestP = Infinity;
  for (let s = 0; s < 4; s++) {
    if (s === ll) continue;
    const pe = evaluateKuiCounts(strengthCounts(cur.hands[s]), cur.hands[s].length);
    if (pe < bestP) bestP = pe;
  }
  const llWins = llE < bestP ? 1 : 0;
  return rootIsLL ? llWins : 1 - llWins;
}

export type KuiVariant = 'dp' | 'search';

export function createKuiBot(variant: KuiVariant): GameBot<DouDizhuState> {
  return {
    id: variant === 'dp' ? 'ddz-kui-dp' : 'ddz-kui-search',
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

      const base = hardPlayMove(state, seat, legalMoves);
      if (variant === 'dp' || base.candidates.length <= 1) {
        return { move: base.move, score: base.score };
      }

      // CRN Determinized Monte Carlo Rollout Search (`search_play`) using `hardPlayMove` as rollout policy
      const rawCands = base.candidates.includes(base.move)
        ? base.candidates
        : [base.move, ...base.candidates];
      const cands = rawCands.slice(0, 5);
      const ll = state.landlordSeat ?? 0;
      const isLL = seat === ll;
      const hand = state.hands[seat];
      const worlds = hand.length <= 12 ? 8 : 4;
      const wins = new Float64Array(cands.length);

      for (let w = 0; w < worlds; w++) {
        const world = sampleFairDdzWorld(state, seat, rng);
        for (let k = 0; k < cands.length; k++) {
          const next = DouDizhuPlugin.applyMove(world, cands[k]);
          if (next.phase === 'round_over' && next.roundResult) {
            wins[k] += next.roundResult.landlordWon === isLL ? 1 : 0;
          } else {
            wins[k] += kuiRollout(next, isLL, 180);
          }
        }
      }

      let bestK = 0;
      for (let k = 1; k < cands.length; k++) {
        if (wins[k] > wins[bestK] || (wins[k] === wins[bestK] && cands[k] === base.move)) {
          bestK = k;
        }
      }
      const prob = wins[bestK] / worlds;
      return {
        move: cands[bestK],
        score: prob * 100,
        winProb: Math.max(0.01, Math.min(0.99, prob)),
        topCandidates: cands
          .map((m, i) => ({ label: m.label, score: Number(((wins[i] / worlds) * 100).toFixed(1)) }))
          .sort((a, b) => b.score - a.score)
          .slice(0, 4),
      };
    },
  };
}

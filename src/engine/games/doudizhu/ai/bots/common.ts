import type { GameMove } from '../../../../core/registry';
import type { Card } from '../../../../core/types';
import { createDeck } from '../../../../core/random';
import type { DdzCombo, DouDizhuState } from '../../types';
import { getDdzStrength, remainingLandlordCards } from '../../rules';
import { estimateDdzTurns } from '../../moves';

export function comboOf(move: GameMove): DdzCombo | undefined {
  return move.meta?.combo as DdzCombo | undefined;
}

export function findPassMove(legalMoves: GameMove[]): GameMove | undefined {
  return legalMoves.find((m) => m.type === 'pass');
}

/** Public remaining hand counts for all 4 seats (zero peeking). */
export function getPublicCounts(state: DouDizhuState): [number, number, number, number] {
  return [
    state.memory.remainingCountsBySeat[0] ?? state.hands[0].length,
    state.memory.remainingCountsBySeat[1] ?? state.hands[1].length,
    state.memory.remainingCountsBySeat[2] ?? state.hands[2].length,
    state.memory.remainingCountsBySeat[3] ?? state.hands[3].length,
  ];
}

/**
 * Count card strengths (3..17) in a hand into an Int8Array(18).
 */
export function strengthCounts(cards: readonly Card[]): Int8Array {
  const cnt = new Int8Array(18);
  for (let i = 0; i < cards.length; i++) {
    cnt[getDdzStrength(cards[i].rank)]++;
  }
  return cnt;
}

/**
 * Strictly public unseen strength counts (index 3..17) across the other 3 seats:
 * 2-deck total (8 of each 3..2, 2 SJ, 2 BJ) minus own hand minus all played cards.
 */
export function getUnseenStrengthCounts(state: DouDizhuState, seat: number): Int8Array {
  const cnt = new Int8Array(18);
  for (let s = 3; s <= 15; s++) cnt[s] = 8;
  cnt[16] = 2;
  cnt[17] = 2;
  for (const c of state.hands[seat]) {
    const s = getDdzStrength(c.rank);
    if (cnt[s] > 0) cnt[s]--;
  }
  for (let p = 0; p < 4; p++) {
    const played = state.memory.playedBySeat[p];
    if (!played) continue;
    for (const c of played) {
      const s = getDdzStrength(c.rank);
      if (cnt[s] > 0) cnt[s]--;
    }
  }
  return cnt;
}

/**
 * Check if `combo` is unbeatable by any card still unseen (public card-counting).
 */
export function isUnbeatableByUnseen(combo: DdzCombo, unseen: Int8Array): boolean {
  if (combo.type === 'rocket') return true;
  const fourJokerPossible = unseen[16] >= 2 && unseen[17] >= 2;
  if (fourJokerPossible) return false;

  if (combo.bombPower > 0) {
    // Higher bomb length or same length with higher rank
    for (let s = 3; s <= 15; s++) {
      if (unseen[s] > combo.cardCount) return false;
      if (unseen[s] === combo.cardCount && s > combo.mainValue) return false;
    }
    return true;
  }

  // Non-bomb: any unseen 4+ bomb can beat it
  for (let s = 3; s <= 15; s++) {
    if (unseen[s] >= 4) return false;
  }

  const need =
    combo.type === 'single'
      ? 1
      : combo.type === 'pair'
        ? 2
        : combo.type === 'triple'
          ? 3
          : 0;
  if (need === 0) return false;
  for (let s = combo.mainValue + 1; s <= 17; s++) {
    if (unseen[s] >= need) return false;
  }
  return true;
}

/**
 * Standard 4-player 2-deck bidding score (calibrated for 25-card hand).
 */
export function chooseStandardDdzBid(
  state: DouDizhuState,
  seat: number,
  legalMoves: GameMove[],
  thresholds: [number, number, number] = [10, 14, 18],
): GameMove {
  const hand = state.hands[seat];
  const cnt = strengthCounts(hand);
  let p = cnt[17] * 4 + cnt[16] * 3 + cnt[15] * 2 + cnt[14] * 1;
  if (cnt[16] >= 2 && cnt[17] >= 2) p += 6;
  for (let s = 3; s <= 15; s++) {
    if (cnt[s] >= 4) p += 3 + (cnt[s] - 4) * 2;
  }
  const want = p >= thresholds[2] ? 3 : p >= thresholds[1] ? 2 : p >= thresholds[0] ? 1 : 0;
  const pick = legalMoves.find((m) => Number(m.meta?.bid ?? 0) === want);
  return pick ?? legalMoves[0];
}

/**
 * Check if playing `move` breaks an intact set (pair/triple/bomb) in `handCounts`.
 */
export function breaksSet(handCnt: Int8Array, moveCards: readonly Card[]): boolean {
  const used = strengthCounts(moveCards);
  for (let s = 3; s <= 17; s++) {
    if (used[s] > 0 && handCnt[s] >= 2 && used[s] < handCnt[s]) return true;
  }
  return false;
}

/**
 * Check if playing `move` burns a 2 or Joker as an accessory wing on a smaller body.
 */
export function burnsControlAsAccessory(moveCards: readonly Card[]): boolean {
  const used = strengthCounts(moveCards);
  let hasSmallBody = false;
  for (let s = 3; s <= 14; s++) {
    if (used[s] >= 3) {
      hasSmallBody = true;
      break;
    }
  }
  if (!hasSmallBody) return false;
  for (let s = 15; s <= 17; s++) {
    if (used[s] > 0 && used[s] < 3) return true;
  }
  return false;
}

/**
 * Strictly fair determinization of the 3 unseen hands in 4-player Dou Dizhu,
 * honoring publicly revealed bottom cards still held by the Landlord!
 */
export function sampleFairDdzWorld(
  state: DouDizhuState,
  seat: number,
  rng: () => number,
): DouDizhuState {
  const knownIds = new Set<string>(state.hands[seat].map((c) => c.id));
  for (const id of state.memory.playedCardIds) knownIds.add(id);

  const counts = getPublicCounts(state);
  const landlord = state.landlordSeat;
  const hands: Card[][] = [[], [], [], []];
  hands[seat] = state.hands[seat].slice();

  // Assign publicly known remaining landlord bottom cards to landlord if seat !== landlord
  const forcedLandlord: Card[] = [];
  if (landlord !== null && landlord !== seat && state.bottomCardsRevealed) {
    for (const c of remainingLandlordCards(state)) {
      if (!knownIds.has(c.id) && forcedLandlord.length < counts[landlord]) {
        forcedLandlord.push(c);
        knownIds.add(c.id);
      }
    }
  }

  const pool = createDeck(2).filter((c) => !knownIds.has(c.id));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  let off = 0;
  for (let s = 0; s < 4; s++) {
    if (s === seat) continue;
    if (s === landlord) {
      const need = Math.max(0, counts[s] - forcedLandlord.length);
      hands[s] = [...forcedLandlord, ...pool.slice(off, off + need)];
      off += need;
    } else {
      hands[s] = pool.slice(off, off + counts[s]);
      off += counts[s];
    }
  }

  return {
    ...state,
    hands,
  };
}

/**
 * Memoized exact min-turns decomposition on a 2-deck strength count vector (3..17).
 * Falls back to fast structural estimator for > 20 cards or when expansion budget expires.
 */
const minMovesCache = new Map<string, number>();
const MAX_MIN_MOVES_CACHE = 8192;

function packKey(cnt: Int8Array): string {
  let s = '';
  for (let r = 3; r <= 17; r++) s += cnt[r];
  return s;
}

export function minMovesCounts(cnt: Int8Array, cardTotal?: number): number {
  let total = cardTotal ?? 0;
  if (cardTotal === undefined) {
    for (let r = 3; r <= 17; r++) total += cnt[r];
  }
  if (total === 0) return 0;

  const key = packKey(cnt);
  const cached = minMovesCache.get(key);
  if (cached !== undefined) return cached;

  if (total > 18) {
    const est = greedyMinMoves(cnt);
    if (minMovesCache.size > MAX_MIN_MOVES_CACHE) minMovesCache.clear();
    minMovesCache.set(key, est);
    return est;
  }

  const budget = { left: 450 };
  const ans = decomposeExact(cnt, total, budget);
  if (minMovesCache.size > MAX_MIN_MOVES_CACHE) minMovesCache.clear();
  minMovesCache.set(key, ans);
  return ans;
}

function greedyMinMoves(cnt0: Int8Array): number {
  const cnt = cnt0.slice();
  let turns = 0;

  // Rocket
  if (cnt[16] >= 2 && cnt[17] >= 2) {
    cnt[16] -= 2;
    cnt[17] -= 2;
    turns++;
  }
  // Bombs
  for (let r = 3; r <= 15; r++) {
    if (cnt[r] >= 4) {
      cnt[r] = 0;
      turns++;
    }
  }
  // Airplanes
  let absorbed = 0;
  for (let r = 3; r <= 13; ) {
    if (cnt[r] === 3 && cnt[r + 1] === 3) {
      let e = r + 1;
      while (e + 1 <= 14 && cnt[e + 1] === 3) e++;
      for (let x = r; x <= e; x++) cnt[x] = 0;
      turns++;
      absorbed += e - r + 1;
      r = e + 1;
    } else {
      r++;
    }
  }
  // Pair chains
  for (let r = 3; r <= 12; ) {
    if (cnt[r] >= 2 && cnt[r + 1] >= 2 && cnt[r + 2] >= 2) {
      let e = r + 2;
      while (e + 1 <= 14 && cnt[e + 1] >= 2) e++;
      for (let x = r; x <= e; x++) cnt[x] -= 2;
      turns++;
      r = e + 1;
    } else {
      r++;
    }
  }
  // Straights
  let found = true;
  while (found) {
    found = false;
    for (let s = 3; s <= 10; s++) {
      let e = s;
      while (e <= 14 && cnt[e] >= 1) e++;
      if (e - s >= 5) {
        let singles = 0;
        for (let x = s; x < e; x++) if (cnt[x] === 1) singles++;
        if (singles >= 2) {
          for (let x = s; x < e; x++) cnt[x]--;
          turns++;
          found = true;
          break;
        }
      }
    }
  }
  // Triples, pairs, singles
  let triples = 0;
  let pairs = 0;
  let singles = 0;
  for (let r = 3; r <= 17; r++) {
    if (cnt[r] === 3) triples++;
    else if (cnt[r] === 2) pairs++;
    else if (cnt[r] === 1) singles++;
  }
  const abs = Math.min(triples + absorbed, singles + pairs);
  return turns + triples + Math.max(0, singles + pairs - abs);
}

function decomposeExact(cnt: Int8Array, total: number, budget: { left: number }): number {
  if (total === 0) return 0;
  const key = packKey(cnt);
  const cached = minMovesCache.get(key);
  if (cached !== undefined) return cached;
  if (budget.left-- <= 0) return greedyMinMoves(cnt);

  // Branch on lowest rank present (canonical ordering avoids duplicate permutations)
  let lo = 3;
  while (lo <= 17 && cnt[lo] === 0) lo++;
  if (lo > 17) return 0;

  let best = greedyMinMoves(cnt);
  if (best <= 1) return best;

  const trySub = (subFn: () => number, restoreFn: () => void) => {
    const used = subFn();
    const res = 1 + decomposeExact(cnt, total - used, budget);
    restoreFn();
    if (res < best) best = res;
  };

  // 1. Whole rank group (single/pair/triple/bomb)
  const k = cnt[lo];
  trySub(
    () => { cnt[lo] = 0; return k; },
    () => { cnt[lo] = k; },
  );

  // 2. Rocket if lo is SJ and 4 jokers held
  if (lo === 16 && cnt[16] === 2 && cnt[17] === 2) {
    trySub(
      () => { cnt[16] = 0; cnt[17] = 0; return 4; },
      () => { cnt[16] = 2; cnt[17] = 2; },
    );
  }

  // 3. Straight starting at lo
  if (lo <= 10) {
    let maxE = lo;
    while (maxE <= 14 && cnt[maxE] >= 1) maxE++;
    for (let e = lo + 4; e < maxE; e++) {
      const len = e - lo + 1;
      trySub(
        () => { for (let x = lo; x <= e; x++) cnt[x]--; return len; },
        () => { for (let x = lo; x <= e; x++) cnt[x]++; },
      );
    }
  }

  // 4. Double straight starting at lo
  if (lo <= 12 && cnt[lo] >= 2) {
    let maxE = lo;
    while (maxE <= 14 && cnt[maxE] >= 2) maxE++;
    for (let e = lo + 2; e < maxE; e++) {
      const len = (e - lo + 1) * 2;
      trySub(
        () => { for (let x = lo; x <= e; x++) cnt[x] -= 2; return len; },
        () => { for (let x = lo; x <= e; x++) cnt[x] += 2; },
      );
    }
  }

  // 5. Triple + cheapest single or pair wing
  if (lo <= 15 && cnt[lo] >= 3) {
    // Cheapest single wing
    for (let w = 3; w <= 17; w++) {
      if (w !== lo && cnt[w] === 1) {
        trySub(
          () => { cnt[lo] -= 3; cnt[w] -= 1; return 4; },
          () => { cnt[lo] += 3; cnt[w] += 1; },
        );
        break;
      }
    }
    // Cheapest pair wing
    for (let w = 3; w <= 17; w++) {
      if (w !== lo && cnt[w] === 2) {
        trySub(
          () => { cnt[lo] -= 3; cnt[w] -= 2; return 5; },
          () => { cnt[lo] += 3; cnt[w] += 2; },
        );
        break;
      }
    }
  }

  // 6. Airplane starting at lo
  if (lo <= 13 && cnt[lo] >= 3) {
    let maxE = lo;
    while (maxE <= 14 && cnt[maxE] >= 3) maxE++;
    for (let e = lo + 1; e < maxE; e++) {
      const units = e - lo + 1;
      trySub(
        () => { for (let x = lo; x <= e; x++) cnt[x] -= 3; return units * 3; },
        () => { for (let x = lo; x <= e; x++) cnt[x] += 3; },
      );
    }
  }

  return best;
}

export function fastHandTurns(hand: readonly Card[]): number {
  return estimateDdzTurns(hand);
}

import { Card, Rank, Suit } from './types';

const NORMAL_SUITS: Suit[] = ['spade', 'heart', 'club', 'diamond'];
const NORMAL_RANKS: Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

let entropyCounter = 0;

/** MurmurHash3 / SplitMix32 finalizer avalanche for high-quality 32-bit mixing. */
function fmix32(h: number): number {
  let x = h >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

/**
 * Generates a fresh 32-bit runtime seed explicitly anchored to the current wall-clock
 * timestamp (`Date.now()`), sub-millisecond monotonic clock (`performance.now()`),
 * a monotonically advancing invocation counter, and OS cryptographic randomness
 * (`crypto.getRandomValues` when available). Never deterministic at build time.
 */
export function runtimeRandomSeed(): number {
  const nowMs = Date.now();
  const loTime = nowMs >>> 0;
  const hiTime = Math.floor(nowMs / 0x100000000) >>> 0;
  const hrMicros =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? Math.floor(performance.now() * 1000) >>> 0
      : 0;
  entropyCounter = (entropyCounter + 1) >>> 0;

  let mix = fmix32(loTime ^ Math.imul(hiTime ^ 0x9e3779b9, 0x85ebca6b));
  mix = fmix32(mix ^ hrMicros ^ Math.imul(entropyCounter, 0x9e3779b9));

  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    mix = fmix32(mix ^ buf[0]);
  }
  return mix >>> 0;
}

/**
 * Unbiased 32-bit runtime unsigned integer mixing OS CSPRNG (`crypto.getRandomValues`)
 * with live current-time entropy (`Date.now()` + `performance.now()` + counter).
 */
export function runtimeRandomUint32(): number {
  const timeMix = runtimeRandomSeed();
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    return (buf[0] ^ timeMix) >>> 0;
  }
  return timeMix;
}

/**
 * Uniform runtime floating-point random number in [0, 1), explicitly seeded from
 * current live wall-clock time + CSPRNG entropy (never compile-time fixed).
 */
export function runtimeRandom(): number {
  return runtimeRandomUint32() / 4294967296;
}

/**
 * Creates 1 or 2 standard 54-card decks (52 suit cards + Small Joker + Big Joker).
 */
export function createDeck(deckCount: 1 | 2): Card[] {
  const cards: Card[] = [];
  for (let d = 0; d < deckCount; d++) {
    for (const suit of NORMAL_SUITS) {
      for (const rank of NORMAL_RANKS) {
        cards.push({
          id: `d${d}-${suit}-${rank}`,
          deckIndex: d,
          suit,
          rank,
        });
      }
    }
    cards.push({ id: `d${d}-joker-15`, deckIndex: d, suit: 'joker', rank: 15 });
    cards.push({ id: `d${d}-joker-16`, deckIndex: d, suit: 'joker', rank: 16 });
  }
  return cards;
}

/**
 * Cryptographically strong, current-time-mixed unbiased uniform integer in [0, maxExclusive).
 * Uses rejection sampling to completely eliminate modulo bias (绝对随机洗牌).
 */
export function cryptoRandomInt(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  const maxUint32 = 0xffffffff;
  const limit = maxUint32 - ((maxUint32 + 1) % maxExclusive);
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const value = runtimeRandomUint32();
    if (value <= limit) {
      return value % maxExclusive;
    }
  }
}

/**
 * Unbiased Fisher-Yates shuffle backed by current-time + CSPRNG entropy.
 * Every permutation of n items has strictly equal probability 1/n!.
 */
export function cryptoShuffle<T>(items: readonly T[]): T[] {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = cryptoRandomInt(i + 1);
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return result;
}

/**
 * Fast Mulberry32 PRNG. When `seed` is omitted (live runtime play), automatically
 * seeds from live current wall-clock time + CSPRNG (`runtimeRandomSeed()`).
 * When an explicit `seed` is supplied (unit tests / reproducible benchmarks),
 * remains strictly deterministic.
 */
export function createFastRng(seed?: number): () => number {
  let s = (seed !== undefined ? seed : runtimeRandomSeed()) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Fresh runtime PRNG explicitly seeded from current wall-clock time + CSPRNG.
 */
export function createRuntimeRng(): () => number {
  return createFastRng(runtimeRandomSeed());
}

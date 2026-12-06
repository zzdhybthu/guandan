import { Card, Rank, Suit } from './types';

const NORMAL_SUITS: Suit[] = ['spade', 'heart', 'club', 'diamond'];
const NORMAL_RANKS: Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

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
 * Cryptographically strong unbiased uniform integer in [0, maxExclusive).
 * Uses Web Crypto API `crypto.getRandomValues` + rejection sampling to completely
 * eliminate modulo bias (绝对随机洗牌).
 */
export function cryptoRandomInt(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  const maxUint32 = 0xffffffff;
  const limit = maxUint32 - ((maxUint32 + 1) % maxExclusive);
  const buf = new Uint32Array(1);
  // eslint-disable-next-line no-constant-condition
  while (true) {
    globalThis.crypto.getRandomValues(buf);
    const value = buf[0];
    if (value <= limit) {
      return value % maxExclusive;
    }
  }
}

/**
 * Unbiased Fisher-Yates shuffle backed by CSPRNG (`crypto.getRandomValues`).
 * Every permutation of n cards has strictly equal probability 1/n!.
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
 * Fast seeded PRNG (Mulberry32) used ONLY inside AI determinization sampling
 * when generating consistent hidden-hand worlds from remaining unseen cards
 * (never used for actual game dealing!).
 */
export function createFastRng(seed?: number): () => number {
  let s = seed ?? cryptoRandomInt(0x7fffffff);
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

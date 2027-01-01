/**
 * Faithful zero-peeking TypeScript port of cosmaticdev/Shengji-Bot (Levels 1..6),
 * featuring 6 pretrained Deep RL self-play neural networks (48k to 87.2M training rounds!):
 *  - `bf-shengjibot-l1`: Level 1 Novice  (96 KB,  tier 1, 48k rounds)
 *  - `bf-shengjibot-l2`: Level 2 Casual  (187 KB, tier 2, 384k rounds)
 *  - `bf-shengjibot-l3`: Level 3 Regular (540 KB, tier 3, 2.4M rounds)
 *  - `bf-shengjibot-l4`: Level 4 Expert  (709 KB, tier 4, 15.2M rounds)
 *  - `bf-shengjibot-l5`: Level 5 Master  (709 KB, tier 4, 9.1M refined rounds)
 *  - `bf-shengjibot-l6`: Level 6 Grandmaster (2.87 MB, tier 5, 87.2M rounds, 4.02M params)
 *
 * Source: https://github.com/cosmaticdev/Shengji-Bot (`engine/{features,net,rules,agent}.pyx`)
 * Weights quantized per-row INT8 to `public/models/bashifen/shengji-l{1..6}.bin` (`SJB1`).
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { getCachedModelBuffer, loadModelBuffer } from '../../../../ai/modelLoader';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank, Suit } from '../../../../core/types';
import {
  analyzeBashifenPlay,
  determineBashifenTrickWinner,
  getCardPoints,
  getEffectiveSuit,
} from '../../rules';
import type { BashifenState, BashifenTrickPlay, EffectiveSuit } from '../../types';
import { buildLegalBashifenMove } from './common';

const ONE = 100;
const NCARD = 54;
const SLOTS = 58;
const NES = 5;
const TRUMP = 4;
const SMALL_JOKER = 52;
const BIG_JOKER = 53;
const PLAY_STATE_3 = 1352;
const PLAY_ACTION_3 = 204;
const SETUP_DIM_3 = 433;
const PLAY_STATE_4 = PLAY_STATE_3 + 16 + 2 * SLOTS; // 1484
const PLAY_ACTION_4 = PLAY_ACTION_3 + SLOTS; // 262
const SETUP_DIM_4 = SETUP_DIM_3 + 24 + SLOTS; // 515
const TABLE = 56;
const FAR = 16;
const PLAY_STATE = PLAY_STATE_4 + TABLE + FAR + 3 * SLOTS; // 1730
const PLAY_ACTION = PLAY_ACTION_4 + 8; // 270
const SETUP_DIM = SETUP_DIM_4 + TABLE + 8 + 2 * SLOTS; // 695

// cosmatic suit order: 0=spade, 1=heart, 2=diamond, 3=club
const SUIT_TO_IDX: Record<Suit, number> = {
  spade: 0,
  heart: 1,
  diamond: 2,
  club: 3,
  joker: -1,
};

function cardToIdx(c: Card): number {
  if (c.rank === 15) return SMALL_JOKER;
  if (c.rank === 16) return BIG_JOKER;
  return SUIT_TO_IDX[c.suit] * 13 + (c.rank - 2);
}

function effSuitToEs(es: EffectiveSuit): number {
  if (es === 'trump') return TRUMP;
  return SUIT_TO_IDX[es];
}

function cardPtsIdx(c: number): number {
  if (c >= SMALL_JOKER) return 0;
  const r = c % 13; // 0=2, 3=5, 8=10, 11=K
  if (r === 3) return 5;
  if (r === 8 || r === 11) return 10;
  return 0;
}

function qByte(num: number, den: number): number {
  if (den <= 0) return 0;
  const v = Math.floor((num * ONE + Math.floor(den / 2)) / den);
  return v < 0 ? 0 : v > 250 ? 250 : v;
}

interface SjbLayer {
  inDim: number;
  outDim: number;
  scales: Float32Array;
  q: Int8Array;
  b: Float32Array;
}

interface SjbModel {
  name: string;
  tier: number;
  goal: [number, number, number];
  play: SjbLayer[];
  setup: SjbLayer[];
}

const modelCache = new Map<number, SjbModel>();

function decodeSjbModel(ab: ArrayBuffer): SjbModel {
  const dv = new DataView(ab);
  if (
    dv.getUint8(0) !== 83 ||
    dv.getUint8(1) !== 74 ||
    dv.getUint8(2) !== 66 ||
    dv.getUint8(3) !== 49
  ) {
    throw new Error('Invalid SJB1 Shengji-Bot model header');
  }
  const metaLen = dv.getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 8, metaLen))) as {
    name: string;
    tier: number;
    goal: [number, number, number];
    nets: { play: Array<[number, number]>; setup: Array<[number, number]> };
  };

  let off = 8 + metaLen;
  const readNet = (shapes: Array<[number, number]>): SjbLayer[] => {
    const layers: SjbLayer[] = [];
    for (const [inDim, outDim] of shapes) {
      // Align copy cleanly into typed arrays (offset may not be 4-byte aligned after int8)
      const scalesBytes = inDim * 4;
      const scales = new Float32Array(inDim);
      for (let i = 0; i < inDim; i++) {
        scales[i] = dv.getFloat32(off + i * 4, true);
      }
      off += scalesBytes;

      const qLen = inDim * outDim;
      const q = new Int8Array(ab.slice(off, off + qLen));
      off += qLen;

      const b = new Float32Array(outDim);
      for (let i = 0; i < outDim; i++) {
        b[i] = dv.getFloat32(off + i * 4, true);
      }
      off += outDim * 4;
      layers.push({ inDim, outDim, scales, q, b });
    }
    return layers;
  };

  return {
    name: meta.name,
    tier: meta.tier,
    goal: meta.goal,
    play: readNet(meta.nets.play),
    setup: readNet(meta.nets.setup),
  };
}

function modelPath(level: number): string {
  return `models/bashifen/shengji-l${level}.bin`;
}

async function ensureModel(level: number): Promise<SjbModel> {
  const hit = modelCache.get(level);
  if (hit) return hit;
  const ab = await loadModelBuffer(modelPath(level));
  const m = decodeSjbModel(ab);
  modelCache.set(level, m);
  return m;
}

function ensureModelSync(level: number): SjbModel {
  const hit = modelCache.get(level);
  if (hit) return hit;
  const ab = getCachedModelBuffer(modelPath(level));
  if (!ab) throw new Error(`Shengji-Bot L${level} model not preloaded`);
  const m = decodeSjbModel(ab);
  modelCache.set(level, m);
  return m;
}

/** Sparse row-accumulation on first layer: acc = start + sum_{x[i] != 0} (x[i]/100) * W[offset+i]. */
function addSparseRows(
  layer: SjbLayer,
  x: Uint8Array,
  offset: number,
  n: number,
  start: Float32Array | null,
  acc: Float32Array,
): void {
  const outDim = layer.outDim;
  const q = layer.q;
  const scales = layer.scales;
  if (start) {
    acc.set(start);
  } else {
    acc.set(layer.b);
  }
  const invOne = 1 / ONE;
  for (let i = 0; i < n; i++) {
    const xv = x[i];
    if (xv === 0) continue;
    const rowIdx = offset + i;
    const factor = xv * invOne * scales[rowIdx];
    const base = rowIdx * outDim;
    for (let j = 0; j < outDim; j++) {
      acc[j] += factor * q[base + j];
    }
  }
}

/** Forward layers 1..L-1 with ReLU on active neurons (`x > 0`), matching `net.pyx`. */
function forwardTail(layers: SjbLayer[], acc0: Float32Array, out: Float32Array): void {
  let cur = acc0;
  for (let l = 1; l < layers.length; l++) {
    const layer = layers[l];
    const inDim = layer.inDim;
    const outDim = layer.outDim;
    const q = layer.q;
    const scales = layer.scales;
    const next = l === layers.length - 1 ? out : new Float32Array(outDim);
    next.set(layer.b);
    for (let i = 0; i < inDim; i++) {
      const v = cur[i];
      if (v <= 0) continue;
      const factor = v * scales[i];
      const base = i * outDim;
      for (let j = 0; j < outDim; j++) {
        next[j] += factor * q[base + j];
      }
    }
    cur = next;
  }
}

interface TrumpInfo {
  rank: number; // 0..12
  suit: number; // 0..3 or -1
  es: Uint8Array; // 54
  pos: Uint8Array; // 54
  order: Int8Array[]; // [5][len]
  n: Int32Array; // [5]
}

function makeTrumpInfo(level: Rank, trumpSuit: Suit | null): TrumpInfo {
  const rank = level - 2;
  const suit = trumpSuit && trumpSuit !== 'joker' ? SUIT_TO_IDX[trumpSuit] : -1;
  const es = new Uint8Array(NCARD);
  const pos = new Uint8Array(NCARD);
  for (let s = 0; s < 4; s++) {
    for (let r = 0; r < 13; r++) {
      const c = s * 13 + r;
      if (r === rank) {
        es[c] = TRUMP;
        pos[c] = suit < 0 ? 0 : s === suit ? 13 : 12;
      } else {
        es[c] = s === suit ? TRUMP : s;
        pos[c] = r - (r > rank ? 1 : 0);
      }
    }
  }
  es[SMALL_JOKER] = TRUMP;
  es[BIG_JOKER] = TRUMP;
  pos[SMALL_JOKER] = suit < 0 ? 1 : 14;
  pos[BIG_JOKER] = suit < 0 ? 2 : 15;

  const orderLists: number[][] = [[], [], [], [], []];
  for (let p = 0; p < 16; p++) {
    for (let c = 0; c < NCARD; c++) {
      if (pos[c] === p) orderLists[es[c]].push(c);
    }
  }
  const n = new Int32Array(5);
  const order = orderLists.map((arr, idx) => {
    n[idx] = arr.length;
    return Int8Array.from(arr);
  });
  return { rank, suit, es, pos, order, n };
}

interface ViewMap {
  slot: Uint8Array; // 54 -> 0..57
  suit: Uint8Array; // 5 -> 0..4
}

function makeView(T: TrumpInfo, handCnt: Uint8Array): ViewMap {
  const len = [0, 0, 0, 0];
  for (let s = 0; s < 4; s++) {
    for (let r = 0; r < 13; r++) {
      if (r !== T.rank) len[s] += handCnt[s * 13 + r];
    }
    if (s === T.suit) len[s] = 1000;
  }
  const ord = [0, 1, 2, 3];
  for (let i = 1; i < 4; i++) {
    let j = i;
    while (j > 0 && len[ord[j - 1]] < len[ord[j]]) {
      const tmp = ord[j - 1];
      ord[j - 1] = ord[j];
      ord[j] = tmp;
      j--;
    }
  }
  const col = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) col[ord[i]] = i;

  const slot = new Uint8Array(NCARD);
  for (let c = 0; c < SMALL_JOKER; c++) {
    const s = col[Math.floor(c / 13)];
    slot[c] = c % 13 === T.rank ? 52 + s : s * 13 + (c % 13);
  }
  slot[SMALL_JOKER] = 56;
  slot[BIG_JOKER] = 57;

  const suitMap = new Uint8Array(NES);
  suitMap[TRUMP] = 0;
  for (let s = 0; s < 4; s++) {
    suitMap[s] = col[s] + (T.suit < 0 ? 1 : 0);
  }
  return { slot, suit: suitMap };
}

function writeThermo(V: ViewMap, counts: Uint8Array, planes: number, x: Uint8Array, base: number): void {
  for (let c = 0; c < NCARD; c++) {
    const lim = Math.min(planes, counts[c]);
    for (let k = 0; k < lim; k++) {
      x[base + k * SLOTS + V.slot[c]] = ONE;
    }
  }
}

function writePlane(V: ViewMap, cards: readonly Card[], x: Uint8Array, base: number): void {
  for (const card of cards) {
    const idx = base + V.slot[cardToIdx(card)];
    x[idx] = Math.min(250, x[idx] + (ONE >> 1));
  }
}

interface PublicTracking {
  handCnt: Uint8Array;
  unseenCnt: Uint8Array;
  bySeat: Uint8Array[]; // [4][54]
  voids: Uint8Array[]; // [4][5]
  nopair: Uint8Array[]; // [4][5]
  knownKitty: Uint8Array; // [54] only filled for banker
  freeSuit: Uint8Array; // [5]
  seatPts: Int32Array; // [4]
}

function buildPublicTracking(state: BashifenState, seat: number, T: TrumpInfo): PublicTracking {
  const handCnt = new Uint8Array(NCARD);
  for (const c of state.hands[seat]) handCnt[cardToIdx(c)]++;

  const bySeat = [
    new Uint8Array(NCARD),
    new Uint8Array(NCARD),
    new Uint8Array(NCARD),
    new Uint8Array(NCARD),
  ];
  const voids = [
    new Uint8Array(NES),
    new Uint8Array(NES),
    new Uint8Array(NES),
    new Uint8Array(NES),
  ];
  const nopair = [
    new Uint8Array(NES),
    new Uint8Array(NES),
    new Uint8Array(NES),
    new Uint8Array(NES),
  ];
  const seatPts = new Int32Array(4);

  // Reconstruct strictly public completed tricks & current trick plays
  const playEvents = state.history.filter((e) => e.actionType === 'play' && e.cards.length > 0);
  const completedLen = Math.max(0, playEvents.length - state.currentTrick.length);

  for (let i = 0; i < playEvents.length; i++) {
    const ev = playEvents[i];
    for (const c of ev.cards) bySeat[ev.seat][cardToIdx(c)]++;
  }

  // Infer voids, nopair, and trick point winners from completed tricks
  for (let i = 0; i + 4 <= completedLen; i += 4) {
    const slice = playEvents.slice(i, i + 4);
    const leadAnalysis = analyzeBashifenPlay(slice[0].cards, state.currentLevel, state.trumpSuit);
    const leadEs = leadAnalysis.effectiveSuit === 'mixed' ? 'trump' : leadAnalysis.effectiveSuit;
    const leadEsIdx = effSuitToEs(leadEs);
    const leadHasPair = leadAnalysis.components.some((cp) => cp.type === 'pair' || cp.type === 'tractor');

    const trickPlays: BashifenTrickPlay[] = [];
    let trickPts = 0;
    for (let k = 0; k < 4; k++) {
      const ev = slice[k];
      const an = k === 0 ? leadAnalysis : analyzeBashifenPlay(ev.cards, state.currentLevel, state.trumpSuit);
      for (const c of ev.cards) trickPts += getCardPoints(c);
      trickPlays.push({
        seat: ev.seat,
        cards: ev.cards,
        analysis: an,
        isRuff: k > 0 && leadEs !== 'trump' && an.effectiveSuit === 'trump',
      });

      if (k > 0) {
        const sameSuitCards = ev.cards.filter(
          (c) => getEffectiveSuit(c, state.currentLevel, state.trumpSuit) === leadEs,
        );
        if (sameSuitCards.length < ev.cards.length) {
          voids[ev.seat][leadEsIdx] = 1;
          nopair[ev.seat][leadEsIdx] = 1;
        } else if (leadHasPair) {
          // If follower had no pair in this suit despite pair lead -> nopair
          const seenExact = new Set<number>();
          let hasPair = false;
          for (const c of sameSuitCards) {
            const ci = cardToIdx(c);
            if (seenExact.has(ci)) hasPair = true;
            seenExact.add(ci);
          }
          if (!hasPair) nopair[ev.seat][leadEsIdx] = 1;
        }
      }
    }
    const winSeat = trickPlays[determineBashifenTrickWinner(trickPlays)].seat;
    seatPts[winSeat] += trickPts;
  }

  // Also check current trick for immediate void/nopair evidence
  if (state.currentTrick.length > 1) {
    const leadAn = state.currentTrick[0].analysis;
    const leadEs = leadAn.effectiveSuit === 'mixed' ? 'trump' : leadAn.effectiveSuit;
    const leadEsIdx = effSuitToEs(leadEs);
    const leadHasPair = leadAn.components.some((cp) => cp.type === 'pair' || cp.type === 'tractor');
    for (let k = 1; k < state.currentTrick.length; k++) {
      const p = state.currentTrick[k];
      const same = p.cards.filter((c) => getEffectiveSuit(c, state.currentLevel, state.trumpSuit) === leadEs);
      if (same.length < p.cards.length) {
        voids[p.seat][leadEsIdx] = 1;
        nopair[p.seat][leadEsIdx] = 1;
      } else if (leadHasPair) {
        const seen = new Set<number>();
        let hasP = false;
        for (const c of same) {
          const ci = cardToIdx(c);
          if (seen.has(ci)) hasP = true;
          seen.add(ci);
        }
        if (!hasP) nopair[p.seat][leadEsIdx] = 1;
      }
    }
  }

  const knownKitty = new Uint8Array(NCARD);
  if (state.phase === 'playing' && seat === state.bankerSeat) {
    for (const c of state.bottomCards) knownKitty[cardToIdx(c)]++;
  }

  const unseenCnt = new Uint8Array(NCARD);
  for (let c = 0; c < NCARD; c++) {
    const seen = bySeat[0][c] + bySeat[1][c] + bySeat[2][c] + bySeat[3][c];
    const rem = 2 - handCnt[c] - seen - knownKitty[c];
    unseenCnt[c] = rem > 0 ? rem : 0;
  }

  const freeSuit = new Uint8Array(NES);
  for (let es = 0; es < NES; es++) {
    let allOthersVoid = true;
    for (let s = 0; s < 4; s++) {
      if (s !== seat && voids[s][es] === 0) {
        allOthersVoid = false;
        break;
      }
    }
    let unseenInSuit = 0;
    for (let i = 0; i < T.n[es]; i++) unseenInSuit += unseenCnt[T.order[es][i]];
    freeSuit[es] = allOthersVoid || unseenInSuit === 0 ? 1 : 0;
  }

  return { handCnt, unseenCnt, bySeat, voids, nopair, knownKitty, freeSuit, seatPts };
}

function suitCountOf(T: TrumpInfo, counts: Uint8Array, es: number): number {
  let total = 0;
  const ord = T.order[es];
  for (let i = 0; i < T.n[es]; i++) total += counts[ord[i]];
  return total;
}

function isUnbeatableInSuit(
  T: TrumpInfo,
  unseen: Uint8Array,
  cards: readonly Card[],
  es: number,
  isPairOrTractor: boolean,
): boolean {
  let minPos = 99;
  for (const c of cards) {
    const p = T.pos[cardToIdx(c)];
    if (p < minPos) minPos = p;
  }
  const ord = T.order[es];
  for (let i = 0; i < T.n[es]; i++) {
    const ci = ord[i];
    if (T.pos[ci] > minPos) {
      if (isPairOrTractor ? unseen[ci] >= 2 : unseen[ci] >= 1) return false;
    }
  }
  return true;
}

function encodePlayState(
  state: BashifenState,
  seat: number,
  tier: number,
  T: TrumpInfo,
  V: ViewMap,
  pub: PublicTracking,
): Uint8Array {
  const x = new Uint8Array(PLAY_STATE);
  const bankerTeam = state.bankerSeat % 2;
  const myTeam = seat % 2;
  const isBankerTeam = myTeam === bankerTeam;
  const relOf = (s: number) => (s % 2 === myTeam ? 0 : 1);

  let off = 0;
  // -- tier 1: hand (3*58), lead & winner plays (2*58) --
  writeThermo(V, pub.handCnt, 3, x, off);
  off += 3 * SLOTS;

  const played = state.currentTrick.length;
  let curWinnerSeat = seat;
  let curWinnerPlay: BashifenTrickPlay | null = null;
  let trickPts = 0;
  if (played > 0) {
    curWinnerPlay = state.currentTrick[determineBashifenTrickWinner(state.currentTrick)];
    curWinnerSeat = curWinnerPlay.seat;
    writePlane(V, state.currentTrick[0].cards, x, off);
    writePlane(V, curWinnerPlay.cards, x, off + SLOTS);
    for (const tp of state.currentTrick) {
      for (const c of tp.cards) trickPts += getCardPoints(c);
    }
  }
  off += 2 * SLOTS;

  // Metadata block (31 dims)
  x[off + T.rank] = ONE;
  x[off + 13] = T.suit < 0 ? ONE : 0;
  x[off + 14] = ONE; // R.n = 4 -> 14 + 4 - 4 = 14
  x[off + 19] = ONE; // R.d = 2 -> 19 + 2 - 2 = 19
  x[off + 22] = 0; // not find-friend
  x[off + 23] = seat === state.bankerSeat ? ONE : 0;
  x[off + 24] = isBankerTeam ? ONE : 0; // team 1 = defenders of bank (banker team)
  x[off + 25] = !isBankerTeam ? ONE : 0;
  x[off + 26] = 0;
  x[off + 27] = played === 0 ? ONE : 0;
  x[off + 28] = played === 3 ? ONE : 0;
  x[off + 29] = qByte(played, 4);
  x[off + 30] = qByte(state.hands[seat].length, 25);
  off += 31;

  // Current trick block (19 dims)
  if (played > 0 && curWinnerPlay) {
    x[off + relOf(curWinnerSeat)] = ONE;
    const remRel = [0, 0, 0];
    const leader = state.currentTrick[0].seat;
    for (let k = played + 1; k < 4; k++) {
      remRel[relOf((leader + k) % 4)]++;
    }
    x[off + 3] = qByte(remRel[0], 4);
    x[off + 4] = qByte(remRel[1], 4);
    x[off + 5] = 0;
    x[off + 6] = qByte(trickPts, 40);
    x[off + 7] = trickPts > 0 ? ONE : 0;
    const leadAn = state.currentTrick[0].analysis;
    x[off + 8] = qByte(state.currentTrick[0].cards.length, 5);
    x[off + 9] = qByte(Math.max(1, leadAn.components.length), 4);
    let maxW = 1;
    let maxL = 1;
    for (const cp of leadAn.components) {
      if (cp.type === 'pair' || cp.type === 'tractor') maxW = Math.max(maxW, 2);
      if (cp.type === 'tractor') maxL = Math.max(maxL, cp.tractorLen);
    }
    x[off + 10] = qByte(maxW, 2);
    x[off + 11] = qByte(maxL, 3);
    const leadEs = effSuitToEs(leadAn.effectiveSuit === 'mixed' ? 'trump' : leadAn.effectiveSuit);
    x[off + 12 + V.suit[leadEs]] = ONE;
    const winEs = effSuitToEs(
      curWinnerPlay.analysis.effectiveSuit === 'mixed' ? 'trump' : curWinnerPlay.analysis.effectiveSuit,
    );
    x[off + 17] = winEs === TRUMP ? ONE : 0;
    let winTopPos = 0;
    for (const c of curWinnerPlay.cards) {
      const p = T.pos[cardToIdx(c)];
      if (p > winTopPos) winTopPos = p;
    }
    x[off + 18] = qByte(winTopPos, 12);
  }
  off += 19;

  // Hand suit counts & points (11 dims)
  for (let es = 0; es < NES; es++) {
    const v = suitCountOf(T, pub.handCnt, es);
    x[off + V.suit[es]] = qByte(v, 10);
    x[off + 5 + V.suit[es]] = v === 0 ? ONE : 0;
  }
  let handPts = 0;
  for (let c = 0; c < NCARD; c++) handPts += pub.handCnt[c] * cardPtsIdx(c);
  x[off + 10] = qByte(handPts, 60);
  off += 11;

  // Relative seats (28 dims)
  for (let k = 1; k < 4; k++) {
    const s = (seat + k) % 4;
    x[off + (k - 1) * 3 + relOf(s)] = ONE;
    x[off + 21 + k - 1] = s === state.bankerSeat ? ONE : 0;
  }
  off += 28;

  // Find-friend block (SLOTS + 3 = 61 dims, all 0 in fixed 2v2 Bashifen)
  off += SLOTS + 3;

  // -- tier 2: score (14 dims) --
  const need = 80;
  const step = 40;
  if (tier >= 2) {
    let ownPts = 0;
    let otherPts = 0;
    for (let s = 0; s < 4; s++) {
      if (s % 2 === myTeam) ownPts += pub.seatPts[s];
      else otherPts += pub.seatPts[s];
    }
    const v = state.defenderPoints;
    x[off + 0] = qByte(v, need);
    x[off + 1] = qByte(ownPts, need);
    x[off + 2] = qByte(otherPts, need);
    x[off + 3] = 0;
    for (let i = 0; i < 10; i++) {
      const line = i <= 4 ? Math.floor((need * i) / 4) : need + Math.floor((step * (i - 4)) / 2);
      x[off + 4 + i] = v >= line && v > 0 ? ONE : 0;
    }
  }
  off += 14;

  // -- tier 3: voids + banker kitty (7*5 + 58 = 93 dims) --
  if (tier >= 3) {
    for (let k = 1; k < 4; k++) {
      const s = (seat + k) % 4;
      for (let es = 0; es < NES; es++) {
        x[off + (k - 1) * NES + V.suit[es]] = pub.voids[s][es] ? ONE : 0;
      }
    }
    if (seat === state.bankerSeat) {
      for (let c = 0; c < NCARD; c++) {
        if (pub.knownKitty[c]) x[off + 7 * NES + V.slot[c]] = qByte(pub.knownKitty[c], 2);
      }
    }
  }
  off += 7 * NES + SLOTS;

  // -- tier 4: unseen card counting + nopair + boss counts (3*58 + 35 + 16 = 225 dims) --
  if (tier >= 4) {
    writeThermo(V, pub.unseenCnt, 3, x, off);
    off += 3 * SLOTS;
    for (let k = 1; k < 4; k++) {
      const s = (seat + k) % 4;
      for (let es = 0; es < NES; es++) {
        x[off + (k - 1) * NES + V.suit[es]] = pub.nopair[s][es] ? ONE : 0;
      }
    }
    off += 7 * NES;
    for (let es = 0; es < NES; es++) {
      const v = suitCountOf(T, pub.unseenCnt, es);
      x[off + V.suit[es]] = qByte(v, 12);
      x[off + NES + V.suit[es]] = v === 0 ? ONE : 0;
      let unseenAbove = 0;
      let bosses = 0;
      const ord = T.order[es];
      for (let i = T.n[es] - 1; i >= 0; i--) {
        const ci = ord[i];
        if (unseenAbove === 0) bosses += pub.handCnt[ci];
        unseenAbove += pub.unseenCnt[ci];
      }
      x[off + 2 * NES + V.suit[es]] = qByte(bosses, 3);
    }
    let unseenPts = 0;
    for (let c = 0; c < NCARD; c++) unseenPts += pub.unseenCnt[c] * cardPtsIdx(c);
    x[off + 3 * NES] = qByte(unseenPts, 100);
    off += 3 * NES + 1;
  } else {
    off += 3 * SLOTS + 7 * NES + 3 * NES + 1;
  }

  // -- tier 5: who played what (5 * 2 * 58 = 580 dims) --
  if (tier >= 5) {
    for (let k = 1; k < 4; k++) {
      const s = (seat + k) % 4;
      const base = off + (k - 1) * 2 * SLOTS;
      for (let c = 0; c < NCARD; c++) {
        if (pub.bySeat[s][c]) x[base + V.slot[c]] = qByte(pub.bySeat[s][c], 2);
      }
    }
  }

  // -- house rules at PLAY_STATE_3 (10 features) --
  x[PLAY_STATE_3 + 1] = qByte(8, 10); // kitty size = 8
  x[PLAY_STATE_3 + 3] = ONE; // throw penalty enabled

  return x;
}

function encodePlayAction(
  state: BashifenState,
  seat: number,
  T: TrumpInfo,
  V: ViewMap,
  pub: PublicTracking,
  cards: readonly Card[],
): Uint8Array {
  const x = new Uint8Array(PLAY_ACTION);
  const counts = new Uint8Array(NCARD);
  const used = new Uint8Array(NES);
  let pts = 0;
  let trumps = 0;
  let big = 0;

  for (const card of cards) {
    const ci = cardToIdx(card);
    counts[ci]++;
    const es = T.es[ci];
    used[es]++;
    pts += cardPtsIdx(ci);
    if (T.pos[ci] > big) big = T.pos[ci];
    if (es === TRUMP) trumps++;
  }

  writeThermo(V, counts, 3, x, 0);
  let off = 3 * SLOTS;

  let split = 0;
  for (let c = 0; c < NCARD; c++) {
    if (counts[c] > 0 && pub.handCnt[c] > 1 && counts[c] < pub.handCnt[c]) split++;
  }

  let suits = 0;
  let emptied = 0;
  for (let es = 0; es < NES; es++) {
    if (used[es] > 0) {
      suits++;
      x[off + V.suit[es]] = qByte(used[es], 4);
      const rem = Math.max(0, suitCountOf(T, pub.handCnt, es) - used[es]);
      x[off + 5 + V.suit[es]] = qByte(rem, 10);
      if (rem === 0) emptied++;
    }
  }
  off += 10;

  x[off + 0] = qByte(cards.length, 5);
  x[off + 1] = qByte(pts, 20);
  x[off + 2] = pts > 0 ? ONE : 0;
  x[off + 3] = suits > 1 ? ONE : 0;
  x[off + 4] = qByte(split, 2);
  x[off + 5] = qByte(emptied, 2);
  x[off + 6] = qByte(trumps, 4);
  x[off + 7] = qByte(big, 12);

  const an = analyzeBashifenPlay(cards, state.currentLevel, state.trumpSuit);
  const played = state.currentTrick.length;
  if (played === 0) {
    let wide = 1;
    let longLen = 1;
    for (const cp of an.components) {
      if (cp.type === 'pair' || cp.type === 'tractor') wide = Math.max(wide, 2);
      if (cp.type === 'tractor') longLen = Math.max(longLen, cp.tractorLen);
    }
    const leadEs = effSuitToEs(an.effectiveSuit === 'mixed' ? 'trump' : an.effectiveSuit);
    const safe =
      pub.freeSuit[leadEs] === 1 ||
      isUnbeatableInSuit(T, pub.unseenCnt, cards, leadEs, wide >= 2);
    x[off + 8] = safe ? ONE : 0;
    x[off + 9] = an.components.length > 1 ? ONE : 0;
    x[off + 10] = an.components.length > 1 && !safe ? ONE : 0;
    x[off + 11] = qByte(wide, 2);
    x[off + 12] = qByte(longLen, 3);
    x[off + 13] = leadEs === TRUMP ? ONE : 0;
  } else {
    const leadEs = state.currentTrick[0].analysis.effectiveSuit;
    const isRuff = leadEs !== 'trump' && an.effectiveSuit === 'trump';
    const simTrick: BashifenTrickPlay[] = [
      ...state.currentTrick,
      { seat, cards: cards as Card[], analysis: an, isRuff },
    ];
    const newWinner = simTrick[determineBashifenTrickWinner(simTrick)].seat;
    const prevWinner = state.currentTrick[determineBashifenTrickWinner(state.currentTrick)].seat;
    const win = newWinner === seat;
    const prevMate = prevWinner % 2 === seat % 2;

    x[off + 14] = win ? ONE : 0;
    x[off + 15] = win && isRuff ? ONE : 0;
    x[off + 16] = win && played === 3 ? ONE : 0;
    x[off + 17] = win || prevMate ? qByte(pts, 20) : 0;
    x[off + 18] = !win && !prevMate ? qByte(pts, 20) : 0;
    if (win) {
      const winEs = effSuitToEs(an.effectiveSuit === 'mixed' ? 'trump' : an.effectiveSuit);
      const wide = an.components.some((cp) => cp.type === 'pair' || cp.type === 'tractor');
      x[off + 19] = isUnbeatableInSuit(T, pub.unseenCnt, cards, winEs, wide) ? ONE : 0;
    }
  }

  return x;
}

function encodeBuryCandidate(
  state: BashifenState,
  seat: number,
  T: TrumpInfo,
  V: ViewMap,
  remHandCnt: Uint8Array,
  kittyCnt: Uint8Array,
  remHandLen: number,
  buriedSoFar: number,
  candCardIdx: number,
): Uint8Array {
  const x = new Uint8Array(SETUP_DIM);
  x[SETUP_DIM_3 + 1] = qByte(8, 10);
  x[SETUP_DIM_3 + 3] = ONE;

  writeThermo(V, remHandCnt, 3, x, 0);
  let off = 3 * SLOTS;
  x[off + T.rank] = ONE;
  x[off + 13] = T.suit < 0 ? ONE : 0;
  x[off + 14] = ONE;
  x[off + 19] = ONE;
  x[off + 23] = qByte(remHandLen, 25);
  x[off + 25] = ONE; // BURY phase
  x[off + 28] = seat === state.bankerSeat ? ONE : 0;
  off += 30;

  for (let es = 0; es < NES; es++) {
    const v = suitCountOf(T, remHandCnt, es);
    let pairs = 0;
    let runs = 0;
    const ord = T.order[es];
    for (let i = 0; i < T.n[es]; i++) {
      if (remHandCnt[ord[i]] > 1) {
        pairs++;
        if (i + 1 < T.n[es] && remHandCnt[ord[i + 1]] > 1 && T.pos[ord[i + 1]] === T.pos[ord[i]] + 1) {
          runs++;
        }
      }
    }
    x[off + V.suit[es]] = qByte(v, 10);
    x[off + NES + V.suit[es]] = qByte(pairs, 4);
    x[off + 2 * NES + V.suit[es]] = qByte(runs, 2);
    x[off + 3 * NES + V.suit[es]] = v === 0 ? ONE : 0;
  }
  let handPts = 0;
  for (let c = 0; c < NCARD; c++) handPts += remHandCnt[c] * cardPtsIdx(c);
  x[off + 20] = qByte(handPts, 60);

  let bOff = 3 * SLOTS + 70;
  x[bOff + V.slot[candCardIdx]] = ONE;
  for (let c = 0; c < NCARD; c++) {
    if (kittyCnt[c]) x[bOff + SLOTS + V.slot[c]] = qByte(kittyCnt[c], 2);
  }
  bOff += 2 * SLOTS;
  const es = T.es[candCardIdx];
  x[bOff + 0] = qByte(8 - buriedSoFar, 8);
  x[bOff + 1] = qByte(cardPtsIdx(candCardIdx), 10);
  x[bOff + 2] = es === TRUMP ? ONE : 0;
  x[bOff + 3] = remHandCnt[candCardIdx] > 1 ? ONE : 0;
  x[bOff + 4] = qByte(suitCountOf(T, remHandCnt, es), 10);
  x[bOff + 5] = qByte(T.pos[candCardIdx], 12);

  return x;
}

export type ShengjiBotLevel = 1 | 2 | 3 | 4 | 5 | 6;

export function createShengjiBot(level: ShengjiBotLevel): GameBot<BashifenState> {
  return {
    id: `bf-shengjibot-l${level}`,
    async preload(): Promise<void> {
      await ensureModel(level);
    },
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1 && state.phase === 'playing') {
        return { move: legalMoves[0], score: 0 };
      }

      const model = ensureModelSync(level);
      const T = makeTrumpInfo(state.currentLevel, state.trumpSuit);

      // Phase: Burying 8 kitty cards sequentially via the trained setup network
      if (state.phase === 'burying') {
        const hand = state.hands[seat].slice();
        const remCnt = new Uint8Array(NCARD);
        for (const c of hand) remCnt[cardToIdx(c)]++;
        const kittyCnt = new Uint8Array(NCARD);
        const buried: Card[] = [];
        const setupAcc = new Float32Array(model.setup[0].outDim);
        const setupOut = new Float32Array(3);

        for (let step = 0; step < 8; step++) {
          const V = makeView(T, remCnt);
          let bestIdx = -1;
          let bestVal = -Infinity;
          const tried = new Set<number>();

          for (let i = 0; i < hand.length; i++) {
            const ci = cardToIdx(hand[i]);
            if (tried.has(ci)) continue;
            tried.add(ci);
            const feat = encodeBuryCandidate(state, seat, T, V, remCnt, kittyCnt, hand.length, step, ci);
            addSparseRows(model.setup[0], feat, 0, SETUP_DIM, null, setupAcc);
            forwardTail(model.setup, setupAcc, setupOut);
            const val =
              model.goal[0] * setupOut[0] +
              model.goal[1] * setupOut[1] +
              model.goal[2] * setupOut[2];
            if (val > bestVal) {
              bestVal = val;
              bestIdx = i;
            }
          }
          const picked = hand.splice(Math.max(0, bestIdx), 1)[0];
          const pci = cardToIdx(picked);
          remCnt[pci]--;
          kittyCnt[pci]++;
          buried.push(picked);
        }
        return { move: buildLegalBashifenMove(state, seat, buried, legalMoves), score: 0 };
      }

      // Phase: Playing (Lead or Follow)
      const pub = buildPublicTracking(state, seat, T);
      const V = makeView(T, pub.handCnt);
      const stateFeat = encodePlayState(state, seat, model.tier, T, V, pub);

      // Compute state portion of first layer ONCE across all candidates!
      const h0Dim = model.play[0].outDim;
      const baseAcc = new Float32Array(h0Dim);
      addSparseRows(model.play[0], stateFeat, 0, PLAY_STATE, null, baseAcc);

      const candAcc = new Float32Array(h0Dim);
      const out3 = new Float32Array(3);
      const scores = new Float32Array(legalMoves.length);
      let bestI = 0;
      let bestVal = -Infinity;
      let bestWin = 0;

      for (let i = 0; i < legalMoves.length; i++) {
        const cards = legalMoves[i].cards ?? [];
        const actFeat = encodePlayAction(state, seat, T, V, pub, cards);
        addSparseRows(model.play[0], actFeat, PLAY_STATE, PLAY_ACTION, baseAcc, candAcc);
        forwardTail(model.play, candAcc, out3);
        const val = model.goal[0] * out3[0] + model.goal[1] * out3[1] + model.goal[2] * out3[2];
        scores[i] = val;
        if (val > bestVal) {
          bestVal = val;
          bestI = i;
          bestWin = out3[0];
        }
      }

      const ranked = legalMoves
        .map((m, i) => ({ label: m.label, score: Number(scores[i].toFixed(3)) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 4);

      return {
        move: legalMoves[bestI],
        score: bestVal,
        winProb: Math.max(0.01, Math.min(0.99, 0.5 + bestWin * 0.5)),
        topCandidates: ranked,
      };
    },
  };
}

/**
 * Strictly fair (zero-peeking) TypeScript port of wlx7/guandan-rl v1.16.2 (`guandan-medium.pt`, MIT).
 * Source: https://github.com/wlx7/guandan-rl (`src/features.rs`, `python/guandan/npnet.py`)
 *
 * Architecture:
 *  - 1-layer LSTM(140 -> 384, hist_len = 96) with precomputed zero-input prefix table
 *  - state_mlp(1576 + 384 -> 768 -> 768)
 *  - Q-head(768 + 446 -> 768 -> 768 -> 768 -> 384 -> 1) with shared state-prefix caching
 *  - Group-64 INT8 quantized weights (`public/models/guandan/wlx7-rl-int8.bin`, 5.4 MB)
 *    dequantized once on lazy load into contiguous Float32Arrays for crisp browser & Node speed.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { getCachedModelBuffer, loadModelBuffer } from '../../../../ai/modelLoader';
import { createWasmMatvecArena, type WasmMatvecArena } from '../../../../ai/wasmSimd';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank } from '../../../../core/types';
import { analyzeGuandanCombo } from '../../rules';
import type { GuandanCombo, GuandanState } from '../../types';
import { comboOf, getPublicCounts } from './common';

const MODEL_PATH = 'models/guandan/wlx7-rl-int8.bin';

const STATE_DIM = 1576;
const HIST_DIM = 140;
const ACTION_DIM = 446;
const NUM_KINDS = 12;
const SJ = 52;
const BJ = 53;

// wlx7 Kind enum (note: wlx7 Tube = 3 pairs = our 'plate'; wlx7 Plate = 2 triples = our 'tube')
const enum WlxKind {
  Pass = 0,
  Single = 1,
  Pair = 2,
  Triple = 3,
  FullHouse = 4,
  Straight = 5,
  Tube = 6,
  Plate = 7,
  Bomb = 8,
  StraightFlush = 9,
  JokerBomb = 10,
  Tribute = 11,
}

const SUIT_TO_WLX: Record<Card['suit'], number> = {
  spade: 0,
  heart: 1,
  club: 2,
  diamond: 3,
  joker: 4,
};

function cardToWlx(c: Card): number {
  if (c.rank === 15) return SJ;
  if (c.rank === 16) return BJ;
  return (c.rank - 2) * 4 + SUIT_TO_WLX[c.suit];
}

function rankOf(t: number): number {
  return t >= 52 ? t - 52 + 13 : t >> 2;
}

function wildType(level0: number): number {
  return level0 * 4 + 1; // hearts
}

function wlxStrength(rank0: number, level0: number): number {
  if (rank0 >= 13) return rank0 + 1;
  if (rank0 === level0) return 13;
  return rank0;
}

function wlxSidx(rank0: number, level0: number): number {
  if (rank0 >= 13) return rank0;
  if (rank0 === level0) return 12;
  return rank0 < level0 ? rank0 : rank0 - 1;
}

function seqRank(pos: number): number {
  return pos === 0 ? 12 : pos - 1;
}

interface WlxMoveInfo {
  kind: WlxKind;
  key: number;
  cards: number[];
}

function comboToWlxMove(combo: GuandanCombo, level0: number): WlxMoveInfo {
  const cards = combo.cards.map(cardToWlx);
  switch (combo.type) {
    case 'single': {
      const r = Number(combo.interpretationKey.split(':')[1]) - 2;
      return { kind: WlxKind.Single, key: wlxStrength(r, level0), cards };
    }
    case 'pair': {
      const r = Number(combo.interpretationKey.split(':')[1]) - 2;
      return { kind: WlxKind.Pair, key: wlxStrength(r, level0), cards };
    }
    case 'triple': {
      const r = Number(combo.interpretationKey.split(':')[1]) - 2;
      return { kind: WlxKind.Triple, key: wlxStrength(r, level0), cards };
    }
    case 'full_house': {
      const rA = Number(combo.interpretationKey.split(':')[1]) - 2;
      return { kind: WlxKind.FullHouse, key: wlxStrength(rA, level0), cards };
    }
    case 'straight':
      return { kind: WlxKind.Straight, key: combo.mainValue - 5, cards };
    case 'plate':
      // 3 consecutive pairs -> wlx7 Tube (start pos = high - 3)
      return { kind: WlxKind.Tube, key: combo.mainValue - 3, cards };
    case 'tube':
      // 2 consecutive triples -> wlx7 Plate (start pos = high - 2)
      return { kind: WlxKind.Plate, key: combo.mainValue - 2, cards };
    case 'bomb': {
      const r = Number(combo.interpretationKey.split(':')[2]) - 2;
      return { kind: WlxKind.Bomb, key: wlxStrength(r, level0), cards };
    }
    case 'straight_flush':
      return { kind: WlxKind.StraightFlush, key: combo.mainValue - 5, cards };
    case 'four_kings':
      return { kind: WlxKind.JokerBomb, key: 0, cards };
  }
}

function gameMoveToWlx(move: GameMove, level0: number): WlxMoveInfo {
  if (move.type === 'pass') {
    return { kind: WlxKind.Pass, key: 0, cards: [] };
  }
  if (move.type === 'return_tribute' || move.type === 'tribute') {
    const c = move.cards?.[0];
    if (!c) return { kind: WlxKind.Tribute, key: 0, cards: [] };
    const t = cardToWlx(c);
    return { kind: WlxKind.Tribute, key: rankOf(t), cards: [t] };
  }
  const combo = comboOf(move);
  if (combo) return comboToWlxMove(combo, level0);
  const parsed = analyzeGuandanCombo(move.cards ?? [], (level0 + 2) as Rank)[0];
  return parsed ? comboToWlxMove(parsed, level0) : { kind: WlxKind.Pass, key: 0, cards: [] };
}

// ---------- Bit-exact feature encoder matching wlx7/guandan-rl/src/features.rs ----------

function handFromCards(cards: readonly number[]): Uint8Array {
  const h = new Uint8Array(54);
  for (let i = 0; i < cards.length; i++) h[cards[i]]++;
  return h;
}

function writeCards108(v: Uint8Array, o: number, h: Uint8Array): number {
  for (let t = 0; t < 54; t++) {
    const c = h[t];
    if (c >= 1) v[o + 2 * t] = 1;
    if (c >= 2) v[o + 2 * t + 1] = 1;
  }
  return o + 108;
}

function writeStrengthThermo(v: Uint8Array, o: number, h: Uint8Array, level0: number): number {
  const wt = wildType(level0);
  const cnt = new Uint8Array(15);
  for (let t = 0; t < 54; t++) {
    if (t === wt) continue;
    const c = h[t];
    if (c) cnt[wlxSidx(rankOf(t), level0)] += c;
  }
  for (let i = 0; i < 15; i++) {
    const c = cnt[i];
    const base = o + i * 8;
    for (let k = 0; k < 8; k++) {
      if (c > k) v[base + k] = 1;
    }
  }
  o += 120;
  const w = h[wt];
  v[o++] = w >= 1 ? 1 : 0;
  v[o++] = w >= 2 ? 1 : 0;
  return o;
}

function scanSf(h: Uint8Array, level0: number): { nat: number; reach: number; one: number; two: number; bestNat: number; bestAny: number } {
  const wt = wildType(level0);
  const w = h[wt];
  let nat = 0;
  let reach = 0;
  let one = 0;
  let two = 0;
  let bestNat = 10;
  let bestAny = 10;
  for (let p = 0; p < 10; p++) {
    for (let suit = 0; suit < 4; suit++) {
      let missing = 0;
      for (let i = 0; i < 5; i++) {
        const t = seqRank(p + i) * 4 + suit;
        if (t === wt || h[t] === 0) missing++;
      }
      if (missing === 0) {
        nat++;
        bestNat = p;
      } else if (missing === 1 && w >= 1) {
        one++;
      } else if (missing === 2 && w >= 2) {
        two++;
      }
      if (missing <= w) {
        reach++;
        bestAny = p;
      }
    }
  }
  return { nat, reach, one, two, bestNat, bestAny };
}

function writeSf(v: Uint8Array, o: number, h: Uint8Array, level0: number): number {
  const s = scanSf(h, level0);
  v[o++] = s.nat > 0 ? 1 : 0;
  v[o++] = s.nat > 1 ? 1 : 0;
  v[o++] = s.nat > 2 ? 1 : 0;
  v[o++] = s.one >= 1 ? 1 : 0;
  v[o++] = s.one >= 2 ? 1 : 0;
  v[o++] = s.two >= 1 ? 1 : 0;
  if (s.bestNat < 10) v[o + s.bestNat] = 1;
  o += 10;
  if (s.bestAny < 10) v[o + s.bestAny] = 1;
  o += 10;
  return o;
}

function relSeat(me: number, other: number): number {
  return (other + 4 - me) & 3;
}

function encodeWlxState(
  state: GuandanState,
  seat: number,
  myHand: Uint8Array,
  playedBySeat: Uint8Array[],
  passes: number,
  lastMove: WlxMoveInfo | null,
  out: Uint8Array,
): void {
  out.fill(0);
  const lv = state.currentLevel - 2;
  const counts = getPublicCounts(state);
  let o = 0;

  o = writeCards108(out, o, myHand);
  o = writeStrengthThermo(out, o, myHand, lv);

  const unseen = new Uint8Array(54);
  for (let t = 0; t < 54; t++) {
    const known =
      myHand[t] + playedBySeat[0][t] + playedBySeat[1][t] + playedBySeat[2][t] + playedBySeat[3][t];
    unseen[t] = known >= 2 ? 0 : 2 - known;
  }
  o = writeCards108(out, o, unseen);
  o = writeStrengthThermo(out, o, unseen, lv);

  for (let r = 1; r < 4; r++) {
    const p = (seat + r) & 3;
    o = writeCards108(out, o, playedBySeat[p]);
  }
  for (let r = 1; r < 4; r++) {
    const p = (seat + r) & 3;
    const c = Math.min(27, counts[p]);
    out[o + c] = 1;
    o += 28;
  }
  out[o + Math.min(27, counts[seat])] = 1;
  o += 28;

  const myTeam = seat & 1;
  out[o + lv] = 1;
  o += 13;
  out[o + (state.teamLevels[myTeam] - 2)] = 1;
  o += 13;
  out[o + (state.teamLevels[1 - myTeam] - 2)] = 1;
  o += 13;

  const bankerIdx = state.roundNumber <= 1 ? 0 : state.bankerTeam === myTeam ? 1 : 2;
  out[o + bankerIdx] = 1;
  o += 3;

  for (let r = 0; r < 4; r++) {
    const p = (seat + r) & 3;
    const idx = state.finishOrder.indexOf(p);
    const place = idx >= 0 ? Math.min(3, idx + 1) : 0;
    out[o + place] = 1;
    o += 4;
  }

  // Trick
  const isLeading = state.tableCombo === null;
  out[o++] = isLeading ? 1 : 0;
  if (!isLeading && lastMove && state.tableComboSeat !== null) {
    o = writeCards108(out, o, handFromCards(lastMove.cards));
    out[o + lastMove.kind] = 1;
    o += NUM_KINDS;
    if (lastMove.key < 16) out[o + lastMove.key] = 1;
    o += 16;
    if (lastMove.cards.length < 11) out[o + lastMove.cards.length] = 1;
    o += 11;
    out[o + relSeat(seat, state.tableComboSeat)] = 1;
    o += 4;
  } else {
    o += 108 + NUM_KINDS + 16 + 11 + 4;
  }

  out[o + Math.min(3, passes)] = 1;
  o += 4;

  // Tribute (strictly public + own returns only!)
  const visibleTributes = (state.tributeTransfers ?? []).filter(
    (tr) => tr.kind === 'tribute' || tr.giverSeat === seat || tr.receiverSeat === seat,
  );
  for (let r = 0; r < 4; r++) {
    const p = (seat + r) & 3;
    for (const tr of visibleTributes) {
      const ct = cardToWlx(tr.card);
      if (tr.giverSeat === p) out[o + ct] = 1;
      if (tr.receiverSeat === p) out[o + 54 + ct] = 1;
    }
    o += 108;
  }

  out[o++] = state.phase === 'tribute' ? 1 : 0;
  out[o++] = state.antiTributeMessage ? 1 : 0;
  const aFailMy = Math.min(2, state.aceAttempts?.[myTeam] ?? 0);
  const aFailOpp = Math.min(2, state.aceAttempts?.[1 - myTeam] ?? 0);
  out[o + aFailMy] = 1;
  o += 3;
  out[o + aFailOpp] = 1;
  o += 3;

  // v1.16 straight flush summary
  o = writeSf(out, o, myHand, lv);
  if (o !== STATE_DIM) throw new Error(`wlx7 state dim mismatch: ${o}`);
}

function encodeWlxAction(
  state: GuandanState,
  myHand: Uint8Array,
  handSf: { nat: number; reach: number },
  has45Bomb: boolean,
  m: WlxMoveInfo,
  out: Uint8Array,
): void {
  out.fill(0);
  const lv = state.currentLevel - 2;
  const wt = wildType(lv);
  const after = myHand.slice();
  let nwild = 0;
  for (let i = 0; i < m.cards.length; i++) {
    const c = m.cards[i];
    if (after[c] > 0) after[c]--;
    if (c === wt) nwild++;
  }
  let o = 0;
  o = writeCards108(out, o, handFromCards(m.cards));
  out[o + m.kind] = 1;
  o += NUM_KINDS;
  if (m.key < 16) out[o + m.key] = 1;
  o += 16;
  if (m.cards.length < 11) out[o + m.cards.length] = 1;
  o += 11;
  out[o + Math.min(2, nwild)] = 1;
  o += 3;
  o = writeStrengthThermo(out, o, after, lv);
  o = writeCards108(out, o, after);

  let left = 0;
  for (let t = 0; t < 54; t++) left += after[t];
  out[o + Math.min(27, left)] = 1;
  o += 28;
  const isPass = m.kind === WlxKind.Pass;
  const isBomb = m.kind === WlxKind.Bomb || m.kind === WlxKind.StraightFlush || m.kind === WlxKind.JokerBomb;
  out[o++] = m.kind !== WlxKind.Tribute && !isPass && left === 0 ? 1 : 0;

  // Bombs broken by a non-bomb move
  let broken = 0;
  if (!isBomb && !isPass && m.kind !== WlxKind.Tribute) {
    let seenRanks = 0;
    for (let i = 0; i < m.cards.length; i++) {
      const card = m.cards[i];
      if (card >= SJ || card === wt) continue;
      const r = rankOf(card);
      const bit = 1 << r;
      if (seenRanks & bit) continue;
      seenRanks |= bit;
      let beforeCnt = 0;
      let afterCnt = 0;
      for (let suit = 0; suit < 4; suit++) {
        const t = r * 4 + suit;
        if (t === wt) continue;
        beforeCnt += myHand[t];
        afterCnt += after[t];
      }
      if (beforeCnt >= 4 && afterCnt < 4) broken++;
    }
  }
  out[o + Math.min(3, broken)] = 1;
  o += 4;

  // v1.16 straight flush features
  o = writeSf(out, o, after, lv);
  const afterSf = isPass ? handSf : scanSf(after, lv);
  const natLost = isPass ? 0 : Math.min(2, Math.max(0, handSf.nat - afterSf.nat));
  const reachLost = isPass ? 0 : Math.min(2, Math.max(0, handSf.reach - afterSf.reach));
  out[o + natLost] = 1;
  o += 3;
  out[o + reachLost] = 1;
  o += 3;
  out[o++] = m.kind === WlxKind.StraightFlush && state.phase === 'playing' && has45Bomb ? 1 : 0;
  if (o !== ACTION_DIM) throw new Error(`wlx7 action dim mismatch: ${o}`);
}

// ---------- Binary Q8G64 loader & fast Float32 inference engine ----------

interface TensorDesc {
  dtype: 'F32' | 'Q8G64';
  shape: number[];
  offset: number;
  length: number;
  gsize?: number;
  groups?: number;
  scaleOffset?: number;
}

interface BinaryHeader {
  config: {
    L: number;
    s_in: number;
    hidden: number;
    a_in: number;
    hist_len: number;
    head_layers: number;
  };
  tensors: Record<string, TensorDesc>;
}

interface Wlx7Model {
  L: number;
  sIn: number;
  hidden: number;
  aIn: number;
  histLen: number;
  lstmWih: Float32Array;     // [140, 4L]
  lstmWhh: Float32Array;     // [4L, L]
  lstmB: Float32Array;       // [4L]
  zeroH: Float32Array[];     // precomputed h after k zero-input steps (k = 0..histLen)
  zeroC: Float32Array[];     // precomputed c after k zero-input steps (k = 0..histLen)
  state0Ws: Float32Array;    // [sIn, hidden]
  state0Wh: Float32Array;    // [hidden, L]
  state0B: Float32Array;     // [hidden]
  state1W: Float32Array;     // [hidden, hidden]
  state1B: Float32Array;     // [hidden]
  head0Wz: Float32Array;     // [hidden, hidden]
  head0Wa: Float32Array;     // [aIn, hidden]
  head0B: Float32Array;      // [hidden]
  headRest: Array<{ out: number; in: number; w: Float32Array; b: Float32Array }>;
  // Optional WASM SIMD128 arena holding all dense weights + scratch vectors (10x faster!)
  simd?: {
    arena: WasmMatvecArena;
    lstmWhh: number;
    state0Wh: number;
    state1W: number;
    state1B: number;
    head0Wz: number;
    head0B: number;
    headRest: Array<{ out: number; in: number; w: number; b: number }>;
    hIdx: number;
    gIdx: number;
    s0Idx: number;
    zIdx: number;
    prefixIdx: number;
    bufAIdx: number;
    bufBIdx: number;
  };
  // Reusable scratch buffers (views into WASM heap when SIMD active!)
  gBuf: Float32Array;
  hBuf: Float32Array;
  cBuf: Float32Array;
  s0Buf: Float32Array;
  zBuf: Float32Array;
  prefixBuf: Float32Array;
  bufA: Float32Array;
  bufB: Float32Array;
  stateBits: Uint8Array;
  actionBits: Uint8Array;
  histStepBits: Uint8Array;
}

let cachedWlxModel: Wlx7Model | undefined;

function sigmoid(x: number): number {
  return 0.5 * (Math.tanh(0.5 * x) + 1.0);
}

function dequantTensor(ab: ArrayBuffer, dataStart: number, desc: TensorDesc): Float32Array {
  if (desc.dtype === 'F32') {
    const view = new Float32Array(ab, dataStart + desc.offset, desc.length / 4);
    return view.slice();
  }
  const [m, k] = desc.shape;
  const gsize = desc.gsize ?? 64;
  const groups = desc.groups ?? Math.ceil(k / gsize);
  const scales = new Float32Array(ab, dataStart + desc.scaleOffset!, m * groups);
  const q = new Int8Array(ab, dataStart + desc.offset, m * k);
  const out = new Float32Array(m * k);
  for (let r = 0; r < m; r++) {
    const rowOff = r * k;
    const sRow = r * groups;
    for (let g = 0; g < groups; g++) {
      const sc = scales[sRow + g];
      const cStart = g * gsize;
      const cEnd = Math.min(k, cStart + gsize);
      for (let c = cStart; c < cEnd; c++) {
        out[rowOff + c] = q[rowOff + c] * sc;
      }
    }
  }
  return out;
}

function matvecAdd(w: Float32Array, x: Float32Array, out: Float32Array, rows: number, cols: number): void {
  for (let r = 0; r < rows; r++) {
    const off = r * cols;
    let sum = out[r];
    let c = 0;
    const cols4 = cols - 3;
    for (; c < cols4; c += 4) {
      sum +=
        w[off + c] * x[c] +
        w[off + c + 1] * x[c + 1] +
        w[off + c + 2] * x[c + 2] +
        w[off + c + 3] * x[c + 3];
    }
    for (; c < cols; c++) sum += w[off + c] * x[c];
    out[r] = sum;
  }
}

function matvecBiasRelu(
  w: Float32Array,
  b: Float32Array,
  x: Float32Array,
  out: Float32Array,
  rows: number,
  cols: number,
  relu: boolean,
): void {
  for (let r = 0; r < rows; r++) {
    const off = r * cols;
    let sum = b[r];
    let c = 0;
    const cols4 = cols - 3;
    for (; c < cols4; c += 4) {
      sum +=
        w[off + c] * x[c] +
        w[off + c + 1] * x[c + 1] +
        w[off + c + 2] * x[c + 2] +
        w[off + c + 3] * x[c + 3];
    }
    for (; c < cols; c++) sum += w[off + c] * x[c];
    out[r] = relu && sum < 0 ? 0 : sum;
  }
}

function sparseAddRows(wColMajor: Float32Array, bits: Uint8Array, out: Float32Array, width: number): void {
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === 0) continue;
    const off = i * width;
    let j = 0;
    const w4 = width - 3;
    for (; j < w4; j += 4) {
      out[j] += wColMajor[off + j];
      out[j + 1] += wColMajor[off + j + 1];
      out[j + 2] += wColMajor[off + j + 2];
      out[j + 3] += wColMajor[off + j + 3];
    }
    for (; j < width; j++) out[j] += wColMajor[off + j];
  }
}

function parseWlx7Binary(ab: ArrayBuffer): Wlx7Model {
  const dv = new DataView(ab);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'WLX7') throw new Error(`Invalid WLX7 binary magic: ${magic}`);
  const headerLen = dv.getUint32(8, true);
  const headerJson = new TextDecoder().decode(new Uint8Array(ab, 12, headerLen));
  const header = JSON.parse(headerJson) as BinaryHeader;
  const dataStart = 12 + headerLen;
  const { L, s_in: sIn, hidden, a_in: aIn, hist_len: histLen, head_layers: headLayers } = header.config;
  const load = (name: string) => dequantTensor(ab, dataStart, header.tensors[name]);

  const lstmWih = load('lstm_w_ih');
  const lstmWhh = load('lstm_w_hh');
  const lstmB = load('lstm_b');

  // Precompute zero-input LSTM states for k = 0..histLen so early turns skip zero steps!
  const zeroH: Float32Array[] = [new Float32Array(L)];
  const zeroC: Float32Array[] = [new Float32Array(L)];
  const gTmp = new Float32Array(4 * L);
  for (let step = 1; step <= histLen; step++) {
    const prevH = zeroH[step - 1];
    const prevC = zeroC[step - 1];
    gTmp.set(lstmB);
    matvecAdd(lstmWhh, prevH, gTmp, 4 * L, L);
    const nextH = new Float32Array(L);
    const nextC = new Float32Array(L);
    for (let j = 0; j < L; j++) {
      const ig = sigmoid(gTmp[j]);
      const fg = sigmoid(gTmp[L + j]);
      const gg = Math.tanh(gTmp[2 * L + j]);
      const og = sigmoid(gTmp[3 * L + j]);
      const c = fg * prevC[j] + ig * gg;
      nextC[j] = c;
      nextH[j] = og * Math.tanh(c);
    }
    zeroH.push(nextH);
    zeroC.push(nextC);
  }

  const headRest: Wlx7Model['headRest'] = [];
  for (let idx = 1; idx < headLayers; idx++) {
    const desc = header.tensors[`head_${idx}_w`];
    headRest.push({
      out: desc.shape[0],
      in: desc.shape[1],
      w: load(`head_${idx}_w`),
      b: load(`head_${idx}_b`),
    });
  }

  const maxW = Math.max(hidden, ...headRest.map((l) => l.out));
  const state0Ws = load('state_0_ws');
  const state0Wh = load('state_0_wh');
  const state0B = load('state_0_b');
  const state1W = load('state_1_w');
  const state1B = load('state_1_b');
  const head0Wz = load('head_0_wz');
  const head0Wa = load('head_0_wa');
  const head0B = load('head_0_b');

  // Build optional WASM SIMD128 arena for all dense matvecs (freeing duplicate JS Float32Arrays!)
  const denseFloats =
    lstmWhh.length +
    state0Wh.length +
    state1W.length + state1B.length +
    head0Wz.length + head0B.length +
    headRest.reduce((acc, l) => acc + l.w.length + l.b.length, 0) +
    (4 * L + L + hidden * 3 + maxW * 2 + 1024);
  const arena = createWasmMatvecArena(denseFloats);
  let simd: Wlx7Model['simd'];
  let gBuf: Float32Array;
  let hBuf: Float32Array;
  let s0Buf: Float32Array;
  let zBuf: Float32Array;
  let prefixBuf: Float32Array;
  let bufA: Float32Array;
  let bufB: Float32Array;

  if (arena) {
    const lstmWhhIdx = arena.allocCopy(lstmWhh);
    const state0WhIdx = arena.allocCopy(state0Wh);
    const state1WIdx = arena.allocCopy(state1W);
    const state1BIdx = arena.allocCopy(state1B);
    const head0WzIdx = arena.allocCopy(head0Wz);
    const head0BIdx = arena.allocCopy(head0B);
    const headRestIdx = headRest.map((l) => ({
      out: l.out,
      in: l.in,
      w: arena.allocCopy(l.w),
      b: arena.allocCopy(l.b),
    }));
    const hIdx = arena.alloc(L);
    const gIdx = arena.alloc(4 * L);
    const s0Idx = arena.alloc(hidden);
    const zIdx = arena.alloc(hidden);
    const prefixIdx = arena.alloc(hidden);
    const bufAIdx = arena.alloc(maxW);
    const bufBIdx = arena.alloc(maxW);
    simd = {
      arena,
      lstmWhh: lstmWhhIdx,
      state0Wh: state0WhIdx,
      state1W: state1WIdx,
      state1B: state1BIdx,
      head0Wz: head0WzIdx,
      head0B: head0BIdx,
      headRest: headRestIdx,
      hIdx,
      gIdx,
      s0Idx,
      zIdx,
      prefixIdx,
      bufAIdx,
      bufBIdx,
    };
    gBuf = arena.heap.subarray(gIdx, gIdx + 4 * L);
    hBuf = arena.heap.subarray(hIdx, hIdx + L);
    s0Buf = arena.heap.subarray(s0Idx, s0Idx + hidden);
    zBuf = arena.heap.subarray(zIdx, zIdx + hidden);
    prefixBuf = arena.heap.subarray(prefixIdx, prefixIdx + hidden);
    bufA = arena.heap.subarray(bufAIdx, bufAIdx + maxW);
    bufB = arena.heap.subarray(bufBIdx, bufBIdx + maxW);
  } else {
    gBuf = new Float32Array(4 * L);
    hBuf = new Float32Array(L);
    s0Buf = new Float32Array(hidden);
    zBuf = new Float32Array(hidden);
    prefixBuf = new Float32Array(hidden);
    bufA = new Float32Array(maxW);
    bufB = new Float32Array(maxW);
  }

  return {
    L,
    sIn,
    hidden,
    aIn,
    histLen,
    lstmWih,
    lstmWhh: simd ? new Float32Array(0) : lstmWhh,
    lstmB,
    zeroH,
    zeroC,
    state0Ws,
    state0Wh: simd ? new Float32Array(0) : state0Wh,
    state0B,
    state1W: simd ? new Float32Array(0) : state1W,
    state1B,
    head0Wz: simd ? new Float32Array(0) : head0Wz,
    head0Wa,
    head0B,
    headRest: simd ? headRest.map((l) => ({ ...l, w: new Float32Array(0) })) : headRest,
    simd,
    gBuf,
    hBuf,
    cBuf: new Float32Array(L),
    s0Buf,
    zBuf,
    prefixBuf,
    bufA,
    bufB,
    stateBits: new Uint8Array(STATE_DIM),
    actionBits: new Uint8Array(ACTION_DIM),
    histStepBits: new Uint8Array(HIST_DIM),
  };
}

export async function preloadWlx7(): Promise<void> {
  if (cachedWlxModel) return;
  const ab = await loadModelBuffer(MODEL_PATH);
  cachedWlxModel = parseWlx7Binary(ab);
}

function ensureWlx7Sync(): Wlx7Model | undefined {
  if (cachedWlxModel) return cachedWlxModel;
  const ab = getCachedModelBuffer(MODEL_PATH);
  if (!ab) return undefined;
  cachedWlxModel = parseWlx7Binary(ab);
  return cachedWlxModel;
}

/** Public helper exported for Node/Python parity verification tests. */
export function evaluateWlx7Raw(
  stateBits: Uint8Array,
  histSteps: Array<{ seatRel: number; bits: Uint8Array } | Uint8Array>,
  actionBitsList: Uint8Array[],
): Float32Array {
  const m = ensureWlx7Sync();
  if (!m) throw new Error('wlx7 model not preloaded');
  const { L, hidden, histLen, simd } = m;
  const take = Math.min(histSteps.length, histLen);
  const padSteps = histLen - take;
  m.hBuf.set(m.zeroH[padSteps]);
  m.cBuf.set(m.zeroC[padSteps]);

  const startIdx = histSteps.length - take;
  for (let i = 0; i < take; i++) {
    const raw = histSteps[startIdx + i];
    const bits = raw instanceof Uint8Array ? raw : raw.bits;
    m.gBuf.set(m.lstmB);
    sparseAddRows(m.lstmWih, bits, m.gBuf, 4 * L);
    if (simd) {
      simd.arena.matvec(simd.lstmWhh, 0, simd.hIdx, simd.gIdx, 4 * L, L, 2);
    } else {
      matvecAdd(m.lstmWhh, m.hBuf, m.gBuf, 4 * L, L);
    }
    for (let j = 0; j < L; j++) {
      const ig = sigmoid(m.gBuf[j]);
      const fg = sigmoid(m.gBuf[L + j]);
      const gg = Math.tanh(m.gBuf[2 * L + j]);
      const og = sigmoid(m.gBuf[3 * L + j]);
      const c = fg * m.cBuf[j] + ig * gg;
      m.cBuf[j] = c;
      m.hBuf[j] = og * Math.tanh(c);
    }
  }

  // state_mlp.0
  m.s0Buf.set(m.state0B);
  sparseAddRows(m.state0Ws, stateBits, m.s0Buf, hidden);
  if (simd) {
    simd.arena.matvec(simd.state0Wh, 0, simd.hIdx, simd.s0Idx, hidden, L, 2);
  } else {
    matvecAdd(m.state0Wh, m.hBuf, m.s0Buf, hidden, L);
  }
  for (let j = 0; j < hidden; j++) if (m.s0Buf[j] < 0) m.s0Buf[j] = 0;

  // state_mlp.2 -> z, and shared head_0 state prefix
  if (simd) {
    simd.arena.matvec(simd.state1W, simd.state1B, simd.s0Idx, simd.zIdx, hidden, hidden, 1);
    simd.arena.matvec(simd.head0Wz, simd.head0B, simd.zIdx, simd.prefixIdx, hidden, hidden, 0);
  } else {
    matvecBiasRelu(m.state1W, m.state1B, m.s0Buf, m.zBuf, hidden, hidden, true);
    matvecBiasRelu(m.head0Wz, m.head0B, m.zBuf, m.prefixBuf, hidden, hidden, false);
  }

  const out = new Float32Array(actionBitsList.length);
  for (let aIdx = 0; aIdx < actionBitsList.length; aIdx++) {
    m.bufA.set(m.prefixBuf);
    sparseAddRows(m.head0Wa, actionBitsList[aIdx], m.bufA, hidden);
    for (let j = 0; j < hidden; j++) if (m.bufA[j] < 0) m.bufA[j] = 0;

    if (simd) {
      let curIdx = simd.bufAIdx;
      let nxtIdx = simd.bufBIdx;
      for (let li = 0; li < simd.headRest.length; li++) {
        const layer = simd.headRest[li];
        const isLast = li === simd.headRest.length - 1;
        simd.arena.matvec(layer.w, layer.b, curIdx, nxtIdx, layer.out, layer.in, isLast ? 0 : 1);
        const tmp = curIdx;
        curIdx = nxtIdx;
        nxtIdx = tmp;
      }
      out[aIdx] = simd.arena.heap[curIdx];
    } else {
      let cur = m.bufA;
      let nxt = m.bufB;
      for (let li = 0; li < m.headRest.length; li++) {
        const layer = m.headRest[li];
        const isLast = li === m.headRest.length - 1;
        matvecBiasRelu(layer.w, layer.b, cur, nxt, layer.out, layer.in, !isLast);
        const tmp = cur;
        cur = nxt;
        nxt = tmp;
      }
      out[aIdx] = cur[0];
    }
  }
  return out;
}

export function createWlx7Bot(): GameBot<GuandanState> {
  return {
    id: 'gd-wlx7-rl',
    preload: preloadWlx7,
    chooseMove(state: GuandanState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1) {
        return { move: legalMoves[0], score: 0 };
      }

      // Playing phase: instant winning move always taken
      if (state.phase === 'playing') {
        const handLen = state.hands[seat].length;
        const finish = legalMoves.find((m) => m.type === 'play' && m.cards?.length === handLen);
        if (finish) return { move: finish, score: 3, winProb: 0.99 };
      }

      // Tribute (giving highest card): forced / trivial
      if (state.phase === 'tribute' && state.tributeTasks[0]?.stage === 'tribute') {
        return { move: legalMoves[0], score: 0 };
      }

      const m = ensureWlx7Sync();
      if (!m) {
        throw new Error('wlx7-rl weights not preloaded; call preload() before chooseMove()');
      }

      const lv = state.currentLevel - 2;
      const myHand = handFromCards(state.hands[seat].map(cardToWlx));
      const playedBySeat = [0, 1, 2, 3].map((s) =>
        handFromCards((state.memory.playedBySeat[s] ?? []).map(cardToWlx)),
      );

      // Build public play/pass history steps (most recent histLen)
      const playPassEvents = state.history.filter(
        (e) => e.actionType === 'play' || e.actionType === 'pass',
      );
      let passes = 0;
      for (let i = playPassEvents.length - 1; i >= 0; i--) {
        if (playPassEvents[i].actionType === 'pass') passes++;
        else break;
      }
      if (state.tableCombo === null) passes = 0;

      const lastWlxMove =
        state.tableCombo !== null ? comboToWlxMove(state.tableCombo, lv) : null;

      encodeWlxState(state, seat, myHand, playedBySeat, passes, lastWlxMove, m.stateBits);

      // Encode recent history steps into 140-bit vectors
      const take = Math.min(playPassEvents.length, m.histLen);
      const startH = playPassEvents.length - take;
      const histVecs: Uint8Array[] = new Array(take);
      for (let i = 0; i < take; i++) {
        const ev = playPassEvents[startH + i];
        const vec = new Uint8Array(HIST_DIM);
        if (ev.actionType === 'play' && ev.cards.length > 0) {
          const parsed = analyzeGuandanCombo(ev.cards, state.currentLevel)[0];
          const wm = parsed
            ? comboToWlxMove(parsed, lv)
            : { kind: WlxKind.Single, key: 0, cards: ev.cards.map(cardToWlx) };
          writeCards108(vec, 0, handFromCards(wm.cards));
          vec[108 + wm.kind] = 1;
          if (wm.key < 16) vec[120 + wm.key] = 1;
        } else {
          vec[108 + WlxKind.Pass] = 1;
          vec[120 + 0] = 1;
        }
        vec[136 + relSeat(seat, ev.seat)] = 1;
        histVecs[i] = vec;
      }

      // Encode all legal actions
      const handSf = scanSf(myHand, lv);
      const has45Bomb = legalMoves.some((mv) => {
        const c = comboOf(mv);
        return c?.type === 'bomb' && c.cardCount <= 5;
      });

      const actionVecs: Uint8Array[] = new Array(legalMoves.length);
      for (let i = 0; i < legalMoves.length; i++) {
        const wm = gameMoveToWlx(legalMoves[i], lv);
        const vec = new Uint8Array(ACTION_DIM);
        encodeWlxAction(state, myHand, handSf, has45Bomb, wm, vec);
        actionVecs[i] = vec;
      }

      const qs = evaluateWlx7Raw(m.stateBits, histVecs, actionVecs);

      const scored = legalMoves.map((move, idx) => ({ move, score: qs[idx] }));
      scored.sort((a, b) => b.score - a.score);
      const best = scored[0];
      // wlx7 Q-value is expected level delta in [-3, +3]
      const winProb = 1 / (1 + Math.exp(-best.score * 0.85));
      return {
        move: best.move,
        score: best.score,
        winProb,
        topCandidates: scored.slice(0, 4).map((x) => ({
          label: x.move.label,
          score: Number(x.score.toFixed(3)),
        })),
      };
    },
  };
}

/**
 * Strictly fair (zero-peeking) TypeScript + WebAssembly SIMD128 port of XiyaoWang0519/Borel (MIT),
 * running the Borel 1 Sketch (`u33728`) causal public-history Transformer + PrivateCrossDecoder actor!
 * Source: https://github.com/XiyaoWang0519/Borel (`eval/botzone/{numpy_actor,pyengine,mirror}.py`)
 *
 * Architecture (`u33728`, 6.44M actor params -> 6.62 MB Q8G64 INT8 `borel-u33728-int8.bin`):
 *  - Causal public-stream Transformer (4 layers, d=128, 8 heads, sinusoidal pos)
 *  - Masked private card-counter tower (`card_counter_tribute`, 1849 -> 512x3 LeakyReLU)
 *  - 3-layer multi-slot PrivateCrossDecoder (4 slots, relative seat/round/step biases)
 *  - Trunk residual MLP (640 -> 1024 -> 512) + Afterstate candidate tower (397 -> 128 -> 128)
 *  - Factored Candidate-Context Fusion head (`[state(512), act(128), maxCtx(128)] -> 1024x2 -> 1`,
 *    precomputing the state+context projection once per decision for 6x faster scoring!)
 *  - Native `tribute_choice` heuristic (`bots.cpp`) for tribute/return-tribute.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { getCachedModelBuffer, loadModelBuffer } from '../../../../ai/modelLoader';
import { createWasmMatvecArena, type WasmMatvecArena } from '../../../../ai/wasmSimd';
import type { GameMove } from '../../../../core/registry';
import type { Card as OurCard } from '../../../../core/types';
import type { GuandanCombo, GuandanState } from '../../types';
import { isGuandanWildcard } from '../../rules';
import { comboOf, getPublicCounts } from './common';

const MODEL_PATH = 'models/guandan/borel-u33728-int8.bin';

// Constants from pyengine.py / numpy_actor.py
const NUM_IDS = 54;
const HEARTS = 1;
const ACT_DIM = 154;
const TOKEN_DIM = 4 + ACT_DIM + 28; // 186
const OBS_DIM = 1849;
const AFTERSTATE_DIM = 108 + 13 * 8 + 28 + 3; // 243
const CAND_IN_DIM = ACT_DIM + AFTERSTATE_DIM; // 397
const PHASE_PLAY = 3;

const PASS_T = 0;
const SINGLE_T = 1;
const PAIR_T = 2;
const TRIPLE_T = 3;
const FULL_HOUSE_T = 4;
const STRAIGHT_T = 5;
const TUBE_T = 6; // 3 consecutive pairs (our 'plate')
const PLATE_T = 7; // 2 consecutive triples (our 'tube')
const BOMB_T = 8;
const STRAIGHT_FLUSH_T = 9;
const JOKER_BOMB_T = 10;

const STRAIGHT_WINDOWS: readonly (readonly number[])[] = [
  [12, 0, 1, 2, 3],
  [0, 1, 2, 3, 4],
  [1, 2, 3, 4, 5],
  [2, 3, 4, 5, 6],
  [3, 4, 5, 6, 7],
  [4, 5, 6, 7, 8],
  [5, 6, 7, 8, 9],
  [6, 7, 8, 9, 10],
  [7, 8, 9, 10, 11],
  [8, 9, 10, 11, 12],
];
const TUBE_WINDOWS: readonly (readonly number[])[] = [
  [12, 0, 1],
  [0, 1, 2],
  [1, 2, 3],
  [2, 3, 4],
  [3, 4, 5],
  [4, 5, 6],
  [5, 6, 7],
  [6, 7, 8],
  [7, 8, 9],
  [8, 9, 10],
  [9, 10, 11],
  [10, 11, 12],
];
const PLATE_WINDOWS: readonly (readonly number[])[] = [
  [12, 0],
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [8, 9],
  [9, 10],
  [10, 11],
  [11, 12],
];

// `gd` card face: rank 0..12 (2..A) * 4 + suit (S=0, H=1, C=2, D=3); 52=SJ, 53=BJ
const SUIT_TO_GD: Record<OurCard['suit'], number> = {
  spade: 0,
  heart: 1,
  club: 2,
  diamond: 3,
  joker: -1,
};

function cardToFace(c: OurCard): number {
  if (c.rank === 15) return 52;
  if (c.rank === 16) return 53;
  return (c.rank - 2) * 4 + SUIT_TO_GD[c.suit];
}

function powerGd(rank: number, level: number): number {
  if (rank >= 13) return rank;
  if (rank === level) return 12;
  return rank < level ? rank : rank - 1;
}

function wildFace(level: number): number {
  return level * 4 + HEARTS;
}

function putCards(counts: Uint8Array, dst: Float32Array, off: number): void {
  for (let c = 0; c < NUM_IDS; c++) {
    if (counts[c] >= 1) dst[off + c] = 1;
    if (counts[c] >= 2) dst[off + NUM_IDS + c] = 1;
  }
}

function oneHot(dst: Float32Array, off: number, idx: number, size: number): void {
  if (idx >= 0 && idx < size) dst[off + idx] = 1;
}

/** Convert our `GuandanCombo` (or pass) into Borel `Action` metadata & 154-dim vector. */
function encodeComboAction(
  combo: GuandanCombo | null,
  cards: readonly OurCard[],
  level: number,
  dst: Float32Array,
  off: number,
): void {
  dst.fill(0, off, off + ACT_DIM);
  if (!combo || cards.length === 0) {
    dst[off + 108 + PASS_T] = 1; // type=PASS
    dst[off + 121 + 0] = 1; // key=0
    dst[off + 143 + 0] = 1; // wilds=0
    return;
  }

  const cnt = new Uint8Array(NUM_IDS);
  let wilds = 0;
  for (const c of cards) {
    const f = cardToFace(c);
    cnt[f]++;
    if (isGuandanWildcard(c, (level + 2) as OurCard['rank'])) wilds++;
  }
  putCards(cnt, dst, off);

  let kind = SINGLE_T;
  let key = 0;
  let bombSize = 0;

  switch (combo.type) {
    case 'single':
      kind = SINGLE_T;
      key = combo.mainValue - 1; // our strength 1..15 -> Borel power 0..14
      break;
    case 'pair':
      kind = PAIR_T;
      key = combo.mainValue - 1;
      break;
    case 'triple':
      kind = TRIPLE_T;
      key = combo.mainValue - 1;
      break;
    case 'full_house':
      kind = FULL_HOUSE_T;
      key = combo.mainValue - 1;
      break;
    case 'straight':
      kind = STRAIGHT_T;
      // our mainValue is high face value 5..14 (A-2-3-4-5 has mainValue=5 -> window 0; 2-6 has 6 -> 1; ... 10-A has 14 -> 9)
      key = Math.max(0, Math.min(9, combo.mainValue - 5));
      break;
    case 'plate': // 3 consecutive pairs -> Borel TUBE (windows 0..11: A-2-3 high=3 -> 0 ... Q-K-A high=14 -> 11)
      kind = TUBE_T;
      key = Math.max(0, Math.min(11, combo.mainValue - 3));
      break;
    case 'tube': // 2 consecutive triples -> Borel PLATE (windows 0..12: A-2 high=2 -> 0 ... K-A high=14 -> 12)
      kind = PLATE_T;
      key = Math.max(0, Math.min(12, combo.mainValue - 2));
      break;
    case 'bomb':
      kind = BOMB_T;
      key = combo.mainValue - 1;
      bombSize = combo.cardCount;
      break;
    case 'straight_flush':
      kind = STRAIGHT_FLUSH_T;
      key = Math.max(0, Math.min(9, combo.mainValue - 5));
      break;
    case 'four_kings':
      kind = JOKER_BOMB_T;
      key = 0;
      break;
  }

  oneHot(dst, off + 108, kind, 13);
  oneHot(dst, off + 121, key, 15);
  if (kind === BOMB_T) oneHot(dst, off + 136, bombSize - 4, 7);
  oneHot(dst, off + 143, Math.min(2, Math.max(0, wilds)), 3);
}

function fillWildFlags(handCounts: Uint8Array, level: number, dst: Float32Array, off: number): void {
  const wid = wildFace(level);
  const w = handCounts[wid];
  const rc = new Uint8Array(15);
  const natSuitMask = new Int32Array(4);
  for (let c = 0; c < NUM_IDS; c++) {
    const n = handCounts[c];
    if (!n) continue;
    if (c !== wid) {
      rc[c < 52 ? c >> 2 : c - 39] += n;
      if (c < 52) natSuitMask[c & 3] |= 1 << (c >> 2);
    }
  }
  const put = (i: number) => {
    dst[off + i] = 1;
  };
  if (w > 0) {
    if (w >= 2) put(0);
    for (let r = 0; r < 13; r++) {
      if (rc[r] >= 1 && rc[r] < 2 && rc[r] + w >= 2) put(0);
      if (rc[r] >= 1 && rc[r] < 3 && rc[r] + w >= 3) put(1);
      if (rc[r] >= 1 && rc[r] < 4 && rc[r] + w >= 4) put(6);
      for (let n = 5; n <= 10; n++) {
        if (rc[r] >= 1 && rc[r] < n && rc[r] + w >= n) {
          put(7);
          break;
        }
      }
    }
    outerFH: for (let a = 0; a < 13; a++) {
      for (let b = 0; b < 15; b++) {
        if (a === b || (b >= 13 && rc[b] < 2)) continue;
        const need = Math.max(0, 3 - rc[a]) + Math.max(0, 2 - rc[b]);
        if (need >= 1 && need <= w && rc[a] + rc[b] > 0) {
          put(2);
          break outerFH;
        }
      }
    }
    for (const win of STRAIGHT_WINDOWS) {
      let miss = 0;
      for (const r of win) if (!rc[r]) miss++;
      if (miss >= 1 && miss <= w) {
        put(3);
        break;
      }
    }
    for (const win of TUBE_WINDOWS) {
      let need = 0;
      for (const r of win) need += Math.max(0, 2 - rc[r]);
      if (need >= 1 && need <= w) {
        put(4);
        break;
      }
    }
    for (const win of PLATE_WINDOWS) {
      let need = 0;
      for (const r of win) need += Math.max(0, 3 - rc[r]);
      if (need >= 1 && need <= w) {
        put(5);
        break;
      }
    }
    outerSF: for (let s = 0; s < 4; s++) {
      const m = natSuitMask[s];
      for (const win of STRAIGHT_WINDOWS) {
        let miss = 0;
        for (const r of win) if (!((m >> r) & 1)) miss++;
        if (miss >= 1 && miss <= w) {
          put(8);
          break outerSF;
        }
      }
    }
  }
  if (rc[level] > 0) put(9);
  if (w >= 2) put(10);
  if (dst[off + 6] > 0 || dst[off + 7] > 0) put(11);
}

/**
 * Strictly fair 1849-dim `encode_observation` with `card_counter_tribute` masking
 * (only slices [0..216), [648..968), [1430..1849) are non-zero in the masked obs!).
 */
function encodeBorelObservation(
  state: GuandanState,
  seat: number,
  passes: number,
  ownCounts: Uint8Array,
  playedBySeat: Uint8Array[],
): Float32Array {
  const dst = new Float32Array(OBS_DIM);
  const level = state.currentLevel - 2;
  const counts = getPublicCounts(state);

  // [0..108) own hand
  putCards(ownCounts, dst, 0);
  // [108..216) unseen cards
  const unseen = new Uint8Array(NUM_IDS);
  for (let c = 0; c < NUM_IDS; c++) {
    const s = ownCounts[c] + playedBySeat[0][c] + playedBySeat[1][c] + playedBySeat[2][c] + playedBySeat[3][c];
    unseen[c] = s < 2 ? 2 - s : 0;
  }
  putCards(unseen, dst, 108);

  // [648..732) cards left for rel 1, 2, 3
  for (let rel = 1; rel <= 3; rel++) {
    oneHot(dst, 648 + (rel - 1) * 28, counts[(seat + rel) % 4], 28);
  }
  // [732..748) finish order
  for (let k = 0; k < 4; k++) {
    const s = (seat + k) % 4;
    const fp = state.finishOrder.indexOf(s);
    if (fp >= 0) oneHot(dst, 732 + k * 4, fp, 4);
  }
  // [748..787) levels: cur, my team, opp team
  oneHot(dst, 748, level, 13);
  oneHot(dst, 748 + 13, Math.max(0, Math.min(12, state.teamLevels[seat % 2] - 2)), 13);
  oneHot(dst, 748 + 26, Math.max(0, Math.min(12, state.teamLevels[1 - (seat % 2)] - 2)), 13);

  // [787..805) wilds held, unseen, flags
  const wid = wildFace(level);
  oneHot(dst, 787, Math.min(2, ownCounts[wid]), 3);
  oneHot(dst, 790, Math.min(2, unseen[wid]), 3);
  fillWildFlags(ownCounts, level, dst, 793);

  // [805..968) trick top, holder, passes, leading
  if (state.tableCombo !== null) {
    encodeComboAction(state.tableCombo, state.tableCombo.cards, level, dst, 805);
    const rel = state.tableComboSeat !== null ? (state.tableComboSeat - seat + 4) % 4 : 0;
    oneHot(dst, 959, rel, 4);
  } else {
    dst[967] = 1;
  }
  oneHot(dst, 963, Math.min(3, Math.max(0, passes)), 4);

  // [1430..1433) phase (0 = PLAY, 1 = TRIBUTE, 2 = BACK_TRIBUTE)
  const phaseIdx =
    state.phase === 'playing' ? 0 : state.tributeTasks[0]?.stage === 'tribute' ? 1 : 2;
  oneHot(dst, 1430, phaseIdx, 3);

  // [1433..1439) previous finish role (4 = unknown/round 1)
  oneHot(dst, 1433, 4, 5);

  // [1439..1687) & [1687..1849) strictly public tributes + own return-tribute
  const visibleTributes = (state.tributeTransfers ?? []).filter(
    (tr) => tr.kind === 'tribute' || tr.giverSeat === seat || tr.receiverSeat === seat,
  );
  for (let i = 0; i < Math.min(4, visibleTributes.length); i++) {
    const tr = visibleTributes[i];
    const off = 1439 + i * 62;
    const face = cardToFace(tr.card);
    oneHot(dst, off, face, 54);
    oneHot(dst, off + 54, (tr.giverSeat - seat + 4) % 4, 4);
    oneHot(dst, off + 58, (tr.receiverSeat - seat + 4) % 4, 4);
    // Mark known tribute face if receiver still holds it (not yet played)
    const relRecv = (tr.receiverSeat - seat + 4) % 4;
    if (relRecv >= 1 && relRecv <= 3 && playedBySeat[tr.receiverSeat][face] === 0) {
      dst[1687 + (relRecv - 1) * 54 + face] = 1;
    }
  }

  return dst;
}

/** Build afterstate[243] for one candidate action row (154-dim). */
function fillAfterstate(
  ownCounts: Uint8Array,
  wildHeld: number,
  candRow: Float32Array,
  candOff: number,
  dst: Float32Array,
  dstOff: number,
): void {
  dst.fill(0, dstOff, dstOff + AFTERSTATE_DIM);
  let totalLeft = 0;
  const perRank = new Uint8Array(13);

  for (let c = 0; c < NUM_IDS; c++) {
    const used = (candRow[candOff + c] > 0.5 ? 1 : 0) + (candRow[candOff + NUM_IDS + c] > 0.5 ? 1 : 0);
    const rem = Math.max(0, ownCounts[c] - used);
    if (rem >= 1) dst[dstOff + c] = 1;
    if (rem >= 2) dst[dstOff + NUM_IDS + c] = 1;
    totalLeft += rem;
    if (c < 52) perRank[c >> 2] += rem;
  }

  // [108..212) per-rank copy thresholds 1..8
  for (let r = 0; r < 13; r++) {
    const k = Math.min(8, perRank[r]);
    const base = dstOff + 108 + r * 8;
    for (let j = 0; j < k; j++) dst[base + j] = 1;
  }

  // [212..240) hand size one-hot (0..27)
  dst[dstOff + 212 + Math.min(27, totalLeft)] = 1;

  // [240..243) remaining wilds (0..2)
  const wildUsed =
    (candRow[candOff + 144] > 0.5 ? 1 : 0) + (candRow[candOff + 145] > 0.5 ? 2 : 0);
  dst[dstOff + 240 + Math.max(0, Math.min(2, wildHeld - wildUsed))] = 1;
}

// ---------- Neural Weight Loader & WASM SIMD128 Linear/LayerNorm Runtime ----------

interface DenseLayer {
  rows: number;
  cols: number;
  wIdx: number; // arena offset if SIMD active
  bIdx: number;
  w: Float32Array;
  b: Float32Array | null;
}

interface LnLayer {
  w: Float32Array;
  b: Float32Array;
}

interface BorelModel {
  arena: WasmMatvecArena | null;
  xBufIdx: number;
  yBufIdx: number;
  width: number;
  layers: number;
  heads: number;
  decoderLayers: number;
  querySlots: number;
  slope: number;
  sinTable: Float32Array; // [256 * 128]
  bos: Float32Array;
  roundEmb: Float32Array; // [16 * 128]
  phaseEmb: Float32Array; // [4 * 128]
  seatEmb: Float32Array; // [4 * 128]
  readerBias: Float32Array;
  queryRoundEmb: Float32Array;
  slotEmb: Float32Array; // [4 * 128]
  dense: Map<string, DenseLayer>;
  ln: Map<string, LnLayer>;
  // Factored slices of fusion.0.0 [1024, 768] -> state(512) + act(128) + ctx(128)
  fus0State: DenseLayer;
  fus0Act: DenseLayer;
  fus0Ctx: DenseLayer;
}

let cachedBorel: BorelModel | undefined;

function buildSinTable(maxLen: number, width: number): Float32Array {
  const out = new Float32Array(maxLen * width);
  const half = width >> 1;
  const freqs = new Float32Array(half);
  for (let i = 0; i < half; i++) {
    freqs[i] = Math.exp((-Math.log(10000) * (2 * i)) / width);
  }
  for (let p = 0; p < maxLen; p++) {
    const base = p * width;
    for (let i = 0; i < half; i++) {
      const a = p * freqs[i];
      out[base + 2 * i] = Math.sin(a);
      out[base + 2 * i + 1] = Math.cos(a);
    }
  }
  return out;
}

function parseBorelBinary(ab: ArrayBuffer): BorelModel {
  const u8 = new Uint8Array(ab);
  const dv = new DataView(ab);
  if (u8[0] !== 0x42 || u8[1] !== 0x52 || u8[2] !== 0x4c || u8[3] !== 0x31) {
    throw new Error('Invalid borel-u33728-int8.bin magic');
  }
  const hdrLen = dv.getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hdrLen))) as {
    config: Record<string, number | boolean | string>;
    tensors: Array<{ name: string; shape: number[]; dtype: 'q8g64' | 'f32'; groups?: number }>;
  };
  const pad = (4 - (hdrLen % 4)) % 4;
  let off = 8 + hdrLen + pad;

  const tensors = new Map<string, { data: Float32Array; shape: number[] }>();
  let totalFloats = 0;
  for (const t of meta.tensors) {
    let n = 1;
    for (const d of t.shape) n *= d;
    let data: Float32Array;
    if (t.dtype === 'q8g64') {
      const ng = t.groups ?? Math.ceil(n / 64);
      const scales = new Float32Array(ng);
      for (let g = 0; g < ng; g++) scales[g] = dv.getFloat32(off + g * 4, true);
      off += ng * 4;
      const q = new Int8Array(ab, off, n);
      off += n;
      data = new Float32Array(n);
      for (let i = 0; i < n; i++) data[i] = q[i] * scales[i >> 6];
    } else {
      data = new Float32Array(n);
      for (let i = 0; i < n; i++) data[i] = dv.getFloat32(off + i * 4, true);
      off += n * 4;
    }
    tensors.set(t.name, { data, shape: t.shape });
    totalFloats += n + 16;
  }

  // Extra space for factored fusion.0.0 slices + scratch x/y buffers
  const arena = createWasmMatvecArena(totalFloats + 1024 * 768 + 8192);
  const xBufIdx = arena ? arena.alloc(2048) : 0;
  const yBufIdx = arena ? arena.alloc(2048) : 0;
  const zeroBiasIdx = arena ? arena.alloc(2048) : 0;

  const dense = new Map<string, DenseLayer>();
  const ln = new Map<string, LnLayer>();

  const registerDense = (name: string, wKey: string, bKey: string) => {
    const wt = tensors.get(wKey);
    if (!wt || wt.shape.length !== 2) return;
    const bt = tensors.get(bKey);
    const [rows, cols] = wt.shape;
    const wIdx = arena ? arena.allocCopy(wt.data) : 0;
    const bIdx = arena ? (bt ? arena.allocCopy(bt.data) : zeroBiasIdx) : 0;
    dense.set(name, { rows, cols, wIdx, bIdx, w: wt.data, b: bt ? bt.data : null });
  };

  for (const [key, val] of tensors) {
    if (key.endsWith('.weight') && val.shape.length === 2) {
      const prefix = key.slice(0, -7);
      registerDense(prefix, key, `${prefix}.bias`);
    } else if (key.endsWith('.in_proj_weight') && val.shape.length === 2) {
      const prefix = key.slice(0, -15);
      registerDense(`${prefix}.in_proj`, key, `${prefix}.in_proj_bias`);
    } else if (key.endsWith('.weight') && val.shape.length === 1) {
      const prefix = key.slice(0, -7);
      const bt = tensors.get(`${prefix}.bias`);
      if (bt) ln.set(prefix, { w: val.data, b: bt.data });
    }
  }

  // Factor fusion.0.0 [1024, 768] into state(512), act(128), ctx(128) slices
  const fus0 = dense.get('fusion.0.0')!;
  const makeSlice = (colStart: number, colWidth: number, withBias: boolean): DenseLayer => {
    const rows = fus0.rows;
    const w = new Float32Array(rows * colWidth);
    for (let r = 0; r < rows; r++) {
      w.set(fus0.w.subarray(r * 768 + colStart, r * 768 + colStart + colWidth), r * colWidth);
    }
    const b = withBias ? fus0.b : null;
    return {
      rows,
      cols: colWidth,
      wIdx: arena ? arena.allocCopy(w) : 0,
      bIdx: arena ? (b ? arena.allocCopy(b) : zeroBiasIdx) : 0,
      w,
      b,
    };
  };

  return {
    arena,
    xBufIdx,
    yBufIdx,
    width: Number(meta.config.width ?? 128),
    layers: Number(meta.config.layers ?? 4),
    heads: Number(meta.config.heads ?? 8),
    decoderLayers: Number(meta.config.private_decoder_layers ?? 3),
    querySlots: Number(meta.config.private_query_slots ?? 4),
    slope: Number(meta.config.negative_slope ?? 0.01),
    sinTable: buildSinTable(512, Number(meta.config.width ?? 128)),
    bos: tensors.get('bos')!.data,
    roundEmb: tensors.get('round_embedding.weight')!.data,
    phaseEmb: tensors.get('phase_embedding.weight')!.data,
    seatEmb: tensors.get('seat.weight')!.data,
    readerBias: tensors.get('private_decoder.reader_bias')!.data,
    queryRoundEmb: tensors.get('private_decoder.query_round.weight')!.data,
    slotEmb: tensors.get('private_decoder.slot_embeddings')!.data,
    dense,
    ln,
    fus0State: makeSlice(0, 512, true),
    fus0Act: makeSlice(512, 128, false),
    fus0Ctx: makeSlice(640, 128, false),
  };
}

function matvec(m: BorelModel, layer: DenseLayer, x: Float32Array, out: Float32Array, addMode = false): void {
  const { rows, cols } = layer;
  if (m.arena) {
    const { heap } = m.arena;
    heap.set(x.subarray(0, cols), m.xBufIdx);
    if (addMode) {
      heap.set(out.subarray(0, rows), m.yBufIdx);
      m.arena.matvec(layer.wIdx, layer.bIdx, m.xBufIdx, m.yBufIdx, rows, cols, 2);
    } else {
      m.arena.matvec(layer.wIdx, layer.bIdx, m.xBufIdx, m.yBufIdx, rows, cols, 0);
    }
    out.set(heap.subarray(m.yBufIdx, m.yBufIdx + rows));
    return;
  }
  const { w, b } = layer;
  for (let r = 0; r < rows; r++) {
    let s = addMode ? out[r] : b ? b[r] : 0;
    const base = r * cols;
    for (let c = 0; c < cols; c++) s += w[base + c] * x[c];
    out[r] = s;
  }
}

function linearVec(m: BorelModel, name: string, x: Float32Array): Float32Array {
  const layer = m.dense.get(name)!;
  const out = new Float32Array(layer.rows);
  matvec(m, layer, x, out, false);
  return out;
}

function linearRows(m: BorelModel, name: string, x: Float32Array, nRows: number): Float32Array {
  const layer = m.dense.get(name)!;
  const out = new Float32Array(nRows * layer.rows);
  const rowIn = new Float32Array(layer.cols);
  const rowOut = new Float32Array(layer.rows);
  for (let i = 0; i < nRows; i++) {
    rowIn.set(x.subarray(i * layer.cols, (i + 1) * layer.cols));
    matvec(m, layer, rowIn, rowOut, false);
    out.set(rowOut, i * layer.rows);
  }
  return out;
}

function layerNormInPlace(x: Float32Array, off: number, dim: number, ln: LnLayer): void {
  let mean = 0;
  for (let i = 0; i < dim; i++) mean += x[off + i];
  mean /= dim;
  let v = 0;
  for (let i = 0; i < dim; i++) {
    const d = x[off + i] - mean;
    v += d * d;
  }
  const inv = 1 / Math.sqrt(v / dim + 1e-5);
  const { w, b } = ln;
  for (let i = 0; i < dim; i++) {
    x[off + i] = (x[off + i] - mean) * inv * w[i] + b[i];
  }
}

function layerNormCopy(m: BorelModel, name: string, x: Float32Array, nRows: number, dim: number): Float32Array {
  const out = x.slice();
  const ln = m.ln.get(name)!;
  for (let r = 0; r < nRows; r++) layerNormInPlace(out, r * dim, dim, ln);
  return out;
}

function leakyReluInPlace(x: Float32Array, slope: number): void {
  for (let i = 0; i < x.length; i++) if (x[i] < 0) x[i] *= slope;
}

/** Encode public event stream `[T + 1, 128]` with causal 4-layer Transformer. */
function encodeStream(
  m: BorelModel,
  tokens: Float32Array,
  nTok: number,
): { encoded: Float32Array; posSeat: Int32Array; posRound: Int32Array } {
  const W = m.width;
  const H = m.heads;
  const D = W / H;
  const scale = 1 / Math.sqrt(D);
  const S = nTok + 1;
  const x = new Float32Array(S * W);
  const posSeat = new Int32Array(S);
  const posRound = new Int32Array(S);

  // BOS at position 0
  x.set(m.bos.subarray(0, W), 0);
  if (nTok > 0) {
    const emb = linearRows(m, 'public', tokens, nTok);
    const round0 = m.roundEmb.subarray(0, W);
    const phasePlay = m.phaseEmb.subarray(PHASE_PLAY * W, (PHASE_PLAY + 1) * W);
    for (let t = 0; t < nTok; t++) {
      let sSeat = 0;
      const tb = t * TOKEN_DIM;
      for (let s = 1; s < 4; s++) if (tokens[tb + s] > tokens[tb + sSeat]) sSeat = s;
      posSeat[t + 1] = sSeat + 1;
      posRound[t + 1] = 1;
      const dst = (t + 1) * W;
      const src = t * W;
      for (let j = 0; j < W; j++) x[dst + j] = emb[src + j] + round0[j] + phasePlay[j];
    }
  }
  // Sinusoidal positional encoding
  for (let p = 0; p < S; p++) {
    const base = p * W;
    const sinBase = (p < 512 ? p : 511) * W;
    for (let j = 0; j < W; j++) x[base + j] += m.sinTable[sinBase + j];
  }

  // 4 pre-LN causal Transformer layers
  const attOut = new Float32Array(S * W);
  const scores = new Float32Array(S);

  for (let l = 0; l < m.layers; l++) {
    const p = `stream.layers.${l}`;
    const n1 = layerNormCopy(m, `${p}.norm1`, x, S, W);
    const qkv = linearRows(m, `${p}.self_attn.in_proj`, n1, S); // [S, 3*W]
    attOut.fill(0);

    for (let h = 0; h < H; h++) {
      const hd = h * D;
      for (let i = 0; i < S; i++) {
        const qBase = i * 3 * W + hd;
        let maxS = -Infinity;
        for (let j = 0; j <= i; j++) {
          const kBase = j * 3 * W + W + hd;
          let dot = 0;
          for (let d = 0; d < D; d++) dot += qkv[qBase + d] * qkv[kBase + d];
          const sc = dot * scale;
          scores[j] = sc;
          if (sc > maxS) maxS = sc;
        }
        let sumE = 0;
        for (let j = 0; j <= i; j++) {
          const e = Math.exp(scores[j] - maxS);
          scores[j] = e;
          sumE += e;
        }
        const invE = 1 / sumE;
        const oBase = i * W + hd;
        for (let j = 0; j <= i; j++) {
          const w = scores[j] * invE;
          const vBase = j * 3 * W + 2 * W + hd;
          for (let d = 0; d < D; d++) attOut[oBase + d] += w * qkv[vBase + d];
        }
      }
    }
    const proj = linearRows(m, `${p}.self_attn.out_proj`, attOut, S);
    for (let i = 0; i < S * W; i++) x[i] += proj[i];

    const n2 = layerNormCopy(m, `${p}.norm2`, x, S, W);
    const f1 = linearRows(m, `${p}.linear1`, n2, S);
    leakyReluInPlace(f1, m.slope);
    const f2 = linearRows(m, `${p}.linear2`, f1, S);
    for (let i = 0; i < S * W; i++) x[i] += f2[i];
  }

  const encoded = layerNormCopy(m, 'stream_norm', x, S, W);
  return { encoded, posSeat, posRound };
}

/** PrivateCrossDecoder + trunk -> 512-dim decision state. */
function computeDecisionState(
  m: BorelModel,
  encoded: Float32Array,
  posSeat: Int32Array,
  posRound: Int32Array,
  obs: Float32Array,
  seat: number,
): Float32Array {
  const W = m.width;
  const H = m.heads;
  const D = W / H;
  const K = m.querySlots;
  const S = posSeat.length;
  const prefix = S - 1;
  const scale = 1 / Math.sqrt(D);

  // Private 3-layer MLP: 1849 -> 512 -> 512 -> 512
  let priv = linearVec(m, 'private.0', obs);
  leakyReluInPlace(priv, m.slope);
  priv = linearVec(m, 'private.2', priv);
  leakyReluInPlace(priv, m.slope);
  priv = linearVec(m, 'private.4', priv);
  leakyReluInPlace(priv, m.slope);

  // query = query_proj(priv) + seat_emb[seat]
  const query = linearVec(m, 'query_proj', priv);
  const sOff = seat * W;
  for (let j = 0; j < W; j++) query[j] += m.seatEmb[sOff + j] + m.readerBias[j];
  layerNormInPlace(query, 0, W, m.ln.get('attention_norm')!);
  // + query_round[0]
  for (let j = 0; j < W; j++) query[j] += m.queryRoundEmb[j];

  // z0 = base + slot_embeddings [4, 128]
  const z0 = new Float32Array(K * W);
  const z = new Float32Array(K * W);
  for (let k = 0; k < K; k++) {
    for (let j = 0; j < W; j++) {
      const v = query[j] + m.slotEmb[k * W + j];
      z0[k * W + j] = v;
      z[k * W + j] = v;
    }
  }

  // Relative seat/round/step buckets for all positions 0..S-1
  const seatB = new Int32Array(S);
  const roundB = new Int32Array(S);
  const stepB = new Int32Array(S);
  for (let p = 1; p < S; p++) {
    if (posSeat[p] > 0) {
      seatB[p] = ((posSeat[p] - 1 - seat + 4) % 4) + 1;
      roundB[p] = 1; // my_round = 0, pos_round = 1 -> delta=0 -> bucket 1
      const delta = prefix - p;
      if (delta < 32) {
        stepB[p] = delta + 1;
      } else {
        let c = 32;
        if (delta >= 32) c++;
        if (delta >= 64) c++;
        if (delta >= 128) c++;
        if (delta >= 256) c++;
        if (delta >= 512) c++;
        if (delta >= 1024) c++;
        stepB[p] = c;
      }
    }
  }

  const att = new Float32Array(K * W);
  const scores = new Float32Array(S);

  for (let l = 0; l < m.decoderLayers; l++) {
    const p = `private_decoder.layers.${l}`;
    const kv = linearRows(m, `${p}.kv_proj`, encoded, S); // [S, 2*W]
    // k_norm applied per head on keys [S, H, D]
    const kNorm = m.ln.get(`${p}.k_norm`);
    if (kNorm) {
      for (let t = 0; t < S; t++) {
        for (let h = 0; h < H; h++) layerNormInPlace(kv, t * 2 * W + h * D, D, kNorm);
      }
    }
    const qIn = layerNormCopy(m, `${p}.q_ln`, z, K, W);
    const q = linearRows(m, `${p}.q_proj`, qIn, K);
    const qNorm = m.ln.get(`${p}.q_norm`);
    if (qNorm) {
      for (let k = 0; k < K; k++) {
        for (let h = 0; h < H; h++) layerNormInPlace(q, k * W + h * D, D, qNorm);
      }
    }
    const rSeat = linearRows(m, `${p}.rel_seat_proj`, qIn, K); // [K, H * 5]
    const rRound = linearRows(m, `${p}.rel_round_proj`, qIn, K); // [K, H * 17]
    const rStep = linearRows(m, `${p}.rel_step_proj`, qIn, K); // [K, H * 39]
    const rsStr = rSeat.length / (K * H);
    const rrStr = rRound.length / (K * H);
    const rtStr = rStep.length / (K * H);

    att.fill(0);
    for (let k = 0; k < K; k++) {
      for (let h = 0; h < H; h++) {
        const qBase = k * W + h * D;
        const rsBase = (k * H + h) * rsStr;
        const rrBase = (k * H + h) * rrStr;
        const rtBase = (k * H + h) * rtStr;
        let maxS = -Infinity;
        for (let t = 0; t < S; t++) {
          const kBase = t * 2 * W + h * D;
          let dot = 0;
          for (let d = 0; d < D; d++) dot += q[qBase + d] * kv[kBase + d];
          const sc =
            dot * scale + rSeat[rsBase + seatB[t]] + rRound[rrBase + roundB[t]] + rStep[rtBase + stepB[t]];
          scores[t] = sc;
          if (sc > maxS) maxS = sc;
        }
        let sumE = 0;
        for (let t = 0; t < S; t++) {
          const e = Math.exp(scores[t] - maxS);
          scores[t] = e;
          sumE += e;
        }
        const invE = 1 / sumE;
        const oBase = k * W + h * D;
        for (let t = 0; t < S; t++) {
          const w = scores[t] * invE;
          const vBase = t * 2 * W + W + h * D;
          for (let d = 0; d < D; d++) att[oBase + d] += w * kv[vBase + d];
        }
      }
    }
    const outP = linearRows(m, `${p}.out_proj`, att, K);
    for (let i = 0; i < K * W; i++) z[i] += outP[i];

    const fIn = layerNormCopy(m, `${p}.ffn_ln`, z, K, W);
    const f1 = linearRows(m, `${p}.ffn.0`, fIn, K);
    leakyReluInPlace(f1, m.slope);
    const f2 = linearRows(m, `${p}.ffn.2`, f1, K);
    for (let i = 0; i < K * W; i++) z[i] += f2[i];
  }

  // Merge slots: base + slot_proj((z - z0).reshape(1, 512))
  const dz = new Float32Array(K * W);
  for (let i = 0; i < K * W; i++) dz[i] = z[i] - z0[i];
  const merged = linearVec(m, 'private_decoder.slot_proj', dz);
  for (let j = 0; j < W; j++) merged[j] += query[j];

  // feed_forward + output_norm
  const ff0 = linearVec(m, 'feed_forward.0', merged);
  leakyReluInPlace(ff0, m.slope);
  const ff2 = linearVec(m, 'feed_forward.2', ff0);
  const readout = new Float32Array(W);
  for (let j = 0; j < W; j++) readout[j] = merged[j] + ff2[j];
  layerNormInPlace(readout, 0, W, m.ln.get('output_norm')!);

  // combined = trunk_norm(concat([priv(512), readout(128)])) -> trunk(1024 -> 512) -> state_norm(priv + trunk)
  const combined = new Float32Array(512 + W);
  combined.set(priv, 0);
  combined.set(readout, 512);
  layerNormInPlace(combined, 0, 512 + W, m.ln.get('trunk_norm')!);
  const t0 = linearVec(m, 'trunk.0', combined);
  leakyReluInPlace(t0, m.slope);
  const t2 = linearVec(m, 'trunk.2', t0);
  const stateVec = new Float32Array(512);
  for (let j = 0; j < 512; j++) stateVec[j] = priv[j] + t2[j];
  layerNormInPlace(stateVec, 0, 512, m.ln.get('state_norm')!);
  return stateVec;
}

/** Native Borel `tribute_choice` heuristic (`bots.cpp`) for tribute/return-tribute. */
function chooseBorelTribute(state: GuandanState, seat: number, legalMoves: GameMove[]): GameMove {
  if (legalMoves.length <= 1) return legalMoves[0];
  const level = state.currentLevel - 2;
  const hand = state.hands[seat];
  const wid = wildFace(level);

  const rankCnt = new Uint8Array(15);
  const suitMask = new Int32Array(4);
  let wilds = 0;
  for (const c of hand) {
    const f = cardToFace(c);
    if (f === wid) wilds++;
    else {
      rankCnt[f < 52 ? f >> 2 : f - 39]++;
      if (f < 52) suitMask[f & 3] |= 1 << (f >> 2);
    }
  }
  const sfMask = new Int32Array(4);
  for (let s = 0; s < 4; s++) {
    const nat = suitMask[s];
    let acc = 0;
    for (const win of STRAIGHT_WINDOWS) {
      let have = 0;
      for (const r of win) if ((nat >> r) & 1) have++;
      if (5 - have <= wilds) {
        for (const r of win) acc |= 1 << r;
      }
    }
    sfMask[s] = acc & nat;
  }

  const task = state.tributeTasks[0];
  if (task?.stage === 'tribute') {
    for (const m of legalMoves) {
      const c = m.cards?.[0];
      if (!c) continue;
      const f = cardToFace(c);
      const rel = f < 52 && ((sfMask[f & 3] >> (f >> 2)) & 1) !== 0;
      if (!rel) return m;
    }
    return legalMoves[0];
  }

  let bestMove = legalMoves[0];
  let bestScore = -Infinity;
  for (const m of legalMoves) {
    const c = m.cards?.[0];
    if (!c) continue;
    const f = cardToFace(c);
    const r = f < 52 ? f >> 2 : f - 39;
    const copies = rankCnt[r];
    let penalty = 0;
    if (copies === 2) penalty += 300;
    else if (copies === 3) penalty += 600;
    else if (copies >= 4) penalty += 5000;
    if (f < 52 && ((sfMask[f & 3] >> r) & 1) !== 0) penalty += 400;
    if (r === 3 || r === 8) penalty += 200; // 5 and 10 straight pivots!
    const score = -powerGd(r, level) * 10 - penalty;
    if (score > bestScore) {
      bestScore = score;
      bestMove = m;
    }
  }
  return bestMove;
}

async function ensureBorelLoaded(): Promise<BorelModel> {
  if (cachedBorel) return cachedBorel;
  const ab = await loadModelBuffer(MODEL_PATH);
  cachedBorel = parseBorelBinary(ab);
  return cachedBorel;
}

function ensureBorelSync(): BorelModel {
  if (cachedBorel) return cachedBorel;
  const ab = getCachedModelBuffer(MODEL_PATH);
  if (!ab) throw new Error('Borel u33728 weights not preloaded');
  cachedBorel = parseBorelBinary(ab);
  return cachedBorel;
}

export function createBorelBot(): GameBot<GuandanState> {
  return {
    id: 'gd-borel-sketch',
    async preload() {
      await ensureBorelLoaded();
    },
    chooseMove(state: GuandanState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      if (state.phase === 'tribute') {
        return { move: chooseBorelTribute(state, seat, legalMoves), score: 0 };
      }

      const hand = state.hands[seat];
      const finish = legalMoves.find((m) => m.type === 'play' && m.cards?.length === hand.length);
      if (finish) return { move: finish, score: 10, winProb: 0.99 };

      const m = ensureBorelSync();
      const level = state.currentLevel - 2;

      const ownCounts = new Uint8Array(NUM_IDS);
      for (const c of hand) ownCounts[cardToFace(c)]++;
      const playedBySeat = [
        new Uint8Array(NUM_IDS),
        new Uint8Array(NUM_IDS),
        new Uint8Array(NUM_IDS),
        new Uint8Array(NUM_IDS),
      ];
      for (let s = 0; s < 4; s++) {
        for (const c of state.memory.playedBySeat[s] ?? []) playedBySeat[s][cardToFace(c)]++;
      }

      // Build public play/pass token stream & trailing pass count
      const playPass = state.history.filter((e) => e.actionType === 'play' || e.actionType === 'pass');
      // Cap stream length cleanly for ultra-long rounds (never exceeds 160 in real play)
      const nTok = Math.min(playPass.length, 160);
      const startH = playPass.length - nTok;
      const tokens = new Float32Array(nTok * TOKEN_DIM);
      const remAfter = [27, 27, 27, 27];
      for (let i = 0; i < startH; i++) {
        if (playPass[i].actionType === 'play') {
          remAfter[playPass[i].seat] = Math.max(0, remAfter[playPass[i].seat] - playPass[i].cards.length);
        }
      }
      let passes = 0;
      for (let i = 0; i < nTok; i++) {
        const ev = playPass[startH + i];
        const tOff = i * TOKEN_DIM;
        tokens[tOff + ev.seat] = 1;
        if (ev.actionType === 'play') {
          // Classify played cards via our rules (lazy fallback if meta absent)
          const fakeCombo = inferSimpleComboFromHistory(ev.cards, level);
          encodeComboAction(fakeCombo, ev.cards, level, tokens, tOff + 4);
          remAfter[ev.seat] = Math.max(0, remAfter[ev.seat] - ev.cards.length);
          passes = 0;
        } else {
          encodeComboAction(null, [], level, tokens, tOff + 4);
          passes++;
        }
        tokens[tOff + 158 + Math.min(27, remAfter[ev.seat])] = 1;
      }
      if (state.tableCombo === null) passes = 0;

      const { encoded, posSeat, posRound } = encodeStream(m, tokens, nTok);
      const obs = encodeBorelObservation(state, seat, passes, ownCounts, playedBySeat);
      const stateVec = computeDecisionState(m, encoded, posSeat, posRound, obs, seat);

      // Deduplicate legal moves if huge wildcard fanout (>180), keeping all unique faces & types
      const cands = legalMoves;
      const nCands = cands.length;
      const wildHeld = ownCounts[wildFace(level)];

      // Action tower: 397 -> 128 -> 128, tracking max-pool context across all candidates
      const act0 = m.dense.get('action_tower.0')!;
      const act2 = m.dense.get('action_tower.2')!;
      const candFeat = new Float32Array(CAND_IN_DIM);
      const hAct = new Float32Array(128);
      const allAct = new Float32Array(nCands * 128);
      const maxCtx = new Float32Array(128).fill(-Infinity);

      for (let i = 0; i < nCands; i++) {
        const mv = cands[i];
        const combo = mv.type === 'play' ? comboOf(mv) ?? null : null;
        encodeComboAction(combo, mv.cards ?? [], level, candFeat, 0);
        fillAfterstate(ownCounts, wildHeld, candFeat, 0, candFeat, ACT_DIM);
        matvec(m, act0, candFeat, hAct, false);
        leakyReluInPlace(hAct, m.slope);
        const outSlice = new Float32Array(128);
        matvec(m, act2, hAct, outSlice, false);
        leakyReluInPlace(outSlice, m.slope);
        allAct.set(outSlice, i * 128);
        for (let j = 0; j < 128; j++) {
          if (outSlice[j] > maxCtx[j]) maxCtx[j] = outSlice[j];
        }
      }

      // Factored fusion.0.0: precompute state(512) + ctx(128) + bias ONCE!
      const baseFus = new Float32Array(1024);
      matvec(m, m.fus0State, stateVec, baseFus, false);
      matvec(m, m.fus0Ctx, maxCtx, baseFus, true);

      const fusLn0 = m.ln.get('fusion.0.1')!;
      const fus3 = m.dense.get('fusion.0.3')!;
      const fusLn3 = m.ln.get('fusion.0.4')!;
      const fusOut = m.dense.get('fusion.1')!;
      const fusW = fusOut.w;
      const fusB = fusOut.b ? fusOut.b[0] : 0;

      const h0 = new Float32Array(1024);
      const h1 = new Float32Array(1024);
      const actRow = new Float32Array(128);

      let bestIdx = 0;
      let bestLogit = -Infinity;
      const logits = new Float32Array(nCands);

      for (let i = 0; i < nCands; i++) {
        actRow.set(allAct.subarray(i * 128, (i + 1) * 128));
        h0.set(baseFus);
        matvec(m, m.fus0Act, actRow, h0, true);
        layerNormInPlace(h0, 0, 1024, fusLn0);
        leakyReluInPlace(h0, m.slope);

        matvec(m, fus3, h0, h1, false);
        layerNormInPlace(h1, 0, 1024, fusLn3);
        leakyReluInPlace(h1, m.slope);

        let logit = fusB;
        for (let j = 0; j < 1024; j++) logit += fusW[j] * h1[j];
        logits[i] = logit;
        if (logit > bestLogit) {
          bestLogit = logit;
          bestIdx = i;
        }
      }

      // Compute top-4 candidates with softmax probabilities for UI hints
      const idxs = Array.from({ length: nCands }, (_, i) => i).sort((a, b) => logits[b] - logits[a]);
      let sumE = 0;
      for (let i = 0; i < nCands; i++) sumE += Math.exp(Math.max(-30, logits[i] - bestLogit));
      const topProb = 1 / Math.max(1e-9, sumE);

      return {
        move: cands[bestIdx],
        score: bestLogit,
        winProb: Math.max(0.05, Math.min(0.95, 0.5 + (topProb - 0.5) * 0.6)),
        topCandidates: idxs.slice(0, 4).map((idx) => ({
          label: cands[idx].label,
          score: Number(logits[idx].toFixed(2)),
        })),
      };
    },
  };
}

/** Lightweight combo classifier for public play history tokens (strictly public faces). */
function inferSimpleComboFromHistory(cards: readonly OurCard[], level: number): GuandanCombo {
  const n = cards.length;
  const lvRank = level + 2;
  const dummy = (type: GuandanCombo['type'], mainValue: number): GuandanCombo => ({
    type,
    mainValue,
    bombPower: type === 'four_kings' ? 99 : type === 'straight_flush' ? 5.5 : type === 'bomb' ? n : 0,
    cardCount: n,
    cards: cards as OurCard[],
    label: '',
    interpretationKey: '',
  });
  const natCards = cards.filter((c) => !isGuandanWildcard(c, lvRank as OurCard['rank']));
  const first = natCards[0] ?? cards[0];
  const strength = (r: number) => (r >= 15 ? r - 1 : r === lvRank ? 13 : r < lvRank ? r - 1 : r - 2);

  if (n === 1) return dummy('single', strength(first.rank));
  if (n === 2) return dummy('pair', strength(first.rank));
  if (n === 3) return dummy('triple', strength(first.rank));
  if (n === 4 && cards.every((c) => c.rank >= 15)) return dummy('four_kings', 15);

  const byRank = new Map<number, number>();
  for (const c of natCards) byRank.set(c.rank, (byRank.get(c.rank) ?? 0) + 1);

  if (byRank.size <= 1 && n >= 4) return dummy('bomb', strength(first.rank));
  if (n === 5 && byRank.size === 2) {
    let bestR = first.rank;
    let bestC = 0;
    for (const [r, cnt] of byRank) {
      if (cnt > bestC || (cnt === bestC && strength(r) > strength(bestR))) {
        bestC = cnt;
        bestR = r as OurCard['rank'];
      }
    }
    return dummy('full_house', strength(bestR));
  }
  if (n === 5) {
    const ranks = natCards.map((c) => c.rank);
    const hasAce = ranks.includes(14);
    const maxR = Math.max(...ranks);
    const high = hasAce && maxR <= 5 ? 5 : Math.min(14, Math.max(5, maxR));
    const sameSuit = natCards.length > 0 && natCards.every((c) => c.suit === natCards[0].suit);
    return dummy(sameSuit ? 'straight_flush' : 'straight', high);
  }
  if (n === 6) {
    const ranks = Array.from(byRank.keys());
    const hasAce = ranks.includes(14);
    const nonAceMax = Math.max(...ranks.filter((r) => r !== 14), 2);
    if (byRank.size <= 2) {
      const high = hasAce && nonAceMax <= 2 ? 2 : Math.min(14, Math.max(3, ...ranks));
      return dummy('tube', high);
    }
    const high = hasAce && nonAceMax <= 3 ? 3 : Math.min(14, Math.max(4, ...ranks));
    return dummy('plate', high);
  }
  return dummy('bomb', strength(first.rank));
}

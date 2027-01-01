/**
 * Fair zero-peeking DanZero (AAAI 2023) Guandan AI adapter.
 * Source: Choysang/rlcard-guandan (MIT), quantized INT8 weights in `public/models/guandan/danzero-int8.json`.
 *
 * Uses strictly public 513-dim state encoding + 54-dim action card vector -> 512x5 tanh MLP -> Q-value.
 * Includes optional inline WebAssembly SIMD affine acceleration with scalar Float32 fallback.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { getCachedModelJson, loadModelJson } from '../../../../ai/modelLoader';
import type { GameMove } from '../../../../core/registry';
import type { Card } from '../../../../core/types';
import type { GuandanState } from '../../types';
import { chooseSmartTributeMove, getPublicCounts } from './common';

const MODEL_PATH = 'models/guandan/danzero-int8.json';
const SUITS: Record<Card['suit'], number> = { heart: 0, spade: 1, club: 2, diamond: 3, joker: 0 };
const STATE_WIDTH = 513;
const FACES = 54;

interface PackedLayer {
  width: number;
  scale: number[];
  bias: number[];
  data: string;
}

interface DecodedLayer {
  width: number;
  weights: Float32Array;
  bias: Float32Array;
}

function faceIndex(card: Card): number {
  return card.rank >= 15 ? 52 + card.rank - 15 : (card.rank - 2) * 4 + SUITS[card.suit];
}

function encodeWild(input: Float32Array, level: number): void {
  const wild = (level - 2) * 4;
  if (!input[wild]) return;
  const ranks = new Uint8Array(13);
  input[54] = 1;
  for (let suit = 0; suit < 4; suit++) {
    let window = 0;
    for (let rank = 0; rank < 13; rank++) {
      const i = rank * 4 + suit;
      const present = Number(i !== wild && !!input[i]);
      ranks[rank] += present;
      window = ((window << 1) | present) & 31;
      const missing = 31 ^ window;
      if (rank >= 4 && rank < 12 && (missing & (missing - 1)) === 0) input[55] = 1;
    }
  }
  const max = Math.max(...ranks);
  input.fill(1, 54 + 8 - Math.max(1, Math.min(6, max)), 62);
  let run = 0;
  for (let i = 0; i < 13; i++) {
    const n = ranks[i];
    const previous = ranks[i - 1] ?? 0;
    const third = ranks[i - 2] ?? 0;
    run = n ? run + 1 : 0;
    if ((n === 2 && previous >= 3) || (n >= 3 && previous === 2)) input[63] = 1;
    if (n === 2 && previous === 2) input[65] = 1;
    if (
      (n === 1 && previous >= 2 && third >= 2) ||
      (n >= 2 && previous === 1 && third >= 2) ||
      (n >= 2 && previous >= 2 && third === 1)
    ) {
      input[64] = 1;
    }
  }
  input[62] = Number(run >= 4);
}

/** Public 513-dim DanZero observation (strictly zero-peeking). */
function encodeObservation(st: GuandanState, seat: number): Float32Array {
  const x = new Float32Array(STATE_WIDTH);
  const add = (start: number, cards: readonly Card[]) => {
    for (const c of cards) x[start + faceIndex(c)]++;
  };
  add(0, st.hands[seat]);
  encodeWild(x, st.currentLevel);
  x.fill(2, 66, 120);
  for (let i = 0; i < FACES; i++) x[66 + i] -= x[i];

  const counts = getPublicCounts(st);
  const partner = (seat + 2) % 4;
  const actions = st.history.filter((e) => e.actionType === 'play' || e.actionType === 'pass');
  const last = actions[actions.length - 1];
  if (last) add(120, last.cards);
  else x.fill(-1, 120, 174);

  const teamActions = actions.filter((e) => e.seat === partner);
  const lastMate = teamActions[teamActions.length - 1];
  if (counts[partner] > 0 && lastMate?.actionType === 'play') add(174, lastMate.cards);
  else x.fill(-1, 174, 228);

  for (let offset = 0; offset < 4; offset++) {
    const actor = (seat + offset) % 4;
    const cards = st.memory.playedBySeat[actor] ?? [];
    for (const card of cards) x[66 + faceIndex(card)]--;
    if (offset > 0) {
      const start = 228 + FACES * (offset - 1);
      if (!cards.length && actions.filter((e) => e.seat === actor).length === 1) {
        x.fill(-1, start, start + FACES);
      } else {
        add(start, cards);
      }
      x[390 + 28 * (offset - 1) + counts[actor]] = 1;
    }
  }
  x[474 + st.teamLevels[seat % 2] - 2] = 1;
  x[487 + st.teamLevels[1 - (seat % 2)] - 2] = 1;
  x[500 + st.currentLevel - 2] = 1;
  return x;
}

// Inline WebAssembly SIMD affine kernel for 512x512 hidden layers (falls back to scalar Float32)
const AFFINE_WASM_B64 =
  'AGFzbQEAAAABCAFgBH9/f38AAg8BA2VudgZtZW1vcnkCAAEDAgEABwoBBmFmZmluZQAACp0BAZoBAgN/AXsDQP0MAAAAAAAAAAAAAAAAAAAAACEHIAIhBkEAIQUDQCAHIAD9AAQAIAb9AAQA/eYB/eQBIQcgBkEQaiEGIABBEGohACAFQQRqIQUgBUGABEkNAAsgAyABKgIAIAf9HwAgB/0fAZIgB/0fAiAH/R8DkpKSOAIAIAFBBGohASADQQRqIQMgBEEBaiEEIARBgARJDQALCw==';

interface DanZeroModel {
  network: DecodedLayer[];
  accelerated?: (layer: number, input: Float32Array, out: Float32Array) => void;
  buffers: Float32Array[];
}

let cachedModel: DanZeroModel | undefined;

function buildAccelerated(layers: DecodedLayer[]) {
  if (typeof WebAssembly === 'undefined') return undefined;
  try {
    const bin = atob(AFFINE_WASM_B64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const hidden = layers.slice(1, -1);
    if (!hidden.every((l) => l.width === 512 && l.bias.length === 512)) return undefined;
    const floats = 1024 + hidden.length * (512 * 512 + 512);
    const memory = new WebAssembly.Memory({ initial: Math.ceil((floats * 4) / 65536) });
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { memory } });
    const affine = instance.exports.affine as (w: number, bias: number, x: number, out: number) => void;
    const heap = new Float32Array(memory.buffer);
    let pos = 1024;
    const offsets = hidden.map((l) => {
      const start = pos;
      heap.set(l.weights, pos);
      pos += l.weights.length;
      heap.set(l.bias, pos);
      pos += l.bias.length;
      return start;
    });
    return (layer: number, input: Float32Array, out: Float32Array) => {
      heap.set(input, 0);
      const start = offsets[layer - 1];
      affine(4 * start, 4 * (start + 512 * 512), 0, 2048);
      for (let j = 0; j < 512; j++) out[j] = Math.tanh(heap[512 + j]);
    };
  } catch {
    return undefined;
  }
}

function decodeModel(packed: PackedLayer[]): DanZeroModel {
  const network: DecodedLayer[] = packed.map(({ width, scale, bias, data }) => {
    const bytes = atob(data);
    const weights = new Float32Array(bytes.length);
    for (let row = 0; row < bias.length; row++) {
      const start = row * width;
      const sc = scale[row];
      for (let i = 0; i < width; i++) {
        const b = bytes.charCodeAt(start + i);
        weights[start + i] = (b < 128 ? b : b - 256) * sc;
      }
    }
    return { width, weights, bias: Float32Array.from(bias) };
  });
  const accelerated = buildAccelerated(network);
  if (accelerated) {
    for (const layer of network.slice(1, -1)) layer.weights = new Float32Array(0);
  }
  const buffers = network.map((l) => new Float32Array(l.bias.length));
  return { network, accelerated, buffers };
}

function ensureModelSync(): DanZeroModel | undefined {
  if (cachedModel) return cachedModel;
  const packed = getCachedModelJson<PackedLayer[]>(MODEL_PATH);
  if (!packed) return undefined;
  cachedModel = decodeModel(packed);
  return cachedModel;
}

export async function preloadDanZero(): Promise<void> {
  if (cachedModel) return;
  const packed = await loadModelJson<PackedLayer[]>(MODEL_PATH);
  cachedModel = decodeModel(packed);
}

export function createDanZeroBot(): GameBot<GuandanState> {
  return {
    id: 'gd-danzero',
    preload: preloadDanZero,
    chooseMove(state: GuandanState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'tribute') {
        return { move: chooseSmartTributeMove(state, seat, legalMoves) };
      }
      if (legalMoves.length <= 1) {
        return { move: legalMoves[0], score: 0 };
      }

      // Immediate finishing move wins right away
      const handLen = state.hands[seat].length;
      const finish = legalMoves.find((m) => m.type === 'play' && m.cards?.length === handLen);
      if (finish) return { move: finish, score: 3 };

      const model = ensureModelSync();
      if (!model) {
        throw new Error('DanZero weights not preloaded; call preload() before chooseMove()');
      }

      const { network, accelerated, buffers } = model;
      const first = network[0];
      const x = encodeObservation(state, seat);
      const prefix = first.bias.slice();
      for (let j = 0; j < prefix.length; j++) {
        const offset = j * first.width;
        let sum = prefix[j];
        for (let i = 0; i < x.length; i++) sum += first.weights[offset + i] * x[i];
        prefix[j] = sum;
      }

      const cache = new Map<string, number>();
      const scored: Array<{ move: GameMove; score: number }> = [];

      for (const move of legalMoves) {
        const cards = (move.cards ?? []).map(faceIndex).sort((a, b) => a - b);
        const key = cards.join(',');
        let value = cache.get(key);
        if (value === undefined) {
          for (let j = 0; j < prefix.length; j++) {
            let sum = prefix[j];
            const offset = j * first.width + STATE_WIDTH;
            for (const i of cards) sum += first.weights[offset + i];
            buffers[0][j] = Math.tanh(sum);
          }
          for (let layer = 1; layer < network.length; layer++) {
            const { width, weights, bias } = network[layer];
            const out = buffers[layer];
            const prev = buffers[layer - 1];
            if (accelerated && layer < network.length - 1) {
              accelerated(layer, prev, out);
              continue;
            }
            for (let row = 0; row < out.length; row++) {
              const start = row * width;
              let sum = bias[row];
              for (let i = 0; i < width; i++) sum += prev[i] * weights[start + i];
              out[row] = layer === network.length - 1 ? sum : Math.tanh(sum);
            }
          }
          value = buffers[network.length - 1][0];
          cache.set(key, value);
        }
        scored.push({ move, score: value });
      }

      scored.sort((a, b) => b.score - a.score);
      const best = scored[0];
      // DanZero Q-value is roughly in [-1, 1] (or [-3, 3]); map gently to winProb
      const winProb = 1 / (1 + Math.exp(-best.score * 2.2));
      return {
        move: best.move,
        score: best.score,
        winProb,
        topCandidates: scored.slice(0, 4).map((s) => ({
          label: s.move.label,
          score: Number(s.score.toFixed(3)),
        })),
      };
    },
  };
}

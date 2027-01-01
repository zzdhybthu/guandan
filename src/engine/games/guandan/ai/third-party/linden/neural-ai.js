// The Neural AI: a small network that taught itself Guandan by self-play.
//
// It scores every legal move, passing included, and plays the highest score.
// The score is Q(state, move): the hand's expected final result for the
// acting team, in levels divided by 3. The network (517 -> 256 -> 128 -> 64 ->
// 1, ReLU between layers) was trained in LindenWang1/guandan-model, where it
// is models/selfplay-phase6.json; there it beats Hard by 0.43 levels per hand
// and loses to Expert by 0.99 on 5,000 duplicate deals.
//
// Like the other levels it always lets a winning partner keep the trick, the
// rule it was trained with, and always plays a move that empties its hand.
// The weights load on first use (loadNeural), so the other levels never pay
// for them.

import { moves } from "./engine.js";
import {
  ACTION_DIM,
  STATE_DIM,
  encodeAction,
  encodeState,
} from "./neural-features.js";

function floats(b64) {
  const bin = atob(b64),
    bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

// json: { state_dim, action_dim, layers: [{ in, out, w, b }] }, w row-major
// [out][in] as base64 little-endian float32, as guandan-model writes it.
export function loadNet(json) {
  if (json.state_dim !== STATE_DIM || json.action_dim !== ACTION_DIM)
    throw Error(
      `Network expects ${json.state_dim}+${json.action_dim} inputs; features give ${STATE_DIM}+${ACTION_DIM}.`,
    );
  const layers = json.layers.map((l) => ({
    in: l.in,
    out: l.out,
    w: floats(l.w),
    b: floats(l.b),
  }));
  // The first layer, transposed and split into its state and action parts,
  // so a position is multiplied once per decision and each move only adds
  // its own non-zero inputs.
  const first = layers[0],
    h = first.out;
  const ws = new Float32Array(STATE_DIM * h),
    wa = new Float32Array(ACTION_DIM * h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < first.in; i++) {
      const v = first.w[j * first.in + i];
      if (i < STATE_DIM) ws[i * h + j] = v;
      else wa[(i - STATE_DIM) * h + j] = v;
    }
  const width = Math.max(...layers.map((l) => l.out));
  return {
    h,
    ws,
    wa,
    b1: first.b,
    rest: layers.slice(1),
    bufA: new Float32Array(width),
    bufB: new Float32Array(width),
    zState: new Float32Array(h),
    state: new Float32Array(STATE_DIM),
  };
}

function addRows(w, x, h, z) {
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (v === 0) continue;
    const row = i * h;
    for (let j = 0; j < h; j++) z[j] += v * w[row + j];
  }
}

// Q-values for one encoded position and a list of encoded moves.
export function qValues(net, s, actions) {
  const { h, zState } = net;
  zState.set(net.b1);
  addRows(net.ws, s, h, zState);
  return actions.map((a) => {
    let x = net.bufA;
    x.set(zState);
    addRows(net.wa, a, h, x);
    for (let j = 0; j < h; j++) if (x[j] < 0) x[j] = 0;
    let n = h;
    for (let k = 0; k < net.rest.length; k++) {
      const L = net.rest[k],
        y = x === net.bufA ? net.bufB : net.bufA,
        last = k === net.rest.length - 1;
      for (let j = 0; j < L.out; j++) {
        let sum = L.b[j];
        const row = j * L.in;
        for (let i = 0; i < n; i++) sum += L.w[row + i] * x[i];
        y[j] = last || sum > 0 ? sum : 0;
      }
      x = y;
      n = L.out;
    }
    return x[0];
  });
}

// The moves the network chooses among, null meaning pass. A move that empties
// the hand is always taken, and a winning partner always keeps the trick.
export function candidates(g, p) {
  const options = moves(g.hands[p], g.level, g.trick?.move);
  const finish = options.find((m) => m.cards.length === g.hands[p].length);
  if (finish) return [finish];
  if (!g.trick) return options;
  if (g.trick.player % 2 === p % 2) return [null];
  return [...options, null];
}

// The network's move for seat p: a move from engine.moves, or null to pass.
export function chooseNeural(net, g, p) {
  const cands = candidates(g, p);
  if (cands.length === 1) return cands[0];
  encodeState(g, p, net.state);
  const q = qValues(
    net,
    net.state,
    cands.map((m) => encodeAction(g, p, m)),
  );
  let pick = 0;
  for (let i = 1; i < q.length; i++) if (q[i] > q[pick]) pick = i;
  return cands[pick];
}

// Weight loading is handled lazily via `modelLoader.ts` (`models/guandan/linden-dmc.json`).


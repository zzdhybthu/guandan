import { FEATURE_DIM, ORACLE_DIM } from './features.js';

export interface LayerWeights {
  weight: number[][]; // [outDim][inDim]
  bias: number[];     // [outDim]
}

export interface LayerNormWeights {
  weight: number[]; // gamma [dim]
  bias: number[];   // beta [dim]
}

export interface TrainingCheckpoint {
  episode: number;
  valueLoss: number;
  outcomeLoss: number;
  winRateVsHeuristic: number;
  avgLevelGainVsHeuristic: number;
}

export interface ModelWeightsFile {
  version: string;
  architecture: string;
  inputDim: number;
  hiddenDim: number;
  /** Optional DanZero-v6 Multi-Head Self-Attention metadata */
  attnDim?: number;
  attnHeads?: number;
  /** Optional DanZero-v6 compact 4-hand determinized world leaf evaluator metadata */
  worldInputDim?: number;
  worldFeatureMean?: number[];
  worldFeatureStd?: number[];
  trainedEpisodes: number;
  trainingSamples: number;
  trainedAt: string;
  benchmark: {
    gamesPlayed: number;
    winRateVsGreedy: number;
    winRateVsHeuristic: number;
    avgLevelGainVsHeuristic: number;
    doubleWinRateVsHeuristic: number;
    winRateVsV3?: number;
    avgLevelGainVsV3?: number;
    winRateVsV4?: number;
    avgLevelGainVsV4?: number;
    winRateVsV5?: number;
    avgLevelGainVsV5?: number;
    winRateVsV5Master?: number;
    avgLevelGainVsV5Master?: number;
    gamesVsV5Master?: number;
    eloGainVsV5Master?: number;
    winRateVsMaster?: number;
    avgLevelGainVsMaster?: number;
    gamesVsMaster?: number;
    eloGainVsMaster?: number;
  };
  trainingHistory: TrainingCheckpoint[];
  featureMean: number[];
  featureStd: number[];
  layers: {
    fc1: LayerWeights;
    fc2: LayerWeights;
    fc3: LayerWeights;
    valueHead: LayerWeights;   // 1 output -> expected level gain in [-4, 4]
    outcomeHead: LayerWeights; // 6 outputs -> logits for [1-2W, 1-3W, 1-4W, 1-4L, 1-3L, 1-2L]
    /** Optional DanZero-v5/v6 Cross-Action Set Context + State Value Head */
    ctxProj?: LayerWeights;    // [hiddenDim][2 * hiddenDim]
    stateFc?: LayerWeights;    // [stateHidden][2 * hiddenDim]
    stateHead?: LayerWeights;  // [1][stateHidden]
    /** Optional DanZero-v6 Pre-LN Multi-Head Cross-Action Self-Attention */
    attnNorm?: LayerNormWeights;
    attnQ?: LayerWeights;      // [attnDim][hiddenDim]
    attnK?: LayerWeights;      // [attnDim][hiddenDim]
    attnV?: LayerWeights;      // [attnDim][hiddenDim]
    attnOut?: LayerWeights;    // [hiddenDim][attnDim]
    /** Optional DanZero-v6 compact 4-hand determinized world leaf evaluator */
    worldFc1?: LayerWeights;   // [worldHidden][120]
    worldFc2?: LayerWeights;   // [worldHidden][worldHidden]
    worldHead?: LayerWeights;  // [1][worldHidden]
  };
}

export interface NeuralPrediction {
  /** Expected level gain in [-4, +4] */
  expectedLevelGain: number;
  /** Probability my team wins the hand (1-2, 1-3, or 1-4) */
  winProb: number;
  /** Exact probabilities for the 6 Pagat outcomes */
  probs: {
    win12: number;
    win13: number;
    win14: number;
    loss14: number;
    loss13: number;
    loss12: number;
  };
}

interface FlatLayer {
  w: Float64Array; // row-major [outDim * inDim]
  b: Float64Array; // [outDim]
  inDim: number;
  outDim: number;
}

interface FlatLayerNorm {
  w: Float64Array;
  b: Float64Array;
  dim: number;
}

function flattenLayer(layer: LayerWeights): FlatLayer {
  const outDim = layer.bias.length;
  const inDim = outDim > 0 ? layer.weight[0].length : 0;
  const w = new Float64Array(outDim * inDim);
  const b = new Float64Array(outDim);
  for (let i = 0; i < outDim; i++) {
    b[i] = layer.bias[i];
    const row = layer.weight[i];
    const base = i * inDim;
    for (let j = 0; j < inDim; j++) {
      w[base + j] = row[j];
    }
  }
  return { w, b, inDim, outDim };
}

function flattenLayerNorm(ln: LayerNormWeights): FlatLayerNorm {
  const dim = ln.weight.length;
  const w = new Float64Array(dim);
  const b = new Float64Array(dim);
  for (let i = 0; i < dim; i++) {
    w[i] = ln.weight[i];
    b[i] = ln.bias[i];
  }
  return { w, b, dim };
}

function linearInto(x: Float64Array, layer: FlatLayer, out: Float64Array): void {
  const { w, b, inDim, outDim } = layer;
  const inDim4 = inDim & ~3;
  for (let i = 0; i < outDim; i++) {
    let sum = b[i];
    const base = i * inDim;
    let j = 0;
    for (; j < inDim4; j += 4) {
      const o = base + j;
      sum +=
        w[o] * x[j] +
        w[o + 1] * x[j + 1] +
        w[o + 2] * x[j + 2] +
        w[o + 3] * x[j + 3];
    }
    for (; j < inDim; j++) {
      sum += w[base + j] * x[j];
    }
    out[i] = sum;
  }
}

function linearIntoOffset(
  x: Float64Array,
  layer: FlatLayer,
  outFlat: Float64Array,
  outOffset: number
): void {
  const { w, b, inDim, outDim } = layer;
  const inDim4 = inDim & ~3;
  for (let i = 0; i < outDim; i++) {
    let sum = b[i];
    const base = i * inDim;
    let j = 0;
    for (; j < inDim4; j += 4) {
      const o = base + j;
      sum +=
        w[o] * x[j] +
        w[o + 1] * x[j + 1] +
        w[o + 2] * x[j + 2] +
        w[o + 3] * x[j + 3];
    }
    for (; j < inDim; j++) {
      sum += w[base + j] * x[j];
    }
    outFlat[outOffset + i] = sum;
  }
}

function linearSliceInto(
  xFlat: Float64Array,
  xOffset: number,
  layer: FlatLayer,
  out: Float64Array
): void {
  const { w, b, inDim, outDim } = layer;
  const inDim4 = inDim & ~3;
  for (let i = 0; i < outDim; i++) {
    let sum = b[i];
    const base = i * inDim;
    let j = 0;
    for (; j < inDim4; j += 4) {
      const o = base + j;
      const xo = xOffset + j;
      sum +=
        w[o] * xFlat[xo] +
        w[o + 1] * xFlat[xo + 1] +
        w[o + 2] * xFlat[xo + 2] +
        w[o + 3] * xFlat[xo + 3];
    }
    for (; j < inDim; j++) {
      sum += w[base + j] * xFlat[xOffset + j];
    }
    out[i] = sum;
  }
}

/**
 * Cache-friendly 4-row-tiled GEMM: out[a, i] = b[i] + sum_j w[i, j] * x[a, j]
 * Reads each weight row ONCE per 4 candidates -> ~2.5-3.5x faster in V8 while remaining bit-exact!
 */
function linearBatchInto(
  xFlat: Float64Array,
  m: number,
  layer: FlatLayer,
  outFlat: Float64Array
): void {
  const { w, b, inDim, outDim } = layer;
  const m4 = m & ~3;
  const inDim4 = inDim & ~3;

  for (let a = 0; a < m4; a += 4) {
    const x0 = a * inDim;
    const x1 = x0 + inDim;
    const x2 = x1 + inDim;
    const x3 = x2 + inDim;
    const o0 = a * outDim;
    const o1 = o0 + outDim;
    const o2 = o1 + outDim;
    const o3 = o2 + outDim;

    for (let i = 0; i < outDim; i++) {
      const bi = b[i];
      let s0 = bi;
      let s1 = bi;
      let s2 = bi;
      let s3 = bi;
      const wBase = i * inDim;
      let j = 0;
      for (; j < inDim4; j += 4) {
        const w0 = w[wBase + j];
        const w1 = w[wBase + j + 1];
        const w2 = w[wBase + j + 2];
        const w3 = w[wBase + j + 3];
        s0 += w0 * xFlat[x0 + j] + w1 * xFlat[x0 + j + 1] + w2 * xFlat[x0 + j + 2] + w3 * xFlat[x0 + j + 3];
        s1 += w0 * xFlat[x1 + j] + w1 * xFlat[x1 + j + 1] + w2 * xFlat[x1 + j + 2] + w3 * xFlat[x1 + j + 3];
        s2 += w0 * xFlat[x2 + j] + w1 * xFlat[x2 + j + 1] + w2 * xFlat[x2 + j + 2] + w3 * xFlat[x2 + j + 3];
        s3 += w0 * xFlat[x3 + j] + w1 * xFlat[x3 + j + 1] + w2 * xFlat[x3 + j + 2] + w3 * xFlat[x3 + j + 3];
      }
      for (; j < inDim; j++) {
        const wj = w[wBase + j];
        s0 += wj * xFlat[x0 + j];
        s1 += wj * xFlat[x1 + j];
        s2 += wj * xFlat[x2 + j];
        s3 += wj * xFlat[x3 + j];
      }
      outFlat[o0 + i] = s0;
      outFlat[o1 + i] = s1;
      outFlat[o2 + i] = s2;
      outFlat[o3 + i] = s3;
    }
  }

  for (let a = m4; a < m; a++) {
    const xOff = a * inDim;
    const oOff = a * outDim;
    for (let i = 0; i < outDim; i++) {
      let sum = b[i];
      const wBase = i * inDim;
      let j = 0;
      for (; j < inDim4; j += 4) {
        const o = wBase + j;
        const xo = xOff + j;
        sum +=
          w[o] * xFlat[xo] +
          w[o + 1] * xFlat[xo + 1] +
          w[o + 2] * xFlat[xo + 2] +
          w[o + 3] * xFlat[xo + 3];
      }
      for (; j < inDim; j++) {
        sum += w[wBase + j] * xFlat[xOff + j];
      }
      outFlat[oOff + i] = sum;
    }
  }
}

function layerNormSliceInto(
  xFlat: Float64Array,
  xOffset: number,
  ln: FlatLayerNorm,
  out: Float64Array
): void {
  const dim = ln.dim;
  let sum = 0;
  for (let i = 0; i < dim; i++) {
    sum += xFlat[xOffset + i];
  }
  const mean = sum / dim;
  let varSum = 0;
  for (let i = 0; i < dim; i++) {
    const d = xFlat[xOffset + i] - mean;
    varSum += d * d;
  }
  const invStd = 1.0 / Math.sqrt(varSum / dim + 1e-5);
  const gw = ln.w;
  const gb = ln.b;
  for (let i = 0; i < dim; i++) {
    out[i] = (xFlat[xOffset + i] - mean) * invStd * gw[i] + gb[i];
  }
}

function siluInPlace(x: Float64Array): void {
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    x[i] = v / (1 + Math.exp(-v));
  }
}

function siluResidualInPlace(dst: Float64Array, skip: Float64Array): void {
  for (let i = 0; i < dst.length; i++) {
    const v = dst[i];
    dst[i] = v / (1 + Math.exp(-v)) + skip[i];
  }
}

function siluResidualWithCtxInPlace(
  dst: Float64Array,
  ctxAdd: Float64Array,
  skipFlat: Float64Array,
  skipOffset: number
): void {
  const n = dst.length;
  for (let i = 0; i < n; i++) {
    const v = dst[i] + ctxAdd[i];
    dst[i] = v / (1 + Math.exp(-v)) + skipFlat[skipOffset + i];
  }
}

function softmaxInto(logits: Float64Array, out: Float64Array): void {
  let maxVal = -Infinity;
  for (let i = 0; i < logits.length; i++) {
    if (logits[i] > maxVal) maxVal = logits[i];
  }
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    const e = Math.exp(logits[i] - maxVal);
    out[i] = e;
    sum += e;
  }
  const invSum = 1 / sum;
  for (let i = 0; i < logits.length; i++) {
    out[i] *= invSum;
  }
}

/**
 * Zero-dependency inference engine supporting:
 * - DanZero-v4 (128D Residual MLP)
 * - DanZero-v5 (192D Cross-Action Set-Context ResNet + State-Value Head V(s))
 * - DanZero-v6 (224D Multi-Head Cross-Action Self-Attention ResNet + V(s) + Compact 4-Hand World Leaf Critic)
 * Matches `ml/model.py` exact forward pass using flattened contiguous Float64Arrays & reusable scratch buffers.
 */
export class GuanDanNeuralNet {
  public readonly meta: ModelWeightsFile;
  public readonly inputDim: number;
  public readonly hiddenDim: number;
  public readonly hasCrossActionContext: boolean;
  public readonly hasMultiHeadAttention: boolean;
  public readonly hasWorldValueHead: boolean;
  public readonly attnDim: number;
  public readonly attnHeads: number;
  public readonly headDim: number;
  private readonly attnScale: number;

  private readonly mean: Float64Array;
  private readonly invStd: Float64Array;
  private readonly fc1: FlatLayer;
  private readonly fc2: FlatLayer;
  private readonly fc3: FlatLayer;
  private readonly valueHead: FlatLayer;
  private readonly outcomeHead: FlatLayer;
  private readonly ctxProj: FlatLayer | null;
  private readonly stateFc: FlatLayer | null;
  private readonly stateHead: FlatLayer | null;

  private readonly attnNorm: FlatLayerNorm | null;
  private readonly attnQ: FlatLayer | null;
  private readonly attnK: FlatLayer | null;
  private readonly attnV: FlatLayer | null;
  private readonly attnOut: FlatLayer | null;

  private readonly worldInputDim: number;
  private readonly worldMean: Float64Array | null;
  private readonly worldInvStd: Float64Array | null;
  private readonly worldFc1: FlatLayer | null;
  private readonly worldFc2: FlatLayer | null;
  private readonly worldHead: FlatLayer | null;

  private readonly xBuf: Float64Array;
  private readonly h1Buf: Float64Array;
  private readonly h2Buf: Float64Array;
  private readonly h3Buf: Float64Array;
  private readonly valBuf: Float64Array;
  private readonly logitsBuf: Float64Array;
  private readonly probsBuf: Float64Array;
  private readonly ctxInBuf: Float64Array;
  private readonly ctxAddBuf: Float64Array;
  private readonly stateHidBuf: Float64Array;
  private readonly stateValBuf: Float64Array;
  private xSetBuf: Float64Array;
  private h1SetBuf: Float64Array;
  private h2SetBuf: Float64Array;
  private h3SetBuf: Float64Array;

  private readonly hnBuf: Float64Array;
  private hnSetBuf: Float64Array;
  private attnOutInSetBuf: Float64Array;
  private attnOutTmpSetBuf: Float64Array;
  private readonly attnOutInBuf: Float64Array;
  private readonly attnOutTmpBuf: Float64Array;
  private qSetBuf: Float64Array;
  private kSetBuf: Float64Array;
  private vSetBuf: Float64Array;
  private attnScoreBuf: Float64Array;

  private readonly worldXBuf: Float64Array;
  private readonly worldH1Buf: Float64Array;
  private readonly worldH2Buf: Float64Array;
  private readonly worldValBuf: Float64Array;

  constructor(weights: ModelWeightsFile) {
    if (weights.inputDim > FEATURE_DIM || weights.inputDim <= 0) {
      throw new Error(`Model inputDim ${weights.inputDim} out of supported range (1..${FEATURE_DIM})`);
    }
    this.meta = weights;
    this.inputDim = weights.inputDim;
    this.hiddenDim = weights.hiddenDim;
    this.mean = new Float64Array(this.inputDim);
    this.invStd = new Float64Array(this.inputDim);
    for (let i = 0; i < this.inputDim; i++) {
      this.mean[i] = weights.featureMean[i];
      const s = weights.featureStd[i];
      this.invStd[i] = s > 1e-6 ? 1.0 / s : 1.0;
    }
    this.fc1 = flattenLayer(weights.layers.fc1);
    this.fc2 = flattenLayer(weights.layers.fc2);
    this.fc3 = flattenLayer(weights.layers.fc3);
    this.valueHead = flattenLayer(weights.layers.valueHead);
    this.outcomeHead = flattenLayer(weights.layers.outcomeHead);

    this.ctxProj = weights.layers.ctxProj ? flattenLayer(weights.layers.ctxProj) : null;
    this.stateFc = weights.layers.stateFc ? flattenLayer(weights.layers.stateFc) : null;
    this.stateHead = weights.layers.stateHead ? flattenLayer(weights.layers.stateHead) : null;
    this.hasCrossActionContext = this.ctxProj !== null;

    if (
      weights.layers.attnNorm &&
      weights.layers.attnQ &&
      weights.layers.attnK &&
      weights.layers.attnV &&
      weights.layers.attnOut
    ) {
      this.attnNorm = flattenLayerNorm(weights.layers.attnNorm);
      this.attnQ = flattenLayer(weights.layers.attnQ);
      this.attnK = flattenLayer(weights.layers.attnK);
      this.attnV = flattenLayer(weights.layers.attnV);
      this.attnOut = flattenLayer(weights.layers.attnOut);
      this.attnDim = weights.attnDim ?? this.attnQ.outDim;
      this.attnHeads = weights.attnHeads ?? 4;
      this.headDim = Math.floor(this.attnDim / this.attnHeads);
      this.attnScale = 1.0 / Math.sqrt(this.headDim);
      this.hasMultiHeadAttention = true;
    } else {
      this.attnNorm = null;
      this.attnQ = null;
      this.attnK = null;
      this.attnV = null;
      this.attnOut = null;
      this.attnDim = 0;
      this.attnHeads = 0;
      this.headDim = 0;
      this.attnScale = 1.0;
      this.hasMultiHeadAttention = false;
    }

    if (
      weights.layers.worldFc1 &&
      weights.layers.worldFc2 &&
      weights.layers.worldHead &&
      weights.worldFeatureMean &&
      weights.worldFeatureStd
    ) {
      this.worldInputDim = weights.worldInputDim ?? weights.worldFeatureMean.length;
      if (this.worldInputDim > ORACLE_DIM || this.worldInputDim <= 0) {
        throw new Error(`worldInputDim ${this.worldInputDim} out of supported range (1..${ORACLE_DIM})`);
      }
      this.worldMean = new Float64Array(this.worldInputDim);
      this.worldInvStd = new Float64Array(this.worldInputDim);
      for (let i = 0; i < this.worldInputDim; i++) {
        this.worldMean[i] = weights.worldFeatureMean[i];
        const s = weights.worldFeatureStd[i];
        this.worldInvStd[i] = s > 1e-6 ? 1.0 / s : 1.0;
      }
      this.worldFc1 = flattenLayer(weights.layers.worldFc1);
      this.worldFc2 = flattenLayer(weights.layers.worldFc2);
      this.worldHead = flattenLayer(weights.layers.worldHead);
      this.hasWorldValueHead = true;
    } else {
      this.worldInputDim = 0;
      this.worldMean = null;
      this.worldInvStd = null;
      this.worldFc1 = null;
      this.worldFc2 = null;
      this.worldHead = null;
      this.hasWorldValueHead = false;
    }

    this.xBuf = new Float64Array(this.inputDim);
    this.h1Buf = new Float64Array(this.fc1.outDim);
    this.h2Buf = new Float64Array(this.fc2.outDim);
    this.h3Buf = new Float64Array(this.fc3.outDim);
    this.valBuf = new Float64Array(this.valueHead.outDim);
    this.logitsBuf = new Float64Array(this.outcomeHead.outDim);
    this.probsBuf = new Float64Array(this.outcomeHead.outDim);
    this.ctxInBuf = new Float64Array(this.fc2.outDim * 2);
    this.ctxAddBuf = new Float64Array(this.fc3.outDim);
    this.stateHidBuf = new Float64Array(this.stateFc ? this.stateFc.outDim : 1);
    this.stateValBuf = new Float64Array(1);
    this.xSetBuf = new Float64Array(this.inputDim * 64);
    this.h1SetBuf = new Float64Array(this.fc1.outDim * 64);
    this.h2SetBuf = new Float64Array(this.fc2.outDim * 64);
    this.h3SetBuf = new Float64Array(this.fc3.outDim * 64);

    this.hnBuf = new Float64Array(this.hiddenDim);
    this.hnSetBuf = new Float64Array(this.hiddenDim * 64);
    const dAttn = Math.max(1, this.attnDim);
    this.attnOutInBuf = new Float64Array(dAttn);
    this.attnOutTmpBuf = new Float64Array(this.hiddenDim);
    this.attnOutInSetBuf = new Float64Array(dAttn * 64);
    this.attnOutTmpSetBuf = new Float64Array(this.hiddenDim * 64);
    this.qSetBuf = new Float64Array(dAttn * 64);
    this.kSetBuf = new Float64Array(dAttn * 64);
    this.vSetBuf = new Float64Array(dAttn * 64);
    this.attnScoreBuf = new Float64Array(64);

    this.worldXBuf = new Float64Array(Math.max(1, this.worldInputDim));
    this.worldH1Buf = new Float64Array(this.worldFc1 ? this.worldFc1.outDim : 1);
    this.worldH2Buf = new Float64Array(this.worldFc2 ? this.worldFc2.outDim : 1);
    this.worldValBuf = new Float64Array(1);
  }

  private ensureH2SetCapacity(m: number): void {
    const needX = m * this.inputDim;
    if (this.xSetBuf.length < needX) {
      this.xSetBuf = new Float64Array(Math.max(needX, this.xSetBuf.length * 2));
    }
    const needH2 = m * this.hiddenDim;
    if (this.h2SetBuf.length < needH2) {
      const cap = Math.max(needH2, this.h2SetBuf.length * 2);
      this.h1SetBuf = new Float64Array(cap);
      this.h2SetBuf = new Float64Array(cap);
      this.h3SetBuf = new Float64Array(cap);
      this.hnSetBuf = new Float64Array(cap);
      this.attnOutTmpSetBuf = new Float64Array(cap);
    }
    if (this.hasMultiHeadAttention) {
      const needAttn = m * this.attnDim;
      if (this.qSetBuf.length < needAttn) {
        const cap = Math.max(needAttn, this.qSetBuf.length * 2);
        this.qSetBuf = new Float64Array(cap);
        this.kSetBuf = new Float64Array(cap);
        this.vSetBuf = new Float64Array(cap);
        this.attnOutInSetBuf = new Float64Array(cap);
      }
      if (this.attnScoreBuf.length < m) {
        this.attnScoreBuf = new Float64Array(Math.max(m, this.attnScoreBuf.length * 2));
      }
    }
  }

  private encodeBatchToH2(allFeatures: Float32Array[], m: number): void {
    const n = this.inputDim;
    const mean = this.mean;
    const invStd = this.invStd;
    const xSet = this.xSetBuf;
    for (let a = 0; a < m; a++) {
      const raw = allFeatures[a];
      if (raw.length < n) {
        throw new Error(`Feature length ${raw.length} < model inputDim ${n}`);
      }
      const xOff = a * n;
      for (let i = 0; i < n; i++) {
        xSet[xOff + i] = (raw[i] - mean[i]) * invStd[i];
      }
    }
    const totalH = m * this.hiddenDim;
    const h1Set = this.h1SetBuf;
    const h2Set = this.h2SetBuf;
    linearBatchInto(xSet, m, this.fc1, h1Set);
    for (let i = 0; i < totalH; i++) {
      const v = h1Set[i];
      h1Set[i] = v / (1 + Math.exp(-v));
    }
    linearBatchInto(h1Set, m, this.fc2, h2Set);
    for (let i = 0; i < totalH; i++) {
      const v = h2Set[i];
      h2Set[i] = v / (1 + Math.exp(-v)) + h1Set[i];
    }
  }

  private encodeToH2(rawFeatures: Float32Array, outFlat: Float64Array, outOffset: number): void {
    const n = this.inputDim;
    if (rawFeatures.length < n) {
      throw new Error(`Feature length ${rawFeatures.length} < model inputDim ${n}`);
    }
    const x = this.xBuf;
    const mean = this.mean;
    const invStd = this.invStd;
    for (let i = 0; i < n; i++) {
      x[i] = (rawFeatures[i] - mean[i]) * invStd[i];
    }

    linearInto(x, this.fc1, this.h1Buf);
    siluInPlace(this.h1Buf);

    linearInto(this.h1Buf, this.fc2, this.h2Buf);
    const H = this.hiddenDim;
    const h1 = this.h1Buf;
    const h2 = this.h2Buf;
    for (let i = 0; i < H; i++) {
      const v = h2[i];
      outFlat[outOffset + i] = v / (1 + Math.exp(-v)) + h1[i];
    }
  }

  private applyMultiHeadAttentionInPlace(buf: Float64Array, m: number): void {
    const H = this.hiddenDim;
    const D = this.attnDim;
    const attnNorm = this.attnNorm!;
    const attnV = this.attnV!;
    const attnOut = this.attnOut!;

    if (m === 1) {
      layerNormSliceInto(buf, 0, attnNorm, this.hnBuf);
      linearInto(this.hnBuf, attnV, this.attnOutInBuf);
      linearInto(this.attnOutInBuf, attnOut, this.attnOutTmpBuf);
      const tmp = this.attnOutTmpBuf;
      for (let i = 0; i < H; i++) {
        buf[i] += tmp[i];
      }
      return;
    }

    const hnSet = this.hnSetBuf;
    const gw = attnNorm.w;
    const gb = attnNorm.b;
    for (let a = 0; a < m; a++) {
      const off = a * H;
      let sum = 0;
      for (let i = 0; i < H; i++) sum += buf[off + i];
      const mean = sum / H;
      let varSum = 0;
      for (let i = 0; i < H; i++) {
        const d = buf[off + i] - mean;
        varSum += d * d;
      }
      const invStd = 1.0 / Math.sqrt(varSum / H + 1e-5);
      for (let i = 0; i < H; i++) {
        hnSet[off + i] = (buf[off + i] - mean) * invStd * gw[i] + gb[i];
      }
    }

    const qSet = this.qSetBuf;
    const kSet = this.kSetBuf;
    const vSet = this.vSetBuf;
    linearBatchInto(hnSet, m, this.attnQ!, qSet);
    linearBatchInto(hnSet, m, this.attnK!, kSet);
    linearBatchInto(hnSet, m, attnV, vSet);

    const nHeads = this.attnHeads;
    const headDim = this.headDim;
    const scale = this.attnScale;
    const scores = this.attnScoreBuf;
    const outInSet = this.attnOutInSetBuf;

    for (let a = 0; a < m; a++) {
      const aBase = a * D;
      for (let h = 0; h < nHeads; h++) {
        const hdOff = h * headDim;
        const qOff = aBase + hdOff;
        let maxS = -Infinity;
        for (let b = 0; b < m; b++) {
          const kOff = b * D + hdOff;
          let dot = 0;
          for (let d = 0; d < headDim; d += 4) {
            dot +=
              qSet[qOff + d] * kSet[kOff + d] +
              qSet[qOff + d + 1] * kSet[kOff + d + 1] +
              qSet[qOff + d + 2] * kSet[kOff + d + 2] +
              qSet[qOff + d + 3] * kSet[kOff + d + 3];
          }
          const s = dot * scale;
          scores[b] = s;
          if (s > maxS) maxS = s;
        }

        let sumExp = 0;
        for (let b = 0; b < m; b++) {
          const e = Math.exp(scores[b] - maxS);
          scores[b] = e;
          sumExp += e;
        }
        const invSum = 1.0 / sumExp;

        const outOff = aBase + hdOff;
        for (let d = 0; d < headDim; d++) {
          outInSet[outOff + d] = 0;
        }
        for (let b = 0; b < m; b++) {
          const w = scores[b] * invSum;
          const vOff = b * D + hdOff;
          for (let d = 0; d < headDim; d += 4) {
            outInSet[outOff + d] += w * vSet[vOff + d];
            outInSet[outOff + d + 1] += w * vSet[vOff + d + 1];
            outInSet[outOff + d + 2] += w * vSet[vOff + d + 2];
            outInSet[outOff + d + 3] += w * vSet[vOff + d + 3];
          }
        }
      }
    }

    const outTmpSet = this.attnOutTmpSetBuf;
    linearBatchInto(outInSet, m, attnOut, outTmpSet);
    const totalH = m * H;
    for (let i = 0; i < totalH; i++) {
      buf[i] += outTmpSet[i];
    }
  }

  private forwardSingleTrunk(rawFeatures: Float32Array): void {
    this.encodeToH2(rawFeatures, this.h2Buf, 0);
    if (this.hasMultiHeadAttention) {
      this.applyMultiHeadAttentionInPlace(this.h2Buf, 1);
    }
    if (this.ctxProj !== null) {
      const H = this.hiddenDim;
      for (let i = 0; i < H; i++) {
        const v = this.h2Buf[i];
        this.ctxInBuf[i] = v;
        this.ctxInBuf[H + i] = v;
      }
      linearInto(this.ctxInBuf, this.ctxProj, this.ctxAddBuf);
      linearInto(this.h2Buf, this.fc3, this.h3Buf);
      siluResidualWithCtxInPlace(this.h3Buf, this.ctxAddBuf, this.h2Buf, 0);
    } else {
      linearInto(this.h2Buf, this.fc3, this.h3Buf);
      siluResidualInPlace(this.h3Buf, this.h2Buf);
    }
  }

  private computeContextPool(m: number, computeCtxAdd: boolean): number {
    const H = this.hiddenDim;
    const h2All = this.h2SetBuf;
    const ctxIn = this.ctxInBuf;
    const invM = 1.0 / m;

    for (let i = 0; i < H; i++) {
      const v = h2All[i];
      ctxIn[i] = v;
      ctxIn[H + i] = v;
    }
    for (let a = 1; a < m; a++) {
      const off = a * H;
      for (let i = 0; i < H; i++) {
        const v = h2All[off + i];
        ctxIn[i] += v;
        if (v > ctxIn[H + i]) ctxIn[H + i] = v;
      }
    }
    for (let i = 0; i < H; i++) {
      ctxIn[i] *= invM;
    }

    if (computeCtxAdd) {
      linearInto(ctxIn, this.ctxProj!, this.ctxAddBuf);
    }

    if (this.stateFc !== null && this.stateHead !== null) {
      linearInto(ctxIn, this.stateFc, this.stateHidBuf);
      siluInPlace(this.stateHidBuf);
      linearInto(this.stateHidBuf, this.stateHead, this.stateValBuf);
      const sv = this.stateValBuf[0];
      return sv > 4 ? 4 : sv < -4 ? -4 : sv;
    }
    return 0;
  }

  /** Fast Q-value-only forward pass for a single action. */
  public predictQ(rawFeatures: Float32Array): number {
    this.forwardSingleTrunk(rawFeatures);
    linearInto(this.h3Buf, this.valueHead, this.valBuf);
    const v = this.valBuf[0];
    return v > 4 ? 4 : v < -4 ? -4 : v;
  }

  /** Full single-action prediction (Q + 6-outcome probabilities). */
  public predict(rawFeatures: Float32Array): NeuralPrediction {
    this.forwardSingleTrunk(rawFeatures);
    return this.readHeadsFromH3();
  }

  /**
   * Fast private-info State-Value head V(s) in [-4, 4] for a menu of legal actions.
   * Skips ctxProj, fc3, valueHead, and outcomeHead (~40% faster than predictSetQ, exact same V(s)).
   * Falls back to max_a predictQ(a) on legacy v4 weights.
   */
  public predictStateValue(allFeatures: Float32Array[]): number {
    const m = allFeatures.length;
    if (m === 0) return 0;

    if (!this.hasCrossActionContext) {
      let maxQ = -Infinity;
      for (let a = 0; a < m; a++) {
        const q = this.predictQ(allFeatures[a]);
        if (q > maxQ) maxQ = q;
      }
      return maxQ;
    }

    this.ensureH2SetCapacity(m);
    this.encodeBatchToH2(allFeatures, m);
    if (this.hasMultiHeadAttention) {
      this.applyMultiHeadAttentionInPlace(this.h2SetBuf, m);
    }
    return this.computeContextPool(m, false);
  }

  /**
   * Ultra-fast (~0.02 ms) compact 4-hand determinized world leaf evaluator in [-4, 4],
   * distilled from the 512D CTDE PerfectOracleCritic (trained on Win-First [+4,+3,+2.5,-2.5,-3,-4]).
   * Always call with `evalSeat === currentTurn` and sign-flip by team in PIMC alpha-beta!
   * Returns null on legacy v4/v5 weights that do not include a world value head.
   */
  public predictWorldValue(worldFeatures: Float32Array): number | null {
    if (!this.hasWorldValueHead) return null;
    const n = this.worldInputDim;
    if (worldFeatures.length < n) {
      throw new Error(`World feature length ${worldFeatures.length} < worldInputDim ${n}`);
    }
    const x = this.worldXBuf;
    const mean = this.worldMean!;
    const invStd = this.worldInvStd!;
    for (let i = 0; i < n; i++) {
      x[i] = (worldFeatures[i] - mean[i]) * invStd[i];
    }
    linearInto(x, this.worldFc1!, this.worldH1Buf);
    siluInPlace(this.worldH1Buf);
    linearInto(this.worldH1Buf, this.worldFc2!, this.worldH2Buf);
    siluResidualInPlace(this.worldH2Buf, this.worldH1Buf);
    linearInto(this.worldH2Buf, this.worldHead!, this.worldValBuf);
    const v = this.worldValBuf[0];
    return v > 4 ? 4 : v < -4 ? -4 : v;
  }

  /**
   * Evaluate the ENTIRE set of M legal candidate actions simultaneously with
   * Multi-Head Cross-Action Self-Attention (DanZero-v6) / Set-Context (DanZero-v5) and V(s).
   * Falls back seamlessly to per-action forward passes for DanZero-v4 weights!
   */
  public predictSetQ(allFeatures: Float32Array[]): { qValues: Float64Array; stateValue: number } {
    const m = allFeatures.length;
    const qValues = new Float64Array(m);
    if (m === 0) return { qValues, stateValue: 0 };

    if (!this.hasCrossActionContext) {
      let maxQ = -Infinity;
      for (let a = 0; a < m; a++) {
        const q = this.predictQ(allFeatures[a]);
        qValues[a] = q;
        if (q > maxQ) maxQ = q;
      }
      return { qValues, stateValue: maxQ };
    }

    this.ensureH2SetCapacity(m);
    const H = this.hiddenDim;
    this.encodeBatchToH2(allFeatures, m);
    if (this.hasMultiHeadAttention) {
      this.applyMultiHeadAttentionInPlace(this.h2SetBuf, m);
    }

    const stateValue = this.computeContextPool(m, true);
    const h2All = this.h2SetBuf;
    const h3All = this.h3SetBuf;
    const ctxAdd = this.ctxAddBuf;

    linearBatchInto(h2All, m, this.fc3, h3All);
    const vw = this.valueHead.w;
    const vb = this.valueHead.b[0];
    const h4 = H & ~3;

    for (let a = 0; a < m; a++) {
      const off = a * H;
      let sum = vb;
      let i = 0;
      for (; i < h4; i += 4) {
        const z0 = h3All[off + i] + ctxAdd[i];
        const z1 = h3All[off + i + 1] + ctxAdd[i + 1];
        const z2 = h3All[off + i + 2] + ctxAdd[i + 2];
        const z3 = h3All[off + i + 3] + ctxAdd[i + 3];
        sum +=
          vw[i] * (z0 / (1 + Math.exp(-z0)) + h2All[off + i]) +
          vw[i + 1] * (z1 / (1 + Math.exp(-z1)) + h2All[off + i + 1]) +
          vw[i + 2] * (z2 / (1 + Math.exp(-z2)) + h2All[off + i + 2]) +
          vw[i + 3] * (z3 / (1 + Math.exp(-z3)) + h2All[off + i + 3]);
      }
      for (; i < H; i++) {
        const z = h3All[off + i] + ctxAdd[i];
        sum += vw[i] * (z / (1 + Math.exp(-z)) + h2All[off + i]);
      }
      qValues[a] = sum > 4 ? 4 : sum < -4 ? -4 : sum;
    }

    return { qValues, stateValue };
  }

  /** Full set evaluation returning both per-action NeuralPredictions and V(s). */
  public predictSet(allFeatures: Float32Array[]): { preds: NeuralPrediction[]; stateValue: number } {
    const m = allFeatures.length;
    const preds: NeuralPrediction[] = new Array(m);
    if (m === 0) return { preds, stateValue: 0 };

    if (!this.hasCrossActionContext) {
      let maxQ = -Infinity;
      for (let a = 0; a < m; a++) {
        const p = this.predict(allFeatures[a]);
        preds[a] = p;
        if (p.expectedLevelGain > maxQ) maxQ = p.expectedLevelGain;
      }
      return { preds, stateValue: maxQ };
    }

    this.ensureH2SetCapacity(m);
    const H = this.hiddenDim;
    this.encodeBatchToH2(allFeatures, m);
    if (this.hasMultiHeadAttention) {
      this.applyMultiHeadAttentionInPlace(this.h2SetBuf, m);
    }

    const stateValue = this.computeContextPool(m, true);
    const h2All = this.h2SetBuf;
    const h3All = this.h3SetBuf;
    const ctxAdd = this.ctxAddBuf;

    linearBatchInto(h2All, m, this.fc3, h3All);
    const h3 = this.h3Buf;

    for (let a = 0; a < m; a++) {
      const off = a * H;
      for (let i = 0; i < H; i++) {
        const z = h3All[off + i] + ctxAdd[i];
        h3[i] = z / (1 + Math.exp(-z)) + h2All[off + i];
      }
      preds[a] = this.readHeadsFromH3();
    }

    return { preds, stateValue };
  }

  private readHeadsFromH3(): NeuralPrediction {
    linearInto(this.h3Buf, this.valueHead, this.valBuf);
    const v = this.valBuf[0];
    const expectedLevelGain = v > 4 ? 4 : v < -4 ? -4 : v;

    linearInto(this.h3Buf, this.outcomeHead, this.logitsBuf);
    softmaxInto(this.logitsBuf, this.probsBuf);
    const p = this.probsBuf;
    const winProb = p[0] + p[1] + p[2];

    return {
      expectedLevelGain,
      winProb,
      probs: {
        win12: p[0],
        win13: p[1],
        win14: p[2],
        loss14: p[3],
        loss13: p[4],
        loss12: p[5],
      },
    };
  }
}

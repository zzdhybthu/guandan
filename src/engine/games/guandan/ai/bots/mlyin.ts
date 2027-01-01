/**
 * Strictly fair (zero-peeking) adapter for mlyin/guandan-solver (`DanZero-v6`).
 * Source: https://github.com/mlyin/guandan-solver (`shared/ml/{features,neuralNet,solver}.ts`)
 *
 * Architecture:
 *  - 224D state-action encoder -> 1.075M-param Multi-Head Cross-Action Self-Attention ResNet
 *  - Compact 4-hand WorldValueNet (60k params) for Bayesian pass-belief PIMC + Alpha-Beta endgame
 *  - Native `recommendTributeReturn` structural return-tribute optimizer
 *  - Weights compressed losslessly/Q8G64 from 8.1 MB JSON to 1.20 MB binary (`mlyin-danzero-v6.bin`).
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { getCachedModelBuffer, loadModelBuffer } from '../../../../ai/modelLoader';
import type { GameMove } from '../../../../core/registry';
import type { Card as OurCard } from '../../../../core/types';
import type { GuandanCombo, GuandanState } from '../../types';
import {
  Card as MlCard,
  CardRank as MlRank,
  Combo as MlCombo,
  ComboType as MlComboType,
  LevelRank as MlLevelRank,
  PAGAT_MAIN_RULES,
  PlayRecord as MlPlayRecord,
  RulesConfig,
  Seat as MlSeat,
  Suit as MlSuit,
} from '../third-party/mlyin/types';
import { classifyCards } from '../third-party/mlyin/combinations';
import type { ModelWeightsFile } from '../third-party/mlyin/ml/neuralNet';
import {
  recommendTributeReturn,
  setNeuralNetWeights,
  solvePosition,
} from '../third-party/mlyin/ml/solver';
import {
  chooseSmartTributeMove,
  findPassMove,
  getPublicCounts,
  getPublicPlayedCards,
  matchCardsToLegalMove,
  matchComboToLegalMove,
} from './common';

const MODEL_PATH = 'models/guandan/mlyin-danzero-v6.bin';

const OUR_RULES: RulesConfig = {
  ...PAGAT_MAIN_RULES,
  promotion12: 3,
  returnTributeMaxTen: true,
  maxBombSize: 8,
};

const SUIT_MAP: Record<OurCard['suit'], MlSuit> = {
  spade: 'S',
  heart: 'H',
  diamond: 'D',
  club: 'C',
  joker: 'J',
};

const SUIT_ORDER_IDX: Record<MlSuit, number> = { S: 0, H: 1, D: 2, C: 3, J: 4 };

function toMlCard(c: OurCard): MlCard {
  const deck = (c.deckIndex & 1) as 0 | 1;
  const suit = SUIT_MAP[c.suit];
  const rank = c.rank as MlRank;
  const id =
    rank === 15
      ? deck * 54 + 52
      : rank === 16
        ? deck * 54 + 53
        : deck * 54 + SUIT_ORDER_IDX[suit] * 13 + (rank - 2);
  return { id, rank, suit, deck };
}

function mapMlTypeToOurs(t: MlComboType): GuandanCombo['type'] {
  switch (t) {
    case 'SINGLE':
      return 'single';
    case 'PAIR':
      return 'pair';
    case 'TRIPLE':
      return 'triple';
    case 'FULL_HOUSE':
      return 'full_house';
    case 'STRAIGHT':
      return 'straight';
    case 'TUBE':
      return 'plate';
    case 'PLATE':
      return 'tube';
    case 'STRAIGHT_FLUSH':
      return 'straight_flush';
    case 'FOUR_JOKERS':
      return 'four_kings';
    default:
      return 'bomb';
  }
}

interface MlBinMeta {
  version: string;
  architecture: string;
  inputDim: number;
  hiddenDim: number;
  attnDim?: number;
  attnHeads?: number;
  worldInputDim?: number;
  featureMean: number[];
  featureStd: number[];
  worldFeatureMean?: number[];
  worldFeatureStd?: number[];
  tensors: Array<{
    layer: string;
    field: 'weight' | 'bias';
    shape: number[];
    dtype: 'q8g64' | 'f32';
    groups?: number;
  }>;
}

function decodeMlWeights(ab: ArrayBuffer): ModelWeightsFile {
  const u8 = new Uint8Array(ab);
  const dv = new DataView(ab);
  if (u8[0] !== 0x4d || u8[1] !== 0x4c || u8[2] !== 0x56 || u8[3] !== 0x36) {
    throw new Error('Invalid mlyin-danzero-v6.bin magic');
  }
  const headerLen = dv.getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + headerLen))) as MlBinMeta;
  const pad = (4 - (headerLen % 4)) % 4;
  let off = 8 + headerLen + pad;

  const layers: Record<string, Record<string, unknown>> = {};
  for (const t of meta.tensors) {
    if (!layers[t.layer]) layers[t.layer] = {};
    const rows = t.shape[0];
    const cols = t.shape.length === 2 ? t.shape[1] : 1;
    const n = rows * cols;
    let flat: Float32Array;
    if (t.dtype === 'q8g64') {
      const nGroups = t.groups ?? Math.ceil(n / 64);
      const scales = new Float32Array(nGroups);
      for (let g = 0; g < nGroups; g++) {
        scales[g] = dv.getFloat32(off + g * 4, true);
      }
      off += nGroups * 4;
      const q = new Int8Array(ab, off, n);
      off += n;
      flat = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        flat[i] = q[i] * scales[i >> 6];
      }
    } else {
      flat = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        flat[i] = dv.getFloat32(off + i * 4, true);
      }
      off += n * 4;
    }

    if (t.shape.length === 1) {
      layers[t.layer][t.field] = Array.from(flat);
    } else {
      const mat: number[][] = new Array(rows);
      for (let r = 0; r < rows; r++) {
        const row = new Array<number>(cols);
        const base = r * cols;
        for (let c = 0; c < cols; c++) row[c] = flat[base + c];
        mat[r] = row;
      }
      layers[t.layer][t.field] = mat;
    }
  }

  return {
    version: meta.version,
    architecture: meta.architecture,
    inputDim: meta.inputDim,
    hiddenDim: meta.hiddenDim,
    attnDim: meta.attnDim,
    attnHeads: meta.attnHeads,
    worldInputDim: meta.worldInputDim,
    featureMean: meta.featureMean,
    featureStd: meta.featureStd,
    worldFeatureMean: meta.worldFeatureMean,
    worldFeatureStd: meta.worldFeatureStd,
    trainedEpisodes: 426000,
    trainingSamples: 16555417,
    trainedAt: '2026-12-27',
    benchmark: {
      gamesPlayed: 0,
      winRateVsGreedy: 0,
      winRateVsHeuristic: 0,
      avgLevelGainVsHeuristic: 0,
      doubleWinRateVsHeuristic: 0,
    },
    trainingHistory: [],
    layers: layers as unknown as ModelWeightsFile['layers'],
  };
}

let weightsLoaded = false;

async function ensureMlWeights(): Promise<void> {
  if (weightsLoaded) return;
  const ab = await loadModelBuffer(MODEL_PATH);
  setNeuralNetWeights(decodeMlWeights(ab));
  weightsLoaded = true;
}

function ensureMlWeightsSync(): void {
  if (weightsLoaded) return;
  const ab = getCachedModelBuffer(MODEL_PATH);
  if (!ab) throw new Error('mlyin DanZero-v6 weights not preloaded');
  setNeuralNetWeights(decodeMlWeights(ab));
  weightsLoaded = true;
}

function toMlCombo(cards: readonly OurCard[], level: MlLevelRank): MlCombo | null {
  if (cards.length === 0) return null;
  const mlCards = cards.map(toMlCard);
  const classified = classifyCards(mlCards, level, OUR_RULES);
  return classified.length > 0 ? classified[0] : null;
}

function buildPublicHistory(state: GuandanState, level: MlLevelRank): MlPlayRecord[] {
  const out: MlPlayRecord[] = [];
  const rem = [27, 27, 27, 27];
  let trickNumber = 1;
  let passesInRow = 0;
  for (const ev of state.history) {
    if (ev.actionType === 'play') {
      const combo = toMlCombo(ev.cards, level);
      rem[ev.seat] = Math.max(0, rem[ev.seat] - ev.cards.length);
      out.push({
        seat: ev.seat as MlSeat,
        combo,
        trickNumber,
        remainingAfter: rem[ev.seat],
        timestamp: ev.turn,
      });
      passesInRow = 0;
    } else if (ev.actionType === 'pass') {
      out.push({
        seat: ev.seat as MlSeat,
        combo: null,
        trickNumber,
        remainingAfter: rem[ev.seat],
        timestamp: ev.turn,
      });
      passesInRow++;
      if (passesInRow >= 3) {
        trickNumber++;
        passesInRow = 0;
      }
    }
  }
  return out;
}

export type MlyinVariant = 'strong' | 'master';

export function createMlyinBot(variant: MlyinVariant): GameBot<GuandanState> {
  return {
    id: variant === 'strong' ? 'gd-mlyin-v6-strong' : 'gd-mlyin-v6-master',
    async preload() {
      await ensureMlWeights();
    },
    chooseMove(state: GuandanState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const level = state.currentLevel as MlLevelRank;

      if (state.phase === 'tribute') {
        const task = state.tributeTasks[0];
        if (task?.stage === 'return') {
          const mlIdToOurId = new Map<number, string>();
          const mlHand = state.hands[seat].map((c) => {
            const mc = toMlCard(c);
            mlIdToOurId.set(mc.id, c.id);
            return mc;
          });
          const recvId = task.tributedCard ? toMlCard(task.tributedCard).id : -1;
          const recs = recommendTributeReturn(mlHand, recvId, level, OUR_RULES);
          for (const rec of recs) {
            const ourId = mlIdToOurId.get(rec.card.id);
            if (!ourId) continue;
            const found = legalMoves.find((m) => m.cards?.[0]?.id === ourId);
            if (found) return { move: found, score: rec.score };
          }
        }
        return { move: chooseSmartTributeMove(state, seat, legalMoves), score: 0 };
      }

      // Instant winning move check
      const hand = state.hands[seat];
      const finish = legalMoves.find((m) => m.type === 'play' && m.cards?.length === hand.length);
      if (finish) return { move: finish, score: 4, winProb: 0.99 };

      ensureMlWeightsSync();

      const mlIdToOurId = new Map<number, string>();
      const mlHand = hand.map((c) => {
        const mc = toMlCard(c);
        mlIdToOurId.set(mc.id, c.id);
        return mc;
      });
      const handCounts = getPublicCounts(state);
      const playedCards = getPublicPlayedCards(state).map(toMlCard);
      const lastCombo = state.tableCombo ? toMlCombo(state.tableCombo.cards, level) : null;
      const lastComboSeat = state.tableComboSeat !== null ? (state.tableComboSeat as MlSeat) : null;
      const history = buildPublicHistory(state, level);

      const activeCounts = handCounts.filter((c) => c > 0);
      const minActive = activeCounts.length > 0 ? Math.min(...activeCounts) : 27;
      const totalActive = handCounts[0] + handCounts[1] + handCounts[2] + handCounts[3];
      const totalOther = totalActive - hand.length;
      const isEndgame = totalOther <= 18 || minActive <= 5;
      const abMaxActiveCards = variant === 'master' ? 20 : 16;
      const isExactEndgame =
        totalActive <= abMaxActiveCards || totalOther <= Math.max(10, abMaxActiveCards - 6);
      const rollouts = variant === 'master' && isExactEndgame ? 20 : variant === 'strong' && isExactEndgame ? 12 : 0;

      const solved = solvePosition({
        seat: seat as MlSeat,
        hand: mlHand,
        level,
        handCounts,
        lastCombo,
        lastComboSeat,
        playedCards,
        finishOrder: state.finishOrder.map((s) => s as MlSeat),
        history,
        rules: OUR_RULES,
        rollouts,
        topKForRollouts: isEndgame ? 5 : 4,
        headless: true,
        searchMode: 'none',
        abMaxActiveCards,
      });

      const rec = solved.recommended;
      const winProb = Math.max(0.01, Math.min(0.99, 0.5 + rec.qValue / 8));
      const topCandidates = solved.topMoves.slice(0, 4).map((m) => ({
        label: m.combo ? m.combo.label : '不出',
        score: Number(m.qValue.toFixed(2)),
      }));

      if (!rec.combo) {
        const pass = findPassMove(legalMoves);
        if (pass) {
          return {
            move: pass,
            score: rec.qValue,
            winProb,
            topCandidates,
          };
        }
      } else {
        const ourIds = rec.combo.cards
          .map((c) => mlIdToOurId.get(c.id))
          .filter((x): x is string => x !== undefined);
        const preferredType = mapMlTypeToOurs(rec.combo.type);
        const exact = matchCardsToLegalMove(legalMoves, ourIds, preferredType);
        if (exact) {
          return {
            move: exact,
            score: rec.qValue,
            winProb,
            topCandidates,
          };
        }
        const byCombo = matchComboToLegalMove(
          legalMoves,
          preferredType,
          rec.combo.primaryRank,
          rec.combo.cards.length,
        );
        if (byCombo) {
          return {
            move: byCombo,
            score: rec.qValue,
            winProb,
            topCandidates,
          };
        }
      }

      return { move: legalMoves[0], score: 0, topCandidates };
    },
  };
}

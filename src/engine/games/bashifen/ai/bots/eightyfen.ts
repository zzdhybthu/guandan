/**
 * Strictly fair (zero-peeking) adapters for ChannonTian/80fen (Apache-2.0).
 * Source: https://github.com/ChannonTian/80fen (`engines/{v0.5.7,v0.7.0,v0.7.67,nn-rl3}.js`)
 *
 * Provides 5 distinct engines:
 *  - `bf-80fen-v057`: v0.5.7 rule/card-counting heuristic engine
 *  - `bf-80fen-v070`: v0.7.0 tactical heuristic + rollout endgame search
 *  - `bf-80fen-v0767`: v0.7.67 final hand-crafted engine with belief + endgame search
 *  - `bf-80fen-nn-rl3`: nn-rl3 3.3M-game self-play Policy + Bid + Bury neural nets (Q8G64)
 *  - `bf-80fen-nn-rl3-eg`: nn-rl3 + Belief-Net Endgame Search (egMode=3, Q8G64)
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { getCachedModelBuffer, loadModelBuffer } from '../../../../ai/modelLoader';
import type { GameMove } from '../../../../core/registry';
import type { BashifenState } from '../../types';
import v070Engine from '../third-party/80fen/v0_7_0.js';
import v0767Engine from '../third-party/80fen/v0_7_67.js';
import { createNnRl3Engine } from '../third-party/80fen/nn_rl3.js';
import {
  buildLegalBashifenMove,
  buildView80,
  dequantizeFlatQ8G64,
  resolveCards80,
} from './common';

const NN_TRI_PATH = 'models/bashifen/nn-rl3-int8.bin';
const NN_BEL_PATH = 'models/bashifen/nn-rl3-bel-int8.bin';

interface Engine80 {
  aiChooseLead(view: unknown): { cards?: unknown[]; reason?: string; p?: number; top?: Array<{ cards: unknown[]; p: number }> } | unknown[];
  aiChooseFollow(view: unknown, plays: unknown[]): { cards?: unknown[]; reason?: string; p?: number; top?: Array<{ cards: unknown[]; p: number }> } | unknown[];
  aiDiscard(hand: unknown[], trump: unknown, opt?: unknown): unknown[];
}

let cachedTriF32: ArrayBuffer | undefined;
let cachedBelF32: ArrayBuffer | undefined;
let cachedNnPolicy: Engine80 | undefined;
let cachedNnEndgame: Engine80 | undefined;

async function ensureTriF32(): Promise<ArrayBuffer> {
  if (cachedTriF32) return cachedTriF32;
  const ab = await loadModelBuffer(NN_TRI_PATH);
  cachedTriF32 = dequantizeFlatQ8G64(ab, 'NRL3');
  return cachedTriF32;
}

async function ensureBelF32(): Promise<ArrayBuffer> {
  if (cachedBelF32) return cachedBelF32;
  const ab = await loadModelBuffer(NN_BEL_PATH);
  cachedBelF32 = dequantizeFlatQ8G64(ab, 'NBEL');
  return cachedBelF32;
}

function getNnSync(withEndgame: boolean): Engine80 {
  if (withEndgame) {
    if (!cachedNnEndgame) {
      if (!cachedTriF32) {
        const ab = getCachedModelBuffer(NN_TRI_PATH);
        if (!ab) throw new Error('nn-rl3 weights not preloaded');
        cachedTriF32 = dequantizeFlatQ8G64(ab, 'NRL3');
      }
      if (!cachedBelF32) {
        const belAb = getCachedModelBuffer(NN_BEL_PATH);
        if (belAb) cachedBelF32 = dequantizeFlatQ8G64(belAb, 'NBEL');
      }
      cachedNnEndgame = createNnRl3Engine(cachedTriF32, cachedBelF32 ?? null, v0767Engine, 3) as unknown as Engine80;
    }
    return cachedNnEndgame;
  }
  if (!cachedNnPolicy) {
    if (!cachedTriF32) {
      const ab = getCachedModelBuffer(NN_TRI_PATH);
      if (!ab) throw new Error('nn-rl3 weights not preloaded');
      cachedTriF32 = dequantizeFlatQ8G64(ab, 'NRL3');
    }
    cachedNnPolicy = createNnRl3Engine(cachedTriF32, null, v0767Engine, 0) as unknown as Engine80;
  }
  return cachedNnPolicy;
}

function runEngine80(
  eng: Engine80,
  state: BashifenState,
  seat: number,
  legalMoves: GameMove[],
): BotChoice {
  const { view, plays80, idMap } = buildView80(state, seat, true);

  if (state.phase === 'burying') {
    const opp = 1 - view.myTeam;
    const gateAhead = view.gates.includes(view.levels[opp]);
    const res = eng.aiDiscard(view.hand.slice(), view.trump, { gateAhead }) as Array<{ id?: number; suit?: string; rank?: number }>;
    const cards = resolveCards80(res, state.hands[seat], idMap);
    return { move: buildLegalBashifenMove(state, seat, cards, legalMoves), score: 0 };
  }

  const raw =
    plays80.length === 0
      ? eng.aiChooseLead(view)
      : eng.aiChooseFollow(view, plays80);

  const selected = Array.isArray(raw) ? raw : raw?.cards;
  const cards = resolveCards80(selected as Array<{ id?: number; suit?: string; rank?: number }>, state.hands[seat], idMap);
  const move = buildLegalBashifenMove(state, seat, cards, legalMoves);

  const p = !Array.isArray(raw) && typeof raw?.p === 'number' ? raw.p : undefined;
  return {
    move,
    score: p ?? 0,
    topCandidates:
      !Array.isArray(raw) && Array.isArray(raw?.top)
        ? raw.top.slice(0, 4).map((t) => ({
            label: `${t.cards.length}张`,
            score: Number((t.p * 100).toFixed(1)),
          }))
        : undefined,
  };
}

export type EightyFenVariant = 'v070' | 'v0767' | 'nn-rl3' | 'nn-rl3-eg';

export function createEightyFenBot(variant: EightyFenVariant): GameBot<BashifenState> {
  if (variant === 'nn-rl3' || variant === 'nn-rl3-eg') {
    const withEg = variant === 'nn-rl3-eg';
    return {
      id: `bf-80fen-${variant}`,
      async preload() {
        await ensureTriF32();
        if (withEg) await ensureBelF32();
        getNnSync(withEg);
      },
      chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
        if (legalMoves.length <= 1 && state.phase === 'playing') return { move: legalMoves[0], score: 0 };
        return runEngine80(getNnSync(withEg), state, seat, legalMoves);
      },
    };
  }

  const eng = (variant === 'v070' ? v070Engine : v0767Engine) as unknown as Engine80;

  return {
    id: `bf-80fen-${variant}`,
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1 && state.phase === 'playing') return { move: legalMoves[0], score: 0 };
      return runEngine80(eng, state, seat, legalMoves);
    },
  };
}

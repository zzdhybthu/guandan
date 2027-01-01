/**
 * Zero-peeking adapter for ayauta/offline-doudizhu PureNN-DDZ v5 Mobile INT8
 * (ResConv1D + Multi-Head Attention + GRU + Bilinear Q-Network, 3 role heads).
 * Source: https://github.com/ayauta/offline-doudizhu
 *
 * Weights stored externally at `public/models/doudizhu/ayauta-v5.bin` (1.84 MB, lazy-loaded).
 * Projects 4-player 2-deck public state onto the 3-role 1-deck DDZ5 feature tensor:
 *   - Role 0 (Landlord), Role 1 (Downstream/active peasant), Role 2 (Upstream gatekeeper peasant)
 *   - 2-deck rank counts (0..8 / 0..2 jokers) compressed smoothly to 1-deck thermometer range
 *     while preserving exact card presence and exact action shapes (4..8 bombs -> BOMB, 4-joker -> ROCKET).
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { loadModelBuffer } from '../../../../ai/modelLoader';
import type { GameMove } from '../../../../core/registry';
import type { Card } from '../../../../core/types';
import { getDdzStrength } from '../../rules';
import type { DdzCombo, DdzComboType, DouDizhuState } from '../../types';
import {
  ACTION,
  NeuralV5Engine,
  NUM_RANKS,
  V5_ACT_CH,
  V5_ACT_SCALAR,
  V5_HIST_DIM,
  V5_HIST_LEN,
  V5_SCALAR_DIM,
  V5_STATE_CH,
  decodeNeuralV5Model,
  extractActionsObsV5,
  extractStateObsV5,
  type NeuralV5PublicState,
  type RankAction,
} from '../third-party/ayauta/neural-v5-model';
import { chooseStandardDdzBid, comboOf, findPassMove, getPublicCounts } from './common';

const MODEL_PATH = 'models/doudizhu/ayauta-v5.bin';

let cachedEngine: NeuralV5Engine | null = null;
let loadingPromise: Promise<NeuralV5Engine> | null = null;

async function ensureEngine(): Promise<NeuralV5Engine> {
  if (cachedEngine) return cachedEngine;
  if (!loadingPromise) {
    loadingPromise = loadModelBuffer(MODEL_PATH).then((buf) => {
      const model = decodeNeuralV5Model(buf);
      cachedEngine = new NeuralV5Engine(model);
      return cachedEngine;
    });
  }
  return loadingPromise;
}

/** Map our Ddz strength (3..17) -> DDZ5 rank index (0..14: 3..A,2,SJ,BJ). */
function strengthToRankIdx(s: number): number {
  return Math.max(0, Math.min(14, s - 3));
}

/** Compress 2-deck card counts (0..8 normal, 0..2 jokers) into 1-deck thermometer counts (0..4, 0..1). */
function compressTwoDeckCounts(raw: Uint8Array): Uint8Array {
  const out = new Uint8Array(NUM_RANKS);
  for (let r = 0; r < 13; r++) {
    const v = raw[r];
    // Preserve exact presence for 1..3 and map 4..8 into 3..4 so bombs stay visible
    out[r] = v === 0 ? 0 : v <= 2 ? v : v === 3 ? 3 : 4;
  }
  out[13] = raw[13] > 0 ? 1 : 0;
  out[14] = raw[14] > 0 ? 1 : 0;
  return out;
}

function countCardsRaw(cards: readonly Card[] | undefined): Uint8Array {
  const raw = new Uint8Array(NUM_RANKS);
  if (!cards) return raw;
  for (const c of cards) {
    raw[strengthToRankIdx(getDdzStrength(c.rank))]++;
  }
  return raw;
}

function mapComboType(t: DdzComboType): number {
  switch (t) {
    case 'single':
      return ACTION.SINGLE;
    case 'pair':
      return ACTION.PAIR;
    case 'triple':
      return ACTION.TRIPLE;
    case 'triple_one':
      return ACTION.TRIPLE_1;
    case 'triple_pair':
      return ACTION.TRIPLE_2;
    case 'straight':
      return ACTION.STRAIGHT;
    case 'double_straight':
      return ACTION.PAIR_STRAIGHT;
    case 'airplane':
      return ACTION.AIRPLANE;
    case 'airplane_singles':
      return ACTION.AIRPLANE_1;
    case 'airplane_pairs':
      return ACTION.AIRPLANE_2;
    case 'four_two_singles':
      return ACTION.FOUR_2_SINGLES;
    case 'four_two_pairs':
      return ACTION.FOUR_2_PAIRS;
    case 'bomb':
      return ACTION.BOMB;
    case 'rocket':
      return ACTION.ROCKET;
  }
}

function comboToRankAction(combo: DdzCombo | null): RankAction {
  if (!combo) {
    return { type: ACTION.PASS, main_rank: 0, chain_len: 0, num_cards: 0, c: new Uint8Array(NUM_RANKS) };
  }
  const raw = countCardsRaw(combo.cards);
  const c = new Uint8Array(NUM_RANKS);
  for (let r = 0; r < 13; r++) c[r] = Math.min(4, raw[r]);
  c[13] = Math.min(1, raw[13]);
  c[14] = Math.min(1, raw[14]);
  return {
    type: mapComboType(combo.type),
    main_rank: strengthToRankIdx(combo.mainValue),
    chain_len: combo.chainLength || 1,
    num_cards: Math.min(20, combo.cardCount),
    c,
  };
}

function moveToRankAction(m: GameMove): RankAction {
  if (m.type === 'pass') {
    return { type: ACTION.PASS, main_rank: 0, chain_len: 0, num_cards: 0, c: new Uint8Array(NUM_RANKS) };
  }
  return comboToRankAction(comboOf(m) ?? null);
}

/**
 * Project 4-player seats onto 3-seat DDZ5 role frame:
 *   0 = landlord
 *   1 = downstream peasant (landlord+1, or active seat if seat is peasant)
 *   2 = upstream peasant (landlord+3)
 * For the 3rd peasant (landlord+2), merge into whichever non-self peasant slot represents the partner.
 */
function seatTo3Role(seat: number, landlord: number, viewerSeat: number): number {
  if (seat === landlord) return 0;
  const rel = (seat - landlord + 4) % 4; // 1 = down, 2 = across, 3 = up
  if (viewerSeat === landlord) {
    // From landlord POV: down=1, up=2, across merges with whichever is closer (down=1)
    return rel === 3 ? 2 : 1;
  }
  const viewerRel = (viewerSeat - landlord + 4) % 4;
  if (seat === viewerSeat) {
    // Place self in FD(1) if rel===1, FU(2) if rel===3, FD(1) if rel===2
    return viewerRel === 3 ? 2 : 1;
  }
  // Other peasant(s) go into the partner slot opposite viewer
  return viewerRel === 3 ? 1 : 2;
}

function buildPublicStateV5(state: DouDizhuState, seat: number): {
  pub: NeuralV5PublicState;
  role3: number;
} {
  const landlord = state.landlordSeat ?? 0;
  const role3 = seatTo3Role(seat, landlord, seat);

  const ownRaw = countCardsRaw(state.hands[seat]);
  const ownHand = compressTwoDeckCounts(ownRaw);

  // Aggregate played counts from public history ONLY (strictly zero-peeking)
  const playedAllRaw = new Uint8Array(NUM_RANKS);
  const playedByRaw = [new Uint8Array(NUM_RANKS), new Uint8Array(NUM_RANKS), new Uint8Array(NUM_RANKS)];
  const lastMoveRaw = [new Uint8Array(NUM_RANKS), new Uint8Array(NUM_RANKS), new Uint8Array(NUM_RANKS)];
  const playedIds = new Set<string>();
  let bombsPlayed = 0;

  const recentEntries = state.history.slice(-V5_HIST_LEN);
  const histC: Uint8Array[] = [];
  const histSeat = new Int8Array(V5_HIST_LEN);
  const histPass = new Uint8Array(V5_HIST_LEN);

  for (const h of state.history) {
    const r3 = seatTo3Role(h.seat, landlord, seat);
    if (h.actionType === 'play' && h.cards && h.cards.length > 0) {
      const cRaw = countCardsRaw(h.cards);
      for (let r = 0; r < NUM_RANKS; r++) {
        playedAllRaw[r] += cRaw[r];
        playedByRaw[r3][r] += cRaw[r];
      }
      lastMoveRaw[r3] = cRaw;
      for (const card of h.cards) playedIds.add(card.id);
      if (h.label.includes('炸') || h.label.includes('天王')) bombsPlayed++;
    } else if (h.actionType === 'pass') {
      lastMoveRaw[r3] = new Uint8Array(NUM_RANKS);
    }
  }

  for (let i = 0; i < recentEntries.length; i++) {
    const h = recentEntries[i];
    const r3 = seatTo3Role(h.seat, landlord, seat);
    histSeat[i] = r3;
    if (h.actionType === 'play' && h.cards && h.cards.length > 0) {
      histC.push(compressTwoDeckCounts(countCardsRaw(h.cards)));
      histPass[i] = 0;
    } else {
      histC.push(new Uint8Array(NUM_RANKS));
      histPass[i] = 1;
    }
  }

  // Unplayed bottom cards (publicly revealed to everyone after bidding/drawing)
  const bottomRaw = new Uint8Array(NUM_RANKS);
  if (state.bottomCardsRevealed) {
    for (const c of state.bottomCards) {
      if (!playedIds.has(c.id)) {
        bottomRaw[strengthToRankIdx(getDdzStrength(c.rank))]++;
      }
    }
  }

  // Scale 2-deck hand sizes (~25..33) cleanly into 1-deck range (~17..20)
  const counts = getPublicCounts(state);
  const handSizes = new Uint8Array(3);
  const scaleSz = (n: number) => Math.max(0, Math.min(20, Math.round((n * 20) / 33)));
  handSizes[0] = scaleSz(counts[landlord]);
  if (role3 === 0) {
    // Landlord views min peasant count in slot 1 (urgent) and avg/other in slot 2
    const p1 = counts[(landlord + 1) % 4];
    const p2 = counts[(landlord + 2) % 4];
    const p3 = counts[(landlord + 3) % 4];
    handSizes[1] = scaleSz(Math.min(p1, p2));
    handSizes[2] = scaleSz(p3);
  } else {
    handSizes[role3] = scaleSz(counts[seat]);
    const otherSlot = role3 === 1 ? 2 : 1;
    let minPartner = 33;
    for (let s = 0; s < 4; s++) {
      if (s !== landlord && s !== seat && counts[s] < minPartner) minPartner = counts[s];
    }
    handSizes[otherSlot] = scaleSz(minPartner);
  }

  // Count consecutive trailing passes
  let consecutivePasses = 0;
  for (let i = state.history.length - 1; i >= 0; i--) {
    if (state.history[i].actionType === 'pass') consecutivePasses++;
    else break;
  }

  const lastPlay =
    state.tableCombo && state.tableComboSeat !== seat ? comboToRankAction(state.tableCombo) : comboToRankAction(null);
  const lastPlayer =
    state.tableCombo && state.tableComboSeat !== null && state.tableComboSeat !== seat
      ? seatTo3Role(state.tableComboSeat, landlord, seat)
      : -1;

  // Compress total played counts using half-deck rounding so unseen = DECK_COUNTS - played - own stays informative
  const playedHalf = new Uint8Array(NUM_RANKS);
  for (let r = 0; r < 13; r++) {
    playedHalf[r] = Math.min(4, Math.floor(playedAllRaw[r] / 2));
  }
  playedHalf[13] = playedAllRaw[13] >= 2 ? 1 : 0;
  playedHalf[14] = playedAllRaw[14] >= 2 ? 1 : 0;

  return {
    role3,
    pub: {
      landlordSeat: 0,
      ownHand,
      handSizes,
      playedCounts: playedHalf,
      playedBy: playedByRaw.map(compressTwoDeckCounts),
      bottomUnplayed: compressTwoDeckCounts(bottomRaw),
      lastPlay,
      lastPlayer,
      consecutivePasses: Math.min(2, consecutivePasses),
      turnNumber: state.turnCounter,
      bombsPlayed,
      lastMoveC: lastMoveRaw.map(compressTwoDeckCounts),
      histC,
      histSeat,
      histPass,
      histLen: histC.length,
    },
  };
}

// Reusable scratch buffers per module instance
const stateGridBuf = new Uint8Array(V5_STATE_CH * NUM_RANKS);
const histSeqBuf = new Uint8Array(V5_HIST_LEN * V5_HIST_DIM);
const scalarsBuf = new Float32Array(V5_SCALAR_DIM);

export function createAyautaNeuralBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-ayauta-neural',
    async preload(): Promise<void> {
      await ensureEngine();
    },
    chooseMove(state: DouDizhuState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [10, 14, 18]) };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const hand = state.hands[seat];
      const fin = legalMoves.find((m) => m.type === 'play' && (m.cards?.length ?? 0) === hand.length);
      if (fin) return { move: fin, score: 100, winProb: 0.99 };

      const engine = cachedEngine;
      if (!engine) {
        // Fallback if called synchronously before warmup (should not happen in normal flow)
        const pass = findPassMove(legalMoves);
        return { move: pass ?? legalMoves[0], score: 0 };
      }

      // Cap candidate list to at most 48 distinct structural actions for fast bounded inference
      const cands: GameMove[] = legalMoves.length <= 48 ? legalMoves : pruneForNeural(legalMoves);
      const { pub, role3 } = buildPublicStateV5(state, seat);

      extractStateObsV5(pub, role3, stateGridBuf, histSeqBuf, scalarsBuf);
      const st = engine.encodeState(role3, stateGridBuf, histSeqBuf, scalarsBuf);

      const rankActions = cands.map(moveToRankAction);
      const actGrid = new Uint8Array(cands.length * V5_ACT_CH * NUM_RANKS);
      const actScalars = new Float32Array(cands.length * V5_ACT_SCALAR);
      extractActionsObsV5(pub.ownHand, rankActions, actGrid, actScalars);

      const qs = engine.scoreActions(role3, st.hSp, actGrid, actScalars, cands.length);

      let bestIdx = 0;
      let bestQ = qs[0];
      for (let i = 1; i < cands.length; i++) {
        if (qs[i] > bestQ) {
          bestQ = qs[i];
          bestIdx = i;
        }
      }

      const ranked = cands
        .map((m, i) => ({ label: m.label, score: Number(qs[i].toFixed(3)) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 4);

      return {
        move: cands[bestIdx],
        score: bestQ,
        winProb: Math.max(0.01, Math.min(0.99, st.valueProb)),
        topCandidates: ranked,
      };
    },
  };
}

function pruneForNeural(legalMoves: GameMove[]): GameMove[] {
  const keep: GameMove[] = [];
  const groups = new Map<string, GameMove[]>();
  for (const m of legalMoves) {
    if (m.type === 'pass') {
      keep.push(m);
      continue;
    }
    const c = comboOf(m);
    if (!c) continue;
    if (c.bombPower > 0) {
      keep.push(m);
      continue;
    }
    const key = `${c.type}|${c.cardCount}`;
    let arr = groups.get(key);
    if (!arr) {
      arr = [];
      groups.set(key, arr);
    }
    arr.push(m);
  }
  for (const arr of groups.values()) {
    arr.sort((a, b) => (comboOf(a)?.mainValue ?? 0) - (comboOf(b)?.mainValue ?? 0));
    keep.push(...arr.slice(0, 3));
    if (arr.length > 3) keep.push(arr[arr.length - 1]);
  }
  return keep.slice(0, 48);
}

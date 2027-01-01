/**
 * Strictly fair (zero-peeking) adapters for LindenWang1/guandan & LindenWang1/guandan-model (MIT).
 * Sources:
 *  - https://github.com/LindenWang1/guandan (`site/src/engine/{engine,expert-ai,neural-ai,refined-ai}.js`)
 *  - https://github.com/LindenWang1/guandan-model (`agents/kernel/rollout.wasm`, `models/deep/{weights,refiner}.json`)
 *
 * Zero-peeking guarantee: other seats' hands are passed as length-only null arrays (`Array(len)`),
 * never containing any card faces, and private return-tribute transfers are hidden from non-participants.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import {
  getCachedModelBuffer,
  getCachedModelJson,
  loadModelBuffer,
  loadModelJson,
} from '../../../../ai/modelLoader';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank, Suit } from '../../../../core/types';
import { analyzeGuandanCombo, getGuandanRankStrength } from '../../rules';
import type { GuandanCombo, GuandanState } from '../../types';
import { chooseAI, moves as lindenMoves, strength as lindenStrength, SUITS as LINDEN_SUITS } from '../third-party/linden/engine.js';
import { chooseExpert, chooseTributeReturn, DEFAULT_WEIGHTS, unseenCards } from '../third-party/linden/expert-ai.js';
import { chooseRefined, chooseTuned, readRefined } from '../third-party/linden/refined-ai.js';
import refinedWeightsData from '../third-party/linden/refined-weights.js';
import { chooseNeural, loadNet } from '../third-party/linden/neural-ai.js';
import {
  chooseSmartTributeMove,
  faceSignature,
  findPassMove,
  getPublicCounts,
  matchCardsToLegalMove,
  matchComboToLegalMove,
} from './common';

const DMC_MODEL_PATH = 'models/guandan/linden-dmc.json';
const DEEP_MODEL_PATH = 'models/guandan/linden-deep.json';
const ROLLOUT_WASM_PATH = 'models/guandan/linden-rollout.wasm';

interface LindenCard {
  id: string;
  r: number;
  s: string;
}

interface LindenMove {
  type: string;
  ranks: number[];
  value: number;
  bomb: number;
  suit: string | null;
  cards: LindenCard[];
  key: string;
}

const SUIT_TO_SYM: Record<Suit, string> = {
  spade: '♠',
  heart: '♥',
  club: '♣',
  diamond: '♦',
  joker: '★',
};

function toLindenCard(c: Card): LindenCard {
  const s = SUIT_TO_SYM[c.suit];
  const id = c.rank >= 15 ? `${c.deckIndex}-${c.rank}` : `${c.deckIndex}-${c.rank}-${s}`;
  return { id, r: c.rank, s };
}

function lindenKindOf(c: LindenCard): number {
  return c.r <= 14 ? (c.r - 2) * 4 + LINDEN_SUITS.indexOf(c.s) : 37 + c.r;
}

function ourTypeToLinden(combo: GuandanCombo): string {
  switch (combo.type) {
    case 'single': return 'Single';
    case 'pair': return 'Pair';
    case 'triple': return 'Triple';
    case 'full_house': return 'Full house';
    case 'straight': return 'Straight';
    case 'plate': return 'Tube';       // 3 consecutive pairs
    case 'tube': return 'Plate';       // 2 consecutive triples
    case 'bomb': return `${combo.cardCount}-card bomb`;
    case 'straight_flush': return 'Straight flush';
    case 'four_kings': return 'Four-joker bomb';
  }
}

function lindenTypeToOurs(type: string): GuandanCombo['type'] {
  if (type === 'Single') return 'single';
  if (type === 'Pair') return 'pair';
  if (type === 'Triple') return 'triple';
  if (type === 'Full house') return 'full_house';
  if (type === 'Straight') return 'straight';
  if (type === 'Tube') return 'plate';     // 3 consecutive pairs
  if (type === 'Plate') return 'tube';     // 2 consecutive triples
  if (type === 'Straight flush') return 'straight_flush';
  if (type === 'Four-joker bomb') return 'four_kings';
  return 'bomb';
}

function ourComboToLindenMove(combo: GuandanCombo, level: Rank): LindenMove {
  const lCards = combo.cards.map(toLindenCard);
  const type = ourTypeToLinden(combo);
  let value = combo.mainValue;
  let bomb = 0;
  let ranks: number[] = [];
  let suit: string | null = null;

  if (combo.type === 'four_kings') {
    value = 99;
    bomb = 12;
    ranks = [15, 15, 16, 16];
  } else if (combo.type === 'straight_flush') {
    bomb = 6;
    suit = combo.suit ? SUIT_TO_SYM[combo.suit] : null;
    ranks = Array.from({ length: 5 }, (_, i) => {
      const x = combo.mainValue - 4 + i;
      return x === 1 ? 14 : x;
    });
  } else if (combo.type === 'bomb') {
    const r = Number(combo.interpretationKey.split(':')[2]);
    value = lindenStrength(r, level);
    bomb = combo.cardCount < 6 ? combo.cardCount : combo.cardCount + 1;
    ranks = Array(combo.cardCount).fill(r);
  } else if (combo.type === 'full_house') {
    const parts = combo.interpretationKey.split(':');
    const rA = Number(parts[1]);
    const rB = Number(parts[2]);
    value = lindenStrength(rA, level);
    ranks = [rA, rA, rA, rB, rB];
  } else if (combo.type === 'single' || combo.type === 'pair' || combo.type === 'triple') {
    const r = Number(combo.interpretationKey.split(':')[1]);
    value = lindenStrength(r, level);
    ranks = Array(combo.cardCount).fill(r);
  } else if (combo.type === 'straight') {
    ranks = Array.from({ length: 5 }, (_, i) => {
      const x = combo.mainValue - 4 + i;
      return x === 1 ? 14 : x;
    });
  } else if (combo.type === 'plate') {
    // 3 consecutive pairs
    ranks = [];
    for (let i = 0; i < 3; i++) {
      const x = combo.mainValue - 2 + i;
      const r = x === 1 ? 14 : x;
      ranks.push(r, r);
    }
  } else if (combo.type === 'tube') {
    // 2 consecutive triples
    ranks = [];
    for (let i = 0; i < 2; i++) {
      const x = combo.mainValue - 1 + i;
      const r = x === 1 ? 14 : x;
      ranks.push(r, r, r);
    }
  }

  const key = `${type}/${value}/${suit || ''}${type === 'Full house' ? '/' + ranks[3] : ''}`;
  return { type, ranks, value, bomb, suit, cards: lCards, key };
}

function lindenMoveToOurMainValue(lm: LindenMove, level: Rank): number {
  const ourType = lindenTypeToOurs(lm.type);
  if (ourType === 'four_kings') return 99;
  if (ourType === 'straight' || ourType === 'straight_flush' || ourType === 'plate' || ourType === 'tube') {
    return lm.value;
  }
  const primaryRank = lm.ranks[0] as Rank;
  return getGuandanRankStrength(primaryRank, level);
}

interface LindenGameView {
  phase: string;
  level: number;
  levels: [number, number];
  declarer: number;
  turn: number;
  hands: Array<LindenCard[]>;
  trick: { player: number; move: LindenMove } | null;
  passes: number;
  order: number[];
  playedCards: Array<{ player: number; move: LindenMove; led: boolean }>;
  tributes: Array<{ kind: 'pay' | 'return' | 'resist'; from: number; to?: number; card?: LindenCard }>;
}

/**
 * Build a strictly fair Linden game view containing ONLY `seat`'s own hand and public history.
 * Other seats' hands are dummy length-only arrays with zero card information.
 */
function buildLindenView(state: GuandanState, seat: number): {
  view: LindenGameView;
  lindenIdToOurId: Map<string, string>;
} {
  const level = state.currentLevel;
  const counts = getPublicCounts(state);
  const lindenIdToOurId = new Map<string, string>();
  const myLindenHand = state.hands[seat].map((c) => {
    const lc = toLindenCard(c);
    lindenIdToOurId.set(lc.id, c.id);
    return lc;
  });

  // Length-only placeholders for unseen hands: physically impossible to read faces!
  const hands: Array<LindenCard[]> = [0, 1, 2, 3].map((s) =>
    s === seat ? myLindenHand : new Array<LindenCard>(counts[s]),
  );

  // Reconstruct public playedCards with exact Linden move objects
  const playedCards: Array<{ player: number; move: LindenMove; led: boolean }> = [];
  let prevTrick: GuandanCombo | null = null;
  let consecutivePasses = 0;

  for (const entry of state.history) {
    if (entry.actionType === 'pass') {
      consecutivePasses++;
      continue;
    }
    if (entry.actionType !== 'play' || entry.cards.length === 0) continue;
    const led = prevTrick === null;
    const combos = analyzeGuandanCombo(entry.cards, level);
    const matched = combos.find((c) => !prevTrick || c.bombPower > prevTrick.bombPower || (c.bombPower === prevTrick.bombPower && (c.bombPower > 0 ? c.mainValue > prevTrick.mainValue : c.type === prevTrick.type && c.mainValue > prevTrick.mainValue))) ?? combos[0];
    if (matched) {
      playedCards.push({
        player: entry.seat,
        move: ourComboToLindenMove(matched, level),
        led,
      });
      prevTrick = matched;
    }
    consecutivePasses = 0;
  }

  // If current tableCombo is null, passes = 0 (new lead)
  const passes = state.tableCombo === null ? 0 : consecutivePasses;
  const trick =
    state.tableCombo !== null && state.tableComboSeat !== null
      ? {
          player: state.tableComboSeat,
          move: ourComboToLindenMove(state.tableCombo, level),
        }
      : null;

  // Public tribute records (hide other players' private return-tribute card faces!)
  const tributes: LindenGameView['tributes'] = [];
  for (const tr of state.tributeTransfers ?? []) {
    if (tr.kind === 'tribute') {
      tributes.push({
        kind: 'pay',
        from: tr.giverSeat,
        to: tr.receiverSeat,
        card: toLindenCard(tr.card),
      });
    } else if (tr.kind === 'return_tribute' && (tr.giverSeat === seat || tr.receiverSeat === seat)) {
      tributes.push({
        kind: 'return',
        from: tr.giverSeat,
        to: tr.receiverSeat,
        card: toLindenCard(tr.card),
      });
    }
  }

  const view: LindenGameView = {
    phase: 'playing',
    level,
    levels: [state.teamLevels[0], state.teamLevels[1]],
    declarer: state.bankerTeam,
    turn: seat,
    hands,
    trick,
    passes,
    order: state.finishOrder.slice(),
    playedCards,
    tributes,
  };
  return { view, lindenIdToOurId };
}

function mapLindenChoiceToLegalMove(
  chosen: LindenMove | null,
  legalMoves: GameMove[],
  lindenIdToOurId: Map<string, string>,
  level: Rank,
): GameMove {
  if (!chosen) {
    return findPassMove(legalMoves) ?? legalMoves[0];
  }
  const ourIds = chosen.cards
    .map((c) => lindenIdToOurId.get(c.id))
    .filter((id): id is string => id !== undefined);
  const ourType = lindenTypeToOurs(chosen.type);
  const ourMain = lindenMoveToOurMainValue(chosen, level);

  const exact = matchCardsToLegalMove(legalMoves, ourIds, ourType, ourMain);
  if (exact) return exact;

  // Fallback when duplicate deck copy differs
  const faceSig = faceSignature(
    chosen.cards.map((c) => ({
      id: c.id,
      deckIndex: 0,
      suit:
        c.s === '♠'
          ? 'spade'
          : c.s === '♥'
            ? 'heart'
            : c.s === '♣'
              ? 'club'
              : c.s === '♦'
                ? 'diamond'
                : 'joker',
      rank: c.r as Rank,
    })),
  );
  const byCombo = matchComboToLegalMove(legalMoves, ourType, ourMain, chosen.cards.length, faceSig);
  if (byCombo) return byCombo;

  return legalMoves[0];
}

function chooseLindenTributeMove(state: GuandanState, seat: number, legalMoves: GameMove[]): GameMove {
  const task = state.tributeTasks[0];
  if (task?.stage === 'return') {
    const lindenIdToOurId = new Map<string, string>();
    const hand = state.hands[seat].map((c) => {
      const lc = toLindenCard(c);
      lindenIdToOurId.set(lc.id, c.id);
      return lc;
    });
    const receivedId = task.tributedCard ? toLindenCard(task.tributedCard).id : null;
    const picked = chooseTributeReturn(hand, receivedId, state.currentLevel);
    const ourId = lindenIdToOurId.get(picked.id);
    if (ourId) {
      const found = legalMoves.find((m) => m.cards?.[0]?.id === ourId);
      if (found) return found;
    }
  }
  return chooseSmartTributeMove(state, seat, legalMoves);
}

// ---------- Cached Refined, DMC, and WASM DeepSearch runtimes ----------

let refinedRuntime: unknown | undefined;
function getRefinedRuntime(): unknown {
  if (!refinedRuntime) {
    refinedRuntime = readRefined(refinedWeightsData);
  }
  return refinedRuntime;
}

let dmcNet: unknown | undefined;
export async function preloadLindenDMC(): Promise<void> {
  if (dmcNet) return;
  const json = await loadModelJson(DMC_MODEL_PATH);
  dmcNet = loadNet(json);
}

// ---------- WASM DeepSearch Kernel (55 KB MIT rollout.wasm + 49 KB linden-deep.json) ----------

interface DeepJson {
  weights: Record<string, number>;
  netB64: string;
  netLen: number;
}

const MAX_WORLDS = 4096;
const MAX_CANDIDATES = 64;
const KINDS = 54;
const WASM_TYPE: Record<string, number> = {
  Single: 0,
  Pair: 1,
  Triple: 2,
  'Full house': 3,
  Straight: 5,
  'Straight flush': 6,
  Tube: 7,
  Plate: 8,
  'Four-joker bomb': 9,
};
const wasmTypeOf = (m: LindenMove | null | undefined) => (m ? (WASM_TYPE[m.type] ?? 4) : 255);

const EXTRA_WEIGHTS: Record<string, number> = {
  lowSingle: 0, dangerAt: 6, leadBossEarly: 0, passLast: 0, passCards: 0, passPartner: 0,
  followHigh: 0, followBombRest: 0, overPartner: 1e6, overPartnerHeight: 0, overPartnerBomb: 0,
  lowPair: 0, lowTriple: 0, bombSize: 0, ctrlLevel: 0, ctrlSmall: 0, ctrlBig: 0, runStraight: 0, runTube: 0, runPlate: 0,
  leadSingle: 0, leadPair: 0, leadTriple: 0, leadFull: 0, leadStraight: 0, leadTube: 0, leadPlate: 0,
  leadHeightLate: 0, followHeightLate: 0, bombLength: 0, bombHeight: 0, bombTrick: 0, bombPlan: 0,
  passHeight: 0, passNear: 0, passPartnerNear: 0,
  ctrlTop: 0, leadLast: 0, leadLastBoss: 0, leadTwoBoss: 0, followLast: 0, followLastBoss: 0, followTwoBoss: 0,
  passLastPlay: 0, leadNear: 0, followNear: 0,
};
const BASE_WEIGHTS: Record<string, number> = { ...DEFAULT_WEIGHTS, ...EXTRA_WEIGHTS };
const WEIGHT_KEYS = Object.keys(BASE_WEIGHTS);
const EVEN_PROBS = Array.from({ length: KINDS }, () => [1, 1, 1, 2, 2, 2]);
const LEVEL_UTILITY = [-3, -2, -1, 0, 1, 2, 3];

interface RolloutWasmExports {
  memory: WebAssembly.Memory;
  p_given(): number;
  p_weights(): number;
  p_probs(): number;
  p_hidden(): number;
  p_forced(): number;
  p_allowed(): number;
  p_room(): number;
  p_rel(): number;
  p_cand(): number;
  p_info(): number;
  p_ev_seat(): number;
  p_ev_trick(): number;
  p_ev_move(): number;
  p_ev_cards(): number;
  p_planned(): number;
  p_liked_index(): number;
  p_liked_score(): number;
  p_results(): number;
  p_net(): number;
  net_size(): number;
  init(level: number): void;
  position(
    turn: number,
    tType: number,
    tVal: number,
    tBomb: number,
    tPlayer: number,
    passes: number,
    ordLen: number,
    o0: number,
    o1: number,
    o2: number,
  ): void;
  pick(): number;
  options(): number;
  n_liked(): number;
  remember(len: number): void;
  infer(from: number, worlds: number, seed: number, heat: number, doubt: number, least: number): number;
  use_inferred(flag: number): void;
  search(from: number, to: number, lo: number, hi: number, seed: number): void;
}

interface RolloutKernel {
  x: RolloutWasmExports;
  given: Uint8Array;
  weights: Float64Array;
  probs: Float64Array;
  hidden: Uint8Array;
  forced: Uint8Array;
  allowed: Uint8Array;
  room: Uint8Array;
  rel: Uint8Array;
  cards: Uint8Array;
  info: Uint8Array;
  evSeat: Uint8Array;
  evTrick: Uint8Array;
  evMove: Uint8Array;
  evCards: Uint8Array;
  planned: Float64Array;
  likedIndex: Int32Array;
  likedScore: Float64Array;
  results: Int8Array;
  level: number;
}

let cachedKernel: RolloutKernel | undefined;

function buildRolloutKernel(wasmBuf: ArrayBuffer, deep: DeepJson): RolloutKernel {
  const mod = new WebAssembly.Module(wasmBuf);
  const inst = new WebAssembly.Instance(mod);
  const x = inst.exports as unknown as RolloutWasmExports;
  const bytes = (at: number, n: number) => new Uint8Array(x.memory.buffer, at, n);
  const doubles = (at: number, n: number) => new Float64Array(x.memory.buffer, at, n);

  const SIZE = WEIGHT_KEYS.length + 1;
  const weights = doubles(x.p_weights(), 2 * SIZE);
  WEIGHT_KEYS.forEach((k, i) => {
    const val = deep.weights[k] ?? BASE_WEIGHTS[k];
    weights[i] = val;
    weights[SIZE + i] = val;
  });

  const netSize = x.net_size();
  const nets = new Float32Array(x.memory.buffer, x.p_net(), 2 * netSize);
  const bin = atob(deep.netB64);
  const rawBytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) rawBytes[i] = bin.charCodeAt(i);
  const refFloats = new Float32Array(rawBytes.buffer);
  if (refFloats.length === netSize) {
    nets.set(refFloats, 0);
    nets.set(refFloats, netSize);
  }

  return {
    x,
    given: bytes(x.p_given(), 4 * KINDS),
    weights,
    probs: doubles(x.p_probs(), KINDS * 6),
    hidden: bytes(x.p_hidden(), KINDS),
    forced: bytes(x.p_forced(), KINDS * 3),
    allowed: bytes(x.p_allowed(), KINDS * 3),
    room: bytes(x.p_room(), 3),
    rel: bytes(x.p_rel(), 3),
    cards: bytes(x.p_cand(), MAX_CANDIDATES * KINDS),
    info: bytes(x.p_info(), MAX_CANDIDATES * 4),
    evSeat: bytes(x.p_ev_seat(), 256),
    evTrick: bytes(x.p_ev_trick(), 1024),
    evMove: bytes(x.p_ev_move(), 1024),
    evCards: bytes(x.p_ev_cards(), 256 * KINDS),
    planned: doubles(x.p_planned(), 1024),
    likedIndex: new Int32Array(x.memory.buffer, x.p_liked_index(), 25),
    likedScore: doubles(x.p_liked_score(), 25),
    results: new Int8Array(x.memory.buffer, x.p_results(), MAX_CANDIDATES * MAX_WORLDS),
    level: 0,
  };
}

export async function preloadLindenDeepSearch(): Promise<void> {
  if (cachedKernel) return;
  const [wasmBuf, deep] = await Promise.all([
    loadModelBuffer(ROLLOUT_WASM_PATH),
    loadModelJson<DeepJson>(DEEP_MODEL_PATH),
  ]);
  cachedKernel = buildRolloutKernel(wasmBuf, deep);
}

function ensureKernelSync(): RolloutKernel | undefined {
  if (cachedKernel) return cachedKernel;
  const wasmBuf = getCachedModelBuffer(ROLLOUT_WASM_PATH);
  const deep = getCachedModelJson<DeepJson>(DEEP_MODEL_PATH);
  if (!wasmBuf || !deep) return undefined;
  cachedKernel = buildRolloutKernel(wasmBuf, deep);
  return cachedKernel;
}

function buildWasmEvents(g: LindenGameView) {
  const plays = g.playedCards;
  const last = [-1, -1, -1, -1];
  plays.forEach((e, i) => (last[e.player] = i));
  const order = g.order;
  const outAfter = (s: number, i: number) => order.includes(s) && last[s] <= i;
  const list: Array<{ player: number; move: LindenMove | null; trick: { player: number; move: LindenMove } | null }> = [];
  let trick: { player: number; move: LindenMove } | null = null;

  plays.forEach((e, i) => {
    list.push({ player: e.player, move: e.move, trick });
    trick = { player: e.player, move: e.move };
    const next = plays[i + 1]?.player;
    const closed =
      next === undefined
        ? !g.trick
        : next === e.player || (outAfter(e.player, i) && next === (e.player + 2) % 4);
    const stop = closed ? -1 : (next ?? g.turn);
    for (let k = 1; k <= 3; k++) {
      const s = (e.player + k) % 4;
      if (s === stop) break;
      if (!outAfter(s, i)) list.push({ player: s, move: null, trick });
    }
    if (closed) trick = null;
  });
  return list;
}

function runLindenDeepSearch(
  k: RolloutKernel,
  g: LindenGameView,
  p: number,
  rng: () => number,
  worlds: number,
  first: number,
  deals: number,
  maxCandidates: number,
): { move: LindenMove | null; score: number } {
  const hand = g.hands[p];
  const options = lindenMoves(hand, g.level, g.trick?.move) as LindenMove[];
  if (!options.length) return { move: null, score: 0 };
  const finish = options.find((m) => m.cards.length === hand.length);
  if (finish) return { move: finish, score: 3 };

  if (g.level !== k.level) k.x.init((k.level = g.level));
  k.given.fill(0);
  for (const c of hand) k.given[p * KINDS + lindenKindOf(c)]++;
  const t = g.trick;
  const o = g.order;
  k.x.position(
    g.turn,
    wasmTypeOf(t?.move),
    t?.move.value ?? 0,
    t?.move.bomb ?? 0,
    t?.player ?? 0,
    g.passes,
    o.length,
    o[0] ?? 0,
    o[1] ?? 0,
    o[2] ?? 0,
  );

  // History events for refiner & inference
  const past = buildWasmEvents(g).slice(-256);
  k.evCards.fill(0, 0, past.length * KINDS);
  past.forEach((e, i) => {
    const tr = e.trick;
    k.evSeat[i] = e.player;
    k.evTrick.set([wasmTypeOf(tr?.move), tr?.move.value ?? 0, tr?.move.bomb ?? 0, tr?.player ?? 0], 4 * i);
    k.evMove.set([wasmTypeOf(e.move), e.move?.value ?? 0, 0, 0], 4 * i);
    e.move?.cards.forEach((c) => k.evCards[i * KINDS + lindenKindOf(c)]++);
  });
  k.x.remember(past.length);

  // Public belief constraints (strictly zero-peeking!)
  const relSeats = [(p + 2) % 4, (p + 1) % 4, (p + 3) % 4];
  const unseen = unseenCards(g, p) as LindenCard[];
  const hiddenByKind = new Uint8Array(KINDS);
  for (const c of unseen) hiddenByKind[lindenKindOf(c)]++;

  // Known tribute holdings (only public tribute + own return)
  const held = [new Uint8Array(KINDS), new Uint8Array(KINDS), new Uint8Array(KINDS), new Uint8Array(KINDS)];
  for (const tr of g.tributes) {
    if ((tr.kind !== 'pay' && tr.kind !== 'return') || !tr.card || tr.to === undefined) continue;
    const ki = lindenKindOf(tr.card);
    if (held[tr.from][ki] > 0) held[tr.from][ki]--;
    held[tr.to][ki]++;
  }
  for (const e of g.playedCards) {
    for (const c of e.move.cards) {
      const ki = lindenKindOf(c);
      if (held[e.player][ki] > 0) held[e.player][ki]--;
    }
  }

  for (let i = 0; i < KINDS; i++) {
    k.hidden[i] = hiddenByKind[i];
    const f = [held[relSeats[0]][i], held[relSeats[1]][i], held[relSeats[2]][i]];
    let extra = f[0] + f[1] + f[2] - hiddenByKind[i];
    for (let j = 2; extra > 0 && j >= 0; j--) {
      const cut = Math.min(f[j], extra);
      f[j] -= cut;
      extra -= cut;
    }
    for (let j = 0; j < 3; j++) {
      k.forced[3 * i + j] = f[j];
      k.allowed[3 * i + j] = 1;
    }
    for (let j = 0; j < 6; j++) k.probs[6 * i + j] = EVEN_PROBS[i][j];
  }
  // Tribute-top constraint: payer cannot hold higher non-wild card than their tribute
  for (const tr of g.tributes) {
    if (tr.kind !== 'pay' || !tr.card) continue;
    const relIdx = relSeats.indexOf(tr.from);
    if (relIdx < 0) continue;
    const topStr = lindenStrength(tr.card.r, g.level);
    for (let ki = 0; ki < KINDS; ki++) {
      const r = ki < 52 ? 2 + (ki >> 2) : ki - 37;
      const isWild = ki < 52 && r === g.level && LINDEN_SUITS[ki % 4] === '♥';
      if (!isWild && (lindenStrength(r, g.level) > topStr || ki === 53)) {
        k.allowed[3 * ki + relIdx] = 0;
      }
    }
  }
  k.room.set(relSeats.map((q) => g.hands[q].length));
  k.rel.set(relSeats);

  // Pick base choice + liked shortlist from WASM refined network
  const pickIdx = k.x.pick();
  const nOptions = k.x.options();
  const nLiked = k.x.n_liked();
  if (nOptions !== options.length) {
    // Fallback cleanly to JS refined if rare edge case differs
    return { move: chooseRefined(getRefinedRuntime(), g, p), score: 0 };
  }
  const own = pickIdx < 0 ? null : options[pickIdx];
  const liked: Array<{ index: number; score: number }> = [];
  for (let i = 0; i < nLiked; i++) {
    liked.push({ index: k.likedIndex[i], score: k.likedScore[i] });
  }
  liked.sort((a, b) => b.score - a.score);

  const list: Array<LindenMove | null> = [own];
  const orderIndices = liked.length
    ? liked.map((x) => x.index)
    : Array.from({ length: nOptions }, (_, i) => i).sort(
        (a, b) => k.planned[a] - k.planned[b] || a - b,
      );
  if (!liked.length && g.trick && own) list.push(null);
  for (const idx of orderIndices) {
    if (list.length >= Math.min(maxCandidates + 1, MAX_CANDIDATES)) break;
    if (idx !== pickIdx) list.push(idx < 0 ? null : options[idx]);
  }
  if (list.length <= 1 || worlds <= 0) {
    return { move: own, score: liked[0]?.score ?? 0 };
  }

  // Upload candidates
  k.cards.fill(0, 0, list.length * KINDS);
  list.forEach((m, i) => {
    m?.cards.forEach((c) => k.cards[i * KINDS + lindenKindOf(c)]++);
    k.info.set([wasmTypeOf(m), m?.value ?? 0, m?.bomb ?? 0, m?.cards.length ?? 0], 4 * i);
  });

  const seed = Math.floor(rng() * 0x7fffffff) | 1;
  if (deals > 0 && past.length > 0) {
    k.x.use_inferred(1);
    k.x.infer(deals, worlds, seed, 10, 0.1, Math.min(worlds, 64));
  } else {
    k.x.use_inferred(0);
  }

  // Sequential Halving rollouts in WASM
  const sums = new Float64Array(list.length);
  let alive = list.map((_, i) => i);
  let from = 0;
  let to = Math.min(first, worlds);
  for (;;) {
    let lo = 0;
    let hi = 0;
    for (const c of alive) {
      if (c < 32) lo |= 1 << c;
      else hi |= 1 << (c - 32);
    }
    k.x.search(from, to, lo, hi, seed);
    for (const c of alive) {
      for (let w = from; w < to; w++) {
        sums[c] += LEVEL_UTILITY[k.results[c * MAX_WORLDS + w] + 3];
      }
    }
    if (to >= worlds) break;
    alive.sort((a, b) => sums[b] - sums[a]);
    const keep = Math.max(2, alive.length >> 1);
    alive = alive.filter((c, i) => i < keep || c === 0);
    from = to;
    to = Math.min(worlds, to * 2);
  }

  let best = alive[0];
  for (const c of alive) if (sums[c] > sums[best]) best = c;
  // Statistical significance guard vs refined base pick (matches upstream z = 1.8)
  if (best !== 0) {
    let sq = 0;
    for (let w = 0; w < to; w++) {
      const diff =
        LEVEL_UTILITY[k.results[best * MAX_WORLDS + w] + 3] -
        LEVEL_UTILITY[k.results[w] + 3];
      sq += diff * diff;
    }
    const mean = (sums[best] - sums[0]) / to;
    const se = Math.sqrt(Math.max(0, sq / to - mean * mean) / Math.max(1, to - 1));
    if (mean <= 1.8 * se) best = 0;
  }

  return { move: list[best], score: sums[best] / Math.max(1, to) };
}

export type LindenVariant =
  | 'normal'
  | 'hard'
  | 'expert'
  | 'tuned'
  | 'dmc'
  | 'refined'
  | 'deepsearch';

export function createLindenBot(variant: LindenVariant): GameBot<GuandanState> {
  return {
    id: `gd-linden-${variant}`,
    preload:
      variant === 'dmc'
        ? preloadLindenDMC
        : variant === 'deepsearch'
          ? preloadLindenDeepSearch
          : undefined,
    chooseMove(
      state: GuandanState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (state.phase === 'tribute') {
        return { move: chooseLindenTributeMove(state, seat, legalMoves) };
      }
      if (legalMoves.length <= 1) {
        return { move: legalMoves[0], score: 0 };
      }

      const { view, lindenIdToOurId } = buildLindenView(state, seat);
      let chosen: LindenMove | null = null;
      let score = 0;

      if (variant === 'normal' || variant === 'hard') {
        chosen = chooseAI(view, seat, variant, rng);
      } else if (variant === 'expert') {
        chosen = chooseExpert(view, seat);
      } else if (variant === 'tuned') {
        chosen = chooseTuned(getRefinedRuntime(), view, seat);
      } else if (variant === 'dmc') {
        if (!dmcNet) {
          const json = getCachedModelJson(DMC_MODEL_PATH);
          if (!json) throw new Error('Linden DMC weights not preloaded');
          dmcNet = loadNet(json);
        }
        chosen = chooseNeural(dmcNet, view, seat);
      } else if (variant === 'refined') {
        chosen = chooseRefined(getRefinedRuntime(), view, seat);
      } else if (variant === 'deepsearch') {
        const k = ensureKernelSync();
        if (!k) throw new Error('Linden DeepSearch WASM not preloaded');
        // Fast browser-tuned Sequential-Halving PIMC: 32 worlds, 8 first, 128 inferred deals, 10 candidates (~25-40ms/move)
        const res = runLindenDeepSearch(k, view, seat, rng, 32, 8, 128, 10);
        chosen = res.move;
        score = res.score;
      }

      const move = mapLindenChoiceToLegalMove(chosen, legalMoves, lindenIdToOurId, state.currentLevel);
      const winProb = variant === 'deepsearch' ? 1 / (1 + Math.exp(-score * 0.9)) : undefined;
      return { move, score, winProb };
    },
  };
}

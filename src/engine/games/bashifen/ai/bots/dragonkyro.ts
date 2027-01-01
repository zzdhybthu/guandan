/**
 * Strictly fair (zero-peeking) adapter for DragonKyro/tractor (`src/ai/nn/`, Seat-MLP v4 update 2000).
 * Source: https://github.com/DragonKyro/tractor
 *
 * Weights quantized per-row INT8 to `public/models/bashifen/dragonkyro-v4.bin` (1.38 MB, `DKT1`).
 * Runs DragonKyro's exact `encodeObservation` (725 + 12x788 dims), `nextStep` candidate generator
 * (123-dim candidate features), and `TractorPolicyNet` (`seat [128,64] -> trunk [512,512,256] ->
 * cand [128,128] -> joint 256 -> score 1`) for both burying (8 sequential steps) and play!
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { getCachedModelBuffer, loadModelBuffer } from '../../../../ai/modelLoader';
import type { GameMove } from '../../../../core/registry';
import type { Card as OurCard, Rank as OurRank, Suit as OurSuit } from '../../../../core/types';
import {
  analyzeBashifenPlay,
  determineBashifenTrickWinner,
  getCardPoints,
  getEffectiveSuit,
} from '../../rules';
import type { BashifenState } from '../../types';
import {
  BIG_JOKER,
  RANKS,
  SMALL_JOKER,
  type Card as DkCard,
  type Level as DkLevel,
  type Suit as DkSuit,
} from '../third-party/dragonkyro/game/cards';
import { defaultConfig, resolveRules } from '../third-party/dragonkyro/game/config';
import { formatFromCards, type TractorRequirements } from '../third-party/dragonkyro/game/format';
import type { TrickState } from '../third-party/dragonkyro/game/trick';
import type { Trump } from '../third-party/dragonkyro/game/trump';
import type { CompletedTrick } from '../third-party/dragonkyro/game/types';
import type { Observation } from '../third-party/dragonkyro/ai/observation';
import { applyDraft, emptyDraft, nextStep } from '../third-party/dragonkyro/ai/nn/decision';
import { encodeObservation } from '../third-party/dragonkyro/ai/nn/encode';
import { TractorPolicyNet, type TractorPolicyFile } from '../third-party/dragonkyro/ai/nn/runtime';
import { buildLegalBashifenMove } from './common';

const MODEL_PATH = 'models/bashifen/dragonkyro-v4.bin';

const DUMMY_SEATS = [
  { id: 's0', name: 'S0', color: '#e11d48', isAI: true, isLocal: false },
  { id: 's1', name: 'S1', color: '#2563eb', isAI: true, isLocal: false },
  { id: 's2', name: 'S2', color: '#16a34a', isAI: true, isLocal: false },
  { id: 's3', name: 'S3', color: '#ca8a04', isAI: true, isLocal: false },
];

const DK_CONFIG = {
  ...defaultConfig(4),
  gameMode: 'tractor' as const,
  numDecks: 2,
  kittySize: 8,
  biddingStyle: 'turns' as const,
  throwPenalty: 'tenPointsPerAttempt' as const,
};

const DK_RULES = resolveRules(DK_CONFIG, DUMMY_SEATS);
const DK_TRACTOR_REQ: TractorRequirements = {
  minCount: DK_CONFIG.tractorMinCount,
  minLength: DK_CONFIG.tractorMinLength,
};

let cachedNet: TractorPolicyNet | null = null;
let loadingPromise: Promise<TractorPolicyNet> | null = null;

/** Decode compact `DKT1` binary back into a `TractorPolicyFile` (base64 f32 tensors for exact runtime reuse). */
function decodeDkt1ToPolicyNet(ab: ArrayBuffer): TractorPolicyNet {
  const dv = new DataView(ab);
  if (
    dv.getUint8(0) !== 68 ||
    dv.getUint8(1) !== 75 ||
    dv.getUint8(2) !== 84 ||
    dv.getUint8(3) !== 49
  ) {
    throw new Error('Invalid DKT1 DragonKyro model header');
  }
  const headerLen = dv.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 8, headerLen))) as {
    meta: Omit<TractorPolicyFile, 'tensors'>;
    tensors: Array<{ name: string; shape: number[]; q: boolean }>;
  };

  let off = 8 + headerLen;
  const tensors: TractorPolicyFile['tensors'] = {};

  for (const spec of header.tensors) {
    const size = spec.shape.reduce((a, b) => a * b, 1);
    let f32: Float32Array;
    if (spec.q) {
      const rows = spec.shape[0];
      const cols = spec.shape[1];
      const scales = new Float32Array(rows);
      for (let r = 0; r < rows; r++) {
        scales[r] = dv.getFloat32(off + r * 4, true);
      }
      off += rows * 4;
      const q = new Int8Array(ab, off, rows * cols);
      off += rows * cols;
      f32 = new Float32Array(size);
      for (let r = 0; r < rows; r++) {
        const sc = scales[r];
        const base = r * cols;
        for (let c = 0; c < cols; c++) {
          f32[base + c] = q[base + c] * sc;
        }
      }
    } else {
      f32 = new Float32Array(size);
      for (let i = 0; i < size; i++) {
        f32[i] = dv.getFloat32(off + i * 4, true);
      }
      off += size * 4;
    }

    const bytes = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
    let b64: string;
    if (typeof Buffer !== 'undefined') {
      b64 = Buffer.from(bytes).toString('base64');
    } else {
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      b64 = btoa(bin);
    }
    tensors[spec.name] = { shape: spec.shape, data: b64, dtype: 'f32' };
  }

  return new TractorPolicyNet({
    ...header.meta,
    tensors,
  });
}

async function ensureNet(): Promise<TractorPolicyNet> {
  if (cachedNet) return cachedNet;
  if (!loadingPromise) {
    loadingPromise = loadModelBuffer(MODEL_PATH).then((ab) => {
      cachedNet = decodeDkt1ToPolicyNet(ab);
      return cachedNet;
    });
  }
  return loadingPromise;
}

function ensureNetSync(): TractorPolicyNet {
  if (cachedNet) return cachedNet;
  const ab = getCachedModelBuffer(MODEL_PATH);
  if (!ab) throw new Error('DragonKyro v4 policy not preloaded');
  cachedNet = decodeDkt1ToPolicyNet(ab);
  return cachedNet;
}

const SUIT_TO_DK: Record<OurSuit, DkSuit | null> = {
  spade: 'S',
  heart: 'H',
  diamond: 'D',
  club: 'C',
  joker: null,
};

function toDkLevel(rank: OurRank): DkLevel {
  return RANKS[Math.max(0, Math.min(12, rank - 2))]!;
}

function toDkCard(c: OurCard): DkCard {
  if (c.rank === 15) return SMALL_JOKER;
  if (c.rank === 16) return BIG_JOKER;
  return RANKS[c.rank - 2]! + SUIT_TO_DK[c.suit]!;
}

function toDkTrump(level: OurRank, trumpSuit: OurSuit | null): Trump {
  const number = RANKS[Math.max(0, Math.min(12, level - 2))]!;
  if (!trumpSuit || trumpSuit === 'joker') {
    return { kind: 'noTrump', number };
  }
  return { kind: 'standard', suit: SUIT_TO_DK[trumpSuit]!, number };
}

function matchDkCardsToOurs(dkCards: readonly DkCard[], hand: readonly OurCard[]): OurCard[] {
  const used = new Set<string>();
  const out: OurCard[] = [];
  for (const dc of dkCards) {
    const found = hand.find((c) => !used.has(c.id) && toDkCard(c) === dc);
    if (found) {
      used.add(found.id);
      out.push(found);
    }
  }
  return out;
}

function buildDkObservation(state: BashifenState, seat: number): Observation {
  const trump = toDkTrump(state.currentLevel, state.trumpSuit);
  const landlord = state.bankerSeat;
  const landlordTeam = [landlord, (landlord + 2) % 4];
  const isLandlord = seat === landlord;
  const levels: DkLevel[] = [
    toDkLevel(state.teamLevels[0]),
    toDkLevel(state.teamLevels[1]),
    toDkLevel(state.teamLevels[0]),
    toDkLevel(state.teamLevels[1]),
  ];

  // Reconstruct strictly public completed tricks & captured points per seat
  const playEvents = state.history.filter((e) => e.actionType === 'play' && e.cards.length > 0);
  const completedLen = Math.max(0, playEvents.length - state.currentTrick.length);
  const tricks: CompletedTrick[] = [];
  const capturedPoints = [0, 0, 0, 0];

  for (let i = 0; i + 4 <= completedLen; i += 4) {
    const slice = playEvents.slice(i, i + 4);
    const leader = slice[0].seat;
    const plays = slice.map((e) => ({
      seat: e.seat,
      cards: e.cards.map(toDkCard),
      badThrowCards: [] as DkCard[],
      betterPlayer: null as number | null,
    }));
    const leadFmt = formatFromCards(trump, DK_TRACTOR_REQ, plays[0].cards);

    // Determine exact trick winner from our authoritative rules
    let pts = 0;
    const leadEs = getEffectiveSuit(slice[0].cards[0], state.currentLevel, state.trumpSuit);
    const tpSim = slice.map((e, idx) => {
      for (const c of e.cards) pts += getCardPoints(c);
      const an = analyzeBashifenPlay(e.cards, state.currentLevel, state.trumpSuit);
      return {
        seat: e.seat,
        cards: e.cards,
        analysis: an,
        isRuff: idx > 0 && leadEs !== 'trump' && an.effectiveSuit === 'trump',
      };
    });
    const winSeat = tpSim[determineBashifenTrickWinner(tpSim)].seat;
    capturedPoints[winSeat] += pts;
    tricks.push({
      leader,
      suit: leadFmt.suit,
      plays,
      winner: winSeat,
      points: pts,
    });
  }

  let trick: TrickState | null = null;
  if (state.phase === 'playing') {
    const leader = state.currentTrick.length > 0 ? state.currentTrick[0].seat : state.trickLeaderSeat;
    const order = [0, 1, 2, 3].map((k) => (leader + k) % 4);
    const plays = state.currentTrick.map((p) => ({
      seat: p.seat,
      cards: p.cards.map(toDkCard),
      badThrowCards: [] as DkCard[],
      betterPlayer: null as number | null,
    }));
    const format = plays.length > 0 ? formatFromCards(trump, DK_TRACTOR_REQ, plays[0].cards) : null;
    const winner =
      state.currentTrick.length > 0
        ? state.currentTrick[determineBashifenTrickWinner(state.currentTrick)].seat
        : null;
    trick = { order, plays, format, winner };
  }

  const stage = state.phase === 'burying' ? 'exchange' : 'play';
  const hand = state.hands[seat].map(toDkCard);
  const handSizes = [
    state.hands[0].length,
    state.hands[1].length,
    state.hands[2].length,
    state.hands[3].length,
  ];
  const ownKitty = isLandlord && state.phase === 'playing' ? state.bottomCards.map(toDkCard) : null;

  return {
    seat,
    numPlayers: 4,
    config: DK_CONFIG,
    rules: DK_RULES,
    stage,
    roundNumber: Math.max(0, state.roundNumber - 1),
    hand,
    handSizes,
    levels,
    landlord,
    landlordToBe: landlord,
    bidLevel: toDkLevel(state.currentLevel),
    trump,
    bids: [],
    autobid: null,
    revealedKitty: [],
    deckRemaining: 0,
    kittySize: 8,
    kitty: ownKitty,
    dealtKitty: ownKitty,
    friends: [],
    landlordTeam,
    trick,
    tricks,
    capturedPoints,
    penalties: [0, 0, 0, 0],
    removed: [],
    bidDone: [0, 1, 2, 3],
    dealer: landlord,
    bidTurn: null,
    passes: 0,
    active: seat,
    can: {
      bid: [],
      pass: false,
      pickUp: false,
      revealKitty: false,
      redeal: false,
      exchange: stage === 'exchange' && isLandlord,
      play: stage === 'play',
    },
  };
}

export function createDragonKyroBot(): GameBot<BashifenState> {
  return {
    id: 'bf-dragonkyro-rl',
    async preload(): Promise<void> {
      await ensureNet();
    },
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1 && state.phase === 'playing') {
        return { move: legalMoves[0], score: 0 };
      }

      const net = ensureNetSync();
      const obs0 = buildDkObservation(state, seat);

      try {
        const draft = emptyDraft();
        let topLogit = 0;
        let topCandidates: Array<{ label: string; score: number }> | undefined;

        for (let part = 0; part < 16; part++) {
          const step = nextStep(obs0, draft);
          if (!step) break;
          if ('forced' in step) {
            if (step.forced.type === 'exchange') {
              const ours = matchDkCardsToOurs(step.forced.bury, state.hands[seat]);
              return { move: buildLegalBashifenMove(state, seat, ours, legalMoves), score: topLogit };
            }
            if (step.forced.type === 'play') {
              const ours = matchDkCardsToOurs(step.forced.cards, state.hands[seat]);
              return { move: buildLegalBashifenMove(state, seat, ours, legalMoves), score: topLogit };
            }
            break;
          }

          const d = step.decision;
          const vec = encodeObservation(applyDraft(obs0, draft));
          const logits = net.logits(
            vec,
            d.candidates.map((c) => c.features),
          );
          let bestI = 0;
          for (let i = 1; i < logits.length; i++) {
            if (logits[i] > logits[bestI]) bestI = i;
          }
          topLogit = logits[bestI] ?? 0;

          const pick = d.candidates[bestI]!.pick;
          if ('action' in pick) {
            if (pick.action.type === 'play') {
              const ours = matchDkCardsToOurs(pick.action.cards, state.hands[seat]);
              const move = buildLegalBashifenMove(state, seat, ours, legalMoves);
              topCandidates = d.candidates
                .map((c, i) => ({
                  label:
                    'action' in c.pick && c.pick.action.type === 'play'
                      ? c.pick.action.cards.join(' ')
                      : move.label,
                  score: Number((logits[i] ?? 0).toFixed(2)),
                }))
                .sort((a, b) => b.score - a.score)
                .slice(0, 4);
              return { move, score: topLogit, topCandidates };
            }
            break;
          }
          if ('bury' in pick) {
            draft.buried.push(pick.bury);
          } else {
            break;
          }
        }

        if (state.phase === 'burying' && draft.buried.length === 8) {
          const ours = matchDkCardsToOurs(draft.buried, state.hands[seat]);
          return { move: buildLegalBashifenMove(state, seat, ours, legalMoves), score: topLogit };
        }
      } catch {
        // Fallback smoothly to first legal move on any rule-dialect edge case
      }

      return { move: legalMoves[0], score: 0 };
    },
  };
}

/**
 * Strictly fair (zero-peeking) adapter for JolinChenxx/tinglan-guandan:
 *  - `gd-tinglan-coach`: Coach v3.1 (0 KB, bit-packed exact global hand decomposition +
 *    Control-Surplus economics + 1/2/3-move forced-win chains + belief CRN + Alpha-Beta endgame)
 *  - `gd-tinglan-hyper`: GDHyper (577 KB INT8+F16 GDNet neural net + 434D state / 104D action +
 *    54D belief head + sequential-halving CRN search + native `gift` return-tribute optimizer).
 *
 * Source: https://github.com/JolinChenxx/tinglan-guandan (`index.html` + `nn_weights.json`)
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import { runtimeRandom } from '../../../../core/random';
import { getCachedModelJson, loadModelJson } from '../../../../ai/modelLoader';
import type { GameMove } from '../../../../core/registry';
import type { Card as OurCard } from '../../../../core/types';
import type { GuandanCombo, GuandanState } from '../../types';
import { Coach, GD, GDHyper } from '../third-party/tinglan/engine.js';
import {
  chooseSmartTributeMove,
  findPassMove,
  getPublicCounts,
  matchCardsToLegalMove,
  matchComboToLegalMove,
} from './common';

const WEIGHTS_PATH = 'models/guandan/tinglan-nn.json';

// tinglan card id encoding:
//   deck 0: 0..51 = (rank-2)*4 + suit (suit: 0=spade, 1=heart, 2=club, 3=diamond), 52=SJ, 53=BJ
//   deck 1: 54..107 = +54
const SUIT_IDX: Record<OurCard['suit'], number> = {
  spade: 0,
  heart: 1,
  club: 2,
  diamond: 3,
  joker: -1,
};

function toTinglanId(c: OurCard): number {
  const base = (c.deckIndex & 1) * 54;
  if (c.rank === 15) return base + 52;
  if (c.rank === 16) return base + 53;
  return base + (c.rank - 2) * 4 + SUIT_IDX[c.suit];
}

function mapTinglanType(t: string): GuandanCombo['type'] {
  switch (t) {
    case 'single':
      return 'single';
    case 'pair':
      return 'pair';
    case 'triple':
      return 'triple';
    case 'boat':
      return 'full_house';
    case 'run':
      return 'straight';
    case 'pairs':
      return 'plate';
    case 'steel':
      return 'tube';
    case 'flush':
      return 'straight_flush';
    case 'rocket':
      return 'four_kings';
    default:
      return 'bomb';
  }
}

interface TinglanMove {
  type: string;
  main: number;
  ids: number[];
  extra?: number;
  tier: number;
  value: number;
}

function identifyMove(cards: readonly OurCard[], level: number): TinglanMove | null {
  if (cards.length === 0) return null;
  const ids = cards.map(toTinglanId);
  const identified = GD.identify(ids, level) as TinglanMove[];
  return identified.length > 0 ? identified[0] : null;
}

function buildTinglanView(state: GuandanState, seat: number): {
  view: Record<string, unknown>;
  idMap: Map<number, string>;
} {
  const L = state.currentLevel;
  const idMap = new Map<number, string>();
  const handIds = state.hands[seat].map((c) => {
    const tid = toTinglanId(c);
    idMap.set(tid, c.id);
    return tid;
  });

  const sizes = getPublicCounts(state);
  const target = state.tableCombo ? identifyMove(state.tableCombo.cards, L) : null;
  const owner = state.tableComboSeat;

  // Compute current trick passes & strictly public play/pass log with exact trick counter `k` & `leader`
  const passed: number[] = [];
  const log: Array<{ p: number; m: TinglanMove | null; k: number; leader?: number }> = [];
  const simSizes = [27, 27, 27, 27];
  let lastPlayIdx = -1;
  let trickNum = 1;
  let curOwner: number | null = null;
  const trickPassed = new Set<number>();

  for (let i = 0; i < state.history.length; i++) {
    const ev = state.history[i];
    if (ev.actionType === 'play') {
      const m = identifyMove(ev.cards, L);
      simSizes[ev.seat] = Math.max(0, simSizes[ev.seat] - ev.cards.length);
      log.push({ p: ev.seat, m, k: trickNum });
      lastPlayIdx = log.length - 1;
      curOwner = ev.seat;
      trickPassed.clear();
    } else if (ev.actionType === 'pass') {
      const entry: { p: number; m: TinglanMove | null; k: number; leader?: number } = {
        p: ev.seat,
        m: null,
        k: trickNum,
      };
      trickPassed.add(ev.seat);
      // Detect end of trick when all remaining active seats other than curOwner have passed
      let othersActive = 0;
      for (let s = 0; s < 4; s++) {
        if (s !== curOwner && simSizes[s] > 0 && !trickPassed.has(s)) othersActive++;
      }
      if (curOwner !== null && othersActive === 0) {
        const nextLeader = simSizes[curOwner] > 0 ? curOwner : (curOwner + 2) % 4;
        entry.leader = nextLeader;
        trickNum++;
        curOwner = null;
        trickPassed.clear();
      }
      log.push(entry);
    }
  }
  if (target && lastPlayIdx >= 0) {
    for (let i = lastPlayIdx + 1; i < log.length; i++) {
      if (log[i].m === null && !passed.includes(log[i].p)) passed.push(log[i].p);
    }
  }

  // Strictly mask private return-tribute card faces from non-participants
  const exchange: Array<{ from: number; to: number; gift: number; back: number | null }> = [];
  for (const tr of state.tributeTransfers ?? []) {
    if (tr.kind === 'tribute') {
      exchange.push({
        from: tr.giverSeat,
        to: tr.receiverSeat,
        gift: toTinglanId(tr.card),
        back: null,
      });
    } else if (tr.kind === 'return_tribute') {
      const rec = exchange.find((e) => e.to === tr.giverSeat && e.from === tr.receiverSeat && e.back === null);
      const visible = tr.giverSeat === seat || tr.receiverSeat === seat;
      if (rec && visible) rec.back = toTinglanId(tr.card);
    }
  }

  const view = {
    p: seat,
    hand: handIds,
    L,
    levels: [state.teamLevels[0], state.teamLevels[1]],
    sizes: [sizes[0], sizes[1], sizes[2], sizes[3]],
    order: state.finishOrder.slice(),
    target,
    owner,
    passed,
    log,
    exchange,
    anti: false,
    opening: false,
    starter: state.starterSeat,
  };
  return { view, idMap };
}

let hyperLoaded = false;

async function ensureHyperWeights(): Promise<void> {
  if (hyperLoaded && GDHyper.isReady()) return;
  const json = await loadModelJson(WEIGHTS_PATH);
  GDHyper.setWeights(json);
  hyperLoaded = true;
}

function ensureHyperWeightsSync(): void {
  if (hyperLoaded && GDHyper.isReady()) return;
  const json = getCachedModelJson(WEIGHTS_PATH);
  if (!json) throw new Error('tinglan-nn.json not preloaded');
  GDHyper.setWeights(json);
  hyperLoaded = true;
}

export type TinglanVariant = 'coach' | 'nn' | 'hyper';

export function createTinglanBot(variant: TinglanVariant): GameBot<GuandanState> {
  const usesNN = variant === 'nn' || variant === 'hyper';
  return {
    id:
      variant === 'coach'
        ? 'gd-tinglan-coach'
        : variant === 'nn'
          ? 'gd-tinglan-nn'
          : 'gd-tinglan-hyper',
    async preload() {
      if (usesNN) {
        await ensureHyperWeights();
      }
    },
    chooseMove(
      state: GuandanState,
      seat: number,
      legalMoves: GameMove[],
      rng: () => number = runtimeRandom,
    ): BotChoice {
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const L = state.currentLevel;
      if (state.phase === 'tribute') {
        if (state.tributeTasks[0]?.stage === 'return') {
          const idMap = new Map<number, string>();
          const handIds = state.hands[seat].map((c) => {
            const tid = toTinglanId(c);
            idMap.set(tid, c.id);
            return tid;
          });
          const candIds = legalMoves
            .map((m) => (m.cards?.[0] ? toTinglanId(m.cards[0]) : -1))
            .filter((x) => x >= 0);
          if (usesNN) ensureHyperWeightsSync();
          const pickedTid = usesNN
            ? GDHyper.gift(handIds, L, candIds)
            : Coach.gift(handIds, L, candIds);
          const ourId = idMap.get(pickedTid);
          if (ourId) {
            const found = legalMoves.find((m) => m.cards?.[0]?.id === ourId);
            if (found) return { move: found, score: 0 };
          }
        }
        return { move: chooseSmartTributeMove(state, seat, legalMoves), score: 0 };
      }

      const hand = state.hands[seat];
      const finish = legalMoves.find((m) => m.type === 'play' && m.cards?.length === hand.length);
      if (finish) return { move: finish, score: 3000, winProb: 0.99 };

      const { view, idMap } = buildTinglanView(state, seat);
      let chosen: TinglanMove | null;
      let score = 0;

      if (usesNN) {
        ensureHyperWeightsSync();
        // skill=3 runs full GDNet neural + forced-win + 1-ply structure fast (~2-4ms/move);
        // skill=4 adds deterministic belief-world CRN + Alpha-Beta endgame search
        const res = GDHyper.ranked(view, variant === 'hyper' ? 4 : 3, rng);
        chosen = res?.ranked?.[0]?.m ?? null;
        score = res?.ranked?.[0]?.qCRN ?? res?.ranked?.[0]?.q ?? 0;
      } else {
        // Coach v3.1 skill=3 (fast hand-crafted Grandmaster w/ exact decomposition & forced-win chains)
        chosen = Coach.choose(view, 3, rng);
      }

      if (!chosen) {
        const pass = findPassMove(legalMoves);
        if (pass) return { move: pass, score };
      } else {
        const ourIds = chosen.ids
          .map((id) => idMap.get(id))
          .filter((x): x is string => x !== undefined);
        const preferredType = mapTinglanType(chosen.type);
        const exact = matchCardsToLegalMove(legalMoves, ourIds, preferredType);
        if (exact) return { move: exact, score };
        const byCombo = matchComboToLegalMove(
          legalMoves,
          preferredType,
          chosen.main,
          chosen.ids.length,
        );
        if (byCombo) return { move: byCombo, score };
      }

      return { move: legalMoves[0], score: 0 };
    },
  };
}

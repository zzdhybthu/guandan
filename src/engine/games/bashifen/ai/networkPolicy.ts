import type { Card } from '../../../core/types';
import type { GameMove } from '../../../core/registry';
import type { BashifenState } from '../types';
import { tractorWeights } from '#tractor-weights';
import { analyzeBashifenPlay, canRuffLead, isLegalBashifenFollow } from '../rules';
import { Actor, kernel, Network, viewState } from '../models/third-party/tractor-runtime.js';

const suits = { spade: 'S', heart: 'H', diamond: 'D', club: 'C', joker: 'X' };
const publicCard = (c: Card) => ({ suit: suits[c.suit], rank: c.rank });
const publicPlay = (p: { seat: number; cards: Card[] }) => ({ seat: p.seat, cards: p.cards.map(publicCard) });
const typeOf = (c: Card) => c.suit === 'joker' ? 52 + c.rank - 15 : 'SHDC'.indexOf(suits[c.suit]) * 13 + c.rank - 2;
let policy: Actor | undefined;

function loadNetwork() {
  if (policy) return policy;
  const model = tractorWeights();
  if (!model) return;
  const tensors = model.manifest.tensors;
  const weights = new Float32Array(tensors.reduce((n, t) => n + t.n, 0));
  for (const [i, part] of model.parts.entries()) {
    const { offset, shape } = tensors[i];
    if (part.bias) weights.set(part.bias, offset);
    else {
      const packed = atob(part.data!);
      for (let row = 0; row < shape[0]; row++) {
        const scale = part.scale![row], start = row * shape[1];
        for (let col = 0; col < shape[1]; col++) {
          const byte = packed.charCodeAt(start + col);
          weights[offset + start + col] = (byte < 128 ? byte : byte - 256) * scale;
        }
      }
    }
  }
  policy = new Actor(new Network(model.manifest, weights), kernel.makeRng(1));
  return policy;
}

type Advice = { score: (move: GameMove) => number | undefined; best?: GameMove };
const cache = new WeakMap<BashifenState, Advice | null>();
const keyOf = (cards: readonly Card[]) => cards.map(typeOf).sort((a, b) => a - b).join(',');

/** Rank the actor's own proposals using only its private hand and public play.
 * Reject a proposal if the local follow obligation differs from Shanghai rules. */
export function tractorNetworkAdvice(state: BashifenState, seat: number): Advice | undefined {
  if (state.phase !== 'playing' || state.currentTurnSeat !== seat) return;
  const prior = cache.get(state);
  if (prior !== undefined) return prior ?? undefined;
  const trick = state.currentTrick.map(publicPlay);
  const history = state.history.filter(p => p.actionType === 'play').map(publicPlay);
  if (history.length % 4 !== trick.length) return;
  const view = {
    seat, hand: state.hands[seat].map(publicCard), declSeat: state.bankerSeat,
    trump: { suit: state.trumpSuit && state.trumpSuit !== 'joker' ? suits[state.trumpSuit] : null, rank: state.currentLevel },
    history: history.slice(0, history.length - trick.length), buriedKnown: seat === state.bankerSeat ? state.bottomCards.map(publicCard) : []
  };
  const simulated = kernel.newState();
  if (viewState.rebuildFromView(simulated, view, trick, { rawLead: true }).skip) {
    cache.set(state, null);
    return;
  }
  // Candidate reduction in the upstream network can draw random subsets.
  // Use a public seed so the browser and every worker use the same root list.
  const actor = loadNetwork();
  if (!actor) return;
  actor.rng = kernel.makeRng(1 + state.turnCounter * 733 + seat);
  const chosen = actor.choose(simulated), count = actor.lastN, ranks = new Map<string, number>();
  const bestScore = count > 1 ? actor.sc[chosen] : 0;
  let best: GameMove | undefined;
  for (let i = 0; i < count; i++) {
    const p = kernel.pos[i], types = Array.from(actor.buf.subarray(p + 1, p + 1 + actor.buf[p])).sort((a, b) => a - b);
    ranks.set(types.join(','), count > 1 ? actor.sc[i] - bestScore : 0);
    if (i !== chosen) continue;
    const held = state.hands[seat].slice();
    const cards: Card[] = [];
    for (const type of types) {
      const index = held.findIndex(c => typeOf(c) === type);
      if (index < 0) break;
      cards.push(held.splice(index, 1)[0]);
    }
    if (cards.length !== types.length) continue;
    const analysis = analyzeBashifenPlay(cards, state.currentLevel, state.trumpSuit), lead = state.currentTrick[0]?.analysis;
    if (lead ? isLegalBashifenFollow(cards, state.hands[seat], lead, state.currentLevel, state.trumpSuit).legal : analysis.valid) {
      best = { type: 'play', seat, cards, label: analysis.label || '垫牌', meta: { analysis, isRuff: Boolean(lead && canRuffLead(analysis, lead)) } };
    }
  }
  const result = { score: (move: GameMove) => ranks.get(keyOf(move.cards!)), best };
  cache.set(state, result);
  return result;
}

export function includeNetworkProposal(state: BashifenState, seat: number, legal: GameMove[]) {
  if (state.hands[seat].length <= 5) return legal;
  const best = tractorNetworkAdvice(state, seat)?.best;
  if (!best) return legal;
  const key = keyOf(best.cards!);
  return legal.some(m => keyOf(m.cards!) === key) ? legal : [...legal, best];
}

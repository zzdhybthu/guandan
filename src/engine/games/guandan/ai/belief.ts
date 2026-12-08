import { getVisibleSeats } from '../../../core/memory';
import type { Card, VisionMode } from '../../../core/types';
import { humanFeatures, humanLogit } from './humanPolicy';
import { generateGuandanMoves } from '../moves';
import { analyzeGuandanCombo } from '../rules';
import type { GuandanState } from '../types';

/** Likelihood of a recent public pass in a proposed hidden deal. Reconstruct
 * each seat's hand at the pass from that deal and the intervening public
 * plays. The corpus policy conditions on the seat's own cards and public
 * counts. Ignore singles already used by the card-counting proposal. */
export function guandanPassLikelihood(st: GuandanState, observer: number, vision: VisionMode) {
  if (st.phase !== 'playing' || vision === 'all') return;
  const visible = getVisibleSeats(observer, st.players.map(p => p.team), vision);
  let priorPlay = -1;
  const first = Math.max(0, st.history.length - 12);
  let observation: { index: number; lead: number } | undefined;
  for (let i = first; i < st.history.length; i++) {
    const e = st.history[i];
    if (e.actionType === 'play') priorPlay = i;
    else if (e.actionType === 'pass' && !visible.has(e.seat) && priorPlay >= 0) {
      const lead = st.history[priorPlay];
      if (lead.seat % 2 !== e.seat % 2 && lead.cards.length > 1) observation = { index: i, lead: priorPlay };
    }
  }
  if (!observation) return;
  const lead = st.history[observation.lead], actor = st.history[observation.index].seat;
  const parsed = analyzeGuandanCombo(lead.cards, st.currentLevel);
  const combo = parsed.length === 1 ? parsed[0] : parsed.find(c => c.label === lead.label);
  if (!combo) return;
  const restored: Card[][] = [[], [], [], []];
  for (let i = observation.index + 1; i < st.history.length; i++) {
    const e = st.history[i];
    if (e.actionType === 'play') restored[e.seat].push(...e.cards);
  }
  return (world: GuandanState) => {
    const hands = world.hands.map((h, s) => restored[s].length ? [...h, ...restored[s]] : h);
    const before = { ...world, hands, currentTurnSeat: actor, tableCombo: combo, tableComboSeat: lead.seat };
    const legal = generateGuandanMoves(before, actor);
    if (legal.length === 1) return 1;
    const encode = humanFeatures(before, actor);
    let pass = 0, mass = 0;
    for (const m of legal) {
      const prob = Math.exp(humanLogit(encode(m)));
      mass += prob;
      if (m.type === 'pass') pass = prob;
    }
    // Leave mass for opponents whose passing behaviour differs from KSCB.
    return 0.15 + 0.85 * pass / mass;
  };
}

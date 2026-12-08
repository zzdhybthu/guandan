import { processPeer } from './process-peer';
import { createDeck } from '../../../src/engine/core/random';
import type { Card, VisionMode } from '../../../src/engine/core/types';
import { getDdzStrength, analyzeDdzCombo, canDdzBeat } from '../../../src/engine/games/doudizhu/rules';
import { DouDizhuPlugin } from '../../../src/engine/games/doudizhu/plugin';
import type { DouDizhuState } from '../../../src/engine/games/doudizhu/types';
import type { GameMove } from '../../../src/engine/core/registry';

const deck = createDeck(2), ids = new Map(deck.map((c, i) => [c.id, i]));
const encode = (hand: Card[]) => [hand.length, ...hand.map(c => 128 * getDdzStrength(c.rank) + ids.get(c.id)!)];
export function openShanghai() {
  const peer = processPeer('java', ['-Xmx128m', '-cp', process.env.BENCH_SHANGHAI_CLASSES!, 'ShanghaiTable']);
  const play = async (st: DouDizhuState, vision: VisionMode, seed: number): Promise<{ move: GameMove; incompatible: boolean }> => {
    const seat = st.currentTurnSeat;
    // The original Android opponent takes all four hands. A card-counting
    // seat receives a possible deal sampled only from its own observations.
    const world = DouDizhuPlugin.createDeterminizedState(st, seat, vision, seed);
    const response: { cards: number[]; fallback: boolean } = await peer.request([st.landlordSeat, st.tableComboSeat ?? seat, seat,
    ...world.hands.flatMap(encode), ...encode(st.tableCombo?.cards ?? [])]);
    const cards = response.cards.map(i => st.hands[seat].find(c => c.id === deck[i]?.id));
    if (cards.some(c => !c)) throw Error('Shanghai controller returned a card outside its hand');
    const combo = analyzeDdzCombo(cards as Card[]);
    if (combo && canDdzBeat(combo, st.tableCombo)) return { move: { type: 'play', seat, cards: combo.cards, meta: { combo }, label: combo.label }, incompatible: response.fallback };
    if (!st.tableCombo) throw Error('Shanghai controller returned an illegal free lead');
    return { move: { type: 'pass', seat, label: '不出' }, incompatible: cards.length > 0 || response.fallback };
  };
  return Object.assign(play, { close: () => peer.close() });
}

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { Card } from '../../../src/engine/core/types';
import type { GameMove } from '../../../src/engine/core/registry';
import type { BashifenState } from '../../../src/engine/games/bashifen/types';
import { analyzeBashifenPlay, isLegalBashifenFollow } from '../../../src/engine/games/bashifen/rules';

const suits = { spade: 'S', heart: 'H', diamond: 'D', club: 'C', joker: 'X' };
function encode(c: Card) {
  const suit = suits[c.suit];
  const type = suit === 'X' ? 52 + c.rank - 15 : 'SHDC'.indexOf(suit) * 13 + c.rank - 2;
  return { id: type + 54 * c.deckIndex, suit, rank: c.rank, card: c };
}
type Encoded = ReturnType<typeof encode>;
type View = {
  seat: number; hand: Encoded[]; declSeat: number; trump: { suit: string | null; rank: number };
  history: { seat: number; cards: Encoded[] }[]; buriedKnown: Encoded[]; candidateSeed: number
};
type Choice = { cards: Encoded[]; probOf: (cards: Encoded[]) => number | null };
interface Network {
  coachEval(view: View, plays: View['history']): Choice | null;
  aiDiscard(hand: Encoded[], trump: View['trump']): Encoded[];
}

export async function openTractorNetwork(root: string) {
  function read(name: string, digest: string) {
    const data = readFileSync(join(root, 'engines', name));
    if (createHash('sha256').update(data).digest('hex') !== digest) throw Error('Unexpected 80fen file ' + name);
    return data;
  }
  const code = read('nn-rl2.js', 'a4d0b0656cbbb3d04a0b8ce5556b6451ee6a5c0a1b5cc584b0a12d7c65b75e5e');
  const data = read('nn-rl2.f32', '7f0619a2d2074ebe89014b21fc1f4ce7d9f058681ea6a4b4c79bc9c135d9dd6b');
  const window = { __ENGINE_WAIT: {} as Record<string, Promise<void>>, __ENGINES: {} as Record<string, Network> };
  // The upstream coach keeps one PRNG across games for overflowing move
  // lists. Expose its seed on this checksum-pinned adapter so replaying a
  // published move is independent of the order of the comparison arms.
  const source = code.toString();
  const choose = 'var x=netPick(PC,stC,view.hand);';
  if (source.split(choose).length !== 2) throw Error('Unknown 80fen candidate sampler');
  const seeded = source.replace(choose, 'PC.rng=K.makeRng(view.candidateSeed); ' + choose);
  runInNewContext(seeded, {
    window, document: { currentScript: { src: 'file:///engines/nn-rl2.js' } }, URL,
    fetch: async () => ({ ok: true, arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) }),
    console, performance
  });
  await window.__ENGINE_WAIT['nn-rl2'];
  const net = window.__ENGINES['nn-rl2'];
  return (st: BashifenState, candidateSeed = 1 + st.turnCounter * 733 + st.currentTurnSeat) => {
    const seat = st.currentTurnSeat, hand = st.hands[seat].map(encode);
    const trump = { suit: st.trumpSuit && st.trumpSuit !== 'joker' ? suits[st.trumpSuit] : null, rank: st.currentLevel };
    if (st.phase === 'burying') {
      const cards = net.aiDiscard(hand, trump).map(c => c.card);
      if (cards.length !== 8 || new Set(cards).size !== 8) throw Error('Invalid 80fen bury');
      return { move: { type: 'bury', seat, cards, label: '扣底' } as GameMove };
    }
    const play = (p: { seat: number; cards: Card[] }) => ({ seat: p.seat, cards: p.cards.map(encode) });
    const evaluation = net.coachEval({
      seat, hand, trump, declSeat: st.bankerSeat, candidateSeed,
      history: st.history.filter(p => p.actionType === 'play').map(play),
      buriedKnown: st.bankerSeat === seat ? st.bottomCards.map(encode) : []
    }, st.currentTrick.map(play));
    if (!evaluation) return {};
    const cards = evaluation.cards.map(c => c.card);
    const legal = st.currentTrick.length ? isLegalBashifenFollow(cards, st.hands[seat], st.currentTrick[0].analysis,
      st.currentLevel, st.trumpSuit).legal : analyzeBashifenPlay(cards, st.currentLevel, st.trumpSuit).valid;
    const move: GameMove | undefined = legal ? { type: 'play', seat, cards, label: '出牌' } : undefined;
    return { move, probability: (candidate: GameMove) => evaluation.probOf(candidate.cards!.map(encode)) };
  };
}

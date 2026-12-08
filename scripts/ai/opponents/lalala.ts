import { getGuandanRankStrength } from '../../../src/engine/games/guandan/rules';
import type { GuandanCombo, GuandanState } from '../../../src/engine/games/guandan/types';
import type { GameMove } from '../../../src/engine/core/registry';
import type { Rank } from '../../../src/engine/core/types';
import type { Card } from '../../../src/engine/core/types';
const suitLetters = { heart: 'H', spade: 'S', club: 'C', diamond: 'D', joker: '' };
function competitionCard(card: Card) {
  if (card.rank >= 15) return card.rank === 15 ? 'SB' : 'HR';
  return suitLetters[card.suit] + '  23456789TJQKA'[card.rank];
}
import { processPeer } from './process-peer';

const ranks = '  23456789TJQKABR';
const types = {
  single: 'Single', pair: 'Pair', triple: 'Trips', full_house: 'ThreeWithTwo', plate: 'ThreePair',
  tube: 'TwoTrips', straight: 'Straight', straight_flush: 'StraightFlush', bomb: 'Bomb', four_kings: 'Bomb'
};
const lengths: Partial<Record<GuandanCombo['type'], number>> = { straight: 5, straight_flush: 5, plate: 3, tube: 2 };
function action(c: GuandanCombo, level: Rank) {
  const length = lengths[c.type];
  let rank = 16;
  if (length) {
    rank = c.mainValue - length + 1;
    if (rank === 1) rank = 14;
  } else if (c.type !== 'four_kings') {
    rank = Array.from({ length: 15 }, (_, i) => i + 2).find(r => getGuandanRankStrength(r as Rank, level) === c.mainValue)!;
  }
  return [types[c.type], ranks[rank], c.cards.map(competitionCard)];
}

export function openLalala() {
  const peer = processPeer(process.env.LALALA_PYTHON ?? 'python3', ['-u', 'scripts/ai/opponents/lalala.py']);
  const choose = async (st: GuandanState, moves: GameMove[], seed: number) => {
    const seat = st.currentTurnSeat;
    const history = st.history.filter(e => e.actionType === 'play' || e.actionType === 'pass')
      .map(e => [e.seat, e.cards.map(competitionCard)]);
    const reply = await peer.request({
      seat, seed, hand: st.hands[seat].map(competitionCard), level: ranks[st.currentLevel],
      sizes: st.hands.map(h => h.length), history, holder: st.tableComboSeat, target: st.tableCombo && action(st.tableCombo, st.currentLevel),
      moves: moves.map(m => m.type === 'pass' ? ['PASS', 'PASS', 'PASS'] : action(m.meta!.combo as GuandanCombo, st.currentLevel))
    });
    if (!Number.isInteger(reply.index) || reply.index < 0 || reply.index >= moves.length) throw Error('Invalid lalala reply');
    return { move: moves[reply.index], incompatible: !!reply.fallback };
  };
  return Object.assign(choose, { close: peer.close });
}

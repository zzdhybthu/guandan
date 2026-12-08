import { processPeer } from '../opponents/process-peer';
import type { Card } from '../../../src/engine/core/types';
import type { GameMove } from '../../../src/engine/core/registry';
import type { GuandanState } from '../../../src/engine/games/guandan/types';

const suits = {heart:'H',spade:'S',club:'C',diamond:'D',joker:''};
const faces = '  23456789TJQKA';
export const competitionCard = (c: Card) => c.rank === 15 ? 'SB' : c.rank === 16 ? 'HR' : suits[c.suit]+faces[c.rank];

/** Each worker owns one CPU model process. The peer receives exactly the
 * acting hand and public actions, including passes; it cannot see partners. */
export function openDanZero() {
  if (!process.env.BENCH_DANZERO) throw Error('Set BENCH_DANZERO to the pinned rlcard-guandan checkout');
  const peer = processPeer(process.env.DANZERO_PYTHON ?? 'python3',['-u','scripts/ai/training/danzero.py']);
  return {
    async scores(st: GuandanState, moves: GameMove[]) {
      const seat = st.currentTurnSeat;
      const history = st.history.filter(e => e.actionType === 'play' || e.actionType === 'pass')
        .map(e => [e.seat,e.cards.map(competitionCard)]);
      const scores: number[] = await peer.request({seat,hand:st.hands[seat].map(competitionCard),sizes:st.hands.map(h => h.length),
        level:faces[st.currentLevel],levels:st.teamLevels.map(r => r-2),history,moves:moves.map(m => (m.cards ?? []).map(competitionCard))});
      if (scores.length !== moves.length || !scores.every(Number.isFinite)) throw Error('Invalid DanZero scores');
      return scores;
    },
    close:peer.close,
  };
}

import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { createFastRng } from '../../../src/engine/core/random';
import { GuandanPlugin as game } from '../../../src/engine/games/guandan/plugin';
import { expertFeatures } from '../../../src/engine/games/guandan/ai/expertPolicy';
import { behavior } from '../lib/table-policy';
import { makeGuandanDeal } from '../lib/deals';
import { openDanZero } from './danzero';

const output = process.env.GUANDAN_TEACHER_ROWS;
if (!output) throw Error('Set GUANDAN_TEACHER_ROWS to the JSONL destination');
const file = createWriteStream(output), teacher = openDanZero();
const start = Number(process.env.GUANDAN_FIRST ?? 0), count = Number(process.env.GUANDAN_DEALS ?? 500);
const profiles = ['table','erratic','aggressive','cautious'] as const;
try {
  for (let deal=start; deal<start+count; deal++) {
    const seed=731623+deal*9157, rng=createFastRng(seed), profile={depthN:16,vision:'none' as const};
    let st = makeGuandanDeal(seed, deal%4, 0, profile, profile);
    // On some boards the expert plays every seat. On others, either partner
    // or either rival can use an independently randomised public policy.
    const seats = st.players.map(() => deal%4 === 0 || rng()<0.55);
    while (!game.isTerminal(st)) {
      if (st.turnCounter > 450) throw Error('Unfinished teacher deal '+deal);
      const seat=st.currentTurnSeat, moves=game.generateLegalMoves(st,seat);
      let picked=moves[0];
      if (moves.length>1) {
        if (seats[seat]) {
          const scores=await teacher.scores(st,moves);
          picked=moves[scores.indexOf(Math.max(...scores))];
          if ((st.turnCounter+deal)%3 === 0) {
            const feature=expertFeatures(st,seat);
            const row=JSON.stringify({deal,q:scores,x:moves.map(m => feature(m).map(v => Math.round(v*10000)/10000))});
            if (!file.write(row+'\n')) await once(file,'drain');
          }
        } else picked=behavior(st,moves,profiles[(seat+deal)%4],rng);
      }
      st=game.applyMove(st,picked);
    }
  }
} finally {
  teacher.close();
  file.end();
  await once(file,'finish');
}

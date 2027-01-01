import { parentPort, workerData } from 'node:worker_threads';
import type { GameBot } from '../../src/engine/ai/botTypes';
import { createDeck } from '../../src/engine/core/random';
import type { Rank } from '../../src/engine/core/types';
import { GuandanPlugin, finalizeGuandanDeal } from '../../src/engine/games/guandan/plugin';
import type { GuandanState } from '../../src/engine/games/guandan/types';
import { GUANDAN_CANDIDATE_BOTS } from '../../src/engine/games/guandan/ai/bots/index';
import { DouDizhuPlugin, finalizeDdzDeal } from '../../src/engine/games/doudizhu/plugin';
import type { DouDizhuState } from '../../src/engine/games/doudizhu/types';
import { DOUDIZHU_CANDIDATE_BOTS } from '../../src/engine/games/doudizhu/ai/bots/index';
import { BashifenPlugin } from '../../src/engine/games/bashifen/plugin';
import type { BashifenState } from '../../src/engine/games/bashifen/types';
import { BASHIFEN_CANDIDATE_BOTS } from '../../src/engine/games/bashifen/ai/bots/index';
import type { Suit } from '../../src/engine/core/types';

export interface WorkerJob {
  jobId: number;
  pairIndex: number;
  botA: string;
  botB: string;
  deals: number[];
}

export interface WorkerJobResult {
  jobId: number;
  pairIndex: number;
  botA: string;
  botB: string;
  games: number;
  winsA: number;
  marginA: number;
  msA: number;
  movesA: number;
  msB: number;
  movesB: number;
}

function makePrng(seed: number): () => number {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeGuandanDeal(seed: number): GuandanState {
  const rng = makePrng(seed);
  const deck = createDeck(2);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  const level = (2 + (Math.abs(seed) % 13)) as Rank;
  const starterSeat = Math.abs(seed >> 4) % 4;
  const st = GuandanPlugin.createInitialState({
    gameId: 'guandan',
    aiConfigs: [],
    startingLevel: level,
    enableTribute: false,
  });
  st.drawPile = [];
  st.hands = [
    deck.slice(0, 27),
    deck.slice(27, 54),
    deck.slice(54, 81),
    deck.slice(81, 108),
  ];
  st.starterCard = deck[starterSeat * 27];
  st.starterSeat = starterSeat;
  return finalizeGuandanDeal(st);
}

function makeDdzDeal(seed: number, landlordSeat: number): DouDizhuState {
  const rng = makePrng(seed);
  const deck = createDeck(2);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  const st = DouDizhuPlugin.createInitialState({
    gameId: 'doudizhu',
    aiConfigs: [],
    ddzRolePref: 'draw',
  });
  st.drawPile = [];
  st.bottomCards = deck.slice(100, 108);
  st.hands = [
    deck.slice(0, 25),
    deck.slice(25, 50),
    deck.slice(50, 75),
    deck.slice(75, 100),
  ];
  st.landlordSeat = landlordSeat;
  st.landlordCard = st.hands[landlordSeat][0];
  return finalizeDdzDeal(st);
}

const BF_SUITS: Suit[] = ['spade', 'heart', 'club', 'diamond', 'joker'];

function makeBashifenDeal(seed: number): BashifenState {
  const rng = makePrng(seed);
  const deck = createDeck(2);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  const level = (2 + (Math.abs(seed) % 13)) as Rank;
  const bankerSeat = Math.abs(seed >> 4) % 4;
  // 85% suited trump, 15% no-trump (realistic Bashifen distribution)
  const trumpSuit: Suit =
    Math.abs(seed >> 7) % 20 < 3 ? 'joker' : BF_SUITS[Math.abs(seed >> 2) % 4];
  const st = BashifenPlugin.createInitialState({
    gameId: 'bashifen',
    aiConfigs: [],
    startingLevel: level,
  });
  st.drawPile = [];
  st.bottomCards = deck.slice(100, 108);
  st.hands = [
    deck.slice(0, 25),
    deck.slice(25, 50),
    deck.slice(50, 75),
    deck.slice(75, 100),
  ];
  st.hands[bankerSeat] = [...st.hands[bankerSeat], ...st.bottomCards];
  st.bankerSeat = bankerSeat;
  st.starterSeat = bankerSeat;
  st.trumpSuit = trumpSuit;
  st.declaration = {
    seat: bankerSeat,
    suit: trumpSuit,
    strength: trumpSuit === 'joker' ? 3 : 1,
    cards: [],
  };
  st.phase = 'burying';
  st.currentTurnSeat = bankerSeat;
  st.trickLeaderSeat = bankerSeat;
  return st;
}

const botCache = new Map<string, GameBot<unknown>>();

async function getBot(gameId: string, id: string): Promise<GameBot<unknown>> {
  const key = `${gameId}:${id}`;
  const existing = botCache.get(key);
  if (existing) return existing;
  if (gameId === 'guandan') {
    const spec = GUANDAN_CANDIDATE_BOTS.find((s) => s.id === id);
    if (!spec) throw new Error(`Unknown guandan bot: ${id}`);
    const bot = spec.create() as GameBot<unknown>;
    if (bot.preload) await bot.preload();
    botCache.set(key, bot);
    return bot;
  }
  if (gameId === 'doudizhu') {
    const spec = DOUDIZHU_CANDIDATE_BOTS.find((s) => s.id === id);
    if (!spec) throw new Error(`Unknown doudizhu bot: ${id}`);
    const bot = spec.create() as GameBot<unknown>;
    if (bot.preload) await bot.preload();
    botCache.set(key, bot);
    return bot;
  }
  if (gameId === 'bashifen') {
    const spec = BASHIFEN_CANDIDATE_BOTS.find((s) => s.id === id);
    if (!spec) throw new Error(`Unknown bashifen bot: ${id}`);
    const bot = spec.create() as GameBot<unknown>;
    if (bot.preload) await bot.preload();
    botCache.set(key, bot);
    return bot;
  }
  throw new Error(`Unsupported gameId: ${gameId}`);
}

async function runBashifenJob(job: WorkerJob): Promise<WorkerJobResult> {
  const botA = (await getBot('bashifen', job.botA)) as GameBot<BashifenState>;
  const botB = (await getBot('bashifen', job.botB)) as GameBot<BashifenState>;

  let games = 0;
  let winsA = 0;
  let marginA = 0;
  let msA = 0;
  let movesA = 0;
  let msB = 0;
  let movesB = 0;

  for (const dealSeed of job.deals) {
    // Mirrored 2v2: swap=false -> A sits (0,2), B sits (1,3); swap=true -> B sits (0,2), A sits (1,3)
    for (const swap of [false, true]) {
      let st = makeBashifenDeal(dealSeed);
      const seatBots = swap ? [botB, botA, botB, botA] : [botA, botB, botA, botB];
      const rng = makePrng(dealSeed * 41 + (swap ? 17 : 7));
      let turns = 0;
      while ((st.phase === 'burying' || st.phase === 'playing') && turns < 140) {
        const seat = st.phase === 'burying' ? st.bankerSeat : st.currentTurnSeat;
        const legal = BashifenPlugin.generateLegalMoves(st, seat);
        const isA = (seat % 2 === 0) !== swap;
        const t0 = performance.now();
        const { move } = seatBots[seat].chooseMove(st, seat, legal, rng);
        const dt = performance.now() - t0;
        if (isA) {
          msA += dt;
          movesA++;
        } else {
          msB += dt;
          movesB++;
        }
        const next = BashifenPlugin.applyMove(st, move);
        if (next === st) {
          throw new Error(`Illegal bashifen move by ${seatBots[seat].id}: ${move.label}`);
        }
        st = next;
        turns++;
      }

      if (st.phase === 'round_over' && st.roundResult) {
        const aTeam = swap ? 1 : 0;
        const aWon = st.roundResult.winningTeam === aTeam;
        games++;
        if (aWon) winsA++;
        // Margin in signed levelGain (positive for A, negative for B)
        const signedGain = (aWon ? 1 : -1) * Math.max(1, st.roundResult.levelGain || 0.5);
        marginA += signedGain;
      }
    }
  }

  return {
    jobId: job.jobId,
    pairIndex: job.pairIndex,
    botA: job.botA,
    botB: job.botB,
    games,
    winsA,
    marginA,
    msA,
    movesA,
    msB,
    movesB,
  };
}

async function runDdzJob(job: WorkerJob): Promise<WorkerJobResult> {
  const botA = (await getBot('doudizhu', job.botA)) as GameBot<DouDizhuState>;
  const botB = (await getBot('doudizhu', job.botB)) as GameBot<DouDizhuState>;

  let games = 0;
  let winsA = 0;
  let marginA = 0;
  let msA = 0;
  let movesA = 0;
  let msB = 0;
  let movesB = 0;

  for (const dealSeed of job.deals) {
    const landlordSeat = Math.abs(dealSeed) % 4;
    // Mirrored 1v3: (swap=false -> A is Landlord vs 3x B; swap=true -> B is Landlord vs 3x A)
    for (const swap of [false, true]) {
      let st = makeDdzDeal(dealSeed, landlordSeat);
      const seatBots = [0, 1, 2, 3].map((s) => {
        const isLL = s === landlordSeat;
        return swap ? (isLL ? botB : botA) : isLL ? botA : botB;
      });
      const rng = makePrng(dealSeed * 37 + (swap ? 13 : 5));
      let turns = 0;
      while (st.phase === 'playing' && turns < 400) {
        const seat = st.currentTurnSeat;
        const legal = DouDizhuPlugin.generateLegalMoves(st, seat);
        const isA = (seat === landlordSeat) !== swap;
        const t0 = performance.now();
        const { move } = seatBots[seat].chooseMove(st, seat, legal, rng);
        const dt = performance.now() - t0;
        if (isA) {
          msA += dt;
          movesA++;
        } else {
          msB += dt;
          movesB++;
        }
        const next = DouDizhuPlugin.applyMove(st, move);
        if (next === st) {
          throw new Error(`Illegal ddz move by ${seatBots[seat].id}: ${move.label}`);
        }
        st = next;
        turns++;
      }

      if (st.phase === 'round_over' && st.roundResult) {
        const aIsLandlord = !swap;
        const aWon = st.roundResult.landlordWon === aIsLandlord;
        games++;
        if (aWon) winsA++;
        marginA += aWon ? 1 : -1;
      }
    }
  }

  return {
    jobId: job.jobId,
    pairIndex: job.pairIndex,
    botA: job.botA,
    botB: job.botB,
    games,
    winsA,
    marginA,
    msA,
    movesA,
    msB,
    movesB,
  };
}

async function runGuandanJob(job: WorkerJob): Promise<WorkerJobResult> {
  const botA = (await getBot('guandan', job.botA)) as GameBot<GuandanState>;
  const botB = (await getBot('guandan', job.botB)) as GameBot<GuandanState>;

  let games = 0;
  let winsA = 0;
  let marginA = 0;
  let msA = 0;
  let movesA = 0;
  let msB = 0;
  let movesB = 0;

  for (const dealSeed of job.deals) {
    for (const swap of [false, true]) {
      let st = makeGuandanDeal(dealSeed);
      const seatBots = swap ? [botB, botA, botB, botA] : [botA, botB, botA, botB];
      const rng = makePrng(dealSeed * 31 + (swap ? 7 : 3));
      let turns = 0;
      while (st.phase === 'playing' && turns < 450) {
        const seat = st.currentTurnSeat;
        const legal = GuandanPlugin.generateLegalMoves(st, seat);
        const isA = (seat % 2 === 0) !== swap;
        const t0 = performance.now();
        const { move } = seatBots[seat].chooseMove(st, seat, legal, rng);
        const dt = performance.now() - t0;
        if (isA) {
          msA += dt;
          movesA++;
        } else {
          msB += dt;
          movesB++;
        }
        const next = GuandanPlugin.applyMove(st, move);
        if (next === st) {
          throw new Error(`Illegal move by ${seatBots[seat].id}: ${move.label}`);
        }
        st = next;
        turns++;
      }

      if (st.phase === 'round_over' && st.roundResult) {
        const aTeam = swap ? 1 : 0;
        const aWon = st.roundResult.winningTeam === aTeam;
        games++;
        if (aWon) winsA++;
        marginA += (aWon ? 1 : -1) * st.roundResult.levelGain;
      }
    }
  }

  return {
    jobId: job.jobId,
    pairIndex: job.pairIndex,
    botA: job.botA,
    botB: job.botB,
    games,
    winsA,
    marginA,
    msA,
    movesA,
    msB,
    movesB,
  };
}

const { gameId } = workerData as { gameId: string };

parentPort!.on('message', async (job: WorkerJob | { type: 'shutdown' }) => {
  if ('type' in job && job.type === 'shutdown') {
    process.exit(0);
  }
  try {
    const res =
      gameId === 'guandan'
        ? await runGuandanJob(job as WorkerJob)
        : gameId === 'doudizhu'
          ? await runDdzJob(job as WorkerJob)
          : gameId === 'bashifen'
            ? await runBashifenJob(job as WorkerJob)
            : (() => {
                throw new Error(`Unsupported gameId ${gameId}`);
              })();
    parentPort!.postMessage({ ok: true, result: res });
  } catch (err) {
    parentPort!.postMessage({
      ok: false,
      error: err instanceof Error ? err.stack || err.message : String(err),
    });
  }
});

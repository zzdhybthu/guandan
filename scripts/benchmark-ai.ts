import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createDeck, createFastRng } from '../src/engine/core/random';
import { createEmptyCardMemory } from '../src/engine/core/memory';
import { Card, GameConfig, GameId, VisionMode } from '../src/engine/core/types';
import { GuandanPlugin } from '../src/engine/games/guandan/plugin';
import { GuandanState } from '../src/engine/games/guandan/types';
import { DouDizhuPlugin, finalizeDdzDeal } from '../src/engine/games/doudizhu/plugin';
import { DouDizhuState } from '../src/engine/games/doudizhu/types';
import { BashifenPlugin, finalizeBashifenDeal } from '../src/engine/games/bashifen/plugin';
import { BashifenState } from '../src/engine/games/bashifen/types';
import { solveBestMove } from '../src/engine/ai/solver';
import { evalScoreToWinProb } from '../src/audio/voicePack';

interface PlayerSpec {
  depthN: number;
  vision: VisionMode;
  budgetMs: number;
}

interface MatchupJob {
  id: string;
  group: 'depth' | 'vision';
  gameId: GameId;
  label: string;
  testSpec: PlayerSpec;
  baseSpec: PlayerSpec;
  dealSeeds: number[];
}

interface CalibrationSample {
  gameId: GameId;
  predProb: number; // 0..100
  actualWin: 0 | 1;
}

interface MatchupResult {
  id: string;
  group: 'depth' | 'vision';
  gameId: GameId;
  label: string;
  testSpec: PlayerSpec;
  baseSpec: PlayerSpec;
  games: number;
  testWins: number;
  baseWins: number;
  netMargin: number; // Guandan: net levels; DouDizhu: net multiplier score; Bashifen: net points margin
  avgTestMs: number;
  avgTestAchievedDepth: number;
  avgTestPredProb: number; // Mean theoretical win prob reported by test AI
  earlyFreeLeadBombsTest: number;
  earlyFreeLeadBombsBase: number;
  stalls: number;
  calibrationBuckets: Array<{ count: number; sumPred: number; sumWin: number }>;
}

function seededShuffle<T>(arr: readonly T[], seed: number): T[] {
  const rng = createFastRng(seed);
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function budgetForDepth(n: number): number {
  if (n <= 1) return 80;
  if (n <= 2) return 110;
  if (n <= 4) return 220;
  if (n <= 8) return 450;
  if (n <= 16) return 680;
  if (n <= 48) return 950;
  return 1250;
}

function makeBaseConfig(gameId: GameId): GameConfig {
  return {
    gameId,
    startingLevel: 2,
    enableTribute: false,
    ddzRolePref: 'draw',
    aiConfigs: [
      { seatIndex: 1, name: 'E', characterId: 'rin', depthN: 2, vision: 'none' },
      { seatIndex: 2, name: 'N', characterId: 'mio', depthN: 2, vision: 'none' },
      { seatIndex: 3, name: 'W', characterId: 'ren', depthN: 2, vision: 'none' },
    ],
  };
}

function makeGuandanDeal(seed: number, starterSeat: number): GuandanState {
  const st = GuandanPlugin.createInitialState(makeBaseConfig('guandan'));
  const deck = seededShuffle(createDeck(2), seed);
  return {
    ...st,
    phase: 'playing',
    drawPile: [],
    hands: [deck.slice(0, 27), deck.slice(27, 54), deck.slice(54, 81), deck.slice(81, 108)],
    starterSeat,
    currentTurnSeat: starterSeat,
    memory: {
      ...createEmptyCardMemory(2, 4),
      remainingCountsBySeat: { 0: 27, 1: 27, 2: 27, 3: 27 },
    },
  };
}

function makeDdzDeal(seed: number, landlordSeat: number): DouDizhuState {
  const st = DouDizhuPlugin.createInitialState(makeBaseConfig('doudizhu'));
  const deck = seededShuffle(createDeck(2), seed);
  const hands: Card[][] = [
    deck.slice(0, 25),
    deck.slice(25, 50),
    deck.slice(50, 75),
    deck.slice(75, 100),
  ];
  const bottomCards = deck.slice(100, 108);
  return finalizeDdzDeal({
    ...st,
    drawPile: [],
    hands,
    bottomCards,
    landlordSeat,
    landlordCard: hands[landlordSeat][0],
  });
}

function makeBashifenDeal(seed: number, bankerSeat: number): BashifenState {
  const st = BashifenPlugin.createInitialState(makeBaseConfig('bashifen'));
  const deck = seededShuffle(createDeck(2), seed);
  const hands: Card[][] = [
    deck.slice(0, 25),
    deck.slice(25, 50),
    deck.slice(50, 75),
    deck.slice(75, 100),
  ];
  const bottomCards = deck.slice(100, 108);
  const suits = ['spade', 'heart', 'club', 'diamond'] as const;
  const trumpSuit = suits[seed % 4];
  return finalizeBashifenDeal({
    ...st,
    drawPile: [],
    hands,
    bottomCards,
    bankerSeat,
    trumpSuit,
    declaration: {
      seat: bankerSeat,
      suit: trumpSuit,
      strength: 1,
      cards: [hands[bankerSeat][0]],
    },
  });
}

function runSingleJob(job: MatchupJob): MatchupResult {
  const buckets = Array.from({ length: 10 }, () => ({ count: 0, sumPred: 0, sumWin: 0 }));
  let testWins = 0;
  let baseWins = 0;
  let netMargin = 0;
  let testMoves = 0;
  let testMsSum = 0;
  let testDepthSum = 0;
  let testPredSum = 0;
  let earlyBombsTest = 0;
  let earlyBombsBase = 0;
  let stalls = 0;
  let games = 0;

  for (let dIdx = 0; dIdx < job.dealSeeds.length; dIdx++) {
    const dealSeed = job.dealSeeds[dIdx];
    // Mirrored pair: swap = 0 (Test plays Team 0 / Landlord), swap = 1 (Test plays Team 1 / Peasants)
    for (let swap = 0; swap < 2; swap++) {
      games++;
      const movePreds: Array<{ team: 0 | 1; predProb: number; isTest: boolean }> = [];

      if (job.gameId === 'guandan') {
        const testTeam: 0 | 1 = swap === 0 ? 0 : 1;
        let st = makeGuandanDeal(dealSeed, dIdx % 2);
        let ply = 0;
        while (!GuandanPlugin.isTerminal(st) && ply < 320) {
          const seat = GuandanPlugin.getCurrentSeat(st);
          const seatTeam: 0 | 1 = (seat % 2) as 0 | 1;
          const isTest = seatTeam === testTeam;
          const spec = isTest ? job.testSpec : job.baseSpec;
          const res = solveBestMove(GuandanPlugin, st, seat, {
            depthN: spec.depthN,
            vision: spec.vision,
            timeBudgetMs: spec.budgetMs,
            baseSeed: dealSeed * 31 + ply * 17 + swap,
          });
          const predProb = evalScoreToWinProb(res.stats.score);
          movePreds.push({ team: seatTeam, predProb, isTest });
          if (isTest) {
            testMoves++;
            testMsSum += res.stats.elapsedMs;
            testDepthSum += res.stats.achievedDepth;
            testPredSum += predProb;
          }
          const combo = res.move.meta?.combo as { bombPower?: number } | undefined;
          if (st.tableCombo === null && st.hands[seat].length >= 18 && (combo?.bombPower ?? 0) > 0) {
            if (isTest) earlyBombsTest++;
            else earlyBombsBase++;
          }
          st = GuandanPlugin.applyMove(st, res.move);
          ply++;
        }
        if (!st.roundResult) {
          stalls++;
          continue;
        }
        const winTeam = st.roundResult.winningTeam;
        if (winTeam === testTeam) {
          testWins++;
          netMargin += st.roundResult.levelGain;
        } else {
          baseWins++;
          netMargin -= st.roundResult.levelGain;
        }
        for (const mp of movePreds) {
          const b = Math.min(9, Math.floor(mp.predProb / 10));
          buckets[b].count++;
          buckets[b].sumPred += mp.predProb;
          buckets[b].sumWin += mp.team === winTeam ? 1 : 0;
        }
      } else if (job.gameId === 'doudizhu') {
        // Mirrored 1v3: swap=0 -> Test is Landlord (team 1); swap=1 -> Test is 3 Peasants (team 0)!
        const landlordSeat = dIdx % 4;
        const testTeam: 0 | 1 = swap === 0 ? 1 : 0;
        let st = makeDdzDeal(dealSeed, landlordSeat);
        let ply = 0;
        while (!DouDizhuPlugin.isTerminal(st) && ply < 320) {
          const seat = DouDizhuPlugin.getCurrentSeat(st);
          const seatTeam: 0 | 1 = st.players[seat].team;
          const isTest = seatTeam === testTeam;
          const spec = isTest ? job.testSpec : job.baseSpec;
          const res = solveBestMove(DouDizhuPlugin, st, seat, {
            depthN: spec.depthN,
            vision: spec.vision,
            timeBudgetMs: spec.budgetMs,
            baseSeed: dealSeed * 31 + ply * 17 + swap,
          });
          const predProb = evalScoreToWinProb(res.stats.score);
          movePreds.push({ team: seatTeam, predProb, isTest });
          if (isTest) {
            testMoves++;
            testMsSum += res.stats.elapsedMs;
            testDepthSum += res.stats.achievedDepth;
            testPredSum += predProb;
          }
          const combo = res.move.meta?.combo as { bombPower?: number } | undefined;
          if (st.tableCombo === null && st.hands[seat].length >= 18 && (combo?.bombPower ?? 0) > 0) {
            if (isTest) earlyBombsTest++;
            else earlyBombsBase++;
          }
          st = DouDizhuPlugin.applyMove(st, res.move);
          ply++;
        }
        if (!st.roundResult) {
          stalls++;
          continue;
        }
        const winTeam: 0 | 1 = st.roundResult.landlordWon ? 1 : 0;
        if (winTeam === testTeam) {
          testWins++;
          netMargin += Math.min(8, st.roundResult.multiplier);
        } else {
          baseWins++;
          netMargin -= Math.min(8, st.roundResult.multiplier);
        }
        for (const mp of movePreds) {
          const b = Math.min(9, Math.floor(mp.predProb / 10));
          buckets[b].count++;
          buckets[b].sumPred += mp.predProb;
          buckets[b].sumWin += mp.team === winTeam ? 1 : 0;
        }
      } else {
        // Bashifen 2v2 (including burying + 25 tricks + bottom multiplier)
        const bankerSeat = dIdx % 2;
        const testTeam: 0 | 1 = swap === 0 ? 0 : 1;
        let st = makeBashifenDeal(dealSeed, bankerSeat);
        let ply = 0;
        while (!BashifenPlugin.isTerminal(st) && ply < 220) {
          const seat = BashifenPlugin.getCurrentSeat(st);
          const seatTeam: 0 | 1 = (seat % 2) as 0 | 1;
          const isTest = seatTeam === testTeam;
          const spec = isTest ? job.testSpec : job.baseSpec;
          const res = solveBestMove(BashifenPlugin, st, seat, {
            depthN: spec.depthN,
            vision: spec.vision,
            timeBudgetMs: spec.budgetMs,
            baseSeed: dealSeed * 31 + ply * 17 + swap,
          });
          const predProb = evalScoreToWinProb(res.stats.score);
          movePreds.push({ team: seatTeam, predProb, isTest });
          if (isTest) {
            testMoves++;
            testMsSum += res.stats.elapsedMs;
            testDepthSum += res.stats.achievedDepth;
            testPredSum += predProb;
          }
          st = BashifenPlugin.applyMove(st, res.move);
          ply++;
        }
        if (!st.roundResult) {
          stalls++;
          continue;
        }
        const winTeam: 0 | 1 = st.roundResult.winningTeam;
        if (winTeam === testTeam) {
          testWins++;
          netMargin += st.roundResult.levelGain;
        } else {
          baseWins++;
          netMargin -= st.roundResult.levelGain;
        }
        for (const mp of movePreds) {
          const b = Math.min(9, Math.floor(mp.predProb / 10));
          buckets[b].count++;
          buckets[b].sumPred += mp.predProb;
          buckets[b].sumWin += mp.team === winTeam ? 1 : 0;
        }
      }
    }
  }

  return {
    id: job.id,
    group: job.group,
    gameId: job.gameId,
    label: job.label,
    testSpec: job.testSpec,
    baseSpec: job.baseSpec,
    games,
    testWins,
    baseWins,
    netMargin,
    avgTestMs: testMoves > 0 ? Math.round((testMsSum / testMoves) * 10) / 10 : 0,
    avgTestAchievedDepth: testMoves > 0 ? Math.round((testDepthSum / testMoves) * 10) / 10 : 0,
    avgTestPredProb: testMoves > 0 ? Math.round((testPredSum / testMoves) * 10) / 10 : 50,
    earlyFreeLeadBombsTest: earlyBombsTest,
    earlyFreeLeadBombsBase: earlyBombsBase,
    stalls,
    calibrationBuckets: buckets,
  };
}

// Worker mode: read job JSON from argv[3], print result JSON between markers
if (process.argv.includes('--worker')) {
  const payloadFile = process.argv[process.argv.indexOf('--worker') + 1];
  const job: MatchupJob = JSON.parse(fs.readFileSync(payloadFile, 'utf8'));
  const res = runSingleJob(job);
  process.stdout.write(`__BENCH_RESULT__${JSON.stringify(res)}__END__`);
  process.exit(0);
}

// Orchestrator mode: build all jobs, fan out across CPU cores, write docs/AI_BENCHMARK_REPORT.md!
async function main() {
  const tStart = performance.now();
  const pairsPerPoint = Number(process.env.BENCH_PAIRS ?? 10); // 10 mirrored pairs = 20 games per point!
  const gamesList: GameId[] = process.env.BENCH_GAMES
    ? (process.env.BENCH_GAMES.split(',') as GameId[])
    : ['guandan', 'doudizhu', 'bashifen'];
  const depths = [1, 2, 4, 8, 16, 48, 120];
  const visions: VisionMode[] = ['none', 'teammate', 'all'];

  const jobs: MatchupJob[] = [];

  for (const gameId of gamesList) {
    const dealSeeds = Array.from({ length: pairsPerPoint }, (_, i) => 10000 + i * 197 + gameId.length * 13);
    // 1. Depth curve vs Baseline (N=2, none)
    for (const n of depths) {
      jobs.push({
        id: `${gameId}-depth-${n}`,
        group: 'depth',
        gameId,
        label: `N=${n}`,
        testSpec: { depthN: n, vision: 'none', budgetMs: budgetForDepth(n) },
        baseSpec: { depthN: 2, vision: 'none', budgetMs: budgetForDepth(2) },
        dealSeeds,
      });
    }
    // 2. Vision curve at matched N=8 vs Baseline (N=8, none)
    for (const v of visions) {
      jobs.push({
        id: `${gameId}-vision-${v}`,
        group: 'vision',
        gameId,
        label: v,
        testSpec: { depthN: 8, vision: v, budgetMs: budgetForDepth(8) },
        baseSpec: { depthN: 8, vision: 'none', budgetMs: budgetForDepth(8) },
        dealSeeds,
      });
    }
  }

  const maxConc = Math.min(jobs.length, Math.max(4, os.cpus().length - 4));
  console.log(`Launching ${jobs.length} matchups (${jobs.length * pairsPerPoint * 2} full 4-player games) across ${maxConc} parallel workers...`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fools-bench-'));
  const selfScript = process.argv[1];
  const results: MatchupResult[] = [];
  let nextIdx = 0;

  async function runWorker(job: MatchupJob): Promise<MatchupResult> {
    const jobFile = path.join(tmpDir, `${job.id}.json`);
    fs.writeFileSync(jobFile, JSON.stringify(job));
    return new Promise((resolve, reject) => {
      execFile(process.execPath, [selfScript, '--worker', jobFile], { maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) return reject(new Error(`${job.id} failed: ${err.message}\n${stderr}`));
        const m = stdout.match(/__BENCH_RESULT__(.*)__END__/s);
        if (!m) return reject(new Error(`${job.id} missing result marker: ${stdout}`));
        resolve(JSON.parse(m[1]));
      });
    });
  }

  await Promise.all(
    Array.from({ length: maxConc }, async () => {
      while (nextIdx < jobs.length) {
        const job = jobs[nextIdx++];
        const res = await runWorker(job);
        results.push(res);
        const wr = Math.round((res.testWins / Math.max(1, res.games)) * 100);
        console.log(
          `  [${results.length}/${jobs.length}] ${res.gameId.padEnd(8)} ${res.group.padEnd(6)} ${res.label.padEnd(8)} -> WR=${wr}% (${res.testWins}/${res.games}), margin=${res.netMargin >= 0 ? '+' : ''}${res.netMargin}, predWR=${res.avgTestPredProb}%, avgDepth=${res.avgTestAchievedDepth}, avgMs=${res.avgTestMs}ms, earlyBombs=${res.earlyFreeLeadBombsTest}, stalls=${res.stalls}`,
        );
      }
    }),
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });

  // Sort results cleanly in original job order
  const orderMap = new Map(jobs.map((j, i) => [j.id, i]));
  results.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));

  const elapsedSec = Math.round((performance.now() - tStart) / 1000);
  const totalGames = results.reduce((s, r) => s + r.games, 0);

  // Aggregate Calibration per game (Theoretical Predicted Win Prob vs Actual Win Rate!)
  const calByGame: Record<GameId, { buckets: Array<{ count: number; sumPred: number; sumWin: number }>; ece: number }> = {
    guandan: { buckets: Array.from({ length: 10 }, () => ({ count: 0, sumPred: 0, sumWin: 0 })), ece: 0 },
    doudizhu: { buckets: Array.from({ length: 10 }, () => ({ count: 0, sumPred: 0, sumWin: 0 })), ece: 0 },
    bashifen: { buckets: Array.from({ length: 10 }, () => ({ count: 0, sumPred: 0, sumWin: 0 })), ece: 0 },
  };
  for (const r of results) {
    const g = calByGame[r.gameId];
    for (let i = 0; i < 10; i++) {
      g.buckets[i].count += r.calibrationBuckets[i].count;
      g.buckets[i].sumPred += r.calibrationBuckets[i].sumPred;
      g.buckets[i].sumWin += r.calibrationBuckets[i].sumWin;
    }
  }
  for (const gid of gamesList) {
    const g = calByGame[gid];
    const total = g.buckets.reduce((s, b) => s + b.count, 0);
    let ece = 0;
    for (const b of g.buckets) {
      if (b.count === 0) continue;
      const avgP = b.sumPred / b.count;
      const actW = (b.sumWin / b.count) * 100;
      ece += (b.count / total) * Math.abs(avgP - actW);
    }
    g.ece = Math.round(ece * 10) / 10;
  }

  // Write JSON raw data & Markdown report with Mermaid XY charts into docs/
  fs.mkdirSync(path.join(process.cwd(), 'docs'), { recursive: true });
  fs.writeFileSync(
    path.join(process.cwd(), 'docs/ai-benchmark-results.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), elapsedSec, totalGames, results, calByGame }, null, 2),
  );

  const gameTitles: Record<GameId, string> = {
    guandan: '掼蛋 (Guandan · 2v2 双副牌)',
    doudizhu: '四人斗地主 (Dou Dizhu · 1v3 双副牌)',
    bashifen: '八十分 / 升级 (Bashifen · 2v2 双副牌)',
  };

  let md = `# AI 策略全玩法实测基准报告 & 性能曲线\n\n`;
  md += `> **实验方法**：严格镜像配对法（Paired Mirrored Deals）——每副随机手牌正反互换阵营各打 1 局，彻底消除发牌运气偏差。  \n`;
  md += `> **总实测规模**：**${totalGames} 局完整 4 人对局**（三大玩法 × 7 档深度 ` + '`N=1..120`' + ` × 3 档视野 ` + '`none/teammate/all`' + `），总耗时 **${elapsedSec}s**（本机 ${maxConc} 核并行）。  \n`;
  md += `> **异常统计**：全量死循环/卡死 = **${results.reduce((s, r) => s + r.stalls, 0)}** 局。\n\n`;

  for (const gid of gamesList) {
    const dRows = results.filter((r) => r.gameId === gid && r.group === 'depth');
    const vRows = results.filter((r) => r.gameId === gid && r.group === 'vision');
    md += `## ${gameTitles[gid]}\n\n`;
    md += `### 1. 深度性能曲线（对比基准 \`N=2 · 仅记牌\`，全部仅记牌视野）\n\n`;
    md += `| 配置 | 实测胜率 | 胜/总局 | 净胜分/级差 | 理论估算均胜率 | 实际均达深度 | 单手均耗时 | 首盘早炸次数 |\n`;
    md += `|---|---:|---:|---:|---:|---:|---:|---:|\n`;
    for (const r of dRows) {
      const wr = Math.round((r.testWins / r.games) * 1000) / 10;
      md += `| **${r.label}** | **${wr}%** | ${r.testWins}/${r.games} | ${r.netMargin >= 0 ? '+' : ''}${r.netMargin} | ${r.avgTestPredProb}% | ${r.avgTestAchievedDepth} | ${r.avgTestMs} ms | ${r.earlyFreeLeadBombsTest} |\n`;
    }
    md += `\n\`\`\`mermaid\nxychart-beta\n  title "${gid} Depth N vs Actual Win Rate (%) against N=2 Baseline"\n  x-axis [${dRows.map((r) => `"${r.label}"`).join(', ')}]\n  y-axis "Win Rate (%)" 0 --> 100\n  line [${dRows.map((r) => Math.round((r.testWins / r.games) * 100)).join(', ')}]\n\`\`\`\n\n`;

    md += `### 2. 视野信息增益曲线（固定 \`N=8\` 对比基准 \`N=8 · 仅记牌\`）\n\n`;
    md += `| 视野模式 | 实测胜率 | 胜/总局 | 净胜分/级差 | 理论估算均胜率 | 单手均耗时 |\n`;
    md += `|---|---:|---:|---:|---:|---:|\n`;
    for (const r of vRows) {
      const wr = Math.round((r.testWins / r.games) * 1000) / 10;
      const vZh = r.label === 'none' ? '仅记牌 (none)' : r.label === 'teammate' ? '看队友 (teammate)' : '全局全知 (all)';
      md += `| **${vZh}** | **${wr}%** | ${r.testWins}/${r.games} | ${r.netMargin >= 0 ? '+' : ''}${r.netMargin} | ${r.avgTestPredProb}% | ${r.avgTestMs} ms |\n`;
    }
    md += `\n`;

    const cal = calByGame[gid];
    md += `### 3. 理论胜率 vs 实际胜率校准（ECE = **${cal.ece}%**）\n\n`;
    md += `| 理论预测胜率区间 | 样本决策数 | 平均理论胜率 | 实际最终胜率 | 偏差 (实际-理论) |\n`;
    md += `|---|---:|---:|---:|---:|\n`;
    for (let i = 0; i < 10; i++) {
      const b = cal.buckets[i];
      if (b.count === 0) continue;
      const avgP = Math.round((b.sumPred / b.count) * 10) / 10;
      const actW = Math.round((b.sumWin / b.count) * 1000) / 10;
      const diff = Math.round((actW - avgP) * 10) / 10;
      md += `| ${i * 10}%–${(i + 1) * 10}% | ${b.count} | ${avgP}% | **${actW}%** | ${diff >= 0 ? '+' : ''}${diff}% |\n`;
    }
    md += `\n`;
  }

  fs.writeFileSync(path.join(process.cwd(), 'docs/AI_BENCHMARK_REPORT.md'), md);
  console.log(`\nDone in ${elapsedSec}s! Saved docs/AI_BENCHMARK_REPORT.md and docs/ai-benchmark-results.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

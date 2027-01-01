import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

const args = process.argv.slice(2);
const gameId = args[0] || 'guandan';
const dealsPerPair = Number(args.find((a) => a.startsWith('--deals='))?.split('=')[1] ?? 64);
const workerCount = Number(
  args.find((a) => a.startsWith('--workers='))?.split('=')[1] ??
    Math.max(1, Math.min(30, os.cpus().length - 2)),
);
const chunkSize = Number(args.find((a) => a.startsWith('--chunk='))?.split('=')[1] ?? 4);
const outPath =
  args.find((a) => a.startsWith('--out='))?.split('=')[1] ??
  `benchmarks/${gameId}-roundrobin.json`;
const onlyFilter = args.find((a) => a.startsWith('--only='))?.split('=')[1]?.split(',').filter(Boolean);
const mergePaths = args
  .filter((a) => a.startsWith('--merge='))
  .map((a) => a.split('=')[1])
  .filter(Boolean);

/** Compute Bradley-Terry MLE Elo ratings anchored at mean 1500. */
function computeBradleyTerryElo(ids, winMatrix, gameMatrix) {
  const n = ids.length;
  const p = new Float64Array(n).fill(1.0);
  const eps = 1e-6;
  for (let iter = 0; iter < 500; iter++) {
    let maxDiff = 0;
    for (let i = 0; i < n; i++) {
      let wSum = 0;
      let denom = 0;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const g = gameMatrix[i][j];
        if (g <= 0) continue;
        // Laplace smoothing 0.25 games prevents infinite Elo on 100%-0% pairs
        wSum += winMatrix[i][j] + 0.125;
        denom += (g + 0.25) / (p[i] + p[j]);
      }
      const next = denom > 0 ? wSum / denom : 1.0;
      maxDiff = Math.max(maxDiff, Math.abs(next - p[i]) / Math.max(p[i], eps));
      p[i] = Math.max(next, 1e-9);
    }
    // Geometric mean normalization
    let logSum = 0;
    for (let i = 0; i < n; i++) logSum += Math.log(p[i]);
    const scale = Math.exp(logSum / n);
    for (let i = 0; i < n; i++) p[i] /= scale;
    if (maxDiff < 1e-9) break;
  }
  const elos = {};
  for (let i = 0; i < n; i++) {
    elos[ids[i]] = Math.round(1500 + (400 / Math.LN10) * Math.log(p[i]));
  }
  return elos;
}

async function main() {
  const tStart = performance.now();
  const tag = `${gameId}-${process.pid}-${Date.now()}`;
  const workerBundle = `/tmp/rr-worker-${tag}.mjs`;
  const listBundle = `/tmp/rr-list-${tag}.mjs`;

  console.log(`Bundling worker for ${gameId}...`);
  await Promise.all([
    build({
      entryPoints: ['scripts/ai/roundrobin-worker.ts'],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: workerBundle,
      external: ['node:fs', 'node:path', 'node:worker_threads'],
    }),
    build({
      stdin: {
        contents:
          gameId === 'guandan'
            ? `export { GUANDAN_CANDIDATE_BOTS as BOTS } from './src/engine/games/guandan/ai/bots/index';`
            : gameId === 'doudizhu'
              ? `export { DOUDIZHU_CANDIDATE_BOTS as BOTS } from './src/engine/games/doudizhu/ai/bots/index';`
              : gameId === 'bashifen'
                ? `export { BASHIFEN_CANDIDATE_BOTS as BOTS } from './src/engine/games/bashifen/ai/bots/index';`
                : `export const BOTS = [];`,
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: listBundle,
      external: ['node:fs', 'node:path'],
    }),
  ]);

  const { BOTS } = await import(listBundle);
  const filteredBots = onlyFilter ? BOTS.filter((b) => onlyFilter.includes(b.id)) : BOTS;
  const botMeta = filteredBots.map((b) => ({
    id: b.id,
    name: b.name,
    sourceRepo: b.sourceRepo,
    license: b.license,
    algorithm: b.algorithm,
    weightKB: b.weightKB,
  }));
  const ids = botMeta.map((b) => b.id);
  const n = ids.length;
  const idToIdx = new Map(ids.map((id, idx) => [id, idx]));

  // Aggregation matrices
  const winMatrix = Array.from({ length: n }, () => new Array(n).fill(0));
  const gameMatrix = Array.from({ length: n }, () => new Array(n).fill(0));
  const marginMatrix = Array.from({ length: n }, () => new Array(n).fill(0));
  const msByBot = Object.fromEntries(ids.map((id) => [id, 0]));
  const movesByBot = Object.fromEntries(ids.map((id) => [id, 0]));

  // Optional --merge=<prev.json>: reuse any already-measured pair counts (and approximate latency stats)
  const targetGamesPerPair = dealsPerPair * 2;
  let reusedPairs = 0;
  let reusedGames = 0;
  for (const mp of mergePaths) {
    if (!fs.existsSync(mp)) {
      console.warn(`Warning: merge file not found: ${mp}`);
      continue;
    }
    const prev = JSON.parse(fs.readFileSync(mp, 'utf8'));
    if (prev.gameId !== gameId) continue;
    const prevIds = prev.standings.map((s) => s.id);
    // Record prior latency stats as fallback for bots whose pairs are fully reused
    for (const s of prev.standings) {
      if (idToIdx.has(s.id) && s.totalMoves > 0 && movesByBot[s.id] === 0) {
        msByBot[s.id] += s.avgMs * s.totalMoves;
        movesByBot[s.id] += s.totalMoves;
      }
    }
    for (let pi = 0; pi < prevIds.length; pi++) {
      const i = idToIdx.get(prevIds[pi]);
      if (i === undefined) continue;
      for (let pj = pi + 1; pj < prevIds.length; pj++) {
        const j = idToIdx.get(prevIds[pj]);
        if (j === undefined) continue;
        const g = prev.pairwiseGames?.[pi]?.[pj] ?? 0;
        const wr = prev.pairwiseWinRate?.[pi]?.[pj];
        const mg = prev.pairwiseMargin?.[pi]?.[pj] ?? 0;
        if (g >= targetGamesPerPair && wr != null && gameMatrix[i][j] === 0) {
          const wA = Math.round((wr / 100) * g);
          winMatrix[i][j] = wA;
          winMatrix[j][i] = g - wA;
          gameMatrix[i][j] = g;
          gameMatrix[j][i] = g;
          marginMatrix[i][j] = mg * g;
          marginMatrix[j][i] = -mg * g;
          reusedPairs++;
          reusedGames += g;
        }
      }
    }
  }

  const pairs = [];
  let pairCounter = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const pIdx = pairCounter++;
      if (gameMatrix[i][j] >= targetGamesPerPair) continue;
      pairs.push({ pairIndex: pIdx, i, j, botA: ids[i], botB: ids[j] });
    }
  }

  // Generate chunked jobs so slow pairs parallelize cleanly across all cores
  const jobs = [];
  let jobId = 0;
  for (const pair of pairs) {
    for (let start = 0; start < dealsPerPair; start += chunkSize) {
      const deals = [];
      for (let d = start; d < Math.min(dealsPerPair, start + chunkSize); d++) {
        deals.push(10000 + pair.pairIndex * 1000 + d);
      }
      jobs.push({
        jobId: jobId++,
        pairIndex: pair.pairIndex,
        botA: pair.botA,
        botB: pair.botB,
        deals,
      });
    }
  }

  const newMirroredGames = pairs.length * dealsPerPair * 2;
  const totalMirroredGames = newMirroredGames + reusedGames;
  console.log(
    `[${gameId}] Launching ${workerCount} workers: ${n} bots, ${pairs.length} new pairs (${reusedPairs} reused pairs / ${reusedGames} games), ${dealsPerPair} mirrored deals/pair (${newMirroredGames} new games, ${totalMirroredGames} total, ${jobs.length} chunks)`,
  );

  let nextJob = 0;
  let completedJobs = 0;
  let completedGames = 0;
  let lastLogAt = performance.now();

  if (jobs.length > 0) await new Promise((resolve, reject) => {
    const workers = [];
    let failed = false;

    const dispatch = (worker) => {
      if (failed) return;
      if (nextJob < jobs.length) {
        worker.postMessage(jobs[nextJob++]);
      } else {
        worker.postMessage({ type: 'shutdown' });
      }
    };

    for (let w = 0; w < Math.min(workerCount, jobs.length); w++) {
      const worker = new Worker(workerBundle, { workerData: { gameId } });
      workers.push(worker);
      worker.on('message', (msg) => {
        if (!msg.ok) {
          failed = true;
          for (const wk of workers) wk.terminate();
          reject(new Error(msg.error));
          return;
        }
        const r = msg.result;
        const i = idToIdx.get(r.botA);
        const j = idToIdx.get(r.botB);
        winMatrix[i][j] += r.winsA;
        winMatrix[j][i] += r.games - r.winsA;
        gameMatrix[i][j] += r.games;
        gameMatrix[j][i] += r.games;
        marginMatrix[i][j] += r.marginA;
        marginMatrix[j][i] -= r.marginA;
        msByBot[r.botA] += r.msA;
        movesByBot[r.botA] += r.movesA;
        msByBot[r.botB] += r.msB;
        movesByBot[r.botB] += r.movesB;

        completedJobs++;
        completedGames += r.games;
        const now = performance.now();
        if (now - lastLogAt > 5000 || completedJobs === jobs.length) {
          const elapsed = ((now - tStart) / 1000).toFixed(1);
          const pct = ((100 * completedJobs) / jobs.length).toFixed(1);
          console.log(`  [${elapsed}s] ${completedJobs}/${jobs.length} chunks (${pct}%), ${completedGames}/${newMirroredGames} new games`);
          lastLogAt = now;
        }
        if (completedJobs === jobs.length) {
          for (const wk of workers) wk.postMessage({ type: 'shutdown' });
          resolve();
        } else {
          dispatch(worker);
        }
      });
      worker.on('error', (err) => {
        if (!failed) {
          failed = true;
          for (const wk of workers) wk.terminate();
          reject(err);
        }
      });
      dispatch(worker);
    }
  });

  const elos = computeBradleyTerryElo(ids, winMatrix, gameMatrix);

  // Build sorted summary (strongest -> weakest for display, and store weakest -> strongest rank)
  const standings = ids.map((id, i) => {
    let totalW = 0;
    let totalG = 0;
    let totalMargin = 0;
    let pairWrSum = 0;
    let oppCount = 0;
    for (let j = 0; j < n; j++) {
      if (i === j || gameMatrix[i][j] === 0) continue;
      totalW += winMatrix[i][j];
      totalG += gameMatrix[i][j];
      totalMargin += marginMatrix[i][j];
      pairWrSum += winMatrix[i][j] / gameMatrix[i][j];
      oppCount++;
    }
    const avgWinRate = oppCount > 0 ? (100 * pairWrSum) / oppCount : 50;
    const avgMargin = totalG > 0 ? totalMargin / totalG : 0;
    const avgMs = movesByBot[id] > 0 ? msByBot[id] / movesByBot[id] : 0;
    const meta = botMeta[i];
    return {
      ...meta,
      elo: elos[id],
      avgWinRate: Number(avgWinRate.toFixed(2)),
      avgMargin: Number(avgMargin.toFixed(3)),
      totalWins: totalW,
      totalGames: totalG,
      avgMs: Number(avgMs.toFixed(2)),
      totalMoves: movesByBot[id],
    };
  });

  // Sort weakest -> strongest (user requirement: 从弱到强排序)
  standings.sort((a, b) => a.elo - b.elo || a.avgWinRate - b.avgWinRate);
  standings.forEach((s, idx) => {
    s.rankWeakToStrong = idx + 1;
  });

  // Reorder pairwise matrices to match weakest -> strongest order
  const orderIndices = standings.map((s) => idToIdx.get(s.id));
  const pairwiseWinRate = orderIndices.map((i) =>
    orderIndices.map((j) =>
      i === j ? null : Number(((100 * winMatrix[i][j]) / Math.max(1, gameMatrix[i][j])).toFixed(2)),
    ),
  );
  const pairwiseMargin = orderIndices.map((i) =>
    orderIndices.map((j) =>
      i === j ? null : Number((marginMatrix[i][j] / Math.max(1, gameMatrix[i][j])).toFixed(3)),
    ),
  );
  const pairwiseGames = orderIndices.map((i) =>
    orderIndices.map((j) => (i === j ? 0 : gameMatrix[i][j])),
  );

  const elapsedSec = Number(((performance.now() - tStart) / 1000).toFixed(1));
  const output = {
    gameId,
    dealsPerPair,
    gamesPerPair: dealsPerPair * 2,
    totalGames: completedGames + reusedGames,
    workersUsed: workerCount,
    elapsedSec,
    standings,
    pairwiseWinRate,
    pairwiseMargin,
    pairwiseGames,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));

  console.log(`\n=== ${gameId.toUpperCase()} ROUND-ROBIN RESULTS (Weakest -> Strongest, ${dealsPerPair * 2} mirrored games/pair, ${elapsedSec}s) ===`);
  console.log(
    'Rank  ID                      Elo   AvgWR%  AvgMargin  ms/move  Repo',
  );
  for (const s of standings) {
    console.log(
      String(s.rankWeakToStrong).padStart(4),
      ' ',
      s.id.padEnd(22),
      String(s.elo).padStart(4),
      ' ',
      s.avgWinRate.toFixed(1).padStart(6),
      ' ',
      (s.avgMargin >= 0 ? '+' : '') + s.avgMargin.toFixed(2).padStart(6),
      '  ',
      s.avgMs.toFixed(2).padStart(7),
      ' ',
      s.sourceRepo,
    );
  }
  console.log(`\nSaved full matrix to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

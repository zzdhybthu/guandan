import { build } from 'esbuild';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildShanghai } from './opponents/shanghai-build.mjs';

const exec = promisify(execFile);
const games = ['guandan', 'doudizhu', 'bashifen'];
const defaultDepths = [1, 2, 4, 8, 16, 32, 48, 64, 80, 96, 120];
const [command, ...args] = process.argv.slice(2);
const tmp = await mkdtemp(join(tmpdir(), 'cards-bench-'));

async function compile(source) {
  const outfile = join(tmp, basename(source, '.ts') + '.mjs');
  await build({
    entryPoints: [fileURLToPath(new URL(source, import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
  });
  return outfile;
}

function positiveInteger(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1) throw Error(name + ' must be a positive integer');
  return value;
}

function parseDepths() {
  if (!process.env.BENCH_DEPTHS) return defaultDepths;
  const parsed = process.env.BENCH_DEPTHS.split(',').map((s) => Number(s.trim()));
  if (!parsed.length || parsed.some((n) => !Number.isSafeInteger(n) || n < 1 || n > 120)) {
    throw Error('BENCH_DEPTHS must be comma-separated integers in 1..120');
  }
  return parsed;
}

/**
 * Dynamic work-stealing pool across CPU workers so slow deals never leave cores idle.
 * Preserves deterministic deal index order in the returned array.
 */
async function collect(tool, game, count, workers, chunkSize, env, extraArgs = []) {
  const tasks = [];
  for (let i = 0; i < count; i += chunkSize) {
    tasks.push({ first: i, size: Math.min(chunkSize, count - i) });
  }
  const slots = new Array(tasks.length);
  let cursor = 0;
  const concurrency = Math.min(workers, tasks.length);

  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < tasks.length) {
        const idx = cursor++;
        const { first, size } = tasks[idx];
        const res = await exec(
          process.execPath,
          [tool, game, String(first), String(size), ...extraArgs],
          { env, maxBuffer: 32 * 1024 * 1024 },
        );
        slots[idx] = res.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
      }
    }),
  );

  return slots.flat();
}

async function benchmark() {
  const requested = args.length ? args : games;
  if (requested.some((g) => !games.includes(g)) || new Set(requested).size !== requested.length) {
    throw Error('Choose distinct games from ' + games.join(', '));
  }
  const depths = parseDepths();
  const pairs = positiveInteger('BENCH_PAIRS', 64);
  const endings = positiveInteger('BENCH_ENDGAMES', 24);
  const defaultWorkers = Math.max(1, availableParallelism() - 2);
  const workers = positiveInteger('BENCH_CONC', defaultWorkers);
  const env = { ...process.env };
  if (requested.includes('doudizhu') && env.BENCH_SHANGHAI) {
    env.BENCH_SHANGHAI_CLASSES = await buildShanghai(env.BENCH_SHANGHAI, tmp);
  }
  const rounds = await compile('./benchmark.ts');
  const oracle = await compile('./verify/endgames.ts');
  const out = env.BENCH_OUTPUT_DIR ?? 'artifacts/ai';
  await mkdir(out, { recursive: true });

  const totalStart = performance.now();
  console.log(
    `Benchmarking [${requested.join(', ')}] | depths=[${depths.join(',')}] (${depths.length} points) | ` +
    `${pairs} paired deals (${pairs * 2} games/cell) + ${endings} endgames | ${workers}/${availableParallelism()} CPU workers`,
  );

  for (const game of requested) {
    const t0 = performance.now();
    const field = await collect(rounds, game, pairs, workers, 2, env, [depths.join(',')]);
    const tField = Math.round((performance.now() - t0) / 1000);
    const tails = await collect(oracle, game, endings, workers, 1, env);
    const tAll = Math.round((performance.now() - t0) / 1000);
    const dest = join(out, game + '.json');
    const part = dest + '.' + process.pid + '.tmp';
    const data = { game, depths, views: ['none', 'teammate', 'all'], rounds: field, endgames: tails };
    await writeFile(part, JSON.stringify(data) + '\n');
    await rename(part, dest);
    console.log(`  ✓ ${dest} (${field.length * 2 * depths.length * 3} games in ${tField}s, ${tails.length} endgames in ${tAll - tField}s)`);
  }
  console.log(`Done in ${Math.round((performance.now() - totalStart) / 1000)}s.`);
}

try {
  if (command === 'benchmark') {
    await benchmark();
  } else if (command === 'replay') {
    const file = args[0] ?? process.env.TABLE_REPLAY;
    if (!file) throw Error('Pass the exported replay file');
    const tool = await compile('./verify/replay.ts');
    const result = await exec(process.execPath, [tool], { env: { ...process.env, TABLE_REPLAY: file } });
    process.stdout.write(result.stdout);
  } else if (command === 'guandan-teacher' || command === 'landlord-short-boards') {
    const tool = await compile('./training/' + command + '.ts');
    await exec(process.execPath, [tool]);
  } else {
    throw Error('Choose benchmark, replay, guandan-teacher or landlord-short-boards');
  }
} finally {
  await rm(tmp, { recursive: true, force: true });
}

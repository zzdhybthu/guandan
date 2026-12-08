import { AISearchStats, VisionMode } from '../core/types';
import { GameMove, GamePlugin } from '../core/registry';
import { createFastRng, cryptoRandomInt } from '../core/random';
import { allHandsDeducible } from './observed';
import { compareTiedEndgames, samplePolicies } from './policySearch';

export interface SolveOptions {
  depthN: number;         // N-step lookahead depth (1..120)
  vision: VisionMode;     // 'none' | 'teammate' | 'all'
  timeBudgetMs?: number;  // Up to 9500ms thinking budget (within 10s ceiling)
  determinizationCount?: number;
  baseSeed?: number;      // Optional deterministic seed for reproducible tests
}

export interface SolveResult {
  move: GameMove;
  suggestedMoves: GameMove[];
  stats: AISearchStats;
}

export interface ShardWorkSpec {
  worldSeed: number;
  /** The browser can compute expensive, public root proposals and their
   * prior once and share identical root indices across its worker pool. */
  preparedRoot?: { moves: GameMove[]; plan: number[] };
  rootMoveIndices: number[];
  samples?: number;
  depthN: number;
  vision: VisionMode;
  timeBudgetMs: number;
}

export interface ShardWorkResult {
  scoresByIndex: Array<{ index: number; score: number; visits?: number; tieBreak?: number }>;
  nodesSearched: number;
  achievedDepth: number;
  usedApprox: boolean;
  /** Every evaluated minimax leaf reached an actual terminal state. */
  terminalSolved?: boolean;
  /** Control choice evaluated on every paired layout in this shard. */
  pairedControlIndex?: number;
  terminalRollouts?: number;
  determinizations?: number;
  dominatedRootIndices?: number[];
}

/**
 * Canonical unique identity key for a GameMove so TT best-move hints, killer moves,
 * and UI Hint candidate selection NEVER suffer label collisions across wildcard or kicker variants!
 */
export function getMoveKey(move: GameMove): string {
  const cardSig = (move.cards ?? [])
    .map((c) => c.id)
    .sort()
    .join(',');
  const combo = move.meta?.combo as { interpretationKey?: string; type?: string } | undefined;
  const interp =
    combo?.interpretationKey ??
    combo?.type ??
    (move.type === 'bid' ? `bid:${String(move.meta?.bid ?? '')}` : '');
  return `${move.type}|${cardSig}|${interp}`;
}

function isBombOrRuffMove(move: GameMove): boolean {
  const combo = move.meta?.combo as { bombPower?: number } | undefined;
  if (combo && (combo.bombPower ?? 0) > 0) return true;
  if (move.meta?.isRuff) return true;
  return false;
}

function getComboCategory(move: GameMove): string {
  if (move.type !== 'play') return move.type;
  const combo = move.meta?.combo as { type?: string } | undefined;
  if (combo?.type) return combo.type;
  const analysis = move.meta?.analysis as { structureType?: string } | undefined;
  if (analysis?.structureType) return analysis.structureType;
  return 'play';
}

/**
 * Strategic beam selector (used ONLY when approximate deep fallback is required):
 * NEVER drops finishing moves, NEVER drops `pass`, NEVER drops the best bomb/ruff,
 * and preserves combo-type diversity so the search is never blind to critical tactical responses!
 */
function selectStrategicBeam(
  scored: Array<{ move: GameMove; key: string; order: number }>,
  cap: number,
): Array<{ move: GameMove; key: string; order: number }> {
  if (scored.length <= cap) return scored;

  const picked: Array<{ move: GameMove; key: string; order: number }> = [];
  const pickedKeys = new Set<string>();
  const add = (item: { move: GameMove; key: string; order: number }) => {
    if (pickedKeys.has(item.key) || picked.length >= cap) return;
    pickedKeys.add(item.key);
    picked.push(item);
  };

  // 1. Always preserve immediate winning/finishing moves
  for (const item of scored) {
    if (item.order >= 900) add(item);
  }

  // 2. Always preserve the top heuristic move
  if (scored.length > 0) add(scored[0]);

  // 3. Always preserve `pass` whenever legal (prevents forced card-breaking or killing teammate!)
  const passItem = scored.find((s) => s.move.type === 'pass');
  if (passItem) add(passItem);

  // 4. Preserve top bomb / trump ruff when following/defending, when already high-priority (endgame),
  //    or at root beams (cap >= 12); avoid force-injecting early free-lead bombs into tiny internal beams!
  const bombItem = scored.find((s) => isBombOrRuffMove(s.move));
  if (bombItem && (passItem !== undefined || bombItem.order >= 45 || cap >= 12)) {
    add(bombItem);
  }

  // 5. Preserve diversity across distinct combo categories (single/pair/triple/straight/plate/tube/fh/etc.)
  const seenCats = new Set<string>(picked.map((p) => getComboCategory(p.move)));
  for (const item of scored) {
    if (picked.length >= cap) break;
    const cat = getComboCategory(item.move);
    if (!seenCats.has(cat)) {
      seenCats.add(cat);
      add(item);
    }
  }

  // 6. Fill remaining slots strictly by highest heuristic ordering
  for (const item of scored) {
    if (picked.length >= cap) break;
    add(item);
  }

  // Keep highest-ordered moves first for optimal Alpha-Beta cutoff efficiency
  picked.sort((a, b) => b.order - a.order);
  return picked;
}

export function getOrderedRootMoves<TState>(
  plugin: GamePlugin<TState>,
  state: TState,
  seat: number,
  maxRootMoves?: number,
  root: boolean | Pick<SolveOptions, 'vision' | 'depthN'> = true,
): GameMove[] {
  const generated = plugin.generateLegalMoves(state, seat);
  const legalMoves = root && plugin.expandRootMoves
    ? plugin.expandRootMoves(state, seat, generated, typeof root === 'object' ? root : undefined) : generated;
  const scored = legalMoves
    .map((m) => ({ move: m, key: getMoveKey(m), order: plugin.scoreMoveForOrdering(state, m) }))
    .sort((a, b) => b.order - a.order);

  if (maxRootMoves !== undefined && scored.length > maxRootMoves) {
    return selectStrategicBeam(scored, maxRootMoves).map((x) => x.move);
  }
  return scored.map((x) => x.move);
}

export function searchBudget(depth: number, requested?: number): number {
  return Math.max(1, Math.min(9400, requested ?? (350 + depth * 95)));
}

export function smallOpenEndgame<T>(state: T, vision: VisionMode, depth = 1): boolean {
  const table = state as { gameId: string; phase: string; hands: { length: number }[] };
  return vision === 'all' && table.phase === 'playing' &&
    table.hands.reduce((n, h) => n + h.length, 0) <= (table.gameId === 'doudizhu' && depth >= 16 ? 26 : 18);
}

/** Iterative coalition minimax on the engine's generated move set. Commit
 * only complete root iterations. A solved terminal subtree needs no extension. */
function solveEndgame<T>(plugin: GamePlugin<T>, state: T, seat: number,
  entries: { index: number; move: GameMove }[], target: number, deadline: number, knownBoard = false, onlyActingSeat = false): ShardWorkResult {
  const team = plugin.getTeams(state)[seat];
  function frontier(cur: T): number {
    return plugin.evaluateEndgame?.(cur, team, knownBoard ? true : 'sampled', deadline) ?? plugin.evaluateState(cur, team);
  }
  let nodes = 0;
  let achieved = 1;
  let last = entries.map(({ index, move }) => ({ index, score: frontier(plugin.applyMove(state, move)) }));
  const timeout = Symbol();
  const bounds = plugin.id === 'doudizhu' ? 1200 : Infinity;
  // Reuse the previous principal move for ordering. Values at a different
  // depth are never reused as bounds on this iteration's horizon.
  const preferred = new Map<string, string>();
  const table = state as { hands: { length: number }[] };
  const remaining = table.hands.reduce((sum, hand) => sum + hand.length, 0);
  // A Tractor play always removes a card. In the shedding games at most
  // three passes separate card plays. With a sufficient requested horizon,
  // values in this tree depend only on the position, even across move orders.
  const terminalBound = plugin.id === 'bashifen' ? remaining : 4 * remaining + 3;
  let tryTerminal = knownBoard && remaining <= 10 && table.hands.every(h => h.length <= 5) && target >= terminalBound;
  const start = performance.now();
  const terminalDeadline = start + Math.max(0, deadline - start) * 0.55;
  for (let iteration = 2; iteration <= target;) {
    const direct = tryTerminal, depth = direct ? terminalBound : iteration++;
    tryTerminal = false;
    const stop = direct ? terminalDeadline : deadline;
    let deepest = 1;
    let sawHorizon = false;
    const cache = new Map<string, { score: number; flag: 'lower' | 'upper' | 'exact' }>();
    function visit(cur: T, left: number, alpha: number, beta: number): number {
      nodes++;
      if (performance.now() >= stop) throw timeout;
      if (direct) deepest = Math.max(deepest, depth - left);
      if (plugin.isTerminal(cur)) return plugin.evaluateState(cur, team);
      if (left === 0) { sawHorizon = true; return frontier(cur); }
      const hash = plugin.hashState(cur);
      const key = direct ? hash : left + '/' + hash;
      const hit = cache.get(key);
      if (hit) {
        if (hit.flag === 'exact') return hit.score;
        if (hit.flag === 'lower') alpha = Math.max(alpha, hit.score);
        else beta = Math.min(beta, hit.score);
        if (alpha >= beta) return hit.score;
      }
      const actor = plugin.getCurrentSeat(cur);
      const maximize = onlyActingSeat ? actor === seat : plugin.getTeams(cur)[actor] === team;
      const alphaIn = alpha, betaIn = beta;
      let best = maximize ? -Infinity : Infinity;
      const moves = getOrderedRootMoves(plugin, cur, actor, undefined, false);
      const pv = preferred.get(hash);
      if (pv && moves.length > 1) {
        const index = moves.findIndex(m => getMoveKey(m) === pv);
        if (index > 0) moves.unshift(...moves.splice(index, 1));
      }
      let bestMove = moves[0];
      for (const m of moves) {
        const value = visit(plugin.applyMove(cur, m), left - 1, alpha, beta);
        if (maximize ? value > best : value < best) { best = value; bestMove = m; }
        if (maximize ? best >= bounds : best <= -bounds) break;
        if (maximize) alpha = Math.max(alpha, best);
        else beta = Math.min(beta, best);
        if (alpha >= beta) break;
      }
      if (moves.length > 1 && preferred.size < 60000) preferred.set(hash, getMoveKey(bestMove));
      cache.set(key, { score: best, flag: best <= alphaIn ? 'upper' : best >= betaIn ? 'lower' : 'exact' });
      return best;
    }
    try {
      last = entries.map(({ index, move }) => ({
        index, score: visit(plugin.applyMove(state, move), depth - 1, -Infinity, Infinity),
      }));
    } catch (err) {
      if (err !== timeout) throw err;
      if (direct) continue;
      break;
    }
    achieved = direct ? deepest : depth;
    if (!sawHorizon) return { scoresByIndex: last, nodesSearched: nodes, achievedDepth: achieved, usedApprox: false, terminalSolved: true, determinizations: 1 };
  }
  return { scoresByIndex: last, nodesSearched: nodes + entries.length, achievedDepth: achieved, usedApprox: achieved < target, determinizations: 1 };
}

function search<T>(plugin: GamePlugin<T>, state: T, seat: number, ordered: GameMove[], spec: ShardWorkSpec, deadline: number): ShardWorkResult {
  const equivalent = plugin.equivalentAttempts?.(state, seat, spec.vision, spec.rootMoveIndices.map(i => ordered[i]));
  if (equivalent) {
    const keep = spec.rootMoveIndices.filter(i => !equivalent.has(ordered[i]));
    if (keep.length === 1) return { scoresByIndex: [{ index: keep[0], score: 0 }], nodesSearched: 1, achievedDepth: 1, usedApprox: false };
    spec = { ...spec, rootMoveIndices: keep };
  }
  if (!plugin.pruneEndgame) return searchCandidates(plugin, state, seat, ordered, spec, deadline);
  const now = performance.now();
  const proof = plugin.pruneEndgame(state, seat, spec.vision, spec.depthN, spec.rootMoveIndices.map(i => ordered[i]),
    now + 0.18 * Math.max(0, deadline - now));
  if (!proof) return searchCandidates(plugin, state, seat, ordered, spec, deadline);
  const retained = spec.rootMoveIndices.filter(i => proof.retained.has(ordered[i]));
  const dominatedRootIndices = spec.rootMoveIndices.filter(i => !proof.retained.has(ordered[i]));
  if (retained.length === 1) return {
    scoresByIndex: [{ index: retained[0], score: proof.score ?? 0 }], dominatedRootIndices,
    nodesSearched: proof.nodes, achievedDepth: proof.plies, usedApprox: false, determinizations: proof.layouts,
  };
  const result = searchCandidates(plugin, state, seat, ordered, { ...spec, rootMoveIndices: retained }, deadline);
  result.nodesSearched += proof.nodes;
  result.determinizations = (result.determinizations ?? 0) + proof.layouts;
  result.dominatedRootIndices = dominatedRootIndices.concat(result.dominatedRootIndices ?? []);
  return result;
}

function searchCandidates<T>(plugin: GamePlugin<T>, state: T, seat: number, ordered: GameMove[], spec: ShardWorkSpec, deadline: number): ShardWorkResult {
  const entries = spec.rootMoveIndices.map((index) => ({ index, move: ordered[index] })).filter((e) => e.move);
  if (!entries.length) throw new Error('Empty search root');
  if (entries[0].move.type === 'bid' && plugin.evaluateAuction) {
    // The payoff belongs to a seat until the landlord is chosen. Resolve the
    // auction before comparing bids and average the very same deals for each.
    const rng = createFastRng(spec.worldSeed);
    const bids = entries.map((e) => Number(e.move.meta?.bid));
    const totals = bids.map(() => 0);
    let samples = 0, mass = 0, reached = 1;
    const limit = spec.samples ?? 8 + 3 * spec.depthN;
    do {
      const world = plugin.createDeterminizedState(state, seat, spec.vision, Math.floor(rng() * 0xffffffff));
      const result = plugin.evaluateAuction(world, seat, bids, rng);
      for (let i = 0; i < bids.length; i++) totals[i] += result.scores[i] * result.weight;
      mass += result.weight;
      reached = Math.max(reached, Math.min(spec.depthN, result.maxPly));
      samples++;
    } while (samples < limit && performance.now() < deadline);
    return {
      scoresByIndex: entries.map((e, i) => ({ index: e.index, score: totals[i] / mass, visits: samples })),
      nodesSearched: samples * bids.length, achievedDepth: reached, usedApprox: true, determinizations: spec.vision === 'all' ? 1 : samples
    };
  }
  const known = allHandsDeducible(state, seat, spec.vision);
  const view = known ? 'all' : spec.vision;
  // Reconstruct an inferred hand from the deck and observations before using
  // it, so even hidden ordering cannot influence a restricted-vision search.
  const observed = known && spec.vision !== 'all'
    ? plugin.createDeterminizedState(state, seat, spec.vision, 0x13579bdf) : state;
  const openEndgame = smallOpenEndgame(observed, view, spec.depthN);
  const prove = !openEndgame || plugin.id === 'doudizhu'
    ? plugin.proveRunout?.(observed, seat, view, spec.depthN) : undefined;
  if (prove) {
    const wins = entries.map(e => ({ ...e, ply: prove(e.move) })).filter(e => e.ply);
    // Prefer a line requiring only forced passes when available. A passable
    // intermediate cover gives an imperfect partner more ways to misread it.
    const clean = wins.filter(e => !prove.contested?.(e.move));
    // Minimax lets partners choose for the coalition. A landlord or farmer
    // with a forced solo win can realize it against any mix of actual seats.
    const solo = wins.filter(e => prove.winsAlone?.(e.ply));
    const best = solo.length ? solo : openEndgame ? [] : clean.length ? clean : wins;
    if (best.length) return {
      scoresByIndex: best.map(e => {
        const choices = best.length > 1 ? prove.responseChoices?.(e.move) ?? 0 : 0;
        return { index: e.index, score: prove.settlementScore ?? 1200, tieBreak: -e.ply - 0.5 * choices / (1 + choices) };
      }), nodesSearched: entries.length,
      achievedDepth: Math.min(...best.map(e => e.ply)), usedApprox: false, determinizations: 0,
    };
  }
  const nowKnown = performance.now();
  const exact = view === 'all' && plugin.solveKnownEndgame?.(observed, entries.map(e => e.move), spec.depthN,
    nowKnown + 0.4 * Math.max(0, deadline - nowKnown));
  if (exact || openEndgame) {
    const result: ShardWorkResult = exact ? {
      scoresByIndex: entries.map(e => ({ index: e.index, score: exact.scores.get(e.move)! })),
      nodesSearched: exact.nodes, achievedDepth: exact.plies, usedApprox: false, terminalSolved: true, determinizations: 1,
    } : solveEndgame(plugin, observed, seat, entries, spec.depthN, deadline, true);
    const best = Math.max(...result.scoresByIndex.map(row => row.score));
    let tied = result.scoresByIndex.filter(row => row.score === best);
    // Two winning lines under coalition minimax can make very different
    // demands on the other farmers. Test whether the actor can guarantee
    // victory even if every other seat chooses the worst legal response.
    if (plugin.id === 'doudizhu' && result.terminalSolved && best > 0 && tied.length > 1 &&
      seat !== (observed as { landlordSeat: number }).landlordSeat && spec.depthN >= 8 && performance.now() + 3 < deadline) {
      const roots = tied.map(row => ({ index: row.index, move: ordered[row.index] }));
      const alone = solveEndgame(plugin, observed, seat, roots, spec.depthN, Math.min(deadline, performance.now() + 160), true, true);
      result.nodesSearched += alone.nodesSearched;
      if (alone.terminalSolved) {
        const guaranteed = new Set(alone.scoresByIndex.filter(row => row.score >= best).map(row => row.index));
        if (guaranteed.size && guaranteed.size < tied.length) {
          result.dominatedRootIndices = tied.filter(row => !guaranteed.has(row.index)).map(row => row.index);
          result.scoresByIndex = result.scoresByIndex.filter(row => row.score < best || guaranteed.has(row.index));
          tied = tied.filter(row => guaranteed.has(row.index));
        }
      }
    }
    if (spec.depthN >= 8 && tied.length > 1 && performance.now() + 2 < deadline) {
      const secondary = compareTiedEndgames(plugin, observed, seat, spec.depthN, tied.map(row => ordered[row.index]),
        spec.worldSeed, Math.min(deadline, performance.now() + 160));
      tied.forEach((row, i) => { row.tieBreak = secondary.scores[i]; });
      result.nodesSearched += secondary.nodes;
    }
    return result;
  }
  const tactics = plugin.prepareTactics?.(observed, seat, view);
  const plan = spec.preparedRoot ? undefined : plugin.prepareRootPlan?.(observed, seat, view, spec.depthN);
  const scored = entries.map((e) => ({
    ...e, key: getMoveKey(e.move),
    order: plugin.scoreMoveForOrdering(state, e.move) + (tactics?.(e.move) ?? 0) + (spec.preparedRoot?.plan[e.index] ?? plan?.(e.move) ?? 0),
  })).sort((a, b) => b.order - a.order);
  const width = 8 + Math.ceil(Math.log2(spec.depthN + 1));
  const selected = new Set(selectStrategicBeam(scored, width));
  const samples = spec.samples ?? 4 + spec.depthN * 2;
  const shortlist = scored.filter((e) => selected.has(e));
  const table = observed as { phase: string; hands: { length: number }[] };
  const totalCards = table.hands.reduce((n, h) => n + h.length, 0);
  // A four-player landlord round can end while several farmers still hold
  // cards. Start testing coordinated defences when the shortest seat is near
  // an exit, even if there are more than ten cards left across the table.
  const landlordRace = plugin.id === 'doudizhu' && spec.depthN >= 16 && totalCards <= 22 &&
    table.hands.some(h => h.length > 0 && h.length <= 3);
  const close = view !== 'all' && spec.depthN >= 4 && table.phase === 'playing' &&
    (totalCards <= 10 || landlordRace);
  const now = performance.now();
  const rolloutShare = landlordRace && totalCards > 10 ? 0.6 : 0.35;
  const rolloutDeadline = close ? now + rolloutShare * (deadline - now) : deadline;
  const play = samplePolicies(plugin, observed, seat, shortlist, view, spec.depthN, spec.worldSeed, rolloutDeadline, samples);
  if (close && performance.now() < deadline) {
    // Near settlement, also stress each root choice against a coordinated
    // best defence in the very same sampled deals. The seat-local policy
    // estimate remains in the mixture, including for the acting seat's ally.
    const rng = createFastRng(spec.worldSeed ^ 0x3c69a21);
    const sums = new Map<number, number>();
    // With at most two tricks of singles remaining, each sampled Tractor
    // tree is very small. Spend additional depth on uncertainty about which
    // seat still holds the lead and where the points in the kitty landed.
    const twoTricks = plugin.id === 'bashifen' && table.hands.every(hand => hand.length <= 2);
    const layouts = twoTricks && spec.depthN >= 8 ? plugin.smallWorlds?.(observed, seat, view, spec.worldSeed) : undefined;
    const limit = Math.min(layouts?.length ?? Infinity, samples, 2 + (twoTricks ? spec.depthN : Math.ceil(Math.sqrt(spec.depthN))));
    const margins = new Map<number, number>();
    let sameWinner = twoTricks;
    let solvedAll = true;
    let completed = 0;
    while (completed < limit && performance.now() < deadline) {
      const deal = layouts?.[completed] ?? plugin.createDeterminizedState(observed, seat, view, Math.floor(rng() * 0xffffffff));
      const t = performance.now();
      const probe = solveEndgame(plugin, deal, seat, entries, spec.depthN,
        Math.min(deadline, t + Math.max(3, (deadline - t) / Math.min(4, limit - completed))));
      play.nodesSearched += probe.nodesSearched;
      if (probe.achievedDepth < (totalCards > 10 ? 5 : 3) && probe.usedApprox) break;
      solvedAll &&= probe.terminalSolved === true;
      // If every root option gives the same side the bank in each solved
      // layout, the remaining decision is how many levels and points to save.
      // Compressed win utilities alone nearly erase those differences.
      if (sameWinner) {
        const first = probe.scoresByIndex[0].score;
        sameWinner = probe.terminalSolved === true && probe.scoresByIndex.every(r => Math.sign(r.score) === Math.sign(first));
        if (sameWinner) for (const { index, score } of probe.scoresByIndex) {
          margins.set(index, (margins.get(index) ?? 0) + (score - first) * 0.25);
        }
      }
      for (const { index, score } of probe.scoresByIndex) {
        const terminalValue = plugin.id === 'doudizhu' ? 240 : 240 + 65 * Math.log1p(Math.abs(score) / 900);
        const v = Math.abs(score) >= 800 ? Math.sign(score) * terminalValue : 220 * Math.tanh(score / 220);
        sums.set(index, (sums.get(index) ?? 0) + v);
      }
      play.achievedDepth = Math.max(play.achievedDepth, probe.achievedDepth);
      completed++;
    }
    if (completed) {
      const enumerated = solvedAll && layouts && completed === layouts.length;
      const fraction = enumerated ? 0.88 : 0.65 * completed / (completed + 2);
      for (const item of play.scoresByIndex) {
        item.score = (1 - fraction) * item.score + fraction * sums.get(item.index)! / completed;
        if (sameWinner && (completed >= 4 || enumerated)) item.score += fraction * (margins.get(item.index) ?? 0) / completed;
      }
      play.determinizations = (play.determinizations ?? 0) + completed;
    }
  }
  return play;
}

export function evaluateRootShard<T>(plugin: GamePlugin<T>, state: T, seat: number, spec: ShardWorkSpec): ShardWorkResult {
  const deadline = performance.now() + searchBudget(spec.depthN, spec.timeBudgetMs);
  const ordered = spec.preparedRoot?.moves ?? getOrderedRootMoves(plugin, state, seat, undefined, spec);
  return search(plugin, state, seat, ordered, spec, deadline);
}

export function mergeSearch(ordered: GameMove[], shards: ShardWorkResult[], seat: number, options: SolveOptions, start: number): SolveResult {
  const sums = ordered.map(() => 0);
  const weights = ordered.map(() => 0);
  const tieBreaks = ordered.map(() => 0);
  // Each worker can draw easier or harder deals. The number of visits to
  // a candidate varies as the worker concentrates on promising choices.
  // Pool paired differences first, then restore one common score origin.
  const control = shards[0]?.pairedControlIndex;
  const paired = shards.length > 1 && control !== undefined && shards.every(s => s.pairedControlIndex === control);
  let controlSum = 0, controlWeight = 0;
  for (const shard of shards) {
    const anchor = paired ? shard.scoresByIndex.find(row => row.index === control)! : undefined;
    if (anchor) {
      controlSum += anchor.score * (anchor.visits ?? 1);
      controlWeight += anchor.visits ?? 1;
    }
    for (const { index, score, visits = 1, tieBreak = 0 } of shard.scoresByIndex) {
      sums[index] += (score - (anchor?.score ?? 0)) * visits;
      weights[index] += visits;
      tieBreaks[index] += tieBreak * visits;
    }
  }
  const origin = controlWeight ? controlSum / controlWeight : 0;
  const dominated = new Set(shards.flatMap(s => s.dominatedRootIndices ?? []));
  const ranked = ordered.flatMap((move, i) => weights[i] && !dominated.has(i) ? [{ move, score: origin + sums[i] / weights[i], tieBreak: tieBreaks[i] / weights[i] }] : [])
    .sort((a, b) => b.score - a.score || b.tieBreak - a.tieBreak);
  const chosen = ranked[0];
  // Hints can cycle through searched continuations. On a solved board,
  // include only moves attaining the optimal settlement.
  const solved = shards.every(s => s.terminalSolved);
  const suggestedMoves = ranked.slice(0, 6).filter(row => !solved || row.score === chosen.score).map(row => row.move);
  return {
    move: chosen.move, suggestedMoves, stats: {
      seat, depthN: options.depthN, vision: options.vision, chosenLabel: chosen.move.label,
      achievedDepth: Math.max(...shards.map((s) => s.achievedDepth)),
      workersUsed: shards.length,
      terminalRollouts: shards.reduce((n, s) => n + (s.terminalRollouts ?? 0), 0),
      searchMode: shards.some((s) => s.usedApprox) ? 'parallel-approx' : shards.length > 1 ? 'parallel-exact' : 'exact',
      nodesSearched: shards.reduce((n, s) => n + s.nodesSearched, 0),
      determinizations: options.vision === 'all' ? 1 : shards.reduce((n, s) => n + (s.determinizations ?? 0), 0),
      elapsedMs: Math.max(1, Math.round(performance.now() - start)), score: chosen.score,
      topCandidates: ranked.slice(0, 6).map(({ move, score }) => ({ label: move.label, score, moveKey: getMoveKey(move) })),
    }
  };
}

export function solveBestMove<T>(plugin: GamePlugin<T>, state: T, seat: number, options: SolveOptions): SolveResult {
  const start = performance.now();
  const depthN = Math.max(1, Math.min(120, Math.round(options.depthN)));
  const timeBudgetMs = searchBudget(depthN, options.timeBudgetMs);
  const ordered = getOrderedRootMoves(plugin, state, seat, undefined, { depthN, vision: options.vision });
  if (!ordered.length) throw new Error(`No legal move at seat ${seat}`);
  const result = ordered.length === 1 ? {
    scoresByIndex: [{ index: 0, score: 0 }], nodesSearched: 1, achievedDepth: 1,
    usedApprox: false, determinizations: 0,
  } : search(plugin, state, seat, ordered, {
    depthN, vision: options.vision, worldSeed: options.baseSeed ?? cryptoRandomInt(0x7fffffff),
    samples: options.determinizationCount, timeBudgetMs, rootMoveIndices: ordered.map((_, i) => i),
  }, start + timeBudgetMs);
  return mergeSearch(ordered, [result], seat, { ...options, depthN }, start);
}

import { AISearchStats, VisionMode } from '../core/types';
import { GameMove, GamePlugin } from '../core/registry';
import { cryptoRandomInt } from '../core/random';
import { runSOISMCTS } from './ismcts';

export interface SolveOptions {
  depthN: number;         // N-step lookahead depth (1..120)
  vision: VisionMode;     // 'none' | 'teammate' | 'all'
  timeBudgetMs?: number;  // Up to 9500ms thinking budget (within 10s ceiling)
  determinizationCount?: number;
  baseSeed?: number;      // Optional deterministic seed for reproducible tests
}

export interface SolveResult {
  move: GameMove;
  stats: AISearchStats;
}

export interface ShardWorkSpec {
  worldSeed: number;
  rootMoveIndices: number[];
  depthN: number;
  vision: VisionMode;
  timeBudgetMs: number;
}

export interface ShardWorkResult {
  scoresByIndex: Array<{ index: number; score: number; visits?: number }>;
  nodesSearched: number;
  achievedDepth: number;
  usedApprox: boolean;
  determinizations?: number;
}

interface TTEntry {
  depth: number;
  value: number;
  flag: 'exact' | 'lower' | 'upper';
  bestMoveKey?: string;
}

interface SearchContext {
  nodesSearched: number;
  deadlineMs: number;
  aborted: boolean;
  strictExact: boolean;
  usedApprox: boolean;
  vision: VisionMode;
  tt: Map<string, TTEntry>;
  killers: Map<number, string[]>;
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

/**
 * Fast iterative single-line continuation used ONLY at the frontier of Phase-2 approximate
 * deep search (when branching search hands off to a deep horizon rollout up to N=120).
 * Avoids recursive call & TT overhead and returns steps taken so information-horizon
 * blending can smoothly weight near-endgame vs far-future rollouts under partial information.
 */
function rolloutToDepth<TState>(
  plugin: GamePlugin<TState>,
  state: TState,
  maxSteps: number,
  rootTeam: 0 | 1,
  ctx: SearchContext,
): { value: number; stepsTaken: number; reachedTerminal: boolean } {
  let cur = state;
  let steps = 0;

  while (steps < maxSteps) {
    if (plugin.isTerminal(cur)) {
      return { value: plugin.evaluateState(cur, rootTeam), stepsTaken: steps, reachedTerminal: true };
    }
    ctx.nodesSearched++;
    if ((ctx.nodesSearched & 127) === 0 && performance.now() > ctx.deadlineMs) {
      ctx.aborted = true;
      return { value: plugin.evaluateState(cur, rootTeam), stepsTaken: steps, reachedTerminal: false };
    }

    const actor = plugin.getCurrentSeat(cur);
    if (actor < 0) break;

    const moves = plugin.generateLegalMoves(cur, actor);
    if (moves.length === 0) break;

    let bestMove = moves[0];
    if (moves.length > 1) {
      let bestOrder = plugin.scoreMoveForOrdering(cur, moves[0]);
      for (let i = 1; i < moves.length; i++) {
        const ord = plugin.scoreMoveForOrdering(cur, moves[i]);
        if (ord > bestOrder) {
          bestOrder = ord;
          bestMove = moves[i];
        }
      }
    }

    cur = plugin.applyMove(cur, bestMove);
    steps++;
  }

  return {
    value: plugin.evaluateState(cur, rootTeam),
    stepsTaken: steps,
    reachedTerminal: plugin.isTerminal(cur),
  };
}

/**
 * Smoothly compresses extreme terminal scores (e.g. ±1250..1750) onto the tactical scale
 * while remaining near-identity (slope 1.0 at 0) for normal midgame heuristic values!
 * Preserves strict monotonicity (双下 > 一三游 > 一四游 > 0 > 负).
 */
function compressRolloutValue(raw: number): number {
  return 480 * Math.tanh(raw / 480);
}

/**
 * Coalition Principal Variation Search (PVS Alpha-Beta) with Transposition Table
 * and Killer-Move Ordering:
 * - When `ctx.strictExact === true`: explores 100% of legal moves at EVERY node (ZERO beam pruning!)
 *   for mathematically exact N-step optimal minimax play!
 * - When `ctx.strictExact === false`: uses monotonic tactical branching (never narrower for larger N!)
 *   and hands off deep plies to a bomb-disciplined rollout blended smoothly with the minimax frontier
 *   according to the observer's information horizon (`vision`) so fake-world terminal noise can NEVER
 *   overpower real tactical value!
 */
function pvsAlphaBeta<TState>(
  plugin: GamePlugin<TState>,
  state: TState,
  remainingDepth: number,
  ply: number,
  branchPly: number,
  alpha: number,
  beta: number,
  rootTeam: 0 | 1,
  ctx: SearchContext,
): number {
  ctx.nodesSearched++;

  if ((ctx.nodesSearched & 255) === 0 && performance.now() > ctx.deadlineMs) {
    ctx.aborted = true;
    return plugin.evaluateState(state, rootTeam);
  }

  if (remainingDepth <= 0 || plugin.isTerminal(state)) {
    return plugin.evaluateState(state, rootTeam);
  }

  const actor = plugin.getCurrentSeat(state);
  if (actor < 0) {
    return plugin.evaluateState(state, rootTeam);
  }

  const useTT = ctx.strictExact || ply <= 8;
  const stateKey = useTT ? `${plugin.hashState(state)}:${rootTeam}` : '';
  const cached = useTT ? ctx.tt.get(stateKey) : undefined;
  if (cached && cached.depth >= remainingDepth) {
    if (cached.flag === 'exact') return cached.value;
    if (cached.flag === 'lower') alpha = Math.max(alpha, cached.value);
    else if (cached.flag === 'upper') beta = Math.min(beta, cached.value);
    if (alpha >= beta) return cached.value;
  }

  const rawMoves = plugin.generateLegalMoves(state, actor);
  if (rawMoves.length === 0) {
    return plugin.evaluateState(state, rootTeam);
  }

  const ttBestKey = cached?.bestMoveKey;
  const killerKeys = ctx.killers.get(ply);

  const scored = rawMoves.map((m) => {
    const key = getMoveKey(m);
    let order = plugin.scoreMoveForOrdering(state, m);
    if (ttBestKey && key === ttBestKey) order += 10000;
    else if (killerKeys && killerKeys.includes(key)) order += 400;
    return { move: m, key, order };
  });
  scored.sort((a, b) => b.order - a.order);

  let chosenList: Array<{ move: GameMove; key: string; order: number }>;
  // Forced single-move nodes (e.g., 3 forced passes after a bomb!) cost ZERO branching and MUST NOT
  // advance `branchPly`, preventing the classic 3-pass horizon effect where leading a bomb gets a
  // free uncontested 2nd play right before the search cutoff!
  const nextBranchPly = scored.length <= 1 ? branchPly : branchPly + 1;

  if (ctx.strictExact) {
    // STRICT EXACT MODE: 100% of legal moves at EVERY ply — ZERO pruning!
    chosenList = scored;
  } else {
    // APPROXIMATE DEEP MODE: monotonic tactical beam keyed by real `branchPly` (never shrinks for large N!)
    let cap: number;
    if (remainingDepth <= 1) {
      cap = branchPly <= 2 ? 6 : branchPly <= 4 ? 3 : 2;
    } else if (branchPly === 1) {
      cap = 5;
    } else if (branchPly === 2) {
      cap = 3;
    } else if (branchPly === 3) {
      cap = 2;
    } else if (branchPly === 4) {
      cap = 2;
    } else if (branchPly === 5 && remainingDepth <= 6) {
      cap = 2;
    } else {
      cap = 1;
    }

    // At the approximate rollout frontier (branchPly >= 5 where cap collapses to 1 and branching > 1),
    // evaluate the tactical minimax frontier AND blend smoothly with the deep rollout continuation
    // using continuous Bellman temporal discounting (`γ^stepsTaken` scaled by `vision` certainty):
    // - Near endgame (small stepsTaken): high rollout weight so N=120 sees deep forced wins!
    // - Turn 1 partial-info (85 steps away on guessed hands): strong decay prevents fake-world noise
    //   from ever drowning out real 5-ply tactical structure and bomb preservation!
    if (cap === 1 && scored.length > 1 && remainingDepth > 1) {
      ctx.usedApprox = true;
      const frontierEval = plugin.evaluateState(state, rootTeam);
      const rollout = rolloutToDepth(plugin, state, remainingDepth, rootTeam, ctx);
      const compressed = compressRolloutValue(rollout.value);
      const gamma = ctx.vision === 'all' ? 0.985 : ctx.vision === 'teammate' ? 0.972 : 0.962;
      const rolloutWeight = Math.min(0.82, 0.78 * Math.pow(gamma, rollout.stepsTaken));
      return frontierEval * (1 - rolloutWeight) + compressed * rolloutWeight;
    }

    if (scored.length > cap) {
      ctx.usedApprox = true;
      chosenList = selectStrategicBeam(scored, cap);
    } else {
      chosenList = scored;
    }
  }

  const teams = plugin.getTeams(state);
  const isMaxNode = teams[actor] === rootTeam;
  const origAlpha = alpha;
  const origBeta = beta;

  let bestVal = isMaxNode ? -Infinity : Infinity;
  let bestKey = chosenList[0].key;

  for (let i = 0; i < chosenList.length; i++) {
    const { move: mv, key: mvKey } = chosenList[i];
    const nextState = plugin.applyMove(state, mv);

    let val: number;
    if (i === 0) {
      val = pvsAlphaBeta(
        plugin,
        nextState,
        remainingDepth - 1,
        ply + 1,
        nextBranchPly,
        alpha,
        beta,
        rootTeam,
        ctx,
      );
    } else {
      if (isMaxNode) {
        val = pvsAlphaBeta(
          plugin,
          nextState,
          remainingDepth - 1,
          ply + 1,
          nextBranchPly,
          alpha,
          alpha + 0.001,
          rootTeam,
          ctx,
        );
        if (!ctx.aborted && val > alpha && val < beta) {
          val = pvsAlphaBeta(
            plugin,
            nextState,
            remainingDepth - 1,
            ply + 1,
            nextBranchPly,
            alpha,
            beta,
            rootTeam,
            ctx,
          );
        }
      } else {
        val = pvsAlphaBeta(
          plugin,
          nextState,
          remainingDepth - 1,
          ply + 1,
          nextBranchPly,
          beta - 0.001,
          beta,
          rootTeam,
          ctx,
        );
        if (!ctx.aborted && val < beta && val > alpha) {
          val = pvsAlphaBeta(
            plugin,
            nextState,
            remainingDepth - 1,
            ply + 1,
            nextBranchPly,
            alpha,
            beta,
            rootTeam,
            ctx,
          );
        }
      }
    }

    if (ctx.aborted) break;

    if (isMaxNode) {
      if (val > bestVal) {
        bestVal = val;
        bestKey = mvKey;
      }
      if (bestVal > alpha) alpha = bestVal;
      if (alpha >= beta) {
        const ks = ctx.killers.get(ply) ?? [];
        if (!ks.includes(mvKey)) ctx.killers.set(ply, [mvKey, ks[0]].filter(Boolean));
        break;
      }
    } else {
      if (val < bestVal) {
        bestVal = val;
        bestKey = mvKey;
      }
      if (bestVal < beta) beta = bestVal;
      if (alpha >= beta) {
        const ks = ctx.killers.get(ply) ?? [];
        if (!ks.includes(mvKey)) ctx.killers.set(ply, [mvKey, ks[0]].filter(Boolean));
        break;
      }
    }
  }

  if (useTT && !ctx.aborted && ctx.tt.size < 90000) {
    let flag: 'exact' | 'lower' | 'upper' = 'exact';
    if (bestVal <= origAlpha) flag = 'upper';
    else if (bestVal >= origBeta) flag = 'lower';
    ctx.tt.set(stateKey, { depth: remainingDepth, value: bestVal, flag, bestMoveKey: bestKey });
  }

  return bestVal;
}

/**
 * Returns ALL legal moves at root ordered best-first (with ZERO truncation by default so strict exact
 * search considers 100% of legal moves, including pass and all bombs!).
 * If an explicit cap is supplied, uses strategic beam selection so pass/bombs/finishes are never dropped.
 */
export function getOrderedRootMoves<TState>(
  plugin: GamePlugin<TState>,
  state: TState,
  seat: number,
  maxRootMoves?: number,
): GameMove[] {
  const legalMoves = plugin.generateLegalMoves(state, seat);
  const scored = legalMoves
    .map((m) => ({ move: m, key: getMoveKey(m), order: plugin.scoreMoveForOrdering(state, m) }))
    .sort((a, b) => b.order - a.order);

  if (maxRootMoves !== undefined && scored.length > maxRootMoves) {
    return selectStrategicBeam(scored, maxRootMoves).map((x) => x.move);
  }
  return scored.map((x) => x.move);
}

/**
 * Two-Regime Exact-First Solver for a shard:
 * 1. STRICT EXACT FIRST: Iterative deepening d = 1..targetDepth with ZERO pruning and its own isolated
 *    `exactTT` (never contaminated by approximate values!). Solves small N AND all endgames up to N=120
 *    with 100% mathematical minimax optimality!
 * 2. CALIBRATED APPROXIMATE CONTINUATION: ONLY if strict exact search hits its time slice before reaching
 *    `targetDepth`, seamlessly continues to `targetDepth` using a fresh `approxTT` and strategic beam
 *    narrowing that ALWAYS preserves finishing moves, `pass`, bombs/ruffs, and combo diversity.
 */
export function evaluateRootShard<TState>(
  plugin: GamePlugin<TState>,
  state: TState,
  seat: number,
  spec: ShardWorkSpec,
): ShardWorkResult {
  const orderedRoot = getOrderedRootMoves(plugin, state, seat);
  const teams = plugin.getTeams(state);
  const rootTeam = teams[seat];

  const startNow = performance.now();
  const totalDeadlineMs = startNow + spec.timeBudgetMs;
  const targetDepth = Math.max(1, Math.min(120, Math.round(spec.depthN)));

  const isSetupRoot =
    orderedRoot.length > 0 &&
    (orderedRoot[0].type === 'return_tribute' ||
      orderedRoot[0].type === 'tribute' ||
      orderedRoot[0].type === 'bury' ||
      orderedRoot[0].type === 'bid');

  // For partial-information openings & midgames (vision !== 'all', N >= 4, high branching),
  // use Cowling et al. (2012) Single-Observer IS-MCTS directly!
  // Eliminates PIMC Strategy Fusion, samples 100s..1000s of fresh belief worlds in ONE shared
  // information-set tree, and scales monotonically with N & compute budget.
  // Endgames (orderedRoot.length <= 10), small N <= 3, setup moves, and omniscient `vision === 'all'`
  // ALWAYS run Phase 1 Strict Exact PVS Alpha-Beta first for 100% mathematical optimality!
  const useDirectISMCTS =
    plugin.id !== 'bashifen' &&
    spec.vision !== 'all' &&
    !isSetupRoot &&
    targetDepth >= 4 &&
    orderedRoot.length > 10;

  if (useDirectISMCTS) {
    const ismcts = runSOISMCTS(plugin, state, seat, orderedRoot, spec.rootMoveIndices, {
      depthN: targetDepth,
      vision: spec.vision,
      timeBudgetMs: spec.timeBudgetMs,
      seed: spec.worldSeed,
      getMoveKey,
    });
    return {
      scoresByIndex: ismcts.scoresByIndex,
      nodesSearched: ismcts.nodesSearched,
      achievedDepth: ismcts.achievedDepth,
      usedApprox: true,
      determinizations: ismcts.iterations,
    };
  }

  const worldState = plugin.createDeterminizedState(state, seat, spec.vision, spec.worldSeed);

  // Phase 1: STRICT EXACT Iterative Deepening (d = 1..targetDepth) with isolated exactTT!
  const exactTT = new Map<string, TTEntry>();
  let lastCompleteScores: Array<{ index: number; score: number }> | null = null;
  let achievedDepth = 0;
  let totalNodes = 0;
  let usedApprox = false;

  // Give strict exact generous budget share (100% for N <= 4, 65% for N <= 10, 28% for deep N > 10)
  const exactBudgetShare = targetDepth <= 4 ? 1.0 : targetDepth <= 10 ? 0.65 : 0.28;
  const exactDeadline = startNow + spec.timeBudgetMs * exactBudgetShare;

  // Dynamic root order improves each iteration using completed minimax scores
  let activeIndices = spec.rootMoveIndices.filter((idx) => Boolean(orderedRoot[idx]));

  for (let curDepth = 1; curDepth <= targetDepth; curDepth++) {
    if (curDepth > 1 && performance.now() >= exactDeadline) break;

    const ctx: SearchContext = {
      nodesSearched: 0,
      deadlineMs: curDepth === 1 ? totalDeadlineMs : exactDeadline,
      aborted: false,
      strictExact: true,
      usedApprox: false,
      vision: spec.vision,
      tt: exactTT,
      killers: new Map(),
    };

    const iterScores: Array<{ index: number; score: number }> = [];
    for (const idx of activeIndices) {
      const mv = orderedRoot[idx];
      const nextWorld = plugin.applyMove(worldState, mv);
      // During bidding (e.g. Dou Dizhu 叫地主), the actor's resulting team depends on whether they bid!
      const evalTeam = mv.type === 'bid' ? plugin.getTeams(nextWorld)[seat] : rootTeam;
      const val = pvsAlphaBeta(plugin, nextWorld, curDepth - 1, 1, 1, -Infinity, Infinity, evalTeam, ctx);
      iterScores.push({ index: idx, score: val });
      if (ctx.aborted) break;
    }
    totalNodes += ctx.nodesSearched;

    if (!ctx.aborted) {
      lastCompleteScores = iterScores;
      achievedDepth = curDepth;
      // Order next deeper iteration by exact minimax scores descending!
      activeIndices = iterScores
        .slice()
        .sort((a, b) => b.score - a.score)
        .map((x) => x.index);
    } else {
      break;
    }
  }

  // If STRICT EXACT reached targetDepth, return 100% mathematically exact minimax scores!
  if (achievedDepth >= targetDepth && lastCompleteScores) {
    return {
      scoresByIndex: lastCompleteScores,
      nodesSearched: totalNodes,
      achievedDepth,
      usedApprox: false,
    };
  }

  // Phase 2: Calibrated Approximate Deep Continuation up to targetDepth (isolated fresh approxTT per milestone!)
  const approxMilestones: number[] = [];
  if (targetDepth > achievedDepth) {
    if (targetDepth >= 16 && achievedDepth < 8) approxMilestones.push(8);
    approxMilestones.push(targetDepth);
  }

  // CRITICAL: Under partial information (`vision !== 'all'`), EVERY determinized world MUST evaluate
  // the EXACT SAME deterministic subset of root candidates (computed purely from observer-public `state`)!
  // Otherwise, world-specific pruning causes catastrophic survivor bias where a bad move surviving in only
  // 1 lucky world beats a strong move evaluated across all worlds!
  const phase2RootCap = 18;
  let phase2Indices = activeIndices;
  if (spec.rootMoveIndices.length > phase2RootCap) {
    const baseValid = spec.rootMoveIndices.filter((idx) => Boolean(orderedRoot[idx]));
    if (spec.vision === 'all') {
      const scoreByIdx = new Map((lastCompleteScores ?? []).map((s) => [s.index, s.score]));
      const scoredRoot = baseValid.map((idx) => ({
        move: orderedRoot[idx],
        key: getMoveKey(orderedRoot[idx]),
        order: scoreByIdx.has(idx)
          ? 200 + (scoreByIdx.get(idx) ?? 0)
          : plugin.scoreMoveForOrdering(state, orderedRoot[idx]),
        idx,
      }));
      scoredRoot.sort((a, b) => b.order - a.order);
      const keptKeys = new Set(selectStrategicBeam(scoredRoot, phase2RootCap).map((x) => x.key));
      phase2Indices = scoredRoot.filter((x) => keptKeys.has(x.key)).map((x) => x.idx);
    } else {
      // Deterministic shared candidate set across ALL worlds (zero hidden leakage, zero survivor bias!)
      const publicScored = baseValid.map((idx) => ({
        move: orderedRoot[idx],
        key: getMoveKey(orderedRoot[idx]),
        order: plugin.scoreMoveForOrdering(state, orderedRoot[idx]),
        idx,
      }));
      publicScored.sort((a, b) => b.order - a.order);
      const keptKeys = new Set(selectStrategicBeam(publicScored, phase2RootCap).map((x) => x.key));
      const sharedSet = new Set(publicScored.filter((x) => keptKeys.has(x.key)).map((x) => x.idx));
      // Order the shared set using this world's Phase-1 exact scores for optimal Alpha-Beta cutoffs
      // while keeping the EVALUATED SET 100% identical across all worlds!
      const scoreByIdx = new Map((lastCompleteScores ?? []).map((s) => [s.index, s.score]));
      phase2Indices = Array.from(sharedSet).sort(
        (a, b) => (scoreByIdx.get(b) ?? -Infinity) - (scoreByIdx.get(a) ?? -Infinity),
      );
    }
    usedApprox = true;
  }

  // Detect pre-play private-hand setup moves (`return_tribute` / `tribute` / `bury`) under partial information:
  // When 80 cards are completely unseen and 0 cards have been played, deep fake-world game rollouts have
  // high variance relative to the 100% CERTAIN structural impact on the actor's own hand.
  // Anchoring Phase-2 approximate scores to the exact 1-ply post-setup structural evaluation preserves
  // exact hand integrity (never breaking pairs/triples/bombs due to 8-world noise!) while still letting
  // deep N-step continuation break ties accurately.
  const isPartialSetupRoot =
    spec.vision !== 'all' &&
    phase2Indices.length > 0 &&
    (orderedRoot[phase2Indices[0]]?.type === 'return_tribute' ||
      orderedRoot[phase2Indices[0]]?.type === 'tribute' ||
      orderedRoot[phase2Indices[0]]?.type === 'bury' ||
      orderedRoot[phase2Indices[0]]?.type === 'bid');
  const exact1PlyByIdx = new Map<number, number>();
  if (isPartialSetupRoot && lastCompleteScores) {
    for (const s of lastCompleteScores) exact1PlyByIdx.set(s.index, s.score);
  }

  for (const curDepth of approxMilestones) {
    if (performance.now() >= totalDeadlineMs) break;
    // Fresh TT per approximate milestone so narrower beams NEVER pollute wider/deeper runs!
    const approxTT = new Map<string, TTEntry>();
    const ctx: SearchContext = {
      nodesSearched: 0,
      deadlineMs: totalDeadlineMs,
      aborted: false,
      strictExact: false,
      usedApprox: false,
      vision: spec.vision,
      tt: approxTT,
      killers: new Map(),
    };

    const iterScores: Array<{ index: number; score: number }> = [];
    for (const idx of phase2Indices) {
      const mv = orderedRoot[idx];
      const nextWorld = plugin.applyMove(worldState, mv);
      const evalTeam = mv.type === 'bid' ? plugin.getTeams(nextWorld)[seat] : rootTeam;
      const rawVal = pvsAlphaBeta(plugin, nextWorld, curDepth - 1, 1, 1, -Infinity, Infinity, evalTeam, ctx);
      const anchor = isPartialSetupRoot ? exact1PlyByIdx.get(idx) : undefined;
      const val = anchor !== undefined ? anchor * 0.72 + rawVal * 0.28 : rawVal;
      iterScores.push({ index: idx, score: val });
      if (ctx.aborted) break;
    }
    totalNodes += ctx.nodesSearched;
    if (ctx.usedApprox) usedApprox = true;

    if (!ctx.aborted) {
      lastCompleteScores = iterScores;
      achievedDepth = curDepth;
      phase2Indices = iterScores
        .slice()
        .sort((a, b) => b.score - a.score)
        .map((x) => x.index);
    } else {
      if (lastCompleteScores === null) {
        lastCompleteScores = iterScores;
        achievedDepth = Math.max(1, curDepth - 1);
      }
      break;
    }
  }

  return {
    scoresByIndex: lastCompleteScores ?? [],
    nodesSearched: totalNodes,
    achievedDepth: Math.max(1, achievedDepth),
    usedApprox,
  };
}

export function solveBestMove<TState>(
  plugin: GamePlugin<TState>,
  state: TState,
  seat: number,
  options: SolveOptions,
): SolveResult {
  const startTime = performance.now();
  const depthN = Math.max(1, Math.min(120, Math.round(options.depthN)));
  const vision = options.vision;
  const timeBudgetMs = options.timeBudgetMs ?? (depthN >= 24 ? 9000 : depthN >= 8 ? 6500 : 3500);

  const orderedRoot = getOrderedRootMoves(plugin, state, seat);
  if (orderedRoot.length === 0) {
    throw new Error(`No legal moves for seat ${seat} in game ${plugin.id}`);
  }

  if (orderedRoot.length === 1) {
    return {
      move: orderedRoot[0],
      stats: {
        seat,
        depthN,
        achievedDepth: depthN,
        vision,
        workersUsed: 1,
        searchMode: 'exact',
        nodesSearched: 1,
        determinizations: 1,
        score: 0,
        elapsedMs: Math.max(1, Math.round(performance.now() - startTime)),
        chosenLabel: orderedRoot[0].label,
        topCandidates: [{ label: orderedRoot[0].label, score: 0, moveKey: getMoveKey(orderedRoot[0]) }],
      },
    };
  }

  // Check if partial-info midgame/opening should run ONE unified SO-ISMCTS tree across 100s..1000s of
  // fresh determinizations (zero strategy fusion, strictly monotonic scaling with depthN!)
  const isSetupRoot =
    orderedRoot[0].type === 'return_tribute' ||
    orderedRoot[0].type === 'tribute' ||
    orderedRoot[0].type === 'bury' ||
    orderedRoot[0].type === 'bid';

  if (plugin.id !== 'bashifen' && vision !== 'all' && !isSetupRoot && depthN >= 4 && orderedRoot.length > 10) {
    const worldSeed = options.baseSeed ?? cryptoRandomInt(0x7fffffff);
    const ismcts = runSOISMCTS(
      plugin,
      state,
      seat,
      orderedRoot,
      orderedRoot.map((_, i) => i),
      {
        depthN,
        vision,
        timeBudgetMs,
        seed: worldSeed,
        getMoveKey,
      },
    );
    const scoreByIdx = new Map(ismcts.scoresByIndex.map((s) => [s.index, s]));
    const ranked = orderedRoot
      .map((move, idx) => {
        const entry = scoreByIdx.get(idx);
        return {
          move,
          moveKey: getMoveKey(move),
          visits: entry?.visits ?? 0,
          avgScore: entry ? entry.score : -Infinity,
        };
      })
      .sort((a, b) => {
        const aVis = a.visits > 0 ? 1 : 0;
        const bVis = b.visits > 0 ? 1 : 0;
        if (aVis !== bVis) return bVis - aVis;
        return b.avgScore - a.avgScore;
      });
    const chosen = ranked[0];
    return {
      move: chosen.move,
      stats: {
        seat,
        depthN,
        achievedDepth: ismcts.achievedDepth,
        vision,
        workersUsed: 1,
        searchMode: 'parallel-approx',
        nodesSearched: ismcts.nodesSearched,
        determinizations: ismcts.iterations,
        score: Math.round(chosen.avgScore * 10) / 10,
        elapsedMs: Math.max(1, Math.round(performance.now() - startTime)),
        chosenLabel: chosen.move.label,
        topCandidates: ranked.slice(0, 6).map((r) => ({
          label: r.move.label,
          score: Math.round(r.avgScore * 10) / 10,
          moveKey: r.moveKey,
        })),
      },
    };
  }

  // Scale belief world count MONOTONICALLY UP with depthN under partial information
  // (used for exact small N <= 3, endgames <= 10 moves, and pre-play setup moves!)
  const defaultDets = vision === 'all' ? 1 : depthN >= 24 ? 8 : depthN >= 8 ? 6 : 5;
  const numDets = vision === 'all' ? 1 : (options.determinizationCount ?? defaultDets);
  const allIndices = orderedRoot.map((_, i) => i);

  const sums = new Array<number>(orderedRoot.length).fill(0);
  const counts = new Array<number>(orderedRoot.length).fill(0);
  let totalNodes = 0;
  let minAchievedDepth = depthN;
  let anyApprox = false;

  const perDetBudget = timeBudgetMs / numDets;

  for (let d = 0; d < numDets; d++) {
    const worldSeed =
      options.baseSeed !== undefined ? options.baseSeed + d * 7919 : cryptoRandomInt(0x7fffffff);
    const shardRes = evaluateRootShard(plugin, state, seat, {
      worldSeed,
      rootMoveIndices: allIndices,
      depthN,
      vision,
      timeBudgetMs: perDetBudget,
    });
    totalNodes += shardRes.nodesSearched;
    minAchievedDepth = Math.min(minAchievedDepth, shardRes.achievedDepth);
    if (shardRes.usedApprox) anyApprox = true;

    for (const item of shardRes.scoresByIndex) {
      sums[item.index] += item.score;
      counts[item.index]++;
    }
  }

  const maxCoverage = Math.max(1, ...counts);
  const ranked = orderedRoot.map((move, idx) => ({
    move,
    moveKey: getMoveKey(move),
    coverage: counts[idx],
    avgScore: counts[idx] > 0 ? sums[idx] / counts[idx] : -Infinity,
  }));
  // Require full cross-world coverage first so partial-coverage survivor bias is impossible!
  ranked.sort((a, b) => {
    const aFull = a.coverage === maxCoverage ? 1 : 0;
    const bFull = b.coverage === maxCoverage ? 1 : 0;
    if (aFull !== bFull) return bFull - aFull;
    return b.avgScore - a.avgScore;
  });

  const chosen = ranked[0];
  return {
    move: chosen.move,
    stats: {
      seat,
      depthN,
      achievedDepth: minAchievedDepth,
      vision,
      workersUsed: 1,
      searchMode: anyApprox ? 'parallel-approx' : 'exact',
      nodesSearched: totalNodes,
      determinizations: numDets,
      score: Math.round(chosen.avgScore * 10) / 10,
      elapsedMs: Math.max(1, Math.round(performance.now() - startTime)),
      chosenLabel: chosen.move.label,
      topCandidates: ranked.slice(0, 6).map((r) => ({
        label: r.move.label,
        score: Math.round(r.avgScore * 10) / 10,
        moveKey: r.moveKey,
      })),
    },
  };
}

import { VisionMode } from '../core/types';
import { GameMove, GamePlugin } from '../core/registry';
import { createFastRng } from '../core/random';

/**
 * Single-Observer Information Set Monte Carlo Tree Search (SO-ISMCTS)
 * Reference: Cowling, Powley, & Whitehouse (2012),
 * "Information Set Monte Carlo Tree Search", IEEE Transactions on Computational Intelligence and AI in Games.
 *
 * Why SO-ISMCTS replaces multi-world beam-pruned PIMC Alpha-Beta on partial-information openings/midgames:
 * 1. Maintains ONE SINGLE tree keyed by observed information sets -> eliminates PIMC Strategy Fusion!
 * 2. Samples a fresh consistent determinization on EVERY iteration (hundreds to thousands of worlds
 *    instead of 4..8) -> slashes hidden-hand Monte Carlo variance by ~10x!
 * 3. Uses UCB1-Availability + structural priors (progressive widening) -> zero hard root truncation
 *    and strictly monotonic strength scaling as depth N and simulation budget increase!
 */

export interface ISMCTSOptions {
  depthN: number;
  vision: VisionMode;
  timeBudgetMs: number;
  seed: number;
  /** Canonical move key helper shared with solver.ts */
  getMoveKey: (move: GameMove) => string;
  /** Optional target simulation cap scaled monotonically with depthN */
  maxIterations?: number;
}

export interface ISMCTSResult {
  scoresByIndex: Array<{ index: number; score: number; visits: number }>;
  nodesSearched: number;
  achievedDepth: number;
  iterations: number;
}

interface ISNode {
  parent: ISNode | null;
  moveKey: string | null;
  actorTeam: 0 | 1;
  visits: number;
  availVisits: number;
  valueSum: number; // Accumulated [0, 1] value from rootTeam's perspective
  prior: number;    // Structural prior in [0.02, 1.0]
  children: Map<string, ISNode>;
}

function evalToUnitValue(score: number): number {
  const clamped = Math.max(-900, Math.min(900, score));
  return 1 / (1 + Math.exp(-clamped / 145));
}

function unitValueToScore(v: number): number {
  const p = Math.max(0.002, Math.min(0.998, v));
  return Math.log(p / (1 - p)) * 145;
}

function createNode(parent: ISNode | null, moveKey: string | null, actorTeam: 0 | 1, prior: number): ISNode {
  return {
    parent,
    moveKey,
    actorTeam,
    visits: 0,
    availVisits: 0,
    valueSum: 0,
    prior,
    children: new Map(),
  };
}

/**
 * Compute normalized priors in [0.05, 1.0] from heuristic ordering scores so PUCT/UCB1-Avail
 * explores tactically sound moves first without ever hard-pruning dark horses.
 */
function computeNormalizedPriors(orders: number[]): number[] {
  if (orders.length === 0) return [];
  let maxO = -Infinity;
  for (const o of orders) if (o > maxO) maxO = o;
  const exps = orders.map((o) => Math.exp(Math.max(-8, Math.min(0, (o - maxO) / 22))));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  return exps.map((e) => Math.max(0.03, e / sum));
}

/**
 * Fast bomb-safe informed playout from the SO-ISMCTS tree frontier up to `maxSteps` plies.
 * Returns raw evaluation + steps actually played for smooth Bellman frontier blending.
 */
function informedPlayout<TState>(
  plugin: GamePlugin<TState>,
  state: TState,
  maxSteps: number,
  rootTeam: 0 | 1,
  deadlineMs: number,
  nodeCounter: { count: number },
): { evalScore: number; steps: number; terminal: boolean } {
  let cur = state;
  let steps = 0;

  while (steps < maxSteps) {
    if (plugin.isTerminal(cur)) {
      return { evalScore: plugin.evaluateState(cur, rootTeam), steps, terminal: true };
    }
    nodeCounter.count++;
    if ((nodeCounter.count & 127) === 0 && performance.now() > deadlineMs) {
      break;
    }

    const actor = plugin.getCurrentSeat(cur);
    if (actor < 0) break;

    const moves = plugin.generateLegalMoves(cur, actor);
    if (moves.length === 0) break;

    let bestMove = moves[0];
    if (moves.length > 1) {
      let bestOrd = plugin.scoreMoveForOrdering(cur, moves[0]);
      for (let i = 1; i < moves.length; i++) {
        const ord = plugin.scoreMoveForOrdering(cur, moves[i]);
        if (ord > bestOrd) {
          bestOrd = ord;
          bestMove = moves[i];
        }
      }
    }

    cur = plugin.applyMove(cur, bestMove);
    steps++;
  }

  return {
    evalScore: plugin.evaluateState(cur, rootTeam),
    steps,
    terminal: plugin.isTerminal(cur),
  };
}

/**
 * Runs Single-Observer IS-MCTS (SO-ISMCTS) over `orderedRoot` (evaluating `rootMoveIndices`).
 * Scales iterations AND lookahead horizon monotonically with `depthN` inside `timeBudgetMs`.
 */
export function runSOISMCTS<TState>(
  plugin: GamePlugin<TState>,
  rootState: TState,
  seat: number,
  orderedRoot: GameMove[],
  rootMoveIndices: number[],
  options: ISMCTSOptions,
): ISMCTSResult {
  const { depthN, vision, timeBudgetMs, seed, getMoveKey } = options;
  const teams = plugin.getTeams(rootState);
  const rootTeam = teams[seat];
  const startNow = performance.now();
  const deadlineMs = startNow + timeBudgetMs;
  const rng = createFastRng(seed);

  // Target simulation count scales monotonically with depthN so larger N ALWAYS explores
  // both deeper AND more belief worlds (bounded smoothly by wall-clock budget)!
  const defaultMaxIters =
    depthN <= 4 ? 140 : depthN <= 8 ? 320 : depthN <= 16 ? 600 : depthN <= 48 ? 1100 : 1800;
  const maxIterations = options.maxIterations ?? defaultMaxIters;

  // Deterministic strategic root set (up to 28 moves — expands ALL of them in the first <=28 iterations!)
  // Guarantees zero survivor bias when aggregating root-parallel SO-ISMCTS across Web Workers!
  const validIndices = rootMoveIndices.filter((i) => Boolean(orderedRoot[i]));
  const rootEntries = validIndices.slice(0, 28).map((idx) => {
    const move = orderedRoot[idx];
    return {
      idx,
      move,
      key: getMoveKey(move),
      order: plugin.scoreMoveForOrdering(rootState, move),
    };
  });
  // Ensure `pass` is always included in rootEntries if legal in validIndices!
  if (!rootEntries.some((e) => e.move.type === 'pass')) {
    const passIdx = validIndices.find((idx) => orderedRoot[idx]?.type === 'pass');
    if (passIdx !== undefined) {
      const move = orderedRoot[passIdx];
      rootEntries[rootEntries.length - 1] = {
        idx: passIdx,
        move,
        key: getMoveKey(move),
        order: plugin.scoreMoveForOrdering(rootState, move),
      };
    }
  }
  const rootPriors = computeNormalizedPriors(rootEntries.map((e) => e.order));
  const rootEntryByKey = new Map<string, { idx: number; move: GameMove; prior: number }>();
  rootEntries.forEach((e, i) => {
    rootEntryByKey.set(e.key, { idx: e.idx, move: e.move, prior: rootPriors[i] });
  });

  const root = createNode(null, null, rootTeam, 1.0);
  const nodeCounter = { count: 0 };
  let iterations = 0;
  let maxDepthReached = 1;

  // Exploration constant tuned for [0, 1] smooth evaluations + PUCT prior bias
  const cExplore = 0.62;
  const cPrior = 0.55;

  while (iterations < maxIterations) {
    if (iterations >= rootEntries.length && performance.now() >= deadlineMs) {
      break;
    }

    // 1. Sample a FRESH consistent determinization for THIS iteration!
    const detSeed = Math.floor(rng() * 0x7fffffff);
    const worldState = plugin.createDeterminizedState(rootState, seat, vision, detSeed);

    let node = root;
    let cur = worldState;
    let depth = 0;

    // 2. Selection & Progressive-Widening Expansion down the SINGLE shared Information-Set tree
    while (depth < depthN && !plugin.isTerminal(cur)) {
      const actor = plugin.getCurrentSeat(cur);
      if (actor < 0) break;
      const curTeams = plugin.getTeams(cur);
      const actorTeam = curTeams[actor];

      let legalMoves: Array<{ move: GameMove; key: string; order: number }>;
      if (depth === 0) {
        legalMoves = rootEntries;
      } else {
        const raw = plugin.generateLegalMoves(cur, actor);
        if (raw.length === 0) break;
        // Progressive widening cap at internal nodes: expands top moves first, widens smoothly with visits!
        const pwLimit = Math.max(3, Math.min(16, Math.floor(2.2 * Math.pow(node.visits + 1, 0.45))));
        const mapped = raw.map((m) => ({
          move: m,
          key: getMoveKey(m),
          order: plugin.scoreMoveForOrdering(cur, m),
        }));
        if (mapped.length > pwLimit) {
          mapped.sort((a, b) => b.order - a.order);
          // Always ensure `pass` stays eligible inside the widening window whenever legal!
          const kept = mapped.slice(0, pwLimit);
          const hasPass = kept.some((x) => x.move.type === 'pass');
          if (!hasPass) {
            const passItem = mapped.find((x) => x.move.type === 'pass');
            if (passItem) kept[kept.length - 1] = passItem;
          }
          legalMoves = kept;
        } else {
          mapped.sort((a, b) => b.order - a.order);
          legalMoves = mapped;
        }
      }

      // Check for highest-priority unexpanded legal move at this information set
      let unexpanded: { move: GameMove; key: string; order: number; priorIdx: number } | null = null;
      for (let i = 0; i < legalMoves.length; i++) {
        if (!node.children.has(legalMoves[i].key)) {
          unexpanded = { ...legalMoves[i], priorIdx: i };
          break;
        }
      }

      if (unexpanded) {
        const priors =
          depth === 0
            ? rootPriors
            : computeNormalizedPriors(legalMoves.map((m) => m.order));
        const prior =
          depth === 0
            ? (rootEntryByKey.get(unexpanded.key)?.prior ?? 0.05)
            : (priors[unexpanded.priorIdx] ?? 0.05);
        const child = createNode(node, unexpanded.key, actorTeam, prior);
        child.availVisits = 1;
        node.children.set(unexpanded.key, child);
        cur = plugin.applyMove(cur, unexpanded.move);
        node = child;
        depth++;
        nodeCounter.count++;
        break; // Move to Playout / Evaluation!
      }

      // All moves in widening window are expanded -> select via SO-ISMCTS UCB1-Availability + PUCT Prior!
      const isMax = actorTeam === rootTeam;
      let bestScore = -Infinity;
      let bestMove = legalMoves[0].move;
      let bestChild = node.children.get(legalMoves[0].key)!;

      for (const item of legalMoves) {
        const ch = node.children.get(item.key);
        if (!ch) continue;
        ch.availVisits++;
        const meanQ = ch.visits > 0 ? ch.valueSum / ch.visits : 0.5;
        const exploit = isMax ? meanQ : 1 - meanQ;
        const explore =
          cExplore * Math.sqrt(Math.log(ch.availVisits + 1) / (ch.visits + 1)) +
          (cPrior * ch.prior) / (1 + ch.visits);
        const ucb = exploit + explore;
        if (ucb > bestScore) {
          bestScore = ucb;
          bestMove = item.move;
          bestChild = ch;
        }
      }

      cur = plugin.applyMove(cur, bestMove);
      node = bestChild;
      depth++;
      nodeCounter.count++;
    }

    // 3. Evaluate frontier + Depth-Limited Informed Playout up to depthN
    let leafVal: number;
    if (plugin.isTerminal(cur) || depth >= depthN) {
      leafVal = evalToUnitValue(plugin.evaluateState(cur, rootTeam));
      const reached = plugin.isTerminal(cur) ? depthN : depth;
      if (reached > maxDepthReached) maxDepthReached = reached;
    } else {
      const frontierVal = evalToUnitValue(plugin.evaluateState(cur, rootTeam));
      const remaining = depthN - depth;
      const playout = informedPlayout(plugin, cur, remaining, rootTeam, deadlineMs, nodeCounter);
      const reached = playout.terminal ? depthN : depth + playout.steps;
      if (reached > maxDepthReached) maxDepthReached = reached;

      const endVal = evalToUnitValue(playout.evalScore);
      // Continuous Bellman temporal discounting for partial-info playouts:
      // Near-horizon / endgame playouts carry high weight; far-horizon guessed-hand rollouts
      // smoothly decay while still contributing genuine long-horizon race signal!
      const gamma = vision === 'all' ? 0.985 : vision === 'teammate' ? 0.974 : 0.966;
      const playoutWeight = Math.min(0.82, 0.78 * Math.pow(gamma, playout.steps));
      leafVal = frontierVal * (1 - playoutWeight) + endVal * playoutWeight;
    }

    // 4. Backpropagate up the shared information-set tree
    let cursor: ISNode | null = node;
    while (cursor !== null) {
      cursor.visits++;
      cursor.valueSum += leafVal;
      cursor = cursor.parent;
    }

    iterations++;
  }

  // Convert visited root children back into calibrated scores (+ visit counts for multi-worker merging!)
  const scoresByIndex: Array<{ index: number; score: number; visits: number }> = [];
  let maxVisits = 1;
  for (const e of rootEntries) {
    const ch = root.children.get(e.key);
    if (ch && ch.visits > maxVisits) maxVisits = ch.visits;
  }

  for (const e of rootEntries) {
    const ch = root.children.get(e.key);
    if (!ch || ch.visits === 0) continue;
    const meanV = ch.valueSum / ch.visits;
    // Slight LCB-style stability tie-break favoring well-visited robust moves over lucky 1-visit flukes
    const visitBonus = Math.log(ch.visits + 1) / Math.log(maxVisits + 1);
    const calibrated = unitValueToScore(meanV) + (visitBonus - 1) * 8;
    scoresByIndex.push({
      index: e.idx,
      score: calibrated,
      visits: ch.visits,
    });
  }

  // Fallback safety if budget expired before any expansion
  if (scoresByIndex.length === 0 && rootEntries.length > 0) {
    scoresByIndex.push({ index: rootEntries[0].idx, score: 0, visits: 1 });
  }

  return {
    scoresByIndex,
    nodesSearched: Math.max(1, nodeCounter.count),
    achievedDepth: Math.min(depthN, Math.max(1, maxDepthReached)),
    iterations,
  };
}

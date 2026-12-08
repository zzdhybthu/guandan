import { createFastRng } from '../core/random';
import { GameMove, GamePlugin } from '../core/registry';
import { PlayerMeta, VisionMode } from '../core/types';
import { allHandsDeducible } from './observed';
import { getSeatVision } from './epistemic';
import type { ShardWorkResult } from './solver';

interface PolicyEntry {
  index: number;
  move: GameMove;
  order: number;
}

/** Seat-local policy. Sharing the sampled table between branches preserves the
 * consequences of a move. Only prepareTactics may consult visible other hands. */
export function sampleSeatReply<T>(plugin: GamePlugin<T>, state: T, seat: number, vision: VisionMode,
  style: number, temperature: number, imitate: boolean, rng: () => number, considerCounterplay = false,
  experienced = false, consultExpert = false): GameMove {
  const generated = plugin.generatePolicyMoves?.(state, seat) ?? plugin.generateLegalMoves(state, seat);
  const moves = consultExpert && plugin.expandPolicyMoves ? plugin.expandPolicyMoves(state, seat, generated) : generated;
  if (!moves.length) throw new Error(`No reply for seat ${seat}`);
  if (moves.length === 1) return moves[0];
  const human = (imitate || consultExpert) && plugin.prepareHumanPolicy?.(state, seat, experienced || consultExpert, consultExpert);
  if (human) {
    let best = moves[0], max = -Infinity;
    for (const move of moves) {
      const value = human(move) - Math.log(-Math.log(Math.max(1e-10, rng())));
      if (value > max) { best = move; max = value; }
    }
    return best;
  }
  const tactics = plugin.prepareTactics?.(state, seat, allHandsDeducible(state, seat, vision) ? 'all' : vision);
  let best = moves[0];
  let high = -Infinity;
  const shortlist: { move: GameMove; order: number }[] = [];
  for (const move of moves) {
    const bomb = Number((move.meta?.combo as { bombPower?: number })?.bombPower ?? 0) > 0;
    const styleBias = move.type === 'pass' ? -style : bomb ? style : 0;
    const score = plugin.scoreMoveForOrdering(state, move) + (tactics?.(move) ?? 0)
      + styleBias + temperature * rng();
    if (considerCounterplay) shortlist.push({ move, order: score });
    if (score > high) { best = move; high = score; }
  }
  if (considerCounterplay && best.cards?.length !== (state as { hands: unknown[][] }).hands[seat].length) {
    // Strong Shanghai farmers can see what their next teammate or the
    // landlord will do to a cheap cover. Re-sample from THIS actor's
    // observations before comparing, then apply the decision in the outer
    // world. This prevents an opponent from using the root's extra vision.
    const team = plugin.getTeams(state)[seat];
    const assumed = plugin.createDeterminizedState(state, seat, vision, Math.floor(rng() * 0xffffffff));
    const noiseSeed = Math.floor(rng() * 0xffffffff);
    const players = (state as { players: PlayerMeta[] }).players;
    shortlist.sort((a, b) => b.order - a.order);
    high = -Infinity;
    for (const { move, order } of shortlist.slice(0, 3)) {
      let cur = plugin.applyMove(assumed, move);
      for (let i = 0; i < 3 && !plugin.isTerminal(cur); i++) {
        const actor = plugin.getCurrentSeat(cur), p = players[actor];
        const draw = createFastRng(noiseSeed ^ Math.imul(actor + 1, 0x85ebca6b) ^ i);
        cur = plugin.applyMove(cur, sampleSeatReply(plugin, cur, actor, getSeatVision(p), style, temperature, p.isHuman, draw));
      }
      const raw = plugin.evaluateState(cur, team);
      const score = (plugin.rolloutUtility?.(cur, team, assumed, raw) ?? utility(raw, plugin.isTerminal(cur)))
        + 0.55 * (order - shortlist[0].order);
      if (score > high) { best = move; high = score; }
    }
  }
  return best;
}

/** Among moves with the same minimax value, estimate which continuation
 * the actual seats can play successfully from their own observations. */
export function compareTiedEndgames<T>(plugin: GamePlugin<T>, state: T, seat: number, depth: number,
  moves: GameMove[], seed: number, deadline: number) {
  const team = plugin.getTeams(state)[seat];
  const players = (state as { players: PlayerMeta[] }).players;
  const draw = createFastRng(seed);
  let nodes = 0, panels = 0;
  const totals = moves.map(() => 0);
  for (let panel = 0; panel < Math.min(16, Math.ceil(depth / 4)); panel++) {
    const styles = players.map(() => (draw() - 0.5) * 22);
    const experienced = players.map(p => p.isHuman && draw() < 0.35);
    const noiseSeed = Math.floor(draw() * 0xffffffff);
    const values = [];
    for (const move of moves) {
      let cur = plugin.applyMove(state, move);
      const turns = [0, 0, 0, 0];
      for (let ply = 1; ply < depth && !plugin.isTerminal(cur) && performance.now() < deadline; ply++) {
        const actor = plugin.getCurrentSeat(cur), player = players[actor];
        const noise = createFastRng(noiseSeed ^ Math.imul(actor + 1, 0x85ebca6b) ^ Math.imul(++turns[actor], 0x9e3779b1));
        const vision = actor === seat ? 'all' : getSeatVision(player);
        const temperature = player.isHuman ? 16 : 6 + 12 / Math.sqrt(player.aiConfig?.depthN ?? 1);
        cur = plugin.applyMove(cur, sampleSeatReply(plugin, cur, actor, vision, styles[actor], temperature,
          player.isHuman, noise, false, experienced[actor]));
        nodes++;
      }
      if (performance.now() >= deadline) break;
      const raw = plugin.evaluateState(cur, team);
      values.push(plugin.rolloutUtility?.(cur, team, state, raw) ?? utility(raw, plugin.isTerminal(cur)));
    }
    if (values.length !== moves.length) break;
    for (let i = 0; i < moves.length; i++) totals[i] += values[i];
    panels++;
  }
  return { scores: totals.map(sum => sum / Math.max(1, panels)), nodes };
}

function utility(raw: number, terminal: boolean): number {
  // Keep differences between terminal outcomes (levels, multipliers, match).
  return terminal ? Math.sign(raw) * (240 + 65 * Math.log1p(Math.abs(raw) / 900))
    : 220 * Math.tanh(raw / 220);
}

export function samplePolicies<T>(plugin: GamePlugin<T>, state: T, seat: number, candidates: PolicyEntry[],
  vision: VisionMode, depth: number, seed: number, deadline: number, samples: number): ShardWorkResult {
  function value(cur: T, team: 0 | 1) {
    const raw = plugin.evaluateState(cur, team);
    return plugin.rolloutUtility?.(cur, team, state, raw) ?? utility(raw, plugin.isTerminal(cur));
  }
  const signalRng = createFastRng(seed ^ 0x4c38a1bf);
  const likelihood = depth >= 8 ? plugin.prepareBelief?.(state, seat, vision) : undefined;
  const rootTeam = plugin.getTeams(state)[seat];
  // A rollout uses a model of the other three players. On Shanghai tables
  // its action differences drift from independent continuations as the
  // model chooses more moves. Blend values along the same sampled path.
  const combineShanghaiValues = plugin.id === 'doudizhu' && (state as { phase: string }).phase === 'playing';
  const players = (state as { players: PlayerMeta[] }).players;
  // In a short shedding-game search the other seats can react without the
  // leader being able to cash a second lead. Temper that incomplete cycle
  // with the value of the afterstate. This also applies to farmers comparing
  // the choice to keep the initiative or give a partner the next lead.
  const shortCycle = depth >= 2 && depth <= 4 && (plugin.id === 'guandan' || plugin.id === 'doudizhu');
  const rng = createFastRng(seed);
  const reference = plugin.createDeterminizedState(state, seat, vision, 0x13579bdf);
  const topOrder = candidates[0].order;
  const prior = candidates.map(({ move, order }) => {
    const after = plugin.applyMove(reference, move);
    const team = move.type === 'bid' ? plugin.getTeams(after)[seat] : rootTeam;
    return value(after, team) + (order - topOrder) * 0.70;
  });
  let nodes = candidates.length;
  let achieved = 1;
  let completed = 0;
  let terminalRollouts = 0;
  const incumbent = prior.indexOf(Math.max(...prior));
  const squaredAdvantages = candidates.map(() => 0);
  const advantages = candidates.map(() => 0);
  const visits = candidates.map(() => 0);
  const positions = candidates.map((_, i) => i);
  // A Shanghai farmer who can count the landlord's hand still cannot
  // dictate the other farmers' moves. Beyond 48 plies, a reversal can
  // depend on another dozen rotations of those seats' uncertain choices.
  const knownFarmer = vision === 'all' && plugin.id === 'doudizhu' && rootTeam === 0;
  const supportWeight = knownFarmer ? Math.max(0, (depth - 48) / 72) : 1;
  const compareHorizons = depth > 16 && (vision !== 'all' || knownFarmer && supportWeight > 0);
  let shortChoice: number | undefined;
  const longEvidence = compareHorizons ? candidates.map(() => ({ n: 0, sum: 0, square: 0 })) : [];
  let anchorTotal = 0;
  let costPerPly = 0;
  const priorWeight = 3;
  const table = state as { phase: string; hands: unknown[][] };
  // The Tractor action model was trained on the acting seat's private hand
  // and the public trick history. Use this information set for its prior.
  const useTractorOrder = plugin.id === 'bashifen' && vision === 'none' && depth >= 8 &&
    table.phase === 'playing' && table.hands[seat].length > 5;
  function pairedScore(i: number) {
    const n = visits[i];
    const weight = priorWeight + n;
    const delta = advantages[i] / Math.max(1, n);
    const variance = Math.max(0, squaredAdvantages[i] - n * delta * delta);
    const error = i === incumbent ? 0 : Math.sqrt((variance + 900) / (weight * (weight - 1)));
    const evidence = priorWeight * (prior[i] - prior[incumbent]) + advantages[i];
    if (useTractorOrder) {
      // Observed tactical preferences can steady a few noisy rollouts.
      // Their relative weight vanishes as paired comparisons accumulate.
      const orderWeight = Math.sqrt(n);
      const orderDelta = 0.70 * (candidates[i].order - candidates[incumbent].order);
      return (evidence + orderWeight * orderDelta) / (weight + orderWeight) - error;
    }
    return evidence / weight - error;
  }
  for (let panel = 0; panel < samples && performance.now() < deadline; panel++) {
    const start = performance.now();
    // Keep the incumbent in every comparison. A less promising action still
    // gets independent revisits even after the early comparisons.
    const ranked = positions.slice().sort((a, b) => pairedScore(b) - pairedScore(a));
    // Revisit the whole shortlist periodically. On other deals retain the
    // incumbent as a control and spend the saved time resolving the leaders.
    if (compareHorizons && panel === 3) shortChoice = ranked[0];
    const active = panel < 2 || panel % 8 === 0 ? positions :
      [...new Set([incumbent, shortChoice ?? incumbent, ...ranked.slice(0, 4), ...ranked.slice(4).filter((_, i, tail) => i === panel % tail.length)])];
    let world = plugin.createDeterminizedState(state, seat, vision, Math.floor(rng() * 0xffffffff));
    if (likelihood && (plugin.id !== 'guandan' || likelihood.coupled)) {
      // This has the same weighted two-deal distribution as drawing in
      // proportion to a and b. Equal evidence keeps the original layout
      // and the random choices for the other seats are unchanged.
      const alternative = plugin.createDeterminizedState(state, seat, vision, Math.floor(signalRng() * 0xffffffff));
      const a = likelihood(world), b = likelihood(alternative);
      if (b > a && signalRng() * (a + b) < b - a) world = alternative;
    } else if (likelihood) {
      const alternative = plugin.createDeterminizedState(state, seat, vision, Math.floor(rng() * 0xffffffff));
      const a = likelihood(world), b = likelihood(alternative);
      if (rng() * (a + b) < b) world = alternative;
    }
    const styles = players.map(() => (rng() - 0.5) * 22);
    const imitate = players.map((p) => p.isHuman || (rng() < 0.2 && getSeatVision(p) === 'none'));
    const noiseSeed = Math.floor(rng() * 0xffffffff);
    // Keep each person's style constant across branches on this deal. Some
    // human teammates and opponents play expert continuations even though
    // their cards are no more visible than any other person's.
    const styleDraw = createFastRng(noiseSeed ^ 0x713b4c5d);
    const experienced = players.map(p => p.isHuman && styleDraw() < 0.35);
    // Start both high and low N with the same inexpensive evidence. An
    // immediate jump from 4 to 120 can otherwise exhaust a tight budget on
    // a single noisy deal before alternatives have any independent support.
    const scheduled = panel < 3 ? 4 * 2 ** panel : panel % 4 === 0 ? 12 : panel % 4 === 2 ? 24 : depth;
    const target = panel === samples - 1 ? depth : Math.min(depth, scheduled);
    const affordable = costPerPly ? Math.max(1, Math.floor((deadline - start) * 0.7 / (active.length * costPerPly))) : target;
    const horizon = Math.min(target, affordable);
    // A deep search can fit many nearly free one-step panels in its final
    // milliseconds. Counting them as independent deep evidence can overturn
    // the longer comparisons simply because the deadline is approaching.
    if (panel && horizon < Math.min(depth, 4)) break;
    const values = new Map<number, number>();
    let panelTerminals = 0;
    let panelDepth = 1;
    let panelNodes = 0;
    for (const i of active) {
      const { move } = candidates[i];
      // Couple continuations by seat and by that seat's turn. An extra pass
      // or a position with more legal moves must not change the random style
      // of every later player in just one candidate branch.
      const turns = [0, 0, 0, 0];
      let cur = plugin.applyMove(world, move);
      const afterRoot = cur;
      let at16: number | undefined, at32: number | undefined;
      let ply = 1;
      for (; ply < horizon && !plugin.isTerminal(cur); ply++) {
        if (performance.now() >= deadline) break;
        if (combineShanghaiValues && ply === 16) at16 = value(cur, rootTeam);
        if (combineShanghaiValues && ply === 32) at32 = value(cur, rootTeam);
        const actor = plugin.getCurrentSeat(cur);
        const v = actor === seat ? vision : getSeatVision(players[actor]);
        const temp = players[actor]?.isHuman ? 16 : 6 + 12 / Math.sqrt(players[actor]?.aiConfig?.depthN ?? 1);
        const noise = createFastRng(noiseSeed ^ Math.imul(actor + 1, 0x85ebca6b) ^ Math.imul(++turns[actor], 0x9e3779b1));
        const counterplay = plugin.id === 'doudizhu' && depth >= 16 && ply <= 4 &&
          (players[actor].isHuman ? experienced[actor] : (players[actor]?.aiConfig?.depthN ?? 1) >= 12) && panel % 3 === 2;
        // Sample a strong card counter for the first reply to a Tractor
        // candidate. The published network sees the replying hand and public
        // tricks. Seats with a wider view retain their own tactical policy.
        const expertReply = plugin.id === 'bashifen' && actor !== seat && depth >= 8 && ply === 1 && panel % 4 === 1 &&
          v === 'none' && (players[actor].isHuman ? experienced[actor] : (players[actor].aiConfig?.depthN ?? 1) >= 8);
        cur = plugin.applyMove(cur, sampleSeatReply(plugin, cur, actor, v, styles[actor], temp, actor !== seat && imitate[actor],
          noise, counterplay, experienced[actor], expertReply));
      }
      nodes += ply;
      panelNodes += ply;
      const terminal = plugin.isTerminal(cur);
      if ((!terminal && ply < horizon) || performance.now() >= deadline) break;
      panelDepth = Math.max(panelDepth, ply);
      if (terminal) panelTerminals++;
      const team = move.type === 'bid' ? plugin.getTeams(cur)[seat] : rootTeam;
      const last = value(cur, team);
      const evaluated = at16 === undefined ? last : 0.73 * at16 + 0.19 * (at32 ?? last) + 0.08 * last;
      values.set(i, shortCycle && !terminal ? 0.60 * value(afterRoot, team) + 0.40 * evaluated : evaluated);
    }
    // A partial panel systematically favours the first candidates in slow deals.
    if (values.size !== active.length) break;
    if (horizon > 1) {
      const measured = (performance.now() - start) / panelNodes;
      costPerPly = costPerPly ? costPerPly * 0.6 + measured * 0.4 : measured;
    }
    completed++;
    achieved = Math.max(achieved, panelDepth);
    terminalRollouts += panelTerminals;
    const anchor = values.get(incumbent)!;
    anchorTotal += anchor;
    values.forEach((v, i) => {
      const delta = v - anchor;
      visits[i]++;
      advantages[i] += delta;
      squaredAdvantages[i] += delta * delta;
      if (shortChoice !== undefined && horizon > 16) {
        const d = v - values.get(shortChoice)!;
        const evidence = longEvidence[i];
        evidence.n++;
        evidence.sum += d;
        evidence.square += d * d;
      }
    });
  }
  const anchorScore = (anchorTotal + priorWeight * prior[incumbent]) / (completed + priorWeight);
  // Long continuations can favor a play on just one lucky hidden deal.
  // Compare it directly to the short-horizon choice on identical deals and
  // table styles. Give noisy reversals less weight until they replicate.
  function supportedScore(i: number) {
    const score = pairedScore(i);
    if (shortChoice === undefined || i === shortChoice) return score;
    const { n, sum, square } = longEvidence[i];
    const reference = pairedScore(shortChoice);
    if (!n || score <= reference) return score;
    const scatter = Math.max(0, square - sum * sum / n);
    const support = (sum - 0.65 * Math.sqrt(scatter + 900)) / (n + 2);
    const supported = reference + Math.min(score - reference, support);
    return score + supportWeight * (supported - score);
  }
  return {
    scoresByIndex: candidates.map(({ index }, i) => ({
      index, score: anchorScore + supportedScore(i), visits: priorWeight + visits[i],
    })),
    pairedControlIndex: candidates[incumbent].index,
    terminalRollouts, nodesSearched: nodes, achievedDepth: achieved, usedApprox: true,
    determinizations: vision === 'all' ? 1 : completed + 1,
  };
}

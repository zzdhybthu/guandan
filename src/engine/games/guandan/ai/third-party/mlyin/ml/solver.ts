import {
  BotDifficulty,
  Card,
  CardRank,
  Combo,
  ComboType,
  GameState,
  HandPartition,
  LevelRank,
  MoveComparison,
  MoveEvaluation,
  PAGAT_MAIN_RULES,
  PlayRecord,
  RulesConfig,
  Seat,
  SolverResponse,
  TributeReturnRecommendation,
  UnseenRankCount,
} from '../types.js';
import {
  createDeck,
  formatCard,
  formatRank,
  getLegalReturnTributeCards,
  isWildCard,
  levelOrderValue,
  nextSeatCCW,
  partnerSeat,
  prevSeatCCW,
  rankFromLevelOrder,
  seatTeam,
  shuffleCards,
  SUITS,
} from '../rules.js';
import { classifyCards, generateLegalMoves } from '../combinations.js';
import { partitionHand } from '../partition.js';
import {
  computePartitionBombStats,
  extractPassBeliefs,
  extractStateActionFeatures,
  extractWorldStateFeatures,
  FeatureContext,
  ORACLE_DIM,
} from './features.js';
import { GuanDanNeuralNet, ModelWeightsFile, NeuralPrediction } from './neuralNet.js';

let cachedNet: GuanDanNeuralNet | null = null;

export function setNeuralNetWeights(weights: ModelWeightsFile): GuanDanNeuralNet {
  cachedNet = new GuanDanNeuralNet(weights);
  return cachedNet;
}

export function getNeuralNet(): GuanDanNeuralNet {
  if (!cachedNet) {
    throw new Error('Neural network weights not loaded. Call setNeuralNetWeights() first.');
  }
  return cachedNet;
}

export interface SolvePositionInput {
  seat: Seat;
  hand: Card[];
  level: LevelRank;
  handCounts: [number, number, number, number];
  lastCombo: Combo | null;
  lastComboSeat: Seat | null;
  playedCards: Card[];
  finishOrder: Seat[];
  /** Optional play history of the current hand for Bayesian belief sampling & 128D features */
  history?: PlayRecord[];
  rules?: RulesConfig;
  rollouts?: number;
  topKForRollouts?: number;
  /** Optional candidate move the user wants graded against ML Optimal (undefined = skip; null = PASS) */
  userCandidate?: Combo | null;
  /** Fast headless bot mode: bit-exact same move ranking, skips UI explanations & unseen summary */
  headless?: boolean;
  /** Midgame search strategy: 'none' (default v5 — highest WR), 'neural_lookahead', or 'heuristic_rollout' */
  searchMode?: 'neural_lookahead' | 'heuristic_rollout' | 'none';
  /** Maximum active cards to trigger exact PIMC alpha-beta endgame search (default 20 for master/UI, 16 for strong) */
  abMaxActiveCards?: number;
  /** Soft tactical prior multiplier (default 0.12; hard zero-blunder safety floors stay active unless pureNeural=true) */
  priorScale?: number;
  /** Soft exact-endgame 1-2 ply adjustment multiplier (default 0.12; forced checkmate guards stay active) */
  endgameSoftScale?: number;
  /** Weight [0..1] on DanZero-v6 4-hand neural world critic at PIMC alpha-beta depth cutoffs (default 0.35 when available) */
  leafNeuralWeight?: number;
  /** Per-world cap on unique deep neural world leaf evaluations inside PIMC alpha-beta (default 60) */
  maxNeuralLeavesPerWorld?: number;
  /** Pure neural evaluation mode for zero-leak ablations (disables tactical/endgame priors except immediate hand-emptying win) */
  pureNeural?: boolean;
}

const STATIC_FULL_DECK: readonly Card[] = createDeck();
const _knownMaskBuf = new Uint8Array(108);

function buildUnseenPoolFast(hand: Card[], playedCards: Card[]): Card[] {
  _knownMaskBuf.fill(0);
  for (let i = 0; i < hand.length; i++) _knownMaskBuf[hand[i].id] = 1;
  for (let i = 0; i < playedCards.length; i++) _knownMaskBuf[playedCards[i].id] = 1;
  const out: Card[] = [];
  for (let i = 0; i < 108; i++) {
    if (_knownMaskBuf[i] === 0) out.push(STATIC_FULL_DECK[i]);
  }
  return out;
}

/**
 * Rich per-seat Bayesian belief state inferred from action history (ignoring partner yields).
 */
export interface SeatBelief {
  /** Soft upper bound on unpaired single rank (levelOrder 2..16; 17 = unconstrained) */
  passedSingleRank: number;
  passedSingleAtCurrent: boolean;
  /** Soft upper bound on Pair rank (levelOrder 2..16; 17 = unconstrained) */
  passedPairRank: number;
  passedPairAtCurrent: boolean;
  /** Soft upper bound on Triple rank (levelOrder 2..14; 17 = unconstrained) */
  passedTripleRank: number;
  passedTripleAtCurrent: boolean;
  /** Soft upper bound on Full House triple rank (levelOrder 2..14; 17 = unconstrained) */
  passedFullHouseRank: number;
  passedFullHouseAtCurrent: boolean;
  /** Soft upper bound on Straight top natural rank (5..14; 17 = unconstrained) */
  passedStraightRank: number;
  passedStraightAtCurrent: boolean;
  /** Soft upper bound on Tube top natural rank (3..14; 17 = unconstrained) */
  passedTubeRank: number;
  passedTubeAtCurrent: boolean;
  /** Soft upper bound on Plate top natural rank (2..14; 17 = unconstrained) */
  passedPlateRank: number;
  passedPlateAtCurrent: boolean;
  /** General soft upper bound on any 5-card ordinary play */
  passedFiveCardRank: number;
  /** Soft upper bound on bomb tier (9 = unconstrained, 0 = likely no bomb) */
  maxBombTier: number;
  /** Max primaryRank at `maxBombTier` when a bomb was passed */
  maxBombRankAtTier: number;
  /** Probability [0..1] that this seat holds NO bombs */
  noBombProb: number;
  /** Structural posteriors for low-card seats (probabilities in [0..1]) */
  likelyPairProb: number;
  likelyTripleProb: number;
  likelyBomb4Prob: number;
  likelyFiveCardProb: number;
  likelySixCardProb: number;
  /** Convenience flag: 2-card seat that passed a single */
  likelyPair2: boolean;
  /** Count of non-partner passes recorded at current card count */
  recentNonPartnerPasses: number;
  /** DanZero-v6 positive-play & tempo/void tracking across all combo types */
  bombsPlayedCount: number;
  maxBombTierPlayed: number;
  positivePlaysCount: number;
  positivePlaysByType: {
    SINGLE: number;
    PAIR: number;
    TRIPLE: number;
    FULL_HOUSE: number;
    STRAIGHT: number;
    TUBE: number;
    PLATE: number;
  };
  lastPlayType: ComboType | null;
  lastPlayRank: number;
  highestOrdinarySinglePlayed: number;
  seizedControlCount: number;
  /** Partner yields tracked separately (never contaminate opponent-pass bounds!) */
  yieldedToPartnerCount: number;
  yieldedToPartnerLow: boolean;
  /** Posterior void/weakness probability [0..1] per ordinary combo type */
  voidProbByType: {
    SINGLE: number;
    PAIR: number;
    TRIPLE: number;
    FULL_HOUSE: number;
    STRAIGHT: number;
    TUBE: number;
    PLATE: number;
  };
}

/**
 * Compute exact remaining unseen cards per rank (sorted high-to-low in Pagat level order)
 * for the live Card Counter (记牌器) and Strategy Calculator Bomb-Threat strip.
 */
export function computeUnseenSummary(
  hand: Card[],
  playedCards: Card[],
  level: LevelRank
): UnseenRankCount[] {
  const myByLv = new Int32Array(17);
  const playedByLv = new Int32Array(17);
  for (const c of hand) myByLv[levelOrderValue(c.rank, level)]++;
  for (const c of playedCards) playedByLv[levelOrderValue(c.rank, level)]++;

  const out: UnseenRankCount[] = [];
  for (let lv = 16; lv >= 2; lv--) {
    const rank = rankFromLevelOrder(lv, level);
    const total = lv >= 15 ? 2 : 8;
    const myCount = myByLv[lv];
    const playedCount = playedByLv[lv];
    const unseenCount = Math.max(0, total - myCount - playedCount);
    out.push({
      rank,
      levelOrder: lv,
      totalInDeck: total,
      unseenCount,
      myCount,
      playedCount,
      bombThreat: lv <= 14 && unseenCount >= 4,
    });
  }
  return out;
}

/**
 * Ultra-fast (<0.5ms) live win probability estimate for Team N/S (Team 0) during gameplay,
 * combining remaining card/partition advantage with finish-order lock-in.
 */
export function estimateLiveWinProbNS(state: GameState): number {
  if (state.phase === 'HAND_OVER' || state.phase === 'MATCH_OVER') {
    if (state.lastHandSummary) {
      return state.lastHandSummary.winnerTeam === 0 ? 1 : 0;
    }
  }
  if (state.phase !== 'PLAYING') {
    return 0.5;
  }

  const p0 = partitionHand(state.hands[0], state.currentLevel, state.rules);
  const p1 = partitionHand(state.hands[1], state.currentLevel, state.rules);
  const p2 = partitionHand(state.hands[2], state.currentLevel, state.rules);
  const p3 = partitionHand(state.hands[3], state.currentLevel, state.rules);

  const finishBonus = (s: Seat) => {
    const idx = state.finishOrder.indexOf(s);
    if (idx === 0) return 5.5;
    if (idx === 1) return 2.5;
    if (idx === 2) return 0.9;
    return 0;
  };

  const t0Score =
    p0.strength * 2.4 +
    p2.strength * 2.4 -
    (p0.turns + p2.turns) * 0.16 +
    (p0.bombs + p2.bombs) * 0.45 +
    finishBonus(0) +
    finishBonus(2);
  const t1Score =
    p1.strength * 2.4 +
    p3.strength * 2.4 -
    (p1.turns + p3.turns) * 0.16 +
    (p1.bombs + p3.bombs) * 0.45 +
    finishBonus(1) +
    finishBonus(3);

  const leadBonus =
    state.lastCombo === null
      ? seatTeam(state.currentTurn) === 0
        ? 0.35
        : -0.35
      : state.lastComboSeat !== null
      ? seatTeam(state.lastComboSeat) === 0
        ? 0.2
        : -0.2
      : 0;

  const diff = t0Score - t1Score + leadBonus;
  return round4(clamp(1 / (1 + Math.exp(-diff * 0.72)), 0.04, 0.96));
}

interface RolloutStats {
  winProb: number;
  expectedLevelGain: number;
  prob12: number;
  prob13: number;
  prob14: number;
}

/** Fast deterministic seeded PRNG (Mulberry32) for reproducible solver evaluations */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Build full per-seat Bayesian beliefs from play history across ALL combo types
 * (positive plays AND passes for SINGLE, PAIR, TRIPLE, STRAIGHT, FULL_HOUSE, TUBE, PLATE, and bombs),
 * keeping partner yields strictly separated from opponent pass bounds.
 */
export function buildSeatBeliefs(
  history: PlayRecord[] | undefined,
  handCounts: [number, number, number, number]
): [SeatBelief, SeatBelief, SeatBelief, SeatBelief] {
  const makeEmpty = (): SeatBelief => ({
    passedSingleRank: 17,
    passedSingleAtCurrent: false,
    passedPairRank: 17,
    passedPairAtCurrent: false,
    passedTripleRank: 17,
    passedTripleAtCurrent: false,
    passedFullHouseRank: 17,
    passedFullHouseAtCurrent: false,
    passedStraightRank: 17,
    passedStraightAtCurrent: false,
    passedTubeRank: 17,
    passedTubeAtCurrent: false,
    passedPlateRank: 17,
    passedPlateAtCurrent: false,
    passedFiveCardRank: 17,
    maxBombTier: 9,
    maxBombRankAtTier: 16,
    noBombProb: 0,
    likelyPairProb: 0,
    likelyTripleProb: 0,
    likelyBomb4Prob: 0,
    likelyFiveCardProb: 0,
    likelySixCardProb: 0,
    likelyPair2: false,
    recentNonPartnerPasses: 0,
    bombsPlayedCount: 0,
    maxBombTierPlayed: 0,
    positivePlaysCount: 0,
    positivePlaysByType: {
      SINGLE: 0,
      PAIR: 0,
      TRIPLE: 0,
      FULL_HOUSE: 0,
      STRAIGHT: 0,
      TUBE: 0,
      PLATE: 0,
    },
    lastPlayType: null,
    lastPlayRank: 0,
    highestOrdinarySinglePlayed: 0,
    seizedControlCount: 0,
    yieldedToPartnerCount: 0,
    yieldedToPartnerLow: false,
    voidProbByType: {
      SINGLE: 0,
      PAIR: 0,
      TRIPLE: 0,
      FULL_HOUSE: 0,
      STRAIGHT: 0,
      TUBE: 0,
      PLATE: 0,
    },
  });

  const beliefs: [SeatBelief, SeatBelief, SeatBelief, SeatBelief] = [
    makeEmpty(),
    makeEmpty(),
    makeEmpty(),
    makeEmpty(),
  ];
  if (!history || history.length === 0) return beliefs;

  const passedTypesAtCurrent: [Set<ComboType>, Set<ComboType>, Set<ComboType>, Set<ComboType>] = [
    new Set(),
    new Set(),
    new Set(),
    new Set(),
  ];
  const passedBombAtCurrent: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  const pairPlayCount: [number, number, number, number] = [0, 0, 0, 0];

  let activeCombo: Combo | null = null;
  let activeSeat: Seat | null = null;
  let activeTrick = -1;
  let activeRemainingAfter = 27;

  for (const rec of history) {
    if (rec.trickNumber !== activeTrick) {
      activeCombo = null;
      activeSeat = null;
      activeTrick = rec.trickNumber;
      activeRemainingAfter = 27;
    }

    if (rec.combo !== null) {
      const b = beliefs[rec.seat];
      const c = rec.combo;
      b.positivePlaysCount++;
      b.lastPlayType = c.type;
      b.lastPlayRank = c.primaryRank;

      if (c.bombTier > 0) {
        b.bombsPlayedCount++;
        if (c.bombTier > b.maxBombTierPlayed) b.maxBombTierPlayed = c.bombTier;
        b.seizedControlCount++;
      } else {
        if (c.type === 'PAIR') pairPlayCount[rec.seat]++;
        switch (c.type) {
          case 'SINGLE':
            b.positivePlaysByType.SINGLE++;
            if (c.primaryRank > b.highestOrdinarySinglePlayed) {
              b.highestOrdinarySinglePlayed = c.primaryRank;
            }
            // Relax stale historical single pass bound if seat restructured & later played a higher single
            if (!b.passedSingleAtCurrent && b.passedSingleRank < 17 && c.primaryRank > b.passedSingleRank) {
              b.passedSingleRank = Math.min(17, c.primaryRank + 1);
            }
            break;
          case 'PAIR':
            b.positivePlaysByType.PAIR++;
            if (!b.passedPairAtCurrent && b.passedPairRank < 17 && c.primaryRank > b.passedPairRank) {
              b.passedPairRank = Math.min(17, c.primaryRank + 1);
            }
            break;
          case 'TRIPLE':
            b.positivePlaysByType.TRIPLE++;
            if (!b.passedTripleAtCurrent && b.passedTripleRank < 17 && c.primaryRank > b.passedTripleRank) {
              b.passedTripleRank = Math.min(17, c.primaryRank + 1);
            }
            break;
          case 'FULL_HOUSE':
            b.positivePlaysByType.FULL_HOUSE++;
            if (!b.passedFullHouseAtCurrent && b.passedFullHouseRank < 17 && c.primaryRank > b.passedFullHouseRank) {
              b.passedFullHouseRank = Math.min(17, c.primaryRank + 1);
            }
            break;
          case 'STRAIGHT':
            b.positivePlaysByType.STRAIGHT++;
            if (!b.passedStraightAtCurrent && b.passedStraightRank < 17 && c.primaryRank > b.passedStraightRank) {
              b.passedStraightRank = Math.min(17, c.primaryRank + 1);
            }
            break;
          case 'TUBE':
            b.positivePlaysByType.TUBE++;
            if (!b.passedTubeAtCurrent && b.passedTubeRank < 17 && c.primaryRank > b.passedTubeRank) {
              b.passedTubeRank = Math.min(17, c.primaryRank + 1);
            }
            break;
          case 'PLATE':
            b.positivePlaysByType.PLATE++;
            if (!b.passedPlateAtCurrent && b.passedPlateRank < 17 && c.primaryRank > b.passedPlateRank) {
              b.passedPlateRank = Math.min(17, c.primaryRank + 1);
            }
            break;
        }
        if (c.primaryRank >= 13 || (c.cards.length >= 5 && c.primaryRank >= 11)) {
          b.seizedControlCount++;
        }
      }
      activeCombo = c;
      activeSeat = rec.seat;
      activeRemainingAfter = rec.remainingAfter;
    } else if (activeCombo !== null && activeSeat !== null) {
      // Keep partner yields strictly separated from opponent pass bounds
      const yieldedToPartner = seatTeam(rec.seat) === seatTeam(activeSeat);
      if (yieldedToPartner) {
        const bp = beliefs[rec.seat];
        bp.yieldedToPartnerCount++;
        if (activeCombo.bombTier === 0 && activeCombo.primaryRank <= 10 && rec.remainingAfter >= 14) {
          bp.yieldedToPartnerLow = true;
        }
        continue;
      }

      const b = beliefs[rec.seat];
      const curCnt = handCounts[rec.seat];
      const atCurrent = curCnt > 0 && rec.remainingAfter === curCnt;
      if (atCurrent) {
        b.recentNonPartnerPasses++;
      }

      if (activeCombo.bombTier > 0) {
        // Passed an opponent's bomb -> unlikely to hold a higher bomb
        if (
          activeCombo.bombTier < b.maxBombTier ||
          (activeCombo.bombTier === b.maxBombTier &&
            activeCombo.primaryRank < b.maxBombRankAtTier)
        ) {
          b.maxBombTier = activeCombo.bombTier;
          b.maxBombRankAtTier = activeCombo.primaryRank;
        }
        if (atCurrent) {
          passedBombAtCurrent[rec.seat] = true;
        }
        if (
          activeCombo.bombTier === 1 &&
          activeCombo.primaryRank <= 8 &&
          (atCurrent || rec.remainingAfter <= 12 || activeRemainingAfter <= 6)
        ) {
          b.noBombProb = Math.max(b.noBombProb, atCurrent ? 0.78 : 0.62);
        } else if (
          activeCombo.bombTier === 2 &&
          activeCombo.primaryRank <= 10 &&
          (atCurrent || activeRemainingAfter <= 4)
        ) {
          b.noBombProb = Math.max(b.noBombProb, atCurrent ? 0.65 : 0.45);
        }
      } else {
        // Passed an opponent's ordinary play
        if (activeRemainingAfter <= 1) {
          b.noBombProb = Math.max(b.noBombProb, atCurrent ? 0.94 : 0.82);
        } else if (activeRemainingAfter <= 2) {
          b.noBombProb = Math.max(b.noBombProb, atCurrent ? 0.90 : 0.78);
        } else if (activeRemainingAfter <= 4) {
          b.noBombProb = Math.max(b.noBombProb, atCurrent ? 0.75 : 0.55);
        } else if (b.bombsPlayedCount >= 2 && activeRemainingAfter <= 6 && b.recentNonPartnerPasses >= 2) {
          b.noBombProb = Math.max(b.noBombProb, 0.55);
        }

        switch (activeCombo.type) {
          case 'SINGLE':
            b.passedSingleRank = Math.min(b.passedSingleRank, activeCombo.primaryRank);
            if (atCurrent) b.passedSingleAtCurrent = true;
            break;
          case 'PAIR':
            b.passedPairRank = Math.min(b.passedPairRank, activeCombo.primaryRank);
            if (atCurrent) b.passedPairAtCurrent = true;
            break;
          case 'TRIPLE':
            b.passedTripleRank = Math.min(b.passedTripleRank, activeCombo.primaryRank);
            if (atCurrent) b.passedTripleAtCurrent = true;
            break;
          case 'FULL_HOUSE':
            b.passedFullHouseRank = Math.min(b.passedFullHouseRank, activeCombo.primaryRank);
            b.passedFiveCardRank = Math.min(b.passedFiveCardRank, activeCombo.primaryRank);
            if (atCurrent) b.passedFullHouseAtCurrent = true;
            break;
          case 'STRAIGHT':
            b.passedStraightRank = Math.min(b.passedStraightRank, activeCombo.primaryRank);
            b.passedFiveCardRank = Math.min(b.passedFiveCardRank, activeCombo.primaryRank);
            if (atCurrent) b.passedStraightAtCurrent = true;
            break;
          case 'TUBE':
            b.passedTubeRank = Math.min(b.passedTubeRank, activeCombo.primaryRank);
            if (atCurrent) b.passedTubeAtCurrent = true;
            break;
          case 'PLATE':
            b.passedPlateRank = Math.min(b.passedPlateRank, activeCombo.primaryRank);
            if (atCurrent) b.passedPlateAtCurrent = true;
            break;
        }

        if (atCurrent) {
          passedTypesAtCurrent[rec.seat].add(activeCombo.type);
        }
      }
    }
  }

  const calcVoidProb = (passedRank: number, atCurrent: boolean, maxRef: number): number => {
    if (passedRank >= 17) return 0;
    const norm = clamp((maxRef - passedRank) / Math.max(1, maxRef - 3), 0, 1);
    return round4(clamp((atCurrent ? 0.45 : 0.22) + (atCurrent ? 0.47 : 0.38) * norm, 0, 0.94));
  };

  // Derive structural posteriors & per-type void probabilities for every seat
  for (let s = 0 as Seat; s < 4; s = (s + 1) as Seat) {
    const b = beliefs[s];
    const cnt = handCounts[s];
    const pTypes = passedTypesAtCurrent[s];

    b.voidProbByType.SINGLE = calcVoidProb(b.passedSingleRank, b.passedSingleAtCurrent, 15);
    b.voidProbByType.PAIR = calcVoidProb(b.passedPairRank, b.passedPairAtCurrent, 15);
    b.voidProbByType.TRIPLE = calcVoidProb(b.passedTripleRank, b.passedTripleAtCurrent, 14);
    b.voidProbByType.FULL_HOUSE = calcVoidProb(b.passedFullHouseRank, b.passedFullHouseAtCurrent, 14);
    b.voidProbByType.STRAIGHT = calcVoidProb(b.passedStraightRank, b.passedStraightAtCurrent, 13);
    b.voidProbByType.TUBE = calcVoidProb(b.passedTubeRank, b.passedTubeAtCurrent, 13);
    b.voidProbByType.PLATE = calcVoidProb(b.passedPlateRank, b.passedPlateAtCurrent, 13);

    if (cnt === 2) {
      if (b.passedSingleAtCurrent) {
        b.likelyPair2 = true;
        if (b.passedSingleRank <= 11) b.likelyPairProb = 0.88;
        else if (b.passedSingleRank <= 13) b.likelyPairProb = 0.78;
        else b.likelyPairProb = 0.62;
      } else if (b.passedSingleRank <= 10) {
        b.likelyPairProb = 0.52;
      }
      if (b.passedPairAtCurrent && b.passedPairRank <= 6 && !b.passedSingleAtCurrent) {
        b.likelyPairProb = Math.min(b.likelyPairProb, 0.2);
      } else if (b.passedPairAtCurrent && b.passedSingleAtCurrent && b.passedPairRank <= 6 && b.passedSingleRank >= 10) {
        b.likelyPairProb = Math.min(b.likelyPairProb, 0.32);
      } else if (pairPlayCount[s] >= 2 && b.passedPairRank >= 12) {
        b.likelyPairProb = Math.max(b.likelyPairProb, 0.44);
      }
    } else if (cnt === 3) {
      const passedS = pTypes.has('SINGLE');
      const passedP = pTypes.has('PAIR');
      if (passedS && passedP) {
        b.likelyTripleProb = 0.86;
      } else if (passedP && b.passedPairRank <= 12) {
        b.likelyTripleProb = 0.78;
      } else if (passedS && b.passedSingleRank <= 11) {
        b.likelyTripleProb = 0.72;
      } else if (passedS || passedP) {
        b.likelyTripleProb = 0.5;
      }
      if (b.passedTripleAtCurrent && b.passedTripleRank <= 5) {
        b.likelyTripleProb = Math.min(b.likelyTripleProb, 0.2);
      }
    } else if (cnt === 4) {
      if (!passedBombAtCurrent[s] && b.noBombProb < 0.5) {
        const subCount =
          (pTypes.has('SINGLE') ? 1 : 0) +
          (pTypes.has('PAIR') ? 1 : 0) +
          (pTypes.has('TRIPLE') ? 1 : 0);
        if (subCount >= 2) b.likelyBomb4Prob = 0.52;
        else if (subCount === 1 && (b.passedSingleRank <= 10 || b.passedPairRank <= 10)) {
          b.likelyBomb4Prob = 0.30;
        }
      }
    } else if (cnt === 5) {
      const subTypes =
        (pTypes.has('SINGLE') ? 1 : 0) +
        (pTypes.has('PAIR') ? 1 : 0) +
        (pTypes.has('TRIPLE') ? 1 : 0);
      if (subTypes >= 2) {
        b.likelyFiveCardProb = 0.85;
      } else if (
        subTypes === 1 &&
        (b.passedSingleRank <= 12 || b.passedPairRank <= 12 || b.passedTripleRank <= 12)
      ) {
        b.likelyFiveCardProb = 0.74;
      } else if (subTypes === 1) {
        b.likelyFiveCardProb = 0.52;
      }
    } else if (cnt === 6) {
      const subTypes =
        (pTypes.has('SINGLE') ? 1 : 0) +
        (pTypes.has('PAIR') ? 1 : 0) +
        (pTypes.has('TRIPLE') ? 1 : 0) +
        (pTypes.has('STRAIGHT') || pTypes.has('FULL_HOUSE') ? 1 : 0);
      if (subTypes >= 2) b.likelySixCardProb = 0.64;
      else if (subTypes === 1) b.likelySixCardProb = 0.40;
      if (b.passedTubeAtCurrent && b.passedTubeRank <= 6 && b.passedPlateAtCurrent && b.passedPlateRank <= 5) {
        b.likelySixCardProb = Math.min(b.likelySixCardProb, 0.18);
      }
    }
  }

  return beliefs;
}

/** Weighted random choice from parallel items & positive weights using deterministic rng */
function pickWeightedIndex(weights: number[], rng: () => number): number {
  let total = 0;
  for (let i = 0; i < weights.length; i++) total += weights[i];
  if (total <= 0) return Math.floor(rng() * weights.length);
  let r = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i];
    if (r <= 0) return i;
  }
  return weights.length - 1;
}

/** Remove sorted or unsorted indices cleanly from an array */
function removeIndicesInPlace<T>(arr: T[], indices: number[]): void {
  const sorted = indices.slice().sort((a, b) => b - a);
  for (const idx of sorted) {
    arr.splice(idx, 1);
  }
}

/** Compute belief compatibility weight for assigning `card` to `seat` given its current rank counts */
function cardBeliefWeight(
  card: Card,
  currentRankCount: number,
  belief: SeatBelief,
  level: LevelRank
): number {
  const lv = levelOrderValue(card.rank, level);
  let w = 1.0;

  // 1. Single rank soft upper bound (relaxed slightly if card is pairing an existing card within passedPairRank)
  if (lv > belief.passedSingleRank) {
    if (currentRankCount >= 1 && lv <= belief.passedPairRank) {
      w *= 0.45;
    } else if (card.rank >= 15 && belief.passedSingleAtCurrent && belief.passedSingleRank <= 13) {
      w *= 0.025;
    } else if (lv === belief.passedSingleRank + 1) {
      w *= belief.passedSingleAtCurrent ? 0.12 : 0.28;
    } else {
      w *= belief.passedSingleAtCurrent ? 0.04 : 0.12;
    }
  }

  // 2. Pair rank soft upper bound
  if (currentRankCount === 1 && lv > belief.passedPairRank) {
    w *= belief.passedPairAtCurrent ? 0.05 : 0.14;
  }

  // 3. Triple rank soft upper bound
  if (currentRankCount === 2 && lv > belief.passedTripleRank) {
    w *= belief.passedTripleAtCurrent ? 0.05 : 0.14;
  }

  // 4. Bomb soft upper bound (passing a bomb, failing to bomb critical threats, or bomb exhaustion)
  if (currentRankCount >= 3 && card.rank <= 14) {
    const nextCnt = currentRankCount + 1;
    const nextTier = nextCnt === 4 ? 1 : nextCnt === 5 ? 2 : nextCnt - 2;
    if (belief.noBombProb > 0.45) {
      w *= Math.max(0.06, 1.0 - 0.85 * belief.noBombProb);
    } else if (belief.bombsPlayedCount >= 2) {
      w *= 0.55;
    }
    if (
      nextTier > belief.maxBombTier ||
      (nextTier === belief.maxBombTier && lv > belief.maxBombRankAtTier)
    ) {
      w *= 0.08;
    }
  }

  return Math.max(w, 0.025); // Small exploration epsilon so surprises remain modeled
}

function getStraightWindows(acesHighOnly: boolean): { ranks: CardRank[]; topRank: number }[] {
  const out: { ranks: CardRank[]; topRank: number }[] = [];
  if (!acesHighOnly) out.push({ ranks: [14, 2, 3, 4, 5], topRank: 5 });
  for (let s = 2; s <= 10; s++) {
    out.push({
      ranks: [s, s + 1, s + 2, s + 3, s + 4] as CardRank[],
      topRank: s + 4,
    });
  }
  return out;
}

function getTubeWindows(acesHighOnly: boolean): { ranks: CardRank[]; topRank: number }[] {
  const out: { ranks: CardRank[]; topRank: number }[] = [];
  if (!acesHighOnly) out.push({ ranks: [14, 2, 3], topRank: 3 });
  for (let s = 2; s <= 12; s++) {
    out.push({ ranks: [s, s + 1, s + 2] as CardRank[], topRank: s + 2 });
  }
  return out;
}

function getPlateWindows(acesHighOnly: boolean): { ranks: CardRank[]; topRank: number }[] {
  const out: { ranks: CardRank[]; topRank: number }[] = [];
  if (!acesHighOnly) out.push({ ranks: [14, 2], topRank: 2 });
  for (let s = 2; s <= 13; s++) {
    out.push({ ranks: [s, s + 1] as CardRank[], topRank: s + 1 });
  }
  return out;
}

/**
 * Pre-sample N belief-constrained determinized unseen-hand deals ONCE so all candidates
 * are evaluated with Common Random Numbers (CRN) reflecting full play history!
 * 100% deterministic for a given `seed`.
 */
function sampleDeterminizedDeals(
  unseenPool: Card[],
  mySeat: Seat,
  myHand: Card[],
  handCounts: [number, number, number, number],
  nRollouts: number,
  seed: number,
  level: LevelRank,
  rules: RulesConfig,
  beliefs: [SeatBelief, SeatBelief, SeatBelief, SeatBelief]
): [Card[], Card[], Card[], Card[]][] {
  const rng = mulberry32(seed);
  const deals: [Card[], Card[], Card[], Card[]][] = [];
  const straightWins = getStraightWindows(rules.acesHighOnly);
  const tubeWins = getTubeWindows(rules.acesHighOnly);
  const plateWins = getPlateWindows(rules.acesHighOnly);

  const otherSeatsBase = ([0, 1, 2, 3] as Seat[])
    .filter((s) => s !== mySeat && handCounts[s] > 0)
    .sort((a, b) => handCounts[a] - handCounts[b] || a - b);

  for (let r = 0; r < nRollouts; r++) {
    const remaining = shuffleCards(unseenPool, rng);
    const simHands: [Card[], Card[], Card[], Card[]] = [[], [], [], []];
    simHands[mySeat] = myHand.slice();

    const assigned = new Set<Seat>();

    // Stage A: Low-card structural posterior assignment (smallest hands first, with exploration epsilon)
    for (const s of otherSeatsBase) {
      const cnt = handCounts[s];
      const b = beliefs[s];
      if (remaining.length < cnt) continue;

      if (cnt === 1) {
        // Weighted single draw respecting passedSingleRank
        const weights = remaining.map((c) => cardBeliefWeight(c, 0, b, level));
        const pick = pickWeightedIndex(weights, rng);
        simHands[s] = [remaining[pick]];
        remaining.splice(pick, 1);
        assigned.add(s);
        continue;
      }

      if (cnt === 2) {
        const pairProb =
          b.likelyPairProb > 0
            ? b.likelyPairProb
            : b.passedPairAtCurrent && b.passedPairRank <= 6
            ? 0.12
            : 0.28;
        if (rng() < pairProb) {
          const byRank = new Map<number, number[]>();
          for (let i = 0; i < remaining.length; i++) {
            const rk = remaining[i].rank;
            const arr = byRank.get(rk);
            if (arr) arr.push(i);
            else byRank.set(rk, [i]);
          }
          const candPairs: { idxs: [number, number]; weight: number }[] = [];
          for (const [rk, idxs] of byRank) {
            if (idxs.length < 2) continue;
            const lv = levelOrderValue(rk as CardRank, level);
            let w = rk >= 15 ? 0.45 : 1.0;
            if (lv > b.passedPairRank) w *= b.passedPairAtCurrent ? 0.05 : 0.12;
            candPairs.push({ idxs: [idxs[0], idxs[1]], weight: Math.max(w, 0.03) });
          }
          if (candPairs.length > 0) {
            const pick = pickWeightedIndex(
              candPairs.map((p) => p.weight),
              rng
            );
            const [i1, i2] = candPairs[pick].idxs;
            simHands[s] = [remaining[i1], remaining[i2]];
            removeIndicesInPlace(remaining, [i1, i2]);
            assigned.add(s);
          }
        }
        continue;
      }

      if (cnt === 3) {
        const tripleProb = b.likelyTripleProb > 0 ? b.likelyTripleProb : 0.14;
        if (rng() < tripleProb) {
          const byRank = new Map<number, number[]>();
          for (let i = 0; i < remaining.length; i++) {
            const rk = remaining[i].rank;
            if (rk >= 15) continue;
            const arr = byRank.get(rk);
            if (arr) arr.push(i);
            else byRank.set(rk, [i]);
          }
          const candTriples: { idxs: number[]; weight: number }[] = [];
          for (const [rk, idxs] of byRank) {
            if (idxs.length < 3) continue;
            const lv = levelOrderValue(rk as CardRank, level);
            const w = lv <= b.passedTripleRank ? 1.0 : b.passedTripleAtCurrent ? 0.05 : 0.12;
            candTriples.push({ idxs: [idxs[0], idxs[1], idxs[2]], weight: w });
          }
          if (candTriples.length > 0) {
            const pick = pickWeightedIndex(
              candTriples.map((t) => t.weight),
              rng
            );
            const chosen = candTriples[pick].idxs;
            simHands[s] = chosen.map((idx) => remaining[idx]);
            removeIndicesInPlace(remaining, chosen);
            assigned.add(s);
          }
        }
        continue;
      }

      if (cnt === 4 && b.likelyBomb4Prob > 0 && b.maxBombTier >= 1 && b.noBombProb < 0.6) {
        if (rng() < b.likelyBomb4Prob) {
          const byRank = new Map<number, number[]>();
          for (let i = 0; i < remaining.length; i++) {
            const rk = remaining[i].rank;
            if (rk >= 15) continue;
            const arr = byRank.get(rk);
            if (arr) arr.push(i);
            else byRank.set(rk, [i]);
          }
          const candBombs: { idxs: number[]; weight: number }[] = [];
          for (const [rk, idxs] of byRank) {
            if (idxs.length < 4) continue;
            const lv = levelOrderValue(rk as CardRank, level);
            const ok = b.maxBombTier > 1 || lv <= b.maxBombRankAtTier;
            candBombs.push({
              idxs: idxs.slice(0, 4),
              weight: ok ? 1.0 : 0.08,
            });
          }
          if (candBombs.length > 0) {
            const pick = pickWeightedIndex(
              candBombs.map((c) => c.weight),
              rng
            );
            const chosen = candBombs[pick].idxs;
            simHands[s] = chosen.map((idx) => remaining[idx]);
            removeIndicesInPlace(remaining, chosen);
            assigned.add(s);
          }
        }
        continue;
      }

      if (cnt === 5) {
        const fiveProb = b.likelyFiveCardProb > 0 ? b.likelyFiveCardProb : 0.16;
        if (rng() < fiveProb) {
          const byRank = new Map<number, number[]>();
          const bySuitRank = new Map<string, number>();
          for (let i = 0; i < remaining.length; i++) {
            const c = remaining[i];
            const arr = byRank.get(c.rank);
            if (arr) arr.push(i);
            else byRank.set(c.rank, [i]);
            if (c.rank <= 14) {
              const sk = `${c.suit}:${c.rank}`;
              if (!bySuitRank.has(sk)) bySuitRank.set(sk, i);
            }
          }

          const cand5: { idxs: number[]; weight: number }[] = [];

          // 5a. Full House candidates
          const tripleRanks = [...byRank.entries()].filter(([rk, idxs]) => rk <= 14 && idxs.length >= 3);
          const pairRanks = [...byRank.entries()].filter(([, idxs]) => idxs.length >= 2);
          if (tripleRanks.length > 0 && pairRanks.length > 1) {
            for (const [tr, tIdxs] of tripleRanks) {
              const otherPairs = pairRanks.filter(([pr]) => pr !== tr);
              if (otherPairs.length === 0) continue;
              const [, pIdxs] = otherPairs[Math.floor(rng() * otherPairs.length)];
              const lv = levelOrderValue(tr as CardRank, level);
              const w =
                lv <= b.passedFullHouseRank
                  ? 2.0
                  : b.passedFullHouseAtCurrent
                  ? 0.08
                  : 0.2;
              cand5.push({
                idxs: [tIdxs[0], tIdxs[1], tIdxs[2], pIdxs[0], pIdxs[1]],
                weight: w,
              });
            }
          }

          // 5b. Straight candidates
          for (const win of straightWins) {
            const picked: number[] = [];
            let ok = true;
            for (const rk of win.ranks) {
              const idxs = byRank.get(rk);
              if (!idxs || idxs.length === 0) {
                ok = false;
                break;
              }
              picked.push(idxs[0]);
            }
            if (ok) {
              const w =
                win.topRank <= b.passedStraightRank
                  ? 1.8
                  : b.passedStraightAtCurrent
                  ? 0.08
                  : 0.2;
              cand5.push({ idxs: picked, weight: w });
            }
          }

          // 5c. Straight Flush candidates (respecting maxBombTier & noBombProb)
          if (b.maxBombTier >= 3 && b.noBombProb < 0.7) {
            for (const suit of SUITS) {
              for (const win of straightWins) {
                const picked: number[] = [];
                let ok = true;
                for (const rk of win.ranks) {
                  const idx = bySuitRank.get(`${suit}:${rk}`);
                  if (idx === undefined) {
                    ok = false;
                    break;
                  }
                  picked.push(idx);
                }
                if (ok) {
                  const bombOk = b.maxBombTier > 3 || win.topRank <= b.maxBombRankAtTier;
                  const w = (bombOk ? 0.9 : 0.06) * (1.0 - 0.7 * b.noBombProb);
                  cand5.push({ idxs: picked, weight: Math.max(w, 0.03) });
                }
              }
            }
          }

          // 5d. 5-Bomb candidates
          if (b.maxBombTier >= 2 && b.noBombProb < 0.7) {
            for (const [rk, idxs] of byRank) {
              if (rk <= 14 && idxs.length >= 5) {
                const lv = levelOrderValue(rk as CardRank, level);
                const bombOk = b.maxBombTier > 2 || lv <= b.maxBombRankAtTier;
                const w = (bombOk ? 0.75 : 0.05) * (1.0 - 0.7 * b.noBombProb);
                cand5.push({ idxs: idxs.slice(0, 5), weight: Math.max(w, 0.03) });
              }
            }
          }

          if (cand5.length > 0) {
            const pick = pickWeightedIndex(
              cand5.map((c) => c.weight),
              rng
            );
            const chosen = cand5[pick].idxs;
            simHands[s] = chosen.map((idx) => remaining[idx]);
            removeIndicesInPlace(remaining, chosen);
            assigned.add(s);
          }
        }
        continue;
      }

      if (cnt === 6 && b.likelySixCardProb > 0) {
        if (rng() < b.likelySixCardProb) {
          const byRank = new Map<number, number[]>();
          for (let i = 0; i < remaining.length; i++) {
            const rk = remaining[i].rank;
            if (rk >= 15) continue;
            const arr = byRank.get(rk);
            if (arr) arr.push(i);
            else byRank.set(rk, [i]);
          }
          const cand6: { idxs: number[]; weight: number }[] = [];
          for (const win of tubeWins) {
            const a = byRank.get(win.ranks[0]);
            const m = byRank.get(win.ranks[1]);
            const z = byRank.get(win.ranks[2]);
            if (a && a.length >= 2 && m && m.length >= 2 && z && z.length >= 2) {
              cand6.push({
                idxs: [a[0], a[1], m[0], m[1], z[0], z[1]],
                weight:
                  win.topRank <= b.passedTubeRank
                    ? 1.5
                    : b.passedTubeAtCurrent
                    ? 0.06
                    : 0.14,
              });
            }
          }
          for (const win of plateWins) {
            const a = byRank.get(win.ranks[0]);
            const z = byRank.get(win.ranks[1]);
            if (a && a.length >= 3 && z && z.length >= 3) {
              cand6.push({
                idxs: [a[0], a[1], a[2], z[0], z[1], z[2]],
                weight:
                  win.topRank <= b.passedPlateRank
                    ? 1.5
                    : b.passedPlateAtCurrent
                    ? 0.06
                    : 0.14,
              });
            }
          }
          if (cand6.length > 0) {
            const pick = pickWeightedIndex(
              cand6.map((c) => c.weight),
              rng
            );
            const chosen = cand6[pick].idxs;
            simHands[s] = chosen.map((idx) => remaining[idx]);
            removeIndicesInPlace(remaining, chosen);
            assigned.add(s);
          }
        }
      }
    }

    // Stage B: Fill remaining open seats respecting per-seat soft bounds smoothly
    const openSeats = otherSeatsBase.filter((s) => !assigned.has(s));
    if (openSeats.length > 0 && remaining.length > 0) {
      const slotsLeft = new Int32Array(4);
      let totalNeeded = 0;
      for (const s of openSeats) {
        slotsLeft[s] = handCounts[s];
        totalNeeded += handCounts[s];
      }
      const seatRankCounts: [Int8Array, Int8Array, Int8Array, Int8Array] = [
        new Int8Array(17),
        new Int8Array(17),
        new Int8Array(17),
        new Int8Array(17),
      ];

      if (remaining.length <= totalNeeded) {
        // Real-game exact unseen pool: process high-levelOrder cards first so constrained seats
        // smoothly route high cards to unconstrained seats before capacity runs out!
        // Preserves randomized order within equal levelOrder values.
        remaining.sort(
          (a, b) => levelOrderValue(b.rank, level) - levelOrderValue(a.rank, level)
        );
        for (const card of remaining) {
          const lv = levelOrderValue(card.rank, level);
          const avail: Seat[] = [];
          const weights: number[] = [];
          for (const s of openSeats) {
            if (slotsLeft[s] <= 0) continue;
            avail.push(s);
            const bw = cardBeliefWeight(card, seatRankCounts[s][lv], beliefs[s], level);
            weights.push(slotsLeft[s] * bw);
          }
          if (avail.length === 0) break;
          const pickSeat = avail[pickWeightedIndex(weights, rng)];
          simHands[pickSeat].push(card);
          seatRankCounts[pickSeat][lv]++;
          slotsLeft[pickSeat]--;
        }
      } else {
        // Synthetic position with partial playedCards (more unseen cards than slots):
        // Draw belief-weighted cards per seat (smallest hands first) so beliefs work even with 1 opponent!
        for (const s of openSeats) {
          const b = beliefs[s];
          while (slotsLeft[s] > 0 && remaining.length > 0) {
            const weights = new Array<number>(remaining.length);
            for (let i = 0; i < remaining.length; i++) {
              const c = remaining[i];
              const lv = levelOrderValue(c.rank, level);
              weights[i] = cardBeliefWeight(c, seatRankCounts[s][lv], b, level);
            }
            const pickIdx = pickWeightedIndex(weights, rng);
            const chosen = remaining[pickIdx];
            simHands[s].push(chosen);
            seatRankCounts[s][levelOrderValue(chosen.rank, level)]++;
            slotsLeft[s]--;
            // Swap-pop O(1) removal
            remaining[pickIdx] = remaining[remaining.length - 1];
            remaining.pop();
          }
        }
      }
    }

    deals.push(simHands);
  }
  return deals;
}

/**
 * 2v2 Partner-Momentum & Signaling state extracted from current hand's `history` + `handCounts`.
 * Captures partner tempo surges (bomb / high lead seizure while racing out <= 7 cards)
 * and early weakness signals (passing mid/low tricks while holding >= 14 cards).
 */
export interface PartnerSignal {
  /** Partner recently seized lead/control with a high play (>= A/Lv/Joker or strong 5+ card) or bomb */
  partnerSeizedLeadRecently: boolean;
  /** Partner played a bomb recently (or bombed earlier and is now <= 7 cards) */
  partnerBombedRecently: boolean;
  /** Partner recently seized momentum/bombed AND is actively racing out (1..7 cards left) */
  partnerRacingOut: boolean;
  /** Partner passed an opponent's mid/low non-bomb trick while holding >= 14 cards and is still heavy (>= 14 cards) */
  partnerPassedWeaklyEarly: boolean;
  /** Number of weak early passes observed from partner */
  partnerWeakPassCount: number;
  /** Partner's most recent non-pass play in the hand */
  partnerLastPlay: Combo | null;
}

/**
 * Extract 2v2 Partner-Momentum & Signaling intelligence from `history` and `handCounts`.
 * Level-shift safe across all Pagat levels (Lv 2..Lv A).
 */
export function analyzePartnerSignals(
  seat: Seat,
  history: PlayRecord[] | undefined,
  handCounts: [number, number, number, number]
): PartnerSignal {
  const empty: PartnerSignal = {
    partnerSeizedLeadRecently: false,
    partnerBombedRecently: false,
    partnerRacingOut: false,
    partnerPassedWeaklyEarly: false,
    partnerWeakPassCount: 0,
    partnerLastPlay: null,
  };
  const pSeat = partnerSeat(seat);
  const partnerCnt = handCounts[pSeat];
  if (!history || history.length === 0 || partnerCnt <= 0) {
    return empty;
  }

  const latestTrick = history[history.length - 1].trickNumber;
  const recentIdxStart = Math.max(0, history.length - 14);

  let activeTrick = -1;
  let activeCombo: Combo | null = null;
  let activeSeat: Seat | null = null;

  let partnerSeizedLeadRecently = false;
  let partnerBombedRecently = false;
  let partnerWeakPassCount = 0;
  let partnerLastPlay: Combo | null = null;

  for (let i = 0; i < history.length; i++) {
    const rec = history[i];
    if (rec.trickNumber !== activeTrick) {
      activeTrick = rec.trickNumber;
      activeCombo = null;
      activeSeat = null;
    }

    const isRecent = i >= recentIdxStart || rec.trickNumber >= latestTrick - 2;

    if (rec.combo !== null) {
      if (rec.seat === pSeat) {
        partnerLastPlay = rec.combo;
        if (rec.combo.bombTier > 0 && (isRecent || partnerCnt <= 7)) {
          partnerBombedRecently = true;
          partnerSeizedLeadRecently = true;
        } else if (isRecent) {
          const isHighControl = rec.combo.primaryRank >= 13; // A / Level / BJ / RJ (or K/A seq)
          const isStrongShed = rec.combo.cards.length >= 5 && rec.combo.primaryRank >= 11;
          const isAggressiveShortRace =
            rec.remainingAfter <= 7 &&
            (rec.combo.primaryRank >= 12 || rec.combo.cards.length >= 3);
          if (isHighControl || isStrongShed || isAggressiveShortRace) {
            partnerSeizedLeadRecently = true;
          }
        }
      }
      activeCombo = rec.combo;
      activeSeat = rec.seat;
    } else if (rec.seat === pSeat && activeCombo !== null && activeSeat !== null) {
      // Partner passed: check if partner passed an opponent's mid/low ordinary play while heavy (>= 14 cards)
      const oppPlayed = seatTeam(activeSeat) !== seatTeam(pSeat);
      if (
        oppPlayed &&
        activeCombo.bombTier === 0 &&
        activeCombo.primaryRank <= 11 &&
        rec.remainingAfter >= 14 &&
        partnerCnt >= 14
      ) {
        partnerWeakPassCount++;
      }
    }
  }

  const partnerRacingOut =
    partnerCnt > 0 && partnerCnt <= 7 && (partnerSeizedLeadRecently || partnerBombedRecently);
  const partnerPassedWeaklyEarly =
    partnerWeakPassCount >= 1 && partnerCnt >= 14 && !partnerSeizedLeadRecently;

  return {
    partnerSeizedLeadRecently,
    partnerBombedRecently,
    partnerRacingOut,
    partnerPassedWeaklyEarly,
    partnerWeakPassCount,
    partnerLastPlay,
  };
}

/**
 * Surgical Guan Dan Tactical Invariants (DanZero-v5):
 * Stripped of noisy midgame heuristic overrides that fought the neural net (proven by 100k-game diagnostics),
 * keeping ONLY mathematically sharp safety invariants & high-leverage edge guards:
 * immediate 1-turn wins, never bombing partner, critical <=2-card defense, seat-order blocking (顶下家),
 * safe partner feeding, Trick-1 bomb/Joker conservation, Straight Flush/bomb-tier downgrade protection,
 * and sharp 2v2 partner-momentum / fast-takeover cooperation.
 */
function grandmasterTacticalAdjustment(
  ctx: FeatureContext,
  action: Combo | null,
  before: HandPartition,
  after: HandPartition,
  seatBeliefs?: [SeatBelief, SeatBelief, SeatBelief, SeatBelief],
  partnerSignal?: PartnerSignal,
  priorScale = 0.15
): number {
  const { seat, hand, level, handCounts, lastCombo, lastComboSeat, finishOrder } = ctx;
  const pSeat = partnerSeat(seat);
  const rightOpp = nextSeatCCW(seat);
  const leftOpp = prevSeatCCW(seat);
  const partnerCnt = handCounts[pSeat];
  const rightOppCnt = handCounts[rightOpp];
  const leftOppCnt = handCounts[leftOpp];
  const activeOpps = [rightOppCnt, leftOppCnt].filter((c) => c > 0);
  const minOpp = activeOpps.length > 0 ? Math.min(...activeOpps) : 27;
  const myCnt = hand.length;
  const isLeading = lastCombo === null;
  const lastByPartner = !isLeading && lastComboSeat === pSeat;
  const partnerRacingOut = partnerSignal?.partnerRacingOut ?? false;
  const partnerBombedRecently = partnerSignal?.partnerBombedRecently ?? false;
  const partnerWeakEarly = (partnerSignal?.partnerPassedWeaklyEarly ?? false) && partnerCnt >= 18;
  const fastTakeoverMode = partnerWeakEarly && before.turns <= 5;

  // Immediate winning play always dominates
  if (action !== null && action.cards.length === myCnt) {
    if (finishOrder.length === 1 && finishOrder[0] === pSeat) return 4.6;
    if (finishOrder.length === 0) return 3.9;
    return 3.0;
  }

  let hardFloor = 0;
  let adj = 0;

  if (action === null) {
    // PASS: zero meddling on normal midgame turns — only sharp partner-racing yield, critical <=2 defense, or fast takeover!
    if (lastByPartner) {
      if (lastCombo && lastCombo.primaryRank >= 13 && after.turns > 2) adj += 0.25;
      if (partnerRacingOut && partnerCnt <= 5) {
        adj += partnerBombedRecently ? 1.05 : 0.75;
      } else if (
        fastTakeoverMode &&
        lastCombo &&
        lastCombo.bombTier === 0 &&
        lastCombo.primaryRank <= 10
      ) {
        adj -= 0.55;
      }
    } else if (minOpp <= 2) {
      const actorCnt = lastComboSeat !== null ? handCounts[lastComboSeat] : 27;
      return actorCnt <= 2 ? -2.2 : -1.2; // Hard guard: never pass against a <=2-card opponent
    } else if (minOpp <= 3) {
      adj -= 0.55;
    }
    return adj * priorScale;
  }

  const isBomb = action.bombTier > 0;
  const wildsUsed = action.cards.filter((c) => isWildCard(c, level)).length;

  // 1. Bomb Conservation & Timing (hard safety floors + calibrated soft prior)
  if (isBomb) {
    if (lastByPartner) {
      if (partnerCnt > 0 || rightOppCnt === 0) {
        return -6.5; // Hard invariant: never bomb active partner or waste free Jie Feng
      } else if (rightOppCnt > 5) {
        adj -= 4.5;
      } else {
        // Partner already finished (0 cards) and rightOpp acts next with <=5 cards:
        // prefer free Jie Feng unless intercepting prevents rightOpp from going out!
        adj -= 0.8;
      }
    } else if (isLeading) {
      if (after.turns === 1) {
        adj += 0.95;
      } else if (myCnt >= 25 && minOpp >= 10) {
        return -3.0 - action.bombTier * 0.35; // Hard invariant: never waste a bomb on Trick-1 lead
      } else if (myCnt >= 14 && minOpp >= 10) {
        adj -= 3.0 + action.bombTier * 0.35;
      } else if (myCnt >= 10 && minOpp >= 8) {
        adj -= 1.8 + action.bombTier * 0.25;
      }
    } else {
      if (after.turns === 1) {
        adj += 1.15;
      } else if (minOpp <= 3) {
        adj += 0.95 - (action.bombTier - 1) * 0.22;
      } else if (minOpp >= 18) {
        const isSmallTarget =
          lastCombo !== null &&
          lastCombo.bombTier === 0 &&
          (lastCombo.type === 'SINGLE' || lastCombo.type === 'PAIR' || lastCombo.type === 'TRIPLE');
        adj -= (isSmallTarget ? 2.1 : 1.1) + action.bombTier * 0.28;
      }
    }
  } else {
    // Ordinary non-bomb plays
    if (lastByPartner) {
      if (partnerRacingOut && partnerCnt <= 5 && after.turns >= 2) {
        adj -= 1.35;
      } else if (
        fastTakeoverMode &&
        lastCombo &&
        lastCombo.bombTier === 0 &&
        lastCombo.primaryRank <= 10 &&
        after.turns < before.turns
      ) {
        adj += 0.75;
      }
    }

    if (isLeading) {
      // True opening-trick restraint ONLY (myCnt >= 22)
      if (myCnt >= 22) {
        if (action.primaryRank >= 15) adj -= 0.55;
        else if (action.primaryRank === 14 && action.cards.length <= 2) adj -= 0.35;
        if (wildsUsed > 0 && action.cards.length <= 2) adj -= 0.55 * wildsUsed;
      }

      const rightBelief = seatBeliefs?.[rightOpp];
      const partnerBelief = seatBeliefs?.[pSeat];

      const rightOppThreatensSameSize =
        rightOppCnt > 0 &&
        (rightOppCnt === action.cards.length ||
          (rightOppCnt <= 2 &&
            !(rightOppCnt === 2 && action.type === 'SINGLE' && (rightBelief?.likelyPairProb ?? 0) >= 0.7)) ||
          (rightOppCnt === 3 && action.cards.length === 3) ||
          (rightOppCnt === 5 && action.cards.length === 5));

      // Safe partner feeding when partner is down to 1-3 cards and rightOpp cannot hijack it
      if (
        partnerCnt > 0 &&
        partnerCnt <= 3 &&
        action.cards.length === partnerCnt &&
        action.primaryRank <= 10 &&
        !rightOppThreatensSameSize
      ) {
        adj += 1.0 + (10 - action.primaryRank) * 0.03;
        if (partnerCnt <= 2 && action.primaryRank <= 9 && (rightOppCnt === 0 || rightOppCnt >= 10)) {
          adj += 1.6;
        }
        if (partnerCnt === 2 && (partnerBelief?.likelyPairProb ?? 0) >= 0.5) adj += 0.25;
        if (partnerRacingOut && (rightOppCnt === 0 || rightOppCnt >= 6)) adj += 4.2;
      }

      // Seat-order blocking (顶下家): hard zero-blunder safety floors for exact 1/2-card gift wraps
      // + calibrated soft priors for broader blocking & belief amplification
      if (rightOppCnt === 1) {
        if (action.type === 'SINGLE') {
          if (action.primaryRank <= 10) hardFloor -= 2.1;
          else if (action.primaryRank <= 12) hardFloor -= 1.425;
          else if (action.primaryRank === 13) adj -= 9.5;
          else adj += 1.5;
        } else if (action.cards.length >= 2) {
          adj += 3.0;
        }
      } else if (rightOppCnt === 2) {
        const pairBelief = rightBelief?.likelyPairProb ?? 0;
        if (action.type === 'PAIR') {
          if (action.primaryRank <= 11) {
            hardFloor -= 1.725;
            adj -= 8.5 * pairBelief;
          } else if (action.primaryRank <= 13) {
            adj -= 3.5 + 5.0 * pairBelief;
          }
        } else if (action.cards.length >= 3) {
          adj += 0.8;
        } else if (action.type === 'SINGLE') {
          adj += 0.45 + 0.4 * pairBelief;
        }
      } else if (rightOppCnt === 3) {
        const tripleBelief = rightBelief?.likelyTripleProb ?? 0;
        if (action.type === 'TRIPLE') {
          if (action.primaryRank <= 11) adj -= 9.0 + 4.5 * tripleBelief;
          else if (action.primaryRank <= 13) adj -= 2.5 + 2.0 * tripleBelief;
        } else if (action.cards.length >= 4) {
          adj += 2.0;
        }
      } else if (rightOppCnt === 5) {
        const fiveBelief = rightBelief?.likelyFiveCardProb ?? 0;
        if (action.cards.length === 5 && action.primaryRank <= 10) {
          adj -= 6.5 + 5.5 * fiveBelief;
        }
      }

      if (leftOppCnt === 1 && (partnerCnt === 0 || partnerCnt >= 6) && action.type === 'SINGLE' && action.primaryRank <= 11) {
        adj -= 1.1;
      } else if (leftOppCnt === 2 && (partnerCnt === 0 || partnerCnt >= 6) && action.type === 'PAIR' && action.primaryRank <= 11) {
        adj -= 1.0;
      }
    } else if (lastCombo && lastCombo.bombTier === 0) {
      // Trick-1 Joker overkill guard ONLY (myCnt >= 20, minOpp >= 18)
      if (myCnt >= 20 && before.turns >= 7 && minOpp >= 18 && action.type === 'SINGLE') {
        if (action.primaryRank === 16 && lastCombo.primaryRank <= 10) {
          adj -= 0.85;
        } else if (action.primaryRank === 15 && lastCombo.primaryRank <= 10) {
          adj -= 0.65;
        }
      } else if (
        !lastByPartner &&
        before.turns <= 5 &&
        action.type === 'SINGLE' &&
        action.primaryRank >= 15 &&
        lastCombo.primaryRank >= 11 &&
        after.turns < before.turns &&
        after.bombs >= 1
      ) {
        // Gentle nudge ONLY for clean <=5-turn standalone Joker takeover with bomb backup
        adj += 0.75;
      }

      // Follow-blocking leftOpp into a 1-2 card rightOpp
      if (lastComboSeat === leftOpp) {
        if (rightOppCnt === 1 && action.type === 'SINGLE') {
          if (action.primaryRank <= 11) adj -= 1.25;
          else if (action.primaryRank >= 14) adj += 0.55;
        } else if (rightOppCnt === 2 && action.type === 'PAIR') {
          if (action.primaryRank <= 10) adj -= 1.05;
          else if (action.primaryRank >= 14) adj += 0.45;
        }
      }
    }
  }

  // Strongly penalize breaking OR downgrading an existing bomb (e.g. Straight Flush -> 4-Bomb) on non-emergency plays
  if (!isBomb && after.turns >= 2) {
    const beforeBomb = computePartitionBombStats(before);
    const afterBomb = computePartitionBombStats(after);
    if (afterBomb.bombPower < beforeBomb.bombPower - 0.05) {
      // Hard early-lead Straight Flush preservation guard (prevents breaking SFs on Trick 1-3 leads)
      if (
        isLeading &&
        myCnt >= 15 &&
        minOpp >= 12 &&
        beforeBomb.maxBombTier >= 3 &&
        afterBomb.maxBombTier < beforeBomb.maxBombTier
      ) {
        return -2.8;
      }
      const powerDrop = beforeBomb.bombPower - afterBomb.bombPower;
      if (minOpp >= 7 || (isLeading && minOpp >= 4)) {
        adj -= 1.45 * powerDrop;
        if (beforeBomb.maxBombTier >= 3 && afterBomb.maxBombTier < beforeBomb.maxBombTier) {
          adj -= 0.85;
        }
      }
    }
  }

  return hardFloor + adj * priorScale;
}

interface EndgameContext {
  unseenByLv: Int32Array;
  unseenWilds: number;
  maxOppCnt: number;
  maxOppBomb: { tier: number; rank: number };
  hasAnyLegalBeat: boolean;
  hasNonBombBeat: boolean;
  hasMultiCardNonBombLead: boolean;
  hasNonPairNonBombLead: boolean;
  hasNonTripleNonBombLead: boolean;
  highestLegalSingleRank: number;
  highestLegalPairRank: number;
}

function buildEndgameContext(
  input: SolvePositionInput,
  unseenPool: Card[],
  legalMoves: Combo[],
  rules: RulesConfig
): EndgameContext {
  const unseenByLv = new Int32Array(17);
  const unseenNaturalByRank = new Int32Array(17);
  let unseenWilds = 0;

  for (const c of unseenPool) {
    unseenByLv[levelOrderValue(c.rank, input.level)]++;
    if (isWildCard(c, input.level)) {
      unseenWilds++;
    } else {
      unseenNaturalByRank[c.rank]++;
    }
  }

  const rightOpp = nextSeatCCW(input.seat);
  const leftOpp = prevSeatCCW(input.seat);
  const maxOppCnt = Math.max(input.handCounts[rightOpp], input.handCounts[leftOpp]);

  // Compute maximum possible bomb ANY active opponent could hold from unseenPool
  let maxTier = 0;
  let maxRank = 0;

  if (maxOppCnt >= 4) {
    if (unseenByLv[15] >= 2 && unseenByLv[16] >= 2) {
      maxTier = 9;
      maxRank = 16;
    } else {
      // Check N-of-a-kind bombs up to min(maxOppCnt, rules.maxBombSize)
      const capN = Math.min(maxOppCnt, rules.maxBombSize);
      for (let r = 2; r <= 14; r++) {
        const nat = unseenNaturalByRank[r];
        if (nat === 0) continue;
        const maxSize = Math.min(capN, nat + unseenWilds);
        if (maxSize >= 4) {
          const tier = maxSize === 4 ? 1 : maxSize === 5 ? 2 : maxSize - 2;
          const lv = levelOrderValue(r as CardRank, input.level);
          if (tier > maxTier || (tier === maxTier && lv > maxRank)) {
            maxTier = tier;
            maxRank = lv;
          }
        }
      }

      // Check Straight Flush (tier 3) if maxOppCnt >= 5 and maxTier <= 3
      if (maxOppCnt >= 5 && maxTier <= 3) {
        const suitHasRank = new Set<string>();
        for (const c of unseenPool) {
          if (!isWildCard(c, input.level) && c.rank <= 14) {
            suitHasRank.add(`${c.suit}:${c.rank}`);
          }
        }
        const wins = getStraightWindows(rules.acesHighOnly);
        for (const suit of SUITS) {
          for (let wi = wins.length - 1; wi >= 0; wi--) {
            const win = wins[wi];
            let missing = 0;
            for (const rk of win.ranks) {
              if (!suitHasRank.has(`${suit}:${rk}`)) missing++;
            }
            if (missing <= unseenWilds) {
              if (3 > maxTier || (maxTier === 3 && win.topRank > maxRank)) {
                maxTier = 3;
                maxRank = win.topRank;
              }
              break;
            }
          }
        }
      }
    }
  }

  let hasNonBombBeat = false;
  let hasMultiCardNonBombLead = false;
  let hasNonPairNonBombLead = false;
  let hasNonTripleNonBombLead = false;
  let highestLegalSingleRank = 0;
  let highestLegalPairRank = 0;

  for (const m of legalMoves) {
    if (m.bombTier === 0) {
      hasNonBombBeat = true;
      if (m.cards.length >= 2) hasMultiCardNonBombLead = true;
      if (m.type !== 'PAIR') hasNonPairNonBombLead = true;
      if (m.type !== 'TRIPLE') hasNonTripleNonBombLead = true;
      if (m.type === 'SINGLE' && m.primaryRank > highestLegalSingleRank) {
        highestLegalSingleRank = m.primaryRank;
      }
      if (m.type === 'PAIR' && m.primaryRank > highestLegalPairRank) {
        highestLegalPairRank = m.primaryRank;
      }
    }
  }

  return {
    unseenByLv,
    unseenWilds,
    maxOppCnt,
    maxOppBomb: { tier: maxTier, rank: maxRank },
    hasAnyLegalBeat: legalMoves.length > 0,
    hasNonBombBeat,
    hasMultiCardNonBombLead,
    hasNonPairNonBombLead,
    hasNonTripleNonBombLead,
    highestLegalSingleRank,
    highestLegalPairRank,
  };
}

/** Check whether any active opponent can possibly beat `action` with a same-type ordinary play */
function canOppBeatOrdinary(action: Combo, eg: EndgameContext): boolean {
  if (action.bombTier > 0) return false;
  if (eg.maxOppCnt < action.cards.length) return false;

  if (action.type === 'SINGLE') {
    for (let lv = action.primaryRank + 1; lv <= 16; lv++) {
      if (eg.unseenByLv[lv] > 0) return true;
    }
    return false;
  }
  if (action.type === 'PAIR') {
    for (let lv = action.primaryRank + 1; lv <= 16; lv++) {
      // Wild cards are already counted inside unseenByLv[14] and cannot substitute for Jokers (lv >= 15).
      if (lv >= 14) {
        if (eg.unseenByLv[lv] >= 2) return true;
      } else if (eg.unseenByLv[lv] >= 1 && eg.unseenByLv[lv] + eg.unseenWilds >= 2) {
        return true;
      }
    }
    return false;
  }
  if (action.type === 'TRIPLE' || action.type === 'FULL_HOUSE') {
    if (action.primaryRank >= 14) return false;
    for (let lv = action.primaryRank + 1; lv <= 14; lv++) {
      if (lv === 14) {
        if (eg.unseenByLv[14] >= 3) return true;
      } else if (eg.unseenByLv[lv] >= 1 && eg.unseenByLv[lv] + eg.unseenWilds >= 3) {
        return true;
      }
    }
    return false;
  }
  // STRAIGHT / TUBE / PLATE
  return action.primaryRank < 14;
}

/** Check whether any active opponent can possibly beat `action` with a bomb */
function canOppBeatWithBomb(action: Combo, eg: EndgameContext): boolean {
  if (eg.maxOppBomb.tier === 0) return false;
  if (action.bombTier === 0) return true;
  if (eg.maxOppBomb.tier !== action.bombTier) {
    return eg.maxOppBomb.tier > action.bombTier;
  }
  return eg.maxOppBomb.rank > action.primaryRank;
}

/**
 * Exact 1–2 ply Endgame Solver check (active when <= 18 unseen cards OR any active seat <= 5 cards).
 * Detects forced 1-2 checkmates, unstoppable bomb + 1-turn sequences, ordinary-lead traps,
 * opponent immediate-loss passes, and belief-amplified seat-order blocks.
 */
function endgameExactCheck(
  input: SolvePositionInput,
  action: Combo | null,
  remCards: Card[],
  before: HandPartition,
  after: HandPartition,
  eg: EndgameContext,
  beliefs: [SeatBelief, SeatBelief, SeatBelief, SeatBelief],
  rules: RulesConfig,
  endgameSoftScale = 0.15
): { adj: number; extraTags: string[]; extraReason: string | null } {
  const pSeat = partnerSeat(input.seat);
  const rightOpp = nextSeatCCW(input.seat);
  const leftOpp = prevSeatCCW(input.seat);
  const partnerCnt = input.handCounts[pSeat];
  const rightOppCnt = input.handCounts[rightOpp];
  const leftOppCnt = input.handCounts[leftOpp];
  const isLeading = input.lastCombo === null;
  const lastByPartner = !isLeading && input.lastComboSeat === pSeat;
  const partnerAlreadyFirst =
    input.finishOrder.length === 1 && input.finishOrder[0] === pSeat;

  let adj = 0;
  let exactMateAdj = 0;
  const extraTags: string[] = [];
  let extraReason: string | null = null;

  // 1. Immediate 1-Ply Finish
  if (action !== null && remCards.length === 0) {
    if (partnerAlreadyFirst) {
      return {
        adj: 1.5,
        extraTags: ['Forced 1-2 Win'],
        extraReason: 'Exact endgame: empties immediately to lock in a 1-2 double victory.',
      };
    }
    return {
      adj: 0.9,
      extraTags: ['Endgame Finish'],
      extraReason: null,
    };
  }

  // 2. Exact 1-Ply Opponent Immediate-Loss Guard on PASS
  if (action === null) {
    if (!isLeading && !lastByPartner && eg.hasAnyLegalBeat) {
      const actorCnt =
        input.lastComboSeat !== null ? input.handCounts[input.lastComboSeat] : 27;
      if (actorCnt <= 2) {
        adj -= input.lastComboSeat === rightOpp ? 3.8 : 2.9;
        extraReason = `Passing hands ${actorCnt}-card opponent a free lead for an immediate win.`;
      } else if (
        rightOppCnt <= 2 &&
        input.lastCombo !== null &&
        input.lastCombo.cards.length === rightOppCnt
      ) {
        adj -= 3.5;
        extraReason = `Passing lets ${rightOppCnt}-card next opponent finish uncontested.`;
      } else if (actorCnt <= 3 && input.lastComboSeat === rightOpp) {
        adj -= eg.hasNonBombBeat ? 1.8 : 1.1;
      } else if (actorCnt <= 5 && eg.hasNonBombBeat) {
        adj -= 0.75;
      }
    }
    return { adj, extraTags, extraReason };
  }

  // 3. Exact 2-Ply Forced Checkmate Analysis (`remCards` is a single legal combo!)
  const remCombos = remCards.length <= 10 ? classifyCards(remCards, input.level, rules) : [];
  if (remCombos.length > 0) {
    const remBest = remCombos[0]; // Strongest interpretation (bomb first if bomb)
    const ordinaryBeatable = canOppBeatOrdinary(action, eg);
    const bombBeatable = canOppBeatWithBomb(action, eg);

    if (!ordinaryBeatable && !bombBeatable) {
      // 100% MATHEMATICALLY UNSTOPPABLE 2-TURN CHECKMATE!
      // Never grant checkmate bonus to bombing an active partner (only allowed when partner already finished & rightOpp acts next)
      if (!(lastByPartner && action.bombTier > 0 && (partnerCnt > 0 || rightOppCnt === 0))) {
        exactMateAdj += partnerAlreadyFirst ? 2.6 : input.finishOrder.length === 0 ? 2.1 : 1.4;
        extraTags.push(partnerAlreadyFirst ? 'Forced 1-2 Checkmate' : 'Forced Checkmate');
        extraReason = `Unstoppable 2-turn checkmate: ${action.label} cannot be beaten, leaving winning ${remBest.label}.`;
      }
    } else if (action.bombTier > 0) {
      // Bomb + 1-turn finish (checkmate unless an opponent holds a strictly bigger bomb)
      const oppsNoBomb =
        (rightOppCnt < 4 || beliefs[rightOpp].maxBombTier < action.bombTier || beliefs[rightOpp].noBombProb >= 0.75) &&
        (leftOppCnt < 4 || beliefs[leftOpp].maxBombTier < action.bombTier || beliefs[leftOpp].noBombProb >= 0.75);
      if (!isLeading && !lastByPartner) {
        exactMateAdj += partnerAlreadyFirst ? 2.1 : input.finishOrder.length === 0 ? 1.7 : 1.2;
        if (oppsNoBomb) exactMateAdj += 0.4;
        extraTags.push(partnerAlreadyFirst ? '1-2 Checkmate Bomb' : 'Checkmate Bomb');
        extraReason = `Seizes control with ${action.label} to finish next turn with ${remBest.label}.`;
      } else if (isLeading) {
        const oppCanGoOutOnRem =
          remBest.bombTier === 0 &&
          ((rightOppCnt === remBest.cards.length && canOppBeatOrdinary(remBest, eg)) ||
            (leftOppCnt === remBest.cards.length && canOppBeatOrdinary(remBest, eg)));
        exactMateAdj += (partnerAlreadyFirst ? 1.6 : 1.25) + (oppsNoBomb ? 0.45 : 0) + (oppCanGoOutOnRem ? 0.65 : 0);
        extraTags.push('Checkmate Line');
        extraReason = `Leads ${action.label} to guarantee the tempo for winning ${remBest.label}.`;
      }
    } else if (!ordinaryBeatable) {
      // Unbeatable ordinary combo + 1-turn finish (only a bomb can stop us)
      adj += partnerAlreadyFirst ? 1.85 : input.finishOrder.length === 0 ? 1.45 : 1.0;
      extraTags.push('2-Turn Lock');
      extraReason = `Controls the trick with unbeatable ${action.label}, threatening ${remBest.label} next turn.`;
    } else if (isLeading && remBest.bombTier > 0) {
      // Leading an ordinary card while keeping a bomb for the final turn:
      // CHECK TRAP: can rightOpp or leftOpp go out IMMEDIATELY on `action` before we drop our bomb?!
      const rightCanWinNow = rightOppCnt === action.cards.length;
      const leftCanWinNow = leftOppCnt === action.cards.length;
      if (rightCanWinNow || leftCanWinNow) {
        adj -= rightCanWinNow ? 3.2 : 2.2;
        extraReason = `Danger: leading ${action.label} lets opponent go out before your ${remBest.label} can act!`;
      } else {
        // Safe bait: opponent cannot go out on this trick, so we bomb and empty immediately next!
        adj += partnerAlreadyFirst ? 1.4 : 1.05;
        extraTags.push('Bomb Trap Win');
      }
    }
  } else if (
    (partnerAlreadyFirst || input.finishOrder.length === 0) &&
    before.bombs >= 1 &&
    before.turns <= 3 &&
    after.turns <= 2 &&
    after.turns < before.turns &&
    after.bombs >= 1 &&
    action.bombTier === 0
  ) {
    // 4. Exact 3-Turn Unstoppable 1-2 Lock (e.g. Full House + Pair + Bomb -> clean 1st step!)
    const feedsOpp =
      isLeading &&
      ((rightOppCnt === action.cards.length && canOppBeatOrdinary(action, eg)) ||
        (rightOppCnt === 1 && action.type === 'SINGLE' && action.primaryRank <= 13) ||
        (rightOppCnt === 2 && action.type === 'PAIR' && action.primaryRank <= 12));
    if (!feedsOpp) {
      adj += partnerAlreadyFirst ? 1.05 : 0.7;
      if (!canOppBeatOrdinary(action, eg)) adj += 0.45;
      extraTags.push(partnerAlreadyFirst ? '1-2 Lock' : 'Endgame Race');
    }
  }

  // 5. Exact 1-Ply Seat-Order Lead & Follow Blocking (amplified by unseen deck & Bayesian beliefs)
  if (isLeading && action.bombTier === 0) {
    if (rightOppCnt === 1 && action.type === 'SINGLE') {
      const oppCanBeat = canOppBeatOrdinary(action, eg);
      if (!oppCanBeat) {
        adj += 0.7;
        extraTags.push('Top Block');
      } else if (eg.hasMultiCardNonBombLead && action.primaryRank <= 13) {
        adj -= 1.8;
      } else if (!eg.hasMultiCardNonBombLead && action.primaryRank < eg.highestLegalSingleRank) {
        exactMateAdj -= 2.8; // Hard guard: play highest single blocker when only singles exist vs 1-card rightOpp!
      }
    } else if (rightOppCnt === 2) {
      const pairBelief = beliefs[rightOpp].likelyPairProb;
      if (action.type === 'PAIR' && eg.hasNonPairNonBombLead && canOppBeatOrdinary(action, eg)) {
        if (action.primaryRank <= 11) {
          adj -= 1.2 + 1.3 * pairBelief;
        } else if (action.primaryRank <= 13 && pairBelief >= 0.5) {
          adj -= 1.15;
        }
      } else if (action.type === 'SINGLE' && pairBelief >= 0.5) {
        adj += 0.55;
        extraTags.push('Belief Block');
        extraReason =
          extraReason ??
          `Exploits pass history: 2-card next opponent likely holds a Pair — forcing a Single blocks them.`;
      }
    } else if (rightOppCnt === 3 && action.type === 'TRIPLE') {
      const tripleBelief = beliefs[rightOpp].likelyTripleProb;
      if (eg.hasNonTripleNonBombLead && action.primaryRank <= 11 && canOppBeatOrdinary(action, eg)) {
        adj -= 0.9 + 1.0 * tripleBelief;
      }
    } else if (rightOppCnt === 5 && action.cards.length === 5) {
      const fiveBelief = beliefs[rightOpp].likelyFiveCardProb;
      if (action.primaryRank <= 10 && fiveBelief >= 0.5) {
        adj -= 1.05;
      }
    }
  } else if (!isLeading && input.lastComboSeat === leftOpp && action.bombTier === 0) {
    // Follow-blocking rightOpp when leftOpp tries to feed rightOpp!
    if (rightOppCnt === 1 && action.type === 'SINGLE') {
      if (action.primaryRank < eg.highestLegalSingleRank && action.primaryRank <= 12) {
        adj -= 1.8;
      } else if (action.primaryRank === eg.highestLegalSingleRank || action.primaryRank >= 14) {
        adj += 0.95;
        extraTags.push('Block Next Opp');
      }
    } else if (rightOppCnt === 2 && action.type === 'PAIR') {
      if (action.primaryRank < eg.highestLegalPairRank && action.primaryRank <= 11) {
        adj -= 1.4;
      } else if (action.primaryRank === eg.highestLegalPairRank || action.primaryRank >= 14) {
        adj += 0.8;
        extraTags.push('Block Next Opp');
      }
    }
  }

  return { adj: exactMateAdj + endgameSoftScale * adj, extraTags, extraReason };
}

/**
 * Ultra-fast cached-partition Grandmaster rollout policy for determinized IS-MCTS playouts.
 * Uses precomputed hand partitions per seat (zero redundant neural calls per rollout ply)
 * while enforcing 1-turn wins, 2-turn bomb checkmates, seat-order blocking (顶下家),
 * safe partner feeding, Trick-1 Joker restraint, and critical endgame bomb defense.
 */
function chooseFastRolloutMove(
  seat: Seat,
  hand: Card[],
  part: HandPartition,
  level: LevelRank,
  handCounts: [number, number, number, number],
  lastCombo: Combo | null,
  lastComboSeat: Seat | null,
  rules: RulesConfig
): Combo | null {
  const pSeat = partnerSeat(seat);
  const rightOpp = nextSeatCCW(seat);
  const leftOpp = prevSeatCCW(seat);
  const partnerCnt = handCounts[pSeat];
  const rightOppCnt = handCounts[rightOpp];
  const leftOppCnt = handCounts[leftOpp];
  const minOpp = Math.min(
    rightOppCnt > 0 ? rightOppCnt : 27,
    leftOppCnt > 0 ? leftOppCnt : 27
  );

  // 1. Immediate 1-turn finish check (exact!)
  if (part.turns === 1 && part.groups.length === 1) {
    const only = part.groups[0];
    if (canBeatCombo(only, lastCombo)) return only;
  } else if (hand.length <= 6) {
    const allOne = classifyCards(hand, level, rules);
    for (let i = 0; i < allOne.length; i++) {
      if (canBeatCombo(allOne[i], lastCombo)) return allOne[i];
    }
  }

  // 2. FOLLOWING an active trick
  if (lastCombo !== null) {
    const lastByPartner = lastComboSeat === pSeat;
    if (lastByPartner) {
      // Yield to partner unless we can take over with a clean 2-turn finish on a low partner lead
      if (lastCombo.primaryRank >= 11 || part.turns > 2) return null;
      let bestTakeover: Combo | null = null;
      for (let i = 0; i < part.groups.length; i++) {
        const g = part.groups[i];
        if (g.bombTier === 0 && canBeatCombo(g, lastCombo)) {
          if (!bestTakeover || g.primaryRank < bestTakeover.primaryRank) bestTakeover = g;
        }
      }
      return bestTakeover;
    }

    const actorCnt = lastComboSeat !== null ? handCounts[lastComboSeat] : 27;

    // 2a. Check planned non-bomb groups that cleanly beat lastCombo without breaking hand structure
    let bestPlanned: Combo | null = null;
    const blockRightOnFollow =
      lastComboSeat === leftOpp &&
      ((rightOppCnt === 1 && lastCombo.type === 'SINGLE') ||
        (rightOppCnt === 2 && lastCombo.type === 'PAIR'));

    for (let i = 0; i < part.groups.length; i++) {
      const g = part.groups[i];
      if (g.bombTier === 0 && canBeatCombo(g, lastCombo)) {
        if (!bestPlanned) {
          bestPlanned = g;
        } else if (blockRightOnFollow) {
          if (g.primaryRank > bestPlanned.primaryRank) bestPlanned = g;
        } else if (g.primaryRank < bestPlanned.primaryRank) {
          bestPlanned = g;
        }
      }
    }

    if (bestPlanned) {
      // Guard early Trick-1 Joker overkill over low singles
      if (
        hand.length >= 18 &&
        part.turns >= 7 &&
        minOpp >= 16 &&
        bestPlanned.type === 'SINGLE' &&
        bestPlanned.primaryRank >= 15 &&
        lastCombo.primaryRank <= 10
      ) {
        return null;
      }
      return bestPlanned;
    }

    // 2b. No planned ordinary beat: check urgent defense (actor/rightOpp low cards) or cheap non-bomb break
    const urgentDefense =
      actorCnt <= 3 ||
      (rightOppCnt <= 2 && lastCombo.cards.length === rightOppCnt) ||
      minOpp <= 5;

    if (urgentDefense || (lastCombo.bombTier === 0 && lastCombo.type === 'SINGLE' && lastCombo.primaryRank <= 11 && part.turns <= 4)) {
      const legal = generateLegalMoves(hand, lastCombo, level, rules);
      if (legal.length === 0) return null;

      // Track bomb card IDs so non-critical breaks never destroy our bombs
      let bombCardIds: Set<number> | null = null;
      if (part.bombs > 0) {
        bombCardIds = new Set<number>();
        for (const g of part.groups) {
          if (g.bombTier > 0) {
            for (const c of g.cards) bombCardIds.add(c.id);
          }
        }
      }

      let bestSafeNonBomb: Combo | null = null;
      let bestAnyNonBomb: Combo | null = null;
      for (let i = 0; i < legal.length; i++) {
        const m = legal[i];
        if (m.bombTier > 0) continue;
        const breaksBomb = bombCardIds !== null && m.cards.some((c) => bombCardIds!.has(c.id));
        if (!bestAnyNonBomb) {
          bestAnyNonBomb = m;
        } else if (blockRightOnFollow) {
          if (m.primaryRank > bestAnyNonBomb.primaryRank) bestAnyNonBomb = m;
        } else if (m.primaryRank < bestAnyNonBomb.primaryRank) {
          bestAnyNonBomb = m;
        }
        if (!breaksBomb) {
          if (!bestSafeNonBomb) {
            bestSafeNonBomb = m;
          } else if (blockRightOnFollow) {
            if (m.primaryRank > bestSafeNonBomb.primaryRank) bestSafeNonBomb = m;
          } else if (m.primaryRank < bestSafeNonBomb.primaryRank) {
            bestSafeNonBomb = m;
          }
        }
      }

      if (bestSafeNonBomb) {
        if (
          !(
            !urgentDefense &&
            hand.length >= 18 &&
            bestSafeNonBomb.type === 'SINGLE' &&
            bestSafeNonBomb.primaryRank >= 15 &&
            lastCombo.primaryRank <= 10
          )
        ) {
          return bestSafeNonBomb;
        }
      }
      if ((actorCnt <= 2 || (rightOppCnt <= 2 && lastCombo.cards.length === rightOppCnt)) && bestAnyNonBomb) {
        return bestAnyNonBomb;
      }
    }

    // 2c. Check defensive / checkmate bomb from planned bombs (cheapest beating bomb first)
    let bestBomb: Combo | null = null;
    for (let i = 0; i < part.groups.length; i++) {
      const g = part.groups[i];
      if (g.bombTier > 0 && canBeatCombo(g, lastCombo)) {
        if (
          !bestBomb ||
          g.bombTier < bestBomb.bombTier ||
          (g.bombTier === bestBomb.bombTier && g.primaryRank < bestBomb.primaryRank)
        ) {
          bestBomb = g;
        }
      }
    }
    if (bestBomb) {
      if (
        part.turns === 2 ||
        actorCnt <= 3 ||
        (rightOppCnt <= 2 && lastCombo.cards.length === rightOppCnt) ||
        (minOpp <= 5 && bestBomb.bombTier <= 2)
      ) {
        return bestBomb;
      }
    }

    return null;
  }

  // 3. FRESH LEAD (`lastCombo === null`)
  const nonBombs: Combo[] = [];
  const bombs: Combo[] = [];
  for (let i = 0; i < part.groups.length; i++) {
    const g = part.groups[i];
    if (g.bombTier > 0) bombs.push(g);
    else nonBombs.push(g);
  }
  bombs.sort((a, b) => a.bombTier - b.bombTier || a.primaryRank - b.primaryRank);

  // 3a. 2-turn Bomb + 1-Ordinary checkmate decision
  if (part.turns === 2 && bombs.length === 1 && nonBombs.length === 1) {
    const ord = nonBombs[0];
    const oppCanWinOnOrd =
      rightOppCnt === ord.cards.length || leftOppCnt === ord.cards.length;
    if (oppCanWinOnOrd || minOpp <= 3 || bombs[0].bombTier >= 3) {
      return bombs[0];
    }
    return ord;
  }

  if (nonBombs.length === 0) {
    return bombs[0] ?? generateLegalMoves(hand, null, level, rules)[0] ?? null;
  }

  // 3b. Safe Partner Feeding (when rightOpp does not threaten!)
  if (partnerCnt > 0 && partnerCnt <= 3 && (rightOppCnt === 0 || rightOppCnt >= 5)) {
    let bestFeed: Combo | null = null;
    for (let i = 0; i < nonBombs.length; i++) {
      const g = nonBombs[i];
      if (g.cards.length === partnerCnt && g.primaryRank <= 10) {
        if (!bestFeed || g.primaryRank < bestFeed.primaryRank) bestFeed = g;
      }
    }
    if (bestFeed) return bestFeed;
  }

  // 3c. Score planned non-bomb leads with seat-order blocking (顶下家) & clean shedding
  let bestLead = nonBombs[0];
  let bestScore = -Infinity;
  for (let i = 0; i < nonBombs.length; i++) {
    const g = nonBombs[i];
    let s = 0;
    if (g.cards.length >= 5) s += 1.05;
    else if (g.cards.length === 3) s += 0.55;
    else if (g.cards.length === 2) s += 0.35;
    s -= g.primaryRank * 0.13;
    if (hand.length >= 12 && g.primaryRank >= 14 && g.cards.length <= 2) {
      s -= g.primaryRank >= 15 ? 1.5 : 0.7;
    }

    if (rightOppCnt === 1) {
      if (g.cards.length >= 2) s += 4.2;
      else if (g.primaryRank >= 14) s += 1.6;
      else s -= 5.2 - g.primaryRank * 0.25; // If only singles exist, picks highest single!
    } else if (rightOppCnt === 2) {
      if (g.cards.length >= 3) s += 3.6;
      else if (g.type === 'SINGLE') s += 2.4;
      else if (g.type === 'PAIR') {
        s -= g.primaryRank <= 11 ? 5.2 : g.primaryRank <= 13 ? 2.1 : 0.3;
      }
    } else if (rightOppCnt === 3) {
      if (g.cards.length >= 4) s += 3.0;
      else if (g.type === 'TRIPLE' && g.primaryRank <= 11) s -= 4.2;
    } else if (rightOppCnt === 5) {
      if (g.cards.length >= 6) s += 2.6;
      else if (g.cards.length === 5 && g.primaryRank <= 10) s -= 2.8;
    }

    if (s > bestScore) {
      bestScore = s;
      bestLead = g;
    }
  }

  // If every planned group feeds a 1- or 2-card rightOpp (e.g. only low pairs vs 2-card rightOpp),
  // break a low pair into a blocking single instead of handing rightOpp an instant win!
  if (bestScore < -2.2 && rightOppCnt === 2 && bestLead.type === 'PAIR' && bestLead.cards.length >= 2) {
    const singleOpts = classifyCards([bestLead.cards[0]], level, rules);
    if (singleOpts.length > 0) return singleOpts[0];
  }

  return bestLead;
}

/** Fast inline combo comparison helper avoiding extra imports in the hot rollout loop */
function canBeatCombo(candidate: Combo, target: Combo | null): boolean {
  if (!target) return true;
  if (candidate.bombTier > 0) {
    if (target.bombTier === 0) return true;
    if (candidate.bombTier !== target.bombTier) return candidate.bombTier > target.bombTier;
    return candidate.primaryRank > target.primaryRank;
  }
  if (target.bombTier > 0) return false;
  if (candidate.type !== target.type) return false;
  return candidate.primaryRank > target.primaryRank;
}

/**
 * Run `crnDeals.length` determinized Information-Set Monte Carlo simulations on IDENTICAL CRN deals
 * from the state immediately after `seat` executes `candidateAction`.
 * Caches each seat's `HandPartition` and only recomputes when that seat actually plays cards.
 */
function runDeterminizedRollouts(
  input: SolvePositionInput,
  candidateAction: Combo | null,
  crnDeals: [Card[], Card[], Card[], Card[]][]
): RolloutStats {
  const rules = input.rules ?? PAGAT_MAIN_RULES;
  const myTeam = seatTeam(input.seat);
  const mySeat = input.seat;

  let wins = 0;
  let gainSum = 0;
  let c12 = 0;
  let c13 = 0;
  let c14 = 0;
  let completed = 0;

  for (let r = 0; r < crnDeals.length; r++) {
    const simHands: [Card[], Card[], Card[], Card[]] = [
      crnDeals[r][0].slice(),
      crnDeals[r][1].slice(),
      crnDeals[r][2].slice(),
      crnDeals[r][3].slice(),
    ];
    const simParts: [HandPartition | null, HandPartition | null, HandPartition | null, HandPartition | null] = [
      null,
      null,
      null,
      null,
    ];

    let lastCombo = input.lastCombo;
    let lastComboSeat = input.lastComboSeat;
    let consecutivePasses =
      lastCombo !== null && lastComboSeat !== null
        ? Math.max(0, ((mySeat - lastComboSeat + 4) % 4) - 1)
        : 0;
    const finishOrder = input.finishOrder.slice();
    let currentTurn: Seat = mySeat;
    let done = false;
    const outcome: { winnerTeam: number; winType: '1-2' | '1-3' | '1-4' } = {
      winnerTeam: 0,
      winType: '1-4',
    };

    const applySimStep = (act: Combo | null) => {
      const s = currentTurn;
      if (act === null) {
        consecutivePasses++;
      } else {
        const ac = act.cards;
        const aLen = ac.length;
        const h = simHands[s];
        const nextH: Card[] = [];
        if (aLen === 1) {
          const id0 = ac[0].id;
          for (let i = 0; i < h.length; i++) if (h[i].id !== id0) nextH.push(h[i]);
        } else if (aLen === 2) {
          const id0 = ac[0].id;
          const id1 = ac[1].id;
          for (let i = 0; i < h.length; i++) {
            const id = h[i].id;
            if (id !== id0 && id !== id1) nextH.push(h[i]);
          }
        } else {
          for (let i = 0; i < h.length; i++) {
            const id = h[i].id;
            let hit = false;
            for (let j = 0; j < aLen; j++) {
              if (ac[j].id === id) { hit = true; break; }
            }
            if (!hit) nextH.push(h[i]);
          }
        }
        simHands[s] = nextH;
        simParts[s] = null; // Invalidate only the acting seat's cached partition
        lastCombo = act;
        lastComboSeat = s;
        consecutivePasses = 0;
        if (simHands[s].length === 0 && !finishOrder.includes(s)) {
          finishOrder.push(s);
        }
        const t0Out = simHands[0].length === 0 && simHands[2].length === 0;
        const t1Out = simHands[1].length === 0 && simHands[3].length === 0;
        if (t0Out || t1Out) {
          const rem = ([0, 1, 2, 3] as Seat[])
            .filter((x) => !finishOrder.includes(x))
            .sort((a, b) => simHands[a].length - simHands[b].length || a - b);
          finishOrder.push(...rem);
          const first = finishOrder[0];
          outcome.winnerTeam = seatTeam(first);
          const pPos = finishOrder.indexOf(partnerSeat(first));
          outcome.winType = pPos === 1 ? '1-2' : pPos === 2 ? '1-3' : '1-4';
          done = true;
          return;
        }
      }

      // Advance CCW
      let passes = consecutivePasses;
      let cand = nextSeatCCW(s);
      for (let k = 0; k < 4; k++) {
        if (passes >= 3) {
          const w = lastComboSeat!;
          currentTurn = simHands[w].length > 0 ? w : partnerSeat(w);
          lastCombo = null;
          lastComboSeat = null;
          consecutivePasses = 0;
          return;
        }
        if (simHands[cand].length > 0) {
          if (cand === lastComboSeat) {
            currentTurn = cand;
            lastCombo = null;
            lastComboSeat = null;
            consecutivePasses = 0;
            return;
          }
          currentTurn = cand;
          consecutivePasses = passes;
          return;
        }
        passes++;
        cand = nextSeatCCW(cand);
      }
      const w = lastComboSeat!;
      currentTurn = simHands[w].length > 0 ? w : partnerSeat(w);
      lastCombo = null;
      lastComboSeat = null;
      consecutivePasses = 0;
    };

    // Execute the candidate action first
    applySimStep(candidateAction);

    // Roll out to hand completion using the cached-partition grandmaster rollout policy
    let steps = 0;
    while (!done && steps < 180) {
      const hc: [number, number, number, number] = [
        simHands[0].length,
        simHands[1].length,
        simHands[2].length,
        simHands[3].length,
      ];
      let part = simParts[currentTurn];
      if (!part) {
        part = partitionHand(simHands[currentTurn], input.level, rules, true);
        simParts[currentTurn] = part;
      }
      const act = chooseFastRolloutMove(
        currentTurn,
        simHands[currentTurn],
        part,
        input.level,
        hc,
        lastCombo,
        lastComboSeat,
        rules
      );
      applySimStep(act);
      steps++;
    }

    if (done) {
      completed++;
      const won = outcome.winnerTeam === myTeam;
      const p12 = rules.promotion12;
      if (won) {
        wins++;
        if (outcome.winType === '1-2') {
          c12++;
          gainSum += p12;
        } else if (outcome.winType === '1-3') {
          c13++;
          gainSum += 2;
        } else {
          c14++;
          gainSum += 1;
        }
      } else {
        gainSum -= outcome.winType === '1-2' ? p12 : outcome.winType === '1-3' ? 2 : 1;
      }
    }
  }

  const denom = Math.max(1, completed);
  return {
    winProb: wins / denom,
    expectedLevelGain: gainSum / denom,
    prob12: c12 / denom,
    prob13: c13 / denom,
    prob14: c14 / denom,
  };
}

// ============================================================================
// TRUE PIMC ALPHA-BETA / MINIMAX EXACT ENDGAME TREE SOLVER (DanZero-v6)
// ============================================================================

const COMBO_TYPE_CODE: Record<ComboType, number> = {
  SINGLE: 1,
  PAIR: 2,
  TRIPLE: 3,
  FULL_HOUSE: 4,
  STRAIGHT: 5,
  TUBE: 6,
  PLATE: 7,
  BOMB_4: 8,
  BOMB_5: 9,
  STRAIGHT_FLUSH: 10,
  BOMB_6: 11,
  BOMB_7: 12,
  BOMB_8: 13,
  BOMB_9: 14,
  BOMB_10: 15,
  FOUR_JOKERS: 16,
};

interface EndgameCachedMove {
  combo: Combo;
  moveMask: number;
  empties: boolean;
}

interface EndgamePartCacheEntry {
  part: HandPartition;
  bombPower: number;
}

interface EndgameTTEntry {
  depth: number;
  value: number;
  /** 0 = EXACT, 1 = LOWERBOUND (fail-high), 2 = UPPERBOUND (fail-low) */
  flag: 0 | 1 | 2;
  /** PV / cutoff move hint: -1 = PASS, 0 = none, >0 = moveMask */
  bestMoveMask: number;
}

interface EndgameABResult {
  avgPayoff: number;
  winProb: number;
  prob12: number;
  prob13: number;
  prob14: number;
  exactWorlds: number;
  worldsSearched: number;
  avgDepth: number;
  nodesSearched: number;
}

/** Fast 32-bit population count (number of remaining cards in a seat's bitmask) */
function popcount32(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Reconstruct cards from a seat's initial hand and 32-bit mask using clz32 */
function cardsFromMask(baseHand: Card[], mask: number): Card[] {
  const out: Card[] = [];
  let m = mask;
  while (m !== 0) {
    const lsb = m & -m;
    const idx = 31 - Math.clz32(lsb);
    out.push(baseHand[idx]);
    m ^= lsb;
  }
  return out;
}

/** Zero-allocation mask-to-hand reconstruction into a reusable destination array */
function cardsFromMaskInto(baseHand: Card[], mask: number, dst: Card[]): void {
  dst.length = 0;
  let m = mask;
  while (m !== 0) {
    const lsb = m & -m;
    const idx = 31 - Math.clz32(lsb);
    dst.push(baseHand[idx]);
    m ^= lsb;
  }
}

/** Exact Win-First Pagat 2v2 team payoff in {-3.6, -2.8, -2.2, +2.2, +2.8, +3.6} from `myTeam`'s perspective */
function exactTerminalPayoff(finishOrder: Seat[], myTeam: number): number {
  const first = finishOrder[0];
  const winnerTeam = seatTeam(first);
  const pSeat = partnerSeat(first);
  const pIdx = finishOrder.indexOf(pSeat);
  const mag = pIdx === 1 ? 3.6 : pIdx === 2 ? 2.8 : 2.2; // 1-2 > 1-3 > 1-4 while prioritizing winning the hand first!
  return winnerTeam === myTeam ? mag : -mag;
}

/**
 * Bounded Exact 2v2 PIMC Alpha-Beta Tree Search over belief-sampled CRN worlds (DanZero-v6).
 *
 * Solves sharp multi-turn endgames provably with 2v2 team minimax, bitmask move caching,
 * TT PV-move ordering, forced-pass depth extension, memoized leaf evaluation blending
 * DanZero-v6's distilled 4-hand CTDE neural world critic (`predictWorldValue`) with
 * cached full-world partition evaluation, and fair rollover node budgeting.
 */
function solveEndgameAlphaBetaPIMC(
  input: SolvePositionInput,
  candidateCombos: (Combo | null)[],
  crnDeals: [Card[], Card[], Card[], Card[]][],
  maxDepth: number,
  worldNodeBudget: number,
  net: GuanDanNeuralNet,
  leafNeuralWeight: number,
  maxNeuralLeavesPerWorld: number
): { results: EndgameABResult[]; totalNodes: number } {
  const rules = input.rules ?? PAGAT_MAIN_RULES;
  const level = input.level;
  const mySeat = input.seat;
  const myTeam = seatTeam(mySeat);
  const numWorlds = crnDeals.length;
  const numCands = candidateCombos.length;
  const useNeuralWorldLeaf =
    leafNeuralWeight > 0 && maxNeuralLeavesPerWorld > 0 && net.hasWorldValueHead;

  const payoffSum = new Float64Array(numCands);
  const winCnt = new Int32Array(numCands);
  const cnt12 = new Int32Array(numCands);
  const cnt13 = new Int32Array(numCands);
  const cnt14 = new Int32Array(numCands);
  const exactCnt = new Int32Array(numCands);
  const depthSum = new Float64Array(numCands);
  let grandTotalNodes = 0;

  // Reusable zero-allocation scratch buffers across all leaf evaluations
  const leafEffBuf = new Float64Array(4);
  const worldFeatBuf = useNeuralWorldLeaf ? new Float32Array(ORACLE_DIM) : null;
  const leafHandsBuf: [Card[], Card[], Card[], Card[]] = [[], [], [], []];
  const leafPartsBuf: [HandPartition | null, HandPartition | null, HandPartition | null, HandPartition | null] = [
    null,
    null,
    null,
    null,
  ];
  const leafFoBuf: Seat[] = [];

  // Tight root alpha-beta bounds when 1st finisher is already locked in
  const rootInitAlpha =
    input.finishOrder.length >= 1
      ? seatTeam(input.finishOrder[0]) === myTeam
        ? 2.0
        : -3.85
      : -3.85;
  const rootInitBeta =
    input.finishOrder.length >= 1
      ? seatTeam(input.finishOrder[0]) === myTeam
        ? 3.85
        : -2.0
      : 3.85;

  const initConsecutivePasses =
    input.lastCombo !== null && input.lastComboSeat !== null
      ? Math.max(0, ((mySeat - input.lastComboSeat + 4) % 4) - 1)
      : 0;

  const MAX_TOTAL_PLIES = 28;

  for (let w = 0; w < numWorlds; w++) {
    const baseHands = crnDeals[w];
    const cardBit: [Map<number, number>, Map<number, number>, Map<number, number>, Map<number, number>] = [
      new Map(),
      new Map(),
      new Map(),
      new Map(),
    ];
    const initMasks: [number, number, number, number] = [0, 0, 0, 0];
    for (let s = 0; s < 4; s++) {
      const h = baseHands[s];
      for (let i = 0; i < h.length; i++) {
        cardBit[s].set(h[i].id, 1 << i);
      }
      initMasks[s] = h.length > 0 ? (1 << h.length) - 1 : 0;
    }

    // Per-world caches: (seat, mask) -> legal lead combos, (seat, mask) -> partition+bombPower, leafKey -> leafVal
    const moveCache: [
      Map<number, EndgameCachedMove[]>,
      Map<number, EndgameCachedMove[]>,
      Map<number, EndgameCachedMove[]>,
      Map<number, EndgameCachedMove[]>
    ] = [new Map(), new Map(), new Map(), new Map()];
    const partCache: [
      Map<number, EndgamePartCacheEntry>,
      Map<number, EndgamePartCacheEntry>,
      Map<number, EndgamePartCacheEntry>,
      Map<number, EndgamePartCacheEntry>
    ] = [new Map(), new Map(), new Map(), new Map()];

    const tt = new Map<string, EndgameTTEntry>();
    const leafCache = new Map<string, number>();
    let neuralLeavesUsed = 0;
    let allowNeuralLeaf = false;

    const getPartEntry = (seat: Seat, mask: number): EndgamePartCacheEntry => {
      let entry = partCache[seat].get(mask);
      if (entry) return entry;
      const part = partitionHand(cardsFromMask(baseHands[seat], mask), level, rules, true);
      entry = { part, bombPower: computePartitionBombStats(part).bombPower };
      partCache[seat].set(mask, entry);
      return entry;
    };

    const getAllSeatMoves = (seat: Seat, mask: number): EndgameCachedMove[] => {
      const cached = moveCache[seat].get(mask);
      if (cached) return cached;

      const cnt = popcount32(mask);
      if (cnt === 0) {
        const emptyArr: EndgameCachedMove[] = [];
        moveCache[seat].set(mask, emptyArr);
        return emptyArr;
      }

      // Ultra-fast O(1) path for 1-card hands (avoids calling generateLegalMoves!)
      if (cnt === 1) {
        const idx = 31 - Math.clz32(mask);
        const c = baseHands[seat][idx];
        const r = isWildCard(c, level) ? level : c.rank;
        const singleCombo: Combo = {
          type: 'SINGLE',
          cards: [c],
          primaryRank: levelOrderValue(r, level),
          declaredRank: r,
          bombTier: 0,
          wildAssignments: [],
          label: `Single ${formatRank(r)}`,
        };
        const arr: EndgameCachedMove[] = [{ combo: singleCombo, moveMask: mask, empties: true }];
        moveCache[seat].set(mask, arr);
        return arr;
      }

      const hand = cardsFromMask(baseHands[seat], mask);
      const rawMoves = generateLegalMoves(hand, null, level, rules);
      const map = cardBit[seat];
      const out = new Array<EndgameCachedMove>(rawMoves.length);
      for (let i = 0; i < rawMoves.length; i++) {
        const combo = rawMoves[i];
        let mm = 0;
        for (let j = 0; j < combo.cards.length; j++) {
          mm |= map.get(combo.cards[j].id) ?? 0;
        }
        out[i] = { combo, moveMask: mm, empties: mm === mask };
      }
      moveCache[seat].set(mask, out);
      return out;
    };

    const buildStateKey = (
      m0: number,
      m1: number,
      m2: number,
      m3: number,
      turn: Seat,
      lastCombo: Combo | null,
      lastComboSeat: Seat | null,
      fo0: number,
      fo1: number
    ): string => {
      const fCode = fo0 + fo1 * 5;
      const meta = (turn << 8) | ((lastComboSeat ?? 4) << 5) | fCode;
      const comboCode =
        lastCombo === null
          ? 0
          : (COMBO_TYPE_CODE[lastCombo.type] << 9) |
            (lastCombo.primaryRank << 4) |
            lastCombo.bombTier;
      return `${m0},${m1},${m2},${m3}|${meta}|${comboCode}`;
    };

    /**
     * Memoized hybrid endgame leaf evaluator combining DanZero-v6's fast 4-hand distilled CTDE
     * world critic (`predictWorldValue`, ~46 us/call) with full-world cached partition evaluation,
     * strictly respecting locked 1st-finisher bounds and Win-First terminal margins.
     */
    const evaluateLeaf = (
      m0: number,
      m1: number,
      m2: number,
      m3: number,
      turn: Seat,
      lastCombo: Combo | null,
      lastComboSeat: Seat | null,
      fo0: number,
      fo1: number,
      stateKey?: string
    ): number => {
      const lKey =
        stateKey ??
        buildStateKey(m0, m1, m2, m3, turn, lastCombo, lastComboSeat, fo0, fo1);
      if (allowNeuralLeaf) {
        const cachedLeaf = leafCache.get(lKey);
        if (cachedLeaf !== undefined) return cachedLeaf;
      }

      const ms0 = m0;
      const ms1 = m1;
      const ms2 = m2;
      const ms3 = m3;
      const msArr = [ms0, ms1, ms2, ms3];
      const trickBonus = lastCombo !== null && lastCombo.bombTier > 0 ? 0.38 : 0.25;

      for (let s = 0 as Seat; s < 4; s = (s + 1) as Seat) {
        const mask = msArr[s];
        if (mask === 0) {
          leafEffBuf[s] = -10;
          leafPartsBuf[s] = null;
          continue;
        }
        const pe = getPartEntry(s, mask);
        const p = pe.part;
        leafPartsBuf[s] = p;
        const hasLead = lastCombo === null && turn === s ? 0.65 : 0;
        const holdsTrick = lastCombo !== null && lastComboSeat === s ? trickBonus : 0;
        leafEffBuf[s] = p.turns - hasLead - holdsTrick - pe.bombPower * 0.38 - p.controlCount * 0.14;
      }

      let partVal: number;
      if (fo0 < 4) {
        const firstSeat = fo0 as Seat;
        const firstTeam = seatTeam(firstSeat);
        const firstPartner = partnerSeat(firstSeat);
        if (fo1 < 4) {
          const otherRem = (msArr[nextSeatCCW(firstSeat)] > 0
            ? nextSeatCCW(firstSeat)
            : prevSeatCCW(firstSeat)) as Seat;
          const pBeats = 1 / (1 + Math.exp(-(leafEffBuf[otherRem] - leafEffBuf[firstPartner]) * 1.35));
          const mag = clamp(2.22 + 0.56 * pBeats, 2.22, 2.78);
          partVal = firstTeam === myTeam ? mag : -mag;
        } else {
          const o1 = nextSeatCCW(firstSeat);
          const o2 = prevSeatCCW(firstSeat);
          const beats1 = 1 / (1 + Math.exp(-(leafEffBuf[o1] - leafEffBuf[firstPartner]) * 1.35));
          const beats2 = 1 / (1 + Math.exp(-(leafEffBuf[o2] - leafEffBuf[firstPartner]) * 1.35));
          const mag = clamp(2.22 + 0.68 * (beats1 + beats2), 2.22, 3.56);
          partVal = firstTeam === myTeam ? mag : -mag;
        }
      } else {
        const my0 = myTeam === 0 ? 0 : 1;
        const my1 = myTeam === 0 ? 2 : 3;
        const op0 = myTeam === 0 ? 1 : 0;
        const op1 = myTeam === 0 ? 3 : 2;
        const myFast = Math.min(leafEffBuf[my0], leafEffBuf[my1]);
        const mySlow = Math.max(leafEffBuf[my0], leafEffBuf[my1]);
        const opFast = Math.min(leafEffBuf[op0], leafEffBuf[op1]);
        const opSlow = Math.max(leafEffBuf[op0], leafEffBuf[op1]);
        const diff = (opFast - myFast) * 1.15 + (opSlow - mySlow) * 0.45;
        partVal = 3.35 * Math.tanh(diff * 0.52);
      }

      let finalVal = partVal;
      if (allowNeuralLeaf && useNeuralWorldLeaf && neuralLeavesUsed < maxNeuralLeavesPerWorld) {
        cardsFromMaskInto(baseHands[0], ms0, leafHandsBuf[0]);
        cardsFromMaskInto(baseHands[1], ms1, leafHandsBuf[1]);
        cardsFromMaskInto(baseHands[2], ms2, leafHandsBuf[2]);
        cardsFromMaskInto(baseHands[3], ms3, leafHandsBuf[3]);
        leafFoBuf.length = 0;
        if (fo0 < 4) {
          leafFoBuf.push(fo0 as Seat);
          if (fo1 < 4) leafFoBuf.push(fo1 as Seat);
        }
        const liveCards =
          leafHandsBuf[0].length +
          leafHandsBuf[1].length +
          leafHandsBuf[2].length +
          leafHandsBuf[3].length;
        extractWorldStateFeatures(
          {
            evalSeat: turn,
            hands: leafHandsBuf,
            level,
            currentTurn: turn,
            lastCombo,
            lastComboSeat,
            playedCardsCount: Math.max(0, 108 - liveCards),
            finishOrder: leafFoBuf,
            rules,
            partitions: leafPartsBuf,
          },
          worldFeatBuf!
        );
        const rawWorldV = net.predictWorldValue(worldFeatBuf!);
        if (rawWorldV !== null) {
          neuralLeavesUsed++;
          // Map Win-First [+4.0, +3.0, +2.5, -2.5, -3.0, -4.0] -> α–β [±3.6, ±2.8, ±2.2] via 0.9x
          const teamWorldV = (seatTeam(turn) === myTeam ? rawWorldV : -rawWorldV) * 0.9;
          let nnVal: number;
          if (fo0 < 4) {
            const firstTeam = seatTeam(fo0 as Seat);
            const lo = 2.22;
            const hi = fo1 < 4 ? 2.78 : 3.56;
            nnVal =
              firstTeam === myTeam
                ? clamp(teamWorldV, lo, hi)
                : clamp(teamWorldV, -hi, -lo);
          } else {
            nnVal = clamp(teamWorldV, -3.52, 3.52);
          }
          finalVal = leafNeuralWeight * nnVal + (1 - leafNeuralWeight) * partVal;
        }
      }

      if (allowNeuralLeaf) {
        leafCache.set(lKey, finalVal);
      }
      return finalVal;
    };

    /** Advance state after `turn` executes `move` (or PASS if `move === null`) */
    const stepState = (
      m0: number,
      m1: number,
      m2: number,
      m3: number,
      turn: Seat,
      lastCombo: Combo | null,
      lastComboSeat: Seat | null,
      consecutivePasses: number,
      fo0: number,
      fo1: number,
      move: EndgameCachedMove | null
    ): {
      terminal: boolean;
      payoff: number;
      m0: number;
      m1: number;
      m2: number;
      m3: number;
      turn: Seat;
      lastCombo: Combo | null;
      lastComboSeat: Seat | null;
      consecutivePasses: number;
      fo0: number;
      fo1: number;
    } => {
      let nm0 = m0;
      let nm1 = m1;
      let nm2 = m2;
      let nm3 = m3;
      let nLastCombo = lastCombo;
      let nLastSeat = lastComboSeat;
      let nPasses = consecutivePasses;
      let nFo0 = fo0;
      let nFo1 = fo1;

      if (move === null) {
        nPasses++;
      } else {
        if (turn === 0) nm0 &= ~move.moveMask;
        else if (turn === 1) nm1 &= ~move.moveMask;
        else if (turn === 2) nm2 &= ~move.moveMask;
        else nm3 &= ~move.moveMask;

        nLastCombo = move.combo;
        nLastSeat = turn;
        nPasses = 0;

        const nowEmpty =
          (turn === 0 ? nm0 : turn === 1 ? nm1 : turn === 2 ? nm2 : nm3) === 0;
        if (nowEmpty) {
          if (nFo0 === 4) nFo0 = turn;
          else if (nFo1 === 4 && nFo0 !== turn) nFo1 = turn;

          const t0Out = nm0 === 0 && nm2 === 0;
          const t1Out = nm1 === 0 && nm3 === 0;
          if (t0Out || t1Out) {
            const foArr: Seat[] = [];
            if (nFo0 < 4) foArr.push(nFo0 as Seat);
            if (nFo1 < 4) foArr.push(nFo1 as Seat);
            if (!foArr.includes(turn)) foArr.push(turn);
            return {
              terminal: true,
              payoff: exactTerminalPayoff(foArr, myTeam),
              m0: nm0,
              m1: nm1,
              m2: nm2,
              m3: nm3,
              turn,
              lastCombo: null,
              lastComboSeat: null,
              consecutivePasses: 0,
              fo0: nFo0,
              fo1: nFo1,
            };
          }
        }
      }

      // Advance CCW matching `advanceTurnAfterAction` in shared/gameEngine.ts exactly
      let passes = nPasses;
      let cand = nextSeatCCW(turn);
      for (let step = 0; step < 4; step++) {
        if (passes >= 3) {
          const winSeat = nLastSeat!;
          const winMask = winSeat === 0 ? nm0 : winSeat === 1 ? nm1 : winSeat === 2 ? nm2 : nm3;
          const leader = winMask !== 0 ? winSeat : partnerSeat(winSeat);
          return {
            terminal: false,
            payoff: 0,
            m0: nm0,
            m1: nm1,
            m2: nm2,
            m3: nm3,
            turn: leader,
            lastCombo: null,
            lastComboSeat: null,
            consecutivePasses: 0,
            fo0: nFo0,
            fo1: nFo1,
          };
        }
        const candMask = cand === 0 ? nm0 : cand === 1 ? nm1 : cand === 2 ? nm2 : nm3;
        if (candMask !== 0) {
          if (cand === nLastSeat) {
            return {
              terminal: false,
              payoff: 0,
              m0: nm0,
              m1: nm1,
              m2: nm2,
              m3: nm3,
              turn: cand,
              lastCombo: null,
              lastComboSeat: null,
              consecutivePasses: 0,
              fo0: nFo0,
              fo1: nFo1,
            };
          }
          return {
            terminal: false,
            payoff: 0,
            m0: nm0,
            m1: nm1,
            m2: nm2,
            m3: nm3,
            turn: cand,
            lastCombo: nLastCombo,
            lastComboSeat: nLastSeat,
            consecutivePasses: passes,
            fo0: nFo0,
            fo1: nFo1,
          };
        }
        passes++;
        cand = nextSeatCCW(cand);
      }

      const winSeat = nLastSeat!;
      const winMask = winSeat === 0 ? nm0 : winSeat === 1 ? nm1 : winSeat === 2 ? nm2 : nm3;
      const leader = winMask !== 0 ? winSeat : partnerSeat(winSeat);
      return {
        terminal: false,
        payoff: 0,
        m0: nm0,
        m1: nm1,
        m2: nm2,
        m3: nm3,
        turn: leader,
        lastCombo: null,
        lastComboSeat: null,
        consecutivePasses: 0,
        fo0: nFo0,
        fo1: nFo1,
      };
    };

    // Iterative-deepening alpha-beta with strict discard of budget-aborted passes
    // so mid-loop partial-MIN / partial-MAX values can NEVER corrupt move rankings!
    let worldNodesUsed = 0;
    let candNodeCap = 0;
    let budgetAborted = false;
    let hitDepthLimit = false;
    const EXACT_TT_DEPTH = 99;

    const alphaBeta = (
      m0: number,
      m1: number,
      m2: number,
      m3: number,
      turn: Seat,
      lastCombo: Combo | null,
      lastComboSeat: Seat | null,
      consecutivePasses: number,
      fo0: number,
      fo1: number,
      depth: number,
      ply: number,
      alpha: number,
      beta: number
    ): number => {
      if (worldNodesUsed >= candNodeCap) {
        budgetAborted = true;
        return 0;
      }
      const ttKey = buildStateKey(m0, m1, m2, m3, turn, lastCombo, lastComboSeat, fo0, fo1);
      if (depth <= 0 || ply >= MAX_TOTAL_PLIES) {
        hitDepthLimit = true;
        return evaluateLeaf(m0, m1, m2, m3, turn, lastCombo, lastComboSeat, fo0, fo1, ttKey);
      }

      worldNodesUsed++;

      const origAlpha = alpha;
      const origBeta = beta;

      const entry = tt.get(ttKey);
      const ttBestMask = entry ? entry.bestMoveMask : 0;
      if (entry && entry.depth >= depth) {
        if (entry.depth < EXACT_TT_DEPTH) {
          hitDepthLimit = true;
        }
        if (entry.flag === 0) return entry.value;
        if (entry.flag === 1) {
          if (entry.value >= beta) return entry.value;
          if (entry.value > alpha) alpha = entry.value;
        } else {
          if (entry.value <= alpha) return entry.value;
          if (entry.value < beta) beta = entry.value;
        }
        if (alpha >= beta) return entry.value;
      }

      const curMask = turn === 0 ? m0 : turn === 1 ? m1 : turn === 2 ? m2 : m3;
      const curCnt = popcount32(curMask);
      const pSeat = partnerSeat(turn);
      const rightOpp = nextSeatCCW(turn);
      const pMask = pSeat === 0 ? m0 : pSeat === 1 ? m1 : pSeat === 2 ? m2 : m3;
      const rMask = rightOpp === 0 ? m0 : rightOpp === 1 ? m1 : rightOpp === 2 ? m2 : m3;
      const partnerCnt = popcount32(pMask);
      const rightOppCnt = popcount32(rMask);
      const isMax = seatTeam(turn) === myTeam;

      // Fast forced-PASS shortcut when following an unbeatable combo
      if (
        lastCombo !== null &&
        (lastCombo.type === 'FOUR_JOKERS' ||
          (lastCombo.bombTier === 0 && curCnt < lastCombo.cards.length && curCnt < 4))
      ) {
        const ns = stepState(
          m0,
          m1,
          m2,
          m3,
          turn,
          lastCombo,
          lastComboSeat,
          consecutivePasses,
          fo0,
          fo1,
          null
        );
        // Forced single-choice pass does NOT consume decision depth
        return alphaBeta(
          ns.m0,
          ns.m1,
          ns.m2,
          ns.m3,
          ns.turn,
          ns.lastCombo,
          ns.lastComboSeat,
          ns.consecutivePasses,
          ns.fo0,
          ns.fo1,
          depth,
          ply + 1,
          alpha,
          beta
        );
      }

      let actionList: (EndgameCachedMove | null)[];

      if (lastCombo === null) {
        const allMoves = getAllSeatMoves(turn, curMask);
        // FRESH LEAD: order strategically for rapid alpha-beta cutoffs
        const scored: { mv: EndgameCachedMove; s: number }[] = new Array(allMoves.length);
        for (let i = 0; i < allMoves.length; i++) {
          const mv = allMoves[i];
          const c = mv.combo;
          let sc = 0;
          if (mv.empties) {
            sc = 1000 + c.bombTier * 20 + c.primaryRank;
          } else {
            sc = c.cards.length * 14 - c.primaryRank * 1.4;
            if (c.bombTier > 0) {
              // Leading a bomb when remaining <= 5 cards (potential 2-turn checkmate) ordered high
              const remCnt = curCnt - c.cards.length;
              sc += remCnt <= 5 ? 160 : -60;
            } else {
              if (rightOppCnt === 1) {
                if (c.type === 'SINGLE' && c.primaryRank <= 13) sc -= 95;
                else if (c.cards.length >= 2) sc += 55;
              } else if (rightOppCnt === 2) {
                if (c.type === 'PAIR' && c.primaryRank <= 12) sc -= 90;
                else if (c.cards.length >= 3 || c.type === 'SINGLE') sc += 45;
              }
              if (
                partnerCnt > 0 &&
                partnerCnt <= 3 &&
                (rightOppCnt === 0 || rightOppCnt >= 5) &&
                c.cards.length === partnerCnt &&
                c.primaryRank <= 10
              ) {
                sc += 75;
              }
            }
          }
          scored[i] = { mv, s: sc };
        }
        scored.sort((a, b) => b.s - a.s);
        // For hands <= 6 cards keep ALL moves (100% exact!); for larger hands cap internal branching cleanly
        const maxBranch = curCnt <= 6 ? scored.length : curCnt <= 8 ? 10 : curCnt <= 11 ? 8 : 6;
        actionList = new Array(Math.min(maxBranch, scored.length));
        for (let i = 0; i < actionList.length; i++) actionList[i] = scored[i].mv;
      } else {
        // FOLLOWING: for large hands (>= 10 cards), generate ONLY target-beating moves directly (10x faster!)
        let beating: EndgameCachedMove[];
        if (curCnt >= 10 && !moveCache[turn].has(curMask)) {
          const hand = cardsFromMask(baseHands[turn], curMask);
          const rawBeats = generateLegalMoves(hand, lastCombo, level, rules);
          const map = cardBit[turn];
          beating = new Array(rawBeats.length);
          for (let i = 0; i < rawBeats.length; i++) {
            const combo = rawBeats[i];
            let mm = 0;
            for (let j = 0; j < combo.cards.length; j++) {
              mm |= map.get(combo.cards[j].id) ?? 0;
            }
            beating[i] = { combo, moveMask: mm, empties: mm === curMask };
          }
        } else {
          const allMoves = getAllSeatMoves(turn, curMask);
          beating = [];
          for (let i = 0; i < allMoves.length; i++) {
            if (canBeatCombo(allMoves[i].combo, lastCombo)) {
              beating.push(allMoves[i]);
            }
          }
        }
        if (beating.length === 0) {
          // Forced PASS (single choice -> do not consume decision depth)
          const ns = stepState(
            m0,
            m1,
            m2,
            m3,
            turn,
            lastCombo,
            lastComboSeat,
            consecutivePasses,
            fo0,
            fo1,
            null
          );
          return alphaBeta(
            ns.m0,
            ns.m1,
            ns.m2,
            ns.m3,
            ns.turn,
            ns.lastCombo,
            ns.lastComboSeat,
            ns.consecutivePasses,
            ns.fo0,
            ns.fo1,
            depth,
            ply + 1,
            alpha,
            beta
          );
        }

        const lastByPartner = lastComboSeat === pSeat;
        const actorMask =
          lastComboSeat === 0 ? m0 : lastComboSeat === 1 ? m1 : lastComboSeat === 2 ? m2 : m3;
        const actorCnt = lastComboSeat !== null ? popcount32(actorMask) : 27;

        const scored: { mv: EndgameCachedMove | null; s: number }[] = [];
        // Include PASS (crucial for 2v2 yields & tempo traps!)
        const passOrder = lastByPartner ? 520 : actorCnt <= 2 ? 25 : 85;
        scored.push({ mv: null, s: passOrder });

        for (let i = 0; i < beating.length; i++) {
          const mv = beating[i];
          const c = mv.combo;
          let sc = 0;
          if (mv.empties) {
            sc = 1000 + c.bombTier * 20 + c.primaryRank;
          } else if (lastByPartner) {
            sc = c.bombTier > 0 ? -120 : 120 - c.primaryRank * 2;
          } else if (c.bombTier > 0) {
            sc = (actorCnt <= 3 || curCnt <= 6 ? 115 : 55) - c.bombTier * 8 - c.primaryRank * 0.5;
          } else {
            // Cheapest beat first, unless blocking 1-2 card rightOpp
            const blockRight =
              lastComboSeat === prevSeatCCW(turn) &&
              ((rightOppCnt === 1 && c.type === 'SINGLE') ||
                (rightOppCnt === 2 && c.type === 'PAIR'));
            sc = blockRight ? 160 + c.primaryRank * 2 : 190 - c.primaryRank * 2;
          }
          scored.push({ mv, s: sc });
        }
        scored.sort((a, b) => b.s - a.s);
        const maxBranch = curCnt <= 6 ? scored.length : curCnt <= 8 ? 10 : 8;
        actionList = new Array(Math.min(maxBranch, scored.length));
        for (let i = 0; i < actionList.length; i++) actionList[i] = scored[i].mv;
      }

      // Promote TT PV / cutoff move to index 0 for rapid iterative-deepening alpha-beta cutoffs
      if (ttBestMask !== 0 && actionList.length > 1) {
        for (let i = 1; i < actionList.length; i++) {
          const mv = actionList[i];
          const mvMask = mv === null ? -1 : mv.moveMask;
          if (mvMask === ttBestMask) {
            for (let j = i; j > 0; j--) actionList[j] = actionList[j - 1];
            actionList[0] = mv;
            break;
          }
        }
      }

      const nextDepth = actionList.length === 1 ? depth : depth - 1;
      const prevHitDepth = hitDepthLimit;
      hitDepthLimit = false;

      let bestVal = isMax ? -Infinity : Infinity;
      let bestMoveMask = 0;
      for (let i = 0; i < actionList.length; i++) {
        const curMove = actionList[i];
        const ns = stepState(
          m0,
          m1,
          m2,
          m3,
          turn,
          lastCombo,
          lastComboSeat,
          consecutivePasses,
          fo0,
          fo1,
          curMove
        );
        const val = ns.terminal
          ? ns.payoff + (ns.payoff >= 3.5 ? 0.003 * (MAX_TOTAL_PLIES - ply) : 0)
          : alphaBeta(
              ns.m0,
              ns.m1,
              ns.m2,
              ns.m3,
              ns.turn,
              ns.lastCombo,
              ns.lastComboSeat,
              ns.consecutivePasses,
              ns.fo0,
              ns.fo1,
              nextDepth,
              ply + 1,
              alpha,
              beta
            );

        if (budgetAborted) {
          hitDepthLimit = prevHitDepth || hitDepthLimit;
          return 0;
        }

        if (isMax) {
          if (val > bestVal) {
            bestVal = val;
            bestMoveMask = curMove === null ? -1 : curMove.moveMask;
          }
          if (bestVal > alpha) alpha = bestVal;
          if (alpha >= beta) break;
        } else {
          if (val < bestVal) {
            bestVal = val;
            bestMoveMask = curMove === null ? -1 : curMove.moveMask;
          }
          if (bestVal < beta) beta = bestVal;
          if (alpha >= beta) break;
        }
      }

      const subtreeExact = !hitDepthLimit;
      hitDepthLimit = prevHitDepth || hitDepthLimit;

      // Only store COMPLETE (non-aborted) evaluations in the TT!
      let flag: 0 | 1 | 2;
      if (bestVal <= origAlpha) flag = 2;
      else if (bestVal >= origBeta) flag = 1;
      else flag = 0;
      const storedDepth = subtreeExact ? EXACT_TT_DEPTH : depth;
      const prev = tt.get(ttKey);
      if (!prev || storedDepth >= prev.depth) {
        tt.set(ttKey, {
          depth: storedDepth,
          value: bestVal,
          flag,
          bestMoveMask: bestMoveMask !== 0 ? bestMoveMask : prev?.bestMoveMask ?? 0,
        });
      }

      return bestVal;
    };

    // Build iterative-deepening depth schedule ending at maxDepth - 1
    const targetDepth = Math.max(2, maxDepth - 1);
    const idDepths: number[] = [];
    for (let d = 2; d < targetDepth; d += 2) idDepths.push(d);
    idDepths.push(targetDepth);

    // Evaluate every root candidate in this determinized world with Iterative Deepening + fair rollover budgeting!
    const initFo0 = input.finishOrder.length > 0 ? input.finishOrder[0] : 4;
    const initFo1 = input.finishOrder.length > 1 ? input.finishOrder[1] : 4;
    const myBitMap = cardBit[mySeat];

    for (let ci = 0; ci < numCands; ci++) {
      const remCands = numCands - ci;
      const remBudget = Math.max(240, worldNodeBudget - worldNodesUsed);
      const fairShare = Math.max(240, Math.floor(remBudget / remCands));
      const baseCap = worldNodesUsed + fairShare;

      const candCombo = candidateCombos[ci];
      let rootMove: EndgameCachedMove | null = null;
      if (candCombo !== null) {
        let mm = 0;
        for (let j = 0; j < candCombo.cards.length; j++) {
          mm |= myBitMap.get(candCombo.cards[j].id) ?? 0;
        }
        rootMove = { combo: candCombo, moveMask: mm, empties: mm === initMasks[mySeat] };
      }

      const ns = stepState(
        initMasks[0],
        initMasks[1],
        initMasks[2],
        initMasks[3],
        mySeat,
        input.lastCombo,
        input.lastComboSeat,
        initConsecutivePasses,
        initFo0,
        initFo1,
        rootMove
      );

      let val: number;
      let isExact = false;
      let completedDepth = 0;

      if (ns.terminal) {
        val = ns.payoff + (ns.payoff > 0 ? 0.004 : -0.004) * MAX_TOTAL_PLIES;
        isExact = true;
        completedDepth = maxDepth;
      } else {
        // Fallback static eval in case even depth-2 somehow exceeds budget
        allowNeuralLeaf = false;
        val = evaluateLeaf(
          ns.m0,
          ns.m1,
          ns.m2,
          ns.m3,
          ns.turn,
          ns.lastCombo,
          ns.lastComboSeat,
          ns.fo0,
          ns.fo1
        );

        for (let di = 0; di < idDepths.length; di++) {
          const d = idDepths[di];
          if (di > 0 && worldNodesUsed >= baseCap) break;
          // Skip neural leaf evaluations during shallow d=2 warmup so deep passes (d>=4) get 100% of neural leaf budget
          allowNeuralLeaf = di > 0 || idDepths.length === 1;
          // Guarantee depth-2 completes so every candidate gets a balanced 2-ply minimax check
          candNodeCap = di === 0 ? Math.max(baseCap, worldNodesUsed + 80) : baseCap;
          budgetAborted = false;
          hitDepthLimit = false;

          const iterVal = alphaBeta(
            ns.m0,
            ns.m1,
            ns.m2,
            ns.m3,
            ns.turn,
            ns.lastCombo,
            ns.lastComboSeat,
            ns.consecutivePasses,
            ns.fo0,
            ns.fo1,
            d,
            1,
            rootInitAlpha,
            rootInitBeta
          );

          if (!budgetAborted) {
            val = iterVal;
            completedDepth = d + 1;
            if (!hitDepthLimit) {
              isExact = true;
              break; // Exact terminal minimax value proven!
            }
          } else {
            break; // Discard incomplete pass, keep previous complete depth's exact minimax value!
          }
        }
      }

      payoffSum[ci] += val;
      depthSum[ci] += completedDepth;
      if (isExact) exactCnt[ci]++;
      if (val > 0) {
        winCnt[ci]++;
        if (val >= 3.2) cnt12[ci]++;
        else if (val >= 2.5) cnt13[ci]++;
        else cnt14[ci]++;
      }
    }

    grandTotalNodes += worldNodesUsed;
  }

  const denom = Math.max(1, numWorlds);
  const results: EndgameABResult[] = new Array(numCands);
  for (let ci = 0; ci < numCands; ci++) {
    results[ci] = {
      avgPayoff: payoffSum[ci] / denom,
      winProb: winCnt[ci] / denom,
      prob12: cnt12[ci] / denom,
      prob13: cnt13[ci] / denom,
      prob14: cnt14[ci] / denom,
      exactWorlds: exactCnt[ci],
      worldsSearched: numWorlds,
      avgDepth: depthSum[ci] / denom,
      nodesSearched: Math.round(grandTotalNodes / Math.max(1, numCands)),
    };
  }
  return { results, totalNodes: grandTotalNodes };
}

/** Generate human-readable Guan Dan strategic rationale and tactical tags */
function explainMove(
  input: SolvePositionInput,
  action: Combo | null,
  before: HandPartition,
  after: HandPartition,
  pred: NeuralPrediction,
  partnerSignal?: PartnerSignal
): { reasoning: string[]; tags: string[] } {
  const reasoning: string[] = [];
  const tags: string[] = [];
  const pSeat = partnerSeat(input.seat);
  const partnerCnt = input.handCounts[pSeat];
  const rightOpp = nextSeatCCW(input.seat);
  const leftOpp = prevSeatCCW(input.seat);
  const rightOppCnt = input.handCounts[rightOpp];
  const minOpp = Math.min(
    rightOppCnt > 0 ? rightOppCnt : 99,
    input.handCounts[leftOpp] > 0 ? input.handCounts[leftOpp] : 99
  );
  const lastByPartner = input.lastCombo !== null && input.lastComboSeat === pSeat;

  if (action === null) {
    if (lastByPartner) {
      if (partnerSignal?.partnerRacingOut) {
        reasoning.push(
          `Cooperatively yields to your racing partner (${partnerCnt} cards left) so they keep tempo and finish.`
        );
        tags.push('Yield to Partner');
      } else {
        reasoning.push("Yields the trick so your partner keeps control of the lead.");
        tags.push('Teamwork');
      }
    } else if (before.bombs > 0) {
      reasoning.push("Conserves bombs and high control cards for a higher-leverage spot.");
      tags.push('Conservation');
    } else {
      reasoning.push("Passing preserves hand structure better than over-committing.");
      tags.push('Structure');
    }
    if (minOpp <= 5) {
      reasoning.push(`Note: an opponent is down to ${minOpp} cards — watch closely.`);
    }
    return { reasoning, tags };
  }

  // Immediate finishing play!
  if (action.cards.length === input.hand.length) {
    if (input.finishOrder.length === 1 && input.finishOrder[0] === pSeat) {
      reasoning.push(
        `Locks in a 1-2 double victory (+${(input.rules ?? PAGAT_MAIN_RULES).promotion12} levels)!`
      );
      tags.push('1-2 Victory');
    } else if (input.finishOrder.length === 0) {
      reasoning.push('Finishes 1st to secure the hand win for your partnership!');
      tags.push('First Out');
    } else {
      reasoning.push('Empties your hand cleanly to improve team finish position.');
      tags.push('Go Out');
    }
    return { reasoning, tags };
  }

  const turnDelta = before.turns - after.turns;
  if (turnDelta >= 1) {
    reasoning.push(
      `Clean structural play: reduces hand turns from ${before.turns} to ${after.turns}.`
    );
    tags.push(`-${turnDelta} Turn${turnDelta > 1 ? 's' : ''}`);
  } else if (turnDelta < 0) {
    reasoning.push(
      `Breaks a planned group (${before.turns} → ${after.turns} turns) to contest tempo.`
    );
  }

  if (action.bombTier > 0) {
    if (!lastByPartner && minOpp <= 6) {
      reasoning.push(
        `Intercepts an opponent in endgame danger (${minOpp} cards left) and seizes the lead.`
      );
      tags.push('Defensive Bomb');
    } else if (input.lastCombo === null) {
      reasoning.push('Leads a bomb to force out higher bombs or lock an unstoppable endgame.');
      tags.push('Power Bomb');
    } else {
      reasoning.push('Takes firm control of the trick with a bomb to dictate the next lead.');
      tags.push('Bomb Control');
    }
  } else {
    if (input.lastCombo === null) {
      const rightOppThreatens =
        rightOppCnt > 0 && (rightOppCnt === action.cards.length || rightOppCnt <= 2);
      if (action.cards.length >= 5) {
        reasoning.push(
          `Sheds ${action.cards.length} cards at once, accelerating your race while pressuring opponents.`
        );
        tags.push('Tempo Shed');
      } else if (
        partnerCnt > 0 &&
        partnerCnt <= 3 &&
        action.cards.length === partnerCnt &&
        action.primaryRank <= 10 &&
        !rightOppThreatens
      ) {
        reasoning.push(
          `Safely feeds a low ${action.type.toLowerCase()} to help partner finish (${partnerCnt} cards left).`
        );
        tags.push('Feed Partner');
      } else if (
        (rightOppCnt === 1 && (action.cards.length >= 2 || action.primaryRank >= 14)) ||
        (rightOppCnt === 2 && (action.cards.length >= 3 || action.type === 'SINGLE'))
      ) {
        reasoning.push(
          `Blocks the ${rightOppCnt}-card next opponent by avoiding their exact winning combo size.`
        );
        tags.push('Block Opp');
      } else if (action.primaryRank <= 8) {
        reasoning.push('Clears a low vulnerability while keeping top cards to recapture lead.');
        tags.push('Probe / Clear');
      } else if (action.primaryRank >= 14) {
        reasoning.push('Applies immediate high-rank pressure to hold the lead.');
        tags.push('Control');
      }
    } else {
      if (lastByPartner) {
        reasoning.push('Overtakes partner intentionally because your hand is positioned to take over.');
        tags.push('Takeover');
      } else if (action.primaryRank - input.lastCombo.primaryRank <= 2) {
        reasoning.push('Beats opponent efficiently with minimal rank overkill.');
        tags.push('Efficient Beat');
      } else if (action.primaryRank >= 14) {
        reasoning.push('Uses a trump/joker stopper to shut down opponent momentum.');
        tags.push('Block');
      }
    }
  }

  const wildsUsed = action.cards.filter((c) => isWildCard(c, input.level)).length;
  if (wildsUsed > 0) {
    reasoning.push(
      `Deploys ${wildsUsed} Heart wild card${wildsUsed > 1 ? 's' : ''} as ${action.label}.`
    );
    tags.push('Wild Play');
  }

  if (pred.probs.win12 >= 0.32) {
    tags.push('High 1-2 Upside');
  }

  return { reasoning, tags };
}

/**
 * DanZero-v5 Neural-Guided Belief-Sampled Trick Lookahead (CRN PIMC Expectimax):
 * Replaces weak heuristic rollouts with genuine neural playout of the current trick across
 * W belief-constrained CRN worlds, evaluating the resulting fresh-lead position using the
 * neural network's own Q/V function (DanZero-v5 Cross-Action Context ResNet + State-Value head)!
 */
function runNeuralTrickLookahead(
  input: SolvePositionInput,
  candidateActions: (Combo | null)[],
  crnDeals: [Card[], Card[], Card[], Card[]][],
  net: GuanDanNeuralNet
): RolloutStats[] {
  const rules = input.rules ?? PAGAT_MAIN_RULES;
  const level = input.level;
  const mySeat = input.seat;
  const myTeam = seatTeam(mySeat);
  const numCands = candidateActions.length;
  const numWorlds = crnDeals.length;

  const valSums = new Float64Array(numCands);
  const winSums = new Float64Array(numCands);
  const p12Sums = new Float64Array(numCands);
  const p13Sums = new Float64Array(numCands);
  const p14Sums = new Float64Array(numCands);
  const counts = new Int32Array(numCands);

  const pickCompactFollowMoves = (legal: Combo[], maxN = 6): (Combo | null)[] => {
    const out: (Combo | null)[] = [null];
    if (legal.length <= maxN) {
      for (let i = 0; i < legal.length; i++) out.push(legal[i]);
      return out;
    }
    const ord: Combo[] = [];
    const bombs: Combo[] = [];
    for (let i = 0; i < legal.length; i++) {
      if (legal[i].bombTier > 0) bombs.push(legal[i]);
      else ord.push(legal[i]);
    }
    ord.sort((a, b) => a.primaryRank - b.primaryRank);
    bombs.sort((a, b) => a.bombTier - b.bombTier || a.primaryRank - b.primaryRank);
    // Keep 2 cheapest ordinary beats + top stopper + 2 cheapest bombs
    for (let i = 0; i < Math.min(2, ord.length); i++) out.push(ord[i]);
    if (ord.length > 2) out.push(ord[ord.length - 1]);
    if (ord.length > 3) out.push(ord[Math.floor(ord.length / 2)]);
    for (let i = 0; i < Math.min(2, bombs.length); i++) out.push(bombs[i]);
    return out;
  };

  const removeMoveCards = (hand: Card[], cards: Card[]): Card[] => {
    const aLen = cards.length;
    const next: Card[] = [];
    for (let i = 0; i < hand.length; i++) {
      const id = hand[i].id;
      let hit = false;
      for (let j = 0; j < aLen; j++) {
        if (cards[j].id === id) { hit = true; break; }
      }
      if (!hit) next.push(hand[i]);
    }
    return next;
  };

  for (let w = 0; w < numWorlds; w++) {
    const baseDeal = crnDeals[w];

    for (let ci = 0; ci < numCands; ci++) {
      const simHands: [Card[], Card[], Card[], Card[]] = [
        baseDeal[0].slice(),
        baseDeal[1].slice(),
        baseDeal[2].slice(),
        baseDeal[3].slice(),
      ];
      let lastCombo = input.lastCombo;
      let lastComboSeat = input.lastComboSeat;
      let consecutivePasses =
        lastCombo !== null && lastComboSeat !== null
          ? Math.max(0, ((mySeat - lastComboSeat + 4) % 4) - 1)
          : 0;
      const finishOrder = input.finishOrder.slice();
      const simPlayed = input.playedCards.slice();
      let currentTurn: Seat = mySeat;
      const term: { done: boolean; payoff: number; won: boolean; winType: '1-2' | '1-3' | '1-4' } = {
        done: false,
        payoff: 0,
        won: false,
        winType: '1-4',
      };

      const stepSim = (act: Combo | null) => {
        const s = currentTurn;
        if (act === null) {
          consecutivePasses++;
        } else {
          simHands[s] = removeMoveCards(simHands[s], act.cards);
          for (let k = 0; k < act.cards.length; k++) simPlayed.push(act.cards[k]);
          lastCombo = act;
          lastComboSeat = s;
          consecutivePasses = 0;
          if (simHands[s].length === 0 && !finishOrder.includes(s)) {
            finishOrder.push(s);
          }
          const t0Out = simHands[0].length === 0 && simHands[2].length === 0;
          const t1Out = simHands[1].length === 0 && simHands[3].length === 0;
          if (t0Out || t1Out) {
            const rem = ([0, 1, 2, 3] as Seat[])
              .filter((x) => !finishOrder.includes(x))
              .sort((a, b) => simHands[a].length - simHands[b].length || a - b);
            finishOrder.push(...rem);
            const first = finishOrder[0];
            term.won = seatTeam(first) === myTeam;
            const pPos = finishOrder.indexOf(partnerSeat(first));
            term.winType = pPos === 1 ? '1-2' : pPos === 2 ? '1-3' : '1-4';
            const mag = term.winType === '1-2' ? rules.promotion12 : term.winType === '1-3' ? 2 : 1;
            term.payoff = term.won ? mag : -mag;
            term.done = true;
            return;
          }
        }

        let passes = consecutivePasses;
        let cand = nextSeatCCW(s);
        for (let k = 0; k < 4; k++) {
          if (passes >= 3) {
            const winSeat = lastComboSeat!;
            currentTurn = simHands[winSeat].length > 0 ? winSeat : partnerSeat(winSeat);
            lastCombo = null;
            lastComboSeat = null;
            consecutivePasses = 0;
            return;
          }
          if (simHands[cand].length > 0) {
            if (cand === lastComboSeat) {
              currentTurn = cand;
              lastCombo = null;
              lastComboSeat = null;
              consecutivePasses = 0;
              return;
            }
            currentTurn = cand;
            consecutivePasses = passes;
            return;
          }
          passes++;
          cand = nextSeatCCW(cand);
        }
        const winSeat = lastComboSeat!;
        currentTurn = simHands[winSeat].length > 0 ? winSeat : partnerSeat(winSeat);
        lastCombo = null;
        lastComboSeat = null;
        consecutivePasses = 0;
      };

      // Execute root candidate move
      stepSim(candidateActions[ci]);

      // Advance ply-by-ply through the current trick until a fresh lead begins (fast strategic responses + neural fresh-lead leaf eval!)
      let plies = 0;
      while (!term.done && lastCombo !== null && plies < 8) {
        const s = currentTurn;
        const h = simHands[s];
        const hc: [number, number, number, number] = [
          simHands[0].length,
          simHands[1].length,
          simHands[2].length,
          simHands[3].length,
        ];
        const partS = partitionHand(h, level, rules, true);
        const reply = chooseFastRolloutMove(s, h, partS, level, hc, lastCombo, lastComboSeat, rules);
        stepSim(reply);
        plies++;
      }

      if (term.done) {
        valSums[ci] += term.payoff;
        if (term.won) {
          winSums[ci] += 1;
          if (term.winType === '1-2') p12Sums[ci] += 1;
          else if (term.winType === '1-3') p13Sums[ci] += 1;
          else p14Sums[ci] += 1;
        }
        counts[ci]++;
      } else {
        // Fresh lead at `currentTurn` (`lastCombo === null`): evaluate leaf with neural network!
        const L = currentTurn;
        const hL = simHands[L];
        const hc: [number, number, number, number] = [
          simHands[0].length,
          simHands[1].length,
          simHands[2].length,
          simHands[3].length,
        ];
        const partL = partitionHand(hL, level, rules, true);
        // Use planned groups as compact representative fresh-lead menu (up to 8 moves)
        let leadCands: Combo[] = partL.groups.slice(0, 8);
        if (leadCands.length === 0) {
          leadCands = generateLegalMoves(hL, null, level, rules).slice(0, 6);
        }
        if (leadCands.length > 0) {
          const lCtx: FeatureContext = {
            seat: L,
            hand: hL,
            level,
            handCounts: hc,
            lastCombo: null,
            lastComboSeat: null,
            playedCards: simPlayed,
            finishOrder,
            history: input.history,
            rules,
            beforePartition: partL,
          };
          const lFeats: Float32Array[] = new Array(leadCands.length);
          for (let li = 0; li < leadCands.length; li++) {
            const lc = leadCands[li];
            const remL = removeMoveCards(hL, lc.cards);
            const postL = partitionHand(remL, level, rules, true);
            lFeats[li] = extractStateActionFeatures(lCtx, lc, postL);
          }
          const { qValues, stateValue } = net.predictSetQ(lFeats);
          let maxQ = -Infinity;
          for (let li = 0; li < qValues.length; li++) {
            if (qValues[li] > maxQ) maxQ = qValues[li];
          }
          const leaderVal = net.hasCrossActionContext ? 0.45 * stateValue + 0.55 * maxQ : maxQ;
          const teamVal = seatTeam(L) === myTeam ? leaderVal : -leaderVal;
          const wp = calibratedWinProbFromQ(teamVal);
          const sp = calibratedWinSplit(wp, teamVal);
          valSums[ci] += teamVal;
          winSums[ci] += wp;
          p12Sums[ci] += sp.p12;
          p13Sums[ci] += sp.p13;
          p14Sums[ci] += sp.p14;
          counts[ci]++;
        }
      }
    }
  }

  const out: RolloutStats[] = new Array(numCands);
  for (let ci = 0; ci < numCands; ci++) {
    const denom = Math.max(1, counts[ci]);
    out[ci] = {
      winProb: winSums[ci] / denom,
      expectedLevelGain: valSums[ci] / denom,
      prob12: p12Sums[ci] / denom,
      prob13: p13Sums[ci] / denom,
      prob14: p14Sums[ci] / denom,
    };
  }
  return out;
}

/**
 * Full ML Strategy Calculator & Solver (DanZero-v5):
 * Evaluates all legal moves jointly with Cross-Action Set-Context ResNet (192D) or DanZero-v4 (128D),
 * Positive-Play + Pass-History Bayesian Beliefs, Expanded Exact PIMC Alpha-Beta Endgame Solver
 * (<= 20 active / <= 14 unseen cards), and Neural-Guided Belief-Sampled Trick Lookahead.
 */
export function solvePosition(input: SolvePositionInput): SolverResponse {
  const t0 = performance.now();
  const net = getNeuralNet();
  const rules = input.rules ?? PAGAT_MAIN_RULES;
  const rollouts = input.rollouts ?? 16;
  const topKForRollouts = input.topKForRollouts ?? 6;
  const headless = input.headless === true && input.userCandidate === undefined;
  const searchMode = input.searchMode ?? 'none';
  const pureNeural = input.pureNeural === true;
  const priorScale = input.priorScale ?? 0.12;
  const endgameSoftScale = input.endgameSoftScale ?? priorScale;
  const leafNeuralWeight = input.leafNeuralWeight ?? (net.hasWorldValueHead ? 0.35 : 0);
  const maxNeuralLeavesPerWorld = input.maxNeuralLeavesPerWorld ?? 60;

  const beforePartition = partitionHand(input.hand, input.level, rules, headless);
  const legalMoves = generateLegalMoves(input.hand, input.lastCombo, input.level, rules);

  const candidates: (Combo | null)[] = legalMoves.slice();
  if (input.lastCombo !== null) {
    candidates.push(null); // PASS is always legal when following
  }

  const seatBeliefs = buildSeatBeliefs(input.history, input.handCounts);
  const passBeliefs = extractPassBeliefs(input.history, input.handCounts);
  const partnerSignal = analyzePartnerSignals(input.seat, input.history, input.handCounts);

  const unseenPool = buildUnseenPoolFast(input.hand, input.playedCards);
  const activeCounts = input.handCounts.filter((c) => c > 0);
  const minActiveCnt = activeCounts.length > 0 ? Math.min(...activeCounts) : 27;
  const totalActiveCards =
    input.handCounts[0] +
    input.handCounts[1] +
    input.handCounts[2] +
    input.handCounts[3];
  const totalOtherCards = totalActiveCards - input.hand.length;
  const abMaxActive = input.abMaxActiveCards ?? 20;
  const isEndgame = totalOtherCards <= 18 || unseenPool.length <= 18 || minActiveCnt <= 5;
  const isExactEndgame =
    totalActiveCards <= abMaxActive ||
    totalOtherCards <= Math.max(10, abMaxActive - 6) ||
    unseenPool.length <= Math.max(10, abMaxActive - 6);
  const endgameCtx = isEndgame ? buildEndgameContext(input, unseenPool, legalMoves, rules) : null;

  const ctx: FeatureContext = {
    seat: input.seat,
    hand: input.hand,
    level: input.level,
    handCounts: input.handCounts,
    lastCombo: input.lastCombo,
    lastComboSeat: input.lastComboSeat,
    playedCards: input.playedCards,
    finishOrder: input.finishOrder,
    history: input.history,
    passBeliefs,
    rules,
    beforePartition,
  };

  // Phase 1: Extract all candidate features and evaluate JOINTLY via Cross-Action Set-Context ResNet!
  const nCands = candidates.length;
  const remCardsList: Card[][] = new Array(nCands);
  const postPartsList: HandPartition[] = new Array(nCands);
  const featsList: Float32Array[] = new Array(nCands);

  for (let i = 0; i < nCands; i++) {
    const combo = candidates[i];
    if (combo === null) {
      remCardsList[i] = input.hand;
      postPartsList[i] = beforePartition;
    } else {
      const ac = combo.cards;
      const aLen = ac.length;
      const remCards: Card[] = [];
      for (let k = 0; k < input.hand.length; k++) {
        const c = input.hand[k];
        let hit = false;
        for (let j = 0; j < aLen; j++) {
          if (ac[j].id === c.id) { hit = true; break; }
        }
        if (!hit) remCards.push(c);
      }
      remCardsList[i] = remCards;
      postPartsList[i] = partitionHand(remCards, input.level, rules, headless);
    }
    featsList[i] = extractStateActionFeatures(ctx, combo, postPartsList[i]);
  }

  let neuralGains: Float64Array;
  let fullPreds: NeuralPrediction[] | null = null;
  if (headless) {
    neuralGains = net.predictSetQ(featsList).qValues;
  } else {
    const setRes = net.predictSet(featsList);
    fullPreds = setRes.preds;
    neuralGains = new Float64Array(nCands);
    for (let i = 0; i < nCands; i++) neuralGains[i] = fullPreds[i].expectedLevelGain;
  }

  const evaluated = candidates.map((combo, idx) => {
    const remCards = remCardsList[idx];
    const postPart = postPartsList[idx];
    const neuralGain = neuralGains[idx];
    let reasoning: string[];
    let tags: string[];
    if (headless || fullPreds === null) {
      reasoning = [];
      tags = [];
    } else {
      const exp = explainMove(
        input,
        combo,
        beforePartition,
        postPart,
        fullPreds[idx],
        partnerSignal
      );
      reasoning = exp.reasoning;
      tags = exp.tags;
    }

    let tacticalAdj = 0;
    let exactEndgameAdj = 0;
    if (pureNeural) {
      if (combo !== null && combo.cards.length === input.hand.length) {
        tacticalAdj = 4.6;
      }
    } else {
      tacticalAdj = grandmasterTacticalAdjustment(
        ctx,
        combo,
        beforePartition,
        postPart,
        seatBeliefs,
        partnerSignal,
        priorScale
      );
      if (endgameCtx) {
        const egRes = endgameExactCheck(
          input,
          combo,
          remCards,
          beforePartition,
          postPart,
          endgameCtx,
          seatBeliefs,
          rules,
          endgameSoftScale
        );
        exactEndgameAdj = egRes.adj;
        if (!headless) {
          for (const t of egRes.extraTags) {
            if (!tags.includes(t)) tags.unshift(t);
          }
          if (egRes.extraReason) {
            reasoning.unshift(egRes.extraReason);
          }
        }
      }
    }

    const rawPriorScore = neuralGain + tacticalAdj + exactEndgameAdj;
    const priorGain = softClamp4(rawPriorScore);

    const calWin = calibratedWinProbFromQ(priorGain);
    const calSplit = calibratedWinSplit(calWin, priorGain);

    return {
      combo,
      postPart,
      rawPriorScore,
      rawScore: rawPriorScore,
      priorGain,
      qValue: priorGain,
      neuralScore: neuralGain,
      rolloutWinProb: calWin,
      expectedLevelGain: priorGain,
      prob12: calSplit.p12,
      prob13: calSplit.p13,
      prob14: calSplit.p14,
      reasoning,
      tags,
      didRollout: false,
      rawRolloutStats: null as RolloutStats | null,
    };
  });

  evaluated.sort(
    (a, b) =>
      b.expectedLevelGain - a.expectedLevelGain ||
      b.rawScore - a.rawScore ||
      b.neuralScore - a.neuralScore
  );

  // Phase 2: True PIMC Alpha-Beta Exact Endgame Tree Solver (<= 16 active cards or <= 12 unseen)
  // OR Belief-Constrained Common-Random-Numbers (CRN) IS-MCTS rollouts for midgame/early-game!
  let rolloutsExecuted = 0;
  const topIsImmediateWin =
    evaluated.length > 0 &&
    evaluated[0].combo !== null &&
    evaluated[0].combo.cards.length === input.hand.length;

  // Deterministic seed incorporating position state
  const baseSeed =
    1337 +
    input.hand.length * 31 +
    input.playedCards.length * 7 +
    input.level * 13 +
    input.seat * 101 +
    input.handCounts[0] * 3 +
    input.handCounts[1] * 5 +
    input.handCounts[2] * 11 +
    input.handCounts[3] * 19;

  if (isExactEndgame && rollouts > 0 && evaluated.length > 1 && !topIsImmediateWin) {
    // Determine root candidates to search with exact 2v2 PIMC Alpha-Beta
    const searchIdxSet = new Set<number>();
    if (evaluated.length <= 12) {
      for (let i = 0; i < evaluated.length; i++) searchIdxSet.add(i);
    } else {
      for (let i = 0; i < Math.min(10, evaluated.length); i++) searchIdxSet.add(i);
      // Always include PASS, cheapest bomb, highest single/pair stopper, and exact partner feed
      const passIdx = evaluated.findIndex((e) => e.combo === null);
      if (passIdx >= 0) searchIdxSet.add(passIdx);

      let cheapestBombIdx = -1;
      for (let i = 0; i < evaluated.length; i++) {
        const c = evaluated[i].combo;
        if (c && c.bombTier > 0) {
          if (
            cheapestBombIdx === -1 ||
            c.bombTier < evaluated[cheapestBombIdx].combo!.bombTier ||
            (c.bombTier === evaluated[cheapestBombIdx].combo!.bombTier &&
              c.primaryRank < evaluated[cheapestBombIdx].combo!.primaryRank)
          ) {
            cheapestBombIdx = i;
          }
        }
      }
      if (cheapestBombIdx >= 0) searchIdxSet.add(cheapestBombIdx);

      if (input.userCandidate !== undefined) {
        const uc = input.userCandidate;
        const ucIdx = evaluated.findIndex((e) => {
          if (uc === null) return e.combo === null;
          if (e.combo === null) return false;
          return (
            e.combo.type === uc.type &&
            e.combo.primaryRank === uc.primaryRank &&
            e.combo.secondaryRank === uc.secondaryRank &&
            e.combo.flushSuit === uc.flushSuit
          );
        });
        if (ucIdx >= 0) searchIdxSet.add(ucIdx);
      }
    }

    const maxRootCands = totalActiveCards <= 16 ? 12 : 8;
    const pSeatRoot = partnerSeat(input.seat);
    const rightOppRoot = nextSeatCCW(input.seat);
    const blockPartnerBombRoot =
      input.lastCombo !== null &&
      input.lastComboSeat === pSeatRoot &&
      (input.handCounts[pSeatRoot] > 0 || input.handCounts[rightOppRoot] === 0);
    const searchIndices = Array.from(searchIdxSet)
      .filter((idx) => {
        if (!blockPartnerBombRoot) return true;
        const c = evaluated[idx].combo;
        return !(c !== null && c.bombTier > 0 && c.cards.length < input.hand.length);
      })
      .sort((a, b) => a - b)
      .slice(0, maxRootCands);
    const activeOtherSeats = ([0, 1, 2, 3] as Seat[]).filter(
      (s) => s !== input.seat && input.handCounts[s] > 0
    ).length;
    const isPerfectInfo =
      activeOtherSeats <= 1 && unseenPool.length === totalOtherCards;
    const numWorlds = isPerfectInfo
      ? 1
      : rollouts >= 32
      ? 16
      : rollouts >= 16
      ? 10
      : 8;
    const maxDepth =
      totalActiveCards <= 10
        ? 16
        : totalActiveCards <= 14
        ? 14
        : totalActiveCards <= 18
        ? 10
        : 8;
    const worldNodeBudget =
      rollouts >= 32
        ? totalActiveCards <= 16
          ? 4500
          : 2500
        : totalActiveCards <= 16
        ? 3000
        : 2000;

    const abDeals = sampleDeterminizedDeals(
      unseenPool,
      input.seat,
      input.hand,
      input.handCounts,
      numWorlds,
      baseSeed,
      input.level,
      rules,
      seatBeliefs
    );

    const rootCombos = searchIndices.map((idx) => evaluated[idx].combo);
    const { results: abResults } = solveEndgameAlphaBetaPIMC(
      input,
      rootCombos,
      abDeals,
      maxDepth,
      worldNodeBudget,
      net,
      leafNeuralWeight,
      maxNeuralLeavesPerWorld
    );
    rolloutsExecuted += numWorlds * searchIndices.length;

    // Compute a SINGLE uniform position-level alpha-beta weight `wAB` across ALL searched
    // candidates so differences in `exactWorlds` never bias the relative scale between
    // `ab.avgPayoff` ([-3, +3]) and `rawPriorScore` ([-5, +4])!
    let sumExactFrac = 0;
    let sumAvgDepth = 0;
    for (let si = 0; si < searchIndices.length; si++) {
      const ab = abResults[si];
      sumExactFrac += ab.exactWorlds / Math.max(1, ab.worldsSearched);
      sumAvgDepth += ab.avgDepth;
    }
    const meanExactFrac = sumExactFrac / Math.max(1, searchIndices.length);
    const meanAvgDepth = sumAvgDepth / Math.max(1, searchIndices.length);
    const wAB =
      isPerfectInfo && meanExactFrac >= 0.9
        ? 0.94
        : meanExactFrac > 0
        ? 0.55 + 0.33 * meanExactFrac
        : meanAvgDepth >= 6
        ? 0.45
        : 0.32;

    let minSearchedGain = Infinity;
    for (let si = 0; si < searchIndices.length; si++) {
      const idx = searchIndices[si];
      const item = evaluated[idx];
      const ab = abResults[si];
      // Use strictly monotonic softClamp4 so high-confidence 2-turn checkmates (+6.7) never flatten against weaker moves (+3.9)!
      const priorForBlend = softClamp4(item.rawPriorScore);
      const unifiedRaw = wAB * ab.avgPayoff + (1 - wAB) * priorForBlend;
      const unifiedGain = softClamp4(unifiedRaw);

      item.rawScore = unifiedRaw;
      item.qValue = unifiedGain;
      item.expectedLevelGain = unifiedGain;
      item.didRollout = true;

      const calW = calibratedWinProbFromQ(unifiedGain);
      const calSp = calibratedWinSplit(calW, unifiedGain);
      item.rolloutWinProb = calW;

      const raw12 = 0.35 * calSp.p12 + 0.65 * ab.prob12;
      const raw13 = 0.35 * calSp.p13 + 0.65 * ab.prob13;
      const raw14 = 0.35 * calSp.p14 + 0.65 * ab.prob14;
      const rawSum = raw12 + raw13 + raw14;
      const scale = rawSum > 1e-6 ? item.rolloutWinProb / rawSum : 0;
      item.prob12 = raw12 * scale;
      item.prob13 = raw13 * scale;
      item.prob14 = raw14 * scale;

      if (unifiedGain < minSearchedGain) minSearchedGain = unifiedGain;

      if (ab.exactWorlds === ab.worldsSearched && ab.avgPayoff >= 3.35) {
        if (!item.tags.includes('Alpha-Beta Exact') && !item.tags.includes('Forced 1-2 Checkmate')) {
          item.tags.unshift('Alpha-Beta Exact');
        }
        item.reasoning.unshift(
          `Exact 2v2 alpha-beta solver (${ab.worldsSearched} belief world${ab.worldsSearched === 1 ? '' : 's'}): proves +${ab.avgPayoff.toFixed(2)} team payoff (1-2 lock).`
        );
      } else if (ab.exactWorlds >= Math.ceil(ab.worldsSearched * 0.7) && ab.avgPayoff >= 2.6) {
        if (!item.tags.includes('Alpha-Beta Exact')) {
          item.tags.unshift('Alpha-Beta Exact');
        }
      }
    }

    // Prevent unsearched dominated moves from accidentally outranking searched moves in losing endgames
    if (searchIndices.length < evaluated.length && Number.isFinite(minSearchedGain)) {
      const searchedSet = new Set(searchIndices);
      for (let i = 0; i < evaluated.length; i++) {
        if (searchedSet.has(i)) continue;
        const item = evaluated[i];
        const capped = Math.min(item.expectedLevelGain, minSearchedGain - 0.05);
        item.expectedLevelGain = capped;
        item.qValue = capped;
        item.rawScore = Math.min(item.rawScore, capped);
        item.rolloutWinProb = calibratedWinProbFromQ(capped);
      }
    }

    evaluated.sort(
      (a, b) =>
        b.expectedLevelGain - a.expectedLevelGain ||
        b.rawScore - a.rawScore ||
        b.neuralScore - a.neuralScore
    );
  } else if (searchMode !== 'none' && rollouts > 0 && evaluated.length > 1 && !topIsImmediateWin) {
    const useNeuralLookahead = searchMode === 'neural_lookahead';
    const effRollouts = useNeuralLookahead
      ? Math.min(isEndgame ? 12 : 8, Math.max(6, Math.round(rollouts * 0.5)))
      : isEndgame
      ? Math.min(44, Math.max(rollouts, 32))
      : rollouts;
    const bestRawPrior = evaluated[0].rawPriorScore;
    const cutoff = isEndgame ? 1.15 : 0.55;
    const maxK = useNeuralLookahead
      ? isEndgame
        ? Math.min(topKForRollouts, 4)
        : Math.min(topKForRollouts, 3)
      : isEndgame
      ? Math.min(topKForRollouts, 6)
      : Math.min(topKForRollouts, 5);
    const viableCount = Math.min(
      maxK,
      evaluated.filter((e) => e.rawPriorScore >= bestRawPrior - cutoff).length
    );
    const k = Math.max(1, viableCount);

    if (k > 1) {
      const crnDeals = sampleDeterminizedDeals(
        unseenPool,
        input.seat,
        input.hand,
        input.handCounts,
        effRollouts,
        baseSeed,
        input.level,
        rules,
        seatBeliefs
      );

      let meanRolloutGain = 0;
      let rolledCount = 0;
      if (useNeuralLookahead) {
        const candSubset = evaluated.slice(0, k).map((e) => e.combo);
        const lookaheadStats = runNeuralTrickLookahead(input, candSubset, crnDeals, net);
        rolloutsExecuted += effRollouts * k;
        for (let i = 0; i < k; i++) {
          evaluated[i].didRollout = true;
          evaluated[i].rawRolloutStats = lookaheadStats[i];
          meanRolloutGain += lookaheadStats[i].expectedLevelGain;
          rolledCount++;
        }
      } else {
        for (let i = 0; i < k; i++) {
          const item = evaluated[i];
          if (item.combo && item.combo.cards.length === input.hand.length) continue;

          const stats = runDeterminizedRollouts(input, item.combo, crnDeals);
          rolloutsExecuted += effRollouts;
          item.didRollout = true;
          item.rawRolloutStats = stats;
          meanRolloutGain += stats.expectedLevelGain;
          rolledCount++;
        }
      }

      if (rolledCount > 0) {
        meanRolloutGain /= rolledCount;
        const advWeight = useNeuralLookahead
          ? isEndgame
            ? 0.58 * (effRollouts / (effRollouts + 4))
            : 0.45 * (effRollouts / (effRollouts + 5))
          : isEndgame
          ? 0.65 * (effRollouts / (effRollouts + 6))
          : 0.30 * (effRollouts / (effRollouts + 10));
        const advCap = useNeuralLookahead
          ? isEndgame
            ? 1.15
            : 0.72
          : isEndgame
          ? 1.35
          : 0.42;

        for (let i = 0; i < k; i++) {
          const item = evaluated[i];
          const stats = item.rawRolloutStats;
          if (!stats) continue;

          const crnAdv = clamp(
            (stats.expectedLevelGain - meanRolloutGain) * advWeight,
            -advCap,
            advCap
          );
          const unifiedRaw = item.rawPriorScore + crnAdv;
          const unifiedGain = softClamp4(unifiedRaw);
          item.rawScore = unifiedRaw;
          item.qValue = unifiedGain;
          item.expectedLevelGain = unifiedGain;

          const calW = calibratedWinProbFromQ(unifiedGain);
          const calSp = calibratedWinSplit(calW, unifiedGain);
          item.rolloutWinProb = calW;

          const raw12 = 0.7 * calSp.p12 + 0.3 * stats.prob12;
          const raw13 = 0.7 * calSp.p13 + 0.3 * stats.prob13;
          const raw14 = 0.7 * calSp.p14 + 0.3 * stats.prob14;
          const rawSum = raw12 + raw13 + raw14;
          const scale = rawSum > 1e-6 ? item.rolloutWinProb / rawSum : 0;
          item.prob12 = raw12 * scale;
          item.prob13 = raw13 * scale;
          item.prob14 = raw14 * scale;
        }
      }

      evaluated.sort(
        (a, b) =>
          b.expectedLevelGain - a.expectedLevelGain ||
          b.rawScore - a.rawScore ||
          b.neuralScore - a.neuralScore
      );
    }
  }

  // Strictly guarantee monotonic displayed expectedLevelGain AND rolloutWinProb across #1..#8
  const toEval = (e: (typeof evaluated)[number]): MoveEvaluation => {
    const gain = round4(clamp(e.expectedLevelGain, -4, 4));
    const wp = round4(clamp(calibratedWinProbFromQ(gain), 0.01, 0.99));
    return {
      combo: e.combo,
      qValue: gain,
      neuralScore: round4(e.neuralScore),
      rolloutWinProb: wp,
      expectedLevelGain: gain,
      prob12: round4(clamp(e.prob12, 0, 1)),
      prob13: round4(clamp(e.prob13, 0, 1)),
      prob14: round4(clamp(e.prob14, 0, 1)),
      postMovePartition: e.postPart,
      reasoning: e.reasoning,
      tags: e.tags,
    };
  };

  const topMoves: MoveEvaluation[] = evaluated.slice(0, headless ? 3 : 8).map(toEval);

  // Optional: compare a user-chosen candidate play against ML Optimal
  let userComparison: MoveComparison | null = null;
  if (input.userCandidate !== undefined) {
    const uc = input.userCandidate;
    let idx = evaluated.findIndex((e) => {
      if (uc === null) return e.combo === null;
      if (e.combo === null) return false;
      return (
        e.combo.type === uc.type &&
        e.combo.primaryRank === uc.primaryRank &&
        e.combo.secondaryRank === uc.secondaryRank &&
        e.combo.flushSuit === uc.flushSuit
      );
    });

    let matchedEval: MoveEvaluation | null = null;
    if (idx >= 0) {
      matchedEval = toEval(evaluated[idx]);
    } else if (uc !== null) {
      const used = new Set(uc.cards.map((c) => c.id));
      const remCards = input.hand.filter((c) => !used.has(c.id));
      const postPart = partitionHand(remCards, input.level, rules);
      const feat = extractStateActionFeatures(ctx, uc, postPart);
      const pred = net.predict(feat);
      const adj = grandmasterTacticalAdjustment(
        ctx,
        uc,
        beforePartition,
        postPart,
        seatBeliefs,
        partnerSignal,
        priorScale
      );
      const egAdj = endgameCtx
        ? endgameExactCheck(
            input,
            uc,
            remCards,
            beforePartition,
            postPart,
            endgameCtx,
            seatBeliefs,
            rules,
            endgameSoftScale
          ).adj
        : 0;
      const customGain = softClamp4(pred.expectedLevelGain + adj + egAdj);
      const calW = calibratedWinProbFromQ(customGain);
      const calSp = calibratedWinSplit(calW, customGain);
      const { reasoning, tags } = explainMove(
        input,
        uc,
        beforePartition,
        postPart,
        pred,
        partnerSignal
      );
      matchedEval = {
        combo: uc,
        qValue: round4(customGain),
        neuralScore: round4(pred.expectedLevelGain),
        rolloutWinProb: round4(calW),
        expectedLevelGain: round4(customGain),
        prob12: round4(calSp.p12),
        prob13: round4(calSp.p13),
        prob14: round4(calSp.p14),
        postMovePartition: postPart,
        reasoning,
        tags,
      };
      idx = evaluated.filter((e) => e.expectedLevelGain > customGain).length;
    }

    if (matchedEval) {
      const bestGain = topMoves[0].expectedLevelGain;
      const evDelta = round4(Math.min(0, matchedEval.expectedLevelGain - bestGain));
      const verdict: MoveComparison['verdict'] =
        idx === 0 || evDelta >= -0.08
          ? 'Optimal'
          : evDelta >= -0.25
          ? 'Strong'
          : evDelta >= -0.55
          ? 'Inaccuracy'
          : evDelta >= -1.0
          ? 'Mistake'
          : 'Blunder';
      userComparison = {
        evaluation: matchedEval,
        rank: idx + 1,
        totalLegal: evaluated.length,
        evDelta,
        verdict,
      };
    }
  }

  return {
    seat: input.seat,
    level: input.level,
    isLeading: input.lastCombo === null,
    handPartition: beforePartition,
    recommended: topMoves[0],
    topMoves,
    totalLegalMoves: evaluated.length,
    unseenSummary: headless ? [] : computeUnseenSummary(input.hand, input.playedCards, input.level),
    userComparison,
    modelInfo: {
      architecture: net.meta.architecture,
      trainedEpisodes: net.meta.trainedEpisodes,
      rolloutsRun: rolloutsExecuted,
      computeMs: Math.round((performance.now() - t0) * 10) / 10,
    },
  };
}

/**
 * Recommend the optimal Return-Tribute card for a winner who received `receivedCard`.
 * Combines Hand Partition optimization, bomb-tier preservation, level-rank bomb denial,
 * straight/straight-flush bridge protection (avoiding 5/10 & middle connectors when clean low
 * singletons exist), and Pagat tactical principles.
 */
export function recommendTributeReturn(
  hand: Card[],
  receivedCardId: number,
  level: LevelRank,
  rules: RulesConfig = PAGAT_MAIN_RULES
): TributeReturnRecommendation[] {
  const legal = getLegalReturnTributeCards(hand, receivedCardId, level, rules);
  const basePart = partitionHand(hand, level, rules);
  const baseBomb = computePartitionBombStats(basePart);
  const rankCounts = new Map<number, number>();
  const suitRankSet = new Set<string>();
  for (const c of hand) {
    rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
    if (!isWildCard(c, level) && c.rank <= 14) {
      suitRankSet.add(`${c.suit}:${c.rank}`);
    }
  }

  // Precompute which natural cards belong to a 4-card same-suit straight-flush draw in our hand
  const straightWins = getStraightWindows(rules.acesHighOnly);
  const inNearSF = new Set<string>();
  for (const suit of SUITS) {
    for (const win of straightWins) {
      let present = 0;
      for (const rk of win.ranks) {
        if (suitRankSet.has(`${suit}:${rk}`)) present++;
      }
      if (present >= 4) {
        for (const rk of win.ranks) {
          if (suitRankSet.has(`${suit}:${rk}`)) inNearSF.add(`${suit}:${rk}`);
        }
      }
    }
  }

  const seenRankSuit = new Set<string>();
  const results: TributeReturnRecommendation[] = [];

  for (const card of legal) {
    const dedupKey = `${card.rank}:${card.suit}`;
    if (seenRankSuit.has(dedupKey)) continue;
    seenRankSuit.add(dedupKey);

    const rem = hand.filter((c) => c.id !== card.id);
    const post = partitionHand(rem, level, rules);
    const postBomb = computePartitionBombStats(post);
    const lv = levelOrderValue(card.rank, level);
    const wild = isWildCard(card, level);
    const isLevelCard = card.rank === level;
    const cnt = rankCounts.get(card.rank) ?? 1;
    const isStraightPivot = !wild && !isLevelCard && (card.rank === 5 || card.rank === 10);
    const isMidConnector = !wild && !isLevelCard && card.rank >= 6 && card.rank <= 9;
    const nearSFDraw = !wild && card.rank <= 14 && inNearSF.has(`${card.suit}:${card.rank}`);

    // Score: maximize post-return hand strength, avoid giving away wilds, level-rank bomb builders,
    // bombs/SFs, 5/10 straight pivots, and middle connectors when cleaner low singletons exist!
    let score = (post.score - basePart.score) * 2.2 + post.strength * 4.0;
    score -= (lv / 16.0) * 2.4;
    if (wild) score -= 10.0;
    else if (isLevelCard) score -= 7.5; // Never hand opponents a level card (risks level-rank bombs!)
    else if (lv >= 15) score -= 6.5;

    if (cnt === 1 && lv <= 10 && postBomb.bombPower >= baseBomb.bombPower - 0.05) {
      score += 1.45; // Shedding a low dangling single that breaks no bombs is ideal!
      if (!isLevelCard && card.rank <= 4) {
        score += 0.28; // 2/3/4 (when non-level) have lowest straight/SF connectivity for opponents!
      }
    }
    if (cnt >= 4) score -= 4.8; // Don't break an N-Bomb!
    else if (cnt === 3) score -= 1.15; // Avoid breaking a Triple when a clean singleton exists
    if (postBomb.bombPower < baseBomb.bombPower - 0.05) {
      score -= 3.5 + 9.5 * (baseBomb.bombPower - postBomb.bombPower); // Never break a Straight Flush or downgrade a bomb when safe returns exist!
    }
    // Straight & Straight-Flush danger denial ("不还5和10"): every 5-card straight uses a 5 or 10!
    if (isStraightPivot) score -= 0.85;
    else if (isMidConnector) score -= 0.40;
    if (nearSFDraw) score -= 0.65;

    const reasons: string[] = [];
    if (wild) reasons.push('Avoid giving away a Heart wild card!');
    else if (isLevelCard) {
      reasons.push('Level-rank card — returning it risks completing an opponent level-rank bomb!');
    } else if (lv >= 15) reasons.push('High Joker control card — strongly keep.');
    else if (postBomb.bombPower < baseBomb.bombPower - 0.05) {
      reasons.push('Would break or downgrade a Straight Flush / Bomb — avoid.');
    } else if (cnt === 1 && post.turns < basePart.turns) {
      reasons.push(
        `Eliminates a dangling low single (${formatCard(card)}) and reduces hand turns from ${basePart.turns} to ${post.turns}.`
      );
      if (!isStraightPivot && !isMidConnector && card.rank <= 4) {
        reasons.push('Low straight-connectivity card — avoids gifting key 5/10 straight bridges.');
      }
    } else if (cnt === 1) {
      reasons.push(`Clean low singleton (${formatCard(card)}) that preserves all bombs and sequences.`);
    } else if (cnt >= 4) {
      reasons.push(`Would break a ${cnt}-card bomb of ${formatRank(card.rank)}s — avoid.`);
    } else {
      reasons.push(
        `Retains ${post.bombs} bomb${post.bombs === 1 ? '' : 's'} and keeps hand at ${post.turns} turns.`
      );
    }
    if (isStraightPivot && !wild && !isLevelCard) {
      reasons.push('Caution: 5s and 10s bridge every Straight / Straight Flush.');
    }

    results.push({
      card,
      score: round4(score),
      postPartition: post,
      reasoning: reasons.join(' '),
    });
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, 6);
}

/** Choose a move for a computer bot at the requested difficulty */
export function chooseBotMove(
  state: GameState,
  seat: Seat,
  difficulty: BotDifficulty = 'strong'
): Combo | null {
  const handCounts: [number, number, number, number] = [
    state.hands[0].length,
    state.hands[1].length,
    state.hands[2].length,
    state.hands[3].length,
  ];
  const activeCounts = handCounts.filter((c) => c > 0);
  const minActiveCnt = activeCounts.length > 0 ? Math.min(...activeCounts) : 27;
  const totalActiveCards = handCounts[0] + handCounts[1] + handCounts[2] + handCounts[3];
  const totalOtherCards = totalActiveCards - state.hands[seat].length;
  const isEndgame = totalOtherCards <= 18 || minActiveCnt <= 5;
  const abMaxActiveCards = difficulty === 'master' ? 20 : 16;
  const isExactEndgame =
    totalActiveCards <= abMaxActiveCards ||
    totalOtherCards <= Math.max(10, abMaxActiveCards - 6);

  const rollouts =
    difficulty === 'master' && isExactEndgame
      ? 36
      : difficulty === 'strong' && isExactEndgame
      ? 24
      : 0;

  const solved = solvePosition({
    seat,
    hand: state.hands[seat],
    level: state.currentLevel,
    handCounts,
    lastCombo: state.lastCombo,
    lastComboSeat: state.lastComboSeat,
    playedCards: state.playedCards,
    finishOrder: state.finishOrder,
    history: state.history,
    rules: state.rules,
    rollouts,
    topKForRollouts: isEndgame ? 6 : 4,
    headless: true,
    searchMode: 'none',
    abMaxActiveCards,
  });

  if (difficulty === 'casual' && solved.topMoves.length > 1) {
    // Pick among top 3 with temperature so casual bots are approachable
    const pool = solved.topMoves.slice(0, 3);
    const maxQ = pool[0].qValue;
    const weights = pool.map((m) => Math.exp((m.qValue - maxQ) / 0.85));
    const sum = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * sum;
    for (let i = 0; i < pool.length; i++) {
      r -= weights[i];
      if (r <= 0) return pool[i].combo;
    }
  }

  return solved.recommended.combo;
}

/**
 * Strictly monotonic smooth clamp into (-4, +4):
 * Identity on [-3.2, +3.2], smoothly saturating toward +-4 outside so distinct high-leverage
 * moves (e.g. immediate win vs 2-turn forced checkmate) never flatten into artificial ties!
 */
function softClamp4(x: number): number {
  if (x > 3.2) return 3.2 + 0.8 * Math.tanh((x - 3.2) / 1.6);
  if (x < -3.2) return -3.2 + 0.8 * Math.tanh((x + 3.2) / 1.6);
  return x;
}

function calibratedWinProbFromQ(expectedGain: number): number {
  return clamp(1 / (1 + Math.exp(-0.62 * expectedGain)), 0.03, 0.97);
}

function calibratedWinSplit(winProb: number, expectedGain: number) {
  const t = clamp((expectedGain + 2) / 5.5, 0.1, 0.9);
  const w12 = 0.25 + 0.45 * t;
  const w13 = 0.42 - 0.15 * t;
  const w14 = 1 - w12 - w13;
  return {
    p12: winProb * w12,
    p13: winProb * w13,
    p14: winProb * w14,
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

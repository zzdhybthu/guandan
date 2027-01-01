import {
  Card,
  CardRank,
  Combo,
  ComboType,
  HandPartition,
  LevelRank,
  PAGAT_MAIN_RULES,
  PlayRecord,
  RulesConfig,
  Seat,
} from '../types.js';
import {
  isWildCard,
  levelOrderValue,
  nextSeatCCW,
  partnerSeat,
  prevSeatCCW,
} from '../rules.js';
import { partitionHand } from '../partition.js';

export const FEATURE_DIM = 224;
export const ORACLE_DIM = 120;

const ORDINARY_TYPES: ComboType[] = [
  'SINGLE',
  'PAIR',
  'TRIPLE',
  'FULL_HOUSE',
  'STRAIGHT',
  'TUBE',
  'PLATE',
];

const SEQ_WIN_5_ALL: readonly (readonly number[])[] = [
  [14, 2, 3, 4, 5],
  [2, 3, 4, 5, 6],
  [3, 4, 5, 6, 7],
  [4, 5, 6, 7, 8],
  [5, 6, 7, 8, 9],
  [6, 7, 8, 9, 10],
  [7, 8, 9, 10, 11],
  [8, 9, 10, 11, 12],
  [9, 10, 11, 12, 13],
  [10, 11, 12, 13, 14],
];

const SEQ_WIN_5_HIGH: readonly (readonly number[])[] = SEQ_WIN_5_ALL.slice(1);

export interface PassBeliefs {
  /** Minimum opponent non-bomb single primaryRank passed by each seat (16 = no pass observed / neutral) */
  passedSingleRank: [number, number, number, number];
  /** Minimum opponent non-bomb pair primaryRank passed by each seat (16 = no pass observed / neutral) */
  passedPairRank: [number, number, number, number];
  /** True if seat currently has 2 cards and passed an opponent's non-bomb single while at 2 cards */
  likelyPair2: [boolean, boolean, boolean, boolean];
  /** Extended DanZero-v5 & v6 history signals */
  bombsPlayed: [number, number, number, number];
  totalBombsPlayed: number;
  noBombSignal: [number, number, number, number];
  passedTripleRank: [number, number, number, number];
  passedFullHouseRank: [number, number, number, number];
  passedStraightRank: [number, number, number, number];
  lastOrdTypeIdx: [number, number, number, number];
  seizedLeadRecent: [boolean, boolean, boolean, boolean];
  weakEarlyPass: [boolean, boolean, boolean, boolean];
  latestTrickNumber: number;
  nonPartnerPasses: [number, number, number, number];
  playCount: [number, number, number, number];
}

export interface WorldStateContext {
  evalSeat: Seat;
  hands: readonly [Card[], Card[], Card[], Card[]];
  level: LevelRank;
  currentTurn: Seat;
  lastCombo: Combo | null;
  lastComboSeat: Seat | null;
  /** Optional total played cards count; inferred as max(0, 108 - sum(hand lengths)) when omitted */
  playedCardsCount?: number;
  finishOrder: readonly Seat[];
  rules?: RulesConfig;
  /** Optional precomputed partitions indexed by absolute seat 0..3 */
  partitions?: readonly (HandPartition | null | undefined)[];
}

export interface FeatureContext {
  seat: Seat;
  hand: Card[];
  level: LevelRank;
  handCounts: [number, number, number, number];
  lastCombo: Combo | null;
  lastComboSeat: Seat | null;
  playedCards: Card[];
  finishOrder: Seat[];
  /** Optional play history of the current hand for Block I & J history/belief signals */
  history?: PlayRecord[];
  /** Optional precomputed pass/history beliefs (avoids rescanning history across candidate actions) */
  passBeliefs?: PassBeliefs;
  rules?: RulesConfig;
  /** Optional precomputed hand partition before action (saves redundant work) */
  beforePartition?: HandPartition;
}

/**
 * Compute continuous bomb power and maximum bomb tier from a hand partition.
 * Uses exact binary-representable weights (1.0 + 0.625 * (tier - 1)) so TypeScript and Python
 * produce bit-identical Float32 features:
 *   Tier 1 (4-Bomb)=1.0, Tier 2 (5-Bomb)=1.625, Tier 3 (Straight Flush)=2.25,
 *   Tier 4 (6-Bomb)=2.875, ..., Tier 9 (Four Jokers)=6.0.
 */
export function computePartitionBombStats(part: HandPartition): {
  bombPower: number;
  maxBombTier: number;
} {
  let bombPower = 0;
  let maxBombTier = 0;
  for (let i = 0; i < part.groups.length; i++) {
    const g = part.groups[i];
    if (g.bombTier > 0) {
      bombPower += 1.0 + 0.625 * (g.bombTier - 1);
      if (g.bombTier > maxBombTier) {
        maxBombTier = g.bombTier;
      }
    }
  }
  return { bombPower, maxBombTier };
}

interface PartitionShapeStats {
  ordCounts: [number, number, number, number, number, number, number];
  highSingles: number;
  highPairs: number;
  tier3PlusBombs: number;
  lowOrdGroups: number;
}

function computePartitionShapeStats(part: HandPartition): PartitionShapeStats {
  const ordCounts: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0];
  let highSingles = 0;
  let highPairs = 0;
  let tier3PlusBombs = 0;
  let lowOrdGroups = 0;

  for (let i = 0; i < part.groups.length; i++) {
    const g = part.groups[i];
    if (g.bombTier > 0) {
      if (g.bombTier >= 3) tier3PlusBombs++;
    } else {
      const idx = ORDINARY_TYPES.indexOf(g.type);
      if (idx >= 0) ordCounts[idx]++;
      if (g.type === 'SINGLE' && g.primaryRank >= 13) highSingles++;
      else if (g.type === 'PAIR' && g.primaryRank >= 13) highPairs++;
      if (g.primaryRank <= 9) lowOrdGroups++;
    }
  }

  return { ordCounts, highSingles, highPairs, tier3PlusBombs, lowOrdGroups };
}

function computeSuitSFStats(
  cards: Card[],
  level: LevelRank,
  acesHighOnly: boolean
): { maxSuitCount: number; nearSF4: number; exactSF5: number } {
  const suitCnt = [0, 0, 0, 0];
  // 4 suits * 15 ranks (indices 2..14 used)
  const hasRank = new Uint8Array(60);

  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    if (c.rank > 14 || isWildCard(c, level)) continue;
    const si = c.suit === 'S' ? 0 : c.suit === 'H' ? 1 : c.suit === 'D' ? 2 : c.suit === 'C' ? 3 : -1;
    if (si < 0) continue;
    suitCnt[si]++;
    hasRank[si * 15 + c.rank] = 1;
  }

  let maxSuitCount = suitCnt[0];
  if (suitCnt[1] > maxSuitCount) maxSuitCount = suitCnt[1];
  if (suitCnt[2] > maxSuitCount) maxSuitCount = suitCnt[2];
  if (suitCnt[3] > maxSuitCount) maxSuitCount = suitCnt[3];

  let nearSF4 = 0;
  let exactSF5 = 0;
  const wins = acesHighOnly ? SEQ_WIN_5_HIGH : SEQ_WIN_5_ALL;

  for (let si = 0; si < 4; si++) {
    if (suitCnt[si] < 4) continue;
    const base = si * 15;
    for (let wi = 0; wi < wins.length; wi++) {
      const w = wins[wi];
      const present =
        hasRank[base + w[0]] +
        hasRank[base + w[1]] +
        hasRank[base + w[2]] +
        hasRank[base + w[3]] +
        hasRank[base + w[4]];
      if (present === 5) exactSF5++;
      else if (present === 4) nearSF4++;
    }
  }

  return { maxSuitCount, nearSF4, exactSF5 };
}

function passedRankForType(beliefs: PassBeliefs, seat: Seat, comboType: ComboType): number {
  if (comboType === 'SINGLE') return beliefs.passedSingleRank[seat];
  if (comboType === 'PAIR') return beliefs.passedPairRank[seat];
  if (comboType === 'TRIPLE') return beliefs.passedTripleRank[seat];
  if (comboType === 'FULL_HOUSE') return beliefs.passedFullHouseRank[seat];
  if (comboType === 'STRAIGHT') return beliefs.passedStraightRank[seat];
  return 16;
}

function countBossGroups(
  part: HandPartition,
  higherUnseenSum: Int32Array,
  higherPairPoss: Uint8Array
): number {
  let boss = 0;
  for (let i = 0; i < part.groups.length; i++) {
    const g = part.groups[i];
    if (g.bombTier > 0) {
      boss++;
    } else if (g.type === 'SINGLE') {
      if (higherUnseenSum[g.primaryRank] === 0) boss++;
    } else if (g.type === 'PAIR') {
      if (higherPairPoss[g.primaryRank] === 0) boss++;
    } else if (g.primaryRank === 14) {
      boss++;
    }
  }
  return boss;
}

/**
 * Extract per-seat pass-history & action-history belief signals from play history.
 * Defaults cleanly to neutral values when history is omitted or empty.
 */
export function extractPassBeliefs(
  history: PlayRecord[] | undefined,
  handCounts: [number, number, number, number]
): PassBeliefs {
  const passedSingleRank: [number, number, number, number] = [16, 16, 16, 16];
  const passedPairRank: [number, number, number, number] = [16, 16, 16, 16];
  const likelyPair2: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  const bombsPlayed: [number, number, number, number] = [0, 0, 0, 0];
  const noBombSignal: [number, number, number, number] = [0, 0, 0, 0];
  const passedTripleRank: [number, number, number, number] = [16, 16, 16, 16];
  const passedFullHouseRank: [number, number, number, number] = [16, 16, 16, 16];
  const passedStraightRank: [number, number, number, number] = [16, 16, 16, 16];
  const lastOrdTypeIdx: [number, number, number, number] = [-1, -1, -1, -1];
  const seizedLeadRecent: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  const weakEarlyPass: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  const nonPartnerPasses: [number, number, number, number] = [0, 0, 0, 0];
  const playCount: [number, number, number, number] = [0, 0, 0, 0];
  let totalBombsPlayed = 0;
  let latestTrickNumber = 0;

  if (!history || history.length === 0) {
    return {
      passedSingleRank,
      passedPairRank,
      likelyPair2,
      bombsPlayed,
      totalBombsPlayed,
      noBombSignal,
      passedTripleRank,
      passedFullHouseRank,
      passedStraightRank,
      lastOrdTypeIdx,
      seizedLeadRecent,
      weakEarlyPass,
      latestTrickNumber,
      nonPartnerPasses,
      playCount,
    };
  }

  latestTrickNumber = history[history.length - 1].trickNumber;
  const recentIdxStart = Math.max(0, history.length - 14);
  const weakPassCount: [number, number, number, number] = [0, 0, 0, 0];

  let activeCombo: Combo | null = null;
  let activeSeat: Seat | null = null;
  let activeTrick = -1;
  let activeRemainingAfter = 27;

  for (let i = 0; i < history.length; i++) {
    const rec = history[i];
    if (rec.trickNumber !== activeTrick) {
      activeCombo = null;
      activeSeat = null;
      activeTrick = rec.trickNumber;
      activeRemainingAfter = 27;
    }
    const isRecent = i >= recentIdxStart || rec.trickNumber >= latestTrickNumber - 2;

    if (rec.combo !== null) {
      const c = rec.combo;
      playCount[rec.seat]++;
      if (c.bombTier > 0) {
        bombsPlayed[rec.seat]++;
        totalBombsPlayed++;
        if (isRecent || handCounts[rec.seat] <= 7) {
          seizedLeadRecent[rec.seat] = true;
        }
      } else {
        const idx = ORDINARY_TYPES.indexOf(c.type);
        if (idx >= 0) lastOrdTypeIdx[rec.seat] = idx;
        if (isRecent) {
          if (
            c.primaryRank >= 13 ||
            (c.cards.length >= 5 && c.primaryRank >= 11) ||
            (rec.remainingAfter <= 7 && (c.primaryRank >= 12 || c.cards.length >= 3))
          ) {
            seizedLeadRecent[rec.seat] = true;
          }
        }
      }
      activeCombo = c;
      activeSeat = rec.seat;
      activeRemainingAfter = rec.remainingAfter;
    } else if (activeCombo !== null && activeSeat !== null) {
      const yieldedToPartner = (rec.seat % 2) === (activeSeat % 2);
      if (!yieldedToPartner) {
        nonPartnerPasses[rec.seat]++;
        if (activeCombo.bombTier > 0) {
          if (
            activeCombo.bombTier === 1 &&
            activeCombo.primaryRank <= 8 &&
            (rec.remainingAfter <= 12 || activeRemainingAfter <= 6)
          ) {
            if (0.75 > noBombSignal[rec.seat]) noBombSignal[rec.seat] = 0.75;
          } else if (activeCombo.bombTier <= 2) {
            if (0.5 > noBombSignal[rec.seat]) noBombSignal[rec.seat] = 0.5;
          }
        } else {
          if (activeRemainingAfter <= 2) {
            if (0.875 > noBombSignal[rec.seat]) noBombSignal[rec.seat] = 0.875;
          } else if (activeRemainingAfter <= 4) {
            if (0.5 > noBombSignal[rec.seat]) noBombSignal[rec.seat] = 0.5;
          }

          if (
            activeCombo.primaryRank <= 11 &&
            rec.remainingAfter >= 14 &&
            handCounts[rec.seat] >= 14
          ) {
            weakPassCount[rec.seat]++;
          }

          if (activeCombo.type === 'SINGLE') {
            if (activeCombo.primaryRank < passedSingleRank[rec.seat]) {
              passedSingleRank[rec.seat] = activeCombo.primaryRank;
            }
            if (handCounts[rec.seat] === 2 && rec.remainingAfter === 2) {
              likelyPair2[rec.seat] = true;
            }
          } else if (activeCombo.type === 'PAIR') {
            if (activeCombo.primaryRank < passedPairRank[rec.seat]) {
              passedPairRank[rec.seat] = activeCombo.primaryRank;
            }
          } else if (activeCombo.type === 'TRIPLE') {
            if (activeCombo.primaryRank < passedTripleRank[rec.seat]) {
              passedTripleRank[rec.seat] = activeCombo.primaryRank;
            }
          } else if (activeCombo.type === 'FULL_HOUSE') {
            if (activeCombo.primaryRank < passedFullHouseRank[rec.seat]) {
              passedFullHouseRank[rec.seat] = activeCombo.primaryRank;
            }
          } else if (activeCombo.type === 'STRAIGHT') {
            if (activeCombo.primaryRank < passedStraightRank[rec.seat]) {
              passedStraightRank[rec.seat] = activeCombo.primaryRank;
            }
          }
        }
      }
    }
  }

  for (let s = 0; s < 4; s++) {
    weakEarlyPass[s] = weakPassCount[s] >= 1 && handCounts[s] >= 14 && !seizedLeadRecent[s];
  }

  return {
    passedSingleRank,
    passedPairRank,
    likelyPair2,
    bombsPlayed,
    totalBombsPlayed,
    noBombSignal,
    passedTripleRank,
    passedFullHouseRank,
    passedStraightRank,
    lastOrdTypeIdx,
    seizedLeadRecent,
    weakEarlyPass,
    latestTrickNumber,
    nonPartnerPasses,
    playCount,
  };
}

/**
 * Compute the 224-dimensional state-action feature vector (DanZero-v6).
 * Dimensions [0..127] remain 100% bit-identical to DanZero-v3/v4.
 * Dimensions [128..191] remain 100% bit-identical to DanZero-v5 (Block J).
 * Dimensions [192..223] add Block K (control-card retention, post-move regrouping quality,
 * partner void/tempo signals, and 2v2 trick-count race differentials).
 * Kept 1:1 identical with `ml/features.py` so PyTorch-trained weights
 * produce exact matching scores in TypeScript/Browser.
 */
export function extractStateActionFeatures(
  ctx: FeatureContext,
  action: Combo | null,
  afterPartitionOverride?: HandPartition
): Float32Array {
  const f = new Float32Array(FEATURE_DIM);
  const rules = ctx.rules ?? PAGAT_MAIN_RULES;
  const { seat, hand, level, handCounts, lastCombo, lastComboSeat, playedCards, finishOrder } = ctx;

  // --- Block A (0..14): My hand rank histogram in level order (2..16) ---
  const myCounts = new Int32Array(15); // index = lv - 2
  let wildsInHand = 0;
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    const lv = levelOrderValue(c.rank, level);
    myCounts[lv - 2]++;
    if (isWildCard(c, level)) wildsInHand++;
  }
  for (let i = 0; i < 15; i++) {
    f[i] = myCounts[i] / 8.0;
  }

  // --- Block B (15..29): Unseen cards rank histogram in level order (2..16) ---
  const unseenCounts = new Int32Array(15);
  for (let i = 0; i < 13; i++) unseenCounts[i] = 8;
  unseenCounts[13] = 2; // BJ (lv=15)
  unseenCounts[14] = 2; // RJ (lv=16)
  for (let i = 0; i < 15; i++) unseenCounts[i] -= myCounts[i];
  for (let i = 0; i < playedCards.length; i++) {
    const lv = levelOrderValue(playedCards[i].rank, level);
    unseenCounts[lv - 2] = Math.max(0, unseenCounts[lv - 2] - 1);
  }
  for (let i = 0; i < 15; i++) {
    f[15 + i] = unseenCounts[i] / 8.0;
  }

  // --- Block C (30..45): Game context & relative seat counts ---
  const pSeat = partnerSeat(seat);
  const rightOpp = nextSeatCCW(seat);
  const leftOpp = prevSeatCCW(seat);
  const myCnt = hand.length;
  const partnerCnt = handCounts[pSeat];
  const rightCnt = handCounts[rightOpp];
  const leftCnt = handCounts[leftOpp];

  const isLeading = lastCombo === null;
  const lastByPartner = !isLeading && lastComboSeat === pSeat;
  const lastByRight = !isLeading && lastComboSeat === rightOpp;
  const lastByLeft = !isLeading && lastComboSeat === leftOpp;
  const activeOppCounts = [rightCnt, leftCnt].filter((c) => c > 0);
  const minOpp = activeOppCounts.length > 0 ? Math.min(...activeOppCounts) : 27;

  f[30] = myCnt / 27.0;
  f[31] = partnerCnt / 27.0;
  f[32] = rightCnt / 27.0;
  f[33] = leftCnt / 27.0;
  f[34] = partnerCnt === 0 ? 1 : 0;
  f[35] = rightCnt === 0 ? 1 : 0;
  f[36] = leftCnt === 0 ? 1 : 0;
  f[37] = isLeading ? 1 : 0;
  f[38] = lastByPartner ? 1 : 0;
  f[39] = lastByRight ? 1 : 0;
  f[40] = lastByLeft ? 1 : 0;
  f[41] = wildsInHand / 2.0;
  f[42] = (level - 2) / 12.0;
  f[43] = minOpp <= 5 ? 1 : 0;
  f[44] = partnerCnt > 0 && partnerCnt <= 5 ? 1 : 0;
  f[45] = minOpp / 27.0;

  // --- Block D (46..55): Target combo encoding ---
  if (lastCombo) {
    const tIdx = ORDINARY_TYPES.indexOf(lastCombo.type);
    if (tIdx >= 0) f[46 + tIdx] = 1;
    f[53] = lastCombo.bombTier > 0 ? 1 : 0;
    f[54] = lastCombo.bombTier / 9.0;
    f[55] = lastCombo.primaryRank / 16.0;
  }

  // --- Block E (56..73): Candidate action encoding ---
  const before = ctx.beforePartition ?? partitionHand(hand, level, rules);
  let after: HandPartition;
  let remHand: Card[];
  let actionOrdIdx = -1;
  let wildsUsed = 0;
  let usedRJ = 0;
  let usedBJ = 0;
  let usedLv = 0;
  let usedA = 0;

  if (action === null) {
    f[56] = 1; // isPass
    after = before;
    remHand = hand;
  } else {
    actionOrdIdx = ORDINARY_TYPES.indexOf(action.type);
    if (actionOrdIdx >= 0) f[57 + actionOrdIdx] = 1;
    f[64] = action.bombTier > 0 ? 1 : 0;
    f[65] = action.bombTier / 9.0;
    f[66] = action.primaryRank / 16.0;
    f[67] = action.cards.length / 10.0;

    let usesHighControl = 0;
    let breaksBomb = 0;
    const ac = action.cards;
    const aLen = ac.length;
    for (let i = 0; i < aLen; i++) {
      const c = ac[i];
      if (isWildCard(c, level)) wildsUsed++;
      const lv = levelOrderValue(c.rank, level);
      if (lv === 16) usedRJ++;
      else if (lv === 15) usedBJ++;
      else if (lv === 14) usedLv++;
      else if (lv === 13) usedA++;
      if (lv >= 14) usesHighControl = 1;
      if (action.bombTier === 0 && !isWildCard(c, level) && myCounts[lv - 2] >= 4) {
        breaksBomb = 1;
      }
    }

    const emptiesHand = aLen === hand.length ? 1 : 0;
    f[68] = wildsUsed / 2.0;
    f[69] = emptiesHand;
    f[70] = breaksBomb;
    f[71] = usesHighControl;
    f[72] = action.secondaryRank ? levelOrderValue(action.secondaryRank as CardRank, level) / 16.0 : 0;

    let isTop = 0;
    if (action.type === 'FOUR_JOKERS') {
      isTop = 1;
    } else if (action.type === 'SINGLE') {
      let higherUnseen = 0;
      for (let lv = action.primaryRank + 1; lv <= 16; lv++) {
        higherUnseen += unseenCounts[lv - 2];
      }
      if (higherUnseen === 0) isTop = 1;
    } else if (action.type === 'PAIR') {
      let higherPairPossible = 0;
      for (let lv = action.primaryRank + 1; lv <= 16; lv++) {
        if (unseenCounts[lv - 2] >= 2) higherPairPossible = 1;
      }
      if (higherPairPossible === 0) isTop = 1;
    } else if (action.type === 'TRIPLE' || action.type === 'FULL_HOUSE') {
      if (action.primaryRank === 14) isTop = 1;
    } else if (action.type === 'STRAIGHT' || action.type === 'TUBE' || action.type === 'PLATE') {
      if (action.primaryRank === 14) isTop = 1;
    }
    f[73] = isTop;

    remHand = [];
    for (let i = 0; i < hand.length; i++) {
      const id = hand[i].id;
      let hit = false;
      for (let j = 0; j < aLen; j++) {
        if (ac[j].id === id) { hit = true; break; }
      }
      if (!hit) remHand.push(hand[i]);
    }
    if (afterPartitionOverride) {
      after = afterPartitionOverride;
    } else {
      after = partitionHand(remHand, level, rules, true);
    }
  }

  // --- Block F (74..87): Partition before & after ---
  f[74] = before.turns / 15.0;
  f[75] = after.turns / 15.0;
  f[76] = (before.turns - after.turns) / 4.0;
  f[77] = before.bombs / 4.0;
  f[78] = after.bombs / 4.0;
  f[79] = (after.bombs - before.bombs) / 2.0;
  f[80] = before.controlCount / 8.0;
  f[81] = after.controlCount / 8.0;
  f[82] = before.singlesCount / 10.0;
  f[83] = after.singlesCount / 10.0;
  f[84] = (before.singlesCount - after.singlesCount) / 4.0;
  f[85] = before.strength;
  f[86] = after.strength;
  f[87] = after.strength - before.strength;

  // --- Block G (88..95): Tactical cross-features ---
  const isPass = action === null;
  f[88] = isPass && lastByPartner ? 1 : 0;
  f[89] = !isPass && lastByPartner ? 1 : 0;
  f[90] = !isPass && action.bombTier > 0 && !lastByPartner && minOpp <= 6 ? 1 : 0;
  f[91] = !isPass && action.bombTier > 0 && lastByPartner ? 1 : 0;
  if (!isPass && lastCombo && action.bombTier === 0 && lastCombo.bombTier === 0) {
    f[92] = Math.max(0, action.primaryRank - lastCombo.primaryRank) / 14.0;
  }
  f[93] =
    !isPass &&
    isLeading &&
    partnerCnt > 0 &&
    partnerCnt <= 3 &&
    action.cards.length <= partnerCnt &&
    action.primaryRank <= 9
      ? 1
      : 0;
  const empties = !isPass && action.cards.length === hand.length;
  f[94] = empties && finishOrder.length === 0 ? 1 : 0;
  f[95] = empties && finishOrder.length === 1 && finishOrder[0] === pSeat ? 1 : 0;

  // --- Block H (96..111): DanZero-v2 Card-Counting, Bomb Threat & Endgame Precision ---
  let unseenFourThreats = 0;
  for (let i = 0; i < 13; i++) {
    if (unseenCounts[i] >= 4) unseenFourThreats++;
  }
  f[96] = unseenCounts[14] / 2.0; // Unseen Red Jokers
  f[97] = unseenCounts[13] / 2.0; // Unseen Black Jokers
  f[98] = unseenCounts[12] / 8.0; // Unseen Level Cards (lv=14 -> idx 12)
  f[99] = unseenFourThreats / 6.0;
  f[100] = playedCards.length / 108.0;
  f[101] = partnerCnt > 0 && partnerCnt < myCnt ? 1 : 0;
  f[102] = myCnt <= 8 && (partnerCnt === 0 || myCnt <= partnerCnt) ? 1 : 0;
  f[103] = !isPass && action.bombTier > 0 && myCnt >= 14 && minOpp >= 10 ? 1 : 0;
  f[104] = !isPass && isLeading && action.cards.length >= 5 && action.bombTier === 0 ? 1 : 0;
  f[105] = !isPass && after.turns === 1 ? 1 : 0;
  f[106] = !isPass && after.turns === 1 && (after.bombs >= 1 || after.controlCount >= 1) ? 1 : 0;
  f[107] = !isPass && lastByPartner && lastCombo !== null && lastCombo.primaryRank >= 13 ? 1 : 0;
  f[108] = !isPass && !lastByPartner && minOpp <= 4 ? 1 : 0;
  f[109] = isPass && !lastByPartner && minOpp <= 3 ? 1 : 0;
  f[110] = !isPass && isLeading && action.bombTier === 0 && action.primaryRank === 14 && myCnt <= 6 ? 1 : 0;
  f[111] = !isPass && after.turns <= 2 && after.controlCount >= 1 ? 1 : 0;

  // --- Block I (112..127): DanZero-v3 Bomb-Tier Power, Seat-Order Blocking & Pass-History Beliefs ---
  const beforeBomb = computePartitionBombStats(before);
  const afterBomb = computePartitionBombStats(after);
  f[112] = beforeBomb.bombPower / 8.0;
  f[113] = afterBomb.bombPower / 8.0;
  f[114] = beforeBomb.maxBombTier / 9.0;
  f[115] = afterBomb.maxBombTier / 9.0;
  f[116] = !isPass && action.bombTier === 0 && afterBomb.bombPower < beforeBomb.bombPower - 1e-4 ? 1 : 0;

  let rightOppLeadDanger = false;
  let safePartnerFeed = false;
  let blockingLead = false;
  if (!isPass && isLeading && action.bombTier === 0) {
    const aLen = action.cards.length;
    if (!empties) {
      if (rightCnt === 1 && action.type === 'SINGLE' && action.primaryRank <= 13) {
        rightOppLeadDanger = true;
      } else if (rightCnt === 2 && action.type === 'PAIR' && action.primaryRank <= 12) {
        rightOppLeadDanger = true;
      } else if (rightCnt === 3 && action.type === 'TRIPLE' && action.primaryRank <= 11) {
        rightOppLeadDanger = true;
      } else if (rightCnt === 5 && aLen === 5 && action.primaryRank <= 10) {
        rightOppLeadDanger = true;
      }

      if (rightCnt === 1 && (aLen >= 2 || action.primaryRank >= 14)) {
        blockingLead = true;
      } else if (rightCnt === 2 && (aLen >= 3 || action.type === 'SINGLE')) {
        blockingLead = true;
      } else if (rightCnt === 3 && (aLen >= 4 || (action.type !== 'TRIPLE' && action.primaryRank >= 12))) {
        blockingLead = true;
      } else if (rightCnt === 4 && aLen >= 5) {
        blockingLead = true;
      } else if (rightCnt === 5 && (aLen >= 6 || (aLen !== 5 && action.primaryRank >= 10))) {
        blockingLead = true;
      }
    }

    const rightOppThreatens = rightCnt > 0 && ((aLen === 1 && rightCnt <= 2) || rightCnt === aLen);
    if (
      partnerCnt > 0 &&
      partnerCnt <= 3 &&
      aLen === partnerCnt &&
      action.primaryRank <= 10 &&
      !rightOppThreatens
    ) {
      safePartnerFeed = true;
    }
  }

  f[117] = rightOppLeadDanger ? 1 : 0;
  f[118] = safePartnerFeed ? 1 : 0;
  f[119] = blockingLead ? 1 : 0;

  const beliefs = ctx.passBeliefs ?? extractPassBeliefs(ctx.history, handCounts);
  f[120] = beliefs.passedSingleRank[rightOpp] / 16.0;
  f[121] = beliefs.passedSingleRank[leftOpp] / 16.0;
  f[122] = beliefs.passedSingleRank[pSeat] / 16.0;
  f[123] = beliefs.passedPairRank[rightOpp] / 16.0;
  f[124] = beliefs.passedPairRank[leftOpp] / 16.0;
  f[125] = beliefs.likelyPair2[rightOpp] ? 1 : 0;
  f[126] = beliefs.likelyPair2[leftOpp] ? 1 : 0;
  f[127] = beliefs.likelyPair2[pSeat] ? 1 : 0;

  // --- Block J (128..191): DanZero-v5 Combo Inventory, Suit/SF Synergy, Full History & 2v2 Race ---
  const beforeShape = computePartitionShapeStats(before);
  const afterShape = isPass ? beforeShape : computePartitionShapeStats(after);

  f[128] = beforeShape.ordCounts[0] / 8.0;
  f[129] = beforeShape.ordCounts[1] / 6.0;
  f[130] = beforeShape.ordCounts[2] / 4.0;
  f[131] = beforeShape.ordCounts[3] / 4.0;
  f[132] = beforeShape.ordCounts[4] / 3.0;
  f[133] = beforeShape.ordCounts[5] / 3.0;
  f[134] = beforeShape.ordCounts[6] / 3.0;

  f[135] = afterShape.ordCounts[0] / 8.0;
  f[136] = afterShape.ordCounts[1] / 6.0;
  f[137] = afterShape.ordCounts[2] / 4.0;
  f[138] = afterShape.ordCounts[3] / 4.0;
  f[139] = afterShape.ordCounts[4] / 3.0;
  f[140] = afterShape.ordCounts[5] / 3.0;
  f[141] = afterShape.ordCounts[6] / 3.0;

  f[142] = beforeShape.highSingles / 6.0;
  f[143] = afterShape.highSingles / 6.0;
  f[144] = beforeShape.highPairs / 4.0;
  f[145] = afterShape.highPairs / 4.0;
  f[146] = beforeShape.tier3PlusBombs / 3.0;
  f[147] = afterShape.tier3PlusBombs / 3.0;

  const beforeSF = computeSuitSFStats(hand, level, rules.acesHighOnly);
  const afterSF = isPass ? beforeSF : computeSuitSFStats(remHand, level, rules.acesHighOnly);

  f[148] = beforeSF.maxSuitCount / 10.0;
  f[149] = Math.min(beforeSF.nearSF4, 6) / 3.0;
  f[150] = Math.min(afterSF.nearSF4, 6) / 3.0;
  f[151] =
    !isPass &&
    action.bombTier === 0 &&
    afterSF.nearSF4 < beforeSF.nearSF4 &&
    (wildsInHand > 0 || myCnt >= 10)
      ? 1
      : 0;
  f[152] = Math.min(beforeSF.exactSF5, 4) / 2.0;

  let exactGroupMatch = false;
  let seqCardsBroken = 0;
  if (!isPass) {
    for (let i = 0; i < before.groups.length; i++) {
      const g = before.groups[i];
      if (
        g.type === action.type &&
        g.primaryRank === action.primaryRank &&
        g.cards.length === action.cards.length
      ) {
        exactGroupMatch = true;
        break;
      }
    }
    if (!exactGroupMatch && action.bombTier === 0) {
      for (let i = 0; i < action.cards.length; i++) {
        const cid = action.cards[i].id;
        let inSeq = false;
        for (let gi = 0; gi < before.groups.length; gi++) {
          const g = before.groups[gi];
          if (
            g.type === 'STRAIGHT' ||
            g.type === 'TUBE' ||
            g.type === 'PLATE' ||
            g.type === 'STRAIGHT_FLUSH'
          ) {
            for (let k = 0; k < g.cards.length; k++) {
              if (g.cards[k].id === cid) {
                inSeq = true;
                break;
              }
            }
          }
          if (inSeq) break;
        }
        if (inSeq) seqCardsBroken++;
      }
    }
  }
  f[153] = Math.min(seqCardsBroken, 5) / 5.0;
  f[154] = exactGroupMatch ? 1 : 0;
  f[155] = afterShape.lowOrdGroups / 8.0;

  // Per-seat bomb, extended pass & partner combo history (156..179)
  f[156] = Math.min(beliefs.bombsPlayed[rightOpp], 3) / 3.0;
  f[157] = Math.min(beliefs.bombsPlayed[leftOpp], 3) / 3.0;
  f[158] = Math.min(beliefs.bombsPlayed[pSeat], 3) / 3.0;
  f[159] = Math.min(beliefs.totalBombsPlayed, 6) / 6.0;
  f[160] = beliefs.noBombSignal[rightOpp];
  f[161] = beliefs.noBombSignal[leftOpp];
  f[162] = beliefs.noBombSignal[pSeat];
  f[163] = beliefs.passedTripleRank[rightOpp] / 16.0;
  f[164] = beliefs.passedFullHouseRank[rightOpp] / 16.0;
  f[165] = beliefs.passedStraightRank[rightOpp] / 16.0;
  f[166] = beliefs.passedTripleRank[leftOpp] / 16.0;
  f[167] = beliefs.passedFullHouseRank[leftOpp] / 16.0;
  f[168] = beliefs.passedStraightRank[leftOpp] / 16.0;

  const pLastType = beliefs.lastOrdTypeIdx[pSeat];
  if (pLastType >= 0 && pLastType < 7) {
    f[169 + pLastType] = 1;
  }
  f[176] =
    !isPass &&
    isLeading &&
    action.bombTier === 0 &&
    pLastType >= 0 &&
    actionOrdIdx === pLastType &&
    partnerCnt > 0 &&
    partnerCnt <= 8 &&
    action.primaryRank <= 10
      ? 1
      : 0;
  f[177] = partnerCnt > 0 && partnerCnt <= 7 && beliefs.seizedLeadRecent[pSeat] ? 1 : 0;
  f[178] = beliefs.weakEarlyPass[pSeat] ? 1 : 0;
  const rLastType = beliefs.lastOrdTypeIdx[rightOpp];
  f[179] =
    !isPass &&
    isLeading &&
    action.bombTier === 0 &&
    rLastType >= 0 &&
    actionOrdIdx === rLastType &&
    action.primaryRank <= 11 &&
    rightCnt > 0 &&
    rightCnt <= 10
      ? 1
      : 0;

  // Trick dynamics, Jie Feng & 2v2 Finish-Race Context (180..191)
  f[180] = lastByPartner && partnerCnt === 0 ? 1 : 0;
  f[181] = Math.max(0, 108 - playedCards.length - myCnt) / 81.0;
  f[182] = Math.min(beliefs.latestTrickNumber, 25) / 25.0;
  f[183] = finishOrder.length >= 1 && finishOrder[0] === pSeat ? 1 : 0;
  f[184] = finishOrder.length >= 1 && (finishOrder[0] % 2) !== (seat % 2) ? 1 : 0;
  const relTurns = ((minOpp / 3.0) - after.turns) / 8.0;
  f[185] = relTurns > 1.5 ? 1.5 : relTurns < -1.5 ? -1.5 : relTurns;
  f[186] = partnerCnt > 0 ? (minOpp - partnerCnt) / 27.0 : 0.5;
  const maxOppCnt = rightCnt > leftCnt ? rightCnt : leftCnt;
  f[187] = !isPass && f[73] > 0.5 && (maxOppCnt < 4 || unseenFourThreats === 0) ? 1 : 0;
  f[188] = leftCnt > 0 && leftCnt <= 3 && (partnerCnt === 0 || partnerCnt >= 6) ? 1 : 0;
  f[189] =
    !isPass &&
    !isLeading &&
    lastByLeft &&
    action.bombTier === 0 &&
    rightCnt > 0 &&
    rightCnt === action.cards.length
      ? 1
      : 0;
  const ctrlRatio = after.controlCount / (after.turns > 1 ? after.turns : 1.0);
  f[190] = (ctrlRatio > 2.0 ? 2.0 : ctrlRatio) / 2.0;
  f[191] =
    !isPass && action.bombTier === 0 && action.cards.length >= 2 && after.turns < before.turns
      ? 1
      : 0;

  // --- Block K (192..223): DanZero-v6 Control-Card Retention, Regrouping Quality, Partner Void/Tempo & 2v2 Race ---
  const higherUnseenSum = new Int32Array(17);
  const higherPairPoss = new Uint8Array(17);
  let hAcc = 0;
  let hPair = 0;
  for (let lv = 16; lv >= 2; lv--) {
    higherUnseenSum[lv] = hAcc;
    higherPairPoss[lv] = hPair;
    const u = unseenCounts[lv - 2];
    hAcc += u;
    if (u >= 2) hPair = 1;
  }

  const beforeBoss = countBossGroups(before, higherUnseenSum, higherPairPoss);
  const afterBoss = isPass ? beforeBoss : countBossGroups(after, higherUnseenSum, higherPairPoss);

  f[192] = (myCounts[14] - usedRJ) / 2.0;
  f[193] = (myCounts[13] - usedBJ) / 2.0;
  f[194] = (myCounts[12] - usedLv) / 8.0;
  f[195] = (wildsInHand - wildsUsed) / 2.0;
  f[196] = (myCounts[11] - usedA) / 8.0;
  f[197] = Math.min(afterBoss, 6) / 6.0;
  const bossDelta = (afterBoss - beforeBoss) / 3.0;
  f[198] = bossDelta > 1.0 ? 1.0 : bossDelta < -1.0 ? -1.0 : bossDelta;
  if (after.turns === 0) {
    f[199] = 1.0;
  } else {
    const bossRatio = afterBoss / after.turns;
    f[199] = (bossRatio > 2.0 ? 2.0 : bossRatio) / 2.0;
  }
  f[200] =
    !isPass && action.bombTier === 0 && f[73] > 0.5 && minOpp >= 8 && after.turns >= 4 ? 1 : 0;

  const newLowSingles = after.singlesCount - before.singlesCount;
  f[201] = newLowSingles > 0 ? newLowSingles / 4.0 : 0.0;
  const pairsDelta = (afterShape.ordCounts[1] - beforeShape.ordCounts[1]) / 3.0;
  f[202] = pairsDelta > 1.0 ? 1.0 : pairsDelta < -1.0 ? -1.0 : pairsDelta;
  const fhDelta = (afterShape.ordCounts[3] - beforeShape.ordCounts[3]) / 2.0;
  f[203] = fhDelta > 1.0 ? 1.0 : fhDelta < -1.0 ? -1.0 : fhDelta;
  f[204] =
    (afterShape.ordCounts[1] +
      afterShape.ordCounts[2] +
      afterShape.ordCounts[3] +
      afterShape.ordCounts[4] +
      afterShape.ordCounts[5] +
      afterShape.ordCounts[6]) /
    8.0;
  f[205] =
    !isPass && !exactGroupMatch && action.bombTier === 0 && after.turns >= before.turns ? 1 : 0;
  f[206] = !isPass && afterBomb.bombPower > beforeBomb.bombPower + 1e-4 ? 1 : 0;
  if (!isPass && wildsUsed > 0) {
    if (action.bombTier >= 3) f[207] = 1.0;
    else if (action.bombTier >= 1) f[207] = 0.75;
    else if (action.cards.length >= 5) f[207] = 0.5;
    else f[207] = -0.5;
  }
  const remCnt = remHand.length;
  if (remCnt === 0) {
    f[208] = 1.0;
  } else {
    const cpt = remCnt / (after.turns > 1 ? after.turns : 1);
    f[208] = (cpt > 6.0 ? 6.0 : cpt) / 6.0;
  }
  f[209] = after.turns > 0 ? after.singlesCount / after.turns : 0.0;

  f[210] = beliefs.passedPairRank[pSeat] / 16.0;
  const pFiveMin = Math.min(beliefs.passedFullHouseRank[pSeat], beliefs.passedStraightRank[pSeat]);
  f[211] = pFiveMin / 16.0;
  if (!isPass && action.bombTier === 0) {
    const aLenK = action.cards.length;
    const aPrK = action.primaryRank;
    const rPt = passedRankForType(beliefs, rightOpp, action.type);
    const lPt = passedRankForType(beliefs, leftOpp, action.type);
    const pPt = passedRankForType(beliefs, pSeat, action.type);
    if (isLeading) {
      if (rightCnt > 0 && (rightCnt < aLenK || (rPt < 16 && rPt <= aPrK))) {
        f[212] = 1.0;
      }
      if (partnerCnt > 0 && partnerCnt <= 10 && partnerCnt >= aLenK && aPrK <= 10 && pPt > aPrK) {
        f[213] = 1.0;
      }
    }
    if (rightCnt > 0 || leftCnt > 0) {
      const rWeak = rightCnt === 0 || rightCnt < aLenK || (rPt < 16 && rPt <= aPrK);
      const lWeak = leftCnt === 0 || leftCnt < aLenK || (lPt < 16 && lPt <= aPrK);
      if (rWeak && lWeak) {
        f[216] = 1.0;
      }
    }
  }
  f[214] = Math.min(beliefs.nonPartnerPasses[pSeat], 6) / 6.0;
  f[215] = Math.min(beliefs.playCount[pSeat], 10) / 10.0;
  f[217] =
    isPass &&
    lastByPartner &&
    lastCombo !== null &&
    (lastCombo.primaryRank >= 12 || (partnerCnt > 0 && partnerCnt <= 7))
      ? 1
      : 0;

  f[218] = (myCnt - partnerCnt) / 27.0;
  const myTeamMin = partnerCnt === 0 ? 0 : remCnt < partnerCnt ? remCnt : partnerCnt;
  const oppTeamMin =
    rightCnt === 0 || leftCnt === 0 ? 0 : rightCnt < leftCnt ? rightCnt : leftCnt;
  f[219] = (oppTeamMin - myTeamMin) / 27.0;
  f[220] = (rightCnt + leftCnt - (remCnt + partnerCnt)) / 54.0;
  const pTurnDiff = (after.turns - partnerCnt / 3.0) / 8.0;
  f[221] = pTurnDiff > 1.5 ? 1.5 : pTurnDiff < -1.5 ? -1.5 : pTurnDiff;
  if (rightCnt > 0) {
    const rp = (6.0 - rightCnt) / 5.0;
    f[222] = rp > 1.0 ? 1.0 : rp < 0.0 ? 0.0 : rp;
  }
  if (leftCnt > 0) {
    const lp = (6.0 - leftCnt) / 5.0;
    f[223] = lp > 1.0 ? 1.0 : lp < 0.0 ? 0.0 : lp;
  }

  return f;
}

/**
 * 120-dimensional determinized 4-hand world state encoding (1:1 parity with `extract_oracle_state_features`
 * in `ml/features.py`). Used inside PIMC alpha-beta search ONLY on belief-sampled determinized worlds
 * (never fed true hidden hands at test time).
 * Accepts an optional `out` scratch Float32Array (>= 120) for zero-allocation leaf evaluation.
 */
export function extractWorldStateFeatures(
  ctx: WorldStateContext,
  out?: Float32Array
): Float32Array {
  const o = out ?? new Float32Array(ORACLE_DIM);
  if (out) o.fill(0, 0, ORACLE_DIM);
  const rules = ctx.rules ?? PAGAT_MAIN_RULES;
  const { evalSeat, hands, level, currentTurn, lastCombo, lastComboSeat, finishOrder, partitions } =
    ctx;
  const evalTeam = evalSeat % 2;
  let liveCards = 0;

  for (let k = 0; k < 4; k++) {
    const s = ((evalSeat + k) % 4) as Seat;
    const base = k * 24;
    const h = hands[s];
    const hLen = h.length;
    liveCards += hLen;
    if (hLen > 0) {
      let wilds = 0;
      for (let i = 0; i < hLen; i++) {
        const c = h[i];
        const lv = levelOrderValue(c.rank, level);
        o[base + (lv - 2)] += 0.125;
        if (isWildCard(c, level)) wilds++;
      }
      const p = partitions?.[s] ?? partitionHand(h, level, rules, true);
      const bs = computePartitionBombStats(p);
      o[base + 15] = hLen / 27.0;
      o[base + 16] = 0.0;
      o[base + 17] = wilds / 2.0;
      o[base + 18] = p.turns / 15.0;
      o[base + 19] = p.bombs / 4.0;
      o[base + 20] = bs.bombPower / 8.0;
      o[base + 21] = bs.maxBombTier / 9.0;
      o[base + 22] = p.controlCount / 8.0;
      o[base + 23] = p.strength;
    } else {
      o[base + 16] = 1.0;
      o[base + 23] = 1.0;
    }
  }

  const playedCardsCount = ctx.playedCardsCount ?? Math.max(0, 108 - liveCards);
  const relTurn = (currentTurn - evalSeat + 4) % 4;
  o[96 + relTurn] = 1.0;

  if (lastCombo === null || lastComboSeat === null) {
    o[100] = 1.0;
  } else {
    const relLast = (lastComboSeat - evalSeat + 4) % 4;
    o[101 + relLast] = 1.0;
    const ti = ORDINARY_TYPES.indexOf(lastCombo.type);
    if (ti >= 0) o[105 + ti] = 1.0;
    o[112] = lastCombo.bombTier > 0 ? 1.0 : 0.0;
    o[113] = lastCombo.bombTier / 9.0;
    o[114] = lastCombo.primaryRank / 16.0;
  }

  o[115] = (level - 2) / 12.0;
  o[116] = playedCardsCount / 108.0;
  if (finishOrder.length >= 1) {
    if ((finishOrder[0] % 2) === evalTeam) o[117] = 1.0;
    else o[118] = 1.0;
  }
  if (finishOrder.length >= 2) {
    o[119] = (finishOrder[1] % 2) === evalTeam ? 1.0 : -1.0;
  }

  return o;
}

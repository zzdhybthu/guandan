import {
  Card,
  CardRank,
  Combo,
  ComboType,
  HandPartition,
  LevelRank,
  PAGAT_MAIN_RULES,
  RulesConfig,
} from './types.js';
import {
  formatRank,
  isWildCard,
  levelOrderValue,
  SUIT_SYMBOLS,
  SUITS,
} from './rules.js';
import { BOMB_TIER } from './combinations.js';

const EMPTY_WILD_ASSIGNMENTS: [] = [];

const SEQ_WIN_5_ALL = buildSeqWindows5(false);
const SEQ_WIN_5_HIGH = buildSeqWindows5(true);
const SEQ_WIN_3_ALL = buildSeqWindows3(false);
const SEQ_WIN_3_HIGH = buildSeqWindows3(true);
const SEQ_WIN_2_ALL = buildSeqWindows2(false);
const SEQ_WIN_2_HIGH = buildSeqWindows2(true);

const BOMB_TYPES_BY_SIZE: ComboType[] = [
  'SINGLE', 'SINGLE', 'PAIR', 'TRIPLE',
  'BOMB_4', 'BOMB_5', 'BOMB_6', 'BOMB_7', 'BOMB_8', 'BOMB_9', 'BOMB_10',
];

function suitIndex(s: string): number {
  if (s === 'S') return 0;
  if (s === 'H') return 1;
  if (s === 'D') return 2;
  if (s === 'C') return 3;
  return -1;
}

/**
 * Fast, deterministic Hand Decomposition & Wildcard Optimizer for Guan Dan.
 * Evaluates structured ways to group a hand into minimal turns while preserving bombs,
 * straight flushes, plates, tubes, straights, and full houses.
 * Designed to match `ml/features.py` 1:1 so TypeScript and Python produce identical features.
 */
export function partitionHand(
  hand: Card[],
  level: LevelRank,
  rules: RulesConfig = PAGAT_MAIN_RULES,
  skipLabels = false
): HandPartition {
  if (hand.length === 0) {
    return {
      groups: [],
      turns: 0,
      bombs: 0,
      controlCount: 0,
      singlesCount: 0,
      score: 10,
      strength: 1,
    };
  }

  const wilds: Card[] = [];
  const naturals: Card[] = [];
  const rankCnt = new Int8Array(17);
  const suitCnt = new Int8Array(4);

  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    if (isWildCard(c, level)) {
      wilds.push(c);
    } else {
      naturals.push(c);
      rankCnt[c.rank]++;
      if (c.rank <= 14) {
        const si = suitIndex(c.suit);
        if (si >= 0) suitCnt[si]++;
      }
    }
  }

  let hasNat4 = false;
  let hasNat3Plus = false;
  for (let r = 2; r <= 14; r++) {
    const cnt = rankCnt[r];
    if (cnt >= 4) {
      hasNat4 = true;
      hasNat3Plus = true;
    } else if (cnt === 3) {
      hasNat3Plus = true;
    }
  }
  const wLen = wilds.length;
  const maxSFNeed = wLen > 0 ? 4 : 5;
  const hasPotentialSF =
    suitCnt[0] >= maxSFNeed ||
    suitCnt[1] >= maxSFNeed ||
    suitCnt[2] >= maxSFNeed ||
    suitCnt[3] >= maxSFNeed;

  // Variant 0: Extract Bombs & Straight Flushes first
  let best = decomposeStrategy(naturals, wilds, level, rules, 'bombs_first', skipLabels);

  // Variant 1: Extract Straight Flushes first (only differs when BOTH natural 4+ bomb AND potential SF exist!)
  if (hasNat4 && hasPotentialSF) {
    const sfCand = decomposeStrategy(naturals, wilds, level, rules, 'sf_first', skipLabels);
    if (sfCand.score > best.score) best = sfCand;
  }

  // Variant 2: Wild bomb boost (only differs when wilds exist AND either natural 3+ rank exists or potential SF exists)
  if (wLen > 0 && (hasNat3Plus || hasPotentialSF)) {
    const wbCand = decomposeStrategy(naturals, wilds, level, rules, 'wild_bomb_boost', skipLabels);
    if (wbCand.score > best.score) best = wbCand;
  }

  return best;
}

function decomposeStrategy(
  initNaturals: Card[],
  initWilds: Card[],
  level: LevelRank,
  rules: RulesConfig,
  mode: 'bombs_first' | 'sf_first' | 'wild_bomb_boost',
  skipLabels: boolean
): HandPartition {
  let rem = initNaturals.slice();
  let remWilds = initWilds.slice();
  const groups: Combo[] = [];

  const removeCards = (used: Card[]) => {
    const uLen = used.length;
    const nextRem: Card[] = [];
    for (let i = 0; i < rem.length; i++) {
      const c = rem[i];
      let hit = false;
      for (let j = 0; j < uLen; j++) {
        if (used[j].id === c.id) {
          hit = true;
          break;
        }
      }
      if (!hit) nextRem.push(c);
    }
    rem = nextRem;
    if (remWilds.length > 0) {
      const nextW: Card[] = [];
      for (let i = 0; i < remWilds.length; i++) {
        const c = remWilds[i];
        let hit = false;
        for (let j = 0; j < uLen; j++) {
          if (used[j].id === c.id) {
            hit = true;
            break;
          }
        }
        if (!hit) nextW.push(c);
      }
      remWilds = nextW;
    }
  };

  // 1. Four-Joker Bomb (always extract!)
  if (rem.length >= 4) {
    let bj0: Card | null = null;
    let bj1: Card | null = null;
    let rj0: Card | null = null;
    let rj1: Card | null = null;
    for (let i = 0; i < rem.length; i++) {
      const c = rem[i];
      if (c.rank === 15) {
        if (!bj0) bj0 = c;
        else if (!bj1) bj1 = c;
      } else if (c.rank === 16) {
        if (!rj0) rj0 = c;
        else if (!rj1) rj1 = c;
      }
    }
    if (bj0 && bj1 && rj0 && rj1) {
      const cards = [bj0, bj1, rj0, rj1];
      groups.push({
        type: 'FOUR_JOKERS',
        cards,
        primaryRank: 16,
        declaredRank: 16,
        bombTier: BOMB_TIER.FOUR_JOKERS,
        wildAssignments: EMPTY_WILD_ASSIGNMENTS,
        label: skipLabels ? '' : 'Four-Joker Bomb',
      });
      removeCards(cards);
    }
  }

  // Helper: extract Straight Flushes (exact 5 natural or 4 natural + 1 wild)
  const extractStraightFlushes = (allowWild: boolean) => {
    if (rem.length + (allowWild ? remWilds.length : 0) < 5) return;
    const windows = rules.acesHighOnly ? SEQ_WIN_5_HIGH : SEQ_WIN_5_ALL;
    const suitCards: (Card | null)[][] = [
      new Array(15).fill(null),
      new Array(15).fill(null),
      new Array(15).fill(null),
      new Array(15).fill(null),
    ];
    let found = true;
    while (found) {
      found = false;
      const minNat = allowWild && remWilds.length >= 1 ? 4 : 5;
      if (rem.length < minNat) break;

      const sCnt0 = [0, 0, 0, 0];
      for (let i = 0; i < rem.length; i++) {
        const c = rem[i];
        if (c.rank <= 14) {
          const si = suitIndex(c.suit);
          if (si >= 0) sCnt0[si]++;
        }
      }

      for (let si = 0; si < 4; si++) {
        if (sCnt0[si] < minNat) continue;
        const suit = SUITS[si];
        const byR = suitCards[si];
        for (let r = 2; r <= 14; r++) byR[r] = null;
        for (let i = 0; i < rem.length; i++) {
          const c = rem[i];
          if (c.suit === suit && c.rank <= 14 && byR[c.rank] === null) {
            byR[c.rank] = c;
          }
        }
        for (let wi = windows.length - 1; wi >= 0; wi--) {
          const win = windows[wi];
          let missCount = 0;
          let missRank: CardRank = 2;
          for (let k = 0; k < 5; k++) {
            const r = win.ranks[k];
            if (byR[r] === null) {
              missCount++;
              missRank = r;
              if (missCount > 1) break;
            }
          }
          if (missCount === 0 || (allowWild && missCount === 1 && remWilds.length >= 1)) {
            const allCards: Card[] = [];
            for (let k = 0; k < 5; k++) {
              const c = byR[win.ranks[k]];
              if (c !== null) allCards.push(c);
            }
            let wa: { cardId: number; asRank: CardRank; asSuit?: typeof suit }[] = EMPTY_WILD_ASSIGNMENTS;
            if (missCount === 1) {
              const w = remWilds[0];
              allCards.push(w);
              if (!skipLabels) {
                wa = [{ cardId: w.id, asRank: missRank, asSuit: suit }];
              }
            }
            const low = skipLabels ? '' : win.topRank === 5 ? 'A' : formatRank(win.topRank - 4);
            groups.push({
              type: 'STRAIGHT_FLUSH',
              cards: allCards,
              primaryRank: win.topRank,
              declaredRank: win.topRank,
              flushSuit: suit,
              bombTier: BOMB_TIER.STRAIGHT_FLUSH,
              wildAssignments: wa,
              label: skipLabels ? '' : `Straight Flush ${low}–${formatRank(win.topRank)}${SUIT_SYMBOLS[suit]}`,
            });
            removeCards(allCards);
            found = true;
            break;
          }
        }
        if (found) break;
      }
    }
  };

  // Helper: extract N-of-a-kind natural bombs (4..8)
  const extractNaturalBombs = () => {
    if (rem.length < 4) return;
    const byRank = groupByRankFast(rem);
    const bombRanks: CardRank[] = [];
    for (let r = 2 as CardRank; r <= 14; r = (r + 1) as CardRank) {
      const list = byRank[r];
      if (list !== null && list.length >= 4) bombRanks.push(r);
    }
    if (bombRanks.length === 0) return;
    if (bombRanks.length > 1) {
      bombRanks.sort((a, b) => levelOrderValue(b, level) - levelOrderValue(a, level));
    }
    for (let i = 0; i < bombRanks.length; i++) {
      const r = bombRanks[i];
      const list = byRank[r]!;
      const sz = Math.min(list.length, rules.maxBombSize);
      const cards = list.length === sz ? list : list.slice(0, sz);
      const bType = BOMB_TYPES_BY_SIZE[sz];
      groups.push({
        type: bType,
        cards,
        primaryRank: levelOrderValue(r, level),
        declaredRank: r,
        bombTier: BOMB_TIER[bType],
        wildAssignments: EMPTY_WILD_ASSIGNMENTS,
        label: skipLabels ? '' : `${sz}-Bomb of ${formatRank(r)}s`,
      });
      removeCards(cards);
    }
  };

  if (mode === 'sf_first') {
    extractStraightFlushes(true);
    extractNaturalBombs();
  } else if (mode === 'wild_bomb_boost') {
    extractStraightFlushes(false);
    if (remWilds.length > 0 && rem.length >= 3) {
      const byRank = groupByRankFast(rem);
      const candidates3Plus: [CardRank, Card[]][] = [];
      for (let r = 2 as CardRank; r <= 14; r = (r + 1) as CardRank) {
        const arr = byRank[r];
        if (arr !== null && arr.length >= 3) candidates3Plus.push([r, arr]);
      }
      if (candidates3Plus.length > 1) {
        candidates3Plus.sort(
          (a, b) =>
            b[1].length - a[1].length ||
            levelOrderValue(b[0], level) - levelOrderValue(a[0], level)
        );
      }
      for (let i = 0; i < candidates3Plus.length; i++) {
        const [r, arr] = candidates3Plus[i];
        if (remWilds.length > 0 && arr.length + remWilds.length <= rules.maxBombSize) {
          const useW = arr.length === 3 ? 1 : remWilds.length;
          const usedWilds = remWilds.slice(0, useW);
          const cards = arr.concat(usedWilds);
          const sz = cards.length;
          if (sz >= 4) {
            const bType = BOMB_TYPES_BY_SIZE[sz];
            groups.push({
              type: bType,
              cards,
              primaryRank: levelOrderValue(r, level),
              declaredRank: r,
              bombTier: BOMB_TIER[bType],
              wildAssignments: skipLabels
                ? EMPTY_WILD_ASSIGNMENTS
                : usedWilds.map((w) => ({ cardId: w.id, asRank: r })),
              label: skipLabels ? '' : `${sz}-Bomb of ${formatRank(r)}s`,
            });
            removeCards(cards);
          }
        }
      }
    }
    extractNaturalBombs();
    extractStraightFlushes(true);
  } else {
    extractNaturalBombs();
    extractStraightFlushes(true);
  }

  let byRank = groupByRankFast(rem);

  // 3. Extract Natural Plates (2 consecutive triples)
  if (rem.length >= 6) {
    const windows = rules.acesHighOnly ? SEQ_WIN_2_HIGH : SEQ_WIN_2_ALL;
    let found = true;
    while (found && rem.length >= 6) {
      found = false;
      let tripleCnt = 0;
      for (let r = 2; r <= 14; r++) {
        const a = byRank[r];
        if (a !== null && a.length === 3) tripleCnt++;
      }
      if (tripleCnt < 2) break;
      for (let wi = 0; wi < windows.length; wi++) {
        const win = windows[wi];
        const a1 = byRank[win.ranks[0]];
        const a2 = byRank[win.ranks[1]];
        if (a1 !== null && a1.length === 3 && a2 !== null && a2.length === 3) {
          const cards = a1.concat(a2);
          const low = skipLabels ? '' : win.topRank === 2 ? 'A' : formatRank(win.topRank - 1);
          groups.push({
            type: 'PLATE',
            cards,
            primaryRank: win.topRank,
            declaredRank: win.topRank,
            bombTier: 0,
            wildAssignments: EMPTY_WILD_ASSIGNMENTS,
            label: skipLabels ? '' : `Plate ${low}–${formatRank(win.topRank)}`,
          });
          removeCards(cards);
          byRank = groupByRankFast(rem);
          found = true;
          break;
        }
      }
    }
  }

  // 4. Extract Natural Tubes (3 consecutive pairs)
  if (rem.length >= 6) {
    const windows = rules.acesHighOnly ? SEQ_WIN_3_HIGH : SEQ_WIN_3_ALL;
    let found = true;
    while (found && rem.length >= 6) {
      found = false;
      let pairCnt = 0;
      for (let r = 2; r <= 14; r++) {
        const a = byRank[r];
        if (a !== null && a.length === 2) pairCnt++;
      }
      if (pairCnt < 3) break;
      for (let wi = 0; wi < windows.length; wi++) {
        const win = windows[wi];
        const a1 = byRank[win.ranks[0]];
        const a2 = byRank[win.ranks[1]];
        const a3 = byRank[win.ranks[2]];
        if (
          a1 !== null && a1.length === 2 &&
          a2 !== null && a2.length === 2 &&
          a3 !== null && a3.length === 2
        ) {
          const cards = a1.concat(a2, a3);
          const low = skipLabels ? '' : win.topRank === 3 ? 'A' : formatRank(win.topRank - 2);
          groups.push({
            type: 'TUBE',
            cards,
            primaryRank: win.topRank,
            declaredRank: win.topRank,
            bombTier: 0,
            wildAssignments: EMPTY_WILD_ASSIGNMENTS,
            label: skipLabels ? '' : `Tube ${low}–${formatRank(win.topRank)}`,
          });
          removeCards(cards);
          byRank = groupByRankFast(rem);
          found = true;
          break;
        }
      }
    }
  }

  // 5. Extract Natural Straights (prefer consuming singles/dangling cards, avoid breaking triples)
  if (rem.length >= 5) {
    const windows = rules.acesHighOnly ? SEQ_WIN_5_HIGH : SEQ_WIN_5_ALL;
    let found = true;
    while (found && rem.length >= 5) {
      found = false;
      let distinctNat = 0;
      for (let r = 2; r <= 14; r++) {
        if (byRank[r] !== null) distinctNat++;
      }
      if (distinctNat < 5) break;

      let bestWinIdx = -1;
      let bestSingleScore = -1e9;
      for (let wi = 0; wi < windows.length; wi++) {
        const win = windows[wi];
        let ok = true;
        let singleScore = 0;
        for (let k = 0; k < 5; k++) {
          const arr = byRank[win.ranks[k]];
          if (arr === null) {
            ok = false;
            break;
          }
          const cnt = arr.length;
          if (cnt === 1) singleScore += 3;
          else if (cnt === 2) singleScore += 0.5;
          else singleScore -= 2;
        }
        if (ok && singleScore >= 4 && singleScore > bestSingleScore) {
          bestSingleScore = singleScore;
          bestWinIdx = wi;
        }
      }
      if (bestWinIdx >= 0) {
        const bestWin = windows[bestWinIdx];
        const cards = [
          byRank[bestWin.ranks[0]]![0],
          byRank[bestWin.ranks[1]]![0],
          byRank[bestWin.ranks[2]]![0],
          byRank[bestWin.ranks[3]]![0],
          byRank[bestWin.ranks[4]]![0],
        ];
        const s0 = cards[0].suit;
        const isSF =
          cards[1].suit === s0 &&
          cards[2].suit === s0 &&
          cards[3].suit === s0 &&
          cards[4].suit === s0;
        const low = skipLabels ? '' : bestWin.topRank === 5 ? 'A' : formatRank(bestWin.topRank - 4);
        groups.push({
          type: isSF ? 'STRAIGHT_FLUSH' : 'STRAIGHT',
          cards,
          primaryRank: bestWin.topRank,
          declaredRank: bestWin.topRank,
          flushSuit: isSF ? s0 : undefined,
          bombTier: isSF ? BOMB_TIER.STRAIGHT_FLUSH : 0,
          wildAssignments: EMPTY_WILD_ASSIGNMENTS,
          label: skipLabels
            ? ''
            : isSF
            ? `Straight Flush ${low}–${formatRank(bestWin.topRank)}${SUIT_SYMBOLS[s0]}`
            : `Straight ${low}–${formatRank(bestWin.topRank)}`,
        });
        removeCards(cards);
        byRank = groupByRankFast(rem);
        found = true;
      }
    }
  }

  // 6. Use any remaining wild cards to eliminate high-value gaps (make 4-bomb from triple)
  if (remWilds.length > 0 && rem.length >= 3) {
    const triplesW: [CardRank, Card[]][] = [];
    for (let r = 2 as CardRank; r <= 14; r = (r + 1) as CardRank) {
      const arr = byRank[r];
      if (arr !== null && arr.length === 3) triplesW.push([r, arr]);
    }
    if (triplesW.length > 0) {
      if (triplesW.length > 1) {
        triplesW.sort((a, b) => levelOrderValue(b[0], level) - levelOrderValue(a[0], level));
      }
      for (let i = 0; i < triplesW.length; i++) {
        if (remWilds.length === 0) break;
        const [r, arr] = triplesW[i];
        const w = remWilds[0];
        const cards = arr.concat([w]);
        groups.push({
          type: 'BOMB_4',
          cards,
          primaryRank: levelOrderValue(r, level),
          declaredRank: r,
          bombTier: BOMB_TIER.BOMB_4,
          wildAssignments: skipLabels ? EMPTY_WILD_ASSIGNMENTS : [{ cardId: w.id, asRank: r }],
          label: skipLabels ? '' : `4-Bomb of ${formatRank(r)}s`,
        });
        removeCards(cards);
      }
      byRank = groupByRankFast(rem);
    }
  }

  // 7. Pair up Triples + low Pairs into Full Houses, then remaining Triples, Pairs, Singles
  const triples: CardRank[] = [];
  const pairs: CardRank[] = [];
  const singles: CardRank[] = [];

  for (let r = 2 as CardRank; r <= 16; r = (r + 1) as CardRank) {
    const arr = byRank[r];
    if (arr === null) continue;
    const len = arr.length;
    if (len === 3 && r <= 14) triples.push(r);
    else if (len === 2) pairs.push(r);
    else if (len === 1) singles.push(r);
    else if (len >= 4 && r <= 14) {
      const sz = Math.min(len, rules.maxBombSize);
      const bType = BOMB_TYPES_BY_SIZE[sz];
      groups.push({
        type: bType,
        cards: len === sz ? arr : arr.slice(0, sz),
        primaryRank: levelOrderValue(r, level),
        declaredRank: r,
        bombTier: BOMB_TIER[bType],
        wildAssignments: EMPTY_WILD_ASSIGNMENTS,
        label: skipLabels ? '' : `${sz}-Bomb of ${formatRank(r)}s`,
      });
    }
  }

  // If 2 wilds left -> pair of level cards; if 1 wild left -> pair with highest non-joker single (or keep as level single)
  if (remWilds.length === 2) {
    groups.push({
      type: 'PAIR',
      cards: [remWilds[0], remWilds[1]],
      primaryRank: levelOrderValue(level, level),
      declaredRank: level,
      bombTier: 0,
      wildAssignments: skipLabels
        ? EMPTY_WILD_ASSIGNMENTS
        : remWilds.map((w) => ({ cardId: w.id, asRank: level })),
      label: skipLabels ? '' : `Pair ${formatRank(level)}${formatRank(level)}`,
    });
    remWilds = [];
  } else if (remWilds.length === 1) {
    let bestSingleIdx = -1;
    let bestSingleLv = 10; // must be >= 11
    for (let i = 0; i < singles.length; i++) {
      const sr = singles[i];
      if (sr <= 14) {
        const lv = levelOrderValue(sr, level);
        if (lv > bestSingleLv) {
          bestSingleLv = lv;
          bestSingleIdx = i;
        }
      }
    }
    if (bestSingleIdx >= 0) {
      const r = singles[bestSingleIdx];
      singles.splice(bestSingleIdx, 1);
      const card = byRank[r]![0];
      groups.push({
        type: 'PAIR',
        cards: [card, remWilds[0]],
        primaryRank: bestSingleLv,
        declaredRank: r,
        bombTier: 0,
        wildAssignments: skipLabels ? EMPTY_WILD_ASSIGNMENTS : [{ cardId: remWilds[0].id, asRank: r }],
        label: skipLabels ? '' : `Pair ${formatRank(r)}${formatRank(r)}`,
      });
      remWilds = [];
    } else {
      groups.push({
        type: 'SINGLE',
        cards: [remWilds[0]],
        primaryRank: levelOrderValue(level, level),
        declaredRank: level,
        bombTier: 0,
        wildAssignments: EMPTY_WILD_ASSIGNMENTS,
        label: skipLabels ? '' : `Single ${formatRank(level)} (Wild)`,
      });
      remWilds = [];
    }
  }

  if (triples.length > 1) {
    triples.sort((a, b) => levelOrderValue(b, level) - levelOrderValue(a, level));
  }
  if (pairs.length > 1) {
    pairs.sort((a, b) => levelOrderValue(a, level) - levelOrderValue(b, level));
  }

  const usedPairFlag = new Uint8Array(pairs.length);
  for (let ti = 0; ti < triples.length; ti++) {
    const tr = triples[ti];
    let attachIdx = -1;
    for (let pi = 0; pi < pairs.length; pi++) {
      if (!usedPairFlag[pi] && levelOrderValue(pairs[pi], level) <= 12) {
        attachIdx = pi;
        break;
      }
    }
    if (attachIdx >= 0) {
      usedPairFlag[attachIdx] = 1;
      const attachable = pairs[attachIdx];
      const cards = byRank[tr]!.concat(byRank[attachable]!);
      groups.push({
        type: 'FULL_HOUSE',
        cards,
        primaryRank: levelOrderValue(tr, level),
        declaredRank: tr,
        secondaryRank: attachable,
        bombTier: 0,
        wildAssignments: EMPTY_WILD_ASSIGNMENTS,
        label: skipLabels ? '' : `Full House ${formatRank(tr)}s over ${formatRank(attachable)}s`,
      });
    } else {
      const cards = byRank[tr]!;
      groups.push({
        type: 'TRIPLE',
        cards,
        primaryRank: levelOrderValue(tr, level),
        declaredRank: tr,
        bombTier: 0,
        wildAssignments: EMPTY_WILD_ASSIGNMENTS,
        label: skipLabels ? '' : `Triple ${formatRank(tr)}${formatRank(tr)}${formatRank(tr)}`,
      });
    }
  }

  for (let pi = 0; pi < pairs.length; pi++) {
    if (usedPairFlag[pi]) continue;
    const pr = pairs[pi];
    const cards = byRank[pr]!;
    groups.push({
      type: 'PAIR',
      cards,
      primaryRank: levelOrderValue(pr, level),
      declaredRank: pr,
      bombTier: 0,
      wildAssignments: EMPTY_WILD_ASSIGNMENTS,
      label: skipLabels ? '' : `Pair ${formatRank(pr)}${formatRank(pr)}`,
    });
  }

  if (singles.length > 1) {
    singles.sort((a, b) => levelOrderValue(b, level) - levelOrderValue(a, level));
  }
  for (let si = 0; si < singles.length; si++) {
    const sr = singles[si];
    const cards = byRank[sr]!;
    groups.push({
      type: 'SINGLE',
      cards,
      primaryRank: levelOrderValue(sr, level),
      declaredRank: sr,
      bombTier: 0,
      wildAssignments: EMPTY_WILD_ASSIGNMENTS,
      label: skipLabels ? '' : `Single ${formatRank(sr)}`,
    });
  }

  return scorePartition(groups);
}

function scorePartition(groups: Combo[]): HandPartition {
  const turns = groups.length;
  let bombs = 0;
  let bombPower = 0;
  let controlCount = 0;
  let singlesCount = 0;

  for (let i = 0; i < turns; i++) {
    const g = groups[i];
    if (g.bombTier > 0) {
      bombs++;
      bombPower += 2.2 + g.bombTier * 0.65;
      controlCount++;
    } else if (g.type === 'SINGLE') {
      if (g.primaryRank >= 14) controlCount++;
      else if (g.primaryRank === 13) controlCount += 0.5;
      if (g.primaryRank <= 10) singlesCount++;
    } else if (g.type === 'PAIR') {
      if (g.primaryRank >= 14) controlCount++;
      else if (g.primaryRank === 13) controlCount += 0.5;
    } else if (g.type === 'TRIPLE' || g.type === 'FULL_HOUSE') {
      if (g.primaryRank >= 13) controlCount++;
    } else if (g.type === 'STRAIGHT' || g.type === 'TUBE' || g.type === 'PLATE') {
      if (g.primaryRank >= 13) controlCount += 0.7;
    }
  }

  const score =
    12.0 - turns * 1.15 + bombPower + controlCount * 0.85 - singlesCount * 0.45;
  const strength = 1 / (1 + Math.exp(-(score - 2.5) / 3.5));

  return {
    groups,
    turns,
    bombs,
    controlCount: Math.round(controlCount * 10) / 10,
    singlesCount,
    score: Math.round(score * 1000) / 1000,
    strength: Math.round(strength * 10000) / 10000,
  };
}

function groupByRankFast(cards: Card[]): (Card[] | null)[] {
  const buckets: (Card[] | null)[] = [
    null, null, null, null, null, null, null, null, null,
    null, null, null, null, null, null, null, null,
  ];
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    const arr = buckets[c.rank];
    if (arr !== null) arr.push(c);
    else buckets[c.rank] = [c];
  }
  return buckets;
}

function buildSeqWindows5(acesHighOnly: boolean) {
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

function buildSeqWindows3(acesHighOnly: boolean) {
  const out: { ranks: CardRank[]; topRank: number }[] = [];
  if (!acesHighOnly) out.push({ ranks: [14, 2, 3], topRank: 3 });
  for (let s = 2; s <= 12; s++) {
    out.push({
      ranks: [s, s + 1, s + 2] as CardRank[],
      topRank: s + 2,
    });
  }
  return out;
}

function buildSeqWindows2(acesHighOnly: boolean) {
  const out: { ranks: CardRank[]; topRank: number }[] = [];
  if (!acesHighOnly) out.push({ ranks: [14, 2], topRank: 2 });
  for (let s = 2; s <= 13; s++) {
    out.push({
      ranks: [s, s + 1] as CardRank[],
      topRank: s + 1,
    });
  }
  return out;
}

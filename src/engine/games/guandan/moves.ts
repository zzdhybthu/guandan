import { Card, Rank, Suit } from '../../core/types';
import { GameMove } from '../../core/registry';
import { GuandanCombo, GuandanState } from './types';
import {
  analyzeGuandanCombo,
  canGuandanBeat,
  getEligibleReturnCards,
  getEligibleTributeCards,
  getGuandanRankStrength,
  isGuandanWildcard,
  NATURAL_SUITS,
  PLATE_WINDOWS,
  STRAIGHT_WINDOWS,
  TUBE_WINDOWS,
} from './rules';

/**
 * Generates tactically complete legal candidate combos from a hand for Guandan.
 * - Deduplicates identical rank/type combos (e.g., playing ♠7 vs ♣7 as single when both are equivalent)
 * - Properly handles 0, 1, or 2 逢人配 wildcards to form Bombs, Straight Flushes, Tubes, Plates, Full Houses, Straights, Triples, Pairs!
 * - Keeps branching factor crisp for deep N-step Alpha-Beta search.
 */
export function generateGuandanCombos(
  hand: readonly Card[],
  level: Rank,
  target: GuandanCombo | null,
): GuandanCombo[] {
  const wilds = hand.filter((c) => isGuandanWildcard(c, level));
  const normals = hand.filter((c) => !isGuandanWildcard(c, level));
  const wMax = wilds.length;

  const byRank = new Map<Rank, Card[]>();
  for (const c of normals) {
    const arr = byRank.get(c.rank) ?? [];
    arr.push(c);
    byRank.set(c.rank, arr);
  }

  const combos: GuandanCombo[] = [];
  const seen = new Set<string>();

  const tryAdd = (cards: Card[], preferredKey?: string) => {
    const parsed = analyzeGuandanCombo(cards, level);
    for (const combo of parsed) {
      if (preferredKey && combo.interpretationKey !== preferredKey) continue;
      if (!canGuandanBeat(combo, target)) continue;
      // Dedup by exact interpretationKey + wildUsedCount so distinct Full House kickers
      // and distinct Straight Flush suits are NEVER collapsed!
      const wUsed = cards.filter((c) => isGuandanWildcard(c, level)).length;
      const sig = `${combo.interpretationKey}:${wUsed}`;
      if (!seen.has(sig)) {
        seen.add(sig);
        combos.push(combo);
      }
    }
  };

  const wantNormalType = target && target.bombPower === 0 ? target.type : null;
  const needAllNormalTypes = target === null;

  // Helper to pick non-wildcard cards of rank r
  const pickRank = (r: Rank, count: number): Card[] | null => {
    const arr = byRank.get(r);
    if (!arr || arr.length < count) return null;
    return arr.slice(0, count);
  };

  // 1. SINGLES
  if (needAllNormalTypes || wantNormalType === 'single') {
    for (const [r, arr] of byRank.entries()) {
      tryAdd([arr[0]]);
    }
    if (wMax > 0) {
      tryAdd([wilds[0]]);
    }
  }

  // 2. PAIRS
  if (needAllNormalTypes || wantNormalType === 'pair') {
    for (const [r, arr] of byRank.entries()) {
      if (arr.length >= 2) {
        tryAdd(arr.slice(0, 2));
      } else if (arr.length === 1 && wMax >= 1 && r < 15) {
        tryAdd([arr[0], wilds[0]]);
      }
    }
    if (wMax >= 2) {
      tryAdd([wilds[0], wilds[1]]);
    }
  }

  // 3. TRIPLES
  if (needAllNormalTypes || wantNormalType === 'triple') {
    for (const [r, arr] of byRank.entries()) {
      if (r >= 15) continue;
      if (arr.length >= 3) {
        tryAdd(arr.slice(0, 3));
      } else if (arr.length === 2 && wMax >= 1) {
        tryAdd([arr[0], arr[1], wilds[0]]);
      } else if (arr.length === 1 && wMax >= 2) {
        tryAdd([arr[0], wilds[0], wilds[1]]);
      }
    }
  }

  // 4. FULL HOUSE (三带二)
  if (needAllNormalTypes || wantNormalType === 'full_house') {
    // Collect candidate triples (rank, cards, wildsUsed)
    const triples: { r: Rank; cards: Card[]; wUsed: number }[] = [];
    const pairs: { r: Rank; cards: Card[]; wUsed: number }[] = [];

    for (const [r, arr] of byRank.entries()) {
      if (r < 15) {
        if (arr.length >= 3) triples.push({ r, cards: arr.slice(0, 3), wUsed: 0 });
        else if (arr.length === 2 && wMax >= 1) triples.push({ r, cards: [arr[0], arr[1], wilds[0]], wUsed: 1 });
        else if (arr.length === 1 && wMax >= 2) triples.push({ r, cards: [arr[0], wilds[0], wilds[1]], wUsed: 2 });
      }
      if (arr.length >= 2) pairs.push({ r, cards: arr.slice(0, 2), wUsed: 0 });
      else if (arr.length === 1 && wMax >= 1 && r < 15) {
        pairs.push({ r, cards: [arr[0], wilds[wMax - 1]], wUsed: 1 });
      }
    }

    // Sort kicker pairs: pure natural non-bomb pairs first (cnt === 2), then non-bomb, then wild-formed, lowest strength first!
    pairs.sort((a, b) => {
      const aCnt = byRank.get(a.r)?.length ?? 0;
      const bCnt = byRank.get(b.r)?.length ?? 0;
      const aPen = (a.wUsed > 0 ? 40 : 0) + (aCnt >= 4 ? 30 : aCnt === 3 ? 10 : 0);
      const bPen = (b.wUsed > 0 ? 40 : 0) + (bCnt >= 4 ? 30 : bCnt === 3 ? 10 : 0);
      if (aPen !== bPen) return aPen - bPen;
      return getGuandanRankStrength(a.r, level) - getGuandanRankStrength(b.r, level);
    });

    for (const tr of triples) {
      let attached = 0;
      for (const pr of pairs) {
        if (pr.r === tr.r) continue;
        if (tr.wUsed + pr.wUsed > wMax) continue;
        // Avoid using the same wildcard twice
        const wildSlice = wilds.slice(0, tr.wUsed + pr.wUsed);
        const normalCards = [
          ...tr.cards.filter((c) => !isGuandanWildcard(c, level)),
          ...pr.cards.filter((c) => !isGuandanWildcard(c, level)),
        ];
        const totalCards = normalCards.length + wildSlice.length;
        const finishesHand = totalCards === hand.length;
        if (attached < 5 || finishesHand) {
          tryAdd([...normalCards, ...wildSlice], `fh:${tr.r}:${pr.r}`);
          attached++;
        }
      }
    }
  }

  // 5. STRAIGHTS (顺子, 5 consecutive)
  if (needAllNormalTypes || wantNormalType === 'straight') {
    for (const win of STRAIGHT_WINDOWS) {
      const picked: Card[] = [];
      let missing = 0;
      for (const r of win.ranks) {
        const arr = byRank.get(r);
        if (arr && arr.length > 0) {
          picked.push(arr[0]);
        } else {
          missing++;
        }
      }
      if (missing <= wMax) {
        const cards = [...picked, ...wilds.slice(0, missing)];
        tryAdd(cards, `st:${win.high}`);
      }
    }
  }

  // 6. PLATES (三连对 / 木板)
  if (needAllNormalTypes || wantNormalType === 'plate') {
    for (const win of PLATE_WINDOWS) {
      const picked: Card[] = [];
      let missing = 0;
      for (const r of win.ranks) {
        const arr = byRank.get(r);
        const take = Math.min(2, arr?.length ?? 0);
        if (arr && take > 0) picked.push(...arr.slice(0, take));
        missing += 2 - take;
      }
      if (missing <= wMax) {
        tryAdd([...picked, ...wilds.slice(0, missing)], `plate:${win.high}`);
      }
    }
  }

  // 7. TUBES (钢板 / 三同连张)
  if (needAllNormalTypes || wantNormalType === 'tube') {
    for (const win of TUBE_WINDOWS) {
      const picked: Card[] = [];
      let missing = 0;
      for (const r of win.ranks) {
        const arr = byRank.get(r);
        const take = Math.min(3, arr?.length ?? 0);
        if (arr && take > 0) picked.push(...arr.slice(0, take));
        missing += 3 - take;
      }
      if (missing <= wMax) {
        tryAdd([...picked, ...wilds.slice(0, missing)], `tube:${win.high}`);
      }
    }
  }

  // 8. BOMBS (4..10 of a kind) — always legal to beat lower hands or lead
  for (const [r, arr] of byRank.entries()) {
    if (r >= 15) continue;
    const maxLen = arr.length + wMax;
    if (maxLen < 4) continue;
    for (let len = 4; len <= maxLen; len++) {
      const useNatural = Math.min(arr.length, len);
      const useWild = len - useNatural;
      if (useWild > wMax) continue;
      tryAdd([...arr.slice(0, useNatural), ...wilds.slice(0, useWild)], `bomb:${len}:${r}`);
    }
  }

  // 9. STRAIGHT FLUSHES (同花顺) — bombPower 5.5
  const bySuitRank = new Map<string, Card>();
  for (const c of normals) {
    if (c.suit !== 'joker') {
      const key = `${c.suit}:${c.rank}`;
      if (!bySuitRank.has(key)) bySuitRank.set(key, c);
    }
  }
  for (const suit of NATURAL_SUITS) {
    for (const win of STRAIGHT_WINDOWS) {
      const picked: Card[] = [];
      let missing = 0;
      for (const r of win.ranks) {
        const c = bySuitRank.get(`${suit}:${r}`);
        if (c) picked.push(c);
        else missing++;
      }
      if (missing <= wMax && picked.length >= 3) {
        tryAdd([...picked, ...wilds.slice(0, missing)], `sf:${suit}:${win.high}`);
      }
    }
  }

  // 10. FOUR KINGS (天王炸)
  const sj = pickRank(15, 2);
  const bj = pickRank(16, 2);
  if (sj && bj) {
    tryAdd([...sj, ...bj], 'four_kings');
  }

  return combos;
}

/**
 * Structurally-aware O(n) hand evaluator for Guandan:
 * Explicitly decomposes Four Kings, Straight Flushes, Bombs (4..10), Tubes (钢板),
 * Plates (木板), Straights (顺子), Triples/Full Houses, Pairs, and Singles so AI
 * values intact multi-card structures and avoids needlessly tearing apart straights/plates/tubes!
 */
export function evaluateGuandanHand(hand: readonly Card[], level: Rank): number {
  if (hand.length === 0) return 210; // Finished!

  let wilds = 0;
  let sj = 0;
  let bj = 0;
  const counts = new Map<Rank, number>();
  const suitRankCounts = new Map<Suit, Map<Rank, number>>();

  for (const c of hand) {
    if (isGuandanWildcard(c, level)) {
      wilds++;
    } else if (c.rank === 15) {
      sj++;
    } else if (c.rank === 16) {
      bj++;
    } else {
      counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
      if (c.suit !== 'joker') {
        let rm = suitRankCounts.get(c.suit);
        if (!rm) {
          rm = new Map<Rank, number>();
          suitRankCounts.set(c.suit, rm);
        }
        rm.set(c.rank, (rm.get(c.rank) ?? 0) + 1);
      }
    }
  }

  let controlBonus = 0;
  let turns = 0;

  // 1. Four Kings (天王炸) — unconditional ultimate trump control
  if (sj === 2 && bj === 2) {
    controlBonus += 92;
    turns += 1;
    sj = 0;
    bj = 0;
  } else {
    controlBonus += bj * 15 + sj * 10;
    if (bj > 0) turns += 1;
    if (sj > 0) turns += 1;
  }

  // 2. Wildcards (逢人配) — huge control & bomb-upgrade flexibility
  controlBonus += wilds * 24;

  // Working copy of remaining counts for greedy structural extraction
  const rem = new Map<Rank, number>(counts);
  const dec = (r: Rank, k: number) => {
    const next = (rem.get(r) ?? 0) - k;
    if (next <= 0) rem.delete(r);
    else rem.set(r, next);
  };

  // 3. Extract Natural Straight Flushes (同花顺, bombPower 5.5) in TWO passes:
  //    Pass 1: Extract Straight Flushes that do NOT break any exact 4-card bomb or 6+ card bomb
  //            (e.g., prefers ♠4-5-6-7-8 over ♠A-2-3-4-5 when holding 4x3 so BOTH bomb & SF stay intact!)
  //    Pass 2: Only break a 4-bomb for a Straight Flush if at least 3 of the other 4 ranks are singles
  //            (never dismantle a 6+ bomb, and never tear apart a 4-bomb if cards are already paired!)
  for (const pass of [1, 2]) {
    for (const [, rm] of suitRankCounts.entries()) {
      if (rm.size < 5) continue;
      for (const win of STRAIGHT_WINDOWS) {
        if (!win.ranks.every((r) => (rm.get(r) ?? 0) >= 1 && (rem.get(r) ?? 0) >= 1)) continue;
        const breaksHugeBomb = win.ranks.some((r) => (rem.get(r) ?? 0) >= 6);
        if (breaksHugeBomb) continue;
        const breaksFourBomb = win.ranks.some((r) => (rem.get(r) ?? 0) === 4);
        if (pass === 1 && breaksFourBomb) continue;
        // Pass 2: a Straight Flush (+68) beats a 4-bomb (+46) and leaves a triple (+5) while absorbing up to 4 cards,
        // so extract it unless it breaks TWO distinct 4-bombs simultaneously!
        if (pass === 2 && breaksFourBomb) {
          const fourBombsHit = win.ranks.filter((r) => (rem.get(r) ?? 0) === 4).length;
          if (fourBombsHit >= 2) continue;
        }
        for (const r of win.ranks) {
          rm.set(r, (rm.get(r) ?? 1) - 1);
          dec(r, 1);
        }
        controlBonus += 64 + win.high * 0.5;
        turns += 1;
      }
    }
  }

  // 4. Extract Natural Bombs (4..8 of a kind) — calibrated so keeping a bomb dominates
  //    early free-lead tempo (+16), while finishing (+430) or blocking urgent enemy (+220) dominates keeping!
  let levelCardCount = 0;
  for (const [r, cnt] of Array.from(rem.entries())) {
    if (r === level) levelCardCount = cnt;
    if (cnt >= 4) {
      const str = getGuandanRankStrength(r, level);
      controlBonus += 42 + (cnt - 4) * 18 + str * 0.8;
      turns += 1;
      rem.delete(r);
    }
  }
  controlBonus += levelCardCount * 4.5;

  // 5. Extract Tubes (钢板 / 2 consecutive triples)
  for (const win of TUBE_WINDOWS) {
    if (win.ranks.every((r) => (rem.get(r) ?? 0) === 3)) {
      for (const r of win.ranks) dec(r, 3);
      turns += 1;
      controlBonus += 4 + win.high * 0.35;
    }
  }

  // 6. Extract Plates (木板 / 3 consecutive pairs)
  for (const win of PLATE_WINDOWS) {
    if (win.ranks.every((r) => (rem.get(r) ?? 0) >= 2)) {
      // Avoid breaking triples unless both ends are pairs
      const tripleCount = win.ranks.filter((r) => (rem.get(r) ?? 0) === 3).length;
      if (tripleCount <= 1) {
        for (const r of win.ranks) dec(r, 2);
        turns += 1;
        controlBonus += 3 + win.high * 0.25;
      }
    }
  }

  // 7. Extract Straights (顺子 / 5 consecutive ranks)
  let foundStraight = true;
  while (foundStraight) {
    foundStraight = false;
    for (const win of STRAIGHT_WINDOWS) {
      if (win.ranks.every((r) => (rem.get(r) ?? 0) >= 1)) {
        // Extracting a straight is net beneficial whenever at least 3 of its 5 ranks are singles (or 2+ singles & 0 triples broken)
        const singlesUsed = win.ranks.filter((r) => (rem.get(r) ?? 0) === 1).length;
        const triplesHit = win.ranks.filter((r) => (rem.get(r) ?? 0) === 3).length;
        if (singlesUsed >= 3 || (singlesUsed >= 2 && triplesHit === 0)) {
          for (const r of win.ranks) dec(r, 1);
          turns += 1;
          controlBonus += 2 + win.high * 0.2;
          foundStraight = true;
          break;
        }
      }
    }
  }

  // 8. Remaining Triples, Pairs, Singles
  let triples = 0;
  let pairs = 0;
  let singles = 0;

  for (const [r, cnt] of rem.entries()) {
    const str = getGuandanRankStrength(r, level);
    if (cnt === 3) {
      triples++;
      controlBonus += 5.0; // Intact triple flexibility (Triple / Full House / 钢板)
      if (str >= 12) controlBonus += 4.5;
    } else if (cnt === 2) {
      pairs++;
      controlBonus += 3.5; // Intact pair flexibility (answers pair leads & pairs Full Houses!)
      if (str >= 12) controlBonus += 3.2;
    } else if (cnt === 1) {
      singles++;
      if (str >= 13) controlBonus += 5.5;
      else if (str === 12) controlBonus += 2.5;
    }
  }

  // Triples absorb pairs into Full Houses
  const fullHouses = Math.min(triples, pairs);
  turns += triples + (pairs - fullHouses) + singles;

  // Pair-starvation penalty: holding many singles with ZERO pairs leaves you helpless against pair/FH leads
  const pairStarvationPenalty = pairs === 0 && singles >= 3 && hand.length >= 6 ? 5.5 : 0;

  // Wildcards can upgrade a triple into a bomb or absorb a weak turn
  const nearBombBonus = wilds > 0 && triples > 0 ? Math.min(wilds, triples) * 12 : 0;
  turns = Math.max(1, turns - wilds * 0.85);

  // Score favors fewer turns, fewer remaining cards, intact structures, and higher control
  return 115 - turns * 12 - hand.length * 1.35 + controlBonus + nearBombBonus - pairStarvationPenalty;
}

/**
 * Generates legal GameMoves for Guandan in both tribute and playing phases.
 */
export function generateGuandanMoves(state: GuandanState, seat: number): GameMove[] {
  if (state.phase === 'tribute') {
    const task = state.tributeTasks[0];
    if (!task) return [];
    const actor = task.stage === 'tribute' ? task.fromSeat : task.toSeat;
    if (actor !== seat) return [];
    const hand = state.hands[seat];
    if (task.stage === 'tribute') {
      const eligible = getEligibleTributeCards(hand, state.currentLevel);
      // Dedup by rank+suit
      const seen = new Set<string>();
      const moves: GameMove[] = [];
      for (const c of eligible) {
        const k = `${c.suit}:${c.rank}`;
        if (seen.has(k)) continue;
        seen.add(k);
        moves.push({
          type: 'tribute',
          seat,
          cards: [c],
          label: `进贡 ${c.rank}`,
        });
      }
      return moves;
    } else {
      const eligible = getEligibleReturnCards(hand, state.currentLevel);
      const seen = new Set<string>();
      const moves: GameMove[] = [];
      for (const c of eligible) {
        const k = `${c.suit}:${c.rank}`;
        if (seen.has(k)) continue;
        seen.add(k);
        moves.push({
          type: 'return_tribute',
          seat,
          cards: [c],
          label: `还贡 ${c.rank}`,
        });
      }
      return moves;
    }
  }

  if (state.phase !== 'playing' || state.currentTurnSeat !== seat) return [];

  const hand = state.hands[seat];
  if (hand.length === 0) return [];

  const isFreeLead = state.tableCombo === null;
  const combos = generateGuandanCombos(hand, state.currentLevel, state.tableCombo);
  const moves: GameMove[] = [];

  for (const combo of combos) {
    moves.push({
      type: 'play',
      seat,
      cards: combo.cards,
      meta: { combo },
      label: combo.label,
    });
  }

  if (!isFreeLead) {
    moves.push({
      type: 'pass',
      seat,
      label: '不出',
    });
  }

  return moves;
}

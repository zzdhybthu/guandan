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
      // Dedup by (type, mainValue, bombPower, wildUsedCount)
      const wUsed = cards.filter((c) => isGuandanWildcard(c, level)).length;
      const sig = `${combo.type}:${combo.mainValue}:${combo.bombPower}:${wUsed}`;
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

    // Sort pairs lowest strength first so we don't explode combinations with every kicker pair
    pairs.sort((a, b) => getGuandanRankStrength(a.r, level) - getGuandanRankStrength(b.r, level));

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
        tryAdd([...normalCards, ...wildSlice], `fh:${tr.r}:${pr.r}`);
        attached++;
        if (attached >= 3) break; // Smallest 3 distinct kicker pairs cover optimal play cleanly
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
 * Estimates minimum turns required to empty a Guandan hand + control power.
 * Fast O(n) greedy structural decomposition used in static evaluation of N-step search.
 */
export function evaluateGuandanHand(hand: readonly Card[], level: Rank): number {
  if (hand.length === 0) return 180; // Finished!

  let wilds = 0;
  let sj = 0;
  let bj = 0;
  const counts = new Map<Rank, number>();
  const suitRanks = new Map<Suit, Set<Rank>>();

  for (const c of hand) {
    if (isGuandanWildcard(c, level)) {
      wilds++;
    } else if (c.rank === 15) {
      sj++;
    } else if (c.rank === 16) {
      bj++;
    } else {
      counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
      const set = suitRanks.get(c.suit) ?? new Set<Rank>();
      set.add(c.rank);
      suitRanks.set(c.suit, set);
    }
  }

  let controlBonus = 0;
  let turns = 0;

  // Four Kings
  if (sj === 2 && bj === 2) {
    controlBonus += 48;
    turns += 1;
    sj = 0;
    bj = 0;
  } else {
    controlBonus += bj * 14 + sj * 9;
    if (bj > 0) turns += 1;
    if (sj > 0) turns += 1;
  }

  // Wildcards are super valuable
  controlBonus += wilds * 16;

  // Check Straight Flushes (quick bonus)
  for (const [, rSet] of suitRanks.entries()) {
    if (rSet.size < 5) continue;
    for (const win of STRAIGHT_WINDOWS) {
      if (win.ranks.every((r) => rSet.has(r))) {
        controlBonus += 24;
        break;
      }
    }
  }

  // Count natural bombs, triples, pairs, singles
  let triples = 0;
  let pairs = 0;
  let singles = 0;
  let levelCardCount = 0;

  for (const [r, cnt] of counts.entries()) {
    const str = getGuandanRankStrength(r, level);
    if (r === level) levelCardCount = cnt;
    if (cnt >= 4) {
      controlBonus += 18 + (cnt - 4) * 12 + str * 0.6;
      turns += 1;
    } else if (cnt === 3) {
      triples++;
      if (str >= 12) controlBonus += 4;
    } else if (cnt === 2) {
      pairs++;
      if (str >= 12) controlBonus += 3;
    } else if (cnt === 1) {
      singles++;
      if (str >= 13) controlBonus += 5;
      else if (str === 12) controlBonus += 2.5;
    }
  }

  controlBonus += levelCardCount * 5;

  // Triples absorb pairs into Full Houses
  const fullHouses = Math.min(triples, pairs);
  turns += triples + (pairs - fullHouses) + singles;

  // Wildcards reduce effective turns
  turns = Math.max(1, turns - wilds * 0.7);

  // Score favors fewer turns, fewer remaining cards, higher control
  return 110 - turns * 11.5 - hand.length * 1.4 + controlBonus;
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

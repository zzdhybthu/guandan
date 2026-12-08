import { getRemainingPool, getVisibleSeats } from '../../../core/memory';
import type { Card, Rank, VisionMode } from '../../../core/types';
import type { GameMove } from '../../../core/registry';
import {
  analyzeGuandanCombo, canGuandanBeat, getGuandanRankStrength, isGuandanWildcard,
  NATURAL_SUITS, PLATE_WINDOWS, STRAIGHT_WINDOWS, TUBE_WINDOWS
} from '../rules';
import type { GuandanCombo, GuandanState } from '../types';
import { promotionAward } from './settlementValue';
import { generateGuandanCombos } from '../moves';
import { inferredTributeHand, tributeOwners } from './tributeMemory';

/** Pooling unseen cards permits more covers than a single real hand can
 * make. Finding no cover in this pool therefore proves the pass. */
function possibleCover(cards: readonly Card[], size: number, level: Rank, pinned: readonly Card[] = []) {
  const ranks = new Uint8Array(17), suited = new Map(NATURAL_SUITS.map(s => [s, new Set<number>()]));
  const fixed = new Uint8Array(17);
  let fixedWild = 0;
  for (const card of pinned) {
    if (isGuandanWildcard(card, level)) fixedWild++;
    else fixed[card.rank]++;
  }
  let wild = 0;
  for (const card of cards) {
    if (isGuandanWildcard(card, level)) wild++;
    else { ranks[card.rank]++; if (card.suit !== 'joker') suited.get(card.suit)!.add(card.rank); }
  }
  return (target: GuandanCombo) => {
    if (target.type === 'four_kings') return false;
    if (size >= 4 && ranks[15] >= 2 && ranks[16] >= 2) return true;
    for (let rank = 2; rank <= 16; rank++) {
      const strength = getGuandanRankStrength(rank as Rank, level);
      const slots = size - pinned.length + fixed[rank] + (rank <= 14 ? fixedWild : 0);
      const n = Math.min(slots, ranks[rank] + (rank <= 14 ? wild : 0));
      if (rank <= 14 && n >= 4 && (n > target.bombPower || n === target.bombPower && strength > target.mainValue)) return true;
      if (!target.bombPower && size >= target.cardCount && strength > target.mainValue) {
        if (target.type === 'single' && n >= 1 || target.type === 'pair' && n >= 2 ||
          target.type === 'triple' && n >= 3) return true;
        if (target.type === 'full_house' && rank <= 14 && n >= 3) {
          const leftWild = wild - Math.max(0, 3 - ranks[rank]);
          for (let pair = 2; pair <= 16; pair++) {
            if (pair !== rank && ranks[pair] + (pair <= 14 ? leftWild : 0) >= 2) return true;
          }
        }
      }
    }
    if (size >= 5 && target.bombPower <= 5.5) {
      for (const window of STRAIGHT_WINDOWS) {
        if (target.bombPower === 5.5 && window.high <= target.mainValue) continue;
        for (const faces of suited.values()) {
          if (window.ranks.reduce((n, r) => n + Number(!faces.has(r)), 0) <= wild) return true;
        }
      }
    }
    if (target.bombPower || size < target.cardCount) return false;
    const sequence = target.type === 'straight' ? STRAIGHT_WINDOWS : target.type === 'tube' ? TUBE_WINDOWS :
      target.type === 'plate' ? PLATE_WINDOWS : [];
    const perRank = target.type === 'tube' ? 3 : target.type === 'plate' ? 2 : 1;
    return sequence.some(w => w.high > target.mainValue && w.ranks.reduce((n, r) => n + Math.max(0, perRank - ranks[r]), 0) <= wild);
  };
}

export function partnerFinish(state: GuandanState, seat: number, vision: VisionMode, depth: number,
  advance: (state: GuandanState, move: GameMove) => GuandanState) {
  if (state.phase !== 'playing') return;
  const team = seat % 2, partner = (seat + 2) % 4, head = state.finishOrder[0];
  const defending = head !== undefined && head % 2 !== team;
  const partnerOut = state.finishOrder.includes(partner);
  const visible = getVisibleSeats(seat, state.players.map(p => p.team), vision);
  // Deducing a partner's last card does not reveal their private return.
  // Keep the ownership evidence at the acting seat's original information set.
  const observed = state, observedSeats = new Set(visible);
  if (!partnerOut && !visible.has(partner)) {
    const known = inferredTributeHand(state, visible, partner);
    if (!known) return;
    const hands = state.hands.slice(); hands[partner] = known;
    state = { ...state, hands };
    visible.add(partner);
  }
  if (!partnerOut && !analyzeGuandanCombo(state.hands[partner], state.currentLevel).length) return;
  if (state.hands[seat].length > 20) return;
  // Once an opponent has taken head, second and third for our side limit
  // the opposing partnership to one level and can keep them from clearing ace.
  const winner = defending ? 1 - team : team;
  const award = defending ? 1 : state.finishOrder.length === 2 ? 2 : 3;
  const cover = new Map<number, ReturnType<typeof possibleCover>>();
  let unknown: Card[] | undefined;
  function rivalCanCover(s: number, c: GuandanCombo) {
    let responds = cover.get(s);
    if (!responds) {
      if (!visible.has(s) && !unknown) {
        unknown = getRemainingPool(2, [...visible].flatMap(w => state.hands[w]), state.memory.playedCardIds);
      }
      const size = state.hands[s].length;
      if (visible.has(s)) responds = possibleCover(state.hands[s], size, state.currentLevel);
      else {
        const owners = tributeOwners(observed, observedSeats);
        const allowed = unknown!.filter(card => !owners.has(card.id) || owners.get(card.id)!.includes(s));
        const pinned = allowed.filter(card => owners.get(card.id)?.length === 1);
        responds = possibleCover(pinned.length === size ? pinned : allowed, size, state.currentLevel, pinned);
      }
      cover.set(s, responds);
    }
    return responds(c);
  }
  // Only the focal play can spend part of a hand. Thereafter our partners
  // need only recognize a legal whole-hand finish or pass for 接风. The
  // engine itself resolves who leads after a finished player owns a trick.
  function finish(cur: GuandanState, ply: number): number {
    if (cur.roundResult) return cur.roundResult.winningTeam === winner && cur.roundResult.levelGain === award ? ply : 0;
    if (ply >= Math.min(depth, 9)) return 0;
    const actor = cur.currentTurnSeat, target = cur.tableCombo;
    if (actor % 2 === team) {
      const hand = cur.hands[actor];
      for (const combo of analyzeGuandanCombo(hand, cur.currentLevel)) if (canGuandanBeat(combo, target)) {
        const n = finish(advance(cur, { type: 'play', seat: actor, cards: hand, meta: { combo }, label: combo.label }), ply + 1);
        if (n) return n;
      }
    } else if (!target || rivalCanCover(actor, target)) return 0;
    return target ? finish(advance(cur, { type: 'pass', seat: actor, label: '不出' }), ply + 1) : 0;
  }
  const prove = (move: GameMove) => {
    const hand = state.hands[seat], used = new Set(move.cards?.map(c => c.id));
    if (used.size !== hand.length) {
      if (depth < 2 || hand.length - used.size > 10 || !analyzeGuandanCombo(hand.filter(c => !used.has(c.id)), state.currentLevel).length) return 0;
    }
    return finish(advance(state, move), 1);
  };
  if (defending) prove.settlementScore = promotionAward(state, winner, award) * (team === 0 ? 1 : -1);
  return prove;
}

/** Secure first place while an opposing hand is one combination from going
 * out. Only count lines which work even if the partner covers or passes. */
export function protectGuandanHead(st: GuandanState, seat: number, vision: VisionMode, depth: number, moves: GameMove[], deadline: number) {
  const count = st.hands.reduce((n, h) => n + h.length, 0);
  if (st.phase !== 'playing' || st.finishOrder.length || st.currentLevel === 14 || depth < 5 ||
    count <= 18 || moves.length < 2 || st.hands[seat].length > 20) return;
  const visible = getVisibleSeats(seat, st.players.map(p => p.team), vision);
  const next = (seat + 1) % 4, partner = (seat + 2) % 4, previous = (seat + 3) % 4;
  const known = [next, partner, previous].map(s => visible.has(s) ? st.hands[s] : inferredTributeHand(st, visible, s));
  if (![known[0], known[2]].some(h => h && h.length <= 10 && analyzeGuandanCombo(h, st.currentLevel).length)) return;
  const pool = vision === 'all' ? [] : getRemainingPool(2, [...visible].flatMap(s => st.hands[s]), st.memory.playedCardIds);
  const canInterrupt = [next, partner, previous].map((s, i) =>
    possibleCover(known[i] ?? pool, st.hands[s].length - Number(s === partner), st.currentLevel));
  const retained = new Set<GameMove>();
  let plies = 1;
  for (const move of moves) {
    if (performance.now() >= deadline) return;
    if (move.type !== 'play') continue;
    const used = new Set(move.cards!.map(c => c.id)), rest = st.hands[seat].filter(c => !used.has(c.id));
    if (!rest.length) retained.add(move);
    else if (rest.length <= 10 && analyzeGuandanCombo(rest, st.currentLevel).length &&
      canInterrupt.every(covers => !covers(move.meta!.combo as GuandanCombo))) {
      retained.add(move); plies = 5;
    }
  }
  if (!retained.size || retained.size === moves.length) return;
  // From king, any head finish earns the next attempt at ace. On an
  // ordinary round, avoid gambling that lead for extra nominal promotion.
  if (st.teamLevels[seat % 2] >= 13) {
    return { retained, layouts: vision === 'all' ? 1 : 0, nodes: moves.length, plies };
  }
  // Other starts may also win more levels. Eliminate only those where the
  // two opponents can force head before our next turn, even if partner
  // recognizes the danger and chooses the best possible defence.
  const nextExits = known[0] && analyzeGuandanCombo(known[0], st.currentLevel);
  const lastExits = known[2] && analyzeGuandanCombo(known[2], st.currentLevel);
  const lastCanExit = (target: GuandanCombo | null) => lastExits?.some(c => canGuandanBeat(c, target));
  const partnerCanCover = possibleCover(known[1] ?? pool, st.hands[partner].length, st.currentLevel);
  let allyPlays: GuandanCombo[] | undefined, nextPlays: GuandanCombo[] | undefined;
  const feeds = new Map<string, boolean>();
  function passesAlly(target: GuandanCombo | null, holder: number | null) {
    if (!lastExits?.length) return false;
    const key = [target?.type, target?.bombPower, target?.mainValue, holder].join('/');
    const cached = feeds.get(key);
    if (cached !== undefined) return cached;
    const passWins = target && lastCanExit(holder === previous ? null : target);
    if (target && !passWins) return false;
    if (target && !partnerCanCover(target)) return true;
    const ally = known[1];
    if (!ally || ally.length > 10) return false;
    if (!allyPlays) {
      allyPlays = [];
      for (let mask = 1; mask < 1 << ally.length; mask++) {
        if (performance.now() >= deadline) return false;
        allyPlays.push(...analyzeGuandanCombo(ally.filter((_, i) => mask & (1 << i)), st.currentLevel));
      }
    }
    const wins = allyPlays.every(c => !canGuandanBeat(c, target) || c.cardCount !== ally.length && lastCanExit(c));
    feeds.set(key, wins);
    return wins;
  }
  function refuted(move: GameMove) {
    if (retained.has(move)) return false;
    const pass = move.type === 'pass';
    const holder = pass ? st.tableComboSeat : seat;
    const target = pass ? holder === next ? null : st.tableCombo : move.meta!.combo as GuandanCombo;
    if (nextExits?.some(c => canGuandanBeat(c, target))) return true;
    if (!lastExits?.length) return false;
    if (target && passesAlly(holder === partner ? null : target, holder)) return true;
    if (!known[0]) return false;
    nextPlays ??= generateGuandanCombos(known[0], st.currentLevel, null);
    return nextPlays.some(c => canGuandanBeat(c, target) && passesAlly(c, next));
  }
  const survivors = new Set(moves.filter(m => !refuted(m)));
  if (performance.now() < deadline && survivors.size < moves.length)
    return { retained: survivors, layouts: vision === 'all' ? 1 : 0, nodes: moves.length, plies };
}

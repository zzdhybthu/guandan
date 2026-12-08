import { getVisibleSeats } from '../../../core/memory';
import { createDeck } from '../../../core/random';
import type { Card, VisionMode } from '../../../core/types';
import type { GameMove } from '../../../core/registry';
import type { DdzCombo, DouDizhuState } from '../types';
import { analyzeDdzCombo, canDdzBeat, getDdzStrength, remainingLandlordCards } from '../rules';
import { generateDdzCombos } from '../moves';

const deck = createDeck(2);
const noPinnedRanks = new Uint8Array(18);
function threatPool(cards: readonly Card[], maxHand: number, pinned: readonly Card[] = []) {
  const counts = new Uint8Array(18);
  for (const card of cards) counts[getDdzStrength(card.rank)]++;
  const required = pinned.length ? new Uint8Array(18) : noPinnedRanks;
  for (const card of pinned) required[getDdzStrength(card.rank)]++;
  return { counts, maxHand, required, free: maxHand - pinned.length };
}

/** Pair wings cannot use a body rank. Pinned cards occupy hand slots even
 * if they are left out of the reply. Take the least expensive pairs first. */
function canSupplyPairs(pool: ReturnType<typeof threatPool>, low: number, high: number, pairs: number, free: number) {
  let available = 0, noCost = 0, oneSlot = 0;
  for (let rank = 3; rank <= 17; rank++) {
    if (rank >= low && rank <= high) continue;
    // One four-of-a-kind may supply two pair wings under the table rules.
    const slots = Math.min(2, Math.floor(pool.counts[rank] / 2));
    const pinned = Math.min(slots * 2, pool.required[rank]);
    available += slots;
    noCost += Math.floor(pinned / 2);
    oneSlot += pinned % 2;
  }
  const missing = Math.max(0, pairs - noCost);
  return available >= pairs && 2 * missing - Math.min(missing, oneSlot) <= free;
}

/** A conservative upper bound on whether a player can beat the play. */
function couldBeat(pool: ReturnType<typeof threatPool>, c: DdzCombo, includeEqual = false) {
  const { counts, maxHand, required, free } = pool;
  const rocket = maxHand >= 4 && counts[16] >= 2 && counts[17] >= 2 && 4 - required[16] - required[17] <= free;
  if (!maxHand || c.type === 'rocket') return includeEqual && rocket;
  if (rocket) return true;
  for (let r = 3; r <= 15; r++) {
    const n = Math.min(counts[r], free + required[r]);
    if (n >= 4 && (n > c.bombPower || (n === c.bombPower && (r > c.mainValue || includeEqual && r === c.mainValue)))) return true;
  }
  if (c.bombPower || maxHand < c.cardCount) return false;
  const amount = c.type === 'single' || c.type === 'straight' ? 1 :
    c.type === 'pair' || c.type === 'double_straight' ? 2 : c.type.startsWith('four_two') ? 4 : 3;
  const maxRank = c.chainLength > 1 ? 14 : 17;
  for (let high = c.mainValue + (includeEqual ? 0 : 1); high <= maxRank; high++) {
    let matches = true, needed = 0;
    for (let offset = 0; offset < c.chainLength; offset++) {
      needed += Math.max(0, amount - required[high - offset]);
      if (needed > free || counts[high - offset] < amount) { matches = false; break; }
    }
    if (!matches) continue;
    if (c.type === 'triple_pair' || c.type === 'airplane_pairs') {
      if (!canSupplyPairs(pool, high - c.chainLength + 1, high, c.chainLength, free - needed)) continue;
    }
    return true;
  }
  return false;
}

export function landlordRunout(state: DouDizhuState, seat: number, vision: VisionMode, depth: number) {
  const hand = state.hands[seat];
  const visible = getVisibleSeats(seat, state.players.map(p => p.team), vision);
  const seen = new Set(state.memory.playedCardIds);
  const pools: ReturnType<typeof threatPool>[] = [];
  // A farmer may cover our master with their entire hand. Whether they do
  // so or pass, the farmers still win. Every landlord cover can interrupt.
  function interruptingSize(s: number) {
    const farmerPartner = seat !== state.landlordSeat && s !== state.landlordSeat;
    return Math.max(0, state.hands[s].length - Number(farmerPartner));
  }
  for (const s of visible) {
    for (const c of state.hands[s]) seen.add(c.id);
    if (s !== seat) pools.push(threatPool(state.hands[s], interruptingSize(s)));
  }
  const hidden = state.players.filter(p => !visible.has(p.seat));
  const unseen = hidden.length ? deck.filter(c => !seen.has(c.id)) : [];
  const owner = state.landlordSeat;
  const pinned = owner !== null && !visible.has(owner) ? remainingLandlordCards(state).filter(c => !seen.has(c.id)) : [];
  const pinnedIds = new Set(pinned.map(c => c.id));
  const freeCards = pinned.length ? unseen.filter(c => !pinnedIds.has(c.id)) : unseen;
  function possibleHand(s: number) {
    const size = state.hands[s].length;
    if (visible.has(s)) return threatPool(state.hands[s], size);
    if (s === owner && pinned.length) return threatPool(unseen, size, pinned);
    return threatPool(freeCards, size);
  }
  // Unknown farmers share one conservative bound. Public bottom cards
  // belong only to the landlord and consume slots in that particular hand.
  let largestHidden = 0;
  for (const { seat: s } of hidden) {
    if (s === owner && pinned.length) pools.push(possibleHand(s));
    else largestHidden = Math.max(largestHidden, interruptingSize(s));
  }
  if (largestHidden) pools.push(threatPool(freeCards, largestHidden));
  // A farmer can win by handing the next legal finish to a partner. Only
  // visible partners qualify. The finish must survive every intervening reply.
  const handoffs = new Map<number, DdzCombo>();
  const blockers = new Map<number, ReturnType<typeof threatPool>>();
  if (state.phase === 'playing' && seat !== state.landlordSeat && depth >= 2) {
    for (let step = 1; step < 4 && step < depth; step++) {
      const other = (seat + step) % 4;
      if (visible.has(other) && other !== state.landlordSeat) {
        const exit = analyzeDdzCombo(state.hands[other]);
        if (exit) handoffs.set(other, exit);
      }
    }
    if (handoffs.size) {
      for (let step = 1; step <= 2; step++) {
        const other = (seat + step) % 4;
        blockers.set(other, possibleHand(other));
      }
    }
  }
  function survivesReplies(lead: DdzCombo, partner: number, finish: DdzCombo) {
    for (let other = (seat + 1) % 4; other !== partner; other = (other + 1) % 4) {
      const pool = blockers.get(other)!;
      if (!couldBeat(pool, lead)) continue;
      // A higher intermediate play still hands the game to the finishing
      // farmer if even an equal-ranked cover is impossible. The landlord
      // must also be unable to end the round before that farmer gets a turn.
      if (couldBeat(pool, finish, true)) return false;
      if (other === state.landlordSeat) {
        if (visible.has(other)) {
          const last = analyzeDdzCombo(state.hands[other]);
          if (last && canDdzBeat(last, lead)) return false;
        } else if (pool.maxHand === lead.cardCount || pool.maxHand >= 4 && pool.maxHand <= 8) return false;
      }
    }
    return true;
  }
  const contested = new WeakMap<GameMove, { lead: DdzCombo; partner: number }>();
  // On every continuing branch the other seats pass, so hands stay fixed
  // through all later leads. Equivalent ranks leave the same proof problem
  // even if the actor used different physical copies in an earlier group.
  const winningTails = new Map<string, number>();
  function finishIn(hand: Card[], leads: number, work: { remaining: number }): number | undefined {
    if (analyzeDdzCombo(hand)) return 1;
    if (leads < 2 || work.remaining <= 0) return;
    const key = hand.map(c => c.rank).sort((a, b) => a - b).join(',');
    const known = winningTails.get(key);
    if (known && known <= leads) return known;
    work.remaining--;
    let best = leads + 1;
    for (const move of generateDdzCombos(hand, null)) {
      if (pools.some(p => couldBeat(p, move))) continue;
      const used = new Set(move.cards.map(c => c.id));
      const tail = finishIn(hand.filter(c => !used.has(c.id)), Math.min(leads, best - 1) - 1, work);
      if (tail) {
        best = Math.min(best, tail + 1);
        if (best === 2) break;
      }
    }
    if (best > leads) return;
    winningTails.set(key, Math.min(best, known ?? Infinity));
    return best;
  }
  const prove = (move: GameMove) => {
    const c = move.meta?.combo as DdzCombo | undefined;
    if (c?.cardCount === hand.length) return 1;
    let remainder: Card[] | undefined;
    if (c && depth >= 5 && hand.length - c.cardCount <= 16 && !pools.some(p => couldBeat(p, c))) {
      const used = new Set(c.cards.map(card => card.id));
      remainder = hand.filter(card => !used.has(card.id));
      if (analyzeDdzCombo(remainder)) return 5;
    }
    // If nobody goes out on a cover, three passes restore the lead. The
    // actor can finish without requiring a particular teammate response.
    if (depth >= 9 && remainder && remainder.length <= 12) {
      const tail = finishIn(remainder, Math.min(4, Math.floor((depth - 1) / 4)), { remaining: 48 });
      if (tail) return 1 + 4 * tail;
    }
    if (handoffs.size && (c || move.type === 'pass')) {
      let target = c ?? state.tableCombo;
      for (let step = 1; step < 4 && step < depth; step++) {
        const other = (seat + step) % 4;
        if (!c && other === state.tableComboSeat) target = null;
        const exit = handoffs.get(other);
        if (exit && canDdzBeat(exit, target)) return 1 + step;
        const blocker = blockers.get(other);
        if (!target || !blocker || couldBeat(blocker, target)) break;
      }
    }
    const lead = c ?? state.tableCombo;
    if (!lead) return 0;
    for (const [partner, finish] of handoffs) {
      // A pass can feed the finishing farmer even if someone else can cover.
      // If the old owner can regain the lead first, that player could switch
      // shapes. The previously observed target is then insufficient proof.
      const partnerDistance = (partner - seat + 4) % 4;
      const ownerDistance = ((state.tableComboSeat ?? seat) - seat + 4) % 4 || 4;
      if (!c && ownerDistance < partnerDistance) continue;
      if (canDdzBeat(finish, lead) && survivesReplies(lead, partner, finish)) {
        contested.set(move, { lead, partner });
        return 1 + partnerDistance;
      }
    }
    return 0;
  };
  // Transfers finish on another seat's turn (plies 2..4). Own finishes
  // have zero or more full rotations of forced passes before the last play.
  prove.winsAlone = (plies: number) => plies === 1 || plies > 4;
  prove.contested = (move: GameMove) => contested.has(move);
  prove.responseChoices = (move: GameMove) => {
    const line = contested.get(move);
    if (!line) return 0;
    let choices = 0;
    for (let s = (seat + 1) % 4; s !== line.partner; s = (s + 1) % 4) {
      choices += visible.has(s) ? generateDdzCombos(state.hands[s], line.lead).length :
        Number(couldBeat(blockers.get(s)!, line.lead));
    }
    return choices;
  };
  return prove;
}

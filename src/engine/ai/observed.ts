import { GameMove } from '../core/registry';
import { Card, PlayerMeta, VisionMode } from '../core/types';
import { getVisibleSeats } from '../core/memory';

const multiplicities = new WeakMap<readonly Card[], { level?: number; ranks: Map<number, number> }>();
export function naturalRankCounts(hand: readonly Card[], level?: number) {
  const saved = multiplicities.get(hand);
  if (saved && saved.level === level) return saved.ranks;
  const ranks = new Map<number, number>();
  for (const c of hand) {
    if (c.suit === 'heart' && c.rank === level) continue;
    ranks.set(c.rank, (ranks.get(c.rank) ?? 0) + 1);
  }
  multiplicities.set(hand, { level, ranks });
  return ranks;
}

/** Card counting can reveal the last hidden hand, even to a player whose
 * configured vision is limited (notably a farmer seeing both other farmers). */
export function allHandsDeducible<T>(state: T, seat: number, vision: VisionMode): boolean {
  if (vision === 'all') return true;
  const st = state as {
    gameId: string; phase: string; players: PlayerMeta[]; hands: Card[][];
    bankerSeat?: number; bottomRevealed?: boolean
  };
  if (st.phase !== 'playing') return false;
  const visible = getVisibleSeats(seat, st.players.map((p) => p.team), vision);
  if (st.gameId === 'bashifen' && !st.bottomRevealed && !visible.has(st.bankerSeat!)) return false;
  return st.hands.filter((h, s) => h.length && !visible.has(s)).length <= 1;
}

interface Combo {
  type: string;
  cardCount: number;
  mainValue: number;
  bombPower: number;
}

interface SheddingTable<C extends Combo> {
  hands: Card[][];
  players: PlayerMeta[];
  tableCombo: C | null;
  tableComboSeat: number | null;
}

interface ReplyStrength<C> {
  strongest: Map<string, C>;
  bomb?: C;
}

function category(c: Combo) { return c.type + '/' + c.cardCount; }

// Hands are immutable after a transition. Cache the best response of each
// shape, including wild interpretations, across sibling branches of a search.
export function responseCache<C extends Combo>(generate: (hand: Card[], level: number) => C[]) {
  const cache = new WeakMap<Card[], { level: number; profile: ReplyStrength<C> }>();
  return (hand: Card[], level: number) => {
    const cached = cache.get(hand);
    if (cached?.level === level) return cached.profile;
    const profile: ReplyStrength<C> = { strongest: new Map() };
    for (const c of generate(hand, level)) {
      if (c.bombPower > 0) {
        const b = profile.bomb;
        if (!b || c.bombPower > b.bombPower || (c.bombPower === b.bombPower && c.mainValue > b.mainValue)) profile.bomb = c;
      } else {
        const key = category(c);
        if (c.mainValue > (profile.strongest.get(key)?.mainValue ?? -Infinity)) profile.strongest.set(key, c);
      }
    }
    cache.set(hand, { level, profile });
    return profile;
  };
}

/** Prepare once per decision. Hand lengths and table history are public. Only
 * seats visible to the actor supply card faces, including in simulations. */
export function sheddingTactics<C extends Combo>(
  state: SheddingTable<C>, seat: number, vision: VisionMode,
  analyze: (hand: Card[]) => C[], responses: (hand: Card[]) => ReplyStrength<C>, beats: (move: C, target: C | null) => boolean,
): (move: GameMove) => number {
  const team = state.players[seat].team;
  const visible = getVisibleSeats(seat, state.players.map((p) => p.team), vision);
  const others = state.players.filter((p) => p.seat !== seat && state.hands[p.seat].length > 0)
    .map((p) => {
      const count = state.hands[p.seat].length;
      const finishes = visible.has(p.seat) ? analyze(state.hands[p.seat]) : undefined;
      const replies = visible.has(p.seat) ? responses(state.hands[p.seat]) : undefined;
      return { seat: p.seat, ally: p.team === team, count, finishes, replies };
    }).sort((a, b) => (a.seat - seat + 4) % 4 - (b.seat - seat + 4) % 4);

  return (move) => {
    const combo = move.meta?.combo as C | undefined;
    if (combo?.cardCount === state.hands[seat].length) return 240;
    const target = combo ?? state.tableCombo;
    if (!target) return 0;
    let adjustment = 0;
    let knownRivals = 0, ordinaryReplies = 0, bombReplies = 0;
    const rivalCount = others.filter((o) => !o.ally).length;
    const key = category(target);
    for (const [position, other] of others.entries()) {
      // Passing around to the holder clears the table before any later seat acts.
      const regainsLead = !combo && other.seat === state.tableComboSeat;
      if (other.replies && !other.ally) {
        knownRivals++;
        const normal = other.replies.strongest.get(key);
        if (normal && beats(normal, target)) ordinaryReplies++;
        else if (other.replies.bomb && beats(other.replies.bomb, target)) bombReplies++;
      }
      if (other.finishes) {
        const exits = other.finishes.filter(m => beats(m, regainsLead ? null : target));
        if (exits.length) {
          // A feed to the next player is immediate. A feed across an
          // intervening rival has to survive that rival's legal replies.
          let chance = 1;
          for (let prior = 0; prior < position; prior++) {
            const between = others[prior];
            if (between.ally === other.ally) continue;
            if (!between.replies) {
              if (between.count >= target.cardCount || between.count >= 4) chance *= 0.65;
              continue;
            }
            const normal = between.replies.strongest.get(key);
            const stops = (r?: C) => !!r && beats(r, target) && !exits.some(exit => beats(exit, r));
            if (stops(normal)) chance *= 0.20;
            else if (stops(between.replies.bomb)) chance *= 0.55;
          }
          adjustment += (other.ally ? 95 : -135) * chance;
          if (chance === 1) break;
        }
      } else if (other.count <= 2 && (other.count === target.cardCount || regainsLead)) {
        const ease = regainsLead ? 1 : Math.max(0, 1 - target.mainValue / 17);
        adjustment += (other.ally ? 17 : -28) * ease;
      }
      if (regainsLead) break;
    }
    if (combo && knownRivals === rivalCount && ordinaryReplies === 0) {
      adjustment += bombReplies ? 13 : 36;
    }
    // Leave a legal one-move exit. It matters especially when this move
    // secures the lead; emptying only our own hand is decisive in Dou Dizhu.
    if (combo && state.hands[seat].length - combo.cardCount <= 10) {
      const used = new Set(move.cards!.map((c) => c.id));
      const rest = state.hands[seat].filter((c) => !used.has(c.id));
      if (analyze(rest).length) adjustment += 35;
    }
    return adjustment;
  };
}

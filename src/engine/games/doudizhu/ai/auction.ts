import type { Card, PlayerMeta } from '../../../core/types';
import { estimateDdzTurns, evaluateDdzHand } from '../moves';
import type { DouDizhuState } from '../types';

/** Auction only. Before roles are assigned each seat maximizes its own chance of winning.
 * The post-deal model is evaluated only on worlds sampled for the bidder. */
export function auctionFeatures(hand: readonly Card[]) {
  const counts = Array(17).fill(0) as number[];
  for (const c of hand) counts[c.rank]++;
  const bombs = counts.filter((n) => n >= 4).length;
  const controls = counts[16] * 2 + counts[15] + counts[2] * 0.65 + counts[14] * 0.25;
  return [1, evaluateDdzHand(hand) / 75, controls / 4, bombs, counts.filter((n) => n === 1).length / 5];
}
export function auctionTableFeatures(hands: readonly Card[][], landlord: number) {
  const rivals = hands.map((h, s) => s === landlord ? undefined : auctionFeatures(h)).filter((f) => f !== undefined);
  return [...auctionFeatures(hands[landlord]), Math.max(...rivals.map((f) => f[1])),
  rivals.reduce((n, f) => n + f[3], 0), Math.max(...rivals.map((f) => f[2]))];
}
/** The same fraction of card counters has different consequences when the
 * counter is bidding for a solo contract or covering it with two partners. */
export function auctionProfile(players: readonly { isHuman: boolean }[], owner: number) {
  const solo = Number(players[owner].isHuman);
  const farmerShare = players.reduce((n, p, s) => n + Number(s !== owner && p.isHuman), 0) / 3;
  return [solo, farmerShare, solo * farmerShare, Number(!solo && farmerShare === 0), Number(solo === 1 && farmerShare === 1)];
}
// Landlords were assigned by lot. Each completed game is one binary win label.
const model = {
  own: [0.257292, 0.166645, 0.447777, 0.105214, -0.60462, -1.415755, 0.957959, -0.722248, 0.038425, 0.038449],
  full: [-0.881545, 1.089882, 0.477839, -0.037635, -0.567615, -0.610971, -0.043166, 0.030448, -1.489476, 1.041804, -0.834295, 0.026933, 0.07404],
};
function dot(features: number[], weights: number[]) {
  return features.reduce((sum, x, i) => sum + x * weights[i], 0);
}
/** Features available before a bid (25 own cards) or after sampling a
 * possible landlord plus kitty. A solo landlord with partner vision learns
 * nothing extra; farmers seeing both teammates can count the fourth hand. */
export function auctionCalibration(hands: readonly Card[][], owner: number, players: readonly PlayerMeta[],
  styles: readonly { isHuman: boolean }[], full: boolean) {
  const mine = hands[owner], others = players.filter(p => p.seat !== owner);
  const rank = new Uint8Array(17);
  for (const card of mine) rank[card.rank]++;
  const skill = (p: PlayerMeta) => styles[p.seat].isHuman ? 0 : Math.log2(1 + (p.aiConfig?.depthN ?? 8)) / 7;
  const visible = (p: PlayerMeta) => Number(!styles[p.seat].isHuman && !!p.aiConfig &&
    (p.aiConfig.vision === 'all' || p.seat !== owner && p.aiConfig.vision === 'teammate'));
  const profiles = auctionProfile(styles, owner);
  const base = dot([...(full ? auctionTableFeatures(hands, owner) : auctionFeatures(mine)), ...profiles],
    full ? model.full : model.own);
  const x = [1, base, estimateDdzTurns(mine) / 10, Math.max(...rank) / 5, rank[2] / 3,
    Number(rank[15] === 2) + Number(rank[16] === 2), Number(rank[15] + rank[16] === 4),
    skill(players[owner]), others.reduce((s, p) => s + skill(p), 0) / 3, visible(players[owner]),
    others.reduce((s, p) => s + visible(p), 0) / 3, ...profiles.slice(0, 3)];
  if (full) x.push(Math.min(...others.map(p => estimateDdzTurns(hands[p.seat]))) / 10);
  return { base, x };
}
const reservationCorrection = {
  own: [-0.701482, -0.301941, -0.064643, -0.382882, 0.086542, -0.112124, 0.010263,
    2.566818, -2.00642, -0.064158, -0.30442, 0.170139, 0.341394, 0.53547],
  full: [-0.275946, -0.11689, -0.409727, -0.732797, 0.046047, -0.05116, -0.038326,
    2.613438, -1.829242, -0.063714, -0.223388, 0.468339, 0.350126, 0.672032, 0.014502],
};
export function calibratedAuctionProbability(hands: readonly Card[][], owner: number, players: readonly PlayerMeta[],
  styles: readonly { isHuman: boolean }[], full: boolean) {
  const { base, x } = auctionCalibration(hands, owner, players, styles, full);
  const residual = dot(x, full ? reservationCorrection.full : reservationCorrection.own);
  return 1 / (1 + Math.exp(-base - 0.5 * residual));
}
// Vary reservation prices across seats/worlds. A player with a live high bid
// cannot act twice. Four passes give the opening seat the compulsory one bid.
export function auctionValues(world: DouDizhuState, seat: number, bids: readonly number[], rng: () => number) {
  const chances = new Map<number, number>();
  // Human controllers can play strong search-like lines too. Before any cards
  // have been played, sample both expert tables and seat-specific styles.
  const experiencedTable = rng() < 0.25;
  const actingStyles = world.players.map(p => ({ isHuman: p.isHuman && !experiencedTable && rng() < 0.85 }));
  function fullChance(owner: number) {
    let p = chances.get(owner);
    if (p === undefined) {
      const hands = world.hands.map((h, i) => i === owner ? [...h, ...world.bottomCards] : h);
      p = calibratedAuctionProbability(hands, owner, world.players, actingStyles, true);
      chances.set(owner, p);
    }
    return p;
  }
  let weight = 1;
  const willingness = world.hands.map((_, s) => {
    const player = world.players[s];
    const knowsTable = !player.isHuman && player.aiConfig?.vision === 'all';
    const chance = knowsTable ? fullChance(s) : calibratedAuctionProbability(world.hands, s, world.players, actingStyles, false);
    const quoted = world.bidsBySeat?.[s];
    if (quoted != null) {
      // Previous calls are evidence of strength, voluntary passes are weaker
      // evidence. Keep every legally possible allocation in support.
      weight *= quoted ? Math.max(0.2, 1 - Math.abs(chance - (0.45 + quoted * 0.07))) : 1 - 0.4 * chance;
    }
    const limit = chance + (rng() - 0.5) * (player.isHuman ? 0.22 : 0.16);
    return limit > 0.60 ? 3 : limit > 0.49 ? 2 : limit > 0.40 ? 1 : 0;
  });
  let maxPly = 1;
  const scores = bids.map((bid) => {
    let price = bid || world.highestBid;
    let owner = bid ? seat : world.highestBidderSeat;
    let ply = 1;
    for (let i = 1; price < 3 && i < 4; i++) {
      const other = (seat + i) % 4;
      if (world.bidsBySeat?.[other] != null) break;
      ply++;
      if (willingness[other] <= price) continue;
      price = willingness[other]; owner = other;
    }
    maxPly = Math.max(maxPly, ply);
    owner ??= world.bidStarterSeat ?? 0;
    const chance = fullChance(owner);
    return (owner === seat ? 1 : -1) * 100 * (2 * chance - 1);
  });
  return { scores, weight, maxPly };
}

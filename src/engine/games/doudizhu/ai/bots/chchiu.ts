/**
 * Faithful zero-peeking TypeScript port of chchiuleroy/doudizhu-hl (`policy.py` v3, MIT),
 * adapted to 4-player 2-deck Dou Dizhu.
 * Source: https://github.com/chchiuleroy/doudizhu-hl (`policy.py`)
 *
 * Implements Heuristic Learning v3 (`endgame_safe`):
 *  - Exact hypergeometric `_beat_prob(action, unseenPool, k)` probability that an opponent with
 *    k <= 2 cards can beat a lead, picking the safest lead within `safe_tol_pct = 2%`
 *  - Clean `_lead_cost` (`avgRank - 1.5 * len`, conserving bombs/2s/jokers)
 *  - `save_high` follow filter preserving 2s and Jokers unless enemy <= 6 cards.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { DdzCombo, DouDizhuState } from '../../types';
import { getDdzStrength } from '../../rules';
import {
  chooseStandardDdzBid,
  comboOf,
  findPassMove,
  getPublicCounts,
  getUnseenStrengthCounts,
} from './common';

function comb2(n: number): number {
  return n >= 2 ? (n * (n - 1)) / 2 : 0;
}

function beatProbHypergeo(combo: DdzCombo, unseen: Int8Array, poolSize: number, k: number): number {
  if (k <= 0 || poolSize < k || combo.bombPower > 0) return 0;
  if (combo.type === 'single') {
    let higher = 0;
    for (let r = combo.mainValue + 1; r <= 17; r++) higher += unseen[r];
    if (k === 1) return higher / poolSize;
    if (k === 2) {
      const total = comb2(poolSize);
      return total > 0 ? 1 - comb2(poolSize - higher) / total : 0;
    }
  } else if (combo.type === 'pair' && k === 2) {
    let pairs = 0;
    for (let r = combo.mainValue + 1; r <= 17; r++) pairs += comb2(unseen[r]);
    const total = comb2(poolSize);
    return total > 0 ? Math.min(1, pairs / total) : 0;
  }
  return 0;
}

function leadCost(move: GameMove): number {
  const c = comboOf(move)!;
  if (c.bombPower > 0) return 10000 + c.bombPower;
  const cards = move.cards ?? [];
  let sum = 0;
  for (const card of cards) sum += getDdzStrength(card.rank) - 3;
  return sum / Math.max(1, cards.length) - 1.5 * cards.length;
}

function hasHighCard(move: GameMove): boolean {
  for (const c of move.cards ?? []) {
    if (getDdzStrength(c.rank) >= 15) return true;
  }
  return false;
}

export function createChchiuHlBot(): GameBot<DouDizhuState> {
  return {
    id: 'ddz-chchiu-hl',
    chooseMove(state: DouDizhuState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (state.phase === 'bidding') {
        return { move: chooseStandardDdzBid(state, seat, legalMoves, [10, 14, 18]) };
      }
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };

      const hand = state.hands[seat];
      const playMoves = legalMoves.filter((m) => m.type === 'play');
      const passMove = findPassMove(legalMoves);
      if (playMoves.length === 0) return { move: passMove ?? legalMoves[0], score: 0 };

      const fin = playMoves.find((m) => (m.cards?.length ?? 0) === hand.length);
      if (fin) return { move: fin, score: 100, winProb: 0.99 };

      const ll = state.landlordSeat ?? 0;
      const isLL = seat === ll;
      const follows = state.tableCombo !== null && state.tableComboSeat !== seat;
      const counts = getPublicCounts(state);
      const enemies = isLL ? [0, 1, 2, 3].filter((s) => s !== seat) : [ll];
      const oppLeft = Math.min(...enemies.map((s) => counts[s]));

      if (!follows) {
        // Hypergeometric `_safe_lead` when any enemy has <= 2 cards
        const threats = enemies.map((e) => counts[e]).filter((n) => n <= 2);
        if (threats.length > 0) {
          const unseen = getUnseenStrengthCounts(state, seat);
          let poolSize = 0;
          for (let r = 3; r <= 17; r++) poolSize += unseen[r];
          const risks = playMoves.map((m) => {
            const c = comboOf(m)!;
            let ok = 1;
            for (const k of threats) ok *= 1 - beatProbHypergeo(c, unseen, poolSize, k);
            return { m, risk: 1 - ok, cost: leadCost(m) };
          });
          const minRisk = Math.min(...risks.map((r) => r.risk));
          const safe = risks.filter((r) => r.risk <= minRisk + 0.02);
          safe.sort((a, b) => a.cost - b.cost);
          return { move: safe[0].m, score: -safe[0].cost };
        }
        if (oppLeft === 1) {
          const multi = playMoves.filter((m) => (m.cards?.length ?? 0) > 1 && comboOf(m)!.bombPower === 0);
          if (multi.length > 0) {
            multi.sort((a, b) => leadCost(a) - leadCost(b));
            return { move: multi[0], score: -leadCost(multi[0]) };
          }
          playMoves.sort((a, b) => {
            const ca = comboOf(a)!;
            const cb = comboOf(b)!;
            return (cb.bombPower > 0 ? -1 : cb.mainValue) - (ca.bombPower > 0 ? -1 : ca.mainValue);
          });
          return { move: playMoves[0], score: 0 };
        }
        playMoves.sort((a, b) => leadCost(a) - leadCost(b));
        return { move: playMoves[0], score: -leadCost(playMoves[0]) };
      }

      // Follow
      const teammate = !isLL && state.tableComboSeat !== ll;
      if (teammate && passMove) return { move: passMove, score: 0 };

      const normal = playMoves.filter((m) => comboOf(m)!.bombPower === 0);
      const cheap = normal.filter(
        (m) => !hasHighCard(m) || oppLeft <= 6 || hand.length <= 6,
      );
      if (cheap.length > 0) {
        cheap.sort((a, b) => comboOf(a)!.mainValue - comboOf(b)!.mainValue);
        return { move: cheap[0], score: -comboOf(cheap[0])!.mainValue };
      }
      if (oppLeft <= 4 && playMoves.length > 0) {
        playMoves.sort((a, b) => comboOf(a)!.mainValue - comboOf(b)!.mainValue);
        return { move: playMoves[0], score: -comboOf(playMoves[0])!.mainValue };
      }
      return { move: passMove ?? playMoves[0], score: 0 };
    },
  };
}

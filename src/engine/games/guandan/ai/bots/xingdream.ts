/**
 * Faithful zero-peeking TypeScript port of xingdream/guandan (`client2.py`),
 * 2020 China National Computer Games Competition (Guandan) Top-8 4x16 matrix hand-partition bot.
 * Source: https://github.com/xingdream/guandan
 *
 * Implements the 4x16 suit-rank matrix structural decomposition:
 *   - Priority extraction: Straight Flushes (natural + wildcard) -> Bombs -> Straights -> Tubes -> Plates -> Triples/Full Houses -> Pairs -> Singles
 *   - Total bomb budget tracking (`zongzha`) + partner-cooperation yield + endgame sprint mode.
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { Card, Rank, Suit } from '../../../../core/types';
import { getGuandanRankStrength, isGuandanWildcard, STRAIGHT_WINDOWS } from '../../rules';
import type { GuandanState } from '../../types';
import { chooseSmartTributeMove, comboOf, findPassMove, getPublicCounts } from './common';

const SUITS: Suit[] = ['spade', 'heart', 'club', 'diamond'];

interface MatrixSummary {
  straightFlushes: number;
  bombs: number;
  totalBombs: number;
  straights: number;
  tubes: number;
  plates: number;
  triples: number;
  pairs: number;
  singles: number;
  turns: number;
}

/** Replicate xingdream's 4x16 matrix priority decomposition on a hand. */
function analyzeMatrix4x16(hand: readonly Card[], level: Rank): MatrixSummary {
  // mat[suitIdx][rank] where rank 2..14
  const mat = [
    new Int32Array(17),
    new Int32Array(17),
    new Int32Array(17),
    new Int32Array(17),
  ];
  let wilds = 0;
  let sj = 0;
  let bj = 0;

  for (const c of hand) {
    if (isGuandanWildcard(c, level)) wilds++;
    else if (c.rank === 15) sj++;
    else if (c.rank === 16) bj++;
    else {
      const si = SUITS.indexOf(c.suit);
      if (si >= 0) mat[si][c.rank]++;
    }
  }

  let straightFlushes = 0;
  let bombs = 0;

  // 1. Natural & wildcard straight flushes
  for (let si = 0; si < 4; si++) {
    for (const win of STRAIGHT_WINDOWS) {
      let missing = 0;
      for (const r of win.ranks) if (mat[si][r] === 0) missing++;
      if (missing === 0) {
        for (const r of win.ranks) mat[si][r]--;
        straightFlushes++;
      } else if (missing === 1 && wilds > 0) {
        for (const r of win.ranks) if (mat[si][r] > 0) mat[si][r]--;
        wilds--;
        straightFlushes++;
      }
    }
  }

  // Collapse across suits for rank counts
  const cnt = new Int32Array(17);
  for (let r = 2; r <= 14; r++) {
    cnt[r] = mat[0][r] + mat[1][r] + mat[2][r] + mat[3][r];
  }

  // 2. 4-joker rocket & bombs
  if (sj === 2 && bj === 2) {
    bombs++;
    sj = 0;
    bj = 0;
  }
  for (let r = 2; r <= 14; r++) {
    if (cnt[r] >= 4) {
      bombs++;
      cnt[r] = 0;
    }
  }

  // 3. Tubes (2 consecutive triples) & Plates (3 consecutive pairs)
  let tubes = 0;
  let plates = 0;
  for (let r = 2; r <= 13; r++) {
    if (cnt[r] >= 3 && cnt[r + 1] >= 3) {
      cnt[r] -= 3;
      cnt[r + 1] -= 3;
      tubes++;
    }
  }
  for (let r = 2; r <= 12; r++) {
    if (cnt[r] >= 2 && cnt[r + 1] >= 2 && cnt[r + 2] >= 2) {
      cnt[r] -= 2;
      cnt[r + 1] -= 2;
      cnt[r + 2] -= 2;
      plates++;
    }
  }

  // 4. Straights
  let straights = 0;
  for (const win of STRAIGHT_WINDOWS) {
    if (win.ranks.every((r) => cnt[r] >= 1)) {
      for (const r of win.ranks) cnt[r]--;
      straights++;
    }
  }

  // 5. Remaining triples, pairs, singles
  let triples = 0;
  let pairs = 0;
  let singles = 0;
  for (let r = 2; r <= 14; r++) {
    if (cnt[r] === 3) triples++;
    else if (cnt[r] === 2) pairs++;
    else if (cnt[r] === 1) singles++;
  }
  if (sj === 2) pairs++;
  else if (sj === 1) singles++;
  if (bj === 2) pairs++;
  else if (bj === 1) singles++;

  // Wildcards finish triples into bombs or patch singles
  while (wilds > 0) {
    if (triples > 0) {
      triples--;
      bombs++;
    } else if (singles > 0) {
      singles--;
      pairs++;
    } else {
      singles++;
    }
    wilds--;
  }

  const pairedTriples = Math.min(triples, pairs);
  const turns =
    straightFlushes +
    bombs +
    tubes +
    plates +
    straights +
    triples +
    (pairs - pairedTriples) +
    singles;

  return {
    straightFlushes,
    bombs,
    totalBombs: bombs + straightFlushes,
    straights,
    tubes,
    plates,
    triples,
    pairs,
    singles,
    turns,
  };
}

export function createXingdreamCompBot(): GameBot<GuandanState> {
  return {
    id: 'gd-xingdream-comp',
    chooseMove(state: GuandanState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1) return { move: legalMoves[0], score: 0 };
      if (state.phase === 'tribute') {
        return { move: chooseSmartTributeMove(state, seat, legalMoves), score: 0 };
      }

      const hand = state.hands[seat];
      const finish = legalMoves.find((m) => m.type === 'play' && m.cards?.length === hand.length);
      if (finish) return { move: finish, score: 500, winProb: 0.99 };

      const level = state.currentLevel;
      const counts = getPublicCounts(state);
      const partner = (seat + 2) % 4;
      const oppMin = Math.min(counts[(seat + 1) % 4] || 99, counts[(seat + 3) % 4] || 99);
      const isLead = state.tableCombo === null || state.tableComboSeat === seat;
      const partnerLed = !isLead && state.tableComboSeat === partner;
      const passMove = findPassMove(legalMoves);

      const base = analyzeMatrix4x16(hand, level);

      // Partner lead: always yield unless opponent is gone or partner already finished
      if (partnerLed && passMove) {
        if (counts[partner] <= 8 || state.tableCombo!.mainValue >= 10 || state.tableCombo!.bombPower > 0) {
          return { move: passMove, score: 0 };
        }
      }

      let bestMove = legalMoves[0];
      let bestScore = -Infinity;

      for (const m of legalMoves) {
        if (m.type === 'pass') {
          let s = partnerLed ? 40 : -15;
          if (!partnerLed && oppMin <= 4) s -= 60;
          if (state.tableCombo && state.tableCombo.bombPower > 0 && oppMin > 5 && hand.length > 7) {
            s += 25; // save bombs vs early enemy bomb
          }
          if (s > bestScore) {
            bestScore = s;
            bestMove = m;
          }
          continue;
        }

        const cards = m.cards ?? [];
        const c = comboOf(m)!;
        const idSet = new Set(cards.map((x) => x.id));
        const rem = hand.filter((x) => !idSet.has(x.id));
        const after = analyzeMatrix4x16(rem, level);

        // Matrix turn reduction + bomb/SF conservation
        let s = (base.turns - after.turns) * 28 + cards.length * 3.5;

        // Penalize breaking straight flushes or bombs when not playing a bomb
        if (c.bombPower === 0 && after.totalBombs < base.totalBombs) {
          s -= 55 * (base.totalBombs - after.totalBombs);
        }

        // Bomb timing economy (`zongzha` conservation)
        if (c.bombPower > 0) {
          if (isLead) {
            s -= rem.length <= 5 ? 5 : 95;
          } else {
            const enemyDangerous = oppMin <= 5 || (state.tableCombo?.bombPower ?? 0) > 0;
            const surplusBombs = base.totalBombs >= 3;
            s -= enemyDangerous ? 12 : surplusBombs ? 38 : 72;
            if (c.type === 'four_kings' && oppMin > 3 && rem.length > 5) s -= 35;
          }
        } else if (isLead) {
          // 2020 National Comp lead order: shed multi-card complexes (tubes/plates/straights/FH) low-first
          const shapeBonus: Record<string, number> = {
            tube: 24,
            plate: 22,
            straight: 20,
            full_house: 16,
            triple: 10,
            pair: 6,
            single: 0,
          };
          s += (shapeBonus[c.type] ?? 0) - c.mainValue * 2.1;
        } else {
          // Following enemy: minimal overshoot, respect partner
          s -= c.mainValue * 2.4;
          if (partnerLed) s -= 45;
          if (!partnerLed && oppMin <= 4) s += 30;
        }

        // Wildcard preservation penalty
        const wildsUsed = cards.filter((x) => isGuandanWildcard(x, level)).length;
        if (wildsUsed > 0 && c.bombPower === 0) {
          s -= wildsUsed * (c.cardCount >= 5 ? 4 : 18);
        }

        // Penalize leaving too many weak singles
        s -= Math.max(0, after.singles - base.singles) * 14;
        void getGuandanRankStrength;

        if (s > bestScore) {
          bestScore = s;
          bestMove = m;
        }
      }

      return { move: bestMove, score: bestScore };
    },
  };
}

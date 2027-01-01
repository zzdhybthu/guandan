import type { GameMove } from '../../../../core/registry';
import type { Card, Rank, Suit } from '../../../../core/types';
import type { GuandanCombo, GuandanState } from '../../types';
import { getGuandanRankStrength, isGuandanWildcard, STRAIGHT_WINDOWS } from '../../rules';
import { evaluateGuandanHand } from '../../moves';

/**
 * Strictly fair structural tribute/return-tribute selector used by bots that don't
 * provide a native tribute return heuristic. Never splits a bomb, straight flush, or
 * intact pair when an isolated low single exists, and evaluates remaining hand quality.
 */
export function chooseSmartTributeMove(
  state: GuandanState,
  seat: number,
  legalMoves: GameMove[],
): GameMove {
  if (legalMoves.length <= 1) return legalMoves[0];

  const hand = state.hands[seat];
  const level = state.currentLevel;

  // Count natural rank frequencies (excluding wildcards)
  const rankCounts = new Map<Rank, number>();
  const suitRanks = new Map<Suit, Set<Rank>>();
  for (const c of hand) {
    if (isGuandanWildcard(c, level)) continue;
    rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
    if (c.suit !== 'joker') {
      let s = suitRanks.get(c.suit);
      if (!s) {
        s = new Set();
        suitRanks.set(c.suit, s);
      }
      s.add(c.rank);
    }
  }

  let bestMove = legalMoves[0];
  let bestScore = -Infinity;

  for (const move of legalMoves) {
    const card = move.cards?.[0];
    if (!card) continue;
    const remaining = hand.filter((c) => c.id !== card.id);
    // Remaining hand structural strength (higher is better)
    let score = evaluateGuandanHand(remaining, level) * 3.0;
    const str = getGuandanRankStrength(card.rank, level);
    const cnt = rankCounts.get(card.rank) ?? 1;

    // Strongly prefer returning isolated single over breaking pairs/triples/bombs
    if (cnt === 1) score += 28;
    else if (cnt === 2) score -= 24;
    else if (cnt === 3) score -= 32;
    else if (cnt >= 4) score -= 90;

    // Avoid breaking a natural straight flush card
    if (card.suit !== 'joker') {
      const sset = suitRanks.get(card.suit);
      if (sset && sset.size >= 5) {
        for (const win of STRAIGHT_WINDOWS) {
          if (win.ranks.includes(card.rank) && win.ranks.every((r) => sset.has(r))) {
            score -= 60;
            break;
          }
        }
      }
    }

    // For return tribute, slightly prefer giving a smaller card (less helpful to enemy)
    // unless giving a middling isolated junk single (e.g. 6..9) preserves structure better.
    score -= str * 1.8;

    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }
  }

  return bestMove;
}

/**
 * Helper to find the pass move in legalMoves, or fallback to first legal move.
 */
export function findPassMove(legalMoves: GameMove[]): GameMove | undefined {
  return legalMoves.find((m) => m.type === 'pass');
}

/**
 * Helper to get the GuandanCombo metadata attached to a legal play move.
 */
export function comboOf(move: GameMove): GuandanCombo | undefined {
  return move.meta?.combo as GuandanCombo | undefined;
}

/**
 * Match a set of card IDs (plus optional combo type / interpretation key) back to an exact legal GameMove.
 */
export function matchCardsToLegalMove(
  legalMoves: GameMove[],
  cardIds: readonly string[],
  preferredType?: GuandanCombo['type'],
  preferredMainValue?: number,
): GameMove | undefined {
  if (cardIds.length === 0) return findPassMove(legalMoves);
  const targetSet = new Set(cardIds);
  const exactMatches: GameMove[] = [];

  for (const m of legalMoves) {
    if (m.type !== 'play' || !m.cards || m.cards.length !== cardIds.length) continue;
    let allMatch = true;
    for (const c of m.cards) {
      if (!targetSet.has(c.id)) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) exactMatches.push(m);
  }

  if (exactMatches.length === 1) return exactMatches[0];
  if (exactMatches.length > 1) {
    if (preferredType) {
      const byType = exactMatches.find((m) => {
        const c = comboOf(m);
        return c?.type === preferredType && (preferredMainValue === undefined || c.mainValue === preferredMainValue);
      });
      if (byType) return byType;
      const byTypeOnly = exactMatches.find((m) => comboOf(m)?.type === preferredType);
      if (byTypeOnly) return byTypeOnly;
    }
    return exactMatches[0];
  }

  // Fallback: match by exact (rank, suit) multiset in case duplicate deck copies swapped
  return undefined;
}

/**
 * Match by combo type + mainValue + cardCount + wild count (used when an external engine picks
 * a different deck copy of the same face, e.g. d1-spade-7 vs d0-spade-7).
 */
export function matchComboToLegalMove(
  legalMoves: GameMove[],
  type: GuandanCombo['type'],
  mainValue: number,
  cardCount: number,
  preferredFaceSig?: string,
): GameMove | undefined {
  const candidates = legalMoves.filter((m) => {
    const c = comboOf(m);
    return (
      m.type === 'play' &&
      c !== undefined &&
      c.type === type &&
      c.mainValue === mainValue &&
      c.cardCount === cardCount
    );
  });
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1 || !preferredFaceSig) return candidates[0];
  const exactFace = candidates.find((m) => faceSignature(m.cards ?? []) === preferredFaceSig);
  return exactFace ?? candidates[0];
}

export function faceSignature(cards: readonly Card[]): string {
  return cards
    .map((c) => `${c.suit}:${c.rank}`)
    .sort()
    .join('|');
}

/**
 * Safely compute public played cards from state.memory (strictly public information).
 */
export function getPublicPlayedCards(state: GuandanState): Card[] {
  const out: Card[] = [];
  for (let s = 0; s < 4; s++) {
    const arr = state.memory.playedBySeat[s];
    if (arr) out.push(...arr);
  }
  return out;
}

/**
 * Strictly public remaining hand counts for all 4 seats.
 */
export function getPublicCounts(state: GuandanState): [number, number, number, number] {
  return [
    state.memory.remainingCountsBySeat[0] ?? state.hands[0].length,
    state.memory.remainingCountsBySeat[1] ?? state.hands[1].length,
    state.memory.remainingCountsBySeat[2] ?? state.hands[2].length,
    state.memory.remainingCountsBySeat[3] ?? state.hands[3].length,
  ];
}

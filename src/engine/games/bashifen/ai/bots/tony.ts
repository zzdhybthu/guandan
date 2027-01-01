/**
 * Strictly fair (zero-peeking) adapter for Tony6838/games Tractor AI (MIT).
 * Source: https://github.com/Tony6838/games (`Tractor/js/{cards,rules,ai}.js`)
 *
 * Uses self-play tuned heuristic + determinized PIMC rollout (10 worlds x 4 tricks).
 */

import type { BotChoice, GameBot } from '../../../../ai/botTypes';
import type { GameMove } from '../../../../core/registry';
import type { Card, Suit } from '../../../../core/types';
import type { BashifenState } from '../../types';
import TonyAI from '../third-party/tony-tractor/ai.cjs';
import { buildLegalBashifenMove } from './common';

// Tony suit order: 0=spade, 1=heart, 2=club, 3=diamond
const SUIT_TO_TONY: Record<Suit, number> = {
  spade: 0,
  heart: 1,
  club: 2,
  diamond: 3,
  joker: -1,
};

function cardToTonyKind(c: Card): number {
  if (c.rank === 15) return 52;
  if (c.rank === 16) return 53;
  return SUIT_TO_TONY[c.suit] * 13 + (c.rank - 2);
}

function trumpToTony(trumpSuit: Suit | null): number | null {
  if (!trumpSuit || trumpSuit === 'joker') return null;
  return SUIT_TO_TONY[trumpSuit];
}

export function createTonyPimcBot(simWorlds = 10): GameBot<BashifenState> {
  const player = TonyAI.createPlayer({ params: { simWorlds, simTricks: 4, simCands: 5 } });

  return {
    id: 'bf-tony-pimc',
    chooseMove(state: BashifenState, seat: number, legalMoves: GameMove[]): BotChoice {
      if (legalMoves.length <= 1 && state.phase === 'playing') {
        return { move: legalMoves[0], score: 0 };
      }

      const idMap = new Map<number, Card>();
      const hand = state.hands[seat].map((c, idx) => {
        const id = idx + 1;
        idMap.set(id, c);
        return { id, kind: cardToTonyKind(c) };
      });

      // Reconstruct strictly public completed tricks from history
      const playEvents = state.history.filter((e) => e.actionType === 'play' && e.cards.length > 0);
      const completedPlays = playEvents.slice(0, Math.max(0, playEvents.length - state.currentTrick.length));
      const tricks: Array<{ leader: number; plays: Array<{ seat: number; kinds: number[] }> }> = [];
      for (let i = 0; i + 4 <= completedPlays.length; i += 4) {
        const slice = completedPlays.slice(i, i + 4);
        tricks.push({
          leader: slice[0].seat,
          plays: slice.map((e) => ({ seat: e.seat, kinds: e.cards.map(cardToTonyKind) })),
        });
      }

      const current =
        state.currentTrick.length > 0
          ? {
              leader: state.currentTrick[0].seat,
              plays: state.currentTrick.map((p) => ({
                seat: p.seat,
                kinds: p.cards.map(cardToTonyKind),
              })),
            }
          : null;

      const view = {
        seat,
        level: state.currentLevel,
        trump: trumpToTony(state.trumpSuit),
        dealer: state.bankerSeat,
        hand,
        handCounts: [
          state.hands[0].length,
          state.hands[1].length,
          state.hands[2].length,
          state.hands[3].length,
        ],
        tricks,
        current,
        buried:
          state.phase === 'playing' && seat === state.bankerSeat
            ? state.bottomCards.map(cardToTonyKind)
            : null,
        shownIds: [] as number[],
        defenderPoints: state.defenderPoints,
      };

      try {
        let chosenIds: number[];
        if (state.phase === 'burying') {
          chosenIds = player.chooseBury(view);
        } else if (!current) {
          chosenIds = player.chooseLead(view);
        } else {
          chosenIds = player.chooseFollow(view, { lead: current.plays[0].kinds });
        }
        const cards = chosenIds
          .map((id) => idMap.get(id))
          .filter((c): c is Card => Boolean(c));
        return { move: buildLegalBashifenMove(state, seat, cards, legalMoves), score: 0 };
      } catch {
        return { move: legalMoves[0], score: 0 };
      }
    },
  };
}

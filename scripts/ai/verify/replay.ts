import fs from 'node:fs';
import { getGamePlugin } from '../../../src/engine';
import { getMoveKey, type GameMove } from '../../../src/engine/core/registry';
import type { AnyGameState } from '../../../src/engine';
import type { TableReplay, RecordedDecision } from '../../../src/engine/ai/replay';
import { getGameAITiers } from '../../../src/engine/ai/roster';
import { analyzeGuandanCombo, canGuandanBeat } from '../../../src/engine/games/guandan/rules';
import { analyzeDdzCombo, canDdzBeat } from '../../../src/engine/games/doudizhu/rules';
import {
  analyzeBashifenPlay,
  canRuffLead,
  determineBashifenTrickWinner,
  getBottomMultiplier,
  isLegalBashifenFollow,
} from '../../../src/engine/games/bashifen/rules';
import { createDeck } from '../../../src/engine/core/random';
import { isDeepStrictEqual } from 'node:util';

export function checkDecision(state: AnyGameState, a: RecordedDecision): GameMove {
  const plugin = getGamePlugin(state.gameId);
  if (plugin.getCurrentSeat(state) !== a.seat || new Set(a.cardIds).size !== a.cardIds.length) {
    throw Error('Wrong actor or duplicate card');
  }
  const cards = a.cardIds.map((id) => {
    const card = state.hands[a.seat].find((c) => c.id === id);
    if (!card) throw Error('Actor does not hold ' + id);
    return card;
  });
  const move = { seat: a.seat, type: a.type, cards, label: a.type };
  if (a.type === 'play' && state.phase === 'playing') {
    if (state.gameId === 'guandan') {
      const combo = analyzeGuandanCombo(cards, state.currentLevel).find(
        (c) => (!a.interpretation || c.interpretationKey === a.interpretation) && canGuandanBeat(c, state.tableCombo),
      );
      if (combo) return { ...move, label: combo.label, meta: { combo } };
    } else if (state.gameId === 'doudizhu') {
      const combo = analyzeDdzCombo(cards);
      if (combo && canDdzBeat(combo, state.tableCombo)) return { ...move, label: combo.label, meta: { combo } };
    } else if (
      state.currentTrick.length
        ? isLegalBashifenFollow(
            cards,
            state.hands[a.seat],
            state.currentTrick[0].analysis,
            state.currentLevel,
            state.trumpSuit,
          ).legal
        : analyzeBashifenPlay(cards, state.currentLevel, state.trumpSuit).valid
    ) {
      return move;
    }
  } else if (a.type === 'bury' && state.phase === 'burying' && cards.length === 8) return move;
  else if (
    a.type === 'pass' &&
    !cards.length &&
    state.gameId !== 'bashifen' &&
    state.phase === 'playing' &&
    state.tableCombo
  ) {
    return move;
  } else if (a.type === 'bid' || a.type === 'tribute' || a.type === 'return_tribute') {
    const legal = plugin
      .generateLegalMoves(state, a.seat)
      .find(
        (m) =>
          m.type === a.type &&
          (a.type === 'bid' ? m.meta?.bid === a.bid && !cards.length : cards.length === 1 && m.cards?.[0].id === cards[0].id),
      );
    if (legal) return legal;
  }
  throw Error('Illegal recorded action on turn ' + state.turnCounter + ': ' + JSON.stringify(a));
}

function checkSettlement(state: AnyGameState) {
  const plays = state.history.filter((e) => e.actionType === 'play');
  if (state.gameId === 'guandan') {
    const counts = [27, 27, 27, 27];
    const order: number[] = [];
    for (const e of plays) {
      counts[e.seat] -= e.cards.length;
      if (!counts[e.seat]) order.push(e.seat);
    }
    for (let s = 0; s < 4; s++) if (!order.includes(s)) order.push(s);
    const result = state.roundResult!;
    if (
      !isDeepStrictEqual(order, result.finishOrder) ||
      result.winningTeam !== order[0] % 2 ||
      result.levelGain !== 4 - order.indexOf((order[0] + 2) % 4)
    ) {
      throw Error('Guandan finishing places differ');
    }
  } else if (state.gameId === 'doudizhu') {
    const counts = [0, 0, 0, 0];
    const landlord = state.landlordSeat!;
    for (const e of plays) counts[e.seat]++;
    const winner = plays.at(-1)!.seat;
    const spring = winner === landlord ? counts.every((n, s) => s === landlord || !n) : counts[landlord] === 1;
    const result = state.roundResult!;
    if (winner !== result.winnerSeat || (winner === landlord) !== result.landlordWon || spring !== result.isSpring) {
      throw Error('Landlord settlement differs');
    }
  } else {
    let points = 0;
    let bottomBonus = 0;
    let multiplier = 0;
    const cardPoints = (rank: number) => (rank === 5 ? 5 : rank === 10 || rank === 13 ? 10 : 0);
    if (!plays.length || plays.length % 4) throw Error('Incomplete tricks');
    for (let i = 0; i < plays.length; i += 4) {
      const lead = analyzeBashifenPlay(plays[i].cards, state.currentLevel, state.trumpSuit);
      const trick = plays.slice(i, i + 4).map((e, position) => {
        const analysis = position ? analyzeBashifenPlay(e.cards, state.currentLevel, state.trumpSuit) : lead;
        return { seat: e.seat, cards: e.cards, analysis, isRuff: position > 0 && canRuffLead(analysis, lead) };
      });
      const best = trick[determineBashifenTrickWinner(trick)];
      if (best.seat % 2 === state.bankerSeat % 2) continue;
      for (const play of trick) for (const c of play.cards) points += cardPoints(c.rank);
      if (i === plays.length - 4) {
        multiplier = getBottomMultiplier(best.analysis);
        bottomBonus = multiplier * state.bottomCards.reduce((n, c) => n + cardPoints(c.rank), 0);
      }
    }
    points += bottomBonus;
    const result = state.roundResult!;
    const flip = points >= 80;
    const gain = flip ? Math.floor((points - 80) / 40) : points === 0 ? 3 : points < 40 ? 2 : 1;
    if (
      points !== result.defenderPoints ||
      result.bottomBonus !== bottomBonus ||
      multiplier !== result.bottomMultiplier ||
      result.levelGain !== gain ||
      result.winningTeam !== (state.bankerSeat + Number(flip)) % 2
    ) {
      throw Error('Trick or bottom score differs');
    }
  }
}

export function verifyReplay(replay: TableReplay) {
  let state = replay.initial;
  if (replay.format !== 'table-round-v2' || !replay.actions.length) throw Error('Missing or unsupported replay format');
  const deck = createDeck(2);
  const physical = [...state.hands.flat(), ...(state.phase === 'bidding' ? state.bottomCards : [])];
  if (
    physical.length !== 108 ||
    new Set(physical.map((c) => c.id)).size !== 108 ||
    physical.some((c) => !deck.some((d) => d.id === c.id && d.rank === c.rank && d.suit === c.suit))
  ) {
    throw Error('Invalid starting deck');
  }
  const validTierIds = new Set(getGameAITiers(state.gameId).map((t) => t.id));
  let human = 0;
  let assisted = 0;
  let followedHints = 0;
  const plugin = getGamePlugin(state.gameId);
  for (const a of replay.actions) {
    const move = checkDecision(state, a);
    if (state.players[a.seat].isHuman) human++;
    if (a.aiTierId && !validTierIds.has(a.aiTierId)) {
      throw Error(`Unknown aiTierId in replay: ${a.aiTierId}`);
    }
    if (a.hint) {
      const { config, moveKey } = a.hint;
      if (!state.players[a.seat].isHuman || !config || !validTierIds.has(config.aiTierId) || !moveKey) {
        throw Error('Invalid hint record');
      }
      assisted++;
      if (getMoveKey(move) === moveKey) followedHints++;
    }
    const next = plugin.applyMove(state, move);
    if (next.turnCounter !== state.turnCounter + 1) throw Error('Rejected action at ' + state.turnCounter);
    state = next;
  }
  if (
    !plugin.isTerminal(state) ||
    !isDeepStrictEqual(JSON.parse(JSON.stringify(replay.result)), JSON.parse(JSON.stringify(state.roundResult)))
  ) {
    throw Error('Settlement mismatch');
  }
  checkSettlement(state);
  return { game: state.gameId, turns: replay.actions.length, human, assisted, followedHints, result: state.roundResult };
}

if (process.env.TABLE_REPLAY) {
  console.log(JSON.stringify(verifyReplay(JSON.parse(fs.readFileSync(process.env.TABLE_REPLAY, 'utf8'))), null, 2));
}

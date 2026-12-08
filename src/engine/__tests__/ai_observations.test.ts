import type { GuandanState } from '../games/guandan/types';
import { describe, expect, it, vi } from 'vitest';
import { aiClient } from '../../workers/aiClient';
import { getGamePlugin, type AnyGameState } from '..';
import { allHandsDeducible } from '../ai/observed';
import { getEpistemicProfile } from '../ai/epistemic';
import { evaluateRootShard, getMoveKey, getOrderedRootMoves, mergeSearch, searchBudget, solveBestMove } from '../ai/solver';
import { createDeck, createFastRng } from '../core/random';
import { determinizeWorld } from '../core/memory';
import { recordDecision, type TableReplay } from '../ai/replay';
import { makeGuandanDeal, makeDdzDeal, makeBashifenDeal } from '../../../scripts/ai/lib/deals';
import { DouDizhuPlugin, finalizeDdzDeal } from '../games/doudizhu/plugin';
import { landlordHandLikelihood } from '../games/doudizhu/ai/remainingHand';
import { straightSignal } from '../games/doudizhu/ai/straightSignal';
import { landlordRunout } from '../games/doudizhu/ai/runout';
import { analyzeDdzCombo } from '../games/doudizhu/rules';
import { generateDdzCombos } from '../games/doudizhu/moves';
import { planDdzLeads } from '../games/doudizhu/ai/plan';
import { GuandanPlugin } from '../games/guandan/plugin';
import { humanResponsePolicy } from '../games/guandan/ai/humanPolicy';
import { partitionGuandanHand } from '../games/guandan/ai/handPlan';
import { lastShownRank } from '../games/guandan/ai/retainedRank';
import { securedTrickPoints, defenderScoreCeiling } from '../games/bashifen/ai/scoreBounds';
import { guandanRunoutPlan } from '../games/guandan/ai/runout';
import { generateGuandanMoves } from '../games/guandan/moves';
import { winUtility } from '../games/doudizhu/ai/value';
import { BashifenPlugin, recommendBashifenDeclaration } from '../games/bashifen/plugin';
import { hiddenBuryEvidence } from '../games/bashifen/ai/bury';
import { addTractorPlans } from '../games/bashifen/moves';
import { analyzeBashifenPlay, getAvailableDeclarations } from '../games/bashifen/rules';
import { verifyReplay } from '../../../scripts/ai/verify/replay';

const make = { guandan: makeGuandanDeal, bashifen: makeBashifenDeal, doudizhu: makeDdzDeal };
const profile = { depthN: 8, vision: 'none' as const };
describe('Table observations, inference and replay', () => {
  it('refutes either a pass or a bomb when both are cooperative farmer wins', () => {
    for (const test of [
      {
        actor: 2, holder: 3, target: [6, 7, 8, 9, 10], choice: 'play',
        hands: [[12, 12], [14, 13, 11, 13], [2, 14, 14, 16, 2, 14, 16, 2, 10, 14], [2, 14, 2, 14, 2, 5, 2, 3, 15]]
      },
      {
        actor: 3, holder: 2, target: [13, 13, 13, 7], choice: 'pass',
        hands: [[7], [13, 8], [15, 14, 11, 10, 5, 12, 10, 5, 14, 8], [12, 12, 11, 12, 12, 16, 5, 6]]
      },
    ]) {
      const deck = createDeck(2);
      const take = (rank: number) => deck.splice(deck.findIndex(c => c.rank === rank), 1)[0];
      const state = {
        ...makeDdzDeal(71, 0, 0, profile, profile), currentTurnSeat: test.actor,
        hands: test.hands.map(hand => hand.map(take)), tableCombo: analyzeDdzCombo(test.target.map(take)), tableComboSeat: test.holder
      };
      const moves = DouDizhuPlugin.generateLegalMoves(state, test.actor);
      expect(moves).toHaveLength(2);
      const proof = DouDizhuPlugin.pruneEndgame!(state, test.actor, 'all', 16, moves, performance.now() + 1000);
      expect([...proof!.retained].map(move => move.type)).toEqual([test.choice]);
    }
  });
  it('can play the other pair of twos to retain the five-card club flush', () => {
    const base = makeGuandanDeal(17, 0, 0, profile, profile);
    const deck = createDeck(2);
    const take = (suit: string, rank: number) => deck.splice(deck.findIndex(c => c.suit === suit && c.rank === rank), 1)[0];
    const hand = [take('club', 2), take('spade', 2), take('heart', 11), take('club', 6),
    take('diamond', 2), take('club', 5), take('heart', 11)];
    const state: GuandanState = {
      ...base, currentLevel: 11, starterCard: null,
      hands: [hand, deck.slice(0, 8), deck.slice(8, 16), deck.slice(16, 24)]
    };
    const options = getOrderedRootMoves(GuandanPlugin, state, 0);
    const pairs = options.filter(m => m.cards?.length === 2 && m.cards.every(c => c.rank === 2));
    expect(pairs).toHaveLength(1);
    expect(pairs[0].cards!.map(c => c.suit).sort()).toEqual(['diamond', 'spade']);
    const after = GuandanPlugin.applyMove(state, pairs[0]);
    expect(after.hands[0]).toHaveLength(5);
    const finish = getOrderedRootMoves(GuandanPlugin, { ...after, currentTurnSeat: 0, tableCombo: null, tableComboSeat: null }, 0);
    expect(finish.some(m => m.cards?.length === 5 && getMoveKey(m).includes('|sf:club:6'))).toBe(true);
  });

  it('keeps the winning king for the forced last trick across 990 unknown-kitty layouts', () => {
    const base = makeBashifenDeal(317, 0, 0, profile, profile);
    const deck = createDeck(2);
    const take = (suit: string, rank: number) => deck.splice(deck.findIndex(c => c.suit === suit && c.rank === rank), 1)[0];
    const trumps = [14, 4, 3, 12, 13].map(rank => take('heart', rank));
    const sides = [3, 4, 6, 7, 8, 9, 11, 3, 4, 6, 7].map(rank => take('club', rank));
    let state: typeof base = {
      ...base, phase: 'playing', currentLevel: 2, trumpSuit: 'heart',
      currentTurnSeat: 0, trickLeaderSeat: 0, starterCard: null, declaration: null, defenderPoints: 70,
      hands: [[trumps[0], sides[0]], [trumps[1], sides[1]], [trumps[2], sides[2]], trumps.slice(3)],
      bottomCards: sides.slice(3), bottomRevealed: false,
      memory: { ...base.memory, playedCardIds: deck.map(c => c.id), remainingCountsBySeat: { 0: 2, 1: 2, 2: 2, 3: 2 } }
    };
    for (let seat = 0; seat < 3; seat++)
      state = BashifenPlugin.applyMove(state, { type: 'play', seat, cards: [trumps[seat]], label: 'play' });
    const moves = BashifenPlugin.generateLegalMoves(state, 3);
    const proof = BashifenPlugin.pruneEndgame!(state, 3, 'none', 16, moves, performance.now() + 2000);
    expect(proof?.layouts).toBe(990);
    expect([...proof!.retained].map(m => m.cards![0].rank)).toEqual([12]);
    for (const move of moves) {
      let cur = BashifenPlugin.applyMove(state, move);
      while (!cur.roundResult) cur = BashifenPlugin.applyMove(cur, BashifenPlugin.generateLegalMoves(cur, cur.currentTurnSeat)[0]);
      expect(cur.roundResult.defenderPoints).toBe(move.cards![0].rank === 12 ? 80 : 70);
    }
  });

  it('preserves a five-card wildcard run and counts either copy of an ordinary card', () => {
    const deck = createDeck(2);
    const hand = [4, 5, 6, 7, 9, 9].map(rank => deck.splice(deck.findIndex(c => c.rank === rank), 1)[0]);
    hand.push(deck.find(c => c.rank === 2 && c.suit === 'heart')!);
    const plan = partitionGuandanHand(hand, 2, 4096)!;
    expect(plan.before).toBe(2);
    const move = { type: 'play' as const, seat: 0, label: 'test' };
    expect(plan.gain({ ...move, cards: hand.slice(4, 6) })).toBe(1);
    for (const card of hand.slice(4, 6)) expect(plan.gain({ ...move, cards: [card] })).toBe(0);
    expect(plan.gain({ ...move, cards: hand.slice(0, 4).concat(hand[6]) })).toBe(1);
  });
  it('restores public cards to the hand that showed a single when inferring retained copies', () => {
    const initial = makeGuandanDeal(7088, 0, 0, profile, profile);
    const deck = createDeck(2);
    const take = (rank: number) => deck.splice(deck.findIndex(c => c.rank === rank), 1)[0];
    const shown = { seat: 1, turn: 1, actionType: 'play' as const, cards: [take(8)], label: '8', timestamp: 0 };
    const run = { ...shown, turn: 5, cards: [6, 7, 8, 9, 10].map(take) };
    const state = { ...initial, currentLevel: 3 as const, history: [shown, run] };
    const signal = lastShownRank(state, new Set([0, 2]))!;
    expect(signal.seat).toBe(1);
    expect(signal.count([take(8), take(8)])).toBe(3);
    expect(signal.count([])).toBe(1);
    expect(lastShownRank(state, new Set([0, 1, 2]))).toBeUndefined();
  });
  it('finds a three-lead Shanghai plan on a fifteen-card hand', () => {
    const deck = createDeck(2);
    const ranks = [7, 14, 10, 5, 11, 3, 14, 7, 3, 11, 6, 9, 8, 3, 3];
    const hand = ranks.map(rank => deck.splice(deck.findIndex(c => c.rank === rank), 1)[0]);
    const count = (n: number) => planDdzLeads(hand, n)({ seat: 0, type: 'play', label: 'whole hand', cards: hand }) / 16;
    expect(count(1)).toBe(5);
    for (const n of [8, 16, 48, 120]) expect(count(n)).toBe(3);
  });
  it('credits an unbeaten Tractor pair and keeps the multiplier of a pair already on the table', () => {
    const initial = makeBashifenDeal(12091, 0, 0, profile, profile);
    const deck = createDeck(2);
    const hearts = (rank: number) => deck.filter(c => c.suit === 'heart' && c.rank === rank);
    const trick = [0, 1].map((seat) => {
      const cards = hearts(seat === 0 ? 4 : 10);
      return { seat, cards, analysis: analyzeBashifenPlay(cards, 2, 'spade'), isRuff: false };
    });
    const state = {
      ...initial, currentLevel: 2 as const, trumpSuit: 'spade' as const, phase: 'playing' as const,
      bankerSeat: 0, defenderPoints: 20, currentTurnSeat: 2, currentTrick: trick,
      hands: [[], [], hearts(8), hearts(9)], bottomCards: [deck.find(c => c.suit === 'club' && c.rank === 10)!]
    };
    expect(securedTrickPoints(state)).toBe(20);
    expect(defenderScoreCeiling(state)).toBe(80);
    expect(securedTrickPoints({ ...state, hands: [[], [], hearts(13), hearts(9)] })).toBe(0);
    expect(securedTrickPoints({ ...state, hands: [[], [], deck.filter(c => c.suit === 'spade' && c.rank === 3), hearts(9)] })).toBe(0);
  });
  it('learns from an unextended Shanghai lead while allowing the player to keep a bomb', () => {
    const state = makeDdzDeal(44927, 0, 0, profile, profile);
    const deck = createDeck(2);
    const run = [3, 4, 5, 6, 7].map(rank => deck.find(c => c.rank === rank)!);
    const lead = { turn: 1, seat: 0, actionType: 'play' as const, cards: run, label: '顺子', timestamp: 0 };
    const board = { ...state, history: [lead], memory: { ...state.memory, playedCardIds: run.map(c => c.id) } };
    const visible = new Set([1]);
    const signal = straightSignal(board, visible)!;
    expect(signal.edges).toEqual([8]);
    const eights = deck.filter(c => c.rank === 8);
    const odds = (n: number) => signal.likelihood([eights.slice(0, n), [], [], []]);
    expect(odds(1)).toBeLessThan(odds(0));
    expect(odds(4)).toBeGreaterThan(odds(1));
    expect(straightSignal({ ...board, hands: board.hands.slice().reverse() }, visible)?.likelihood([eights, [], [], []])).toBe(odds(8));
    const reply = { ...lead, seat: 2, turn: 2, cards: [4, 5, 6, 7, 8].map(rank => deck.find(c => c.rank === rank && c.deckIndex === 1)!) };
    const later = { ...board, history: [lead, reply], memory: { ...board.memory, playedCardIds: [...run, ...reply.cards].map(c => c.id) } };
    expect(straightSignal(later, new Set([0, 1]))).toBeUndefined();
  });
  it('signals only to active Guandan seats that still cannot count the acting hand', () => {
    const shared = { depthN: 8, vision: 'teammate' as const };
    const { players } = makeGuandanDeal(311, 0, 0, shared, shared);
    expect(getEpistemicProfile(players, 0, [])).toEqual({ blindAllies: 0, blindRivals: 1 });
    expect(getEpistemicProfile(players, 0, [2])).toEqual({ blindAllies: 0, blindRivals: 0 });
    const blind = players.map(p => ({ ...p, isHuman: true }));
    expect(getEpistemicProfile(blind, 0, [2])).toEqual({ blindAllies: 0, blindRivals: 1 });
    expect(getEpistemicProfile(blind, 0, [2, 1])).toEqual({ blindAllies: 0, blindRivals: 0 });
  });
  it('distinguishes landlord opening counts used at a search cutoff', () => {
    const deal = makeDdzDeal(981, 0, 0, profile, profile);
    const hash = (counts: number[]) => DouDizhuPlugin.hashState({ ...deal, playCountBySeat: { ...counts } });
    expect(new Set([[0, 0, 0, 0], [1, 0, 0, 0], [2, 0, 0, 0], [2, 0, 1, 0]].map(hash)).size).toBe(4);
    expect(hash([2, 0, 1, 0])).toBe(hash([4, 3, 1, 0]));
  });
  it('infers a hidden landlord hand using only the public position and the proposed hand', () => {
    const deal = makeDdzDeal(409, 0, 0, profile, profile);
    const deck = createDeck(2);
    const pair = deck.filter(c => c.rank === 11).slice(0, 2);
    const tableCombo = generateDdzCombos(pair, null).find(c => c.type === 'pair')!;
    const state = {
      ...deal, tableCombo, tableComboSeat: 0, currentTurnSeat: 1,
      memory: { ...deal.memory, remainingCountsBySeat: { ...deal.memory.remainingCountsBySeat, 0: 5 } }
    };
    const candidate = { ...state, hands: [deck.filter(c => c.rank === 14).slice(0, 4).concat(deck.find(c => c.rank === 13)!), ...state.hands.slice(1)] };
    const swapped = { ...state, hands: [state.hands[2], state.hands[1], state.hands[0], state.hands[3]] };
    const weight = landlordHandLikelihood(state, 1, 'none')!(candidate);
    expect(weight).toBeGreaterThan(0);
    expect(landlordHandLikelihood(swapped, 1, 'none')!(candidate)).toBe(weight);
    expect(landlordHandLikelihood(state, 1, 'teammate')).toBeUndefined();
    expect(landlordHandLikelihood(state, 0, 'none')).toBeUndefined();
    expect(landlordHandLikelihood({ ...state, tableComboSeat: 2 }, 1, 'none')).toBeUndefined();
  });
  it('values an available Guandan partnership finish under promotion and ace reset rules', () => {
    const initial = makeGuandanDeal(1381, 0, 0, profile, profile);
    const deck = createDeck(2);
    const head = {
      ...initial, phase: 'playing' as const, finishOrder: [0], currentTurnSeat: 2,
      tableCombo: null, tableComboSeat: null, hands: [[], [deck[4]], [deck[6]], [deck[8]]]
    };
    const value = GuandanPlugin.evaluateEndgame!;
    expect(value(head, 0, true, Infinity)).toBe(1750);
    const ace = {
      ...head, currentLevel: 14 as const, bankerTeam: 0 as const,
      teamLevels: [14, 2] as typeof head.teamLevels, aceAttempts: [2, 0] as [number, number]
    };
    expect(value(ace, 0, true, Infinity)).toBe(5000);
    expect(value(ace, 1, true, Infinity)).toBe(-5000);
    const third = { ...ace, finishOrder: [0, 1], currentTurnSeat: 3, hands: [[], [], [deck[6]], [deck[8]]] };
    expect(value(third, 0, true, Infinity)).toBe(1250 - 2200);
    expect(value(third, 0, false, Infinity)).toBe(GuandanPlugin.evaluateState(third, 0));
  });
  it('can keep an opposing head from clearing ace by taking second and third', () => {
    const deal = makeGuandanDeal(10771, 0, 0, profile, profile);
    const deck = createDeck(2);
    const take = (rank: number) => deck.splice(deck.findIndex(c => c.rank === rank), 1)[0];
    const hands = [[take(16), take(3)], [], [], [take(4), take(5)]];
    const state = {
      ...deal, phase: 'playing' as const, currentTurnSeat: 0, currentLevel: 14 as const,
      bankerTeam: 1 as const, teamLevels: [2, 14] as typeof deal.teamLevels, aceAttempts: [0, 2] as [number, number],
      finishOrder: [1, 2], hands, tableCombo: null, tableComboSeat: null,
      memory: { ...deal.memory, playedCardIds: deck.map(c => c.id), remainingCountsBySeat: { 0: 2, 1: 0, 2: 0, 3: 2 } }
    };
    const prove = GuandanPlugin.proveRunout!(state, 0, 'none', 8)!;
    const moves = GuandanPlugin.generateLegalMoves(state, 0);
    const safe = moves.find(move => move.cards?.length === 1 && move.cards[0].rank === 16)!;
    const exposed = moves.find(move => move.cards?.length === 1 && move.cards[0].rank === 3)!;
    expect(prove(safe)).toBe(3);
    expect(prove(exposed)).toBe(0);
    let end = GuandanPlugin.applyMove(state, safe);
    while (!GuandanPlugin.isTerminal(end)) {
      const forced = GuandanPlugin.generateLegalMoves(end, end.currentTurnSeat);
      expect(forced).toHaveLength(1);
      end = GuandanPlugin.applyMove(end, forced[0]);
    }
    expect(end.roundResult?.levelGain).toBe(1);
    expect(end.roundResult?.aceResetToTwo).toBe(true);
    expect(prove.settlementScore).toBe(GuandanPlugin.evaluateState(end, 0));
  });
  it('remembers a failed pair follow when assigning unseen cards in Tractor', () => {
    const deal = makeBashifenDeal(701, 0, 0, profile, profile);
    const deck = createDeck(2);
    const take = (suit: string, rank: number) => deck.splice(deck.findIndex(c => c.suit === suit && c.rank === rank), 1)[0];
    const hands = [
      [take('club', 5), take('club', 5), take('club', 9), take('club', 9)],
      [take('club', 6), take('club', 7), take('club', 8), take('spade', 3)],
      [take('diamond', 3), take('spade', 4), take('heart', 4), take('diamond', 4)],
      [take('club', 6), take('club', 7), take('club', 10), take('club', 10)],
    ];
    const bottomCards = deck.splice(0, 8);
    let state = {
      ...deal, phase: 'playing' as const, hands, bottomCards, currentTurnSeat: 0,
      currentLevel: 2 as const, trumpSuit: 'heart' as const, starterCard: null, declaration: null,
      memory: { ...deal.memory, remainingCountsBySeat: { 0: 4, 1: 4, 2: 4, 3: 4 }, playedCardIds: deck.map(c => c.id) }
    } as typeof deal;
    for (let seat = 0; seat <= 1; seat++) {
      state = BashifenPlugin.applyMove(state, { type: 'play', seat, cards: hands[seat].slice(0, 2), label: 'play' });
    }
    expect(state.currentTurnSeat).toBe(2);
    for (let seed = 0; seed < 64; seed++) {
      const world = BashifenPlugin.createDeterminizedState(state, 2, 'none', seed);
      const clubs = world.hands[1].filter(c => c.suit === 'club' && c.rank !== 2).map(c => c.rank);
      expect(clubs).not.toContain(6);
      expect(clubs).not.toContain(7);
      expect(new Set(clubs).size).toBe(clubs.length);
    }
  });
  it('saves the bank for either unknown allocation when following the penultimate trick', () => {
    const base = makeBashifenDeal(51, 0, 0, profile, profile), deck = createDeck(2);
    const take = (suit: string, rank: number) => deck.splice(deck.findIndex(c => c.suit === suit && c.rank === rank), 1)[0];
    const hands = [[take('club', 5), take('club', 13)], [take('club', 4)], [take('joker', 16)], [take('club', 6)]];
    const currentTrick = [14, 3, 7].map((rank, i) => {
      const cards = [take('club', rank)];
      return { seat: i + 1, cards, analysis: analyzeBashifenPlay(cards, 2, 'heart'), isRuff: false };
    });
    const bottomCards = deck.splice(0, 8);
    const state = {
      ...base, phase: 'playing' as const, currentTurnSeat: 0, hands, bottomCards,
      bankerSeat: 0, currentLevel: 2 as const, trumpSuit: 'heart' as const, defenderPoints: 70,
      isFirstRound: false, declaration: null, trickLeaderSeat: 1, currentTrick, history: [],
      memory: {
        ...base.memory, playedCardIds: [...deck, ...currentTrick.flatMap(p => p.cards)].map(c => c.id),
        remainingCountsBySeat: { 0: 2, 1: 1, 2: 1, 3: 1 }
      }
    };
    const moves = BashifenPlugin.generateLegalMoves(state, 0);
    const proof = BashifenPlugin.pruneEndgame!(state, 0, 'teammate', 8, moves, Infinity)!;
    expect(proof.layouts).toBe(2);
    expect([...proof.retained].map(m => m.cards![0].rank)).toEqual([5]);
    expect(BashifenPlugin.pruneEndgame!(state, 0, 'teammate', 7, moves, Infinity)).toBeUndefined();
    for (const [a, b] of [[1, 3], [3, 1]]) for (const move of moves) {
      let cur = BashifenPlugin.applyMove({ ...state, hands: [hands[0], hands[a], hands[2], hands[b]] }, move);
      while (!cur.roundResult) cur = BashifenPlugin.applyMove(cur, BashifenPlugin.generateLegalMoves(cur, cur.currentTurnSeat)[0]);
      expect(cur.roundResult.winningTeam).toBe(move.cards![0].rank === 5 ? 0 : 1);
    }
  });
  it('saves a ten for partner across every compatible unknown kitty', () => {
    const base = makeBashifenDeal(235222562, 0, 0, profile, profile), deck = createDeck(2);
    const take = (id: string) => deck.splice(deck.findIndex(c => c.id === id), 1)[0];
    const hands = [['d0-heart-6'], ['d0-club-9', 'd1-club-10'], ['d0-spade-14', 'd1-spade-12'], ['d0-spade-7']].map(h => h.map(take));
    const bottomCards = ['d1-spade-6', 'd1-spade-9', 'd0-spade-11', 'd0-spade-8', 'd1-spade-8', 'd0-diamond-2', 'd1-club-3', 'd1-diamond-3'].map(take);
    const trick = ['d1-spade-2', 'd1-diamond-11'].map((id, i) => {
      const cards = [take(id)];
      return { seat: (3 + i) % 4, cards, analysis: analyzeBashifenPlay(cards, 5, 'heart'), isRuff: false };
    });
    const state: typeof base = {
      ...base, phase: 'playing', currentLevel: 5, trumpSuit: 'heart', hands, bottomCards,
      currentTurnSeat: 1, trickLeaderSeat: 3, currentTrick: trick, defenderPoints: 125, bankerSeat: 0,
      bottomRevealed: false, starterCard: null, declaration: null, history: [],
      memory: {
        ...base.memory, remainingCountsBySeat: { 0: 1, 1: 2, 2: 2, 3: 1 }, playedCardIds: [...deck, ...trick.flatMap(t => t.cards)].map(c => c.id),
        voidSuitsBySeat: { 0: ['spade'], 1: ['diamond'], 2: ['trump', 'club', 'diamond'], 3: [] }
      }
    };
    const legal = BashifenPlugin.generateLegalMoves(state, 1);
    const proof = BashifenPlugin.pruneEndgame!(state, 1, 'teammate', 120, legal, Infinity)!;
    expect(proof.layouts).toBeGreaterThan(1);
    expect([...proof.retained].map(m => m.cards![0].rank)).toEqual([9]);
    const advice = solveBestMove(BashifenPlugin, state, 1, { depthN: 120, vision: 'teammate', baseSeed: 61, timeBudgetMs: 1000 });
    expect(advice.suggestedMoves.map(m => m.cards![0].rank)).toEqual([9]);
    const alternative = { ...state, hands: [[bottomCards[6]], ...hands.slice(1)], bottomCards: bottomCards.map((c, i) => i === 6 ? hands[0][0] : c) };
    const same = BashifenPlugin.pruneEndgame!(alternative, 1, 'teammate', 120, legal, Infinity)!;
    expect(same.layouts).toBe(proof.layouts);
    expect([...same.retained]).toEqual([...proof.retained]);
    expect(BashifenPlugin.smallWorlds!(state, 1, 'teammate', 32)).toBeUndefined();
  });
  it('infers a hidden kitty from a proposed layout and public banker plays', () => {
    const deal = makeBashifenDeal(701, 0, 0, profile, profile);
    const state = BashifenPlugin.applyMove(deal, BashifenPlugin.generateLegalMoves(deal, 0)[0]);
    const seat = 1;
    const proposal = BashifenPlugin.createDeterminizedState(state, seat, 'none', 701939);
    const bank = state.hands[0].slice(), kitty = state.bottomCards.slice();
    [bank[0], kitty[0]] = [kitty[0], bank[0]];
    const other = { ...state, hands: [bank, ...state.hands.slice(1)], bottomCards: kitty };
    const evidence = hiddenBuryEvidence(state, seat, 'none')!(proposal);
    expect(Number.isFinite(evidence)).toBe(true);
    expect(hiddenBuryEvidence(other, seat, 'none')!(proposal)).toBe(evidence);
    expect(hiddenBuryEvidence(state, 0, 'none')).toBeUndefined();
    expect(hiddenBuryEvidence(state, 2, 'teammate')).toBeUndefined();
  });
  it('can throw both established club pairs while holding the loose queen', () => {
    const base = makeBashifenDeal(716, 0, 0, profile, profile);
    const deck = createDeck(2);
    const hand = deck.filter(c => c.suit === 'club' && (c.rank === 3 || c.rank === 9 || c.rank === 12 && c.deckIndex === 0)
      || c.suit === 'heart' && c.rank === 6 && c.deckIndex === 0);
    const state = {
      ...base, phase: 'playing' as const, currentTrick: [], trumpSuit: 'spade' as const, currentLevel: 2 as const,
      hands: [hand, ...base.hands.slice(1)]
    };
    const before = BashifenPlugin.generateLegalMoves(state, 0);
    const both = (move: typeof before[number]) => move.cards?.length === 4 && move.cards.every(c => c.rank === 3 || c.rank === 9);
    expect(before.some(both)).toBe(false);
    expect(addTractorPlans(state, 0, before).some(both)).toBe(true);
  });
  it('leads the low card directly when an unknown kitty cannot hide every blocker', () => {
    const base = makeBashifenDeal(98, 1, 0, profile, profile);
    const deck = createDeck(2);
    const take = (id: string) => deck.splice(deck.findIndex(c => c.id === id), 1)[0];
    const clubLow = take('d0-club-3'), clubAce = take('d0-club-14');
    const hand = [clubLow, clubAce, ...deck.filter(c => c.suit !== 'club').slice(0, 23).map(c => take(c.id))];
    const bottom = deck.splice(0, 8);
    const state = {
      ...base, phase: 'playing' as const, trumpSuit: 'spade' as const, currentLevel: 2 as const,
      currentTurnSeat: 0, bankerSeat: 1, bottomCards: bottom, bottomRevealed: false, currentTrick: [],
      hands: [hand, deck.slice(0, 25), deck.slice(25, 50), deck.slice(50)], history: [],
      memory: { ...base.memory, playedCardIds: [], remainingCountsBySeat: { 0: 25, 1: 25, 2: 25, 3: 25 } }
    };
    const moves = BashifenPlugin.generateLegalMoves(state, 0);
    const attempt = moves.find(m => m.cards?.length === 2 && m.cards.includes(clubLow) && m.cards.includes(clubAce))!;
    expect(attempt).toBeDefined();
    expect(BashifenPlugin.equivalentAttempts!(state, 0, 'none', moves)?.has(attempt)).toBe(true);
    const accepted = BashifenPlugin.applyMove(state, attempt).currentTrick[0].cards;
    expect(accepted.map(c => c.id)).toEqual([hand[0].id]);
    const forced = solveBestMove(BashifenPlugin, state, 0, { depthN: 120, vision: 'none', timeBudgetMs: 50, baseSeed: 123 });
    expect(forced.suggestedMoves.some(m => getMoveKey(m) === getMoveKey(attempt))).toBe(false);
  });
  it('predicts an expert Tractor reply from the replying hand and public tricks', () => {
    const deal = makeBashifenDeal(701, 0, 0, profile, profile);
    const bury = BashifenPlugin.generateLegalMoves(deal, deal.bankerSeat)[0];
    const state = BashifenPlugin.applyMove(deal, bury), seat = state.currentTurnSeat;
    const legal = BashifenPlugin.generateLegalMoves(state, seat);
    const positions = [(seat + 1) % 4, (seat + 3) % 4];
    const otherHands = state.hands.slice();
    [otherHands[positions[0]], otherHands[positions[1]]] = [otherHands[positions[1]], otherHands[positions[0]]];
    const predict = BashifenPlugin.prepareHumanPolicy!;
    const scored = legal.map(predict(state, seat, true, true)!);
    expect(scored).not.toEqual(legal.map(predict(state, seat, true, false)!));
    expect(scored).toEqual(legal.map(predict({ ...state, hands: otherHands }, seat, true, true)!));
  });
  it('keeps a proved Tractor exclusion when another worker times out', () => {
    const first = { type: 'pass' as const, seat: 0, label: 'save the bank' };
    const other = { ...first, label: 'give up the bank' };
    const base = { nodesSearched: 12, achievedDepth: 8, usedApprox: false };
    const result = mergeSearch([first, other], [
      { ...base, scoresByIndex: [{ index: 0, score: 0 }], dominatedRootIndices: [1] },
      { ...base, usedApprox: true, scoresByIndex: [{ index: 0, score: 20 }, { index: 1, score: 100, visits: 3 }] },
    ], 0, profile, performance.now());
    expect(result.move).toBe(first);
    expect(result.stats.topCandidates).toHaveLength(1);
  });
  it('updates a Guandan seat’s pass odds from its own public history', () => {
    const deal = makeGuandanDeal(237, 0, 0, profile, profile), leader = deal.currentTurnSeat;
    const single = GuandanPlugin.generateLegalMoves(deal, leader).find(move => move.cards?.length === 1)!;
    const state = GuandanPlugin.applyMove(deal, single), seat = state.currentTurnSeat;
    const pass = GuandanPlugin.generateLegalMoves(state, seat).find(move => move.type === 'pass')!;
    const history = (actionType: 'play' | 'pass', actor: number) => Array.from({ length: 6 }, (_, turn) => ({
      turn, seat: actor, actionType, cards: actionType === 'play' ? single.cards! : [], label: '', timestamp: 0
    }));
    const score = (actions: typeof state.history) => humanResponsePolicy({ ...state, history: actions }, seat)(pass);
    expect(score(history('pass', seat))).toBeGreaterThan(score(history('play', seat)));
    expect(score(history('pass', leader))).toBe(score([]));
  });
  it('settles a forced last trick at a visible Tractor endgame cutoff', () => {
    const deal = makeBashifenDeal(701, 0, 0, profile, profile);
    const cards = createDeck(2).filter(c => c.suit === 'club');
    const hands = [3, 14, 5, 10].map(rank => [cards.find(c => c.rank === rank)!]);
    const state = {
      ...deal, phase: 'playing' as const, hands, currentTurnSeat: 0, defenderPoints: 70,
      currentLevel: 2 as const, trumpSuit: 'spade' as const, bottomCards: [], currentTrick: []
    };
    let end: typeof deal = state;
    for (let seat = 0; seat < 4; seat++) {
      const moves = BashifenPlugin.generateLegalMoves(end, seat);
      expect(moves).toHaveLength(1);
      end = BashifenPlugin.applyMove(end, moves[0]);
    }
    expect(end.roundResult?.winningTeam).toBe(1);
    const frontier = BashifenPlugin.evaluateEndgame!;
    expect(frontier(state, 1, true)).toBe(BashifenPlugin.evaluateState(end, 1));
    expect(frontier(state, 1, false)).toBe(BashifenPlugin.evaluateState(state, 1));
  });
  it('distinguishes a completed requested depth from a terminal proof on the same Tractor deal', () => {
    const deal = makeBashifenDeal(701, 0, 0, profile, profile);
    const stock = createDeck(2);
    const hands = [[3, 8], [4, 13], [5, 9], [7, 10]].map(ranks => ranks.map(rank =>
      stock.splice(stock.findIndex(c => c.suit === 'club' && c.rank === rank), 1)[0]));
    const state = {
      ...deal, phase: 'playing' as const, currentLevel: 2 as const, trumpSuit: 'spade' as const,
      hands, currentTrick: [], currentTurnSeat: 0, trickLeaderSeat: 0, defenderPoints: 65
    };
    const rootMoveIndices = getOrderedRootMoves(BashifenPlugin, state, 0).map((_, i) => i);
    const spec = { vision: 'all' as const, worldSeed: 31, timeBudgetMs: 400, rootMoveIndices };
    const shallow = evaluateRootShard(BashifenPlugin, state, 0, { ...spec, depthN: 1 });
    expect(shallow.usedApprox).toBe(false);
    expect(shallow.terminalSolved).not.toBe(true);
    const complete = evaluateRootShard(BashifenPlugin, state, 0, { ...spec, depthN: 8 });
    expect(complete.terminalSolved).toBe(true);
  });
  it('recognizes a legal farmer exit at a landlord endgame cutoff', () => {
    const deal = makeDdzDeal(8219, 0, 1, profile, profile);
    const deck = createDeck(2);
    const single = (rank: number) => deck.find(c => c.rank === rank)!;
    const hands = [[single(3), single(4)], [single(10)], [single(7), single(8)], [single(5), single(6)]];
    const state = { ...deal, currentTurnSeat: 1, hands };
    const target = (rank: number) => generateDdzCombos([single(rank)], null)[0];
    const frontier = DouDizhuPlugin.evaluateEndgame!;
    expect(frontier({ ...state, tableCombo: target(9), tableComboSeat: 0 }, 0)).toBe(1200);
    expect(frontier({ ...state, tableCombo: target(9), tableComboSeat: 0 }, 1)).toBe(-1200);
    expect(Math.abs(frontier({ ...state, tableCombo: target(11), tableComboSeat: 0 }, 0))).toBeLessThan(1200);
  });
  it('covers a partner queen to cash the last card when both covers and passes win under perfect defence', () => {
    const seed = 9102759, deal = makeDdzDeal(seed, 2, 0, profile, profile);
    const deck = createDeck(2);
    const take = (rank: number) => deck.splice(deck.findIndex(c => c.rank === rank), 1)[0];
    const hands = [[4, 13], [7, 4, 8, 14], [10], [5, 3, 4]].map(h => h.map(take));
    const tableCombo = generateDdzCombos([take(12)], null)[0];
    const state = {
      ...deal, hands, currentTurnSeat: 0, tableComboSeat: 3, tableCombo,
      players: deal.players.map(p => ({ ...p, isHuman: p.seat === 3 }))
    };
    const result = solveBestMove(DouDizhuPlugin, state, 0, { depthN: 120, vision: 'all', baseSeed: seed, timeBudgetMs: 1000 });
    expect(result.stats.topCandidates.slice(0, 2).map(m => m.score)).toEqual([1200, 1200]);
    expect(result.move.cards?.[0].rank).toBe(13);
  });

  it('leads a three to keep the win even if either fellow farmer chooses poorly', () => {
    const seed = 37118958, deal = makeDdzDeal(seed, 1, 0, profile, profile);
    const deck = createDeck(2);
    const take = (rank: number) => deck.splice(deck.findIndex(card => card.rank === rank), 1)[0];
    const hands = [[3, 10], [8, 4], [3, 3], [4, 7, 6, 13]].map(hand => hand.map(take));
    const state = {
      ...deal, hands, currentTurnSeat: 0, tableCombo: null, tableComboSeat: null,
      memory: { ...deal.memory, playedCardIds: deck.map(c => c.id), remainingCountsBySeat: { 0: 2, 1: 2, 2: 2, 3: 4 } }
    };
    for (const vision of ['teammate', 'all'] as const) {
      const result = solveBestMove(DouDizhuPlugin, state, 0, { depthN: 120, vision, baseSeed: seed, timeBudgetMs: 1200 });
      expect(result.move.cards?.map(c => c.rank)).toEqual([3]);
    }
  });

  it('passes on a weak opening even when an immediate maximum bid is legal', () => {
    const base = makeDdzDeal(757421 + 2 * 193, 2, 0, profile, profile);
    const bottom = new Set(base.bottomCards.map(c => c.id));
    const state = finalizeDdzDeal({
      ...base, hands: base.hands.map(h => h.filter(c => !bottom.has(c.id))),
      rolePref: 'bid', bottomCardsRevealed: false, highestBid: 0, landlordSeat: null, bidStarterSeat: 2
    });
    const result = solveBestMove(DouDizhuPlugin, state, 2, {
      vision: 'none', depthN: 120,
      baseSeed: 4832, timeBudgetMs: 2500, determinizationCount: 64
    });
    expect(result.move.meta?.bid).toBe(0);
  });

  it('keeps a suit choice that preserves a wild-card straight flush in a short ending', () => {
    const deck = createDeck(2);
    const take = (suit: string, rank: number) => deck.splice(deck.findIndex(c => c.suit === suit && c.rank === rank), 1)[0];
    const hand = [take('spade', 3), take('diamond', 3), take('spade', 4), take('spade', 5), take('spade', 6), take('heart', 2)];
    const state = {
      ...makeGuandanDeal(93, 0, 0, profile, profile), currentLevel: 2 as const,
      hands: [hand, deck.slice(0, 2), deck.slice(2, 4), deck.slice(4, 6)]
    };
    const singles = generateGuandanMoves(state, 0).filter(m => m.cards?.length === 1 && m.cards[0].rank === 3);
    expect(singles.map(m => m.cards![0].suit).sort()).toEqual(['diamond', 'spade']);
  });
  it('can keep a pair of aces for a triple when attaching natural pairs to a double airplane', () => {
    const stock = createDeck(2), digits = '  23456789TJQKAYX';
    const take = (face: string) => stock.splice(stock.findIndex(c => c.rank === digits.indexOf(face)), 1)[0];
    const hand = [...'AAKKKQQQQQQJ4444422TTT99933'].map(take);
    const state = makeDdzDeal(9487, 2, 0, profile, profile);
    state.hands[2] = hand;
    const roots = getOrderedRootMoves(DouDizhuPlugin, state, 2);
    const target = [...'22TTT99933'].sort().join('');
    expect(roots.some(m => m.cards?.map(c => digits[c.rank]).sort().join('') === target)).toBe(true);
  });
  it('can carry a low pair as two airplane wings without spending either entry', () => {
    const deck = createDeck(2);
    const hand = [3, 3, 3, 4, 4, 4, 5, 5, 2, 15, 7, 7, 7, 7, 9, 9, 9, 9].map(rank =>
      deck.splice(deck.findIndex(c => c.rank === rank), 1)[0]);
    const airplanes = generateDdzCombos(hand, null).filter(c => c.type === 'airplane_singles');
    expect(airplanes.some(c => c.cards.map(x => x.rank).sort((a, b) => a - b).join() === '3,3,3,4,4,4,5,5')).toBe(true);
  });

  it('values regaining lead with a bomb only when the remaining pair can be cashed', () => {
    const deck = createDeck(2);
    const take = (r: number) => deck.splice(deck.findIndex(c => c.rank === r), 1)[0];
    const hands = [[3, 3, 3, 3, 7, 7], [14, 14, 14, 14], [8, 8, 8], [9, 9]].map(h => h.map(take));
    const state = { ...makeGuandanDeal(93, 0, 0, profile, profile), currentLevel: 2 as const, hands };
    const bomb = generateGuandanMoves(state, 0).find(m => m.cards?.length === 4)!;
    const enemyHolds = guandanRunoutPlan(state, 0, 16, () => state, 1)!;
    const safe = { ...state, hands: [hands[0], hands[1].slice(0, 2), hands[2], hands[3]] };
    const regained = guandanRunoutPlan(safe, 0, 16, () => safe, 1)!;
    expect(regained(bomb)).toBe(75);
    expect(enemyHolds(bomb)).toBeLessThan(regained(bomb));
  });

  it('can lead into a visible partner’s finishing pair and accounts for an intervening landlord', () => {
    const deal = makeDdzDeal(3901, 0, 0, profile, profile), deck = createDeck(2);
    const take = (rank: number) => deck.splice(deck.findIndex(c => c.rank === rank), 1)[0];
    const hands = [[take(9), take(8), take(7)], [take(6), take(6)], [take(3), take(4)], [take(5), take(5), take(12)]];
    const state = {
      ...deal, phase: 'playing' as const, currentTurnSeat: 3, hands, tableCombo: null, tableComboSeat: null,
      memory: { ...deal.memory, remainingCountsBySeat: { 0: 3, 1: 2, 2: 2, 3: 3 }, playedCardIds: deck.map(c => c.id) }
    };
    const lead = DouDizhuPlugin.generateLegalMoves(state, 3).find(m => m.cards?.length === 2)!;
    expect(landlordRunout(state, 3, 'teammate', 3)(lead)).toBe(3);
    expect(landlordRunout(state, 3, 'none', 3)(lead)).toBe(0);
    expect(landlordRunout(state, 3, 'all', 2)(lead)).toBe(0);
    const blockingHands = [...hands];
    blockingHands[0] = [hands[0][0], take(9), hands[0][1]];
    expect(landlordRunout({ ...state, hands: blockingHands }, 3, 'all', 3)(lead)).toBe(0);
    const after = DouDizhuPlugin.applyMove(state, lead);
    const pass = DouDizhuPlugin.generateLegalMoves(after, 0);
    expect(pass.map(m => m.type)).toEqual(['pass']);
    const partner = DouDizhuPlugin.applyMove(after, pass[0]);
    const finish = DouDizhuPlugin.generateLegalMoves(partner, 1).find(m => m.cards?.length === 2)!;
    expect(DouDizhuPlugin.applyMove(partner, finish).roundResult?.landlordWon).toBe(false);
  });
  it('uses the publicly drawn starting queen to rule out a rival pair without seeing either rival hand', () => {
    const base = makeGuandanDeal(1419, 3, 0, profile, profile), stock = createDeck(2);
    const take = (rank: number) => stock.splice(stock.findIndex(card => card.rank === rank), 1)[0];
    const hands = [[11, 11, 3], [12, 4], [], [12]].map(hand => hand.map(take));
    const state = {
      ...base, currentLevel: 2 as const, hands, finishOrder: [2], currentTurnSeat: 0, tableCombo: null,
      starterCard: hands[3][0], memory: { ...base.memory, playedCardIds: stock.map(c => c.id), remainingCountsBySeat: { 0: 3, 1: 2, 2: 0, 3: 1 } }
    };
    const pair = GuandanPlugin.generateLegalMoves(state, 0).find(m => m.cards?.length === 2)!;
    expect(GuandanPlugin.proveRunout!(state, 0, 'none', 16)!(pair)).toBeGreaterThan(0);
    expect(GuandanPlugin.proveRunout!({ ...state, starterCard: null }, 0, 'none', 16)!(pair)).toBe(0);
  });
  it('keeps head by leading the level card before a seven even if the partner will not cooperate', () => {
    const deal = makeGuandanDeal(716866795, 1, 0, profile, profile), deck = createDeck(2);
    const take = (rank: number) => deck.splice(deck.findIndex(c => c.rank === rank), 1)[0];
    const hands = [[3, 11, 13, 4], [7, 10], [7], [9, 9, 4, 3, 5, 4, 8, 3, 5, 3, 2, 5, 9]].map(h => h.map(take));
    const st = { ...deal, hands, currentLevel: 10 as const, teamLevels: [10, 13] as GuandanState['teamLevels'], currentTurnSeat: 1, starterCard: null };
    const moves = GuandanPlugin.generateLegalMoves(st, 1);
    const proof = GuandanPlugin.pruneEndgame!(st, 1, 'all', 120, moves, performance.now() + 300)!;
    expect([...proof.retained].map(m => m.cards?.[0].rank)).toEqual([10]);
    expect(GuandanPlugin.pruneEndgame!(st, 1, 'none', 120, moves, performance.now() + 300)).toBeUndefined();
  });

  it('passes a six with a king when the partner can beat it and the publicly identified landlord five cannot', () => {
    const deal = makeDdzDeal(74420141, 2, 0, profile, profile), stock = createDeck(2);
    const take = (rank: number) => stock.splice(stock.findIndex(c => c.rank === rank), 1)[0];
    const hands = [[13, 3, 4], [14], [5], [7, 14]].map(h => h.map(take));
    const tableCombo = generateDdzCombos([stock.find(c => c.rank === 6)!], null)[0];
    const st = {
      ...deal, hands, currentTurnSeat: 0, tableComboSeat: 3, tableCombo, landlordCard: hands[2][0], bottomCards: [],
      rolePref: 'draw' as const, bottomCardsRevealed: true, memory: {
        ...deal.memory, playedCardIds: stock.map(c => c.id),
        playedBySeat: { 0: [], 1: [], 2: [], 3: stock }, remainingCountsBySeat: { 0: 3, 1: 1, 2: 1, 3: 2 }
      }
    };
    const alternate = { ...st, hands: [hands[0], [hands[3][0]], hands[2], [hands[1][0], hands[3][1]]] };
    for (const layout of [st, alternate]) {
      const moves = DouDizhuPlugin.generateLegalMoves(layout, 0);
      const proof = DouDizhuPlugin.pruneEndgame!(layout, 0, 'none', 120, moves, performance.now() + 300)!;
      expect([...proof.retained].map(m => m.type)).toEqual(['pass']);
      expect(solveBestMove(DouDizhuPlugin, layout, 0, { depthN: 120, vision: 'none', baseSeed: 17, timeBudgetMs: 300 }).move.type).toBe('pass');
    }
  });

  it('can lead a farmer winner even if a partner chooses to cover and go out', () => {
    const deal = makeDdzDeal(911, 0, 0, profile, profile), stock = createDeck(2);
    const take = (rank: number) => stock.splice(stock.findIndex(card => card.rank === rank), 1)[0];
    const hands = [[take(6), take(7)], [take(13), take(3)], [take(14)], [take(4), take(4)]];
    const state = { ...deal, currentTurnSeat: 1, landlordSeat: 0, tableCombo: null, tableComboSeat: null, hands };
    const move = DouDizhuPlugin.generateLegalMoves(state, 1).find(m => m.cards?.[0].rank === 13)!;
    expect(landlordRunout(state, 1, 'all', 5)(move)).toBe(5);
    const following = DouDizhuPlugin.applyMove(state, move);
    for (const reply of DouDizhuPlugin.generateLegalMoves(following, 2)) {
      let cur = DouDizhuPlugin.applyMove(following, reply);
      while (!DouDizhuPlugin.isTerminal(cur)) {
        const moves = DouDizhuPlugin.generateLegalMoves(cur, cur.currentTurnSeat);
        expect(moves).toHaveLength(1);
        cur = DouDizhuPlugin.applyMove(cur, moves[0]);
      }
      expect(cur.roundResult?.landlordWon).toBe(false);
    }
    const extra = { ...state, hands: hands.map((hand, s) => s === 2 ? [...hand, take(5)] : hand) };
    expect(landlordRunout(extra, 1, 'all', 5)(move)).toBe(0);
    const landlordCover = { ...state, hands: [hands[2], hands[1], hands[0], hands[3]] };
    expect(landlordRunout(landlordCover, 1, 'all', 5)(move)).toBe(0);
  });
  it('preserves the farmer’s unassisted win and every alternative hint on a 15-card board', () => {
    const deal = makeDdzDeal(972163023, 2, 0, profile, profile);
    const deck = createDeck(2);
    const take = (rank: number) => deck.splice(deck.findIndex(c => c.rank === rank), 1)[0];
    const hands = [[14, 13], [9, 4, 12, 10, 11], [2, 12, 4], [12, 12, 7, 11, 7]].map(ranks => ranks.map(take));
    const target = take(3);
    const state = {
      ...deal, hands, currentTurnSeat: 0, tableComboSeat: 3, tableCombo: analyzeDdzCombo([target]),
      bottomCards: [], bottomCardsRevealed: false, landlordCard: target,
      memory: { ...deal.memory, playedCardIds: [...deck, target].map(c => c.id) }
    };
    for (const vision of ['teammate', 'all'] as const) {
      const choices = getOrderedRootMoves(DouDizhuPlugin, state, 0);
      expect(choices.some(m => m.type === 'pass')).toBe(true);
      const proof = DouDizhuPlugin.pruneEndgame!(state, 0, vision, 120, choices, performance.now() + 300);
      expect([...proof!.retained].map(m => m.cards?.[0]?.rank).sort()).toEqual([13, 14]);
      const tips = solveBestMove(DouDizhuPlugin, state, 0, { vision, depthN: 120, baseSeed: 972163023, timeBudgetMs: 400 }).suggestedMoves;
      expect(tips.length).toBeGreaterThan(0);
      expect(tips.every(m => m.type === 'play' && [13, 14].includes(m.cards![0].rank))).toBe(true);
    }
  });

  it('uses only publicly assigned bottom cards to rule out a higher pair', () => {
    const base = makeDdzDeal(329, 0, 1, profile, profile), stock = createDeck(2);
    const take = (r: number) => stock.splice(stock.findIndex(c => c.rank === r), 1)[0];
    const hands = [[take(5), take(14)], [take(13), take(13), take(3)], [take(14)], [take(8)]];
    const unseenBottom = stock.slice(0, 7);
    const otherFive = stock.find(c => c.rank === 5 && c.suit === hands[0][0].suit)!;
    const state = {
      ...base, currentTurnSeat: 1, hands, rolePref: 'bid' as const, tableCombo: null, tableComboSeat: null,
      bottomCards: [hands[0][0], ...unseenBottom], bottomCardsRevealed: true,
      memory: {
        ...base.memory, playedCardIds: stock.map(c => c.id), playedBySeat: { 0: unseenBottom, 1: [], 2: [otherFive], 3: [] },
        remainingCountsBySeat: { 0: 2, 1: 3, 2: 1, 3: 1 }
      }
    };
    const lead = DouDizhuPlugin.generateLegalMoves(state, 1).find(m => m.cards?.length === 2)!;
    expect(landlordRunout(state, 1, 'none', 5)(lead)).toBe(5);
    expect(landlordRunout({ ...state, bottomCardsRevealed: false }, 1, 'none', 5)(lead)).toBe(0);
    const otherLayout = { ...state, hands: [state.hands[0].slice(0, 1).concat(hands[3]), hands[1], hands[2], [hands[0][1]]] };
    expect(landlordRunout(otherLayout, 1, 'none', 5)(lead)).toBe(5);
    // The same public five played by the landlord might have been their
    // exposed copy. The farmers cannot tell the two decks apart by face.
    const ambiguous = { ...state, memory: { ...state.memory, playedBySeat: { 0: [...unseenBottom, otherFive], 1: [], 2: [], 3: [] } } };
    expect(landlordRunout(ambiguous, 1, 'none', 5)(lead)).toBe(0);
  });
  it('requires two unbeatable leads before certifying the ninth-ply Landlord finish', () => {
    const base = makeDdzDeal(93, 0, 1, profile, profile);
    function position(opposingRank: number) {
      const stock = createDeck(2);
      const hands = [[2, 10, 3], [7], [8], [opposingRank]].map(hand => hand.map(rank =>
        stock.splice(stock.findIndex(card => card.rank === rank), 1)[0]));
      return {
        ...base, hands, rolePref: 'bid' as const, bottomCards: [], bottomCardsRevealed: false,
        memory: { ...base.memory, playedCardIds: stock.map(card => card.id), remainingCountsBySeat: { 0: 3, 1: 1, 2: 1, 3: 1 } }
      };
    }
    for (const rank of [9, 11]) {
      const state = position(rank);
      const lead = DouDizhuPlugin.generateLegalMoves(state, 0).find(m => m.cards?.[0].rank === 2)!;
      expect(landlordRunout(state, 0, 'none', 8)(lead)).toBe(0);
      expect(landlordRunout(state, 0, 'none', 9)(lead)).toBe(rank === 9 ? 9 : 0);
    }
  });
  it.each([
    { own: [2, 12, 10, 3], length: 13 },
    { own: [2, 13, 12, 10, 3], length: 17 },
  ])('proves consecutive landlord leads only when the $length-ply finish is reachable', ({ own, length }) => {
    const base = makeDdzDeal(93, 0, 1, profile, profile);
    for (const lastOpponent of [9, 11]) {
      const stock = createDeck(2);
      const hands = [own, [7], [8], [lastOpponent]].map(hand => hand.map(rank =>
        stock.splice(stock.findIndex(card => card.rank === rank), 1)[0]));
      const state = {
        ...base, hands, rolePref: 'bid' as const, bottomCards: [], bottomCardsRevealed: false,
        memory: {
          ...base.memory, playedCardIds: stock.map(card => card.id),
          remainingCountsBySeat: { 0: own.length, 1: 1, 2: 1, 3: 1 }
        }
      };
      const lead = DouDizhuPlugin.generateLegalMoves(state, 0).find(m => m.cards?.[0].rank === 2)!;
      expect(landlordRunout(state, 0, 'none', length - 1)(lead)).toBe(0);
      expect(landlordRunout(state, 0, 'none', length)(lead)).toBe(lastOpponent === 9 ? length : 0);
      if (lastOpponent === 9) {
        const prove = landlordRunout(state, 0, 'all', length);
        const legal = DouDizhuPlugin.generateLegalMoves(state, 0);
        const result = solveBestMove(DouDizhuPlugin, state, 0, { vision: 'all', depthN: length, baseSeed: 73, timeBudgetMs: 2 });
        expect(result.stats.achievedDepth).toBe(length);
        for (const candidate of result.stats.topCandidates) {
          const move = legal.find(m => getMoveKey(m) === candidate.moveKey)!;
          expect(prove.winsAlone(prove(move))).toBe(true);
        }
      }
    }
  });
  it('certifies only observation-safe landlord runouts and settles all new wins without stakes', () => {
    const plugin = DouDizhuPlugin;
    const stock = createDeck(2);
    const take = (rank: number) => stock.splice(stock.findIndex(c => c.rank === rank), 1)[0];
    const hands = [[take(2), take(3), take(3)], [take(7)], [take(8)], [take(9)]];
    const base = makeDdzDeal(93, 0, 1, profile, profile);
    const state = {
      ...base, hands, rolePref: 'bid' as const, bottomCards: [], bottomCardsRevealed: false,
      memory: { ...base.memory, playedCardIds: stock.map(c => c.id), remainingCountsBySeat: { 0: 3, 1: 1, 2: 1, 3: 1 } }
    };
    const play = plugin.generateLegalMoves(state, 0).find(m => m.cards?.length === 1 && m.cards[0].rank === 2)!;
    expect(landlordRunout(state, 0, 'none', 5)(play)).toBe(5);
    expect(landlordRunout(state, 0, 'none', 4)(play)).toBe(0);
    const joker = stock.find(c => c.rank === 16)!;
    const threat = {
      ...state, hands: [hands[0], [joker], hands[2], hands[3]], memory: {
        ...state.memory,
        playedCardIds: stock.filter(c => c !== joker).map(c => c.id).concat(hands[1][0].id)
      }
    };
    expect(landlordRunout(threat, 0, 'none', 5)(play)).toBe(0);
    for (const bid of [1, 2, 3]) {
      let cur = plugin.applyMove({ ...state, highestBid: bid }, play);
      for (let actor = 1; actor <= 3; actor++)
        cur = plugin.applyMove(cur, plugin.generateLegalMoves(cur, actor).find(m => m.type === 'pass')!);
      cur = plugin.applyMove(cur, plugin.generateLegalMoves(cur, 0).find(m => m.cards?.length === 2)!);
      expect(cur.roundResult?.landlordWon).toBe(true);
      expect(cur.roundResult).not.toHaveProperty('multiplier');
      expect(plugin.evaluateState(cur, 1)).toBe(1200);
    }
  });

  it.each([
    [[5, 5, 5, 3, 3], [8, 8, 8, 6, 7], 5],
    [[5, 5, 5, 3, 3], [8, 8, 8, 6, 6], 0],
    [[5, 5, 5, 6, 6, 6, 3, 3, 4, 4], [7, 7, 7, 8, 8, 8, 3, 3, 4, 9], 5],
    [[5, 5, 5, 6, 6, 6, 3, 3, 4, 4], [7, 7, 7, 8, 8, 8, 3, 3, 4, 4], 0],
  ] as const)('checks the pair wings before certifying consecutive leads', (lead, reply, expected) => {
    const stock = createDeck(2);
    const take = (rank: number) => stock.splice(stock.findIndex(c => c.rank === rank), 1)[0];
    const cards = lead.map(take);
    const base = makeDdzDeal(71, 0, 1, profile, profile);
    const state = { ...base, hands: [[...cards, take(2)], reply.map(take), [take(9)], [take(10)]] };
    const combo = analyzeDdzCombo(cards)!;
    const move = { type: 'play' as const, seat: 0, cards, label: combo.label, meta: { combo } };
    expect(landlordRunout(state, 0, 'all', 5)(move)).toBe(expected);
  });

  it('keeps a four-of-a-kind with a pair as a legal six-card exit', () => {
    const stock = createDeck(2);
    const hand = [...stock.filter(c => c.rank === 7).slice(0, 4), ...stock.filter(c => c.rank === 3).slice(0, 2)];
    const combos = generateDdzCombos(hand, null, true);
    expect(combos.some(c => c.type === 'four_two_singles' && c.cards.length === 6)).toBe(true);
    expect(planDdzLeads(hand)({ seat: 0, type: 'play', cards: hand, label: 'finish' })).toBe(16);
  });

  it('can follow a three-triple airplane with pairs from two bomb ranks', () => {
    const stock = createDeck(2);
    const take = (rank: number) => stock.splice(stock.findIndex(c => c.rank === rank), 1)[0];
    const hand = [4, 4, 4, 5, 5, 5, 6, 6, 6, 7, 7, 7, 7, 7, 7, 9, 9, 9, 9].map(take);
    const target = analyzeDdzCombo([3, 3, 3, 4, 4, 4, 5, 5, 5, 10, 10, 11, 11, 12, 12].map(take))!;
    for (const table of [null, target]) {
      const reply = generateDdzCombos(hand, table).find(c => c.type === 'airplane_pairs' && c.mainValue === 6 && c.chainLength === 3);
      expect(reply?.cards).toHaveLength(15);
      expect(reply?.cards.filter(c => c.rank === 7)).toHaveLength(4);
      expect(reply?.cards.filter(c => c.rank === 9)).toHaveLength(2);
    }
  });

  it('keeps both interpretations reachable when four eights extend an airplane', () => {
    const stock = createDeck(2);
    const hand = [4, 4, 4, 5, 5, 5, 6, 6, 6, 7, 7, 7, 8, 8, 8, 8, 9, 9, 9, 9, 10, 10]
      .map(rank => stock.splice(stock.findIndex(c => c.rank === rank), 1)[0]);
    const forms = generateDdzCombos(hand, null).filter(c => c.cardCount === 20);
    expect(forms.some(c => c.type === 'airplane_singles' && c.chainLength === 5)).toBe(true);
    expect(forms.some(c => c.type === 'airplane_pairs' && c.mainValue === 7 && c.chainLength === 4)).toBe(true);
  });

  it.each(['guandan', 'bashifen', 'doudizhu'] as const)('%s gives the same restricted decision when unseen faces are reassigned', (game) => {
    const plugin = getGamePlugin(game);
    const state = make[game](179, 0, 0, profile, profile);
    // At this decision seat 0 is banker/landlord or leads the shedding game.
    // Keep the published starter/declaration/bottom in its actual location.
    const changed = { ...state, hands: state.hands.map((h) => h.slice()) };
    [changed.hands[1], changed.hands[3]] = [changed.hands[3], changed.hands[1]];
    for (const vision of ['none', 'teammate'] as const) {
      const options = { depthN: 8, baseSeed: 39, determinizationCount: 3, timeBudgetMs: 7000, vision };
      const a = solveBestMove(plugin, state, 0, options);
      const b = solveBestMove(plugin, changed, 0, options);
      expect(getMoveKey(a.move)).toBe(getMoveKey(b.move));
      expect(a.stats.topCandidates).toEqual(b.stats.topCandidates);
    }
  });
  it('values landlord and farmer terminal wins purely by winning team', () => {
    const root = makeDdzDeal(19, 0, 0, profile, profile);
    for (const won of [false, true]) {
      const end = {
        ...root,
        roundResult: { landlordWon: won, winnerSeat: won ? 0 : 1, baseBid: 1, isSpring: false, summary: '' },
      };
      const springEnd = { ...end, roundResult: { ...end.roundResult, isSpring: true } };
      const value = winUtility(end, 1, root, 0);
      expect(winUtility(end, 0, root, 0)).toBe(-value);
      expect(Math.sign(value)).toBe(won ? 1 : -1);
      expect(Math.abs(winUtility(springEnd, 1, root, 0))).toBe(Math.abs(value));
    }
  });
  it('bases a drawing-phase trump hint on owned and publicly visible cards', () => {
    const root = makeBashifenDeal(701, 0, 0, profile, profile);
    const deck = createDeck(2);
    const own = deck.filter(c => c.suit === 'heart');
    const rest = deck.filter(c => c.suit !== 'heart');
    const st = { ...root, phase: 'drawing' as const, declaration: null, hands: [own.slice(0, 22), rest.slice(0, 19), rest.slice(19, 38), rest.slice(38, 57)], history: [] };
    const a = recommendBashifenDeclaration(st, 0, 'none', 120);
    const b = recommendBashifenDeclaration({ ...st, hands: [st.hands[0], st.hands[3], st.hands[2], st.hands[1]] }, 0, 'none', 120);
    expect(a).toBeDefined();
    expect(getAvailableDeclarations(st.hands[0], 0, st.currentLevel, null)).toContainEqual(a);
    expect(b).toEqual(a);
  });
  it('allows the farmers jointly to deduce the landlord after the auction', () => {
    const st = makeDdzDeal(67, 1, 0, profile, profile);
    expect(allHandsDeducible(st, 0, 'teammate')).toBe(true);
    expect(allHandsDeducible(st, 1, 'teammate')).toBe(false);
    const world = getGamePlugin('doudizhu').createDeterminizedState(st, 0, 'teammate', 452);
    expect(world.hands[1].map((c) => c.id).sort()).toEqual(st.hands[1].map((c) => c.id).sort());
    for (const bid of [1, 2, 3]) {
      const plugin = getGamePlugin('doudizhu');
      expect(plugin.evaluateState({ ...st, highestBid: bid }, 0) + plugin.evaluateState({ ...st, highestBid: bid }, 1)).toBe(0);
    }
  });
  it('matches seats and bottom together without ever assigning a revealed trump to a trump-void seat', () => {
    const deck = createDeck(2);
    const pool = deck.filter((c) => c.deckIndex === 0 && ['heart', 'spade', 'club'].includes(c.suit) && [3, 4, 5].includes(c.rank));
    const restricted = pool.find((c) => c.suit === 'heart')!;
    for (let seed = 0; seed < 100; seed++) {
      const w = determinizeWorld({
        deckCount: 2, seatCount: 4, visibleHands: { 0: [] },
        remainingCountsBySeat: { 0: 0, 1: 3, 2: 2, 3: 2 }, playedCardIds: deck.filter((c) => !pool.includes(c)).map((c) => c.id),
        voidSuitsBySeat: { 1: ['trump'], 2: ['club'], 3: ['spade'] }, isTrumpSuitFn: (c) => c.suit === 'heart',
        possibleOwners: new Map([[restricted.id, [2, -1]]]), unknownBottomCount: 2, seed
      });
      expect(w.hands.map((h) => h.length)).toEqual([0, 3, 2, 2]);
      expect([...w.hands.flat(), ...w.sampledBottom].map((c) => c.id).sort()).toEqual(pool.map((c) => c.id).sort());
      expect(w.hands[1].some((c) => c.suit === 'heart')).toBe(false);
      expect(w.hands[2].some((c) => c.suit === 'club')).toBe(false);
      expect(w.hands[3].some((c) => c.suit === 'spade')).toBe(false);
      expect([...w.hands[2], ...w.sampledBottom].some((c) => c.id === restricted.id)).toBe(true);
    }
  });
  it.each(['guandan', 'bashifen', 'doudizhu'] as const)('%s round-trips a whole table replay and detects an altered play', (game) => {
    const plugin = getGamePlugin(game);
    let st: AnyGameState = make[game](3991, 0, 0, profile, profile);
    st.players[0] = { ...st.players[0], isHuman: true };
    const replay: TableReplay = { initial: st, format: 'table-round-v1', actions: [], result: null };
    const rng = createFastRng(83);
    while (!plugin.isTerminal(st)) {
      const seat = plugin.getCurrentSeat(st);
      const choices = plugin.generateLegalMoves(st, seat);
      const move = choices[Math.floor(rng() * choices.length)];
      replay.actions.push(recordDecision(st, move, seat === 0 ? { config: profile, moveKey: getMoveKey(move) } : undefined));
      st = plugin.applyMove(st, move);
    }
    replay.result = st.roundResult;
    const summary = verifyReplay(JSON.parse(JSON.stringify(replay)));
    expect(summary.assisted).toBe(summary.human);
    expect(summary.followedHints).toBe(summary.assisted);
    expect(summary.human).toBeGreaterThan(0);
    replay.actions[0].cardIds = ['invented-card'];
    expect(() => verifyReplay(replay)).toThrow();
  });
  it('recovers a legal decision if a Worker never responds', async () => {
    const terminate = vi.fn();
    vi.stubGlobal('Worker', class { postMessage() { } terminate = terminate; });
    try {
      const state = makeGuandanDeal(1169, 0, 0, profile, profile);
      const result = await aiClient.solve('guandan', state, 0, { depthN: 120, vision: 'none', timeBudgetMs: 15 });
      expect(result.stats.workersUsed).toBe(0);
      expect(terminate).toHaveBeenCalled();
      expect(getGamePlugin('guandan').applyMove(state, result.move).turnCounter).toBe(1);
    } finally { aiClient.cancelAll(); vi.unstubAllGlobals(); }
  });
  it('accepts all 120 ordered depth budgets within the decision envelope', () => {
    let previous = 0;
    for (let n = 1; n <= 120; n++) {
      const budget = searchBudget(n);
      expect(budget).toBeGreaterThanOrEqual(previous);
      expect(budget).toBeLessThan(10000);
      previous = budget;
    }
  });
});

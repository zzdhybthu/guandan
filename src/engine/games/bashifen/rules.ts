import { Card, RANK_LABELS, Rank, SUIT_NAMES_ZH, SUIT_SYMBOLS, Suit } from '../../core/types';
import {
  BashifenComponent,
  BashifenDeclaration,
  BashifenPlayAnalysis,
  BashifenTrickPlay,
  EffectiveSuit,
} from './types';

export function getCardPoints(card: Card): number {
  if (card.rank === 5) return 5;
  if (card.rank === 10 || card.rank === 13) return 10;
  return 0;
}

export function getBashifenLevelGain(defenderPoints: number) {
  if (defenderPoints === 0) return 3;
  if (defenderPoints < 40) return 2;
  if (defenderPoints < 80) return 1;
  return Math.floor((defenderPoints - 80) / 40);
}

export function sumPoints(cards: readonly Card[]): number {
  let total = 0;
  for (const c of cards) total += getCardPoints(c);
  return total;
}

export function isTrumpCard(card: Card, level: Rank, trumpSuit: Suit | null): boolean {
  if (card.suit === 'joker') return true;
  if (card.rank === level) return true;
  if (trumpSuit && trumpSuit !== 'joker' && card.suit === trumpSuit) return true;
  return false;
}

export function getEffectiveSuit(card: Card, level: Rank, trumpSuit: Suit | null): EffectiveSuit {
  if (isTrumpCard(card, level, trumpSuit)) return 'trump';
  return card.suit as EffectiveSuit;
}

/**
 * Returns consecutive ordering integer within a card's effective suit
 * so that adjacent values (diff === 1) form valid Tractors (拖拉机)!
 *
 * Non-trump suit: 2..14 skipping `level` -> 1..12
 * Trump suit (with suit):
 *   natural trump 2..14 skipping `level` -> 1..12
 *   off-suit level cards -> 13
 *   main-suit level cards -> 14
 *   Small Joker -> 15
 *   Big Joker -> 16
 * No-trump ('joker'):
 *   level cards -> 13
 *   Small Joker -> 14
 *   Big Joker -> 15
 */
export function getBashifenOrderValue(card: Card, level: Rank, trumpSuit: Suit | null): number {
  const isNoTrump = trumpSuit === 'joker';
  if (card.rank === 16) return isNoTrump ? 15 : 16;
  if (card.rank === 15) return isNoTrump ? 14 : 15;
  if (card.rank === level) {
    if (isNoTrump) return 13;
    return card.suit === trumpSuit ? 14 : 13;
  }
  // Natural rank 2..14 excluding level -> contiguous 1..12
  return card.rank < level ? card.rank - 1 : card.rank - 2;
}

/**
 * Unique identity key for exact matching pairs in 2-deck Bashifen:
 * Two identical cards (same suit & rank) form a pair!
 */
export function exactCardKey(card: Card): string {
  return `${card.suit}:${card.rank}`;
}

/**
 * Decomposes a same-effective-suit list of cards into maximal tractors, pairs, and singles.
 */
export function decomposeSameSuit(
  cards: readonly Card[],
  level: Rank,
  trumpSuit: Suit | null,
): BashifenComponent[] {
  if (cards.length === 1) {
    return [{ type: 'single', tractorLen: 0, orderValue: getBashifenOrderValue(cards[0], level, trumpSuit), cards: [cards[0]] }];
  }
  if (cards.length === 2 && cards[0].rank === cards[1].rank && cards[0].suit === cards[1].suit) {
    return [{ type: 'pair', tractorLen: 1, orderValue: getBashifenOrderValue(cards[0], level, trumpSuit), cards: cards.slice() }];
  }
  const byExact = new Map<string, Card[]>();
  for (const c of cards) {
    const k = exactCardKey(c);
    const arr = byExact.get(k) ?? [];
    arr.push(c);
    byExact.set(k, arr);
  }

  const pairItems: { orderVal: number; cards: Card[]; exactKey: string }[] = [];
  const singles: BashifenComponent[] = [];

  for (const [k, arr] of byExact.entries()) {
    const ov = getBashifenOrderValue(arr[0], level, trumpSuit);
    if (arr.length === 2) {
      pairItems.push({ orderVal: ov, cards: arr.slice(), exactKey: k });
    } else {
      singles.push({
        type: 'single',
        tractorLen: 0,
        orderValue: ov,
        cards: [arr[0]],
      });
    }
  }

  // Group pairs by orderValue (note: off-suit level cards of different suits share orderValue 13;
  // two pairs with SAME orderValue do NOT form a tractor, only strictly consecutive orderValues do!)
  pairItems.sort((a, b) => a.orderVal - b.orderVal);

  const used = new Array(pairItems.length).fill(false);
  const pairAndTractors: BashifenComponent[] = [];

  for (let i = 0; i < pairItems.length; i++) {
    if (used[i]) continue;
    const chain = [pairItems[i]];
    used[i] = true;
    let lastVal = pairItems[i].orderVal;

    // Extend chain greedily with next strictly +1 orderValue
    for (let j = i + 1; j < pairItems.length; j++) {
      if (used[j]) continue;
      if (pairItems[j].orderVal === lastVal + 1) {
        // Off-suit level pair (13) and main-suit level pair (14) ARE adjacent in standard Bashifen!
        chain.push(pairItems[j]);
        used[j] = true;
        lastVal = pairItems[j].orderVal;
      }
    }

    if (chain.length >= 2) {
      pairAndTractors.push({
        type: 'tractor',
        tractorLen: chain.length,
        orderValue: chain[chain.length - 1].orderVal,
        cards: chain.flatMap((p) => p.cards),
      });
    } else {
      pairAndTractors.push({
        type: 'pair',
        tractorLen: 1,
        orderValue: chain[0].orderVal,
        cards: chain[0].cards,
      });
    }
  }

  const all = [...pairAndTractors, ...singles];
  all.sort((a, b) => b.tractorLen - a.tractorLen || b.orderValue - a.orderValue);
  return all;
}

/**
 * Analyzes a set of cards played in Bashifen.
 */
export function analyzeBashifenPlay(
  cards: readonly Card[],
  level: Rank,
  trumpSuit: Suit | null,
): BashifenPlayAnalysis {
  if (cards.length === 0) {
    return {
      valid: false,
      effectiveSuit: 'mixed',
      structureType: 'discard',
      components: [],
      topValue: 0,
      tractorLen: 0,
      label: '',
    };
  }

  const effSuit = getEffectiveSuit(cards[0], level, trumpSuit);
  if (cards.some(c => getEffectiveSuit(c, level, trumpSuit) !== effSuit)) {
    return {
      valid: false,
      effectiveSuit: 'mixed',
      structureType: 'discard',
      components: [],
      topValue: 0,
      tractorLen: 0,
      label: '垫牌',
    };
  }

  const suitPrefix = effSuit === 'trump' ? '主' : SUIT_SYMBOLS[effSuit];
  const components = decomposeSameSuit(cards, level, trumpSuit);

  if (components.length === 1) {
    const comp = components[0];
    if (comp.type === 'single') {
      return {
        valid: true,
        effectiveSuit: effSuit,
        structureType: 'single',
        components,
        topValue: comp.orderValue,
        tractorLen: 0,
        label: `${suitPrefix}单张 ${RANK_LABELS[comp.cards[0].rank]}`,
      };
    }
    if (comp.type === 'pair') {
      return {
        valid: true,
        effectiveSuit: effSuit,
        structureType: 'pair',
        components,
        topValue: comp.orderValue,
        tractorLen: 1,
        label: `${suitPrefix}对子 ${RANK_LABELS[comp.cards[0].rank]}`,
      };
    }
    return {
      valid: true,
      effectiveSuit: effSuit,
      structureType: 'tractor',
      components,
      topValue: comp.orderValue,
      tractorLen: comp.tractorLen,
      label: `${suitPrefix}${comp.tractorLen}连拖拉机`,
    };
  }

  return {
    valid: true,
    effectiveSuit: effSuit,
    structureType: 'throw',
    components,
    topValue: components[0].orderValue,
    tractorLen: 0,
    label: `${suitPrefix}甩牌（${cards.length}张）`,
  };
}

/**
 * Validates a Lead Throw (甩牌) against all other players' hands.
 * If any opponent holds a strictly stronger matching component in the led suit,
 * returns the smallest beaten component that the leader is forced to play instead!
 */
export function validateBashifenThrow(
  cards: readonly Card[],
  leaderSeat: number,
  allHands: readonly (readonly Card[])[],
  level: Rank,
  trumpSuit: Suit | null,
): { succeeded: boolean; forcedCards: Card[]; reason?: string } {
  const analysis = analyzeBashifenPlay(cards, level, trumpSuit);
  if (!analysis.valid || analysis.structureType !== 'throw') {
    return { succeeded: true, forcedCards: cards.slice() };
  }

  const effSuit = analysis.effectiveSuit as EffectiveSuit;
  const beaten: BashifenComponent[] = [];

  for (const comp of analysis.components) {
    let isBeaten = false;
    for (let s = 0; s < allHands.length; s++) {
      if (s === leaderSeat) continue;
      const oppSuitCards = allHands[s].filter((c) => getEffectiveSuit(c, level, trumpSuit) === effSuit);
      if (oppSuitCards.length === 0) continue;

      if (comp.type === 'single') {
        if (oppSuitCards.some((c) => getBashifenOrderValue(c, level, trumpSuit) > comp.orderValue)) {
          isBeaten = true;
          break;
        }
      } else {
        const oppComps = decomposeSameSuit(oppSuitCards, level, trumpSuit);
        // Pair beaten by any pair/tractor with higher top value; tractor beaten by tractor of >= len and higher top value
        for (const oc of oppComps) {
          if (comp.type === 'pair' && oc.tractorLen >= 1 && oc.orderValue > comp.orderValue) {
            isBeaten = true;
            break;
          }
          if (comp.type === 'tractor' && oc.tractorLen >= comp.tractorLen && oc.orderValue > comp.orderValue) {
            isBeaten = true;
            break;
          }
        }
        if (isBeaten) break;
      }
    }
    if (isBeaten) beaten.push(comp);
  }

  if (beaten.length === 0) {
    return { succeeded: true, forcedCards: cards.slice() };
  }

  // Force smallest beaten component (singles before pairs before tractors, lowest orderValue)
  beaten.sort((a, b) => a.cards.length - b.cards.length || a.orderValue - b.orderValue);
  return {
    succeeded: false,
    forcedCards: beaten[0].cards.slice(),
    reason: '甩牌失败，强制出最小被管牌型',
  };
}

/**
 * Checks whether `playCards` is a LEGAL follow to `leadPlay` given `hand`.
 * Enforces authentic 升级/打八十分 following rules:
 * 1. Exact card count must match lead.
 * 2. Must play all held cards of `ledSuit` if fewer than lead count; otherwise ALL cards must be `ledSuit`.
 * 3. If holding enough `ledSuit` cards:
 *    - If lead has pairs, must play pairs in `ledSuit` up to min(leadPairs, handPairsInSuit).
 *    - If lead has tractors, must play tractors in `ledSuit` if held!
 */
export function isLegalBashifenFollow(
  playCards: readonly Card[],
  hand: readonly Card[],
  leadAnalysis: BashifenPlayAnalysis,
  level: Rank,
  trumpSuit: Suit | null,
): { legal: boolean; reason?: string } {
  const leadCount = leadAnalysis.components.reduce((acc, c) => acc + c.cards.length, 0);
  if (playCards.length !== leadCount) {
    return { legal: false, reason: `需跟出 ${leadCount} 张牌` };
  }

  const ledSuit = leadAnalysis.effectiveSuit as EffectiveSuit;
  const handInSuit = hand.filter((c) => getEffectiveSuit(c, level, trumpSuit) === ledSuit);
  const playInSuit = playCards.filter((c) => getEffectiveSuit(c, level, trumpSuit) === ledSuit);

  if (handInSuit.length <= leadCount) {
    // Must include EVERY card of ledSuit held
    if (playInSuit.length !== handInSuit.length) {
      return { legal: false, reason: '须先出完同门花色的所有牌' };
    }
    return { legal: true };
  }

  // Player has strictly more cards in ledSuit than leadCount -> MUST play exclusively ledSuit
  if (playInSuit.length !== leadCount) {
    return { legal: false, reason: `有该花色时必须全部跟${ledSuit === 'trump' ? '主牌' : SUIT_NAMES_ZH[ledSuit]}` };
  }

  // Enforce forced pairs & forced tractors in ledSuit
  const handComps = decomposeSameSuit(handInSuit, level, trumpSuit);
  const playComps = decomposeSameSuit(playInSuit, level, trumpSuit);

  const countPairsInComps = (comps: BashifenComponent[]) =>
    comps.reduce((acc, c) => acc + (c.type === 'pair' ? 1 : c.type === 'tractor' ? c.tractorLen : 0), 0);

  const leadPairCount = countPairsInComps(leadAnalysis.components);
  const handPairCount = countPairsInComps(handComps);
  const playPairCount = countPairsInComps(playComps);

  const requiredPairs = Math.min(leadPairCount, handPairCount);
  if (playPairCount < requiredPairs) {
    return { legal: false, reason: `有同花色对子时必须跟出至少 ${requiredPairs} 对` };
  }

  // Enforce forced tractor when lead has a tractor of length L >= 2
  const maxLeadTractor = Math.max(0, ...leadAnalysis.components.map((c) => (c.type === 'tractor' ? c.tractorLen : 0)));
  if (maxLeadTractor >= 2) {
    const maxHandTractor = Math.max(0, ...handComps.map((c) => (c.type === 'tractor' ? c.tractorLen : 0)));
    const maxPlayTractor = Math.max(0, ...playComps.map((c) => (c.type === 'tractor' ? c.tractorLen : 0)));
    const reqTractor = Math.min(maxLeadTractor, maxHandTractor);
    if (reqTractor >= 2 && maxPlayTractor < reqTractor) {
      return { legal: false, reason: `有同花色拖拉机时必须跟出拖拉机` };
    }
  }

  return { legal: true };
}

/**
 * Checks whether a non-lead play qualifies as a valid Ruff (毙牌) over a non-trump lead.
 * To ruff a lead, ALL cards must be trump AND trump structure must match/cover the lead's structure!
 */
export function canRuffLead(
  playAnalysis: BashifenPlayAnalysis,
  leadAnalysis: BashifenPlayAnalysis,
): boolean {
  if (leadAnalysis.effectiveSuit === 'trump') return false;
  if (playAnalysis.effectiveSuit !== 'trump') return false;

  // Match structure: every tractor/pair requirement of lead must be covered by trump components
  const leadTractors = leadAnalysis.components
    .filter((c) => c.type === 'tractor')
    .map((c) => c.tractorLen)
    .sort((a, b) => b - a);
  const leadPairs = leadAnalysis.components.filter((c) => c.type === 'pair').length;

  const playTractors = playAnalysis.components
    .filter((c) => c.type === 'tractor')
    .map((c) => c.tractorLen)
    .sort((a, b) => b - a);
  let availPairs = playAnalysis.components.filter((c) => c.type === 'pair').length;

  // Cover each lead tractor with a play tractor of >= length
  const remTractors = playTractors.slice();
  for (const lt of leadTractors) {
    const idx = remTractors.findIndex((pt) => pt >= lt);
    if (idx === -1) return false;
    const leftover = remTractors[idx] - lt;
    remTractors.splice(idx, 1);
    if (leftover >= 2) remTractors.push(leftover);
    else if (leftover === 1) availPairs += 1;
  }

  // Remaining tractors also supply pairs
  for (const rt of remTractors) availPairs += rt;
  return availPairs >= leadPairs;
}

/**
 * Evaluates who wins a completed (or partial) Bashifen trick!
 * Returns index into `plays` of the winning play (first player wins ties!).
 */
export function determineBashifenTrickWinner(plays: readonly BashifenTrickPlay[]): number {
  const lead = plays[0].analysis;
  let best = 0;
  let strength = getBashifenTrickStrength(lead, lead);
  for (let i = 1; i < plays.length; i++) {
    const next = getBashifenTrickStrength(plays[i].analysis, lead);
    if (next > strength) { best = i; strength = next; }
  }
  return best;
}

/** Compare equal-size plays against the same lead. A legal ruff outranks
 * every ordinary card (whose order value is at most 16). Ties stay put. */
export function getBashifenTrickStrength(play: BashifenPlayAnalysis, lead: BashifenPlayAnalysis): number {
  if (play !== lead && (play.effectiveSuit === lead.effectiveSuit
    ? !matchesLeadStructure(play, lead) : !canRuffLead(play, lead))) return -1;
  return (play.effectiveSuit === 'trump' ? 32 : 0) + getMainComparisonValue(play, lead);
}

function matchesLeadStructure(play: BashifenPlayAnalysis, lead: BashifenPlayAnalysis): boolean {
  if (lead.structureType === 'single') return play.structureType === 'single';
  if (lead.structureType === 'pair') return play.structureType === 'pair';
  if (lead.structureType === 'tractor') {
    return play.structureType === 'tractor' && play.tractorLen === lead.tractorLen;
  }
  // For a throw: check structural coverage identical to ruff coverage
  const leadTractors = lead.components.filter((c) => c.type === 'tractor').map((c) => c.tractorLen);
  const leadPairs = lead.components.filter((c) => c.type === 'pair').length;
  const playTractors = play.components.filter((c) => c.type === 'tractor').map((c) => c.tractorLen);
  let availPairs = play.components.filter((c) => c.type === 'pair').length;
  const rem = playTractors.slice();
  for (const lt of leadTractors) {
    const idx = rem.findIndex((pt) => pt >= lt);
    if (idx === -1) return false;
    const left = rem[idx] - lt;
    rem.splice(idx, 1);
    if (left >= 2) rem.push(left);
    else if (left === 1) availPairs++;
  }
  for (const rt of rem) availPairs += rt;
  return availPairs >= leadPairs;
}

function getMainComparisonValue(play: BashifenPlayAnalysis, lead: BashifenPlayAnalysis): number {
  const maxLeadTractor = Math.max(0, ...lead.components.map((c) => (c.type === 'tractor' ? c.tractorLen : 0)));
  if (maxLeadTractor >= 2) {
    const matching = play.components.filter((c) => c.type === 'tractor' && c.tractorLen >= maxLeadTractor);
    if (matching.length > 0) return Math.max(...matching.map((c) => c.orderValue));
  }
  const hasLeadPair = lead.components.some((c) => c.type === 'pair' || c.type === 'tractor');
  if (hasLeadPair) {
    const matching = play.components.filter((c) => c.type === 'pair' || c.type === 'tractor');
    if (matching.length > 0) return Math.max(...matching.map((c) => c.orderValue));
  }
  return Math.max(...play.components.map((c) => c.orderValue));
}

/**
 * Returns all currently available Trump Declarations (亮主 / 反主) a player can make from `hand`.
 */
export function getAvailableDeclarations(
  hand: readonly Card[],
  seat: number,
  level: Rank,
  currentDecl: BashifenDeclaration | null,
): BashifenDeclaration[] {
  const options: BashifenDeclaration[] = [];
  const curStrength = currentDecl?.strength ?? 0;

  const suits: Suit[] = ['spade', 'heart', 'club', 'diamond'];
  for (const suit of suits) {
    const lvCards = hand.filter((c) => c.suit === suit && c.rank === level);
    if (lvCards.length >= 1 && curStrength < 1) {
      options.push({ seat, suit, strength: 1, cards: [lvCards[0]] });
    }
    if (lvCards.length >= 2 && curStrength < 2) {
      // Allow reinforcing own single declaration OR countering another's single declaration!
      options.push({ seat, suit, strength: 2, cards: lvCards.slice(0, 2) });
    }
  }

  const smallJokers = hand.filter((c) => c.rank === 15);
  if (smallJokers.length >= 2 && curStrength < 3) {
    options.push({ seat, suit: 'joker', strength: 3, cards: smallJokers.slice(0, 2) });
  }
  const bigJokers = hand.filter((c) => c.rank === 16);
  if (bigJokers.length >= 2 && curStrength < 4) {
    options.push({ seat, suit: 'joker', strength: 4, cards: bigJokers.slice(0, 2) });
  }

  return options;
}

export function sortBashifenHand(cards: readonly Card[], level: Rank, trumpSuit: Suit | null): Card[] {
  const suitOrder: Record<EffectiveSuit, number> = {
    trump: 5,
    spade: 4,
    heart: 3,
    club: 2,
    diamond: 1,
  };
  return cards.slice().sort((a, b) => {
    const ea = getEffectiveSuit(a, level, trumpSuit);
    const eb = getEffectiveSuit(b, level, trumpSuit);
    if (suitOrder[ea] !== suitOrder[eb]) return suitOrder[eb] - suitOrder[ea];
    const oa = getBashifenOrderValue(a, level, trumpSuit);
    const ob = getBashifenOrderValue(b, level, trumpSuit);
    if (oa !== ob) return ob - oa;
    return a.id.localeCompare(b.id);
  });
}

export function getBottomMultiplier(lastWinningAnalysis: BashifenPlayAnalysis): number {
  if (lastWinningAnalysis.structureType === 'single') return 2;
  if (lastWinningAnalysis.structureType === 'pair') return 4;
  if (lastWinningAnalysis.structureType === 'tractor') {
    return Math.pow(2, lastWinningAnalysis.tractorLen + 1);
  }
  // Throw: use largest component multiplier
  const maxComp = lastWinningAnalysis.components[0];
  if (!maxComp || maxComp.type === 'single') return 2;
  if (maxComp.type === 'pair') return 4;
  return Math.pow(2, maxComp.tractorLen + 1);
}

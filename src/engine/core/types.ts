export type Suit = 'spade' | 'heart' | 'club' | 'diamond' | 'joker';

/**
 * Natural face rank:
 * 2..10 = 2..10
 * 11 = J, 12 = Q, 13 = K, 14 = A
 * 15 = Small Joker (小王)
 * 16 = Big Joker (大王)
 */
export type Rank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16;

export interface Card {
  id: string;        // Unique instance ID, e.g. "d0-heart-2" or "d1-joker-16"
  deckIndex: number; // 0 or 1
  suit: Suit;
  rank: Rank;
}

export type GameId = 'guandan' | 'doudizhu' | 'bashifen';

export interface AISeatConfig {
  seatIndex: number;
  name: string;
  characterId: 'rin' | 'mio' | 'ren';
  /** Selected open-source AI tier ID from the active game's roster */
  aiTierId: string;
}

export interface HintConfig {
  /** Selected open-source AI tier ID for the player's Hint (T) button */
  aiTierId: string;
}

export interface GameConfig {
  gameId: GameId;
  aiConfigs: AISeatConfig[]; // Indexed by AI seats (East=1, North=2, West=3)
  hintConfig?: HintConfig;
  ddzRolePref?: 'bid' | 'draw' | 'landlord' | 'peasant'; // 4p Dou Dizhu role mode (default 'draw')
  startingLevel?: Rank;      // For Guandan & Bashifen (default 2)
  enableTribute?: boolean;   // For Guandan subsequent rounds (default true)
}

export type SeatPosition = 'south' | 'east' | 'north' | 'west';

export interface PlayerMeta {
  seat: number;
  position: SeatPosition;
  name: string;
  isHuman: boolean;
  characterId: 'player' | 'rin' | 'mio' | 'ren';
  team: 0 | 1; // In 4p: South(0)&North(2)=team 0, East(1)&West(3)=team 1. In Dou Dizhu: dynamically assigned after bidding (Landlord=1, Peasants=0)
  aiConfig?: AISeatConfig;
}

export interface PlayHistoryEntry {
  turn: number;
  seat: number;
  actionType: 'play' | 'pass' | 'bid' | 'declare' | 'bury' | 'tribute' | 'return_tribute';
  cards: Card[];
  label: string;
  timestamp: number;
}

/**
 * Strictly legal public Card Memory (记牌器).
 * Records ONLY public information visible to every seated player:
 * played cards, remaining hand counts per seat, and publicly proven voids.
 */
export interface CardMemory {
  deckCount: 1 | 2;
  playedCardIds: string[];
  playedBySeat: Record<number, Card[]>;
  remainingCountsBySeat: Record<number, number>;
  voidSuitsBySeat: Record<number, Array<Suit | 'trump'>>;
  passedOnRanksBySeat: Record<number, number[]>;
}

export interface AISearchStats {
  seat: number;
  aiTierId: string;
  aiTierName: string;
  aiTierRank: number;
  /** Empirical win rate (0..1) of this AI tier within the game's full roster */
  aiWinRate: number;
  score: number;
  /** Optional 0..1 estimated win probability for character voice cues */
  winProb?: number;
  elapsedMs: number;
  chosenLabel: string;
  topCandidates: Array<{ label: string; score: number }>;
}

export const RANK_LABELS: Record<Rank, string> = {
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: '10',
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
  15: '小王',
  16: '大王',
};

export const SUIT_SYMBOLS: Record<Suit, string> = {
  spade: '♠',
  heart: '♥',
  club: '♣',
  diamond: '♦',
  joker: '★',
};

export const SUIT_NAMES_ZH: Record<Suit, string> = {
  spade: '黑桃',
  heart: '红桃',
  club: '梅花',
  diamond: '方块',
  joker: '无主',
};

export function isRedSuit(suit: Suit, rank?: Rank): boolean {
  if (suit === 'heart' || suit === 'diamond') return true;
  if (suit === 'joker' && rank === 16) return true;
  return false;
}

export function formatCardShort(card: Card): string {
  if (card.rank === 15) return '小王';
  if (card.rank === 16) return '大王';
  return `${SUIT_SYMBOLS[card.suit]}${RANK_LABELS[card.rank]}`;
}

export const cardLabel = formatCardShort;

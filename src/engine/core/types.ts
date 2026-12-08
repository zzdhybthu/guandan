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

/**
 * 3-tier AI Vision Mode (上帝视角开关):
 * - 'none': 无上帝视角，仅记牌 (only sees own hand + public played history)
 * - 'teammate': 队友视野 (sees own hand + teammate's exact hand + public played history)
 * - 'all': 全知上帝视角 (sees all players' exact hands)
 */
export type VisionMode = 'none' | 'teammate' | 'all';

export interface AISeatConfig {
  seatIndex: number;
  name: string;
  characterId: 'rin' | 'mio' | 'ren';
  depthN: number;       // N-step search depth (1..120)
  vision: VisionMode;   // 'none' | 'teammate' | 'all'
}

export interface HintConfig {
  depthN: number;       // 1..120 N-step lookahead for Hint button
  vision: VisionMode;   // 'none' | 'teammate' | 'all'
}

export interface GameConfig {
  gameId: GameId;
  aiConfigs: AISeatConfig[]; // Indexed by AI seats (East=1, North=2, West=3)
  hintConfig?: HintConfig;   // Configurable N-step AI strength for player's Hint (T)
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

export interface CardMemory {
  deckCount: 1 | 2;
  playedCardIds: string[];
  playedBySeat: Record<number, Card[]>;
  remainingCountsBySeat: Record<number, number>;
  /**
   * Inferred constraints per seat from public actions (purely legal inference from played history):
   * - voidSuits: suits a player failed to follow in Bashifen
   * - passedMaxSingleRank: if a player passed on a single card, tracks that signal
   */
  voidSuitsBySeat: Record<number, (Suit | 'trump')[]>;
  passedOnRanksBySeat: Record<number, number[]>;
}

export interface AISearchStats {
  seat: number;
  depthN: number;
  achievedDepth: number;
  vision: VisionMode;
  terminalRollouts?: number;
  workersUsed: number;
  searchMode: 'exact' | 'parallel-exact' | 'parallel-approx';
  nodesSearched: number;
  determinizations: number;
  score: number;
  elapsedMs: number;
  chosenLabel: string;
  topCandidates: Array<{ label: string; score: number; moveKey?: string }>;
}

export interface HandStackGroup {
  id: string;
  cardIds: string[];
  label?: string;
}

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
  joker: '王',
};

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

export const RANK_SHORT: Record<Rank, string> = {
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
  15: 'SJ',
  16: 'BJ',
};

export function isRedSuit(suit: Suit): boolean {
  return suit === 'heart' || suit === 'diamond';
}

export function cardLabel(card: Card): string {
  if (card.rank === 15) return '小王';
  if (card.rank === 16) return '大王';
  return `${SUIT_SYMBOLS[card.suit]}${RANK_LABELS[card.rank]}`;
}

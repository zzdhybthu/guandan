import { Card, CardMemory, PlayHistoryEntry, PlayerMeta } from '../../core/types';

export type DdzComboType =
  | 'single'
  | 'pair'
  | 'triple'
  | 'triple_one'
  | 'triple_pair'
  | 'straight'
  | 'double_straight'
  | 'airplane'
  | 'airplane_singles'
  | 'airplane_pairs'
  | 'four_two_singles'
  | 'four_two_pairs'
  | 'bomb'     // 4..8 of a kind in 2-deck 4-player Dou Dizhu
  | 'rocket';  // 天王炸 (4 Jokers: 2 Small + 2 Big)

export interface DdzCombo {
  type: DdzComboType;
  mainValue: number; // Ddz rank strength 3..17
  chainLength: number; // For straights, double_straights, airplanes
  bombPower: number; // 0 = normal, 4..8 = 4..8-card bomb, 99 = four-joker rocket
  cardCount: number;
  cards: Card[];
  label: string;
}

export interface DdzRoundResult {
  winnerSeat: number;
  landlordWon: boolean;
  isSpring: boolean;
  multiplier: number;
  baseBid: number;
  summary: string;
}

export interface DouDizhuState {
  gameId: 'doudizhu';
  phase: 'drawing' | 'playing' | 'round_over';
  roundNumber: number;
  players: PlayerMeta[];

  drawPile: Card[]; // 100 cards dealt 1-by-1 (25 per player); 8 reserved in bottomCards
  bottomCards: Card[]; // 8 bottom cards (底牌)
  bottomCardsRevealed: boolean;
  drawTurnSeat: number;
  pendingHumanDraw: Card | null;
  /** Randomly selected card from the 100-card draw pile; whoever draws it becomes Landlord */
  landlordCard: Card;

  hands: Card[][]; // 4 seats (1 Landlord vs 3 Peasants)

  /** Landlord & scoring state */
  highestBid: number;
  landlordSeat: number | null;
  multiplier: number;

  /** Playing state */
  currentTurnSeat: number;
  tableCombo: DdzCombo | null;
  tableComboSeat: number | null;
  lastPlayBySeat: Record<number, { type: 'play' | 'pass'; combo?: DdzCombo; label: string } | null>;
  playCountBySeat: Record<number, number>;
  lastEventBanner: string | null;

  memory: CardMemory;
  history: PlayHistoryEntry[];
  turnCounter: number;
  roundResult: DdzRoundResult | null;
}

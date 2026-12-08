import { Card, CardMemory, PlayHistoryEntry, PlayerMeta, Rank, Suit } from '../../core/types';

export type EffectiveSuit = 'trump' | 'spade' | 'heart' | 'club' | 'diamond';

export type BashifenStructureType = 'single' | 'pair' | 'tractor' | 'throw';

export interface BashifenComponent {
  type: 'single' | 'pair' | 'tractor';
  tractorLen: number; // 1 for pair, >=2 for tractor, 0 for single
  orderValue: number; // Highest order value inside effective suit
  cards: Card[];
}

export interface BashifenPlayAnalysis {
  valid: boolean;
  effectiveSuit: EffectiveSuit | 'mixed';
  structureType: BashifenStructureType | 'discard';
  components: BashifenComponent[];
  topValue: number;
  tractorLen: number; // For pure tractor
  label: string;
}

export interface BashifenDeclaration {
  seat: number;
  suit: Suit; // 'spade'|'heart'|'club'|'diamond' or 'joker' (无主)
  strength: 1 | 2 | 3 | 4; // 1=single level, 2=pair level, 3=pair small joker, 4=pair big joker
  cards: Card[];
}

export interface BashifenTrickPlay {
  seat: number;
  cards: Card[];
  analysis: BashifenPlayAnalysis;
  isRuff: boolean;
}

export interface BashifenRoundResult {
  defenderPoints: number;
  bottomBonus: number;
  bottomMultiplier: number;
  defendersFlipped: boolean;
  winningTeam: 0 | 1;
  levelGain: number;
  nextTeamLevels: [Rank, Rank];
  nextBankerSeat: number;
  /** Set when the banker team holds bank while playing A -> full match victory! */
  matchWinnerTeam?: 0 | 1;
  summary: string;
}

export interface BashifenCarryOver {
  teamLevels: [Rank, Rank];
  bankerSeat: number;
  roundNumber: number;
}

export interface BashifenState {
  gameId: 'bashifen';
  phase: 'drawing' | 'declaring' | 'burying' | 'playing' | 'round_over';
  roundNumber: number;
  players: PlayerMeta[];
  teamLevels: [Rank, Rank];
  bankerSeat: number; // 0..3; banker's team = bankerSeat % 2
  currentLevel: Rank;
  isFirstRound: boolean;

  /** Trump suit ('spade'|'heart'|'club'|'diamond'|'joker' for no-trump, null = undeclared yet) */
  trumpSuit: Suit | null;
  declaration: BashifenDeclaration | null;

  /** Dealing state: 100 cards in drawPile (25 each), 8 in bottomCards */
  drawPile: Card[];
  bottomCards: Card[];
  bottomRevealed: boolean;
  drawTurnSeat: number;
  pendingHumanDraw: Card | null;
  /** Randomly chosen card deciding round-1 default banker/lead seat */
  starterCard: Card | null;
  /** Seat that drew `starterCard` */
  starterSeat: number;

  hands: Card[][];

  /** Playing trick state */
  currentTurnSeat: number;
  trickLeaderSeat: number;
  currentTrick: BashifenTrickPlay[];
  lastCompletedTrick: { plays: BashifenTrickPlay[]; winnerSeat: number; pointsWon: number } | null;
  lastPlayBySeat: Record<number, { cards: Card[]; label: string; isRuff?: boolean } | null>;

  /** Points captured by Defenders (non-banker team) */
  defenderPoints: number;
  capturedPointCards: Card[];
  lastEventBanner: string | null;

  memory: CardMemory;
  history: PlayHistoryEntry[];
  turnCounter: number;
  roundResult: BashifenRoundResult | null;
}

export type Suit = 'S' | 'H' | 'D' | 'C' | 'J';

/**
 * Natural rank integers:
 * 2..10 = 2..10
 * 11 = J, 12 = Q, 13 = K, 14 = A
 * 15 = Black Joker (BJ), 16 = Red Joker (RJ)
 */
export type CardRank =
  | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
  | 11 | 12 | 13 | 14 | 15 | 16;

export type LevelRank =
  | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
  | 11 | 12 | 13 | 14;

export interface Card {
  id: number;       // 0..107 unique across the double deck
  rank: CardRank;   // 2..16
  suit: Suit;       // 'S' | 'H' | 'D' | 'C' | 'J'
  deck: 0 | 1;      // Copy 0 or 1
}

export type ComboType =
  | 'SINGLE'
  | 'PAIR'
  | 'TRIPLE'
  | 'FULL_HOUSE'
  | 'STRAIGHT'
  | 'TUBE'
  | 'PLATE'
  | 'BOMB_4'
  | 'BOMB_5'
  | 'STRAIGHT_FLUSH'
  | 'BOMB_6'
  | 'BOMB_7'
  | 'BOMB_8'
  | 'BOMB_9'
  | 'BOMB_10'
  | 'FOUR_JOKERS';

export interface WildAssignment {
  cardId: number;
  asRank: CardRank;
  asSuit?: Suit;
}

export interface Combo {
  type: ComboType;
  cards: Card[];
  /**
   * Comparable rank within the same ComboType:
   * - Level-order rank (2..16) for SINGLE, PAIR, TRIPLE, FULL_HOUSE, BOMB_4..BOMB_10
   * - Natural top rank for STRAIGHT (5..14), STRAIGHT_FLUSH (5..14), TUBE (3..14), PLATE (2..14)
   * - 16 for FOUR_JOKERS
   */
  primaryRank: number;
  /**
   * Natural rank for display & special rule checks:
   * - Same-rank combos & FULL_HOUSE triple rank: 2..16
   * - Sequence combos: natural top card rank (5..14, 3..14, 2..14)
   */
  declaredRank: number;
  /** For FULL_HOUSE, the natural rank of the pair component */
  secondaryRank?: number;
  /** For STRAIGHT_FLUSH, the declared suit */
  flushSuit?: Suit;
  /** 0 for ordinary combos; 1..9 for the 9 Pagat bomb tiers */
  bombTier: number;
  /** Wildcard declarations if any wild cards are included */
  wildAssignments: WildAssignment[];
  /** Human-readable label e.g. "Straight Flush 10♠-J♠-Q♠-K♠-A♠" */
  label: string;
}

export type Seat = 0 | 1 | 2 | 3; // 0=South, 1=East, 2=North, 3=West (counterclockwise: 0->1->2->3)
export type Team = 0 | 1;         // Team 0 = South(0) & North(2), Team 1 = East(1) & West(3)

export type WinType = '1-2' | '1-3' | '1-4';

export interface RulesConfig {
  /** Pagat main rule: 1-2 win promotes +4 levels (variant: +3) */
  promotion12: 4 | 3;
  /** Pagat main rule: 1-2 or 1-3 as declarer on A wins (variant: only 1-2) */
  only12WinsLevelA: boolean;
  /** Pagat main rule: losing on A to an all-Aces finishing play demotes declarers to 2 */
  aceFinishDemotes: boolean;
  /** Pagat main rule: 3 failed attempts as declarer on A demotes to 2 ('2' | 'K' | 'opponents') */
  threeFailedADemotion: '2' | 'K' | 'opponents';
  /** Pagat main rule: return tribute can be any card different from tribute card (variant: <= 10) */
  returnTributeMaxTen: boolean;
  /** Pagat main rule: A can be low in A-2-3-4-5, A-A-2-2-3-3, A-A-A-2-2-2 (variant: aces high only) */
  acesHighOnly: boolean;
  /** Pagat main rule: allow up to 10-card decuple bombs (variant: 8 or 6) */
  maxBombSize: 10 | 8 | 6;
  /** Pagat main rule: wilds can declare any valid combo (variant: must stand for self if valid) */
  strictWildAsSelf: boolean;
}

export const PAGAT_MAIN_RULES: RulesConfig = {
  promotion12: 4,
  only12WinsLevelA: false,
  aceFinishDemotes: true,
  threeFailedADemotion: '2',
  returnTributeMaxTen: false,
  acesHighOnly: false,
  maxBombSize: 10,
  strictWildAsSelf: false,
};

export type GamePhase =
  | 'TRIBUTE_PAY'
  | 'TRIBUTE_PICK'   // Only when 1-2 win produces tied tribute ranks and winners choose
  | 'TRIBUTE_RETURN'
  | 'TRIBUTE_LEAD_CHOICE' // Only when 1-2 win has tied tribute ranks and losers pick leader
  | 'PLAYING'
  | 'HAND_OVER'
  | 'MATCH_OVER';

export interface TributeSubmission {
  fromSeat: Seat;
  toSeat: Seat | null; // null until assigned on tied 1-2 tribute
  card: Card;
}

export interface TributeReturn {
  fromSeat: Seat;
  toSeat: Seat;
  card: Card;
}

export interface TributeState {
  winType: WinType;
  liableSeats: Seat[];
  receivers: Seat[];       // Ordered: [1st] or [1st, 2nd]
  antiTribute: boolean;
  antiTributeReason?: string;
  paid: TributeSubmission[];
  returned: TributeReturn[];
  pendingPaySeats: Seat[];
  pendingReturnSeats: Seat[];
  tiedRankChoiceSeat: Seat | null; // 1st place picks which tied tribute card
  tiedLeadChoiceSeat: Seat | null; // loser picks who leads when tied
  openingLeader: Seat | null;
}

export interface PlayRecord {
  seat: Seat;
  combo: Combo | null; // null means PASS
  trickNumber: number;
  remainingAfter: number;
  timestamp: number;
}

export interface HandSummary {
  handNumber: number;
  level: LevelRank;
  declarersBefore: Team | null;
  finishOrder: Seat[];
  winnerTeam: Team;
  winType: WinType;
  promotion: number;
  demotedTeam: Team | null;
  demotionReason?: string;
  teamLevelsAfter: [LevelRank, LevelRank];
  matchWinner: Team | null;
}

export interface GameState {
  matchId: string;
  handNumber: number;
  rules: RulesConfig;
  teamLevels: [LevelRank, LevelRank];
  /** Unsuccessful attempts as declarers on Level A (not necessarily consecutive, per Pagat) */
  aceAttempts: [number, number];
  declarers: Team | null; // null on Hand 1
  currentLevel: LevelRank;
  phase: GamePhase;
  hands: [Card[], Card[], Card[], Card[]];
  /** Hand 1 face-up cut card info */
  faceUpCard: Card | null;
  faceUpHolder: Seat | null;
  currentTurn: Seat;
  trickNumber: number;
  /** Current active combo to beat in the trick; null when leading a fresh trick */
  lastCombo: Combo | null;
  lastComboSeat: Seat | null;
  consecutivePasses: number;
  /** Order of players who have emptied their hands so far */
  finishOrder: Seat[];
  /** Very last combo played by the 1st place finisher (for Pagat Aces-only demotion check) */
  firstFinisherLastCombo: Combo | null;
  /** All cards played so far in this hand (for card counting & ML features) */
  playedCards: Card[];
  /** Cards played per seat in this hand */
  playedBySeat: [Card[], Card[], Card[], Card[]];
  /** Recent action log */
  history: PlayRecord[];
  /** Tribute workflow for hands 2+ */
  tribute: TributeState | null;
  /** Summary once hand ends */
  lastHandSummary: HandSummary | null;
  /** Full history of completed hands in this match */
  matchHistory: HandSummary[];
  matchWinner: Team | null;
}

export interface HandPartition {
  groups: Combo[];
  turns: number;
  bombs: number;
  controlCount: number;
  singlesCount: number;
  score: number;
  /** Estimated structural hand strength in [0, 1] */
  strength: number;
}

export interface MoveEvaluation {
  combo: Combo | null; // null = PASS
  qValue: number;
  neuralScore: number;
  rolloutWinProb: number;
  expectedLevelGain: number;
  prob12: number;
  prob13: number;
  prob14: number;
  postMovePartition: HandPartition;
  reasoning: string[];
  tags: string[];
}

export interface UnseenRankCount {
  rank: CardRank;
  levelOrder: number;
  totalInDeck: number;
  unseenCount: number;
  myCount: number;
  playedCount: number;
  bombThreat: boolean;
}

export interface MoveComparison {
  evaluation: MoveEvaluation;
  rank: number;
  totalLegal: number;
  evDelta: number; // <= 0 compared to #1 recommended
  verdict: 'Optimal' | 'Strong' | 'Inaccuracy' | 'Mistake' | 'Blunder';
}

export interface SolverResponse {
  seat: Seat;
  level: LevelRank;
  isLeading: boolean;
  handPartition: HandPartition;
  recommended: MoveEvaluation;
  topMoves: MoveEvaluation[];
  totalLegalMoves: number;
  unseenSummary: UnseenRankCount[];
  userComparison?: MoveComparison | null;
  modelInfo: {
    architecture: string;
    trainedEpisodes: number;
    rolloutsRun: number;
    computeMs: number;
  };
}

export interface TributeReturnRecommendation {
  card: Card;
  score: number;
  postPartition: HandPartition;
  reasoning: string;
}

export type BotDifficulty = 'casual' | 'strong' | 'master';
export type BotSpeed = 'slow' | 'normal' | 'fast';

export interface SeatConfig {
  seat: Seat;
  name: string;
  isBot: boolean;
  botDifficulty: BotDifficulty;
  connected: boolean;
  playerId: string | null;
}

export interface RoomPublicState {
  roomCode: string;
  hostPlayerId: string;
  status: 'LOBBY' | 'IN_GAME';
  seats: [SeatConfig, SeatConfig, SeatConfig, SeatConfig];
  rules: RulesConfig;
  allowCoachHint: boolean;
  botSpeed: BotSpeed;
  createdAt: number;
}

export interface SanitizedGameState extends Omit<GameState, 'hands'> {
  mySeat: Seat | null;
  myHand: Card[];
  handCounts: [number, number, number, number];
  /** Live estimated win probability for Team N/S (0..1) */
  liveWinProbNS: number;
  /** Revealed hands only when HAND_OVER / MATCH_OVER */
  revealedHands: [Card[] | null, Card[] | null, Card[] | null, Card[] | null];
}

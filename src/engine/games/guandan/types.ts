import { Card, CardMemory, PlayHistoryEntry, PlayerMeta, Rank, Suit } from '../../core/types';

export type GuandanComboType =
  | 'single'
  | 'pair'
  | 'triple'
  | 'full_house'
  | 'straight'
  | 'plate'          // 三连对 / 木板 (3 consecutive pairs)
  | 'tube'           // 三同连张 / 钢板 (2 consecutive triples)
  | 'bomb'           // 4..10 of a kind
  | 'straight_flush' // 同花顺 (5 consecutive same suit)
  | 'four_kings';    // 天王炸 (4 jokers)

export interface GuandanCombo {
  type: GuandanComboType;
  /** Primary comparison value within same type (strength 1..15 for rank-based; high face value 2..14 for sequences) */
  mainValue: number;
  /** Bomb tier: 0 = normal, 4 = 4-bomb, 5 = 5-bomb, 5.5 = straight_flush, 6..10 = 6..10-bomb, 99 = four_kings */
  bombPower: number;
  cardCount: number;
  cards: Card[];
  /** Optional suit for straight flush */
  suit?: Suit;
  /** Human-readable Chinese label, e.g. "同花顺 · ♥6-10" or "6张K炸弹" */
  label: string;
  /** Unique key distinguishing wildcard interpretations */
  interpretationKey: string;
}

export interface GuandanTributeTask {
  fromSeat: number;
  toSeat: number;
  stage: 'tribute' | 'return';
  tributedCard?: Card;
}

export interface GuandanTributeTransfer {
  kind: 'tribute' | 'return_tribute';
  giverSeat: number;
  receiverSeat: number;
  card: Card;
}

export interface GuandanRoundResult {
  finishOrder: number[]; // seat indices in finish order
  winningTeam: 0 | 1;
  levelGain: 1 | 2 | 3;
  isDoubleDown: boolean;
  nextTeamLevels: [Rank, Rank];
  nextBankerTeam: 0 | 1;
  nextAceAttempts: [number, number];
  /** Set when the A-level team clears A (winning without partner finishing 4th) -> full match victory! */
  matchWinnerTeam?: 0 | 1;
  aceResetToTwo?: boolean;
  summary: string;
}

export interface GuandanCarryOver {
  teamLevels: [Rank, Rank];
  bankerTeam: 0 | 1;
  aceAttempts?: [number, number];
  roundNumber: number;
  prevFinishOrder?: number[];
  enableTribute: boolean;
}

export interface GuandanState {
  gameId: 'guandan';
  phase: 'drawing' | 'tribute' | 'playing' | 'round_over';
  roundNumber: number;
  players: PlayerMeta[];
  teamLevels: [Rank, Rank];
  bankerTeam: 0 | 1;
  /** Number of failed A-level attempts per team [team0, team1]; 3 failed attempts resets that team to 2! */
  aceAttempts?: [number, number];
  currentLevel: Rank;
  enableTribute: boolean;

  /** Remaining face-down deck during one-by-one drawing phase */
  drawPile: Card[];
  /** Seat currently drawing next card during drawing phase */
  drawTurnSeat: number;
  /** Card drawn by human waiting to be placed into hand (for realistic manual placement) */
  pendingHumanDraw: Card | null;
  /** Randomly chosen card deciding first lead seat on round 1 (or non-tribute rounds) */
  starterCard: Card | null;
  /** Seat that drew `starterCard` */
  starterSeat: number;

  /** Hands indexed by seat 0..3 */
  hands: Card[][];
  /** Tribute queue (for round 2+) */
  tributeTasks: GuandanTributeTask[];
  /** Recorded tribute / return-tribute transfers for exact public/scoped card-counting memory */
  tributeTransfers?: GuandanTributeTransfer[];
  antiTributeMessage: string | null;

  /** Current active turn seat during playing phase */
  currentTurnSeat: number;
  /** Last non-pass combo on the table (null = free lead) */
  tableCombo: GuandanCombo | null;
  tableComboSeat: number | null;
  /** Last played cards shown in front of each seat for current trick */
  lastPlayBySeat: Record<number, { type: 'play' | 'pass'; combo?: GuandanCombo; label: string } | null>;
  /** Seats that have emptied their hand, in finishing order */
  finishOrder: number[];
  /** Triggered when a player finishes and everyone else passes -> partner gets free lead */
  lastEventBanner: string | null;

  memory: CardMemory;
  history: PlayHistoryEntry[];
  turnCounter: number;
  roundResult: GuandanRoundResult | null;
}

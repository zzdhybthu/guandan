import { Card, PlayerMeta, VisionMode } from '../core/types';
import { GameMove } from '../core/registry';

/** Fraction of each coalition still learning about the acting seat. */
export function getSeatVision(player: PlayerMeta | undefined): VisionMode {
  return !player || player.isHuman ? 'none' : player.aiConfig?.vision ?? 'none';
}

export function getEpistemicProfile(players: readonly PlayerMeta[], seat: number, finished?: readonly number[]) {
  // Once a Guandan player goes out, their cards are all public. An active
  // observer can reconstruct the sole remaining hidden hand by counting.
  if (finished?.length) {
    const playing = players.filter(p => !finished.includes(p.seat));
    const observers = playing.filter(p => p.seat !== seat);
    const needsSignal = (observer: PlayerMeta) => {
      const view = getSeatVision(observer);
      if (view === 'all' || view === 'teammate' && observer.team === players[seat].team) return false;
      return playing.some(p => p.seat !== seat && p.seat !== observer.seat &&
        (view !== 'teammate' || p.team !== observer.team));
    };
    const activeAllies = observers.filter(p => p.team === players[seat].team);
    const activeRivals = observers.filter(p => p.team !== players[seat].team);
    return {
      blindAllies: activeAllies.filter(needsSignal).length / Math.max(1, activeAllies.length),
      blindRivals: activeRivals.filter(needsSignal).length / Math.max(1, activeRivals.length),
    };
  }
  const me = players[seat];
  const allies = players.filter((p) => p.seat !== seat && p.team === me.team);
  const rivals = players.filter((p) => p.team !== me.team);
  return {
    blindAllies: allies.filter((p) => getSeatVision(p) === 'none').length / Math.max(1, allies.length),
    blindRivals: rivals.filter((p) => {
      const vision = getSeatVision(p);
      return vision === 'none' || (vision === 'teammate' && allies.length > 0);
    }).length / Math.max(1, rivals.length),
  };
}

/**
 * Computes a clean, bounded epistemic adjustment (signaling to hidden-vision teammates +
 * concealing information from hidden-vision opponents) for a candidate move.
 *
 * Strictly zero-leakage: uses ONLY `seat`'s own hand, public table state, public revealed cards,
 * and the public vision configuration of players!
 */
export function computeEpistemicMoveBonus(params: {
  finished?: readonly number[];
  gameId: 'guandan' | 'doudizhu' | 'bashifen';
  players: readonly PlayerMeta[];
  seat: number;
  move: GameMove;
  myHand: readonly Card[];
  isFreeLead: boolean;
  partnerOwnsTable: boolean;
  partnerCardCount: number;
  minEnemyCardCount: number;
  /** Cards in `myHand` that opponents ALREADY know I hold (e.g. Dou Dizhu revealed bottom or Guandan public tribute!) */
  publiclyKnownOwnCardIds?: ReadonlySet<string>;
  /** For Guandan/Dou Dizhu: bombPower of combo (0 for normal) */
  bombPower?: number;
  /** For Guandan: how many 逢人配 wildcards this move consumes */
  wildsUsed?: number;
  /** For Guandan/Dou Dizhu: combo card count & mainValue */
  cardCount?: number;
  mainValue?: number;
  /** For Bashifen: whether move is a trump ruff on a 0-point trick */
  isZeroPointRuff?: boolean;
  /** For Bashifen: whether move leads a side-suit Ace */
  isSideAceLead?: boolean;
  /** For Bashifen: points in move when feeding winning partner */
  pointsFedToPartner?: number;
}): number {
  const {
    gameId,
    players,
    seat,
    move,
    myHand,
    isFreeLead,
    partnerOwnsTable,
    partnerCardCount,
    minEnemyCardCount,
    publiclyKnownOwnCardIds,
    bombPower = 0,
    wildsUsed = 0,
    cardCount = move.cards?.length ?? 0,
    mainValue = 0,
    isZeroPointRuff = false,
    isSideAceLead = false,
    pointsFedToPartner = 0,
  } = params;

  const ep = getEpistemicProfile(players, seat, params.finished);
  const myCards = myHand.length;
  const isFinish = move.type === 'play' && cardCount === myCards;
  if (isFinish) return 0; // Finishing always dominates!

  let concealment = 0;
  let signal = 0;

  // =========================================================================
  // 1. INFORMATION HIDING (active ONLY when opponents CANNOT see my cards!)
  // =========================================================================
  if (ep.blindRivals) {
    // 1a. Shed ALREADY-KNOWN public cards first (revealed Dou Dizhu bottom / Guandan public tribute)!
    // Playing an already-known card leaks ZERO new information about the rest of my hidden hand!
    if (move.type === 'play' && move.cards && publiclyKnownOwnCardIds && publiclyKnownOwnCardIds.size > 0) {
      let knownPlayed = 0;
      for (const c of move.cards) {
        if (publiclyKnownOwnCardIds.has(c.id)) knownPlayed++;
      }
      if (knownPlayed > 0) {
        concealment += knownPlayed * 2.2;
      }
    }

    // 1b. Conceal hidden Bombs & 逢人配 wildcards in early/midgame when enemies are NOT urgent:
    // Opponents who cannot see our hidden bomb play boldly into our ambush; flashing it early destroys that edge!
    if (gameId === 'guandan' || gameId === 'doudizhu') {
      if (bombPower > 0 && myCards > 9 && minEnemyCardCount > 5) {
        concealment -= 8.5;
      }
      if (wildsUsed > 0 && bombPower === 0 && myCards > 8) {
        concealment -= wildsUsed * 6.0;
      }
    }

    // 1c. Bashifen concealment: avoid needlessly flashing trump ruffs on 0-point tricks early!
    if (gameId === 'bashifen' && isZeroPointRuff && myCards > 8) {
      concealment -= 5.0;
    }
  }

  // =========================================================================
  // 2. TEAMMATE SIGNALING (active ONLY when teammate CANNOT see my cards!)
  // =========================================================================
  if (ep.blindAllies) {
    if (gameId === 'guandan' || gameId === 'doudizhu') {
      // 2a. Clear cooperative yielding: when partner cannot see our hand and leads/holds a strong play
      //     (or is sprinting <= 6 cards), cleanly passing sends an unmistakable "you run, I support!" signal
      //     instead of confusing partner with ambiguous mid-card overtakes!
      if (partnerOwnsTable) {
        if (move.type === 'pass' && (partnerCardCount <= 6 || mainValue >= 10 || cardCount >= 2)) {
          signal += 4.5;
        } else if (move.type === 'play' && partnerCardCount <= 6 && myCards > partnerCardCount + 2) {
          // Overtaking a sprinting blind partner when you have many cards confuses team roles!
          signal -= 6.5;
        }
      }

      // 2b. Clear Lead Signaling: on an early/midgame free lead when partner cannot see our hand,
      //     prefer leading from a well-represented combo category (clear signal of hand rhythm)
      //     rather than weird isolated high-card singles that leave partner guessing!
      if (isFreeLead && move.type === 'play' && myCards >= 8) {
        const comboType = (move.meta?.combo as { type?: string } | undefined)?.type;
        if (comboType === 'pair' || comboType === 'full_house' || comboType === 'straight' || comboType === 'plate' || comboType === 'tube') {
          // Leading a clean low/mid structured combo clearly signals hand rhythm to blind partner!
          if (mainValue <= 11) signal += 2.4;
        }
      }

      // 2c. Sprint Signal: when down to <= 5 cards and partner cannot see our hand,
      //     shedding down to 1..2 cards clearly broadcasts imminent victory to partner!
      if (move.type === 'play' && myCards <= 6 && myCards - cardCount <= 2) {
        signal += 3.5;
      }
    }

    if (gameId === 'bashifen') {
      // 2d. Bashifen partner signaling: leading a clean side-suit Ace broadcasts suit control clearly,
      //     and feeding points to a winning blind partner reinforces trust in their lead!
      if (isSideAceLead) signal += 3.5;
      if (pointsFedToPartner > 0) signal += Math.min(8, pointsFedToPartner * 0.4);
    }
  }

  return signal * ep.blindAllies + concealment * ep.blindRivals;
}

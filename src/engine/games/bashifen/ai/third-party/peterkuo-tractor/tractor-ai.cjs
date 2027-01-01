/*
 * Human-ceiling AI & real-time Evaluator for Tractor 80-Points (升級 / 拖拉機).
 * STRICT VISIBILITY ISOLATION: accepts ONLY visibleState from Core.buildVisibleState().
 * Never reads opponents' hidden hands or dealer's unrevealed bottom cards.
 * Zero-allocation pre-sampled Common Random Numbers (CRN) for Lv.5-6 tactical play.
 * MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const C = typeof module !== 'undefined' && module.exports
    ? require('./tractor-core.cjs')
    : root.TractorCore;

  function normZero(n) { return n === 0 ? 0 : n; }

  // Deterministic lightweight RNG (local per call so levels are reproducible)
  function makeRng(seed) {
    let s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashVis(vis) {
    let h = 2166136261 >>> 0;
    h = Math.imul(h ^ (vis.roundNo + 7), 16777619) >>> 0;
    h = Math.imul(h ^ (vis.tricksPlayed + 13), 16777619) >>> 0;
    h = Math.imul(h ^ (vis.trumpSuit + 5), 16777619) >>> 0;
    h = Math.imul(h ^ (vis.viewerSeat + 3), 16777619) >>> 0;
    h = Math.imul(h ^ (vis.defenderPoints + 19), 16777619) >>> 0;
    for (let i = 0; i < vis.myHand.length; i++) {
      h = Math.imul(h ^ vis.myHand[i], 16777619) >>> 0;
    }
    return h >>> 0;
  }

  // Score how strong a suit would be as trump based strictly on viewer's own hand.
  function evalSuitStrength(hand, suit, levelFace) {
    let score = 0;
    let count = 0;
    let pairs = 0;
    const byCid = new Map();
    for (const u of hand) {
      const cid = C.cardIdOf(u);
      byCid.set(cid, (byCid.get(cid) || 0) + 1);
      if (cid === 53) score += 7.5;
      else if (cid === 52) score += 5.5;
      else {
        const s = C.suitOf(u);
        const f = C.faceOf(u);
        if (f === levelFace) {
          score += s === suit ? 5.0 : 2.5;
        } else if (s === suit) {
          count++;
          if (f === 0) score += 2.2;
          else if (f === 12) score += 1.6;
          else if (f === 11) score += 1.2;
          else score += 0.9;
        }
      }
    }
    for (const [cid, cnt] of byCid.entries()) {
      if (cnt === 2) {
        if (cid >= 52) pairs += 2;
        else if (C.suitOf(cid) === suit || cid % 13 === levelFace) pairs += 1;
      }
    }
    score += count * 0.55 + pairs * 1.4;
    return score;
  }

  function evalNtStrength(hand, levelFace) {
    let score = 0;
    let lvlCount = 0;
    let sideTops = 0;
    const byCid = new Map();
    for (const u of hand) {
      const cid = C.cardIdOf(u);
      byCid.set(cid, (byCid.get(cid) || 0) + 1);
      if (cid === 53) score += 9;
      else if (cid === 52) score += 6.5;
      else if (cid % 13 === levelFace) { lvlCount++; score += 2.8; }
      else if (cid % 13 === 0) sideTops += 1.5;
      else if (cid % 13 === 12) sideTops += 0.7;
    }
    let jPairs = 0;
    if ((byCid.get(53) || 0) === 2) jPairs += 12;
    if ((byCid.get(52) || 0) === 2) jPairs += 7;
    return score + lvlCount * 1.1 + sideTops + jPairs;
  }

  function chooseBid(vis, level) {
    const lv = Math.max(1, Math.min(6, level | 0));
    const legal = vis.legalBids || [];
    if (legal.length <= 1) return { strength: 0, suit: -1 };
    const nonPass = legal.filter(b => b.strength > 0);
    if (!nonPass.length) return { strength: 0, suit: -1 };

    const hand = vis.myHand;
    const lvlFace = vis.levelFace;
    const cur = vis.currentBid;
    const isPartnerHolding = cur && C.teamOf(cur.seat) === C.teamOf(vis.viewerSeat);

    const scored = nonPass.map(b => {
      let ev = b.suit === 4 ? evalNtStrength(hand, lvlFace) : evalSuitStrength(hand, b.suit, lvlFace);
      if (b.strength === 4) ev += 8; // double big joker is commanding
      else if (b.strength === 3) ev += 5;
      else if (b.strength === 2) ev += 3.5;
      // Avoid overriding partner's already solid bid unless reinforcing own or holding huge NT
      if (isPartnerHolding && cur.seat !== vis.viewerSeat && b.strength < 3) ev -= 8;
      if (vis.phase === 'chaodi' && b.strength >= 3) ev += 6;
      return { bid: b, ev };
    }).sort((a, b) => b.ev - a.ev);

    const best = scored[0];
    if (lv === 1) {
      // Passive/noisy beginner bidding
      if (best.bid.strength === 4) return best.bid;
      const rng = makeRng(hashVis(vis) ^ 0x111);
      return rng() < 0.45 ? { strength: 0, suit: -1 } : best.bid;
    }
    if (lv === 2) {
      if (best.ev < 14 && best.bid.strength <= 1) return { strength: 0, suit: -1 };
      return best.bid;
    }
    const threshold = best.bid.strength >= 3 ? 16 : (best.bid.strength === 2 ? 12 : 9.5);
    if (best.ev < threshold && !(vis.isFirstRound && !cur && best.ev > 7.5)) {
      return { strength: 0, suit: -1 };
    }
    return best.bid;
  }

  // Evaluate bury priority per card (higher = BETTER to bury in bottom!).
  function chooseBury(vis, level) {
    const lv = Math.max(1, Math.min(6, level | 0));
    const hand = vis.myHand.slice();
    if (hand.length <= 8) return hand;
    const trump = vis.trumpSuit;
    const lvlFace = vis.levelFace;

    // Group hand by effective suit
    const suitCounts = [0, 0, 0, 0, 0];
    const cidCounts = new Map();
    for (const u of hand) {
      suitCounts[C.effectiveSuit(u, trump, lvlFace)]++;
      const cid = C.cardIdOf(u);
      cidCounts.set(cid, (cidCounts.get(cid) || 0) + 1);
    }

    // Check if dealer holds overwhelming trump control (can protect bottom even with small points)
    let jBig = 0, jSmall = 0, trumpPairs = 0;
    for (const u of hand) {
      const cid = C.cardIdOf(u);
      if (cid === 53) jBig++;
      else if (cid === 52) jSmall++;
    }
    for (const [cid, cnt] of cidCounts.entries()) {
      if (cnt === 2 && C.isTrump(cid, trump, lvlFace)) trumpPairs++;
    }
    const bottomSafe = (jBig === 2 && trumpPairs >= 3) || suitCounts[4] >= 12;

    if (lv <= 2) {
      // L1 buries weak non-trump cards (sometimes carelessly leaves a 5 or 10);
      // L2 protects 10/K slightly but doesn't void short suits strategically
      const sorted = hand.sort((a, b) => {
        const ta = C.isTrump(a, trump, lvlFace) ? 100 : 0;
        const tb = C.isTrump(b, trump, lvlFace) ? 100 : 0;
        const pa = lv === 2 ? C.pointsOf(a) * 1.4 : 0;
        const pb = lv === 2 ? C.pointsOf(b) * 1.4 : 0;
        return (ta + pa + C.logicalRank(a, trump, lvlFace)) - (tb + pb + C.logicalRank(b, trump, lvlFace));
      });
      return sorted.slice(0, 8);
    }

    // Smart bury scoring: protect points, void short side suits, keep Aces/Pairs/Tractors/Trump!
    function buryScore(u) {
      const eff = C.effectiveSuit(u, trump, lvlFace);
      const cid = C.cardIdOf(u);
      const f = C.faceOf(u);
      const pt = C.pointsOf(u);
      const rank = C.logicalRank(u, trump, lvlFace);
      const isPair = cidCounts.get(cid) === 2;
      let sc = 0;

      if (eff === 4) {
        // Almost never bury trump cards (keep maximum ruff & control power!)
        sc -= 60 + rank * 3;
      } else {
        // Short suit voiding bonus (huge value in Tractor!)
        const cnt = suitCounts[eff];
        if (cnt <= 1) sc += 32;
        else if (cnt === 2) sc += 24;
        else if (cnt === 3) sc += 16;
        else if (cnt === 4) sc += 9;
        else sc += Math.max(0, 6 - cnt);

        // Keep side Aces (safe winners) and Pairs/Tractors
        if (f === 0 && lvlFace !== 0) sc -= 26;
        if (isPair) sc -= 18;
        sc -= rank * 1.1;
      }

      // CRITICAL: Strongly avoid burying points (5 / 10 / K) unless safe or forced!
      if (pt > 0) {
        const ptPen = lv >= 6 ? pt * 12.0 : (lv === 5 ? pt * 6.5 : (lv === 4 ? (bottomSafe ? pt * 2.0 : pt * 4.5) : pt * 2.2));
        sc -= ptPen;
      }
      return sc;
    }

    // Greedy sequential voiding for L4+: re-evaluate suit length after removing each buried card
    if (lv >= 4) {
      const remaining = hand.slice();
      const chosen = [];
      for (let k = 0; k < 8; k++) {
        // Recompute suit counts dynamically so completing a void is rewarded cleanly
        suitCounts.fill(0);
        cidCounts.clear();
        for (const u of remaining) {
          suitCounts[C.effectiveSuit(u, trump, lvlFace)]++;
          const cid = C.cardIdOf(u);
          cidCounts.set(cid, (cidCounts.get(cid) || 0) + 1);
        }
        let bestIdx = 0;
        let bestSc = -1e9;
        for (let i = 0; i < remaining.length; i++) {
          const s = buryScore(remaining[i]);
          if (s > bestSc) { bestSc = s; bestIdx = i; }
        }
        chosen.push(remaining.splice(bestIdx, 1)[0]);
      }
      return chosen;
    }

    return hand.sort((a, b) => buryScore(b) - buryScore(a)).slice(0, 8);
  }

  // Determine whether a candidate single / pair / tractor is strictly unbeaten among unseen cards!
  function buildUnseenBySuit(vis) {
    const trump = vis.trumpSuit;
    const lvlFace = vis.levelFace;
    const played = new Set(vis.playedUids);
    const mine = new Set(vis.myHand);
    const bySuit = [[], [], [], [], []];
    for (let u = 0; u < C.DECK_SIZE; u++) {
      if (played.has(u) || mine.has(u)) continue;
      bySuit[C.effectiveSuit(u, trump, lvlFace)].push(u);
    }
    return bySuit;
  }

  function isComponentSafeInVis(comp, suit, unseenBySuit, trump, lvlFace) {
    const oppCards = unseenBySuit[suit];
    if (!oppCards.length) return true;
    if (comp.type === 'single') {
      const maxOpp = Math.max(...oppCards.map(u => C.logicalRank(u, trump, lvlFace)));
      return comp.rank >= maxOpp;
    }
    const oppPS = C.extractPairsAndSingles(oppCards, trump, lvlFace);
    if (comp.type === 'pair') {
      if (!oppPS.pairs.length) return true;
      return comp.rank >= oppPS.pairs[oppPS.pairs.length - 1].rank;
    }
    if (comp.type === 'tractor') {
      const oppTr = C.findAllTractorsOfLen(oppCards, comp.len, trump, lvlFace);
      if (!oppTr.length) return true;
      const maxOppTop = Math.max(...oppTr.map(t => t.maxRank));
      return comp.maxRank >= maxOppTop;
    }
    return false;
  }

  function isSafeThrow(pattern, unseenBySuit, trump, lvlFace) {
    if (pattern.type !== 'throw') return false;
    const suit = pattern.suit;
    for (const tr of pattern.tractors) {
      if (!isComponentSafeInVis({ type: 'tractor', len: tr.len, maxRank: tr.maxRank }, suit, unseenBySuit, trump, lvlFace)) return false;
    }
    for (const pr of pattern.pairs) {
      if (!isComponentSafeInVis({ type: 'pair', rank: pr.rank }, suit, unseenBySuit, trump, lvlFace)) return false;
    }
    for (const sg of pattern.singles) {
      if (!isComponentSafeInVis({ type: 'single', rank: sg.rank }, suit, unseenBySuit, trump, lvlFace)) return false;
    }
    return true;
  }

  // Generate strategic lead candidates for current hand.
  function generateLeadCandidates(vis, unseenBySuit, level) {
    const hand = vis.myHand;
    const trump = vis.trumpSuit;
    const lvlFace = vis.levelFace;
    const groups = [[], [], [], [], []];
    for (const u of hand) groups[C.effectiveSuit(u, trump, lvlFace)].push(u);

    const cands = [];
    const seenKeys = new Set();
    function pushCand(uids, tag) {
      const key = uids.slice().sort((a, b) => a - b).join(',');
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      cands.push({ uids, tag });
    }

    for (let s = 0; s < 5; s++) {
      const g = groups[s];
      if (!g.length) continue;
      const ps = C.extractPairsAndSingles(g, trump, lvlFace);
      const { tractors, loosePairs } = C.extractTractorsFromPairs(ps.pairs);

      // 1. Safe multi-component throw (L5+ strong tactical move!)
      if (level >= 5 && (tractors.length + loosePairs.length + ps.singles.length >= 2)) {
        const allSafe = [];
        for (const tr of tractors) {
          if (isComponentSafeInVis({ type: 'tractor', len: tr.len, maxRank: tr.maxRank }, s, unseenBySuit, trump, lvlFace)) allSafe.push(...tr.uids);
        }
        for (const pr of loosePairs) {
          if (isComponentSafeInVis({ type: 'pair', rank: pr.rank }, s, unseenBySuit, trump, lvlFace)) allSafe.push(...pr.uids);
        }
        for (const sg of ps.singles) {
          if (isComponentSafeInVis({ type: 'single', rank: sg.rank }, s, unseenBySuit, trump, lvlFace)) allSafe.push(sg.uid);
        }
        if (allSafe.length >= 2) {
          const pat = C.analyzePattern(allSafe, trump, lvlFace);
          if (pat.valid && pat.type === 'throw' && isSafeThrow(pat, unseenBySuit, trump, lvlFace)) {
            pushCand(allSafe, 'safe_throw');
          }
        }
      }

      // 2. Tractors
      for (const tr of tractors) {
        pushCand(tr.uids.slice(), 'tractor');
      }
      // 3. Top pair and lowest pair
      if (loosePairs.length) {
        pushCand(loosePairs[loosePairs.length - 1].uids.slice(), 'top_pair');
        if (loosePairs.length > 1) pushCand(loosePairs[0].uids.slice(), 'low_pair');
      }
      // 4. Top single, lowest non-point single, lowest single
      if (ps.singles.length) {
        pushCand([ps.singles[ps.singles.length - 1].uid], 'top_single');
        const zeroSingles = ps.singles.filter(x => C.pointsOf(x.uid) === 0);
        if (zeroSingles.length) pushCand([zeroSingles[0].uid], 'low_safe');
        pushCand([ps.singles[0].uid], 'low_single');
      }
      // Also allow leading the lowest card from a pair if hand is tiny
      if (!ps.singles.length && !loosePairs.length && g.length <= 2) {
        pushCand([g[0]], 'forced_single');
      }
    }
    if (!cands.length && hand.length) pushCand([hand[0]], 'fallback');
    return cands;
  }

  // Generate smart follow candidates strictly obeying Core.validateFollow().
  function generateFollowCandidates(vis, level) {
    const hand = vis.myHand;
    const lp = vis.leadPattern;
    const trump = vis.trumpSuit;
    const lvlFace = vis.levelFace;
    const n = lp.uids.length;
    const suit = lp.suit;
    const inSuit = hand.filter(u => C.effectiveSuit(u, trump, lvlFace) === suit);
    const outSuit = hand.filter(u => C.effectiveSuit(u, trump, lvlFace) !== suit);

    const cands = [];
    const seen = new Set();
    function tryPush(uids, tag) {
      if (uids.length !== n) return;
      const key = uids.slice().sort((a, b) => a - b).join(',');
      if (seen.has(key)) return;
      if (!C.validateFollow(hand, uids, lp, trump, lvlFace).ok) return;
      seen.add(key);
      cands.push({ uids: uids.slice(), tag });
    }

    // Always include baseline guaranteed legal follow
    tryPush(C.pickLegalFollowUids(hand, lp, trump, lvlFace), 'legal_base');

    // Single follow variations
    if (n === 1) {
      if (inSuit.length >= 1) {
        const sorted = inSuit.slice().sort((a, b) => C.logicalRank(a, trump, lvlFace) - C.logicalRank(b, trump, lvlFace));
        const curBest = getCurrentTrickWinnerInfo(vis);
        // Lowest card that beats current winner (win cheaply!)
        const winners = sorted.filter(u => beatsCurrentWinner([u], vis));
        if (winners.length) tryPush([winners[0]], 'win_cheap');
        tryPush([sorted[sorted.length - 1]], 'win_high');
        // Feed highest point card (for partner winning!)
        const pts = sorted.filter(u => C.pointsOf(u) > 0).sort((a, b) => C.pointsOf(b) - C.pointsOf(a));
        if (pts.length) tryPush([pts[0]], 'feed_points');
        // Discard lowest zero-point card
        const zeros = sorted.filter(u => C.pointsOf(u) === 0);
        if (zeros.length) tryPush([zeros[0]], 'dump_zero');
        tryPush([sorted[0]], 'dump_low');
        void curBest;
      } else {
        // Short-suited! Consider ruffing with trump OR feeding points OR sloughing short suit
        const trumps = outSuit.filter(u => C.isTrump(u, trump, lvlFace))
          .sort((a, b) => C.logicalRank(a, trump, lvlFace) - C.logicalRank(b, trump, lvlFace));
        const nonTrumps = outSuit.filter(u => !C.isTrump(u, trump, lvlFace));

        // Ruff options
        const ruffWins = trumps.filter(u => beatsCurrentWinner([u], vis));
        if (ruffWins.length) {
          tryPush([ruffWins[0]], 'ruff_cheap');
          tryPush([ruffWins[ruffWins.length - 1]], 'ruff_high');
        }
        // Feed points (partner winning)
        const pts = nonTrumps.filter(u => C.pointsOf(u) > 0).sort((a, b) => C.pointsOf(b) - C.pointsOf(a));
        if (pts.length) tryPush([pts[0]], 'feed_points');
        // Slough zero-point from non-trump (shortest suit preference)
        const zeros = nonTrumps.filter(u => C.pointsOf(u) === 0)
          .sort((a, b) => C.logicalRank(a, trump, lvlFace) - C.logicalRank(b, trump, lvlFace));
        if (zeros.length) tryPush([zeros[0]], 'slough_zero');
        if (nonTrumps.length) tryPush([nonTrumps[0]], 'slough_low');
        if (trumps.length) tryPush([trumps[0]], 'slough_trump');
      }
      return cands;
    }

    // Multi-card follow (pair / tractor / throw)
    if (inSuit.length >= n) {
      const ps = C.extractPairsAndSingles(inSuit, trump, lvlFace);
      const { tractors } = C.extractTractorsFromPairs(ps.pairs);

      if (lp.type === 'pair') {
        if (ps.pairs.length) {
          const winners = ps.pairs.filter(p => beatsCurrentWinner(p.uids, vis));
          if (winners.length) tryPush(winners[0].uids, 'win_pair_cheap');
          tryPush(ps.pairs[ps.pairs.length - 1].uids, 'high_pair');
          tryPush(ps.pairs[0].uids, 'low_pair');
          const ptPair = ps.pairs.filter(p => C.pointsOf(p.uids[0]) > 0).sort((a, b) => C.pointsOf(b.uids[0]) - C.pointsOf(a.uids[0]));
          if (ptPair.length) tryPush(ptPair[0].uids, 'feed_pair_pts');
        } else {
          // No pairs: try zero-point slough OR point-feeding!
          const byPtsDesc = inSuit.slice().sort((a, b) => C.pointsOf(b) - C.pointsOf(a) || C.logicalRank(a, trump, lvlFace) - C.logicalRank(b, trump, lvlFace));
          const byPtsAsc = inSuit.slice().sort((a, b) => C.pointsOf(a) - C.pointsOf(b) || C.logicalRank(a, trump, lvlFace) - C.logicalRank(b, trump, lvlFace));
          tryPush(byPtsAsc.slice(0, 2), 'dump_zero_2');
          tryPush(byPtsDesc.slice(0, 2), 'feed_pts_2');
        }
      } else if (lp.type === 'tractor') {
        const k = lp.tractorLen;
        const tMatches = C.findAllTractorsOfLen(inSuit, k, trump, lvlFace);
        if (tMatches.length) {
          const byRank = new Map();
          for (const p of ps.pairs) if (!byRank.has(p.rank)) byRank.set(p.rank, p);
          for (const tm of tMatches) {
            const uList = [];
            for (let r = tm.minRank; r <= tm.maxRank; r++) uList.push(...byRank.get(r).uids);
            tryPush(uList, beatsCurrentWinner(uList, vis) ? 'win_tractor' : 'follow_tractor');
          }
        }
        // Fallback fill variants (point-heavy vs zero-heavy)
        const base = C.pickLegalFollowUids(hand, lp, trump, lvlFace);
        tryPush(base, 'follow_fill');
        void tractors;
      } else {
        // Throw follow: try low zero-dump and point-feed preserving required pairs
        tryPush(C.pickLegalFollowUids(hand, lp, trump, lvlFace), 'follow_throw');
      }
    } else {
      // Short-suited on multi-card lead!
      const remNeed = n - inSuit.length;
      const trumps = outSuit.filter(u => C.isTrump(u, trump, lvlFace));
      const nonTrumps = outSuit.filter(u => !C.isTrump(u, trump, lvlFace));

      // Attempt full trump ruff if completely void in lead suit!
      if (inSuit.length === 0 && suit !== C.SUIT_TRUMP && trumps.length >= n) {
        const tps = C.extractPairsAndSingles(trumps, trump, lvlFace);
        if (lp.type === 'pair') {
          for (const p of tps.pairs) {
            if (beatsCurrentWinner(p.uids, vis)) { tryPush(p.uids, 'ruff_pair'); break; }
          }
          if (tps.pairs.length) tryPush(tps.pairs[tps.pairs.length - 1].uids, 'ruff_pair_high');
        } else if (lp.type === 'tractor') {
          const tms = C.findAllTractorsOfLen(trumps, lp.tractorLen, trump, lvlFace);
          const byRank = new Map();
          for (const p of tps.pairs) if (!byRank.has(p.rank)) byRank.set(p.rank, p);
          for (const tm of tms) {
            const uList = [];
            for (let r = tm.minRank; r <= tm.maxRank; r++) uList.push(...byRank.get(r).uids);
            if (beatsCurrentWinner(uList, vis)) { tryPush(uList, 'ruff_tractor'); break; }
          }
        }
      }

      // Discard variants: maximize points (for partner) vs minimize points (protect from opponent)
      const feedPool = nonTrumps.slice().sort((a, b) => C.pointsOf(b) - C.pointsOf(a) || C.logicalRank(a, trump, lvlFace) - C.logicalRank(b, trump, lvlFace))
        .concat(trumps.slice().sort((a, b) => C.logicalRank(a, trump, lvlFace) - C.logicalRank(b, trump, lvlFace)));
      const safePool = nonTrumps.slice().sort((a, b) => C.pointsOf(a) - C.pointsOf(b) || C.logicalRank(a, trump, lvlFace) - C.logicalRank(b, trump, lvlFace))
        .concat(trumps.slice().sort((a, b) => C.logicalRank(a, trump, lvlFace) - C.logicalRank(b, trump, lvlFace)));
      tryPush(inSuit.concat(feedPool.slice(0, remNeed)), 'feed_pts_multi');
      tryPush(inSuit.concat(safePool.slice(0, remNeed)), 'dump_zero_multi');
    }

    if (!cands.length) {
      cands.push({ uids: C.pickLegalFollowUids(hand, lp, trump, lvlFace), tag: 'fallback' });
    }
    void level;
    return cands;
  }

  function getCurrentTrickWinnerInfo(vis) {
    if (!vis.currentTrick.length || !vis.leadPattern) return { winner: -1, pts: 0 };
    const winner = C.resolveTrick(vis.currentTrick, vis.leadPattern, vis.trumpSuit, vis.levelFace);
    let pts = 0;
    for (const e of vis.currentTrick) pts += C.sumPoints(e.uids);
    return { winner, pts };
  }

  function beatsCurrentWinner(uids, vis) {
    if (!vis.currentTrick.length || !vis.leadPattern) return true;
    const before = C.resolveTrick(vis.currentTrick, vis.leadPattern, vis.trumpSuit, vis.levelFace);
    const hypothetical = vis.currentTrick.concat([{ seat: vis.viewerSeat, uids }]);
    const after = C.resolveTrick(hypothetical, vis.leadPattern, vis.trumpSuit, vis.levelFace);
    return after === vis.viewerSeat && before !== vis.viewerSeat;
  }

  // Score a candidate play from viewer's team perspective (+ = good for my team).
  function heuristicScore(uids, vis, unseenBySuit, level) {
    const me = vis.viewerSeat;
    const myTeam = C.teamOf(me);
    const dealerTeam = C.teamOf(vis.dealer);
    const isDealerSide = myTeam === dealerTeam;
    const trump = vis.trumpSuit;
    const lvlFace = vis.levelFace;
    const trickCardsLeftAfter = vis.myHand.length - uids.length;
    const isLateEndgame = trickCardsLeftAfter <= 4;
    const myPointsInPlay = C.sumPoints(uids);
    const useAdvanced = level >= 6;
    const voidSets = useAdvanced ? vis.exposedVoids.map(arr => new Set(arr)) : null;

    // Count trump length in hand for clearing trump heuristic
    let myTrumps = 0;
    for (const u of vis.myHand) if (C.isTrump(u, trump, lvlFace)) myTrumps++;

    // LEAD evaluation
    if (vis.currentTrick.length === 0) {
      const pat = C.analyzePattern(uids, trump, lvlFace);
      if (!pat.valid) return -1e6;
      let sc = 0;

      if (pat.type === 'throw') {
        if (isSafeThrow(pat, unseenBySuit, trump, lvlFace)) {
          sc += 28 + uids.length * 4 + (isLateEndgame ? 18 : 0);
        } else {
          sc -= 55; // NEVER blind throw when opponents hold bigger!
        }
      } else if (pat.type === 'tractor') {
        const safe = isComponentSafeInVis({ type: 'tractor', len: pat.tractorLen, maxRank: pat.maxRank }, pat.suit, unseenBySuit, trump, lvlFace);
        sc += safe ? (26 + pat.tractorLen * 7) : 14;
        if (pat.suit === C.SUIT_TRUMP && myTrumps >= 7 && isDealerSide) sc += 10; // clear trumps!
        if (isLateEndgame && safe) sc += 18; // huge bottom multiplier leverage!
      } else if (pat.type === 'pair') {
        const safe = isComponentSafeInVis({ type: 'pair', rank: pat.maxRank }, pat.suit, unseenBySuit, trump, lvlFace);
        sc += safe ? 22 : (pat.suit === C.SUIT_TRUMP && myTrumps >= 7 ? 12 : 4);
        if (isLateEndgame && safe) sc += 12;
        if (!safe) sc -= myPointsInPlay * 1.4;
      } else {
        const safe = isComponentSafeInVis({ type: 'single', rank: pat.maxRank }, pat.suit, unseenBySuit, trump, lvlFace);
        if (pat.suit === C.SUIT_TRUMP) {
          // Dealer with long trumps clears enemy trumps; defender avoids draining partner unless strong
          if (isDealerSide && myTrumps >= 7 && safe) sc += 17;
          else if (safe && isLateEndgame) sc += 20;
          else if (safe && !isDealerSide && vis.defenderPoints >= 65) sc += 10;
          else sc -= 2;
        } else {
          if (safe) sc += 18 + (isLateEndgame ? 8 : 0);
          else sc += 2 - myPointsInPlay * 1.6;
        }
      }
      // L6 Exposed-Void Exploitation: avoid leading side suit into opponent's void (prevents losing Aces/points to ruff!)
      if (useAdvanced && pat.suit !== C.SUIT_TRUMP) {
        const opp1 = (me + 1) % 4;
        const opp2 = (me + 3) % 4;
        const mate = C.partnerOf(me);
        const oppVoid = voidSets[opp1].has(pat.suit) || voidSets[opp2].has(pat.suit);
        const mateVoid = voidSets[mate].has(pat.suit);
        if (oppVoid && !voidSets[opp1].has(C.SUIT_TRUMP)) sc -= 12 + myPointsInPlay * 1.2;
        if (mateVoid && !oppVoid && myPointsInPlay === 0 && pat.type === 'single') sc += 8;
        // Never lead unprotected 5/10/K side card when opponents still hold bigger!
        if (myPointsInPlay > 0 && !isComponentSafeInVis({ type: pat.type === 'tractor' ? 'tractor' : pat.type === 'pair' ? 'pair' : 'single', rank: pat.maxRank, maxRank: pat.maxRank, len: pat.tractorLen || 1 }, pat.suit, unseenBySuit, trump, lvlFace)) {
          sc -= myPointsInPlay * 1.4;
        }
      }
      // Subtle preference to avoid risking points on unsafe leads
      if (!isComponentSafeInVis({ type: pat.type === 'tractor' ? 'tractor' : pat.type === 'pair' ? 'pair' : 'single', rank: pat.maxRank, maxRank: pat.maxRank, len: pat.tractorLen || 1 }, pat.suit, unseenBySuit, trump, lvlFace)) {
        sc -= myPointsInPlay * (level >= 4 ? 1.5 : 0.8);
      }
      // Bonus for winning last-trick bottom capture control
      if (trickCardsLeftAfter === 0 && pat.type === 'pair') sc += 8;
      return sc;
    }

    // FOLLOW evaluation
    const afterTrick = vis.currentTrick.concat([{ seat: me, uids }]);
    const winnerAfter = C.resolveTrick(afterTrick, vis.leadPattern, trump, lvlFace);
    const winnerBefore = C.resolveTrick(vis.currentTrick, vis.leadPattern, trump, lvlFace);
    const winTeamAfter = C.teamOf(winnerAfter);
    const mySideWins = winTeamAfter === myTeam;
    const isLastToAct = afterTrick.length === 4;
    const trickPtsBefore = vis.currentTrick.reduce((s, p) => s + C.sumPoints(p.uids), 0);
    const totalTrickPts = trickPtsBefore + myPointsInPlay;
    const isFinalTrick = trickCardsLeftAfter === 0;
    const avgRank = uids.reduce((s, u) => s + C.logicalRank(u, trump, lvlFace), 0) / uids.length;
    const usedTrumps = uids.filter(u => C.isTrump(u, trump, lvlFace)).length;
    const partnerWinningBefore = winnerBefore !== me && C.teamOf(winnerBefore) === myTeam;

    let sc = 0;

    if (mySideWins) {
      // Winning or partner winning!
      sc += totalTrickPts * (isDealerSide ? 1.2 : 1.45);
      // Feeding points to partner's winner (跑分!)
      if (partnerWinningBefore && winnerAfter === winnerBefore) {
        sc += myPointsInPlay * (isLastToAct ? 2.1 : 1.0);
        // Save high cards / trumps when partner already holds it!
        sc -= usedTrumps * 8;
        sc -= avgRank * 0.7;
      } else if (winnerAfter === me) {
        // I took over the trick
        sc += 9 + trickPtsBefore * (isLastToAct ? 1.5 : 0.75);
        // Win cheaply!
        sc -= avgRank * 0.65;
        if (usedTrumps > 0 && vis.leadPattern.suit !== C.SUIT_TRUMP) {
          // Worth ruffing points or late-game bottom control!
          sc += trickPtsBefore * 1.1 + (isLateEndgame ? 10 : 0) - usedTrumps * 2.5;
        }
        // Extra bonus if we take a high card from enemy in last trick to capture/protect bottom!
        if (isFinalTrick) {
          sc += 60 * C.bottomCaptureMultiplier(C.analyzePattern(uids, trump, lvlFace));
        }
      }
      // If NOT last to act, moderate risk discount when pushing points
      if (!isLastToAct && myPointsInPlay > 0) {
        const safeNow = vis.leadPattern.suit === C.effectiveSuit(uids[0], trump, lvlFace) &&
          isComponentSafeInVis({ type: vis.leadPattern.type === 'tractor' ? 'tractor' : vis.leadPattern.type === 'pair' ? 'pair' : 'single', rank: Math.max(...uids.map(u => C.logicalRank(u, trump, lvlFace))), maxRank: Math.max(...uids.map(u => C.logicalRank(u, trump, lvlFace))), len: vis.leadPattern.tractorLen || 1 }, vis.leadPattern.suit, unseenBySuit, trump, lvlFace);
        if (!safeNow && !partnerWinningBefore) sc -= myPointsInPlay * 1.1;
      }
    } else {
      // Opponent currently wins this trick! Protect 5/10/K at ALL costs!
      sc -= totalTrickPts * (isDealerSide ? 1.3 : 1.2);
      sc -= myPointsInPlay * (level >= 3 ? 2.6 : 1.4);
      sc -= usedTrumps * 5.0; // don't waste trumps on a lost trick
      sc -= avgRank * 0.45;
    }

    // Small strategic preference: when discarding off-suit zero-point card, prefer clearing shorter suit (for ruffing next!)
    if (vis.leadPattern.suit !== C.SUIT_TRUMP && !uids.every(u => C.effectiveSuit(u, trump, lvlFace) === vis.leadPattern.suit)) {
      const suitCount = [0, 0, 0, 0, 0];
      for (const u of vis.myHand) suitCount[C.effectiveSuit(u, trump, lvlFace)]++;
      for (const u of uids) {
        const ef = C.effectiveSuit(u, trump, lvlFace);
        if (ef < 4 && suitCount[ef] <= 2) sc += 3.5;
      }
    }

    return sc;
  }

  // Fast smart follow for rollout worlds (avoids dumping points to opponents, feeds partner!)
  function fastRolloutFollow(hand, leadPat, curTrick, seat, dealerTeam, trump, lvlFace) {
    const n = leadPat.uids.length;
    if (n > 1) return C.pickLegalFollowUids(hand, leadPat, trump, lvlFace);
    const suit = leadPat.suit;
    const inSuit = [];
    const outSuit = [];
    for (let i = 0; i < hand.length; i++) {
      const u = hand[i];
      if (C.effectiveSuit(u, trump, lvlFace) === suit) inSuit.push(u);
      else outSuit.push(u);
    }
    const pool = inSuit.length ? inSuit : outSuit;
    if (pool.length === 1) return [pool[0]];

    const curWinner = C.resolveTrick(curTrick, leadPat, trump, lvlFace);
    const partnerWinning = C.teamOf(curWinner) === C.teamOf(seat);
    let trickPts = 0;
    for (let i = 0; i < curTrick.length; i++) trickPts += C.sumPoints(curTrick[i].uids);
    const isLast = curTrick.length === 3;

    if (inSuit.length) {
      let lowZero = -1, lowZeroRank = 999;
      let highPt = -1, highPtVal = 0;
      let cheapWin = -1, cheapWinRank = 999;
      for (let i = 0; i < inSuit.length; i++) {
        const u = inSuit[i];
        const rk = C.logicalRank(u, trump, lvlFace);
        const pt = C.pointsOf(u);
        if (pt > highPtVal) { highPtVal = pt; highPt = u; }
        if (pt === 0 && rk < lowZeroRank) { lowZeroRank = rk; lowZero = u; }
        if (!partnerWinning) {
          const after = C.resolveTrick(curTrick.concat([{ seat, uids: [u] }]), leadPat, trump, lvlFace);
          if (after === seat && rk < cheapWinRank) { cheapWinRank = rk; cheapWin = u; }
        }
      }
      if (partnerWinning && isLast && highPt !== -1) return [highPt];
      if (!partnerWinning && cheapWin !== -1 && (trickPts >= 5 || isLast)) return [cheapWin];
      if (lowZero !== -1) return [lowZero];
      // Lowest card
      let minU = inSuit[0], minR = C.logicalRank(minU, trump, lvlFace);
      for (let i = 1; i < inSuit.length; i++) {
        const r = C.logicalRank(inSuit[i], trump, lvlFace);
        if (r < minR) { minR = r; minU = inSuit[i]; }
      }
      return [minU];
    }

    // Short-suited: ruff with cheapest trump if points on table, feed partner, or slough zero!
    if (partnerWinning && curTrick.length === 3) {
      let bestPt = -1, bestPtVal = 0;
      for (let i = 0; i < outSuit.length; i++) {
        const u = outSuit[i];
        if (!C.isTrump(u, trump, lvlFace)) {
          const pt = C.pointsOf(u);
          if (pt > bestPtVal) { bestPtVal = pt; bestPt = u; }
        }
      }
      if (bestPt !== -1) return [bestPt];
    }
    if (!partnerWinning && trickPts >= 10 && suit !== C.SUIT_TRUMP) {
      let bestRuff = -1, bestRuffRank = 999;
      for (let i = 0; i < outSuit.length; i++) {
        const u = outSuit[i];
        if (C.isTrump(u, trump, lvlFace)) {
          const after = C.resolveTrick(curTrick.concat([{ seat, uids: [u] }]), leadPat, trump, lvlFace);
          if (after === seat) {
            const r = C.logicalRank(u, trump, lvlFace);
            if (r < bestRuffRank) { bestRuffRank = r; bestRuff = u; }
          }
        }
      }
      if (bestRuff !== -1) return [bestRuff];
    }
    // Slough lowest zero-point non-trump
    let bestSlough = outSuit[0], bestScore = 999;
    for (let i = 0; i < outSuit.length; i++) {
      const u = outSuit[i];
      const sc = (C.isTrump(u, trump, lvlFace) ? 100 : 0) + C.pointsOf(u) * 8 + C.logicalRank(u, trump, lvlFace);
      if (sc < bestScore) { bestScore = sc; bestSlough = u; }
    }
    void dealerTeam;
    return [bestSlough];
  }

  // Zero-allocation fast rollout step inside CRN worlds (no deep object cloning!).
  function fastRolloutWorld(vis, candUids, sampledHands, rng, horizonSteps) {
    const trump = vis.trumpSuit;
    const lvlFace = vis.levelFace;
    const dealerTeam = C.teamOf(vis.dealer);
    const myTeam = C.teamOf(vis.viewerSeat);
    const hands = [
      sampledHands[0].slice(),
      sampledHands[1].slice(),
      sampledHands[2].slice(),
      sampledHands[3].slice()
    ];

    const removeCards = (s, uids) => {
      const h = hands[s];
      for (let i = 0; i < uids.length; i++) {
        const idx = h.indexOf(uids[i]);
        if (idx !== -1) h.splice(idx, 1);
      }
    };

    let defPts = vis.defenderPoints;
    const trick = vis.currentTrick.map(e => ({ seat: e.seat, uids: e.uids.slice() }));
    let leadSeat = vis.currentTrick.length ? vis.leadSeat : vis.viewerSeat;
    let leadPat = vis.currentTrick.length ? vis.leadPattern : C.analyzePattern(candUids, trump, lvlFace);
    let actualCand = candUids;

    if (trick.length === 0 && leadPat.type === 'throw') {
      const chk = C.checkThrowValidity(leadPat, hands, vis.viewerSeat, trump, lvlFace);
      if (!chk.ok) {
        actualCand = chk.actualPattern.uids;
        leadPat = chk.actualPattern;
        if (vis.rules.throwPenalty) {
          defPts += myTeam === dealerTeam ? 10 : -10;
        }
      }
    }

    removeCards(vis.viewerSeat, actualCand);
    trick.push({ seat: vis.viewerSeat, uids: actualCand });
    let nextSeat = (vis.viewerSeat + 1) % 4;
    let lastWinner = vis.viewerSeat;
    let lastWinUids = actualCand;
    let steps = 0;
    const maxSteps = horizonSteps || 12;

    while (steps < maxSteps) {
      if (trick.length === 4) {
        const w = C.resolveTrick(trick, leadPat, trump, lvlFace);
        const wEntry = trick.find(e => e.seat === w);
        let pts = 0;
        for (let i = 0; i < 4; i++) pts += C.sumPoints(trick[i].uids);
        if (C.teamOf(w) !== dealerTeam) defPts += pts;
        lastWinner = w;
        lastWinUids = wEntry ? wEntry.uids : [];
        trick.length = 0;
        leadPat = null;
        nextSeat = w;
        if (hands[0].length === 0 || hands[w].length === 0) break;
      }

      const h = hands[nextSeat];
      if (!h.length) break;
      let chosen;
      if (trick.length === 0) {
        if (horizonSteps >= 16) {
          // Smarter L6 rollout lead: preserve trump pairs/tractors, cash safe side singles, avoid dumping points!
          let bestU = [h[0]];
          let bestKey = -999;
          const cntMap = new Map();
          for (let i = 0; i < h.length; i++) {
            const cid = C.cardIdOf(h[i]);
            cntMap.set(cid, (cntMap.get(cid) || 0) + 1);
          }
          for (let i = 0; i < h.length; i++) {
            const u = h[i];
            const rk = C.logicalRank(u, trump, lvlFace);
            const tr = C.isTrump(u, trump, lvlFace);
            const isPair = cntMap.get(C.cardIdOf(u)) === 2;
            const pt = C.pointsOf(u);
            let key = (tr ? 8 : 11) + rk * 0.65 - pt * 0.8 + (isPair && !tr ? 2 : 0) - (isPair && tr ? 4 : 0);
            if (rk >= 11 && !tr) key += 6; // cash high side Ace/King early
            key += rng() * 0.8;
            if (key > bestKey) { bestKey = key; bestU = [u]; }
          }
          chosen = bestU;
        } else {
          let best = h[0];
          let bestKey = -999;
          for (let i = 0; i < h.length; i++) {
            const u = h[i];
            const rk = C.logicalRank(u, trump, lvlFace);
            const tr = C.isTrump(u, trump, lvlFace);
            const key = (tr ? 10 : 12) + rk * 0.55 - C.pointsOf(u) * 0.45 + rng() * 1.2;
            if (key > bestKey) { bestKey = key; best = u; }
          }
          chosen = [best];
        }
        leadPat = C.analyzePattern(chosen, trump, lvlFace);
        leadSeat = nextSeat;
      } else {
        chosen = fastRolloutFollow(h, leadPat, trick, nextSeat, dealerTeam, trump, lvlFace);
      }
      removeCards(nextSeat, chosen);
      trick.push({ seat: nextSeat, uids: chosen });
      nextSeat = (nextSeat + 1) % 4;
      steps++;
    }

    let bonus = 0;
    if (hands[0].length === 0 && C.teamOf(lastWinner) !== dealerTeam) {
      const wp = C.analyzePattern(lastWinUids, trump, lvlFace);
      bonus = 20 * C.bottomCaptureMultiplier(wp);
    }
    const finalDef = defPts + bonus;
    void leadSeat;
    return myTeam === dealerTeam ? -finalDef : finalDef;
  }

  // Sample consistent opponent hands respecting exposedVoids and known counts (zero peeking!)
  function sampleHiddenHands(vis, rng) {
    const trump = vis.trumpSuit;
    const lvlFace = vis.levelFace;
    const played = new Set(vis.playedUids);
    const mine = new Set(vis.myHand);
    const pool = [];
    for (let u = 0; u < C.DECK_SIZE; u++) {
      if (!played.has(u) && !mine.has(u)) pool.push(u);
    }
    // Shuffle pool
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
    }

    const hands = [[], [], [], []];
    hands[vis.viewerSeat] = vis.myHand.slice();
    const voidSets = vis.exposedVoids.map(arr => new Set(arr));
    const need = vis.handCounts.slice();
    need[vis.viewerSeat] = 0;

    // Assign cards respecting exposedVoids (dealer bottom cards stay as remainder in pool!)
    const unassigned = [];
    for (const u of pool) {
      const ef = C.effectiveSuit(u, trump, lvlFace);
      const elig = [];
      for (let s = 0; s < 4; s++) {
        if (s !== vis.viewerSeat && need[s] > 0 && !voidSets[s].has(ef)) elig.push(s);
      }
      if (elig.length) {
        const pick = elig[Math.floor(rng() * elig.length)];
        hands[pick].push(u);
        need[pick]--;
      } else {
        unassigned.push(u);
      }
    }
    // Fill any remaining shortage
    for (const u of unassigned) {
      for (let s = 0; s < 4; s++) {
        if (s !== vis.viewerSeat && need[s] > 0) {
          hands[s].push(u);
          need[s]--;
          break;
        }
      }
    }
    return hands;
  }

  function rankPlayCandidates(vis, level) {
    const lv = Math.max(1, Math.min(6, level | 0));
    const unseenBySuit = buildUnseenBySuit(vis);
    const isLead = vis.currentTrick.length === 0;
    const cands = isLead
      ? generateLeadCandidates(vis, unseenBySuit, lv)
      : generateFollowCandidates(vis, lv);

    if (cands.length === 1) {
      return [{ uids: cands[0].uids, tag: cands[0].tag, score: 0 }];
    }

    const scored = cands.map(c => ({
      uids: c.uids,
      tag: c.tag,
      hScore: heuristicScore(c.uids, vis, unseenBySuit, lv),
      score: 0
    }));
    scored.sort((a, b) => b.hScore - a.hScore);

    // L1–L5 tiered human-skill curve (smooth monotonic progression from beginner to expert!)
    if (lv <= 5) {
      const rng = makeRng(hashVis(vis) ^ (lv * 997));
      for (const s of scored) {
        let base = s.hScore;
        if (lv <= 4) {
          if (s.tag === 'safe_throw') base -= 15;
          if (lv <= 3 && (s.tag === 'ruff_cheap' || s.tag === 'feed_points')) base -= 4;
        }
        if (lv === 1) s.score = base * 0.14 + (rng() - 0.5) * 90;
        else if (lv === 2) s.score = base * 0.36 + (rng() - 0.5) * 52;
        else if (lv === 3) s.score = base * 0.58 + (rng() - 0.5) * 28;
        else if (lv === 4) s.score = base * 0.78 + (rng() - 0.5) * 14;
        else s.score = base * 0.90 + (rng() - 0.5) * 8; // L5: strong tactical player with safe throws, no CRN
      }
      scored.sort((a, b) => b.score - a.score);
      return scored;
    }

    // L6 (Human Ceiling): zero-noise heuristic + exposed-void exploitation + safe throws + strict 0-pt bury + 24-world CRN!
    const topK = scored.slice(0, Math.min(scored.length, 6));
    const worldsCount = 24;
    const horizon = 16;
    const baseRng = makeRng(hashVis(vis) ^ 0x5f3759df);
    const worlds = new Array(worldsCount);
    for (let w = 0; w < worldsCount; w++) {
      worlds[w] = sampleHiddenHands(vis, baseRng);
    }

    for (let i = 0; i < topK.length; i++) {
      const cand = topK[i];
      let sum = 0;
      for (let w = 0; w < worldsCount; w++) {
        const wRng = makeRng((w + 1) * 7919 + hashVis(vis));
        sum += fastRolloutWorld(vis, cand.uids, worlds[w], wRng, horizon);
      }
      const ev = sum / worldsCount;
      const isThrowBonus = cand.tag === 'safe_throw' ? 14 : 0;
      cand.score = cand.hScore * 0.94 + ev * 0.22 + isThrowBonus;
    }
    for (let i = topK.length; i < scored.length; i++) {
      scored[i].score = scored[i].hScore - 999;
    }
    topK.sort((a, b) => b.score - a.score);
    return topK.concat(scored.slice(topK.length));
  }

  function choosePlay(vis, level) {
    const ranked = rankPlayCandidates(vis, level);
    return ranked[0].uids.slice();
  }

  // Real-time evaluation payload for "◎ Eval" panel
  function evaluateState(vis, opponentLevel) {
    const lv = 6;
    const opp = Math.max(1, Math.min(6, opponentLevel || 4));
    if (vis.phase === 'bid' || vis.phase === 'chaodi') {
      const best = chooseBid(vis, lv);
      const legal = vis.legalBids || [];
      const rows = legal.map(b => {
        const sc = b.strength === 0 ? 0 : (b.suit === 4 ? evalNtStrength(vis.myHand, vis.levelFace) : evalSuitStrength(vis.myHand, b.suit, vis.levelFace)) + b.strength * 2.5;
        return { kind: 'bid', bid: b, label: b.label, score: normZero(Math.round(sc * 10) / 10), isTop: b.strength === best.strength && b.suit === best.suit };
      }).sort((a, b) => b.score - a.score).slice(0, 4);
      return { phase: vis.phase, opponentLevel: opp, recommended: best, candidates: rows };
    }
    if (vis.phase === 'bury') {
      const bury = chooseBury(vis, lv);
      const pts = C.sumPoints(bury);
      return {
        phase: 'bury',
        opponentLevel: opp,
        recommended: bury,
        buryPoints: pts,
        safeTag: pts === 0 ? 'zero_pts' : 'risk_pts',
        candidates: [{ kind: 'bury', uids: bury, score: normZero(-pts), tag: pts === 0 ? 'zero_pts' : 'risk_pts' }]
      };
    }
    if (vis.phase === 'play') {
      const ranked = rankPlayCandidates(vis, lv);
      const unseenBySuit = buildUnseenBySuit(vis);
      const top = ranked.slice(0, 3).map(r => {
        const pat = C.analyzePattern(r.uids, vis.trumpSuit, vis.levelFace);
        const throwCheck = pat.type === 'throw'
          ? (isSafeThrow(pat, unseenBySuit, vis.trumpSuit, vis.levelFace) ? 'safe_throw' : 'risk_throw')
          : r.tag;
        return { kind: 'play', uids: r.uids.slice(), score: normZero(Math.round(r.score * 10) / 10), tag: throwCheck, type: pat.type };
      });
      const defPts = vis.defenderPoints;
      const winProb = Math.max(5, Math.min(95, Math.round(50 + (C.teamOf(vis.viewerSeat) === C.teamOf(vis.dealer) ? (80 - defPts) * 0.45 : (defPts - 80) * 0.45) + (4 - opp) * 4)));
      return { phase: 'play', opponentLevel: opp, winProb, recommended: top[0]?.uids || [], candidates: top };
    }
    return { phase: vis.phase, opponentLevel: opp, candidates: [] };
  }

  // Expose safe throw preview helper for UI live badge when selecting multi-card throws!
  function checkThrowSafeVisible(uids, vis) {
    const pat = C.analyzePattern(uids, vis.trumpSuit, vis.levelFace);
    if (!pat.valid || pat.type !== 'throw') return null;
    const unseen = buildUnseenBySuit(vis);
    return isSafeThrow(pat, unseen, vis.trumpSuit, vis.levelFace);
  }

  const api = {
    chooseBid,
    chooseBury,
    choosePlay,
    rankPlayCandidates,
    evaluateState,
    checkThrowSafeVisible,
    isSafeThrow,
    evalSuitStrength,
    evalNtStrength
  };

  root.TractorAI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

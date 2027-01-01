/*
 * Tractor 80-Points (升級 / 拖拉機) Pure Core Engine
 * Double deck: 108 cards (uid 0..107, cardId = uid % 54; 52 = JB 小王, 53 = JR 大王)
 * 4 players 2v2 partnership: NS (seats 0 South, 2 North) vs EW (seats 1 West, 3 East)
 * Zero DOM / external dependencies. Hand-written cloneState(). Strict visibleState isolation.
 * MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const DECK_SIZE = 108;
  const HAND_SIZE = 25;
  const BOTTOM_SIZE = 8;
  const TOTAL_POINTS = 200;
  const SUIT_CODES = ['C', 'D', 'H', 'S'];
  const SUIT_SYMBOLS = ['♣', '♦', '♥', '♠'];
  const STRAIN_SYMBOLS = ['♣', '♦', '♥', '♠', 'NT'];
  const SEAT_CODES = ['S', 'W', 'N', 'E'];
  const FACE_LABELS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const CARD_SMALL_JOKER = 52;
  const CARD_BIG_JOKER = 53;
  const SUIT_TRUMP = 4; // logical effective suit index for trump

  // Level index 0..12 => '2'..'K','A'
  const LEVEL_LABELS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const LEVEL_FACES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0];
  const MUST_PLAY_LEVELS = [3, 8, 11]; // 5, 10, K

  const DEFAULT_RULES = {
    scoring: 'standard',      // 'standard' | 'single'
    mustPlay510K: false,      // true = must win as dealer on 5, 10, K
    allowChaoDi: false,       // true = allow higher counter-bid after dealer buries bottom
    allowNoTrump: true,       // true = double small/big joker calls No Trump (NT)
    throwPenalty: true        // true = failed throw penalizes thrower team by 10 points
  };

  function makeRng(seed) {
    let s = (seed >>> 0) || 1;
    return function next() {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function normZero(n) { return n === 0 ? 0 : n; }

  function cardIdOf(uid) { return uid >= 54 ? uid - 54 : uid; }
  function deckIdxOf(uid) { return uid >= 54 ? 1 : 0; }
  function suitOf(uid) {
    const cid = cardIdOf(uid);
    if (cid >= 52) return -1;
    return (cid / 13) | 0;
  }
  function faceOf(uid) {
    const cid = cardIdOf(uid);
    if (cid === 52) return 13;
    if (cid === 53) return 14;
    return cid % 13;
  }
  function pointsOf(uid) {
    const f = faceOf(uid);
    if (f === 4) return 5;
    if (f === 9 || f === 12) return 10;
    return 0;
  }
  function sumPoints(uids) {
    let total = 0;
    for (let i = 0; i < uids.length; i++) total += pointsOf(uids[i]);
    return total;
  }

  function teamOf(seat) { return seat % 2; } // 0 = NS (0,2), 1 = EW (1,3)
  function partnerOf(seat) { return (seat + 2) % 4; }
  function levelFaceOf(levelIdx) {
    const idx = Math.max(0, Math.min(12, levelIdx | 0));
    return LEVEL_FACES[idx];
  }
  function levelLabelOf(levelIdx) {
    const idx = Math.max(0, Math.min(12, levelIdx | 0));
    return LEVEL_LABELS[idx];
  }

  function isJoker(uid) {
    const cid = cardIdOf(uid);
    return cid === 52 || cid === 53;
  }

  function isTrump(uid, trumpSuit, levelFace) {
    const cid = cardIdOf(uid);
    if (cid === 52 || cid === 53) return true;
    const f = cid % 13;
    if (f === levelFace) return true;
    if (trumpSuit >= 0 && trumpSuit < 4 && ((cid / 13) | 0) === trumpSuit) return true;
    return false;
  }

  function effectiveSuit(uid, trumpSuit, levelFace) {
    return isTrump(uid, trumpSuit, levelFace) ? SUIT_TRUMP : suitOf(uid);
  }

  // Non-level rank 0..11 in order 2,3,4,5,6,7,8,9,10,J,Q,K,A skipping levelFace.
  function nonLevelRank(face, levelFace) {
    // Base linear index: 2->0, 3->1, ..., K->11, A->12
    const base = face === 0 ? 12 : face - 1;
    const lvlBase = levelFace === 0 ? 12 : levelFace - 1;
    if (base === lvlBase) return -1;
    return base > lvlBase ? base - 1 : base;
  }

  // Logical rank within effective suit (higher beats lower; equal = tie, first led wins).
  // Side suits: 0..11 (non-level ranks skipping levelFace)
  // Trump (suited): 0..11 (trump suit non-level) < 12 (off-suit level cards) < 13 (trump level card) < 14 (JB) < 15 (JR)
  // Trump (NT, trumpSuit === 4): 0 (any level card) < 1 (JB) < 2 (JR)
  function logicalRank(uid, trumpSuit, levelFace) {
    const cid = cardIdOf(uid);
    if (trumpSuit === 4) {
      if (cid === 53) return 2;
      if (cid === 52) return 1;
      return 0; // level card in NT
    }
    if (cid === 53) return 15;
    if (cid === 52) return 14;
    const s = (cid / 13) | 0;
    const f = cid % 13;
    if (f === levelFace) return s === trumpSuit ? 13 : 12;
    if (s === trumpSuit) return nonLevelRank(f, levelFace);
    return nonLevelRank(f, levelFace);
  }

  // Full sort key for hand display: Trump on the left (highest first), then suits S,H,D,C (or reversed), highest first.
  function sortKey(uid, trumpSuit, levelFace, mode) {
    const cid = cardIdOf(uid);
    if (mode === 'rank') {
      const fRank = cid === 53 ? 15 : cid === 52 ? 14 : (cid % 13 === levelFace ? 13 : nonLevelRank(cid % 13, levelFace));
      const tr = isTrump(uid, trumpSuit, levelFace) ? 1 : 0;
      return -(tr * 1000 + fRank * 20 + (suitOf(uid) + 1) * 2 + (uid >= 54 ? 0 : 1));
    }
    const eff = effectiveSuit(uid, trumpSuit, levelFace);
    // Group order: Trump (first), then remaining suits 3,2,1,0
    const groupOrder = eff === SUIT_TRUMP ? 5 : eff;
    const lr = logicalRank(uid, trumpSuit, levelFace);
    const subTie = suitOf(uid) + 1; // separate off-suit level cards cleanly
    return -(groupOrder * 10000 + lr * 200 + subTie * 10 + (uid >= 54 ? 0 : 1));
  }

  function sortHand(uids, trumpSuit, levelFace, mode) {
    return uids.slice().sort((a, b) => {
      const ka = sortKey(a, trumpSuit, levelFace, mode);
      const kb = sortKey(b, trumpSuit, levelFace, mode);
      return ka !== kb ? ka - kb : a - b;
    });
  }

  function cardCode(uid) {
    const cid = cardIdOf(uid);
    if (cid === 52) return 'JB';
    if (cid === 53) return 'JR';
    return SUIT_CODES[(cid / 13) | 0] + FACE_LABELS[cid % 13];
  }

  function uidCode(uid) {
    return cardCode(uid) + (uid >= 54 ? 'b' : 'a');
  }

  function parseCardId(str) {
    if (typeof str !== 'string') return -1;
    const s = str.trim().toUpperCase().replace('♣', 'C').replace('♦', 'D').replace('♥', 'H').replace('♠', 'S').replace('★', '').replace('♛', '');
    if (s === 'JB' || s === 'XW') return 52;
    if (s === 'JR' || s === 'DW') return 53;
    if (s.length < 2) return -1;
    const sc = SUIT_CODES.indexOf(s[0]);
    if (sc !== -1) {
      let rest = s.slice(1);
      if (rest === 'T') rest = '10';
      const f = FACE_LABELS.indexOf(rest);
      if (f !== -1) return sc * 13 + f;
    }
    return -1;
  }

  function parseUid(str) {
    if (typeof str !== 'string') return -1;
    const raw = str.trim();
    const m = /^(.+?)([ab])$/i.exec(raw);
    if (m) {
      const cid = parseCardId(m[1]);
      if (cid === -1) return -1;
      return (m[2].toLowerCase() === 'b' ? 54 : 0) + cid;
    }
    return parseCardId(raw);
  }

  function makeDeck() {
    const d = new Array(DECK_SIZE);
    for (let i = 0; i < DECK_SIZE; i++) d[i] = i;
    return d;
  }

  function shuffleDeck(rng) {
    const r = rng || Math.random;
    const d = makeDeck();
    for (let i = d.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const tmp = d[i];
      d[i] = d[j];
      d[j] = tmp;
    }
    return d;
  }

  function dealFromDeck(deck) {
    if (!Array.isArray(deck) || deck.length !== DECK_SIZE) {
      throw new Error('Deck must contain exactly 108 cards');
    }
    const hands = [[], [], [], []];
    for (let i = 0; i < HAND_SIZE * 4; i++) {
      hands[i % 4].push(deck[i]);
    }
    const bottom = deck.slice(HAND_SIZE * 4, DECK_SIZE);
    return { hands, bottom };
  }

  function normalizeRules(rules) {
    const r = rules || {};
    return {
      scoring: r.scoring === 'single' ? 'single' : 'standard',
      mustPlay510K: Boolean(r.mustPlay510K),
      allowChaoDi: Boolean(r.allowChaoDi),
      allowNoTrump: r.allowNoTrump !== false,
      throwPenalty: r.throwPenalty !== false
    };
  }

  // Group identical cardIds within one hand subset (all assumed same effective suit).
  // Returns { pairs: [{cardId, rank, uids:[u1,u2]}], singles: [{cardId, rank, uid}] }
  function extractPairsAndSingles(uids, trumpSuit, levelFace) {
    const byCid = new Map();
    for (let i = 0; i < uids.length; i++) {
      const u = uids[i];
      const cid = cardIdOf(u);
      let arr = byCid.get(cid);
      if (!arr) { arr = []; byCid.set(cid, arr); }
      arr.push(u);
    }
    const pairs = [];
    const singles = [];
    for (const [cid, arr] of byCid.entries()) {
      const rank = logicalRank(arr[0], trumpSuit, levelFace);
      if (arr.length === 2) {
        pairs.push({ cardId: cid, rank, uids: [arr[0], arr[1]] });
      } else {
        singles.push({ cardId: cid, rank, uid: arr[0] });
      }
    }
    pairs.sort((a, b) => a.rank !== b.rank ? a.rank - b.rank : a.cardId - b.cardId);
    singles.sort((a, b) => a.rank !== b.rank ? a.rank - b.rank : a.cardId - b.cardId);
    return { pairs, singles };
  }

  // Extract maximal strictly-consecutive tractors from a sorted array of pairs.
  // CRITICAL: Two different off-suit level pairs share rank 12 (or 0 in NT) — they do NOT form a tractor together!
  // Instead, greedily form longest strictly increasing rank runs (step === 1).
  function extractTractorsFromPairs(pairs) {
    if (pairs.length < 2) return { tractors: [], loosePairs: pairs.slice() };
    const remaining = pairs.slice().sort((a, b) => a.rank !== b.rank ? a.rank - b.rank : a.cardId - b.cardId);
    const tractors = [];
    const loosePairs = [];

    // Repeatedly find the longest strictly-increasing +1 rank chain among remaining pairs
    while (remaining.length > 0) {
      // Group remaining indices by rank
      const byRank = new Map();
      for (let i = 0; i < remaining.length; i++) {
        const rk = remaining[i].rank;
        let list = byRank.get(rk);
        if (!list) { list = []; byRank.set(rk, list); }
        list.push(i);
      }
      const uniqueRanks = Array.from(byRank.keys()).sort((a, b) => a - b);
      let bestStart = 0;
      let bestLen = 0;
      let runStart = 0;
      for (let i = 0; i < uniqueRanks.length; i++) {
        if (i === 0 || uniqueRanks[i] === uniqueRanks[i - 1] + 1) {
          const len = i - runStart + 1;
          if (len > bestLen) { bestLen = len; bestStart = runStart; }
        } else {
          runStart = i;
        }
      }
      if (bestLen < 2) break;
      const chosenRanks = uniqueRanks.slice(bestStart, bestStart + bestLen);
      const chosenIndices = new Set();
      const tPairs = [];
      for (const rk of chosenRanks) {
        const idx = byRank.get(rk)[0]; // pick one pair at this rank
        chosenIndices.add(idx);
        tPairs.push(remaining[idx]);
      }
      tractors.push({
        type: 'tractor',
        len: tPairs.length,
        minRank: tPairs[0].rank,
        maxRank: tPairs[tPairs.length - 1].rank,
        pairs: tPairs,
        uids: tPairs.flatMap(p => p.uids)
      });
      // Remove chosen indices from remaining
      for (let i = remaining.length - 1; i >= 0; i--) {
        if (chosenIndices.has(i)) remaining.splice(i, 1);
      }
    }
    for (const p of remaining) loosePairs.push(p);
    tractors.sort((a, b) => (b.len - a.len) || (b.maxRank - a.maxRank));
    loosePairs.sort((a, b) => a.rank - b.rank);
    return { tractors, loosePairs };
  }

  // Classify a set of cards belonging to a SINGLE effective suit into canonical components.
  function analyzePattern(uids, trumpSuit, levelFace) {
    if (!Array.isArray(uids) || uids.length === 0) {
      return { valid: false, reason: 'empty' };
    }
    const eff = effectiveSuit(uids[0], trumpSuit, levelFace);
    for (let i = 1; i < uids.length; i++) {
      if (effectiveSuit(uids[i], trumpSuit, levelFace) !== eff) {
        return { valid: false, reason: 'mixed_suit' };
      }
    }
    // Check uniqueness of uid
    const seenUid = new Set();
    for (let i = 0; i < uids.length; i++) {
      if (seenUid.has(uids[i])) return { valid: false, reason: 'duplicate_uid' };
      seenUid.add(uids[i]);
    }
    const { pairs, singles } = extractPairsAndSingles(uids, trumpSuit, levelFace);
    const { tractors, loosePairs } = extractTractorsFromPairs(pairs);
    const n = uids.length;

    if (n === 1) {
      return {
        valid: true, type: 'single', suit: eff, uids: uids.slice(),
        maxRank: singles[0].rank, minRank: singles[0].rank,
        tractors: [], pairs: [], singles, pairCount: 0, maxTractorLen: 0
      };
    }
    if (n === 2 && pairs.length === 1) {
      return {
        valid: true, type: 'pair', suit: eff, uids: uids.slice(),
        maxRank: pairs[0].rank, minRank: pairs[0].rank,
        tractors: [], pairs, singles: [], pairCount: 1, maxTractorLen: 0
      };
    }
    if (singles.length === 0 && loosePairs.length === 0 && tractors.length === 1 && tractors[0].uids.length === n) {
      const t = tractors[0];
      return {
        valid: true, type: 'tractor', suit: eff, uids: uids.slice(),
        tractorLen: t.len, maxRank: t.maxRank, minRank: t.minRank,
        tractors, pairs: [], singles: [], pairCount: t.len, maxTractorLen: t.len
      };
    }
    // Otherwise it is a multi-component Throw (甩牌) in the same effective suit!
    const allMax = Math.max(
      tractors.length ? Math.max(...tractors.map(t => t.maxRank)) : -1,
      loosePairs.length ? Math.max(...loosePairs.map(p => p.rank)) : -1,
      singles.length ? Math.max(...singles.map(s => s.rank)) : -1
    );
    const allMin = Math.min(
      tractors.length ? Math.min(...tractors.map(t => t.minRank)) : 99,
      loosePairs.length ? Math.min(...loosePairs.map(p => p.rank)) : 99,
      singles.length ? Math.min(...singles.map(s => s.rank)) : 99
    );
    return {
      valid: true, type: 'throw', suit: eff, uids: uids.slice(),
      maxRank: allMax, minRank: allMin,
      tractors, pairs: loosePairs, singles,
      pairCount: pairs.length,
      maxTractorLen: tractors.length ? tractors[0].len : 0
    };
  }

  // Check if a single opponent hand has any strictly larger component matching a throw component.
  // Returns { blocked: bool, failedComp: object|null, blockerSeat: int }
  function findAllTractorsOfLen(handSuitUids, targetLen, trumpSuit, levelFace) {
    const { pairs } = extractPairsAndSingles(handSuitUids, trumpSuit, levelFace);
    if (pairs.length < targetLen) return [];
    const byRank = new Map();
    for (const p of pairs) {
      let arr = byRank.get(p.rank);
      if (!arr) { arr = []; byRank.set(p.rank, arr); }
      arr.push(p);
    }
    const ranks = Array.from(byRank.keys()).sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i <= ranks.length - targetLen; i++) {
      let consecutive = true;
      for (let k = 1; k < targetLen; k++) {
        if (ranks[i + k] !== ranks[i] + k) { consecutive = false; break; }
      }
      if (consecutive) {
        out.push({ minRank: ranks[i], maxRank: ranks[i + targetLen - 1], len: targetLen });
      }
    }
    return out;
  }

  function maxTractorLenInSuit(handSuitUids, trumpSuit, levelFace) {
    const { pairs } = extractPairsAndSingles(handSuitUids, trumpSuit, levelFace);
    const { tractors } = extractTractorsFromPairs(pairs);
    return tractors.length ? tractors[0].len : 0;
  }

  function checkThrowValidity(pattern, allHands, leaderSeat, trumpSuit, levelFace) {
    if (pattern.type !== 'throw') return { ok: true, actualPattern: pattern, failedBy: -1 };
    const suit = pattern.suit;
    const failed = [];

    for (let s = 0; s < 4; s++) {
      if (s === leaderSeat) continue;
      const oppSuit = allHands[s].filter(u => effectiveSuit(u, trumpSuit, levelFace) === suit);
      if (!oppSuit.length) continue;
      const oppPS = extractPairsAndSingles(oppSuit, trumpSuit, levelFace);
      const oppMaxSingle = Math.max(...oppSuit.map(u => logicalRank(u, trumpSuit, levelFace)));
      const oppMaxPair = oppPS.pairs.length ? oppPS.pairs[oppPS.pairs.length - 1].rank : -1;

      for (const sg of pattern.singles) {
        if (oppMaxSingle > sg.rank) {
          failed.push({ kind: 'single', rank: sg.rank, uids: [sg.uid], by: s });
        }
      }
      for (const pr of pattern.pairs) {
        if (oppMaxPair > pr.rank) {
          failed.push({ kind: 'pair', rank: pr.rank, uids: pr.uids.slice(), by: s });
        }
      }
      for (const tr of pattern.tractors) {
        const oppTr = findAllTractorsOfLen(oppSuit, tr.len, trumpSuit, levelFace);
        if (oppTr.some(ot => ot.maxRank > tr.maxRank)) {
          failed.push({ kind: 'tractor', rank: tr.maxRank, len: tr.len, uids: tr.uids.slice(), by: s });
        }
      }
    }
    if (!failed.length) {
      return { ok: true, actualPattern: pattern, failedBy: -1 };
    }
    // Forced to play the smallest blocked component: priority single < pair < tractor, then lowest rank
    const kindOrder = { single: 0, pair: 1, tractor: 2 };
    failed.sort((a, b) => (kindOrder[a.kind] - kindOrder[b.kind]) || (a.rank - b.rank));
    const chosen = failed[0];
    return {
      ok: false,
      actualPattern: analyzePattern(chosen.uids, trumpSuit, levelFace),
      failedBy: chosen.by,
      failedComponent: chosen
    };
  }

  // Check if a play in trump fully matches a lead pattern's structure (for ruff / over-ruff).
  function matchesRuffStructure(playUids, leadPattern, trumpSuit, levelFace) {
    if (playUids.length !== leadPattern.uids.length) return null;
    for (let i = 0; i < playUids.length; i++) {
      if (!isTrump(playUids[i], trumpSuit, levelFace)) return null;
    }
    const tp = analyzePattern(playUids, trumpSuit, levelFace);
    if (!tp.valid) return null;
    if (leadPattern.type === 'single') return tp.type === 'single' ? tp : null;
    if (leadPattern.type === 'pair') return tp.type === 'pair' ? tp : null;
    if (leadPattern.type === 'tractor') {
      return (tp.type === 'tractor' && tp.tractorLen === leadPattern.tractorLen) ? tp : null;
    }
    // For a throw: follower must have enough trump pairs and matching tractor lengths to cover every lead component!
    const needTractors = leadPattern.tractors.map(t => t.len).sort((a, b) => b - a);
    const needPairs = leadPattern.pairs.length;
    const availPairs = extractPairsAndSingles(playUids, trumpSuit, levelFace).pairs;
    if (availPairs.length < needPairs + needTractors.reduce((s, x) => s + x, 0)) return null;

    if (needTractors.length === 0) return tp;
    // Verify we can greedily match each needed tractor length in descending order
    const used = new Set();
    const byRank = new Map();
    for (let i = 0; i < availPairs.length; i++) {
      const rk = availPairs[i].rank;
      let arr = byRank.get(rk);
      if (!arr) { arr = []; byRank.set(rk, arr); }
      arr.push(i);
    }
    const ranks = Array.from(byRank.keys()).sort((a, b) => a - b);
    function canMatch(idx) {
      if (idx >= needTractors.length) return true;
      const len = needTractors[idx];
      for (let i = 0; i <= ranks.length - len; i++) {
        let ok = true;
        const picked = [];
        for (let k = 0; k < len; k++) {
          const r = ranks[i] + k;
          const list = byRank.get(r);
          const free = list ? list.find(pi => !used.has(pi)) : -1;
          if (free === undefined || free === -1) { ok = false; break; }
          picked.push(free);
        }
        if (ok) {
          for (const pi of picked) used.add(pi);
          if (canMatch(idx + 1)) return true;
          for (const pi of picked) used.delete(pi);
        }
      }
      return false;
    }
    return canMatch(0) ? tp : null;
  }

  // Strictly validate whether `playUids` is legal to follow `leadPattern` from `hand`.
  function validateFollow(hand, playUids, leadPattern, trumpSuit, levelFace) {
    if (!Array.isArray(playUids) || playUids.length !== leadPattern.uids.length) {
      return { ok: false, reason: 'count_mismatch' };
    }
    const handSet = new Set(hand);
    const seen = new Set();
    for (const u of playUids) {
      if (!handSet.has(u)) return { ok: false, reason: 'not_in_hand' };
      if (seen.has(u)) return { ok: false, reason: 'duplicate_card' };
      seen.add(u);
    }

    const leadSuit = leadPattern.suit;
    const n = leadPattern.uids.length;
    const handInSuit = hand.filter(u => effectiveSuit(u, trumpSuit, levelFace) === leadSuit);
    const playInSuit = playUids.filter(u => effectiveSuit(u, trumpSuit, levelFace) === leadSuit);

    // Must follow suit as much as possible
    if (handInSuit.length >= n) {
      if (playInSuit.length !== n) return { ok: false, reason: 'must_follow_suit' };
    } else {
      if (playInSuit.length !== handInSuit.length) return { ok: false, reason: 'must_exhaust_suit' };
      return { ok: true }; // short-suited: remaining slough cards may be anything
    }

    // Now player has >= n cards of leadSuit and played all n cards of leadSuit.
    if (leadPattern.type === 'single') return { ok: true };

    const handPS = extractPairsAndSingles(handInSuit, trumpSuit, levelFace);
    const playPS = extractPairsAndSingles(playInSuit, trumpSuit, levelFace);

    if (leadPattern.type === 'pair') {
      if (handPS.pairs.length >= 1 && playPS.pairs.length < 1) {
        return { ok: false, reason: 'must_follow_pair' };
      }
      return { ok: true };
    }

    if (leadPattern.type === 'tractor') {
      const k = leadPattern.tractorLen;
      const reqPairs = Math.min(k, handPS.pairs.length);
      if (playPS.pairs.length < reqPairs) {
        return { ok: false, reason: 'must_follow_pairs' };
      }
      // If hand has a tractor of length >= k, player MUST play a tractor of length k
      const handTractorsK = findAllTractorsOfLen(handInSuit, k, trumpSuit, levelFace);
      if (handTractorsK.length > 0) {
        const playTractorsK = findAllTractorsOfLen(playInSuit, k, trumpSuit, levelFace);
        if (playTractorsK.length === 0) {
          return { ok: false, reason: 'must_follow_tractor' };
        }
      } else {
        // Check shorter tractor obligation (if hand has m-pair tractor, m < k)
        const maxHandTr = maxTractorLenInSuit(handInSuit, trumpSuit, levelFace);
        if (maxHandTr >= 2) {
          const maxPlayTr = maxTractorLenInSuit(playInSuit, trumpSuit, levelFace);
          if (maxPlayTr < maxHandTr) {
            return { ok: false, reason: 'must_follow_tractor' };
          }
        }
      }
      return { ok: true };
    }

    // Throw follow: must play at least min(leadPairCount, handPairCount) pairs
    const reqPairs = Math.min(leadPattern.pairCount, handPS.pairs.length);
    if (playPS.pairs.length < reqPairs) {
      return { ok: false, reason: 'must_follow_pairs' };
    }
    if (leadPattern.maxTractorLen >= 2) {
      const handMaxT = maxTractorLenInSuit(handInSuit, trumpSuit, levelFace);
      const mustLen = Math.min(leadPattern.maxTractorLen, handMaxT);
      if (mustLen >= 2 && maxTractorLenInSuit(playInSuit, trumpSuit, levelFace) < mustLen) {
        return { ok: false, reason: 'must_follow_tractor' };
      }
    }
    return { ok: true };
  }

  // Score a pattern relative to leadPattern for trick winning (compare strictly bigger!).
  function compareTrickPlay(currentBest, candidateEntry, leadPattern, trumpSuit, levelFace) {
    const suit = leadPattern.suit;
    const isLeadTrump = suit === SUIT_TRUMP;

    function evalStrength(entry) {
      const uids = entry.uids;
      if (uids.every(u => effectiveSuit(u, trumpSuit, levelFace) === suit)) {
        // Same suit as lead
        if (leadPattern.type === 'single') {
          return { tier: isLeadTrump ? 2 : 1, rank: logicalRank(uids[0], trumpSuit, levelFace), sub: 0 };
        }
        if (leadPattern.type === 'pair') {
          const ps = extractPairsAndSingles(uids, trumpSuit, levelFace);
          if (ps.pairs.length !== 1) return { tier: 0, rank: -1, sub: 0 };
          return { tier: isLeadTrump ? 2 : 1, rank: ps.pairs[0].rank, sub: 0 };
        }
        if (leadPattern.type === 'tractor') {
          const tp = analyzePattern(uids, trumpSuit, levelFace);
          if (tp.type !== 'tractor' || tp.tractorLen !== leadPattern.tractorLen) return { tier: 0, rank: -1, sub: 0 };
          return { tier: isLeadTrump ? 2 : 1, rank: tp.maxRank, sub: 0 };
        }
        // Throw: leader wins unless ruffed (throw succeeded => no opponent has higher same-suit component)
        return { tier: isLeadTrump ? 2 : 1, rank: entry.seat === currentBest.leadSeat ? 999 : -1, sub: 0 };
      }
      // Different suit: only a valid FULL-TRUMP matching ruff can win (when lead is non-trump)!
      if (!isLeadTrump) {
        const ruffPat = matchesRuffStructure(uids, leadPattern, trumpSuit, levelFace);
        if (ruffPat) {
          if (leadPattern.type === 'throw') {
            // Compare highest matching component: tractor top > pair top > single top
            const rMaxT = ruffPat.tractors.length ? ruffPat.tractors[0].maxRank : -1;
            const rMaxP = ruffPat.pairs.length ? ruffPat.pairs[ruffPat.pairs.length - 1].rank : -1;
            const rMaxS = ruffPat.singles.length ? ruffPat.singles[ruffPat.singles.length - 1].rank : -1;
            const key = (ruffPat.maxTractorLen * 10000) + ((rMaxT + 1) * 400) + ((rMaxP + 1) * 20) + (rMaxS + 1);
            return { tier: 2, rank: key, sub: 0 };
          }
          return { tier: 2, rank: ruffPat.maxRank, sub: 0 };
        }
      }
      return { tier: 0, rank: -1, sub: 0 };
    }

    const bestSt = evalStrength(currentBest.entry);
    const candSt = evalStrength(candidateEntry);
    if (candSt.tier > bestSt.tier) return true;
    if (candSt.tier === bestSt.tier && candSt.rank > bestSt.rank) return true;
    return false;
  }

  function resolveTrick(trickEntries, leadPattern, trumpSuit, levelFace) {
    let best = { leadSeat: trickEntries[0].seat, entry: trickEntries[0] };
    for (let i = 1; i < trickEntries.length; i++) {
      if (compareTrickPlay(best, trickEntries[i], leadPattern, trumpSuit, levelFace)) {
        best = { leadSeat: trickEntries[0].seat, entry: trickEntries[i] };
      }
    }
    return best.entry.seat;
  }

  // Bidding strength hierarchy:
  // strength 0: pass
  // strength 1: single level card (suit 0..3)
  // strength 2: pair of level cards (suit 0..3, can reinforce own single or counter another's single!)
  // strength 3: pair of small jokers (NT, trumpSuit=4)
  // strength 4: pair of big jokers (NT, trumpSuit=4)
  function getLegalBids(hand, state) {
    const levelFace = state.levelFace;
    const cur = state.currentBid;
    const curStrength = cur ? cur.strength : 0;
    const allowNT = state.rules.allowNoTrump;
    const seat = state.turnSeat;
    const out = [{ strength: 0, suit: -1, uids: [], label: 'pass' }];

    // Count level cards per suit and jokers
    const levelBySuit = [[], [], [], []];
    const smallJ = [];
    const bigJ = [];
    for (const u of hand) {
      const cid = cardIdOf(u);
      if (cid === 52) smallJ.push(u);
      else if (cid === 53) bigJ.push(u);
      else if (cid % 13 === levelFace) levelBySuit[(cid / 13) | 0].push(u);
    }

    // Single level card (only when nobody has bid yet)
    if (curStrength === 0) {
      for (let s = 0; s < 4; s++) {
        if (levelBySuit[s].length >= 1) {
          out.push({ strength: 1, suit: s, uids: [levelBySuit[s][0]], label: 'single_' + SUIT_CODES[s] });
        }
      }
    }
    // Pair of level cards: can beat single (strength 1) OR reinforce own single of SAME suit
    for (let s = 0; s < 4; s++) {
      if (levelBySuit[s].length >= 2) {
        const canReinforce = cur && cur.strength === 1 && cur.seat === seat && cur.suit === s;
        const canOverbidSingle = curStrength < 2 && (!cur || cur.seat !== seat);
        const canCounterChao = state.phase === 'chaodi' && curStrength < 2;
        if (canReinforce || canOverbidSingle || canCounterChao) {
          out.push({ strength: 2, suit: s, uids: levelBySuit[s].slice(0, 2), label: 'pair_' + SUIT_CODES[s] });
        }
      }
    }
    // Double Small Jokers (NT)
    if (allowNT && smallJ.length >= 2 && curStrength < 3) {
      out.push({ strength: 3, suit: 4, uids: smallJ.slice(0, 2), label: 'nt_small' });
    }
    // Double Big Jokers (NT)
    if (allowNT && bigJ.length >= 2 && curStrength < 4) {
      out.push({ strength: 4, suit: 4, uids: bigJ.slice(0, 2), label: 'nt_big' });
    }
    return out;
  }

  function advanceLevel(currentLevelIdx, delta, mustPlay510K) {
    if (delta <= 0) return currentLevelIdx;
    let next = currentLevelIdx + delta;
    if (mustPlay510K) {
      for (const req of MUST_PLAY_LEVELS) {
        if (currentLevelIdx < req && next >= req) {
          return req;
        }
      }
    }
    return Math.min(12, next);
  }

  // Compute bottom capture multiplier based on winning trick pattern on trick #25 (last trick).
  function bottomCaptureMultiplier(winPattern) {
    if (!winPattern) return 2;
    if (winPattern.type === 'single') return 2;
    if (winPattern.type === 'pair') return 4;
    if (winPattern.type === 'tractor') return Math.pow(2, winPattern.tractorLen + 1); // 2-len => 8, 3-len => 16
    // Throw: use largest component in the winning play
    if (winPattern.maxTractorLen >= 2) return Math.pow(2, winPattern.maxTractorLen + 1);
    if (winPattern.pairCount >= 1) return 4;
    return 2;
  }

  function scoreRound(state) {
    const dealer = state.dealer;
    const dealerTeam = teamOf(dealer);
    const defTeam = 1 - dealerTeam;
    const lastTrick = state.tricks[state.tricks.length - 1];
    const lastWinner = lastTrick ? lastTrick.winner : dealer;
    const lastWinTeam = teamOf(lastWinner);

    const baseDefPts = state.defenderPoints;
    let bottomBasePts = 0;
    let bottomMult = 0;
    let bottomBonus = 0;
    const capturedBottom = lastWinTeam === defTeam;

    if (capturedBottom) {
      bottomBasePts = sumPoints(state.bottom);
      const winEntry = lastTrick.plays.find(p => p.seat === lastWinner);
      const winPat = winEntry ? analyzePattern(winEntry.uids, state.trumpSuit, state.levelFace) : null;
      bottomMult = bottomCaptureMultiplier(winPat);
      bottomBonus = bottomBasePts * bottomMult;
    }

    const totalDefPts = Math.max(0, baseDefPts + bottomBonus);
    const prevLevels = state.initialLevels.slice();
    const nextLevels = prevLevels.slice();
    let winnerTeam = dealerTeam;
    let dealerAdvance = 0;
    let defAdvance = 0;
    let nextDealer = dealer;
    let matchOver = false;
    let matchWinner = -1;
    let outcomeTag = 'hold';

    if (state.rules.scoring === 'single') {
      winnerTeam = totalDefPts < 80 ? dealerTeam : defTeam;
      outcomeTag = totalDefPts === 0 ? 'daguang' : totalDefPts < 40 ? 'xiaoguang' : totalDefPts < 80 ? 'hold' : 'turnover';
      nextDealer = winnerTeam === dealerTeam ? partnerOf(dealer) : (dealer + 1) % 4;
    } else {
      if (totalDefPts === 0) {
        dealerAdvance = 3; outcomeTag = 'daguang';
      } else if (totalDefPts < 40) {
        dealerAdvance = 2; outcomeTag = 'xiaoguang';
      } else if (totalDefPts < 80) {
        dealerAdvance = 1; outcomeTag = 'hold';
      } else if (totalDefPts < 120) {
        winnerTeam = defTeam; defAdvance = 0; outcomeTag = 'turnover';
      } else {
        winnerTeam = defTeam;
        defAdvance = Math.floor((totalDefPts - 80) / 40);
        outcomeTag = 'turnover_up';
      }

      if (winnerTeam === dealerTeam) {
        if (prevLevels[dealerTeam] === 12) {
          matchOver = true;
          matchWinner = dealerTeam;
          outcomeTag = 'champion';
        } else {
          nextLevels[dealerTeam] = advanceLevel(prevLevels[dealerTeam], dealerAdvance, state.rules.mustPlay510K);
        }
        nextDealer = partnerOf(dealer);
      } else {
        nextLevels[defTeam] = advanceLevel(prevLevels[defTeam], defAdvance, state.rules.mustPlay510K);
        nextDealer = (dealer + 1) % 4;
      }
    }

    const nsDelta = winnerTeam === 0
      ? (dealerTeam === 0 ? dealerAdvance + 1 : defAdvance + 1)
      : -(dealerTeam === 1 ? dealerAdvance + 1 : defAdvance + 1);

    return {
      dealer,
      dealerTeam,
      defTeam,
      winnerTeam,
      lastWinner,
      capturedBottom,
      bottomBasePts,
      bottomMult,
      bottomBonus,
      baseDefPts,
      penaltyToDef: state.penaltyToDef,
      totalDefPts,
      dealerAdvance,
      defAdvance,
      outcomeTag,
      prevLevels,
      nextLevels,
      nextDealer,
      matchOver,
      matchWinner,
      nsDelta: normZero(nsDelta)
    };
  }

  function clonePlayEntry(p) {
    return { seat: p.seat, uids: p.uids.slice() };
  }

  function addExposedVoid(state, seat, suit) {
    if (!state.exposedVoids || !Number.isInteger(seat) || seat < 0 || seat >= 4) return;
    const cur = state.exposedVoids[seat];
    if (cur instanceof Set) {
      cur.add(suit);
      return;
    }
    if (!cur.includes(suit)) {
      cur.push(suit);
      cur.sort((a, b) => a - b);
    }
  }

  function recordReqId(state, reqId) {
    if (typeof reqId !== 'string' || !reqId) return;
    if (!Array.isArray(state.processedReqIds)) state.processedReqIds = [];
    if (state.processedReqIds.includes(reqId)) return;
    state.processedReqIds.push(reqId);
    if (state.processedReqIds.length > 200) {
      state.processedReqIds.splice(0, state.processedReqIds.length - 200);
    }
  }

  function cloneState(st) {
    return {
      rules: normalizeRules(st.rules),
      phase: st.phase, // 'bid' | 'bury' | 'chaodi' | 'play' | 'done'
      isRoundActive: st.phase !== 'done',
      seq: st.seq | 0,
      controllerEpoch: st.controllerEpoch | 0,
      processedReqIds: Array.isArray(st.processedReqIds) ? st.processedReqIds.slice() : [],
      roundNo: st.roundNo,
      isFirstRound: Boolean(st.isFirstRound),
      dealer: st.dealer,
      firstBidder: st.firstBidder,
      initialLevels: [st.initialLevels[0], st.initialLevels[1]],
      levelIdx: st.levelIdx,
      levelFace: st.levelFace,
      trumpSuit: st.trumpSuit,
      hands: [st.hands[0].slice(), st.hands[1].slice(), st.hands[2].slice(), st.hands[3].slice()],
      initialHands: [st.initialHands[0].slice(), st.initialHands[1].slice(), st.initialHands[2].slice(), st.initialHands[3].slice()],
      bottom: st.bottom.slice(),
      initialBottom: st.initialBottom.slice(),
      turnSeat: st.turnSeat,
      bidTurnCount: st.bidTurnCount,
      currentBid: st.currentBid ? {
        seat: st.currentBid.seat, strength: st.currentBid.strength,
        suit: st.currentBid.suit, uids: st.currentBid.uids.slice(), label: st.currentBid.label
      } : null,
      bidHistory: st.bidHistory.map(b => ({
        seat: b.seat, strength: b.strength, suit: b.suit,
        uids: b.uids ? b.uids.slice() : [], label: b.label, phase: b.phase
      })),
      chaoUsed: st.chaoUsed ? st.chaoUsed.slice() : [false, false, false, false],
      chaoStep: st.chaoStep || 0,
      bottomPickedUp: Boolean(st.bottomPickedUp),
      bottomRevealed: Boolean(st.bottomRevealed),
      flippedBottomCard: st.flippedBottomCard !== undefined ? st.flippedBottomCard : -1,
      currentTrick: st.currentTrick.map(clonePlayEntry),
      leadSeat: st.leadSeat,
      leadPattern: st.leadPattern ? analyzePattern(st.leadPattern.uids, st.trumpSuit, st.levelFace) : null,
      tricks: st.tricks.map(t => ({
        index: t.index,
        leadSeat: t.leadSeat,
        winner: t.winner,
        points: t.points,
        plays: t.plays.map(clonePlayEntry)
      })),
      exposedVoids: [
        Array.from(st.exposedVoids[0]).sort((a, b) => a - b),
        Array.from(st.exposedVoids[1]).sort((a, b) => a - b),
        Array.from(st.exposedVoids[2]).sort((a, b) => a - b),
        Array.from(st.exposedVoids[3]).sort((a, b) => a - b)
      ],
      defenderPoints: st.defenderPoints,
      penaltyToDef: st.penaltyToDef,
      actionLog: st.actionLog.map(a => Object.assign({}, a, a.uids ? { uids: a.uids.slice() } : {})),
      result: st.result ? Object.assign({}, st.result, {
        prevLevels: st.result.prevLevels.slice(),
        nextLevels: st.result.nextLevels.slice()
      }) : null,
      isPuzzle: Boolean(st.isPuzzle),
      puzzleId: st.puzzleId || null,
      cryptoProof: st.cryptoProof || null
    };
  }

  function createRound(opts) {
    const o = opts || {};
    const rules = normalizeRules(o.rules);
    const dealer = Number.isInteger(o.dealer) ? o.dealer : 0;
    const isFirstRound = Boolean(o.isFirstRound);
    const initLevels = Array.isArray(o.levels) ? [o.levels[0] | 0, o.levels[1] | 0] : [0, 0];
    const levelIdx = initLevels[teamOf(dealer)];
    const levelFace = levelFaceOf(levelIdx);
    const rng = o.rng || Math.random;
    let hands, bottom;
    if (Array.isArray(o.hands) && o.hands.length === 4 && Array.isArray(o.bottom)) {
      hands = o.hands.map(h => h.slice());
      bottom = o.bottom.slice();
    } else {
      const deck = Array.isArray(o.deck) ? o.deck : shuffleDeck(rng);
      const dealt = dealFromDeck(deck);
      hands = dealt.hands;
      bottom = dealt.bottom;
    }

    const firstBidder = Number.isInteger(o.firstBidder) ? o.firstBidder : dealer;
    return {
      rules,
      phase: 'bid',
      isRoundActive: true,
      seq: 0,
      controllerEpoch: 0,
      processedReqIds: [],
      roundNo: o.roundNo || 1,
      isFirstRound,
      dealer,
      firstBidder,
      initialLevels: initLevels,
      levelIdx,
      levelFace,
      trumpSuit: -1, // undecided until bidding ends
      hands,
      initialHands: hands.map(h => h.slice()),
      bottom,
      initialBottom: bottom.slice(),
      turnSeat: firstBidder,
      bidTurnCount: 0,
      currentBid: null,
      bidHistory: [],
      chaoUsed: [false, false, false, false],
      chaoStep: 0,
      bottomPickedUp: false,
      bottomRevealed: false,
      flippedBottomCard: -1,
      currentTrick: [],
      leadSeat: dealer,
      leadPattern: null,
      tricks: [],
      exposedVoids: [[], [], [], []],
      defenderPoints: 0,
      penaltyToDef: 0,
      actionLog: [],
      result: null,
      isPuzzle: false,
      puzzleId: null,
      cryptoProof: null
    };
  }

  function finalizeBidding(state) {
    if (state.currentBid) {
      state.trumpSuit = state.currentBid.suit;
      if (state.isFirstRound) {
        state.dealer = state.currentBid.seat;
        state.levelIdx = state.initialLevels[teamOf(state.dealer)];
        state.levelFace = levelFaceOf(state.levelIdx);
      }
    } else {
      // No one declared trump: flip bottom cards until non-joker (fallback NT if all jokers)
      let flipped = -1;
      let chosenSuit = 4;
      for (let i = 0; i < state.bottom.length; i++) {
        const u = state.bottom[i];
        flipped = u;
        const s = suitOf(u);
        if (s >= 0 && s < 4) { chosenSuit = s; break; }
      }
      state.flippedBottomCard = flipped;
      state.trumpSuit = chosenSuit;
    }
    // Dealer picks up 8 bottom cards -> 33 cards in hand, ready to bury 8!
    state.hands[state.dealer].push(...state.bottom);
    state.bottom = [];
    state.bottomPickedUp = true;
    state.phase = 'bury';
    state.turnSeat = state.dealer;
  }

  function applyBid(state, seat, bid) {
    if (state.phase !== 'bid' && state.phase !== 'chaodi') {
      throw new Error('Cannot bid in phase ' + state.phase);
    }
    if (seat !== state.turnSeat) throw new Error('Not seat turn to bid');
    const legal = getLegalBids(state.hands[seat], state);
    const match = legal.find(b => b.strength === bid.strength && b.suit === bid.suit);
    if (!match) throw new Error('Illegal bid');

    const record = {
      seat,
      strength: match.strength,
      suit: match.suit,
      uids: match.uids.slice(),
      label: match.label,
      phase: state.phase
    };
    state.bidHistory.push(record);
    state.actionLog.push({ kind: state.phase, seat, suit: match.suit, strength: match.strength, uids: match.uids.slice() });
    state.seq = (state.seq | 0) + 1;

    if (state.phase === 'bid') {
      if (match.strength > 0) {
        state.currentBid = {
          seat, strength: match.strength, suit: match.suit,
          uids: match.uids.slice(), label: match.label
        };
      }
      state.bidTurnCount++;
      if (state.bidTurnCount >= 4) {
        finalizeBidding(state);
      } else {
        state.turnSeat = (state.turnSeat + 1) % 4;
      }
      return record;
    }

    // ChaoDi phase: another seat may over-bid and re-bury the 8 bottom cards
    state.chaoUsed[seat] = true;
    if (match.strength > 0) {
      state.currentBid = {
        seat, strength: match.strength, suit: match.suit,
        uids: match.uids.slice(), label: match.label
      };
      state.trumpSuit = match.suit;
      // Transfer bottom from previous dealer to new chaoDi owner for re-burying!
      state.hands[seat].push(...state.bottom);
      state.bottom = [];
      state.dealer = seat;
      state.chaoStep = 0;
      state.phase = 'bury';
      state.turnSeat = seat;
      return record;
    }
    // Pass in chaodi: move to next player who hasn't used chaodi
    state.chaoStep++;
    advanceChaoDiOrPlay(state);
    return record;
  }

  function advanceChaoDiOrPlay(state) {
    while (state.chaoStep < 3) {
      const cand = (state.dealer + 1 + state.chaoStep) % 4;
      if (!state.chaoUsed[cand]) {
        // Check if player even has any non-pass chaodi bid
        const prevPhase = state.phase;
        state.phase = 'chaodi';
        state.turnSeat = cand;
        const legal = getLegalBids(state.hands[cand], state);
        if (legal.length > 1) {
          return;
        }
        state.phase = prevPhase;
      }
      state.chaoStep++;
    }
    state.phase = 'play';
    state.turnSeat = state.dealer;
    state.leadSeat = state.dealer;
  }

  function applyBury(state, seat, uids) {
    if (state.phase !== 'bury') throw new Error('Not in bury phase');
    if (seat !== state.dealer) throw new Error('Only dealer can bury');
    if (!Array.isArray(uids) || uids.length !== BOTTOM_SIZE) {
      throw new Error('Must bury exactly 8 cards');
    }
    const handSet = new Set(state.hands[seat]);
    const uniq = new Set();
    for (const u of uids) {
      if (!handSet.has(u) || uniq.has(u)) throw new Error('Invalid bury card');
      uniq.add(u);
    }
    state.hands[seat] = state.hands[seat].filter(u => !uniq.has(u));
    state.bottom = uids.slice();
    state.actionLog.push({ kind: 'bury', seat, count: BOTTOM_SIZE, buryUids: uids.slice() });
    state.seq = (state.seq | 0) + 1;
    // Store initial buried count; bottom stays hidden until showdown!
    if (state.rules.allowChaoDi && state.currentBid && state.currentBid.strength < 4) {
      state.chaoStep = 0;
      state.chaoUsed[seat] = true;
      advanceChaoDiOrPlay(state);
    } else {
      state.phase = 'play';
      state.turnSeat = state.dealer;
      state.leadSeat = state.dealer;
    }
    return { ok: true, bottomSize: state.bottom.length };
  }

  function applyPlay(state, seat, rawUids) {
    if (state.phase !== 'play') throw new Error('Not in play phase');
    if (seat !== state.turnSeat) throw new Error('Not seat turn');
    if (!Array.isArray(rawUids) || !rawUids.length) throw new Error('Must play at least 1 card');

    const hand = state.hands[seat];
    const handSet = new Set(hand);
    const seen = new Set();
    for (const u of rawUids) {
      if (!handSet.has(u) || seen.has(u)) throw new Error('Card not in hand or duplicate');
      seen.add(u);
    }

    let playUids = rawUids.slice();
    let throwFailed = false;
    let penaltyApplied = 0;
    let failedBy = -1;

    if (state.currentTrick.length === 0) {
      const pat = analyzePattern(playUids, state.trumpSuit, state.levelFace);
      if (!pat.valid) throw new Error('Illegal lead pattern: ' + pat.reason);
      if (pat.type === 'throw') {
        const chk = checkThrowValidity(pat, state.hands, seat, state.trumpSuit, state.levelFace);
        if (!chk.ok) {
          throwFailed = true;
          failedBy = chk.failedBy;
          playUids = chk.actualPattern.uids.slice();
          state.leadPattern = chk.actualPattern;
          if (state.rules.throwPenalty) {
            penaltyApplied = 10;
            if (teamOf(seat) === teamOf(state.dealer)) {
              state.defenderPoints += 10;
              state.penaltyToDef += 10;
            } else {
              state.defenderPoints = Math.max(0, state.defenderPoints - 10);
              state.penaltyToDef -= 10;
            }
          }
        } else {
          state.leadPattern = pat;
        }
      } else {
        state.leadPattern = pat;
      }
      state.leadSeat = seat;
    } else {
      const check = validateFollow(hand, playUids, state.leadPattern, state.trumpSuit, state.levelFace);
      if (!check.ok) throw new Error('Illegal follow: ' + check.reason);
      // Track exposed void when follower runs out of lead suit
      const leadSuit = state.leadPattern.suit;
      const playedInLead = playUids.filter(u => effectiveSuit(u, state.trumpSuit, state.levelFace) === leadSuit).length;
      if (playedInLead < playUids.length) {
        addExposedVoid(state, seat, leadSuit);
      }
    }

    const playSet = new Set(playUids);
    state.hands[seat] = hand.filter(u => !playSet.has(u));
    state.currentTrick.push({ seat, uids: playUids.slice() });
    state.actionLog.push({
      kind: 'play', seat, uids: playUids.slice(),
      throwFailed: throwFailed || undefined,
      penaltyApplied: penaltyApplied || undefined,
      failedBy: throwFailed ? failedBy : undefined
    });
    state.seq = (state.seq | 0) + 1;

    if (state.currentTrick.length === 4) {
      const winner = resolveTrick(state.currentTrick, state.leadPattern, state.trumpSuit, state.levelFace);
      let pts = 0;
      for (const p of state.currentTrick) pts += sumPoints(p.uids);
      if (teamOf(winner) !== teamOf(state.dealer)) {
        state.defenderPoints += pts;
      }
      const trickObj = {
        index: state.tricks.length,
        leadSeat: state.leadSeat,
        winner,
        points: pts,
        plays: state.currentTrick.map(clonePlayEntry)
      };
      state.tricks.push(trickObj);
      state.currentTrick = [];
      state.leadPattern = null;
      state.turnSeat = winner;
      state.leadSeat = winner;

      // Hand complete when all 4 players have 0 cards left!
      if (state.hands[0].length === 0 && state.hands[1].length === 0 &&
          state.hands[2].length === 0 && state.hands[3].length === 0) {
        state.phase = 'done';
        state.isRoundActive = false;
        state.bottomRevealed = true;
        state.result = scoreRound(state);
      }
      return { ok: true, trickComplete: true, winner, points: pts, playUids, throwFailed, penaltyApplied, failedBy };
    }

    state.turnSeat = (seat + 1) % 4;
    return { ok: true, trickComplete: false, playUids, throwFailed, penaltyApplied, failedBy };
  }

  // Unified idempotent / seq-guarded / epoch-guarded action entrypoint.
  // Checks reqId, seq, and controllerEpoch BEFORE phase === 'done' (KNOWN_BUGS #2, #9, #15).
  function applyAction(state, action) {
    if (!state || !action || typeof action !== 'object') return state;
    if (typeof action.reqId === 'string' && action.reqId &&
        Array.isArray(state.processedReqIds) && state.processedReqIds.includes(action.reqId)) {
      return state;
    }
    if (typeof action.seq === 'number' && Number.isFinite(action.seq) && action.seq < (state.seq | 0)) {
      return state;
    }
    if (typeof action.controllerEpoch === 'number' && Number.isFinite(action.controllerEpoch) &&
        action.controllerEpoch < (state.controllerEpoch | 0)) {
      return state;
    }
    if (action.type === 'reconnect_takeover') {
      state.controllerEpoch = (state.controllerEpoch | 0) + 1;
      state.seq = (state.seq | 0) + 1;
      recordReqId(state, action.reqId);
      return state;
    }
    if (state.phase === 'done') return state;
    if (!Number.isInteger(action.seat) || action.seat < 0 || action.seat >= 4) {
      throw new Error('Invalid seat index');
    }
    if (action.type === 'bid' || action.type === 'chaodi') {
      applyBid(state, action.seat, action.bid || { strength: action.strength, suit: action.suit });
    } else if (action.type === 'bury') {
      applyBury(state, action.seat, action.uids);
    } else if (action.type === 'play') {
      applyPlay(state, action.seat, action.uids);
    } else {
      throw new Error('Unknown action type: ' + String(action.type));
    }
    recordReqId(state, action.reqId);
    return state;
  }

  function serializeState(state) {
    return JSON.stringify({
      rules: normalizeRules(state.rules),
      phase: state.phase,
      isRoundActive: state.phase !== 'done',
      seq: state.seq | 0,
      controllerEpoch: state.controllerEpoch | 0,
      processedReqIds: Array.isArray(state.processedReqIds) ? state.processedReqIds.slice() : [],
      roundNo: state.roundNo,
      isFirstRound: Boolean(state.isFirstRound),
      dealer: state.dealer,
      firstBidder: state.firstBidder,
      initialLevels: [state.initialLevels[0], state.initialLevels[1]],
      levelIdx: state.levelIdx,
      levelFace: state.levelFace,
      trumpSuit: state.trumpSuit,
      hands: state.hands.map(h => h.slice()),
      initialHands: state.initialHands.map(h => h.slice()),
      bottom: state.bottom.slice(),
      initialBottom: state.initialBottom.slice(),
      turnSeat: state.turnSeat,
      bidTurnCount: state.bidTurnCount,
      currentBid: state.currentBid,
      bidHistory: state.bidHistory,
      chaoUsed: state.chaoUsed ? state.chaoUsed.slice() : [false, false, false, false],
      chaoStep: state.chaoStep || 0,
      bottomPickedUp: Boolean(state.bottomPickedUp),
      bottomRevealed: Boolean(state.bottomRevealed),
      flippedBottomCard: state.flippedBottomCard !== undefined ? state.flippedBottomCard : -1,
      currentTrick: state.currentTrick,
      leadSeat: state.leadSeat,
      leadPattern: state.leadPattern,
      tricks: state.tricks,
      exposedVoids: state.exposedVoids.map(s => Array.from(s).sort((a, b) => a - b)),
      defenderPoints: state.defenderPoints,
      penaltyToDef: state.penaltyToDef,
      actionLog: state.actionLog,
      result: state.result,
      isPuzzle: Boolean(state.isPuzzle),
      puzzleId: state.puzzleId || null,
      cryptoProof: state.cryptoProof || null
    });
  }

  function deserializeState(raw) {
    let st = raw;
    if (typeof raw === 'string') {
      try { st = JSON.parse(raw); } catch { throw new Error('Invalid state JSON'); }
    }
    if (!st || typeof st !== 'object') throw new Error('Invalid state payload');
    return {
      rules: normalizeRules(st.rules),
      phase: st.phase,
      isRoundActive: st.phase !== 'done',
      seq: st.seq | 0,
      controllerEpoch: st.controllerEpoch | 0,
      processedReqIds: Array.isArray(st.processedReqIds) ? st.processedReqIds.slice() : [],
      roundNo: st.roundNo,
      isFirstRound: Boolean(st.isFirstRound),
      dealer: st.dealer,
      firstBidder: st.firstBidder,
      initialLevels: [st.initialLevels[0], st.initialLevels[1]],
      levelIdx: st.levelIdx,
      levelFace: st.levelFace,
      trumpSuit: st.trumpSuit,
      hands: st.hands.map(h => h.slice()),
      initialHands: st.initialHands.map(h => h.slice()),
      bottom: st.bottom.slice(),
      initialBottom: st.initialBottom.slice(),
      turnSeat: st.turnSeat,
      bidTurnCount: st.bidTurnCount,
      currentBid: st.currentBid || null,
      bidHistory: Array.isArray(st.bidHistory) ? st.bidHistory.slice() : [],
      chaoUsed: Array.isArray(st.chaoUsed) ? st.chaoUsed.slice() : [false, false, false, false],
      chaoStep: st.chaoStep || 0,
      bottomPickedUp: Boolean(st.bottomPickedUp),
      bottomRevealed: Boolean(st.bottomRevealed),
      flippedBottomCard: st.flippedBottomCard !== undefined ? st.flippedBottomCard : -1,
      currentTrick: Array.isArray(st.currentTrick) ? st.currentTrick.map(clonePlayEntry) : [],
      leadSeat: st.leadSeat,
      leadPattern: st.leadPattern || null,
      tricks: Array.isArray(st.tricks) ? st.tricks.slice() : [],
      exposedVoids: Array.isArray(st.exposedVoids)
        ? st.exposedVoids.map(s => Array.isArray(s) ? s.slice().sort((a, b) => a - b) : [])
        : [[], [], [], []],
      defenderPoints: st.defenderPoints,
      penaltyToDef: st.penaltyToDef,
      actionLog: Array.isArray(st.actionLog) ? st.actionLog.slice() : [],
      result: st.result || null,
      isPuzzle: Boolean(st.isPuzzle),
      puzzleId: st.puzzleId || null,
      cryptoProof: st.cryptoProof || null
    };
  }

  // Strictly filtered visible state for AI & Evaluation — NEVER leaks other hands or unrevealed bottom!
  function buildVisibleState(state, viewerSeat) {
    const validViewer = Number.isInteger(viewerSeat) && viewerSeat >= 0 && viewerSeat < 4;
    const revealBottom = state.phase === 'done' || state.bottomRevealed ||
      (state.phase === 'bury' && validViewer && viewerSeat === state.dealer);
    const playedUids = [];
    for (const t of state.tricks) {
      for (const p of t.plays) {
        for (const u of p.uids) playedUids.push(u);
      }
    }
    for (const p of state.currentTrick) {
      for (const u of p.uids) playedUids.push(u);
    }
    return {
      rules: normalizeRules(state.rules),
      phase: state.phase,
      isRoundActive: state.phase !== 'done',
      seq: state.seq | 0,
      controllerEpoch: state.controllerEpoch | 0,
      roundNo: state.roundNo,
      isFirstRound: state.isFirstRound,
      dealer: state.dealer,
      viewerSeat: validViewer ? viewerSeat : -1,
      turnSeat: state.turnSeat,
      initialLevels: [state.initialLevels[0], state.initialLevels[1]],
      levelIdx: state.levelIdx,
      levelFace: state.levelFace,
      trumpSuit: state.trumpSuit,
      myHand: validViewer ? state.hands[viewerSeat].slice() : [],
      handCounts: state.hands.map(h => h.length),
      currentBid: state.currentBid ? Object.assign({}, state.currentBid, { uids: state.currentBid.uids.slice() }) : null,
      bidHistory: state.bidHistory.map(b => ({ seat: b.seat, strength: b.strength, suit: b.suit, label: b.label, phase: b.phase })),
      legalBids: validViewer && (state.phase === 'bid' || state.phase === 'chaodi') && state.turnSeat === viewerSeat
        ? getLegalBids(state.hands[viewerSeat], state) : [],
      bottomCount: state.bottom.length,
      bottom: revealBottom ? state.bottom.slice() : null,
      flippedBottomCard: state.flippedBottomCard,
      currentTrick: state.currentTrick.map(clonePlayEntry),
      leadSeat: state.leadSeat,
      leadPattern: state.leadPattern ? analyzePattern(state.leadPattern.uids, state.trumpSuit, state.levelFace) : null,
      tricksPlayed: state.tricks.length,
      tricks: state.tricks.map(t => ({
        index: t.index, leadSeat: t.leadSeat, winner: t.winner, points: t.points,
        plays: t.plays.map(clonePlayEntry)
      })),
      playedUids,
      exposedVoids: state.exposedVoids.map(s => Array.from(s)),
      defenderPoints: state.defenderPoints,
      penaltyToDef: state.penaltyToDef,
      chaoUsed: state.chaoUsed ? state.chaoUsed.slice() : [false, false, false, false],
      cryptoVerified: Boolean(state.cryptoProof && state.cryptoProof.verified)
    };
  }

  // Build card tracker remaining counts per (cardId: 0..53) -> { total: 2, unseen, mine, played }
  function computeCardTracker(vis) {
    const mine = new Array(54).fill(0);
    const played = new Array(54).fill(0);
    for (const u of vis.myHand) mine[cardIdOf(u)]++;
    for (const u of vis.playedUids) played[cardIdOf(u)]++;
    const remaining = new Array(54);
    let pointsUnseen = 0;
    for (let cid = 0; cid < 54; cid++) {
      const rem = Math.max(0, 2 - played[cid]);
      const others = Math.max(0, 2 - played[cid] - mine[cid]);
      remaining[cid] = { cid, total: 2, played: played[cid], mine: mine[cid], unseen: others, leftInGame: rem };
      const f = cid >= 52 ? 13 : cid % 13;
      const pt = f === 4 ? 5 : (f === 9 || f === 12) ? 10 : 0;
      if (pt > 0) pointsUnseen += pt * others;
    }
    return { remaining, pointsUnseen };
  }

  // Record serialization / parsing (TRACTOR-RECORD v1)
  function serializeRecord(state) {
    const header = [
      'TRACTOR-RECORD v1',
      'dealer:' + state.dealer,
      'firstBidder:' + state.firstBidder,
      'firstRound:' + (state.isFirstRound ? 1 : 0),
      'levels:' + state.initialLevels[0] + ',' + state.initialLevels[1],
      'scoring:' + state.rules.scoring,
      'must510k:' + (state.rules.mustPlay510K ? 1 : 0),
      'chaodi:' + (state.rules.allowChaoDi ? 1 : 0),
      'nt:' + (state.rules.allowNoTrump ? 1 : 0),
      'penalty:' + (state.rules.throwPenalty ? 1 : 0)
    ];
    const handLines = state.initialHands.map((h, i) => 'H' + i + ':' + h.map(uidCode).join(' '));
    const botLine = 'B:' + state.initialBottom.map(uidCode).join(' ');
    const actionLines = state.actionLog.map(a => {
      if (a.kind === 'bid' || a.kind === 'chaodi') {
        return a.kind + ' ' + a.seat + ' ' + a.strength + ' ' + a.suit;
      }
      if (a.kind === 'bury') {
        // Store actual buried cards from tricks reconstruction if done or from bottom
        return 'bury ' + a.seat + ' ' + (a.buryUids ? a.buryUids.map(uidCode).join(' ') : '');
      }
      return 'play ' + a.seat + ' ' + (a.uids || []).map(uidCode).join(' ');
    });
    return header.concat(handLines, [botLine], actionLines).join('\n');
  }

  function parseRecord(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Empty record');
    const lines = text.replaceAll('\r\n', '\n').split('\n').map(l => l.trim()).filter(Boolean);
    if (lines[0] !== 'TRACTOR-RECORD v1') throw new Error('Invalid record header');
    const opts = {
      rules: Object.assign({}, DEFAULT_RULES),
      dealer: 0, firstBidder: 0, isFirstRound: false, levels: [0, 0],
      hands: [[], [], [], []], bottom: []
    };
    const actions = [];
    for (let i = 1; i < lines.length; i++) {
      const ln = lines[i];
      if (ln.startsWith('dealer:')) opts.dealer = Number(ln.slice(7));
      else if (ln.startsWith('firstBidder:')) opts.firstBidder = Number(ln.slice(12));
      else if (ln.startsWith('firstRound:')) opts.isFirstRound = ln.slice(11) === '1';
      else if (ln.startsWith('levels:')) opts.levels = ln.slice(7).split(',').map(Number);
      else if (ln.startsWith('scoring:')) opts.rules.scoring = ln.slice(8) === 'single' ? 'single' : 'standard';
      else if (ln.startsWith('must510k:')) opts.rules.mustPlay510K = ln.slice(9) === '1';
      else if (ln.startsWith('chaodi:')) opts.rules.allowChaoDi = ln.slice(7) === '1';
      else if (ln.startsWith('nt:')) opts.rules.allowNoTrump = ln.slice(3) === '1';
      else if (ln.startsWith('penalty:')) opts.rules.throwPenalty = ln.slice(8) === '1';
      else if (/^H[0-3]:/.test(ln)) {
        const s = Number(ln[1]);
        const list = ln.slice(3).trim().split(/\s+/).filter(Boolean).map(parseUid);
        if (list.some(u => u < 0 || u >= DECK_SIZE)) throw new Error('Invalid card in hand ' + s);
        opts.hands[s] = list;
      } else if (ln.startsWith('B:')) {
        const list = ln.slice(2).trim().split(/\s+/).filter(Boolean).map(parseUid);
        if (list.some(u => u < 0 || u >= DECK_SIZE)) throw new Error('Invalid card in bottom');
        opts.bottom = list;
      } else if (ln.startsWith('bid ') || ln.startsWith('chaodi ')) {
        const parts = ln.split(/\s+/);
        actions.push({ kind: parts[0], seat: Number(parts[1]), strength: Number(parts[2]), suit: Number(parts[3]) });
      } else if (ln.startsWith('bury ')) {
        const parts = ln.split(/\s+/);
        const uids = parts.slice(2).filter(Boolean).map(parseUid);
        actions.push({ kind: 'bury', seat: Number(parts[1]), uids });
      } else if (ln.startsWith('play ')) {
        const parts = ln.split(/\s+/);
        const uids = parts.slice(2).filter(Boolean).map(parseUid);
        actions.push({ kind: 'play', seat: Number(parts[1]), uids });
      }
    }
    const all = opts.hands.flat().concat(opts.bottom);
    if (all.length !== DECK_SIZE || new Set(all).size !== DECK_SIZE) {
      throw new Error('Record deck must contain 108 unique cards');
    }
    const st = createRound(opts);
    for (const act of actions) {
      if (act.kind === 'bid' || act.kind === 'chaodi') {
        applyBid(st, act.seat, { strength: act.strength, suit: act.suit });
      } else if (act.kind === 'bury') {
        if (act.uids.length === BOTTOM_SIZE) applyBury(st, act.seat, act.uids);
      } else if (act.kind === 'play') {
        applyPlay(st, act.seat, act.uids);
      }
    }
    return st;
  }

  // Helper to build a deterministic 108-card puzzle deck cleanly with zero duplicate uids.
  function fillRemainingDeck(usedUids) {
    const used = new Set(usedUids);
    const pool = [];
    for (let u = 0; u < DECK_SIZE; u++) {
      if (!used.has(u)) pool.push(u);
    }
    return pool;
  }

  // Pick a unique uid matching cardId (preferring deck 0 then deck 1).
  function allocUids(specs, usedSet) {
    const out = [];
    for (const sp of specs) {
      const cid = parseCardId(sp);
      if (cid === -1) throw new Error('Bad puzzle card spec: ' + sp);
      let u = cid;
      if (usedSet.has(u)) u = cid + 54;
      if (usedSet.has(u)) throw new Error('Triple card in puzzle spec: ' + sp);
      usedSet.add(u);
      out.push(u);
    }
    return out;
  }

  // 10 Classic Tractor 80-Points Tactical Puzzles (bidding, burying, safe throw, bottom capture!)
  const PUZZLES = [
    {
      id: 'pz-bid-pair-heart',
      type: 'bid',
      levelIdx: 0, // Playing 2s
      dealer: 0,
      trumpSuit: -1,
      titleKey: 'pz1Title',
      descKey: 'pz1Desc',
      expectedBid: { strength: 2, suit: 2 },
      south: ['H2', 'H2', 'HA', 'HK', 'HQ', 'HJ', 'H10', 'H9', 'JR', 'JB', 'SA', 'SK', 'DA', 'CA', 'C9', 'C8', 'D9', 'D8', 'S5', 'S4', 'C4', 'D4', 'S3', 'C3', 'D3']
    },
    {
      id: 'pz-bid-nt-jokers',
      type: 'bid',
      levelIdx: 3, // Playing 5s
      dealer: 0,
      trumpSuit: -1,
      currentBid: { seat: 1, strength: 2, suit: 3, label: 'pair_S' },
      titleKey: 'pz2Title',
      descKey: 'pz2Desc',
      expectedBid: { strength: 4, suit: 4 },
      south: ['JR', 'JR', 'JB', 'H5', 'S5', 'D5', 'C5', 'SA', 'SA', 'HA', 'HA', 'DA', 'DA', 'CA', 'SK', 'HK', 'DK', 'CK', 'SQ', 'HQ', 'DQ', 'CQ', 'S8', 'H8', 'D8']
    },
    {
      id: 'pz-bury-short-void',
      type: 'bury',
      levelIdx: 0,
      dealer: 0,
      trumpSuit: 3, // Spade trump
      titleKey: 'pz3Title',
      descKey: 'pz3Desc',
      goal: 'avoid_points_and_void_club',
      south: ['JR', 'JR', 'JB', 'JB', 'S2', 'S2', 'H2', 'D2', 'SA', 'SA', 'SK', 'SK', 'SQ', 'SJ', 'S10', 'S9', 'S8', 'S7', 'HA', 'HA', 'HK', 'HQ', 'HJ', 'DA', 'DA', 'DK', 'DQ', 'D3', 'D4', 'C3', 'C4', 'C6', 'C7']
    },
    {
      id: 'pz-bury-safe-points',
      type: 'bury',
      levelIdx: 4, // Playing 6s
      dealer: 0,
      trumpSuit: 2, // Heart trump
      titleKey: 'pz4Title',
      descKey: 'pz4Desc',
      goal: 'zero_points_in_bottom',
      south: ['JR', 'H6', 'H6', 'HA', 'HK', 'HQ', 'HJ', 'H10', 'H9', 'H8', 'H7', 'H5', 'H4', 'SA', 'SK', 'S5', 'S4', 'S3', 'DA', 'DK', 'D5', 'D4', 'D3', 'CA', 'CK', 'C10', 'C5', 'C4', 'C3', 'C2', 'D2', 'S2', 'H2']
    },
    {
      id: 'pz-play-ruff-points',
      type: 'play',
      levelIdx: 0,
      dealer: 2, // North dealer, South is partner (Defenders: E/W led 10+K!)
      trumpSuit: 3,
      titleKey: 'pz5Title',
      descKey: 'pz5Desc',
      trickSetup: [
        { seat: 1, cards: ['HK'] }, // West leads HK (10 pts)
        { seat: 2, cards: ['H10'] }, // North plays H10 (10 pts)
        { seat: 3, cards: ['H3'] } // East plays H3 — South is 4th to act & void in H!
      ],
      south: ['S3', 'S4', 'CA', 'C4', 'D4', 'D6'],
      west: ['H4', 'H5', 'C3', 'C6', 'D3'],
      north: ['H6', 'H7', 'C7', 'C8', 'D8'],
      east: ['H8', 'H9', 'C9', 'CJ', 'DJ'],
      acceptTrumpRuff: true
    },
    {
      id: 'pz-play-feed-partner',
      type: 'play',
      levelIdx: 0,
      dealer: 1, // Defenders: NS (0,2), Partner North won trick with JR? No, lead side suit CA!
      trumpSuit: 3,
      titleKey: 'pz6Title',
      descKey: 'pz6Desc',
      trickSetup: [
        { seat: 1, cards: ['D3'] },
        { seat: 2, cards: ['DA'] }, // Partner North has highest D!
        { seat: 3, cards: ['D4'] }
      ],
      south: ['D5', 'DK', 'D6', 'C3', 'H3', 'S3'],
      west: ['D7', 'D8', 'C4', 'H4', 'S4'],
      north: ['D9', 'DJ', 'C6', 'H6', 'S6'],
      east: ['DQ', 'D10', 'C7', 'H7', 'S8'],
      preferPoints: true
    },
    {
      id: 'pz-play-tractor-lead',
      type: 'play',
      levelIdx: 5, // Playing 7s -> 66 + 88 IS a legal tractor skipping 7!
      dealer: 0,
      trumpSuit: 3,
      titleKey: 'pz7Title',
      descKey: 'pz7Desc',
      trickSetup: [],
      south: ['D6', 'D6', 'D8', 'D8', 'C3', 'C4'],
      west: ['D3', 'D4', 'C6', 'C8', 'H3', 'H4'],
      north: ['D5', 'D9', 'C9', 'CJ', 'H6', 'H8'],
      east: ['D10', 'DJ', 'CQ', 'CK', 'H9', 'HJ'],
      expectTractor: true
    },
    {
      id: 'pz-play-trump-tractor-cross',
      type: 'play',
      levelIdx: 5, // Playing 7s -> H7H7 (off-suit level pair) + S7S7 (trump level pair) IS a legal tractor!
      dealer: 0,
      trumpSuit: 3,
      titleKey: 'pz8Title',
      descKey: 'pz8Desc',
      trickSetup: [],
      south: ['H7', 'H7', 'S7', 'S7', 'C3', 'D3'],
      west: ['S3', 'S4', 'C4', 'C6', 'D4', 'D6'],
      north: ['S5', 'S6', 'C8', 'C9', 'D8', 'D9'],
      east: ['S8', 'S9', 'CJ', 'CQ', 'DJ', 'DQ'],
      expectTractor: true
    },
    {
      id: 'pz-play-safe-throw',
      type: 'play',
      levelIdx: 0,
      dealer: 0,
      trumpSuit: 3,
      titleKey: 'pz9Title',
      descKey: 'pz9Desc',
      trickSetup: [],
      south: ['CA', 'CA', 'CK', 'CK', 'D3', 'H3'],
      west: ['C3', 'C4', 'D4', 'D6', 'H4', 'H6'],
      north: ['C5', 'C6', 'D7', 'D8', 'H7', 'H8'],
      east: ['C7', 'C8', 'D9', 'DJ', 'H9', 'HJ'],
      expectSafeThrow: true
    },
    {
      id: 'pz-play-kou-di-finish',
      type: 'play',
      levelIdx: 0,
      dealer: 1, // Defenders NS (0,2), final trick! Holding JR pair wins bottom x4!
      trumpSuit: 3,
      titleKey: 'pz10Title',
      descKey: 'pz10Desc',
      trickSetup: [
        { seat: 1, cards: ['S9', 'S9'] },
        { seat: 2, cards: ['S3', 'S4'] },
        { seat: 3, cards: ['S5', 'S6'] }
      ],
      south: ['JR', 'JR'],
      west: [],
      north: [],
      east: [],
      bottomFixed: ['H5', 'HK', 'D10', 'C5', 'CK', 'S10', 'S5', 'D5'],
      expectKouDi: true
    }
  ];

  function loadPuzzleState(puzzleId) {
    const pz = PUZZLES.find(p => p.id === puzzleId);
    if (!pz) throw new Error('Unknown puzzle: ' + puzzleId);
    const used = new Set();
    const levelFace = levelFaceOf(pz.levelIdx);
    const levels = [pz.levelIdx, pz.levelIdx];

    if (pz.type === 'bid') {
      const sHand = allocUids(pz.south, used);
      const rest = fillRemainingDeck(used);
      const hands = [sHand, rest.slice(0, 25), rest.slice(25, 50), rest.slice(50, 75)];
      const bottom = rest.slice(75, 83);
      const st = createRound({ dealer: pz.dealer, levels, hands, bottom, isFirstRound: true });
      if (pz.currentBid) {
        st.currentBid = {
          seat: pz.currentBid.seat, strength: pz.currentBid.strength,
          suit: pz.currentBid.suit, uids: [], label: pz.currentBid.label
        };
        st.bidTurnCount = 1;
      }
      st.turnSeat = 0;
      st.isPuzzle = true;
      st.puzzleId = pz.id;
      return { puzzle: pz, state: st };
    }

    if (pz.type === 'bury') {
      const sHand = allocUids(pz.south, used);
      const rest = fillRemainingDeck(used);
      const hands = [sHand, rest.slice(0, 25), rest.slice(25, 50), rest.slice(50, 75)];
      const st = createRound({ dealer: pz.dealer, levels, hands, bottom: [] });
      st.trumpSuit = pz.trumpSuit;
      st.phase = 'bury';
      st.turnSeat = 0;
      st.bottomPickedUp = true;
      st.currentBid = { seat: 0, strength: 2, suit: pz.trumpSuit, uids: [], label: 'pair' };
      st.isPuzzle = true;
      st.puzzleId = pz.id;
      return { puzzle: pz, state: st };
    }

    // Play puzzle: allocate explicit hands + bottom + trick setup, leaving remaining cards as prior tricks
    const trickCards = [];
    for (const ts of (pz.trickSetup || [])) {
      const cu = allocUids(ts.cards, used);
      trickCards.push({ seat: ts.seat, uids: cu });
    }
    const bottom = pz.bottomFixed ? allocUids(pz.bottomFixed, used) : [];
    const sHand = allocUids(pz.south, used);
    const wHand = allocUids(pz.west, used);
    const nHand = allocUids(pz.north, used);
    const eHand = allocUids(pz.east, used);
    const rest = fillRemainingDeck(used);
    const realBottom = bottom.length === 8 ? bottom : rest.splice(0, 8);

    const st = createRound({
      dealer: pz.dealer, levels,
      hands: [sHand, wHand, nHand, eHand],
      bottom: realBottom
    });
    st.trumpSuit = pz.trumpSuit;
    st.phase = 'play';
    st.bottomPickedUp = true;
    st.currentBid = { seat: pz.dealer, strength: 2, suit: pz.trumpSuit, uids: [], label: 'pair' };
    st.isPuzzle = true;
    st.puzzleId = pz.id;

    // Account for remaining cards as prior completed tricks (so 108-card conservation holds!)
    const priorTricks = [];
    const chunkSize = 4;
    for (let i = 0; i < rest.length; i += chunkSize) {
      const slice = rest.slice(i, i + chunkSize);
      const plays = slice.map((u, k) => ({ seat: k, uids: [u] }));
      priorTricks.push({ index: priorTricks.length, leadSeat: 0, winner: 0, points: sumPoints(slice), plays });
    }
    // Pad trick index if final trick puzzle (kou-di) so trick count shows 24 prior tricks
    st.tricks = priorTricks;
    st.currentTrick = trickCards;
    if (trickCards.length > 0) {
      st.leadSeat = trickCards[0].seat;
      st.leadPattern = analyzePattern(trickCards[0].uids, st.trumpSuit, levelFace);
      st.turnSeat = (trickCards[trickCards.length - 1].seat + 1) % 4;
    } else {
      st.leadSeat = 0;
      st.leadPattern = null;
      st.turnSeat = 0;
    }
    return { puzzle: pz, state: st };
  }

  // Generate a guaranteed legal follow for UI hint / fallback / mutation tests.
  function pickLegalFollowUids(hand, leadPattern, trumpSuit, levelFace) {
    const n = leadPattern.uids.length;
    const suit = leadPattern.suit;
    const inSuit = hand.filter(u => effectiveSuit(u, trumpSuit, levelFace) === suit);
    const outSuit = hand.filter(u => effectiveSuit(u, trumpSuit, levelFace) !== suit);

    if (inSuit.length < n) {
      const sortedOut = outSuit.slice().sort((a, b) => logicalRank(a, trumpSuit, levelFace) - logicalRank(b, trumpSuit, levelFace));
      return inSuit.concat(sortedOut.slice(0, n - inSuit.length));
    }

    const ps = extractPairsAndSingles(inSuit, trumpSuit, levelFace);
    const { tractors, loosePairs } = extractTractorsFromPairs(ps.pairs);
    const picked = [];

    // Prioritize matching tractor lengths when required
    if (leadPattern.type === 'tractor') {
      const k = leadPattern.tractorLen;
      const tMatches = findAllTractorsOfLen(inSuit, k, trumpSuit, levelFace);
      if (tMatches.length > 0) {
        const target = tMatches[0];
        const byRank = new Map();
        for (const p of ps.pairs) {
          if (!byRank.has(p.rank)) byRank.set(p.rank, p);
        }
        for (let r = target.minRank; r <= target.maxRank; r++) {
          picked.push(...byRank.get(r).uids);
        }
        return picked;
      }
      // Fall back to longest available tractor then pairs then singles
      for (const tr of tractors) {
        for (const u of tr.uids) {
          if (picked.length < n) picked.push(u);
        }
      }
    }

    // Add pairs (from tractors then loose pairs) when lead asks for pairs
    const needPairs = leadPattern.type === 'pair' ? 1 : (leadPattern.type === 'tractor' ? leadPattern.tractorLen : leadPattern.pairCount);
    if (needPairs > 0) {
      const pickedSet = new Set(picked);
      const availPairs = ps.pairs.filter(p => !pickedSet.has(p.uids[0]));
      let pAdded = picked.length >> 1;
      // Preserve longest tractor chains if throw requires tractors
      if (leadPattern.type === 'throw' && leadPattern.maxTractorLen >= 2) {
        for (const tr of tractors) {
          if (picked.length + tr.uids.length <= n) {
            for (const u of tr.uids) { picked.push(u); pickedSet.add(u); }
            pAdded += tr.len;
          }
        }
      }
      for (const p of availPairs) {
        if (pickedSet.has(p.uids[0])) continue;
        if (pAdded >= needPairs || picked.length + 2 > n) break;
        picked.push(p.uids[0], p.uids[1]);
        pickedSet.add(p.uids[0]); pickedSet.add(p.uids[1]);
        pAdded++;
      }
    }

    const pickedSet = new Set(picked);
    const rem = inSuit.filter(u => !pickedSet.has(u))
      .sort((a, b) => logicalRank(a, trumpSuit, levelFace) - logicalRank(b, trumpSuit, levelFace));
    for (const u of rem) {
      if (picked.length >= n) break;
      picked.push(u);
    }
    return picked;
  }

  // P2P helper: bottom key bundle — ONLY dealer receives the 8 bottom slot decryption keys!
  function releaseBottomKeyBundle(participant, bottomSlots) {
    const keys = {};
    for (const sl of bottomSlots) {
      if (participant.cardKeys && participant.cardKeys[sl]) {
        keys[sl] = participant.cardKeys[sl].d;
      }
    }
    return { from: participant.playerId, slots: bottomSlots.slice(), keys };
  }

  function unsealBottomCards(mp, relockedDeck, bottomSlots, bundles, lookup) {
    return bottomSlots.map(sl => {
      const dList = bundles.map(b => b.keys[sl]);
      return mp.unsealSlotCard(relockedDeck, sl, dList, lookup);
    });
  }

  const api = {
    DECK_SIZE,
    HAND_SIZE,
    BOTTOM_SIZE,
    TOTAL_POINTS,
    SUIT_CODES,
    SUIT_SYMBOLS,
    STRAIN_SYMBOLS,
    SEAT_CODES,
    FACE_LABELS,
    CARD_SMALL_JOKER,
    CARD_BIG_JOKER,
    SUIT_TRUMP,
    LEVEL_LABELS,
    LEVEL_FACES,
    MUST_PLAY_LEVELS,
    DEFAULT_RULES,
    makeRng,
    normZero,
    cardIdOf,
    deckIdxOf,
    suitOf,
    faceOf,
    pointsOf,
    sumPoints,
    teamOf,
    partnerOf,
    levelFaceOf,
    levelLabelOf,
    isJoker,
    isTrump,
    effectiveSuit,
    nonLevelRank,
    logicalRank,
    sortKey,
    sortHand,
    cardCode,
    uidCode,
    parseCardId,
    parseUid,
    makeDeck,
    shuffleDeck,
    dealFromDeck,
    normalizeRules,
    extractPairsAndSingles,
    extractTractorsFromPairs,
    findAllTractorsOfLen,
    maxTractorLenInSuit,
    analyzePattern,
    checkThrowValidity,
    matchesRuffStructure,
    validateFollow,
    compareTrickPlay,
    resolveTrick,
    getLegalBids,
    advanceLevel,
    bottomCaptureMultiplier,
    scoreRound,
    cloneState,
    createRound,
    finalizeBidding,
    applyBid,
    applyBury,
    applyPlay,
    applyAction,
    addExposedVoid,
    recordReqId,
    serializeState,
    deserializeState,
    buildVisibleState,
    sanitizeStateForPlayer: buildVisibleState,
    computeCardTracker,
    serializeRecord,
    parseRecord,
    PUZZLES,
    loadPuzzleState,
    pickLegalFollowUids,
    releaseBottomKeyBundle,
    unsealBottomCards
  };

  root.TractorCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

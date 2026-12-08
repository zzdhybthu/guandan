import { preloadTractorWeights } from '#tractor-weights';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AISearchStats,
  AISeatConfig,
  Card,
  GameConfig,
  HintConfig,
  RANK_LABELS,
  SUIT_NAMES_ZH,
  SUIT_SYMBOLS,
  VisionMode,
} from '../../engine/core/types';
import { recordDecision, type TableReplay, type RecordedDecision } from '../../engine/ai/replay';
import { AnyGameState, getGamePlugin } from '../../engine';
import { getMoveKey } from '../../engine/ai/solver';
import { assetUrl } from '../assetUrl';
import { SalonEmblem } from './SalonEmblem';
import { GameMove } from '../../engine/core/registry';
import { GuandanCombo } from '../../engine/games/guandan/types';
import {
  analyzeGuandanCombo,
  canGuandanBeat,
  getEligibleReturnCards,
  getEligibleTributeCards,
  getGuandanRankStrength,
  isGuandanWildcard,
  sortGuandanHand,
} from '../../engine/games/guandan/rules';
import {
  drawOneGuandanCard,
  observedGuandanHistory,
  placeHumanGuandanDraw,
} from '../../engine/games/guandan/plugin';
import { analyzeDdzCombo, canDdzBeat, getDdzStrength, sortDdzHand } from '../../engine/games/doudizhu/rules';
import { drawOneDdzCard, placeHumanDdzDraw } from '../../engine/games/doudizhu/plugin';
import { BashifenDeclaration } from '../../engine/games/bashifen/types';
import {
  analyzeBashifenPlay,
  getAvailableDeclarations,
  getBashifenOrderValue,
  getCardPoints,
  getEffectiveSuit,
  isLegalBashifenFollow,
  isTrumpCard,
  sortBashifenHand,
} from '../../engine/games/bashifen/rules';
import {
  applyBashifenDeclaration,
  recommendBashifenDeclaration,
  drawOneBashifenCard,
  placeHumanBashifenDraw,
} from '../../engine/games/bashifen/plugin';
import { aiClient } from '../../workers/aiClient';
import { incrementCareerCounter, recordMatchOutcome } from '../../engine/core/stats';
import { soundEngine } from '../../audio/soundEngine';
import {
  detectWinRateVoiceEvent,
  evalScoreToWinProb,
  QUICK_EMOTES,
  resolveRankCalloutClip,
  voicePack,
} from '../../audio/voicePack';
import { CHARACTERS, formatDepthRounds, getDepthTitle, pickCharacterQuote, VISION_LABELS } from '../characters';
import { PlayingCard, PlayingCardBadges } from './PlayingCard';
import { CardBack } from './CardBack';
import { DrawPileArea } from './DrawPileArea';
import { ComboOptionChip, HandDock, HandSlot } from './HandDock';
import { SeatPanel } from './SeatPanel';
import { CardCounterModal } from './CardCounterModal';
import { VfxEvent, VfxOverlay } from './VfxOverlay';
import { HintConfigControl } from './HintConfigControl';
import { getStageRoot, useViewport } from '../useViewport';
import {
  ArrowLeft,
  BookOpen,
  Brain,
  Calculator,
  Check,
  Crown,
  Eye,
  History,
  Lightbulb,
  Loader2,
  MessageCircle,
  Mic,
  MicOff,
  Music,
  RefreshCw,
  RotateCw,
  Sparkles,
  Trophy,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';

interface GameTableProps {
  config: GameConfig;
  onUpdateConfig: (next: GameConfig) => void;
  onBackToLobby: () => void;
  onOpenRules: () => void;
  onOpenGallery: () => void;
  muted: boolean;
  onToggleMute: () => void;
  bgmOn: boolean;
  onToggleBgm: () => void;
  onCareerUpdated: () => void;
}

function getRankOrderKey(state: AnyGameState, card: Card): number {
  if (state.gameId === 'guandan') {
    return getGuandanRankStrength(card.rank, state.currentLevel) * 10 + (isGuandanWildcard(card, state.currentLevel) ? 5 : 0);
  }
  if (state.gameId === 'doudizhu') {
    return getDdzStrength(card.rank) * 10;
  }
  const suitWeight: Record<string, number> = { trump: 500, spade: 400, heart: 300, club: 200, diamond: 100 };
  const es = getEffectiveSuit(card, state.currentLevel, state.trumpSuit);
  return suitWeight[es] + getBashifenOrderValue(card, state.currentLevel, state.trumpSuit) * 10;
}

export const GameTable: React.FC<GameTableProps> = ({
  config,
  onUpdateConfig,
  onBackToLobby,
  onOpenRules,
  onOpenGallery,
  muted,
  onToggleMute,
  bgmOn,
  onToggleBgm,
  onCareerUpdated,
}) => {
  const plugin = useMemo(() => getGamePlugin(config.gameId), [config.gameId]);
  const vp = useViewport();
  const playedCardSize: 'xs' | 'sm' = vp.isMobile || vp.isCompactHeight ? 'xs' : 'sm';

  useEffect(() => {
    if (config.gameId === 'bashifen') void preloadTractorWeights();
  }, [config.gameId]);
  const [state, setState] = useState<AnyGameState>(() => plugin.createInitialState(config));
  const [prevGuandanFinish, setPrevGuandanFinish] = useState<number[] | undefined>(undefined);

  // Player's custom manual hand arrangement (slots can be single cards or custom vertical stacks!)
  const [slots, setSlots] = useState<HandSlot[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedInterpKey, setSelectedInterpKey] = useState<string | undefined>(undefined);
  const [highlightCardIds, setHighlightCardIds] = useState<Set<string>>(new Set());

  // Drawing ergonomics + physical flying card arc
  const [autoFlipOn, setAutoFlipOn] = useState(false);
  const [autoDealOn, setAutoDealOn] = useState(false);
  const [insertCursorIdx, setInsertCursorIdx] = useState(0);
  const [draggingDraw, setDraggingDraw] = useState<{ card: Card; x: number; y: number } | null>(null);
  const [flyingDeal, setFlyingDeal] = useState<{ id: number; pos: 'north' | 'east' | 'west' } | null>(null);
  const flyIdRef = useRef(1);

  // AI & UI state
  const [thinkingSeat, setThinkingSeat] = useState<number | null>(null);
  const [quotesBySeat, setQuotesBySeat] = useState<Record<number, string | null>>({});
  const [vfx, setVfx] = useState<VfxEvent | null>(null);
  const [aiLogs, setAiLogs] = useState<AISearchStats[]>([]);
  const [counterModal, setCounterModal] = useState<{ open: boolean; tab: 'counter' | 'telemetry' }>({
    open: false,
    tab: 'counter',
  });
  const [editingAiSeat, setEditingAiSeat] = useState<number | null>(null);
  const [showLastTrick, setShowLastTrick] = useState(false);
  const [hintCursor, setHintCursor] = useState(0);
  const [hintLoading, setHintLoading] = useState(false);
  const [hintSuggestion, setHintSuggestion] = useState<string | null>(null);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(() => voicePack.isEnabled());
  const [emoteMenuOpen, setEmoteMenuOpen] = useState(false);

  const hintConfig: HintConfig = useMemo(
    () => config.hintConfig ?? { depthN: 8, vision: 'none' },
    [config.hintConfig],
  );
  const hintCacheRef = useRef<{
    key: string;
    rankedMoves: GameMove[];
    achievedDepth: number;
  } | null>(null);

  const hintGeneration = useRef(0);
  const roundReplay = useRef<TableReplay | null>(null);
  const displayedHint = useRef<{ turn: number; value: NonNullable<RecordedDecision['hint']> } | null>(null);
  const updateHintConfig = useCallback(
    (patch: Partial<HintConfig>) => {
      hintGeneration.current++;
      setHintLoading(false);
      hintCacheRef.current = null;
      setHintCursor(0);
      setHintSuggestion(null);
      onUpdateConfig({
        ...config,
        hintConfig: { ...hintConfig, ...patch },
      });
    },
    [config, hintConfig, onUpdateConfig],
  );

  // Clear stale hint banner whenever turn or phase changes
  useEffect(() => {
    hintGeneration.current++;
    hintCacheRef.current = null;
    setHintCursor(0);
    setHintSuggestion(null);
    setHintLoading(false);
  }, [state.turnCounter, state.phase, state.gameId, config.aiConfigs]);

  const sessionGenRef = useRef(0);
  const vfxIdRef = useRef(1);
  const quoteTimersRef = useRef<Record<number, number>>({});
  const lastWinProbRef = useRef<Record<number, number>>({});
  const lastVoiceTurnRef = useRef<Record<number, number>>({});

  // Sync live AI config edits into active game state players (all 3 games are 4-player!)
  useEffect(() => {
    setState((prev) => {
      const bySeat = new Map(config.aiConfigs.map((a) => [a.seatIndex, a]));
      const nextPlayers = prev.players.map((p) => {
        if (p.isHuman) return p;
        const cfg = bySeat.get(p.seat);
        return cfg ? { ...p, aiConfig: { ...cfg, seatIndex: p.seat } } : p;
      });
      return { ...prev, players: nextPlayers } as AnyGameState;
    });
  }, [config.aiConfigs]);

  const triggerVfx = useCallback(
    (
      title: string,
      tone: VfxEvent['tone'],
      subtitle?: string,
      actor?: { name: string; avatar: string },
    ) => {
      const id = vfxIdRef.current++;
      setVfx({ id, title, subtitle, tone, actorName: actor?.name, actorAvatar: actor?.avatar });
      window.setTimeout(
        () => {
          setVfx((cur) => (cur?.id === id ? null : cur));
        },
        tone === 'cappuccino' ? 3400 : actor ? 3100 : 2100,
      );
    },
    [],
  );

  const showQuote = useCallback((seat: number, text: string, durationMs = 4200) => {
    setQuotesBySeat((prev) => ({ ...prev, [seat]: text }));
    if (quoteTimersRef.current[seat]) {
      window.clearTimeout(quoteTimersRef.current[seat]);
    }
    quoteTimersRef.current[seat] = window.setTimeout(() => {
      setQuotesBySeat((prev) => ({ ...prev, [seat]: null }));
    }, durationMs);
  }, []);

  // Keep `slots` in strict sync with `state.hands[0]` while 100% preserving manual order & stacks!
  useEffect(() => {
    const handMap = new Map(state.hands[0].map((c) => [c.id, c]));
    setSlots((prevSlots) => {
      const seen = new Set<string>();
      const cleaned: HandSlot[] = [];
      let changed = false;
      for (const sl of prevSlots) {
        const kept = sl.cardIds.filter((id) => handMap.has(id) && !seen.has(id));
        if (kept.length !== sl.cardIds.length) changed = true;
        if (kept.length > 0) {
          kept.forEach((id) => seen.add(id));
          cleaned.push(kept.length === sl.cardIds.length ? sl : { ...sl, cardIds: kept });
        }
      }
      // Smart-insert any newly arrived cards (Guandan tribute/return, Dou Dizhu / Bashifen bottom cards)
      // into their natural rank-sorted position while preserving existing manual order & vertical stacks!
      const newlyAddedCards: Card[] = [];
      for (const c of state.hands[0]) {
        if (!seen.has(c.id)) {
          newlyAddedCards.push(c);
        }
      }
      if (newlyAddedCards.length === 0) {
        return changed ? cleaned : prevSlots;
      }
      if (newlyAddedCards.length > 0) {
        if (state.phase === 'drawing') {
          for (const c of newlyAddedCards) {
            cleaned.push({ id: `s-${c.id}`, cardIds: [c.id] });
          }
        } else {
          newlyAddedCards.sort((a, b) => getRankOrderKey(state, b) - getRankOrderKey(state, a));
          for (const c of newlyAddedCards) {
            const key = getRankOrderKey(state, c);
            let insertIdx = cleaned.length;
            for (let i = 0; i < cleaned.length; i++) {
              const rep = handMap.get(cleaned[i].cardIds[0]);
              if (rep && key >= getRankOrderKey(state, rep)) {
                insertIdx = i;
                break;
              }
            }
            cleaned.splice(insertIdx, 0, { id: `s-${c.id}`, cardIds: [c.id] });
          }
          setHighlightCardIds(new Set(newlyAddedCards.map((c) => c.id)));
          window.setTimeout(() => setHighlightCardIds(new Set()), 4500);
        }
      }
      return cleaned;
    });

    setSelectedIds((prevSel) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prevSel) {
        if (handMap.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prevSel;
    });
  }, [state]);

  // Helper: get visual badges for any playing card in current game
  const getCardBadges = useCallback(
    (card: Card): PlayingCardBadges => {
      const isBottomHighlight = highlightCardIds.has(card.id);
      if (state.gameId === 'guandan') {
        return {
          isWildcard: isGuandanWildcard(card, state.currentLevel),
          isLevelCard: card.rank === state.currentLevel,
          isBottomHighlight,
        };
      }
      if (state.gameId === 'bashifen') {
        return {
          isLevelCard: card.rank === state.currentLevel,
          isTrump: isTrumpCard(card, state.currentLevel, state.trumpSuit),
          pointValue: getCardPoints(card),
          isBottomHighlight,
        };
      }
      return { isBottomHighlight };
    },
    [state, highlightCardIds],
  );

  // Start a fresh round (or carry-over next round)
  const startNewRound = useCallback(
    (carryOver?: unknown, nextPrevFinish?: number[]) => {
      sessionGenRef.current++;
      roundReplay.current = null;
      displayedHint.current = null;
      aiClient.cancelAll();
      setThinkingSeat(null);
      setAutoFlipOn(false);
      setAutoDealOn(false);
      setInsertCursorIdx(0);
      setDraggingDraw(null);
      setSlots([]);
      setSelectedIds(new Set());
      setSelectedInterpKey(undefined);
      setHighlightCardIds(new Set());
      setQuotesBySeat({});
      setAiLogs([]);
      setShowLastTrick(false);
      lastWinProbRef.current = {};
      lastVoiceTurnRef.current = {};
      setPrevGuandanFinish(nextPrevFinish);
      const fresh = plugin.createInitialState(config, carryOver);
      setState(fresh);
    },
    [plugin, config],
  );

  // Cleanup workers on unmount
  useEffect(() => {
    return () => {
      aiClient.cancelAll();
    };
  }, []);

  // ===== PHASE 1: REALISTIC ONE-BY-ONE CARD DRAWING =====
  const performSingleDraw = useCallback(() => {
    setState((prev) => {
      if (prev.phase !== 'drawing') return prev;
      // Trigger visible flying card back toward AI seat when an AI draws!
      if (prev.drawTurnSeat !== 0) {
        const seatPos = prev.players[prev.drawTurnSeat]?.position;
        if (seatPos === 'north' || seatPos === 'east' || seatPos === 'west') {
          const fid = flyIdRef.current++;
          setFlyingDeal({ id: fid, pos: seatPos });
        }
      }
      if (prev.gameId === 'guandan') return drawOneGuandanCard(prev, prevGuandanFinish);
      if (prev.gameId === 'doudizhu') return drawOneDdzCard(prev);
      return drawOneBashifenCard(prev);
    });
    soundEngine.playDraw();
  }, [prevGuandanFinish]);

  const placePendingAtSlotIndex = useCallback(
    (slotIndex: number) => {
      const pending = state.pendingHumanDraw;
      if (!pending) return;

      const clamped = Math.max(0, Math.min(slotIndex, slots.length));
      setSlots((prevSlots) => {
        const next = prevSlots.slice();
        const safeIdx = Math.max(0, Math.min(clamped, next.length));
        next.splice(safeIdx, 0, { id: `s-${pending.id}`, cardIds: [pending.id] });
        return next;
      });
      // Advance insertion cursor to sit right after the just-placed card
      setInsertCursorIdx(clamped + 1);

      setState((prev) => {
        if (prev.phase !== 'drawing' || !prev.pendingHumanDraw) return prev;
        if (prev.gameId === 'guandan') return placeHumanGuandanDraw(prev, clamped, prevGuandanFinish);
        if (prev.gameId === 'doudizhu') return placeHumanDdzDraw(prev, clamped);
        return placeHumanBashifenDraw(prev, clamped);
      });
      soundEngine.playSlot();
    },
    [state.pendingHumanDraw, slots.length, prevGuandanFinish],
  );

  const placePendingAtSortedSlot = useCallback(() => {
    const pending = state.pendingHumanDraw;
    if (!pending) return;
    const cardMap = new Map(state.hands[0].map((c) => [c.id, c]));
    const pendingKey = getRankOrderKey(state, pending);
    let insertIdx = slots.length;
    for (let i = 0; i < slots.length; i++) {
      const rep = cardMap.get(slots[i].cardIds[0]);
      if (rep && pendingKey > getRankOrderKey(state, rep)) {
        insertIdx = i;
        break;
      }
    }
    placePendingAtSlotIndex(insertIdx);
  }, [state, slots, placePendingAtSlotIndex]);

  // Automatic paced AI drawing turns + Auto-Flip (auto-flip top card, manual place) + Auto-Deal (一键发牌)
  useEffect(() => {
    if (state.phase !== 'drawing') {
      if (autoDealOn) setAutoDealOn(false);
      return;
    }

    if (state.drawTurnSeat !== 0) {
      const delay = autoDealOn ? 45 : 85;
      const t = window.setTimeout(() => {
        performSingleDraw();
      }, delay);
      return () => window.clearTimeout(t);
    }

    // Human turn during drawing:
    // 1) 一键发牌 (autoDealOn): briskly flips & auto-inserts sorted one by one!
    if (autoDealOn) {
      const t = window.setTimeout(() => {
        if (state.pendingHumanDraw) {
          placePendingAtSortedSlot();
        } else {
          performSingleDraw();
        }
      }, 55);
      return () => window.clearTimeout(t);
    }

    // 2) 自动翻牌 (autoFlipOn): automatically flips top card to pedestal, then waits for manual placement!
    if (autoFlipOn && !state.pendingHumanDraw) {
      const t = window.setTimeout(() => {
        performSingleDraw();
      }, 110);
      return () => window.clearTimeout(t);
    }
  }, [
    state.phase,
    state.drawTurnSeat,
    state.pendingHumanDraw,
    autoDealOn,
    autoFlipOn,
    performSingleDraw,
    placePendingAtSortedSlot,
  ]);

  // Default insert cursor to right end when a new card flips (unless user already nudged it)
  useEffect(() => {
    if (state.pendingHumanDraw) {
      setInsertCursorIdx((prev) => Math.max(0, Math.min(slots.length, prev)));
    }
  }, [state.pendingHumanDraw, slots.length]);

  // Keyboard ergonomics for Drawing, Bidding, Burying, Tribute & Global Utility Panels
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'Escape') {
        if (emoteMenuOpen) setEmoteMenuOpen(false);
        if (editingAiSeat !== null) setEditingAiSeat(null);
        if (showLastTrick) setShowLastTrick(false);
        return;
      }

      const lower = e.key.toLowerCase();

      // Global utility panels
      if (lower === 'c') {
        e.preventDefault();
        setCounterModal((c) =>
          c.open && c.tab === 'counter' ? { ...c, open: false } : { open: true, tab: 'counter' },
        );
        return;
      }
      if (lower === 'v') {
        e.preventDefault();
        setCounterModal((c) =>
          c.open && c.tab === 'telemetry' ? { ...c, open: false } : { open: true, tab: 'telemetry' },
        );
        return;
      }
      if (lower === 'e') {
        e.preventDefault();
        setEmoteMenuOpen((v) => !v);
        return;
      }

      // Drawing phase shortcuts
      if (state.phase === 'drawing') {
        if (lower === 'a') {
          e.preventDefault();
          setAutoFlipOn((v) => !v);
          return;
        }
        if (e.code === 'Space' || lower === 'd') {
          e.preventDefault();
          if (state.pendingHumanDraw) {
            placePendingAtSlotIndex(insertCursorIdx);
          } else if (state.drawTurnSeat === 0) {
            performSingleDraw();
          }
          return;
        }
        if (e.key === 'Enter' && state.pendingHumanDraw) {
          e.preventDefault();
          placePendingAtSlotIndex(insertCursorIdx);
          return;
        }
        if ((lower === 'i' || lower === 's') && state.pendingHumanDraw) {
          e.preventDefault();
          placePendingAtSortedSlot();
          return;
        }
        // Bashifen quick trump declare [1..4]
        if (state.gameId === 'bashifen' && ['1', '2', '3', '4'].includes(e.key)) {
          const decls = getAvailableDeclarations(state.hands[0], 0, state.currentLevel, state.declaration);
          const pick = decls[Number(e.key) - 1];
          if (pick) {
            e.preventDefault();
            handleBashifenDeclare(pick);
          }
        }
        return;
      }

      // Dou Dizhu Bidding phase shortcuts (0 = 不叫, 1/2/3 = 叫 1~3 分)
      if (state.gameId === 'doudizhu' && state.phase === 'bidding' && plugin.getCurrentSeat(state) === 0) {
        if (['0', '1', '2', '3'].includes(e.key)) {
          const bid = Number(e.key);
          if (bid === 0 || bid > state.highestBid) {
            e.preventDefault();
            commitMove({
              type: 'bid',
              seat: 0,
              meta: { bid },
              label: bid === 0 ? '不叫' : `叫 ${bid} 分`,
            });
          }
          return;
        }
      }

      // Bashifen Burying phase shortcuts (t = smart pick 8, Enter = confirm bury)
      if (state.gameId === 'bashifen' && state.phase === 'burying' && state.bankerSeat === 0) {
        if (lower === 't') {
          e.preventDefault();
          handleHint();
        } else if (e.key === 'Enter' && selectedIds.size === 8) {
          e.preventDefault();
          const byId = new Map(state.hands[0].map((c) => [c.id, c]));
          const buryCards = Array.from(selectedIds)
            .map((id) => byId.get(id))
            .filter((c): c is Card => Boolean(c));
          if (buryCards.length === 8) {
            commitMove({ type: 'bury', seat: 0, cards: buryCards, label: '扣底 8 张' });
          }
        }
        return;
      }

      // Guandan Tribute phase Enter shortcut
      if (state.gameId === 'guandan' && state.phase === 'tribute' && plugin.getCurrentSeat(state) === 0) {
        if (e.key === 'Enter' && selectedIds.size === 1) {
          const task = state.tributeTasks[0];
          const c = state.hands[0].find((card) => selectedIds.has(card.id));
          if (task && c) {
            const elig =
              task.stage === 'tribute'
                ? getEligibleTributeCards(state.hands[0], state.currentLevel)
                : getEligibleReturnCards(state.hands[0], state.currentLevel);
            if (elig.some((x) => x.id === c.id)) {
              e.preventDefault();
              commitMove({
                type: task.stage === 'tribute' ? 'tribute' : 'return_tribute',
                seat: 0,
                cards: [c],
                label: task.stage === 'tribute' ? '进贡' : '还贡',
              });
            }
          }
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Direct Drag-Off-Deck / Drag-Pending-Card into HandDock (rotation-aware!)
  useEffect(() => {
    if (!draggingDraw) return;
    const onMove = (e: PointerEvent) => {
      setDraggingDraw((prev) => (prev ? { ...prev, x: e.clientX, y: e.clientY } : null));
    };
    const onUp = (e: PointerEvent) => {
      const pt = vp.toStagePoint(e.clientX, e.clientY);
      const dropZoneHeight = vp.isCompactHeight ? 165 : 290;
      if (pt.y > vp.height - dropZoneHeight) {
        placePendingAtSlotIndex(insertCursorIdx);
      }
      setDraggingDraw(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [draggingDraw, insertCursorIdx, placePendingAtSlotIndex, vp]);

  const handleStartDragFromDeck = (e: React.PointerEvent) => {
    if (state.phase !== 'drawing' || state.drawTurnSeat !== 0 || state.pendingHumanDraw) return;
    const topCard = state.drawPile[0];
    if (!topCard) return;
    performSingleDraw();
    setDraggingDraw({ card: topCard, x: e.clientX, y: e.clientY });
  };

  const handleStartDragPending = (e: React.PointerEvent) => {
    if (!state.pendingHumanDraw) return;
    setDraggingDraw({ card: state.pendingHumanDraw, x: e.clientX, y: e.clientY });
  };

  // ===== MOVE APPLICATION WITH VFX, SOUND & QUOTES =====
  const commitMove = useCallback(
    (move: GameMove, stats?: AISearchStats) => {
      setState((prev) => {
        const next = plugin.applyMove(prev, move) as AnyGameState;
        if (next.turnCounter !== prev.turnCounter + 1) return prev;
        const replay = roundReplay.current ??= { format: 'table-round-v1', initial: prev, actions: [], result: null };
        const turn = prev.turnCounter - replay.initial.turnCounter;
        const suggestion = displayedHint.current;
        replay.actions[turn] = recordDecision(prev, move, suggestion?.turn === prev.turnCounter ? suggestion.value : undefined);
        replay.result = next.roundResult;
        const actorMeta = prev.players[move.seat];

        // Audio & Anime VFX & Classic 欢乐斗地主 Combo Callouts
        if (move.type === 'play') {
          const cards = move.cards ?? [];
          let isBomb = false;
          let isSF = false;
          let isFourKingsOrRocket = false;
          let comboVoice: Parameters<typeof voicePack.play>[0] | null = null;
          let rankClip: string | null = null;
          const wasBeating = prev.gameId !== 'bashifen' && prev.tableCombo !== null;

          const pickDominantRank = () => {
            if (prev.gameId === 'guandan') {
              const nonWild = cards.find((c) => !isGuandanWildcard(c, prev.currentLevel));
              return (nonWild ?? cards[0])?.rank;
            }
            return cards[0]?.rank;
          };

          if (prev.gameId === 'guandan') {
            const combo = (move.meta?.combo as GuandanCombo | undefined) ??
              analyzeGuandanCombo(cards, prev.currentLevel).find((c) => canGuandanBeat(c, prev.tableCombo));
            if (combo) {
              isFourKingsOrRocket = combo.type === 'four_kings';
              isSF = combo.type === 'straight_flush';
              isBomb = combo.type === 'bomb';
              if (combo.type === 'straight') comboVoice = 'straight';
              else if (combo.type === 'tube') comboVoice = 'double_straight';
              else if (combo.type === 'full_house') comboVoice = 'triple_pair';
              else if (combo.type === 'plate') comboVoice = 'airplane';
              else if (combo.type === 'single' || combo.type === 'pair' || combo.type === 'triple') {
                const r = pickDominantRank();
                if (r) rankClip = resolveRankCalloutClip(combo.type, r);
              }
            }
          } else if (prev.gameId === 'doudizhu') {
            const combo = analyzeDdzCombo(cards);
            if (combo) {
              isFourKingsOrRocket = combo.type === 'rocket';
              isBomb = combo.type === 'bomb';
              if (combo.type === 'straight') comboVoice = 'straight';
              else if (combo.type === 'double_straight') comboVoice = 'double_straight';
              else if (combo.type === 'triple_one') comboVoice = 'triple_one';
              else if (combo.type === 'triple_pair') comboVoice = 'triple_pair';
              else if (
                combo.type === 'airplane' ||
                combo.type === 'airplane_singles' ||
                combo.type === 'airplane_pairs'
              ) {
                comboVoice = 'airplane';
              } else if (combo.type === 'four_two_singles' || combo.type === 'four_two_pairs') {
                comboVoice = 'four_two';
              } else if (combo.type === 'single' || combo.type === 'pair' || combo.type === 'triple') {
                const r = pickDominantRank();
                if (r) rankClip = resolveRankCalloutClip(combo.type, r);
              }
            }
          } else if (prev.gameId === 'bashifen') {
            if (cards.length === 1) {
              rankClip = resolveRankCalloutClip('single', cards[0].rank);
            } else if (cards.length === 2 && cards[0].rank === cards[1].rank) {
              rankClip = resolveRankCalloutClip('pair', cards[0].rank);
            }
          }

          const remainingAfter = next.hands[move.seat]?.length ?? 99;

          if (isFourKingsOrRocket) {
            soundEngine.playBomb();
            voicePack.play('rocket');
            incrementCareerCounter('bombsPlayed');
            triggerVfx(prev.gameId === 'guandan' ? '天王炸！' : '王炸！', 'crimson', `${actorMeta.name} 绝杀降临`);
            if (!actorMeta.isHuman) showQuote(move.seat, pickCharacterQuote(actorMeta.characterId, 'bomb'));
          } else if (isSF) {
            soundEngine.playChime();
            voicePack.play('straight_flush');
            incrementCareerCounter('bombsPlayed');
            triggerVfx('同花顺！', 'violet', `${actorMeta.name} · ${move.label}`);
            if (!actorMeta.isHuman) showQuote(move.seat, pickCharacterQuote(actorMeta.characterId, 'bomb'));
          } else if (isBomb) {
            soundEngine.playBomb();
            voicePack.play('bomb');
            incrementCareerCounter('bombsPlayed');
            triggerVfx('炸弹！', 'crimson', `${actorMeta.name} · ${move.label}`);
            if (!actorMeta.isHuman) showQuote(move.seat, pickCharacterQuote(actorMeta.characterId, 'bomb'));
          } else if (prev.gameId === 'bashifen' && move.meta?.isRuff) {
            soundEngine.playChime();
            voicePack.play('beat');
            triggerVfx('主牌毙牌！', 'teal', `${actorMeta.name} · ${move.label}`);
            if (!actorMeta.isHuman) showQuote(move.seat, pickCharacterQuote(actorMeta.characterId, 'play'));
          } else {
            soundEngine.playCardSlap(cards.length);
            if (remainingAfter === 1) {
              voicePack.play('last_one');
            } else if (remainingAfter === 2) {
              voicePack.play('last_two');
            } else if (comboVoice) {
              voicePack.play(comboVoice);
            } else if (wasBeating && (!rankClip || Math.random() < 0.45)) {
              voicePack.play('beat');
            } else if (rankClip) {
              voicePack.play('rank_callout', '', undefined, rankClip);
            }
            if (!actorMeta.isHuman && Math.random() < 0.55) {
              showQuote(move.seat, pickCharacterQuote(actorMeta.characterId, 'play'));
            }
          }
        } else if (move.type === 'pass') {
          soundEngine.playPass();
          voicePack.play('pass');
          if (!actorMeta.isHuman && Math.random() < 0.45) {
            showQuote(move.seat, pickCharacterQuote(actorMeta.characterId, 'pass'));
          }
          // Check Guandan 接风 VFX!
          if (next.lastEventBanner?.includes('接风')) {
            soundEngine.playChime();
            triggerVfx('搭档接风！', 'teal', next.lastEventBanner);
          }
        } else if (move.type === 'bid') {
          soundEngine.playSelect(true);
          if (!actorMeta.isHuman) showQuote(move.seat, move.label);
        } else if (move.type === 'bury') {
          soundEngine.playCardSlap(4);
        }

        // Round Over fanfare
        if (next.phase === 'round_over' && prev.phase !== 'round_over') {
          let humanWon = false;
          if (next.gameId === 'guandan' && next.roundResult) {
            humanWon = next.roundResult.winningTeam === 0;
          } else if (next.gameId === 'doudizhu' && next.roundResult) {
            const humanIsLandlord = next.landlordSeat === 0;
            humanWon = humanIsLandlord ? next.roundResult.landlordWon : !next.roundResult.landlordWon;
          } else if (next.gameId === 'bashifen' && next.roundResult) {
            humanWon = next.roundResult.winningTeam === 0;
          }
          soundEngine.playVictory(humanWon);
          recordMatchOutcome({
            gameId: next.gameId,
            won: humanWon,
            guandanLevel: next.gameId === 'guandan' ? next.roundResult?.nextTeamLevels[0] : undefined,
          });
          onCareerUpdated();
          triggerVfx(humanWon ? '胜利！' : '惜败', humanWon ? 'gold' : 'violet', next.roundResult?.summary);
        }

        return next;
      });

      if (stats) {
        setAiLogs((prev) => [stats, ...prev.slice(0, 29)]);

        // Evaluate N-step estimated win probability & trigger 欢乐斗地主 meme voice / Cappuccino cut-in!
        const actor = state.players[stats.seat];
        if (actor && !actor.isHuman) {
          const prevProb = lastWinProbRef.current[stats.seat];
          const currProb = evalScoreToWinProb(stats.score);
          lastWinProbRef.current[stats.seat] = currProb;

          const lastSpokeTurn = lastVoiceTurnRef.current[stats.seat] ?? -10;
          const reaction = detectWinRateVoiceEvent(prevProb, currProb);
          if (reaction) {
            const isCappuccino = reaction.kind === 'cappuccino';
            const cooldownOk = isCappuccino || state.turnCounter - lastSpokeTurn >= 5;
            if (cooldownOk) {
              lastVoiceTurnRef.current[stats.seat] = state.turnCounter;
              const char = CHARACTERS[actor.characterId];
              showQuote(stats.seat, reaction.text);
              voicePack.play(reaction.kind, reaction.speakText, actor.characterId, reaction.clipKey);
              if (isCappuccino) {
                incrementCareerCounter('cappuccinoCount');
                triggerVfx(
                  '给阿姨倒一杯卡布奇诺！',
                  'cappuccino',
                  `N=${stats.depthN} 步估算胜率飙升 ${reaction.prevWinProbPct}% → ${reaction.winProbPct}%`,
                  { name: actor.name, avatar: char.avatar },
                );
              } else if (reaction.kind === 'high_win') {
                triggerVfx(
                  reaction.text,
                  'gold',
                  `${actor.name} · N=${stats.depthN}步估算胜率 ${reaction.winProbPct}%`,
                  { name: actor.name, avatar: char.avatar },
                );
              } else if (reaction.kind === 'low_win') {
                triggerVfx(
                  reaction.text,
                  'violet',
                  `${actor.name} · N=${stats.depthN}步估算胜率 ${reaction.winProbPct}%`,
                  { name: actor.name, avatar: char.avatar },
                );
              }
            }
          }
        }
      }
      if (move.seat === 0) {
        setSelectedIds(new Set());
        setSelectedInterpKey(undefined);
        setHintCursor(0);
      }
    },
    [plugin, triggerVfx, showQuote],
  );

  // ===== PARALLEL AI WORKER TURN LOOP =====
  const currentSeat = plugin.getCurrentSeat(state);
  const isAiTurn =
    state.phase !== 'drawing' &&
    state.phase !== 'round_over' &&
    currentSeat > 0 &&
    !state.players[currentSeat]?.isHuman;

  useEffect(() => {
    if (!isAiTurn) {
      setThinkingSeat(null);
      return;
    }

    const gen = sessionGenRef.current;
    const seat = currentSeat;
    const aiCfg = state.players[seat]?.aiConfig;
    const depthN = aiCfg?.depthN ?? 3;
    const vision: VisionMode = aiCfg?.vision ?? 'none';

    setThinkingSeat(seat);
    const startTs = performance.now();

    aiClient
      .solve(state.gameId, state, seat, { depthN, vision })
      .then((res) => {
        if (gen !== sessionGenRef.current) return;
        const elapsed = performance.now() - startTs;
        const minVisualDelay = Math.max(0, 420 - elapsed);
        window.setTimeout(() => {
          if (gen !== sessionGenRef.current) return;
          setThinkingSeat(null);
          commitMove(res.move, res.stats);
        }, minVisualDelay);
      })
      .catch((err) => {
        if (String(err?.message).includes('AI_CANCELLED')) return;
        if (gen !== sessionGenRef.current) return;
        // Fallback legal move so game can never stall
        const legal = plugin.generateLegalMoves(state, seat);
        if (legal.length > 0) {
          setThinkingSeat(null);
          commitMove(legal[0]);
        }
      });
  }, [isAiTurn, currentSeat, state.turnCounter, state.phase, state.gameId, plugin, commitMove]);

  const canPassNow =
    state.phase === 'playing' &&
    currentSeat === 0 &&
    state.gameId !== 'bashifen' &&
    state.tableCombo !== null;

  const mustPassNow = useMemo(() => {
    if (!canPassNow) return false;
    const legal = plugin.generateLegalMoves(state, 0);
    return !legal.some((m) => m.type === 'play');
  }, [canPassNow, plugin, state]);

  // ===== HUMAN SELECTION VALIDATION & WILD INTERPRETER =====
  const selectedCards = useMemo(() => {
    const byId = new Map(state.hands[0].map((c) => [c.id, c]));
    return slots
      .flatMap((s) => s.cardIds)
      .filter((id) => selectedIds.has(id))
      .map((id) => byId.get(id))
      .filter((c): c is Card => Boolean(c));
  }, [state.hands, slots, selectedIds]);

  const humanValidation = useMemo((): {
    canPlay: boolean;
    statusText: string;
    statusTone: 'neutral' | 'valid' | 'invalid' | 'info';
    interpretations: ComboOptionChip[];
    chosenGuandanCombo?: GuandanCombo;
    chosenDdzCombo?: ReturnType<typeof analyzeDdzCombo>;
  } => {
    const isHumanTurnNow = currentSeat === 0;

    if (state.phase === 'drawing') {
      return {
        canPlay: false,
        statusText: state.pendingHumanDraw
          ? '点击手牌任意缝隙插入新牌（或拖动调整已有手牌）'
          : '逐张摸牌中 · 随时可自由拖拽理牌',
        statusTone: 'info',
        interpretations: [],
      };
    }

    if (state.phase === 'bidding' && state.gameId === 'doudizhu') {
      if (!isHumanTurnNow) {
        return {
          canPlay: false,
          statusText: `${state.players[state.currentTurnSeat]?.name ?? '对手'} 正在思考叫分…`,
          statusTone: 'info',
          interpretations: [],
        };
      }
      return {
        canPlay: false,
        statusText:
          state.highestBid > 0
            ? `轮到你叫地主（当前最高 ${state.highestBid} 分 · 可按 0/1/2/3 快速叫分）`
            : '轮到你叫地主（不叫 / 1分 / 2分 / 3分 · 可按 0/1/2/3）',
        statusTone: 'info',
        interpretations: [],
      };
    }

    if (state.phase === 'burying' && state.gameId === 'bashifen') {
      if (!isHumanTurnNow) {
        return { canPlay: false, statusText: `${state.players[state.bankerSeat].name} 正在思考扣底 8 张…`, statusTone: 'info', interpretations: [] };
      }
      const ok = selectedCards.length === 8;
      return {
        canPlay: ok,
        statusText: `庄家扣底：已选 ${selectedCards.length} / 8 张${ok ? ' · 可确认扣底' : ''}`,
        statusTone: ok ? 'valid' : 'info',
        interpretations: [],
      };
    }

    if (state.phase === 'tribute' && state.gameId === 'guandan') {
      const task = state.tributeTasks[0];
      if (!task || !isHumanTurnNow) {
        return { canPlay: false, statusText: '进贡 / 还贡阶段进行中…', statusTone: 'info', interpretations: [] };
      }
      const eligible =
        task.stage === 'tribute'
          ? getEligibleTributeCards(state.hands[0], state.currentLevel)
          : getEligibleReturnCards(state.hands[0], state.currentLevel);
      const eligibleIds = new Set(eligible.map((c) => c.id));
      const ok = selectedCards.length === 1 && eligibleIds.has(selectedCards[0].id);
      return {
        canPlay: ok,
        statusText:
          task.stage === 'tribute'
            ? ok
              ? '已选最大非红桃级牌 · 可确认进贡'
              : '请选择 1 张最大单牌（不含逢人配）进贡'
            : ok
              ? '已选合法还贡牌 · 可确认还贡'
              : '请选择 1 张 10 及以下（非级牌）的牌还贡',
        statusTone: ok ? 'valid' : 'info',
        interpretations: [],
      };
    }

    if (state.phase !== 'playing') {
      return { canPlay: false, statusText: '', statusTone: 'neutral', interpretations: [] };
    }

    if (selectedCards.length === 0) {
      if (!isHumanTurnNow) {
        return { canPlay: false, statusText: '', statusTone: 'neutral', interpretations: [] };
      }
      if (state.gameId === 'bashifen') {
        const isLead = state.currentTrick.length === 0;
        return {
          canPlay: false,
          statusText: isLead
            ? '轮到你首出本墩（单张 / 对子 / 拖拉机 / 甩牌）'
            : `轮到你跟牌（需出 ${state.currentTrick[0].cards.length} 张 · 首出：${state.currentTrick[0].analysis.label}）`,
          statusTone: 'info',
          interpretations: [],
        };
      }
      const free = state.tableCombo === null;
      return {
        canPlay: false,
        statusText: free
          ? '轮到你领出'
          : mustPassNow
            ? `没有牌能压过 ${state.tableCombo?.label} · 按 Enter / P 不出`
            : `轮到你出牌 · 需压过：${state.tableCombo?.label}`,
        statusTone: 'info',
        interpretations: [],
      };
    }

    // Validate selected cards per game
    if (state.gameId === 'guandan') {
      const allInterps = analyzeGuandanCombo(selectedCards, state.currentLevel);
      if (allInterps.length === 0) {
        return {
          canPlay: false,
          statusText: `已选 ${selectedCards.length} 张 · 暂未构成合法掼蛋牌型`,
          statusTone: 'invalid',
          interpretations: [],
        };
      }
      const chips: ComboOptionChip[] = allInterps.map((c) => ({
        key: c.interpretationKey,
        label: c.label,
        canBeat: canGuandanBeat(c, state.tableCombo),
      }));
      const chosen =
        allInterps.find((c) => c.interpretationKey === selectedInterpKey) ??
        allInterps.find((c) => canGuandanBeat(c, state.tableCombo)) ??
        allInterps[0];
      const beats = canGuandanBeat(chosen, state.tableCombo);
      return {
        canPlay: isHumanTurnNow && beats,
        statusText: beats
          ? `${chosen.label}${state.tableCombo ? ' · 可压制！' : ' · 合法出牌'}`
          : `${chosen.label} · 无法压过桌面 ${state.tableCombo?.label}`,
        statusTone: beats ? 'valid' : 'invalid',
        interpretations: chips,
        chosenGuandanCombo: chosen,
      };
    }

    if (state.gameId === 'doudizhu') {
      const combo = analyzeDdzCombo(selectedCards);
      if (!combo) {
        return {
          canPlay: false,
          statusText: `已选 ${selectedCards.length} 张 · 非合法斗地主牌型`,
          statusTone: 'invalid',
          interpretations: [],
        };
      }
      const beats = canDdzBeat(combo, state.tableCombo);
      return {
        canPlay: isHumanTurnNow && beats,
        statusText: beats ? `${combo.label} · 合法出牌` : `${combo.label} · 无法压过 ${state.tableCombo?.label}`,
        statusTone: beats ? 'valid' : 'invalid',
        interpretations: [],
        chosenDdzCombo: combo,
      };
    }

    // Bashifen validation
    const analysis = analyzeBashifenPlay(selectedCards, state.currentLevel, state.trumpSuit);
    if (state.currentTrick.length === 0) {
      if (!analysis.valid) {
        return {
          canPlay: false,
          statusText: '首出必须全部为同一门花色（或全部主牌）',
          statusTone: 'invalid',
          interpretations: [],
        };
      }
      return {
        canPlay: isHumanTurnNow,
        statusText: `${analysis.label} · 可首出`,
        statusTone: 'valid',
        interpretations: [],
      };
    } else {
      const check = isLegalBashifenFollow(
        selectedCards,
        state.hands[0],
        state.currentTrick[0].analysis,
        state.currentLevel,
        state.trumpSuit,
      );
      if (!check.legal) {
        return {
          canPlay: false,
          statusText: check.reason ?? '不符合跟牌规则',
          statusTone: 'invalid',
          interpretations: [],
        };
      }
      return {
        canPlay: isHumanTurnNow,
        statusText: `${analysis.label || '合法跟牌 / 垫牌'} · 可出牌`,
        statusTone: 'valid',
        interpretations: [],
      };
    }
  }, [state, currentSeat, selectedCards, selectedInterpKey, mustPassNow]);

  const handleHumanPlaySelected = useCallback(() => {
    if (!humanValidation.canPlay || state.phase !== 'playing') return;
    if (state.gameId === 'guandan' && humanValidation.chosenGuandanCombo) {
      commitMove({
        type: 'play',
        seat: 0,
        cards: selectedCards,
        meta: { combo: humanValidation.chosenGuandanCombo },
        label: humanValidation.chosenGuandanCombo.label,
      });
    } else if (state.gameId === 'doudizhu' && humanValidation.chosenDdzCombo) {
      commitMove({
        type: 'play',
        seat: 0,
        cards: selectedCards,
        meta: { combo: humanValidation.chosenDdzCombo },
        label: humanValidation.chosenDdzCombo.label,
      });
    } else if (state.gameId === 'bashifen') {
      const analysis = analyzeBashifenPlay(selectedCards, state.currentLevel, state.trumpSuit);
      commitMove({
        type: 'play',
        seat: 0,
        cards: selectedCards,
        meta: { analysis },
        label: analysis.label || '跟牌',
      });
    }
  }, [humanValidation, state, selectedCards, commitMove]);

  // Direct drag-up-to-table play!
  const handlePlayDirectCards = useCallback(
    (cards: Card[]): boolean => {
      if (state.phase !== 'playing' || currentSeat !== 0 || cards.length === 0) return false;
      if (state.gameId === 'guandan') {
        const combo = analyzeGuandanCombo(cards, state.currentLevel).find((c) => canGuandanBeat(c, state.tableCombo));
        if (!combo) return false;
        commitMove({ type: 'play', seat: 0, cards, meta: { combo }, label: combo.label });
        return true;
      }
      if (state.gameId === 'doudizhu') {
        const combo = analyzeDdzCombo(cards);
        if (!combo || !canDdzBeat(combo, state.tableCombo)) return false;
        commitMove({ type: 'play', seat: 0, cards, meta: { combo }, label: combo.label });
        return true;
      }
      // Bashifen
      if (state.currentTrick.length === 0) {
        const an = analyzeBashifenPlay(cards, state.currentLevel, state.trumpSuit);
        if (!an.valid) return false;
        commitMove({ type: 'play', seat: 0, cards, meta: { analysis: an }, label: an.label });
        return true;
      } else {
        const check = isLegalBashifenFollow(cards, state.hands[0], state.currentTrick[0].analysis, state.currentLevel, state.trumpSuit);
        if (!check.legal) return false;
        const an = analyzeBashifenPlay(cards, state.currentLevel, state.trumpSuit);
        commitMove({ type: 'play', seat: 0, cards, meta: { analysis: an }, label: an.label || '跟牌' });
        return true;
      }
    },
    [state, currentSeat, commitMove],
  );

  const handleHumanPass = useCallback(() => {
    if (state.phase !== 'playing' || currentSeat !== 0) return;
    commitMove({ type: 'pass', seat: 0, label: '不出' });
  }, [state.phase, currentSeat, commitMove]);

  const applyHintMove = useCallback((pick: GameMove, achievedDepth: number, rankIdx: number, total: number) => {
    displayedHint.current = { turn: state.turnCounter, value: { config: hintConfig, moveKey: getMoveKey(pick) } };
    const suffix = total > 1 && rankIdx > 0 ? ` · 备选${rankIdx}` : '';
    if (pick.type === 'bid') {
      setSelectedIds(new Set());
      setSelectedInterpKey(undefined);
      setHintSuggestion(`建议：${pick.label}（${achievedDepth}步${suffix}）`);
      soundEngine.playSelect(true);
      return;
    }
    if (pick.type === 'pass' || !pick.cards || pick.cards.length === 0) {
      setSelectedIds(new Set());
      setSelectedInterpKey(undefined);
      setHintSuggestion(`建议：不出（${achievedDepth}步${suffix}）`);
      soundEngine.playPass();
      return;
    }
    setSelectedIds(new Set(pick.cards.map((c) => c.id)));
    const maybeCombo = pick.meta?.combo as { interpretationKey?: string } | undefined;
    if (maybeCombo?.interpretationKey) {
      setSelectedInterpKey(maybeCombo.interpretationKey);
    }
    setHintSuggestion(`建议：${pick.label}（${achievedDepth}步${suffix}）`);
    soundEngine.playSelect(true);
  }, [state.turnCounter, hintConfig]);

  const handleHint = useCallback(() => {
    if (currentSeat !== 0 || hintLoading) return;
    const legalMoves = plugin.generateLegalMoves(state, 0);
    if (legalMoves.length === 0) {
      soundEngine.playPass();
      return;
    }

    const cacheKey = `${state.gameId}|${state.phase}|${state.turnCounter}|${hintConfig.depthN}|${hintConfig.vision}`;
    if (hintCacheRef.current && hintCacheRef.current.key === cacheKey) {
      const { rankedMoves, achievedDepth } = hintCacheRef.current;
      const idx = hintCursor % rankedMoves.length;
      setHintCursor((c) => c + 1);
      applyHintMove(rankedMoves[idx], achievedDepth, idx, rankedMoves.length);
      return;
    }

    const gen = sessionGenRef.current;
    const request = ++hintGeneration.current;
    setHintLoading(true);
    setHintSuggestion(`正在推演 ${hintConfig.depthN} 步…`);

    aiClient
      .solve(state.gameId, state, 0, {
        depthN: hintConfig.depthN,
        vision: hintConfig.vision,
      })
      .then((res) => {
        if (gen !== sessionGenRef.current || request !== hintGeneration.current) return;
        setHintLoading(false);

        const ranked = res.suggestedMoves;
        hintCacheRef.current = {
          key: cacheKey,
          rankedMoves: ranked,
          achievedDepth: res.stats.achievedDepth,
        };
        setHintCursor(1);
        applyHintMove(ranked[0], res.stats.achievedDepth, 0, ranked.length);
      })
      .catch((err) => {
        if (gen !== sessionGenRef.current || request !== hintGeneration.current) return;
        setHintLoading(false);
        if (String(err?.message).includes('AI_CANCELLED')) return;
        const fallback = legalMoves.slice();
        if (fallback.length > 0) {
          fallback.sort((a, b) => plugin.scoreMoveForOrdering(state, b) - plugin.scoreMoveForOrdering(state, a));
          applyHintMove(fallback[0], 1, 0, fallback.length);
        } else {
          setHintSuggestion('建议：不出');
          soundEngine.playPass();
        }
      });
  }, [currentSeat, hintLoading, plugin, state, hintConfig, hintCursor, applyHintMove]);

  const handleSortByRank = useCallback(() => {
    const sorted =
      state.gameId === 'guandan'
        ? sortGuandanHand(state.hands[0], state.currentLevel, 'rank')
        : state.gameId === 'doudizhu'
          ? sortDdzHand(state.hands[0], 'rank')
          : sortBashifenHand(state.hands[0], state.currentLevel, state.trumpSuit);
    setSlots(sorted.map((c) => ({ id: `s-${c.id}`, cardIds: [c.id] })));
    soundEngine.playSlot();
  }, [state]);

  const handleSortBySuit = useCallback(() => {
    const sorted =
      state.gameId === 'guandan'
        ? sortGuandanHand(state.hands[0], state.currentLevel, 'suit')
        : state.gameId === 'doudizhu'
          ? sortDdzHand(state.hands[0], 'suit')
          : sortBashifenHand(state.hands[0], state.currentLevel, state.trumpSuit);
    setSlots(sorted.map((c) => ({ id: `s-${c.id}`, cardIds: [c.id] })));
    soundEngine.playSlot();
  }, [state]);

  // Bashifen human trump declaration during drawing
  const bashifenHumanDeclarations = useMemo(() => {
    if (state.gameId !== 'bashifen' || state.phase !== 'drawing') return [];
    return getAvailableDeclarations(state.hands[0], 0, state.currentLevel, state.declaration);
  }, [state]);

  const handleBashifenDeclare = (decl: BashifenDeclaration) => {
    if (state.gameId !== 'bashifen') return;
    soundEngine.playChime();
    const suitName = decl.suit === 'joker' ? '无主' : SUIT_NAMES_ZH[decl.suit];
    triggerVfx(state.declaration ? '反主成功！' : '亮主成功！', 'gold', `主花色：${suitName}`);
    setState((prev) => (prev.gameId === 'bashifen' ? applyBashifenDeclaration(prev, decl) : prev));
  };

  // Special Phase Action Bar (Dou Dizhu Bidding / Bashifen Burying / Guandan Tribute — all with N-step AI Hint!)
  const specialActionBar = useMemo(() => {
    if (state.gameId === 'doudizhu' && state.phase === 'bidding' && currentSeat === 0) {
      return (
        <div className="flex items-center gap-1.5 md:gap-2 flex-wrap justify-center">
          <button
            type="button"
            disabled={hintLoading}
            onClick={handleHint}
            className="flex items-center gap-1.5 px-3 py-1.5 md:py-2 rounded-xl bg-indigo-900/80 hover:bg-indigo-800 border border-indigo-300/40 text-indigo-100 text-xs font-bold cursor-pointer disabled:opacity-75 whitespace-nowrap"
          >
            {hintLoading ? <Loader2 className="w-3.5 h-3.5 text-amber-300 animate-spin" /> : <Lightbulb className="w-3.5 h-3.5 text-amber-300" />}
            {hintLoading ? '推演叫分中…' : `AI 建议 (N=${hintConfig.depthN})`}
          </button>
          {hintSuggestion && (
            <div className="px-2.5 py-1 rounded-full bg-indigo-950/85 border border-indigo-300/40 text-amber-200 text-[11px] font-bold whitespace-nowrap">
              {hintSuggestion}
            </div>
          )}
          <button
            type="button"
            onClick={() => commitMove({ type: 'bid', seat: 0, meta: { bid: 0 }, label: '不叫' })}
            className="px-3.5 py-1.5 md:py-2 rounded-xl bg-slate-800/85 hover:bg-slate-700 border border-slate-400/35 text-slate-100 text-xs font-bold cursor-pointer whitespace-nowrap"
          >
            不叫<span className="hidden lg:inline"> (0)</span>
          </button>
          {[1, 2, 3].map((b) => {
            const disabled = b <= state.highestBid;
            return (
              <button
                key={b}
                type="button"
                disabled={disabled}
                onClick={() => commitMove({ type: 'bid', seat: 0, meta: { bid: b }, label: `叫 ${b} 分` })}
                className={`px-3.5 py-1.5 md:py-2 rounded-xl text-xs font-black transition whitespace-nowrap ${
                  disabled
                    ? 'bg-slate-800/45 text-slate-500 border border-white/10 cursor-not-allowed'
                    : b === 3
                      ? 'bg-gradient-to-r from-amber-300 via-amber-400 to-rose-400 text-slate-950 shadow-lg cursor-pointer hover:brightness-110'
                      : 'bg-amber-400/25 hover:bg-amber-400/40 border border-amber-300/60 text-amber-100 cursor-pointer'
                }`}
              >
                {b} 分<span className="hidden lg:inline"> ({b})</span>
              </button>
            );
          })}
        </div>
      );
    }

    if (state.gameId === 'bashifen' && state.phase === 'burying' && state.bankerSeat === 0) {
      return (
        <div className="flex items-center gap-2 flex-wrap justify-center">
          <button
            type="button"
            disabled={hintLoading}
            onClick={handleHint}
            className="flex items-center gap-1.5 px-3.5 py-1.5 md:py-2 rounded-xl bg-indigo-900/80 hover:bg-indigo-800 border border-indigo-300/40 text-indigo-100 text-xs font-bold cursor-pointer disabled:opacity-75 whitespace-nowrap"
          >
            {hintLoading ? <Loader2 className="w-3.5 h-3.5 text-amber-300 animate-spin" /> : <Lightbulb className="w-3.5 h-3.5 text-amber-300" />}
            {hintLoading ? '推演选底中…' : `AI 推荐扣底 (N=${hintConfig.depthN})`}
          </button>
          {hintSuggestion && (
            <div className="px-2.5 py-1 rounded-full bg-indigo-950/85 border border-indigo-300/40 text-amber-200 text-[11px] font-bold whitespace-nowrap">
              {hintSuggestion}
            </div>
          )}
          <button
            type="button"
            disabled={selectedCards.length !== 8}
            onClick={() =>
              commitMove({ type: 'bury', seat: 0, cards: selectedCards, label: '扣底 8 张' })
            }
            className={`px-5 py-1.5 md:py-2 rounded-xl text-xs font-black transition whitespace-nowrap ${
              selectedCards.length === 8
                ? 'bg-gradient-to-r from-amber-400 to-rose-400 text-slate-950 shadow-lg cursor-pointer'
                : 'bg-slate-800/50 text-slate-500 border border-white/10 cursor-not-allowed'
            }`}
          >
            确认扣底 ({selectedCards.length}/8)
          </button>
        </div>
      );
    }

    if (state.gameId === 'guandan' && state.phase === 'tribute' && currentSeat === 0) {
      const task = state.tributeTasks[0];
      if (!task) return null;
      return (
        <div className="flex items-center gap-2 flex-wrap justify-center">
          <button
            type="button"
            disabled={hintLoading}
            onClick={handleHint}
            className="flex items-center gap-1.5 px-3.5 py-1.5 md:py-2 rounded-xl bg-indigo-900/80 hover:bg-indigo-800 border border-indigo-300/40 text-indigo-100 text-xs font-bold cursor-pointer disabled:opacity-75 whitespace-nowrap"
          >
            {hintLoading ? <Loader2 className="w-3.5 h-3.5 text-amber-300 animate-spin" /> : <Lightbulb className="w-3.5 h-3.5 text-amber-300" />}
            {hintLoading ? '推演中…' : `AI 提示${task.stage === 'tribute' ? '进贡' : '还贡'} (N=${hintConfig.depthN})`}
          </button>
          {hintSuggestion && (
            <div className="px-2.5 py-1 rounded-full bg-indigo-950/85 border border-indigo-300/40 text-amber-200 text-[11px] font-bold whitespace-nowrap">
              {hintSuggestion}
            </div>
          )}
          <button
            type="button"
            disabled={!humanValidation.canPlay}
            onClick={() =>
              commitMove({
                type: task.stage === 'tribute' ? 'tribute' : 'return_tribute',
                seat: 0,
                cards: selectedCards,
                label: task.stage === 'tribute' ? '进贡' : '还贡',
              })
            }
            className={`px-5 py-1.5 md:py-2 rounded-xl text-xs font-black transition whitespace-nowrap ${
              humanValidation.canPlay
                ? 'bg-gradient-to-r from-amber-400 to-rose-400 text-slate-950 shadow-lg cursor-pointer'
                : 'bg-slate-800/50 text-slate-500 border border-white/10 cursor-not-allowed'
            }`}
          >
            {task.stage === 'tribute' ? '确认进贡' : '确认还贡'}
          </button>
        </div>
      );
    }

    return null;
  }, [state, currentSeat, selectedCards, humanValidation.canPlay, commitMove, hintLoading, handleHint, hintConfig.depthN, hintSuggestion]);

  // Helper: seat role tag for SeatPanel
  const getSeatRole = (seat: number): { tag?: string; tone?: 'gold' | 'teal' | 'rose' | 'violet' } => {
    if (state.gameId === 'guandan') {
      const finishIdx = state.finishOrder.indexOf(seat);
      if (finishIdx === 0) return { tag: '头游', tone: 'gold' };
      if (finishIdx === 1) return { tag: '二游', tone: 'teal' };
      if (finishIdx === 2) return { tag: '三游', tone: 'violet' };
      if (seat === 2) return { tag: '搭档', tone: 'teal' };
      return { tag: '对手', tone: 'rose' };
    }
    if (state.gameId === 'doudizhu') {
      if (state.landlordSeat === null) return {};
      return seat === state.landlordSeat
        ? { tag: '地主', tone: 'gold' }
        : { tag: '农民', tone: 'teal' };
    }
    // Bashifen
    if (seat === state.bankerSeat) return { tag: '庄家', tone: 'gold' };
    if (seat === 2) return { tag: '搭档', tone: 'teal' };
    return { tag: seat % 2 === state.bankerSeat % 2 ? '庄方' : '闲家', tone: seat % 2 === 0 ? 'teal' : 'rose' };
  };

  // Render played cards in front of each seat
  const renderSeatPlayedCards = (seat: number) => {
    if (state.phase === 'drawing') return null;

    if (state.gameId === 'doudizhu' && state.phase === 'bidding') {
      const b = state.bidsBySeat?.[seat];
      if (b === null || b === undefined) return null;
      return (
        <div
          className={`px-3 md:px-4 py-1 md:py-1.5 rounded-full border font-serif-jp font-black text-xs md:text-sm tracking-wider animate-card-play whitespace-nowrap shadow-lg ${
            b === 0
              ? 'salon-glass border-white/20 text-slate-300'
              : 'bg-gradient-to-r from-amber-300 to-yellow-400 border-amber-100 text-[#1b1003]'
          }`}
        >
          {b === 0 ? '不叫' : `叫 ${b} 分`}
        </div>
      );
    }

    if (state.gameId === 'bashifen') {
      const lp = state.lastPlayBySeat[seat];
      if (!lp) return null;
      const overlapClass = playedCardSize === 'xs' ? (lp.cards.length >= 5 ? '-space-x-7' : '-space-x-5') : '-space-x-6';
      return (
        <div className="flex flex-col items-center gap-0.5 md:gap-1 animate-card-play">
          <div className={`flex ${overlapClass}`}>
            {lp.cards.map((c, idx) => (
              <div key={c.id} style={{ transform: `rotate(${(idx - (lp.cards.length - 1) / 2) * 2.2}deg)` }}>
                <PlayingCard card={c} size={playedCardSize} badges={getCardBadges(c)} />
              </div>
            ))}
          </div>
          <span
            className={`px-2 py-0.5 rounded-full text-[9px] md:text-[10px] font-bold shadow ${
              lp.isRuff
                ? 'bg-teal-500/30 border border-teal-300/60 text-teal-100'
                : 'bg-slate-950/75 border border-white/15 text-amber-100/90'
            }`}
          >
            {lp.label}
          </span>
        </div>
      );
    }

    const lp = state.lastPlayBySeat[seat];
    if (!lp) return null;
    if (lp.type === 'pass') {
      return (
        <div className="px-2.5 md:px-4 py-0.5 md:py-1.5 rounded-full salon-glass border-white/20 text-slate-200 font-serif-jp font-bold text-xs md:text-sm tracking-widest animate-card-play whitespace-nowrap">
          {lp.label}
        </div>
      );
    }

    const cards = lp.combo?.cards ?? [];
    const overlapClass =
      playedCardSize === 'xs'
        ? cards.length >= 6
          ? '-space-x-8'
          : cards.length >= 4
            ? '-space-x-6'
            : '-space-x-5'
        : '-space-x-6';
    return (
      <div className="flex flex-col items-center gap-0.5 md:gap-1 animate-card-play">
        <div className={`flex ${overlapClass}`}>
          {cards.map((c, idx) => (
            <div key={c.id} style={{ transform: `rotate(${(idx - (cards.length - 1) / 2) * 1.8}deg)` }}>
              <PlayingCard card={c} size={playedCardSize} badges={getCardBadges(c)} />
            </div>
          ))}
        </div>
        <span className="px-2 md:px-2.5 py-0.5 rounded-full bg-slate-950/75 border border-amber-300/35 text-amber-200 text-[9px] md:text-[10px] font-bold shadow whitespace-nowrap">
          {lp.label}
        </span>
      </div>
    );
  };

  const playerNamesMap = useMemo(() => {
    const m: Record<number, string> = {};
    for (const p of state.players) m[p.seat] = p.name;
    return m;
  }, [state.players]);

  const humanProfile = CHARACTERS.player;
  const is4Player = state.players.length === 4;
  const topSeatPlayer = is4Player ? state.players[2] : null;
  const rightSeatPlayer = state.players[1];
  const leftSeatPlayer = is4Player ? state.players[3] : state.players[2];

  const editingAiPlayer = editingAiSeat !== null ? state.players[editingAiSeat] : null;

  const updateLiveAiConfig = (seatIndexInState: number, patch: Partial<AISeatConfig>) => {
    onUpdateConfig({
      ...config,
      aiConfigs: config.aiConfigs.map((a) => (a.seatIndex === seatIndexInState ? { ...a, ...patch } : a)),
    });
  };

  return (
    <div className="relative w-full h-full overflow-hidden flex flex-col">
      {/* Salon Ambient Backdrop */}
      <img
        src={assetUrl('assets/bg-salon.jpg')}
        alt="salon"
        className="fixed inset-0 w-full h-full object-cover opacity-35 pointer-events-none"
      />
      <div className="fixed inset-0 bg-[#0b1020]/75 pointer-events-none" />

      {/* ===== TOP HUD BAR ===== */}
      <header
        className={`relative z-30 ${
          vp.isCompactHeight
            ? 'h-9 px-2 gap-1.5'
            : vp.width < 460
              ? 'h-10 px-1.5 gap-1'
              : 'h-11 md:h-13 px-2 md:px-4 gap-1.5 md:gap-2'
        } flex items-center justify-between border-b border-amber-300/20 shrink-0`}
      >
        {/* Separate frosted background layer so backdrop-filter never traps fixed popovers inside header */}
        <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-md -z-10 pointer-events-none" />
        {/* Left: Back + Game Title + Scoreboard */}
        <div className={`flex items-center min-w-0 shrink-0 ${vp.width < 460 ? 'gap-1' : 'gap-1.5 md:gap-2'}`}>
          <button
            type="button"
            aria-label="返回大厅"
            onClick={() => {
              aiClient.cancelAll();
              onBackToLobby();
            }}
            className={`flex items-center gap-1 rounded-xl bg-white/8 hover:bg-white/15 border border-white/15 text-slate-200 text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
              vp.width < 460 ? 'p-1.5' : 'px-2 md:px-2.5 py-1'
            }`}
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {vp.width >= 1200 && <span>大厅</span>}
          </button>

          {vp.width >= 460 && (
            <div className="flex items-center gap-1.5 px-2 lg:px-3 py-1 rounded-xl bg-amber-400/15 border border-amber-300/40 whitespace-nowrap shrink-0">
              <span className="font-serif-jp font-black text-xs lg:text-sm text-amber-200">{plugin.nameZh}</span>
              {vp.width >= 1200 && (
                <>
                  <span className="text-white/25">|</span>
                  <span className="text-xs text-amber-100/90 font-semibold">第{state.roundNumber}局</span>
                </>
              )}
            </div>
          )}

          {/* Game-specific Live Scoreboard Pill */}
          {state.gameId === 'guandan' && (
            <div
              className={`flex items-center rounded-xl bg-slate-900/80 border border-white/15 whitespace-nowrap shrink-0 ${
                vp.width < 460 ? 'gap-1 px-1.5 py-1 text-[10px]' : 'gap-1.5 lg:gap-3 px-2 lg:px-3.5 py-1 text-[11px] lg:text-xs'
              }`}
            >
              {vp.width < 460 && <span className="font-serif-jp font-black text-amber-200">掼蛋</span>}
              <span className="text-teal-300 font-bold">
                {vp.width >= 1200 && <span>我方打 </span>}{RANK_LABELS[state.teamLevels[0]]}
              </span>
              <span className="text-slate-500">:</span>
              <span className="text-rose-300 font-bold">
                {vp.width >= 1200 && <span>敌方打 </span>}{RANK_LABELS[state.teamLevels[1]]}
              </span>
              <span className="text-white/20">|</span>
              <span className="text-amber-300 font-black flex items-center gap-0.5">
                {vp.width >= 1200 && <Sparkles className="w-3 h-3" />}
                {vp.width >= 1200 && <span>当前级牌：</span>}♥{RANK_LABELS[state.currentLevel]}
                {state.currentLevel === 14 && (
                  <span className="ml-1 px-1.5 py-0 rounded bg-rose-500/30 border border-rose-400/50 text-rose-100 text-[10px]">
                    打A {(state.aceAttempts?.[state.bankerTeam] ?? 0) + 1}/3
                  </span>
                )}
              </span>
              {state.phase === 'drawing' && state.starterCard && vp.width >= 1200 && (
                <>
                  <span className="text-white/20">|</span>
                  <span className="text-sky-200 font-bold">
                    先手：{state.starterCard.suit === 'joker' ? RANK_LABELS[state.starterCard.rank] : `${SUIT_SYMBOLS[state.starterCard.suit]}${RANK_LABELS[state.starterCard.rank]}`}
                  </span>
                </>
              )}
            </div>
          )}

          {state.gameId === 'doudizhu' && (
            <div
              className={`flex items-center rounded-xl bg-slate-900/80 border border-white/15 whitespace-nowrap shrink-0 ${
                vp.width < 460 ? 'gap-1 px-1.5 py-1 text-[10px]' : 'gap-1.5 md:gap-2 px-2 md:px-2.5 py-1 text-[11px] md:text-xs'
              }`}
            >
              {state.landlordSeat !== null ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gradient-to-r from-amber-300 to-yellow-400 text-[#1b1003] font-black shadow">
                  <Crown className="w-3 h-3" />
                  地主：{state.players[state.landlordSeat].name}
                </span>
              ) : state.phase === 'bidding' ? (
                <span className="text-amber-300 font-black">
                  叫地主中{state.highestBid > 0 ? ` · ${state.highestBid}分` : ''}
                </span>
              ) : state.rolePref === 'bid' ? (
                <span className="text-amber-300 font-bold">叫地主模式</span>
              ) : (
                <span className="text-amber-300 font-bold">
                  地主牌
                  {state.landlordCard.suit === 'joker'
                    ? RANK_LABELS[state.landlordCard.rank]
                    : `${SUIT_SYMBOLS[state.landlordCard.suit]}${RANK_LABELS[state.landlordCard.rank]}`}
                </span>
              )}
              {vp.width >= 1024 && (
                <>
                  <span className="text-white/20">|</span>
                  <div className="flex items-center gap-1">
                    <span className="text-slate-400">底牌:</span>
                    {state.bottomCardsRevealed ? (
                      state.bottomCards.map((c) => (
                        <span
                          key={c.id}
                          className="px-1 py-0.5 rounded bg-[#fffdf8] text-slate-900 font-black text-[10px] leading-none"
                        >
                          {c.suit === 'joker' ? RANK_LABELS[c.rank] : `${SUIT_SYMBOLS[c.suit]}${RANK_LABELS[c.rank]}`}
                        </span>
                      ))
                    ) : (
                      <span className="text-sky-200/85 font-semibold text-[11px]">待亮底</span>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {state.gameId === 'bashifen' && (
            <div
              className={`flex items-center rounded-xl bg-slate-900/80 border border-white/15 whitespace-nowrap shrink-0 ${
                vp.width < 460 ? 'gap-1 px-1.5 py-1 text-[10px]' : 'gap-1.5 md:gap-3 px-2 md:px-3.5 py-1 text-[11px] md:text-xs'
              }`}
            >
              {vp.width >= 640 && (
                <>
                  <span className="text-teal-300 font-bold">我方{RANK_LABELS[state.teamLevels[0]]}</span>
                  <span className="text-rose-300 font-bold">敌方{RANK_LABELS[state.teamLevels[1]]}</span>
                  <span className="text-white/20">|</span>
                </>
              )}
              <span className="text-amber-300 font-black">
                {state.trumpSuit ? (state.trumpSuit === 'joker' ? '无主' : `${SUIT_SYMBOLS[state.trumpSuit]}`) : '待亮'}·打{RANK_LABELS[state.currentLevel]}
              </span>
              <span className="text-white/20">|</span>
              <span className="text-amber-100 font-bold">
                <strong className="text-amber-300">{state.defenderPoints}</strong>/80分
              </span>
            </div>
          )}
        </div>

        {/* Right Utility Controls */}
        <div className={`flex items-center shrink-0 ${vp.width < 460 ? 'gap-1' : 'gap-1 md:gap-1.5'}`}>
          {vp.isMobileDevice && (
            <button
              type="button"
              onClick={vp.toggleOrientation}
              aria-label={vp.isLandscape ? '切换竖屏' : '切换横屏'}
              title={vp.isLandscape ? '切换为竖屏布局' : '切换为横屏布局（推荐）'}
              className={`flex items-center gap-0.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-300/55 text-sky-100 font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
                vp.width < 460 ? 'px-1.5 py-1 text-[10px]' : 'px-2 py-1 text-[11px]'
              }`}
            >
              <RotateCw className="w-3 h-3 text-sky-300" />
              <span>{vp.isLandscape ? '竖屏' : '横屏'}</span>
            </button>
          )}
          {state.gameId === 'bashifen' && state.lastCompletedTrick && vp.width >= 640 && (
            <button
              type="button"
              onClick={() => setShowLastTrick((v) => !v)}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/15 text-slate-200 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <History className="w-3.5 h-3.5 text-amber-300" />
              上一墩
            </button>
          )}

          {vp.width >= 640 && (
            <div>
              <HintConfigControl
                hintConfig={hintConfig}
                onChange={updateHintConfig}
                placement="down"
                compact
              />
            </div>
          )}

          <button
            type="button"
            title="记牌器"
            onClick={() =>
              setCounterModal((c) =>
                c.open && c.tab === 'counter' ? { ...c, open: false } : { open: true, tab: 'counter' },
              )
            }
            className={`flex items-center gap-1 rounded-xl border text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
              vp.width < 460 ? 'p-1.5' : 'px-2 lg:px-2.5 py-1.5'
            } ${
              counterModal.open && counterModal.tab === 'counter'
                ? 'bg-amber-400/25 border-amber-300/65 text-amber-100'
                : 'bg-white/8 hover:bg-white/15 border-white/15 text-slate-200'
            }`}
          >
            <Calculator className="w-3.5 h-3.5 text-amber-300" />
            {vp.width >= 1200 && <span>记牌器</span>}
          </button>

          <button
            type="button"
            title="AI 推演面板"
            onClick={() =>
              setCounterModal((c) =>
                c.open && c.tab === 'telemetry' ? { ...c, open: false } : { open: true, tab: 'telemetry' },
              )
            }
            className={`flex items-center gap-1 rounded-xl border text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
              vp.width < 460 ? 'p-1.5' : 'px-2 lg:px-2.5 py-1.5'
            } ${
              counterModal.open && counterModal.tab === 'telemetry'
                ? 'bg-amber-400/25 border-amber-300/65 text-amber-100'
                : 'bg-white/8 hover:bg-white/15 border-white/15 text-slate-200'
            }`}
          >
            <Brain className="w-3.5 h-3.5 text-sky-300" />
            {vp.width >= 1200 && <span>AI推演</span>}
          </button>

          {vp.width >= 640 && (
            <button
              type="button"
              title="元素图鉴"
              onClick={onOpenGallery}
              className="flex items-center gap-1 px-2 lg:px-2.5 py-1.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/15 text-pink-100 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5 text-pink-300" />
              {vp.width >= 1200 && <span>图鉴</span>}
            </button>
          )}

          {vp.width >= 640 && (
            <button
              type="button"
              title="规则说明"
              onClick={onOpenRules}
              className="flex items-center gap-1 px-2 lg:px-2.5 py-1.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/15 text-slate-200 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <BookOpen className="w-3.5 h-3.5 text-amber-300" />
              {vp.width >= 1200 && <span>规则</span>}
            </button>
          )}

          <button
            type="button"
            onClick={() => startNewRound()}
            title="重新洗牌开局"
            className="p-1.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/15 text-slate-200 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5 md:w-4 md:h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !voiceEnabled;
              setVoiceEnabled(next);
              voicePack.setEnabled(next);
            }}
            title={voiceEnabled ? '关闭语音包' : '开启语音包'}
            className={`flex items-center gap-1 rounded-xl border text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0 ${
              vp.width < 460 ? 'p-1.5' : 'px-2 py-1.5'
            } ${
              voiceEnabled
                ? 'bg-rose-500/18 border-rose-300/45 text-rose-100'
                : 'bg-white/8 border-white/15 text-slate-400'
            }`}
          >
            {voiceEnabled ? <Mic className="w-3.5 h-3.5 text-rose-300" /> : <MicOff className="w-3.5 h-3.5" />}
            {vp.width >= 1200 && <span>语音包</span>}
          </button>

          {vp.width >= 640 && (
            <button
              type="button"
              onClick={onToggleBgm}
              title={bgmOn ? '关闭背景乐' : '开启背景乐'}
              className={`p-1.5 rounded-xl border transition cursor-pointer shrink-0 ${
                bgmOn
                  ? 'bg-sky-500/20 border-sky-300/50 text-sky-200'
                  : 'bg-white/8 hover:bg-white/15 border-white/15 text-slate-400'
              }`}
            >
              <Music className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            title={muted ? '开启音效' : '静音'}
            onClick={onToggleMute}
            className="p-1.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/15 text-amber-200 cursor-pointer shrink-0"
          >
            {muted ? <VolumeX className="w-3.5 h-3.5 md:w-4 md:h-4 text-slate-400" /> : <Volume2 className="w-3.5 h-3.5 md:w-4 md:h-4" />}
          </button>
        </div>
      </header>

      {/* ===== MAIN RESPONSIVE TABLETOP ARENA ===== */}
      <main
        className={`relative z-10 flex-1 flex flex-col justify-between overflow-hidden ${
          vp.isCompactHeight ? 'p-1 pb-0.5' : 'p-1.5 md:p-3 pb-1'
        }`}
      >
        {/* Felt Arena Container */}
        <div
          className={`relative flex-1 salon-table-felt overflow-hidden flex flex-col justify-between ${
            vp.isCompactHeight
              ? 'rounded-[16px] px-2.5 py-1'
              : 'rounded-[20px] md:rounded-[32px] px-2 py-2 md:px-5 md:py-3'
          }`}
        >
          {/* Subtle Center Crest Watermark */}
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-[0.075]">
            <div
              className={`${
                vp.isCompactHeight
                  ? 'w-[120px] h-[120px]'
                  : 'w-[200px] h-[200px] md:w-[330px] md:h-[330px]'
              } rounded-full border border-amber-300/60 flex items-center justify-center`}
            >
              <SalonEmblem
                className={
                  vp.isCompactHeight
                    ? 'w-[76px] h-[76px]'
                    : 'w-[130px] h-[130px] md:w-[210px] md:h-[210px]'
                }
              />
            </div>
          </div>

          {/* Physical Flying Card Back during AI 1-by-1 Dealing */}
          {state.phase === 'drawing' && flyingDeal && (
            <div
              key={flyingDeal.id}
              className={`absolute top-1/2 left-1/2 pointer-events-none z-40 ${
                flyingDeal.pos === 'north'
                  ? 'animate-fly-north'
                  : flyingDeal.pos === 'east'
                    ? 'animate-fly-east'
                    : 'animate-fly-west'
              }`}
            >
              <CardBack size="sm" />
            </div>
          )}

          {/* TOP ROW: North Seat (4p games) or Status Pill (3p Dou Dizhu) */}
          <div
            className={`relative z-20 flex flex-col items-center justify-start shrink-0 ${
              vp.isCompactHeight ? 'h-[34px]' : 'min-h-[82px]'
            }`}
          >
            {vp.isCompactHeight && (
              <>
                <div className="absolute top-0 left-0 z-30">
                  <SeatPanel
                    player={leftSeatPlayer}
                    cardCount={state.hands[leftSeatPlayer.seat].length}
                    isActiveTurn={currentSeat === leftSeatPlayer.seat}
                    isThinking={thinkingSeat === leftSeatPlayer.seat}
                    roleTag={getSeatRole(leftSeatPlayer.seat).tag}
                    roleTone={getSeatRole(leftSeatPlayer.seat).tone}
                    quote={quotesBySeat[leftSeatPlayer.seat]}
                    layout="left"
                    compact
                    onEditAI={(s) => setEditingAiSeat(s)}
                  />
                </div>
                <div className="absolute top-0 right-0 z-30">
                  <SeatPanel
                    player={rightSeatPlayer}
                    cardCount={state.hands[rightSeatPlayer.seat].length}
                    isActiveTurn={currentSeat === rightSeatPlayer.seat}
                    isThinking={thinkingSeat === rightSeatPlayer.seat}
                    roleTag={getSeatRole(rightSeatPlayer.seat).tag}
                    roleTone={getSeatRole(rightSeatPlayer.seat).tone}
                    quote={quotesBySeat[rightSeatPlayer.seat]}
                    layout="right"
                    compact
                    onEditAI={(s) => setEditingAiSeat(s)}
                  />
                </div>
              </>
            )}

            {topSeatPlayer ? (
              <SeatPanel
                player={topSeatPlayer}
                cardCount={state.hands[topSeatPlayer.seat].length}
                isActiveTurn={currentSeat === topSeatPlayer.seat}
                isThinking={thinkingSeat === topSeatPlayer.seat}
                roleTag={getSeatRole(topSeatPlayer.seat).tag}
                roleTone={getSeatRole(topSeatPlayer.seat).tone}
                quote={quotesBySeat[topSeatPlayer.seat]}
                layout="top"
                compact={vp.isCompactHeight}
                onEditAI={(s) => setEditingAiSeat(s)}
              />
            ) : (
              <div className="px-5 py-1.5 rounded-full salon-glass border-amber-300/30 text-xs text-amber-200 font-semibold tracking-wider">
                斗地主 · 三人局 · 农民互为搭档（可开启队友视野）
              </div>
            )}

            {/* North Seat Played Cards (portrait & desktop; in compact landscape rendered in center stage so West/East never clip!) */}
            {topSeatPlayer && !vp.isCompactHeight && (
              <div className="mt-2 min-h-[36px] flex items-center justify-center">
                {renderSeatPlayedCards(topSeatPlayer.seat)}
              </div>
            )}
          </div>

          {/* MIDDLE ROW: West Seat + Center Play/Draw Stage + East Seat */}
          <div
            className={`relative z-20 flex-1 flex items-center justify-between ${
              vp.isCompactHeight
                ? 'gap-2 mt-0 mb-0 min-h-0'
                : 'gap-1.5 md:gap-4 -mt-3 md:-mt-5 mb-1 md:mb-2'
            }`}
          >
            {/* LEFT (West) Seat + its Play Zone */}
            <div
              className={`flex ${
                vp.isCompactHeight
                  ? 'flex-row items-center gap-2 self-center'
                  : 'flex-col md:flex-row items-start md:items-center gap-1.5 md:gap-5 self-start md:self-center mt-1 md:-mt-16'
              } shrink-0`}
            >
              {!vp.isCompactHeight && (
                <SeatPanel
                  player={leftSeatPlayer}
                  cardCount={state.hands[leftSeatPlayer.seat].length}
                  isActiveTurn={currentSeat === leftSeatPlayer.seat}
                  isThinking={thinkingSeat === leftSeatPlayer.seat}
                  roleTag={getSeatRole(leftSeatPlayer.seat).tag}
                  roleTone={getSeatRole(leftSeatPlayer.seat).tone}
                  quote={quotesBySeat[leftSeatPlayer.seat]}
                  layout="left"
                  onEditAI={(s) => setEditingAiSeat(s)}
                />
              )}
              <div className="min-w-[60px] md:min-w-[140px] flex items-center justify-start">
                {renderSeatPlayedCards(leftSeatPlayer.seat)}
              </div>
            </div>

            {/* CENTER FOCAL STAGE: 3D Draw Pile during drawing OR Event Banner / South Play Zone during play */}
            <div
              className={`flex-1 flex flex-col items-center justify-center min-w-0 ${
                vp.isCompactHeight ? 'min-h-0' : 'min-h-[110px] md:min-h-[160px]'
              }`}
            >
              {state.phase === 'drawing' ? (
                <DrawPileArea
                  remainingInPile={state.drawPile.length}
                  totalPerPlayer={plugin.handSize}
                  humanCount={state.hands[0].length}
                  isHumanDrawTurn={state.drawTurnSeat === 0}
                  pendingDraw={state.pendingHumanDraw}
                  pendingBadges={state.pendingHumanDraw ? getCardBadges(state.pendingHumanDraw) : undefined}
                  autoFlipOn={autoFlipOn}
                  autoDealOn={autoDealOn}
                  onDrawClick={performSingleDraw}
                  onStartDragDraw={handleStartDragFromDeck}
                  onStartDragPending={handleStartDragPending}
                  onPlacePendingSorted={placePendingAtSortedSlot}
                  onPlacePendingAtCursor={() => placePendingAtSlotIndex(insertCursorIdx)}
                  onToggleAutoFlip={() => setAutoFlipOn((v) => !v)}
                  onToggleAutoDeal={() => setAutoDealOn((v) => !v)}
                  bashifenDeclarations={bashifenHumanDeclarations}
                  recommendTrump={state.gameId === 'bashifen' && bashifenHumanDeclarations.length ? () => {
                    const call = recommendBashifenDeclaration(state, 0, hintConfig.vision, hintConfig.depthN);
                    return call ? `建议${state.declaration ? '反主' : '亮主'} ${call.suit === 'joker' ? '无主' : SUIT_NAMES_ZH[call.suit]}` : '建议暂缓亮主';
                  } : undefined}
                  currentBashifenDecl={state.gameId === 'bashifen' ? state.declaration : null}
                  bashifenLevel={state.gameId === 'bashifen' ? state.currentLevel : undefined}
                  onDeclareTrump={handleBashifenDeclare}
                />
              ) : (
                <div className={`flex flex-col items-center ${vp.isCompactHeight ? 'gap-1' : 'gap-2.5'}`}>
                  {state.lastEventBanner && (
                    <div
                      className={`${
                        vp.isCompactHeight ? 'px-2.5 py-0.5 text-[10px]' : 'px-4 py-1 text-xs'
                      } rounded-full bg-slate-950/65 border border-amber-300/35 text-amber-200 font-bold tracking-wide shadow`}
                    >
                      ✦ {state.lastEventBanner}
                    </div>
                  )}

                  {/* South (& North in compact landscape) Played Cards */}
                  {vp.isCompactHeight ? (
                    <div className="flex items-center justify-center gap-4 min-h-[56px]">
                      {topSeatPlayer && renderSeatPlayedCards(topSeatPlayer.seat)}
                      {renderSeatPlayedCards(0)}
                    </div>
                  ) : (
                    <div className="min-h-[108px] flex items-center justify-center">
                      {renderSeatPlayedCards(0)}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* RIGHT (East) Seat + its Play Zone */}
            <div
              className={`flex ${
                vp.isCompactHeight
                  ? 'flex-row items-center gap-2 self-center'
                  : 'flex-col-reverse md:flex-row items-end md:items-center gap-1.5 md:gap-5 self-start md:self-center mt-1 md:-mt-16'
              } shrink-0`}
            >
              <div className="min-w-[60px] md:min-w-[140px] flex items-center justify-end">
                {renderSeatPlayedCards(rightSeatPlayer.seat)}
              </div>
              {!vp.isCompactHeight && (
                <SeatPanel
                  player={rightSeatPlayer}
                  cardCount={state.hands[rightSeatPlayer.seat].length}
                  isActiveTurn={currentSeat === rightSeatPlayer.seat}
                  isThinking={thinkingSeat === rightSeatPlayer.seat}
                  roleTag={getSeatRole(rightSeatPlayer.seat).tag}
                  roleTone={getSeatRole(rightSeatPlayer.seat).tone}
                  quote={quotesBySeat[rightSeatPlayer.seat]}
                  layout="right"
                  onEditAI={(s) => setEditingAiSeat(s)}
                />
              )}
            </div>
          </div>

          {/* BOTTOM-LEFT Human Identity Mini Badge inside felt (hidden in compact landscape — moved cleanly to bottom toolbar for 0% felt occlusion!) */}
          {!vp.isCompactHeight && (
            <div
              className={`absolute z-20 bottom-1.5 left-2 md:bottom-2.5 md:left-4 flex items-center gap-1.5 md:gap-2 px-2 py-1 md:px-2.5 rounded-xl md:rounded-2xl salon-glass ${
                (state.gameId === 'doudizhu' && state.landlordSeat === 0) ||
                (state.gameId === 'bashifen' && state.bankerSeat === 0)
                  ? 'border-amber-300/80 shadow-[0_0_20px_rgba(251,191,36,0.3)] bg-amber-950/30'
                  : 'border-amber-300/35'
              }`}
            >
              <div
                className={`w-8 h-8 md:w-10 md:h-10 rounded-full overflow-hidden border-2 shrink-0 ${
                  currentSeat === 0 ? 'border-amber-300 active-turn-ring' : 'border-amber-200/50'
                }`}
              >
                <img src={humanProfile.avatar} alt="你" className="w-full h-full object-cover" />
              </div>
              <div className="leading-tight">
                <div className="flex items-center gap-1">
                  <span className="font-serif-jp font-bold text-[10px] md:text-xs text-amber-50">
                    你<span className="hidden sm:inline">（南家）</span>
                  </span>
                  {state.gameId === 'doudizhu' && state.landlordSeat === 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-gradient-to-r from-amber-300 to-yellow-400 text-[#1b1003] text-[10px] font-black inline-flex items-center gap-0.5 shadow">
                      <Crown className="w-3 h-3" />
                      地主
                    </span>
                  )}
                  {state.gameId === 'doudizhu' && state.landlordSeat !== null && state.landlordSeat !== 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/30 border border-emerald-300/70 text-emerald-100 text-[10px] font-black inline-flex items-center gap-0.5">
                      农民
                    </span>
                  )}
                  {state.gameId === 'bashifen' && state.bankerSeat === 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-gradient-to-r from-amber-300 to-yellow-400 text-[#1b1003] text-[10px] font-black inline-flex items-center gap-0.5 shadow">
                      <Crown className="w-3 h-3" />
                      庄家
                    </span>
                  )}
                </div>
                <div className="text-[10px] md:text-[11px] text-amber-200/80">
                  手牌 <strong className="text-amber-300">{state.hands[0].length}</strong> 张
                </div>
              </div>

              {/* Player Quick Voice Emote Trigger */}
              <div className="relative ml-1">
                <button
                  type="button"
                  onClick={() => setEmoteMenuOpen((v) => !v)}
                  title="发送趣味语音表情（卡布奇诺 / 得得得）"
                  className="p-1.5 rounded-xl bg-amber-400/15 hover:bg-amber-400/30 border border-amber-300/40 text-amber-200 transition cursor-pointer"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* ===== HUMAN INTERACTIVE HAND DOCK ===== */}
        <HandDock
          hand={state.hands[0]}
          slots={slots}
          onSlotsChange={setSlots}
          selectedIds={selectedIds}
          onSelectedIdsChange={setSelectedIds}
          getCardBadges={getCardBadges}
          phase={state.phase}
          isHumanTurn={currentSeat === 0}
          canPass={canPassNow}
          mustPass={mustPassNow}
          canPlaySelected={humanValidation.canPlay}
          selectionStatusText={humanValidation.statusText}
          selectionStatusTone={humanValidation.statusTone}
          interpretationOptions={humanValidation.interpretations}
          selectedInterpretationKey={selectedInterpKey ?? humanValidation.chosenGuandanCombo?.interpretationKey}
          onSelectInterpretationKey={setSelectedInterpKey}
          pendingDraw={state.pendingHumanDraw}
          externalDraggingDraw={draggingDraw}
          insertCursorIdx={insertCursorIdx}
          onInsertCursorChange={setInsertCursorIdx}
          onInsertPendingAtSlot={placePendingAtSlotIndex}
          onPlaySelected={handleHumanPlaySelected}
          onPlayDirectCards={handlePlayDirectCards}
          onPass={handleHumanPass}
          onHint={handleHint}
          hintLoading={hintLoading}
          hintConfig={hintConfig}
          hintSuggestion={hintSuggestion}
          onUpdateHintConfig={updateHintConfig}
          onSortByRank={handleSortByRank}
          onSortBySuit={handleSortBySuit}
          specialActionBar={specialActionBar}
          compactToolbarLeft={
            vp.isCompactHeight ? (
              <div className="relative flex items-center gap-1.5 px-2 py-0.5 rounded-full salon-glass border-amber-300/35 shrink-0">
                <img
                  src={humanProfile.avatar}
                  alt="你"
                  className={`w-4 h-4 rounded-full border object-cover ${
                    currentSeat === 0 ? 'border-amber-300' : 'border-amber-200/50'
                  }`}
                />
                <span className="text-[10px] font-bold text-amber-100 whitespace-nowrap">
                  {state.hands[0].length}张
                </span>
                {state.gameId === 'doudizhu' && state.landlordSeat === 0 && (
                  <span className="px-1.5 py-0 rounded-full bg-gradient-to-r from-amber-300 to-yellow-400 text-[#1b1003] text-[9px] font-black inline-flex items-center gap-0.5">
                    <Crown className="w-2.5 h-2.5" />
                    地主
                  </span>
                )}
                {state.gameId === 'doudizhu' && state.landlordSeat !== null && state.landlordSeat !== 0 && (
                  <span className="px-1.5 py-0 rounded-full bg-emerald-500/30 border border-emerald-300/60 text-emerald-100 text-[9px] font-black">
                    农民
                  </span>
                )}
                {state.gameId === 'bashifen' && state.bankerSeat === 0 && (
                  <Crown className="w-3 h-3 text-amber-300" />
                )}
                <button
                  type="button"
                  onClick={() => setEmoteMenuOpen((v) => !v)}
                  title="发送趣味语音表情"
                  className="p-0.5 rounded-full bg-amber-400/20 text-amber-200 cursor-pointer"
                >
                  <MessageCircle className="w-3 h-3" />
                </button>
              </div>
            ) : undefined
          }
        />
      </main>

      {/* Unified Floating Quick Voice Emote Popover (portal to stage root — never clipped, always closable!) */}
      {emoteMenuOpen &&
        createPortal(
          <>
            <div
              data-testid="emote-backdrop"
              className="fixed inset-0 z-[85] bg-black/40"
              onClick={() => setEmoteMenuOpen(false)}
            />
            <div
              className={`fixed z-[90] rounded-2xl salon-glass border-amber-300/50 p-2 shadow-2xl flex flex-col gap-1.5 ${
                vp.isCompactHeight
                  ? 'left-3 bottom-9 w-[min(390px,calc(100%-24px))] max-h-[240px]'
                  : 'left-3 bottom-[245px] md:bottom-[230px] w-[min(270px,calc(100%-24px))] max-h-[320px]'
              }`}
            >
              <div className="flex items-center justify-between px-1.5 pb-1 border-b border-white/10 shrink-0">
                <span className="text-[11px] font-bold text-amber-200">趣味语音表情</span>
                <button
                  type="button"
                  aria-label="关闭语音表情"
                  onClick={() => setEmoteMenuOpen(false)}
                  className="p-0.5 rounded-lg bg-white/8 hover:bg-white/15 border border-white/15 text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div
                className={`overflow-y-auto ${
                  vp.isCompactHeight ? 'grid grid-cols-2 gap-1' : 'flex flex-col gap-1'
                }`}
              >
                {QUICK_EMOTES.map((em, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setEmoteMenuOpen(false);
                      voicePack.play(em.kind, em.speak, 'player', em.clipKey);
                      if (em.kind === 'cappuccino') {
                        triggerVfx('给阿姨倒一杯卡布奇诺！', 'cappuccino', '玩家高光时刻', {
                          name: '你',
                          avatar: humanProfile.avatar,
                        });
                      } else if (em.kind === 'high_win') {
                        triggerVfx(em.label, 'gold', '你发起了欢乐语音', {
                          name: '你',
                          avatar: humanProfile.avatar,
                        });
                      } else {
                        triggerVfx(em.label, 'violet', '玩家趣味语音', {
                          name: '你',
                          avatar: humanProfile.avatar,
                        });
                      }
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-amber-400/20 text-[11px] md:text-xs text-amber-100 font-semibold transition cursor-pointer"
                  >
                    {em.label}
                  </button>
                ))}
              </div>
            </div>
          </>,
          getStageRoot(),
        )}

      {/* Floating Drag Ghost when dragging directly off the Draw Pile (rotation-aware!) */}
      {draggingDraw && (() => {
        const pt = vp.toStagePoint(draggingDraw.x, draggingDraw.y);
        const ghostSize: 'ms' | 'sm' | 'md' = vp.isCompactHeight ? 'ms' : vp.isMobile ? 'sm' : 'md';
        const gw = ghostSize === 'ms' ? 62 : ghostSize === 'sm' ? 72 : 106;
        const gh = ghostSize === 'ms' ? 90 : ghostSize === 'sm' ? 104 : 152;
        return (
          <div
            style={{ left: `${pt.x - Math.round(gw / 2)}px`, top: `${pt.y - Math.round(gh / 2)}px` }}
            className="fixed pointer-events-none z-[110] rotate-[-4deg] scale-105 drop-shadow-[0_18px_28px_rgba(0,0,0,0.65)]"
          >
            <PlayingCard card={draggingDraw.card} size={ghostSize} selected badges={getCardBadges(draggingDraw.card)} />
          </div>
        );
      })()}

      {/* Bashifen Last Completed Trick Popover */}
      {showLastTrick &&
        state.gameId === 'bashifen' &&
        state.lastCompletedTrick &&
        createPortal(
          <>
            {(vp.isMobile || vp.isCompactHeight) && (
              <div className="fixed inset-0 z-[80] bg-black/40" onClick={() => setShowLastTrick(false)} />
            )}
            <div
              className={`fixed z-[85] w-[min(360px,calc(100%-24px))] overflow-y-auto rounded-2xl salon-glass border-amber-300/45 p-3 md:p-4 shadow-2xl space-y-2 ${
                vp.isCompactHeight ? 'top-10 left-2 max-h-[calc(100%-48px)]' : 'top-12 md:top-16 left-3 md:left-5 max-h-[80%]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-serif-jp font-bold text-xs text-amber-200">
                  上一墩回顾 · 赢家：{state.players[state.lastCompletedTrick.winnerSeat].name}
                  {state.lastCompletedTrick.pointsWon > 0 ? `（闲家 +${state.lastCompletedTrick.pointsWon}分）` : ''}
                </span>
                <button
                  type="button"
                  aria-label="关闭上一墩回顾"
                  onClick={() => setShowLastTrick(false)}
                  className="p-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/15 text-slate-200 cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="space-y-1.5">
                {state.lastCompletedTrick.plays.map((p) => (
                  <div key={p.seat} className="flex items-center justify-between gap-2 bg-slate-950/60 rounded-xl px-2.5 py-1.5">
                    <span className="text-xs font-bold text-slate-200 w-16 truncate">
                      {state.players[p.seat].name}
                    </span>
                    <div className="flex -space-x-4">
                      {p.cards.map((c) => (
                        <PlayingCard key={c.id} card={c} size="xs" badges={getCardBadges(c)} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </>,
          getStageRoot(),
        )}

      {/* Live In-Game AI Strength & Vision Editor Modal */}
      {editingAiPlayer &&
        editingAiPlayer.aiConfig &&
        createPortal(
          <div
            data-testid="ai-editor-backdrop"
            onClick={() => setEditingAiSeat(null)}
            className="fixed inset-0 z-[95] bg-black/60 backdrop-blur-xs flex items-center justify-center p-2.5 md:p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className={`w-[min(380px,calc(100%-24px))] max-h-[92%] overflow-y-auto rounded-2xl salon-glass border-amber-300/55 shadow-2xl ${
                vp.isCompactHeight ? 'p-3 space-y-2.5' : 'p-4 md:p-5 space-y-3.5'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <img
                    src={CHARACTERS[editingAiPlayer.characterId].avatar}
                    alt={editingAiPlayer.name}
                    className={`${vp.isCompactHeight ? 'w-9 h-9' : 'w-11 h-11'} rounded-full border-2 border-amber-300 object-cover shrink-0`}
                  />
                  <div>
                    <h3 className="font-serif-jp font-black text-sm md:text-base text-amber-100">
                      实时调整 · {editingAiPlayer.name}
                    </h3>
                    <p className="text-[10px] md:text-[11px] text-slate-400">修改后将在该 AI 下一回合立即生效</p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="关闭AI强度调整"
                  onClick={() => setEditingAiSeat(null)}
                  className="p-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/15 text-slate-200 cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs gap-1">
                  <span className="text-slate-200 font-bold whitespace-nowrap">推演步数 N</span>
                  <span className="text-amber-300 font-black whitespace-nowrap">
                    N={editingAiPlayer.aiConfig.depthN}步 ({formatDepthRounds(editingAiPlayer.aiConfig.depthN, 4)} · {getDepthTitle(editingAiPlayer.aiConfig.depthN)})
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={120}
                  value={editingAiPlayer.aiConfig.depthN}
                  onChange={(e) =>
                    updateLiveAiConfig(editingAiPlayer.seat, { depthN: Number(e.target.value) })
                  }
                  className="w-full accent-amber-400 cursor-pointer"
                />
                <div className="grid grid-cols-6 gap-1 text-[10px]">
                  {[4, 8, 16, 32, 60, 120].map((presetN) => (
                    <button
                      key={presetN}
                      type="button"
                      onClick={() => updateLiveAiConfig(editingAiPlayer.seat, { depthN: presetN })}
                      className={`py-1 rounded-lg border transition cursor-pointer whitespace-nowrap ${
                        editingAiPlayer.aiConfig?.depthN === presetN
                          ? 'bg-amber-400/25 border-amber-300 text-amber-100 font-bold'
                          : 'bg-slate-900/70 border-white/10 text-slate-400 hover:text-white'
                      }`}
                    >
                      {presetN}步
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs text-slate-200 font-bold flex items-center gap-1.5">
                  <Eye className="w-3.5 h-3.5 text-sky-300" />
                  视野模式
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['none', 'teammate', 'all'] as VisionMode[]).map((vm) => (
                    <button
                      key={vm}
                      type="button"
                      onClick={() => updateLiveAiConfig(editingAiPlayer.seat, { vision: vm })}
                      className={`py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer whitespace-nowrap ${
                        editingAiPlayer.aiConfig?.vision === vm
                          ? 'bg-amber-400/28 border-amber-300 text-amber-100'
                          : 'bg-slate-900/70 border-white/10 text-slate-400 hover:text-white'
                      }`}
                    >
                      {VISION_LABELS[vm].short}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] md:text-[11px] text-slate-400">
                  {VISION_LABELS[editingAiPlayer.aiConfig.vision].desc}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setEditingAiSeat(null)}
                className="w-full py-1.5 rounded-xl bg-amber-400/22 hover:bg-amber-400/32 border border-amber-300/55 text-amber-100 text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                完成
              </button>
            </div>
          </div>,
          getStageRoot(),
        )}

      {/* Card Counter & AI Telemetry Floating Modal */}
      <CardCounterModal
        open={counterModal.open}
        initialTab={counterModal.tab}
        onClose={() => setCounterModal((c) => ({ ...c, open: false }))}
        memory={state.memory}
        humanHand={state.hands[0]}
        currentLevel={state.gameId === 'doudizhu' ? undefined : state.currentLevel}
        aiLogs={aiLogs}
        history={state.gameId === 'guandan' && state.phase !== 'round_over' ? observedGuandanHistory(state, new Set([0])) : state.history}
        playerNames={playerNamesMap}
      />

      {/* Dramatic Anime VFX Overlay */}
      <VfxOverlay event={vfx} />

      {/* ===== ROUND OVER SETTLEMENT SCROLL ===== */}
      {state.phase === 'round_over' && state.roundResult && (
        <div className="fixed inset-0 z-[60] bg-black/72 backdrop-blur-sm flex items-center justify-center p-3 md:p-6">
          <div className="w-full max-w-[540px] max-h-[92%] overflow-y-auto rounded-2xl md:rounded-3xl salon-glass border-amber-300/60 p-5 md:p-7 shadow-2xl flex flex-col items-center text-center gap-3 md:gap-4">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-amber-300 via-amber-400 to-rose-400 flex items-center justify-center shadow-[0_0_32px_rgba(245,180,90,0.6)]">
              <Trophy className="w-9 h-9 text-[#1c1005]" />
            </div>

            <div>
              {(() => {
                const matchWinner =
                  (state.gameId === 'guandan' || state.gameId === 'bashifen') &&
                  state.roundResult &&
                  'matchWinnerTeam' in state.roundResult
                    ? state.roundResult.matchWinnerTeam
                    : undefined;
                return (
                  <h2 className="font-serif-jp font-black text-3xl text-amber-100 tracking-widest">
                    {matchWinner !== undefined
                      ? matchWinner === 0
                        ? '🏆 过 A 大胜！整场胜利'
                        : '整场结算 · 对手过 A'
                      : '本局结算'}
                  </h2>
                );
              })()}
              <p className="mt-2 text-sm text-amber-200 font-bold">{state.roundResult.summary}</p>
            </div>

            {/* Game-specific breakdown */}
            {state.gameId === 'guandan' && state.roundResult && (
              <div className="w-full rounded-2xl bg-slate-950/65 border border-white/10 p-4 space-y-2 text-xs">
                <div className="flex justify-between text-slate-300">
                  <span>出完名次</span>
                  <span className="text-amber-200 font-bold">
                    {state.roundResult.finishOrder
                      .map((s, idx) => `${['头游', '二游', '三游', '末游'][idx]}:${state.players[s].name}`)
                      .join(' · ')}
                  </span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span>下局级牌</span>
                  <span className="text-emerald-300 font-bold">
                    我方打 {RANK_LABELS[state.roundResult.nextTeamLevels[0]]} · 敌方打{' '}
                    {RANK_LABELS[state.roundResult.nextTeamLevels[1]]}
                  </span>
                </div>
              </div>
            )}

            {state.gameId === 'bashifen' && state.roundResult && (
              <div className="w-full rounded-2xl bg-slate-950/65 border border-white/10 p-4 space-y-3 text-xs">
                <div className="flex justify-between text-slate-300">
                  <span>闲家最终总分</span>
                  <span className="text-amber-300 font-black text-sm">
                    {state.roundResult.defenderPoints} 分
                    {state.roundResult.bottomBonus > 0
                      ? `（含抠底 ×${state.roundResult.bottomMultiplier} = +${state.roundResult.bottomBonus} 分）`
                      : ''}
                  </span>
                </div>
                <div className="space-y-1">
                  <div className="text-left text-slate-400">翻开底牌（8张）：</div>
                  <div className="flex justify-center -space-x-2">
                    {state.bottomCards.map((c) => (
                      <PlayingCard key={c.id} card={c} size="xs" badges={getCardBadges(c)} />
                    ))}
                  </div>
                </div>
              </div>
            )}

            <button type="button" className="text-sm text-amber-200 underline" onClick={() => {
              if (!roundReplay.current?.result) return;
              const url = URL.createObjectURL(new Blob([JSON.stringify(roundReplay.current)], { type: 'application/json' }));
              const link = document.createElement('a');
              link.href = url;
              link.download = state.gameId + '-round-' + state.roundNumber + '.json';
              link.click();
              window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}>导出本局牌谱</button>
            <div className="flex items-center gap-3 mt-2 w-full">
              <button
                type="button"
                onClick={() => {
                  aiClient.cancelAll();
                  onBackToLobby();
                }}
                className="flex-1 py-3 rounded-2xl bg-white/10 hover:bg-white/18 border border-white/20 text-slate-100 font-bold text-sm transition cursor-pointer"
              >
                返回大厅
              </button>
              <button
                type="button"
                onClick={() => {
                  if (state.gameId === 'guandan' && state.roundResult) {
                    if (state.roundResult.matchWinnerTeam !== undefined) {
                      startNewRound(undefined, undefined);
                    } else {
                      startNewRound(
                        {
                          teamLevels: state.roundResult.nextTeamLevels,
                          bankerTeam: state.roundResult.nextBankerTeam,
                          aceAttempts: state.roundResult.nextAceAttempts,
                          roundNumber: state.roundNumber + 1,
                          enableTribute: state.enableTribute,
                        },
                        state.roundResult.finishOrder,
                      );
                    }
                  } else if (state.gameId === 'bashifen' && state.roundResult) {
                    if (state.roundResult.matchWinnerTeam !== undefined) {
                      startNewRound(undefined);
                    } else {
                      startNewRound({
                        teamLevels: state.roundResult.nextTeamLevels,
                        bankerSeat: state.roundResult.nextBankerSeat,
                        roundNumber: state.roundNumber + 1,
                      });
                    }
                  } else {
                    startNewRound({ roundNumber: state.roundNumber + 1 });
                  }
                }}
                className="flex-[1.5] py-3 rounded-2xl bg-gradient-to-r from-amber-300 via-amber-400 to-rose-400 hover:brightness-110 text-[#1a0f06] font-serif-jp font-black text-base tracking-widest shadow-xl transition cursor-pointer"
              >
                {(state.gameId === 'guandan' || state.gameId === 'bashifen') &&
                state.roundResult &&
                'matchWinnerTeam' in state.roundResult &&
                state.roundResult.matchWinnerTeam !== undefined
                  ? '开启全新一轮（从 2 打起）'
                  : '继续下一局'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

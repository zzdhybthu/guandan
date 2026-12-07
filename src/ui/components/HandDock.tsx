import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Card, HintConfig, VisionMode } from '../../engine/core/types';
import { PlayingCard, PlayingCardBadges } from './PlayingCard';
import { soundEngine } from '../../audio/soundEngine';
import { getDepthTitle, VISION_LABELS } from '../characters';
import { getStageRoot, useViewport } from '../useViewport';
import {
  ArrowUpDown,
  Brain,
  Check,
  Eye,
  Keyboard,
  Layers,
  LayoutGrid,
  Lightbulb,
  Loader2,
  RotateCcw,
  Send,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Ungroup,
  X,
} from 'lucide-react';

export interface HandSlot {
  id: string;
  cardIds: string[];
}

export interface ComboOptionChip {
  key: string;
  label: string;
  canBeat: boolean;
}

interface HandDockProps {
  hand: Card[];
  slots: HandSlot[];
  onSlotsChange: (nextSlots: HandSlot[]) => void;
  selectedIds: Set<string>;
  onSelectedIdsChange: (next: Set<string>) => void;
  getCardBadges: (card: Card) => PlayingCardBadges;

  /** Phase & turn state */
  phase: 'drawing' | 'bidding' | 'declaring' | 'burying' | 'tribute' | 'playing' | 'round_over';
  isHumanTurn: boolean;
  canPass: boolean;
  mustPass?: boolean;
  canPlaySelected: boolean;
  selectionStatusText: string;
  selectionStatusTone: 'neutral' | 'valid' | 'invalid' | 'info';

  /** Wildcard / multi-interpretation selector (Guandan) */
  interpretationOptions?: ComboOptionChip[];
  selectedInterpretationKey?: string;
  onSelectInterpretationKey?: (key: string) => void;

  /** Pending drawn card from 1-by-1 drawing */
  pendingDraw: Card | null;
  externalDraggingDraw: { card: Card; x: number; y: number } | null;
  insertCursorIdx: number;
  onInsertCursorChange: (idx: number) => void;
  onInsertPendingAtSlot: (slotIndex: number) => void;

  /** Actions */
  onPlaySelected: () => void;
  onPlayDirectCards?: (cards: Card[]) => boolean;
  onPass: () => void;
  onHint: () => void;
  hintLoading?: boolean;
  hintConfig?: HintConfig;
  hintSuggestion?: string | null;
  onUpdateHintConfig?: (patch: Partial<HintConfig>) => void;
  onSortByRank: () => void;
  onSortBySuit: () => void;

  /** Special phase action buttons (Bidding / Burying / Tribute) */
  specialActionBar?: React.ReactNode;
  /** Optional extra control placed inside the compact bottom toolbar (e.g. mobile landscape quick-emote) */
  compactToolbarLeft?: React.ReactNode;
}

interface InternalDrag {
  sourceSlotIndex: number;
  sourceCardId: string;
  initiallySelected: boolean;
  pointerType: string;
  allowTouchReorder: boolean;
  draggedCardIds: string[];
  draggedCards: Card[];
  /** Stage coordinates (rotation-aware) */
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  active: boolean;
  overPlayZone: boolean;
  targetSlotIndex: number;
}

export const HandDock: React.FC<HandDockProps> = ({
  hand,
  slots,
  onSlotsChange,
  selectedIds,
  onSelectedIdsChange,
  getCardBadges,
  phase,
  isHumanTurn,
  canPass,
  mustPass = false,
  canPlaySelected,
  selectionStatusText,
  selectionStatusTone,
  interpretationOptions = [],
  selectedInterpretationKey,
  onSelectInterpretationKey,
  pendingDraw,
  externalDraggingDraw,
  insertCursorIdx,
  onInsertCursorChange,
  onInsertPendingAtSlot,
  onPlaySelected,
  onPlayDirectCards,
  onPass,
  onHint,
  hintLoading = false,
  hintConfig = { depthN: 8, vision: 'none' },
  hintSuggestion = null,
  onUpdateHintConfig,
  onSortByRank,
  onSortBySuit,
  specialActionBar,
  compactToolbarLeft,
}) => {
  const dockRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const cardById = useMemo(() => new Map(hand.map((c) => [c.id, c])), [hand]);

  const [drag, setDrag] = useState<InternalDrag | null>(null);
  const [hoveredSlotIdx, setHoveredSlotIdx] = useState<number | null>(null);
  const [focusedSlotIdx, setFocusedSlotIdx] = useState<number>(0);
  const [keyboardActive, setKeyboardActive] = useState(false);
  const [hintSettingsOpen, setHintSettingsOpen] = useState(false);
  const hintPopoverRef = useRef<HTMLDivElement>(null);
  const [swipeSelecting, setSwipeSelecting] = useState<{ mode: 'select' | 'deselect'; visited: Set<string> } | null>(
    null,
  );
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const suppressClickRef = useRef(false);

  // Clamp focus cursor cleanly whenever hand size changes
  useEffect(() => {
    if (slots.length === 0) {
      setFocusedSlotIdx(0);
    } else if (focusedSlotIdx >= slots.length) {
      setFocusedSlotIdx(slots.length - 1);
    }
  }, [slots.length, focusedSlotIdx]);

  // Responsive card geometry:
  // - Desktop (>=768px & tall): generous 106x152px ('md'), single row
  // - Mobile landscape (height < 540px): crisp 62x90px ('ms'), single row leaving generous felt!
  // - Mobile portrait (<640px wide): crisp 72x104px ('sm'), automatic 2-row layout when >12 slots!
  const vp = useViewport();

  // Close Hint Settings popover cleanly on Escape or desktop outside-click
  useEffect(() => {
    if (!hintSettingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHintSettingsOpen(false);
    };
    const onDocDown = (e: PointerEvent) => {
      if (vp.width >= 1024 && hintPopoverRef.current && !hintPopoverRef.current.contains(e.target as Node)) {
        setHintSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDocDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDocDown);
    };
  }, [hintSettingsOpen, vp.width]);
  const useCompactCard = vp.isMobile || vp.isCompactHeight;
  const cardSize: 'ms' | 'sm' | 'md' = vp.isCompactHeight ? 'ms' : vp.isMobile ? 'sm' : 'md';
  const cardWidth = cardSize === 'ms' ? 62 : cardSize === 'sm' ? 72 : 106;
  const cardHeight = cardSize === 'ms' ? 90 : cardSize === 'sm' ? 104 : 152;
  const useTwoRows = vp.isPortraitPhone && slots.length > 12;
  const row0Count = useTwoRows ? Math.ceil(slots.length / 2) : slots.length;
  const row1Count = useTwoRows ? slots.length - row0Count : 0;
  const maxRowSlots = Math.max(1, row0Count, row1Count);

  const slotStepPx = useMemo(() => {
    if (!useCompactCard) {
      const n = Math.max(1, slots.length);
      let ideal = 33;
      if (n <= 10) ideal = 72;
      else if (n <= 15) ideal = 58;
      else if (n <= 20) ideal = 46;
      else if (n <= 25) ideal = 40;
      else if (n <= 28) ideal = 37;
      if (n <= 1) return cardWidth;
      const maxFit = Math.floor((Math.max(320, vp.width - 40) - cardWidth) / (n - 1));
      return Math.max(24, Math.min(ideal, maxFit));
    }
    const availW = Math.max(240, vp.width - 20);
    if (maxRowSlots <= 1) return cardWidth;
    const rawStep = Math.floor((availW - cardWidth) / (maxRowSlots - 1));
    return Math.max(16, Math.min(48, rawStep));
  }, [useCompactCard, slots.length, vp.width, maxRowSlots, cardWidth]);

  const row0Width = row0Count > 0 ? (row0Count - 1) * slotStepPx + cardWidth : cardWidth;
  const row1Width = row1Count > 0 ? (row1Count - 1) * slotStepPx + cardWidth : 0;
  const totalRailWidth = Math.max(row0Width, row1Width);
  const railHeightPx = useTwoRows ? cardHeight + 64 : vp.isCompactHeight ? cardHeight + 2 : cardHeight + 6;

  /** Rotation-aware & 2-row-aware insertion index calculation from viewport client coordinates */
  const computeInsertIndexFromClient = useCallback(
    (clientX: number, clientY: number): number => {
      const rail = railRef.current;
      if (!rail || slots.length === 0) return 0;
      const pt = vp.toStagePoint(clientX, clientY);
      const rect = vp.rectToStage(rail.getBoundingClientRect());
      const relX = pt.x - rect.left;
      const relY = pt.y - rect.top;
      if (useTwoRows) {
        const isTopRow = relY < rect.height - cardHeight + 24;
        if (isTopRow) {
          const offset = Math.round((totalRailWidth - row0Width) / 2);
          const idx = Math.round((relX - offset) / slotStepPx);
          return Math.max(0, Math.min(row0Count, idx));
        }
        const offset = Math.round((totalRailWidth - row1Width) / 2);
        const idx = Math.round((relX - offset) / slotStepPx);
        return row0Count + Math.max(0, Math.min(row1Count, idx));
      }
      const idx = Math.round(relX / slotStepPx);
      return Math.max(0, Math.min(slots.length, idx));
    },
    [slots.length, slotStepPx, vp, useTwoRows, cardHeight, totalRailWidth, row0Width, row1Width, row0Count, row1Count],
  );

  useEffect(() => {
    if (!externalDraggingDraw) return;
    const idx = computeInsertIndexFromClient(externalDraggingDraw.x, externalDraggingDraw.y);
    onInsertCursorChange(idx);
  }, [externalDraggingDraw, computeInsertIndexFromClient, onInsertCursorChange]);

  const toggleCardSelection = useCallback(
    (cardId: string) => {
      const next = new Set(selectedIds);
      const willSelect = !next.has(cardId);
      if (willSelect) next.add(cardId);
      else next.delete(cardId);
      onSelectedIdsChange(next);
      soundEngine.playSelect(willSelect);
    },
    [selectedIds, onSelectedIdsChange],
  );

  const setSlotSelection = useCallback(
    (slot: HandSlot, select: boolean) => {
      const next = new Set(selectedIds);
      let changed = false;
      for (const id of slot.cardIds) {
        if (select && !next.has(id)) {
          next.add(id);
          changed = true;
        } else if (!select && next.has(id)) {
          next.delete(id);
          changed = true;
        }
      }
      if (changed) {
        onSelectedIdsChange(next);
        soundEngine.playSelect(select);
      }
    },
    [selectedIds, onSelectedIdsChange],
  );

  const toggleWholeStackSelection = useCallback(
    (slot: HandSlot) => {
      const allSelected = slot.cardIds.every((id) => selectedIds.has(id));
      setSlotSelection(slot, !allSelected);
    },
    [selectedIds, setSlotSelection],
  );

  const handleGroupSelected = useCallback(() => {
    if (selectedIds.size < 2) return;
    const orderedSelected: string[] = [];
    let firstSlotPos = -1;
    const nextSlots: HandSlot[] = [];

    slots.forEach((sl) => {
      const picked = sl.cardIds.filter((id) => selectedIds.has(id));
      const rest = sl.cardIds.filter((id) => !selectedIds.has(id));
      if (picked.length > 0 && firstSlotPos === -1) {
        firstSlotPos = nextSlots.length;
      }
      orderedSelected.push(...picked);
      if (rest.length > 0) {
        nextSlots.push({ ...sl, cardIds: rest });
      }
    });

    if (orderedSelected.length < 2) return;
    const insertIdx = firstSlotPos === -1 ? nextSlots.length : firstSlotPos;
    nextSlots.splice(insertIdx, 0, {
      id: `stack-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      cardIds: orderedSelected,
    });
    onSlotsChange(nextSlots);
    setFocusedSlotIdx(insertIdx);
    soundEngine.playSlot();
  }, [selectedIds, slots, onSlotsChange]);

  const handleExpandStack = useCallback(
    (slotIndex: number) => {
      const target = slots[slotIndex];
      if (!target || target.cardIds.length <= 1) return;
      const next = slots.slice();
      const expanded: HandSlot[] = target.cardIds.map((id) => ({ id: `s-${id}`, cardIds: [id] }));
      next.splice(slotIndex, 1, ...expanded);
      onSlotsChange(next);
      soundEngine.playSlot();
    },
    [slots, onSlotsChange],
  );

  const handleExpandAllStacks = useCallback(() => {
    const next: HandSlot[] = [];
    for (const sl of slots) {
      for (const id of sl.cardIds) {
        next.push({ id: `s-${id}`, cardIds: [id] });
      }
    }
    onSlotsChange(next);
    soundEngine.playSlot();
  }, [slots, onSlotsChange]);

  /** Vim Shift+H / Shift+L: physically move focused slot (or stack) 1 position left/right */
  const moveFocusedSlot = useCallback(
    (delta: -1 | 1) => {
      if (slots.length < 2) return;
      const from = Math.max(0, Math.min(slots.length - 1, focusedSlotIdx));
      const to = from + delta;
      if (to < 0 || to >= slots.length) return;
      const next = slots.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      onSlotsChange(next);
      setFocusedSlotIdx(to);
      soundEngine.playSlot();
    },
    [slots, focusedSlotIdx, onSlotsChange],
  );

  // Long-press (260ms) during playing phase upgrades touch hold into drag-to-reorder mode!
  useEffect(() => {
    if (!drag || drag.active || drag.pointerType === 'mouse' || drag.allowTouchReorder) return;
    const timer = window.setTimeout(() => {
      setDrag((prev) => {
        if (!prev || prev.active || prev.allowTouchReorder) return prev;
        soundEngine.playSelect(true);
        try {
          navigator.vibrate?.(15);
        } catch {
          // ignore unsupported vibrate
        }
        return { ...prev, allowTouchReorder: true, active: true };
      });
    }, 260);
    return () => window.clearTimeout(timer);
  }, [drag]);

  // Global pointer drag-and-drop & mobile horizontal swipe-select disambiguation
  useEffect(() => {
    if (!drag) return;

    const handleMove = (e: PointerEvent) => {
      const pt = vp.toStagePoint(e.clientX, e.clientY);
      const dx = pt.x - drag.startX;
      const dy = pt.y - drag.startY;
      const dist = Math.hypot(dx, dy);

      // During playing phase on touch/pen (before long-press): horizontal swipe = 欢乐斗地主 multi-card slide-to-select!
      // During drawing phase (allowTouchReorder === true): dragging ANY card immediately reorders your hand!
      if (!drag.active && drag.pointerType !== 'mouse' && !drag.allowTouchReorder && dist >= 10) {
        if (Math.abs(dx) >= Math.abs(dy) * 0.85) {
          const mode: 'select' | 'deselect' = drag.initiallySelected ? 'deselect' : 'select';
          const next = new Set(selectedIdsRef.current);
          if (mode === 'select') next.add(drag.sourceCardId);
          else next.delete(drag.sourceCardId);
          // Also check card currently under finger
          const underEl = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-card-id]');
          const underId = underEl?.getAttribute('data-card-id');
          const visited = new Set([drag.sourceCardId]);
          if (underId && !visited.has(underId)) {
            visited.add(underId);
            if (mode === 'select') next.add(underId);
            else next.delete(underId);
          }
          selectedIdsRef.current = next;
          onSelectedIdsChange(next);
          soundEngine.playSelect(mode === 'select');
          suppressClickRef.current = true;
          setDrag(null);
          setSwipeSelecting({ mode, visited });
          return;
        }
        // On touch in playing phase (without long-press), only start drag if pulling upward (drag-to-play)
        if (dy > 0) return;
      }

      const activateThreshold = drag.pointerType === 'mouse' ? 8 : drag.allowTouchReorder ? 10 : 16;
      const movedEnough = drag.active || dist >= activateThreshold;

      const rawDockRect = dockRef.current?.getBoundingClientRect();
      const dockRect = rawDockRect ? vp.rectToStage(rawDockRect) : undefined;
      const isOverTable =
        phase === 'playing' &&
        isHumanTurn &&
        dockRect !== undefined &&
        pt.y < dockRect.top - 16;

      const targetIdx = computeInsertIndexFromClient(e.clientX, e.clientY);

      setDrag((prev) =>
        prev
          ? {
              ...prev,
              currentX: pt.x,
              currentY: pt.y,
              active: movedEnough,
              overPlayZone: movedEnough && isOverTable,
              targetSlotIndex: targetIdx,
            }
          : null,
      );
    };

    const handleUp = () => {
      setDrag((current) => {
        if (!current) return null;
        if (!current.active) return null;

        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 120);

        if (current.overPlayZone && phase === 'playing' && isHumanTurn) {
          if (onPlayDirectCards && onPlayDirectCards(current.draggedCards)) {
            return null;
          }
          onSelectedIdsChange(new Set(current.draggedCardIds));
          soundEngine.playSelect(true);
          return null;
        }

        // In playing phase on touch without long-press reorder mode, cancel cleanly if released inside HandDock
        if (current.pointerType !== 'mouse' && !current.allowTouchReorder) {
          return null;
        }

        const draggedSet = new Set(current.draggedCardIds);
        const movingMultipleSingleSlots =
          current.draggedCardIds.length > 1 &&
          slots[current.sourceSlotIndex]?.cardIds.length === 1;

        if (movingMultipleSingleSlots) {
          const remainingSlots: HandSlot[] = [];
          let slotsBeforeTarget = 0;
          slots.forEach((sl, idx) => {
            const kept = sl.cardIds.filter((id) => !draggedSet.has(id));
            if (kept.length > 0) {
              remainingSlots.push({ ...sl, cardIds: kept });
              if (idx < current.targetSlotIndex) slotsBeforeTarget++;
            }
          });
          const insertedSlots: HandSlot[] = current.draggedCardIds.map((id) => ({
            id: `s-${id}`,
            cardIds: [id],
          }));
          remainingSlots.splice(slotsBeforeTarget, 0, ...insertedSlots);
          onSlotsChange(remainingSlots);
          soundEngine.playSlot();
        } else {
          const next = slots.slice();
          const [moved] = next.splice(current.sourceSlotIndex, 1);
          const insertAt =
            current.targetSlotIndex > current.sourceSlotIndex
              ? current.targetSlotIndex - 1
              : current.targetSlotIndex;
          next.splice(Math.max(0, Math.min(next.length, insertAt)), 0, moved);
          onSlotsChange(next);
          soundEngine.playSlot();
        }

        return null;
      });
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [
    drag,
    slots,
    phase,
    isHumanTurn,
    vp,
    computeInsertIndexFromClient,
    onSlotsChange,
    onSelectedIdsChange,
    onPlayDirectCards,
  ]);

  // Global touch & Shift+mouse swipe-to-select tracker (uses elementFromPoint so touch works across sibling cards!)
  useEffect(() => {
    if (!swipeSelecting) return;

    const handleSwipeMove = (e: PointerEvent) => {
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-card-id]');
      const cardId = el?.getAttribute('data-card-id');
      if (!cardId || swipeSelecting.visited.has(cardId)) return;
      swipeSelecting.visited.add(cardId);
      const next = new Set(selectedIdsRef.current);
      if (swipeSelecting.mode === 'select') next.add(cardId);
      else next.delete(cardId);
      selectedIdsRef.current = next;
      onSelectedIdsChange(next);
      soundEngine.playSelect(swipeSelecting.mode === 'select');
    };

    const stop = () => {
      setSwipeSelecting(null);
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 80);
    };

    window.addEventListener('pointermove', handleSwipeMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointermove', handleSwipeMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, [swipeSelecting, onSelectedIdsChange]);

  // ===== COMPLETE VIM-STYLE KEYBOARD ENGINE (H J K L + Ergonomic Card Hotkeys) =====
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Ignore if typing inside an input/select
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key;
      const lower = key.toLowerCase();

      // 1. Drawing Phase with Flipped Card Waiting for Manual Placement:
      //    h / ArrowLeft  -> slide insertion marker left
      //    l / ArrowRight -> slide insertion marker right
      if (pendingDraw) {
        if (lower === 'h' || key === 'ArrowLeft') {
          e.preventDefault();
          setKeyboardActive(true);
          onInsertCursorChange(Math.max(0, insertCursorIdx - 1));
          soundEngine.playSelect(true);
          return;
        }
        if (lower === 'l' || key === 'ArrowRight') {
          e.preventDefault();
          setKeyboardActive(true);
          onInsertCursorChange(Math.min(slots.length, insertCursorIdx + 1));
          soundEngine.playSelect(true);
          return;
        }
      }

      // 2. Vim Shift+H / Shift+L: Physically reorder focused card/stack left or right!
      if (key === 'H') {
        e.preventDefault();
        setKeyboardActive(true);
        moveFocusedSlot(-1);
        return;
      }
      if (key === 'L') {
        e.preventDefault();
        setKeyboardActive(true);
        moveFocusedSlot(1);
        return;
      }

      // 3. Vim H / L (and Left/Right Arrows): Navigate focus cursor across hand
      if (lower === 'h' || key === 'ArrowLeft') {
        if (slots.length === 0) return;
        e.preventDefault();
        setKeyboardActive(true);
        setFocusedSlotIdx((i) => Math.max(0, i - 1));
        return;
      }
      if (lower === 'l' || key === 'ArrowRight') {
        if (slots.length === 0) return;
        e.preventDefault();
        setKeyboardActive(true);
        setFocusedSlotIdx((i) => Math.min(slots.length - 1, i + 1));
        return;
      }

      // 4. Vim K / J (and Up/Down Arrows): Lift (select) / Lower (deselect) focused card or stack!
      if (lower === 'k' || key === 'ArrowUp') {
        const slot = slots[focusedSlotIdx];
        if (!slot) return;
        e.preventDefault();
        setKeyboardActive(true);
        setSlotSelection(slot, true);
        return;
      }
      if (lower === 'j' || key === 'ArrowDown') {
        const slot = slots[focusedSlotIdx];
        if (!slot) return;
        e.preventDefault();
        setKeyboardActive(true);
        setSlotSelection(slot, false);
        return;
      }

      // 5. Space during non-drawing: toggle focused card/stack selection
      if (e.code === 'Space' && phase !== 'drawing') {
        const slot = slots[focusedSlotIdx];
        if (!slot) return;
        e.preventDefault();
        setKeyboardActive(true);
        toggleWholeStackSelection(slot);
        return;
      }

      // 6. Enter during playing: Play selected cards, or Pass automatically when no card can beat the table!
      if (key === 'Enter' && phase === 'playing' && isHumanTurn) {
        if (canPlaySelected) {
          e.preventDefault();
          onPlaySelected();
          return;
        }
        if (canPass && mustPass) {
          e.preventDefault();
          onPass();
          return;
        }
      }

      // 7. Action & Hand Organization Hotkeys
      if (lower === 'p' && phase === 'playing' && isHumanTurn && canPass) {
        e.preventDefault();
        onPass();
        return;
      }
      if (
        lower === 't' &&
        (phase === 'playing' || phase === 'tribute' || phase === 'burying' || phase === 'bidding') &&
        isHumanTurn
      ) {
        e.preventDefault();
        onHint();
        return;
      }
      if (lower === 'g' && selectedIds.size >= 2) {
        e.preventDefault();
        handleGroupSelected();
        return;
      }
      if (key === 'U') {
        e.preventDefault();
        handleExpandAllStacks();
        return;
      }
      if (lower === 'u') {
        const slot = slots[focusedSlotIdx];
        if (slot && slot.cardIds.length > 1) {
          e.preventDefault();
          handleExpandStack(focusedSlotIdx);
        }
        return;
      }
      if (lower === 'r') {
        e.preventDefault();
        onSortByRank();
        return;
      }
      if (lower === 'f') {
        e.preventDefault();
        onSortBySuit();
        return;
      }
      if (lower === 'm' && interpretationOptions.length > 1 && onSelectInterpretationKey) {
        e.preventDefault();
        const curIdx = interpretationOptions.findIndex((o) => o.key === selectedInterpretationKey);
        const nextOpt = interpretationOptions[(curIdx + 1) % interpretationOptions.length];
        if (nextOpt) onSelectInterpretationKey(nextOpt.key);
        soundEngine.playSelect(true);
        return;
      }
      if (lower === 'x' || key === 'Escape') {
        if (selectedIds.size > 0) {
          e.preventDefault();
          onSelectedIdsChange(new Set());
          soundEngine.playSelect(false);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    pendingDraw,
    insertCursorIdx,
    onInsertCursorChange,
    slots,
    focusedSlotIdx,
    phase,
    isHumanTurn,
    canPlaySelected,
    canPass,
    mustPass,
    selectedIds,
    interpretationOptions,
    selectedInterpretationKey,
    onSelectInterpretationKey,
    moveFocusedSlot,
    setSlotSelection,
    toggleWholeStackSelection,
    onPlaySelected,
    onPass,
    onHint,
    handleGroupSelected,
    handleExpandStack,
    handleExpandAllStacks,
    onSortByRank,
    onSortBySuit,
    onSelectedIdsChange,
  ]);

  const hasAnyStack = slots.some((s) => s.cardIds.length > 1);
  const isWaitingManualPlacement = Boolean(pendingDraw || externalDraggingDraw);

  const statusToneClasses: Record<typeof selectionStatusTone, string> = {
    neutral: 'bg-slate-900/75 border-white/15 text-slate-200',
    valid: 'bg-emerald-950/85 border-emerald-400/55 text-emerald-200 shadow-[0_0_18px_rgba(52,211,153,0.28)]',
    invalid: 'bg-rose-950/85 border-rose-400/50 text-rose-200',
    info: 'bg-amber-950/85 border-amber-400/55 text-amber-200',
  };

  return (
    <div
      ref={dockRef}
      onContextMenu={(e) => {
        e.preventDefault();
        if (selectedIds.size > 0) {
          onSelectedIdsChange(new Set());
          soundEngine.playSelect(false);
        }
      }}
      onPointerDown={() => setKeyboardActive(false)}
      className={`relative w-full flex flex-col items-center z-30 select-none ${
        vp.isCompactHeight ? 'pb-0.5 pt-0' : 'pb-2 pt-0.5'
      }`}
    >
      {/* Floating Drop-To-Play Banner when dragging cards upward onto the felt */}
      {drag?.active && drag.overPlayZone && (
        <div className="fixed top-[50%] left-1/2 -translate-x-1/2 -translate-y-1/2 z-50 pointer-events-none px-7 py-3 rounded-2xl salon-glass border-amber-300/80 shadow-[0_0_40px_rgba(244,198,108,0.5)] flex items-center gap-2.5 animate-pulse">
          <Send className="w-5 h-5 text-amber-300" />
          <span className="font-serif-jp text-lg font-bold text-amber-100 tracking-wider">
            {canPlaySelected ? `松手出牌 · ${selectionStatusText}` : '松手选中此牌组'}
          </span>
        </div>
      )}

      {/* Action Bar Row */}
      <div
        className={`flex items-center justify-center max-w-full px-2 ${
          vp.isCompactHeight
            ? 'flex-nowrap overflow-x-auto gap-1.5 mb-0.5 min-h-[28px]'
            : 'flex-wrap gap-1.5 md:gap-2.5 mb-1.5 min-h-[36px] md:min-h-[38px]'
        }`}
      >
        {selectionStatusText && (
          <div
            className={`${
              vp.isCompactHeight ? 'px-2.5 py-0.5 text-[11px]' : 'px-3 py-1 text-xs'
            } rounded-full border font-bold tracking-wide flex items-center gap-1 transition-all whitespace-nowrap shrink-0 ${statusToneClasses[selectionStatusTone]}`}
          >
            <Sparkles className="w-3 h-3 opacity-90 shrink-0" />
            <span>{selectionStatusText}</span>
          </div>
        )}

        {interpretationOptions.length > 1 && onSelectInterpretationKey && (
          <div className="flex items-center gap-1 px-2 py-0.5 md:py-1 rounded-full salon-glass border-amber-300/45 shrink-0">
            <span className="text-[10px] md:text-[11px] text-amber-300 font-semibold px-1 whitespace-nowrap">配牌指定：</span>
            {interpretationOptions.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => onSelectInterpretationKey(opt.key)}
                className={`px-2 py-0.5 rounded-full text-[10px] md:text-[11px] font-bold transition cursor-pointer whitespace-nowrap ${
                  selectedInterpretationKey === opt.key
                    ? 'bg-amber-400 text-slate-950 shadow'
                    : opt.canBeat
                      ? 'bg-white/10 text-amber-100 hover:bg-white/20'
                      : 'bg-white/5 text-slate-400 hover:bg-white/10'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}

        {specialActionBar}

        {phase === 'playing' && isHumanTurn && (
          <div className={`flex items-center justify-center ${vp.isCompactHeight ? 'flex-nowrap gap-1.5 shrink-0' : 'flex-wrap gap-1.5 md:gap-2.5'}`}>
            {canPass && (
              <button
                type="button"
                onClick={onPass}
                className={`flex items-center gap-1 md:gap-1.5 ${
                  vp.isCompactHeight ? 'px-2.5 py-1 text-[11px]' : 'px-3 md:px-5 py-1.5 text-xs md:text-sm'
                } rounded-xl font-bold shadow-lg active:scale-95 transition cursor-pointer whitespace-nowrap ${
                  mustPass
                    ? 'bg-gradient-to-r from-amber-500/85 to-rose-500/85 hover:from-amber-400 hover:to-rose-400 border border-amber-200/70 text-slate-950'
                    : 'bg-slate-800/85 hover:bg-slate-700/90 border border-slate-400/35 text-slate-100'
                }`}
              >
                <SkipForward className="w-3.5 h-3.5 md:w-4 md:h-4" />
                不出<span className="hidden lg:inline">{mustPass ? ' (Enter / P)' : ' (P)'}</span>
              </button>
            )}

            {/* N-Step AI Hint Split Button + Strength Popover */}
            <div ref={hintPopoverRef} className="relative flex items-center shrink-0">
              <button
                type="button"
                disabled={hintLoading}
                onClick={onHint}
                className={`flex items-center gap-1 md:gap-1.5 ${
                  vp.isCompactHeight ? 'pl-2.5 pr-2 py-1 text-[11px]' : 'pl-3 md:pl-4 pr-2.5 md:pr-3 py-1.5 text-xs md:text-sm'
                } rounded-l-xl bg-indigo-900/80 hover:bg-indigo-800/90 border border-indigo-300/40 border-r-0 text-indigo-100 font-bold shadow-lg active:scale-95 transition cursor-pointer disabled:opacity-75 whitespace-nowrap`}
              >
                {hintLoading ? (
                  <Loader2 className="w-3.5 h-3.5 md:w-4 md:h-4 text-amber-300 animate-spin" />
                ) : (
                  <Lightbulb className="w-3.5 h-3.5 md:w-4 md:h-4 text-amber-300" />
                )}
                {hintLoading ? '推演中…' : '提示'}
                <span className="hidden lg:inline">{hintLoading ? '' : ' (T)'}</span>
              </button>
              <button
                type="button"
                aria-label="调整提示推演强度"
                title={`提示推演强度：N=${hintConfig.depthN} 步 · ${VISION_LABELS[hintConfig.vision].short}`}
                onClick={() => setHintSettingsOpen((v) => !v)}
                className={`flex items-center gap-1 ${
                  vp.isCompactHeight ? 'px-1.5 py-1 text-[10px]' : 'px-2 md:px-2.5 py-1.5 text-[11px] md:text-xs'
                } rounded-r-xl border font-black shadow-lg transition cursor-pointer whitespace-nowrap ${
                  hintSettingsOpen
                    ? 'bg-amber-400/28 border-amber-300 text-amber-100'
                    : 'bg-indigo-950/90 hover:bg-indigo-800/90 border-indigo-300/40 text-amber-200/90'
                }`}
              >
                <span>N={hintConfig.depthN}</span>
                <SlidersHorizontal className="w-3 h-3" />
              </button>

              {hintSettingsOpen && onUpdateHintConfig && (() => {
                const panel = (
                  <div
                    data-testid="handdock-hint-panel"
                    onClick={(e) => e.stopPropagation()}
                    className={`${
                      vp.width >= 1024
                        ? 'absolute left-1/2 -translate-x-1/2 bottom-full mb-2.5 z-[80] w-[336px] max-h-[80vh]'
                        : 'relative z-[96] w-[min(324px,calc(100%-24px))] max-h-[90%]'
                    } overflow-y-auto rounded-2xl salon-glass border-amber-300/55 p-3.5 md:p-4 shadow-2xl space-y-2.5 text-left`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex items-center gap-1.5 font-bold text-amber-100 whitespace-nowrap">
                        <Brain className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                        提示推演强度
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="font-black text-amber-300 whitespace-nowrap">
                          N={hintConfig.depthN}步 · {getDepthTitle(hintConfig.depthN)}
                        </span>
                        <button
                          type="button"
                          aria-label="关闭提示推演强度"
                          onClick={() => setHintSettingsOpen(false)}
                          className="p-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/15 text-slate-200 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <input
                      type="range"
                      min={1}
                      max={120}
                      step={1}
                      value={hintConfig.depthN}
                      onChange={(e) => onUpdateHintConfig({ depthN: Number(e.target.value) })}
                      className="w-full accent-amber-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
                    />

                    <div className="grid grid-cols-6 gap-1 text-[10px]">
                      {[4, 8, 16, 32, 60, 120].map((presetN) => (
                        <button
                          key={presetN}
                          type="button"
                          onClick={() => onUpdateHintConfig({ depthN: presetN })}
                          className={`py-1 rounded-lg border transition cursor-pointer whitespace-nowrap ${
                            hintConfig.depthN === presetN
                              ? 'bg-amber-400/25 border-amber-300 text-amber-100 font-bold'
                              : 'bg-slate-900/70 border-white/10 text-slate-400 hover:text-white'
                          }`}
                        >
                          {presetN}步
                        </button>
                      ))}
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-white/10">
                      <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-200">
                        <Eye className="w-3 h-3 text-sky-300" />
                        提示视野
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(['none', 'teammate', 'all'] as VisionMode[]).map((vm) => (
                          <button
                            key={vm}
                            type="button"
                            onClick={() => onUpdateHintConfig({ vision: vm })}
                            className={`py-1.5 rounded-xl text-[11px] font-bold border transition cursor-pointer whitespace-nowrap ${
                              hintConfig.vision === vm
                                ? 'bg-amber-400/28 border-amber-300 text-amber-100'
                                : 'bg-slate-900/70 border-white/10 text-slate-400 hover:text-white'
                            }`}
                          >
                            {VISION_LABELS[vm].short}
                          </button>
                        ))}
                      </div>
                    </div>

                    {vp.width < 1024 && (
                      <button
                        type="button"
                        onClick={() => setHintSettingsOpen(false)}
                        className="w-full py-1.5 rounded-xl bg-amber-400/22 hover:bg-amber-400/32 border border-amber-300/55 text-amber-100 text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        完成
                      </button>
                    )}
                  </div>
                );

                return vp.width >= 1024
                  ? panel
                  : createPortal(
                      <div
                        data-testid="hint-settings-backdrop"
                        onClick={() => setHintSettingsOpen(false)}
                        className="fixed inset-0 z-[95] bg-black/60 flex items-center justify-center p-3"
                      >
                        {panel}
                      </div>,
                      getStageRoot(),
                    );
              })()}
            </div>

            {hintSuggestion && (
              <div className={`${vp.isCompactHeight ? 'px-2 py-0.5 text-[10px]' : 'px-3 py-1 text-xs'} rounded-full bg-indigo-950/85 border border-indigo-300/40 text-amber-200 font-bold shadow whitespace-nowrap`}>
                {hintSuggestion}
              </div>
            )}

            <button
              type="button"
              disabled={!canPlaySelected}
              onClick={onPlaySelected}
              className={`flex items-center gap-1 md:gap-1.5 ${
                vp.isCompactHeight ? 'px-3.5 py-1 text-[11px]' : 'px-5 md:px-7 py-1.5 text-xs md:text-sm'
              } rounded-xl font-black tracking-wider shadow-xl transition whitespace-nowrap ${
                canPlaySelected
                  ? 'bg-gradient-to-r from-amber-400 via-amber-500 to-rose-500 hover:brightness-110 text-[#180d05] border border-amber-200/80 active:scale-95 cursor-pointer shadow-[0_6px_24px_rgba(245,158,11,0.45)]'
                  : 'bg-slate-800/55 border border-white/10 text-slate-500 cursor-not-allowed'
              }`}
            >
              <Send className="w-3.5 h-3.5 md:w-4 md:h-4" />
              出牌<span className="hidden lg:inline"> (Enter)</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Interactive Card Rail (106x152px desktop · 62x90px mobile landscape · 72x104px 2-row portrait!) */}
      <div
        onPointerMove={(e) => {
          if (pendingDraw && !drag) {
            onInsertCursorChange(computeInsertIndexFromClient(e.clientX, e.clientY));
          }
        }}
        onPointerLeave={() => {
          setHoveredSlotIdx(null);
        }}
        onClick={(e) => {
          if (pendingDraw && !drag?.active && !suppressClickRef.current) {
            e.stopPropagation();
            const idx = computeInsertIndexFromClient(e.clientX, e.clientY);
            onInsertPendingAtSlot(idx);
          }
        }}
        className={`relative flex items-end justify-center w-full px-2 md:px-6 touch-none ${
          vp.isCompactHeight ? 'pt-3 pb-0' : useCompactCard ? 'pt-5 pb-1' : 'pt-8 pb-1 min-h-[192px]'
        } ${isWaitingManualPlacement ? 'cursor-copy' : ''}`}
      >
        {slots.length === 0 ? (
          <div
            className={`w-[min(360px,calc(100%-24px))] ${
              vp.isCompactHeight ? 'h-[86px]' : useCompactCard ? 'h-[108px]' : 'h-[152px]'
            } rounded-2xl border-2 border-dashed flex flex-col items-center justify-center gap-1.5 transition px-4 text-center ${
              isWaitingManualPlacement
                ? 'border-amber-300/85 bg-amber-400/15 text-amber-100 shadow-[0_0_24px_rgba(244,198,108,0.28)]'
                : 'border-amber-200/25 bg-slate-950/35 text-amber-100/55'
            }`}
          >
            <span className="text-xs md:text-sm font-bold">
              {isWaitingManualPlacement ? '点击此处放入第一张手牌' : '点击上方牌堆摸牌'}
            </span>
          </div>
        ) : (
          <div
            ref={railRef}
            style={{ width: `${totalRailWidth}px`, height: `${railHeightPx}px` }}
            className="relative flex items-end touch-none"
          >
            {/* Glowing insertion guide line (during manual draw placement OR drag-reordering) */}
            {(isWaitingManualPlacement || (drag?.active && !drag.overPlayZone)) && (() => {
              const targetIdx = drag?.active
                ? drag.targetSlotIndex
                : Math.max(0, Math.min(slots.length, insertCursorIdx));
              const guideRow = useTwoRows && targetIdx > row0Count ? 1 : 0;
              const guideCol = guideRow === 1 ? targetIdx - row0Count : targetIdx;
              const guideRowWidth = guideRow === 1 ? row1Width : row0Width;
              const guideOffset = Math.round((totalRailWidth - guideRowWidth) / 2);
              const guideLeft = guideOffset + guideCol * slotStepPx - 2;
              const guideBottom = useTwoRows && guideRow === 0 ? 62 : 0;
              return (
                <div
                  style={{
                    left: `${guideLeft}px`,
                    bottom: `${guideBottom}px`,
                    height: `${cardHeight + 14}px`,
                  }}
                  className="absolute w-1.5 rounded-full bg-gradient-to-b from-amber-200 via-amber-400 to-rose-400 shadow-[0_0_16px_rgba(251,191,36,0.95)] z-50 pointer-events-none transition-[left,bottom] duration-100"
                >
                  <div className="absolute -top-5 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full bg-amber-400 text-[#1a1004] text-[10px] font-black whitespace-nowrap shadow">
                    {drag?.active ? '移至此' : '插入此处'}
                  </div>
                </div>
              );
            })()}

            {slots.map((slot, slotIdx) => {
              const isStack = slot.cardIds.length > 1;
              const isBeingDragged =
                drag?.active && slot.cardIds.every((id) => drag.draggedCardIds.includes(id));

              const activeGapIdx = drag?.active
                ? drag.overPlayZone
                  ? null
                  : drag.targetSlotIndex
                : isWaitingManualPlacement
                  ? Math.max(0, Math.min(slots.length, insertCursorIdx))
                  : null;

              const activeSpreadOrigin =
                hoveredSlotIdx !== null
                  ? hoveredSlotIdx
                  : keyboardActive && !isWaitingManualPlacement
                    ? focusedSlotIdx
                    : null;

              const rowIdx = useTwoRows && slotIdx >= row0Count ? 1 : 0;
              const colInRow = useTwoRows && rowIdx === 1 ? slotIdx - row0Count : slotIdx;
              const thisRowWidth = rowIdx === 1 ? row1Width : row0Width;
              const rowCenterOffset = Math.round((totalRailWidth - thisRowWidth) / 2);

              let gapShift = 0;
              if (!useTwoRows) {
                if (activeGapIdx !== null) {
                  if (slotIdx < activeGapIdx) gapShift = -11;
                  else gapShift = 15;
                } else if (
                  !useCompactCard &&
                  activeSpreadOrigin !== null &&
                  !isWaitingManualPlacement &&
                  !drag?.active &&
                  slotStepPx < 56 &&
                  slotIdx > activeSpreadOrigin
                ) {
                  gapShift = 44;
                }
              }

              const leftPx = rowCenterOffset + colInRow * slotStepPx + gapShift;
              const baseBottomPx = useTwoRows ? (rowIdx === 0 ? 62 : 0) : 0;
              const normPos = slots.length > 1 ? (slotIdx / (slots.length - 1)) * 2 - 1 : 0;
              const archTiltDeg = !useCompactCard && !isStack && slots.length >= 6 ? normPos * 1.7 : 0;
              const archDropPx = !useCompactCard && !isStack && slots.length >= 6 ? Math.round(normPos * normPos * 5) : 0;
              const isFocused = keyboardActive && focusedSlotIdx === slotIdx && !isWaitingManualPlacement;
              const slotZIndex = useTwoRows ? (rowIdx === 0 ? colInRow + 1 : 50 + colInRow) : slotIdx + 1;

              if (!isStack) {
                const cardId = slot.cardIds[0];
                const card = cardById.get(cardId);
                if (!card) return null;
                const isSelected = selectedIds.has(card.id);
                const isHovered = !useCompactCard && hoveredSlotIdx === slotIdx && !isWaitingManualPlacement && !drag?.active;
                const liftPx = useCompactCard ? 16 : 26;

                return (
                  <div
                    key={slot.id}
                    data-testid="hand-card-slot"
                    style={{
                      left: `${leftPx}px`,
                      bottom: `${baseBottomPx - archDropPx}px`,
                      zIndex: slotZIndex,
                      transform: isSelected
                        ? `translateY(-${liftPx}px) rotate(${archTiltDeg * 0.3}deg)`
                        : isHovered || isFocused
                          ? 'translateY(-14px)'
                          : `rotate(${archTiltDeg}deg)`,
                    }}
                    onMouseEnter={() => { if (!useCompactCard) setHoveredSlotIdx(slotIdx); }}
                    className={`absolute transition-[left,transform,opacity] duration-150 ease-out ${
                      isBeingDragged ? 'opacity-25 scale-95' : ''
                    }`}
                  >
                    {/* Crisp Vim Keyboard Focus Caret */}
                    {isFocused && (
                      <div className="absolute -top-5 left-3 z-50 px-1.5 py-[1px] rounded bg-sky-400 text-slate-950 text-[9px] font-black shadow pointer-events-none">
                        ▼
                      </div>
                    )}

                    <PlayingCard
                      card={card}
                      size={cardSize}
                      selected={isSelected}
                      focused={isFocused}
                      badges={getCardBadges(card)}
                      className={isWaitingManualPlacement ? 'cursor-copy' : 'cursor-pointer'}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        setFocusedSlotIdx(slotIdx);
                        if (e.shiftKey && !pendingDraw) {
                          const mode = isSelected ? 'deselect' : 'select';
                          const next = new Set(selectedIds);
                          if (mode === 'select') next.add(card.id);
                          else next.delete(card.id);
                          onSelectedIdsChange(next);
                          soundEngine.playSelect(mode === 'select');
                          setSwipeSelecting({ mode, visited: new Set([card.id]) });
                          return;
                        }
                        const draggedIds =
                          isSelected && selectedIds.size > 1
                            ? slots.flatMap((s) => s.cardIds).filter((id) => selectedIds.has(id))
                            : [card.id];
                        const draggedCards = draggedIds
                          .map((id) => cardById.get(id))
                          .filter((c): c is Card => Boolean(c));
                        const pt = vp.toStagePoint(e.clientX, e.clientY);
                        setDrag({
                          sourceSlotIndex: slotIdx,
                          sourceCardId: card.id,
                          initiallySelected: isSelected,
                          pointerType: e.pointerType,
                          allowTouchReorder: phase === 'drawing' || e.pointerType === 'mouse',
                          draggedCardIds: draggedIds,
                          draggedCards,
                          startX: pt.x,
                          startY: pt.y,
                          currentX: pt.x,
                          currentY: pt.y,
                          active: false,
                          overPlayZone: false,
                          targetSlotIndex: slotIdx,
                        });
                      }}
                      onPointerEnter={() => {
                        if (swipeSelecting && !swipeSelecting.visited.has(card.id)) {
                          swipeSelecting.visited.add(card.id);
                          const next = new Set(selectedIds);
                          if (swipeSelecting.mode === 'select') next.add(card.id);
                          else next.delete(card.id);
                          onSelectedIdsChange(next);
                          soundEngine.playSelect(swipeSelecting.mode === 'select');
                        }
                      }}
                      onClick={(e) => {
                        if (pendingDraw || suppressClickRef.current) return;
                        if (e.shiftKey) return;
                        e.stopPropagation();
                        setFocusedSlotIdx(slotIdx);
                        toggleCardSelection(card.id);
                      }}
                    />
                  </div>
                );
              }

              // CUSTOM VERTICAL STACK COLUMN (理成一列)
              const stackCards = slot.cardIds
                .map((id) => cardById.get(id))
                .filter((c): c is Card => Boolean(c));
              const allStackSelected = stackCards.every((c) => selectedIds.has(c.id));
              const stackStepY = Math.min(useCompactCard ? 14 : 20, Math.max(12, Math.floor((useCompactCard ? 54 : 84) / stackCards.length)));

              return (
                <div
                  key={slot.id}
                  data-testid="hand-stack-slot"
                  style={{
                    left: `${leftPx}px`,
                    bottom: `${baseBottomPx}px`,
                    zIndex: slotZIndex,
                    width: `${cardWidth}px`,
                    height: `${cardHeight + (stackCards.length - 1) * stackStepY}px`,
                  }}
                  onMouseEnter={() => { if (!useCompactCard) setHoveredSlotIdx(slotIdx); }}
                  className={`absolute transition-[left,transform,opacity] duration-150 ${
                    isBeingDragged ? 'opacity-25 scale-95' : ''
                  } ${allStackSelected ? '-translate-y-4' : isFocused ? '-translate-y-2' : ''}`}
                >
                  <div
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      setFocusedSlotIdx(slotIdx);
                      const pt = vp.toStagePoint(e.clientX, e.clientY);
                      setDrag({
                        sourceSlotIndex: slotIdx,
                        sourceCardId: slot.cardIds[0],
                        initiallySelected: allStackSelected,
                        pointerType: e.pointerType,
                        allowTouchReorder: true,
                        draggedCardIds: slot.cardIds.slice(),
                        draggedCards: stackCards,
                        startX: pt.x,
                        startY: pt.y,
                        currentX: pt.x,
                        currentY: pt.y,
                        active: false,
                        overPlayZone: false,
                        targetSlotIndex: slotIdx,
                      });
                    }}
                    onClick={(e) => {
                      if (pendingDraw || suppressClickRef.current) return;
                      e.stopPropagation();
                      setFocusedSlotIdx(slotIdx);
                      toggleWholeStackSelection(slot);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      handleExpandStack(slotIdx);
                    }}
                    title="单击全选此列 · 拖动或 Shift+H/L 移动整列 · 双击或按 U 展开"
                    className={`absolute top-1 right-1 z-40 px-2 py-[2px] rounded-full text-[9px] font-black whitespace-nowrap cursor-grab active:cursor-grabbing border shadow transition ${
                      allStackSelected
                        ? 'bg-amber-400 text-slate-950 border-amber-200'
                        : isFocused
                          ? 'bg-sky-400 text-slate-950 border-sky-200'
                          : 'bg-indigo-950/92 text-amber-200 border-amber-300/55 hover:bg-indigo-900'
                    }`}
                  >
                    组·{stackCards.length}张
                  </div>

                  {stackCards.map((card, cIdx) => {
                    const isSel = selectedIds.has(card.id);
                    return (
                      <div
                        key={card.id}
                        style={{ top: `${cIdx * stackStepY}px`, zIndex: cIdx + 1 }}
                        className={`absolute left-0 transition-transform duration-150 ${
                          isSel && !allStackSelected ? '-translate-x-1.5' : ''
                        }`}
                      >
                        <PlayingCard
                          card={card}
                          size={cardSize}
                          selected={isSel}
                          focused={isFocused && cIdx === stackCards.length - 1}
                          badges={getCardBadges(card)}
                          className="cursor-pointer"
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            setFocusedSlotIdx(slotIdx);
                            const pt = vp.toStagePoint(e.clientX, e.clientY);
                            setDrag({
                              sourceSlotIndex: slotIdx,
                              sourceCardId: card.id,
                              initiallySelected: isSel,
                              pointerType: e.pointerType,
                              allowTouchReorder: true,
                              draggedCardIds: slot.cardIds.slice(),
                              draggedCards: stackCards,
                              startX: pt.x,
                              startY: pt.y,
                              currentX: pt.x,
                              currentY: pt.y,
                              active: false,
                              overPlayZone: false,
                              targetSlotIndex: slotIdx,
                            });
                          }}
                          onClick={(e) => {
                            if (pendingDraw || suppressClickRef.current) return;
                            e.stopPropagation();
                            setFocusedSlotIdx(slotIdx);
                            toggleCardSelection(card.id);
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleExpandStack(slotIdx);
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Tactile Hand Organization Toolbar + Compact Vim Shortcut Legend */}
      <div className={`${vp.isCompactHeight ? 'mt-0.5 text-[10px]' : 'mt-1 text-[11px]'} flex items-center justify-center gap-1.5 md:gap-2 max-w-full px-2`}>
        {compactToolbarLeft}
        <div className={`flex items-center gap-1 ${vp.isCompactHeight ? 'px-2 py-0.5' : 'px-2.5 py-1'} rounded-full salon-glass border-amber-300/25 overflow-x-auto`}>
          <button
            type="button"
            onClick={onSortByRank}
            className="flex items-center gap-1 px-1.5 md:px-2 py-0.5 rounded-full hover:bg-amber-400/20 text-amber-100/90 transition cursor-pointer whitespace-nowrap"
            title="按当前点数大小理牌（快捷键 R）"
          >
            <ArrowUpDown className="w-3 h-3 text-amber-300" />
            按点数{!vp.isMobileDevice && vp.width >= 768 && <span> (R)</span>}
          </button>
          <span className="text-white/15">|</span>
          <button
            type="button"
            onClick={onSortBySuit}
            className="flex items-center gap-1 px-1.5 md:px-2 py-0.5 rounded-full hover:bg-amber-400/20 text-amber-100/90 transition cursor-pointer whitespace-nowrap"
            title="按花色整理手牌（快捷键 F）"
          >
            <LayoutGrid className="w-3 h-3 text-amber-300" />
            按花色{!vp.isMobileDevice && vp.width >= 768 && <span> (F)</span>}
          </button>
          <span className="text-white/15">|</span>
          <button
            type="button"
            disabled={selectedIds.size < 2}
            onClick={handleGroupSelected}
            className={`flex items-center gap-1 px-1.5 md:px-2 py-0.5 rounded-full transition whitespace-nowrap ${
              selectedIds.size >= 2
                ? 'bg-amber-400/20 hover:bg-amber-400/35 text-amber-200 cursor-pointer font-semibold'
                : 'text-slate-500 cursor-not-allowed'
            }`}
            title="将已选牌叠成一列（快捷键 G）"
          >
            <Layers className="w-3 h-3" />
            叠为一列{!vp.isMobileDevice && vp.width >= 768 && <span> (G)</span>}
          </button>
          {hasAnyStack && (
            <>
              <span className="text-white/15">|</span>
              <button
                type="button"
                onClick={handleExpandAllStacks}
                className="flex items-center gap-1 px-2 py-0.5 rounded-full hover:bg-amber-400/20 text-amber-100/90 transition cursor-pointer"
                title="展开全部叠放列（快捷键 Shift+U）"
              >
                <Ungroup className="w-3 h-3 text-amber-300" />
                展开全部
              </button>
            </>
          )}
          {selectedIds.size > 0 && (
            <>
              <span className="text-white/15">|</span>
              <button
                type="button"
                onClick={() => {
                  onSelectedIdsChange(new Set());
                  soundEngine.playSelect(false);
                }}
                className="flex items-center gap-1 px-2 py-0.5 rounded-full hover:bg-rose-400/20 text-rose-200 transition cursor-pointer"
                title="清空当前选牌（快捷键 X / Esc / 右键）"
              >
                <RotateCcw className="w-3 h-3" />
                重选 ({selectedIds.size})
              </button>
            </>
          )}
        </div>

        <div className="hidden xl:flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-950/60 border border-white/10 text-slate-400">
          <Keyboard className="w-3 h-3 text-sky-300/85" />
          <span>h/l 选牌 · k/j 抬放 · H/L 移位 · Space/Enter 确认 · P 过 · T 提示</span>
        </div>
      </div>

      {/* Floating Drag Ghost Layer */}
      {drag?.active && (
        <div
          style={{
            left: `${drag.currentX - Math.round(cardWidth / 2)}px`,
            top: `${drag.currentY - Math.round(cardHeight / 2)}px`,
          }}
          className={`fixed pointer-events-none z-[100] flex ${
            useCompactCard ? '-space-x-9' : '-space-x-16'
          } rotate-[3deg] scale-105 drop-shadow-[0_18px_28px_rgba(0,0,0,0.65)]`}
        >
          {drag.draggedCards.slice(0, 6).map((c) => (
            <PlayingCard key={c.id} card={c} size={cardSize} selected badges={getCardBadges(c)} />
          ))}
          {drag.draggedCards.length > 6 && (
            <div className="self-center ml-3 px-2 py-1 rounded-full bg-amber-400 text-slate-950 text-xs font-black">
              +{drag.draggedCards.length - 6}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

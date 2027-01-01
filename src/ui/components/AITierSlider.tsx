import React, { useCallback, useRef } from 'react';
import type { AITierMeta } from '../../engine/ai/botTypes';
import { useViewport } from '../useViewport';
import { Brain, ChevronLeft, ChevronRight } from 'lucide-react';

interface AITierSliderProps {
  /** All ranked tiers ordered weakest -> strongest, each with winRate in (0, 1) */
  tiers: readonly AITierMeta[];
  /** Currently selected tier ID */
  value: string;
  onChange: (tierId: string) => void;
  accent?: 'amber' | 'teal';
  compact?: boolean;
  label?: string;
}

/**
 * Discrete Non-Uniform Win-Rate Slider scaled linearly to [0.00, 1.00].
 *
 * Every integrated open-source AI occupies a discrete stop whose horizontal
 * position is min-max scaled from its empirical round-robin win rate:
 *   pos = (winRate - minWinRate) / (maxWinRate - minWinRate) ∈ [0, 1]
 * so the weakest AI sits at 0, the strongest sits at 1, and all intermediate
 * tiers preserve exact proportional spacing across the full slider width.
 */
export const AITierSlider: React.FC<AITierSliderProps> = ({
  tiers,
  value,
  onChange,
  accent = 'amber',
  compact = false,
  label = 'AI 强度',
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const vp = useViewport();

  const currentIndex = Math.max(
    0,
    tiers.findIndex((t) => t.id === value),
  );
  const selected = tiers[currentIndex] ?? tiers[0];

  const minWr = tiers.length > 0 ? tiers[0].winRate : 0;
  const maxWr = tiers.length > 0 ? tiers[tiers.length - 1].winRate : 1;
  const wrSpan = maxWr - minWr;

  const toSliderPos = useCallback(
    (wr: number): number => {
      if (wrSpan <= 1e-9) return tiers.length <= 1 ? 0.5 : 0;
      return Math.max(0, Math.min(1, (wr - minWr) / wrSpan));
    },
    [minWr, wrSpan, tiers.length],
  );

  const selectNearestToRatio = useCallback(
    (rawRatio: number) => {
      if (tiers.length === 0) return;
      const ratio = Math.max(0, Math.min(1, rawRatio));
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < tiers.length; i++) {
        const d = Math.abs(toSliderPos(tiers[i].winRate) - ratio);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (tiers[bestIdx].id !== value) {
        onChange(tiers[bestIdx].id);
      }
    },
    [tiers, value, onChange, toSliderPos],
  );

  const ratioFromPointer = useCallback(
    (clientX: number, clientY: number): number => {
      const el = trackRef.current;
      if (!el) return selected ? toSliderPos(selected.winRate) : 0.5;
      const pt = vp.toStagePoint(clientX, clientY);
      const rect = vp.rectToStage(el.getBoundingClientRect());
      if (rect.width <= 0) return selected ? toSliderPos(selected.winRate) : 0.5;
      return Math.max(0, Math.min(1, (pt.x - rect.left) / rect.width));
    },
    [vp, selected, toSliderPos],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    selectNearestToRatio(ratioFromPointer(e.clientX, e.clientY));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.buttons & 1) === 0 && e.pointerType === 'mouse') return;
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    selectNearestToRatio(ratioFromPointer(e.clientX, e.clientY));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (tiers.length === 0) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.max(0, currentIndex - 1);
      onChange(tiers[next].id);
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(tiers.length - 1, currentIndex + 1);
      onChange(tiers[next].id);
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChange(tiers[0].id);
    } else if (e.key === 'End') {
      e.preventDefault();
      onChange(tiers[tiers.length - 1].id);
    }
  };

  if (!selected) return null;

  const selectedPos = toSliderPos(selected.winRate);
  const pct = selectedPos * 100;
  const midlinePct = toSliderPos(0.5) * 100;
  const isTeal = accent === 'teal';
  const fillGradient = isTeal
    ? 'from-teal-500/80 via-emerald-400 to-cyan-300'
    : 'from-amber-500/85 via-amber-400 to-sky-300';
  const badgeStyle = isTeal
    ? 'bg-teal-400/20 border-teal-300/50 text-teal-100'
    : 'bg-amber-400/20 border-amber-300/50 text-amber-100';
  const thumbRing = isTeal
    ? 'border-teal-200 bg-teal-400 shadow-[0_0_14px_rgba(45,212,191,0.75)]'
    : 'border-amber-100 bg-amber-400 shadow-[0_0_14px_rgba(251,191,36,0.8)]';

  return (
    <div className="space-y-1.5 select-none" data-testid="ai-tier-slider">
      {/* Header Row: Label + Selected Tier + Exact 0-1 Win Rate */}
      <div className="flex items-center justify-between gap-1.5 text-xs">
        <span className="flex items-center gap-1 text-slate-200 font-semibold whitespace-nowrap shrink-0">
          <Brain className={`w-3.5 h-3.5 shrink-0 ${isTeal ? 'text-teal-300' : 'text-amber-300'}`} />
          {label}
        </span>

        <div className="flex items-center gap-1 min-w-0">
          <span
            className={`px-1.5 py-[1px] rounded border text-[10px] font-black whitespace-nowrap shrink-0 ${badgeStyle}`}
          >
            T{selected.rank}
          </span>
          <span className="font-bold text-amber-50 truncate text-[11px]">{selected.name}</span>
          <span
            className={`font-mono font-black text-[11px] whitespace-nowrap shrink-0 ${
              isTeal ? 'text-teal-300' : 'text-amber-300'
            }`}
            title={`${tiers.length} 档循环赛实测胜率 ${(selected.winRate * 100).toFixed(1)}% · 滑条缩放值 ${selectedPos.toFixed(2)} · Elo ${selected.elo}`}
          >
            {(selected.winRate * 100).toFixed(1)}%
          </span>
        </div>
      </div>

      {/* Non-Uniform Discrete [0.00, 1.00] Track + Stepper Buttons */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label="降低一档 AI"
          disabled={currentIndex <= 0}
          onClick={() => currentIndex > 0 && onChange(tiers[currentIndex - 1].id)}
          className="p-0.5 rounded-md bg-slate-900/80 border border-white/12 text-slate-300 hover:text-white hover:border-amber-300/45 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer shrink-0 transition"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>

        <div className="flex-1 mx-1.5 pt-1.5 pb-1">
          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={1}
            aria-valuenow={Number(selectedPos.toFixed(3))}
            aria-valuetext={`第 ${selected.rank} 档 ${selected.name}，实测胜率 ${(selected.winRate * 100).toFixed(1)}%，滑条位置 ${selectedPos.toFixed(2)}`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onKeyDown={handleKeyDown}
            className="relative h-5 flex items-center cursor-pointer touch-none focus:outline-none group"
          >
            {/* Base [0.00 .. 1.00] Rail (min-max scaled from [minWr, maxWr]) */}
            <div className="relative w-full h-2 rounded-full bg-slate-900/90 border border-white/12 overflow-hidden">
              {/* Empirical 50% Win-Rate Benchmark Midline */}
              {minWr < 0.5 && maxWr > 0.5 && (
                <div
                  className="absolute top-0 bottom-0 w-px bg-white/30 pointer-events-none"
                  style={{ left: `${midlinePct}%` }}
                />
              )}
              {/* Active Fill up to scaled position */}
              <div
                className={`h-full rounded-full bg-gradient-to-r ${fillGradient} transition-[width] duration-150`}
                style={{ width: `${pct}%` }}
              />
            </div>

            {/* Discrete Non-Uniform Tick Stops linearly scaled to [0%, 100%] */}
            {tiers.map((tier) => {
              const isSelected = tier.id === selected.id;
              const isBelow = tier.winRate <= selected.winRate;
              const pos = toSliderPos(tier.winRate);
              const leftPct = pos * 100;
              const dotSize = tiers.length > 14 ? 'w-1.5 h-1.5' : 'w-2 h-2';
              return (
                <span
                  key={tier.id}
                  data-tier-stop={tier.rank}
                  data-win-rate={tier.winRate}
                  data-slider-pos={pos.toFixed(4)}
                  style={{ left: `${leftPct}%` }}
                  className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full pointer-events-none transition-transform ${
                    isSelected
                      ? `z-20 w-4 h-4 border-2 scale-105 ${thumbRing}`
                      : isBelow
                        ? `z-10 ${dotSize} border border-slate-950/80 ${
                            isTeal ? 'bg-teal-200/90' : 'bg-amber-200/90'
                          }`
                        : `z-10 ${dotSize} bg-slate-500/80 border border-slate-950/80`
                  }`}
                />
              );
            })}
          </div>

          {/* 0.00 (min) / 0.50 (50% benchmark) / 1.00 (max) Scale Axis */}
          <div className="relative h-3 text-[9px] font-mono text-slate-400/80 mt-0.5 leading-none">
            <span className="absolute left-0" title={`最弱档实测胜率 ${(minWr * 100).toFixed(1)}%`}>
              0 ({(minWr * 100).toFixed(0)}%)
            </span>
            {minWr < 0.5 && maxWr > 0.5 && (
              <span
                className="absolute -translate-x-1/2 text-slate-500"
                style={{ left: `${midlinePct}%` }}
                title="50% 均值基准线"
              >
                50%
              </span>
            )}
            <span className="absolute right-0" title={`最强档实测胜率 ${(maxWr * 100).toFixed(1)}%`}>
              1 ({(maxWr * 100).toFixed(0)}%)
            </span>
          </div>
        </div>

        <button
          type="button"
          aria-label="提高一档 AI"
          disabled={currentIndex >= tiers.length - 1}
          onClick={() => currentIndex < tiers.length - 1 && onChange(tiers[currentIndex + 1].id)}
          className="p-0.5 rounded-md bg-slate-900/80 border border-white/12 text-slate-300 hover:text-white hover:border-amber-300/45 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer shrink-0 transition"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Attribution & Playstyle Caption */}
      {!compact && (
        <div className="flex items-center justify-between gap-2 text-[10px] leading-snug text-slate-300/80 bg-slate-950/45 border border-white/8 rounded-lg px-2 py-1">
          <span className="truncate" title={selected.summary}>
            {selected.summary}
          </span>
          <span className="font-mono text-[9px] text-slate-400 whitespace-nowrap shrink-0">
            {selected.tierLabel} · {selected.sourceRepo.split('/')[0]}
          </span>
        </div>
      )}
    </div>
  );
};

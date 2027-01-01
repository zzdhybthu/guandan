import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GameId, HintConfig } from '../../engine/core/types';
import { getAITierMeta, getGameAITiers } from '../../engine/ai/tierMeta';
import { AITierSlider } from './AITierSlider';
import { Check, Lightbulb, SlidersHorizontal, X } from 'lucide-react';
import { getStageRoot, useViewport } from '../useViewport';

interface HintConfigControlProps {
  gameId: GameId;
  hintConfig: HintConfig;
  onChange: (patch: Partial<HintConfig>) => void;
  placement?: 'up' | 'down';
  compact?: boolean;
}

export const HintConfigControl: React.FC<HintConfigControlProps> = ({
  gameId,
  hintConfig,
  onChange,
  placement = 'up',
  compact = false,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const vp = useViewport();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    const onDocDown = (e: PointerEvent) => {
      if (vp.width >= 1024 && rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDocDown);
    return () => {
      window.removeEventListener('pointerdown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, vp.width]);

  const tiers = getGameAITiers(gameId);
  const meta = getAITierMeta(gameId, hintConfig.aiTierId);

  const panelBody = (
    <div
      data-testid="hint-config-panel"
      onClick={(e) => e.stopPropagation()}
      className={`${
        vp.width >= 1024
          ? `${placement === 'up' ? 'absolute left-0 bottom-full mb-2.5' : 'absolute right-0 top-full mt-2.5'} z-[80] w-[356px] max-h-[80vh]`
          : 'relative z-[96] w-[min(340px,calc(100%-24px))] max-h-[90%]'
      } overflow-y-auto rounded-2xl salon-glass border-amber-300/55 p-3.5 md:p-4 shadow-2xl space-y-2.5 text-left`}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-bold text-amber-100 whitespace-nowrap">提示 AI 档位选择</span>
        <button
          type="button"
          aria-label="关闭提示 AI 设置"
          onClick={() => setOpen(false)}
          className="p-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/15 text-slate-200 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <AITierSlider
        tiers={tiers}
        value={meta.id}
        onChange={(aiTierId) => onChange({ aiTierId })}
        label="提示引擎"
      />

      {vp.width < 1024 && (
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="w-full py-1.5 rounded-xl bg-amber-400/22 hover:bg-amber-400/32 border border-amber-300/55 text-amber-100 text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
        >
          <Check className="w-3.5 h-3.5" />
          完成
        </button>
      )}
    </div>
  );

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        title={`提示 AI：T${meta.rank} ${meta.name}（胜率 ${meta.winRate.toFixed(2)}）`}
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1.5 rounded-xl border font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-1.5 text-xs'
        } ${
          open
            ? 'bg-amber-400/25 border-amber-300/70 text-amber-100 shadow'
            : 'bg-white/8 hover:bg-white/15 border-white/15 text-slate-200'
        }`}
      >
        <Lightbulb className="w-3.5 h-3.5 text-amber-300 shrink-0" />
        <span>{compact ? '提示' : '提示 AI'}</span>
        <span className="px-1.5 py-[1px] rounded bg-amber-400/20 text-amber-200 font-black font-mono">
          T{meta.rank} · {meta.winRate.toFixed(2)}
        </span>
        {!compact && <span className="text-sky-200/90 max-w-[96px] truncate">{meta.name}</span>}
        {!compact && <SlidersHorizontal className="w-3 h-3 text-slate-400" />}
      </button>

      {open &&
        (vp.width >= 1024
          ? panelBody
          : createPortal(
              <div
                data-testid="hint-config-backdrop"
                onClick={() => setOpen(false)}
                className="fixed inset-0 z-[95] bg-black/60 flex items-center justify-center p-3"
              >
                {panelBody}
              </div>,
              getStageRoot(),
            ))}
    </div>
  );
};

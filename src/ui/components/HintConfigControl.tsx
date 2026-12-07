import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HintConfig, VisionMode } from '../../engine/core/types';
import { getDepthTitle, VISION_LABELS } from '../characters';
import { Brain, Check, Eye, Lightbulb, SlidersHorizontal, X } from 'lucide-react';
import { getStageRoot, useViewport } from '../useViewport';

interface HintConfigControlProps {
  hintConfig: HintConfig;
  onChange: (patch: Partial<HintConfig>) => void;
  placement?: 'up' | 'down';
  compact?: boolean;
}

const QUICK_DEPTHS = [4, 8, 16, 32, 60, 120];
const VISION_MODES: VisionMode[] = ['none', 'teammate', 'all'];

export const HintConfigControl: React.FC<HintConfigControlProps> = ({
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
    // Desktop anchored popover closes when clicking outside rootRef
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

  const vInfo = VISION_LABELS[hintConfig.vision];

  const panelBody = (
    <div
      data-testid="hint-config-panel"
      onClick={(e) => e.stopPropagation()}
      className={`${
        vp.width >= 1024
          ? `${placement === 'up' ? 'absolute left-0 bottom-full mb-2.5' : 'absolute right-0 top-full mt-2.5'} z-[80] w-[336px] max-h-[80vh]`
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
            aria-label="关闭提示推演设置"
            onClick={() => setOpen(false)}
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
        onChange={(e) => onChange({ depthN: Number(e.target.value) })}
        className="w-full accent-amber-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
      />

      <div className="grid grid-cols-6 gap-1 text-[10px]">
        {QUICK_DEPTHS.map((presetN) => (
          <button
            key={presetN}
            type="button"
            onClick={() => onChange({ depthN: presetN })}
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
          {VISION_MODES.map((vm) => (
            <button
              key={vm}
              type="button"
              onClick={() => onChange({ vision: vm })}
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
        title={`提示推演强度：N=${hintConfig.depthN} 步 · ${vInfo.short}`}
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
        <span>{compact ? '提示' : '提示强度'}</span>
        <span className="px-1.5 py-[1px] rounded bg-amber-400/20 text-amber-200 font-black">
          N={hintConfig.depthN}
        </span>
        {!compact && <span className="text-sky-200/85">· {vInfo.short}</span>}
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

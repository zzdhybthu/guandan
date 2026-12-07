import React, { useEffect, useState } from 'react';
import { RANK_LABELS, Rank, SUIT_NAMES_ZH, SUIT_SYMBOLS } from '../../engine/core/types';
import {
  ELEMENT_BY_RANK,
  ELEMENT_GALLERY_ORDER,
  getElementCardImage,
  RegularSuit,
  SUIT_VARIANT_DESCRIPTIONS,
} from '../elements';
import { ChevronLeft, ChevronRight, Sparkles, X, ZoomIn } from 'lucide-react';
import { useViewport } from '../useViewport';

interface ElementGalleryModalProps {
  open: boolean;
  onClose: () => void;
}

type GalleryVariant = 'base' | RegularSuit;

const VARIANT_TABS: Array<{ key: GalleryVariant; label: string; tint: string }> = [
  { key: 'base', label: '基础形象', tint: '' },
  { key: 'spade', label: `${SUIT_SYMBOLS.spade} ${SUIT_NAMES_ZH.spade}`, tint: 'from-indigo-100/40' },
  { key: 'heart', label: `${SUIT_SYMBOLS.heart} ${SUIT_NAMES_ZH.heart}`, tint: 'from-rose-100/45' },
  { key: 'club', label: `${SUIT_SYMBOLS.club} ${SUIT_NAMES_ZH.club}`, tint: 'from-emerald-100/40' },
  { key: 'diamond', label: `${SUIT_SYMBOLS.diamond} ${SUIT_NAMES_ZH.diamond}`, tint: 'from-amber-100/45' },
];

export const ElementGalleryModal: React.FC<ElementGalleryModalProps> = ({ open, onClose }) => {
  const vp = useViewport();
  const [variant, setVariant] = useState<GalleryVariant>('base');
  const [detailRank, setDetailRank] = useState<Rank | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (detailRank !== null) {
          setDetailRank(null);
        } else {
          onClose();
        }
        return;
      }
      if (detailRank !== null) {
        const idx = ELEMENT_GALLERY_ORDER.indexOf(detailRank);
        if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'l') {
          e.preventDefault();
          const next = ELEMENT_GALLERY_ORDER[(idx + 1) % ELEMENT_GALLERY_ORDER.length];
          setDetailRank(next);
        } else if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'h') {
          e.preventDefault();
          const prev =
            ELEMENT_GALLERY_ORDER[(idx - 1 + ELEMENT_GALLERY_ORDER.length) % ELEMENT_GALLERY_ORDER.length];
          setDetailRank(prev);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, detailRank, onClose]);

  if (!open) return null;

  const activeTab = VARIANT_TABS.find((t) => t.key === variant) ?? VARIANT_TABS[0];
  const detailEl = detailRank !== null ? ELEMENT_BY_RANK[detailRank] : null;
  const detailIdx = detailRank !== null ? ELEMENT_GALLERY_ORDER.indexOf(detailRank) : -1;
  const detailIsJoker = detailRank !== null && detailRank >= 15;

  const stepDetail = (delta: -1 | 1) => {
    if (detailIdx < 0) return;
    const nextIdx = (detailIdx + delta + ELEMENT_GALLERY_ORDER.length) % ELEMENT_GALLERY_ORDER.length;
    setDetailRank(ELEMENT_GALLERY_ORDER[nextIdx]);
  };

  return (
    <div
      onClick={() => {
        if (detailRank !== null) setDetailRank(null);
        else onClose();
      }}
      className="fixed inset-0 z-[75] bg-black/75 backdrop-blur-md flex items-center justify-center p-3 md:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[1060px] max-h-[94%] rounded-2xl md:rounded-3xl salon-glass border-amber-300/45 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 md:px-6 py-3 md:py-4 border-b border-amber-300/20 bg-slate-950/60">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 md:w-5 md:h-5 text-pink-300" />
            <h2 className="font-serif-jp font-black text-base md:text-lg text-amber-100 tracking-wider">
              元素图鉴（H ~ Si）
            </h2>
          </div>

          <div className="flex items-center gap-2 md:gap-3">
            {/* Base + 4-Suit Variant Switcher */}
            <div className="flex items-center gap-0.5 md:gap-1 px-1.5 md:px-2 py-1 rounded-xl bg-slate-900/80 border border-white/10 text-[11px] md:text-xs overflow-x-auto max-w-[74vw] sm:max-w-none">
              {VARIANT_TABS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setVariant(item.key)}
                  className={`px-2 md:px-2.5 py-1 rounded-lg font-bold transition cursor-pointer whitespace-nowrap ${
                    variant === item.key
                      ? 'bg-amber-400/25 text-amber-100 border border-amber-300/55'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              aria-label="关闭"
              onClick={onClose}
              className="p-1.5 rounded-xl hover:bg-white/10 text-slate-300 cursor-pointer shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Grid of all 15 Element Characters */}
        <div className="p-3 md:p-5 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5 md:gap-3.5">
          {ELEMENT_GALLERY_ORDER.map((rank) => {
            const el = ELEMENT_BY_RANK[rank];
            const isJoker = rank >= 15;
            const imgSrc = getElementCardImage(rank, isJoker ? 'joker' : variant);
            return (
              <button
                key={rank}
                type="button"
                onClick={() => setDetailRank(rank)}
                className="group text-left rounded-2xl bg-[#fffdf8]/95 border border-amber-200/70 overflow-hidden shadow-lg hover:-translate-y-1 hover:border-amber-400 hover:shadow-[0_12px_28px_rgba(244,198,108,0.28)] transition-all duration-200 flex flex-col cursor-pointer"
              >
                <div className="relative aspect-[3/4] overflow-hidden bg-[#fffdf8] w-full">
                  <img
                    src={imgSrc}
                    alt={`${el.symbol} ${el.nameZh}`}
                    className="w-full h-full object-contain object-center group-hover:scale-105 transition-transform duration-300"
                  />
                  {!isJoker && activeTab.tint && (
                    <div
                      className={`absolute inset-0 bg-gradient-to-b ${activeTab.tint} to-transparent pointer-events-none`}
                    />
                  )}
                  <div className="absolute top-2 left-2 px-2 py-0.5 rounded-lg bg-slate-950/80 text-amber-200 text-xs font-black shadow">
                    {!isJoker && variant !== 'base'
                      ? `${SUIT_SYMBOLS[variant]}${RANK_LABELS[rank]}`
                      : RANK_LABELS[rank]}
                  </div>
                  <div
                    className={`absolute top-2 right-2 px-2 py-0.5 rounded-lg border text-[11px] font-black shadow ${el.pillBg} ${el.pillText}`}
                  >
                    {el.atomicNumber} {el.symbol}
                  </div>
                  <div className="absolute bottom-2 right-2 p-1 rounded-full bg-slate-950/65 text-amber-200 opacity-0 group-hover:opacity-100 transition">
                    <ZoomIn className="w-3.5 h-3.5" />
                  </div>
                </div>
                <div className="p-2.5 bg-gradient-to-b from-[#fffdf8] to-[#f8efe2] text-slate-800 flex-1 flex flex-col w-full">
                  <div className="font-serif-jp font-black text-sm text-slate-900">
                    {el.nameZh} · {el.epithet}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-600 leading-snug line-clamp-2">
                    {el.personality}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Full-Size Character Detail Lightbox */}
      {detailEl && detailRank !== null && (
        <div
          onClick={(e) => {
            e.stopPropagation();
            setDetailRank(null);
          }}
          className="fixed inset-0 z-[85] bg-black/82 backdrop-blur-lg flex items-center justify-center p-2.5 md:p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`relative w-full max-w-[820px] max-h-[94%] overflow-y-auto rounded-2xl md:rounded-3xl salon-glass border-amber-300/55 shadow-[0_24px_80px_rgba(0,0,0,0.7)] grid ${
              vp.isCompactHeight ? 'grid-cols-[0.95fr_1.1fr]' : 'grid-cols-1 md:grid-cols-[1.08fr_1fr]'
            }`}
          >
            {/* Left: Large High-Resolution Full-Body Character Stage with Symmetrical Prev/Next Controls */}
            <div
              className={`relative bg-[#fffdf8] flex items-center justify-center p-2.5 md:p-4 ${
                vp.isCompactHeight
                  ? 'min-h-[260px]'
                  : 'min-h-[260px] md:min-h-[440px]'
              }`}
            >
              <button
                type="button"
                aria-label="上一个角色"
                onClick={() => stepDetail(-1)}
                className="absolute left-2.5 md:left-3 top-1/2 -translate-y-1/2 z-20 p-1.5 md:p-2 rounded-full bg-slate-950/75 hover:bg-slate-900 border border-amber-300/45 text-amber-100 shadow-lg cursor-pointer transition"
              >
                <ChevronLeft className="w-4 h-4 md:w-5 md:h-5" />
              </button>
              <button
                type="button"
                aria-label="下一个角色"
                onClick={() => stepDetail(1)}
                className="absolute right-2.5 md:right-3 top-1/2 -translate-y-1/2 z-20 p-1.5 md:p-2 rounded-full bg-slate-950/75 hover:bg-slate-900 border border-amber-300/45 text-amber-100 shadow-lg cursor-pointer transition"
              >
                <ChevronRight className="w-4 h-4 md:w-5 md:h-5" />
              </button>

              <img
                src={getElementCardImage(detailRank, detailIsJoker ? 'joker' : variant)}
                alt={`${detailEl.symbol} ${detailEl.nameZh}`}
                className={`${
                  vp.isCompactHeight ? 'max-h-[280px]' : 'max-h-[340px] md:max-h-[600px]'
                } w-auto object-contain select-none`}
              />
              {!detailIsJoker && activeTab.tint && (
                <div
                  className={`absolute inset-0 bg-gradient-to-b ${activeTab.tint} to-transparent pointer-events-none`}
                />
              )}
              <div className="absolute top-3.5 left-3.5 px-3 py-1 rounded-xl bg-slate-950/85 text-amber-200 text-sm font-black shadow">
                {!detailIsJoker && variant !== 'base'
                  ? `${SUIT_SYMBOLS[variant]} ${RANK_LABELS[detailRank]}`
                  : RANK_LABELS[detailRank]}
              </div>
              <div
                className={`absolute top-3.5 right-3.5 px-3 py-1 rounded-xl border text-xs font-black shadow ${detailEl.pillBg} ${detailEl.pillText}`}
              >
                No.{detailEl.atomicNumber} · {detailEl.symbol}
              </div>
            </div>

            {/* Right: Character Profile & Suit Variant Selector */}
            <div className="p-6 flex flex-col justify-between bg-slate-950/88 text-slate-100 gap-5">
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold tracking-widest text-amber-300/90 uppercase">
                      Element {detailEl.atomicNumber} · {detailEl.symbol}
                    </div>
                    <h3 className="mt-1 font-serif-jp font-black text-2xl text-amber-50 tracking-wider">
                      {detailEl.nameZh} · {detailEl.epithet}
                    </h3>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭详情"
                    onClick={() => setDetailRank(null)}
                    className="p-1.5 rounded-xl hover:bg-white/10 text-slate-300 cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <p className="text-sm text-slate-200/90 leading-relaxed">
                  {detailEl.personality}
                </p>

                {/* Suit Sub-Variant Switcher inside Detail View */}
                {!detailIsJoker ? (
                  <div className="space-y-2.5 pt-3 border-t border-white/10">
                    <div className="text-xs font-bold text-amber-200/90">切换形象</div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {VARIANT_TABS.map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => setVariant(item.key)}
                          className={`py-2 px-1 rounded-xl text-[11px] font-bold border transition cursor-pointer ${
                            variant === item.key
                              ? 'bg-amber-400/25 border-amber-300 text-amber-100 shadow'
                              : 'bg-slate-900/75 border-white/10 text-slate-400 hover:text-slate-100 hover:border-white/25'
                          }`}
                        >
                          {item.key === 'base' ? '基础' : item.label}
                        </button>
                      ))}
                    </div>

                    <div className="rounded-xl bg-slate-900/70 border border-white/10 px-3.5 py-2.5 text-xs">
                      {variant === 'base' ? (
                        <div>
                          <div className="font-bold text-amber-200">基础形象</div>
                          <div className="text-slate-400 mt-0.5">元素角色原始设定立绘</div>
                        </div>
                      ) : (
                        <div>
                          <div className="font-bold text-amber-200">
                            {SUIT_VARIANT_DESCRIPTIONS[variant].title}
                          </div>
                          <div className="text-slate-400 mt-0.5">
                            {SUIT_VARIANT_DESCRIPTIONS[variant].subtitle}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl bg-amber-500/12 border border-amber-300/30 px-3.5 py-2.5 text-xs text-amber-100">
                    王牌专属唯一形象 · {RANK_LABELS[detailRank]}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-white/10 text-[11px] text-slate-400">
                <span>
                  {detailIdx + 1} / {ELEMENT_GALLERY_ORDER.length}
                </span>
                <span>← / → 切换角色 · Esc 返回</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

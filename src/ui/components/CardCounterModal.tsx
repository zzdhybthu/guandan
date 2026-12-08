import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AISearchStats,
  Card,
  CardMemory,
  PlayHistoryEntry,
  RANK_LABELS,
  Rank,
  cardLabel,
} from '../../engine/core/types';
import { countByRank, getRemainingPool } from '../../engine/core/memory';
import { VISION_LABELS } from '../characters';
import { getStageRoot, useViewport } from '../useViewport';
import { Brain, Calculator, Eye, History, X } from 'lucide-react';

interface CardCounterModalProps {
  open: boolean;
  initialTab?: 'counter' | 'telemetry' | 'history';
  onClose: () => void;
  memory: CardMemory;
  humanHand: Card[];
  currentLevel?: Rank;
  aiLogs: AISearchStats[];
  history: PlayHistoryEntry[];
  playerNames: Record<number, string>;
}

const DISPLAY_RANKS: Rank[] = [16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2];

export const CardCounterModal: React.FC<CardCounterModalProps> = ({
  open,
  initialTab = 'counter',
  onClose,
  memory,
  humanHand,
  currentLevel,
  aiLogs,
  history,
  playerNames,
}) => {
  const [tab, setTab] = useState<'counter' | 'telemetry' | 'history'>(initialTab);
  const vp = useViewport();

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [initialTab, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const remainingPool = getRemainingPool(memory.deckCount, humanHand, memory.playedCardIds);
  const rankCounts = countByRank(remainingPool);
  const maxPerRank = (r: Rank) => (r >= 15 ? memory.deckCount : memory.deckCount * 4);

  return createPortal(
    <>
      {(vp.isMobile || vp.isCompactHeight) && (
        <div
          data-testid="card-counter-backdrop"
          onClick={onClose}
          className="fixed inset-0 z-[80] bg-black/40"
        />
      )}
      <div
        className={`fixed z-[85] w-[min(410px,calc(100%-20px))] rounded-2xl salon-glass border-amber-300/45 shadow-2xl flex flex-col overflow-hidden ${
          vp.isCompactHeight
            ? 'top-10 right-2 max-h-[calc(100%-46px)]'
            : 'top-12 md:top-16 right-2.5 md:right-4 max-h-[82%]'
        }`}
      >
      {/* Header Tabs */}
      <div className={`flex items-center justify-between ${vp.isCompactHeight ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'} border-b border-amber-300/20 bg-slate-950/60`}>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTab('counter')}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
              tab === 'counter'
                ? 'bg-amber-400/25 text-amber-200 border border-amber-300/45'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" />
            记牌器
          </button>
          <button
            type="button"
            onClick={() => setTab('telemetry')}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
              tab === 'telemetry'
                ? 'bg-amber-400/25 text-amber-200 border border-amber-300/45'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Brain className="w-3.5 h-3.5" />
            AI推演
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
              tab === 'history'
                ? 'bg-amber-400/25 text-amber-200 border border-amber-300/45'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            出牌记录
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Content */}
      <div className={`${vp.isCompactHeight ? 'p-2.5 space-y-2' : 'p-3.5 space-y-3'} overflow-y-auto`}>
        {tab === 'counter' ? (
          <>
            <div className="text-[11px] text-slate-300/85 flex items-center justify-between">
              <span>场上其余玩家手中尚余（不含己手与已出牌）</span>
              <span className="text-amber-300 font-bold">总计 {remainingPool.length} 张</span>
            </div>

            <div className={`grid grid-cols-5 ${vp.isCompactHeight ? 'gap-1.5' : 'gap-2'}`}>
              {DISPLAY_RANKS.map((r) => {
                const cnt = rankCounts[r];
                const isLv = currentLevel === r;
                const isJoker = r >= 15;
                return (
                  <div
                    key={r}
                    className={`flex flex-col items-center justify-center ${
                      vp.isCompactHeight ? 'py-1 px-0.5 rounded-lg' : 'py-2 px-1 rounded-xl'
                    } border transition ${
                      cnt === 0
                        ? 'bg-slate-900/40 border-white/5 opacity-40'
                        : isJoker
                          ? 'bg-rose-950/50 border-rose-400/40'
                          : isLv
                            ? 'bg-amber-950/55 border-amber-400/55'
                            : 'bg-slate-900/75 border-white/15'
                    }`}
                  >
                    <span
                      className={`${vp.isCompactHeight ? 'text-[10px]' : 'text-xs'} font-black ${
                        r === 16 ? 'text-rose-300' : r === 15 ? 'text-indigo-300' : isLv ? 'text-amber-300' : 'text-slate-100'
                      }`}
                    >
                      {RANK_LABELS[r]}
                      {isLv ? '·级' : ''}
                    </span>
                    <span className={`${vp.isCompactHeight ? 'text-sm mt-0' : 'text-lg mt-0.5'} font-display-jp font-black ${cnt > 0 ? 'text-amber-200' : 'text-slate-600'}`}>
                      {cnt}
                    </span>
                    <span className="text-[9px] text-slate-500 leading-none">/ {maxPerRank(r)}</span>
                  </div>
                );
              })}
            </div>

            <div className="text-[11px] text-slate-400 pt-1 border-t border-white/10">
              已记录出牌总数：{memory.playedCardIds.length} 张
            </div>
          </>
        ) : tab === 'telemetry' ? (
          <div className="space-y-2.5">
            {aiLogs.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                等待对手行动后，此处将实时展示各家推演深度与候选出牌评分。
              </div>
            ) : (
              aiLogs.slice(0, 12).map((log, idx) => {
                const vInfo = VISION_LABELS[log.vision];
                return (
                  <div
                    key={idx}
                    className="p-2.5 rounded-xl bg-slate-950/70 border border-white/10 space-y-1.5"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-amber-100">
                        {playerNames[log.seat] ?? `座位 ${log.seat}`}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span className="px-1.5 py-0.5 rounded bg-amber-400/20 text-amber-200 text-[10px] font-black">
                          N={log.depthN} 步
                        </span>
                        <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[10px] ${vInfo.badgeClass}`}>
                          <Eye className="w-2.5 h-2.5" />
                          {vInfo.short}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-300">
                      <span>
                        决策：<strong className="text-emerald-300">{log.chosenLabel}</strong>
                      </span>
                      <span className="text-slate-400">
                        {log.searchMode === 'exact' || log.searchMode === 'parallel-exact' ? '完成指定搜索' : '近似推演'} ·{' '}
                        {log.achievedDepth}/{log.depthN} 步 · {log.nodesSearched.toLocaleString()} 局面 · {log.elapsedMs}ms
                      </span>
                    </div>

                    {log.topCandidates.length > 1 && (
                      <div className="flex flex-wrap gap-1 pt-1 border-t border-white/5">
                        {log.topCandidates.map((cand, cIdx) => (
                          <span
                            key={cIdx}
                            className={`px-1.5 py-0.5 rounded text-[10px] ${
                              cIdx === 0
                                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/35'
                                : 'bg-white/5 text-slate-400'
                            }`}
                          >
                            {cand.label} ({cand.score > 0 ? `+${cand.score}` : cand.score})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        ) : (
          <div className="space-y-1.5">
            {history.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                本局尚无出牌记录，开始出牌后将按回合完整归档。
              </div>
            ) : (
              history
                .slice()
                .reverse()
                .slice(0, 30)
                .map((h) => (
                  <div
                    key={h.turn}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-slate-950/65 border border-white/8 text-[11px]"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[10px] text-slate-500 w-6">#{h.turn}</span>
                      <span className="font-bold text-amber-100 shrink-0">
                        {playerNames[h.seat] ?? `座位${h.seat}`}
                      </span>
                      <span className="text-slate-300 truncate">{h.label}</span>
                    </div>
                    {h.cards.length > 0 && (
                      <span className="text-[10px] text-sky-200/85 font-mono shrink-0">
                        {h.cards.map(cardLabel).join(' ')}
                      </span>
                    )}
                  </div>
                ))
            )}
          </div>
        )}
      </div>
    </div>
    </>,
    getStageRoot(),
  );
};

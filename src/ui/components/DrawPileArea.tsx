import React, { useRef } from 'react';
import { Card, RANK_LABELS, SUIT_NAMES_ZH, SUIT_SYMBOLS } from '../../engine/core/types';
import { BashifenDeclaration } from '../../engine/games/bashifen/types';
import { CardBack } from './CardBack';
import { PlayingCard, PlayingCardBadges } from './PlayingCard';
import { useViewport } from '../useViewport';
import { FastForward, Hand, Pause, Sparkles, Wand2 } from 'lucide-react';

interface DrawPileAreaProps {
  remainingInPile: number;
  totalPerPlayer: number;
  humanCount: number;
  isHumanDrawTurn: boolean;
  pendingDraw: Card | null;
  pendingBadges?: PlayingCardBadges;
  /** Auto-flip top card automatically (player still manually chooses where to insert!) */
  autoFlipOn: boolean;
  /** One-click smooth rapid 1-by-1 auto-dealing for all remaining cards */
  autoDealOn: boolean;
  onDrawClick: () => void;
  onStartDragDraw: (e: React.PointerEvent) => void;
  onStartDragPending: (e: React.PointerEvent) => void;
  onPlacePendingSorted: () => void;
  onPlacePendingAtCursor: () => void;
  onToggleAutoFlip: () => void;
  onToggleAutoDeal: () => void;
  /** Bashifen only: available trump declarations during drawing */
  recommendTrump?: () => string;
  bashifenDeclarations?: BashifenDeclaration[];
  currentBashifenDecl?: BashifenDeclaration | null;
  bashifenLevel?: number;
  onDeclareTrump?: (decl: BashifenDeclaration) => void;
}

export const DrawPileArea: React.FC<DrawPileAreaProps> = ({
  remainingInPile,
  totalPerPlayer,
  humanCount,
  isHumanDrawTurn,
  pendingDraw,
  pendingBadges,
  autoFlipOn,
  autoDealOn,
  onDrawClick,
  onStartDragDraw,
  onStartDragPending,
  onPlacePendingSorted,
  onPlacePendingAtCursor,
  onToggleAutoFlip,
  onToggleAutoDeal,
  recommendTrump,
  bashifenDeclarations = [],
  currentBashifenDecl,
  bashifenLevel,
  onDeclareTrump,
}) => {
  const [showDeclarationHint, setShowDeclarationHint] = React.useState(false);
  const declarationHint = recommendTrump && <button type="button" aria-pressed={showDeclarationHint}
    onClick={() => setShowDeclarationHint(v => !v)} className="px-2 py-1 text-xs text-amber-200 underline">
    {showDeclarationHint ? recommendTrump() : '亮主提示'}
  </button>;
  const layers = Math.max(1, Math.min(7, Math.ceil(remainingInPile / 15)));
  const vp = useViewport();
  const isCompactLandscape = vp.isCompactHeight;
  const wasPendingOnDownRef = useRef(false);
  const deckSize: 'xs' | 'sm' | 'lg' = isCompactLandscape ? 'xs' : vp.isMobile ? 'sm' : 'lg';
  const deckBoxClass = isCompactLandscape
    ? 'w-[50px] h-[70px]'
    : vp.isMobile
      ? 'w-[76px] h-[108px]'
      : 'w-[128px] h-[182px]';

  if (isCompactLandscape) {
    return (
      <div className="relative flex items-center justify-center gap-2.5 z-20 select-none max-w-full px-1">
        {/* Compact Horizontal 3D Draw Pile */}
        <div className="flex items-center gap-2.5">
          <div
            onClick={() => {
              if (isHumanDrawTurn && !pendingDraw) onDrawClick();
              else if (pendingDraw && wasPendingOnDownRef.current) onPlacePendingAtCursor();
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              wasPendingOnDownRef.current = Boolean(pendingDraw);
              if (isHumanDrawTurn && !pendingDraw) {
                onStartDragDraw(e);
              }
            }}
            className={`relative ${deckBoxClass} touch-none flex items-center justify-center shrink-0 ${
              isHumanDrawTurn && !pendingDraw
                ? 'cursor-grab active:cursor-grabbing group'
                : pendingDraw
                  ? 'cursor-pointer'
                  : 'opacity-85'
            }`}
          >
            {Array.from({ length: Math.min(4, layers) }).map((_, i) => (
              <div
                key={i}
                style={{
                  transform: `translate(${(Math.min(4, layers) - 1 - i) * 1.1}px, ${(Math.min(4, layers) - 1 - i) * 1.2}px)`,
                }}
                className="absolute inset-0 flex items-center justify-center"
              >
                <CardBack
                  size="xs"
                  className={
                    i === Math.min(4, layers) - 1 && isHumanDrawTurn && !pendingDraw
                      ? 'ring-2 ring-amber-300/90 shadow-[0_0_16px_rgba(244,198,108,0.55)]'
                      : ''
                  }
                />
              </div>
            ))}
            <div className="absolute -top-2 -right-2 z-10 px-1.5 py-0 rounded-full salon-glass border-amber-300/50 text-amber-200 text-[9px] font-bold shadow">
              余{remainingInPile}
            </div>
          </div>

          <div className="flex flex-col items-start gap-1">
            <div className="text-[10px] text-amber-100/85 font-semibold whitespace-nowrap">
              已摸 <strong className="text-amber-300">{humanCount}</strong>/{totalPerPlayer} 张
            </div>
            <div className="flex items-center gap-1.5 text-[10px]">
              <button
                type="button"
                onClick={onToggleAutoFlip}
                className={`flex items-center gap-1 px-2 py-0.5 rounded-full border transition cursor-pointer whitespace-nowrap ${
                  autoFlipOn
                    ? 'bg-sky-400/25 border-sky-300/65 text-sky-100 font-bold'
                    : 'bg-slate-900/60 border-white/15 text-slate-300'
                }`}
              >
                <Wand2 className="w-2.5 h-2.5" />
                {autoFlipOn ? '自动翻:开' : '自动翻牌'}
              </button>
              <button
                type="button"
                onClick={onToggleAutoDeal}
                className={`flex items-center gap-1 px-2 py-0.5 rounded-full border transition cursor-pointer whitespace-nowrap ${
                  autoDealOn
                    ? 'bg-amber-400/25 border-amber-300/65 text-amber-100 font-bold'
                    : 'bg-slate-900/60 border-white/15 text-slate-300'
                }`}
              >
                {autoDealOn ? <Pause className="w-2.5 h-2.5" /> : <FastForward className="w-2.5 h-2.5" />}
                {autoDealOn ? '暂停发牌' : '一键发牌'}
              </button>
            </div>
          </div>
        </div>

        {/* Compact Horizontal Pending Drawn Card Staging */}
        {pendingDraw && (
          <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl salon-glass border-amber-300/55 shadow-lg">
            <div
              onPointerDown={(e) => {
                if (e.button === 0) onStartDragPending(e);
              }}
              className="touch-none cursor-grab active:cursor-grabbing shrink-0"
            >
              <PlayingCard
                card={pendingDraw}
                size="xs"
                badges={pendingBadges}
                className="animate-draw-flip ring-2 ring-amber-300/80"
              />
            </div>
            <div className="flex flex-col gap-1">
              <button
                type="button"
                onClick={onPlacePendingAtCursor}
                className="px-2 py-0.5 rounded-md bg-amber-400/25 border border-amber-300/55 text-amber-100 text-[10px] font-bold cursor-pointer whitespace-nowrap"
              >
                插入
              </button>
              <button
                type="button"
                onClick={onPlacePendingSorted}
                className="px-2 py-0.5 rounded-md bg-white/12 border border-white/20 text-slate-100 text-[10px] font-medium cursor-pointer whitespace-nowrap"
              >
                顺位插入
              </button>
            </div>
          </div>
        )}

        {/* Bashifen compact declaration pill in landscape */}
        {bashifenDeclarations.length > 0 && onDeclareTrump && (
          <div className="flex items-center gap-1 px-2 py-1 rounded-xl salon-glass border-rose-300/50">
            {declarationHint}
            {bashifenDeclarations.slice(0, 2).map((decl, i) => {
              const label =
                decl.suit === 'joker'
                  ? decl.strength === 4 ? '双大王' : '双小王'
                  : `${SUIT_SYMBOLS[decl.suit]}${RANK_LABELS[(bashifenLevel ?? 2) as keyof typeof RANK_LABELS]}`;
              return (
                <button
                  key={`${decl.suit}-${decl.strength}-${i}`}
                  type="button"
                  onClick={() => onDeclareTrump(decl)}
                  className="px-2 py-0.5 rounded-lg bg-gradient-to-r from-rose-500/85 to-amber-500/85 text-white text-[10px] font-bold cursor-pointer whitespace-nowrap"
                >
                  {currentBashifenDecl ? '反主' : '亮主'} {label}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative flex flex-col items-center justify-center gap-2 md:gap-2.5 z-20 select-none max-w-full">
      {/* Main Row: 3D Deck + Pending Drawn Card Pedestal */}
      <div className="flex items-center justify-center gap-3 md:gap-7 flex-wrap sm:flex-nowrap">
        {/* 3D Draw Pile */}
        <div className="flex flex-col items-center">
          <div
            onClick={() => {
              if (isHumanDrawTurn && !pendingDraw) onDrawClick();
              else if (pendingDraw && wasPendingOnDownRef.current) onPlacePendingAtCursor();
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              wasPendingOnDownRef.current = Boolean(pendingDraw);
              if (isHumanDrawTurn && !pendingDraw) {
                onStartDragDraw(e);
              }
            }}
            className={`relative ${deckBoxClass} touch-none flex items-center justify-center ${
              isHumanDrawTurn && !pendingDraw
                ? 'cursor-grab active:cursor-grabbing group'
                : pendingDraw
                  ? 'cursor-pointer'
                  : 'opacity-85'
            }`}
            title={isHumanDrawTurn ? '点击摸牌，或直接拖向手牌插入指定位置（Space 摸牌）' : '等待他家摸牌'}
          >
            {Array.from({ length: layers }).map((_, i) => (
              <div
                key={i}
                style={{
                  transform: `translate(${(layers - 1 - i) * 1.4}px, ${(layers - 1 - i) * 1.6}px)`,
                }}
                className="absolute inset-0 flex items-center justify-center"
              >
                <CardBack
                  size={deckSize}
                  className={
                    i === layers - 1 && isHumanDrawTurn && !pendingDraw
                      ? 'ring-2 ring-amber-300/90 shadow-[0_0_28px_rgba(244,198,108,0.55)] group-hover:-translate-y-1.5 transition-transform duration-150'
                      : ''
                  }
                />
              </div>
            ))}

            <div className="absolute -top-3 -right-3 z-10 px-2.5 py-0.5 rounded-full salon-glass border-amber-300/50 text-amber-200 text-xs font-bold shadow-lg">
              余 {remainingInPile} 张
            </div>

            {isHumanDrawTurn && !pendingDraw && !autoDealOn && (
              <div className="absolute -bottom-3 z-10 px-3 py-1 rounded-full bg-gradient-to-r from-amber-500 to-rose-500 text-[#140e07] text-[11px] font-black tracking-wide shadow-lg whitespace-nowrap flex items-center gap-1 animate-bounce">
                <Hand className="w-3 h-3" />
                点击 / 拖出摸牌
              </div>
            )}
          </div>

          <div className="mt-3.5 text-xs text-amber-100/75 tracking-wide">
            已摸 <span className="text-amber-300 font-bold">{humanCount}</span> / {totalPerPlayer} 张
          </div>
        </div>

        {/* Pending Drawn Card Staging Pedestal */}
        {pendingDraw && (
          <div className="flex flex-col items-center gap-1.5 md:gap-2 px-3 py-2 md:px-5 md:py-3 rounded-2xl salon-glass border-amber-300/55 shadow-[0_0_32px_rgba(244,198,108,0.28)]">
            <div className="text-[10px] md:text-[11px] font-bold tracking-wider text-amber-300 flex items-center gap-1">
              <Sparkles className="w-3 h-3 md:w-3.5 md:h-3.5" />
              新牌已翻开
            </div>

            <div
              onPointerDown={(e) => {
                if (e.button === 0) onStartDragPending(e);
              }}
              className="touch-none cursor-grab active:cursor-grabbing hover:scale-105 transition-transform"
            >
              <PlayingCard
                card={pendingDraw}
                size={deckSize}
                badges={pendingBadges}
                className="animate-draw-flip ring-2 ring-amber-300/80 shadow-[0_12px_28px_rgba(244,198,108,0.35)]"
              />
            </div>

            <div className="flex items-center gap-1.5 md:gap-2">
              <button
                type="button"
                onClick={onPlacePendingAtCursor}
                className="px-2.5 md:px-3 py-1 rounded-lg bg-amber-400/22 hover:bg-amber-400/35 border border-amber-300/50 text-amber-100 text-[11px] md:text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                title="插入当前选定位置（Enter / Space）"
              >
                插入
              </button>
              <button
                type="button"
                onClick={onPlacePendingSorted}
                className="px-2.5 md:px-3 py-1 rounded-lg bg-white/10 hover:bg-white/20 border border-white/20 text-slate-100 text-[11px] md:text-xs font-medium transition cursor-pointer whitespace-nowrap"
                title="按点数顺序自动插入（I / S）"
              >
                顺位插入
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bashifen live 亮主 / 反主 action strip during drawing */}
      {bashifenDeclarations.length > 0 && onDeclareTrump && (
        <div className="flex items-center gap-2 px-4 py-1.5 rounded-xl salon-glass border-rose-300/50 shadow-lg">
          <span className="text-xs font-bold text-amber-200 mr-1">
            {currentBashifenDecl ? '可反主：' : '可亮主：'}
          </span>
          {declarationHint}
          {bashifenDeclarations.map((decl, i) => {
            const label =
              decl.suit === 'joker'
                ? decl.strength === 4
                  ? '双大王 · 无主'
                  : '双小王 · 无主'
                : `${SUIT_SYMBOLS[decl.suit]}${SUIT_NAMES_ZH[decl.suit]}${
                    decl.strength === 2 ? '（一对加固/反主）' : ''
                  } · ${RANK_LABELS[(bashifenLevel ?? 2) as keyof typeof RANK_LABELS]}`;
            return (
              <button
                key={`${decl.suit}-${decl.strength}-${i}`}
                type="button"
                onClick={() => onDeclareTrump(decl)}
                className="px-3 py-1 rounded-lg bg-gradient-to-r from-rose-500/85 to-amber-500/85 hover:from-rose-400 hover:to-amber-400 text-white text-xs font-bold shadow transition cursor-pointer"
              >
                [{i + 1}] {currentBashifenDecl ? '反主' : '亮主'} {label}
              </button>
            );
          })}
        </div>
      )}

      {/* Redesigned Drawing Mode Controls: 自动翻牌 (auto-flip, manual place) + 一键发牌 (brisk paced 1-by-1 deal) */}
      <div className="flex items-center justify-center gap-2 text-[11px]">
        <button
          type="button"
          onClick={onToggleAutoFlip}
          title="开启后轮到你摸牌时自动翻开牌堆顶牌，仍由你手动决定插入手牌位置（快捷键 A）"
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full border transition cursor-pointer whitespace-nowrap shrink-0 ${
            autoFlipOn
              ? 'bg-sky-400/25 border-sky-300/65 text-sky-100 font-bold shadow'
              : 'bg-slate-900/55 border-white/15 text-slate-300 hover:bg-slate-800/75'
          }`}
        >
          <Wand2 className="w-3 h-3 shrink-0" />
          <span>{autoFlipOn ? '自动翻牌：开' : '自动翻牌'}{vp.width >= 640 ? ' (A)' : ''}</span>
        </button>

        <button
          type="button"
          onClick={onToggleAutoDeal}
          title="逐张流畅自动发完剩余手牌并顺位归入（再次点击可随时暂停恢复手动）"
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full border transition cursor-pointer whitespace-nowrap shrink-0 ${
            autoDealOn
              ? 'bg-amber-400/25 border-amber-300/65 text-amber-100 font-bold shadow'
              : 'bg-slate-900/55 border-white/15 text-slate-300 hover:text-amber-100 hover:bg-slate-800/75'
          }`}
        >
          {autoDealOn ? <Pause className="w-3 h-3 shrink-0" /> : <FastForward className="w-3 h-3 shrink-0" />}
          <span>{autoDealOn ? '暂停发牌' : '一键发牌'}</span>
        </button>
      </div>
    </div>
  );
};

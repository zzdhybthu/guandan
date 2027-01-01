import React from 'react';
import { AISeatConfig, GameId, PlayerMeta } from '../../engine/core/types';
import { getAITierMeta } from '../../engine/ai/tierMeta';
import { CHARACTERS } from '../characters';
import { CardBack } from './CardBack';
import { Brain, Crown, Shield, SlidersHorizontal } from 'lucide-react';

interface SeatPanelProps {
  gameId: GameId;
  player: PlayerMeta;
  cardCount: number;
  isActiveTurn: boolean;
  isThinking?: boolean;
  roleTag?: string; // e.g., '地主' | '农民' | '庄家' | '搭档' | '头游'
  roleTone?: 'gold' | 'teal' | 'rose' | 'violet';
  quote?: string | null;
  layout: 'top' | 'left' | 'right';
  compact?: boolean;
  onEditAI?: (seat: number) => void;
}

const ROLE_TONES: Record<NonNullable<SeatPanelProps['roleTone']>, string> = {
  gold: 'bg-gradient-to-r from-amber-300 via-yellow-300 to-amber-400 text-[#1b1003] border-amber-100 shadow-[0_0_12px_rgba(251,191,36,0.65)]',
  teal: 'bg-emerald-500/30 text-emerald-100 border-emerald-300/70 shadow-[0_0_8px_rgba(16,185,129,0.28)]',
  rose: 'bg-rose-500/28 text-rose-100 border-rose-400/60',
  violet: 'bg-violet-500/28 text-violet-100 border-violet-300/60',
};

export const SeatPanel: React.FC<SeatPanelProps> = ({
  gameId,
  player,
  cardCount,
  isActiveTurn,
  isThinking = false,
  roleTag,
  roleTone = 'gold',
  quote,
  layout,
  compact = false,
  onEditAI,
}) => {
  const char = CHARACTERS[player.characterId];
  const ai = player.aiConfig as AISeatConfig | undefined;
  const tierMeta = ai ? getAITierMeta(gameId, ai.aiTierId) : null;
  const fanCards = Math.min(5, Math.max(0, Math.ceil(cardCount / 5)));

  const isHorizontal = layout === 'top';
  const isLandlordOrBanker = roleTag === '地主' || roleTag === '庄家';

  if (compact) {
    return (
      <div className="relative flex flex-row items-center select-none">
        {quote && (
          <div
            className={`absolute z-40 pointer-events-none px-2 py-0.5 rounded-lg bg-slate-950/92 border border-amber-300/75 text-amber-50 text-[9px] font-bold shadow-xl leading-snug truncate ${
              layout === 'top'
                ? 'top-full mt-0.5 left-1/2 -translate-x-1/2 max-w-[175px]'
                : layout === 'right'
                  ? 'right-full mr-1 top-1/2 -translate-y-1/2 max-w-[120px]'
                  : 'left-full ml-1 top-1/2 -translate-y-1/2 max-w-[120px]'
            }`}
          >
            <span className="text-amber-300 mr-0.5">🔊</span>「{quote}」
          </div>
        )}
        <div
          className={`relative flex flex-row items-center gap-1.5 px-2 py-1 rounded-xl salon-glass transition-all duration-200 ${
            isActiveTurn
              ? 'active-turn-ring border-amber-300/80'
              : isLandlordOrBanker
                ? 'border-amber-300/80 shadow-[0_0_16px_rgba(251,191,36,0.3)] bg-amber-950/30'
                : 'border-amber-300/25'
          }`}
        >
          <div className="relative shrink-0">
            {isThinking && (
              <div className="absolute -inset-1 rounded-full border-2 border-dashed border-amber-300/80 animate-spin-slow pointer-events-none" />
            )}
            <div
              className={`relative w-7 h-7 rounded-full overflow-hidden border bg-gradient-to-br ${char.ringBg} ${
                isActiveTurn || isLandlordOrBanker ? 'border-amber-300' : 'border-amber-200/45'
              }`}
            >
              <img src={char.avatar} alt={char.name} draggable={false} className="w-full h-full object-cover" />
            </div>
            {roleTag && (
              <div
                className={`absolute -bottom-1 left-1/2 -translate-x-1/2 px-1 py-0 rounded-full border text-[8px] font-black whitespace-nowrap shadow ${ROLE_TONES[roleTone]}`}
              >
                {roleTag}
              </div>
            )}
          </div>

          <div className="flex flex-col items-start min-w-0 leading-tight">
            <span className="font-serif-jp font-bold text-[10px] text-amber-50 truncate max-w-[66px]">
              {player.name}
            </span>
            {tierMeta && (
              <button
                type="button"
                onClick={() => onEditAI?.(player.seat)}
                title={`点击实时调整此席位 AI 档位（当前 T${tierMeta.rank} ${tierMeta.name} · 胜率 ${tierMeta.winRate.toFixed(2)}）`}
                className="flex items-center gap-0.5 text-[9px] font-black font-mono text-amber-200 hover:text-amber-100 cursor-pointer whitespace-nowrap"
              >
                <Brain className="w-2.5 h-2.5 text-amber-300 shrink-0" />
                T{tierMeta.rank}·{tierMeta.winRate.toFixed(2)}
                {isThinking && <span className="text-amber-300 animate-pulse ml-0.5">…</span>}
              </button>
            )}
          </div>

          <div className="pl-1.5 ml-0.5 border-l border-white/10 flex items-baseline gap-0.5 leading-none shrink-0">
            <span
              className={`font-display-jp font-black text-xs ${
                cardCount === 0
                  ? 'text-emerald-300'
                  : cardCount <= 3
                    ? 'text-rose-400 animate-pulse'
                    : 'text-amber-100'
              }`}
            >
              {cardCount}
            </span>
            <span className="text-[8px] text-slate-400">张</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative flex ${
        isHorizontal ? 'flex-row items-center gap-3.5' : 'flex-col items-center gap-2'
      } select-none`}
    >
      {/* Speech Bubble */}
      {quote && (
        <div
          className={`absolute z-40 pointer-events-none rounded-xl bg-slate-950/92 border border-amber-300/75 text-amber-50 font-semibold shadow-[0_6px_24px_rgba(251,191,36,0.3)] max-w-[170px] md:max-w-[250px] w-max leading-snug ${
            layout === 'top'
              ? '-bottom-3 left-1/2 -translate-x-1/2 px-2.5 py-0.5 text-[10px] md:bottom-auto md:top-1/2 md:-translate-y-1/2 md:left-full md:translate-x-0 md:ml-3 md:px-3 md:py-1.5 md:text-xs'
              : layout === 'left'
                ? 'left-full ml-1.5 md:ml-2.5 top-1 md:top-2 px-2.5 md:px-3 py-1 md:py-1.5 text-[11px] md:text-xs'
                : 'right-full mr-1.5 md:mr-2.5 top-1 md:top-2 px-2.5 md:px-3 py-1 md:py-1.5 text-[11px] md:text-xs'
          }`}
        >
          <span className="text-amber-300 mr-1">🔊</span>「{quote}」
        </div>
      )}

      {/* Avatar Frame + Info Card */}
      <div
        className={`relative flex ${
          isHorizontal
            ? 'flex-row items-center gap-2 md:gap-3 px-2.5 py-1.5 md:px-3.5 md:py-2'
            : 'flex-col items-center gap-1 px-1.5 py-1.5 md:px-2.5 md:py-2 w-[78px] md:w-[174px]'
        } rounded-xl md:rounded-2xl salon-glass transition-all duration-200 ${
          isActiveTurn
            ? 'active-turn-ring border-amber-300/85'
            : isLandlordOrBanker
              ? 'border-amber-300/80 shadow-[0_0_24px_rgba(251,191,36,0.3)] bg-amber-950/25'
              : 'border-amber-300/25'
        }`}
      >
        {/* Portrait */}
        <div className="relative shrink-0">
          {isThinking && (
            <div className="absolute -inset-1.5 rounded-full border-2 border-dashed border-amber-300/80 animate-spin-slow pointer-events-none" />
          )}
          <div
            className={`relative ${
              isHorizontal ? 'w-10 h-10 md:w-14 md:h-14' : 'w-10 h-10 md:w-12 md:h-12'
            } rounded-full overflow-hidden border-2 bg-gradient-to-br ${char.ringBg} ${
              isActiveTurn || isLandlordOrBanker ? 'border-amber-300' : 'border-amber-200/45'
            } shadow-lg`}
          >
            <img
              src={char.avatar}
              alt={char.name}
              draggable={false}
              className="w-full h-full object-cover"
            />
          </div>

          {roleTag && (
            <div
              className={`absolute -bottom-1.5 left-1/2 -translate-x-1/2 px-2 py-[1px] rounded-full border text-[10px] font-black whitespace-nowrap shadow ${ROLE_TONES[roleTone]}`}
            >
              {isLandlordOrBanker ? (
                <span className="inline-flex items-center gap-0.5">
                  <Crown className="w-3 h-3" />
                  {roleTag}
                </span>
              ) : roleTag === '搭档' || roleTag === '农民' ? (
                <span className="inline-flex items-center gap-0.5">
                  <Shield className="w-2.5 h-2.5" />
                  {roleTag}
                </span>
              ) : (
                roleTag
              )}
            </div>
          )}
        </div>

        {/* Name, AI Tier Pill, Thinking Status */}
        <div className={`flex flex-col ${isHorizontal ? 'items-start' : 'items-center text-center'} min-w-0`}>
          <div className="flex items-center gap-1 md:gap-1.5">
            <span className="font-serif-jp font-bold text-[11px] md:text-sm text-amber-50 truncate max-w-[68px] md:max-w-none">
              {player.name}
            </span>
            <span className="text-[10px] text-amber-200/60 hidden md:inline">{char.title}</span>
          </div>

          {tierMeta && (
            <button
              type="button"
              onClick={() => onEditAI?.(player.seat)}
              title={`点击实时调整此 AI 档位（当前 T${tierMeta.rank} ${tierMeta.name} · 实测胜率 ${tierMeta.winRate.toFixed(2)}）`}
              className="mt-0.5 md:mt-1 flex items-center gap-0.5 md:gap-1 px-1.5 md:px-2 py-0.5 rounded-full bg-slate-950/75 hover:bg-slate-900 border border-amber-300/30 hover:border-amber-300/65 transition cursor-pointer group whitespace-nowrap shrink-0 max-w-full"
            >
              <Brain className="w-2.5 h-2.5 md:w-3 md:h-3 text-amber-300 shrink-0" />
              <span className="text-[9px] md:text-[10px] font-black font-mono text-amber-200 whitespace-nowrap">
                T{tierMeta.rank}·{tierMeta.winRate.toFixed(2)}
              </span>
              <span className="hidden md:inline text-white/25">·</span>
              <span className="hidden md:inline text-[10px] font-semibold text-sky-200/90 truncate max-w-[74px]">
                {tierMeta.name}
              </span>
              <SlidersHorizontal className="hidden md:inline w-2.5 h-2.5 text-slate-400 group-hover:text-amber-300 ml-0.5 shrink-0" />
            </button>
          )}

          {isThinking && (
            <div className="mt-0.5 md:mt-1 text-[9px] md:text-[10px] text-amber-300 font-semibold tracking-wider animate-pulse">
              <span className="hidden md:inline">{tierMeta?.name ?? 'AI'} 思考中…</span>
              <span className="md:hidden">思考中…</span>
            </div>
          )}
        </div>

        {/* Remaining Cards Mini Fan + Counter */}
        <div className={`flex items-center gap-1.5 ${isHorizontal ? 'ml-1 pl-2 md:pl-2.5 border-l border-white/10' : 'mt-0.5'}`}>
          <div className="hidden md:flex relative items-center h-[38px]" style={{ width: `${Math.max(24, 22 + fanCards * 5)}px` }}>
            {Array.from({ length: fanCards }).map((_, i) => (
              <div
                key={i}
                style={{ left: `${i * 5}px`, zIndex: i }}
                className="absolute top-0"
              >
                <CardBack size="xs" className="!w-[24px] !h-[35px] !rounded-[3px]" />
              </div>
            ))}
          </div>
          <div className="flex flex-row md:flex-col items-baseline md:items-center gap-0.5 md:gap-0 leading-none">
            <span
              className={`font-display-jp font-black text-sm md:text-lg ${
                cardCount === 0
                  ? 'text-emerald-300'
                  : cardCount <= 3
                    ? 'text-rose-400 animate-pulse'
                    : 'text-amber-100'
              }`}
            >
              {cardCount}
            </span>
            <span className="text-[9px] text-slate-400">张</span>
          </div>
        </div>
      </div>
    </div>
  );
};

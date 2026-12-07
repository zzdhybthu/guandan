import React from 'react';
import { Card, isRedSuit, RANK_LABELS, Suit } from '../../engine/core/types';
import { ELEMENT_BY_RANK, getElementCardImage } from '../elements';

export interface PlayingCardBadges {
  isWildcard?: boolean;
  isLevelCard?: boolean;
  isTrump?: boolean;
  pointValue?: number;
  isBottomHighlight?: boolean;
}

interface PlayingCardProps {
  card: Card;
  size?: 'xs' | 'ms' | 'sm' | 'md' | 'lg';
  selected?: boolean;
  focused?: boolean;
  dimmed?: boolean;
  badges?: PlayingCardBadges;
  className?: string;
  style?: React.CSSProperties;
  onPointerDown?: (e: React.PointerEvent) => void;
  onPointerEnter?: (e: React.PointerEvent) => void;
  onClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
}

const SIZE_STYLES: Record<'xs' | 'ms' | 'sm' | 'md' | 'lg', { box: string; rank: string; suit: number }> = {
  xs: { box: 'w-[48px] h-[68px] rounded-md', rank: 'text-[11px] leading-none', suit: 9 },
  ms: { box: 'w-[62px] h-[90px] rounded-[8px]', rank: 'text-[14px] leading-none', suit: 11 },
  sm: { box: 'w-[72px] h-[104px] rounded-[9px]', rank: 'text-[15px] leading-none', suit: 13 },
  md: { box: 'w-[106px] h-[152px] rounded-[13px]', rank: 'text-[21px] leading-none', suit: 16 },
  lg: { box: 'w-[126px] h-[180px] rounded-[15px]', rank: 'text-[25px] leading-none', suit: 19 },
};

/**
 * Subtle suit-specific visual accents so each of the 4 suits shares the same base
 * element character illustration while having its own distinct collectible atmosphere.
 */
const SUIT_ART_THEME: Record<
  Suit,
  {
    washBg: string;
    innerFrame: string;
    ornamentColor: string;
  }
> = {
  spade: {
    washBg:
      'radial-gradient(ellipse 85% 65% at 88% 12%, rgba(99, 134, 224, 0.14) 0%, rgba(99, 134, 224, 0) 65%), linear-gradient(180deg, rgba(224, 234, 255, 0.22) 0%, rgba(255, 253, 248, 0) 36%)',
    innerFrame: 'border-indigo-900/20',
    ornamentColor: '#4f63a8',
  },
  heart: {
    washBg:
      'radial-gradient(ellipse 85% 65% at 88% 12%, rgba(244, 114, 152, 0.17) 0%, rgba(244, 114, 152, 0) 65%), linear-gradient(180deg, rgba(255, 228, 236, 0.26) 0%, rgba(255, 253, 248, 0) 36%)',
    innerFrame: 'border-rose-400/30',
    ornamentColor: '#dc4c6e',
  },
  club: {
    washBg:
      'radial-gradient(ellipse 85% 65% at 88% 12%, rgba(52, 178, 136, 0.15) 0%, rgba(52, 178, 136, 0) 65%), linear-gradient(180deg, rgba(220, 248, 236, 0.24) 0%, rgba(255, 253, 248, 0) 36%)',
    innerFrame: 'border-emerald-700/22',
    ornamentColor: '#2f8c6c',
  },
  diamond: {
    washBg:
      'radial-gradient(ellipse 85% 65% at 88% 12%, rgba(245, 168, 66, 0.18) 0%, rgba(245, 168, 66, 0) 65%), linear-gradient(180deg, rgba(255, 241, 212, 0.28) 0%, rgba(255, 253, 248, 0) 36%)',
    innerFrame: 'border-amber-500/30',
    ornamentColor: '#d97b29',
  },
  joker: {
    washBg:
      'radial-gradient(ellipse 90% 70% at 50% 0%, rgba(245, 198, 108, 0.16) 0%, rgba(255, 253, 248, 0) 68%)',
    innerFrame: 'border-amber-500/35',
    ornamentColor: '#c084fc',
  },
};

const SuitSvg: React.FC<{ suit: Suit; size: number; className?: string }> = ({ suit, size, className = '' }) => {
  if (suit === 'spade') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" className={className} fill="currentColor">
        <path d="M12 2C9.5 6 4 9.6 4 14a4.5 4.5 0 0 0 7.2 3.6c-.2 1.8-.9 3.1-2.2 4.4h6c-1.3-1.3-2-2.6-2.2-4.4A4.5 4.5 0 0 0 20 14c0-4.4-5.5-8-8-12z" />
      </svg>
    );
  }
  if (suit === 'heart') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" className={className} fill="currentColor">
        <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
      </svg>
    );
  }
  if (suit === 'diamond') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" className={className} fill="currentColor">
        <path d="M12 2L4.2 12 12 22l7.8-10L12 2z" />
      </svg>
    );
  }
  if (suit === 'club') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" className={className} fill="currentColor">
        <circle cx="12" cy="7.5" r="4.2" />
        <circle cx="7.4" cy="13.5" r="4.1" />
        <circle cx="16.6" cy="13.5" r="4.1" />
        <path d="M10.7 14.5h2.6l.9 6.5h-4.4l.9-6.5z" />
      </svg>
    );
  }
  return null;
};

/** Delicate suit-specific corner ornament floating gently around the element illustration */
const SuitOrnament: React.FC<{ suit: Suit; color: string }> = ({ suit, color }) => {
  if (suit === 'spade') {
    return (
      <svg
        width="30"
        height="30"
        viewBox="0 0 32 32"
        fill="none"
        className="absolute top-[5px] right-[5px] opacity-35 pointer-events-none"
      >
        <path d="M21 5A7 7 0 1 0 27 15A5.4 5.4 0 1 1 21 5Z" fill={color} />
        <path d="M11 8L12.1 10.6L14.7 11.7L12.1 12.8L11 15.4L9.9 12.8L7.3 11.7L9.9 10.6L11 8Z" fill={color} />
      </svg>
    );
  }
  if (suit === 'heart') {
    return (
      <svg
        width="30"
        height="30"
        viewBox="0 0 32 32"
        fill="none"
        className="absolute top-[5px] right-[5px] opacity-35 pointer-events-none"
      >
        <path
          d="M21 15C18.2 12.6 16.5 10.8 16.5 8.7C16.5 7 17.8 5.8 19.4 5.8C20.3 5.8 21.1 6.3 21.6 7C22.1 6.3 22.9 5.8 23.8 5.8C25.4 5.8 26.7 7 26.7 8.7C26.7 10.8 25 12.6 22.2 15L21.6 15.5L21 15Z"
          fill={color}
        />
        <circle cx="12" cy="11" r="2" fill={color} opacity="0.65" />
        <circle cx="24" cy="20" r="1.5" fill={color} opacity="0.55" />
      </svg>
    );
  }
  if (suit === 'club') {
    return (
      <svg
        width="30"
        height="30"
        viewBox="0 0 32 32"
        fill="none"
        className="absolute top-[5px] right-[5px] opacity-35 pointer-events-none"
      >
        <circle cx="21" cy="8.5" r="2.7" fill={color} />
        <circle cx="18.2" cy="12.2" r="2.6" fill={color} />
        <circle cx="23.8" cy="12.2" r="2.6" fill={color} />
        <path d="M20.3 12.5H21.7L22.2 17H19.8L20.3 12.5Z" fill={color} />
        <path d="M12 10C13.5 9.5 14.5 8.5 15 7" stroke={color} strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  if (suit === 'diamond') {
    return (
      <svg
        width="30"
        height="30"
        viewBox="0 0 32 32"
        fill="none"
        className="absolute top-[5px] right-[5px] opacity-38 pointer-events-none"
      >
        <path d="M21 5L26 11.5L21 18L16 11.5L21 5Z" stroke={color} strokeWidth="1.5" fill={color} fillOpacity="0.28" />
        <path d="M12 12L14 14.5L12 17L10 14.5L12 12Z" fill={color} opacity="0.7" />
      </svg>
    );
  }
  return null;
};

export const PlayingCard: React.FC<PlayingCardProps> = ({
  card,
  size = 'md',
  selected = false,
  focused = false,
  dimmed = false,
  badges,
  className = '',
  style,
  onPointerDown,
  onPointerEnter,
  onClick,
  onDoubleClick,
}) => {
  const cfg = SIZE_STYLES[size];
  const isJoker = card.suit === 'joker';
  const isBigJoker = card.rank === 16;
  const red = isBigJoker || isRedSuit(card.suit);
  const elem = ELEMENT_BY_RANK[card.rank];
  const suitTheme = SUIT_ART_THEME[card.suit];

  const colorClass = isBigJoker
    ? 'text-[#cf2440]'
    : isJoker
      ? 'text-[#31449a]'
      : red
        ? 'text-[#d42a46]'
        : 'text-[#1e2438]';

  const borderStyle = selected
    ? 'ring-2 ring-amber-400 border-amber-300 shadow-[0_14px_26px_rgba(244,198,108,0.48),0_4px_12px_rgba(0,0,0,0.4)]'
    : focused
      ? 'ring-2 ring-sky-300 border-sky-200 shadow-[0_10px_22px_rgba(125,211,252,0.45),0_4px_12px_rgba(0,0,0,0.38)]'
      : badges?.isWildcard
        ? 'border-amber-400 wildcard-aura'
        : badges?.isBottomHighlight
          ? 'ring-2 ring-teal-300/80 border-teal-300'
          : 'border-[#dfd2bd] shadow-[0_4px_12px_rgba(0,0,0,0.34)]';

  return (
    <div
      data-card-id={card.id}
      data-selected={selected ? 'true' : 'false'}
      style={style}
      onPointerDown={onPointerDown}
      onPointerEnter={onPointerEnter}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={`relative overflow-hidden select-none border bg-[#fffdf8] transition-shadow duration-150 ${cfg.box} ${borderStyle} ${
        dimmed ? 'brightness-75 opacity-80' : ''
      } ${className}`}
    >
      {/* Bespoke Suit-Specific Element Character Diff Illustration */}
      <img
        src={getElementCardImage(card.rank, card.suit)}
        alt={`${elem.symbol} ${elem.nameZh}`}
        draggable={false}
        className="absolute inset-0 w-full h-full object-contain object-center pointer-events-none select-none scale-[1.07] translate-x-[5%] translate-y-[4%]"
      />

      {/* Suit-Specific Atmospheric Tint Overlay */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ background: suitTheme.washBg }}
      />

      {/* Suit-Specific Corner Ornament (md/lg) */}
      {(size === 'md' || size === 'lg') && !isJoker && !badges?.isWildcard && !badges?.isLevelCard && (
        <SuitOrnament suit={card.suit} color={suitTheme.ornamentColor} />
      )}

      {/* Soft Ivory Top-Left Corner Cushion for Crisp Rank & Suit Legibility */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(ellipse 50% 42% at 13% 11%, rgba(255,253,248,0.93) 0%, rgba(255,253,248,0.58) 48%, rgba(255,253,248,0) 80%)',
        }}
      />

      {/* Suit-Tinted Inner Frame */}
      <div className={`absolute inset-[3px] rounded-[inherit] border ${suitTheme.innerFrame} pointer-events-none`} />

      {/* Wildcard Holographic Shimmer */}
      {badges?.isWildcard && (
        <div className="absolute inset-0 rounded-[inherit] wildcard-shimmer pointer-events-none" />
      )}

      {/* Top-Left High-Legibility Corner Index */}
      <div
        className={`absolute top-[4px] left-[5px] flex flex-col items-center ${colorClass} pointer-events-none drop-shadow-[0_1px_1px_rgba(255,255,255,0.95)]`}
      >
        {isJoker ? (
          <div className="flex flex-col items-center font-serif-jp font-black leading-[1.04] tracking-tighter">
            <span className={size === 'xs' ? 'text-[9px]' : size === 'ms' ? 'text-[10px]' : size === 'sm' ? 'text-[11px]' : 'text-[14px]'}>
              {isBigJoker ? '大' : '小'}
            </span>
            <span className={size === 'xs' ? 'text-[9px]' : size === 'ms' ? 'text-[10px]' : size === 'sm' ? 'text-[11px]' : 'text-[14px]'}>
              王
            </span>
          </div>
        ) : (
          <>
            <span className={`font-black tracking-tight ${cfg.rank}`}>
              {RANK_LABELS[card.rank]}
            </span>
            <SuitSvg suit={card.suit} size={cfg.suit} className="mt-[2px]" />
            {/* Compact Left-Rail Game Tag so special cards stay visible even in tight overlap */}
            {(size === 'md' || size === 'sm' || size === 'ms') && badges?.isWildcard && (
              <span className="mt-[2px] px-[3px] py-[1px] rounded bg-gradient-to-br from-rose-500 to-amber-500 text-white text-[8px] md:text-[9px] font-black leading-none shadow">
                配
              </span>
            )}
            {(size === 'md' || size === 'sm' || size === 'ms') && !badges?.isWildcard && badges?.isLevelCard && (
              <span className="mt-[2px] px-[3px] py-[1px] rounded bg-amber-500 text-white text-[8px] md:text-[9px] font-black leading-none shadow">
                级
              </span>
            )}
            {(size === 'md' || size === 'sm' || size === 'ms') && !badges?.isWildcard && !badges?.isLevelCard && badges?.isTrump && (
              <span className="mt-[2px] px-[3px] py-[1px] rounded bg-indigo-700 text-amber-200 text-[8px] md:text-[9px] font-bold leading-none shadow">
                主
              </span>
            )}
          </>
        )}
      </div>

      {/* Bottom-Right Element Pill (e.g., 11 Na / 1 H / 14 Si) */}
      {size !== 'xs' && (
        <div
          className={`absolute bottom-[4px] right-[4px] px-[5px] py-[1.5px] rounded-[6px] border backdrop-blur-[2px] flex items-baseline gap-[2px] leading-none shadow-sm pointer-events-none ${elem.pillBg} ${elem.pillText}`}
        >
          <span className="text-[8px] font-bold opacity-75">{elem.atomicNumber}</span>
          <span className={size === 'lg' ? 'text-[12px] font-black' : size === 'md' ? 'text-[10px] font-black' : 'text-[9px] font-black'}>
            {elem.symbol}
          </span>
        </div>
      )}

      {/* Top-Right Game Badges (配 / 级 / 主) */}
      {badges?.isWildcard ? (
        <div className="absolute top-[4px] right-[4px] px-[5px] py-[1px] rounded bg-gradient-to-br from-rose-500 to-amber-500 text-white text-[10px] font-black leading-tight shadow pointer-events-none">
          配
        </div>
      ) : badges?.isLevelCard ? (
        <div className="absolute top-[4px] right-[4px] px-[5px] py-[1px] rounded bg-gradient-to-br from-amber-500 to-amber-600 text-white text-[10px] font-black leading-tight shadow pointer-events-none">
          级
        </div>
      ) : badges?.isTrump && !isJoker ? (
        <div className="absolute top-[4px] right-[4px] px-[5px] py-[1px] rounded bg-indigo-700/90 text-amber-200 text-[9px] font-bold leading-tight shadow pointer-events-none">
          主
        </div>
      ) : null}

      {/* Bashifen Point Pip (+5 / +10) */}
      {badges?.pointValue && badges.pointValue > 0 ? (
        <div className="absolute bottom-[4px] left-[4px] px-[5px] py-[1.5px] rounded-full bg-amber-500/95 text-[#1b1206] text-[10px] font-black leading-none shadow pointer-events-none">
          +{badges.pointValue}
        </div>
      ) : null}
    </div>
  );
};

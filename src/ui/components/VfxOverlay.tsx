import React from 'react';

export interface VfxEvent {
  id: number;
  title: string;
  subtitle?: string;
  tone: 'gold' | 'crimson' | 'teal' | 'violet' | 'cappuccino';
  actorName?: string;
  actorAvatar?: string;
}

const TONE_STYLES: Record<Exclude<VfxEvent['tone'], 'cappuccino'>, { grad: string; glow: string; border: string }> = {
  gold: {
    grad: 'from-amber-200 via-yellow-400 to-amber-500',
    glow: 'drop-shadow-[0_0_24px_rgba(245,190,80,0.85)]',
    border: 'border-amber-300/60 bg-gradient-to-r from-amber-950/0 via-amber-950/85 to-amber-950/0',
  },
  crimson: {
    grad: 'from-rose-100 via-rose-400 to-amber-300',
    glow: 'drop-shadow-[0_0_28px_rgba(244,63,94,0.9)]',
    border: 'border-rose-400/60 bg-gradient-to-r from-rose-950/0 via-rose-950/88 to-rose-950/0',
  },
  teal: {
    grad: 'from-teal-100 via-cyan-300 to-sky-400',
    glow: 'drop-shadow-[0_0_24px_rgba(45,212,191,0.85)]',
    border: 'border-teal-300/60 bg-gradient-to-r from-teal-950/0 via-teal-950/85 to-teal-950/0',
  },
  violet: {
    grad: 'from-fuchsia-100 via-violet-300 to-amber-200',
    glow: 'drop-shadow-[0_0_26px_rgba(167,139,250,0.9)]',
    border: 'border-violet-300/60 bg-gradient-to-r from-violet-950/0 via-violet-950/88 to-violet-950/0',
  },
};

const CappuccinoCupSvg: React.FC = () => (
  <svg width="118" height="118" viewBox="0 0 120 120" fill="none" className="drop-shadow-[0_8px_22px_rgba(245,175,85,0.65)]">
    {/* Rising Aromatic Steam Wisps */}
    <path
      d="M42 32 C37 22, 47 16, 42 7"
      stroke="#fde68a"
      strokeWidth="3.2"
      strokeLinecap="round"
      opacity="0.85"
      className="animate-pulse"
    />
    <path
      d="M58 29 C53 18, 64 12, 59 4"
      stroke="#fffbeb"
      strokeWidth="3.6"
      strokeLinecap="round"
      opacity="0.95"
      className="animate-pulse"
    />
    <path
      d="M74 33 C70 23, 79 18, 75 9"
      stroke="#fbcfe8"
      strokeWidth="3"
      strokeLinecap="round"
      opacity="0.8"
      className="animate-pulse"
    />
    {/* Saucer */}
    <ellipse cx="58" cy="96" rx="44" ry="10" fill="#fef3c7" stroke="#d97706" strokeWidth="2.5" />
    <ellipse cx="58" cy="94" rx="28" ry="5" fill="#fde68a" />
    {/* Cup Handle */}
    <path
      d="M89 52 C106 52, 108 76, 86 78"
      stroke="#fffbeb"
      strokeWidth="7"
      strokeLinecap="round"
      fill="none"
    />
    <path
      d="M89 52 C106 52, 108 76, 86 78"
      stroke="#d97706"
      strokeWidth="2.2"
      strokeLinecap="round"
      fill="none"
    />
    {/* Cup Body */}
    <path
      d="M24 44 H92 L85 86 C83 93, 72 95, 58 95 C44 95, 33 93, 31 86 Z"
      fill="url(#cupBody)"
      stroke="#b45309"
      strokeWidth="2.5"
    />
    {/* Coffee Foam Top + Sakura Heart Latte Art */}
    <ellipse cx="58" cy="44" rx="34" ry="10" fill="#78350f" stroke="#d97706" strokeWidth="2" />
    <ellipse cx="58" cy="44" rx="29" ry="7.5" fill="#d6a06e" />
    <path
      d="M58 48 C52 44, 48 41, 52 39 C55 38, 57 40, 58 42 C59 40, 61 38, 64 39 C68 41, 64 44, 58 48 Z"
      fill="#fff7ed"
    />
    {/* Sparkling Anime Highlights */}
    <circle cx="22" cy="30" r="3" fill="#fde047" />
    <circle cx="96" cy="36" r="2.5" fill="#f9a8d4" />
    <defs>
      <linearGradient id="cupBody" x1="24" y1="44" x2="92" y2="95" gradientUnits="userSpaceOnUse">
        <stop stopColor="#fffbeb" />
        <stop offset="0.6" stopColor="#fef3c7" />
        <stop offset="1" stopColor="#f5d0a9" />
      </linearGradient>
    </defs>
  </svg>
);

export const VfxOverlay: React.FC<{ event: VfxEvent | null }> = ({ event }) => {
  if (!event) return null;

  // Special Exclusive Cut-In Animation: 「给阿姨倒一杯卡布奇诺！」
  if (event.tone === 'cappuccino') {
    return (
      <div
        key={event.id}
        className="fixed inset-0 pointer-events-none z-50 flex items-center justify-center"
      >
        <div className="animate-vfx-slash w-full max-w-[900px] py-5 px-8 border-y-2 border-amber-300/90 bg-gradient-to-r from-[#1a0c04]/0 via-[#1d0e05]/96 to-[#1a0c04]/0 backdrop-blur-md flex items-center justify-center gap-6 shadow-[0_0_64px_rgba(245,158,11,0.55)]">
          {event.actorAvatar && (
            <div className="w-20 h-20 rounded-full overflow-hidden border-[3px] border-amber-300 shadow-[0_0_24px_rgba(251,191,36,0.75)] shrink-0">
              <img src={event.actorAvatar} alt={event.actorName ?? ''} className="w-full h-full object-cover" />
            </div>
          )}

          <CappuccinoCupSvg />

          <div className="flex flex-col items-start">
            <div className="px-3 py-0.5 rounded-full bg-amber-400/25 border border-amber-300/70 text-amber-100 text-xs font-black tracking-widest mb-1.5 shadow">
              ☕ 逆转时刻 · {event.actorName ?? '牌手'}
            </div>
            <div className="font-serif-jp font-black text-4xl tracking-[0.12em] text-amber-200 [text-shadow:0_3px_18px_rgba(0,0,0,0.95),0_0_24px_rgba(245,180,80,0.85)]">
              {event.title}
            </div>
            {event.subtitle && (
              <div className="mt-1.5 text-sm font-bold tracking-wider text-rose-200 [text-shadow:0_2px_10px_rgba(0,0,0,0.9)]">
                ✦ {event.subtitle} ✦
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const style = TONE_STYLES[event.tone];
  return (
    <div
      key={event.id}
      className="fixed inset-0 pointer-events-none z-50 flex items-center justify-center px-3"
    >
      <div
        className={`animate-vfx-slash w-full max-w-[820px] py-3.5 md:py-4 px-5 md:px-8 border-y ${style.border} backdrop-blur-sm flex items-center justify-center gap-4 md:gap-5`}
      >
        {event.actorAvatar && (
          <div className="relative shrink-0">
            <div className="w-14 h-14 md:w-18 md:h-18 rounded-full overflow-hidden border-[3px] border-amber-300 shadow-[0_0_22px_rgba(251,191,36,0.7)]">
              <img src={event.actorAvatar} alt={event.actorName ?? ''} className="w-full h-full object-cover" />
            </div>
            <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 px-2 py-0 rounded-full bg-amber-400 text-[#1b1003] text-[9px] font-black whitespace-nowrap shadow">
              🔊 {event.actorName ?? '发言'}
            </div>
          </div>
        )}
        <div className={`flex flex-col ${event.actorAvatar ? 'items-start text-left' : 'items-center text-center'}`}>
          {!event.actorAvatar && event.actorName && (
            <div className="px-2.5 py-0.5 rounded-full bg-amber-400/20 border border-amber-300/60 text-amber-100 text-[11px] font-black mb-1">
              🔊 {event.actorName}
            </div>
          )}
          <div
            className={`font-serif-jp font-black text-2xl sm:text-3xl md:text-5xl tracking-[0.14em] bg-gradient-to-b ${style.grad} bg-clip-text text-transparent ${style.glow}`}
          >
            {event.title}
          </div>
          {event.subtitle && (
            <div className="mt-1 text-xs md:text-sm font-semibold tracking-[0.16em] text-amber-100/95">
              ✦ {event.subtitle} ✦
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

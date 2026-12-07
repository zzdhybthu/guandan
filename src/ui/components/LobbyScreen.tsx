import React from 'react';
import { AISeatConfig, GameConfig, GameId, RANK_LABELS, Rank, VisionMode } from '../../engine/core/types';
import { CareerStats } from '../../engine/core/stats';
import { GAME_LIST } from '../../engine';
import { CHARACTERS, formatDepthRounds, getDepthTitle, VISION_LABELS } from '../characters';
import { assetUrl } from '../assetUrl';
import { SalonEmblem } from './SalonEmblem';
import { HintConfigControl } from './HintConfigControl';
import { useViewport } from '../useViewport';
import {
  BookOpen,
  Brain,
  Eye,
  Music,
  Play,
  RotateCw,
  Sparkles,
  Trophy,
  Volume2,
  VolumeX,
} from 'lucide-react';

interface LobbyScreenProps {
  config: GameConfig;
  career: CareerStats;
  onConfigChange: (next: GameConfig) => void;
  onStartGame: () => void;
  onOpenRules: () => void;
  onOpenGallery: () => void;
  muted: boolean;
  onToggleMute: () => void;
  bgmOn: boolean;
  onToggleBgm: () => void;
}

const START_LEVELS: Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
const VISION_MODES: VisionMode[] = ['none', 'teammate', 'all'];
const QUICK_DEPTHS = [4, 8, 16, 32, 60, 120];

export const LobbyScreen: React.FC<LobbyScreenProps> = ({
  config,
  career,
  onConfigChange,
  onStartGame,
  onOpenRules,
  onOpenGallery,
  muted,
  onToggleMute,
  bgmOn,
  onToggleBgm,
}) => {
  const vp = useViewport();
  const totalPlayed =
    career.byMode.guandan.played + career.byMode.doudizhu.played + career.byMode.bashifen.played;
  const totalWon =
    career.byMode.guandan.won + career.byMode.doudizhu.won + career.byMode.bashifen.won;
  const winRate = totalPlayed > 0 ? Math.round((totalWon / totalPlayed) * 100) : 0;

  const updateAI = (seatIndex: number, patch: Partial<AISeatConfig>) => {
    const nextAis = config.aiConfigs.map((ai) =>
      ai.seatIndex === seatIndex ? { ...ai, ...patch } : ai,
    );
    onConfigChange({ ...config, aiConfigs: nextAis });
  };

  const applyPreset = (depthN: number, vision: VisionMode) => {
    onConfigChange({
      ...config,
      aiConfigs: config.aiConfigs.map((ai) => ({ ...ai, depthN, vision })),
    });
  };

  return (
    <div
      className={`relative w-full h-full ${
        vp.isCompactHeight || vp.width < 1024 ? 'overflow-y-auto' : 'overflow-hidden'
      } flex flex-col justify-between`}
    >
      {/* Alchemical Chemical-Element Observatory Salon Backdrop */}
      <img
        src={assetUrl('assets/bg-salon.jpg')}
        alt="愚者牌庄"
        className="fixed inset-0 w-full h-full object-cover scale-[1.02] pointer-events-none"
      />
      <div className="fixed inset-0 bg-gradient-to-b from-[#090e1f]/78 via-[#0c142a]/66 to-[#080c1a]/92 pointer-events-none" />

      {/* Top Navigation Bar */}
      <header
        className={`relative z-20 flex items-center justify-between shrink-0 ${
          vp.isCompactHeight
            ? 'px-3 py-1.5 gap-2'
            : vp.width < 460
              ? 'px-2.5 py-2 gap-1.5'
              : 'px-4 py-3 md:px-8 md:py-4 gap-2'
        }`}
      >
        <div className={`flex items-center min-w-0 shrink-0 ${vp.width < 460 ? 'gap-1.5' : 'gap-2.5 md:gap-3.5'}`}>
          <div
            className={`${
              vp.width < 460 ? 'w-7 h-7 rounded-lg' : 'w-9 h-9 md:w-11 md:h-11 rounded-xl md:rounded-2xl'
            } bg-gradient-to-br from-amber-300/90 via-sky-300/80 to-indigo-500 p-[1.5px] shadow-[0_0_24px_rgba(244,198,108,0.4)] shrink-0`}
          >
            <div className={`w-full h-full ${vp.width < 460 ? 'rounded-[7px]' : 'rounded-[11px] md:rounded-[14px]'} bg-[#0e152b] flex items-center justify-center`}>
              <SalonEmblem className={vp.width < 460 ? 'w-4 h-4' : 'w-5 h-5 md:w-7 md:h-7'} />
            </div>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1
                className={`font-serif-jp font-black ${
                  vp.width < 460 ? 'text-[15px] tracking-[0.06em]' : 'text-lg sm:text-xl md:text-2xl tracking-[0.12em]'
                } bg-gradient-to-r from-amber-100 via-sky-100 to-amber-200 bg-clip-text text-transparent whitespace-nowrap`}
              >
                愚者牌庄
              </h1>
              {vp.width >= 640 && (
                <span className="inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-widest bg-amber-400/16 border border-amber-300/40 text-amber-200 whitespace-nowrap">
                  THE FOOL&apos;S SALON
                </span>
              )}
            </div>
          </div>
        </div>

        <div className={`flex items-center shrink-0 ${vp.width < 460 ? 'gap-1' : 'gap-1.5 md:gap-2.5'}`}>
          {/* Player Profile & Career Record */}
          <div className="hidden xl:flex items-center gap-2.5 px-3 py-1 rounded-2xl salon-glass border-amber-300/35">
            <img
              src={CHARACTERS.player.avatar}
              alt="你"
              className="w-8 h-8 rounded-full border border-amber-300/80 object-cover"
            />
            <div className="leading-tight text-[11px]">
              <div className="font-bold text-amber-100 flex items-center gap-1.5">
                <span>你 · 愚者客卿</span>
                <span className="inline-flex items-center gap-0.5 text-amber-300 font-black">
                  <Trophy className="w-3 h-3" />
                  {totalPlayed > 0 ? `${totalWon}胜/${totalPlayed}局 (${winRate}%)` : '初入牌庄'}
                </span>
              </div>
              <div className="text-[10px] text-slate-400">
                最高级牌 · 打{RANK_LABELS[career.highestGuandanLevel as Rank]}
              </div>
            </div>
          </div>

          {vp.isMobileDevice && (
            <button
              type="button"
              onClick={vp.toggleOrientation}
              aria-label={vp.isLandscape ? '切换竖屏' : '切换横屏'}
              title={vp.isLandscape ? '切换为竖屏布局' : '切换为横屏布局（推荐）'}
              className={`flex items-center gap-1 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-300/55 text-sky-100 font-bold transition cursor-pointer whitespace-nowrap ${
                vp.width < 460 ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs'
              }`}
            >
              <RotateCw className={vp.width < 460 ? 'w-3 h-3 text-sky-300' : 'w-3.5 h-3.5 text-sky-300'} />
              <span>{vp.isLandscape ? '竖屏' : '横屏'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenGallery}
            className={`flex items-center gap-1 rounded-xl salon-glass hover:border-pink-300/60 text-pink-100 font-bold transition cursor-pointer whitespace-nowrap ${
              vp.width < 460 ? 'px-1.5 py-1 text-[11px]' : 'px-2.5 md:px-3.5 py-1.5 text-xs'
            }`}
          >
            <Sparkles className={vp.width < 460 ? 'w-3 h-3 text-pink-300' : 'w-3.5 h-3.5 text-pink-300'} />
            <span>{vp.width >= 640 ? '元素图鉴 (H~Si)' : '图鉴'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenRules}
            className={`flex items-center gap-1 rounded-xl salon-glass hover:border-amber-300/60 text-amber-100 font-bold transition cursor-pointer whitespace-nowrap ${
              vp.width < 460 ? 'px-1.5 py-1 text-[11px]' : 'px-2.5 md:px-3.5 py-1.5 text-xs'
            }`}
          >
            <BookOpen className={vp.width < 460 ? 'w-3 h-3 text-amber-300' : 'w-3.5 h-3.5 text-amber-300'} />
            <span>{vp.width >= 640 ? '规则与操作' : '规则'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleBgm}
            title={bgmOn ? '关闭背景音乐' : '开启牌庄背景音乐'}
            className={`flex items-center gap-1 rounded-xl salon-glass text-xs font-semibold transition cursor-pointer ${
              vp.width < 460 ? 'p-1.5' : 'px-2 md:px-2.5 py-1.5'
            } ${
              bgmOn ? 'border-sky-300/60 text-sky-200' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Music className="w-3.5 h-3.5" />
            {vp.width >= 768 && <span>背景乐</span>}
          </button>

          <button
            type="button"
            onClick={onToggleMute}
            title={muted ? '开启音效' : '静音'}
            className={`${vp.width < 460 ? 'p-1.5' : 'p-2'} rounded-xl salon-glass hover:border-amber-300/60 text-amber-200 transition cursor-pointer`}
          >
            {muted ? <VolumeX className={vp.width < 460 ? 'w-3.5 h-3.5 text-slate-400' : 'w-4 h-4 text-slate-400'} /> : <Volume2 className={vp.width < 460 ? 'w-3.5 h-3.5' : 'w-4 h-4'} />}
          </button>
        </div>
      </header>

      {/* Center Content Container */}
      <main
        className={`relative z-20 flex-1 flex flex-col max-w-[1260px] w-full mx-auto px-4 md:px-8 py-2 gap-4 md:gap-5 ${
          vp.isCompactHeight || vp.width < 1024 ? 'justify-start pb-6' : 'justify-center pb-2'
        }`}
      >
        {/* Step 1: Game Mode Selector */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-serif-jp font-bold text-sm text-amber-200 tracking-[0.12em] flex items-center gap-2">
              <span className="w-1.5 h-4 rounded-full bg-gradient-to-b from-amber-300 to-sky-400" />
              选择玩法
            </h2>
          </div>

          <div className={`grid gap-2.5 md:gap-4 ${vp.width >= 640 ? 'grid-cols-3' : 'grid-cols-1'}`}>
            {GAME_LIST.map((plugin) => {
              const active = config.gameId === plugin.id;
              return (
                <button
                  key={plugin.id}
                  type="button"
                  onClick={() => onConfigChange({ ...config, gameId: plugin.id as GameId })}
                  className={`relative text-left p-4 rounded-2xl transition-all duration-200 cursor-pointer overflow-hidden ${
                    active
                      ? 'salon-glass border-amber-300/85 ring-2 ring-amber-300/45 shadow-[0_0_32px_rgba(244,198,108,0.28)] -translate-y-0.5'
                      : 'salon-glass border-white/15 hover:border-amber-200/45 opacity-82 hover:opacity-100'
                  }`}
                >
                  {active && (
                    <div className="absolute top-0 right-0 px-2.5 py-0.5 rounded-bl-xl bg-gradient-to-r from-amber-400 to-sky-400 text-[#120d05] text-[10px] font-black">
                      已选
                    </div>
                  )}
                  <div className="font-serif-jp font-black text-xl text-amber-50 tracking-wider">
                    {plugin.nameZh}
                  </div>
                  <p className="mt-1.5 text-xs text-slate-300/85">{plugin.subtitleZh}</p>
                </button>
              );
            })}
          </div>
        </section>

        {/* Step 2: Independent 3-AI Customizer (N × 3 Matrix, N = 1..120) */}
        <section>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
            <h2 className="font-serif-jp font-bold text-sm text-amber-200 tracking-[0.12em] flex items-center gap-2">
              <span className="w-1.5 h-4 rounded-full bg-gradient-to-b from-sky-300 to-indigo-400" />
              对手与搭档
            </h2>

            {/* Quick Presets */}
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="hidden sm:inline text-slate-400 mr-1">快捷预设：</span>
              <button
                type="button"
                onClick={() => applyPreset(4, 'none')}
                className="px-2.5 py-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/15 text-slate-200 cursor-pointer transition"
              >
                轻松 (4步·仅记牌)
              </button>
              <button
                type="button"
                onClick={() => applyPreset(16, 'teammate')}
                className="px-2.5 py-1 rounded-lg bg-teal-500/15 hover:bg-teal-500/25 border border-teal-400/35 text-teal-200 cursor-pointer transition"
              >
                进阶 (16步·看队友)
              </button>
              <button
                type="button"
                onClick={() => applyPreset(60, 'all')}
                className="px-2.5 py-1 rounded-lg bg-amber-500/18 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 cursor-pointer transition"
              >
                宗师 (60步·全知)
              </button>
            </div>
          </div>

          <div className={`grid gap-3 md:gap-4 ${vp.width >= 780 ? 'grid-cols-3' : 'grid-cols-1'}`}>
            {config.aiConfigs.map((ai) => {
              const char = CHARACTERS[ai.characterId];
              const seatRole =
                ai.seatIndex === 2
                  ? '北家 · 对家'
                  : ai.seatIndex === 1
                    ? '东家'
                    : '西家';

              const vInfo = VISION_LABELS[ai.vision];

              return (
                <div
                  key={ai.seatIndex}
                  className={`relative rounded-2xl salon-glass p-4 flex flex-col gap-3 transition-all ${
                    ai.seatIndex === 2
                      ? 'border-teal-300/40'
                      : 'border-amber-300/30'
                  }`}
                >
                  {/* Character Header */}
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-16 h-16 rounded-2xl overflow-hidden border-2 shrink-0 bg-gradient-to-br ${char.ringBg} ${
                        ai.seatIndex === 2 ? 'border-teal-300/80' : 'border-amber-300/75'
                      } shadow-lg`}
                    >
                      <img
                        src={char.avatar}
                        alt={char.name}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-serif-jp font-black text-base text-amber-50 truncate">
                          {char.name}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap ${
                            ai.seatIndex === 2
                              ? 'bg-teal-400/20 text-teal-200 border border-teal-300/40'
                              : 'bg-rose-400/18 text-rose-200 border border-rose-300/35'
                          }`}
                        >
                          {seatRole}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-300/80 mt-0.5 line-clamp-2 leading-snug">
                        {char.bio}
                      </p>
                    </div>
                  </div>

                  {/* Depth N Slider (1..120 steps) + Quick Chips */}
                  <div className="space-y-1.5 pt-1 border-t border-white/10">
                    <div className="flex items-center justify-between gap-1 text-xs">
                      <span className="flex items-center gap-1 text-slate-200 font-semibold whitespace-nowrap">
                        <Brain className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                        {vp.width >= 780 && vp.width < 1024 ? '步数 N' : '推演步数 N'}
                      </span>
                      <span className="font-black text-amber-300 flex items-center gap-1 whitespace-nowrap">
                        <span>N={ai.depthN}步</span>
                        {!(vp.width >= 780 && vp.width < 1024) && (
                          <span className="text-[10px] font-semibold text-sky-200/85">
                            ({formatDepthRounds(ai.depthN, 4)})
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-amber-400/15 text-[10px] text-amber-200 font-bold whitespace-nowrap">
                          {getDepthTitle(ai.depthN)}
                        </span>
                      </span>
                    </div>

                    <input
                      type="range"
                      min={1}
                      max={120}
                      step={1}
                      value={ai.depthN}
                      onChange={(e) => updateAI(ai.seatIndex, { depthN: Number(e.target.value) })}
                      className="w-full accent-amber-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
                    />
                    <div className="grid grid-cols-6 gap-1 text-[10px]">
                      {QUICK_DEPTHS.map((presetN) => (
                        <button
                          key={presetN}
                          type="button"
                          onClick={() => updateAI(ai.seatIndex, { depthN: presetN })}
                          className={`py-0.5 rounded border transition cursor-pointer whitespace-nowrap text-center ${
                            ai.depthN === presetN
                              ? 'bg-amber-400/25 border-amber-300/60 text-amber-100 font-bold'
                              : 'bg-slate-900/50 border-white/10 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {vp.width >= 780 && vp.width < 1024 ? `${presetN}` : `${presetN}步`}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 3-Tier Vision Selector */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-slate-200 font-semibold">
                        <Eye className="w-3.5 h-3.5 text-sky-300" />
                        视野模式
                      </span>
                      <span className="text-[10px] text-amber-200/80 font-bold">
                        {ai.depthN}步 × {vInfo.short}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5">
                      {VISION_MODES.map((vm) => {
                        const selected = ai.vision === vm;
                        const label = VISION_LABELS[vm];
                        return (
                          <button
                            key={vm}
                            type="button"
                            title={label.desc}
                            onClick={() => updateAI(ai.seatIndex, { vision: vm })}
                            className={`py-1.5 px-1 rounded-xl text-[11px] font-bold border transition cursor-pointer ${
                              selected
                                ? vm === 'all'
                                  ? 'bg-amber-400/28 border-amber-300 text-amber-100 shadow'
                                  : vm === 'teammate'
                                    ? 'bg-teal-400/25 border-teal-300 text-teal-100 shadow'
                                    : 'bg-sky-400/25 border-sky-300 text-sky-100 shadow'
                                : 'bg-slate-900/60 border-white/10 text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
                            }`}
                          >
                            {label.short}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Bottom Match Options + Launch CTA */}
        <section className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 md:gap-4 px-4 md:px-5 py-3.5 rounded-2xl salon-glass border-amber-300/35">
          <div className="flex items-center gap-3 md:gap-5 flex-wrap">
            {config.gameId !== 'doudizhu' && (
              <div className="flex items-center gap-2.5 text-xs">
                <span className="text-amber-200/90 font-bold">起始级牌：</span>
                <select
                  value={config.startingLevel ?? 2}
                  onChange={(e) =>
                    onConfigChange({ ...config, startingLevel: Number(e.target.value) as Rank })
                  }
                  className="px-3 py-1.5 rounded-xl bg-slate-900/90 border border-amber-300/40 text-amber-100 font-bold cursor-pointer focus:outline-none focus:border-amber-300"
                >
                  {START_LEVELS.map((lv) => (
                    <option key={lv} value={lv}>
                      打 {RANK_LABELS[lv]}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {config.gameId === 'doudizhu' && (
              <div className="flex items-center gap-2.5 text-xs">
                <span className="text-amber-200/90 font-bold">身份分配：</span>
                <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-900/80 border border-white/10">
                  {(
                    [
                      { key: 'draw', label: '抽牌决定' },
                      { key: 'landlord', label: '指定我为地主' },
                      { key: 'peasant', label: '指定我为农民' },
                    ] as const
                  ).map((opt) => {
                    const active = (config.ddzRolePref ?? 'draw') === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => onConfigChange({ ...config, ddzRolePref: opt.key })}
                        className={`px-3 py-1 rounded-lg font-bold transition cursor-pointer ${
                          active
                            ? 'bg-amber-400/25 border border-amber-300/60 text-amber-100 shadow'
                            : 'text-slate-400 hover:text-slate-200 border border-transparent'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {config.gameId === 'guandan' && (
              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.enableTribute ?? true}
                  onChange={(e) => onConfigChange({ ...config, enableTribute: e.target.checked })}
                  className="accent-amber-400 w-4 h-4 rounded cursor-pointer"
                />
                <span>续局进贡 / 还贡 / 抗贡</span>
              </label>
            )}

            <HintConfigControl
              hintConfig={config.hintConfig ?? { depthN: 8, vision: 'none' }}
              onChange={(patch) =>
                onConfigChange({
                  ...config,
                  hintConfig: { ...(config.hintConfig ?? { depthN: 8, vision: 'none' }), ...patch },
                })
              }
              placement="up"
            />
          </div>

          <button
            type="button"
            onClick={onStartGame}
            className="flex items-center justify-center gap-2.5 px-8 md:px-10 py-3 rounded-2xl bg-gradient-to-r from-amber-300 via-amber-400 to-sky-400 hover:brightness-110 active:scale-[0.98] text-[#120d05] font-serif-jp font-black text-base md:text-lg tracking-[0.16em] shadow-[0_8px_32px_rgba(245,175,90,0.48)] border border-amber-100/80 transition cursor-pointer shrink-0 w-full sm:w-auto"
          >
            <Play className="w-5 h-5 fill-current" />
            开始牌局
          </button>
        </section>
      </main>
    </div>
  );
};

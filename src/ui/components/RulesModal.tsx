import React, { useEffect, useState } from 'react';
import { GameId } from '../../engine/core/types';
import { BookOpen, Hand, Keyboard, Sparkles, X } from 'lucide-react';

interface RulesModalProps {
  open: boolean;
  defaultTab?: GameId | 'controls';
  onClose: () => void;
}

export const RulesModal: React.FC<RulesModalProps> = ({ open, defaultTab = 'guandan', onClose }) => {
  const [tab, setTab] = useState<GameId | 'controls'>(defaultTab);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/70 backdrop-blur-sm flex items-center justify-center p-2.5 md:p-6"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[760px] max-h-[92%] rounded-2xl md:rounded-3xl salon-glass border-amber-300/45 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 md:px-6 py-3 md:py-4 border-b border-amber-300/20 bg-slate-950/60">
          <div className="flex items-center gap-2 md:gap-2.5">
            <BookOpen className="w-4 h-4 md:w-5 md:h-5 text-amber-300" />
            <h2 className="font-serif-jp font-black text-base md:text-lg text-amber-100 tracking-wider">
              愚者牌庄 · 规则与操作指南
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-white/10 text-slate-300 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1.5 md:gap-2 px-4 md:px-6 pt-2.5 md:pt-3 border-b border-white/10 pb-2.5 md:pb-3 bg-slate-950/35 overflow-x-auto">
          {[
            { id: 'guandan' as const, label: '掼蛋规则' },
            { id: 'doudizhu' as const, label: '四人斗地主规则' },
            { id: 'bashifen' as const, label: '打八十分规则' },
            { id: 'controls' as const, label: '摸牌 / 理牌与全键盘按键' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 md:px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
                tab === t.id
                  ? 'bg-gradient-to-r from-amber-400/30 to-sky-400/25 border border-amber-300/60 text-amber-100'
                  : 'bg-white/5 text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto text-sm text-slate-200/95 space-y-4 leading-relaxed">
          {tab === 'guandan' && (
            <>
              <p className="text-amber-200 font-bold">4人 2v2 搭档对抗 · 两副牌 108 张（每人 27 张）</p>
              <ul className="list-disc pl-5 space-y-2 text-xs leading-6">
                <li>
                  <strong className="text-amber-100">级牌与大小：</strong>
                  当前打的级牌（默认打 2）大于 A、小于小王：<code>普通 2..A &lt; 级牌 &lt; 小王 &lt; 大王</code>。
                </li>
                <li>
                  <strong className="text-amber-100">逢人配（红桃级牌）：</strong>
                  两张红桃当前级牌为万能百搭牌（标记 <span className="text-rose-300 font-bold">配</span>），可替代除大小王外的任意花色与点数，用于凑炸弹、同花顺、钢板、连对、三带二、顺子等；若多义，选牌后可按 <code>M</code> 或点击切换指定牌型。
                </li>
                <li>
                  <strong className="text-amber-100">标准牌型与炸弹阶梯：</strong>
                  单张、对子、三张、三带二（须带对子）、顺子（严格 5 张，A 可作 A2345 或 10JQKA）、连对/木板（3 连对 6 张）、钢板（2 连三张 6 张）。
                  <br />
                  炸弹大小：<code>4张炸 &lt; 5张炸 &lt; 同花顺（5张）&lt; 6张炸 &lt; 7张炸 &lt; 8张+炸 &lt; 天王炸（四王）</code>。
                </li>
                <li>
                  <strong className="text-amber-100">接风与升级：</strong>
                  当一名玩家出完最后一手且其余三家全过时，由其<strong className="text-teal-300">搭档接风</strong>直接获得领出权。先出完两名成员的一方获胜：双下（一二游）连升 3 级、一三游升 2 级、一四游升 1 级。次局自动触发进贡/还贡及双大王抗贡。
                </li>
              </ul>
            </>
          )}

          {tab === 'doudizhu' && (
            <>
              <p className="text-amber-200 font-bold">4人双副牌斗地主（1 地主 vs 3 农民）· 108 张（每人 25 张 + 8 张底牌）</p>
              <ul className="list-disc pl-5 space-y-2 text-xs leading-6">
                <li>
                  <strong className="text-amber-100">确定地主方式：</strong>
                  开局前可在大厅选择「叫地主（1~3 分）」「抽牌定地主」或直接指定身份。地主收入 8 张明示底牌（共 33 张手牌）并率先出牌，其余 3 人结为农民同盟。
                </li>
                <li>
                  <strong className="text-amber-100">牌型与多张炸弹：</strong>
                  支持单张、对子（含对小王/对大王）、三张、三带一、三带二、顺子（5 张起）、连对（3 对起）、飞机及带翅膀、四带二、4~8 张炸弹（张数多者大），以及四王<strong className="text-rose-300">天王炸</strong>（全场最大）。
                </li>
                <li>
                  <strong className="text-amber-100">胜负判定：</strong>
                  地主先出完即地主胜，任一农民先出完即农民阵营胜；叫分仅决定地主归属，炸弹与春天不额外翻倍。
                </li>
              </ul>
            </>
          )}

          {tab === 'bashifen' && (
            <>
              <p className="text-amber-200 font-bold">4人 2v2 抓分升级 · 两副牌 108 张（每人 25 张 + 8 张底牌）</p>
              <ul className="list-disc pl-5 space-y-2 text-xs leading-6">
                <li>
                  <strong className="text-amber-100">边摸牌边亮主 / 反主：</strong>
                  逐张摸牌期间摸到当前级牌即可点击<strong className="text-rose-300">亮主</strong>（或按数字键 <code>1~4</code>）；持有同花色一对级牌或双小王/双大王可<strong className="text-amber-300">反主</strong>。无人亮主时翻底定主。庄家收入 8 张底牌后自由选择 8 张<strong className="text-amber-200">扣底</strong>。
                </li>
                <li>
                  <strong className="text-amber-100">主牌与拖拉机：</strong>
                  大小王、所有级牌与主花色均为「主牌」；副牌跳过级牌连续成对即可组成「拖拉机」（例如打 5 时，4466 为合法拖拉机）。
                </li>
                <li>
                  <strong className="text-amber-100">跟牌、毙牌与甩牌：</strong>
                  有首家花色须必跟，有对必跟对，有拖拉机必跟拖拉机；绝门时可用同结构主牌「毙牌」。甩牌若被他家同门更大牌型管住则强出最小被管牌。
                </li>
                <li>
                  <strong className="text-amber-100">抓分 80 分上台与抠底：</strong>
                  5=5 分、10=10 分、K=10 分。闲家赢得最后一墩触发<strong className="text-amber-300">抠底</strong>（单张 ×2、对子 ×4、拖拉机 ×8+）。闲家满 80 分上台坐庄，每多 40 分多升 1 级；不足 80 分则庄家守庄升级。
                </li>
              </ul>
            </>
          )}

          {tab === 'controls' && (
            <div className="space-y-3 text-xs leading-6">
              <div className="p-3.5 rounded-2xl bg-amber-400/10 border border-amber-300/30 space-y-1.5">
                <div className="font-bold text-amber-200 flex items-center gap-1.5">
                  <Hand className="w-4 h-4" />
                  摸牌与理牌
                </div>
                <p>• <strong>手动摸牌 / 自动翻牌</strong>：点击牌堆或按 <code>Space</code> 翻开顶牌，拖入或点击手牌任意缝隙插入；开启<strong>「自动翻牌 (A)」</strong>后每轮自动翻开新牌，仍由你亲手摆放位置；点击<strong>「一键发牌」</strong>可流畅逐张发完剩余牌。</p>
                <p>• <strong>自由理牌与纵列叠放</strong>：按住手牌左右拖动改序，向上拖至桌面直接出牌；<code>Shift + 滑动</code> 划选；选中多张后按 <code>G</code> 叠为一列，双击或按 <code>U</code> 展开；右键清空选中。</p>
              </div>

              <div className="p-3.5 rounded-2xl bg-sky-400/10 border border-sky-300/30 space-y-2">
                <div className="font-bold text-sky-200 flex items-center gap-1.5">
                  <Keyboard className="w-4 h-4" />
                  全键盘操作（Vim 风格 H / J / K / L）
                </div>
                <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-[11px]">
                  <div><code>h</code> / <code>l</code>：左 / 右移动焦点牌（摸牌时移动插入槽位）</div>
                  <div><code>k</code> / <code>j</code>：抬起（选中）/ 放下（取消选中）焦点牌</div>
                  <div><code>Shift+H</code> / <code>Shift+L</code>：将焦点牌或整列向左 / 右移位</div>
                  <div><code>Space</code>：摸牌 · 插槽确认 · 切换焦点牌选中</div>
                  <div><code>Enter</code>：出牌 / 确认扣底 / 确认进贡 / 插入选位</div>
                  <div><code>I</code> 或 <code>S</code>：摸牌时一键顺位插入</div>
                  <div><code>A</code>：开关「自动翻牌」</div>
                  <div><code>P</code>：不出（过牌） · <code>T</code>：智能提示</div>
                  <div><code>G</code>：将所选牌叠为一列 · <code>U</code> / <code>Shift+U</code>：展开</div>
                  <div><code>R</code> / <code>F</code>：按点数 / 按花色理牌</div>
                  <div><code>X</code> / <code>Esc</code>：清空全部选牌 · <code>M</code>：切换逢人配牌型</div>
                  <div><code>C</code> / <code>V</code>：记牌器 / AI 推演 · <code>E</code>：快捷语音</div>
                </div>
              </div>

              <div className="p-3.5 rounded-2xl bg-indigo-400/10 border border-indigo-300/30 space-y-1">
                <div className="font-bold text-indigo-200 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4" />
                  对手推演设置
                </div>
                <p>• 每位对手和搭档都可独立设置 <strong>推演上限 N = 1～120 步</strong> 和 <strong>视野（仅记牌、队友可见、全知）</strong>。一步是一次单人行动。「AI 推演」会显示本次在时间预算内实际算到的深度。</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

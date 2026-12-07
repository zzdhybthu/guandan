import { Rank, Suit } from '../engine/core/types';
import { assetUrl } from './assetUrl';

export type RegularSuit = 'spade' | 'heart' | 'club' | 'diamond';

export interface ElementPersona {
  rank: Rank;
  atomicNumber: number;
  symbol: string;
  nameZh: string;
  epithet: string;
  personality: string;
  /** Original base character illustration (preserved untouched) */
  image: string;
  /** Bespoke suit-specific character diff variants (falls back to base image until generated) */
  suitImages?: Partial<Record<RegularSuit, string>>;
  pillBg: string;
  pillText: string;
}

/**
 * 15 bespoke anime chemical element characters mapped to playing card ranks:
 * A -> H (1), 2 -> He (2), 3 -> Li (3), 4 -> Be (4), 5 -> B (5),
 * 6 -> C (6), 7 -> N (7), 8 -> O (8), 9 -> F (9), 10 -> Ne (10),
 * J -> Na (11), Q -> Mg (12), K -> Al (13),
 * 小王 -> Si (14 · 晶态), 大王 -> Si (14 · 炽皇)
 */
export const ELEMENT_BY_RANK: Record<Rank, ElementPersona> = {
  14: {
    rank: 14,
    atomicNumber: 1,
    symbol: 'H',
    nameZh: '氢',
    epithet: '星泡元气娘',
    personality: '轻盈活泼的宇宙起点少女，总是元气满满地冒泡打招呼。',
    image: assetUrl('assets/elements/el-h.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-h-spade.png'),
      heart: assetUrl('assets/elements/suits/el-h-heart.png'),
      club: assetUrl('assets/elements/suits/el-h-club.png'),
      diamond: assetUrl('assets/elements/suits/el-h-diamond.png'),
    },
    pillBg: 'bg-sky-100/90 border-sky-300/80',
    pillText: 'text-sky-700',
  },
  2: {
    rank: 2,
    atomicNumber: 2,
    symbol: 'He',
    nameZh: '氦',
    epithet: '云眠惰性酱',
    personality: '软绵绵飘在半空的慵懒系少女，对一切化学反应都毫不动摇。',
    image: assetUrl('assets/elements/el-he.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-he-spade.png'),
      heart: assetUrl('assets/elements/suits/el-he-heart.png'),
      club: assetUrl('assets/elements/suits/el-he-club.png'),
      diamond: assetUrl('assets/elements/suits/el-he-diamond.png'),
    },
    pillBg: 'bg-purple-100/90 border-purple-300/80',
    pillText: 'text-purple-700',
  },
  3: {
    rank: 3,
    atomicNumber: 3,
    symbol: 'Li',
    nameZh: '锂',
    epithet: '绯焰充电宝',
    personality: '干劲十足的绯红焰色小太阳，随时准备冲锋陷阵。',
    image: assetUrl('assets/elements/el-li.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-li-spade.png'),
      heart: assetUrl('assets/elements/suits/el-li-heart.png'),
      club: assetUrl('assets/elements/suits/el-li-club.png'),
      diamond: assetUrl('assets/elements/suits/el-li-diamond.png'),
    },
    pillBg: 'bg-rose-100/90 border-rose-300/80',
    pillText: 'text-rose-700',
  },
  4: {
    rank: 4,
    atomicNumber: 4,
    symbol: 'Be',
    nameZh: '铍',
    epithet: '翠晶甜毒姬',
    personality: '外表温婉可人的绿柱石少女，温柔微笑下藏着一丝神秘危险。',
    image: assetUrl('assets/elements/el-be.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-be-spade.png'),
      heart: assetUrl('assets/elements/suits/el-be-heart.png'),
      club: assetUrl('assets/elements/suits/el-be-club.png'),
      diamond: assetUrl('assets/elements/suits/el-be-diamond.png'),
    },
    pillBg: 'bg-emerald-100/90 border-emerald-300/80',
    pillText: 'text-emerald-700',
  },
  5: {
    rank: 5,
    atomicNumber: 5,
    symbol: 'B',
    nameZh: '硼',
    epithet: '翠火眼镜娘',
    personality: '安静爱读书的微甜学霸少女，思考时会轻轻扶一下圆眼镜。',
    image: assetUrl('assets/elements/el-b.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-b-spade.png'),
      heart: assetUrl('assets/elements/suits/el-b-heart.png'),
      club: assetUrl('assets/elements/suits/el-b-club.png'),
      diamond: assetUrl('assets/elements/suits/el-b-diamond.png'),
    },
    pillBg: 'bg-lime-100/90 border-lime-300/80',
    pillText: 'text-lime-800',
  },
  6: {
    rank: 6,
    atomicNumber: 6,
    symbol: 'C',
    nameZh: '碳',
    epithet: '钻辉百变酱',
    personality: '既能化作温柔石墨又能闪耀成钻石的时尚万能社交达人。',
    image: assetUrl('assets/elements/el-c.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-c-spade.png'),
      heart: assetUrl('assets/elements/suits/el-c-heart.png'),
      club: assetUrl('assets/elements/suits/el-c-club.png'),
      diamond: assetUrl('assets/elements/suits/el-c-diamond.png'),
    },
    pillBg: 'bg-slate-200/90 border-slate-400/70',
    pillText: 'text-slate-700',
  },
  7: {
    rank: 7,
    atomicNumber: 7,
    symbol: 'N',
    nameZh: '氮',
    epithet: '霜风静谧酱',
    personality: '披着浅蓝围巾的清冷文静少女，像空气一样温柔包围大家。',
    image: assetUrl('assets/elements/el-n.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-n-spade.png'),
      heart: assetUrl('assets/elements/suits/el-n-heart.png'),
      club: assetUrl('assets/elements/suits/el-n-club.png'),
      diamond: assetUrl('assets/elements/suits/el-n-diamond.png'),
    },
    pillBg: 'bg-indigo-100/90 border-indigo-300/80',
    pillText: 'text-indigo-700',
  },
  8: {
    rank: 8,
    atomicNumber: 8,
    symbol: 'O',
    nameZh: '氧',
    epithet: '晴空女仆酱',
    personality: '系着天蓝蕾丝围裙的温柔治愈系小女仆，如清新微风般随时贴心照料大家。',
    image: assetUrl('assets/elements/el-o.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-o-spade.png'),
      heart: assetUrl('assets/elements/suits/el-o-heart.png'),
      club: assetUrl('assets/elements/suits/el-o-club.png'),
      diamond: assetUrl('assets/elements/suits/el-o-diamond.png'),
    },
    pillBg: 'bg-cyan-100/90 border-cyan-300/80',
    pillText: 'text-cyan-800',
  },
  9: {
    rank: 9,
    atomicNumber: 9,
    symbol: 'F',
    nameZh: '氟',
    epithet: '柠电小恶魔',
    personality: '傲娇霸道的小虎牙女皇，最喜欢抢走别人的电子。',
    image: assetUrl('assets/elements/el-f.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-f-spade.png'),
      heart: assetUrl('assets/elements/suits/el-f-heart.png'),
      club: assetUrl('assets/elements/suits/el-f-club.png'),
      diamond: assetUrl('assets/elements/suits/el-f-diamond.png'),
    },
    pillBg: 'bg-yellow-100/90 border-yellow-400/80',
    pillText: 'text-amber-800',
  },
  10: {
    rank: 10,
    atomicNumber: 10,
    symbol: 'Ne',
    nameZh: '氖',
    epithet: '霓虹星偶酱',
    personality: '散发着粉橙霓虹光晕的元气舞台偶像，眼里永远闪着星星。',
    image: assetUrl('assets/elements/el-ne.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-ne-spade.png'),
      heart: assetUrl('assets/elements/suits/el-ne-heart.png'),
      club: assetUrl('assets/elements/suits/el-ne-club.png'),
      diamond: assetUrl('assets/elements/suits/el-ne-diamond.png'),
    },
    pillBg: 'bg-pink-100/90 border-pink-300/80',
    pillText: 'text-pink-700',
  },
  11: {
    rank: 11,
    atomicNumber: 11,
    symbol: 'Na',
    nameZh: '钠',
    epithet: '焰朵软萌酱',
    personality: '戴着奶白贝雷帽与黄焰发卡的易害羞小钠，一碰水就会慌慌张张冒火花！',
    image: assetUrl('assets/elements/el-na.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-na-spade.png'),
      heart: assetUrl('assets/elements/suits/el-na-heart.png'),
      club: assetUrl('assets/elements/suits/el-na-club.png'),
      diamond: assetUrl('assets/elements/suits/el-na-diamond.png'),
    },
    pillBg: 'bg-amber-100/95 border-amber-300/90',
    pillText: 'text-amber-800',
  },
  12: {
    rank: 12,
    atomicNumber: 12,
    symbol: 'Mg',
    nameZh: '镁',
    epithet: '星芒闪光姬',
    personality: '耀眼纯白的魔法闪光少女，笑容像镁条燃烧般璀璨夺目。',
    image: assetUrl('assets/elements/el-mg.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-mg-spade.png'),
      heart: assetUrl('assets/elements/suits/el-mg-heart.png'),
      club: assetUrl('assets/elements/suits/el-mg-club.png'),
      diamond: assetUrl('assets/elements/suits/el-mg-diamond.png'),
    },
    pillBg: 'bg-stone-100/95 border-amber-300/75',
    pillText: 'text-stone-700',
  },
  13: {
    rank: 13,
    atomicNumber: 13,
    symbol: 'Al',
    nameZh: '铝',
    epithet: '银翼巧手娘',
    personality: '轻巧可靠的银蓝发饰工匠少女，总能稳稳保护好身边的伙伴。',
    image: assetUrl('assets/elements/el-al.png'),
    suitImages: {
      spade: assetUrl('assets/elements/suits/el-al-spade.png'),
      heart: assetUrl('assets/elements/suits/el-al-heart.png'),
      club: assetUrl('assets/elements/suits/el-al-club.png'),
      diamond: assetUrl('assets/elements/suits/el-al-diamond.png'),
    },
    pillBg: 'bg-blue-100/90 border-blue-300/80',
    pillText: 'text-blue-800',
  },
  15: {
    rank: 15,
    atomicNumber: 14,
    symbol: 'Si',
    nameZh: '硅·小王',
    epithet: '星晶半导姬',
    personality: '静谧澄澈的晶圆星咏少女，以冷静算力守护牌局平衡。',
    image: assetUrl('assets/elements/el-si-small.png'),
    pillBg: 'bg-indigo-100/95 border-indigo-400/80',
    pillText: 'text-indigo-800',
  },
  16: {
    rank: 16,
    atomicNumber: 14,
    symbol: 'Si',
    nameZh: '硅·大王',
    epithet: '炽晶超算皇',
    personality: '觉醒了璀璨玫瑰金晶冠的终极硅皇，掌控全场光辉！',
    image: assetUrl('assets/elements/el-si-big.png'),
    pillBg: 'bg-rose-100/95 border-amber-400/90',
    pillText: 'text-rose-800',
  },
};

export const ELEMENT_GALLERY_ORDER: Rank[] = [14, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16];

export const SUIT_VARIANT_DESCRIPTIONS: Record<RegularSuit, { title: string; subtitle: string }> = {
  spade: { title: '黑桃 · 酷雅差分', subtitle: '从容微扬的自信神情，缀以深蓝银辉细节' },
  heart: { title: '红桃 · 甜暖差分', subtitle: '泛着柔粉红晕的甜美笑颜，缀以暖桃丝带细节' },
  club: { title: '梅花 · 俏皮差分', subtitle: '元气眨眼的灵动笑意，缀以清新薄荷细节' },
  diamond: { title: '方块 · 柔雅差分', subtitle: '温润澄澈的恬静微笑，缀以香槟鎏金细节' },
};

export function getElementCardImage(rank: Rank, suit: Suit | 'base'): string {
  const persona = ELEMENT_BY_RANK[rank];
  if (suit === 'base' || suit === 'joker' || !persona.suitImages) {
    return persona.image;
  }
  return persona.suitImages[suit] ?? persona.image;
}

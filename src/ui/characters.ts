import { assetUrl } from './assetUrl';
import { runtimeRandom } from '../engine/core/random';

export interface CharacterProfile {
  id: 'player' | 'rin' | 'mio' | 'ren';
  name: string;
  title: string;
  avatar: string;
  accentColor: string;
  ringBg: string;
  bio: string;
  quotes: {
    play: string[];
    bomb: string[];
    pass: string[];
    bid: string[];
    declare: string[];
    win: string[];
  };
}

export const CHARACTERS: Record<'player' | 'rin' | 'mio' | 'ren', CharacterProfile> = {
  player: {
    id: 'player',
    name: '你',
    title: '愚者客卿',
    avatar: assetUrl('assets/avatar-player.jpg'),
    accentColor: '#f4c66c',
    ringBg: 'from-sky-400/30 to-indigo-900/60',
    bio: '沉着冷静的愚者牌庄主座少年，以直觉与算力驾驭每一手牌。',
    quotes: {
      play: ['就决定是这手了。', '看牌！'],
      bomb: ['炸弹落下！', '破局的一击！'],
      pass: ['过。'],
      bid: ['我来坐庄。'],
      declare: ['亮主！'],
      win: ['精彩的牌局。'],
    },
  },
  rin: {
    id: 'rin',
    name: '苍月 凛',
    title: '苍蓝策士',
    avatar: assetUrl('assets/avatar-rin.jpg'),
    accentColor: '#60a5fa',
    ringBg: 'from-blue-500/35 to-indigo-950/75',
    bio: '飒爽干练的高马尾牌坛大姐姐，眼神锐利从容，擅长精准压制与果断破局。',
    quotes: {
      play: ['这手牌，接得住吗？', '哼，节奏归我了。', '看好了，下一手更利落。', '算准了，出牌。'],
      bomb: ['全员注意——炸弹落下了！', '这一击，绝不留情。', '尝尝这记重炮吧。'],
      pass: ['先让你一回合。', '暂且观望一下。', '不出。'],
      bid: ['这个地主，我抢定了。', '区区底牌，手到擒来。'],
      declare: ['这一局，由我定主。', '反主，谁也别想抢走。'],
      win: ['漂亮的牌局，承让了。'],
    },
  },
  mio: {
    id: 'mio',
    name: '白羽 澪',
    title: '银发星咏',
    avatar: assetUrl('assets/avatar-mio.jpg'),
    accentColor: '#5eead4',
    ringBg: 'from-teal-400/30 to-indigo-950/70',
    bio: '沉静温和的星咏搭档，洞悉牌局脉络，总在关键时刻默契援护。',
    quotes: {
      play: ['交给我来压阵吧。', '搭档，请看我的信号♪', '按局势看，这一手最稳妥。', '顺势而为。'],
      bomb: ['星光收束——炸弹开路！', '搭档，机会来了！', '让我为你清出道路。'],
      pass: ['你先走，我来掩护。', '这一轮先过吧。', '过。'],
      bid: ['请交给我吧。'],
      declare: ['就定这个花色为主吧♪'],
      win: ['和搭档一起赢下比赛，真开心♪'],
    },
  },
  ren: {
    id: 'ren',
    name: '黑崎 岚',
    title: '翠眸算姬',
    avatar: assetUrl('assets/avatar-ren.jpg'),
    accentColor: '#34d399',
    ringBg: 'from-emerald-400/30 to-slate-950/75',
    bio: '头戴黑金贝雷帽的翠眸少女算师，以凌厉算力编织天罗地网，笑意里藏着锋芒。',
    quotes: {
      play: ['一切都在掌控之中。', '破绽我已经看穿了。', '优雅地收下这一轮吧。', '下一步，你打算怎么走？'],
      bomb: ['将死——炸弹奉上。', '计算结束，到此为止。', '毫无悬念的压制。'],
      pass: ['有趣，我先观望。', '保留实力。', '过。'],
      bid: ['胜率已超过七成，叫分。', '底牌归我。'],
      declare: ['主花色已定，请赐教。'],
      win: ['正如所料。'],
    },
  },
};

export function pickCharacterQuote(
  charId: 'player' | 'rin' | 'mio' | 'ren',
  category: keyof CharacterProfile['quotes'],
): string {
  const list = CHARACTERS[charId].quotes[category];
  return list[Math.floor(runtimeRandom() * list.length)] ?? '';
}

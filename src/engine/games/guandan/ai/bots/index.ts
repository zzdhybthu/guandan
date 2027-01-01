import type { GameBot } from '../../../../ai/botTypes';
import type { GuandanState } from '../../types';
import { createBorelBot } from './borel';
import { createCkfAdvisorBot } from './ckf';
import { createDanKsV1Bot } from './danks';
import { createDanZeroBot } from './danzero';
import { createDeskParkGuandanBot } from './deskpark';
import { createFloatingMasterBot } from './floating';
import { createItsVicOcBot } from './itsvicoc';
import { createLindenBot } from './linden';
import { createMereithBot } from './mereith';
import { createMimaimaBot } from './mimaima';
import { createMlyinBot } from './mlyin';
import { createShefWangBot } from './shefwang';
import { createTinglanBot } from './tinglan';
import { createWlx7Bot } from './wlx7';
import { createXingdreamCompBot } from './xingdream';
import { createXushuoHybridBot } from './xushuo';
import { createZgdgBot } from './zgdg';

export interface CandidateBotSpec {
  id: string;
  name: string;
  sourceRepo: string;
  license: string;
  algorithm: string;
  weightKB: number;
  create: () => GameBot<GuandanState>;
}

/**
 * Full uncapped roster of fair (zero-peeking) open-source Guandan AI engines.
 */
export const GUANDAN_CANDIDATE_BOTS: CandidateBotSpec[] = [
  {
    id: 'gd-linden-normal',
    name: 'Linden Normal',
    sourceRepo: 'LindenWang1/guandan',
    license: 'MIT',
    algorithm: 'Lightweight heuristic single-play baseline',
    weightKB: 0,
    create: () => createLindenBot('normal'),
  },
  {
    id: 'gd-mimaima-expert',
    name: 'Mimaima Expert',
    sourceRepo: 'mimaima699-ux/Guandan-Poker-Platform',
    license: 'MIT',
    algorithm: 'Card-counting + min-plays + determinized MC rollout',
    weightKB: 0,
    create: () => createMimaimaBot(),
  },
  {
    id: 'gd-linden-hard',
    name: 'Linden Hard',
    sourceRepo: 'LindenWang1/guandan',
    license: 'MIT',
    algorithm: 'Hand shape-preservation heuristic',
    weightKB: 0,
    create: () => createLindenBot('hard'),
  },
  {
    id: 'gd-deskpark',
    name: 'DeskPark Planner',
    sourceRepo: 'solitern/DeskPark',
    license: 'MIT',
    algorithm: '1-ply min-turns lookahead + partner yield + bomb guard',
    weightKB: 0,
    create: () => createDeskParkGuandanBot(),
  },
  {
    id: 'gd-linden-dmc',
    name: 'Linden DMC',
    sourceRepo: 'LindenWang1/guandan',
    license: 'MIT',
    algorithm: 'Self-play Deep Monte-Carlo MLP (517->256->128->64->1)',
    weightKB: 909,
    create: () => createLindenBot('dmc'),
  },
  {
    id: 'gd-shefwang-v1',
    name: 'ShefWang V1',
    sourceRepo: 'shef-wang/guandan-arena',
    license: 'MIT',
    algorithm: '2-ply min-turns hand-decomposition DFS + tactical scorer',
    weightKB: 0,
    create: () => createShefWangBot(),
  },
  {
    id: 'gd-danzero',
    name: 'DanZero (AAAI 23)',
    sourceRepo: 'Choysang/rlcard-guandan',
    license: 'MIT',
    algorithm: 'Deep Monte-Carlo Q-Network (567->512x5->1, INT8)',
    weightKB: 1840,
    create: () => createDanZeroBot(),
  },
  {
    id: 'gd-linden-expert',
    name: 'Linden Expert',
    sourceRepo: 'LindenWang1/guandan',
    license: 'MIT',
    algorithm: 'Exact min-plays DFS planner + unseen boss tracker',
    weightKB: 0,
    create: () => createLindenBot('expert'),
  },
  {
    id: 'gd-linden-tuned',
    name: 'Linden Tuned',
    sourceRepo: 'LindenWang1/guandan-model',
    license: 'MIT',
    algorithm: '65-weight self-play tuned hand planner + unseen boss tracker',
    weightKB: 49,
    create: () => createLindenBot('tuned'),
  },
  {
    id: 'gd-linden-refined',
    name: 'Linden Refined',
    sourceRepo: 'LindenWang1/guandan',
    license: 'MIT',
    algorithm: 'Self-play tuned hand planner + 64->16->1 neural refiner',
    weightKB: 49,
    create: () => createLindenBot('refined'),
  },
  {
    id: 'gd-wlx7-rl',
    name: 'wlx7-RL (v1.16)',
    sourceRepo: 'wlx7/guandan-rl',
    license: 'MIT',
    algorithm: 'Deep RL LSTM(384) + StateMLP(768) + 5-layer Q-Head (Q8G64 + SIMD)',
    weightKB: 5530,
    create: () => createWlx7Bot(),
  },
  {
    id: 'gd-mlyin-v6-strong',
    name: 'Mlyin DanZero-v6',
    sourceRepo: 'mlyin/guandan-solver',
    license: 'MIT',
    algorithm: 'DanZero-v6 3-layer Q-Net (567->512x3->1, Q8G64) + hand-cost solver',
    weightKB: 1198,
    create: () => createMlyinBot('strong'),
  },
  {
    id: 'gd-mlyin-v6-master',
    name: 'Mlyin Master',
    sourceRepo: 'mlyin/guandan-solver',
    license: 'MIT',
    algorithm: 'DanZero-v6 neural policy + MC belief rollout + tactical endgame',
    weightKB: 1198,
    create: () => createMlyinBot('master'),
  },
  {
    id: 'gd-tinglan-coach',
    name: 'Tinglan Coach v3.1',
    sourceRepo: 'JolinChenxx/tinglan-guandan',
    license: 'Public',
    algorithm: 'Bit-packed exact global hand decomposition + forced-win chain + gift optimizer',
    weightKB: 0,
    create: () => createTinglanBot('coach'),
  },
  {
    id: 'gd-tinglan-nn',
    name: 'Tinglan GDNet',
    sourceRepo: 'JolinChenxx/tinglan-guandan',
    license: 'Public',
    algorithm: 'GDNet INT8+F16 neural policy/value/belief head + forced-win chains',
    weightKB: 577,
    create: () => createTinglanBot('nn'),
  },
  {
    id: 'gd-tinglan-hyper',
    name: 'Tinglan GDHyper',
    sourceRepo: 'JolinChenxx/tinglan-guandan',
    license: 'Public',
    algorithm: 'GDNet INT8+F16 (434D+104D+54D belief) + deterministic CRN + Alpha-Beta endgame',
    weightKB: 577,
    create: () => createTinglanBot('hyper'),
  },
  {
    id: 'gd-borel-sketch',
    name: 'Borel-2 Transformer',
    sourceRepo: 'XiyaoWang0519/Borel',
    license: 'MIT',
    algorithm: '6.44M History Transformer + Private Cross-Decoder + 1024 Fusion (Q8G64 + SIMD)',
    weightKB: 6620,
    create: () => createBorelBot(),
  },
  {
    id: 'gd-mereith-tempo',
    name: 'Mereith Tempo',
    sourceRepo: 'Mereithhh/guandan-lab',
    license: 'MIT',
    algorithm: 'Card-shedding tempo persona + partner yield + bomb guard',
    weightKB: 0,
    create: () => createMereithBot('tempo'),
  },
  {
    id: 'gd-mereith-control',
    name: 'Mereith Control',
    sourceRepo: 'Mereithhh/guandan-lab',
    license: 'MIT',
    algorithm: 'Pair-control tempo persona + opponent-threat rank escalation',
    weightKB: 0,
    create: () => createMereithBot('control'),
  },
  {
    id: 'gd-zgdg-policy',
    name: 'ZGDG Policy L2',
    sourceRepo: 'zgdg/guandan-single',
    license: 'MIT',
    algorithm: 'Estimated-turns hand planner + bomb/wildcard conservation + partner support',
    weightKB: 0,
    create: () => createZgdgBot('policy'),
  },
  {
    id: 'gd-zgdg-pimc',
    name: 'ZGDG Belief-PIMC',
    sourceRepo: 'zgdg/guandan-single',
    license: 'MIT',
    algorithm: 'Hand-turns policy + 4-particle 8-ply PIMC pass-verification rollout',
    weightKB: 0,
    create: () => createZgdgBot('pimc'),
  },
  {
    id: 'gd-ckf-advisor',
    name: 'CKF 6-Factor',
    sourceRepo: 'ckfhwph4pw-art/guandan-assistant',
    license: 'MIT',
    algorithm: 'v2.2 6-factor linear advisor (control/tempo/risk/endgame/coop/suppress)',
    weightKB: 0,
    create: () => createCkfAdvisorBot(),
  },
  {
    id: 'gd-xushuo-hybrid',
    name: 'Xushuo Hybrid',
    sourceRepo: 'xushuodawawang/guandan-ai-lab',
    license: 'MIT',
    algorithm: 'Team structure-cost policy + bounded determinized endgame minimax',
    weightKB: 0,
    create: () => createXushuoHybridBot(),
  },
  {
    id: 'gd-danks-v1',
    name: 'DanKS Asset-Tier',
    sourceRepo: 'Lloomverse/DanKS-Train',
    license: 'MIT',
    algorithm: 'DanKS v1 asset-tier partitioner + single-residue debt + escape-risk scorer',
    weightKB: 0,
    create: () => createDanKsV1Bot(),
  },
  {
    id: 'gd-xingdream-comp',
    name: 'Xingdream 4x16',
    sourceRepo: 'xingdream/guandan',
    license: 'Public',
    algorithm: '2020 National Comp Top-8 4x16 matrix hand-partition + bomb economy',
    weightKB: 0,
    create: () => createXingdreamCompBot(),
  },
  {
    id: 'gd-itsvicoc-dai',
    name: 'ItsVicOC Dai',
    sourceRepo: 'itsVicOC/guandan',
    license: 'Public',
    algorithm: 'DaiChangsheng hand planner + paired-world 1.64-SE CRN confidence guard',
    weightKB: 0,
    create: () => createItsVicOcBot(),
  },
  {
    id: 'gd-floating-master',
    name: 'Floating Route',
    sourceRepo: 'floating-life/new-guandan',
    license: 'MIT',
    algorithm: '2-step hand-route planner + unseen beat-prob + downstream threat block',
    weightKB: 0,
    create: () => createFloatingMasterBot(),
  },
];

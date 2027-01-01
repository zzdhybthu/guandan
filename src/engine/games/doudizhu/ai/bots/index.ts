import type { GameBot } from '../../../../ai/botTypes';
import type { DouDizhuState } from '../../types';
import { createAmimibearBot } from './amimibear';
import { createAtaraxosPcfrBot } from './ataraxos';
import { createAyautaNeuralBot } from './ayauta';
import { createBaChongBot } from './bachong';
import { createBigerNerdBot } from './bigernerd';
import { createCardRoomBot } from './cardroom';
import { createChangjiuxiongBot } from './changjiuxiong';
import { createChartaBot } from './charta';
import { createChchiuHlBot } from './chchiu';
import { createDeskParkBot } from './deskpark';
import { createDouApexBot } from './douapex';
import { createFiend4pBot } from './fiend';
import { createGeorgeMlpMctsBot } from './georgemlp';
import { createIwozEndgameBot } from './iwoz';
import { createJustaCaiBot } from './justacai';
import { createJuyouBot } from './juyou';
import { createKuiBot } from './kui';
import { createQq456MctsBot } from './qq456';
import { createTansongchenRhcpBot } from './rhcp';
import { createShuyaoGreedyBot } from './shuyaogao';
import { createTianyiQBot } from './tianyiq';
import { createYunChengBot } from './yuncheng';

export interface DdzCandidateBotSpec {
  id: string;
  name: string;
  sourceRepo: string;
  license: string;
  algorithm: string;
  weightKB: number;
  create: () => GameBot<DouDizhuState>;
}

/**
 * Full uncapped roster of fair (zero-peeking) open-source 4-player 2-deck Dou Dizhu AI engines.
 */
export const DOUDIZHU_CANDIDATE_BOTS: DdzCandidateBotSpec[] = [
  {
    id: 'ddz-shuyaogao-greedy',
    name: 'ShuyaoGao Greedy',
    sourceRepo: 'ShuyaoGao/four-player-doudizhu-rl',
    license: 'MIT',
    algorithm: 'Native 4p longest-lead / smallest-follow greedy baseline',
    weightKB: 0,
    create: () => createShuyaoGreedyBot(),
  },
  {
    id: 'ddz-juyou',
    name: 'Juyou 4p',
    sourceRepo: 'fornow330/juyou-qipai',
    license: 'ISC',
    algorithm: 'Native 4p combo-split penalty + no-overshoot + 5-card bomb guard',
    weightKB: 0,
    create: () => createJuyouBot(),
  },
  {
    id: 'ddz-chchiu-hl',
    name: 'Chchiu HL-v3',
    sourceRepo: 'chchiuleroy/doudizhu-hl',
    license: 'MIT',
    algorithm: 'Heuristic Learning v3 + hypergeometric endgame beat-prob safe lead',
    weightKB: 0,
    create: () => createChchiuHlBot(),
  },
  {
    id: 'ddz-cardroom-hard',
    name: 'CardRoom Hard',
    sourceRepo: 'TypeThe0ry/CardRoomPro',
    license: 'MIT',
    algorithm: 'Min-turns + unseen control-cost + residual hand-power evaluator',
    weightKB: 0,
    create: () => createCardRoomBot(),
  },
  {
    id: 'ddz-changjiuxiong',
    name: 'Changjiuxiong Expert',
    sourceRepo: 'changjiuxiong/ddz',
    license: 'Apache-2.0',
    algorithm: 'Structured straight/pair hand split + card-counting dominance expert',
    weightKB: 0,
    create: () => createChangjiuxiongBot(),
  },
  {
    id: 'ddz-justacai',
    name: 'JustaCai DP',
    sourceRepo: 'justa-cai/doudizhu',
    license: 'MIT',
    algorithm: 'Memoized minHands DP + unseen card-counting TOP_BONUS + team play',
    weightKB: 0,
    create: () => createJustaCaiBot(),
  },
  {
    id: 'ddz-deskpark',
    name: 'DeskPark Planner',
    sourceRepo: 'solitern/DeskPark',
    license: 'MIT',
    algorithm: '1-ply min-turns splitHand lookahead + partner feed + threat guard',
    weightKB: 0,
    create: () => createDeskParkBot(),
  },
  {
    id: 'ddz-fiend-4p',
    name: 'FIEND 4p Heuristic',
    sourceRepo: 'klaviernox/fiend',
    license: 'MIT',
    algorithm: 'Native 4p 2-deck continuous turn estimator + 1v3 peasant cooperation',
    weightKB: 0,
    create: () => createFiend4pBot(),
  },
  {
    id: 'ddz-charta-balanced',
    name: 'Charta Balanced',
    sourceRepo: 'Chashao-mao/charta-landlords',
    license: 'MIT',
    algorithm: 'Native 4p balanced minMoves DP + cooperative policy',
    weightKB: 0,
    create: () => createChartaBot('balanced'),
  },
  {
    id: 'ddz-charta-aggressive',
    name: 'Charta Aggressive',
    sourceRepo: 'Chashao-mao/charta-landlords',
    license: 'MIT',
    algorithm: 'Native 4p aggressive 3-card blocking + deeper minMoves lead search',
    weightKB: 0,
    create: () => createChartaBot('aggressive'),
  },
  {
    id: 'ddz-charta-search',
    name: 'Charta PIMC+AB',
    sourceRepo: 'Chashao-mao/charta-landlords',
    license: 'MIT',
    algorithm: 'Native 4p 10-world PIMC + exact alpha-beta endgame solver',
    weightKB: 0,
    create: () => createChartaBot('search'),
  },
  {
    id: 'ddz-charta-conservative',
    name: 'Charta Conservative',
    sourceRepo: 'Chashao-mao/charta-landlords',
    license: 'MIT',
    algorithm: 'Native 4p conservative control-saving minMoves DP + cooperative policy',
    weightKB: 0,
    create: () => createChartaBot('conservative'),
  },
  {
    id: 'ddz-bigernerd',
    name: 'BigerNerd Gatekeeper',
    sourceRepo: 'bigerbigernerd/chinese-table-games',
    license: 'MIT',
    algorithm: 'Min-plays planner + peasant gatekeeper/follower role tactics',
    weightKB: 0,
    create: () => createBigerNerdBot(),
  },
  {
    id: 'ddz-amimibear-pku',
    name: 'Amimibear PKU',
    sourceRepo: 'amimibear/FightTheLandlord',
    license: 'Public',
    algorithm: '10th PKU Botzone Top-8 hand value + boss-win trigger + gatekeeper',
    weightKB: 0,
    create: () => createAmimibearBot(),
  },
  {
    id: 'ddz-yuncheng-dp',
    name: 'YunCheng Power DP',
    sourceRepo: 'ZhouWeikuan/DouDiZhu',
    license: 'Apache-2.0',
    algorithm: 'Commercial memoized hand-power DP (turn vs control/bomb balance)',
    weightKB: 0,
    create: () => createYunChengBot(),
  },
  {
    id: 'ddz-bachong-go',
    name: 'BaChong Go',
    sourceRepo: 'BaChongYingovo/doudizhu-assistant',
    license: 'MIT',
    algorithm: 'Exact/greedy min-turn DP + unseen boss proxy + role tactics',
    weightKB: 0,
    create: () => createBaChongBot('go'),
  },
  {
    id: 'ddz-bachong-pimc',
    name: 'BaChong CRN-PIMC',
    sourceRepo: 'BaChongYingovo/doudizhu-assistant',
    license: 'MIT',
    algorithm: 'Min-turn DP + binomial-SE-gated CRN PIMC rollout refinement',
    weightKB: 0,
    create: () => createBaChongBot('pimc'),
  },
  {
    id: 'ddz-georgemlp-mcts',
    name: 'GeorgeMLP MCTS',
    sourceRepo: 'GeorgeMLP/fighting-the-landlord-bot',
    license: 'MIT',
    algorithm: 'Determinized UCB1 MCTS over public-consistent worlds + rollout',
    weightKB: 0,
    create: () => createGeorgeMlpMctsBot(),
  },
  {
    id: 'ddz-qq456-mcts',
    name: 'QQ456 MCTS+AB',
    sourceRepo: 'qq456cvb/doudizhu-baseline',
    license: 'Public',
    algorithm: 'AIIDE-2020 Determinized visit-count MCTS + transposed Alpha-Beta endgame',
    weightKB: 0,
    create: () => createQq456MctsBot(),
  },
  {
    id: 'ddz-iwoz-endgame',
    name: 'iWoz AND-OR Endgame',
    sourceRepo: 'iWoz/doudizhu_solver',
    license: 'MIT',
    algorithm: 'Memoized AND-OR exact endgame solver over fair PIMC worlds',
    weightKB: 0,
    create: () => createIwozEndgameBot(),
  },
  {
    id: 'ddz-tansongchen-rhcp',
    name: 'Tansongchen RHCP',
    sourceRepo: 'tansongchen/awesome-landlord-bot',
    license: 'MIT',
    algorithm: 'Botzone Recursive Hand Cards Partitioning + staged attack/defend',
    weightKB: 0,
    create: () => createTansongchenRhcpBot(),
  },
  {
    id: 'ddz-tianyiq-eval',
    name: 'TianyiQ StructEval',
    sourceRepo: 'TianyiQ/Doudizhu-MCTS',
    license: 'Public',
    algorithm: 'Botzone TiroR28 rectangular prefix-sum structure + exp-rank evaluator',
    weightKB: 0,
    create: () => createTianyiQBot('eval'),
  },
  {
    id: 'ddz-tianyiq-mcts',
    name: 'TianyiQ DetMCTS',
    sourceRepo: 'TianyiQ/Doudizhu-MCTS',
    license: 'Public',
    algorithm: 'Botzone #1 non-RL heuristic-prior Determinized UCT-MCTS',
    weightKB: 0,
    create: () => createTianyiQBot('mcts'),
  },
  {
    id: 'ddz-ataraxos-pcfr',
    name: 'Ataraxos PCFR+',
    sourceRepo: 'AtaraxosAI/doudizhu',
    license: 'MIT',
    algorithm: 'KL-anchored 2-ply sampled subgame PCFR + Update-Equivalent Search',
    weightKB: 0,
    create: () => createAtaraxosPcfrBot(),
  },
  {
    id: 'ddz-kui-dp',
    name: 'KUI Pareto-DP',
    sourceRepo: 'KUI123555/doudizhu',
    license: 'Public',
    algorithm: 'Pareto-frontier memoized DP hand partition + public boss winning-line',
    weightKB: 0,
    create: () => createKuiBot('dp'),
  },
  {
    id: 'ddz-kui-search',
    name: 'KUI Pareto-PIMC',
    sourceRepo: 'KUI123555/doudizhu',
    license: 'Public',
    algorithm: 'Pareto-DP + CRN determinized Monte Carlo rollout search (bottom pinned)',
    weightKB: 0,
    create: () => createKuiBot('search'),
  },
  {
    id: 'ddz-douapex-lock',
    name: 'DouApex Lock+AB',
    sourceRepo: 'arctanw666-ops/Botzone-FightTheLandlord2-DouApex',
    license: 'Public',
    algorithm: 'Zero-false-positive Guaranteed-Win Lock Solver + Pareto-DP + TT Alpha-Beta',
    weightKB: 0,
    create: () => createDouApexBot(),
  },
  {
    id: 'ddz-ayauta-neural',
    name: 'Ayauta PureNN-v5',
    sourceRepo: 'ayauta/offline-doudizhu',
    license: 'MIT',
    algorithm: 'Pretrained PureNN-DDZ v5 Mobile INT8 (ResConv1D + Attention + GRU + Bilinear Q-Net)',
    weightKB: 1880,
    create: () => createAyautaNeuralBot(),
  },
];

import type { GameBot } from '../../../../ai/botTypes';
import type { BashifenState } from '../../types';
import { createContestBot } from './contest';
import { createShengjiBot } from './cosmatic';
import { createDragonKyroBot } from './dragonkyro';
import { createEightyFenBot } from './eightyfen';
import { createJdingExpertBot } from './jding';
import { createMaohuajieBot } from './maohuajie';
import { createPeterKuoBot } from './peterkuo';
import { createShuangMasterBot } from './shuang';
import { createAsimovHeuBot, createOpenShengjiGreedyBot } from './simple';
import { createTonyPimcBot } from './tony';
import { createWeippHypergeoBot } from './weipp';

export interface BashifenCandidateBotSpec {
  id: string;
  name: string;
  sourceRepo: string;
  license: string;
  algorithm: string;
  weightKB: number;
  create: () => GameBot<BashifenState>;
}

/**
 * Full uncapped roster of fair (zero-peeking) open-source Bashifen AI engines.
 */
export const BASHIFEN_CANDIDATE_BOTS: BashifenCandidateBotSpec[] = [
  {
    id: 'bf-peterkuo-lv3',
    name: 'PeterKuo Tactical',
    sourceRepo: 'peterkuo/tractor',
    license: 'MIT',
    algorithm: 'Rule-based trump control, suit voiding & point-protection heuristic',
    weightKB: 0,
    create: () => createPeterKuoBot(3),
  },
  {
    id: 'bf-peterkuo-lv6',
    name: 'PeterKuo CRN-PIMC',
    sourceRepo: 'peterkuo/tractor',
    license: 'MIT',
    algorithm: 'Common-Random-Numbers PIMC tactical rollout & void inference',
    weightKB: 0,
    create: () => createPeterKuoBot(6),
  },
  {
    id: 'bf-contest-kimi',
    name: 'Kimi-K3 Contest',
    sourceRepo: 'ChannonTian/80fen-contest',
    license: 'Apache-2.0',
    algorithm: 'Pure-JS contest strategy: void tracking + point-protection rules',
    weightKB: 0,
    create: () => createContestBot('kimi'),
  },
  {
    id: 'bf-contest-gpt6',
    name: 'GPT-6 Astra',
    sourceRepo: 'ChannonTian/80fen-contest',
    license: 'Apache-2.0',
    algorithm: 'Belief-state inference + 16-world endgame follow search',
    weightKB: 0,
    create: () => createContestBot('gpt6'),
  },
  {
    id: 'bf-contest-opus5',
    name: 'Opus-5 Contest',
    sourceRepo: 'ChannonTian/80fen-contest',
    license: 'Apache-2.0',
    algorithm: 'Pure-JS contest strategy: multi-phase trick planner + kitty defense',
    weightKB: 0,
    create: () => createContestBot('opus5'),
  },
  {
    id: 'bf-80fen-v070',
    name: '80fen v0.7.0',
    sourceRepo: 'ChannonTian/80fen',
    license: 'Apache-2.0',
    algorithm: 'Hand-crafted tactical evaluator + Monte-Carlo endgame rollout',
    weightKB: 0,
    create: () => createEightyFenBot('v070'),
  },
  {
    id: 'bf-contest-zaiglm',
    name: 'Zai-GLM Search',
    sourceRepo: 'ChannonTian/80fen-contest',
    license: 'Apache-2.0',
    algorithm: 'Soft-void weighted world sampling + exact 2-card alpha-beta endgame',
    weightKB: 0,
    create: () => createContestBot('zaiglm'),
  },
  {
    id: 'bf-80fen-v0767',
    name: '80fen v0.7.67',
    sourceRepo: 'ChannonTian/80fen',
    license: 'Apache-2.0',
    algorithm: 'Flagship hand-crafted engine: soft-void belief + endgame search',
    weightKB: 0,
    create: () => createEightyFenBot('v0767'),
  },
  {
    id: 'bf-tony-pimc',
    name: 'Tony6838 PIMC',
    sourceRepo: 'Tony6838/games',
    license: 'MIT',
    algorithm: 'Self-play tuned 10-world x 4-trick PIMC rollout + ruff/void tracker',
    weightKB: 0,
    create: () => createTonyPimcBot(10),
  },
  {
    id: 'bf-80fen-nn-rl3',
    name: '80fen NN-RL3',
    sourceRepo: 'ChannonTian/80fen',
    license: 'Apache-2.0',
    algorithm: '3.3M-game Deep RL Policy + Bid + Bury neural nets (Q8G64)',
    weightKB: 4045,
    create: () => createEightyFenBot('nn-rl3'),
  },
  {
    id: 'bf-80fen-nn-rl3-eg',
    name: '80fen NN-RL3 + Belief',
    sourceRepo: 'ChannonTian/80fen',
    license: 'Apache-2.0',
    algorithm: 'Deep RL Policy + Neural Belief-Net Endgame Search (Q8G64)',
    weightKB: 5089,
    create: () => createEightyFenBot('nn-rl3-eg'),
  },
  {
    id: 'bf-asimov-heubot',
    name: 'TractorBot Heu',
    sourceRepo: 'Asimovzz/TractorBot',
    license: 'MIT',
    algorithm: 'Botzone TractorBot trump-lead & cheap-follow heuristic baseline',
    weightKB: 0,
    create: () => createAsimovHeuBot(),
  },
  {
    id: 'bf-openshengji-greedy',
    name: 'OpenShengji Greedy',
    sourceRepo: 'jerryyyu/open-shengji',
    license: 'MIT',
    algorithm: 'Strong plain pair/Ace lead + point-feeding & minimal-cost follow',
    weightKB: 0,
    create: () => createOpenShengjiGreedyBot(),
  },
  {
    id: 'bf-shuang-master',
    name: 'ShuangPWA Master',
    sourceRepo: 'x13502239474-oss/shuang-shengji-pwa',
    license: 'MIT',
    algorithm: 'Public card tracker + unseen higher-card boss throw + void-creating bury',
    weightKB: 0,
    create: () => createShuangMasterBot(),
  },
  {
    id: 'bf-jding-expert',
    name: 'JDing Expert',
    sourceRepo: 'jding92/shengji-online',
    license: 'MIT',
    algorithm: 'Card knowledge + void-ruff risk & partner-control expected-value scorer',
    weightKB: 0,
    create: () => createJdingExpertBot(),
  },
  {
    id: 'bf-weipp-hypergeo',
    name: 'Weipp7 Hypergeo',
    sourceRepo: 'Weipp7/ShengJi-room',
    license: 'MIT',
    algorithm: 'Hypergeometric throw/ruff probability inference + singleton-Ace/King tactics',
    weightKB: 0,
    create: () => createWeippHypergeoBot(),
  },
  {
    id: 'bf-maohuajie-champ',
    name: 'Maohuajie Champion',
    sourceRepo: 'maohuajie1114/shengji',
    license: 'MIT',
    algorithm: '62 curriculum-trained self-play weights (champion.txt) + protected-win tracker',
    weightKB: 0,
    create: () => createMaohuajieBot(),
  },
  {
    id: 'bf-dragonkyro-rl',
    name: 'DragonKyro Seat-MLP',
    sourceRepo: 'DragonKyro/tractor',
    license: 'MIT',
    algorithm: 'Pretrained v4 Seat-MLP Deep RL (shared seat encoder + 512x2 trunk, INT8)',
    weightKB: 1382,
    create: () => createDragonKyroBot(),
  },
  {
    id: 'bf-shengjibot-l1',
    name: 'Shengji-Bot L1',
    sourceRepo: 'cosmaticdev/Shengji-Bot',
    license: 'MIT',
    algorithm: 'Pretrained Deep RL MLP (tier 1, 48k rounds, 86K params, INT8)',
    weightKB: 96,
    create: () => createShengjiBot(1),
  },
  {
    id: 'bf-shengjibot-l2',
    name: 'Shengji-Bot L2',
    sourceRepo: 'cosmaticdev/Shengji-Bot',
    license: 'MIT',
    algorithm: 'Pretrained Deep RL MLP (tier 2 score-aware, 384k rounds, 179K params, INT8)',
    weightKB: 187,
    create: () => createShengjiBot(2),
  },
  {
    id: 'bf-shengjibot-l3',
    name: 'Shengji-Bot L3',
    sourceRepo: 'cosmaticdev/Shengji-Bot',
    license: 'MIT',
    algorithm: 'Pretrained Deep RL MLP (tier 3 void+kitty, 2.4M rounds, 538K params, INT8)',
    weightKB: 540,
    create: () => createShengjiBot(3),
  },
  {
    id: 'bf-shengjibot-l4',
    name: 'Shengji-Bot L4',
    sourceRepo: 'cosmaticdev/Shengji-Bot',
    license: 'MIT',
    algorithm: 'Pretrained Deep RL MLP (tier 4 card-counting, 15.2M rounds, 709K params, INT8)',
    weightKB: 709,
    create: () => createShengjiBot(4),
  },
  {
    id: 'bf-shengjibot-l5',
    name: 'Shengji-Bot L5',
    sourceRepo: 'cosmaticdev/Shengji-Bot',
    license: 'MIT',
    algorithm: 'Pretrained Deep RL MLP (tier 4 refined, 9.1M rounds, 709K params, INT8)',
    weightKB: 709,
    create: () => createShengjiBot(5),
  },
  {
    id: 'bf-shengjibot-l6',
    name: 'Shengji-Bot L6 GM',
    sourceRepo: 'cosmaticdev/Shengji-Bot',
    license: 'MIT',
    algorithm: 'Pretrained Deep RL Grandmaster (tier 5 full memory, 87.2M rounds, 4.02M params)',
    weightKB: 2875,
    create: () => createShengjiBot(6),
  },
];

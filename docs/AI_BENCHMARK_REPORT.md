# 愚者牌庄 · 全量 79 档公开开源 AI 集成与 322,680 局镜像循环赛评测报告

> 本报告系统阐述《愚者牌庄 · THE FOOL'S SALON》三大双副牌玩法（**掼蛋**、**四人两副牌斗地主**、**八十分**）全面升级后的**全量不限档公开开源 AI 体系**——彻底弃用自训练模型、旧步数参数 `N` 与上帝视角 `vision`，改为跨 GitHub 与高校博弈社区多轮深挖、审计并全量集成的 **79 档严格零偷看公开 AI**（**掼蛋 27 档** + **四人斗地主 28 档** + **八十分 24 档**，覆盖 **51 个独立开源仓库**）。全部最终排名与滑条刻度均由本机 32 核并发完成的 **322,680 局公平镜像循环赛**（掼蛋 98,280 局、四人斗地主 136,080 局、八十分 88,320 局）实测标定。

![三玩法 79 档胜率滑条分布（等比例缩放到 0–1）](../benchmarks/overview-ladders.png)

---

## 一、架构总览与核心工程特性

### 1. 代码组织与 Web Worker 隔离

引擎与 UI 按「规则内核 / 轻量元数据 / Worker 推理运行时」严格解耦：

```text
src/engine/
├── core/
│   ├── types.ts          # 牌张、配置（仅含 aiTierId，彻底移除 depthN 与 vision）
│   ├── registry.ts       # 纯规则 GamePlugin 接口与 getMoveKey
│   ├── memory.ts         # 严格公开记牌器（不触碰任何暗牌）
│   ├── random.ts         # CSPRNG 洗牌器
│   └── stats.ts          # 生涯战绩统计
├── ai/
│   ├── botTypes.ts       # 统一 AITierMeta / GameBot 契约
│   ├── tierMeta.ts       # 仅含 79 档轻量元数据（供主线程 UI 使用，零引擎代码拖入主包）
│   ├── roster.ts         # 79 档 AI 统一调度与求解入口（仅在 AI Web Worker 与测试中加载）
│   ├── modelLoader.ts    # 浏览器 fetch + Node fs 通用二进制/JSON 懒加载与去重缓存
│   ├── wasmSimd.ts       # 506 字节内联 WebAssembly SIMD128 矩阵向量乘内核
│   └── replay.ts         # 牌谱导出格式 table-round-v2（记录各席位 aiTierId 与提示记录）
└── games/
    ├── guandan/          # {types,rules,moves,plugin}.ts + ai/{tiers,roster,bots/,third-party/}
    ├── doudizhu/         # {types,rules,moves,plugin}.ts + ai/{tiers,roster,bots/,third-party/}
    └── bashifen/         # {types,rules,moves,plugin}.ts + ai/{tiers,roster,bots/,third-party/}
```

- **全端零后端运行与按需懒加载**：全部 79 档 AI 均在浏览器前端 [aiWorker.ts](../src/workers/aiWorker.ts)（经 [aiClient.ts](../src/workers/aiClient.ts) 持久化通信）内纯客户端执行；大厅界面零模型预下载，仅进入牌局后按所选档位按需懒加载对应量化权重并常驻 Worker 内存。
- **Q8G64 / Per-Row INT8 量化 + WASM SIMD128**：将大型深度强化学习与序列 Transformer 模型（`wlx7/guandan-rl`、`XiyaoWang0519/Borel`、`mlyin/guandan-solver`、`JolinChenxx/tinglan-guandan`、`ayauta/offline-doudizhu`、`ChannonTian/80fen`、`cosmaticdev/Shengji-Bot`、`DragonKyro/tractor`）量化至紧凑二进制，体积压缩 **3.7×–4×**，并在大型矩阵向量乘中启用内联 [wasmSimd.ts](../src/engine/ai/wasmSimd.ts) SIMD128 加速，使全部 79 档 AI 的平均决策延迟均控制在 **≤ 41 ms/手**。
- **100% 公平零偷看（Zero-Peeking）**：自动化单测 [ai_verification.test.ts](../src/engine/__tests__/ai_verification.test.ts) 对全部 **79 档** AI 逐一施加「其余三家暗牌全量打乱置换」对抗校验——确认在相同公开历史与随机数种子下，任意置换其余三家暗牌，全部 79 档 AI 的出牌、扣底与进还贡输出完全一致（**0/79** 泄露）。审核中发现的偷看暗牌、依赖外部闭源二进制或完全失能的仓库均直接剔除，其余有效开源引擎全部不限档位全量收录。
- **等比例 0–1 非均匀离散胜率滑条（[AITierSlider.tsx](../src/ui/components/AITierSlider.tsx)）**：大厅各席位（东/北/西家独立选档）、牌局内实时换档以及玩家提示按钮（`T`）统一使用离散非均匀滑条。每档 AI 保留其在全量循环赛中的真实胜率 `winRate ∈ (0, 1)`，并在滑条渲染时线性等比例缩放到 `[0, 1]`：`pos = (winRate - minWinRate) / (maxWinRate - minWinRate)`，使最弱档位于 `0`、最强档位于 `1`、中间所有档位完整保留真实实力阶跃与间距，同时轨道内标出各玩法实际的 `50%` 均值基准线。
- **完整规则与交互支持**：掼蛋全部 27 档均支持进贡与还贡决策（其中 Borel、听澜、Mlyin、Linden、wlx7、Floating 启用原生结构化还贡优化器，其余采用不拆炸弹/同花顺/对子的结构化还贡器）；斗地主全部 28 档均支持叫分阶段；八十分全部 24 档均支持亮主、扣底与甩牌/跟牌决策。

---

## 二、评测方法与统计口径

1. **公平镜像发牌（Mirrored Pairwise Deals）**：每对 `(AI_A, AI_B)` 在完全相同的随机发牌种子上打两局并互换阵营：
   - **掼蛋（2v2）** 与 **八十分（2v2）**：第一局 `A` 坐 `(0, 2)`、`B` 坐 `(1, 3)`，第二局 `B` 坐 `(0, 2)`、`A` 坐 `(1, 3)`，严格消除发牌手气与庄家/先手偏差；每局随机覆盖全部级牌 `2..A`（八十分含 15% 无主局）。
   - **四人斗地主（1v3）**：第一局 `A` 任地主对抗 3 名 `B` 农民，第二局 `B` 任地主对抗 3 名 `A` 农民，完全对称抵消地主与农民先天胜率差异（并遵循当前规则：叫分定地主，**炸弹与春天不额外翻倍**）。
2. **大样本全量两两循环赛**：
   - **掼蛋（27 档，351 对）**：每对 **280 局**镜像（共 **98,280 局**，单 AI 参与 **7,280 局**，胜率 95% 置信区间 **±0.7%**）
   - **四人斗地主（28 档，378 对）**：每对 **360 局**镜像（共 **136,080 局**，单 AI 参与 **9,720 局**，胜率 95% 置信区间 **±0.6%**）
   - **八十分（24 档，276 对）**：每对 **320 局**镜像（共 **88,320 局**，单 AI 参与 **7,360 局**，胜率 95% 置信区间 **±0.7%**）
   - 统一以 **Bradley-Terry 极大似然 Elo（均值锚定 1500）** 与全档位实测胜率严格从弱到强排序。

---

## 三、掼蛋（Guandan · 2v2 双副牌）— 27 档 · 98,280 局实测

> 数据源：[guandan-roundrobin.json](../benchmarks/guandan-roundrobin.json) · 覆盖 18 个开源项目 · 跨越 **722 Elo**（`1097 → 1819`，胜率 `11.65% → 82.80%`）。

![掼蛋 27×27 两两循环赛矩阵与实力阶梯](../benchmarks/guandan-roundrobin.png)

| 档位 | 名称（ID） | 开源仓库 | 协议 | 核心算法 | 权重体积 | 全量胜率 | Bradley-Terry Elo | 场均级差 | 均耗时 (ms/手) |
| :-: | :--- | :--- | :-: | :--- | --: | --: | --: | --: | --: |
| **T1** | Mereith 控对 (`gd-mereith-control`) | `Mereithhh/guandan-lab` | MIT | 对子控场人格 + 对手威胁升级压牌启发式 | 0 KB | **11.65%** | 1097 | -2.27 | 0.01 |
| **T2** | Mereith 节奏 (`gd-mereith-tempo`) | `Mereithhh/guandan-lab` | MIT | 快速清手人格 + 搭档让牌 + 炸弹保护启发式 | 0 KB | **17.68%** | 1186 | -1.76 | 0.01 |
| **T3** | Linden 休闲 (`gd-linden-normal`) | `LindenWang1/guandan` | MIT | 轻量单步牌型启发基线 | 0 KB | **19.84%** | 1213 | -1.63 | 0.12 |
| **T4** | CKF 六因子 (`gd-ckf-advisor`) | `ckfhwph4pw-art/guandan-assistant` | MIT | v2.2 六因子线性评估器（控牌/节奏/风险/残局/配合/压制） | 0 KB | **22.38%** | 1243 | -1.44 | 0.04 |
| **T5** | Mimaima 记牌 (`gd-mimaima-expert`) | `mimaima699-ux/Guandan-Poker-Platform` | MIT | 记牌估算 + 最少手数启发 + 蒙特卡洛残局推演 | 0 KB | **24.22%** | 1264 | -1.34 | 0.91 |
| **T6** | ZGDG 策略 (`gd-zgdg-policy`) | `zgdg/guandan-single` | MIT | 估计手数规划 + 炸弹逢人配留存 + 队友协同 | 0 KB | **32.93%** | 1352 | -0.84 | 0.15 |
| **T7** | ZGDG 信念推演 (`gd-zgdg-pimc`) | `zgdg/guandan-single` | MIT | 手数策略 + 4 粒子 8-ply PIMC 过牌复核推演 | 0 KB | **33.48%** | 1357 | -0.99 | 3.21 |
| **T8** | Linden 护型 (`gd-linden-hard`) | `LindenWang1/guandan` | MIT | 牌型完整度惩罚 + 炸弹保护启发式 | 0 KB | **37.88%** | 1398 | -0.61 | 0.12 |
| **T9** | Xushuo 混合 (`gd-xushuo-hybrid`) | `xushuodawawang/guandan-ai-lab` | MIT | 团队结构成本策略 + 有界确定化残局极小极大搜索 | 0 KB | **40.73%** | 1423 | -0.68 | 0.11 |
| **T10** | DeskPark 规划 (`gd-deskpark`) | `solitern/DeskPark` | MIT | 1-ply 最少手数前瞻 + 队友接风让牌 + 炸弹留控 | 0 KB | **40.95%** | 1425 | -0.54 | 1.01 |
| **T11** | Linden DMC 网络 (`gd-linden-dmc`) | `LindenWang1/guandan` | MIT | 自对弈 Deep Monte-Carlo MLP (`517→256→128→64→1`) | 909 KB | **42.95%** | 1442 | -0.34 | 0.87 |
| **T12** | ShefWang 拆牌 (`gd-shefwang-v1`) | `shef-wang/guandan-arena` | MIT | 2 层最少手数拆牌 DFS + 局势紧迫度评分 | 0 KB | **44.84%** | 1459 | -0.34 | 13.97 |
| **T13** | Xingdream 竞赛 (`gd-xingdream-comp`) | `xingdream/guandan` | Public | 2020 全国计博赛八强 4×16 矩阵拆牌与炸弹经济引擎 | 0 KB | **48.48%** | 1490 | -0.11 | 0.08 |
| **T14** | Floating 路径 (`gd-floating-master`) | `floating-life/new-guandan` | MIT | 2 步手牌路线规划 + 未见牌被压概率 + 下家威胁拦截 | 0 KB | **49.16%** | 1496 | -0.28 | 0.14 |
| **T15** | DanKS 牌力分层 (`gd-danks-v1`) | `Lloomverse/DanKS-Train` | MIT | DanKS v1 资产分层拆牌 + 单张尾债 + 逃牌风险评估 | 0 KB | **51.36%** | 1514 | +0.14 | 0.04 |
| **T16** | DanZero 网络 (`gd-danzero`) | `Choysang/rlcard-guandan` | MIT | AAAI 2023 Deep Monte-Carlo Q-Network (`512×5`, INT8) | 1.84 MB | **54.60%** | 1542 | +0.27 | 5.16 |
| **T17** | Linden 精准拆牌 (`gd-linden-expert`) | `LindenWang1/guandan` | MIT | 精确最少手数 DFS 规划 + 未见控制牌追踪 | 0 KB | **55.63%** | 1551 | +0.32 | 0.76 |
| **T18** | ItsVicOC 置信推演 (`gd-itsvicoc-dai`) | `itsVicOC/guandan` | Public | DaiChangsheng 拆牌规划 + 成对世界 1.64-SE 置信门控 CRN | 0 KB | **55.70%** | 1552 | +0.31 | 5.55 |
| **T19** | 听澜 教练版 (`gd-tinglan-coach`) | `JolinChenxx/tinglan-guandan` | Public | 位压缩全局精确拆牌 + 必胜链求解 + 进还贡优化器 | 0 KB | **65.66%** | 1639 | +1.03 | 20.27 |
| **T20** | 听澜 GDNet 神经 (`gd-tinglan-nn`) | `JolinChenxx/tinglan-guandan` | Public | GDNet INT8+F16 策略/价值/信念三头网络 + 必胜链 | 577 KB | **70.23%** | 1682 | +1.16 | 2.21 |
| **T21** | 听澜 GDHyper (`gd-tinglan-hyper`) | `JolinChenxx/tinglan-guandan` | Public | GDNet + 确定性 CRN 世界搜索 + 残局 Alpha-Beta | 577 KB | **71.51%** | 1695 | +1.25 | 38.74 |
| **T22** | Linden 调参规划 (`gd-linden-tuned`) | `LindenWang1/guandan-model` | MIT | 65 维自对弈优化权重手牌规划器 + 控制牌记牌 | 49 KB | **71.55%** | 1695 | +1.22 | 1.21 |
| **T23** | Mlyin DanZero-v6 (`gd-mlyin-v6-strong`) | `mlyin/guandan-solver` | MIT | DanZero-v6 三层 Q 网 (`567→512×3→1`, Q8G64) + 成本求解 | 1.17 MB | **71.87%** | 1698 | +1.07 | 14.72 |
| **T24** | Mlyin 大师求解 (`gd-mlyin-v6-master`) | `mlyin/guandan-solver` | MIT | DanZero-v6 神经策略 + 蒙特卡洛信念推演 + 战术收官 | 1.17 MB | **73.13%** | 1711 | +1.11 | 19.47 |
| **T25** | Linden 神经精排 (`gd-linden-refined`) | `LindenWang1/guandan` | MIT | 自对弈调参规划器 + `64→16→1` 残差神经精排 | 49 KB | **78.41%** | 1767 | +1.66 | 1.51 |
| **T26** | **Borel-2 Transformer** (`gd-borel-sketch`) | `XiyaoWang0519/Borel` | MIT | 644 万参数历史 Transformer + 私有交叉解码 (Q8G64+SIMD) | 6.46 MB | **80.40%** | 1790 | +1.77 | 14.66 |
| **T27** | **wlx7-RL 深度强化** (`gd-wlx7-rl`) | `wlx7/guandan-rl` | MIT | LSTM(384) 历史记忆 + 768 状态塔 + 5 层 Q 头 (Q8G64+SIMD) | 5.40 MB | **82.80%** | **1819** | **+1.89** | 16.67 |

**核心观察**：
- **家族内部 100% 严格单调**：每一个多档位开源家族的实测排序都与其算法复杂度完美吻合——`Linden Normal (1213) < Hard (1398) < DMC (1442) < Expert (1551) < Tuned (1695) < Refined (1767)`；`听澜 Coach (1639) < GDNet (1682) < GDHyper (1695)`；`Mlyin Strong (1698) < Master (1711)`；`ZGDG Policy (1352) < PIMC (1357)`。
- **顶级序列神经网络双雄领跑**：`T27 wlx7-RL` 对新晋 644 万参数序列 Transformer 巨擘 `T26 Borel-2` 取得 **56.07% – 43.93%** 胜率，对 `T25 Linden Refined` 达 **60.71%**，对 `T1` 高达 **99.29%**；而 `Borel-2` 对 `Linden Refined` 也稳定拿到 **56.43% – 43.57%**（+23 Elo），双双站上 1790+ Elo 殿堂。

---

## 四、四人两副牌斗地主（Dou Dizhu · 1v3 双副牌）— 28 档 · 136,080 局实测

> 数据源：[doudizhu-roundrobin.json](../benchmarks/doudizhu-roundrobin.json) · 覆盖 22 个独立开源仓库 · 跨越 **410 Elo**（`1252 → 1662`，胜率 `19.78% → 71.06%`），较原版天花板（`RHCP`）再拔高 **+59 Elo**，并首次引入浏览器端可运行的深度注意力+GRU 神经网络模型 `Ayauta PureNN-v5`。

![四人斗地主 28×28 两两循环赛矩阵与实力阶梯](../benchmarks/doudizhu-roundrobin.png)

| 档位 | 名称（ID） | 开源仓库 | 协议 | 核心算法 | 权重体积 | 全量胜率 | Bradley-Terry Elo | 场均净胜 | 均耗时 (ms/手) |
| :-: | :--- | :--- | :-: | :--- | --: | --: | --: | --: | --: |
| **T1** | Shuyao 贪心 (`ddz-shuyaogao-greedy`) | `ShuyaoGao/four-player-doudizhu-rl` | MIT | 原生四人最长先出 + 最小压牌贪心基线 | 0 KB | **19.78%** | 1252 | -0.60 | 0.00 |
| **T2** | iWoz 残局求解 (`ddz-iwoz-endgame`) | `iWoz/doudizhu_solver` | MIT | 公平 PIMC 采样上的记忆化 AND-OR 残局求解器 | 0 KB | **22.70%** | 1282 | -0.55 | 1.89 |
| **T3** | Chchiu 超几何 (`ddz-chchiu-hl`) | `chchiuleroy/doudizhu-hl` | MIT | HL-v3 启发式 + 残局超几何安全领出概率估计 | 0 KB | **29.27%** | 1343 | -0.41 | 0.01 |
| **T4** | Changjiuxiong 专家 (`ddz-changjiuxiong`) | `changjiuxiong/ddz` | Apache-2.0 | 结构化顺子/连对拆牌 + 记牌压制专家规则 | 0 KB | **32.65%** | 1371 | -0.35 | 0.03 |
| **T5** | Juyou 护牌 (`ddz-juyou`) | `fornow330/juyou-qipai` | ISC | 原生四人拆牌惩罚 + 防溢压 + 五张炸弹留控 | 0 KB | **34.50%** | 1386 | -0.31 | 0.01 |
| **T6** | QQ456 MCTS+AB (`ddz-qq456-mcts`) | `qq456cvb/doudizhu-baseline` | Public | AIIDE-2020 确定化 UCB1 MCTS + 置换表残局 AB | 0 KB | **38.40%** | 1416 | -0.23 | 31.72 |
| **T7** | TianyiQ 牌构评估 (`ddz-tianyiq-eval`) | `TianyiQ/Doudizhu-MCTS` | Public | Botzone 矩形前缀和牌型结构 + 指数权值评估器 | 0 KB | **41.72%** | 1441 | -0.17 | 0.08 |
| **T8** | DouApex 必胜锁 (`ddz-douapex-lock`) | `arctanw666-ops/Botzone-FightTheLandlord2-DouApex` | Public | 零误报必胜锁求解器 + Pareto-DP + 置换表 AB | 0 KB | **46.20%** | 1474 | -0.08 | 5.69 |
| **T9** | TianyiQ 确定化树 (`ddz-tianyiq-mcts`) | `TianyiQ/Doudizhu-MCTS` | Public | Botzone 非 RL 第一名启发先验确定化 UCT-MCTS | 0 KB | **46.51%** | 1476 | -0.07 | 13.41 |
| **T10** | DeskPark 拆手 (`ddz-deskpark`) | `solitern/DeskPark` | MIT | 1-ply 拆手数前瞻 + 队友送牌 + 敌方报单拦截 | 0 KB | **49.05%** | 1495 | -0.02 | 0.14 |
| **T11** | Charta 强攻 (`ddz-charta-aggressive`) | `Chashao-mao/charta-landlords` | MIT | 原生四人激进拦截 + 深度最少手数先手搜索 | 0 KB | **49.28%** | 1497 | -0.01 | 0.07 |
| **T12** | JustaCai 动规 (`ddz-justacai`) | `justa-cai/doudizhu` | MIT | 记忆化最少手数 DP + 未见绝大牌加成 + 农民配合 | 0 KB | **49.72%** | 1500 | -0.01 | 0.20 |
| **T13** | Charta 推演 (`ddz-charta-search`) | `Chashao-mao/charta-landlords` | MIT | 原生四人 10-世界 PIMC + Alpha-Beta 残局求解 | 0 KB | **49.73%** | 1500 | -0.01 | 10.57 |
| **T14** | Charta 均衡 (`ddz-charta-balanced`) | `Chashao-mao/charta-landlords` | MIT | 原生四人均衡最少手数 DP + 协作跟牌策略 | 0 KB | **50.12%** | 1503 | +0.00 | 0.06 |
| **T15** | Charta 稳控 (`ddz-charta-conservative`) | `Chashao-mao/charta-landlords` | MIT | 原生四人稳健控炸 + 深度拆手 + 让牌协作策略 | 0 KB | **50.20%** | 1503 | +0.00 | 0.05 |
| **T16** | 云城 拆牌动规 (`ddz-yuncheng-dp`) | `ZhouWeikuan/DouDiZhu` | Apache-2.0 | 经典 YunChengAI 精确拆牌权值/手数 DP | 0 KB | **51.48%** | 1512 | +0.03 | 0.71 |
| **T17** | BigerNerd 专家 (`ddz-bigernerd`) | `bigerbigernerd/chinese-table-games` | MIT | 最少手数拆解 + 农民上家守门/下家跑牌分工战术 | 0 KB | **51.49%** | 1512 | +0.03 | 0.12 |
| **T18** | CardRoom 强手 (`ddz-cardroom-hard`) | `TypeThe0ry/CardRoomPro` | MIT | 最少手数 + 未见牌权成本 + 残手强度综合评估 | 0 KB | **54.15%** | 1532 | +0.08 | 0.22 |
| **T19** | BaChong 规划 (`ddz-bachong-go`) | `BaChongYingovo/doudizhu-assistant` | MIT | 最少手数 planCount DP + 未见牌控制 + 门位战术 | 0 KB | **56.11%** | 1546 | +0.12 | 0.08 |
| **T20** | 北大八强 规则 (`ddz-amimibear-pku`) | `amimibear/FightTheLandlord` | Public | 第十届北大 AI 竞赛八强多阶段手牌评估与控炸 | 0 KB | **56.24%** | 1547 | +0.13 | 0.04 |
| **T21** | KUI 帕累托动规 (`ddz-kui-dp`) | `KUI123555/doudizhu` | Public | Pareto 前沿记忆化带翼平衡 DP + 公开顶牌必胜线 | 0 KB | **60.27%** | 1577 | +0.20 | 0.37 |
| **T22** | GeorgeMLP 推演 (`ddz-georgemlp-mcts`) | `GeorgeMLP/fighting-the-landlord-bot` | MIT | 公平底牌锁定确定化 UCB1 MCTS 树搜索 | 0 KB | **62.86%** | 1596 | +0.26 | 8.66 |
| **T23** | BaChong PIMC (`ddz-bachong-pimc`) | `BaChongYingovo/doudizhu-assistant` | MIT | planCount DP + 二项标准误门控同随机源 PIMC | 0 KB | **63.22%** | 1599 | +0.26 | 26.43 |
| **T24** | FIEND 原生四人 (`ddz-fiend-4p`) | `klaviernox/fiend` | MIT | 原生四人双副牌连续手数估计器 + 1v3 农民协同 | 0 KB | **63.46%** | 1601 | +0.27 | 0.01 |
| **T25** | RHCP 递归拆牌 (`ddz-tansongchen-rhcp`) | `tansongchen/awesome-landlord-bot` | MIT | Botzone 经典递归手牌划分 (RHCP) + 分阶段攻防 | 0 KB | **63.80%** | 1603 | +0.28 | 0.03 |
| **T26** | **Ataraxos PCFR+** (`ddz-ataraxos-pcfr`) | `AtaraxosAI/doudizhu` | MIT | KL 锚定 2-ply 采样子博弈 PCFR+ 遗憾最小化搜索 | 0 KB | **66.51%** | 1625 | +0.33 | 15.94 |
| **T27** | **Ayauta 深度神经** (`ddz-ayauta-neural`) | `ayauta/offline-doudizhu` | MIT | PureNN-DDZ v5 INT8（ResConv1D + 注意力 + GRU + 双线性 Q 网） | 1.84 MB | **69.52%** | 1649 | +0.39 | 7.50 |
| **T28** | **KUI 帕累托推演** (`ddz-kui-search`) | `KUI123555/doudizhu` | Public | Pareto 前沿 DP + 同随机源底牌锁定蒙特卡洛终局推演 | 0 KB | **71.06%** | **1662** | **+0.42** | 40.58 |

**核心观察**：
- **老冠军被三位新一代强者全面超越**：此前领跑的 `Botzone RHCP`（1603 Elo）在本轮深挖后退居第 4 梯队——新晋三强 **`T28 KUI Pareto-PIMC`**（对 RHCP **61.11% – 38.89%**）、**`T27 Ayauta PureNN-v5`**（对 RHCP **56.11% – 43.89%**，对 KUI 直接交锋甚至以 **51.11% – 48.89%** 小胜，且仅耗时 **7.50 ms/手**）与 **`T26 Ataraxos PCFR+`**（对 RHCP **60.56% – 39.44%**）将四人两副牌斗地主天花板直接拉高 **+59 Elo**，最强档全量胜率突破 **71.06%**（对 T1 达 **95.83%**）。
- **原生四人微秒级黑马**：`T24 FIEND 4p` 仅耗时 **0.01 ms/手** 即拿下 **63.46%（1601 Elo）**，几乎追平 `Botzone RHCP`。

---

## 五、八十分（Bashifen / 拖拉机 · 2v2 双副牌）— 24 档 · 88,320 局实测

> 数据源：[bashifen-roundrobin.json](../benchmarks/bashifen-roundrobin.json) · 覆盖 12 个开源项目 · 跨越 **298 Elo**（`1339 → 1637`，胜率 `28.41% → 68.61%`），形成 **三大独立深度强化学习网络家族**（`80fen NN-RL3`、`Shengji-Bot L6 GM`、`DragonKyro Seat-MLP v4`）领衔的完整 24 档实力阶梯。

![八十分 24×24 两两循环赛矩阵与实力阶梯](../benchmarks/bashifen-roundrobin.png)

| 档位 | 名称（ID） | 开源仓库 | 协议 | 核心算法 | 权重体积 | 全量胜率 | Bradley-Terry Elo | 场均级差 | 均耗时 (ms/手) |
| :-: | :--- | :--- | :-: | :--- | --: | --: | --: | --: | --: |
| **T1** | PeterKuo 战术 (`bf-peterkuo-lv3`) | `peterkuo/tractor` | MIT | 基础主牌控场 + 副牌清门与保分启发式规则 | 0 KB | **28.41%** | 1339 | -0.56 | 0.13 |
| **T2** | TractorBot 启发 (`bf-asimov-heubot`) | `Asimovzz/TractorBot` | MIT | Botzone TractorBot 领主压制与低成本跟牌基线 | 0 KB | **30.80%** | 1359 | -0.50 | 0.01 |
| **T3** | OpenShengji 贪心 (`bf-openshengji-greedy`) | `jerryyyu/open-shengji` | MIT | 副牌大对/大 A 领出 + 顺手喂分与最小代价跟牌 | 0 KB | **30.83%** | 1359 | -0.48 | 0.03 |
| **T4** | Shengji-Bot L1 (`bf-shengjibot-l1`) | `cosmaticdev/Shengji-Bot` | MIT | 预训练深度强化 MLP（L1 · 4.8 万局 · 86K 参数 INT8） | 96 KB | **31.64%** | 1366 | -0.50 | 0.17 |
| **T5** | PeterKuo 推演 (`bf-peterkuo-lv6`) | `peterkuo/tractor` | MIT | 公开信息同随机源 CRN-PIMC 战术抽样与断门追踪 | 0 KB | **40.53%** | 1433 | -0.25 | 3.15 |
| **T6** | Shengji-Bot L2 (`bf-shengjibot-l2`) | `cosmaticdev/Shengji-Bot` | MIT | 预训练深度强化 MLP（L2 分数感知 · 38.4 万局 INT8） | 187 KB | **42.15%** | 1445 | -0.22 | 0.29 |
| **T7** | ShuangPWA 记牌 (`bf-shuang-master`) | `x13502239474-oss/shuang-shengji-pwa` | MIT | 公开记牌 + 未见高牌安全甩牌 + 造绝门扣底 | 0 KB | **44.43%** | 1461 | -0.13 | 0.06 |
| **T8** | Kimi-K3 策略 (`bf-contest-kimi`) | `ChannonTian/80fen-contest` | Apache-2.0 | 联赛纯规则策略：断门追踪 + 护分与垫牌启发 | 0 KB | **44.92%** | 1465 | -0.13 | 0.06 |
| **T9** | JDing 期望值 (`bf-jding-expert`) | `jding92/shengji-online` | MIT | 公开记牌知识库 + 断门毙牌风险与搭档控权期望 | 0 KB | **45.31%** | 1467 | -0.12 | 0.06 |
| **T10** | Weipp7 超几何 (`bf-weipp-hypergeo`) | `Weipp7/ShengJi-room` | MIT | 超几何分布毙牌/甩牌概率推理 + 单 A/K 战术 | 0 KB | **46.83%** | 1478 | -0.08 | 0.10 |
| **T11** | Opus-5 规划 (`bf-contest-opus5`) | `ChannonTian/80fen-contest` | Apache-2.0 | 多阶段出牌规划器 + 抠底防守评分体系 | 0 KB | **49.59%** | 1498 | +0.00 | 0.25 |
| **T12** | GPT-6 Astra (`bf-contest-gpt6`) | `ChannonTian/80fen-contest` | Apache-2.0 | 公开信念推理 + 16 世界残局跟牌搜索 | 0 KB | **49.69%** | 1498 | -0.02 | 1.08 |
| **T13** | Shengji-Bot L3 (`bf-shengjibot-l3`) | `cosmaticdev/Shengji-Bot` | MIT | 预训练深度强化 MLP（L3 断门+底牌记忆 · 240 万局 INT8） | 540 KB | **51.45%** | 1511 | +0.01 | 1.00 |
| **T14** | 80fen v0.7.0 (`bf-80fen-v070`) | `ChannonTian/80fen` | Apache-2.0 | 手写战术评估 + 蒙特卡洛残局推演 | 0 KB | **53.08%** | 1522 | +0.07 | 4.67 |
| **T15** | Maohuajie 冠军权 (`bf-maohuajie-champ`) | `maohuajie1114/shengji` | MIT | 62 维课程自对弈训练冠军权重 + 护赢追踪器 | 0 KB | **56.37%** | 1546 | +0.15 | 0.07 |
| **T16** | Shengji-Bot L4 (`bf-shengjibot-l4`) | `cosmaticdev/Shengji-Bot` | MIT | 预训练深度强化 MLP（L4 全记牌 · 1520 万局 INT8） | 709 KB | **56.43%** | 1546 | +0.15 | 1.09 |
| **T17** | Zai-GLM 搜索 (`bf-contest-zaiglm`) | `ChannonTian/80fen-contest` | Apache-2.0 | 软断门加权世界抽样 + 末两墩精确 Alpha-Beta | 0 KB | **57.19%** | 1551 | +0.17 | 12.14 |
| **T18** | Shengji-Bot L5 (`bf-shengjibot-l5`) | `cosmaticdev/Shengji-Bot` | MIT | 预训练深度强化 MLP（L5 精炼记牌 · 910 万局 INT8） | 709 KB | **57.74%** | 1555 | +0.19 | 1.07 |
| **T19** | Tony PIMC (`bf-tony-pimc`) | `Tony6838/games` | MIT | 自对弈调优 10 世界 × 4 墩 PIMC 推演 + 毙牌追踪 | 0 KB | **58.22%** | 1559 | +0.23 | 24.25 |
| **T20** | 80fen v0.7.67 (`bf-80fen-v0767`) | `ChannonTian/80fen` | Apache-2.0 | 旗舰手写引擎：概率信念模型 + 甩牌胜率 + 收官搜索 | 0 KB | **59.27%** | 1566 | +0.25 | 18.29 |
| **T21** | **DragonKyro 席位网** (`bf-dragonkyro-rl`) | `DragonKyro/tractor` | MIT | 预训练 v4 共享席位编码 Seat-MLP 深度强化网络 (INT8) | 1.35 MB | **62.47%** | 1590 | +0.33 | 7.25 |
| **T22** | **Shengji-Bot L6 宗师** (`bf-shengjibot-l6`) | `cosmaticdev/Shengji-Bot` | MIT | 预训练全记忆深度强化宗师网络（8720 万局 · 402 万参数） | 2.81 MB | **65.43%** | 1612 | +0.41 | 5.89 |
| **T23** | **80fen RL3 + 读牌** (`bf-80fen-nn-rl3-eg`) | `ChannonTian/80fen` | Apache-2.0 | 330 万局深度强化策略网 + 神经读牌信念收官搜索 (Q8G64) | 4.97 MB | **68.59%** | **1637** | **+0.52** | 36.44 |
| **T24** | **80fen RL3 网络** (`bf-80fen-nn-rl3`) | `ChannonTian/80fen` | Apache-2.0 | 330 万局自对弈深度强化（出牌+亮主+扣底三网络，Q8G64） | 3.95 MB | **68.61%** | **1637** | +0.51 | 2.87 |

**核心观察**：
- **六阶信息分层神经网络呈现教科书级单调增长**：`cosmaticdev/Shengji-Bot` 从仅看当前墩的 `L1 (31.64%)` → 加入分数的 `L2 (42.15%)` → 加入断门与底牌的 `L3 (51.45%)` → 加入全量未见记牌的 `L4 (56.43%)` → 收益精炼 `L5 (57.74%)` → 8720 万局全历史出牌记忆的 `L6 (65.43%, Elo 1612)`，六阶无一倒挂，直观验证了不完全信息博弈中「记忆与特征完备度」对胜率的决定性作用。
- **三大独立深度强化体系占据前四强**：`80fen NN-RL3` 系列（1637 Elo，其中带神经读牌收官的 `T23` 在直接交锋中以 **54.06% – 45.94%** 战胜纯网络 `T24` 且场均级差最高 `+0.52`，而 `T24` 仅耗时 `2.87 ms/手`）、`Shengji-Bot L6`（1612 Elo，对旗舰手写 `v0.7.67` 高达 **63.13% – 36.88%**）与 `DragonKyro Seat-MLP`（1590 Elo，对 `v0.7.67` 达 **51.56%**），全面压制所有纯手写规则与多世界搜索引擎。
- **零权重轻骑兵亮点**：`T15 Maohuajie 冠军权` 凭借 62 个课程自对弈训练权重，仅需 **0.07 ms/手** 就拿到 **56.37%（1546 Elo）**，越级击败了 `80fen v0.7.0`、`GPT-6` 与 `Opus-5`。

---

## 六、复现与验证命令

```bash
# 1. 类型检查 + 全量规则与 79 档严格零偷看自动化单测
npx tsc --noEmit && npm test

# 2. 重新运行各玩法多核全量镜像循环赛
npm run bench:roundrobin -- guandan  --deals=140 --workers=24 --chunk=10 --out=benchmarks/guandan-roundrobin.json
npm run bench:roundrobin -- doudizhu --deals=180 --workers=30 --chunk=10 --out=benchmarks/doudizhu-roundrobin.json
npm run bench:roundrobin -- bashifen --deals=160 --workers=30 --chunk=8  --out=benchmarks/bashifen-roundrobin.json

# 3. 根据全量循环赛 JSON 重新绘制全部 4 张高清统计图
python3 scripts/ai/plot.py

# 4. 生产构建 + 无头 Chromium 三玩法完整对局与牌谱复核
npm run build && npm run verify:browser
```

所有 51 个第三方开源引擎与量化权重的许可证清单均归档于 [THIRD_PARTY_LICENSES.txt](../public/models/THIRD_PARTY_LICENSES.txt) 及各引擎对应 `third-party/*/LICENSE` 文件中。

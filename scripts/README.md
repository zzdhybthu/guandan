# 仓库脚本

从仓库根目录运行。网站引擎与策略位于 `src/engine/`，其中三大玩法均按统一结构分层：
- `src/engine/games/<game>/{types,rules,moves,plugin}.ts`：核心规则、合法出牌生成与插件接口
- `src/engine/games/<game>/ai/`：该玩法专属的搜索先验、暗牌推理、残局求解与价值网络代码
- `src/engine/games/<game>/models/`：该玩法使用的轻量 JSON 模型与第三方权重（含许可证）

| 用途 | 命令 |
| --- | --- |
| 测三种牌的稠密 N 整局胜率和残局首选 | `npm run bench:ai`，也可在 `--` 后加 `guandan`、`doudizhu` 或 `bashifen` |
| 用结果绘制 `strength.png` 与 `breakdown.png` | `python3 scripts/ai/plot.py benchmarks`，需 Matplotlib、NumPy 和中文字体 |
| 从大厅打到结算，核对提示和导出牌谱 | `npm run build && npm run verify:browser`，可用 `CHROMIUM_PATH` 指定 Chromium |
| 核验单份网站牌谱 | `npm run verify:replay -- /path/to/round.json` |
| 重建牌面美术、语音 | `npm run art:cutout`、`npm run art:voices` |

## 复测报告

默认每种牌 11 档深度（`N = 1, 2, 4, 8, 16, 32, 48, 64, 80, 96, 120`，可用 `BENCH_DEPTHS` 覆盖）、64 副换边（每格 128 局）、24 个穷举残局，默认利用本机 `availableParallelism() - 2` 核满载并发，结果写入 `artifacts/ai/`。要复测正式报告，请配置下面三个固定版本的外部强对手（缺少路径时回退为内置保守打法，结果文件逐副记录实际对手）：

- `BENCH_LALALA` 指向 `baselines/1st-lalala`，需 Python 3。[DanLM](https://github.com/dashidhy/DanLM/tree/8358837769979f30548005cfce26bebc5f17fc61/baselines/1st-lalala)
- `BENCH_SHANGHAI` 指向仓库根目录，需 JDK 17 或更新版本。[上海四人斗地主](https://github.com/WangAnXin/poker/tree/bbade4fbaffc5dc9c72c664e1514f39d767cc827)
- `BENCH_TRACTOR_NET` 指向含 `engines/` 的仓库根目录。[80fen](https://github.com/ChannonTian/80fen/tree/bcc4f2239d2b31f4c74971dbe8acb9a442bc9ad8)

```sh
BENCH_OUTPUT_DIR=benchmarks npm run bench:ai
python3 scripts/ai/plot.py benchmarks
```

## 模型维护

`ai/training/` 保留三种可从源数据重建的模型工具。生成的训练数据放到仓库外。

- 掼蛋出牌模型用 `BENCH_DANZERO` 指向上游，指定安装了 rlcard、PyTorch、NumPy 的 `DANZERO_PYTHON`。设 `GUANDAN_TEACHER_ROWS` 为输出路径，运行 `node scripts/ai/run.mjs guandan-teacher`，再用 `python3 scripts/ai/training/fit-guandan-expert.py 输出模型.json 训练行.jsonl` 拟合。[DanZero](https://github.com/Choysang/rlcard-guandan/tree/6ebe65a14a0bfe6140df9f231e7bf4a340c94f34)
- 斗地主残局数据由 `node scripts/ai/run.mjs landlord-short-boards` 生成。分片 i 取 0–127，设 `LANDLORD_FIRST=512*i`（填计算结果）、`LANDLORD_CASES=512`、`LANDLORD_FEATURES` 为 `short-boards-i.json` 的输出路径，再用 `python3 scripts/ai/training/fit-landlord-short.py 分片目录 模型输出目录` 拟合。
- 八十分出牌网络用 `python3 scripts/ai/training/import-tractor-network.py /path/to/80fen` 从上述固定版本转换，需 NumPy。

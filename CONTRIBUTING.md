# 参与开发

设计与验证见 [docs/AI说书人技术论文-v2.md](docs/AI说书人技术论文-v2.md)（第 12 节为当前的验收线与终态指标），已知局限与后续方向见它的第 12.7 节。本文只写日常开发的约定。

## 环境

- Node.js 20+（`npm run e2e`、`npm run smoke` 与跨网云桥需要 22+）。
- **零外部依赖**是产品边界：不要引入 npm 包，`package.json` 里没有 `dependencies`，也不需要 `npm install`。
- 浏览器端到端需要本机 Chrome / Edge，找不到时用 `CHROME_PATH` 指定。

## 提交前

```bash
npm run check        # 单文件版是否最新 + 全部测试（与 CI 的 test 任务相同）
```

按改动范围另跑：

| 改了什么 | 还要跑 |
|---|---|
| 前端会加载的模块（`core/` `rules/` `ai/` `editions/`、根目录门面模块、`dist/`） | `npm run build`，提交生成的两份单文件版 |
| `editions/*/guide.mjs` | `node scripts/guide.mjs`，提交生成的 `docs/玩法指南.md` |
| 界面或流程 | `npm run e2e` |
| AI 说书人的算法或参数 | `node scripts/baseline.mjs --compare docs/baseline/tb-v3.json`（暗流涌动不退化）；动到梦殒春宵时再跑 `--compare docs/baseline/snv-p5.json` |
| 梦殒春宵的规则或流程 | `npm test` 里的梦殒春宵黄金对照；有意改变时 `node scripts/golden.mjs record --edition snv --force`（从干净提交） |
| 黯月初升的规则或流程 | `node scripts/golden.mjs check --edition bmr`，加 `--bundle` 验证单文件。浏览器专项用 `node scripts/e2e.mjs --only bmr` |
| 推理或打分的性能 | `node scripts/baseline.mjs --perf --edition snv --sizes 13,15 --games 8 --reps 2 --seeds p4perf --out .data/perf`，与改动前的提交**在同一台机器上**对比（验收线：15 人局 p95 < 300 ms） |
| `Dockerfile` / 新增服务端依赖的目录 | `test/config.test.mjs` 会检查镜像是否包含全部模块；CI 的 docker 任务会构建并检查 `/health` |
| 新的环境变量 | 写进 `.env.example`（`test/config.test.mjs` 会检查） |

有意改变 AI 说书人的行为并通过配对比较之后，从干净提交重新生成 `docs/baseline/` 里对应的报表（命令见技术报告附录），替换旧报表，并在提交说明里写明种子与原因。`docs/baseline/` 只放当前版本的报表，旧报表留在 git 历史里。

## 约定与容易踩的坑

- **单文件版要求顶层名字全局唯一**：所有模块拼进同一个作用域，私有函数、常量撞名时 `npm run build` 直接报错。新模块的私有名字一律带剧本前缀。只用相对路径的具名导入，不用 `as` 改名、不用默认导出。
- **前端模块的 import 检查**：`test/modules.test.mjs` 检查每个前端模块用到的别的模块的顶层名字都已 import；单文件版里漏写不会报错，只会在服务端模式运行时报错。
- **暗流涌动的视图必须逐字节不变**：给视图加字段时只在非暗流涌动剧本下发（`rules/view.mjs` 的 `isTb`），否则黄金对照会失败。有意改变暗流涌动的行为时，从干净提交重录（`node scripts/golden.mjs record --force`），并在提交说明里写明原因。
- **AI 接口的兼容写法**：`itemLik` / `publicLik` / `consistent` 多了 `type` 参数（世界类型，梦殒春宵的"是不是涡流"），`makeContext` 多了 `facts`（剧本整理的公开局面事实）；`makeContext` 按房间状态缓存，返回的 `ctx` 只读。不要改暗流涌动证据定义 `holds(ev, d, mask, N, alive, tm)` 的签名。逐个世界求似然时用 `itemLikFor(ev)`，不要在循环里反复查登记表。
- **校准数据的来源**：拟合开局强度和梦殒春宵、黯月初升的实时模型只用纯随机风格的自对局（`calibrate` 的缺省）。有目标的风格里说书人之后还会纠偏，混进去会把纠偏效果记到配板特征上。
- **模拟玩家按剧本隔离**。梦殒春宵和黯月初升的策略分别放在 `room.edition === 'snv'` 和 `room.edition === 'bmr'` 分支，保留其他剧本的随机流消耗。
- **随机数与时钟**：游戏逻辑只用 `core/random.mjs` 的分流随机源和 `core/clock.mjs` 的 `clockNow()`；令牌、档案号用 `secureCode` / `secureRand`（永远不可注入）。设置种子或假时钟的地方包在 `try/finally` 里。
- **密钥不进仓库**：`.env`、`.data/`（含 `record-secret`、`cloud-keys.json`）已在 `.gitignore`。

## 第三剧本回归

黯月初升允许提名真死与假死座位。验证公开声明时，分别覆盖结构化、真人裁定、自由文本翻译失败和超时。月之子须覆盖黄昏后选人。修补匠使用专属工具，和平主义者按白天预设即时裁定。对非说书人视图检查 `feigned` 不存在，包括僵怖本人。

```bash
node scripts/baseline.mjs --edition bmr --compare docs/baseline/bmr-v1.json
node scripts/baseline.mjs --edition bmr --perf --sizes 13,15 --seeds bmr-v1-perf
node scripts/golden.mjs diff bmr-feign --edition bmr
```

新校准要分开训练、验收和留出种子。详见[第三阶段技术报告](docs/AI说书人技术论文-v3.md)。逐场确认有意差异后才从干净提交更新对应剧本录制。

## `.data/` 与临时文件

`.data/` 是服务端默认的数据目录（房间、档案、对局记录、密钥），也是开发时放临时脚本、校准缓存、命令输出的地方。它**不进仓库也不进 Docker 镜像**。值得保留的结果请整理后放进 `docs/baseline/`（基线报表）或写成 `scripts/` 下的正式脚本。

## Windows / PowerShell

- 在某些工具里直接跑 `npm test` 可能卡住；把输出重定向到文件（`npm test *> .data/npm-test.txt`）即可。
- PowerShell 5 默认按系统代码页显示 UTF-8 文件：读文件用 `Get-Content -Encoding UTF8`，先设 `[Console]::OutputEncoding = [Text.Encoding]::UTF8`。
- 仓库用 `.gitattributes` 统一换行：源文件在仓库里是 LF，`.bat` 检出为 CRLF。

## 提交说明

中文，一句话说清改了什么与为什么；改变暗流涌动行为或重录黄金对照时必须写明原因与录制来源提交。较长的说明先写进文件再 `git commit -F <文件>`。

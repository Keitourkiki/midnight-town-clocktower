# 变更记录

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。版本号沿用 `package.json`。各阶段（P0–P4）的详细交付见 [docs/v2演进方案.md](docs/v2演进方案.md) 与 git 历史。

## [未发布] — 工程整理（分支 `chore/maturity`，基于 `feat/v2-snv`）

只做工程层面的整理：**不改游戏规则与 AI 说书人的行为，不推进 v2 路线图**。黄金对照 42 个场景（源模块与单文件版）、浏览器端到端全部与整理前一致。

### 修复

- **Docker 镜像无法启动**：`Dockerfile` 自初始提交以来只复制根目录的几个模块，P1 拆分出的 `core/` `rules/` `ai/` `editions/` 没有进镜像，容器启动即报 `ERR_MODULE_NOT_FOUND`。现在复制全部模块目录。
- **Docker 数据卷不可写**：镜像以 `node` 用户运行，但 `/data` 由 root 创建，首次挂载命名卷后服务端报"DATA_DIR 不可写"。现在镜像里预先建好 `/data` 并交给 `node` 用户。
- **`.env.example` 照抄即出问题**：`DATA_DIR=./.data` 在 `docker run --env-file` 时会覆盖镜像的 `/data`（指向不可写的 `/app/.data`）；`ADMIN_PASSWORD` 的占位文字照抄会用公开的口令开启管理接口。前者改为注释，后者改为留空，并附生成随机串的命令。
- **请求体错误返回 500**：JSON 格式错误改为 400、请求体过大改为 413（提示文字不变）；其他未预期的错误仍返回原提示，同时在服务端日志里记下堆栈；流式响应写到一半出错时不再二次写响应头。
- **端口被占用时崩溃并打印堆栈**：`createAppServer()` 改为把监听错误作为拒绝返回；直接运行时打印"端口已被占用 / 没有权限监听该端口"等原因并以 1 退出。
- `start-linux.sh` 补上可执行权限。

### 新增

- 启动前的配置检查 `validateConfig()`（`server.mjs`）：`PORT` 非法、`ADMIN_PASSWORD` 仍是示例占位文字时拒绝启动；口令少于 16 个字符、`LLM_MODE` / `LLM_PROVIDER` 无法识别、设置了 `LLM_API_KEY` 但大模型未启用、云桥命名空间不合法、开启了测试预设房间号时给出警告。只在 `node server.mjs` 时检查，`createAppServer()` 的行为不变。
- `test/config.test.mjs`（4 项）：配置检查；`.env.example` 覆盖服务端读取的全部环境变量；Dockerfile 的 COPY 列表覆盖服务端与前端的全部模块且未被 `.dockerignore` 排除；请求体错误的状态码与端口占用。
- Docker 镜像的 `HEALTHCHECK`（`/health`）与 `NODE_ENV=production`。
- CI：新增 docker 任务（构建镜像、启动、检查 `/health`）与浏览器端到端任务（首次接入，暂不阻塞合并）；加上 `permissions: contents: read` 与超时。
- `package.json`：`license`、`repository`、`homepage`、`bugs`、`keywords`、`main`；脚本 `check`、`build:check`、`golden:bundle`、`smoke`。
- `.gitattributes`（仓库内统一 LF，`.bat` 检出为 CRLF）、`.editorconfig`、`CONTRIBUTING.md`、本文件。
- `.env.example` 补上开发与验收脚本用到的 `CHROME_PATH`、`TARGET_URL`、`SIMULATE_IP`、`PLAYERS`（服务端不读取）。

### 调整

- `README.md` 从 60 KB 精简为快速开始、功能、部署、测试与开发、目录结构、文档索引。原先嵌在顶部的第一阶段技术报告与 `docs/AI说书人技术论文.md` 内容相同，改为链接；补上梦殒春宵（实验性）与第二阶段技术报告的入口；更新过时的测试数量说明。
- `docs/部署与API.md`：Docker 的数据目录权限与 `--env-file` 注意事项；静态文件开放范围更新为门面模块加 `core/` `rules/` `ai/` `editions/`（与代码一致）；启动配置检查。
- `.gitignore` 补上 `.env.*`（保留 `.env.example`）、`coverage/`、`*.tmp` 与系统/编辑器文件；`.dockerignore` 补上 `.github/`、`*.md`、`LICENSE`、`coverage/` 等。
- 工作区里 `README.md`、`LICENSE` 未提交的改动只是换行符从 LF 变成 CRLF，已还原为 LF。

### 移除

- `启动服务器.bat`：与 `start-windows.bat` 逐字节相同，保留文档里引用的 `start-windows.bat`（可从 git 历史恢复）。

## 2.0.0 — v2（分支 `feat/v2-snv`，未合并、未部署）

P0 测量基建、P1 模块拆分、P2 算法 v2、P3 梦殒春宵规则引擎与前端、P4 进行中。详见 [docs/v2演进方案.md](docs/v2演进方案.md)、[docs/v2交接说明.md](docs/v2交接说明.md) 与 [docs/AI说书人技术论文-v2.md](docs/AI说书人技术论文-v2.md)。

## 第一阶段（远端 `origin/main`，最新提交 `182c328`）

暗流涌动 5–15 人全部 22 个角色、多人同房、AI 说书人、单文件版、跨网云同步。详见 [docs/AI说书人技术论文.md](docs/AI说书人技术论文.md)。

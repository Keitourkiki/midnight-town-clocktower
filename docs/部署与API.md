# 部署到个人网站 & 大模型 API

## 一、部署

服务端零依赖，需要 Node.js 20+。设置 `CLOUD_BRIDGE=1` 时，如果运行环境缺少内置 WebSocket，服务端会拒绝启动，请改用 Node.js 22+ 或关闭云桥。全部配置走环境变量，说明见根目录 `.env.example`。

### 方式 A：直接运行（配合 Nginx / Caddy 反向代理）

```bash
DATA_DIR=/var/lib/midnight-town CLOUD_BRIDGE=0 TRUST_PROXY=1 \
LLM_PROVIDER=deepseek LLM_API_KEY=sk-xxx LLM_MODE=advise LLM_DAILY_LIMIT=2000 \
node server.mjs
```

Nginx 关键配置（SSE 需要关闭缓冲；服务端也会发 `X-Accel-Buffering: no`）。`TRUST_PROXY=1` 时服务端先认 `CF-Connecting-IP`、再认 `X-Real-IP`，所以不经 Cloudflare 时反代必须覆盖这两个头，否则客户端可以自己伪造 IP 绕过限流和口令锁定：

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
  proxy_set_header CF-Connecting-IP "";   # 不经 Cloudflare 时清掉客户端自带的值
  proxy_set_header X-Real-IP $remote_addr;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_http_version 1.1;
  proxy_buffering off;          # /api/rooms/:code/events 是 SSE 长连接
  proxy_read_timeout 1h;
}
```

**务必启用 HTTPS。** 玩家令牌放在 `X-Player-Token` 请求头里传输，不会出现在 URL 和访问日志里。

### 方式 B：Docker

```bash
docker build -t midnight-town .
docker run -d --name midnight-town -p 3000:3000 \
  -v midnight-data:/data --env-file .env midnight-town
```

镜像默认 `DATA_DIR=/data`、`CLOUD_BRIDGE=0`，以非 root 用户（`node`，uid 1000）运行，并带 `HEALTHCHECK`（每 30 秒请求一次 `/health`）。

- 用命名卷（如上 `midnight-data`）时无需额外操作：镜像里的 `/data` 已属于 `node` 用户。
- 改用宿主机目录挂载（`-v /srv/midnight:/data`）时，先 `chown 1000:1000 /srv/midnight`，否则启动会报"DATA_DIR 不可写"。
- `--env-file .env` 里不要设置 `DATA_DIR`（`.env.example` 里默认是注释掉的），否则会覆盖镜像的 `/data`。

### 部署建议

| 配置 | 建议值 | 原因 |
|---|---|---|
| `CLOUD_BRIDGE` | `0`（默认） | 公网网站人人可直连，不需要公共 MQTT 中转。开启后命令虽然加密、快照有签名，但房间号仍会出现在公共主题上，知道房间号的陌生人可以加入空位。开启时必须同时设置 `CLOUD_NAMESPACE` |
| `CLOUD_NAMESPACE` | 每个部署使用独立的值 | 只允许 4–32 位英文字母、数字、下划线或连字符。缺失或不合法时给出警告并关闭云桥，HTTP 服务仍可使用 |
| `TRUST_PROXY` | 在反向代理后面时为 `1` | 否则所有人共享代理的 IP。开启后依次取 `CF-Connecting-IP` → `X-Real-IP` → `X-Forwarded-For` 第一段（非法值跳过）；只在服务端不直接暴露公网时开启，并让反代覆盖这些头 |
| `ADMIN_PASSWORD` | 32 位以上随机串 | 开启统计与记录下载接口（旧名 `ADMIN_TOKEN` 仍可用） |
| `CORS_ORIGIN` | 你的域名 | 只给自己的网站用时收紧 |
| `ENABLE_PRESETS` | 不设（关闭） | `IMP001` 这类测试房间号会锁定身份，只在开发演示时打开 |
| `LLM_DAILY_LIMIT` / `LLM_ROOM_CODE` | 按预算设置 | 见下文"费用护栏" |

### 内置防护

- **房主**：房主在场时其他人不能接管房主；对局中途接手的房主（包括房主离开后自动移交）终局前不能入座说书人席。
- **限流**按"令牌 + IP"计（同一校园网/NAT 后的多名玩家互不影响）：创建房间 6 次/分钟，房间操作 240 次/分钟，读取 600 次/分钟；另有宽松的单 IP 总上限（创建 30 次/分钟、全部接口 6000 次/分钟、SSE 同时 60 个）。令牌只认 `X-Player-Token` 请求头（没有请求头时才用请求体里的 `playerToken`），限流与执行操作用的是同一个令牌。
- **管理口令**只认 `Authorization: Bearer` 头，常量时间比较；同一 IP 连续错 5 次锁 10 分钟。
- **大模型解锁码**按房间累计错误次数，HTTP 另按来源 IP 累计，云桥另按房主令牌累计。任一计数在最近 10 分钟内达到 5 次，就会暂停该房间或该来源的解锁。不同令牌的房主在不同云房间互不影响。令牌由客户端生成，更换令牌和房间会削弱跨房间限制，建议使用长随机解锁码。云桥建房仍有全站每分钟 30 次的上限。
- **令牌不进 URL**：`/api/` 下带 `token`、`key`、`auth`、`pass`、`secret` 这类参数的请求直接返回 400。
- **请求体**必须是 JSON 对象（格式错误、`null`、数组、数字都返回 400，超过 64 KB 返回 413）；房间接口只接受 `GET` / `POST`，推送流只接受 `GET`，其他方法返回 405。
- **SSE**：响应头 `Cache-Control: no-cache, no-transform`、`X-Accel-Buffering: no`，每 25 秒一次 `: ping` 注释心跳；前端 60 秒收不到任何字节就断开重连（指数退避 1–15 秒），重连后第一帧是完整快照。
- **数据目录**：`DATA_DIR` 不可写时启动即失败，并报出当前进程 uid。
- 房间总数上限 `MAX_ROOMS`（默认 2000）。服务端每分钟及合并写盘时清理超过 24 小时无活动的房间，同时关闭该房间的 SSE 连接、停止计时、退订云命令并清除本机的快照重发缓存。
- 房间、玩家档案和大模型额度分别按变更合并保存。正常退出时先等待在途写入，再同步保存剩余变更。玩家档案最多保留最近更新的 20,000 份，旧档案缺少时间戳时按文件顺序淘汰较早的条目。月度对局记录不受此上限影响。
- SSE 客户端读取过慢时只补发最新视图，待发送数据超过 512 KiB 时断开，重连后重新获取完整视图。
- 数据文件先写临时文件再改名，进程中途被杀不会留下损坏的 JSON。
- 静态文件只开放 `dist/`、根目录的五个门面模块（`core.mjs` `knowledge.mjs` `storyteller.mjs` `engine.mjs` `cloud.mjs`）以及 `core/` `rules/` `ai/` `editions/` 下的 `.mjs`；`server.mjs`、`llm.mjs`、`records.mjs`、`scripts/`、`test/`、`.data/` 不对外。
- 启动前检查配置：`PORT` 非法、`ADMIN_PASSWORD` 仍是示例里的占位文字时拒绝启动；口令过短、`LLM_MODE` / `LLM_PROVIDER` 无法识别、设置了密钥但大模型未启用等情况给出警告。
- 页面带 CSP、`nosniff`、`no-referrer` 响应头。单文件版没有响应头，用 `<meta>` 内嵌 CSP：脚本按 SHA-256 摘要只放行打包进去的那一段，被注入页面的内联事件（`onerror=` 等）不会执行。
- 昵称清洗：去掉控制字符、「」与尖括号，避免伪造日志格式或注入提示词。

### 跨网云同步（单文件版 / 连不上服务端时）

- 每个房间由房主（浏览器或服务端）生成两对密钥：ECDH 用来接收加密命令，ECDSA 用来给房间快照签名。私钥只留在房主一侧。
- 快照的公开部分只有公开信息。每个座位的身份、私密信息、私聊、夜间是否完成都放在按该座位令牌加密的包里，所有座位的包补齐到相同长度，旁听者无法从"谁多收了一条信息""谁的包更大"认出邪恶阵营。日志编号是随机串，不能从编号间隔推断别人收到了几条信息。
- 玩家的命令（含令牌）用房主公钥加密后才发到公共主题；每条命令带一次性编号与时间戳，两分钟后失效，重复的编号只执行一次。客户端只把命令加密给验签通过、且与已信任指纹一致的快照里的公钥。
- 快照里每个人的身份与私密信息按各自令牌派生的密钥加密，签名无效的快照直接拒收。传输层不按 `updatedAt` 丢包：伪造一帧时间戳极大的快照既不能让之后的真快照被丢掉，也骗不到令牌。
- 签名只说明快照出自房主。解码时把数字、座位号、角色键等字段收敛成引擎会产生的类型，页面渲染时再转义，房主本人也无法借快照往别人的页面里塞 HTML。
- 客户端第一次见到某房间时记下房主公钥指纹，之后指纹不符的快照一律拒收。邀请链接带 `#h=指纹`（`#` 后的内容不会发给任何服务器），朋友从第一次连接起就只信任这把钥匙。
- 服务端开着云桥时必须设置 `CLOUD_NAMESPACE`，所有主题都放在 `mt_botc_ns/<命名空间>/` 下，不同部署互不干扰。服务端每分钟在该命名空间公布一次自己的公钥（带签名与时间戳）；带 `?ns=<命名空间>` 打开的单文件版用它加密"创建房间"命令，房间就由服务端托管（房主关掉浏览器也不会消失）。未签名、被篡改、超过 5 分钟或时间戳比本机快 1 分钟以上的公钥一律忽略。服务端启动时打印自己的签名公钥指纹，链接再加 `#s=<指纹>` 后只信任这台服务端。不带 `?ns=` 时，单文件版只用浏览器自己当房主。
- 单文件版探测服务端：直接打开本地文件时探测 `http://localhost:3000`，静态托管时只探测同源的 `./api`，带 `?ns=` 时不探测、直接走云桥。

### 统一夜晚时长

`NIGHT_MIN_MS`：夜晚结算至少持续多少毫秒（另加最多 4 秒随机）。大模型代为裁定时默认 8000，否则默认 0。作用是让"天亮得快慢"不泄露夜里是否出现了分歧裁定。

---

## 二、大模型 API

### 接入方式

兼容任何 OpenAI 风格的 `/chat/completions` 接口。内置预设：

| `LLM_PROVIDER` | 接口地址 | 默认模型 |
|---|---|---|
| `deepseek` | https://api.deepseek.com/v1 | deepseek-chat |
| `qwen` | https://dashscope.aliyuncs.com/compatible-mode/v1 | qwen-plus |
| `moonshot` | https://api.moonshot.cn/v1 | moonshot-v1-8k |
| `zhipu` | https://open.bigmodel.cn/api/paas/v4 | glm-4-flash |
| `openai` | https://api.openai.com/v1 | gpt-4o-mini |

也可以不写 `LLM_PROVIDER`，直接设置 `LLM_BASE_URL` 与 `LLM_MODEL`。密钥只存在服务器环境变量里，从不下发到浏览器。浏览器房主模式和单文件版没有大模型功能。

### 用途

| 用途 | 开关 | 大模型能看到什么 | 大模型能决定什么 |
|---|---|---|---|
| 裁定顾问 | `LLM_MODE=advise`（默认） | 魔典（座位号 + 角色）、伪装、掩护世界、已发信息、公开事件、统计估算、本次候选 | 只给真人说书人一条建议（控制台显示"🤖 大模型建议"，可一键采纳） |
| 代为裁定 | `LLM_MODE=decide` | 同上，但**不给胜率数字**，候选只给与统计最优项胜率相差 5 个百分点以内的 2–5 个 | 没有真人说书人时代为裁定；有真人说书人时退化为建议 |
| 造谣者自由声明（黯月初升） | `LLM_MODE=decide` 且无真人说书人 | 昵称替换为座位号的声明及翻译所需的剧本信息 | 只翻译一条结构化陈述，规则引擎校验并判断真假。超时、格式错误或预算耗尽时，私下提醒造谣者并保留当天机会。 |
| 艺术家自由提问（梦殒春宵） | `LLM_MODE=decide`，且没有真人说书人 | **只有问题本身**（昵称已换成座位号）、人数、剧本角色表；不给魔典 | 只把问题翻译成一条结构化陈述，真假由规则引擎按魔典求值（健康时必为真、涡流时必为假）。翻译失败或超时不消耗能力。每局同一座位累计退回三次后改用结构化提问，真人说书人仍可直接判断自由提问 |
| 博学者的陈述（梦殒春宵） | `LLM_MODE=decide`，且没有真人说书人 | 魔典（座位号 + 角色 + 阵营 + 醉/毒）、已发信息与公开事件 | 提几条候选陈述；规则引擎校验、组合成"一真一假"（涡流时两条都假），统计模型照常打分。失败时只用随机生成的候选 |
| 黎明旁白 | `LLM_NARRATION=1` | **只有公开信息**：第几天、几号死了、昨天处决了几号 | 一段不超过 60 字的氛围旁白，所有人可见 |
| 终局讲述 | `LLM_SUMMARY=1`（默认开） | 终局后已公开的全员身份与时间线 | 复盘弹窗里的一段故事 |

**所有提示词里都没有玩家昵称**，只用座位号。

梦殒春宵白天的私下回复（博学者、艺术家）固定在请求后 4–8 秒的窗口末尾发出：大模型任务只能用窗口的前 60%，代为裁定的选择早到了先保存、到点再发，迟到了按统计推荐回复。回复快慢因此不说明这条信息有没有分歧、有没有用到大模型。

### 为什么大模型不直接决定一切

- **合法性**：候选全部由规则引擎生成，健康清醒的玩家只会得到真信息。大模型只能"选"；返回不存在的 key 会被拒绝。
- **平衡**：统计模型能算出每个选项之后的胜率，大模型做不到。所以代为裁定时只让它在胜率已经接近的几个选项里挑，并且不给它胜率数字，让它专注统计模型看不到的东西：信息是否自然、是否与之前的信息自洽、是否让某位玩家整局无事可做、是否有戏剧性。
- **可用性**：排队、发送和降级重试共用超时时限（默认 8 秒），白天的任务还受各自截止时刻限制。最多排队 32 个请求，剩余时间不超过 150 毫秒时不再发送。每晚总预算默认 25 秒。队满、超时、报错、预算用完时退回统计推荐或模板。仅当接口返回 400 且提示 `response_format` 或 `json_object` 时，才去掉格式要求重试一次。
- **记录**：每次裁定都记下大模型建议了什么、是否被采纳，复盘和对局记录里都能看到。

### 费用护栏

| 变量 | 默认 | 作用 |
|---|---|---|
| `LLM_DAILY_LIMIT` | 2000 | 每天最多发送多少次（0 = 不限）。降级重试单独计次，排队未发送不计次。用完后当天自动退回统计推荐 |
| `LLM_ROOM_CODE` | 不设 | 设置后，只有房主输入过这个解锁码的房间才用大模型。建议使用至少 16 个字符的随机串，短于 16 个字符时启动会警告 |
| `LLM_MIN_HUMANS` | 4 | 没设解锁码时，房间里至少要有这么多名真人（含真人说书人）才启用，防止单人反复开局刷接口。输入过解锁码的房间不受此限 |

管理接口 `/api/admin/stats` 会返回当天已用次数。

### 隐私提醒

`advise` / `decide` 模式会把当局魔典（几号是什么身份）发给大模型服务商。不含昵称和任何个人信息，但请知悉。黎明旁白只发送公开信息。

### 费用参考

一局 7–10 人约 5–15 次裁定请求，每次约 1.5–3k tokens 输入、100 tokens 输出。以 deepseek-chat 计，一局约几分钱人民币。

---

## 三、HTTP 接口一览

| 方法与路径 | 说明 |
|---|---|
| `GET /health`、`GET /api/health` | 健康检查（不计入限流）：房间数、是否接入大模型、云桥是否启用（`cloudBridge`）、当前是否已连接至少一个 MQTT 服务器（`cloudConnected`） |
| `POST /api/rooms` | 创建房间 `{ name, seatCount, fillBots, customCode, profileId }` |
| `GET /api/rooms/:code` | 按令牌视角获取房间（请求头 `X-Player-Token`） |
| `GET /api/rooms/:code/events` | SSE 实时推送，令牌同样放在 `X-Player-Token` 头里（浏览器端用 `fetch` 读取流，因为 `EventSource` 不能带请求头） |
| `POST /api/rooms/:code` | 执行操作 `{ action, ... }`，动作列表见 `rules/actions.mjs` 的 `applyAction` |
| `GET /api/admin/stats` | 对局统计与大模型用量（`Authorization: Bearer <ADMIN_PASSWORD>`） |
| `GET /api/admin/records` | 按月份顺序流式下载全部对局记录 JSONL |

### 第三个剧本《黯月初升》

沿用 `POST /api/rooms/:code` 和 `X-Player-Token`。无需增加环境变量。以下请求的座位从 0 开始编号。

| 时机 | 请求体示例 | 结果 |
|---|---|---|
| 房主在大厅切换剧本 | `{"action":"set_edition","edition":"bmr"}` | 切换至黯月初升 |
| 存活玩家在讨论阶段提名 | `{"action":"nominate","targetSeat":2}` | 允许对死亡座位发起提名 |
| 存活玩家发表公开声明 | `{"action":"declare_public","statement":{"k":"align_is","seat":2,"align":"evil"}}` | 每人每天可计入一次。允许自由声明时可用 `text` 代替 `statement` |
| 月之子得知死亡 | `{"action":"day_ability","ability":"moonchild","targetSeat":1}` | 30 秒内公开选择其他存活玩家，超时自动选择。黄昏处决后可在夜间结算前提交 |
| 真人说书人使用修补匠工具 | `{"action":"st_tool","tool":"tinker_kill","seat":3}` | 检查座位、存活及健康状态，按能力处理免死与胜负 |
| 预设和平主义者 | `{"action":"st_config","rulings":{"pacifist":"ai"}}` | `ai` 交给 AI，`yes` 保护善良玩家，`no` 照常结算 |

客户端根据本人视图的 `freeDeclaration` 和 `moonchild.deadline` 显示操作。真人说书人在场时可直接判定自由声明。部署前运行 `node scripts/golden.mjs check --edition bmr` 和 `node scripts/e2e.mjs --only bmr`。

### 通用动作

- 房间：`join`、`leave`、`claim_seat`、`claim_storyteller`（申请说书人席，重复申请保持原状；本人传 `{ "leave": true }` 才离席）、`claim_host`、`set_seat_count`、`ready`、`toggle_bots`、`start`、`join_request`（房主批准/拒绝中途接管：`{ requestId, seat, approve }`）。
- 说书人：`st_config`（`mode` / `intensity` / `rulings` / `pause` / `seating` / `rotation`）、`st_setup`（`regen` / `update` / `confirm`）、`st_decide`（选项 key 或自定义文本）、`st_auto`（本夜剩余采纳 AI）、`st_tool`（`info` / `kill` / `revive` / `poison` / `role` / `skip_night` / `end`）。
- 服务端房主用 `llm_unlock` 解锁大模型。HTTP 请求体用 `code` 传解锁码。云桥加密命令中的 `code` 是房间号，解锁码单独放在 `unlockCode`。
- 终局问卷：`feedback`（`suspense` / `agency` / `natural` / `shared` 0…2，`fun` 1…5，`balance` -2…2，可分题提交）。

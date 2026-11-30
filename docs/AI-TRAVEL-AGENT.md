# AI 旅行智能体 · 技术说明

> 2026 飞猪 AI 旅行创新大赛 · 参赛作品「素旅记 · 旅行智能体」
>
> 这份文档写给三类人：想读懂代码的、想在自己机器上跑起来的、想做评审核对行为的。
> 上台演示的口径另见 `DEMO-SCRIPT.md`。文中凡写「已验证」的都有可重复的命令，凡写「未验证」的都是如实声明。

## 1. 它解决什么

市面上的旅行 AI 是一个聊天框：你问，它答，答完就散。人在旅途里真正需要智能体的时刻，聊天框帮不上忙——
站在一座看不懂的建筑前、到了地方才发现附近有更值得去的地方、回程后照片再也不会被打开。

素旅记把「旅行手账」变成一个跟着走完一趟旅程的智能体，三个时刻各管一件事：

| 时刻 | 人在做什么 | 智能体做什么 | 入口 |
|------|-----------|-------------|------|
| 行前 | 还没想好去哪、怎么去 | 一句话说出想法 → 解析成表单 → 按兴趣检索真实的景点 / 酒店 / 机票 / 高铁 → 排成主题路线 → 一键加进行程 | 首页「计划下一次旅行」、探索页 |
| 行中 | 人已经在现场 | 抬眼看看：以当前位置为圆心查附近，算出多远、在哪个方向；拍一张或直接点名，听这一处的故事；旅伴按行程主动提醒 | 首页「抬眼看看」、行程「今天」 |
| 行后 | 回看这趟的照片 | 讲解贴进手账，成册导出时带讲解注脚 | 讲解页「贴进手账」 |

一句话：**镜头是入口，地点是线索，飞猪是落点。** 讲解负责让人看懂，探索和附近负责让人有下一步。

## 2. 与大赛命题的对应

### 2.1 命题「AI 私人讲解员」

| 命题原文要点 | 本作品的实现 | 代码位置 |
|-------------|-------------|---------|
| 拍一张照，听懂一段历史 | 照片经浏览器压缩后交给视觉模型，返回结构化讲解；Live / 连拍可带最多 3 帧一起判断 | `POST /guide`、`web/guide_service.py` |
| 按年龄、兴趣、语言和时间个性化 | 儿童版 / 专业版 / 故事版三版同出；「按你来讲」可选 4 种语言、6 种侧重、3 档详略（速览 / 适中 / 细讲） | `GUIDE_LANGS` / `GUIDE_FOCUS` / `GUIDE_DEPTH_LABELS` |
| 多语言 | 简体中文、English、日本語、한국어。正文与建议追问用目标语言，地名保留中文（还要拿去检索），朗读时切换对应语音 | `_lang_rule`、`_followup_system`、`SPEECH_LANG` |
| 语音对话与连续追问 | 浏览器语音合成朗读；建议追问一键发送；文字或语音提问（浏览器支持语音识别时显示麦克风）；多轮带上下文 | `POST /guide/followup`、`web/ai-guide.js` |
| 明确区分史实与传说、标注资料来源 | 史实与传说分开输出；来源只接受白名单；核实不了的写「来源待核实」；没收录的地点明确说「暂未收录」，不现编 | `_normalize_guide`、`SOURCE_POLICY` |

### 2.2 命题「目的地探索」

一句话问它（「下周五从武汉去杭州两天，想逛博物馆和小众街区」）→ 解析成城市 / 日期 / 出发地 / 兴趣 →
逐个兴趣检索飞猪 → 景点、酒店、机票、高铁 → 排成 1–3 天路线 → 加入行程。兴趣主题共 10 个，
覆盖命题列出的建筑、动漫、夜游、非遗。

### 2.3 评审鼓励的三个前沿方向

| 方向 | 落点 |
|------|------|
| 多模态 | 识图讲解；Live 多帧理解；不拍照也能「对着讲」（按地点名讲解） |
| 主动服务 | 行程进入「今天」后，旅伴按时间和地点主动开口：该出发了、下一站还没订、到某地可以听讲解 |
| 空间感知 | 附近检索把飞猪 POI 与行程地点换算成「多远、在哪个方向」；没传城市时用坐标反查城市 |

## 3. 架构

```
浏览器（原生 JS + CSS，无构建步骤）
  index.html · app.js · ai-guide.js · ai-explore.js · nearby.js · trip-center.js · companion.js
        │  同源 /api/ai/*
        ▼
静态服务 web/server.py  ── 透传 ──►  FastAPI  web/ai_service.py（校验 / 限流 / 超时 / 错误映射）
                                           │
                 ┌─────────────────────────┼──────────────────────────┐
          guide_service.py          explore_service.py          nearby_service.py
          讲解 · 追问 · 一句话解析     检索 · 编排 · 降级            距离 · 方位 · 城市
                 │                         │                          │
          providers/                 flyai_client.py ────────────────┘
   百炼 / 方舟 / MoMA / Ollama              │
                                     FlyAI CLI（飞猪 AI 开放平台，Node 子进程）
```

单向依赖，每层只做一件事：

| 层 | 模块 | 职责 |
|----|------|------|
| 配置 | `web/ai_config.py` | 唯一读取环境变量的入口：通道选择、模型名、超时、条数上限、限流、兴趣词表与检索策略、FlyAI 路径与缓存时长。其它模块不碰环境变量 |
| 提供者 | `web/providers/` | 只做模型 HTTP 调用，无 prompt、无业务词表 |
| 领域服务 | `guide_service.py`、`explore_service.py`、`nearby_service.py`、`flyai_client.py` | 提示词与结构归一化、来源策略、检索编排与降级、空间计算、飞猪子进程调用与缓存 |
| HTTP | `web/ai_service.py` | 读请求体、校验、调用服务、统一错误体与 `requestId` |
| 代理与静态 | `web/server.py` | 静态资源、`/api/ai/*` 透传、同源校验；后端源码与目录列表不对外返回 |
| 前端 | `ai-*.js`、`nearby.js` 等 | 依赖显式注入，模块内不读全局；兴趣选项与讲解口径只来自 `/health`，取不到就不渲染，**不回退到前端硬编码** |

后端是否已升级由 `/health.features` 告诉前端：旧版实例没有某项能力时，对应入口自动隐藏，而不是点下去报错。

## 4. 运行

- Python 3.10+
- Node.js 18+（运行飞猪 CLI；没有它则探索与附近不可用，讲解与手账不受影响）

```bash
python -m pip install -r requirements.txt
cd tools && npm install && cd ..        # 飞猪 CLI（@fly-ai/flyai-cli）与浏览器探针依赖

export FLYAI_API_KEY="<飞猪开放平台的 Key>"
export DASHSCOPE_API_KEY="<阿里云百炼的 Key>"
python tools/dev_demo.py                # 打开 http://127.0.0.1:4173
```

Windows PowerShell：

```powershell
python -m pip install -r requirements.txt
Push-Location tools; npm install; Pop-Location

$env:FLYAI_API_KEY = "<飞猪开放平台的 Key>"
$env:DASHSCOPE_API_KEY = "<阿里云百炼的 Key>"
python tools\dev_demo.py
```

也可以走一键脚本：`./install.ps1` / `./install.sh`（建虚拟环境、装依赖、跑契约测试），再 `./run_demo.ps1` / `./run_demo.sh`。

`tools/dev_demo.py` 在同一控制台拉起两个子进程，Ctrl+C 一并结束：

| 进程 | 端口 | 说明 |
|------|------|------|
| 静态服务 + `/api/ai/*` 代理 | 4173 | `web/server.py` |
| AI 服务 | 4180 | `uvicorn web.ai_service:app` |

**关于飞猪密钥**：飞猪 CLI 取密钥的顺序是环境变量 `FLYAI_API_KEY` → 本地保存的配置 → npm 包内置的默认凭证。
不配密钥也能查，但走的是包自带的公共默认凭证（额度共享）。正式使用请到 <https://flyai.open.fliggy.com/> 申请自己的 Key。
密钥只放在环境变量里，不要写进任何文件。

## 5. 环境变量

`AI_PROVIDER` 决定模型通道：

1. `auto`（缺省）：有 `DASHSCOPE_API_KEY` 用百炼；否则有 `ARK_KEY` 用方舟；否则有 `MOMA_API_KEY` 用 MoMA；都没有则不启用。`auto` 不会自动选本机 Ollama。
2. 显式 `dashscope` / `ark` / `moma` 但缺对应密钥 → 不启用，`providerReason = missing_key:<name>`。
3. 显式 `ollama` → 本机 OpenAI 兼容接口，不需要云端密钥，用于离线演示。
4. 显式 `none` → 不启用模型。

通道在启动时决定，不按请求重试，也不会在百炼失败后自动切到别家。

| 变量 | 默认值 | 作用 |
|------|--------|------|
| `AI_PROVIDER` | `auto` | `auto` / `dashscope` / `ark` / `moma` / `ollama` / `none` |
| `DASHSCOPE_API_KEY` | 空 | 阿里云百炼密钥，只在服务端读取 |
| `DASHSCOPE_VISION_MODEL` | `deepseek-v4.1-flash` | 百炼识图讲解模型（DeepSeek V4.1 Flash） |
| `DASHSCOPE_TEXT_MODEL` | `deepseek-v4.1-flash` | 百炼追问、一句话解析与路线编排模型 |
| `DASHSCOPE_BASE` | `https://dashscope.aliyuncs.com/compatible-mode/v1` | 百炼 OpenAI 兼容接入点 |
| `FLYAI_API_KEY` | 空 | 飞猪开放平台密钥，由飞猪 CLI 读取 |
| `FLYAI_BUNDLE` | 自动定位 | 飞猪 CLI 单文件包路径；默认先找仓库自带副本，再找 `tools/node_modules` 里的 npm 包 |
| `ARK_KEY` / `MOMA_API_KEY` | 空 | 备用通道密钥 |
| `AI_SERVICE_URL` | `http://127.0.0.1:4180` | 代理转发的上游 AI 服务地址 |
| `AI_PROXY_TOKEN` | 空 | 非回环访问 `/api/ai/*` 时要求的 Bearer 令牌 |
| `HOST` / `PORT` / `AI_PORT` | `127.0.0.1` / `4173` / `4180` | 监听参数 |

其余可调项（模型与飞猪超时、各类结果条数、每天站点数、限流窗口与次数、请求体与图片大小上限、附近检索半径、
缓存时长）全部在 `web/ai_config.py` 的 `load_config()` 里集中定义。

DeepSeek V4.1 Flash 默认带思考链，思考 token 会占用 `max_tokens`；`web/providers/dashscope.py` 在视觉与文本都走
DeepSeek 时发送 `thinking: {"type": "disabled"}`，避免短请求被思考链吃满、`content` 返回空。该字段只在两个模型名
都以 `deepseek` 开头时发送，改回 Qwen 不会带未知参数。

## 6. 接口

全部经静态服务同源代理，前缀 `/api/ai`。请求与响应都是 JSON。

| 端点 | 请求字段 | 返回 |
|------|---------|------|
| `GET /api/ai/health` | — | `provider`、`providerRequested`、`providerReason`、`configured`、`flyai`、`visionModel`、`textModel`、`interests`、`maxInterests`、`features`、`guideProfile` |
| `POST /api/ai/guide` | `image`（data URL，JPEG / PNG / WebP）；可选 `frames`（最多 3 张）、`city`、`place`、`lang`、`focus`、`depth` | `guide` |
| `POST /api/ai/guide/place` | `name`（≤ 40 字）；可选 `city`、`province` 与讲解口径三字段 | `guide` |
| `POST /api/ai/guide/followup` | `guide`（上一段讲解）、`question`、可选 `history`（`role` + `content` 数组） | `answer`、`facts`、`legends`、`sources` |
| `POST /api/ai/explore/parse` | `text` | `form`（城市 / 日期 / 出发地 / 兴趣…）、`by`（`model` 或 `rule`） |
| `POST /api/ai/explore` | `city`；可选 `startDate`、`endDate`、`origin`、`interests`（≤ 3）、`maxPrice`、`notes` | `pois`、`hotels`、`flights`、`trains`、`plan`、`planner`、`degraded`、`fetchedAt` |
| `POST /api/ai/nearby` | `lat`、`lng`；可选 `city`、`radius`、`candidates`（行程里的地点） | `items`（按距离升序，带方位）、`far`、`radius`、`center`、`city`、`source`、`degraded` |
| `POST /api/ai/search` | `query` | `text`、`query` |

讲解口径的可选值以 `/health.guideProfile` 为准：语言 `zh` / `en` / `ja` / `ko`；侧重建筑、历史、艺术、传说故事、亲子、美食（留空为自动）；
详略 `brief`（速览）/ 留空（适中）/ `full`（细讲）。不在名单里的值一律回到默认，原始字符串不会进入提示词。

`guide` 的结构：

```
title          标题
place          { name, city, province, country }
summary        概述
confidence     识别置信度（0–1）
facts[]        史实，每条 { text, source }
legends[]      传说，每条 { text, source }
versions       { child, pro, story }  三种讲法的正文
questions[]    建议追问
spoken         用于朗读的短稿
lang / focus / depth   这段讲解按什么口径讲的
```

统一错误体 `{"ok": false, "error": {"code": "...", "message": "..."}, "requestId": "r-..."}`。

| 错误码 | 状态码 | 含义 |
|--------|-------|------|
| `ai_not_configured` | 503 | 没有可用的模型通道 |
| `ai_upstream_error` | 502 | 模型服务报错 |
| `ai_timeout` | 504 | 模型超时 |
| `ai_invalid_json` / `ai_empty_content` | 422 / 502 | 模型返回无法使用 |
| `ai_place_unknown` | 404 | 这个地点没有讲解（按地点讲解时） |
| `flyai_unavailable` / `flyai_timeout` | 502 / 504 | 飞猪数据不可用 |
| `bad_request` / `payload_too_large` / `rate_limited` | 400 / 413 / 429 | 参数、体积、频率 |

## 7. 数据来源与可信度

- **可订数据**：景点、酒店、机票、高铁全部通过 FlyAI（飞猪 AI 开放平台）实时检索，结果带飞猪跳转链接、
  来源标注与查询时间。飞猪不可用时返回错误码，**不返回假数据**。
- **讲解内容**：由当前模型通道生成，要求按 JSON 输出，服务端做结构校验。来源只接受白名单（维基百科、百度百科、
  官方文旅、博物馆官网、飞猪旅行），核实不了的标「未标注」并清空链接，不编造来源名。
- **路线编排**：模型可用时由模型把已检索到的景点串成主题路线；否则用确定性规则编排。两种情况都只用真实检索到的景点，不发明地点，并在 `planner` 字段里写明是谁排的。
- **一句话解析**：模型解析失败或不可用时用规则解析（认得城市、周几、具体日期、中文天数、住几晚等），`by` 字段写明 `model` 还是 `rule`。

## 8. 降级行为

每一种「不完美」都在响应里有对应的标记，界面上如实说明，不假装正常。

| 情况 | 行为 | 标记 |
|------|------|------|
| 没有模型通道 | 讲解 / 追问返回 503，界面提示并给出演示数据入口；探索改走规则解析与规则编排 | `by = rule`、`planner = rule`、`degraded` 含 `ai_not_configured` |
| 模型服务报错 | 讲解返回 502；探索改走规则 | `degraded` 含 `ai_upstream_error` |
| 没填日期 | 不查酒店、机票、高铁 | `hotels:no-date` 等 |
| 没填出发地 | 不查机票、高铁 | `flights:no-date` 等 |
| 某一路检索失败 | 这一路留空，其余照常 | `hotels:unavailable`、`poi:<兴趣>` 等 |
| 飞猪不可用 | 探索返回 502；附近检索退回行程里的地点 | `degraded` 含 `poi:unavailable` |
| 定位不在任何已知城市 | 照常按坐标查附近，只是报不出城市名 | `degraded` 含 `nearby:no-city` |
| 附近半径内没有结果 | 给出最近的几处兜底 | `far` 非空 |
| 浏览器不支持语音识别 | 不显示麦克风，文字提问照常 | — |
| 后端是旧版、没有某项能力 | 对应入口隐藏 | `/health.features` |

手账、行程、记账、成册导出都在本地完成，不依赖 AI，也不依赖网络。

## 9. 隐私边界

- 送去识别的照片只在浏览器内存里压缩后以 data URL 发给当前模型通道，**不落盘、不写入本地存储**、不写服务端日志。
- 手账本身的数据存在浏览器本地：文字与结构化数据在 `localStorage`，贴进手账的照片与视频在 IndexedDB，都不上传。
  只有用户主动注册登录并使用账号同步时，数据快照才会发到同步服务。
- 服务端日志只记请求类型、`requestId`、耗时与状态码，不记请求体与密钥。
- 模型与飞猪密钥只由服务端从环境变量读取，源码、前端与日志里都不出现。
- 飞猪 CLI 会随每个请求上报粗粒度设备信息（平台、架构、CPU 核数、随机生成的设备标识等）用于风控，
  不含主机名、系统用户名与主目录；细节见其包内 README 的「隐私与请求头」一节。
- 定位由用户触发时才向浏览器申请，坐标只用于当次附近检索，讲解记录里只留省市区与地点名，不留坐标。
- 请求防护：`/api/ai/*` 同源校验；代理与 AI 服务各自限流；请求体与图片大小有上限。
- 静态服务不返回后端源码、缓存目录与目录列表，响应带 `X-Content-Type-Options: nosniff`。
- 演示服务默认只监听回环地址。要开放远程访问须配置 `AI_PROXY_TOKEN`，并自行补齐 HTTPS、用户鉴权与配额——
  **当前实现不是公网生产服务**。

## 10. 验证状态（2026-11-28）

以下均可重复执行。

| 项 | 命令 | 结果 |
|----|------|------|
| 后端契约测试 | `python -m pytest tools/test_ai_service.py tools/test_travel_agent.py tools/test_flyai_cache.py tools/test_flyai_bundle.py tools/test_explore_ranking.py tools/test_shared_trip.py tools/test_proxy_security.py tools/test_sync_policy.py -q` | 181 passed |
| 浏览器回归（日常档） | 服务启动后 `python tools/gate.py --web` | 15 / 15 |
| AI 旅行智能体全链路探针 | `node tools/webprobe/ai_travel_agent.cjs` | 104 / 104。接口用替身，不依赖模型密钥，覆盖行前 / 行中 / 行后与讲解口径 |
| 真实飞猪检索 | `node tools/webprobe/ai_live_demo.cjs` | 杭州、武汉实跑：景点 12 条、高铁 4 条、酒店 6 条，均为飞猪真实数据 |

契约测试不触网，证明的是接口契约与降级逻辑；浏览器探针证明的是界面与链路。两者都**不等于**真实模型的输出质量。

**已用真实模型验证**（早期版本，本地 Ollama 两阶段通道）：识图讲解、追问、模型路线编排（`planner = model`）。
**已用真实飞猪验证**：探索、附近检索、一句话解析的规则兜底，以及模型通道停机时的完整降级路径（当时即为此状态，`degraded = ai_upstream_error`）。

**未验证，如实声明**：

- 非中文讲解（英 / 日 / 韩）的质量未用真实模型评估。
- 真机上的语音识别与语音合成效果（探针用的是替身接口）。
- 公网部署形态与真实移动设备的兼容性。

**2026-11-30 百炼实跑补充**：

- `AI_PROVIDER=dashscope`，视觉与文本均使用 `deepseek-v4.1-flash`；文本解析、按地点讲解、图片讲解三条应用层链路均返回 HTTP 200。
- DeepSeek V4.1 Flash 的视觉请求在关闭思考链后能稳定返回结构化 JSON；未关闭时 300 token 会被 `reasoning_content` 占满，`content` 为空。该参数已写入 `web/providers/dashscope.py`。
- 早期 `qwen-vl-max-latest` 在当前账号的兼容通道返回 403 `access_denied`，该结果保留在 [`docs/bailian-evidence/00-视觉-qwen-vl-max-latest-403.json`](bailian-evidence/00-视觉-qwen-vl-max-latest-403.json)，作为选型过程；最终默认模型不是它。
- 实跑证据见 [`docs/bailian-evidence/README.md`](bailian-evidence/README.md)：包含 DeepSeek 文本/视觉、应用层、健康检查与输入图；不含 Key、Cookie 或控制台截图。

## 11. 已知限制

- 飞猪开放平台目前只开放检索，没有下单接口。「去飞猪预订」是带参跳转，回到应用里只记「待预订 / 已预订」，不假装支付成功。
- 讲解内容来自模型，可能出错。应用的做法是把史实与传说分开、标注来源、允许用户改地点后重讲，而不是宣称自己准确。
- `default-src 'self'` 级别的内容安全策略未启用：页面有内联事件，3D 查看器依赖 `new Function` 与 blob Worker，启用前需要改造前端。
- 仓库只收录随本作品维护的契约测试。账号注销、备份守卫等更早的套件不在本仓库范围内。


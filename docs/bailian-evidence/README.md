# 阿里云百炼实跑证据

> 测试时间：2026-11-30 12:21（北京时间，UTC+8）  
> 账号：`nick9494122073`（主账号）  
> 充值后可用额度：**¥1.29**（测试前为 ¥-4.71）  
> 接入点：`https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`  
> 本目录所有请求均由真实服务端发出，未使用 mock；**不包含 API Key**，请求头已省略。

## 1. 结论

| 链路 | 模型 | 结果 | 证据 |
|---|---|---|---|
| 视觉识图（原默认模型） | `qwen-vl-max-latest` | HTTP 403 `access_denied` | `00-视觉-qwen-vl-max-latest-403.json` |
| 一句话解析 | `qwen-plus-latest` | HTTP 200 | `01-文本-一句话解析.json` |
| 视觉识图（无地点线索） | `qwen3-vl-plus` | HTTP 200，但地点判断错误 | `02-视觉-无地点线索.json` |
| 视觉识图（带「贵阳·青岩古镇」线索） | `qwen3-vl-plus` | HTTP 200，地点正确 | `03-视觉-带地点线索.json` |
| 应用层·按地点讲解 | `qwen-plus-latest` | HTTP 200 | `04-应用-按地点讲解.json` |
| 应用层·图片讲解 | `qwen3-vl-plus` | HTTP 200 | `05-应用-图片讲解.json` |
| 本地服务健康检查 | — | HTTP 200，`configured=true` | `06-健康检查.json` |

`qwen-vl-max-latest` 在当前账号的兼容通道返回 HTTP 403 `access_denied`（原始响应见
`00-视觉-qwen-vl-max-latest-403.json`）；当前 `/models` 返回的视觉模型只有
`qwen3-vl-plus`、`qwen-vl-ocr` 及其日期版本，见 `07-可用视觉模型.txt`。因此产品默认视觉模型已改为
`qwen3-vl-plus`，并在 `docs/AI-TRAVEL-AGENT.md` 与测试中同步。

## 2. 关键输入输出

### 2.1 一句话解析

输入：

```text
今天日期：2026-11-30。下周六从武汉去杭州，带爸妈玩两天。
```

输出（节选）：

```json
{
  "city": "杭州",
  "start_date": "2026-12-05",
  "end_date": "2026-12-06",
  "origin": "武汉",
  "interests": ["文化古迹", "自然风光", "休闲放松"],
  "max_price": null,
  "notes": "同行人员为父母，需考虑交通便利性与行程节奏舒缓"
}
```

用量：`prompt_tokens=71`，`completion_tokens=96`，`total_tokens=167`。

### 2.2 视觉识图：无地点线索

输入图片：`input-qingyan-live.webp`（青岩古镇街景，1280×853）。

模型返回的地点：

```json
{
  "name": "徽派古街",
  "city": "未知",
  "province": "安徽省",
  "country": "中国"
}
```

置信度 `0.85`，但**地点判断错误**：原图是贵州贵阳青岩古镇，不是徽派古街。这是本次实测暴露出的真实模型局限，
材料里不把它写成正确案例。

### 2.3 视觉识图：带地点线索

在请求中给出「城市=贵阳，地点=青岩古镇」后，返回：

```json
{
  "title": "青岩古镇：明清军事卫所遗存与黔中古建典范",
  "place": {
    "name": "青岩古镇",
    "city": "贵阳市",
    "province": "贵州省",
    "country": "中国"
  },
  "confidence": 0.95
}
```

说明：用户在应用里可以补城市/地点后重讲；这也是产品现有交互「先识别，识别不对可改地点重讲」的设计依据。

### 2.4 应用层

- `POST http://127.0.0.1:4173/api/ai/guide/place`，输入 `{"name":"青岩古镇","city":"贵阳","province":"贵州","lang":"zh","focus":"历史"}`，返回 `ok=true`、`confidence=0.98`。
- `POST http://127.0.0.1:4173/api/ai/guide`，输入同一张图 + `city=贵阳`、`place=青岩古镇`、`focus=建筑`，返回 `ok=true`、`confidence=0.98`。

两条应用层响应均由本地服务经百炼真实调用产生，非前端静态演示数据。

## 3. 复现

```powershell
$env:AI_PROVIDER="dashscope"
$env:DASHSCOPE_API_KEY="<你的百炼 Key>"
python tools/dev_demo.py
```

启动后健康检查应返回：

```json
{
  "provider": "dashscope",
  "configured": true,
  "visionModel": "qwen3-vl-plus",
  "textModel": "qwen-plus-latest"
}
```

## 4. 说明

- 本目录只保留请求/响应与一张输入图，不含 Key、Cookie、账号登录态或控制台截图。
- 模型输出中的史实、来源链接未逐条人工核验；产品侧仍按「史实/传说分开 + 来源白名单 + 可改地点重讲」处理。
- `qwen-vl-max-latest` 的 403 是当前账号在兼容通道的实际结果；如果后续账号开通了该模型，可通过
  `DASHSCOPE_VISION_MODEL=qwen-vl-max-latest` 覆盖默认值，无需改代码。

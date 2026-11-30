# 阿里云百炼实跑证据（最终：DeepSeek V4.1 Flash）

> 测试时间：2026-11-30 12:45（北京时间，UTC+8）  
> 账号：`nick9494122073`（主账号）  
> 充值后可用额度：**¥1.29**（测试前为 ¥-4.71）  
> 接入点：`https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`  
> 本目录所有请求均由真实服务端发出，未使用 mock；**不包含 API Key**，请求头已省略。

## 1. 最终模型与结论

最终视觉与文本模型都切到百炼上的 **`deepseek-v4.1-flash`**，调用时显式关闭思考链：

```json
{"thinking": {"type": "disabled"}}
```

DeepSeek V4.1 Flash 默认会输出 `reasoning_content`，思考 token 会计入 `max_tokens`。不关闭时，300 token 的视觉请求会被思考链吃满，`finish_reason=length` 且 `content` 为空；关闭后同一张图能稳定返回结构化 JSON。该参数已写入 `web/providers/dashscope.py`。

| 链路 | 模型 | 结果 | 证据 |
|---|---|---|---|
| 一句话解析 | `deepseek-v4.1-flash` | HTTP 200，结构化 JSON | `08-DeepSeek-V4.1-Flash-文本.json` |
| 视觉识图（无地点线索） | `deepseek-v4.1-flash` | HTTP 200，正确识别青岩古镇 | `09-DeepSeek-V4.1-Flash-视觉.json` |
| 应用层·按地点讲解 | `deepseek-v4.1-flash` | HTTP 200，`ok=true` | `10-DeepSeek应用-地点讲解.json` |
| 应用层·图片讲解 | `deepseek-v4.1-flash` | HTTP 200，`ok=true` | `11-DeepSeek应用-图片讲解.json` |
| 本地服务健康检查 | — | HTTP 200，`configured=true` | `12-健康检查-DeepSeek.json` |

## 2. 关键输入输出

### 2.1 一句话解析

输入：

```text
今天是 2026-11-30（星期一）。用户原话：下周六从武汉去杭州，带爸妈玩两天。
```

输出：

```json
{
  "city": "杭州",
  "startDate": "2026-12-05",
  "endDate": "2026-12-06",
  "origin": "武汉",
  "interests": [],
  "notes": "带爸妈出行，行程两天"
}
```

用量：`prompt_tokens=57`，`completion_tokens=44`，`total_tokens=101`；`finish_reason=stop`。

### 2.2 视觉识图：无地点线索

输入图片：`input-qingyan-live.webp`（青岩古镇街景，1280×853），提示词只问「这是哪里？」，不给城市或地点线索。

输出：

```json
{
  "place": {
    "name": "青岩古镇",
    "city": "贵阳市",
    "province": "贵州省"
  },
  "summary": "画面展示了一条雨后湿润的青石板长街，两侧是典型的明清风格木结构古建筑，屋檐下悬挂着暖黄色的灯笼，远处有行人漫步，背景是朦胧的喀斯特山丘。这种依山傍水、石板铺路、古建错落的景致，高度吻合贵州贵阳的青岩古镇。",
  "confidence": 0.85
}
```

这次没有把青岩古镇误判成「徽派古街」。作为对照，早期 `qwen3-vl-plus` 在同样无线索时曾误判；错误样本仍保留在 `02-视觉-无地点线索.json`，没有删除。

### 2.3 应用层

- `POST http://127.0.0.1:4173/api/ai/guide/place`，输入 `{"name":"青岩古镇","city":"贵阳","province":"贵州","lang":"zh","focus":"历史"}`，返回 `ok=true`、`confidence=0.9`，标题「青岩古镇：石头城里的六百年」。
- `POST http://127.0.0.1:4173/api/ai/guide`，输入同一张图 + `city=贵阳`、`focus=历史`，返回 `ok=true`、`confidence=0.82`，标题「青岩古镇·雨夜石巷」。

两条应用层响应均由本地服务经百炼真实调用产生，非前端静态演示数据。真实模型生成的「杭州两日路线」与「AI 随身讲解」截图见 `03-运行截图/`。

## 3. 早期 Qwen 对比（保留，作为选型过程）

| 链路 | 模型 | 结果 | 证据 |
|---|---|---|---|
| 视觉识图（原默认模型） | `qwen-vl-max-latest` | HTTP 403 `access_denied` | `00-视觉-qwen-vl-max-latest-403.json` |
| 一句话解析 | `qwen-plus-latest` | HTTP 200 | `01-文本-一句话解析.json` |
| 视觉识图（无地点线索） | `qwen3-vl-plus` | HTTP 200，但地点判断错误 | `02-视觉-无地点线索.json` |
| 视觉识图（带「贵阳·青岩古镇」线索） | `qwen3-vl-plus` | HTTP 200，地点正确 | `03-视觉-带地点线索.json` |
| 应用层·按地点讲解 | `qwen-plus-latest` | HTTP 200 | `04-应用-按地点讲解.json` |
| 应用层·图片讲解 | `qwen3-vl-plus` | HTTP 200 | `05-应用-图片讲解.json` |

`qwen-vl-max-latest` 在当前账号的兼容通道返回 403，当前 `/models` 返回的视觉模型只有 `qwen3-vl-plus`、`qwen-vl-ocr` 及其日期版本，见 `07-可用视觉模型.txt`。这些结果是选型过程，不是最终默认模型。

## 4. 复现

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
  "visionModel": "deepseek-v4.1-flash",
  "textModel": "deepseek-v4.1-flash"
}
```

## 5. 说明

- 本目录只保留请求/响应与一张输入图，不含 Key、Cookie、账号登录态或控制台截图。
- 模型输出中的史实、来源链接未逐条人工核验；产品侧仍按「史实/传说分开 + 来源白名单 + 可改地点重讲」处理。
- DeepSeek V4.1 Flash 的视觉能力已用真实图片验证；多语言讲解质量仍未用真实模型逐语种评估。
- 如果后续要换回 Qwen，可通过 `DASHSCOPE_VISION_MODEL` / `DASHSCOPE_TEXT_MODEL` 覆盖默认值；只要两个模型名不都以 `deepseek` 开头，代码不会发送 `thinking` 字段。

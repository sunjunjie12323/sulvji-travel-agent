"""OpenAI 兼容 `/chat/completions` 传输层。

只负责鉴权、超时、HTTP 状态映射与 JSON 解析；不做业务编排。
日志只记录模型名、耗时与状态码，不记录密钥、请求头与图片内容。
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import Any

import httpx

from .base import ProviderError

log = logging.getLogger(__name__)

_FENCE = re.compile(r"^```[A-Za-z]*\s*(.*?)\s*```$", re.S)


def _text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return ""


def _content_text(content: Any) -> str:
    if not isinstance(content, list):
        return _text(content)
    parts: list[str] = []
    for part in content:
        parts.append(_text(part.get("text")) if isinstance(part, dict) else _text(part))
    return "".join(parts)


def _load_json_object(raw: Any) -> dict:
    text = _content_text(raw).strip()
    fenced = _FENCE.match(text)
    if fenced:
        text = fenced.group(1).strip()
    try:
        parsed = json.loads(text)
    except (TypeError, ValueError) as exc:
        raise ProviderError("ai_invalid_json", 422, "AI 返回内容不是合法 JSON") from exc
    if not isinstance(parsed, dict):
        raise ProviderError("ai_invalid_json", 422, "AI 返回内容不是 JSON 对象")
    return parsed


def _log_call(model: str, started: float, status: int, note: str = "") -> None:
    log.info(
        "ai model=%s status=%s ms=%d%s",
        model,
        status,
        int((time.monotonic() - started) * 1000),
        f" note={note}" if note else "",
    )


class OpenAICompatibleProvider:
    """一次调用一个短连接；`aclose` 因此无需释放长连接。"""

    def __init__(
        self,
        *,
        name: str,
        api_key: str,
        base_url: str,
        vision_model: str,
        text_model: str,
        timeout: float,
    ) -> None:
        self.name = name
        self.api_key = api_key
        self.base_url = base_url
        self.vision_model = vision_model
        self.text_model = text_model
        self.timeout = float(timeout)

    def _request_extras(self) -> dict[str, Any]:
        """请求级附加参数；子类按模型能力覆盖，基类不附加任何字段。"""
        return {}

    async def _complete(self, body: dict[str, Any], model: str) -> Any:
        started = time.monotonic()
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(self.timeout)) as client:
                response = await client.post(
                    f"{self.base_url.rstrip('/')}/chat/completions",
                    json=body,
                    headers={
                        "Authorization": f"Bearer {self.api_key}",
                        "Content-Type": "application/json",
                    },
                )
        except (httpx.TimeoutException, asyncio.TimeoutError) as exc:
            _log_call(model, started, 0, "timeout")
            raise ProviderError("ai_timeout", 504, "AI 响应超时") from exc
        except httpx.HTTPError as exc:
            _log_call(model, started, 0, "network_error")
            raise ProviderError("ai_upstream_error", 502, "AI 服务暂时不可用") from exc

        _log_call(model, started, response.status_code)
        if not 200 <= response.status_code < 300:
            raise ProviderError("ai_upstream_error", 502, f"AI 服务返回 {response.status_code}")

        try:
            payload = response.json()
        except (TypeError, ValueError) as exc:
            raise ProviderError("ai_invalid_json", 422, "AI 返回结构不完整") from exc

        # 部分聚合网关用 HTTP 200 + {code,msg} 表示业务失败（MoMA 的 503 即属此类）。
        if isinstance(payload, dict) and "choices" not in payload:
            code = payload.get("code")
            message = payload.get("msg") or payload.get("message")
            if code is not None or message:
                raise ProviderError("ai_upstream_error", 502, str(message or f"AI 服务返回错误码 {code}"))

        try:
            content = payload["choices"][0]["message"]["content"]
        except (TypeError, KeyError, IndexError) as exc:
            raise ProviderError("ai_invalid_json", 422, "AI 返回结构不完整") from exc
        if not _content_text(content).strip():
            raise ProviderError("ai_empty_content", 502, "AI 未返回内容")
        return content

    async def chat(
        self,
        messages: list[dict],
        *,
        model: str,
        temperature: float,
        json_mode: bool,
        max_tokens: int = 1600,
    ) -> dict:
        body: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if json_mode and getattr(self, "supports_json_mode", True):
            body["response_format"] = {"type": "json_object"}
        body.update(self._request_extras())
        content = await self._complete(body, model)
        return _load_json_object(content)

    async def chat_text(
        self,
        messages: list[dict],
        *,
        model: str,
        temperature: float,
        max_tokens: int = 300,
    ) -> str:
        body: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        body.update(self._request_extras())
        content = await self._complete(body, model)
        return _content_text(content).strip()

    async def aclose(self) -> None:
        return None
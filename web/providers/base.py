"""模型提供层的公共错误类型与最小协议，不含任何 prompt 或业务词表。"""
from __future__ import annotations

from typing import Protocol


class ProviderError(Exception):
    """模型调用失败，携带稳定错误码与对应 HTTP 状态码。"""

    def __init__(self, code: str, status: int, message: str = "") -> None:
        self.code = code
        self.status = status
        self.message = message or code
        super().__init__(self.message)


class ModelProvider(Protocol):
    name: str
    vision_model: str
    text_model: str

    async def chat(
        self,
        messages: list[dict],
        *,
        model: str,
        temperature: float,
        json_mode: bool,
        max_tokens: int = 1600,
    ) -> dict: ...

    async def chat_text(
        self,
        messages: list[dict],
        *,
        model: str,
        temperature: float,
        max_tokens: int = 300,
    ) -> str: ...

    async def aclose(self) -> None: ...
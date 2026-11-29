"""本地 Ollama OpenAI 兼容通道。

用途：无云端密钥时的真实识图/文案验证与离线演示；比赛正式通道仍是百炼/豆包。
Ollama 不校验 Bearer，但 OpenAI 兼容客户端要求非空 key，因此使用占位值。
"""
from __future__ import annotations

from .openai_compatible import OpenAICompatibleProvider

NAME = "ollama"
API_KEY_ENV = "OLLAMA_API_KEY"
BASE_ENV = "OLLAMA_BASE_URL"
VISION_MODEL_ENV = "OLLAMA_VISION_MODEL"
TEXT_MODEL_ENV = "OLLAMA_TEXT_MODEL"

DEFAULT_API_KEY = "ollama"
BASE_URL = "http://127.0.0.1:11434/v1"
VISION_MODEL = "moondream:1.8b"
TEXT_MODEL = "qwen2.5:3b"


class OllamaProvider(OpenAICompatibleProvider):
    # Ollama 的 OpenAI 兼容层对 response_format=json_object 支持不稳定；
    # prompt 已要求 JSON 对象，解析层同时兼容 ```json 围栏。
    supports_json_mode = False

    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,
        vision_model: str,
        text_model: str,
        timeout: float,
    ) -> None:
        super().__init__(
            name=NAME,
            api_key=api_key,
            base_url=base_url,
            vision_model=vision_model,
            text_model=text_model,
            timeout=timeout,
        )
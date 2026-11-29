"""火山方舟（ARK）OpenAI 兼容通道：只声明名称、接入点与模型默认值。"""
from __future__ import annotations

from .openai_compatible import OpenAICompatibleProvider

NAME = "ark"
API_KEY_ENV = "ARK_KEY"
BASE_ENV = "ARK_BASE"
VISION_MODEL_ENV = "ARK_VISION_MODEL"
TEXT_MODEL_ENV = "ARK_TEXT_MODEL"

BASE_URL = "https://ark.cn-beijing.volces.com/api/v3"
VISION_MODEL = "doubao-seed-1-6-vision-250815"
TEXT_MODEL = "doubao-seed-1-6-250615"


class ArkProvider(OpenAICompatibleProvider):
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
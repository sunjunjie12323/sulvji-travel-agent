"""阿里云百炼（DashScope）OpenAI 兼容通道：只声明名称、接入点与模型默认值。"""
from __future__ import annotations

from .openai_compatible import OpenAICompatibleProvider

NAME = "dashscope"
API_KEY_ENV = "DASHSCOPE_API_KEY"
BASE_ENV = "DASHSCOPE_BASE"
VISION_MODEL_ENV = "DASHSCOPE_VISION_MODEL"
TEXT_MODEL_ENV = "DASHSCOPE_TEXT_MODEL"

BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1"
VISION_MODEL = "deepseek-v4.1-flash"
TEXT_MODEL = "deepseek-v4.1-flash"


class DashScopeProvider(OpenAICompatibleProvider):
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

    def _request_extras(self) -> dict:
        # DeepSeek V4.1 Flash 默认带思考链，思考 token 会吃满 max_tokens 并让 content 为空。
        # 只有视觉/文本都走 DeepSeek 时才关闭；若用户改回 Qwen，不发送该字段，避免未知参数。
        if self.vision_model.startswith("deepseek") and self.text_model.startswith("deepseek"):
            return {"thinking": {"type": "disabled"}}
        return {}
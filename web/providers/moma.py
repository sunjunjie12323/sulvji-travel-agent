"""中国移动 MoMA（移动模型服务平台）OpenAI 兼容通道。

MoMA 的统一 API 网关提供 OpenAI 兼容接口；不同模型挂在不同资源池域名下，
默认使用呼和浩特资源池。模型 ID 与接入点可用环境变量覆盖。
"""
from __future__ import annotations

from typing import Any

from .openai_compatible import OpenAICompatibleProvider

NAME = "moma"
API_KEY_ENV = "MOMA_API_KEY"
BASE_ENV = "MOMA_BASE_URL"
VISION_MODEL_ENV = "MOMA_VISION_MODEL"
TEXT_MODEL_ENV = "MOMA_TEXT_MODEL"

BASE_URL = "https://www.mobileopentokenaccess.com/maas/ai/aiFactoryServer/v1/apis/1/v1"
# 平台技术文档的标准路由名：-c 成本优先、-p 性能优先、-b 均衡；默认走均衡路由。
VISION_MODEL = "deepseekv41flash-auto-b"
TEXT_MODEL = "deepseekv41flash-auto-b"


class MoMAProvider(OpenAICompatibleProvider):
    # MoMA 的 OpenAI 兼容层对 response_format 的支持因模型而异，统一由 prompt 约束 JSON。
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
    def _request_extras(self) -> dict[str, Any]:
        # 推理型路由的思考 token 计入 max_tokens，开启时会吃满额度并返回空 content。
        return {"thinking": {"type": "disabled"}}
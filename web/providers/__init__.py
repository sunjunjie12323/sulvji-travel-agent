"""模型提供层注册表与工厂。"""
from __future__ import annotations

from .ark import ArkProvider
from .base import ModelProvider, ProviderError
from .dashscope import DashScopeProvider
from .moma import MoMAProvider
from .ollama import OllamaProvider

try:
    from ..ai_config import AIConfig
except ImportError:  # providers 作为顶层包导入，如 uvicorn ai_service:app
    from ai_config import AIConfig

PROVIDERS: dict[str, type] = {
    "dashscope": DashScopeProvider,
    "ark": ArkProvider,
    "moma": MoMAProvider,
    "ollama": OllamaProvider,
}

__all__ = [
    "PROVIDERS",
    "ArkProvider",
    "DashScopeProvider",
    "MoMAProvider",
    "OllamaProvider",
    "ModelProvider",
    "ProviderError",
    "build_provider",
]


def build_provider(config: AIConfig) -> ModelProvider | None:
    """按配置构造 provider；未配置密钥或名称未知时返回 None。"""
    spec = config.provider if config is not None else None
    if spec is None:
        return None
    factory = PROVIDERS.get(spec.name)
    if factory is None:
        return None
    return factory(
        api_key=spec.api_key,
        base_url=spec.base_url,
        vision_model=spec.vision_model,
        text_model=spec.text_model,
        timeout=spec.timeout,
    )
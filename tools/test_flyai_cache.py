"""FlyAI 缓存键必须区分参数值，航班方向不同不能共用缓存。"""
import asyncio
import importlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for _path in (ROOT, ROOT / "web"):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

try:
    flyai_client = importlib.import_module("web.flyai_client")
except ModuleNotFoundError:
    flyai_client = importlib.import_module("flyai_client")

FlyAIClient = flyai_client.FlyAIClient
FlyAIConfig = flyai_client.FlyAIConfig


def _client(monkeypatch):
    calls = []

    def fake_exec(command, args):
        calls.append([command, *args])
        return 0, json.dumps({"data": {"itemList": []}}).encode("utf-8"), 0.01

    client = FlyAIClient(FlyAIConfig(bundle_path="unused-bundle.cjs", timeout=5.0, cache_ttl=600.0))
    monkeypatch.setattr(client, "_exec_cli", fake_exec)
    return client, calls


def test_flight_cache_distinguishes_direction(monkeypatch):
    client, calls = _client(monkeypatch)
    asyncio.run(client.search_flight("杭州", "北京", "2026-12-01"))
    asyncio.run(client.search_flight("北京", "杭州", "2026-12-01"))
    assert len(calls) == 2


def test_same_query_still_hits_cache(monkeypatch):
    client, calls = _client(monkeypatch)
    asyncio.run(client.search_flight("杭州", "北京", "2026-12-01"))
    asyncio.run(client.search_flight("杭州", "北京", "2026-12-01"))
    assert len(calls) == 1

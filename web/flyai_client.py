"""FlyAI（飞猪 AI 开放平台）CLI 检索客户端。

通过 vendored 的 `tools/flyai-cli/dist/flyai-bundle.cjs` 查询真实飞猪数据，
把 CLI 的 JSON 输出归一化成契约规定的 POI / 酒店 / 机票 / 火车票结构，
并透出语义搜索（ai-search）的文本结果。
缓存、超时与 bundle 路径全部来自实例配置，不存在模块级状态。
"""
from __future__ import annotations

import asyncio
import copy
import json
import logging
import re
import shutil
import subprocess
import time
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

CACHE_MAX = 64

_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_CLOCK = re.compile(r"^\d{4}-\d{2}-\d{2}[ T](\d{2}:\d{2})")


class FlyAIError(Exception):
    """FlyAI CLI 不可用、超时或输出无法解析。"""

    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


@dataclass(frozen=True)
class FlyAIConfig:
    bundle_path: str
    timeout: float
    cache_ttl: float


# ---------------------------------------------------------------- 归一化


def _text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return ""


def _geo(value: Any) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _clock(value: Any) -> str:
    text = _text(value)
    matched = _CLOCK.match(text)
    return matched.group(1) if matched else text


def _normalize_poi(raw: dict) -> dict:
    return {
        "id": _text(raw.get("id")),
        "name": _text(raw.get("name")),
        "address": _text(raw.get("address")),
        "category": _text(raw.get("category")),
        "description": _text(raw.get("description")),
        "mainPic": _text(raw.get("mainPic")),
        "jumpUrl": _text(raw.get("jumpUrl")),
        "lat": _geo(raw.get("latitude", raw.get("lat"))),
        "lng": _geo(raw.get("longitude", raw.get("lng"))),
        "rank": _text(raw.get("listRank", raw.get("rank"))),
    }


def _normalize_hotel(raw: dict) -> dict:
    return {
        "id": _text(raw.get("shId", raw.get("id"))),
        "name": _text(raw.get("name")),
        "address": _text(raw.get("address")),
        "price": _text(raw.get("price")),
        "star": _text(raw.get("star")),
        "mainPic": _text(raw.get("mainPic")),
        "jumpUrl": _text(raw.get("detailUrl", raw.get("jumpUrl"))),
        "nearby": _text(raw.get("interestsPoi", raw.get("nearby"))),
    }


def _flight_segments(raw: dict) -> list[dict]:
    segments: list[dict] = []
    journeys = raw.get("journeys")
    for journey in journeys if isinstance(journeys, list) else []:
        if not isinstance(journey, dict):
            continue
        legs = journey.get("segments")
        for leg in legs if isinstance(legs, list) else []:
            if isinstance(leg, dict):
                segments.append(leg)
    return segments


def _normalize_flight(raw: dict) -> dict:
    segments = _flight_segments(raw)
    first = segments[0] if segments else {}
    last = segments[-1] if segments else {}
    return {
        "airline": _text(first.get("marketingTransportName")),
        "flightNo": _text(first.get("marketingTransportNo")),
        "depTime": _clock(first.get("depDateTime")),
        "arrTime": _clock(last.get("arrDateTime")),
        "price": _text(raw.get("ticketPrice")),
        "jumpUrl": _text(raw.get("jumpUrl")),
    }


def _duration(value: Any) -> str:
    """把分钟数说成人话：253 → 4小时13分；无法解析时原样返回。"""
    try:
        minutes = int(value)
    except (TypeError, ValueError):
        return _text(value)
    if minutes <= 0:
        return ""
    return f"{minutes // 60}小时{minutes % 60}分" if minutes >= 60 else f"{minutes}分"


def _normalize_train(raw: dict) -> dict:
    """一班车 = 一个 journey；直达取首段车次，中转把各段车次用 / 连起来。"""
    journeys = raw.get("journeys")
    journey = {}
    for item in journeys if isinstance(journeys, list) else []:
        if isinstance(item, dict):
            journey = item
            break
    segments: list[dict] = []
    legs = journey.get("segments")
    for leg in legs if isinstance(legs, list) else []:
        if isinstance(leg, dict):
            segments.append(leg)
    first = segments[0] if segments else {}
    last = segments[-1] if segments else {}
    numbers: list[str] = []
    for leg in segments:
        number = _text(leg.get("marketingTransportNo"))
        if number and number not in numbers:
            numbers.append(number)
    return {
        "trainNo": "/".join(numbers),
        "type": _text(first.get("marketingTransportName")),
        "depStation": _text(first.get("depStationName")),
        "depTime": _clock(first.get("depDateTime")),
        "arrStation": _text(last.get("arrStationName")),
        "arrTime": _clock(last.get("arrDateTime")),
        "duration": _duration(journey.get("totalDuration")),
        "seatClass": _text(first.get("seatClassName")),
        "price": _text(raw.get("price")),
        "transfer": _text(journey.get("journeyType")),
        "jumpUrl": _text(raw.get("jumpUrl")),
    }


def _future_date(value: Any) -> str:
    text = _text(value)
    if not _DATE.match(text):
        return ""
    try:
        parsed = datetime.strptime(text, "%Y-%m-%d").date()
    except ValueError:
        return ""
    return text if parsed > date.today() else ""


def _item_list(payload: dict) -> list[dict]:
    data = payload.get("data")
    if isinstance(data, dict):
        items = data.get("itemList")
        if isinstance(items, list):
            return [item for item in items if isinstance(item, dict)]
    raise FlyAIError("flyai_unavailable", 502)


def _data_text(payload: dict) -> str:
    """语义搜索的 data 是一段文本（Markdown）；空文本按不可用处理。"""
    data = payload.get("data")
    text = data.strip() if isinstance(data, str) else ""
    if not text:
        raise FlyAIError("flyai_unavailable", 502)
    return text


def _limit(value: int) -> int:
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


def _parse_stdout(raw: bytes) -> dict | None:
    if not raw:
        return None
    try:
        payload = json.loads(raw.decode("utf-8", "replace").strip())
    except ValueError:
        return None
    return payload if isinstance(payload, dict) else None


# ---------------------------------------------------------------- 客户端


class FlyAIClient:
    def __init__(self, config: FlyAIConfig) -> None:
        self._config = config
        self._bundle = Path(config.bundle_path)
        self._cache: dict[tuple, tuple[float, Any]] = {}

    def available(self) -> bool:
        return bool(shutil.which("node")) and self._bundle.is_file()

    # -------------------------------------------------------- 缓存

    def _cache_get(self, key: tuple) -> Any:
        entry = self._cache.get(key)
        if entry is None:
            return None
        expires_at, value = entry
        if expires_at <= time.monotonic():
            self._cache.pop(key, None)
            return None
        return copy.deepcopy(value)

    def _cache_put(self, key: tuple, value: Any) -> None:
        now = time.monotonic()
        if len(self._cache) >= CACHE_MAX:
            for stale in [item for item, (expires_at, _) in self._cache.items() if expires_at <= now]:
                self._cache.pop(stale, None)
            while len(self._cache) >= CACHE_MAX:
                oldest = min(self._cache.items(), key=lambda kv: kv[1][0])[0]
                self._cache.pop(oldest, None)
        self._cache[key] = (now + self._config.cache_ttl, value)

    # -------------------------------------------------------- CLI 调用

    def _exec_cli(self, command: str, args: list[str]) -> tuple[int | None, bytes, float]:
        node = shutil.which("node")
        if not node or not self._bundle.is_file():
            raise FlyAIError("flyai_unavailable", 502)
        started = time.monotonic()
        try:
            completed = subprocess.run(
                [node, str(self._bundle), command, *args],
                capture_output=True,
                timeout=self._config.timeout,
                check=False,
            )
        except subprocess.TimeoutExpired:
            return None, b"", time.monotonic() - started
        except OSError as exc:
            raise FlyAIError("flyai_unavailable", 502) from exc
        return completed.returncode, completed.stdout, time.monotonic() - started

    async def _run_command(self, command: str, args: list[str]) -> dict:
        # Windows 上 Node 退出时可能触发 libuv 断言而返回非 0，但只要 stdout 是合法 JSON
        # 结果就是完整的，因此以输出可解析为准，仅对无有效输出重试一次。
        timed_out = False
        for _ in range(2):
            code, stdout, elapsed = await asyncio.to_thread(self._exec_cli, command, [str(a) for a in args])
            payload = _parse_stdout(stdout)
            log.info(
                "flyai command=%s ms=%d exit=%s parsed=%s",
                command,
                int(elapsed * 1000),
                code,
                payload is not None,
            )
            if payload is not None:
                if code:
                    log.debug("flyai exit=%s but stdout parsed", code)
                return payload
            timed_out = code is None
        if timed_out:
            raise FlyAIError("flyai_timeout", 504)
        raise FlyAIError("flyai_unavailable", 502)

    async def _cached_call(self, command: str, args: list[str]) -> dict:
        # 缓存键必须保留参数顺序：flag 与它的值成对出现，排序会让
        # 「--origin 武汉 --destination 杭州」和反方向撞成同一个键，返回方向相反的结果。
        key = (command, *args)
        cached = self._cache_get(key)
        if cached is not None:
            return cached
        payload = await self._run_command(command, args)
        self._cache_put(key, payload)
        return payload

    # -------------------------------------------------------- 公开接口

    async def search_poi(
        self,
        city: str,
        *,
        category: str = "",
        keyword: str = "",
        limit: int = 8,
    ) -> list[dict]:
        args: list[str] = []
        if _text(city):
            args += ["--city-name", _text(city)]
        if _text(category):
            args += ["--category", _text(category)]
        if _text(keyword):
            args += ["--keyword", _text(keyword)]

        payload = await self._cached_call("search-poi", args)
        return [_normalize_poi(item) for item in _item_list(payload)][: _limit(limit)]

    async def search_hotel(
        self,
        city: str,
        *,
        poi: str = "",
        check_in: str = "",
        check_out: str = "",
        max_price: int | None = None,
        limit: int = 6,
    ) -> list[dict]:
        args: list[str] = []
        if _text(city):
            args += ["--dest-name", _text(city)]
        if _text(poi):
            args += ["--poi-name", _text(poi)]

        check_in_date = _future_date(check_in)
        check_out_date = _future_date(check_out)
        if check_in_date and check_out_date:
            args += ["--check-in-date", check_in_date, "--check-out-date", check_out_date]
        if max_price is not None:
            args += ["--max-price", str(int(max_price))]

        payload = await self._cached_call("search-hotel", args)
        return [_normalize_hotel(item) for item in _item_list(payload)][: _limit(limit)]

    async def search_flight(
        self,
        origin: str,
        destination: str,
        dep_date: str,
        limit: int = 5,
    ) -> list[dict]:
        args: list[str] = []
        if _text(origin):
            args += ["--origin", _text(origin)]
        if _text(destination):
            args += ["--destination", _text(destination)]
        departure = _future_date(dep_date)
        if departure:
            args += ["--dep-date", departure]

        payload = await self._cached_call("search-flight", args)
        return [_normalize_flight(item) for item in _item_list(payload)][: _limit(limit)]

    async def search_train(
        self,
        origin: str,
        destination: str,
        dep_date: str,
        limit: int = 5,
    ) -> list[dict]:
        """火车票（含高铁/动车）：无车次或已过期的班次不进入结果。"""
        args: list[str] = []
        if _text(origin):
            args += ["--origin", _text(origin)]
        if _text(destination):
            args += ["--destination", _text(destination)]
        departure = _future_date(dep_date)
        if departure:
            args += ["--dep-date", departure]

        payload = await self._cached_call("search-train", args)
        trains = [_normalize_train(item) for item in _item_list(payload)]
        return [train for train in trains if train["trainNo"]][: _limit(limit)]

    async def search_ai(self, query: str) -> str:
        """综合语义搜索：一句话旅行需求 → 飞猪 AI 的文字建议（含预订入口）。"""
        keyword = _text(query)
        if not keyword:
            raise FlyAIError("flyai_unavailable", 502)
        payload = await self._cached_call("ai-search", ["--query", keyword])
        return _data_text(payload)
"""探索领域服务：兴趣检索编排、酒店/机票/火车票检索、模型或规则行程编排。

检索策略来自 `AIConfig.interest_queries`（显式映射），失败降级只记录
`degraded`，不让单点失败拖垮整次探索。
"""
from __future__ import annotations

import asyncio
import math
import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

try:
    from .ai_config import AIConfig
    from .flyai_client import FlyAIClient, FlyAIError
    from .guide_service import GuideService
except ImportError:  # 以顶层模块方式启动，如 uvicorn ai_service:app
    from ai_config import AIConfig  # type: ignore[no-redef]
    from flyai_client import FlyAIClient, FlyAIError  # type: ignore[no-redef]
    from guide_service import GuideService  # type: ignore[no-redef]

MAX_TRIP_DAYS = 30

_RANK_PATTERN = re.compile(r"^[+-]?\d+(?:\.\d+)?$")


def _clip(text: str, limit: int) -> str:
    """站点说明只保留一句可读摘要，完整描述留在 POI 卡片里。"""
    return text if len(text) <= limit else text[:limit] + "…"


@dataclass(frozen=True)
class ExploreQuery:
    city: str
    start_date: str
    end_date: str
    origin: str
    interests: tuple[str, ...]
    max_price: int | None
    notes: str


@dataclass
class ExploreOutcome:
    city: str
    interests: list[str]
    pois: list[dict]
    hotels: list[dict]
    flights: list[dict]
    trains: list[dict]
    plan: dict
    planner: str
    degraded: list[str]


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _coord(value: Any) -> float | None:
    """经纬度：只接受范围内的有限数，0 视为缺失（FlyAI 对无坐标的条目返回 0）。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if number != number or number == 0:
        return None
    return number


def _attach_geo(plan: dict, pois: list[dict]) -> dict:
    """给行程站点补上经纬度：行中旅伴靠它算"离下一站多远"，地图导航也用得上。"""
    by_id: dict[str, tuple[float, float]] = {}
    by_name: dict[str, tuple[float, float]] = {}
    for poi in pois:
        if not isinstance(poi, dict):
            continue
        lat, lng = _coord(poi.get("lat")), _coord(poi.get("lng"))
        if lat is None or lng is None:
            continue
        key = _text(poi.get("id"))
        if key:
            by_id[key] = (lat, lng)
        name = _text(poi.get("name"))
        if name and name not in by_name:
            by_name[name] = (lat, lng)
    days = plan.get("days") if isinstance(plan.get("days"), list) else []
    for day in days:
        stops = day.get("stops") if isinstance(day, dict) and isinstance(day.get("stops"), list) else []
        for stop in stops:
            if not isinstance(stop, dict):
                continue
            hit = by_id.get(_text(stop.get("poiId"))) or by_name.get(_text(stop.get("name")))
            if hit:
                stop["lat"], stop["lng"] = hit
    return plan


def _rank_value(poi: dict) -> float:
    """`rank` 只做同分次序：纯数字越小越靠前，缺失或非数字都视为最大。"""
    raw = poi.get("rank")
    if isinstance(raw, bool):
        return math.inf
    if isinstance(raw, (int, float)):
        return float(raw)
    if isinstance(raw, str) and _RANK_PATTERN.fullmatch(raw.strip()):
        return float(raw.strip())
    return math.inf


def _relevance(poi: dict, interest: str, spec: dict[str, str] | None) -> int:
    """只用已有字段打分，不引入地名白名单。"""
    score = 0
    mapped_category = _text(spec.get("category")) if spec else ""
    if mapped_category and _text(poi.get("category")) == mapped_category:
        score += 3
    text = f"{_text(poi.get('name'))} {_text(poi.get('description'))}"
    if interest and interest in text:
        score += 2
    keyword = _text(spec.get("keyword")) if spec else ""
    if keyword and keyword in text:
        score += 1
    return score


def _order_batch(batch: list[dict], interest: str, spec: dict[str, str] | None) -> list[dict]:
    """批次内相关优先；同分按 rank，再同则保持检索返回顺序（稳定排序）。"""
    scored = [(-_relevance(poi, interest, spec), _rank_value(poi), index, poi) for index, poi in enumerate(batch)]
    scored.sort(key=lambda item: item[:3])
    return [item[3] for item in scored]


def _date_span(start_date: str, end_date: str) -> int | None:
    if not start_date or not end_date:
        return None
    try:
        start = datetime.strptime(start_date, "%Y-%m-%d").date()
        end = datetime.strptime(end_date, "%Y-%m-%d").date()
    except ValueError:
        return None
    span = (end - start).days + 1
    if span < 1:
        return None
    return min(span, MAX_TRIP_DAYS)


def _date_series(start_date: str, count: int) -> list[str]:
    if not start_date:
        return [""] * count
    try:
        start = datetime.strptime(start_date, "%Y-%m-%d").date()
    except ValueError:
        return [""] * count
    return [(start + timedelta(days=offset)).isoformat() for offset in range(count)]


def _rule_plan(city: str, start_date: str, day_count: int, pois: list[dict], stops_per_day: int) -> dict:
    """规则编排：只使用已检索到的 POI，按顺序每天最多 stops_per_day 站。"""
    dates = _date_series(start_date, day_count)
    days: list[dict] = []
    for index in range(day_count):
        chunk = pois[index * stops_per_day : (index + 1) * stops_per_day]
        categories = list(dict.fromkeys(_text(poi.get("category")) for poi in chunk))
        days.append(
            {
                "date": dates[index],
                "theme": " · ".join(item for item in categories if item) or city,
                "stops": [
                    {
                        "name": _text(poi.get("name")),
                        "time": "",
                        "note": _clip(_text(poi.get("description")), 48),
                        "poiId": _text(poi.get("id")),
                    }
                    for poi in chunk
                ],
            }
        )
    return {
        "title": f"{city} {day_count} 日探索",
        "summary": f"{city} 共 {len(pois)} 个目的地，按兴趣顺序串联。",
        "days": days,
    }


class ExploreService:
    def __init__(self, flyai: FlyAIClient, guide: GuideService, config: AIConfig) -> None:
        self._flyai = flyai
        self._guide = guide
        self._config = config

    async def run(self, query: ExploreQuery) -> ExploreOutcome:
        city = _text(query.city)
        interests = [item for item in query.interests if _text(item)]
        degraded: list[str] = []

        pois, failed = await self._search_pois(city, interests)
        degraded.extend(f"poi:{interest}" for interest in failed)

        hotels = await self._search_hotels(city, query, pois, degraded)

        # 机票与火车票互不依赖：并发检索，降级项仍按固定顺序记录，便于回归比对。
        flight_notes: list[str] = []
        train_notes: list[str] = []
        flights, trains = await asyncio.gather(
            self._search_flights(city, query, flight_notes),
            self._search_trains(city, query, train_notes),
        )
        degraded.extend(flight_notes)
        degraded.extend(train_notes)

        day_count = _date_span(query.start_date, query.end_date) or max(
            1, math.ceil(len(pois) / self._config.stops_per_day)
        )

        plan: dict | None = None
        if self._guide.configured:
            plan = await self._guide.plan(
                {
                    "city": city,
                    "days": day_count,
                    "interests": interests,
                    "pois": pois,
                    "notes": query.notes,
                }
            )
            if plan is None:
                degraded.append("ai_upstream_error")
        else:
            degraded.append("ai_not_configured")
        planner = "model" if plan is not None else "rule"
        if plan is None:
            plan = _rule_plan(city, query.start_date, day_count, pois, self._config.stops_per_day)
        plan = _attach_geo(plan, pois)

        return ExploreOutcome(
            city=city,
            interests=interests,
            pois=pois,
            hotels=hotels,
            flights=flights,
            trains=trains,
            plan=plan,
            planner=planner,
            degraded=degraded,
        )

    async def _search_interest(self, city: str, interest: str) -> list[dict] | None:
        spec = self._config.interest_queries.get(interest)
        limit = self._config.max_pois
        try:
            if spec and spec.get("category"):
                return await self._flyai.search_poi(city, category=spec["category"], limit=limit)
            if spec and spec.get("keyword"):
                return await self._flyai.search_poi(city, keyword=spec["keyword"], limit=limit)
            # 未映射的兴趣只按关键词检索：这是显式默认规则，不做分类试错。
            return await self._flyai.search_poi(city, keyword=interest, limit=limit)
        except FlyAIError:
            return None

    async def _search_pois(self, city: str, interests: list[str]) -> tuple[list[dict], list[str]]:
        if not interests:
            return list(await self._flyai.search_poi(city, limit=self._config.max_pois)), []

        batches = await asyncio.gather(*(self._search_interest(city, interest) for interest in interests))
        failed: list[str] = []
        ordered: list[list[dict]] = []
        for interest, batch in zip(interests, batches):
            if batch is None:
                failed.append(interest)
                continue
            spec = self._config.interest_queries.get(interest)
            ordered.append(_order_batch(batch, interest, spec))

        # 兴趣间轮转，避免一个兴趣把名额占满；重复条目跨批只保留首次出现。
        merged: list[dict] = []
        seen: set[str] = set()
        depth = max((len(batch) for batch in ordered), default=0)
        for index in range(depth):
            for batch in ordered:
                if index >= len(batch):
                    continue
                poi = batch[index]
                key = str(poi.get("id") or poi.get("name") or "")
                if key and key in seen:
                    continue
                if key:
                    seen.add(key)
                merged.append(poi)
        if failed and not merged:
            raise FlyAIError("flyai_unavailable", 502)
        return merged[: self._config.max_pois], failed

    async def _search_hotels(
        self,
        city: str,
        query: ExploreQuery,
        pois: list[dict],
        degraded: list[str],
    ) -> list[dict]:
        if not (query.start_date and query.end_date):
            degraded.append("hotels:no-date")
            return []
        anchor = _text(pois[0].get("name")) if pois else ""
        try:
            found = await self._flyai.search_hotel(
                city,
                poi=anchor,
                check_in=query.start_date,
                check_out=query.end_date,
                max_price=query.max_price,
                limit=self._config.max_hotels,
            )
        except FlyAIError:
            degraded.append("hotels:unavailable")
            return []
        return found[: self._config.max_hotels]

    async def _search_flights(
        self,
        city: str,
        query: ExploreQuery,
        degraded: list[str],
    ) -> list[dict]:
        if not (query.origin and query.start_date):
            if not query.start_date:
                degraded.append("flights:no-date")
            return []
        try:
            found = await self._flyai.search_flight(
                query.origin,
                city,
                query.start_date,
                limit=self._config.max_flights,
            )
        except FlyAIError:
            degraded.append("flights:unavailable")
            return []
        return found[: self._config.max_flights]

    async def _search_trains(
        self,
        city: str,
        query: ExploreQuery,
        degraded: list[str],
    ) -> list[dict]:
        """火车票（高铁/动车）：国内短途出行的主要方式，与机票并列展示。"""
        search = getattr(self._flyai, "search_train", None)
        if search is None:  # 旧版检索客户端没有火车票能力：静默跳过，不影响其余结果
            return []
        if not (query.origin and query.start_date):
            if not query.start_date:
                degraded.append("trains:no-date")
            return []
        try:
            found = await search(query.origin, city, query.start_date, limit=self._config.max_trains)
        except FlyAIError:
            degraded.append("trains:unavailable")
            return []
        return list(found)[: self._config.max_trains]
"""空间感知领域服务：以用户当前位置为圆心，把飞猪 POI 与行程地点换算成"多远、在哪个方向"。

纯计算 + 至多一次 FlyAI POI 检索；不读环境变量、不关心 HTTP。
"""
from __future__ import annotations

import math
from typing import Any, Awaitable, Callable

try:
    from .city_coords import CITY_COORDS
    from .flyai_client import FlyAIError
except ImportError:  # 以顶层模块方式启动，如 uvicorn ai_service:app
    from city_coords import CITY_COORDS  # type: ignore[no-redef]
    from flyai_client import FlyAIError  # type: ignore[no-redef]

EARTH_RADIUS_M = 6371008.8
MIN_RADIUS_M = 100
MAX_RADIUS_M = 50_000
# 离哪座城市的中心不到这个距离，就算在那座城市：再远就可能认成邻市，宁可让人自己说
NEAREST_CITY_MAX_M = 60_000
# 半径内不足 3 处时自动放宽到 10 公里：飞猪按城市返回的是热门榜，未必都在脚下
WIDE_RADIUS_M = 10_000
WIDE_MIN_RESULTS = 3
FAR_MAX = 3
CANDIDATES_MAX = 40

# 八方位：北为 0°，顺时针
DIRECTIONS = ("北", "东北", "东", "东南", "南", "西南", "西", "西北")

# 客户端带来的候选点只保留这些字段，并按长度截断
_TEXT_LIMITS = {
    "id": 40,
    "name": 40,
    "address": 80,
    "category": 12,
    "description": 160,
    "mainPic": 300,
    "jumpUrl": 300,
    "rank": 8,
}


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _link(value: Any) -> str:
    """图片与跳转链接只放行 https，避免把别的协议带进页面。"""
    text = _text(value)
    return text if text.startswith("https://") else ""


def coord(value: Any) -> float | None:
    """经纬度：只接受范围内的数，0 视为缺失（FlyAI 对无坐标的条目返回 0）。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if number != number or number == 0:
        return None
    return number


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """球面距离（米）。"""
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlmb = math.radians(lng2 - lng1)
    half = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlmb / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(half)))


def bearing_deg(lat1: float, lng1: float, lat2: float, lng2: float) -> int:
    """起点到终点的方位角：北为 0°，顺时针，取整到 0-359。"""
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dlmb = math.radians(lng2 - lng1)
    x = math.sin(dlmb) * math.cos(phi2)
    y = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(dlmb)
    return int(round(math.degrees(math.atan2(x, y)))) % 360


def direction_label(bearing: float) -> str:
    return DIRECTIONS[int(((bearing + 22.5) % 360) // 45)]


def nearest_city(lat: float, lng: float) -> str:
    """当前位置在哪座城市：取最近且不超过 `NEAREST_CITY_MAX_M` 的城市中心，都不在范围内返回空串。

    浏览器自带的行政区地图只认到省级，用户不说城市名时靠这张离线坐标表补上。
    """
    best, best_distance = "", NEAREST_CITY_MAX_M
    for name, (city_lat, city_lng) in CITY_COORDS.items():
        distance = haversine_m(lat, lng, city_lat, city_lng)
        if distance < best_distance:
            best, best_distance = name, distance
    return best


def candidate(raw: Any) -> dict | None:
    """客户端带来的行程地点：有名字和坐标才算数。"""
    if not isinstance(raw, dict):
        return None
    lat, lng = coord(raw.get("lat")), coord(raw.get("lng"))
    name = _text(raw.get("name"))[: _TEXT_LIMITS["name"]]
    if lat is None or lng is None or not name:
        return None
    item = {key: _text(raw.get(key))[:limit] for key, limit in _TEXT_LIMITS.items()}
    item["jumpUrl"] = _link(raw.get("jumpUrl"))
    item["mainPic"] = _link(raw.get("mainPic"))
    item["name"], item["lat"], item["lng"] = name, lat, lng
    item["source"] = "trip"
    return item


def _merge(remote: list[dict], local: list[dict]) -> list[dict]:
    """飞猪结果与行程地点合并：同 id 或同名只留一条，资料以飞猪为准、坐标互补。"""
    merged: list[dict] = []
    index: dict[tuple[str, str], int] = {}

    def remember(item: dict, position: int) -> None:
        for field in ("id", "name"):
            value = item.get(field)
            if value:
                index.setdefault((field, value), position)

    for item in remote:
        if not isinstance(item, dict):
            continue
        position = index.get(("id", _text(item.get("id")))) if _text(item.get("id")) else None
        if position is None and _text(item.get("name")):
            position = index.get(("name", _text(item.get("name"))))
        if position is not None:
            continue
        entry = {key: _text(item.get(key))[:limit] for key, limit in _TEXT_LIMITS.items()}
        entry["jumpUrl"] = _link(item.get("jumpUrl"))
        entry["mainPic"] = _link(item.get("mainPic"))
        entry["lat"], entry["lng"] = coord(item.get("lat")), coord(item.get("lng"))
        entry["source"] = "flyai"
        remember(entry, len(merged))
        merged.append(entry)

    for item in local:
        position = index.get(("id", item["id"])) if item.get("id") else None
        if position is None:
            position = index.get(("name", item["name"]))
        if position is None:
            remember(item, len(merged))
            merged.append(dict(item))
            continue
        entry = merged[position]
        if entry.get("lat") is None or entry.get("lng") is None:
            entry["lat"], entry["lng"] = item["lat"], item["lng"]
    return merged


def _place(item: dict, lat: float, lng: float) -> dict | None:
    lat2, lng2 = item.get("lat"), item.get("lng")
    if lat2 is None or lng2 is None:
        return None
    bearing = bearing_deg(lat, lng, lat2, lng2)
    return dict(
        item,
        lat=lat2,
        lng=lng2,
        distanceM=int(round(haversine_m(lat, lng, lat2, lng2))),
        bearing=bearing,
        direction=direction_label(bearing),
    )


async def nearby(
    search_poi: Callable[..., Awaitable[list[dict]]] | None,
    lat: float,
    lng: float,
    *,
    city: str = "",
    radius: int = 3000,
    limit: int = 12,
    candidates: Any = None,
) -> dict:
    """附近地点：items 为半径内按距离升序；far 为"附近没有"时最近的几处兜底。

    没传城市名时按坐标反查，查到的城市随 `city` 回传，前端换范围时可以直接用。
    """
    raw_list = candidates if isinstance(candidates, list) else []
    local = [item for item in (candidate(raw) for raw in raw_list) if item][:CANDIDATES_MAX]
    radius = max(MIN_RADIUS_M, min(int(radius), MAX_RADIUS_M))
    limit = max(1, min(int(limit), CANDIDATES_MAX))

    degraded: list[str] = []
    remote: list[dict] = []
    city = _text(city)[:20] or nearest_city(lat, lng)
    if city and search_poi is not None:
        try:
            remote = await search_poi(city, keyword="", limit=CANDIDATES_MAX)
        except FlyAIError:
            degraded.append("poi:unavailable")
    elif not city:
        # 飞猪是按城市检索的：没认出城市就只列得出行程里的地点，如实告诉前端
        degraded.append("nearby:no-city")

    pool = _merge(remote, local)
    placed = [item for item in (_place(entry, lat, lng) for entry in pool) if item]
    placed.sort(key=lambda item: (item["distanceM"], item["name"]))

    used = radius
    within = [item for item in placed if item["distanceM"] <= used]
    if len(within) < WIDE_MIN_RESULTS and used < WIDE_RADIUS_M:
        used = WIDE_RADIUS_M
        within = [item for item in placed if item["distanceM"] <= used]
    items = within[:limit]
    far = [] if items else placed[:FAR_MAX]

    if remote and local:
        source = "mixed"
    elif remote:
        source = "flyai"
    elif local:
        source = "trip"
    else:
        source = "none"
    return {
        "city": city,
        "items": items,
        "far": far,
        "radius": used,
        "center": {"lat": lat, "lng": lng},
        "source": source,
        "degraded": degraded,
    }

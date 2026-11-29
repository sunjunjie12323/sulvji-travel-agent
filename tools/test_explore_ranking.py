"""探索结果相关性排序与兴趣轮转测试（C-EXPLORE-RANK@1）。

假 FlyAI 按兴趣映射返回预置批次，覆盖：跨兴趣轮转顺序、批次内相关优先、
零分结果不丢、重复条目只出现一次、失败兴趣的 degraded 语义不变。
"""
import asyncio
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
for _path in (ROOT, ROOT / "web"):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

try:
    from web.ai_config import load_config
    from web.explore_service import ExploreQuery, ExploreService
    from web.flyai_client import FlyAIError
    from web.guide_service import GuideService
except ModuleNotFoundError:  # 以顶层模块方式运行，如 python tools/test_explore_ranking.py
    from ai_config import load_config  # type: ignore[no-redef]
    from explore_service import ExploreQuery, ExploreService  # type: ignore[no-redef]
    from flyai_client import FlyAIError  # type: ignore[no-redef]
    from guide_service import GuideService  # type: ignore[no-redef]


class FakeFlyAI:
    """按 category / keyword 分派预置批次；`fail` 里的键命中即抛不可用。"""

    def __init__(self, *, by_category=None, by_keyword=None, fail=()):
        self.by_category = {key: list(value) for key, value in (by_category or {}).items()}
        self.by_keyword = {key: list(value) for key, value in (by_keyword or {}).items()}
        self.fail = set(fail)
        self.poi_calls = []

    def available(self):
        return True

    async def search_poi(self, city, *, category="", keyword="", limit=8):
        self.poi_calls.append({"city": city, "category": category, "keyword": keyword, "limit": limit})
        if "poi" in self.fail or category in self.fail or keyword in self.fail:
            raise FlyAIError("flyai_unavailable", 502)
        source = self.by_category.get(category, []) if category else self.by_keyword.get(keyword, [])
        return [dict(item) for item in source][:limit]

    async def search_hotel(self, city, *, poi="", check_in="", check_out="", max_price=None, limit=6):
        return []

    async def search_flight(self, origin, destination, dep_date, limit=5):
        return []


def _poi(poi_id, name, *, category="", description="", rank=None):
    item = {"id": poi_id, "name": name, "category": category, "description": description}
    if rank is not None:
        item["rank"] = rank
    return item


def _run(flyai, interests, *, max_pois=None):
    env = {"AI_PROVIDER": "none"}
    if max_pois is not None:
        env["AI_MAX_POIS"] = str(max_pois)
    service = ExploreService(flyai, GuideService(None), load_config(env))
    query = ExploreQuery(
        city="杭州",
        start_date="",
        end_date="",
        origin="",
        interests=tuple(interests),
        max_price=None,
        notes="",
    )
    return asyncio.run(service.run(query))


def _two_interest_flyai():
    return FakeFlyAI(
        by_category={
            "博物馆": [
                _poi("m-1", "浙江省博物馆", category="博物馆", rank=3),
                _poi("m-2", "杭州博物馆", category="博物馆", rank=1),
                _poi("m-3", "南宋官窑博物馆", category="博物馆"),
            ]
        },
        by_keyword={
            "夜游": [
                _poi("n-1", "西湖夜游码头", category="游船", rank=2),
                _poi("n-2", "运河夜游", category="游船"),
            ]
        },
    )


def test_two_interests_take_turns_in_round_robin_order():
    outcome = _run(_two_interest_flyai(), ["博物馆", "夜游"])

    # 每个兴趣先按相关度/rank 排好，再按第 1 轮、第 2 轮……交替取用。
    assert [poi["id"] for poi in outcome.pois] == ["m-2", "n-1", "m-1", "n-2", "m-3"]


def test_relevant_pois_come_before_unrelated_ones_in_a_batch():
    flyai = FakeFlyAI(
        by_keyword={
            "美食": [
                _poi("g-1", "工人文化宫", category="文化场馆", rank=1),
                _poi("g-2", "河坊街美食集市", category="美食街区", rank=4),
                _poi("g-3", "山味小馆", description="本地小吃与美食推荐"),
            ]
        }
    )

    outcome = _run(flyai, ["美食"])

    # g-2 / g-3 命中兴趣词，g-1 零分排最后；同分时 rank 小的优先。
    assert [poi["id"] for poi in outcome.pois] == ["g-2", "g-3", "g-1"]


def test_results_with_no_relevance_are_kept_not_filtered():
    flyai = FakeFlyAI(
        by_keyword={
            "人文": [
                _poi("h-1", "山人问樵", rank=2),
                _poi("h-2", "人文纪念园", rank=1),
                _poi("h-3", "工人俱乐部"),
            ]
        }
    )

    outcome = _run(flyai, ["人文"])

    assert len(outcome.pois) == 3
    assert [poi["id"] for poi in outcome.pois] == ["h-2", "h-1", "h-3"]


def test_round_robin_result_is_truncated_by_max_pois():
    outcome = _run(_two_interest_flyai(), ["博物馆", "夜游"], max_pois=3)

    assert [poi["id"] for poi in outcome.pois] == ["m-2", "n-1", "m-1"]


def test_duplicate_poi_across_interests_appears_once():
    shared = _poi("s-1", "西湖博物馆", category="博物馆")
    flyai = FakeFlyAI(
        by_category={"博物馆": [shared]},
        by_keyword={"夜游": [dict(shared)]},
    )

    outcome = _run(flyai, ["博物馆", "夜游"])

    assert [poi["id"] for poi in outcome.pois] == ["s-1"]


def test_failed_interest_keeps_degraded_semantics():
    flyai = FakeFlyAI(by_category={"博物馆": [_poi("m-1", "浙江省博物馆", category="博物馆")]})
    flyai.fail.add("夜游")

    outcome = _run(flyai, ["博物馆", "夜游"])

    assert [poi["id"] for poi in outcome.pois] == ["m-1"]
    assert outcome.degraded.count("poi:夜游") == 1


def test_all_interests_failed_still_raises_flyai_error():
    flyai = FakeFlyAI()
    flyai.fail.add("poi")

    with pytest.raises(FlyAIError):
        _run(flyai, ["博物馆", "夜游"])
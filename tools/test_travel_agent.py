"""旅行智能体新增能力的契约测试（飞猪 AI 旅行创新大赛版）。

覆盖：火车票归一化、语义搜索、Live 多帧、按地点讲解、一句话需求解析、
附近检索（距离与方位、按坐标认城市）、健康检查的能力声明，以及"一趟完整体验不会被限流卡住"。
与 test_ai_service.py 一样，模型与 FlyAI 全部用注入替身隔离：不触网、不需要密钥。
"""
import asyncio
import base64
import copy
import importlib
import importlib.util
import json
import os
import socket
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
for _path in (ROOT, ROOT / "web"):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))


def _load(module_name):
    try:
        return importlib.import_module(f"web.{module_name}")
    except ModuleNotFoundError:
        return importlib.import_module(module_name)


ai_service = _load("ai_service")
cities = _load("cities")
explore_service = _load("explore_service")
flyai_client = _load("flyai_client")
guide_service = _load("guide_service")
nearby_service = _load("nearby_service")
providers = _load("providers")

load_config = _load("ai_config").load_config
create_app = ai_service.create_app
ExploreService = explore_service.ExploreService
FlyAIClient = flyai_client.FlyAIClient
FlyAIConfig = flyai_client.FlyAIConfig
FlyAIError = flyai_client.FlyAIError
GuideService = guide_service.GuideService
ProviderError = providers.ProviderError

CST = timezone(timedelta(hours=8))
REQUEST_ID = __import__("re").compile(r"^r-[0-9a-f]{8}$")


def _data_url(tag: str) -> str:
    return "data:image/jpeg;base64," + base64.b64encode(tag.encode()).decode()


IMAGE = _data_url("keyframe")
FRAME_A = _data_url("frame-a")
FRAME_B = _data_url("frame-b")


# ---------------------------------------------------------------- 替身


class FakeProvider:
    """按 model 返回预置 JSON；记录每次调用的消息。"""

    def __init__(self, *, vision=None, text=None, error=None):
        self.name = "fake"
        self.vision_model = "fake-vision"
        self.text_model = "fake-text"
        self._vision = copy.deepcopy(vision)
        self._text = copy.deepcopy(text)
        self.error = error
        self.calls = []

    async def chat(self, messages, *, model, temperature, json_mode, max_tokens=1600):
        self.calls.append({"messages": copy.deepcopy(messages), "model": model, "max_tokens": max_tokens})
        if self.error is not None:
            raise self.error
        if model == self.vision_model:
            return copy.deepcopy(self._vision)
        return copy.deepcopy(self._text)

    async def chat_text(self, messages, *, model, temperature, max_tokens=300):
        return "一张湖边的照片"

    async def aclose(self):
        return None


class FakeFlyAI:
    """FlyAI 替身：记录各类检索的调用参数，可按类别注入失败或撤掉某项能力。"""

    def __init__(
        self,
        *,
        pois=None,
        hotels=None,
        flights=None,
        trains=None,
        advice="## 飞猪建议\n- 西湖边住宿\n[预订](https://m.fliggy.com/hotel)",
        available=True,
        with_train=True,
        with_ai=True,
    ):
        self.pois = list(pois or [])
        self.hotels = list(hotels or [])
        self.flights = list(flights or [])
        self.trains = list(trains or [])
        self.advice = advice
        self.is_available = available
        self.fail = set()
        self.calls = {"poi": [], "hotel": [], "flight": [], "train": [], "ai": []}
        if not with_train:
            self.search_train = None
        if not with_ai:
            self.search_ai = None

    def available(self):
        return self.is_available

    async def search_poi(self, city, *, category="", keyword="", limit=8):
        self.calls["poi"].append({"city": city, "category": category, "keyword": keyword, "limit": limit})
        if "poi" in self.fail:
            raise FlyAIError("flyai_unavailable", 502)
        return [dict(item) for item in self.pois][:limit]

    async def search_hotel(self, city, *, poi="", check_in="", check_out="", max_price=None, limit=6):
        self.calls["hotel"].append({"city": city, "limit": limit})
        return [dict(item) for item in self.hotels][:limit]

    async def search_flight(self, origin, destination, dep_date, limit=5):
        self.calls["flight"].append({"origin": origin, "destination": destination, "dep_date": dep_date, "limit": limit})
        if "flight" in self.fail:
            raise FlyAIError("flyai_unavailable", 502)
        return [dict(item) for item in self.flights][:limit]

    async def search_train(self, origin, destination, dep_date, limit=5):
        self.calls["train"].append({"origin": origin, "destination": destination, "dep_date": dep_date, "limit": limit})
        if "train" in self.fail:
            raise FlyAIError("flyai_unavailable", 502)
        return [dict(item) for item in self.trains][:limit]

    async def search_ai(self, query):
        self.calls["ai"].append(query)
        if "ai" in self.fail:
            raise FlyAIError("flyai_unavailable", 502)
        return self.advice


# ---------------------------------------------------------------- 工具


def _client(*, guide=None, explore=None, flyai=None, provider=None):
    config = load_config({"AI_PROVIDER": "none"})
    services = {}
    for key, value in (("guide", guide), ("explore", explore), ("flyai", flyai), ("provider", provider)):
        if value is not None:
            services[key] = value
    return TestClient(create_app(config, services)), config


def _error(response, status, code):
    assert response.status_code == status, response.text
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == code
    assert isinstance(body["error"]["message"], str) and body["error"]["message"]
    assert REQUEST_ID.fullmatch(body["requestId"])


def _poi(pid, name, lat, lng):
    return {
        "id": pid,
        "name": name,
        "address": "杭州市",
        "category": "景点",
        "description": "示例说明",
        "mainPic": "",
        "jumpUrl": "https://m.fliggy.com/poi",
        "lat": lat,
        "lng": lng,
        "rank": "1",
    }


def _start():
    return date.today() + timedelta(days=5)


def _explore_payload(**overrides):
    start = _start()
    payload = {
        "city": "杭州",
        "startDate": start.isoformat(),
        "endDate": (start + timedelta(days=2)).isoformat(),
        "origin": "上海",
        "interests": ["博物馆"],
        "maxPrice": 800,
        "notes": "",
    }
    payload.update(overrides)
    return payload


def _segment(no, dep, dep_time, arr, arr_time, *, kind="高铁", seat="二等座", day=None):
    base = (day or _start()).isoformat()
    return {
        "marketingTransportName": kind,
        "marketingTransportNo": no,
        "depStationName": dep,
        "depDateTime": f"{base} {dep_time}:00",
        "arrStationName": arr,
        "arrDateTime": f"{base} {arr_time}:00",
        "seatClassName": seat,
    }


def _weekend(today, extra):
    """与实现无关的独立推算：本周六（或下周六）与周日。"""
    to_saturday = (5 - today.weekday()) % 7
    start = today + timedelta(days=(to_saturday or 7) + extra)
    return start.isoformat(), (start + timedelta(days=1)).isoformat()


class CliRecorder:
    def __init__(self):
        self.calls = []
        self.stdout = ""

    def __call__(self, command, args):
        self.calls.append([command, *args])
        return 0, self.stdout.encode("utf-8"), 0.01


@pytest.fixture
def cli(monkeypatch):
    recorder = CliRecorder()
    client = FlyAIClient(FlyAIConfig(bundle_path="unused-bundle.cjs", timeout=5.0, cache_ttl=0.0))
    monkeypatch.setattr(client, "_exec_cli", recorder)
    return client, recorder


def _after(command, flag):
    assert flag in command, f"{flag} missing from {command}"
    return command[command.index(flag) + 1]


PHOTO_RAW = {
    "title": "断桥",
    "place": {"name": "断桥残雪", "city": "杭州", "province": "浙江", "country": "中国"},
    "summary": "白堤东端的石拱桥。",
    "confidence": 0.9,
    "facts": [{"text": "现存桥体为近代重修。", "source": {"name": "官方文旅", "url": "https://lvyou.example/bridge"}}],
    "legends": [],
    "versions": {"child": "儿童版。", "pro": "专业版。", "story": "故事版。"},
    "questions": ["为什么叫断桥？"],
    "spoken": "你眼前就是断桥。",
}

PLACE_RAW = {
    "title": "苏堤春晓",
    "place": {"name": "苏堤春晓", "city": "", "province": "", "country": "中国"},
    "summary": "西湖十景之一，纵贯西湖南北。",
    "confidence": 0.82,
    "facts": [{"text": "北宋元祐年间疏浚西湖时堆筑而成。", "source": {"name": "官方文旅", "url": "https://lvyou.example/causeway"}}],
    "legends": [],
    "versions": {"child": "给孩子讲的版本。", "pro": "专业版正文。", "story": "故事版正文。"},
    "questions": ["苏堤为什么叫苏堤？"],
    "spoken": "你现在站在苏堤上。",
}


# ---------------------------------------------------------------- 火车票与语义搜索


def test_search_train_normalizes_direct_and_transfer(cli):
    client, recorder = cli
    recorder.stdout = json.dumps(
        {
            "data": {
                "itemList": [
                    {
                        "journeys": [
                            {
                                "journeyType": "直达",
                                "totalDuration": 253,
                                "segments": [_segment("G1778", "武汉", "10:05", "杭州东", "15:16")],
                            }
                        ],
                        "price": "3xx",
                        "jumpUrl": "https://m.fliggy.com/train",
                    },
                    {
                        "journeys": [
                            {
                                "journeyType": "中转",
                                "totalDuration": 90,
                                "segments": [
                                    _segment("G1", "武汉", "08:00", "南京南", "09:00"),
                                    _segment("G2", "南京南", "09:30", "杭州东", "10:30"),
                                ],
                            }
                        ],
                        "price": "5xx",
                        "jumpUrl": "",
                    },
                    {"journeys": []},
                    {"journeys": [{"segments": [{"depStationName": "武汉"}]}], "price": "1xx"},
                ]
            }
        },
        ensure_ascii=False,
    )
    dep_date = _start().isoformat()
    trains = asyncio.run(client.search_train("武汉", "杭州", dep_date, limit=5))

    assert trains == [
        {
            "trainNo": "G1778",
            "type": "高铁",
            "depStation": "武汉",
            "depTime": "10:05",
            "arrStation": "杭州东",
            "arrTime": "15:16",
            "duration": "4小时13分",
            "seatClass": "二等座",
            "price": "3xx",
            "transfer": "直达",
            "jumpUrl": "https://m.fliggy.com/train",
        },
        {
            "trainNo": "G1/G2",
            "type": "高铁",
            "depStation": "武汉",
            "depTime": "08:00",
            "arrStation": "杭州东",
            "arrTime": "10:30",
            "duration": "1小时30分",
            "seatClass": "二等座",
            "price": "5xx",
            "transfer": "中转",
            "jumpUrl": "",
        },
    ]
    command = recorder.calls[-1]
    assert "search-train" in command
    assert _after(command, "--origin") == "武汉"
    assert _after(command, "--destination") == "杭州"
    assert _after(command, "--dep-date") == dep_date


def test_search_train_omits_past_departure_date(cli):
    client, recorder = cli
    recorder.stdout = json.dumps({"data": {"itemList": []}})
    asyncio.run(client.search_train("武汉", "杭州", "2000-01-01"))
    assert "--dep-date" not in recorder.calls[-1]


def test_search_ai_returns_text_and_passes_query(cli):
    client, recorder = cli
    recorder.stdout = json.dumps({"data": "  ## 建议\n住西湖边  "}, ensure_ascii=False)
    assert asyncio.run(client.search_ai("杭州周末 住西湖边")) == "## 建议\n住西湖边"
    assert _after(recorder.calls[-1], "--query") == "杭州周末 住西湖边"

    recorder.stdout = json.dumps({"data": "   "})
    with pytest.raises(FlyAIError) as error:
        asyncio.run(client.search_ai("杭州周末"))
    assert error.value.code == "flyai_unavailable"


# ---------------------------------------------------------------- 拍照讲解 · Live 多帧


def test_guide_sends_live_frames_after_keyframe():
    provider = FakeProvider(vision=PHOTO_RAW)
    client, _ = _client(guide=GuideService(provider), provider=provider)

    body = client.post("/guide", json={"image": IMAGE, "frames": [FRAME_A, FRAME_B], "city": "杭州"}).json()
    guide = body["guide"]
    assert body["ok"] is True
    assert guide["title"] == "断桥"
    assert "mode" not in guide and "frames" not in body  # 返回契约不变，也不回传图片

    content = provider.calls[0]["messages"][0]["content"]
    assert "Live" in content[0]["text"] and "杭州" in content[0]["text"]
    assert [part["image_url"]["url"] for part in content[1:]] == [IMAGE, FRAME_A, FRAME_B]
    assert provider.calls[0]["model"] == provider.vision_model


def test_guide_without_frames_keeps_single_image_request():
    provider = FakeProvider(vision=PHOTO_RAW)
    client, _ = _client(guide=GuideService(provider), provider=provider)

    assert client.post("/guide", json={"image": IMAGE}).status_code == 200
    content = provider.calls[0]["messages"][0]["content"]
    assert "Live" not in content[0]["text"]
    assert [part["image_url"]["url"] for part in content[1:]] == [IMAGE]


def test_guide_caps_frames_and_rejects_invalid_ones():
    provider = FakeProvider(vision=PHOTO_RAW)
    client, _ = _client(guide=GuideService(provider), provider=provider)

    frames = [FRAME_A, FRAME_B, _data_url("c"), _data_url("d"), _data_url("e")]
    assert client.post("/guide", json={"image": IMAGE, "frames": frames}).status_code == 200
    assert len(provider.calls[0]["messages"][0]["content"]) == 1 + 1 + 3  # 文本 + 关键帧 + 3 帧

    _error(client.post("/guide", json={"image": IMAGE, "frames": ["https://example.com/a.jpg"]}), 400, "bad_request")
    _error(client.post("/guide", json={"image": IMAGE, "frames": [42]}), 400, "bad_request")


# ---------------------------------------------------------------- 按地点讲解


def test_guide_place_builds_from_name_without_image():
    provider = FakeProvider(text=PLACE_RAW)
    client, _ = _client(guide=GuideService(provider), provider=provider)

    response = client.post("/guide/place", json={"name": " 苏堤 ", "city": "杭州", "province": "浙江"})
    assert response.status_code == 200
    guide = response.json()["guide"]
    assert guide["mode"] == "place"
    assert guide["title"] == "苏堤春晓"
    # 地点以用户点名的为准；模型没写省市时用线索补上
    assert guide["place"] == {"name": "苏堤", "city": "杭州", "province": "浙江", "country": "中国"}
    assert guide["confidence"] == 0.82
    assert guide["facts"][0]["source"]["url"] == "https://lvyou.example/causeway"
    assert guide["spoken"] == "你现在站在苏堤上。"

    call = provider.calls[0]
    assert call["model"] == provider.text_model
    prompt = call["messages"][0]["content"]
    assert "地点：苏堤" in prompt and "城市=杭州" in prompt


def test_guide_place_reports_unknown_place_as_404():
    unknown = dict(PLACE_RAW, summary="暂未收录这个地点的讲解")
    provider = FakeProvider(text=unknown)
    client, _ = _client(guide=GuideService(provider), provider=provider)
    _error(client.post("/guide/place", json={"name": "不存在的巷子"}), 404, "ai_place_unknown")


def test_guide_place_validates_input_and_provider():
    provider = FakeProvider(text=PLACE_RAW)
    client, _ = _client(guide=GuideService(provider), provider=provider)
    _error(client.post("/guide/place", json={"name": "   "}), 400, "bad_request")
    assert provider.calls == []

    offline, _ = _client(guide=GuideService(None))
    _error(offline.post("/guide/place", json={"name": "苏堤"}), 503, "ai_not_configured")


# ---------------------------------------------------------------- 一句话需求解析


def test_parse_uses_model_and_trusts_rule_dates():
    today = datetime.now(CST).date()
    provider = FakeProvider(
        text={
            "city": "杭州",
            "startDate": "2099-01-01",
            "endDate": "2099-01-02",
            "origin": "",
            "maxPrice": 600,
            "interests": ["自然风光", "白名单外的标签"],
            "notes": "带爸妈，住西湖边",
        }
    )
    client, _ = _client(guide=GuideService(provider), provider=provider)

    body = client.post("/explore/parse", json={"text": "下周末带爸妈去杭州，住西湖边，预算600"}).json()
    assert body == {
        "ok": True,
        "form": {
            "city": "杭州",
            "startDate": _weekend(today, 7 if today.weekday() <= 5 else 0)[0],
            "endDate": _weekend(today, 7 if today.weekday() <= 5 else 0)[1],
            "maxPrice": 600,
            "interests": ["自然风光"],
            "notes": "带爸妈，住西湖边",
        },
        "by": "model",
        "requestId": body["requestId"],
    }
    assert provider.calls[0]["model"] == provider.text_model
    prompt = provider.calls[0]["messages"][0]["content"]
    assert today.isoformat() in prompt and "博物馆" in prompt  # 带上今天与兴趣白名单


def test_parse_fixes_reversed_dates_from_model():
    provider = FakeProvider(text={"city": "成都", "startDate": "2099-05-05", "endDate": "2099-05-01"})
    client, _ = _client(guide=GuideService(provider), provider=provider)
    form = client.post("/explore/parse", json={"text": "下个月去成都走一走"}).json()["form"]
    assert form == {"city": "成都", "startDate": "2099-05-05", "endDate": "2099-05-05"}


def test_parse_falls_back_to_rules_without_model():
    today = datetime.now(CST).date()
    client, _ = _client(guide=GuideService(None))

    body = client.post("/explore/parse", json={"text": "这个周末从武汉去杭州玩两天，想看博物馆，预算500"}).json()
    start, end = _weekend(today, 0)
    assert body["by"] == "rule"
    assert body["form"] == {
        "startDate": start,
        "endDate": end,
        "city": "杭州",
        "origin": "武汉",
        "maxPrice": 500,
        "interests": ["博物馆"],
    }

    nothing = client.post("/explore/parse", json={"text": "随便走走"}).json()
    assert nothing == {"ok": True, "form": None, "by": "rule", "requestId": nothing["requestId"]}


def test_parse_model_failure_degrades_to_rules():
    provider = FakeProvider(error=ProviderError("ai_upstream_error", 502))
    client, _ = _client(guide=GuideService(provider), provider=provider)
    body = client.post("/explore/parse", json={"text": "明天去苏州看园林"}).json()
    tomorrow = (datetime.now(CST).date() + timedelta(days=1)).isoformat()
    assert body["by"] == "rule"
    assert body["form"] == {"startDate": tomorrow, "endDate": tomorrow, "city": "苏州"}


# 模型通道不可用、只能靠规则时，最常见的说法也要能解析出日期——否则后面的高铁、酒店检索全部没有日期可用。
# 2026-11-27 是星期五。
@pytest.mark.parametrize(
    ("text", "start", "end"),
    [
        ("下周六从武汉去杭州，带爸妈玩两天", "2026-12-05", "2026-12-06"),  # 下一周的周六；「两天」
        ("下周一出发去成都，十二天", "2026-11-30", "2026-12-11"),  # 下一周的周一是 30 号
        ("下下周一去北京", "2026-12-07", "2026-12-07"),
        ("这周五晚上的高铁去苏州", "2026-11-27", "2026-11-27"),  # 就是今天；「五晚」不是住五晚
        ("周日去青岛看海", "2026-11-29", "2026-11-29"),  # 最近的一个周日
        ("周六日去青岛看海", "2026-11-28", "2026-11-28"),  # 「六日」不是六天
        ("12月5日去广州吃早茶", "2026-12-05", "2026-12-05"),
        ("1月2日去哈尔滨，玩五日", "2027-01-02", "2027-01-06"),  # 今年的已过，算明年
        ("三天后去南京，住两晚", "2026-11-30", "2026-12-02"),  # 「三天后」是日期；两晚是三天
        ("3天后去南京", "2026-11-30", "2026-11-30"),
        ("下个月去成都走一走", "", ""),  # 说不清的就留空，交给模型或在表单里补
        ("去杭州玩三天", "", ""),  # 只有天数没有出发日
    ],
)
def test_rule_dates_cover_common_sayings(text, start, end):
    interests = list(load_config({"AI_PROVIDER": "none"}).interests)
    form = guide_service.rule_parse(text, interests, date(2026, 11, 27))
    assert (form.get("startDate", ""), form.get("endDate", "")) == (start, end)


def test_rule_dates_on_a_sunday():
    interests = list(load_config({"AI_PROVIDER": "none"}).interests)
    form = guide_service.rule_parse("周六去杭州玩两天", interests, date(2026, 11, 29))
    assert (form["startDate"], form["endDate"]) == ("2026-12-05", "2026-12-06")  # 周六已过，顺延到下周
    form = guide_service.rule_parse("这周日下午回武汉", interests, date(2026, 11, 29))
    assert (form["startDate"], form["endDate"]) == ("2026-11-29", "2026-11-29")


def test_rule_parse_understands_everyday_interest_sayings():
    """不调模型时，兴趣除标签名外还认几种常见说法；没说就不乱选。"""
    interests = list(load_config({"AI_PROVIDER": "none"}).interests)
    today = date(2026, 11, 27)

    def picked(text):
        return guide_service.rule_parse(text, interests, today).get("interests", [])

    assert picked("下周六去杭州，想逛逛老街") == ["小众街区"]
    assert picked("下周六去杭州，我是二次元，想看漫展") == ["动漫"]
    assert picked("下周六去杭州，喜欢动漫和小众街区") == ["小众街区", "动漫"]  # 顺序跟随白名单
    assert picked("下周六去杭州，带爸妈") == []
    # 说法只为白名单里有的标签服务：运营删掉某个兴趣后，说法不会凭空造出它
    assert guide_service.rule_parse("去逛老街", ["博物馆"], today).get("interests", []) == []


def test_parse_rejects_empty_text():
    client, _ = _client(guide=GuideService(None))
    _error(client.post("/explore/parse", json={"text": "   "}), 400, "bad_request")


@pytest.mark.parametrize(
    ("text", "city", "origin"),
    [
        ("明天去苏州看园林", "苏州", ""),
        ("带爸妈去杭州住西湖边，预算600", "杭州", ""),
        ("下周末从成都飞三亚，住海棠湾", "三亚", "成都"),
        ("这个周末武汉去杭州，想看博物馆", "杭州", "武汉"),
        ("我下个月去云南大理，顺便去丽江", "大理", ""),
        ("从贵州贵阳出发去荔波小七孔", "荔波", "贵阳"),
        ("去上海迪士尼玩两天", "上海", ""),
        ("想去西湖边住两晚", "", ""),  # 城市表没有、正则也不该把「西湖边」当成城市
        ("帮同事看一下方案，周末再说", "", ""),  # 日常词不该被误认成地名
        ("去义乌逛国际商贸城", "义乌", ""),  # 城市表外的地名交给正则兜底
    ],
)
def test_rule_parse_splits_destination_and_origin(text, city, origin):
    form = guide_service.rule_parse(text, list(load_config({"AI_PROVIDER": "none"}).interests), date.today())
    assert form.get("city", "") == city
    assert form.get("origin", "") == origin


# ---------------------------------------------------------------- 飞猪语义搜索


def test_search_returns_flyai_advice():
    flyai = FakeFlyAI()
    client, _ = _client(flyai=flyai)
    response = client.post("/search", json={"query": " 杭州周末 住西湖边 "})
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True and body["query"] == "杭州周末 住西湖边"
    assert body["text"] == flyai.advice
    assert flyai.calls["ai"] == ["杭州周末 住西湖边"]


def test_search_validates_query_and_requires_flyai():
    client, _ = _client(flyai=FakeFlyAI())
    _error(client.post("/search", json={"query": "杭"}), 400, "bad_request")

    _error(_client(flyai=FakeFlyAI(with_ai=False))[0].post("/search", json={"query": "杭州周末"}), 502, "flyai_unavailable")
    _error(_client(flyai=FakeFlyAI(available=False))[0].post("/search", json={"query": "杭州周末"}), 502, "flyai_unavailable")

    failing = FakeFlyAI()
    failing.fail.add("ai")
    _error(_client(flyai=failing)[0].post("/search", json={"query": "杭州周末"}), 502, "flyai_unavailable")


# ---------------------------------------------------------------- 空间感知 · 附近


def test_geo_math_matches_known_distances_and_bearings():
    assert 111_000 < nearby_service.haversine_m(0, 0, 0, 1) < 111_400
    assert 111_000 < nearby_service.haversine_m(30, 120, 31, 120) < 111_400
    assert nearby_service.haversine_m(30, 120, 30, 120) == 0

    assert nearby_service.bearing_deg(0, 0, 1, 0) == 0
    assert nearby_service.bearing_deg(0, 0, 0, 1) == 90
    assert nearby_service.bearing_deg(0, 0, -1, 0) == 180
    assert nearby_service.bearing_deg(0, 0, 0, -1) == 270
    assert nearby_service.bearing_deg(0, 0, 1, 1) == 45

    assert [nearby_service.direction_label(deg) for deg in (0, 45, 135, 225, 300, 337, 338)] == [
        "北", "东北", "东南", "西南", "西北", "西北", "北",
    ]


def test_nearby_sorts_by_distance_with_direction():
    flyai = FakeFlyAI(
        pois=[
            _poi("east", "东边的桥", 30.25, 120.1625),
            _poi("southwest", "西南的园子", 30.243, 120.139),
            _poi("north", "北边的塔", 30.2545, 120.15),
            _poi("nowhere", "没有坐标的店", 0, 0),
        ]
    )
    client, _ = _client(flyai=flyai)

    response = client.post("/nearby", json={"lat": 30.25, "lng": 120.15, "city": "杭州"})
    assert response.status_code == 200
    body = response.json()
    assert [item["name"] for item in body["items"]] == ["北边的塔", "东边的桥", "西南的园子"]
    assert [item["direction"] for item in body["items"]] == ["北", "东", "西南"]
    assert [item["bearing"] for item in body["items"]] == [0, 90, 234]
    north, east, southwest = (item["distanceM"] for item in body["items"])
    assert abs(north - 500) < 20
    assert abs(east - 1199) < 25
    assert abs(southwest - 1312) < 30
    assert body["radius"] == 3000
    assert body["source"] == "flyai"
    assert body["center"] == {"lat": 30.25, "lng": 120.15}
    assert body["far"] == [] and body["degraded"] == []
    assert flyai.calls["poi"] == [{"city": "杭州", "category": "", "keyword": "", "limit": nearby_service.CANDIDATES_MAX}]
    assert set(body["items"][0]) == {
        "id", "name", "address", "category", "description", "mainPic", "jumpUrl", "rank", "source", "lat", "lng",
        "distanceM", "bearing", "direction",
    }


def test_nearby_merges_trip_places_and_widens_radius():
    flyai = FakeFlyAI(
        pois=[
            _poi("a", "近处的塔", 30.2545, 120.15),
            _poi("b", "行程里的老街", 0, 0),
            _poi("c", "很远的山", 30.6, 120.6),
        ]
    )
    client, _ = _client(flyai=flyai)

    body = client.post(
        "/nearby",
        json={
            "lat": 30.25,
            "lng": 120.15,
            "city": "杭州",
            "candidates": [{"name": "行程里的老街", "lat": 30.252, "lng": 120.152}],
        },
    ).json()
    assert [item["name"] for item in body["items"]] == ["行程里的老街", "近处的塔"]
    old_street = body["items"][0]
    assert old_street["id"] == "b" and old_street["source"] == "flyai"  # 资料取飞猪，坐标来自行程地点
    assert old_street["lat"] == 30.252 and old_street["lng"] == 120.152
    assert old_street["direction"] == "东北"
    assert body["radius"] == 10_000  # 3 公里内不足 3 处，自动放宽
    assert body["source"] == "mixed"
    assert body["far"] == []


def test_nearby_without_city_uses_trip_places_only():
    """坐标离表里每座城市都太远（塔克拉玛干），又没说城市：只给行程里的地点，并说明原因。"""
    assert nearby_service.nearest_city(39.5, 88.0) == ""
    flyai = FakeFlyAI()
    client, _ = _client(flyai=flyai)

    body = client.post(
        "/nearby",
        json={"lat": 39.5, "lng": 88.0, "candidates": [{"name": "住处", "lat": 39.5, "lng": 88.0}]},
    ).json()
    assert body["ok"] is True
    assert body["city"] == ""
    assert [item["name"] for item in body["items"]] == ["住处"]
    assert body["items"][0]["distanceM"] == 0 and body["items"][0]["source"] == "trip"
    assert body["source"] == "trip"
    assert body["degraded"] == ["nearby:no-city"]  # 没认出城市：如实说明列的只是行程里的地点
    assert flyai.calls["poi"] == []


def test_nearby_looks_up_the_city_from_coordinates():
    """浏览器的行政区地图只认到省级：请求没带城市时，按坐标认出城市再检索，并把城市名回传。"""
    flyai = FakeFlyAI(pois=[_poi("a", "近处的塔", 30.2545, 120.15)])
    client, _ = _client(flyai=flyai)

    body = client.post("/nearby", json={"lat": 30.25, "lng": 120.15}).json()
    assert body["city"] == "杭州"
    assert [item["name"] for item in body["items"]] == ["近处的塔"]
    assert body["degraded"] == []
    assert flyai.calls["poi"] == [{"city": "杭州", "category": "", "keyword": "", "limit": nearby_service.CANDIDATES_MAX}]

    # 前端或用户已经说了城市：以它为准，不被坐标改写
    flyai.calls["poi"].clear()
    told = client.post("/nearby", json={"lat": 30.25, "lng": 120.15, "city": " 绍兴 "}).json()
    assert told["city"] == "绍兴"
    assert [call["city"] for call in flyai.calls["poi"]] == ["绍兴"]


def test_nearest_city_covers_every_city_and_prefers_the_closest():
    """坐标表要盖住 cities.CITIES 里的每一座城；认城市取最近的，离谁都不挨着就不认。"""
    names = set(nearby_service.CITY_COORDS)
    assert names == set(cities.CITIES)
    points = list(nearby_service.CITY_COORDS.values())
    assert all(18 <= lat <= 54 and 73 <= lng <= 136 for lat, lng in points)
    # 两座城不该挤到同一个点上（珠海与澳门相邻，也还有 8.8 公里）：同名村冒名顶替时会先在这里露馅
    closest = min(
        nearby_service.haversine_m(a[0], a[1], b[0], b[1]) for i, a in enumerate(points) for b in points[i + 1 :]
    )
    assert closest > 5_000

    assert nearby_service.nearest_city(30.255, 120.145) == "杭州"    # 西湖白堤
    assert nearby_service.nearest_city(30.59, 114.3) == "武汉"
    assert nearby_service.nearest_city(39.9042, 116.4074) == "北京"
    assert nearby_service.nearest_city(31.2397, 121.4998) == "上海"  # 外滩
    # 昆山夹在苏州与上海之间，离苏州更近：取最近的，而不是先遇到的
    assert nearby_service.nearest_city(31.3860, 120.9880) == "苏州"
    assert nearby_service.nearest_city(39.5, 88.0) == ""


def test_nearby_reports_missing_city_and_flyai_failure():
    flyai = FakeFlyAI()
    client, _ = _client(flyai=flyai)

    empty = client.post("/nearby", json={"lat": 39.5, "lng": 88.0}).json()
    assert empty["items"] == [] and empty["source"] == "none"
    assert empty["city"] == "" and empty["degraded"] == ["nearby:no-city"]

    flyai.fail.add("poi")
    failed = client.post("/nearby", json={"lat": 30.25, "lng": 120.15, "city": "杭州"}).json()
    assert failed["ok"] is True and failed["items"] == []
    assert failed["degraded"] == ["poi:unavailable"]


def test_nearby_lists_nearest_when_nothing_is_close():
    flyai = FakeFlyAI(pois=[_poi("far", "很远的山", 30.6, 120.6), _poi("farther", "更远的寺", 30.7, 120.7)])
    client, _ = _client(flyai=flyai)

    body = client.post("/nearby", json={"lat": 30.25, "lng": 120.15, "city": "杭州"}).json()
    assert body["items"] == []
    assert [item["name"] for item in body["far"]] == ["很远的山", "更远的寺"]
    assert body["far"][0]["distanceM"] > 50_000


def test_nearby_rejects_bad_coordinates_and_sanitizes_candidate_links():
    client, _ = _client(flyai=FakeFlyAI())
    for payload in ({"lng": 120.15}, {"lat": 999, "lng": 120.15}, {"lat": "abc", "lng": 120.15}, {"lat": 30.25, "lng": 200}):
        _error(client.post("/nearby", json=payload), 400, "bad_request")

    body = client.post(
        "/nearby",
        json={
            "lat": 30.25,
            "lng": 120.15,
            "candidates": [
                {"name": "住处", "lat": 30.25, "lng": 120.15, "jumpUrl": "javascript:alert(1)", "mainPic": "http://x/y.jpg"},
                {"name": "没有坐标", "lat": 0, "lng": 0},
                "字符串",
            ],
        },
    ).json()
    assert [item["name"] for item in body["items"]] == ["住处"]
    assert body["items"][0]["jumpUrl"] == "" and body["items"][0]["mainPic"] == ""


# ---------------------------------------------------------------- 探索 · 火车票与站点坐标


def test_explore_returns_trains_and_stop_coordinates():
    train = {
        "trainNo": "G1778",
        "type": "高铁",
        "depStation": "上海虹桥",
        "depTime": "08:10",
        "arrStation": "杭州东",
        "arrTime": "09:20",
        "duration": "1小时10分",
        "seatClass": "二等座",
        "price": "7x",
        "transfer": "直达",
        "jumpUrl": "https://m.fliggy.com/train",
    }
    flyai = FakeFlyAI(
        pois=[_poi("p1", "西湖", 30.25, 120.15), _poi("p2", "灵隐寺", 30.24, 120.1)],
        flights=[{"airline": "东航", "flightNo": "MU5137", "depTime": "08:00", "arrTime": "09:15", "price": "520", "jumpUrl": ""}],
        trains=[train],
    )
    client, config = _client(guide=GuideService(None), flyai=flyai)

    body = client.post("/explore", json=_explore_payload()).json()
    assert body["trains"] == [train]
    assert body["flights"][0]["flightNo"] == "MU5137"
    assert flyai.calls["train"] == [{"origin": "上海", "destination": "杭州", "dep_date": _start().isoformat(), "limit": config.max_trains}]
    assert config.max_trains == 4

    stops = [stop for day in body["plan"]["days"] for stop in day["stops"]]
    assert [(stop["name"], stop["lat"], stop["lng"]) for stop in stops] == [("西湖", 30.25, 120.15), ("灵隐寺", 30.24, 120.1)]


def test_explore_train_failure_degrades_without_breaking_flights():
    flyai = FakeFlyAI(
        pois=[_poi("p1", "西湖", 30.25, 120.15)],
        flights=[{"airline": "东航", "flightNo": "MU5137", "depTime": "08:00", "arrTime": "09:15", "price": "520", "jumpUrl": ""}],
        trains=[{"trainNo": "G1"}],
    )
    flyai.fail.add("train")
    client, _ = _client(guide=GuideService(None), flyai=flyai)

    body = client.post("/explore", json=_explore_payload()).json()
    assert body["ok"] is True
    assert body["trains"] == [] and len(body["flights"]) == 1
    assert "trains:unavailable" in body["degraded"]
    assert "flights:unavailable" not in body["degraded"]


def test_explore_without_origin_skips_transport_search():
    flyai = FakeFlyAI(pois=[_poi("p1", "西湖", 30.25, 120.15)], trains=[{"trainNo": "G1"}])
    client, _ = _client(guide=GuideService(None), flyai=flyai)

    body = client.post("/explore", json=_explore_payload(origin="")).json()
    assert body["trains"] == []
    assert flyai.calls["train"] == [] and flyai.calls["flight"] == []
    assert "trains:no-date" not in body["degraded"]


# ---------------------------------------------------------------- 健康检查


def test_health_declares_new_features():
    client, _ = _client()
    body = client.get("/health").json()
    assert body["features"] == [
        "guide.frames",
        "guide.place",
        "guide.profile",
        "explore.trains",
        "explore.parse",
        "search",
        "nearby",
    ]
    assert body["ok"] is True and body["configured"] is False


# ---------------------------------------------------------------- 限流额度
# 行前 → 行中 → 行后一趟下来会有十几次 AI 调用（解析、探索、附近检索、逐个地点讲解）。
# 原来的额度按"每次会话两三次调用"设计，演示到一半就会 429，所以这里把额度也当成契约来守。


def _load_file(relative, name):
    """按文件路径重新执行一遍模块：限流常量在导入时读环境变量，需要干净的一份来验证。"""
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_default_budget_covers_one_full_journey(monkeypatch):
    monkeypatch.delenv("AI_RATE_LIMIT_REQUESTS", raising=False)
    client, config = _client(guide=GuideService(None))
    assert config.rate_limit_requests == 30 and config.rate_limit_window == 60.0
    journey = 18
    for _ in range(journey):
        assert client.post("/explore/parse", json={"text": "去杭州"}).status_code == 200
    for _ in range(config.rate_limit_requests - journey):
        assert client.post("/explore/parse", json={"text": "去杭州"}).status_code == 200
    _error(client.post("/explore/parse", json={"text": "去杭州"}), 429, "rate_limited")


def test_health_check_does_not_consume_ai_budget():
    """健康检查每次打开页面都会发：不占 AI 调用额度，否则连续刷新几次，所有 AI 入口会一起消失。"""
    server = _load_file("web/server.py", "guike_proxy_travel_agent")
    server.AI_LIMIT.requests.clear()
    server.AI_HEALTH_LIMIT.requests.clear()
    handler = object.__new__(server.H)
    handler.client_address = ("127.0.0.1", 1)
    handler.headers = {"Host": "127.0.0.1:4173"}
    routed = []
    handler._proxy_json = lambda prefix, upstream, token, max_body, limiter: routed.append(limiter)
    for command, path in (
        ("GET", "/api/ai/health"),
        ("POST", "/api/ai/explore"),
        ("GET", "/api/ai/health?t=1"),
        ("POST", "/api/ai/health"),
    ):
        handler.command, handler.path = command, path
        handler._ai_route()
    assert routed == [server.AI_HEALTH_LIMIT, server.AI_LIMIT, server.AI_HEALTH_LIMIT, server.AI_LIMIT]

    while server.AI_LIMIT.allow():
        pass
    errors = []
    handler._ai_json_error = lambda status, code, message: errors.append(status)
    assert handler._authorize(server.AI_PREFIX, server.AI_PROXY_TOKEN, server.AI_LIMIT) is False
    assert handler._authorize(server.AI_PREFIX, server.AI_PROXY_TOKEN, server.AI_HEALTH_LIMIT) is True
    assert errors == [429]


@pytest.mark.parametrize(
    "raw, expected",
    [("", 30), ("5", 5), ("abc", 30), ("0", 30)],
)
def test_ai_proxy_budget_defaults_and_env_override(raw, expected):
    with patch.dict(os.environ, {"AI_PROXY_RATE_MAX": raw}):
        server = _load_file("web/server.py", "guike_proxy_travel_agent_budget")
    assert server.AI_RATE_MAX_REQUESTS == expected
    assert server.AI_LIMIT.max_requests == expected


def test_demo_launcher_skips_ports_the_system_reserves():
    """端口没人监听却绑不上（Windows 保留段）时，启动脚本要自动换端口，而不是报一句看不懂的错。"""
    demo = _load_file("tools/dev_demo.py", "guike_dev_demo_travel_agent")
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        probe.bind(("127.0.0.1", 0))
        probe.listen(1)
        taken = probe.getsockname()[1]
        assert demo._port_bindable("127.0.0.1", taken) is False
        assert demo._next_bindable("127.0.0.1", taken) not in (None, taken)
    assert demo._port_bindable("127.0.0.1", taken) is True

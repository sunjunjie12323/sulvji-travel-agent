"""讲解领域服务：prompt、JSON 模式调用、guide schema 归一化与来源策略。

模型传输由注入的 `ModelProvider` 负责；本模块不读环境变量、不关心 HTTP。
"""
from __future__ import annotations

import logging
import re
from datetime import date, datetime, timedelta
from typing import Any

try:
    from .cities import CITIES, PROVINCES
    from .providers import ModelProvider, ProviderError
except ImportError:  # 以顶层模块方式启动，如 uvicorn ai_service:app
    from cities import CITIES, PROVINCES  # type: ignore[no-redef]
    from providers import ModelProvider, ProviderError  # type: ignore[no-redef]

log = logging.getLogger(__name__)

# 来源策略：模型只能引用白名单来源；未标注或非 https URL 一律不带链接。
SOURCE_POLICY = {
    "whitelist": frozenset({"维基百科", "百度百科", "官方文旅", "博物馆官网", "飞猪旅行", "未标注"}),
    "unknown": "未标注",
    "url_prefix": "https://",
}

DEFAULT_TITLE = "未识别的旅途一景"

# 讲解口径（命题要求「根据年龄、兴趣、语言和时间」来讲）：年龄由儿童版 / 专业版 / 故事版承担，
# 这里补语言（多语言）、侧重（兴趣）、详略（时间）。只认下面这些值，没给或不认识的一律回默认，
# 请求里的原始字符串不会被拼进提示词。
GUIDE_LANGS = {"zh": "简体中文", "en": "English", "ja": "日本語", "ko": "한국어"}
GUIDE_FOCUS = ("建筑", "历史", "艺术", "传说故事", "亲子", "美食")
# 详略三档：空串是默认的「适中」，请求里不写就是它
GUIDE_DEPTH_LABELS = {"": "适中", "brief": "速览", "full": "细讲"}
GUIDE_DEPTH = tuple(code for code in GUIDE_DEPTH_LABELS if code)

# 用户嘴上的兴趣说法 → 兴趣标签。只给不调模型的规则解析用（模型解析自己懂同义说法）。
# 标签名本身（「动漫」「小众街区」）不用列，_match_interests 直接认。
_INTEREST_SAYINGS: tuple[tuple[str, str], ...] = (
    ("小众街区", "老街"),
    ("小众街区", "街区"),
    ("动漫", "二次元"),
    ("动漫", "漫展"),
    ("动漫", "动画"),
)

# 实测：12 个 POI、3 天行程在 800 token 下偶发被 finish_reason=length 截断，1600 token 稳定。
PLAN_MAX_TOKENS = 1600
# 截断导致的非法 JSON 多为格式抖动，同参数重试一次即可恢复；其余错误码重试只会白等。
PLAN_INVALID_JSON_RETRIES = 1
# 一句话需求解析：输出很短，400 token 足够；太短的输入不值得调模型，直接走规则。
PARSE_MAX_TOKENS = 400
PARSE_MIN_CHARS = 4
PARSE_MAX_CHARS = 120
# Live 视频抽帧：首尾各取一帧、中间再取一帧足够判断"画面里在发生什么"。
FRAME_MAX = 3
PLACE_UNKNOWN_MARK = "暂未收录"
_WEEKDAYS = "一二三四五六日"
_WEEKDAY = re.compile(r"(下下|下|这|本)?(?:周|星期|礼拜)([一二三四五六日天])")
_WEEKDAY_NUM = {"一": 0, "二": 1, "三": 2, "四": 3, "五": 4, "六": 5, "日": 6, "天": 6}
_MONTH_DAY = re.compile(r"(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]")
# 「玩两天」「三日游」「住3天」；不匹配「三天后」（另有规则）和「12月5日」（那是日期，不是天数）。
# 数字不能是周几的一部分：「这周五晚上」不是住五晚，「周六日」不是六天。
_NUM_WORD = r"(\d{1,2}|二十[一二三四五六七八九]?|十[一二三四五六七八九]?|[一二两三四五六七八九])"
_DAY_COUNT = re.compile(r"(?<![\d月周期拜])" + _NUM_WORD + r"\s*(?:天(?!后)|日)")
_NIGHT_COUNT = re.compile(r"(?<![\d周期拜])" + _NUM_WORD + r"\s*[晚夜]")
_DIGITS = {"一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}
_DAYS_LATER = re.compile(r"(?<![\d月周期拜])" + _NUM_WORD + r"\s*天[后後]")
_PRICE = re.compile(r"(?:预算|人均|每晚|不超过|不超)\s*(\d{2,6})")
_ORIGIN = re.compile(r"(?:从|自)\s*([\u4e00-\u9fa5]{2,8}?)\s*(?:出发|坐|乘|飞|去|到|高)")
# 城市表里没有的地名才轮到正则：地名里不许出现动词与「的/边/里」，避免把「苏州看园林」整段当成城市
_CITY = re.compile(
    r"(?:去|到|前往|回到|飞往|回|在)\s*"
    r"((?:(?!去|到|看|吃|住|逛|的|边|里|，|,)[\u4e00-\u9fa5]){2,4}?)"
    r"(?=\s*(?:市|玩|旅游|旅行|出差|自由行|度假|看|吃|住|逛|赏|爬|泡|买|游|，|,|。|\s|$))"
)
# 地名前后的字决定它是出发地还是目的地
_ORIGIN_BEFORE = ("从", "自", "由", "离")
_ORIGIN_AFTER = ("出发", "起飞", "去", "至", "飞往", "高铁", "到", "飞", "→", "-", "—", "/")
_DEST_BEFORE = ("去", "到", "往", "回", "飞", "在", "来", "进", "游", "逛")
_DEST_AFTER = ("玩", "旅游", "旅行", "度假", "出差", "自由行", "住", "吃", "看", "逛", "游")


def _local_image(data_url: str, max_side: int = 512) -> str:
    """本地小模型的视觉编码成本随像素增长；超过 512 的长边先降采样再送模型。"""
    try:
        import base64
        import io

        from PIL import Image

        _, encoded = data_url.split(",", 1)
        image = Image.open(io.BytesIO(base64.b64decode(encoded))).convert("RGB")
        image.thumbnail((max_side, max_side))
        out = io.BytesIO()
        image.save(out, "JPEG", quality=85)
        return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()
    except Exception:
        return data_url


# ---------------------------------------------------------------- 归一化工具


def _text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return ""


def _as_text_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item for item in (_text(entry).strip() for entry in value) if item]


def _confidence(value: Any) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    if number != number:  # NaN
        return 0.0
    return max(0.0, min(1.0, number))


def _normalize_source(raw: Any) -> dict:
    if isinstance(raw, str):
        raw = {"name": raw}
    if not isinstance(raw, dict):
        raw = {}
    name = _text(raw.get("name")).strip()
    url = _text(raw.get("url")).strip()
    whitelist = SOURCE_POLICY["whitelist"]
    unknown = SOURCE_POLICY["unknown"]
    if name not in whitelist:
        return {"name": unknown, "url": ""}
    if name == unknown or not url.startswith(SOURCE_POLICY["url_prefix"]):
        url = ""
    return {"name": name, "url": url}


def _normalize_notes(raw: Any) -> list[dict]:
    if not isinstance(raw, list):
        return []
    notes: list[dict] = []
    for item in raw:
        if isinstance(item, str):
            text, source = item, None
        elif isinstance(item, dict):
            text, source = item.get("text"), item.get("source")
        else:
            continue
        text = _text(text).strip()
        if not text:
            continue
        notes.append({"text": text, "source": _normalize_source(source)})
    return notes


def _normalize_guide(payload: dict, profile: dict | None = None) -> dict:
    raw_versions = payload.get("versions")
    raw_versions = raw_versions if isinstance(raw_versions, dict) else {}

    versions = {key: _text(raw_versions.get(key)).strip() for key in ("child", "pro", "story")}
    summary = _text(payload.get("summary")).strip()
    if not versions["pro"]:
        versions["pro"] = summary
    if not summary:
        summary = versions["pro"][:80]
    for key in versions:
        if not versions[key]:
            versions[key] = summary

    raw_place = payload.get("place")
    raw_place = raw_place if isinstance(raw_place, dict) else {}
    place = {key: _text(raw_place.get(key)).strip() for key in ("name", "city", "province", "country")}

    # 这段讲解是按什么口径讲的（语言 / 侧重 / 详略）：朗读选语音、换口径重讲都靠它
    chosen = profile if isinstance(profile, dict) else {}
    return {
        "title": _text(payload.get("title")).strip() or DEFAULT_TITLE,
        "place": place,
        "summary": summary,
        "confidence": _confidence(payload.get("confidence")),
        "facts": _normalize_notes(payload.get("facts")),
        "legends": _normalize_notes(payload.get("legends")),
        "versions": versions,
        "questions": _as_text_list(payload.get("questions")),
        "spoken": _text(payload.get("spoken")).strip() or versions["pro"],
        "lang": chosen.get("lang") or "zh",
        "focus": _text(chosen.get("focus")).strip(),
        "depth": _text(chosen.get("depth")).strip(),
    }


def _normalize_plan(payload: dict, city: str) -> dict:
    raw_days = payload.get("days")
    if not isinstance(raw_days, list):
        raise ProviderError("ai_invalid_json", 422, "AI 行程缺少天数")

    days: list[dict] = []
    for raw_day in raw_days:
        if not isinstance(raw_day, dict):
            continue
        stops: list[dict] = []
        raw_stops = raw_day.get("stops")
        for raw_stop in raw_stops if isinstance(raw_stops, list) else []:
            if not isinstance(raw_stop, dict):
                continue
            name = _text(raw_stop.get("name")).strip()
            if not name:
                continue
            stops.append(
                {
                    "name": name,
                    "time": _text(raw_stop.get("time")).strip(),
                    "note": _text(raw_stop.get("note")).strip(),
                    "poiId": _text(raw_stop.get("poiId")).strip(),
                }
            )
        days.append(
            {
                "date": _text(raw_day.get("date")).strip(),
                "theme": _text(raw_day.get("theme")).strip(),
                "stops": stops,
            }
        )

    if not days:
        raise ProviderError("ai_invalid_json", 422, "AI 行程没有任何一天")

    return {
        "title": _text(payload.get("title")).strip() or f"{city}行程",
        "summary": _text(payload.get("summary")).strip(),
        "days": days,
    }


# ---------------------------------------------------------------- 提示词


def _source_names() -> str:
    return "、".join(sorted(SOURCE_POLICY["whitelist"] - {SOURCE_POLICY["unknown"]}))


def _normalize_profile(hint: Any) -> dict:
    """从请求线索里取讲解口径：lang / focus / depth；不在名单里的回默认。"""
    source = hint if isinstance(hint, dict) else {}
    lang = _text(source.get("lang")).strip().lower()
    focus = _text(source.get("focus")).strip()
    depth = _text(source.get("depth")).strip().lower()
    return {
        "lang": lang if lang in GUIDE_LANGS else "zh",
        "focus": focus if focus in GUIDE_FOCUS else "",
        "depth": depth if depth in GUIDE_DEPTH else "",
    }


def _lengths(profile: dict) -> tuple[str, str, str, str]:
    """(三版正文篇幅, 史实条数, 传说条数, 朗读字数)；适中一档与原提示词相同。"""
    depth = profile.get("depth")
    if depth == "brief":
        return "各 50-90 字", "1-2 条", "至多 1 条", "50 字以内"
    if depth == "full":
        return "各 160-240 字", "3-4 条", "2 条", "90 字以内"
    return "各 80-200 字", "2 条", "1-2 条", "80 字以内"


def _lang_rule(profile: dict) -> str:
    """提示词开头那句输出语言要求；中文保持原句。"""
    lang = profile.get("lang", "zh")
    if lang == "zh":
        return "用简体中文"
    return f"用{GUIDE_LANGS[lang]}（全文使用该语言）"


def _style_note(profile: dict) -> str:
    """语言 / 侧重 / 详略里与默认不同的项，各写成一句要求；全是默认时为空串。"""
    notes: list[str] = []
    lang = profile.get("lang", "zh")
    if lang != "zh":
        notes.append(
            "输出语言：title、summary、versions、questions、spoken 以及 facts / legends 的 text "
            f"都用{GUIDE_LANGS[lang]}书写；JSON 键名保持英文不变；"
            "place 里的 name、city、province、country 保留中文原名（要拿去检索）；"
            "专有名词第一次出现写成「外文名（中文名）」。"
        )
    if profile.get("focus"):
        notes.append(
            f"用户这次特别想听「{profile['focus']}」：summary、三个版本和 spoken 都优先围绕它讲，"
            "facts / legends 也优先挑与之相关的。"
        )
    depth = profile.get("depth")
    if depth == "brief":
        notes.append("用户时间有限：只讲最要紧的，用短句，不铺陈。")
    elif depth == "full":
        notes.append("用户想听细的：多给年代、人物、典故和可核对的细节。")
    return ("\n".join(notes) + "\n") if notes else ""


def _vision_prompt(hint: dict, compact: bool = False, frame_count: int = 0) -> str:
    city = _text(hint.get("city")).strip()
    place = _text(hint.get("place")).strip()
    profile = _normalize_profile(hint)
    body_len, fact_count, legend_count, spoken_len = _lengths(profile)
    context = ""
    if city or place:
        context = f"用户提供的线索：城市={city or '未知'}，地点={place or '未知'}。\n"
    if frame_count > 0:
        context += (
            f"随图附了同一段 3 秒 Live 视频的 {frame_count + 1} 帧抽帧，按时间先后排列，第 1 帧最清晰。"
            "请结合前后帧判断画面里正在发生的事（比如游船过桥、人群走过、灯光变化、水面流动），"
            "识别得更准，并把这份「动静」写进 summary 与 spoken。\n"
        )
    context += _style_note(profile)
    unknown = SOURCE_POLICY["unknown"]
    if compact:
        return (
            "你是旅行绘本的 AI 私人讲解员。识别图片中的地点、建筑、文物或美食，"
            f"{_lang_rule(profile)}只输出一个 JSON 对象，不要输出 JSON 之外的文字。\n"
            f"{context}"
            "JSON 键：title（不超过 20 字）、place{name,city,province,country}、"
            "summary（一句话）、confidence（0 到 1）、"
            f"facts（{fact_count}史实，每项 {{text, source:{{name, url}}}}，source.name 只能取 {_source_names()}；"
            f"无法核实用「{unknown}」且 url 为空）、"
            f"legends（{legend_count}传说，结构同 facts，必须与史实分开）。"
            "source.url 只允许 https:// 链接。"
        )
    return (
        "你是旅行绘本的 AI 私人讲解员。请识别图片中的地点、建筑、文物或美食，"
        f"{_lang_rule(profile)}输出一个 JSON 对象，不要输出任何 JSON 之外的文字。\n"
        f"{context}"
        "JSON 必须包含这些键：\n"
        "- title：讲解标题，不超过 20 字\n"
        "- place：{name, city, province, country}，无法确定时填空字符串\n"
        "- summary：一句话概述\n"
        "- confidence：0 到 1 之间的识别置信度\n"
        f"- facts：史实数组（{fact_count}），每项 {{text, source:{{name, url}}}}，source.name 只能取 {_source_names()}；"
        f"无法核实来源时用「{unknown}」并把 url 置为空字符串，不要编造来源\n"
        f"- legends：传说与民间故事数组（{legend_count}），结构同 facts，必须与史实分开\n"
        f"- versions：{{child, pro, story}}，分别是儿童版、专业版、故事版正文，{body_len}\n"
        "- questions：3 个用户可能追问的问题，字符串数组\n"
        f"- spoken：适合语音朗读的一段话（{spoken_len}）\n"
        "source.url 只允许 https:// 链接。"
    )


def _caption_prompt() -> str:
    return (
        "请用一句简体中文描述这张图片中的主要地点、建筑、山水、食物或人物，"
        "不要解释，不要输出 JSON。"
    )


def _caption_guide_prompt(caption: str, hint: dict) -> str:
    city = _text(hint.get("city")).strip()
    place = _text(hint.get("place")).strip()
    profile = _normalize_profile(hint)
    _body_len, fact_count, legend_count, _spoken_len = _lengths(profile)
    unknown = SOURCE_POLICY["unknown"]
    return (
        "你是旅行绘本的 AI 私人讲解员。根据图片描述与线索，"
        f"{_lang_rule(profile)}输出一个 JSON 对象，不要输出 JSON 之外的文字。\n"
        f"图片描述：{caption}\n"
        f"用户线索：城市={city or '未知'}，地点={place or '未知'}。\n"
        f"{_style_note(profile)}"
        "JSON 键：title（不超过 20 字）、place{name,city,province,country}、"
        "summary（一句话）、confidence（0 到 1）、"
        f"facts（{fact_count}史实，每项 {{text, source:{{name, url}}}}，source.name 只能取 {_source_names()}；"
        f"无法核实用「{unknown}」且 url 为空）、"
        f"legends（{legend_count}传说，结构同 facts，必须与史实分开）。"
        "source.url 只允许 https:// 链接。"
    )


def _guide_context(guide: dict) -> str:
    source = guide if isinstance(guide, dict) else {}
    place = source.get("place")
    place = place if isinstance(place, dict) else {}
    versions = source.get("versions")
    versions = versions if isinstance(versions, dict) else {}
    place_text = " ".join(
        _text(place.get(key)).strip() for key in ("country", "province", "city", "name")
    ).strip()

    def notes_text(items: Any) -> str:
        lines = [item["text"][:200] for item in _normalize_notes(items)[:6]]
        return "\n".join(f"- {line}" for line in lines) or "- 无"

    return "\n".join(
        [
            f"标题：{_text(source.get('title')).strip()}",
            f"地点：{place_text or '未知'}",
            f"概述：{_text(source.get('summary')).strip()[:200]}",
            "史实：",
            notes_text(source.get("facts")),
            "传说：",
            notes_text(source.get("legends")),
            f"专业版正文：{_text(versions.get('pro')).strip()[:600]}",
        ]
    )


_FOLLOWUP_SYSTEM = (
    "你是旅行绘本的 AI 私人讲解员，正在回答用户对一段讲解的追问。"
    "只输出一个 JSON 对象，键为：answer（回答正文）、"
    "facts（新增史实数组，每项 {text, source:{name, url}}）、"
    "legends（新增传说数组，结构同 facts）、sources（引用来源数组，结构同 source）。"
    "史实与传说必须分开，无法核实来源时用「未标注」且 url 为空，不要编造来源；"
    "source.url 只允许 https:// 链接。"
)


def _followup_system(lang: str = "zh") -> str:
    """追问的回答语言跟着用户的追问走；追问看不出语言时，沿用这段讲解的语言。"""
    fallback = GUIDE_LANGS.get(lang, GUIDE_LANGS["zh"])
    return _FOLLOWUP_SYSTEM + f"\n回答语言：与用户这条追问相同的语言；追问看不出语言时用{fallback}。"


def _history_messages(history: Any) -> list[dict]:
    messages: list[dict] = []
    for item in history or []:
        if not isinstance(item, dict):
            continue
        role = item.get("role")
        if role not in ("user", "assistant"):
            continue
        content = _text(item.get("content")).strip()
        if not content:
            continue
        messages.append({"role": role, "content": content})
    return messages


def _plan_prompt(city: str, days: int, interests: list[str], pois: list[dict], notes: str) -> str:
    lines = []
    for index, poi in enumerate(pois, start=1):
        if not isinstance(poi, dict):
            continue
        lines.append(
            f"{index}. poiId={_text(poi.get('id')).strip()} 名称={_text(poi.get('name')).strip()}"
            f" 类型={_text(poi.get('category')).strip()}"
            f" 地址={_text(poi.get('address')).strip()}"
        )
    interests_text = "、".join(item for item in interests if _text(item).strip()) or "无特别偏好"
    return (
        "你是行程规划师。请把候选景点串成主题路线，用简体中文输出一个 JSON 对象，"
        "不要输出任何 JSON 之外的文字。\n"
        f"城市：{city}\n天数：{days}\n兴趣：{interests_text}\n备注：{notes or '无'}\n"
        "候选景点：\n"
        + ("\n".join(lines) if lines else "无")
        + "\nJSON 必须包含这些键：title（行程标题）、summary（一句话说明）、"
        "days（数组，每项 {date, theme, stops}）。"
        "stops 每项 {name, time, note, poiId}，name 与 poiId 只能来自上面的候选景点，"
        "每天 2-4 站，theme 概括当天主题。"
    )


def _place_prompt(name: str, hint: dict) -> str:
    city = _text(hint.get("city")).strip()
    province = _text(hint.get("province")).strip()
    clues = [f"省份={province}" if province else "", f"城市={city}" if city else ""]
    clues = [item for item in clues if item]
    profile = _normalize_profile(hint)
    body_len, fact_count, legend_count, spoken_len = _lengths(profile)
    unknown = SOURCE_POLICY["unknown"]
    return (
        "你是旅行绘本的 AI 私人讲解员。用户没有拍照，直接问你这个地点，"
        f"请根据你确有把握的知识讲解它，{_lang_rule(profile)}输出一个 JSON 对象，不要输出 JSON 之外的文字。\n"
        f"地点：{name}\n"
        + ("已知线索：" + "，".join(clues) + "。\n" if clues else
           "没有城市线索：若同名地点不止一处，按最知名的一处讲解，并在 place 里写清城市。\n")
        + _style_note(profile)
        + "JSON 必须包含这些键：\n"
        "- title：讲解标题，不超过 20 字\n"
        "- place：{name, city, province, country}\n"
        "- summary：一句话概述\n"
        "- confidence：你对「这是哪个地点、这些知识是否可靠」的把握，0 到 1\n"
        f"- facts：史实数组（{fact_count}），每项 {{text, source:{{name, url}}}}，source.name 只能取 {_source_names()}；"
        f"无法核实来源时用「{unknown}」并把 url 置为空字符串，不要编造来源\n"
        f"- legends：传说与民间故事数组（{legend_count}），结构同 facts，必须与史实分开\n"
        f"- versions：{{child, pro, story}}，分别是儿童版、专业版、故事版正文，{body_len}\n"
        "- questions：3 个用户可能追问的问题，字符串数组\n"
        f"- spoken：站在现场、适合语音朗读的一段话，{spoken_len}\n"
        f"如果你并不了解这个地点，宁可少讲也不要编造；确实不认识时 summary 原样写「{PLACE_UNKNOWN_MARK}这个地点的讲解」"
        # 这句标记要被程序识别：换成别的语言讲也不能把它翻译掉
        + ("（这一句固定写简体中文，不要翻译）" if profile["lang"] != "zh" else "")
        + "。\n"
        "source.url 只允许 https:// 链接。"
    )


def _parse_prompt(text: str, today: date, interests: list[str]) -> str:
    return (
        "你是旅行需求解析器。把用户的一句话解析成旅行表单，用简体中文输出一个 JSON 对象，"
        "不要输出 JSON 之外的文字。\n"
        f"今天是 {today.isoformat()}（星期{_WEEKDAYS[today.weekday()]}）。\n"
        f"用户原话：{text[:PARSE_MAX_CHARS]}\n"
        "JSON 键：\n"
        "- city：目的地城市名，只写城市名，如「杭州」；不确定填空字符串\n"
        "- startDate / endDate：出发与返程日期，格式 YYYY-MM-DD，必须晚于今天；"
        "「这个周末」指本周六到周日，「下周末」指下周六到周日，「明天」「后天」「N 天后」按今天推算；"
        "只说了天数没说日期时，两个日期都填空字符串\n"
        "- origin：出发城市，只写城市名；没提填空字符串\n"
        "- maxPrice：每晚住宿预算的整数（元）；没提填 0\n"
        "- interests：兴趣标签数组，只能从下面这些里选：" + "、".join(interests) + "\n"
        "- notes：同行人与其它偏好的一句话概括（如「带爸妈，节奏慢」），不超过 30 字\n"
        "只使用原话里出现的信息，不要替用户编造。"
    )


def _iso_date(value: Any) -> str:
    text = _text(value).strip()[:10]
    try:
        return datetime.strptime(text, "%Y-%m-%d").date().isoformat()
    except ValueError:
        return ""


def _interest_text(text: str) -> str:
    """规则解析认的兴趣说法：除了标签名本身，这些常见说法也算说了这个兴趣。"""
    said = _text(text)
    for label, saying in _INTEREST_SAYINGS:
        if saying in said and label not in said:
            said += " " + label
    return said


def _match_interests(candidates: Any, allowed: list[str]) -> list[str]:
    """兴趣只认白名单：候选文本里出现过哪个标签就选哪个，顺序跟随白名单。"""
    haystack = " ".join(_as_text_list(candidates)) if isinstance(candidates, list) else _interest_text(candidates)
    return [item for item in allowed if item and item in haystack]


def _normalize_request(payload: Any, interests: list[str], text: str) -> dict | None:
    data = payload.get("data") if isinstance(payload, dict) and set(payload) == {"data"} else payload
    if not isinstance(data, dict):
        return None
    allowed = [item for item in interests if _text(item).strip()]
    result: dict = {}

    city = _text(data.get("city")).strip()[:20]
    if city:
        result["city"] = city

    start = _iso_date(data.get("startDate"))
    end = _iso_date(data.get("endDate"))
    if start:
        result["startDate"] = start
        result["endDate"] = end if end and end >= start else start

    origin = _text(data.get("origin")).strip()[:20]
    if origin:
        result["origin"] = origin

    try:
        price = int(data.get("maxPrice"))
    except (TypeError, ValueError):
        price = 0
    if price > 0:
        result["maxPrice"] = min(price, 100000)

    picked = _match_interests(data.get("interests"), allowed) or _match_interests(text, allowed)
    if picked:
        result["interests"] = picked

    notes = _text(data.get("notes")).strip()[:80]
    if notes:
        result["notes"] = notes
    return result or None


def _num(value: str) -> int:
    """「两」「十二」「二十三」「3」→ 整数；认不出按 0。"""
    if value.isdigit():
        return int(value)
    if value == "十":
        return 10
    if value.startswith("二十"):
        return 20 + _DIGITS.get(value[2:], 0)
    if value.startswith("十"):
        return 10 + _DIGITS.get(value[1], 0)
    return _DIGITS.get(value, 0)


def _rule_dates(text: str, today: date) -> tuple[str, str]:
    """只认说法明确的相对日期；算出来不晚于今天的顺延到下周（检索只接受未来的日期）。

    周末、明天、后天、「下周六／这周五」这类周几、「12月5日」这类具体日期、「N 天后」。
    「下周六」固定指下一周的那一天（下周一 = 到下周一的天数）；不带「这／下」的周几取最近的一个，
    正好是今天就顺延到下周。
    """
    weekday = today.weekday()
    to_saturday = (5 - weekday) % 7

    def weekend(extra: int) -> tuple[str, str]:
        start = today + timedelta(days=(to_saturday or 7) + extra)
        return start.isoformat(), (start + timedelta(days=1)).isoformat()

    def one_day(offset: int) -> tuple[str, str]:
        start = today + timedelta(days=offset)
        return start.isoformat(), start.isoformat()

    if "下周末" in text:
        return weekend(7 if weekday <= 5 else 0)
    if "周末" in text:
        return weekend(0)
    if "后天" in text:
        return one_day(2)
    if "明天" in text:
        return one_day(1)

    named = _WEEKDAY.search(text)
    if named:
        gap = (_WEEKDAY_NUM[named.group(2)] - weekday) % 7
        which = named.group(1) or ""
        if which == "下":
            gap = 7 - weekday + _WEEKDAY_NUM[named.group(2)]
        elif which == "下下":
            gap = 14 - weekday + _WEEKDAY_NUM[named.group(2)]
        elif not which and gap == 0:
            gap = 7
        return one_day(gap)

    month_day = _MONTH_DAY.search(text)
    if month_day:
        try:
            month, day = int(month_day.group(1)), int(month_day.group(2))
            start = date(today.year, month, day)
            if start < today:
                start = date(today.year + 1, month, day)
        except ValueError:  # 2 月 30 日这类不存在的日期
            return "", ""
        return start.isoformat(), start.isoformat()

    later = _DAYS_LATER.search(text)
    if later:
        return one_day(max(1, min(_num(later.group(1)), 60)))
    return "", ""


def _gazetteer_hits(text: str) -> list[tuple[int, str, str]]:
    """原话里出现的地名：(起点, 名称, city|province)。同名的按城市算，按出现位置排列。"""
    hits: list[tuple[int, str, str]] = []
    for names, level in ((CITIES, "city"), (PROVINCES, "province")):
        for name in names:
            if level == "province" and name in CITIES:
                continue  # 北京/上海/重庆/吉林等既是城市也是行政区，只按城市记一次
            start = text.find(name)
            while start >= 0:
                hits.append((start, name, level))
                start = text.find(name, start + 1)
    return sorted(hits, key=lambda hit: (hit[0], -len(hit[1])))


def _classify(text: str, start: int, name: str) -> str:
    before = text[max(0, start - 2):start]
    after = text[start + len(name):start + len(name) + 3]
    if before.endswith(_ORIGIN_BEFORE) or after.startswith(_ORIGIN_AFTER):
        return "origin"
    if before.endswith(_DEST_BEFORE) or after.startswith(_DEST_AFTER):
        return "dest"
    return "neutral"


def _split_places(text: str) -> tuple[str, str]:
    """分出目的地与出发地。

    市优先于省；出发地之外最先提到的地点就是目的地——「去云南大理，顺便去丽江」
    的目的地是大理，而不是后面那个也带了「去」字的丽江。
    """
    found = [(start, name, level, _classify(text, start, name)) for start, name, level in _gazetteer_hits(text)]
    if not found:
        return "", ""

    def first(level: str, kinds: tuple[str, ...]) -> str:
        return next((name for _, name, item_level, kind in found if item_level == level and kind in kinds), "")

    dest = first("city", ("dest", "neutral")) or first("province", ("dest", "neutral"))
    origin = first("city", ("origin",)) or first("province", ("origin",))
    return dest, ("" if origin == dest else origin)


def rule_parse(text: str, interests: list[str], today: date) -> dict:
    """不调模型的一句话解析：能确定的才填，拿不准的留给用户在表单里补。"""
    source = _text(text).strip()
    result: dict = {}

    start, end = _rule_dates(source, today)
    span = _DAY_COUNT.search(source)
    nights = _NIGHT_COUNT.search(source) if span is None else None
    if start and span:  # 「玩两天」从出发那天算起
        count = max(1, min(_num(span.group(1)), 30))
        end = (date.fromisoformat(start) + timedelta(days=count - 1)).isoformat()
    elif start and nights:  # 「住两晚」是三天
        count = max(1, min(_num(nights.group(1)), 30))
        end = (date.fromisoformat(start) + timedelta(days=count)).isoformat()
    if start:
        result["startDate"] = start
        result["endDate"] = end

    city, origin = _split_places(source)
    matched = _CITY.search(source) if not city else None
    if matched:
        city = matched.group(1).strip()[:20]
    if not origin:
        matched = _ORIGIN.search(source)
        if matched:
            origin = matched.group(1).strip()[:20]
            if origin == city:
                origin = ""
    if city:
        result["city"] = city
    if origin:
        result["origin"] = origin

    price = _PRICE.search(source)
    if price:
        result["maxPrice"] = min(int(price.group(1)), 100000)

    picked = _match_interests(source, interests)
    if picked:
        result["interests"] = picked
    return result


# ---------------------------------------------------------------- 服务


class GuideService:
    def __init__(self, provider: ModelProvider | None) -> None:
        self._provider = provider

    @property
    def configured(self) -> bool:
        return self._provider is not None

    def _require(self) -> ModelProvider:
        provider = self._provider
        if provider is None:
            raise ProviderError("ai_not_configured", 503, "AI 导游未配置")
        return provider

    async def _caption(self, image_data_url: str) -> str:
        provider = self._require()
        image_data_url = _local_image(image_data_url)
        messages = [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": _caption_prompt()},
                    {"type": "image_url", "image_url": {"url": image_data_url}},
                ],
            }
        ]
        text = await provider.chat_text(
            messages,
            model=provider.vision_model,
            temperature=0.1,
            max_tokens=160,
        )
        text = _text(text).strip()
        if not text:
            raise ProviderError("ai_invalid_json", 422, "图片描述为空")
        return text[:600]

    async def _build_from_caption(self, caption: str, hint: dict, profile: dict | None = None) -> dict:
        provider = self._require()
        messages = [{"role": "user", "content": _caption_guide_prompt(caption, hint)}]
        payload = await provider.chat(
            messages,
            model=provider.text_model,
            temperature=0.3,
            json_mode=True,
            max_tokens=700,
        )
        return _normalize_guide(payload, profile)

    async def build(self, image_data_url: str, hint: dict, frames: list[str] | None = None) -> dict:
        """拍照讲解。frames 是同一段 Live 的抽帧（按时间顺序），让模型看懂"正在发生什么"。"""
        provider = self._require()
        hint = hint if isinstance(hint, dict) else {}
        profile = _normalize_profile(hint)
        extra = [item for item in frames or [] if isinstance(item, str) and item][:FRAME_MAX]
        if provider.name == "ollama":
            caption = await self._caption(image_data_url)
            return await self._build_from_caption(caption, hint, profile)
        content: list[dict] = [
            {"type": "text", "text": _vision_prompt(hint, frame_count=len(extra))},
            {"type": "image_url", "image_url": {"url": image_data_url}},
        ]
        content.extend({"type": "image_url", "image_url": {"url": item}} for item in extra)
        messages = [{"role": "user", "content": content}]
        payload = await provider.chat(
            messages,
            model=provider.vision_model,
            temperature=0.3,
            json_mode=True,
            max_tokens=1600,
        )
        return _normalize_guide(payload, profile)

    async def build_place(self, name: str, hint: dict) -> dict:
        """按地点名讲解，不依赖照片：行前预习、行程站点、附近 POI 都能先听讲解。"""
        provider = self._require()
        place = _text(name).strip()
        if not place:
            raise ValueError("empty place name")
        hint = hint if isinstance(hint, dict) else {}
        profile = _normalize_profile(hint)
        messages = [{"role": "user", "content": _place_prompt(place, hint)}]
        payload = await provider.chat(
            messages,
            model=provider.text_model,
            temperature=0.3,
            json_mode=True,
            max_tokens=1600,
        )
        guide = _normalize_guide(payload, profile)
        if PLACE_UNKNOWN_MARK in guide["summary"]:
            raise ProviderError("ai_place_unknown", 404, "这个地点还没有讲解")
        # 地点是用户点名的，以用户输入为准；城市/省份线索缺了就补上
        guide["place"]["name"] = place
        for key in ("city", "province"):
            if not guide["place"][key] and _text(hint.get(key)).strip():
                guide["place"][key] = _text(hint.get(key)).strip()
        guide["mode"] = "place"
        return guide

    async def parse_request(self, text: str, *, today: date, interests: list[str]) -> dict:
        """一句话 → 旅行表单。返回 {"form": dict | None, "by": "model" | "rule"}。

        模型未配置、太短或调用失败时退回规则解析；相对日期只要规则能确定就以规则为准，
        因为模型做日期算术容易差一周。
        """
        asked = _text(text).strip()
        if not asked:
            raise ValueError("empty text")
        fallback = rule_parse(asked, interests, today)
        provider = self._provider
        if provider is None or len(asked) < PARSE_MIN_CHARS:
            return {"form": fallback or None, "by": "rule"}
        try:
            payload = await provider.chat(
                [{"role": "user", "content": _parse_prompt(asked, today, interests)}],
                model=provider.text_model,
                temperature=0.1,
                json_mode=True,
                max_tokens=PARSE_MAX_TOKENS,
            )
        except ProviderError as exc:
            log.warning("ai parse unavailable code=%s", exc.code)
            return {"form": fallback or None, "by": "rule"}
        except Exception:  # 解析失败不影响用户手填表单
            log.exception("ai parse failed")
            return {"form": fallback or None, "by": "rule"}

        parsed = _normalize_request(payload, interests, asked)
        if parsed is None:
            return {"form": fallback or None, "by": "rule"}
        if fallback.get("startDate"):
            parsed["startDate"] = fallback["startDate"]
            parsed["endDate"] = fallback["endDate"]
        return {"form": parsed, "by": "model"}

    async def followup(self, guide: dict, question: str, history: list[dict]) -> dict:
        asked = _text(question).strip()
        if not asked:
            raise ValueError("empty question")

        provider = self._require()
        profile = _normalize_profile(guide)
        messages = [{"role": "system", "content": _followup_system(profile["lang"])}]
        messages.extend(_history_messages(history))
        messages.append(
            {
                "role": "user",
                "content": f"讲解资料：\n{_guide_context(guide)}\n\n用户追问：{asked}\n只输出 JSON 对象。",
            }
        )
        payload = await provider.chat(
            messages,
            model=provider.text_model,
            temperature=0.4,
            json_mode=True,
            max_tokens=700,
        )

        answer = _text(payload.get("answer")).strip()
        if not answer:
            raise ProviderError("ai_invalid_json", 422, "AI 回答缺少正文")

        raw_sources = payload.get("sources")
        sources = [_normalize_source(item) for item in raw_sources] if isinstance(raw_sources, list) else []
        return {
            "answer": answer,
            "facts": _normalize_notes(payload.get("facts")),
            "legends": _normalize_notes(payload.get("legends")),
            "sources": sources,
        }

    async def plan(self, payload: dict) -> dict | None:
        """模型行程编排；未配置、超时或 JSON 非法一律返回 None，由调用方走规则编排。"""
        provider = self._provider
        if provider is None:
            return None

        data = payload if isinstance(payload, dict) else {}
        city = _text(data.get("city")).strip()
        try:
            days = int(data.get("days") or 1)
        except (TypeError, ValueError):
            days = 1
        days = max(1, days)
        interests = _as_text_list(data.get("interests"))
        raw_pois = data.get("pois")
        pois = [item for item in raw_pois if isinstance(item, dict)] if isinstance(raw_pois, list) else []
        notes = _text(data.get("notes")).strip()

        messages = [{"role": "user", "content": _plan_prompt(city, days, interests, pois, notes)}]
        attempts = 1 + PLAN_INVALID_JSON_RETRIES
        for attempt in range(1, attempts + 1):
            try:
                parsed = await provider.chat(
                    messages,
                    model=provider.text_model,
                    temperature=0.4,
                    json_mode=True,
                    max_tokens=PLAN_MAX_TOKENS,
                )
                return _normalize_plan(parsed, city)
            except ProviderError as exc:
                log.warning("ai plan unavailable code=%s attempt=%s", exc.code, attempt)
                if exc.code != "ai_invalid_json":
                    return None
            except Exception:  # 规划失败一律降级到规则编排
                log.exception("ai plan failed")
                return None
        return None
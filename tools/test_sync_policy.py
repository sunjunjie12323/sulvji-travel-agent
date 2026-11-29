"""Snapshot format 2 and sync access policy tests."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[1]))
from sync_policy import sync_allowed
from sync_service import SyncError, validate_snapshot


def guide(ident="g1", **extra):
    return {"id": ident, "title": "杭州河坊街", "place": {"name": "河坊街"}, **extra}


def itinerary(ident="i1", **extra):
    return {"id": ident, "title": "杭州三日", "days": [{"date": "2026-11-21", "stops": [{"name": "西湖"}]}], **extra}


def snapshot(ai=None, stickers=None):
    payload = {"format": 2, "stickers": [] if stickers is None else stickers}
    if ai is not None:
        payload["ai"] = ai
    return payload


def reject(payload, status, message):
    with pytest.raises(SyncError) as excinfo:
        validate_snapshot(payload)
    assert excinfo.value.status == status
    assert excinfo.value.message == message


# ---- format 2 合法 ----

def test_format_2_roundtrips_guides_and_itineraries():
    encoded = validate_snapshot(snapshot({"guides": [guide()], "itineraries": [itinerary()]}))
    payload = json.loads(encoded)
    assert payload["format"] == 2
    assert payload["ai"]["guides"][0]["place"]["name"] == "河坊街"
    assert payload["ai"]["itineraries"][0]["title"] == "杭州三日"
    assert payload["stickers"] == []


def test_format_2_ai_is_optional_and_may_be_partial():
    assert json.loads(validate_snapshot(snapshot()))["format"] == 2
    assert json.loads(validate_snapshot(snapshot({})))["ai"] == {}
    assert json.loads(validate_snapshot(snapshot({"guides": []})))["ai"] == {"guides": []}


def test_format_2_keeps_sticker_rules():
    sticker = {"id": "t1", "text": "西湖", "persons": ["我"], "placed": True}
    assert json.loads(validate_snapshot(snapshot(stickers=[sticker])))["stickers"][0]["text"] == "西湖"


def test_format_2_accepts_record_close_to_size_limit():
    validate_snapshot(snapshot({"guides": [guide(title="x" * 195_000)]}))


def test_format_1_still_accepted_for_old_snapshots():
    encoded = validate_snapshot({"format": 1, "stickers": [{"id": "a"}]})
    assert json.loads(encoded) == {"format": 1, "stickers": [{"id": "a"}]}


# ---- format 2 非法 ----

def test_format_2_rejects_embedded_media():
    reject(snapshot({"guides": [guide(place={"name": "data:image/png;base64,AAAA"})]}), 400, '行程快照不能包含媒体')
    reject(snapshot({"itineraries": [itinerary(nested=[{"photo": "data:video/mp4;base64,AAAA"}])]}), 400, '行程快照不能包含媒体')


def test_format_2_rejects_oversized_record():
    reject(snapshot({"guides": [guide(title="x" * 210_000)]}), 413, '行程数据过大')


def test_format_2_rejects_oversized_ai():
    records = [guide("g%d" % i, title="x" * 195_000) for i in range(12)]
    reject(snapshot({"guides": records}), 413, '行程数据过大')


def test_format_2_rejects_duplicate_ids_within_a_list():
    reject(snapshot({"guides": [guide("g1"), guide("g1")]}), 400, 'AI 记录ID无效或重复')


def test_format_2_rejects_unknown_ai_keys():
    reject(snapshot({"guides": [], "expenses": []}), 400, 'AI 数据包含不支持的字段')


def test_format_2_rejects_non_dict_ai_and_non_list_records():
    reject(snapshot(["guides"]), 400, 'AI 数据包含不支持的字段')
    reject(snapshot({"guides": {"id": "g1"}}), 400, '每类AI记录最多500条')
    reject(snapshot({"itineraries": [["not-a-record"]]}), 400, 'AI 记录格式无效')


def test_format_2_rejects_too_many_records():
    reject(snapshot({"guides": [guide("g%d" % i) for i in range(501)]}), 400, '每类AI记录最多500条')


def test_format_2_rejects_bad_record_ids():
    for ident in ("", "a" * 101, "g 1", "../x"):
        reject(snapshot({"guides": [{"id": ident}]}), 400, 'AI 记录ID无效或重复')
    reject(snapshot({"guides": [{"title": "缺少id"}]}), 400, 'AI 记录ID无效或重复')


def test_format_2_rejects_malformed_envelope():
    reject({"format": 2, "ai": {}}, 400, '同步快照格式无效')
    reject({"format": 2, "stickers": [], "extra": 1}, 400, '同步快照格式无效')
    reject({"format": 3, "stickers": []}, 400, '同步快照格式无效')
    reject({"format": 1, "stickers": [], "ai": {"guides": []}}, 400, '同步快照格式无效')


# ---- 局域网访问策略 ----

def test_public_client_rejected_even_with_lan_switch():
    assert sync_allowed("8.8.8.8", "8.8.8.8:4173", None, False) == (False, '同步服务仅供本机联调，部署前需配置HTTPS和网关')
    assert sync_allowed("8.8.8.8", "8.8.8.8:4173", None, True) == (False, '同步服务仅供本机联调，部署前需配置HTTPS和网关')


def test_lan_client_requires_opt_in():
    assert sync_allowed("192.168.1.5", "192.168.1.5:4173", None, False)[0] is False
    assert sync_allowed("192.168.1.5", "192.168.1.5:4173", None, True) == (True, '')


def test_all_private_networks_allowed_when_enabled():
    for ip in ("10.1.2.3", "172.16.9.9", "172.31.0.1", "192.168.31.7", "169.254.3.4"):
        assert sync_allowed(ip, ip + ":4173", None, True) == (True, ''), ip


def test_lan_client_host_must_address_same_machine():
    assert sync_allowed("192.168.1.5", "192.168.1.5:4173", None, True)[0] is True
    assert sync_allowed("192.168.1.5", "localhost:4173", None, True)[0] is True
    assert sync_allowed("192.168.1.5", "192.168.1.9:4173", None, True) == (False, '无效的服务主机')
    assert sync_allowed("192.168.1.5", "example.com", None, True) == (False, '无效的服务主机')
    assert sync_allowed("192.168.1.5", "", None, True) == (False, '无效的服务主机')


def test_loopback_client_needs_loopback_host():
    for host in ("localhost:4173", "127.0.0.1:4173", "[::1]:4173"):
        assert sync_allowed("127.0.0.1", host, None, False) == (True, ''), host
    assert sync_allowed("127.0.0.1", "192.168.1.5:4173", None, False) == (False, '无效的服务主机')
    assert sync_allowed("::1", "[::1]:4173", None, False) == (True, '')


def test_cross_site_origin_rejected():
    assert sync_allowed("127.0.0.1", "localhost:4173", "http://evil.example", False) == (False, '不允许跨站同步请求')
    assert sync_allowed("192.168.1.5", "192.168.1.5:4173", "http://192.168.1.9:4173", True) == (False, '不允许跨站同步请求')


def test_same_origin_and_missing_origin_allowed():
    assert sync_allowed("127.0.0.1", "localhost:4173", None, False) == (True, '')
    assert sync_allowed("127.0.0.1", "localhost:4173", "http://localhost:4173", False) == (True, '')
    assert sync_allowed("127.0.0.1", "localhost:4173", "https://localhost:4173", False) == (True, '')


def test_malformed_client_ip_rejected():
    assert sync_allowed("not-an-ip", "localhost", None, True) == (False, '同步服务仅供本机联调，部署前需配置HTTPS和网关')
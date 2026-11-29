"""共享行程：成员权限矩阵、邀请码一次性/过期与乐观锁。"""
import importlib.util
import io
import json
import sys
from email.message import Message
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[1]))
from sync_service import SyncStore, SyncError

SPEC = importlib.util.spec_from_file_location('guike_server', Path(__file__).parents[1] / 'web/server.py')
server = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(server)

PASSWORD = 'password-12345'


@pytest.fixture(autouse=True)
def _reset_limits():
    server._AUTH_ATTEMPTS.clear()
    server._INVITE_ATTEMPTS.clear()


@pytest.fixture
def store(tmp_path, monkeypatch):
    database = SyncStore(tmp_path / 'sync.sqlite3')
    monkeypatch.setattr(server, '_SYNC', database)
    return database


def account(store, name):
    token, user = store.authenticate(name, PASSWORD, True)
    return token, user


def status_of(action, *args):
    with pytest.raises(SyncError) as excinfo:
        action(*args)
    return excinfo.value.status, excinfo.value.message


def call(path, command='GET', body=None, token=None):
    """不启动服务器，直接把请求塞进 H._sync_route 并截获响应。"""
    handler = object.__new__(server.H)
    handler.path = path
    handler.command = command
    handler.client_address = ('127.0.0.1', 1)
    headers = Message()
    headers['Host'] = '127.0.0.1:4173'
    headers['Origin'] = 'http://127.0.0.1:4173'
    if token:
        headers['Cookie'] = 'gks_session=' + token
    payload = b''
    if body is not None:
        payload = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
        headers['X-Guikesong-Sync'] = '1'
    headers['Content-Length'] = str(len(payload))
    handler.headers = headers
    handler.rfile = io.BytesIO(payload)
    captured = []
    handler._sync_response = lambda status, data, cookie=None: captured.append((status, data))
    handler._sync_route()
    assert len(captured) == 1
    return captured[0]



def make_trip(store, uid, title='西湖同行'):
    return store.create_trip(uid, {'title': title})


def invite_and_join(store, owner_uid, trip_id, uid):
    code = store.invite(owner_uid, trip_id)['code']
    return store.join_trip(uid, code)


# ---- service：正常协作 ----

def test_create_join_and_edit_roundtrip(store):
    _owner_token, owner = account(store, 'owner_a')
    _editor_token, editor = account(store, 'editor_a')
    trip = make_trip(store, owner['id'])
    assert trip['revision'] == 1

    joined = invite_and_join(store, owner['id'], trip['id'], editor['id'])
    assert joined['id'] == trip['id'] and joined['name'] == '西湖同行'

    saved = store.save_trip(editor['id'], trip['id'], 1, {'title': '西湖同行', 'stops': ['断桥']})
    assert saved == {'revision': 2}

    detail = store.trip(owner['id'], trip['id'])
    assert detail['revision'] == 2 and detail['payload']['stops'] == ['断桥']
    assert detail['role'] == 'owner'
    assert {(m['id'], m['role']) for m in detail['members']} == {(owner['id'], 'owner'), (editor['id'], 'editor')}

    saved = store.save_trip(owner['id'], trip['id'], 2, {'title': '西湖同行', 'stops': ['断桥', '苏堤']})
    assert saved == {'revision': 3}
    assert store.trip(editor['id'], trip['id'])['payload']['stops'] == ['断桥', '苏堤']


def test_trip_name_falls_back_to_city_then_default_and_truncates(store):
    _token, owner = account(store, 'owner_name')
    assert store.trip(owner['id'], make_trip(store, owner['id'], '标题')['id'])['name'] == '标题'
    city_only = store.create_trip(owner['id'], {'city': '杭州'})
    assert store.trip(owner['id'], city_only['id'])['name'] == '杭州'
    unnamed = store.create_trip(owner['id'], {'note': 'x'})
    assert store.trip(owner['id'], unnamed['id'])['name'] == '未命名行程'
    long_name = store.create_trip(owner['id'], {'title': '标' * 200})
    assert len(store.trip(owner['id'], long_name['id'])['name']) == 80


def test_trips_lists_only_memberships_sorted_by_updated(store):
    _token, owner = account(store, 'owner_list')
    _token2, editor = account(store, 'editor_list')
    _token3, outsider = account(store, 'outsider_list')
    older = make_trip(store, owner['id'], '较早')
    newer = make_trip(store, owner['id'], '较晚')
    with store.connect() as db:
        db.execute('UPDATE trips SET updated=? WHERE id=?', (1000, older['id']))
        db.execute('UPDATE trips SET updated=? WHERE id=?', (2000, newer['id']))
    invite_and_join(store, owner['id'], older['id'], editor['id'])

    owner_list = store.trips(owner['id'])['trips']
    assert [t['id'] for t in owner_list] == [newer['id'], older['id']]
    assert owner_list[0]['ownerName'] == 'owner_list' and owner_list[0]['role'] == 'owner'
    assert [(t['id'], t['role']) for t in store.trips(editor['id'])['trips']] == [(older['id'], 'editor')]
    assert store.trips(outsider['id'])['trips'] == []


# ---- service：拒绝路径 ----

def test_non_member_read_and_write_are_404(store):
    _owner_token, owner = account(store, 'owner_404')
    _other_token, outsider = account(store, 'outsider_404')
    trip = make_trip(store, owner['id'])
    assert status_of(store.trip, outsider['id'], trip['id']) == (404, '行程不存在')
    assert status_of(store.save_trip, outsider['id'], trip['id'], 1, {'title': '偷改'}) == (404, '行程不存在')
    assert status_of(store.trip, outsider['id'], 'missing') == (404, '行程不存在')


def test_revision_conflict_returns_409(store):
    _token, owner = account(store, 'owner_conflict')
    trip = make_trip(store, owner['id'])
    store.save_trip(owner['id'], trip['id'], 1, {'title': '第一次'})
    assert status_of(store.save_trip, owner['id'], trip['id'], 1, {'title': '过期'}) == (409, '行程已被同行更新')
    assert status_of(store.save_trip, owner['id'], trip['id'], 0, {'title': '非法版本'}) == (400, '版本号无效')


def test_editor_cannot_invite_remove_or_delete(store):
    _owner_token, owner = account(store, 'owner_perm')
    _editor_token, editor = account(store, 'editor_perm')
    _other_token, other = account(store, 'other_perm')
    trip = make_trip(store, owner['id'])
    invite_and_join(store, owner['id'], trip['id'], editor['id'])
    assert status_of(store.invite, editor['id'], trip['id']) == (403, '只有创建者可以邀请成员')
    assert status_of(store.remove_member, editor['id'], trip['id'], other['id']) == (403, '只有创建者可以移除成员')
    assert status_of(store.delete_trip, editor['id'], trip['id'], 1) == (403, '只有创建者可以删除行程')


def test_owner_cannot_leave_but_editor_can(store):
    _owner_token, owner = account(store, 'owner_leave')
    _editor_token, editor = account(store, 'editor_leave')
    trip = make_trip(store, owner['id'])
    invite_and_join(store, owner['id'], trip['id'], editor['id'])
    assert status_of(store.leave_trip, owner['id'], trip['id']) == (400, '创建者不能退出，只能移除成员或删除行程')
    assert store.leave_trip(editor['id'], trip['id']) == {}
    assert status_of(store.trip, editor['id'], trip['id']) == (404, '行程不存在')


def test_remove_revokes_access_and_owner_is_irremovable(store):
    _owner_token, owner = account(store, 'owner_remove')
    _editor_token, editor = account(store, 'editor_remove')
    trip = make_trip(store, owner['id'])
    invite_and_join(store, owner['id'], trip['id'], editor['id'])

    assert status_of(store.remove_member, owner['id'], trip['id'], owner['id']) == (400, '不能移除创建者')
    assert store.remove_member(owner['id'], trip['id'], editor['id']) == {}
    assert status_of(store.trip, editor['id'], trip['id']) == (404, '行程不存在')
    assert status_of(store.save_trip, editor['id'], trip['id'], 1, {'title': 'x'}) == (404, '行程不存在')
    assert status_of(store.remove_member, owner['id'], trip['id'], editor['id']) == (404, '成员不存在')


# ---- service：邀请码生命周期 ----

def test_join_code_is_single_use(store):
    _owner_token, owner = account(store, 'owner_code')
    _first_token, first = account(store, 'first_code')
    _second_token, second = account(store, 'second_code')
    trip = make_trip(store, owner['id'])

    code = store.invite(owner['id'], trip['id'])['code']
    assert len(code) == 6 and code.isupper() and not set(code) & set('01OI')
    assert store.join_trip(first['id'], code)['id'] == trip['id']
    assert status_of(store.join_trip, second['id'], code) == (404, '邀请码无效或已过期')
    assert store.trip(first['id'], trip['id'])['role'] == 'editor'


def test_expired_and_malformed_codes_are_rejected(store):
    _owner_token, owner = account(store, 'owner_expire')
    _token, guest = account(store, 'guest_expire')
    trip = make_trip(store, owner['id'])
    code = store.invite(owner['id'], trip['id'])['code']
    with store.connect() as db:
        db.execute('UPDATE trip_invites SET expires=? WHERE code=?', (0, code))
    assert status_of(store.join_trip, guest['id'], code) == (404, '邀请码无效或已过期')
    assert status_of(store.join_trip, guest['id'], 'OOOOOO') == (404, '邀请码无效或已过期')
    assert status_of(store.join_trip, guest['id'], None) == (404, '邀请码无效或已过期')


def test_new_invite_revokes_previous_code(store):
    _owner_token, owner = account(store, 'owner_renew')
    _token, guest = account(store, 'guest_renew')
    trip = make_trip(store, owner['id'])
    old_code = store.invite(owner['id'], trip['id'])['code']
    new_code = store.invite(owner['id'], trip['id'])['code']
    assert old_code != new_code
    assert status_of(store.join_trip, guest['id'], old_code) == (404, '邀请码无效或已过期')
    assert store.join_trip(guest['id'], new_code)['id'] == trip['id']


def test_join_when_already_member_returns_trip_without_burning_code(store):
    _owner_token, owner = account(store, 'owner_member')
    _token, member = account(store, 'member_again')
    _token2, guest = account(store, 'guest_again')
    trip = make_trip(store, owner['id'])
    invite_and_join(store, owner['id'], trip['id'], member['id'])

    code = store.invite(owner['id'], trip['id'])['code']
    assert store.join_trip(member['id'], code)['id'] == trip['id']
    assert store.trip(member['id'], trip['id'])['role'] == 'editor'
    # 已是成员的重复加入不消耗码，其他人仍可凭此码加入。
    assert store.join_trip(guest['id'], code)['id'] == trip['id']


def test_delete_clears_members_and_invites(store):
    _owner_token, owner = account(store, 'owner_delete')
    _editor_token, editor = account(store, 'editor_delete')
    _token, guest = account(store, 'guest_delete')
    trip = make_trip(store, owner['id'])
    code = store.invite(owner['id'], trip['id'])['code']
    store.join_trip(editor['id'], code)
    store.save_trip(editor['id'], trip['id'], 1, {'title': '删除前'})

    assert status_of(store.delete_trip, owner['id'], trip['id'], 1) == (409, '行程已被同行更新')
    assert store.delete_trip(owner['id'], trip['id'], 2) == {}
    assert status_of(store.trip, owner['id'], trip['id']) == (404, '行程不存在')
    with store.connect() as db:
        assert db.execute('SELECT COUNT(*) FROM trip_members WHERE trip_id=?', (trip['id'],)).fetchone()[0] == 0
        assert db.execute('SELECT COUNT(*) FROM trip_invites WHERE trip_id=?', (trip['id'],)).fetchone()[0] == 0


# ---- service：载荷校验 ----

def test_payload_rejects_embedded_media(store):
    _token, owner = account(store, 'owner_media')
    trip = make_trip(store, owner['id'])
    for payload in ({'photos': ['data:image/png;base64,AAAA']},
                    {'days': [{'stop': {'photo': 'data:video/mp4;base64,AAAA'}}]}):
        assert status_of(store.save_trip, owner['id'], trip['id'], 1, payload) == (400, '共享行程不能包含媒体')
    assert status_of(store.create_trip, owner['id'], {'cover': 'data:image/webp;base64,AAAA'}) == (400, '共享行程不能包含媒体')


def test_payload_rejects_oversize_and_non_dict(store):
    _token, owner = account(store, 'owner_size')
    trip = make_trip(store, owner['id'])
    assert status_of(store.save_trip, owner['id'], trip['id'], 1, {'title': 'x' * (2 * 1024 * 1024 + 10)}) == (413, '共享行程数据超过2MiB')
    assert status_of(store.create_trip, owner['id'], ['not', 'dict']) == (400, '共享行程数据格式无效')
    assert status_of(store.create_trip, owner['id'], {'blob': {1, 2}}) == (400, '共享行程数据格式无效')


# ---- HTTP：9 条路由与权限矩阵 ----

def test_http_shared_trip_route_matrix(store):
    owner_token, owner = account(store, 'owner_http')
    editor_token, editor = account(store, 'editor_http')
    guest_token, guest = account(store, 'guest_http')

    status, data = call('/api/sync/trips/create', 'POST', {'payload': {'title': '西湖同行'}}, owner_token)
    assert status == 200 and data['ok'] and data['revision'] == 1
    trip_id = data['id']

    status, data = call('/api/sync/trips', token=owner_token)
    assert status == 200 and [t['id'] for t in data['trips']] == [trip_id]
    assert data['trips'][0]['role'] == 'owner' and data['trips'][0]['ownerName'] == 'owner_http'
    assert call('/api/sync/trips', token=guest_token)[1]['trips'] == []

    status, data = call(f'/api/sync/trips/{trip_id}/invite', 'POST', {}, owner_token)
    assert status == 200 and data['expires'] > 0
    code = data['code']

    status, data = call('/api/sync/trips/join', 'POST', {'code': code}, editor_token)
    assert status == 200 and data['id'] == trip_id and data['revision'] == 1
    assert call(f'/api/sync/trips/{trip_id}/invite', 'POST', {}, editor_token)[0] == 403
    assert call(f'/api/sync/trips/{trip_id}/invite', 'POST', {}, guest_token)[0] == 404
    assert call('/api/sync/trips/join', 'POST', {'code': code}, guest_token)[0] == 404
    assert call('/api/sync/trips/join', 'POST', {'code': 'OOOOOO'}, guest_token)[0] == 404

    status, data = call(f'/api/sync/trips/{trip_id}', token=editor_token)
    assert status == 200 and data['role'] == 'editor'
    assert {m['role'] for m in data['members']} == {'owner', 'editor'}
    assert call(f'/api/sync/trips/{trip_id}', token=guest_token)[0] == 404

    status, data = call(f'/api/sync/trips/{trip_id}', 'POST', {'revision': 1, 'payload': {'title': '西湖同行', 'stops': ['断桥']}}, editor_token)
    assert status == 200 and data['revision'] == 2
    assert call(f'/api/sync/trips/{trip_id}', 'POST', {'revision': 1, 'payload': {}}, owner_token)[0] == 409
    assert call(f'/api/sync/trips/{trip_id}', 'POST', {'revision': 2, 'payload': {'x': 'data:image/png;base64,AAAA'}}, owner_token)[0] == 400

    assert call(f'/api/sync/trips/{trip_id}/leave', 'POST', {}, owner_token)[0] == 400
    assert call(f'/api/sync/trips/{trip_id}/remove', 'POST', {'uid': guest['id']}, editor_token)[0] == 403
    assert call(f'/api/sync/trips/{trip_id}/remove', 'POST', {'uid': editor['id']}, owner_token)[0] == 200
    assert call(f'/api/sync/trips/{trip_id}', token=editor_token)[0] == 404
    assert call(f'/api/sync/trips/{trip_id}/leave', 'POST', {}, editor_token)[0] == 404

    assert call(f'/api/sync/trips/{trip_id}/delete', 'POST', {'revision': 1}, owner_token)[0] == 409
    assert call(f'/api/sync/trips/{trip_id}/delete', 'POST', {'revision': 2}, owner_token)[0] == 200
    assert call('/api/sync/trips', token=owner_token)[1]['trips'] == []


def test_http_trip_routes_require_session(store):
    for path, command in (('/api/sync/trips', 'GET'),
                          ('/api/sync/trips/create', 'POST'),
                          ('/api/sync/trips/abc', 'GET'),
                          ('/api/sync/trips/abc', 'POST'),
                          ('/api/sync/trips/abc/invite', 'POST'),
                          ('/api/sync/trips/join', 'POST'),
                          ('/api/sync/trips/abc/leave', 'POST'),
                          ('/api/sync/trips/abc/remove', 'POST'),
                          ('/api/sync/trips/abc/delete', 'POST')):
        status, data = call(path, command, {} if command == 'POST' else None)
        assert status == 401, path
        assert data == {'ok': False, 'error': '请先登录，或重新登录已过期的会话'}


def test_http_unknown_trip_route_is_404(store):
    token, _user = account(store, 'owner_route')
    assert call('/api/sync/trips/abc/archive', 'POST', {}, token)[0] == 404
    assert call('/api/sync/trips/abc/archive', token=token)[0] == 404
    assert call('/api/sync/trips/create', 'POST', {'revision': 1}, token)[0] == 400


def test_http_invite_and_join_share_rate_window(store):
    owner_token, _owner = account(store, 'owner_rate')
    guest_token, _guest = account(store, 'guest_rate')
    trip_id = call('/api/sync/trips/create', 'POST', {'payload': {'title': '限流'}}, owner_token)[1]['id']

    codes = []
    for _ in range(10):
        status, data = call(f'/api/sync/trips/{trip_id}/invite', 'POST', {}, owner_token)
        assert status == 200
        codes.append(data['code'])
    assert call(f'/api/sync/trips/{trip_id}/invite', 'POST', {}, owner_token)[0] == 429

    # 邀请已耗尽窗口，join 共用同一个 10 次/分钟桶。
    assert call('/api/sync/trips/join', 'POST', {'code': codes[-1]}, guest_token)[0] == 429
# 旅行绘本静态服务 + 豆包图片生成代理（藏 key、免 CORS、结果转 base64 防过期）
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
import json, urllib.request, base64, os
import hmac
import http.client as httplib
import ipaddress
import threading
import time
import traceback
from collections import deque
from urllib.parse import urlsplit, unquote, parse_qs
import sys
from http.cookies import SimpleCookie

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sync_service import SyncStore, SyncError, MAX_BYTES
from sync_policy import sync_allowed

_SYNC = None
_SYNC_INIT = threading.Lock()
_AUTH_ATTEMPTS = deque()
_INVITE_ATTEMPTS = deque()
_EVENT_ATTEMPTS = deque()
_RATE_LOCK = threading.Lock()
RATE_MAX_ATTEMPTS = 10
# 埋点是匿名上报，浏览器 sendBeacon 带不了自定义头，所以单独放宽计数：1 分钟 120 条
EVENT_RATE = 120

def _throttle(bucket, message):
    """登录/邀请共用同一把锁与 10 次/60 秒窗口，各桶独立计数。"""
    with _RATE_LOCK:
        now = time.monotonic()
        while bucket and now - bucket[0] > 60:
            bucket.popleft()
        if len(bucket) >= RATE_MAX_ATTEMPTS:
            raise SyncError(429, message)
        bucket.append(now)

def sync_store():
    global _SYNC
    with _SYNC_INIT:
        if _SYNC is None:
            path = os.environ.get("GUIKESONG_SYNC_DB", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".local-data", "sync.sqlite3"))
            web_root = os.path.dirname(os.path.abspath(__file__))
            if os.path.commonpath([os.path.realpath(path), web_root]) == web_root:
                raise RuntimeError("Sync database must be outside the static web root")
            _SYNC = SyncStore(path)
    return _SYNC

MiB = 1024 * 1024


def _env_int(name, default):
    """环境变量里的正整数；没填、填错或不是正数时用默认值，不让一个手误让服务起不来。"""
    try:
        value = int(os.environ.get(name, ""))
    except ValueError:
        return default
    return value if value > 0 else default


MAX_BODY_BYTES = 12 * MiB
RATE_WINDOW_SECONDS = 60
RATE_MAX_REQUESTS = 6
PROXY_TOKEN = os.environ.get("IMAGE_PROXY_TOKEN", "")
SYNC_ALLOW_LAN = os.environ.get("GUIKESONG_SYNC_ALLOW_LAN") == "1"

IMAGES_PATH = "/api/images"
AI_PREFIX = "/api/ai/"
AI_SERVICE_URL = os.environ.get("AI_SERVICE_URL", "http://127.0.0.1:4180")
AI_PROXY_TOKEN = os.environ.get("AI_PROXY_TOKEN", "")
AI_MAX_BODY = 4 * MiB
AI_RATE_WINDOW_SECONDS = 60
# 一趟完整体验（一句话解析 → 目的地探索 → 附近检索 → 逐个地点听讲解）会有一二十次 AI 调用，
# 原来的 12 次/分钟会把演示卡在半路；默认放宽到 30，可用 AI_PROXY_RATE_MAX 覆盖。
AI_RATE_MAX_REQUESTS = _env_int("AI_PROXY_RATE_MAX", 30)
# 健康检查每次打开页面都会发，也不触发任何模型或飞猪调用：单独给一份很宽的额度，不占上面那份。
# 否则连续刷新几次，所有 AI 入口会跟着一起消失一分钟。
AI_HEALTH_MAX_REQUESTS = 240
# 上游可能是本地 CPU 模型，耗时远大于云端；默认给 620s，可用 AI_PROXY_TIMEOUT 覆盖。
AI_UPSTREAM_TIMEOUT = float(os.environ.get("AI_PROXY_TIMEOUT", "620"))

KEY = os.environ.get("ARK_KEY", "")
ARK = "https://ark.cn-beijing.volces.com/api/v3/images/generations"
DEFAULT_MODEL = os.environ.get("ARK_MODEL", "doubao-seedream-5-0-260128")


class RateLimit:
    """滑动窗口限流桶：`allow()` 放行并计数，超出窗口上限返回 False。"""

    def __init__(self, window_seconds, max_requests):
        self.window_seconds = window_seconds
        self.max_requests = max_requests
        self.requests = deque()
        self.lock = threading.Lock()

    def allow(self):
        now = time.monotonic()
        with self.lock:
            while self.requests and now - self.requests[0] >= self.window_seconds:
                self.requests.popleft()
            if len(self.requests) >= self.max_requests:
                return False
            self.requests.append(now)
            return True


IMAGE_LIMIT = RateLimit(RATE_WINDOW_SECONDS, RATE_MAX_REQUESTS)
AI_LIMIT = RateLimit(AI_RATE_WINDOW_SECONDS, AI_RATE_MAX_REQUESTS)
AI_HEALTH_LIMIT = RateLimit(AI_RATE_WINDOW_SECONDS, AI_HEALTH_MAX_REQUESTS)


# 两条代理路由的错误文案与错误体风格各不相同，骨架按 prefix 查表，保持各自原样。
PROXY_MESSAGES = {
    IMAGES_PATH: {
        "cross_origin": "Cross-origin image requests are not allowed",
        "auth_required": "Image proxy authentication required",
        "remote_token": "Remote image requests require IMAGE_PROXY_TOKEN",
        "not_configured": "Image generation is not configured",
        "rate_limited": "Image generation request limit reached",
        "bad_request": "Invalid Content-Length",
        "payload_too_large": "Image request body is empty or too large",
    },
    AI_PREFIX: {
        "cross_origin": "不允许跨站访问 AI 代理",
        "auth_required": "AI 代理需要访问令牌",
        "remote_token": "远程访问 AI 代理需配置 AI_PROXY_TOKEN",
        "rate_limited": "AI 请求过于频繁",
        "bad_request": "Content-Length 无效",
        "payload_too_large": "AI 请求体超过 {mib} MiB",
    },
}


# web/ 既是静态站点根目录，也放着后端源码（server.py / ai_*.py / providers/）。
# 不拦的话 /server.py 会把源码原样返回，/__pycache__/、/providers/ 还会列出目录。
# 判定前先做百分号解码并统一大小写与斜杠，否则 /%73erver.py、/SERVER.PY、
# /..%5Cserver.py 这类写法都能绕过。正常静态资源（图片、脚本、样式、字体、模型）不受影响。
_BACKEND_SUFFIXES = (".py", ".pyc", ".pyo", ".sqlite3", ".sqlite", ".db",
                     ".env", ".key", ".pem", ".log", ".bak")


def _is_backend_path(raw):
    """请求路径（可带查询串）指向后端源码、本地数据、日志或隐藏文件时为 True。"""
    path = unquote(urlsplit(raw).path, errors="replace").replace("\\", "/").lower()
    parts = path.split("/")
    if "__pycache__" in parts:
        return True
    name = parts[-1]
    return name.startswith(".") or name.endswith(_BACKEND_SUFFIXES)


class H(SimpleHTTPRequestHandler):
    def send_head(self):
        if _is_backend_path(self.path):
            self.send_error(404)
            return None
        return super().send_head()

    def list_directory(self, path):
        # 不提供目录浏览：目录 URL 一律 404。带 index.html 的目录仍正常返回页面。
        self.send_error(404)
        return None

    def _sync_response(self, status, body, cookie=None):
        data=json.dumps(body,ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json; charset=utf-8")
        self.send_header("Content-Length",str(len(data)))
        if cookie: self.send_header("Set-Cookie",cookie)
        self.end_headers(); self.wfile.write(data)

    def _sync_route(self):
        # Development service is loopback-only by default, even when the static server binds publicly.
        allowed,error=sync_allowed(self.client_address[0],self.headers.get("Host",""),self.headers.get("Origin"),SYNC_ALLOW_LAN)
        if not allowed:
            self._sync_response(403,{"ok":False,"error":error}); return
        try:
            body={}
            path=urlsplit(self.path).path
            if self.command=='POST':
                # 埋点走 sendBeacon：浏览器不允许加自定义头，这条单独放过，其余写操作必须带同源标记
                if self.headers.get('X-Guikesong-Sync')!='1' and path!='/api/sync/event':
                    raise SyncError(403,'缺少同源请求标记')
                if self.headers.get_content_type()!='application/json': raise SyncError(415,'需要JSON请求')
                try: size=int(self.headers.get('Content-Length','0'))
                except ValueError: raise SyncError(400,'请求长度无效')
                if not 0<size<=MAX_BYTES: raise SyncError(413,'请求超过32MiB或为空')
                body=json.loads(self.rfile.read(size))
                if not isinstance(body,dict): raise SyncError(400,'请求格式无效')
            store=sync_store()
            if path=='/api/sync/event' and self.command=='POST':
                with _RATE_LOCK:
                    now=time.monotonic()
                    while _EVENT_ATTEMPTS and now-_EVENT_ATTEMPTS[0]>60: _EVENT_ATTEMPTS.popleft()
                    if len(_EVENT_ATTEMPTS)>=EVENT_RATE: raise SyncError(429,'上报过于频繁')
                    _EVENT_ATTEMPTS.append(now)
                store.event(body)
                self._sync_response(200,{'ok':True}); return
            if path in ('/api/sync/register','/api/sync/login') and self.command=='POST':
                _throttle(_AUTH_ATTEMPTS,'尝试过于频繁，请一分钟后重试')
                token,user=store.authenticate(body.get('name'),body.get('password'),self.path.endswith('/register'))
                self._sync_response(200,{'ok':True,'user':user},'gks_session='+token+'; HttpOnly; SameSite=Strict; Path=/api/sync; Max-Age=86400'); return
            cookie=SimpleCookie();cookie.load(self.headers.get('Cookie',''))
            token=cookie['gks_session'].value if 'gks_session' in cookie else ''
            # 广场与推广位允许匿名读：没登录也能看别人怎么玩，登录后才谈发布
            guest = self.command=='GET' and (path=='/api/sync/promos' or path=='/api/sync/community/feed' or path.startswith('/api/sync/community/post/'))
            user=None if guest else store.user(token)
            qs=parse_qs(urlsplit(self.path).query)
            if path=='/api/sync/session' and self.command=='GET':
                result={'user':user}
            elif path=='/api/sync/logout' and self.command=='POST':
                store.logout(token)
                self._sync_response(200,{'ok':True},'gks_session=; HttpOnly; SameSite=Strict; Path=/api/sync; Max-Age=0');return
            elif path=='/api/sync/snapshot' and self.command=='GET': result=store.snapshot(user['id'])
            elif path=='/api/sync/snapshot' and self.command=='POST':
                if 'snapshot' not in body: raise SyncError(400,'缺少快照')
                result=store.save(user['id'],body.get('revision'),body['snapshot'])
            elif path=='/api/sync/trips' or path.startswith('/api/sync/trips/'):
                result=self._shared_trip_route(store,user,body)
            elif path=='/api/sync/promos' and self.command=='GET':
                result=store.promos((qs.get('slot') or ['feed'])[0],(qs.get('city') or [''])[0])
            elif path=='/api/sync/community/feed' and self.command=='GET':
                result=store.feed((qs.get('city') or [''])[0],(qs.get('limit') or ['12'])[0],(qs.get('before') or [''])[0] or None)
            elif path.startswith('/api/sync/community/post/') and self.command=='GET':
                result=store.post(path.rsplit('/',1)[-1])
            elif path=='/api/sync/community/publish' and self.command=='POST':
                result=store.publish(user['id'],user['name'],body)
            elif path=='/api/sync/community/unpublish' and self.command=='POST':
                result=store.unpublish(user['id'],str(body.get('id') or ''))
            elif path=='/api/sync/community/like' and self.command=='POST':
                result=store.like(user['id'],str(body.get('id') or ''))
            elif path=='/api/sync/merchants/apply' and self.command=='POST':
                result=store.merchant_apply(user['id'],body)
            elif path=='/api/sync/merchants' and self.command=='GET':
                result=store.merchants(user['id'])
            elif path=='/api/sync/merchants/approve' and self.command=='POST':
                result=store.approve_merchant(user['id'],str(body.get('id') or ''))
            elif path=='/api/sync/stats' and self.command=='GET':
                result=store.stats()
            else: raise SyncError(404,'接口不存在')
            self._sync_response(200,dict(ok=True,**result))
        except SyncError as error: self._sync_response(error.status,{'ok':False,'error':error.message})
        except (ValueError,TypeError):
            traceback.print_exc()
            self._sync_response(400,{'ok':False,'error':'请求内容无效'})
        except Exception:
            traceback.print_exc()
            self._sync_response(500,{'ok':False,'error':'同步服务暂不可用'})

    def _shared_trip_route(self, store, user, body):
        """共享行程路由：`/api/sync/trips[...]`；权限由 SyncStore 统一裁决。"""
        rest=[part for part in urlsplit(self.path).path.split('/') if part][3:]
        uid=user['id']
        if self.command=='GET' and not rest:
            return store.trips(uid)
        if self.command=='GET' and len(rest)==1:
            return store.trip(uid,rest[0])
        if self.command!='POST': raise SyncError(404,'接口不存在')
        if rest==['create']:
            if 'payload' not in body: raise SyncError(400,'缺少行程数据')
            return store.create_trip(uid,body['payload'])
        if rest==['join']:
            _throttle(_INVITE_ATTEMPTS,'邀请操作过于频繁，请一分钟后重试')
            return store.join_trip(uid,body.get('code'))
        if len(rest)==1:
            if 'payload' not in body: raise SyncError(400,'缺少行程数据')
            return store.save_trip(uid,rest[0],body.get('revision'),body['payload'])
        if len(rest)==2:
            trip_id,action=rest
            if action=='invite':
                _throttle(_INVITE_ATTEMPTS,'邀请操作过于频繁，请一分钟后重试')
                return store.invite(uid,trip_id)
            if action=='leave': return store.leave_trip(uid,trip_id)
            if action=='remove': return store.remove_member(uid,trip_id,body.get('uid'))
            if action=='delete': return store.delete_trip(uid,trip_id,body.get('revision'))
        raise SyncError(404,'接口不存在')

    def do_GET(self):
        if self.path.startswith(AI_PREFIX): return self._ai_route()
        if self.path.startswith('/api/sync/'): return self._sync_route()
        return super().do_GET()

    def _json_error(self, status, message):
        data = json.dumps({"ok": False, "error": message}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _image_json_error(self, status, code, message):
        # 图片代理的错误体沿用纯文本写法，code 只为与 AI 路由共用 fail 签名。
        self._json_error(status, message)

    def _authorize(self, prefix, token, limiter):
        messages = PROXY_MESSAGES[prefix]
        fail = self._ai_json_error if prefix == AI_PREFIX else self._image_json_error
        origin = self.headers.get("Origin")
        if origin and urlsplit(origin).netloc != self.headers.get("Host"):
            fail(403, "forbidden", messages["cross_origin"])
            return False
        if token:
            # compare_digest 比较字符串时遇到非 ASCII 字符会抛 TypeError（变成 500）。
            # 改为按字节比较，伪造的请求头得到应有的 401。
            supplied = self.headers.get("Authorization", "").encode("utf-8", "surrogateescape")
            expected = ("Bearer " + token).encode("utf-8", "surrogateescape")
            if not hmac.compare_digest(supplied, expected):
                fail(401, "auth_required", messages["auth_required"])
                return False
        elif not ipaddress.ip_address(self.client_address[0]).is_loopback:
            fail(403, "forbidden", messages["remote_token"])
            return False
        # 图片代理自己持有上游 ARK key；AI 代理的模型配置归属 ai_service.py。
        if prefix == IMAGES_PATH and not KEY:
            fail(503, "not_configured", messages["not_configured"])
            return False
        if not limiter.allow():
            fail(429, "rate_limited", messages["rate_limited"])
            return False
        return True


    def _ai_json_error(self, status, code, message):
        data = json.dumps({"ok": False, "error": {"code": code, "message": message}}, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _ai_route(self):
        if self.command not in ("GET", "POST"):
            self._ai_json_error(405, "method_not_allowed", "AI 代理仅支持 GET 与 POST")
            return
        target = self.path[len(AI_PREFIX):]
        if not target or ".." in target or "\\" in target:
            self._ai_json_error(404, "not_found", "AI 接口不存在")
            return
        # 健康检查只读配置、不产生任何模型调用，且每次打开页面都会发：不占 AI 调用额度
        limiter = AI_HEALTH_LIMIT if self.command == "GET" and target.split("?", 1)[0] == "health" else AI_LIMIT
        self._proxy_json(AI_PREFIX, AI_SERVICE_URL, AI_PROXY_TOKEN, AI_MAX_BODY, limiter)

    def _proxy_json(self, prefix, upstream, token, max_body, limiter):
        """`/api/images` 与 `/api/ai/*` 共用的代理骨架：同源校验 → 限流 → body 上限 → 转发。"""
        is_ai = prefix == AI_PREFIX
        messages = PROXY_MESSAGES[prefix]
        fail = self._ai_json_error if is_ai else self._image_json_error
        if not self._authorize(prefix, token, limiter):
            return

        body = b""
        if self.command == "POST":
            try:
                length = int(self.headers.get("Content-Length", 0))
            except ValueError:
                return fail(400, "bad_request", messages["bad_request"])
            # AI 代理允许空 body（GET/查询型接口）；图片代理要求 body 非空。
            if length > max_body or (not is_ai and length <= 0):
                return fail(413, "payload_too_large", messages["payload_too_large"].format(mib=max_body // MiB))
            if length < 0:
                return fail(400, "bad_request", messages["bad_request"])
            body = self.rfile.read(length) if length else b""

        parts = urlsplit(upstream)
        suffix = self.path[len(prefix):]
        path = parts.path.rstrip("/") + ("/" + suffix.lstrip("/") if suffix else "")
        if not is_ai:
            return self._generate_image(upstream, body)
        return self._forward_ai(parts, path, token, body)

    def _forward_ai(self, parts, path, token, body):
        headers = {"Content-Type": self.headers["Content-Type"]} if self.headers.get("Content-Type") else {}
        if self.headers.get("Accept"):
            headers["Accept"] = self.headers["Accept"]
        if token:
            headers["Authorization"] = "Bearer " + token
        connect = httplib.HTTPSConnection if parts.scheme == "https" else httplib.HTTPConnection
        conn = connect(parts.hostname, parts.port, timeout=AI_UPSTREAM_TIMEOUT)
        try:
            conn.request(self.command, path, body=body if self.command == "POST" else None, headers=headers)
            upstream = conn.getresponse()
            status = upstream.status
            payload = upstream.read()
            content_type = upstream.headers.get("Content-Type", "application/json")
        except (OSError, httplib.HTTPException):
            self._ai_json_error(502, "ai_service_unavailable", "AI 服务未启动，请先运行 web/ai_service.py")
            return
        finally:
            conn.close()

        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _generate_image(self, upstream, body):
        # 图片上游返回的是 JSON（b64 或临时 URL），须转成 data URI 再回给前端，不能原样透传。
        try:
            request = json.loads(body)
            payload = {
                "model": request.get("model") or DEFAULT_MODEL,
                "prompt": request["prompt"],
                "image": request["image"],
                "size": request.get("size", "1024x1024"),
                "response_format": "b64_json",
            }
            req = urllib.request.Request(
                upstream, data=json.dumps(payload).encode(),
                headers={"Authorization": "Bearer " + KEY, "Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=150) as r:
                res = json.loads(r.read())
            img = res["data"][0]
            if img.get("b64_json"):
                out = {"ok": True, "image": "data:image/jpeg;base64," + img["b64_json"]}
            else:
                with urllib.request.urlopen(img["url"], timeout=60) as ir:
                    out = {"ok": True, "image": "data:image/jpeg;base64," + base64.b64encode(ir.read()).decode()}
        except Exception:
            self.log_error("Image generation request failed")
            out = {"ok": False, "error": "Image generation failed; please try again"}
        data = json.dumps(out).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path.startswith(AI_PREFIX): return self._ai_route()
        if self.path.startswith('/api/sync/'): return self._sync_route()
        if self.path != IMAGES_PATH:
            self.send_error(404)
            return
        self._proxy_json(IMAGES_PATH, ARK, PROXY_TOKEN, MAX_BODY_BYTES, IMAGE_LIMIT)

    # ---- 静态文件发送的健壮性 -------------------------------------------
    # 这台开发机物理内存长期只剩几百 MB（用户常驻微信/Edge/设计软件），会出两种
    # 与业务无关的报错，都只影响单个请求线程，但默认实现会把整段栈刷进日志：
    #   1) 浏览器强刷 / 关标签页 / 切走页面 → sendall 抛 WinError 10053
    #      (ConnectionAbortedError)，每次刷新都刷两屏栈，把真正的错误淹掉；
    #   2) 内存耗尽时 shutil.copyfileobj 连 64KB 缓冲都分配不出来 → MemoryError。
    # 前者静默，后者记一行短日志后断开（响应体已截断，浏览器会重试）。
    CHUNK = 32 * 1024

    def copyfile(self, source, outputfile):
        try:
            while True:
                buf = source.read(self.CHUNK)
                if not buf:
                    return
                outputfile.write(buf)
        except MemoryError:
            self.log_error("out of memory while sending %s", self.path)
            self.close_connection = True
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True

    def handle_error(self, request, client_address):
        et = sys.exc_info()[0]
        if et and issubclass(et, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)):
            return
        super().handle_error(request, client_address)

    def end_headers(self):
        # 开发服务器：无构建步骤，源文件即产物。若允许缓存，改完代码刷新页面
        # 仍会跑旧脚本（本次会话已被此问题坑到两次），调试结果不可信。
        # 故对所有响应显式禁用缓存；生产部署不使用本服务器。
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        # 基础安全头：不让浏览器按内容猜类型（源码/数据文件即使被误配也不当作脚本执行），
        # 跨站请求不带来源页地址。未启用 default-src 类 CSP：页面有内联事件、
        # 3D 查看器依赖 new Function 与 blob Worker，严格策略需先改造前端。
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        super().end_headers()

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    # 默认仅回环访问；显式开放远程访问时必须配置 IMAGE_PROXY_TOKEN。
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "4173"))
    print("serving on %s:%d (static + /api/images)" % (host, port))
    ThreadingHTTPServer((host, port), H).serve_forever()

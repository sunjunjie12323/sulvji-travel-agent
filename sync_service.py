
"""Local-development account and versioned snapshot service. No external calls."""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time

MAX_BYTES = 32 * 1024 * 1024
ALLOWED = {'id','title','note','message','province','city','place','style','cutout','placed','page','x','y','rot','scale','favorite','takenAt','date','muted','persons','frame','photo','video','frames','privateOnly','text','builtin'}
MEDIA = {'frame','photo','video','frames'}
AI_LISTS = ('guides','itineraries')
AI_MAX_RECORDS = 500
AI_MAX_RECORD_BYTES = 200 * 1024
AI_MAX_BYTES = 2 * 1024 * 1024

# 共享行程独立于个人快照：载荷上限更小，邀请码 24 小时有效。
TRIP_PAYLOAD_MAX = 2 * 1024 * 1024
TRIP_NAME_MAX = 80
INVITE_TTL = 24 * 3600
# base32（RFC 4648 去掉 0/O/1/I 易混字符）共 32 个符号，6 位约 10 亿组合。
INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
INVITE_PATTERN = re.compile(r'[%s]{6}' % INVITE_ALPHABET)

class SyncError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message
        super().__init__(message)

def _reject_media(value, message='行程快照不能包含媒体'):
    if isinstance(value, str):
        if value.startswith('data:'): raise SyncError(400, message)
    elif isinstance(value, dict):
        for key, val in value.items():
            _reject_media(key, message); _reject_media(val, message)
    elif isinstance(value, list):
        for item in value: _reject_media(item, message)

def _trip_name(payload):
    for key in ('title', 'city'):
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()[:TRIP_NAME_MAX]
    return '未命名行程'

def validate_trip_payload(payload):
    """共享行程载荷：dict、序列化后 ≤2MiB、递归禁止任何内嵌媒体。"""
    if not isinstance(payload, dict): raise SyncError(400, '共享行程数据格式无效')
    _reject_media(payload, '共享行程不能包含媒体')
    try:
        encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError):
        raise SyncError(400, '共享行程数据格式无效')
    if len(encoded.encode()) > TRIP_PAYLOAD_MAX: raise SyncError(413, '共享行程数据超过2MiB')
    return encoded

def _validate_ai(ai):
    if not isinstance(ai, dict) or set(ai) - set(AI_LISTS):
        raise SyncError(400, 'AI 数据包含不支持的字段')
    for name in AI_LISTS:
        records = ai.get(name, [])
        if not isinstance(records, list) or len(records) > AI_MAX_RECORDS:
            raise SyncError(400, '每类AI记录最多500条')
        seen = set()
        for record in records:
            if not isinstance(record, dict):
                raise SyncError(400, 'AI 记录格式无效')
            ident = record.get('id')
            if not isinstance(ident, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', ident) or ident in seen:
                raise SyncError(400, 'AI 记录ID无效或重复')
            seen.add(ident)
            _reject_media(record)
            if len(json.dumps(record, ensure_ascii=False, allow_nan=False).encode()) > AI_MAX_RECORD_BYTES:
                raise SyncError(413, '行程数据过大')
    if len(json.dumps(ai, ensure_ascii=False, allow_nan=False).encode()) > AI_MAX_BYTES:
        raise SyncError(413, '行程数据过大')

def validate_snapshot(payload):
    if not isinstance(payload, dict): raise SyncError(400, '同步快照格式无效')
    if payload.get('format') == 1:
        if set(payload) != {'format','stickers'}: raise SyncError(400, '同步快照格式无效')
    elif payload.get('format') == 2:
        if set(payload) - {'format','stickers','ai'} or 'stickers' not in payload:
            raise SyncError(400, '同步快照格式无效')
        if 'ai' in payload: _validate_ai(payload['ai'])
    else:
        raise SyncError(400, '同步快照格式无效')
    items = payload['stickers']
    if not isinstance(items, list) or len(items) > 2000:
        raise SyncError(400, '每份快照最多2000张贴纸')
    seen = set()
    for item in items:
        if not isinstance(item, dict) or set(item) - ALLOWED:
            raise SyncError(400, '贴纸包含不支持的字段')
        ident = item.get('id')
        if not isinstance(ident, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', ident) or ident in seen:
            raise SyncError(400, '贴纸ID无效或重复')
        seen.add(ident)
        if item.get('privateOnly') not in (None, False):
            raise SyncError(400, '私密贴纸不能上传')
        for key, val in item.items():
            if key in MEDIA:
                urls = val if key == 'frames' else [val]
                if urls is None: continue
                if not isinstance(urls, list) or len(urls) > 120: raise SyncError(400, '媒体格式无效')
                for url in urls:
                    if url is None: continue
                    if not isinstance(url, str): raise SyncError(400, '媒体格式无效')
                    match = re.fullmatch(r'data:(?:image/(?:png|jpeg|webp)|video/(?:mp4|webm)(?:;codecs=[\w.,-]+)?);base64,([A-Za-z0-9+/=\s]+)', url)
                    if not match: raise SyncError(400, '仅支持内嵌照片和Live，不支持外部媒体地址')
                    try: base64.b64decode(match[1], validate=True)
                    except ValueError: raise SyncError(400, '媒体编码无效')
            elif key == 'persons':
                if not isinstance(val, list) or len(val)>3 or any(not isinstance(v,str) or len(v)>100 for v in val): raise SyncError(400, '人物字段无效')
            elif val is not None and not isinstance(val, (str, int, float, bool)):
                raise SyncError(400, '贴纸字段无效')
            elif isinstance(val, str) and len(val) > 10000:
                raise SyncError(400, '文本过长')
    encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False)
    if len(encoded.encode()) > MAX_BYTES: raise SyncError(413, '快照超过32MiB，请减少照片或Live数量')
    return encoded

class SyncStore:
    def __init__(self, path):
        self.path = Path(path).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.connect() as db:
            db.executescript('''
            CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, salt BLOB NOT NULL, secret BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, uid TEXT NOT NULL, expires INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS snapshots (uid TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0, payload TEXT, updated INTEGER);
            CREATE TABLE IF NOT EXISTS trips (id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, payload TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS trip_members (trip_id TEXT NOT NULL, uid TEXT NOT NULL, role TEXT NOT NULL, joined INTEGER NOT NULL, PRIMARY KEY(trip_id, uid));
            CREATE TABLE IF NOT EXISTS trip_invites (code TEXT PRIMARY KEY, trip_id TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS trip_members_uid ON trip_members(uid);
            CREATE INDEX IF NOT EXISTS trip_invites_trip ON trip_invites(trip_id);
            CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, product TEXT, channel TEXT, url TEXT, city TEXT, promo TEXT, uid TEXT, created INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS events_kind ON events(kind, created);
            CREATE TABLE IF NOT EXISTS promos (id TEXT PRIMARY KEY, slot TEXT NOT NULL, city TEXT, title TEXT NOT NULL, body TEXT, image TEXT, link TEXT, advertiser TEXT, weight INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS promos_slot ON promos(slot, city);
            CREATE TABLE IF NOT EXISTS merchants (id TEXT PRIMARY KEY, uid TEXT NOT NULL, name TEXT NOT NULL, city TEXT, category TEXT, contact TEXT, intro TEXT, link TEXT, plan TEXT NOT NULL DEFAULT 'basic', status TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS merchants_uid ON merchants(uid);
            CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, uid TEXT NOT NULL, author TEXT NOT NULL, title TEXT NOT NULL, city TEXT, days INTEGER, summary TEXT, cover TEXT, payload TEXT NOT NULL, likes INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS posts_city ON posts(city, created);
            CREATE TABLE IF NOT EXISTS post_likes (post_id TEXT NOT NULL, uid TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(post_id, uid));
            ''')
        for ddl in ("ALTER TABLE merchants ADD COLUMN plan TEXT NOT NULL DEFAULT 'basic'",
                    "ALTER TABLE merchants ADD COLUMN link TEXT"):
            try:
                with self.connect() as db: db.execute(ddl)
            except Exception:
                pass
        os.chmod(self.path, 0o600)
    def connect(self):
        db=sqlite3.connect(self.path, timeout=10)
        db.row_factory=sqlite3.Row
        return db
    def authenticate(self, name, password, register=False):
        if not isinstance(name,str) or not re.fullmatch(r'[a-zA-Z0-9_]{3,32}',name) or not isinstance(password,str) or not 10<=len(password)<=128:
            raise SyncError(400,'账号为3–32位字母数字下划线，密码为10–128位')
        name=name.lower()
        with self.connect() as db:
            if register:
                salt=secrets.token_bytes(16)
                secret=hashlib.scrypt(password.encode(),salt=salt,n=16384,r=8,p=1)
                uid=secrets.token_hex(16)
                try:
                    db.execute('INSERT INTO accounts VALUES (?,?,?,?)',(uid,name,salt,secret))
                    db.execute('INSERT INTO snapshots(uid) VALUES (?)',(uid,))
                except sqlite3.IntegrityError: raise SyncError(409,'账号已存在，请登录或换一个名称')
            else:
                row=db.execute('SELECT * FROM accounts WHERE name=?',(name,)).fetchone()
                salt=row['salt'] if row else b'constant-dummy-16'
                secret=hashlib.scrypt(password.encode(),salt=salt,n=16384,r=8,p=1)
                if not row or not hmac.compare_digest(row['secret'],secret): raise SyncError(401,'账号或密码错误')
                uid=row['id']
            token=secrets.token_urlsafe(32)
            db.execute('DELETE FROM sessions WHERE expires < ?',(int(time.time()),))
            db.execute('INSERT INTO sessions VALUES (?,?,?)',(hashlib.sha256(token.encode()).hexdigest(),uid,int(time.time())+86400))
        return token, {'id':uid,'name':name}
    def user(self, token):
        with self.connect() as db:
            row=db.execute('SELECT a.id,a.name FROM sessions s JOIN accounts a ON a.id=s.uid WHERE s.token=? AND s.expires>?',(hashlib.sha256(token.encode()).hexdigest(),int(time.time()))).fetchone()
        if not row: raise SyncError(401,'请先登录，或重新登录已过期的会话')
        return dict(row)
    def logout(self, token):
        with self.connect() as db: db.execute('DELETE FROM sessions WHERE token=?',(hashlib.sha256(token.encode()).hexdigest(),))
    def snapshot(self, uid):
        with self.connect() as db: row=db.execute('SELECT * FROM snapshots WHERE uid=?',(uid,)).fetchone()
        return {'revision':row['revision'],'updated':row['updated'],'snapshot':json.loads(row['payload']) if row['payload'] else None}
    def save(self, uid, revision, payload):
        if type(revision) is not int or revision<0: raise SyncError(400,'版本号无效')
        encoded=validate_snapshot(payload) if payload is not None else None
        now=int(time.time())
        with self.connect() as db:
            result=db.execute('UPDATE snapshots SET revision=revision+1,payload=?,updated=? WHERE uid=? AND revision=?',(encoded,now,uid,revision))
            if result.rowcount!=1: raise SyncError(409,'另一台设备已更新快照，请先读取云端版本再确认操作')
        return {'revision':revision+1,'updated':now}

    # ---- 共享行程 ------------------------------------------------------
    def trips(self, uid):
        with self.connect() as db:
            rows=db.execute('''SELECT t.id,t.name,t.revision,t.updated,m.role,a.name AS owner_name
                FROM trips t JOIN trip_members m ON m.trip_id=t.id AND m.uid=?
                JOIN accounts a ON a.id=t.owner ORDER BY t.updated DESC''',(uid,)).fetchall()
        return {'trips':[{'id':r['id'],'name':r['name'],'revision':r['revision'],'updated':r['updated'],'role':r['role'],'ownerName':r['owner_name']} for r in rows]}

    def create_trip(self, uid, payload):
        encoded=validate_trip_payload(payload)
        now=int(time.time()); trip_id=secrets.token_hex(12)
        with self.connect() as db:
            db.execute('INSERT INTO trips VALUES (?,?,?,?,?,?)',(trip_id,uid,_trip_name(payload),encoded,1,now))
            db.execute('INSERT INTO trip_members VALUES (?,?,?,?)',(trip_id,uid,'owner',now))
        return {'id':trip_id,'revision':1}

    def trip(self, uid, trip_id):
        with self.connect() as db:
            row,role=self._member(db,trip_id,uid)
            members=db.execute('''SELECT m.uid AS id,a.name,m.role FROM trip_members m
                JOIN accounts a ON a.id=m.uid WHERE m.trip_id=? ORDER BY m.joined''',(trip_id,)).fetchall()
        return {'id':row['id'],'name':row['name'],'revision':row['revision'],'updated':row['updated'],'role':role,
                'payload':json.loads(row['payload']),'members':[{'id':m['id'],'name':m['name'],'role':m['role']} for m in members]}

    def save_trip(self, uid, trip_id, revision, payload):
        if type(revision) is not int or revision<1: raise SyncError(400,'版本号无效')
        encoded=validate_trip_payload(payload)
        now=int(time.time())
        with self.connect() as db:
            self._member(db,trip_id,uid)
            result=db.execute('UPDATE trips SET payload=?,revision=revision+1,updated=? WHERE id=? AND revision=?',(encoded,now,trip_id,revision))
            if result.rowcount!=1: raise SyncError(409,'行程已被同行更新')
        return {'revision':revision+1}

    def invite(self, uid, trip_id):
        now=int(time.time())
        with self.connect() as db:
            _row,role=self._member(db,trip_id,uid)
            if role!='owner': raise SyncError(403,'只有创建者可以邀请成员')
            # 同一条行程只保留一个有效码：先吊销旧码再签发新码。
            db.execute('DELETE FROM trip_invites WHERE trip_id=?',(trip_id,))
            for _ in range(10):
                code=''.join(secrets.choice(INVITE_ALPHABET) for _ in range(6))
                try:
                    db.execute('INSERT INTO trip_invites VALUES (?,?,?,?)',(code,trip_id,now,now+INVITE_TTL))
                    return {'code':code,'expires':now+INVITE_TTL}
                except sqlite3.IntegrityError: continue
        raise SyncError(503,'邀请码生成失败，请稍后重试')

    def join_trip(self, uid, code):
        code=code.strip().upper() if isinstance(code,str) else ''
        now=int(time.time())
        with self.connect() as db:
            if not INVITE_PATTERN.fullmatch(code): raise SyncError(404,'邀请码无效或已过期')
            invite=db.execute('SELECT trip_id FROM trip_invites WHERE code=? AND expires>?',(code,now)).fetchone()
            if not invite: raise SyncError(404,'邀请码无效或已过期')
            trip_id=invite['trip_id']
            trip=db.execute('SELECT * FROM trips WHERE id=?',(trip_id,)).fetchone()
            if not trip: raise SyncError(404,'邀请码无效或已过期')
            if self._role(db,trip_id,uid) is None:
                db.execute('INSERT INTO trip_members VALUES (?,?,?,?)',(trip_id,uid,'editor',now))
                # 一次性：加入成功即吊销，其他人无法再用同一码。
                db.execute('DELETE FROM trip_invites WHERE code=?',(code,))
        return {'id':trip['id'],'name':trip['name'],'revision':trip['revision'],'payload':json.loads(trip['payload'])}

    def leave_trip(self, uid, trip_id):
        with self.connect() as db:
            _row,role=self._member(db,trip_id,uid)
            if role=='owner': raise SyncError(400,'创建者不能退出，只能移除成员或删除行程')
            db.execute('DELETE FROM trip_members WHERE trip_id=? AND uid=?',(trip_id,uid))
        return {}

    def remove_member(self, uid, trip_id, member):
        with self.connect() as db:
            row,role=self._member(db,trip_id,uid)
            if role!='owner': raise SyncError(403,'只有创建者可以移除成员')
            if not isinstance(member,str) or not member: raise SyncError(400,'成员ID无效')
            if member==row['owner']: raise SyncError(400,'不能移除创建者')
            result=db.execute('DELETE FROM trip_members WHERE trip_id=? AND uid=?',(trip_id,member))
            if result.rowcount!=1: raise SyncError(404,'成员不存在')
        return {}

    def delete_trip(self, uid, trip_id, revision):
        if type(revision) is not int or revision<1: raise SyncError(400,'版本号无效')
        with self.connect() as db:
            _row,role=self._member(db,trip_id,uid)
            if role!='owner': raise SyncError(403,'只有创建者可以删除行程')
            result=db.execute('DELETE FROM trips WHERE id=? AND revision=?',(trip_id,revision))
            if result.rowcount!=1: raise SyncError(409,'行程已被同行更新')
            db.execute('DELETE FROM trip_members WHERE trip_id=?',(trip_id,))
            db.execute('DELETE FROM trip_invites WHERE trip_id=?',(trip_id,))
        return {}

    def _role(self, db, trip_id, uid):
        row=db.execute('SELECT role FROM trip_members WHERE trip_id=? AND uid=?',(trip_id,uid)).fetchone()
        return row['role'] if row else None

    def _member(self, db, trip_id, uid):
        """非成员与不存在的行程统一 404，避免泄露行程存在性。"""
        row=db.execute('SELECT * FROM trips WHERE id=?',(trip_id,)).fetchone()
        role=self._role(db,trip_id,uid) if row else None
        if not row or not role: raise SyncError(404,'行程不存在')
        return row,role

    # ---- 埋点 ----------------------------------------------------------
    def event(self, payload):
        """匿名可写：只收固定字段，长度截断，不存储任何用户内容。"""
        if not isinstance(payload,dict): raise SyncError(400,'事件格式无效')
        def field(name,limit):
            value=payload.get(name)
            if not isinstance(value,str): return None
            # 去掉控制字符，避免把日志表当文本通道用
            cleaned=''.join(ch for ch in value if ch.isprintable())[:limit].strip()
            return cleaned or None
        url=field('url',500)
        if url and not re.match(r'^https://',url): url=None
        with self.connect() as db:
            db.execute('INSERT INTO events(kind,product,channel,url,city,promo,uid,created) VALUES (?,?,?,?,?,?,?,?)',
                (field('kind',20) or 'unknown',field('product',20),field('channel',20),url,
                 field('city',40),field('promo',40),field('uid',40),int(time.time())))
        return {}

    def stats(self):
        """后台看板用的粗粒度汇总：曝光/点击/外呼各多少，按来源分组。"""
        with self.connect() as db:
            rows=db.execute('''SELECT kind,channel,count(*) AS n FROM events GROUP BY kind,channel ORDER BY n DESC''').fetchall()
            city=db.execute('''SELECT city,count(*) AS n FROM events WHERE city IS NOT NULL GROUP BY city ORDER BY n DESC LIMIT 10''').fetchall()
            slots=db.execute('''SELECT slot,count(*) AS n FROM promos WHERE active=1 GROUP BY slot ORDER BY n DESC''').fetchall()
            merchants=db.execute('''SELECT status,count(*) AS n FROM merchants GROUP BY status''').fetchall()
        return {'kinds':[dict(row) for row in rows],'cities':[dict(row) for row in city],
                'slots':[dict(row) for row in slots],'merchants':[dict(row) for row in merchants]}

    # ---- 推广位 --------------------------------------------------------
    def promos(self, slot, city):
        """按位次取启用的推广：同城优先，其次全国位；按权重降序。"""
        slot=slot if isinstance(slot,str) and slot else 'feed'
        with self.connect() as db:
            rows=db.execute('''SELECT id,slot,city,title,body,image,link,advertiser,weight
                FROM promos WHERE active=1 AND slot=? AND (?='' OR city IS NULL OR city='' OR city=?)
                ORDER BY (?<>'' AND city IS NOT NULL AND city<>'') DESC, weight DESC, created DESC LIMIT 6''',
                (slot, (city or ''), (city or ''), (city or ''))).fetchall()
        return {'promos':[dict(row) for row in rows]}

    def add_promo(self, data):
        if not isinstance(data,dict): raise SyncError(400,'推广位格式无效')
        title=str(data.get('title') or '').strip()[:80]
        if not title: raise SyncError(400,'推广位需要标题')
        link=str(data.get('link') or '').strip()
        if link and not re.match(r'^https://',link): raise SyncError(400,'推广链接必须为 https')
        image=str(data.get('image') or '').strip()
        if image and not re.match(r'^https://',image): image=''
        ident=secrets.token_hex(8)
        with self.connect() as db:
            db.execute('INSERT INTO promos VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                (ident,str(data.get('slot') or 'feed')[:20],str(data.get('city') or '')[:40],title,
                 str(data.get('body') or '')[:200],image,link,str(data.get('advertiser') or '')[:40],
                 max(1,int(data.get('weight') or 1)),1,int(time.time())))
        return {'id':ident}

    # ---- 商家入驻 ------------------------------------------------------
    def merchant_apply(self, uid, data):
        if not isinstance(data,dict): raise SyncError(400,'申请格式无效')
        name=str(data.get('name') or '').strip()[:60]
        if not name: raise SyncError(400,'请填写商家名称')
        ident=secrets.token_hex(8)
        with self.connect() as db:
            db.execute('INSERT INTO merchants (id,uid,name,city,category,contact,intro,link,plan,status,created) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                (ident,uid,name,str(data.get('city') or '')[:40],str(data.get('category') or '')[:30],
                 str(data.get('contact') or '')[:80],str(data.get('intro') or '')[:400],str(data.get('link') or '')[:500] if str(data.get('link') or '').startswith('https://') else '',str(data.get('plan') or 'basic')[:10],'pending',int(time.time())))
        return {'id':ident,'status':'pending'}

    def merchants(self, uid):
        with self.connect() as db:
            rows=db.execute('SELECT id,name,city,category,contact,intro,link,plan,status,created FROM merchants WHERE uid=? ORDER BY created DESC',(uid,)).fetchall()
        return {'merchants':[dict(row) for row in rows]}

    def approve_merchant(self, uid, merchant_id):
        """本机演示用的审批：通过后按套餐立刻铺推广位，广场/探索页都能看到。
        线上要换成有角色校验的后台，这里只保证链路能跑通。"""
        slots={'basic':[('feed',1)],'plus':[('feed',2),('explore',2)],
               'flag':[('feed',3),('explore',3),('glance',3)]}
        with self.connect() as db:
            row=db.execute('SELECT * FROM merchants WHERE id=?',(merchant_id,)).fetchone()
            if not row: raise SyncError(404,'申请不存在')
            if row['status']=='approved': return {'promo':None}
            db.execute('UPDATE merchants SET status=? WHERE id=?',('approved',merchant_id))
            plan=str(row['plan'] or 'basic')
            promo_ids=[]
            for slot,weight in slots.get(plan,slots['basic']):
                promo_id=secrets.token_hex(8)
                db.execute('INSERT INTO promos VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                    (promo_id,slot,row['city'],row['name'],row['intro'],'',row['link'] or '',row['name'],weight,1,int(time.time())))
                promo_ids.append(promo_id)
        return {'promo':promo_ids[0] if promo_ids else None,'promos':promo_ids,'plan':plan}

    # ---- 旅行广场 ------------------------------------------------------
    def publish(self, uid, author, data):
        """发布一条公开游记：只存行程本体（无媒体）+ 一张 https 封面。"""
        if not isinstance(data,dict): raise SyncError(400,'发布内容格式无效')
        title=str(data.get('title') or '').strip()[:60]
        if not title: raise SyncError(400,'请填写标题')
        if 'payload' not in data: raise SyncError(400,'缺少行程内容')
        encoded=validate_trip_payload(data['payload'])
        cover=str(data.get('cover') or '').strip()
        if cover and not re.match(r'^https://',cover): cover=''
        try: days=int(data.get('days') or 0)
        except (TypeError,ValueError): days=0
        days=max(0,min(60,days))
        ident=secrets.token_hex(8)
        now=int(time.time())
        with self.connect() as db:
            db.execute('INSERT INTO posts VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                (ident,uid,str(author or '')[:32],title,str(data.get('city') or '')[:40],days,
                 str(data.get('summary') or '')[:200],cover,encoded,0,now,now))
        return {'id':ident}

    def feed(self, city='', limit=12, before=None):
        """公开信息流：不需要登录。按时间倒序，before 传上一页最后一条的 created。"""
        try: limit=max(1,min(30,int(limit)))
        except (TypeError,ValueError): limit=12
        try: before=int(before) if before else None
        except (TypeError,ValueError): before=None
        sql='SELECT id,author,title,city,days,summary,cover,likes,created FROM posts'
        args=[]
        where=[]
        if city: where.append('city=?'); args.append(city)
        if before: where.append('created<?'); args.append(before)
        if where: sql+=' WHERE '+' AND '.join(where)
        sql+=' ORDER BY created DESC LIMIT ?'; args.append(limit+1)
        with self.connect() as db:
            rows=db.execute(sql,tuple(args)).fetchall()
        items=[dict(row) for row in rows[:limit]]
        return {'posts':items,'next':items[-1]['created'] if len(rows)>limit and items else None}

    def post(self, post_id):
        with self.connect() as db:
            row=db.execute('SELECT * FROM posts WHERE id=?',(post_id,)).fetchone()
        if not row: raise SyncError(404,'这条游记不在了')
        item=dict(row)
        item['payload']=json.loads(item['payload'])
        return {'post':item}

    def unpublish(self, uid, post_id):
        with self.connect() as db:
            row=db.execute('SELECT uid FROM posts WHERE id=?',(post_id,)).fetchone()
            if not row: raise SyncError(404,'这条游记不在了')
            if row['uid']!=uid: raise SyncError(403,'只能撤下自己发布的游记')
            db.execute('DELETE FROM posts WHERE id=?',(post_id,))
            db.execute('DELETE FROM post_likes WHERE post_id=?',(post_id,))
        return {}

    def like(self, uid, post_id):
        """点赞是开关：点过再点即取消。"""
        with self.connect() as db:
            row=db.execute('SELECT id FROM posts WHERE id=?',(post_id,)).fetchone()
            if not row: raise SyncError(404,'这条游记不在了')
            existing=db.execute('SELECT 1 FROM post_likes WHERE post_id=? AND uid=?',(post_id,uid)).fetchone()
            if existing:
                db.execute('DELETE FROM post_likes WHERE post_id=? AND uid=?',(post_id,uid))
                db.execute('UPDATE posts SET likes=likes-1 WHERE id=?',(post_id,))
                liked=False
            else:
                db.execute('INSERT INTO post_likes VALUES (?,?,?)',(post_id,uid,int(time.time())))
                db.execute('UPDATE posts SET likes=likes+1 WHERE id=?',(post_id,))
                liked=True
            likes=db.execute('SELECT likes FROM posts WHERE id=?',(post_id,)).fetchone()['likes']
        return {'liked':liked,'likes':max(0,likes)}


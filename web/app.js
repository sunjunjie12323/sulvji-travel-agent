/* 旅行绘本 Web · Live 贴纸手账（设计稿对应版） */
"use strict";

/* ================= 状态 ================= */
const Store = {
  key: "guikesong_web_v2",
  data: null,
  load() {
    try { this.data = JSON.parse(localStorage.getItem(this.key)) || null; } catch (e) { this.data = null; }
    if (!this.data) {
      this.data = { stickers: [], trash: [], personTags: [], settings: { onboarded: false, name: "", bio: "", visibility: "private", chapterVis: {}, lastCity: "", lastProvince: "", seedPurged: true } };
    } else if (!this.data.settings.seedPurged) {
      // 迁移：清除早期演示假数据
      this.data.stickers = (this.data.stickers || []).filter(s => !/^sd\d/.test(s.id));
      this.data.settings.seedPurged = true;
      this.save();
    }
    /* 迁移（定位版·第一轮）：旧版本把「黔东南 / 贵州」写进 settings 当默认值，
       那不是用户的位置，只是当年的硬编码。凡是没真正定位过（没有 lastPos）、
       而省份又正好是被写死的贵州，就清掉，让用户从自己的位置重新开始。 */
    if (!this.data.settings.geoV2) {
      const st = this.data.settings;
      if (!st.lastPos) {
        if (st.lastCity === "黔东南") st.lastCity = "";
        if (st.lastProvince === "贵州") { st.lastProvince = ""; st.lastPlace = ""; }
      }
      st.geoV2 = true;
      this.data.settings = st;
      this.save();
    }
    /* 迁移（定位版·第二轮）：上一轮漏了「点过定位、但点的是旧版按钮」的人 ——
       旧 Camera.locate() 也会写 lastPos，于是 geoV2 判据失效，他们仍旧停在贵州。
       新逻辑只有 Geo.apply() 会写 locatedAt，所以「没有 locatedAt 却带着贵州」
       一定是旧版写死值，只能当脏数据清掉（清完引导页会让他重新定位）。 */
    if (!this.data.settings.geoV3) {
      const st = this.data.settings;
      if (!st.locatedAt) {
        if (st.lastProvince === "贵州") st.lastProvince = "";
        if (st.lastCity === "黔东南" || st.lastCity === "贵阳") st.lastCity = "";
        st.lastPlace = "";
        st.lastPos = null;
      }
      st.geoV3 = true;
      this.data.settings = st;
      this.save();
    }
    return this.data;
  },
  save() { // 防抖：高频操作（打字/拖动）不卡主线程
    clearTimeout(this._t);
    this._t = setTimeout(() => this._write(), 250);
  },
  saveNow() {
    clearTimeout(this._t);
    this._write();
  },
  _write() {
    // 大媒体 → IndexedDB；localStorage 只留元数据（几 KB，永不爆满）
    // 只写「媒体签名变了」的贴纸：原先每次保存都把全部贴纸重写一遍，
    // 贴纸一多就在主线程反复序列化 MB 级 dataURL（KNOWN_ISSUES P3#13 的同类问题）
    // 签名必须是内容级而非长度级：换一帧/AI 换风格都会产出「字节数相同但内容不同」
    // 的新 dataURL，长度签名会让 MediaDB.put 被跳过，刷新后丢帧（#2 BUG）
    this._sig = this._sig || new Map();
    // 贴纸 + 回收站都要写媒体。回收站的条目是同一张贴纸搬过去的，id 不变，
    // 所以 IndexedDB 里那条记录还在，hydrate 能回填出缩略图（#4 BUG）；
    // 但「删除时媒体已被清空」的条目必须显式删键，否则旧帧永远阴魂不散。
    const writeMedia = list => (list || []).forEach(s => {
      const sig = Store.mediaSig(s);
      if (this._sig.get(s.id) === sig) return;
      this._sig.set(s.id, sig);
      MediaDB.put(s).catch(error => {
        this._sig.delete(s.id);
        console.warn("[media] Save failed", error);
        Toast.show("媒体保存失败，请导出备份后检查存储空间");
      });
    });
    writeMedia(this.data.stickers);
    writeMedia(this.data.trash);
    const light = {
      ...this.data,
      trash: (this.data.trash || []).map(s => { const l = { ...s }; delete l.frame; delete l.photo; delete l.video; delete l.frames; return l; }),
      stickers: (this.data.stickers || []).map(s => {
        const l = { ...s };
        delete l.frame; delete l.photo; delete l.video; delete l.frames;
        return l;
      }),
    };
    try { localStorage.setItem(this.key, JSON.stringify(light)); } catch (e) {}
    document.dispatchEvent(new CustomEvent("guikesong:datasaved"));
  },
  /* 启动后从 IndexedDB 回填媒体字段（回收站也要回填，否则缩略图全是占位图 #4 BUG） */
  async hydrate() {
    try {
      await MediaDB.open();
      const media = await MediaDB.getAll();
      const backfill = list => (list || []).forEach(s => {
        const m = media[s.id];
        if (m) ["frame", "photo", "video", "frames"].forEach(k => { if (m[k] && !s[k]) s[k] = m[k]; });
      });
      backfill(this.data.stickers);
      backfill(this.data.trash);
    } catch (e) {}
    Home.render();
    if (document.body.classList.contains("book-mode")) Book.refreshPages();
  },
  /* 媒体内容签名：FNV-1a 哈希（避免整串 dataURL 进 Map，几 MB 的串做 key 会拖慢保存）。
     只要内容变一个字节签名就变，等长替换也能检出。 */
  mediaSig(s) {
    let h = 0x811c9dc5;
    const mix = str => {
      for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
      h = (h * 0x01000193) >>> 0;
    };
    mix("f"); mix(s.frame || "");
    mix("p"); mix(s.photo || "");
    mix("v"); mix(s.video || "");
    const fr = s.frames;
    if (fr && fr.length) { mix("n" + fr.length); fr.forEach(u => mix(u)); } else { mix("n"); }
    return h.toString(36);
  },
};
Store.load();
/* §6.1 回收站：超过 30 天的自动清掉（含 IndexedDB 里的媒体） */
(function purgeTrash() {
  const keep = Date.now() - 30 * 24 * 3600 * 1000;
  const trash = Store.data.trash || [];
  const alive = [];
  trash.forEach(t => {
    if ((t.deletedAt || 0) < keep) { MediaDB.del(t.id); } else { alive.push(t); }
  });
  if (alive.length !== trash.length) { Store.data.trash = alive; Store.save(); }
})();
Store.hydrate();

/* §6.3 存储预算与分级降级（X-13）
   localStorage 只有元数据（几 KB），真正的体积全在 IndexedDB 的媒体里。
   产品估算重度用户一年 500 张 ≈1~1.5GB，所以必须有一个上限和降级顺序，
   否则浏览器配额一满，MediaDB.put 直接抛错，用户看到的是「贴纸保存失败」。

   分级降级顺序（只自动动第 1 级）：
     ① frames  Live 抽帧候选 —— 从 video 能重新抽出来，是纯缓存
     ② photo   960 方图原图 —— 重跑 AI 画风/重算掩膜要用，丢了仍能看 frame
     ③ video   Live 本体 —— 用户内容，**绝不自动删**，只能用户自己动手
   即：自动清理永远只清可再生数据；真正的用户内容只有点「清理空间」才会动，
   而且只清回收站里已经躺过 30 天的（那条本来就要被 purgeTrash 收走）。 */
const Storage = {
  BUDGET: 512 * 1024 * 1024,   // 软预算 512MB：到这里开始提示并自动清 frames
  HARD: 768 * 1024 * 1024,     // 硬上限 768MB：新拍摄要先把 frames 清空才允许写入

  /* LRU 信号：打开卡片就是「用过一次」。保存时被打进贴纸元数据（不走 IndexedDB）。 */
  touch(id) {
    const s = Store.data.stickers.find(v => v.id === id) || (Store.data.trash || []).find(v => v.id === id);
    if (!s) return;
    s.usedAt = Date.now();
    Store.save();
  },

  /* 逐条体积台账：媒体字节 + 元数据 + 最后使用时间，按「最久没用」升序 */
  async ledger() {
    const [usage, est] = await Promise.all([
      MediaDB.usage().catch(() => ({})),
      navigator.storage && navigator.storage.estimate
        ? navigator.storage.estimate().catch(() => ({}))
        : Promise.resolve({}),
    ]);
    const rows = [];
    const live = Store.data.stickers || [];
    const trash = Store.data.trash || [];
    live.concat(trash).forEach(s => {
      const u = usage[s.id];
      if (!u) return;
      rows.push({
        id: s.id, bytes: u.bytes, hasFrame: u.hasFrame, hasVideo: u.hasVideo,
        hasFrames: u.hasFrames, updatedAt: s.updatedAt || s.takenAt || 0, usedAt: s.usedAt || s.takenAt || 0,
        inTrash: trash.indexOf(s) >= 0, title: s.title || "",
      });
    });
    rows.sort((a, b) => a.usedAt - b.usedAt);
    const used = rows.reduce((n, r) => n + r.bytes, 0);
    return { rows, used, quota: est.quota || 0, usageAll: est.usage || 0 };
  },

  /* 自动降级：按 LRU 清掉 frames，直到回到软预算以内。
     返回 {freed, dropped}；dropped 是「哪几张的 frames 被清了」，用于提示。 */
  async prune() {
    const { rows, used } = await this.ledger();
    if (used <= this.BUDGET) return { freed: 0, dropped: [] };
    let need = used - this.BUDGET;
    let freed = 0;
    const dropped = [];
    for (const r of rows) {
      if (need <= 0) break;
      if (!r.hasFrames) continue;
      const s = (Store.data.stickers || []).find(v => v.id === r.id)
        || (Store.data.trash || []).find(v => v.id === r.id);
      if (!s || !s.frames) continue;
      const before = MediaDB.sizeOf(s);
      s.frames = [];
      await MediaDB.put(s).catch(() => {});
      const after = MediaDB.sizeOf(s);
      const delta = Math.max(0, before - after);
      freed += delta; need -= delta;
      dropped.push(r.id);
    }
    if (dropped.length) Store.saveNow();
    return { freed, dropped };
  },

  /* 写入前的配额体检：超过硬上限就先清 frames；清完还超就拒绝，
     并把「能腾出多少」算给用户看，而不是干巴巴一句保存失败。 */
  async ensureRoom(extraBytes) {
    const { used } = await this.ledger();
    if (used + extraBytes <= this.HARD) return { ok: true, freed: 0 };
    const res = await this.prune();
    const after = (await this.ledger()).used;
    if (after + extraBytes <= this.HARD) return { ok: true, freed: res.freed };
    return {
      ok: false, freed: res.freed, used: after, extra: extraBytes,
      hint: "已经放不下新的 Live 了。先导出备份，再删几张不常用的贴纸。",
    };
  },
};

const STYLES = [
  { id: "album", name: "原图", thumb: "assets/sc_bridge.jpg", filter: "none" }, // §3.2 默认原图，不调 AI
  {
    id: "cartoon", name: "卡通", thumb: "assets/sc_miao_day.jpg", filter: "saturate(1.8) contrast(1.25) brightness(1.06)",
    prompt: "将这张照片转换为可爱卡通插画风：粗描边、平涂上色、色彩明快饱和，保留原图主体构图与内容",
  },
  {
    id: "oil", name: "油画", thumb: "assets/sc_terrace.jpg", filter: "saturate(1.7) contrast(1.3) brightness(.96)",
    prompt: "将这张照片转换为厚重油画风：明显笔触与刮刀痕、印象派光影、油画颜料质感，保留主体构图",
  },
  {
    id: "abstract", name: "抽象", thumb: "assets/sc_falls.jpg", filter: "hue-rotate(24deg) saturate(1.4) contrast(1.2)",
    prompt: "将这张照片转换为抽象几何构成风：色块拼接、点线面构成、扁平化现代抽象艺术，保留主体大致位置",
  },
  {
    id: "sticker", name: "贴纸", thumb: "assets/sc_people.jpg", filter: "saturate(2.05) contrast(1.35) brightness(1.06)",
    prompt: "将这张照片转换为贴纸风：粗黑描边、高饱和平涂色块、白色高光描边，主体轮廓清晰，保留原图构图",
  },
];
function styleFilter(id) { const s = STYLES.find(x => x.id === id); return s ? s.filter : "none"; }

/* 豆包 AI 风格生成（走本地代理 /api/images；失败返回 null 由调用方回退 CSS 滤镜） */
async function aiStyle(rawDataUrl, st) {
  if (!st || !st.prompt) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90000); // 90s 上限，超时回退滤镜
    const res = await fetch("/api/images", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: st.prompt, image: rawDataUrl, size: "2K" }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    const j = await res.json();
    return j.ok ? j.image : null;
  } catch (e) { return null; }
}
function hashRot(id) { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 997; return (h % 7) - 3; }

const OB_PAGES = [
  { img: "assets/env_ob1.webp", title: "拍下每一段旅途", body: "美食、风景、饮品和同行的人，\n都能被记录成 3 秒 Live。", chips: [["image", "画面"], ["sparkles", "声音"], ["map-pin", "地点"]] },
  { img: "assets/env_ob2.webp", title: "让 AI 把照片变成贴纸", body: "选择喜欢的画风，\n拍摄后会在后台自动生成。", chips: [["clock", "生成时可以继续拍摄"]] },
  { img: "assets/env_ob3.webp", title: "把回忆贴进自己的绘本", body: "按国家、省份和城市整理，\n随时翻页、写字、收藏和回看。", chips: [["shapes", "自由排版"], ["pen-tool", "手写涂鸦"], ["play", "Live回看"], ["download", "随时导出"]] },
];

/* 引导最后一页之后的那一步：定位。
   从「用户在哪」开始，而不是从某个默认省份开始。
   不强制：拒绝也能进 App，但会如实显示「未定位」并允许随时在相机页重试。 */
const OB_LOCATE = {
  idx: OB_PAGES.length, // 追加成最后一页，不塞进 OB_PAGES 以免污染点阵计数
  done: false,
  html() {
    const st = Geo.status;
    const msg = st === "asking" ? "正在读取你的位置…"
      : st === "denied" ? (Geo.lastError || "没有拿到定位权限")
        : st === "ok" ? `已定位到 ${Geo.label()}`
          : st === "unknown" ? (Geo.lastError || "定位到了，但不在已收录的行政区范围内")
            : "用当前位置决定这本手账从哪一页开始";
    const sub = st === "ok"
      ? "之后每贴一张，都会自动归到这个地方"
      : "你也可以先跳过，在相机页随时定位或手动选地点";
    return `<div class="ob-locate">
        <div class="ob-locate-ico"><i data-icon="map-pin" data-size="34"></i></div>
        <h1>你现在在哪？</h1>
        <p class="ob-locate-msg">${msg}</p>
        <p class="ob-locate-sub">${sub}</p>
        <button class="btn btn-orange" id="ob-loc-go">${st === "ok" ? "重新定位" : "允许定位"}</button>
      </div>`;
  },
};

/* 必须同时转义引号：本函数有相当一部分调用点用于 HTML 属性值
   （如 value="..."），只转义 & < > 会让含 " 的文本提前闭合属性，
   导致用户标题/备注被整段丢弃，并在元素上留下垃圾属性。 */
/* 列表错峰入场：优先交给 Motion（WAAPI，可取消、尊重 reduced-motion）；
   Motion 不可用时退回 CSS 类（.stagger-in + --i），保证降级路径仍能看到内容。 */
function stagger(root, sel) {
  if (!root) return;
  if (typeof Motion !== "undefined" && Motion.stagger) {
    Motion.stagger(root, sel, { limit: 8, step: 30, cap: 240, dy: 8 });
    return;
  }
  const items = root.querySelectorAll(sel);
  for (let i = 0; i < items.length; i++) {
    // 级联只递增到第 8 项就封顶：16 项 × 38ms 会让最后一项等 600ms 才出现
    items[i].style.setProperty("--i", Math.min(i, 8));
    items[i].classList.add("stagger-in");
  }
}

/* 取贴纸的可用图源：缺图（例如来自备份导入）时给占位，避免 src="undefined" 产生 404 */
/* 中性占位图：内联 SVG，不产生网络请求（原先指向吉祥物图，删掉后 404） */
const PLACEHOLDER_SRC = "data:image/svg+xml;utf8,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%27240%27 height=%27240%27%3E%3Crect width=%27240%27 height=%27240%27 fill=%27%23F3EFE7%27/%3E%3Cpath d=%27M60 150l35-45 30 35 25-28 30 38%27 stroke=%27%23C9C1B2%27 stroke-width=%276%27 fill=%27none%27/%3E%3C/svg%3E";

function frameOf(s) {
  return (s && (s.frame || s.photo)) || PLACEHOLDER_SRC;
}

function escapeHtml(t) {
  return String(t)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/* 分享链接解码：base64url → JSON，并做最低限度的结构校验。
   返回 null 表示链接不可用（损坏、编码错、版本不符）。 */
function decodeTripHash(raw) {
  try {
    const base64 = String(raw).replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
    const payload = JSON.parse(decodeURIComponent(escape(atob(padded))));
    if (!payload || payload.v !== 1 || !Array.isArray(payload.days)) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

/* 纸质提示条（替代原生 alert/confirm/prompt） */
const Toast = {
  _t: null,
  show(msg) {
    let el = document.getElementById("toast-pill");
    if (!el) {
      el = document.createElement("div");
      el.id = "toast-pill";
      el.setAttribute("role", "status"); // 读屏播报，不抢焦点
      el.setAttribute("aria-live", "polite");
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.remove("show");
    void el.offsetWidth; // 重新触发动画
    el.classList.add("show");
    clearTimeout(this._t);
    this._t = setTimeout(() => el.classList.remove("show"), 2200);
  },
  hide() {
    const el = document.getElementById("toast-pill");
    if (el) el.classList.remove("show");
    clearTimeout(this._t);
  },
};

/* WebAudio 合成音效（零资产）：翻页纸擦 / 贴纸落位 / 快门 */
const SoundFX = (() => {
  let ctx = null;
  function ac() {
    if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { } }
    if (ctx && ctx.state === "suspended") ctx.resume().catch(() => { });
    return ctx;
  }
  window.addEventListener("pointerdown", () => ac(), { once: true });
  function noise(dur, wire) {
    const c = ac(); if (!c) return;
    const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource(); src.buffer = buf;
    wire(c, src);
    src.start();
  }
  return {
    swish() { // 翻页：纸擦声（带通噪声扫频）
      noise(0.26, (c, src) => {
        const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 1.1;
        bp.frequency.setValueAtTime(1400, c.currentTime);
        bp.frequency.exponentialRampToValueAtTime(480, c.currentTime + 0.24);
        const g = c.createGain();
        g.gain.setValueAtTime(0.0001, c.currentTime);
        g.gain.exponentialRampToValueAtTime(0.16, c.currentTime + 0.05);
        g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.26);
        src.connect(bp); bp.connect(g); g.connect(c.destination);
      });
    },
    pop() { // 贴纸落位：软啵
      const c = ac(); if (!c) return;
      const o = c.createOscillator(), g = c.createGain();
      o.type = "sine";
      o.frequency.setValueAtTime(430, c.currentTime);
      o.frequency.exponentialRampToValueAtTime(175, c.currentTime + 0.12);
      g.gain.setValueAtTime(0.16, c.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.16);
      o.connect(g); g.connect(c.destination);
      o.start(); o.stop(c.currentTime + 0.18);
    },
    click() { // 快门：短促高频
      noise(0.06, (c, src) => {
        const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 2600;
        const g = c.createGain();
        g.gain.setValueAtTime(0.22, c.currentTime);
        g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.06);
        src.connect(hp); hp.connect(g); g.connect(c.destination);
      });
    },
  };
})();

/* 桌面键盘：←/→ 翻页，Esc 逐层退出 */
window.addEventListener("keydown", e => {
  if (e.key === "Escape") {
    if (document.getElementById("sheet-mask")) { Sheet._done(null); return; }
    const cm = document.getElementById("card-mask");
    if (cm && cm.style.display !== "none") { Card.close(); return; }
    // 换帧弹层（fp-mask）也要能 Esc 关，否则盖在卡片上层时 Esc 关的是卡片
    const fp = document.getElementById("fp-mask");
    if (fp) { FramePicker.close(); return; }
    // 位置微调浮层 / 展示柜 / 回收站：之前 Esc 完全不响应，
    // 浮层底下的事件监听还一直活着
    const pe = document.getElementById("pe-backdrop");
    if (pe) { PageEdit.close(); return; }
    const sc = document.getElementById("sc-mask");
    if (sc) { Showcase.close(); return; }
    const tr = document.getElementById("trash-mask");
    if (tr) { Trash.close(); return; }
    if (document.body.classList.contains("book-mode")) { Book.close(); return; }
  }
  if (document.body.classList.contains("book-mode")) {
    if (e.key === "ArrowRight") Book.flipNext();
    if (e.key === "ArrowLeft") Book.flipPrev();
  }
});

/* 纸屑庆祝：放置成功等里程碑时刻的小爆发 */
function confetti(cx, cy) {
  const box = document.createElement("div");
  box.className = "confetti";
  box.style.left = cx + "px"; box.style.top = cy + "px";
  const cols = ["#FF6B4A", "#FFB03A", "#8FC0A9", "#7FB3E8", "#F3D9A4", "#FF9D85"];
  for (let i = 0; i < 14; i++) {
    const p = document.createElement("i");
    p.style.background = cols[i % cols.length];
    p.style.setProperty("--dx", (Math.random() * 180 - 90) + "px");
    p.style.setProperty("--dy", (-50 - Math.random() * 90) + "px");
    p.style.setProperty("--rot", (Math.random() * 480 - 240) + "deg");
    p.style.setProperty("--dly", (Math.random() * 0.06) + "s");
    box.appendChild(p);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 1300);
}

/* 底部纸面板：确认框 / 文本输入（全面取代原生 confirm/prompt） */
const Sheet = {
  _open(html) {
    const origin = this._returnFocus || document.activeElement;
    this.close(false);
    this._returnFocus = origin instanceof HTMLElement ? origin : null;
    const mask = document.createElement("div");
    mask.className = "sheet-mask";
    mask.id = "sheet-mask";
    mask.innerHTML = `<div class="sheet-card" role="dialog" aria-modal="true" tabindex="-1">${html}</div>`;
    const card = mask.querySelector(".sheet-card");
    const body = document.createElement("div");
    body.className = "sheet-content";
    const footer = card.querySelector(".sheet-btns");
    [...card.childNodes].filter(node => node !== footer).forEach(node => body.appendChild(node));
    card.insertBefore(body, footer);
    const viewport = window.visualViewport;
    const fit = () => {
      if (viewport) {
        mask.style.top = `${viewport.offsetTop}px`;
        mask.style.height = `${viewport.height}px`;
        mask.style.bottom = "auto";
      }
    };
    fit();
    if (viewport) { viewport.addEventListener("resize", fit); viewport.addEventListener("scroll", fit); }
    this._releaseViewport = () => {
      if (viewport) { viewport.removeEventListener("resize", fit); viewport.removeEventListener("scroll", fit); }
    };
    const title = card.querySelector(".sheet-msg");
    card.setAttribute("aria-label", title?.textContent.trim() || "请选择操作");
    mask.addEventListener("pointerdown", e => { if (e.target === mask) this._done(null); });
    mask.addEventListener("keydown", e => {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault(); e.stopPropagation(); this._done(null); return;
      }
      if (e.key !== "Tab") return;
      const items = [...card.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex="0"]')].filter(el => el.getClientRects().length);
      if (!items.length) { e.preventDefault(); card.focus(); return; }
      const first = items[0], last = items[items.length - 1];
      if (!items.includes(document.activeElement) || (e.shiftKey && document.activeElement === first) || (!e.shiftKey && document.activeElement === last)) {
        e.preventDefault(); (e.shiftKey ? last : first).focus();
      }
    });
    this._mask = mask;
    document.body.appendChild(mask);
    // 入场：先让浏览器把「translateY(100%)」这个初始态算进样式，再加 .on 触发过渡。
    // 原来用的是 requestAnimationFrame，但在刚进页面/主线程忙的时候 rAF 可能晚到
    // 200~300ms（实测 320x568 冷启动时整整 280ms 才回调），这段时间弹层停在视口外、
    // 点了没反应。改成同步强制一次重排再挂类，入场立刻开始。
    void mask.offsetHeight;
    mask.classList.add("on");
    const target = mask.querySelector("#sheet-field, .sheet-opt.on") || mask.querySelector("#sheet-no") || card;
    target.focus({ preventScroll:true });
    if (target.classList.contains("sheet-opt")) target.scrollIntoView({ block:"nearest", behavior:"instant" });
  },
  _done(v) {
    const mask = this._mask;
    if (!mask) return;
    const cb = this._cb, origin = this._returnFocus;
    this._releaseViewport?.(); this._releaseViewport = null;
    this._mask = null; this._cb = null; this._returnFocus = null;
    mask.removeAttribute("id");
    mask.classList.remove("on");
    mask.inert = true;
    mask.style.pointerEvents = "none";
    mask.setAttribute("aria-hidden", "true");
    /* 遮罩要留 220ms 播退场动画，但它内部的 #sheet-list / #sheet-field /
       #sheet-yes 这些 id 必须立刻摘掉。否则下一层 Sheet 打开时
       document.getElementById("sheet-list") 会命中外层这个正在消失的旧列表，
       点选项落在死节点上 —— 二级选择（先省后市州）正好每次都踩中。 */
    mask.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
    setTimeout(() => mask.remove(), 220);
    if (origin?.isConnected && !origin.closest('[inert]')) origin.focus({ preventScroll:true });
    if (cb) cb(v);
  },
  close(restoreFocus = true) {
    const mask = this._mask || document.getElementById("sheet-mask");
    const cb = this._cb, origin = this._returnFocus;
    this._releaseViewport?.(); this._releaseViewport = null;
    this._mask = null; this._cb = null; this._returnFocus = null;
    if (mask) mask.remove();
    if (restoreFocus && origin?.isConnected && !origin.closest('[inert]')) origin.focus({ preventScroll:true });
    if (cb) cb(null);
  },
  confirm(msg, okText = "确定", danger = false) {
    return new Promise(res => {
      // 注意：_open() 首行会调 close()，而 close() 把 _cb 置空。
      // 因此 _cb 必须在 _open() 之后赋值，否则回调被抹掉、Promise 永不落定。
      this._open(`
        <p class="sheet-msg">${msg}</p>
        <div class="sheet-btns">
          <button class="btn btn-ghost" id="sheet-no">取消</button>
          <button class="btn ${danger ? "sheet-danger" : "btn-orange"}" id="sheet-yes">${escapeHtml(okText)}</button>
        </div>`);
      this._cb = v => res(!!v);
      document.getElementById("sheet-no").onclick = () => this._done(null);
      document.getElementById("sheet-yes").onclick = () => this._done(true);
    });
  },
  input({ title = "", placeholder = "", value = "", multiline = false, okText = "完成", password = false }) {
    return new Promise(res => {
      this._open(`
        ${title ? `<p class="sheet-msg"><b>${escapeHtml(title)}</b></p>` : ""}
        ${multiline
          ? `<textarea class="sheet-field" id="sheet-field" placeholder="${escapeHtml(placeholder)}" rows="4"></textarea>`
          : `<input class="sheet-field" id="sheet-field" placeholder="${escapeHtml(placeholder)}">`}
        <div class="sheet-btns">
          <button class="btn btn-ghost" id="sheet-no">取消</button>
          <button class="btn btn-orange" id="sheet-yes">${okText}</button>
        </div>`);
      this._cb = v => res(v);
      const f = document.getElementById("sheet-field");
      f.value = value;
      if (password && !multiline) { f.type = "password"; f.autocomplete = "off"; }
      f.setAttribute("aria-label", title || "请输入内容");
      f.focus();
      document.getElementById("sheet-no").onclick = () => this._done(null);
      document.getElementById("sheet-yes").onclick = () => this._done(f.value);
      if (!multiline) f.onkeydown = e => { if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); this._done(f.value); } };
    });
  },
  /* 列表选择：options = [{value, label, sub}]，返回选中项的 value 或 null */
  list({ title = "", options = [], value = null }) {
    return new Promise(res => {
      this._open(`
        ${title ? `<p class="sheet-msg"><b>${escapeHtml(title)}</b></p>` : ""}
        <div class="sheet-list" id="sheet-list">
          ${options.map(o => `
            <button type="button" class="sheet-opt${o.value === value ? " on" : ""}" data-v="${escapeHtml(o.value)}" aria-pressed="${o.value === value}">
              <b>${escapeHtml(o.label)}</b>${o.sub ? `<span>${escapeHtml(o.sub)}</span>` : ""}
            </button>`).join("")}
        </div>
        <div class="sheet-btns">
          <button class="btn btn-ghost" id="sheet-no">取消</button>
        </div>`);
      this._cb = v => res(v);
      document.getElementById("sheet-no").onclick = () => this._done(null);
      document.getElementById("sheet-list").onclick = e => {
        const opt = e.target.closest(".sheet-opt");
        if (opt) this._done(opt.dataset.v);
      };
    });
  },
};

function modeOf(arr) {
  const cnt = {};
  let best = null, n = 0;
  arr.forEach(v => { if (v) { cnt[v] = (cnt[v] || 0) + 1; if (cnt[v] > n) { n = cnt[v]; best = v; } } });
  return best;
}

/* ================= 定位：经纬度 → 省 / 市 =================
   「从用户定位位置开始」的唯一入口。三层：
   1) ProvinceMap.locate() —— 省界多边形（全国 35 要素）+ 贵州 9 市州细化
   2) nearestPoi() —— 12 个贵州景点，命中就把景点名当 place
   3) 兜底 —— 拿不到定位时留空，由 UI 显示「未定位」，绝不默认成某个省
   定位失败不能静默：此前 Camera.locate() 的 error 回调是空的，
   用户拒权后界面一直显示默认省份，看起来像"定位成功了但定错了"。 */
const Geo = {
  _pending: null,
  status: "idle", // idle | asking | ok | denied | unsupported
  lastError: "",
  /* 统一入口：返回 { province, city, place, pos } | null */
  async resolve(opts) {
    if (!navigator.geolocation) { this.status = "unsupported"; this.lastError = "设备不支持定位"; return null; }
    const timeout = (opts && opts.timeout) || 8000;
    this.status = "asking";
    const pos = await new Promise(res => {
      try {
        navigator.geolocation.getCurrentPosition(
          p => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
          e => { this.lastError = (e && e.message) || "定位失败"; res(null); },
          { timeout, maximumAge: 300000, enableHighAccuracy: false },
        );
      } catch (e) { this.lastError = String(e); res(null); }
    });
    if (!pos) { this.status = "denied"; return null; }
    const hit = await ProvinceMap.locate(pos.lat, pos.lng);
    const poi = nearestPoi(pos.lat, pos.lng);
    const out = {
      province: hit.province || (poi ? "贵州" : ""),
      city: hit.city || (poi ? poi.city : ""),
      place: poi ? poi.name : "",
      pos,
    };
    this.status = out.province ? "ok" : "unknown";
    if (!out.province) this.lastError = "定位到了，但不在已收录的行政区范围内";
    return out;
  },
  /* 把定位结果写进 settings；refresh=true 时立刻刷新界面 */
  apply(r, opts) {
    if (!r) return false;
    const s = Store.data.settings;
    if (r.pos) s.lastPos = { lat: r.pos.lat, lng: r.pos.lng, acc: r.pos.acc };
    if (r.province) s.lastProvince = r.province;
    if (r.city) s.lastCity = r.city;
    if (r.place) s.lastPlace = r.place;
    s.locatedAt = Date.now();
    Store.save();
    if (!opts || opts.refresh !== false) {
      if (typeof Camera !== "undefined" && Camera.refreshLoc) Camera.refreshLoc();
    }
    return !!r.province;
  },
  /* 人类可读的一句 */
  label(s) {
    s = s || Store.data.settings;
    if (s.lastPlace) return s.lastCity ? `${s.lastPlace} · ${s.lastCity}` : s.lastPlace;
    if (s.lastProvince && s.lastCity) return `中国 · ${s.lastProvince} · ${s.lastCity}`;
    if (s.lastProvince) return `中国 · ${s.lastProvince}`;
    return "未定位";
  },
};

/* 贵州景点库（经纬度 + 各自匹配半径）。
   radius 是该点位自己的「算作到这里了」的半径（米），不是统一阈值：
   景区级（瀑布、峰林、梯田、保护区）给 2000–3000m，
   古镇/村寨/公园给 800m，单体建筑（甲秀楼、会址）给 300m。
   为什么必须分点设：早期统一用 60km 判定，实测贵州陆地 51% 的面积会被标成某个具体景点
   （站在离黄果树瀑布 55km 的另一个县，卡片标题会写「黄果树瀑布」）。按各自半径判定后降到 0.056%。
   数据来源：Travel2/Travel2-source-clean/src/data/pois.js（25 条）+ 本项目原 12 条，
   按同城 1.5km 去重合并为 26 条。**坐标与文案仍需按官方口径逐条核准**，见 W-05 / T-01。 */
const POIS = [
  { name: "花溪公园", city: "贵阳", lat: 26.42, lng: 106.67, radius: 800,
    oneLiner: "贵阳人周末骑车的地方，河上有一排踩水过河的石墩。" },
  { name: "甲秀楼", city: "贵阳", lat: 26.57, lng: 106.71, radius: 300,
    oneLiner: "明代建在南明河鳌矶石上，四百多年没挪过窝。" },
  { name: "黔灵山公园", city: "贵阳", lat: 26.6, lng: 106.7, radius: 800,
    oneLiner: "贵阳城里的山，猴子会抢你手里的东西，抓紧包。" },
  { name: "青岩古镇", city: "贵阳", lat: 26.34, lng: 106.68, radius: 800,
    oneLiner: "六百年的石头城，来一碗卤猪脚配玫瑰糖。" },
  { name: "天河潭", city: "贵阳", lat: 26.42, lng: 106.55, radius: 800,
    oneLiner: "水洞旱洞都有，离贵阳市区半小时。" },
  { name: "赤水丹霞", city: "遵义", lat: 28.42, lng: 105.87, radius: 2000,
    oneLiner: "世界自然遗产，红色岩壁配桫椤林，像回到恐龙时代。" },
  { name: "茅台镇", city: "遵义", lat: 27.85, lng: 106.37, radius: 800,
    oneLiner: "赤水河边一条街全是酒，空气里都是酱香味。" },
  { name: "遵义会议会址", city: "遵义", lat: 27.69, lng: 106.92, radius: 300,
    oneLiner: "1935 年的那栋两层小楼，楼上会议室的木桌还按原样摆着。" },
  { name: "黄果树瀑布", city: "安顺", lat: 25.99, lng: 105.68, radius: 2000,
    oneLiner: "亚洲第一大瀑布，水帘洞能从瀑布背后穿过去，出来必湿。" },
  { name: "龙宫", city: "安顺", lat: 26.15, lng: 105.83, radius: 800,
    oneLiner: "坐船进溶洞，水路一直通到底，全程不用下船。" },
  { name: "二十四道拐", city: "黔西南", lat: 25.79, lng: 105.13, radius: 2000,
    oneLiner: "抗战时的滇黔运输线，二十四个发夹弯叠在一面坡上。" },
  { name: "双乳峰", city: "黔西南", lat: 25.39, lng: 105.65, radius: 2000,
    oneLiner: "贞丰的两座对称锥峰，当地叫它「大地之母」。" },
  { name: "万峰林", city: "黔西南", lat: 25, lng: 104.88, radius: 2000,
    oneLiner: "上万座锥形峰丛里嵌着八卦田，秋天是金的。" },
  { name: "加榜梯田", city: "黔东南", lat: 25.62, lng: 108.55, radius: 2000,
    oneLiner: "苗族人在陡坡上经营千余年的稻作梯田，注水季层层如镜。" },
  { name: "施秉云台山", city: "黔东南", lat: 27.13, lng: 108.13, radius: 2000,
    oneLiner: "白云岩喀斯特，山体是灰白色的，和别处的绿山不一样。" },
  { name: "西江千户苗寨", city: "黔东南", lat: 26.49, lng: 108.18, radius: 800,
    oneLiner: "世界最大的苗族聚居村寨，夜灯亮起时像星星落进了山谷。" },
  { name: "肇兴侗寨", city: "黔东南", lat: 25.91, lng: 109.16, radius: 800,
    oneLiner: "五座鼓楼各属一房族，傍晚有侗族大歌，无伴奏。" },
  { name: "镇远古镇", city: "黔东南", lat: 27.05, lng: 108.43, radius: 800,
    oneLiner: "㵲阳河把古城绕成一个 S，青龙洞贴着峭壁盖了几百年。" },
  { name: "荔波小七孔", city: "黔南", lat: 25.28, lng: 107.72, radius: 2000,
    oneLiner: "喀斯特森林里的翡翠河谷，那座七孔桥两百多岁了。" },
  { name: "樟江大七孔", city: "黔南", lat: 25.3, lng: 107.68, radius: 2000,
    oneLiner: "小七孔隔壁，主打天生桥和峡谷，人少很多。" },
  { name: "中国天眼", city: "黔南", lat: 25.68, lng: 106.8, radius: 3000,
    oneLiner: "500 米口径射电望远镜。观景台要坐摆渡车上去，手机得寄存。" },
  { name: "百里杜鹃", city: "毕节", lat: 27.18, lng: 105.9, radius: 2000,
    oneLiner: "野生杜鹃林带，一棵树能开出几种颜色。花期只有三四月。" },
  { name: "织金洞", city: "毕节", lat: 26.72, lng: 105.77, radius: 800,
    oneLiner: "地下的石林宫殿，最高的石笋十几层楼高。" },
  { name: "梵净山", city: "铜仁", lat: 27.91, lng: 108.69, radius: 2000,
    oneLiner: "世界自然遗产，金顶一线天把山劈成两半，两边各有一座庙。" },
  { name: "石阡温泉", city: "铜仁", lat: 27.52, lng: 108.23, radius: 800,
    oneLiner: "城中心的地热泉，泡完直接逛街。" },
  { name: "妥乐古银杏", city: "六盘水", lat: 25.83, lng: 104.78, radius: 800,
    oneLiner: "上千棵古银杏围着一个村子，十一月满地金黄。" },
];
/* 34 个省级行政区：章节单位 = 省（§3.3）。地图素材合规另见 docs/KNOWN_ISSUES.md P0#1 */
const PROVINCES = [
  "北京", "天津", "河北", "山西", "内蒙古", "辽宁", "吉林", "黑龙江",
  "上海", "江苏", "浙江", "安徽", "福建", "江西", "山东", "河南",
  "湖北", "湖南", "广东", "广西", "海南", "重庆", "四川", "贵州",
  "云南", "西藏", "陕西", "甘肃", "青海", "宁夏", "新疆",
  "台湾", "香港", "澳门",
];
const CITIES = ["贵阳", "遵义", "安顺", "黔东南", "黔南", "黔西南", "毕节", "铜仁", "六盘水"];


/* 就近匹配景点：每个点位用自己的 radius（米）判定，不再用统一 60km。
   统一阈值会把贵州 51% 的陆地误判成某个景点；按各自半径只有 0.056%。
   命中多个时取「离自己半径边界最近」的那个（km / radius 最小），
   这样站在小七孔门口不会被 30km 外的中国天眼抢走。 */
function nearestPoi(lat, lng) {
  let best = null, br = 1e9;
  for (const p of POIS) {
    const km = Math.hypot(p.lat - lat, (p.lng - lng) * Math.cos(p.lat * Math.PI / 180)) * 111;
    const r = (p.radius || 800) / 1000;
    if (km >= r) continue;
    const ratio = km / r;
    if (ratio < br) { br = ratio; best = p; }
  }
  return best;
}

/* 内置装饰贴纸库（可反复选用） */
const BUILTINS = [
  { id: "tree", frame: "assets/stk_tree.png" },
  { id: "mountain", frame: "assets/stk_mountain.png" },
  { id: "sun", frame: "assets/stk_sun.png" },
  { id: "cloud", frame: "assets/stk_cloud.png" },
  { id: "camera", frame: "assets/stk_camera.png" },
  { id: "heart", frame: "assets/stk_heart.png" },
  { id: "star", frame: "assets/stk_star.png" },
  { id: "bowl", frame: "assets/stk_bowl.png" },
  { id: "ticket", frame: "assets/stk_ticket.png" },
  { id: "flag", frame: "assets/stk_flag.png" },
];

/* 关页面前把防抖中的存档落盘 */
window.addEventListener("beforeunload", () => Store.saveNow());

/* ================= 应用骨架 ================= */
const NO_TAB = ["onboarding", "privacy", "print", "settings", "guizhou", "guide", "explore", "nearby", "trips"];
/* 视图切换的 DOM 收尾：目标是同步契约 —— 调用返回时 .active 与各页 render 都已完成。
   退出动画不阻塞这件事：旧视图立刻让出 .active 并进入 .leaving（inert，不可点不可聚焦），
   动画跑完只清它自己，绝不碰新目标。 */
const HAS_MOTION = typeof Motion !== "undefined";
const App = {
  current: "home",
  go(tab) {
    const previous = this.current;
    // An action inside the journal can leave home directly (for example its camera CTA).
    if(tab !== 'home' && document.body.classList.contains('book-mode')) {
      PageEdit.close();
      Book3D.closeBook();
      document.body.classList.remove('book-mode');
    }
    // 离开拍摄页前，把确认条上还没落盘的那张按当前值存下（§3.1 不打断连续拍摄）
    if (this.current === "camera" && tab !== "camera") {
      Camera.cancelImport();
      Camera.releaseStream();
      if (typeof ConfirmBar !== "undefined") ConfirmBar.flush();
    }
    if (Store.data.settings.onboarded !== true && tab !== "home") tab = "home";
    this.current = tab;
    if (window.RoomStage) RoomStage.navigate(previous, tab);
    const next = document.getElementById("view-" + tab);
    document.querySelectorAll(".view").forEach(v => {
      if (v === next) {
        if (HAS_MOTION) Motion.cancel(v); // 目标可能还挂着上一次的退出动画，先收回
        v.classList.remove("leaving");
        v.inert = false;
        v.removeAttribute("aria-hidden");
        return;
      }
      if (v.classList.contains("active")) {
        if (HAS_MOTION) Motion.leave(v);
        else v.classList.remove("active");
      } else {
        v.classList.remove("active", "leaving");
        v.inert = false;
        v.removeAttribute("aria-hidden");
      }
    });
    next.classList.add("active");
    /* 房内转场交给 room-navigator：滑入方向与延迟取自 3D 镜头的真实横向位移
       （书桌→相机柜→镜子），并保证 from===to 时绝不重播入场——这正是
       "从镜子回书桌却像又从书桌起步"的病根。非房内页面仍用统一下沉淡入。 */
    const roomHandled = !!(window.RoomNavigator && window.RoomNavigator.isRoom(tab)
      && window.RoomNavigator.enterView(next, previous, tab));
    if (!roomHandled && HAS_MOTION) Motion.enter(next, { dy: 8, duration: 220 });
    document.querySelectorAll(".tabbar .tab").forEach(t => {
      const selected=t.dataset.tab === tab;
      t.classList.toggle("on", selected);
      if(selected)t.setAttribute('aria-current','page');else t.removeAttribute('aria-current');
    });
    document.getElementById("tabbar").style.display = NO_TAB.includes(tab) ? "none" : "flex";
    if (window.TripCenter) TripCenter.renderPill();
    if (tab === "home") Home.render();
    if (tab === "square") Square.render();
    if (tab === "album" && window.Album) Album.render();
    if (tab === "profile") { Profile.render(); try { window.Workspace3D?.setProfile?.(true); } catch (e) {} }
    if (tab === "guide" && window.Guide) Guide.render();
    if (tab === "explore" && window.Explore) Explore.render();
    if (tab === "nearby" && window.Nearby) Nearby.render();
    if (tab === "trips" && window.TripCenter) TripCenter.render();
    if (tab === "map") MapView.render();
    if (tab === "privacy") Privacy.render();
    if (tab === "settings") Settings.render();
    if (tab === "guizhou") Guizhou.render();
    if (tab === "print" && typeof Print !== "undefined") Print.open();
    Iconify.apply();
    if (typeof A11y !== "undefined") A11y.scan(); // 重新扫描动态内容
  },
  boot() {
    if (!Store.data.settings.onboarded) OB.start();
    else this.go("home");
    HomeSheet.init();
    Iconify.apply();
    this._checkAiHealth();
    AIStore.init(Store);
    AIStore.ensure();
    if (typeof CloudSync !== "undefined") {
      CloudSync.init({ store: Store, aiStore: AIStore, sheet: Sheet, toast: Toast });
      CloudSync.start();
    }
    Guide.init({ store: Store, aiStore: AIStore, toast: Toast, iconify: Iconify, escapeHtml, app: this, sheet: Sheet });
    Explore.init({ store: Store, aiStore: AIStore, toast: Toast, iconify: Iconify, escapeHtml, app: this });
    TripCenter.init({ store: Store, aiStore: AIStore, app: this, toast: Toast, iconify: Iconify, escapeHtml, sheet: Sheet });
    /* 行中三件套的两个新模块：先于下面这次 renderHomeCard 初始化（首页卡片会用到 Companion） */
    if (window.Companion) {
      Companion.init({ store: Store, aiStore: AIStore, app: this, toast: Toast, iconify: Iconify, escapeHtml });
    }
    if (window.Nearby) {
      Nearby.init({ store: Store, aiStore: AIStore, app: this, toast: Toast, iconify: Iconify, escapeHtml });
    }
    /* 广场：发布/浏览/参考计划都要读写本机行程与账号，所以把同一套依赖再注入一份 */
    if (window.Community) {
      Community.init({ store: Store, aiStore: AIStore, app: this, toast: Toast, iconify: Iconify, escapeHtml, cloud: (typeof CloudSync !== "undefined" ? CloudSync : null), tripCenter: TripCenter });
    }
    if (window.CityArchive) {
      CityArchive.init({ aiStore: AIStore, toast: Toast, iconify: Iconify, escapeHtml, app: this });
    }
    TripCenter.renderHomeCard();
    Booklet.init({ guides: AIStore, itineraries: AIStore });
    void this._importSharedTrip();
  },
  /* 同游者闭环的接收端：#trip= 里是被分享的行程。导入必须新建一条本机行程，
     并且无论导入成功与否都要把 hash 清掉——否则刷新页面会重复导入。 */
  async _importSharedTrip() {
    const hash = String(location.hash || "");
    if (hash.indexOf("#trip=") !== 0) return;
    const clearHash = () => history.replaceState(null, "", location.pathname + location.search);
    const payload = decodeTripHash(hash.slice("#trip=".length));
    if (!payload) {
      clearHash();
      Toast.show("链接无效或已损坏");
      return;
    }
    const name = payload.title || payload.city || "一条行程";
    const accepted = await Sheet.confirm(`导入「${escapeHtml(name)}」？将作为一条新行程加入本机`, "导入");
    clearHash();
    if (!accepted) return;
    const record = AIStore.addItinerary(Object.assign({}, payload, {
      id: "i" + Date.now(),
      source: "shared",
      createdAt: Date.now(),
    }));
    Toast.show("已导入行程");
    TripCenter.open(record.id);
  },
  /* AI 健康状态：首屏渲染之后异步取，失败静默；configured=false 时给入口加提示 */
  async _checkAiHealth() {
    let data = null;
    try {
      const res = await fetch("/api/ai/health", { headers: { Accept: "application/json" } });
      data = await res.json();
    } catch (e) {
      return;
    }
    window.AI_HEALTH = data || null;
    /* 首页卡片上的新入口（抬眼看看 / 行前听讲解）按服务端能力显示：
       能力信息比首屏晚到，到了之后补画一次，否则用户停在首页时要切过页面才看得见 */
    if (window.TripCenter && typeof TripCenter.renderHomeCard === "function") TripCenter.renderHomeCard();
    if (!data || data.configured !== false) return;
    const row = document.querySelector("#cf-guide-row .v");
    if (row) row.textContent = "AI 服务未开通";
    const btn = document.querySelector('.ai-quicklinks button[data-ai-entry="guide"]');
    if (btn && !btn.querySelector(".ai-off")) {
      const em = document.createElement("em");
      em.className = "ai-off";
      em.textContent = "未开通";
      btn.appendChild(em);
    }
  },
};
window.App = App; // 给 HTML 里的 onclick 用

/* ================= 引导页 ================= */
const OB = {
  idx: 0,
  start() {
    document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
    document.getElementById("view-onboarding").classList.add("active");
    document.getElementById("tabbar").style.display = "none";
    this.idx = 0;
    this.render();
  },
  render() {
    // 超出 OB_PAGES 的那一页是定位页（不是营销页，所以单独渲染）
    if (this.idx >= OB_PAGES.length) return this.renderLocate();
    const p = OB_PAGES[this.idx];
    document.getElementById("ob-stage").innerHTML =
      `<img src="${p.img}"><h1>${p.title}</h1><p>${p.body.replace(/\n/g, "<br>")}</p>
       <div class="ob-chips">${p.chips.map(c => `<span><i data-icon="${c[0]}" data-size="15"></i>${c[1]}</span>`).join("")}</div>`;
    document.getElementById("ob-dots").innerHTML =
      OB_PAGES.map((_, i) => `<i class="${i === this.idx ? "on" : ""}"></i>`).join("");
    document.getElementById("ob-next").textContent = "下一步";
    Iconify.apply(document.getElementById("ob-stage"));
  },
  renderLocate() {
    document.getElementById("ob-stage").innerHTML = OB_LOCATE.html();
    document.getElementById("ob-dots").innerHTML = "";
    document.getElementById("ob-next").textContent = "开始使用";
    document.getElementById("ob-next").classList.remove("btn-orange");
    document.getElementById("ob-next").classList.add("btn-ghost");
    Iconify.apply(document.getElementById("ob-stage"));
    const go = document.getElementById("ob-loc-go");
    if (go) go.onclick = () => this.doLocate();
  },
  async doLocate() {
    const go = document.getElementById("ob-loc-go");
    if (go) { go.disabled = true; go.textContent = "定位中…"; }
    const r = await Geo.resolve({ timeout: 10000 });
    if (r && r.province) Geo.apply(r, { refresh: false });
    this.renderLocate();
  },
  next() {
    if (this.idx < OB_PAGES.length) { this.idx++; this.render(); }
    else this.skip();
  },
  skip() {
    Store.data.settings.onboarded = true;
    Store.save();
    App.go("home");
  },
};
document.getElementById("ob-next").onclick = () => OB.next();

/* ================= 领域模型（Trip / Booklet / Recall / ShareCard） =================
   已切出到 domain.js（需先于本文件加载），此处不再重复定义。 */
/* ================= 首页 ================= */
let __book3dReady = false;
function ensureBook3D() {
  if (__book3dReady) return;
  const canvas = document.getElementById("book3d-canvas");
  if (!canvas || !window.Book3D) return;
  if (canvas.clientWidth === 0) {
    // 视图尚未布局（例如跳过引导后直接进书本）：下一帧重试，最多 90 帧，避免死循环
    if ((ensureBook3D._tries = (ensureBook3D._tries || 0) + 1) < 90) requestAnimationFrame(ensureBook3D);
    return;
  }
  Book3D.init(canvas, {
    onBookTap: () => Book.open(),
    onPageTap: (page, x, y) => Book.tapPage(page, x, y),
    onPageDown: (uv, e) => Book.pageDown(uv, e),
    onOpened: () => Book.updateStatus(),
    onFlipDone: () => Book.updateStatus(),
    onNewPage: idx => Book.blankDef(idx),
    // 目录页的行点击由 book-stage.js 直接派发到这里（DOM 行拿得到真实 rect，不用再按像素反查）
    onChapter: name => Book.openChapter(name),
    onCta: () => Camera.open(),
    onFlipBlocked: dir => {
      // 注意：本文件是 "use strict"，这层箭头函数里的 this 是 undefined，
      // 必须显式用 Book. 取状态（否则这里会抛 TypeError 并被 book-stage 的 try/catch 吞掉，
      // 表现就是"点了下一页毫无反应"）。
      if (dir !== "next") return;
      // 扉页没有"下一页"，但点下一页的意图显然是进贴纸页 —— 顺着意图走，别让按钮变成死键
      if (Book.atCover && Book.chapter) { Book.openPages(); return; }
      Toast.show(Book.chapter ? "已经是这一卷的最后一页了" : "先选一卷，或者拍一段开第一卷");
    },
  });
  window.addEventListener("resize", () => Book3D.resize(canvas));
  __book3dReady = true;
  Home.updateCover();
}

const Home = {
  /* 贴纸剥落：先抬起（.peel），再开卡片 —— 让"拈起一张贴纸"有物理感 */
  peelOpen(el, id) {
    if (el) {
      el.classList.add("peel");
      setTimeout(() => el.classList.remove("peel"), 360);
    }
    setTimeout(() => Card.open(id), 120);
  },

  render() {
    requestAnimationFrame(ensureBook3D);

    this.updateCover();
    this.renderTrip();
    if (window.TripCenter) TripCenter.renderHomeCard();
    const desk = Store.data.stickers.filter(s => !s.placed);
    const badge = document.getElementById("bell-badge");
    badge.textContent = desk.length || "";
    badge.style.display = desk.length ? "flex" : "none";
    const recent = Store.data.stickers.filter(s => !s.text && !s.builtin).slice(-8).reverse();
    document.getElementById("recent-row").innerHTML = recent.length
      ? recent.map(s => `
        <div class="sc-wrap">
          <div class="sticker-card" onclick="Home.peelOpen(this,'${s.id}')">
            <img src="${frameOf(s)}" style="filter:${styleFilter(s.style)}">
          </div>
        </div>`).join("")
      : `<div class="home-empty">
          <span class="home-empty-ico"><i data-icon="sparkles" data-size="18"></i></span>
          <b>把今天，留一页</b>
          <span>拍一段 Live，或从相册导入一张旅行照片。</span>
        </div>`;
    stagger(document.getElementById("recent-row"), ".sticker-card");
    Iconify.apply(document.getElementById("recent-row"));
  },
  /* 首页回答"我现在在干嘛"：把最近一次旅行摆在最前面 */
  renderTrip() {
    const t = Trip.current();
    const title = document.getElementById("trip-title");
    const sub = document.getElementById("trip-sub");
    const badge = document.getElementById("trip-badge");
    if (!title || !sub) return;
    // 回顾提醒（留存钩子）：一年前的今天
    const slot = document.getElementById("recall-slot");
    if (slot) {
      const r = Recall.find();
      slot.innerHTML = r ? Recall.card(r) : "";
      if (r) Iconify.apply(slot);
    }
    if (!t) {
      title.textContent = "你的旅行绘本";
      sub.textContent = "从一张照片开始，不必等到远行";
      if (badge) {
        badge.innerHTML = `<i data-icon="map-pin" data-size="13"></i> 空白手账`;
        Iconify.apply(badge);   // 这里的 innerHTML 会重建 <i>，不重新装配图标就永远是空占位
      }
      return;
    }
    title.textContent = t.title;
    const days = t.days > 1 ? ` · ${t.days} 天` : "";
    sub.textContent = `${Trip.subtitle(t)}${days}`;
    if (badge) {
      const label = t.isCurrent ? "进行中" : `${t.provinces.slice(0, 1).join("") || "手账"}`;
      badge.innerHTML = `<i data-icon="map-pin" data-size="13"></i> ${escapeHtml(label)}`;
      Iconify.apply(badge);     // 同上：每次重写 innerHTML 都会把已内联的 SVG 冲掉
    }
  },

  openDesk() { Book.open(); },
  updateCover() {
    if (!__book3dReady) return;
    const placed = Store.data.stickers.filter(s => s.placed);
    const provinces = new Set(placed.map(s => s.province)).size;
    Book3D.updateCover(`${provinces}个省份·${placed.length}段回忆`);
  },
};

/* ================= 首页面板：可折叠（下拉/手柄收起，场景全屏可见） ================= */
const HomeSheet = {
  get collapsed() { return !!Store.data.settings.sheetCollapsed; },
  apply() {
    const sheet = document.getElementById("home-sheet");
    const mini = document.getElementById("home-mini");
    const handle = document.getElementById("hs-handle");
    if (sheet) sheet.classList.toggle("collapsed", this.collapsed);
    if (mini) mini.classList.toggle("show", this.collapsed);
    if (handle) {
      handle.setAttribute("aria-expanded", String(!this.collapsed));
      handle.setAttribute("aria-label", this.collapsed ? "展开旅行面板" : "收起旅行面板");
    }
    /* 收起面板时右上角有"拍一段"小条，胶囊让位，避免两个底部入口重叠 */
    if (window.TripCenter) TripCenter.renderPill();
  },
  toggle() {
    Store.data.settings.sheetCollapsed = !this.collapsed;
    Store.save();
    this.apply();
  },
  init() {
    const sheet = document.getElementById("home-sheet");
    const handle = document.getElementById("hs-handle");
    this.apply();
    if (!sheet || !handle || handle.dataset.bound) return;
    handle.dataset.bound = "true";
    let y0 = null;
    let dragged = false;
    handle.addEventListener("click", e => {
      if (dragged) {
        e.preventDefault();
        dragged = false;
        return;
      }
      this.toggle();
    });
    handle.addEventListener("pointerdown", e => {
      if (!e.isPrimary) return;
      dragged = false;
      y0 = e.clientY;
      handle.setPointerCapture?.(e.pointerId);
    });
    handle.addEventListener("pointerup", e => {
      if (y0 !== null && e.clientY - y0 > 56 && !this.collapsed) {
        dragged = true;
        this.toggle();
      }
      y0 = null;
    });
    handle.addEventListener("pointercancel", () => { y0 = null; dragged = false; });
  },
};

/* ================= 书本（3D 跨页，全程不跳页） ================= */
const Book = {
  chapter: null,   // null = 目录页；否则为当前省份章节（§3.3 章节单位 = 省）
  atCover: false,  // 停在章节扉页
  drawMode: false,
  emoji: null,
  // 涂鸦笔迹落 Store.data.strokes（此前只活在内存里，刷新即丢）
  get strokes() { return Store.data.strokes || (Store.data.strokes = {}); },

  /* 翻开书时的落地卷：有贴纸就直接进最近在写的那一章的贴纸页，
     不再强制先落在目录页（否则「翻开就能上手」被打断）。目录在顶部按钮里。 */
  enterDefault() {
    const placed = Store.data.stickers
      .filter(s => s.placed && s.province)
      .sort((a, b) => (a.takenAt || 0) - (b.takenAt || 0));
    const chs = this.chapters();
    if (!chs.length) { this.chapter = null; this.atCover = false; return; }
    const recent = placed.length ? placed[placed.length - 1].province : null;
    this.chapter = chs.some(c => c.name === recent) ? recent : chs[chs.length - 1].name;
    this.atCover = false;
  },

  open(pendingId) {
    if (App.current !== "home") App.go("home");
    ensureBook3D();
    if (window.Workspace3D && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.body.classList.add('room-book-opening');
    document.body.classList.add("book-mode");
    document.getElementById("tabbar").style.display = "none";
    const canvas = document.getElementById("book3d-canvas");
    requestAnimationFrame(() => Book3D.resize(canvas));
    document.getElementById("book-hint").style.display = Store.data.settings.hintSeen ? "none" : "flex";
    this.enterDefault();
    this.refreshPages();
    this.renderTray();
    stagger(document.getElementById("tray-row"), ":scope > *");
    stagger(document.getElementById("tray-patterns"), ":scope > *");
    Book3D.startOpen();
    if (pendingId) Place.start(pendingId);
  },

  close() {
    PageEdit.close();
    Book3D.closeBook();
    document.body.classList.remove("book-mode");
    document.body.classList.remove("room-book-opening");
    document.getElementById("tabbar").style.display = "flex";
    const canvas = document.getElementById("book3d-canvas");
    requestAnimationFrame(() => Book3D.resize(canvas));
    App.go("home");
  },

  /* ===== 章节 = 省（§3.3）：目录页 / 章节扉页 / 贴纸页 三卷 ===== */

  /* 省份章节：贴纸数、到访批次、首次与最近到达时间。
     到访次数曾经是「不同自然日的个数」——同一趟 3 天连玩算 3 次，隔两个月再去 2 天算 4 次，
     和产品口径「一次旅行 = 相邻拍摄间隔 ≤72h」对不上（A-12）。
     现在直接复用 domain.js 的 Trip.all()（同一套 72h 聚合），一章的到访次数 =
     这一章的贴纸落在几个不同批次里；同时把批次明细交给扉页展示，而不是只给一个数字。 */
  chapters() {
    const order = Store.data.settings.chapterOrder || [];
    const trips = (typeof Trip !== "undefined" && Trip.all) ? Trip.all() : [];
    const tripOf = new Map(); // sticker.id -> trip
    trips.forEach(tr => (tr.stickers || []).forEach(s => tripOf.set(s.id, tr)));
    const map = new Map();
    Store.data.stickers
      .filter(s => s.placed && s.id !== this._skipId && s.province)
      .forEach(s => {
        const k = s.province;
        let e = map.get(k);
        if (!e) { e = { name: k, count: 0, firstAt: Infinity, lastAt: -Infinity, days: new Set(), trips: new Map() }; map.set(k, e); }
        e.count++;
        const t = s.takenAt || 0;
        e.firstAt = Math.min(e.firstAt, t);
        e.lastAt = Math.max(e.lastAt, t);
        e.days.add(String(s.date || "").slice(0, 10) || new Date(t).toISOString().slice(0, 10));
        const tr = tripOf.get(s.id);
        if (tr) {
          let v = e.trips.get(tr.startAt);
          if (!v) { v = { startAt: tr.startAt, endAt: tr.endAt, count: 0, cities: [] }; e.trips.set(tr.startAt, v); }
          v.count++;
          const c = s.city || s.place || "";
          if (c && v.cities.indexOf(c) < 0) v.cities.push(c);
        }
      });
    const list = [...map.values()].map(e => {
      // 批次明细：新的在前；没有批次信息（老数据没 takenAt）时退回按自然日估算
      const visitList = [...e.trips.values()]
        .sort((a, b) => b.startAt - a.startAt)
        .map(v => ({ startAt: v.startAt, endAt: v.endAt, count: v.count, cities: v.cities }));
      const visits = visitList.length || Math.max(1, e.days.size);
      return {
        name: e.name, count: e.count, firstAt: e.firstAt, lastAt: e.lastAt,
        visits, visitList,
      };
    });
    // 目录顺序：拖动排序过的按其顺序优先，其余按首次到达时间
    list.sort((a, b) => {
      const ia = order.indexOf(a.name), ib = order.indexOf(b.name);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return a.firstAt - b.firstAt;
    });
    return list;
  },

  /* 扉页底色：取该章前几张贴纸的主色柔和均值（§3.3） */
  async chapterColor(name) {
    this._bg = this._bg || {};
    if (this._bg[name]) return this._bg[name];
    const list = Store.data.stickers.filter(s => s.placed && s.province === name && s.frame).slice(0, 6);
    let r = 0, g = 0, bl = 0, n = 0;
    for (const s of list) {
      const img = await loadImg(s.frame);
      if (!img || !img.width) continue;
      const cv = document.createElement("canvas");
      cv.width = cv.height = 1;
      const cx = cv.getContext("2d");
      cx.drawImage(img, 0, 0, 1, 1);
      const d = cx.getImageData(0, 0, 1, 1).data;
      r += d[0]; g += d[1]; bl += d[2]; n++;
    }
    let col = "#EFE7D6";
    if (n) {
      const mix = (v, base) => Math.round(v / n * 0.42 + base * 0.58); // 向纸色混合，避免整页过饱和
      col = `rgb(${mix(r, 239)},${mix(g, 231)},${mix(bl, 214)})`;
    }
    this._bg[name] = col;
    return col;
  },

  /* 单个批次的日期区间：同年只写一次年，跨年才补第二年 */
  visitRange(v) {
    const f = t => (t && isFinite(t) ? new Date(t).toISOString().slice(0, 10).replace(/-/g, ".") : "");
    if (!v) return "";
    const a = f(v.startAt), b = f(v.endAt);
    return a === b ? a : `${a} — ${b}`;
  },

  rangeText(ch) {
    const f = t => (t && isFinite(t) ? new Date(t).toISOString().slice(0, 10).replace(/-/g, ".") : "");
    if (!ch || !ch.firstAt || !isFinite(ch.firstAt)) return "";
    const a = f(ch.firstAt), b2 = f(ch.lastAt);
    return a === b2 ? a : `${a} — ${b2}`;
  },

  /* 当前卷的页定义 */
  async defsFor() {
    if (!this.chapter) {
      return [{ kind: "toc", side: "L", rows: this.chapters(), pageNo: 1, seed: 7, empty: false }];
    }
    const ch = this.chapters().find(c => c.name === this.chapter)
      || { name: this.chapter, visits: 1, count: 0, firstAt: 0, lastAt: 0 };
    if (this.atCover) {
      return [{
        kind: "chapter", side: "L", pageNo: 1, seed: 11,
        province: this.chapter, visits: ch.visits, count: ch.count,
        visitList: ch.visitList || [], visitRange: t => this.visitRange(t),
        bg: await this.chapterColor(this.chapter), rangeText: this.rangeText(ch),
      }];
    }
    const vol = Store.data.stickers.filter(s => s.placed && s.province === this.chapter && s.id !== this._skipId);
    let maxPage = 0;
    vol.forEach(s => { maxPage = Math.max(maxPage, s.page || 0); });
    Object.keys(this.strokes || {}).forEach(k => { maxPage = Math.max(maxPage, +k); });
    Object.keys(Store.data.decors || {}).forEach(k => { maxPage = Math.max(maxPage, +k); });
    maxPage = Math.max(maxPage, Book3D.getPageIndex());
    const defs = [];
    for (let p = 0; p <= maxPage; p++) defs.push(this.pageDef(p, vol.filter(s => (s.page || 0) === p)));
    return defs;
  },

  async refreshPages() {
    this.updateVolNav();
    const defs = await this.defsFor();
    await Book3D.setPages(defs);
    this.updateStatus();
  },

  updateVolNav() {
    const nav = document.getElementById("vol-nav");
    if (!nav) return;
    const toc = nav.querySelector('[data-act="toc"]');
    const ch = nav.querySelector('[data-act="chapter"]');
    if (toc) toc.classList.toggle("on", !this.chapter);
    if (ch) {
      ch.textContent = this.chapter || "";
      ch.style.display = this.chapter ? "" : "none";
      ch.classList.toggle("on", !!this.chapter);
    }
  },

  /* 三卷互切（目录 ↔ 章节扉页 ↔ 贴纸页）：走 goTo，
     旧页当作被翻走的纸、新卷第一页从书脊另一侧露出来——换卷也得是"翻过去"的动效。
     goTo 在翻页动画进行中会返回 false（busy），故稍作重试。 */
  async goVolume(patch, dir) {
    PageEdit.close();
    Object.assign(this, patch);
    this.updateVolNav();
    const defs = await this.defsFor();
    for (let i = 0; i < 40; i++) {
      if (Book3D.goTo(defs, 0, dir)) return;
      await new Promise(r => setTimeout(r, 120));
    }
  },

  openChapter(name) {
    if (!name) return;
    this.goVolume({ chapter: name, atCover: true }, 1);
  },

  openPages() {
    if (!this.chapter || !this.atCover) return;
    this.goVolume({ atCover: false }, 1);
  },

  backToToc() {
    if (!this.chapter) return;
    this.goVolume({ chapter: null, atCover: false }, -1);
  },

  pageDef(p, stickers) {
    const first = stickers[0];
    let title = null;
    if (first) title = p === 0 ? (first.city || first.province) + "之旅" : "遇见" + first.title;
    return {
      side: p % 2 ? "R" : "L",
      title,
      stickers,
      strokes: this.strokes[p] || [],
      decors: (Store.data.decors || {})[p] || [],
      pageNo: p + 1,
      seed: p * 13 + 5,
      empty: !stickers.length,
    };
  },

  blankDef(idx) {
    if (!this.chapter || this.atCover) return null; // 目录页/扉页卷不增长（§3.3）
    return { side: idx % 2 ? "R" : "L", title: null, stickers: [], strokes: [], decors: [], pageNo: idx + 1, seed: idx * 13 + 5, empty: true };
  },

  updateStatus() {
    const k = Book3D.getPageIndex();
    const pg = document.getElementById("pg-status");
    if (pg) pg.textContent = k + 1;
    const prev = document.getElementById("btn-prev"), next = document.getElementById("btn-next");
    if (prev) prev.classList.toggle("disabled", k === 0 && !this.chapter);
    // 目录页没有可翻的纸（blankDef 返回 null），按钮就该是灰的；
    // 扉页保持可点——它的下一页语义是"进贴纸页"（onFlipBlocked 里接）。
    if (next) next.classList.toggle("disabled", !Book3D.canNext && !this.chapter);
  },

  flipNext() { PageEdit.close(); Book3D.flipNext(); },
  /* 上一页：卷内还有纸就翻纸；已经在这一卷的第一页，就翻回扉页；
     扉页再往前翻回目录 —— 否则"上一页在第一天就是死键"，跟下一页一样是同一个毛病。 */
  flipPrev() {
    PageEdit.close();
    if (Book3D.getPageIndex() > 0) { Book3D.flipPrev(); return; }
    if (!this.chapter) return;
    if (this.atCover) { this.backToToc(); return; }
    this.goVolume({ atCover: true }, -1);
  },

  hitSticker(page, nx, ny) {
    return Store.data.stickers.find(s => s.placed && (s.page || 0) === page &&
      Math.abs(nx - s.x) < 0.2 * (s.scale || 1) && Math.abs(ny - s.y) < 0.16 * (s.scale || 1));
  },

  /* 按下在贴纸上：直接拖=虚线框移动；轻点/长按=详情卡（文字贴纸=内容颜色编辑器） */
  pageDown(uv, e) {
    const hit = this.hitSticker(uv.page, uv.x, uv.y);
    if (!hit) return false;
    const sx = e.clientX, sy = e.clientY;
    let editing = false;
    const openEdit = ev => {
      editing = true;
      PageEdit.begin(hit, uv, { clientX: ev.clientX, clientY: ev.clientY });
    };
    const timer = setTimeout(() => {
      editing = true;
      if (hit.text) Card.open(hit.id); // 文字贴纸：长按 = 编辑内容/颜色
      else openEdit({ clientX: sx, clientY: sy });
    }, 420);
    const mv = ev => {
      if (!editing && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 10) {
        clearTimeout(timer);
        openEdit(ev); // 直接拖动即移动
      }
    };
    const up = () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      if (!editing) Card.open(hit.id); // 轻点 = 详情/编辑
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    return true;
  },

  tapPage(page, nx, ny) {
    // 目录页：行点击由 book-stage.js 的 .bst-toc-row 直接派发 onChapter，
    // 这里不要再按 ny*724 的老坐标去反查行（扉页/贴纸页的行高根本不是那一套）。
    if (!this.chapter) return;
    if (this.atCover) { this.openPages(); return; } // 扉页：任意点一下进贴纸页
    if (this.hitSticker(page, nx, ny)) return; // 贴纸的点击已由 pageDown 处理
    if (this.emoji) this.stampEmoji(page, nx, ny);
  },

  stampEmoji(page, nx, ny) {
    Store.data.decors = Store.data.decors || {};
    (Store.data.decors[page] = Store.data.decors[page] || []).push({ kind: "emoji", content: this.emoji, x: nx, y: ny });
    Store.save();
    this.refreshPages();
  },

  /* 文字贴纸：和贴纸一样可移动/缩放/旋转/删除 */
  async addText() {
    const t = await Sheet.input({ title: "写点什么？", placeholder: "支持换行…", multiline: true });
    if (!t || !t.trim()) return;
    Store.data.stickers.push({
      id: "t" + Date.now(), text: t.trim(), frame: null, video: null, style: "album",
      title: "", note: "", message: "", persons: [],
      province: Store.data.settings.lastProvince || "", city: Store.data.settings.lastCity || "",
      placed: true, page: Book3D.getPageIndex(),
      x: .5, y: .5, rot: 0, scale: 1,
      favorite: false, takenAt: Date.now(),
      date: new Date().toISOString().slice(0, 10).replace(/-/g, "."),
    });
    Store.save();
    this.refreshPages();
  },

  toggleDraw() {
    this.drawMode = !this.drawMode;
    document.getElementById("tool-draw").classList.toggle("on", this.drawMode);
    const layer = document.getElementById("draw-layer");
    layer.style.display = this.drawMode ? "block" : "none";
    if (this.drawMode) Draw.attach(layer, this.drawArmed !== true);
    this.drawArmed = true; // 只有首次进入才允许重建画布，避免二次进入擦掉已有笔迹
  },
  toggleEmojiBar() {
    const row = document.getElementById("emoji-row");
    const show = row.style.display === "none";
    row.style.display = show ? "flex" : "none";
    document.getElementById("tool-emoji").classList.toggle("on", show);
    if (show && !row.dataset.built) {
      row.dataset.built = "1";
      const choices = ["❤️", "⭐", "🌲", "📷", "😄", "🍜", "✨", "🎈"];
      row.innerHTML = choices.map(e => `<span data-e="${e}">${e}</span>`).join("");
      row.querySelectorAll("span").forEach(sp => {
        sp.onclick = () => {
          row.querySelectorAll("span").forEach(x => x.classList.remove("on"));
          sp.classList.add("on");
          this.emoji = sp.dataset.e;
        };
      });
      row.firstChild.classList.add("on");
      this.emoji = choices[0];
    }
  },

  /* 托盘删除模式：长按进入（全部带 ❌），点 ❌ 删除，再长按退出 */
  trayEdit: false,
  toggleTrayEdit(on) {
    this.trayEdit = on === undefined ? !this.trayEdit : on;
    document.getElementById("tray-row").classList.toggle("editing", this.trayEdit);
  },
  trayDown(id, e) {
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    if (this.trayEdit) {
      let long = false;
      const timer = setTimeout(() => { long = true; this.toggleTrayEdit(false); }, 500);
      const up = () => {
        clearTimeout(timer);
        window.removeEventListener("pointerup", up);
        if (!long) this.deleteTraySticker(id);
      };
      window.addEventListener("pointerup", up);
      return;
    }
    let started = false, long = false;
    const timer = setTimeout(() => { long = true; this.toggleTrayEdit(true); }, 500);
    const mv = ev => {
      if (!started && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) {
        started = true;
        clearTimeout(timer);
        this.startDrag(id, e); // 正常拖拽上书
      }
    };
    const up = () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  },
  deleteTraySticker(id) {
    Store.data.stickers = Store.data.stickers.filter(v => v.id !== id);
    MediaDB.del(id);
    Store.save();
    Toast.show("已删除");
    this.renderTray();
    Home.render();
  },

  renderTray() {
    const desk = Store.data.stickers.filter(s => !s.placed && !s.text).slice().reverse();
    document.getElementById("tray-row").innerHTML = desk.length
      ? desk.map(s => s.cutout ? `
        <div class="pattern-card" style="transform:rotate(${hashRot(s.id)}deg);width:62px;height:62px" onpointerdown="Book.trayDown('${s.id}', event)">
          <span class="del-x">×</span><img src="${frameOf(s)}">
        </div>` : `
        <div class="sticker-card" style="transform:rotate(${hashRot(s.id)}deg)" onpointerdown="Book.trayDown('${s.id}', event)">
          <span class="del-x">×</span><img src="${frameOf(s)}" style="filter:${styleFilter(s.style)}">
        </div>`).join("")
      : `<div class="tray-empty">拍出来的贴纸会先落在这里</div>`;
    document.getElementById("tray-patterns").innerHTML = BUILTINS.map(b => `
      <div class="pattern-card" style="transform:rotate(${hashRot(b.id)}deg)" onpointerdown="Book.startDrag('${b.id}', event, true)">
        <img src="${b.frame}">
      </div>`).join("");
  },

  /* 真拖拽：托盘 → 页面（松手落点即页内 UV）；未拖动视为点击 */
  startDrag(id, e, builtin) {
    e.preventDefault();
    const src = builtin ? BUILTINS.find(b => b.id === id).frame
      : Store.data.stickers.find(v => v.id === id).frame;
    const ghost = document.getElementById("drag-ghost");
    ghost.src = src;
    ghost.style.display = "block";
    let moved = false;
    const move = ev => {
      if (Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY) > 8) moved = true;
      ghost.style.left = (ev.clientX - 45) + "px";
      ghost.style.top = (ev.clientY - 45) + "px";
    };
    move(e);
    const mv = ev => move(ev);
    const up = ev => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      ghost.style.display = "none";
      if (!moved) { // 点击：拍摄的进微调放置，内置的直接落到当前页中心
        if (!builtin) Place.start(id);
        else this.placeAt(id, null, true);
        return;
      }
      const uv = Book3D.pageUV(ev.clientX, ev.clientY);
      if (!uv) return; // 没松在页面上
      this.placeAt(id, uv, builtin);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  },

  placeAt(id, uv, builtin) {
    let s;
    if (builtin) {
      const b = BUILTINS.find(v => v.id === id);
      s = {
        id: "b" + Date.now(), frame: b.frame, builtin: id, video: null, style: "album",
        title: "", note: "", message: "", persons: [],
        province: Store.data.settings.lastProvince || "", city: Store.data.settings.lastCity || "",
        placed: true, page: uv ? uv.page : Book3D.getPageIndex(),
        x: uv ? uv.x : .5, y: uv ? uv.y : .45,
        rot: Store.data.settings.lockRotation ? 0 : hashRot(id), scale: .62,
        favorite: false, takenAt: Date.now(),
        date: new Date().toISOString().slice(0, 10).replace(/-/g, "."),
      };
      Store.data.stickers.push(s);
    } else {
      s = Store.data.stickers.find(v => v.id === id);
      if (!s || !uv) return;
      Object.assign(s, { placed: true, page: uv.page, x: uv.x, y: uv.y });
    }
    // 若当前停在目录页/扉页，先把卷切到这张贴纸所属的章节，
    // 否则贴纸会 placed=true 却落在只有一页目录的卷里，等于静默消失
    if (!this.chapter || this.atCover) {
      this.chapter = (s && s.province) || Store.data.settings.lastProvince || (this.chapters()[0] || {}).name;
      this.atCover = false;
      this.updateVolNav();
    }
    Store.save();
    this.markHintSeen();
    this.renderTray();
    this.refreshPages();
    Home.render();
    /* 落页回弹：refreshPages 之后页上会重建出 .bst-k，按 id 找回来播一次。
       动画放在里面那张 <img> 上 —— .bst-k 自己带着 rotate/scale 的业务 transform，
       在它身上再叠 scale 会把旋转吃掉（贴纸会"正过来"再转回去）。 */
    if (typeof Motion !== "undefined" && Motion.settle) {
      requestAnimationFrame(() => {
        const host = document.querySelector('.bstage-front .bst-k[data-id="' + s.id + '"]');
        const img = host && host.querySelector("img");
        if (img) Motion.settle(img, { from: 0.86, over: 1.04, duration: 260 });
      });
    }
    if (uv) PageEdit.begin(s, uv); // 落贴即选中（虚线框），可立即继续调整
  },

  /* §3.3 排版：五套页面模板随机轮换（错落不网格）。只在用户点「整理」时应用，
     不覆盖手动拖拽的结果。 */
  arrange() {
    if (!this.chapter || this.atCover) { Toast.show("先进入某一章再整理"); return; }
    const p = Book3D.getPageIndex();
    const list = Store.data.stickers.filter(s => s.placed && !s.text && (s.page || 0) === p);
    if (list.length < 2) { Toast.show("这一页不足两张，不用整理"); return; }
    const TPL = [
      [[.32, .32], [.68, .62], [.34, .68], [.66, .32]], // 对角错落
      [[.50, .28], [.30, .64], [.70, .64], [.50, .48]], // 上一下二
      [[.62, .26], [.54, .48], [.64, .70], [.36, .38]], // 竖排偏右
      [[.32, .42], [.50, .60], [.68, .42], [.50, .28]], // 横带波浪
      [[.36, .28], [.66, .40], [.34, .60], [.64, .72]], // 散点
    ];
    const tpl = TPL[Math.floor(Math.random() * TPL.length)];
    list.slice(0, 4).forEach((s, i) => {
      const pos = tpl[i % 4];
      s.x = pos[0]; s.y = pos[1];
      s.rot = Store.data.settings.lockRotation ? 0 : (((i * 37) % 7) - 3);
      s.scale = 0.9 + ((i * 13) % 5) / 20;   // 0.9 ~ 1.1，落在 0.8~1.5 限内
    });
    Store.save();
    this.refreshPages();
    Toast.show(`这一页重新排好了（${list.length > 4 ? "前 4 张" : list.length + " 张"}）`);
  },
  markHintSeen() {
    if (Store.data.settings.hintSeen) return;
    Store.data.settings.hintSeen = true;
    Store.save();
    document.getElementById("book-hint").style.display = "none";
  },
};

/* ================= 目录排序（§3.3：章节顺序可拖动） ================= */
const ChapterSort = {
  list: [],

  open() {
    this.list = Book.chapters().map(c => c.name);
    this.close();
    const mask = document.createElement("div");
    mask.className = "cs-mask"; mask.id = "cs-mask";
    mask.innerHTML = `
      <div class="cs-card">
        <div class="cs-head"><b>目录排序</b><span>按住一行上下拖动，松手保存</span></div>
        <div class="cs-list" id="cs-list"></div>
        <div class="cs-foot">
          <button class="btn btn-ghost" id="cs-cancel">取消</button>
          <button class="btn btn-orange" id="cs-ok">保存顺序</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    this.render();
    document.getElementById("cs-cancel").onclick = () => this.close();
    document.getElementById("cs-ok").onclick = () => this.save();
    mask.addEventListener("pointerdown", e => { if (e.target === mask) this.close(); });
  },

  render() {
    const box = document.getElementById("cs-list");
    if (!box) return;
    box.innerHTML = this.list.length
      ? this.list.map((n, i) => `<div class="cs-row" data-i="${i}"><span class="cs-grip">≡</span><b>${escapeHtml(n)}</b></div>`).join("")
      : `<div class="cs-empty">还没有章节，先贴一张吧</div>`;
    box.onpointerdown = e => {
      const row = e.target.closest(".cs-row");
      if (!row) return;
      e.preventDefault();
      let from = +row.dataset.i;
      const move = ev => {
        const rows = [...box.querySelectorAll(".cs-row")];
        if (!rows.length) return;
        let to = rows.findIndex(r => {
          const r2 = r.getBoundingClientRect();
          return ev.clientY < r2.top + r2.height / 2;
        });
        if (to < 0) to = rows.length - 1;
        if (to === from) return;
        const [item] = this.list.splice(from, 1);
        this.list.splice(to, 0, item);
        from = to;
        this.render();
        const el = box.querySelector(`.cs-row[data-i="${from}"]`);
        if (el) el.classList.add("drag");
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        box.querySelectorAll(".cs-row").forEach(r => r.classList.remove("drag"));
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };
  },

  save() {
    Store.data.settings.chapterOrder = this.list.slice();
    Store.save();
    this.close();
    Book.refreshPages();
    Toast.show("目录顺序已保存");
  },

  close() {
    const m = document.getElementById("cs-mask");
    if (m) m.remove();
  },
};
/* 文字贴纸的拖拽幽灵图（文字画到画布转 dataURL） */
function textGhostURL(text) {
  const c = document.createElement("canvas");
  c.width = 220; c.height = 220;
  const x = c.getContext("2d");
  x.fillStyle = "#52635C";
  x.textAlign = "center";
  x.font = "30px 'LXGW WenKai', serif";
  const lines = String(text).split("\n");
  lines.forEach((ln, i) => x.fillText(ln, 110, 110 + (i - (lines.length - 1) / 2) * 44));
  return c.toDataURL("image/png");
}

/* ================= 页上贴纸编辑（虚线框：移动/缩放/旋转/删除） ================= */
const PageEdit = {
  s: null, _gesture: null,

  begin(sticker, uv, e) {
    this.close();
    this.s = sticker;
    this._off = { dx: sticker.x - uv.x, dy: sticker.y - uv.y };
    const bd = document.createElement("div");
    bd.className = "pe-backdrop";
    bd.id = "pe-backdrop";
    bd.innerHTML = `
      <div class="page-edit" id="page-edit">
        <span class="pe-h pe-rot" id="pe-rot"><i data-icon="refresh-cw" data-size="13"></i></span>
        <span class="pe-h pe-del" id="pe-del"><i data-icon="trash-2" data-size="14"></i></span>
        <span class="pe-h pe-scale" id="pe-scale"><i data-icon="scaling" data-size="13"></i></span>
      </div>`;
    bd.onpointerdown = e => { if (e.target === bd) this.close(); };
    document.body.appendChild(bd);
    Iconify.apply(bd);
    this.layout();

    document.getElementById("page-edit").onpointerdown = e => this.gestureStart(e, "move");
    document.getElementById("pe-rot").onpointerdown = e => this.gestureStart(e, "rotate");
    document.getElementById("pe-scale").onpointerdown = e => this.gestureStart(e, "scale");
    document.getElementById("pe-del").onpointerdown = e => { e.stopPropagation(); this.remove(); };
    // 长按触发的，手指还按着：直接进入移动手势，拖到哪里跟到哪里
    if (e) this.gestureStart({ clientX: e.clientX, clientY: e.clientY, stopPropagation() {}, preventDefault() {} }, "move");
  },

  /* 屏幕坐标定位虚线框（与 3D 页面对齐） */
  layout() {
    const el = document.getElementById("page-edit");
    if (!el || !this.s) return;
    const c = Book3D.pageToScreen(this.s.page, this.s.x, this.s.y);
    const hw = 0.21 * (this.s.scale || 1);
    const rx = Book3D.pageToScreen(this.s.page, this.s.x + hw, this.s.y);
    const w = Math.max(56, Math.hypot(rx.x - c.x, rx.y - c.y) * 2 + 18);
    el.style.left = (c.x - w / 2) + "px";
    el.style.top = (c.y - w * 0.6) + "px";
    el.style.width = w + "px";
    el.style.height = w * 1.2 + "px";
    el.style.transform = `rotate(${this.s.rot || 0}deg)`;
  },

  gestureStart(e, mode) {
    e.stopPropagation();
    e.preventDefault();
    const c = Book3D.pageToScreen(this.s.page, this.s.x, this.s.y);
    const d0 = Math.hypot(e.clientX - c.x, e.clientY - c.y) || 1;
    const a0 = Math.atan2(e.clientY - c.y, e.clientX - c.x) * 180 / Math.PI;
    this._gesture = {
      mode,
      scale0: this.s.scale || 1, rot0: this.s.rot || 0,
      d0, a0,
      uv0: Book3D.pageUV(e.clientX, e.clientY),
      sx0: this.s.x, sy0: this.s.y,
    };
    // "提起"动画：原贴纸从页面临时隐藏，幽灵实时跟随
    const ghost = document.getElementById("drag-ghost");
    ghost.src = this.s.text ? textGhostURL(this.s.text) : this.s.frame;
    ghost.style.display = "block";
    this._ghost = ghost;
    Book._skipId = this.s.id;
    Book.refreshPages();
    this.ghostAt(e.clientX, e.clientY);
    const mv = ev => this.gestureMove(ev);
    const up = () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      this._gesture = null;
      ghost.style.display = "none";
      this._ghost = null;
      Book._skipId = null;
      Store.save();
      Book.refreshPages(); // 烙回新位置（框保持对齐）
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  },

  ghostAt(px, py) {
    if (!this._ghost) return;
    this._ghost.style.left = (px - 45) + "px";
    this._ghost.style.top = (py - 45) + "px";
    this._ghost.style.transform = `rotate(${(this.s.rot || 0) - 5}deg) scale(${(this.s.scale || 1) * 1.05})`;
  },

  gestureMove(e) {
    const g = this._gesture;
    if (!g || !this.s) return;
    if (g.mode === "move") {
      const uv = Book3D.pageUV(e.clientX, e.clientY);
      if (uv && g.uv0) {
        this.s.x = Math.min(.95, Math.max(.05, g.sx0 + (uv.x - g.uv0.x)));
        this.s.y = Math.min(.95, Math.max(.05, g.sy0 + (uv.y - g.uv0.y)));
      }
    } else if (g.mode === "scale") {
      const c = Book3D.pageToScreen(this.s.page, this.s.x, this.s.y);
      const d = Math.hypot(e.clientX - c.x, e.clientY - c.y);
      this.s.scale = Math.min(1.5, Math.max(.8, g.scale0 * d / g.d0)); // §3.3 限 0.8x~1.5x
    } else if (g.mode === "rotate") {
      const c = Book3D.pageToScreen(this.s.page, this.s.x, this.s.y);
      const a = Math.atan2(e.clientY - c.y, e.clientX - c.x) * 180 / Math.PI;
      const raw = ((g.rot0 + a - g.a0 + 540) % 360) - 180;
      this.s.rot = Math.max(-15, Math.min(15, raw)); // §3.3 旋转限 ±15°
    }
    const gp = g.mode === "move" ? { x: e.clientX, y: e.clientY }
      : Book3D.pageToScreen(this.s.page, this.s.x, this.s.y);
    this.ghostAt(gp.x, gp.y);
    this.layout();
  },

  remove() {
    const s = this.s;
    if (!s) return this.close();
    if (s.builtin || s.text) {
      Store.data.stickers = Store.data.stickers.filter(v => v.id !== s.id);
      MediaDB.del(s.id);
    } else {
      s.placed = false; // 拍摄的贴纸撤回收纳盘
    }
    Store.save();
    this.close();
    Book.renderTray();
    Book.refreshPages();
    Home.render();
  },

  close() {
    this.s = null;
    document.getElementById("pe-backdrop")?.remove();
  },
};

/* ================= 涂鸦 ================= */
const Draw = {
  path: null, page: 0,
  /* fresh=false 时不重设 width/height —— canvas 一旦改尺寸就被清空，
     二次进入涂鸦模式会把已经画好的笔迹全擦掉（#12 BUG） */
  attach(layer, fresh = true) {
    if (fresh) {
      const rect = layer.getBoundingClientRect();
      layer.width = rect.width;
      layer.height = rect.height;
    }
    const ctx = layer.getContext("2d");
    ctx.strokeStyle = "#52635C";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    layer.onpointerdown = e => {
      const pt = Book3D.pageUV(e.clientX, e.clientY);
      if (!pt) return;
      this.path = [{ x: pt.x, y: pt.y }];
      this.page = pt.page;
      layer.setPointerCapture(e.pointerId);
      ctx.beginPath();
      ctx.moveTo(e.offsetX, e.offsetY);
    };
    layer.onpointermove = e => {
      if (!this.path) return;
      const pt = Book3D.pageUV(e.clientX, e.clientY);
      if (pt && pt.page === this.page) this.path.push({ x: pt.x, y: pt.y });
      ctx.lineTo(e.offsetX, e.offsetY);
      ctx.stroke();
    };
    const end = () => {
      if (this.path && this.path.length > 1) {
        (Book.strokes[this.page] = Book.strokes[this.page] || []).push(this.path);
        Store.save(); // 笔迹此前只活在内存里，刷新即丢、备份也没有（#3 BUG）
        Book.refreshPages();
      }
      this.path = null;
    };
    layer.onpointerup = end;
    // 指针被取消（来电/切后台/手势打断）时也要收尾，
    // 否则 this.path 残留会让下一次 pointermove 在错误的页上继续画
    layer.onpointercancel = end;
  },
};

/* ================= 放置（draft02：拖动 · 缩放 · 旋转 → 确认） ================= */
const Place = {
  id: null, x: .5, y: .45, scale: 1, rot: 0, _pts: new Map(),
  start(id) {
    const s = Store.data.stickers.find(v => v.id === id);
    if (!s) return;
    this.id = id;
    this.x = .5; this.y = .45; this.scale = s.scale || 1; this.rot = s.rot || 0;
    const ov = document.getElementById("place-overlay");
    const box = document.getElementById("place-box");
    box.innerHTML = `<div class="sticker-card" style="width:100%;height:100%"><img src="${frameOf(s)}" style="filter:${styleFilter(s.style)}"></div>`;
    ov.style.display = "block";
    document.getElementById("place-bar").style.display = "block";
    this.layout();
    box.onpointerdown = e => { this._pts.set(e.pointerId, e); box.setPointerCapture(e.pointerId); };
    box.onpointermove = e => {
      if (!this._pts.has(e.pointerId)) return;
      const prev = this._pts.get(e.pointerId);
      this._pts.set(e.pointerId, e);
      const pts = [...this._pts.values()];
      if (pts.length === 1) {
        this.x += (e.clientX - prev.clientX) / window.innerWidth;
        this.y += (e.clientY - prev.clientY) / window.innerHeight;
      } else if (pts.length === 2) {
        const [a, b] = pts;
        const d0 = Math.hypot(a.clientX - (prev.clientX), a.clientY - (prev.clientY));
        const d1 = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
        if (d0 > 0 && d1 > 0) this.scale = Math.max(.8, Math.min(1.5, this.scale * (d1 / d0)));
        this.rot += 0.4;
      }
      this.layout();
    };
    box.onpointerup = box.onpointercancel = e => { this._pts.delete(e.pointerId); };
  },
  layout() {
    const box = document.getElementById("place-box");
    const w = 150 * this.scale;
    box.style.cssText = `left:${this.x * 100}%;top:${this.y * 100}%;width:${w}px;height:${w * 1.12}px;transform:translate(-50%,-50%) rotate(${this.rot}deg);`;
  },
  confirm() {
    const s = Store.data.stickers.find(v => v.id === this.id);
    const r0 = document.getElementById("place-box").getBoundingClientRect();
    if (s) {
      // 屏幕点 → 当前跨页的页内 UV
      const uv = Book3D.pageUV(r0.left + r0.width / 2, r0.top + r0.height / 2);
      s.placed = true;
      s.page = uv ? uv.page : Book3D.getPageIndex();
      s.x = uv ? uv.x : .5; s.y = uv ? uv.y : .45;
      s.rot = this.rot; s.scale = this.scale;
      Store.save();
    }
    this.cancel();
    Book.renderTray();
    Book.refreshPages();
    Home.render();
    Toast.show("贴好啦");
    SoundFX.pop();
    confetti(r0.left + r0.width / 2, r0.top + r0.height / 2);
  },
  cancel() {
    this.id = null;
    this._pts.clear();
    document.getElementById("place-overlay").style.display = "none";
    document.getElementById("place-bar").style.display = "none";
  },
};

/* ================= 拍摄（draft13） ================= */
const Camera = {
  stream: null, recorder: null, style: "album", mode: "live", facing: "environment",
  mode2: "frame", // frame=相框贴纸 cutout=抠图贴纸
  styleByMode: { frame: "album", cutout: "album" },
  _wheelsBuilt: false, _m3d: null,

  /* 文字滚轮：居中项即选中 */
  setupWheel(el, onPick) {
    const pick = () => {
      const items = [...el.children];
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      let best = null, bd = 1e9;
      items.forEach(it => {
        const ir = it.getBoundingClientRect();
        const d = Math.abs(ir.left + ir.width / 2 - cx);
        if (d < bd) { bd = d; best = it; }
      });
      if (best && !best.classList.contains("on")) {
        items.forEach(i => i.classList.remove("on"));
        best.classList.add("on");
        onPick(best);
      }
    };
    if (!el._wb) {
      el._wb = true;
      let tm;
      el.addEventListener("scroll", () => { clearTimeout(tm); tm = setTimeout(pick, 90); });
    }
    [...el.children].forEach(it => it.onclick = () =>
      it.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" }));
  },

  pickMode2(m) {
    this.mode2 = m;
    this.style = this.styleByMode[m];
    this.renderStyles();
  },
  async open() {
    // Route through App so the current room can leave cleanly and spatial
    // transitions stay consistent with the rest of the primary navigation.
    if (App.current !== "camera") App.go("camera");
    else document.getElementById("view-camera").classList.add("active");
    this.renderStyles();
    this.renderRecent();
    this.refreshLoc();
    this.locate(); // 尝试获取精确定位
    if (!this.stream) await this.initStream();
    Iconify.apply(document.getElementById("view-camera"));

  },
  /* 能不能调相机：手机用 http://IP 直连时浏览器不给 mediaDevices（非安全上下文），
     这里必须提前判断，否则 getUserMedia 直接 undefined 报错，链路断在第一步。 */
  canCapture() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  },

  /* 拿不到相机画面时的兜底卡片：说人话 + 给相册通路，绝不把人踢回首页 */
  fallback(reason) {
    const box = document.getElementById("cam-fallback");
    if (!box) return;
    const secure = window.isSecureContext !== false;
    const t = document.getElementById("cam-fb-title");
    if (t) t.textContent = secure ? "相机没打开" : "这台浏览器不给用相机";
    const b = document.getElementById("cam-fb-body");
    if (b) b.textContent = reason;
    const retry = document.getElementById("cam-fb-retry");
    if (retry) retry.hidden = !this.canCapture();
    box.hidden = false;
    /* 没画面时整屏露出纸色底，白色提示字会看不见 —— 打上 is-nocam 让提示转深色 */
    const view = document.getElementById("view-camera");
    if (view) view.classList.add("is-nocam");
    const hint = document.querySelector(".cam-hint");
    if (hint) hint.textContent = "先选喜欢的画风，再导入一张回忆";
  },
  hideFallback() {
    const b = document.getElementById("cam-fallback");
    if (b) b.hidden = true;
    const view = document.getElementById("view-camera");
    if (view) view.classList.remove("is-nocam");
    const hint = document.querySelector(".cam-hint");
    if (hint) hint.textContent = "拍摄后自动生成贴纸";
  },
  releaseStream() {
    this._streamEpoch = (this._streamEpoch || 0) + 1;
    if (this.recorder?.state === "recording") {
      try { this.recorder.stop(); } catch (error) { console.warn("[camera] Stop recording failed", error); }
    }
    if (this.stream) this.stream.getTracks().forEach(track => track.stop());
    this.stream = null;
    document.getElementById("cam-video").srcObject = null;
    const flash = document.getElementById("cam-flash");
    flash.classList.remove("on"); flash.setAttribute("aria-pressed", "false");
  },
  retry() {
    this.releaseStream();
    return this.initStream();
  },

  /* 相册通路：和拍一张走同一条「原图 → 确认条 → 贴纸」链路，只是原图来自文件 */
  pickFile() {
    let inp = document.getElementById("cam-file");
    if (!inp) {
      inp = document.createElement("input");
      inp.type = "file";
      inp.accept = "image/png,image/jpeg,image/webp,image/*";
      inp.id = "cam-file";
      // 相册入口不加 capture，避免移动浏览器直接打开拍照而非文件选择器。
      inp.style.display = "none";
      document.body.appendChild(inp);
      inp.addEventListener("change", () => {
        const f = inp.files && inp.files[0];
        inp.value = "";
        if (f) this.fromFile(f);
      });
    }
    inp.click();
  },
  setImportBusy(busy) {
    this._importing = busy;
    const status = document.getElementById("cam-import-status");
    if (status) status.hidden = !busy;
    const controls = document.querySelector(".cam-controls");
    if (controls) controls.setAttribute("aria-busy", String(busy));
    const shutter = document.getElementById("shutter");
    if (shutter) shutter.setAttribute("aria-disabled", String(busy));
  },
  cancelImport(notify = false) {
    if (this._importController) this._importController.abort();
    this._importController = null;
    this.setImportBusy(false);
    if (notify) Toast.show("已取消导入，可以重新选一张");
  },
  async fromFile(file) {
    if (!file || !/^image\//.test(file.type || "")) { Toast.show("请选择图片文件"); return; }
    if (file.size > 24 * 1024 * 1024) { Toast.show("图片超过24MB，请选择较小的照片"); return; }
    if (this.recorder && this.recorder.state === "recording") { Toast.show("正在录制 Live，请稍后导入"); return; }
    this.cancelImport();
    Toast.hide();
    const controller = new AbortController();
    this._importController = controller;
    this.setImportBusy(true);
    const cutout = this.mode2 === "cutout";
    const style = this.style;
    let expired = false;
    const timer = setTimeout(() => { expired = true; controller.abort(); }, 20000);
    try {
      const url = await blobToDataUrl(file, controller.signal);
      const raw = await squareJpeg(url, controller.signal);
      if (!raw) throw new Error("decode");
      if (controller.signal.aborted || this._importController !== controller) return;
      if (this.stream) this.hideFallback();
      SoundFX.click();
      const sticker = this.buildSticker(raw);
      sticker.style = style;
      ConfirmBar.show(sticker, raw, cutout);
    } catch (e) {
      if (expired) Toast.show("照片处理超时，请换一张或重试");
      else if (e.name !== "AbortError") {
        console.warn("[album] Import failed", e);
        Toast.show("这张图读不出来，换一张试试");
      }
    } finally {
      clearTimeout(timer);
      if (this._importController === controller) {
        this._importController = null;
        this.setImportBusy(false);
      }
    }
  },

  async initStream() {
    const epoch = this._streamEpoch = (this._streamEpoch || 0) + 1;
    const current = () => this._streamEpoch === epoch && App.current === "camera";
    if (!this.canCapture()) {
      if (current()) this.fallback("当前浏览器无法使用相机。请检查站点权限，或先从相册导入一张照片。");
      return;
    }
    const gum = c => navigator.mediaDevices.getUserMedia(c);
    let stream;
    try {
      try { stream = await gum({ video: { facingMode: this.facing }, audio: true }); }
      catch (error) {
        if (!current()) return;
        stream = await gum({ video: { facingMode: this.facing } });
      }
    } catch (error) {
      if (!current()) return;
      console.warn("[camera] Open failed", error.name);
      this.fallback("相机暂时无法打开。请在浏览器站点设置中检查权限，或从相册导入照片。");
      return;
    }
    if (!current()) { stream.getTracks().forEach(track => track.stop()); return; }
    if (this.stream) this.stream.getTracks().forEach(track => track.stop());
    this.stream = stream;
    this.hideFallback();
    document.getElementById("cam-video").srcObject = stream;
  },
  /* 从相册点进拍照的，关掉相机就回相册；从房间直接进的，回书桌 */
  close() {
    const back = (window.Album && Album.fromCamera) ? "album" : "home";
    if (window.Album) Album.fromCamera = false;
    App.go(back);
  },
  async flip() {
    if (this.recorder?.state === "recording") { Toast.show("正在录制 Live，结束后再翻转镜头"); return; }
    this.facing = this.facing === "environment" ? "user" : "environment";
    this.releaseStream();
    await this.initStream();
  },
  async toggleTorch() {
    if (this._torchBusy) return;
    const el = document.getElementById("cam-flash");
    const track = this.stream?.getVideoTracks()[0];
    const epoch = this._streamEpoch;
    const next = !el.classList.contains("on");
    this._torchBusy = true;
    try {
      if (!track?.getCapabilities?.().torch) { Toast.show("当前镜头不支持闪光灯"); return; }
      await track.applyConstraints({ advanced: [{ torch: next }] });
      if (this._streamEpoch !== epoch || this.stream?.getVideoTracks()[0] !== track) return;
      el.classList.toggle("on", next);
      el.setAttribute("aria-pressed", String(next));
      Toast.show(next ? "闪光灯已开启" : "闪光灯已关闭");
    } catch (error) {
      console.warn("[camera] Torch failed", error);
      if (this._streamEpoch === epoch) Toast.show("闪光灯切换失败，请重试");
    } finally { this._torchBusy = false; }
  },
  /* 定位标签：此前点一下只是循环切到下一个城市，但 UI 上有 ⌄ 暗示是下拉列表——
     属于假交互。改为真实选择器：全国省份 + 贵州省内城市 + 贵州景点三级。
     列表首项是真实的「用当前位置」，不再写死成某个省。 */
  async pickLoc() {
    const s = Store.data.settings;
    const GZ = ["贵阳", "遵义", "安顺", "黔东南", "黔南", "黔西南", "毕节", "铜仁", "六盘水"];
    const cn = s.lastProvince ? `中国 · ${s.lastProvince}` : "仅记录到省级";
    const options = [
      { value: "__here__", label: "用当前位置", sub: Geo.label(s) === "未定位" ? "读取 GPS" : Geo.label(s) },
      { value: "", label: cn, sub: "仅记录到省级" },
      ...PROVINCES.map(p => ({ value: "省:" + p, label: p, sub: "省份" })),
      ...GZ.map(c => ({ value: c, label: c, sub: "贵州 · " + c })),
      ...POIS.map(p => ({ value: p.name, label: p.name, sub: "贵州 · " + p.city })),
    ];
    const picked = await Sheet.list({
      title: "这次是在哪里拍的？",
      options,
      value: s.lastPlace || s.lastCity || (s.lastProvince ? "省:" + s.lastProvince : ""),
    });
    if (picked === null) return;
    if (picked === "__here__") return this.useHere();
    if (picked.startsWith("省:")) {
      // 选省份：清掉精确位置与城市，章节就按这个省归档
      s.lastProvince = picked.slice(2);
      s.lastCity = "";
      s.lastPlace = null;
      s.lastPos = null;
      Store.save();
      this.refreshLoc();
      Toast.show("已记录到 " + s.lastProvince);
      return;
    }
    const poi = POIS.find(p => p.name === picked);
    if (poi) {
      // 选景点：省份同时定为贵州（景点库目前只收录贵州）
      s.lastProvince = "贵州";
      s.lastCity = poi.city;
      s.lastPlace = poi.name;
      s.lastPos = null;
    } else if (picked) {
      // 选贵州市州：省份是贵州，位置清空
      s.lastProvince = "贵州";
      s.lastCity = picked;
      s.lastPlace = null;
      s.lastPos = null;
    }
    Store.save();
    this.refreshLoc();
    Toast.show(picked ? `已定位到 ${picked}` : "已清除定位");
  },
  /* 手动重新定位（不是自动一次）：定位失败要说出来，不能假装成功 */
  async useHere() {
    Toast.show("正在定位…");
    const r = await Geo.resolve({ timeout: 10000 });
    if (!r || !r.province) {
      Toast.show(Geo.lastError || "没定到位置，请手动选择地点");
      this.refreshLoc();
      return false;
    }
    Geo.apply(r);
    this.refreshLoc();
    Toast.show(`已定位到 ${Geo.label()}`);
    return true;
  },
  refreshLoc() {
    const el = document.querySelector(".cam-loc");
    if (!el) return;
    el.innerHTML =
      `<i data-icon="map-pin" data-size="14"></i> ${Geo.label()} <em>⌄</em>`;
    Iconify.apply(document.getElementById("view-camera"));
  },
  locate() {
    // 只在本次会话自动试一次；失败也不留脏状态（Geo.status 记录原因）
    if (!navigator.geolocation || this._locTried) return;
    this._locTried = true;
    Geo.resolve({ timeout: 6000 }).then(r => {
      if (!r || !r.province) return; // 拒绝授权/定位失败：保持「未定位」，不再假装是某个省
      Geo.apply(r);
      this.refreshLoc();
    });
  },
  setMode(m) {
    this.mode = m;
    document.querySelectorAll(".cam-mode b").forEach(b => b.classList.toggle("on", b.dataset.m === m));
  },
  renderStyles() {
    const wheel = document.getElementById("style-wheel");
    wheel.innerHTML = STYLES.map(s =>
      `<b data-id="${s.id}" class="${s.id === this.style ? "on" : ""}">${s.name}</b>`).join("");
    if (!this._wheelsBuilt) {
      this._wheelsBuilt = true;
      // 相框/抠图是二选一分段控件（不是滚轮）：直接点选
      const seg = document.getElementById("mode-wheel");
      if (seg) seg.addEventListener("click", e => {
        const b = e.target.closest("b[data-m]");
        if (!b) return;
        [...seg.children].forEach(i => i.classList.remove("on"));
        b.classList.add("on");
        this.pickMode2(b.dataset.m);
      });
    }
    this.setupWheel(wheel, el => {
      this.style = el.dataset.id;
      this.styleByMode[this.mode2] = this.style; // 画风按模式各自记忆
    });
  },
  renderRecent() {
    const last = Store.data.stickers.filter(s => !s.text).slice(-1)[0];
    document.getElementById("cam-recent").innerHTML = last
      ? `<img src="${frameOf(last)}"><span>最近</span>`
      : `<div class="ph"></div><span>最近</span>`;
  },
  openRecent() {
    const last = Store.data.stickers.filter(s => !s.text).slice(-1)[0];
    if (last) Card.open(last.id);
  },
  /* 只做本地渲染（白卡 / 抠图）。AI 画风改为后台替换：
     §3.2 要求「先落库原图，后台生成完再替换」，否则用户得干等 90 秒。 */
  async renderFrame(raw, styleId, cutoutMode) {
    if (cutoutMode) {
      const png = await CutoutSticker.fromDataURL(raw, styleFilter(styleId), { budget: 8000 });
      return { frame: png || await wrapCardURL(raw, styleId), cutout: !!png };
    }
    return { frame: await wrapCardURL(raw, styleId), cutout: false };
  },

  /* 后台换封面：成功才替换；失败要说出来（不许静默降级，见验收项 ③） */
  async aiSwap(sticker, raw) {
    const st = STYLES.find(s => s.id === sticker.style) || STYLES[0];
    if (!st.prompt) return;
    const styled = await aiStyle(raw, st);
    if (!styled) {
      /* 没配 ARK_KEY / 网络不通 / 超时都会走到这里：本地滤镜已经顶上了，
         但必须让用户知道「这张不是 AI 画风」，否则就是把滤镜当 AI 卖。
         同一次会话只提醒一次，避免连拍时反复弹。 */
      if (!Camera._aiWarned) {
        Camera._aiWarned = true;
        Toast.show("AI 画风暂不可用，这张先用本地风格");
      }
      return;
    }
    if (!Store.data.stickers.some(v => v.id === sticker.id)) return; // 期间已被删
    sticker.frame = await wrapCardURL(styled, "album");
    Store.save();
    Home.render();
    if (document.body.classList.contains("book-mode")) Book.renderTray();
    Toast.show("画风生成好了");
  },

  /* 拍后先建对象（不落盘）：地点自动带出，人物/画风/寄语留给确认条补（§3.1） */
  buildSticker(raw) {
    const _now = Date.now();
    const st = Store.data.settings;
    const pos = st.lastPos;
    const poi = pos ? nearestPoi(pos.lat, pos.lng) : null;
    return {
      id: "s" + _now,
      video: null, frame: null, photo: raw, frames: null,
      usedAt: _now,
      style: this.style, cutout: false,
      cutoutBorder: CutoutSticker.DEF.border, cutoutFeather: CutoutSticker.DEF.feather,
      title: poi ? poi.name : "随手拍", note: "", message: "", persons: [],
      province: st.lastProvince || "", city: poi ? poi.city : (st.lastCity || ""),
      place: st.lastPlace || (poi ? poi.name : null),
      placed: false, page: 0, x: .5, y: .45,
      rot: Store.data.settings.lockRotation ? 0 : (Math.random() * 6 - 3), scale: 1,
      favorite: false, takenAt: Date.now(),
      date: new Date().toISOString().slice(0, 10).replace(/-/g, "."),
    };
  },

  shoot() {
    if (this._importing) { Toast.show("照片正在准备，可以取消后拍摄"); return; }
    // 没有画面（http 直连 / 权限被拒）→ 直接开相册，别让快门变成"点了没反应"
    if (!this.stream) { this.pickFile(); return; }
    const shutter = document.getElementById("shutter");
    if (shutter.classList.contains("rec")) return;
    SoundFX.click();
    const v = document.getElementById("cam-video");
    if (videoLooksBlank(v)) { Toast.show("画面还没出来，稍等一下再按"); return; }
    const raw = rawFrame(v);                       // 关键帧原图（P3 换成视频抽帧评分）
    ConfirmBar.show(this.buildSticker(raw), raw, this.mode2 === "cutout");
    if (this.mode === "photo") return;
    // Live：录制 3 秒真视频；P2 起不再跳生成页，封面与信息由拍后确认条收集
    shutter.classList.add("rec");
    const target = ConfirmBar.pending;
    target.videoReady = this.record3s().then(url => {
      target.video = url;
      if (url && ConfirmBar.pending === target) ConfirmBar.attachVideo(url);
      return url;
    }).catch(error => {
      console.warn("[camera] Recording failed", error);
      Toast.show("Live录制失败，已保留照片");
      return null;
    }).finally(() => shutter.classList.remove("rec"));
  },

  /* 录 3 秒真视频；iOS 用裸 "video/mp4"（avc1 参数在部分 iPhone 录黑屏） */
  record3s() {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let recorder, timer, watchdog;
      const cleanup = () => {
        clearTimeout(timer); clearTimeout(watchdog);
        if (this.recorder === recorder) this.recorder = null;
      };
      try {
        if (typeof MediaRecorder === "undefined") throw new Error("Recording is unavailable");
        const mime = ["video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
          .find(m => MediaRecorder.isTypeSupported(m)) || "";
        recorder = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
        this.recorder = recorder;
        recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
        recorder.onerror = event => { cleanup(); reject(event.error || new Error("Recording failed")); };
        recorder.onstop = async () => {
          cleanup();
          try {
            const blob = new Blob(chunks, { type: recorder.mimeType || mime || "video/webm" });
            resolve(blob.size ? await blobToDataUrl(blob) : null);
          } catch (error) { reject(error); }
        };
        recorder.start();
        timer = setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, 3000);
        watchdog = setTimeout(() => {
          cleanup();
          try { if (recorder.state !== "inactive") recorder.stop(); } catch (error) { console.warn("[camera] Stop timeout", error); }
          reject(new Error("Recording timed out"));
        }, 8000);
      } catch (error) { cleanup(); reject(error); }
    });
  },


};
window.Camera = Camera; // 给 HTML 里的 onclick 用
window.addEventListener("pagehide", () => { Camera.cancelImport(); Camera.releaseStream(); });

/* ================= 拍后确认条（§3.1） =================
   文档要求：地点（自动，可手改）· 人物（≤3，历史置顶）· 画风（一排缩略图）· 寄语（≤200）
   且「不打断连续拍摄，可滑走」——所以它是拍摄页底部的浮条，不是独立页面，
   再拍一张时上一张按当前值自动落盘，绝不丢照片。 */
const ConfirmBar = {
  pending: null, // { s, raw, cutout, video }

  el() { return document.getElementById("cf-bar"); },

  /* 新拍一张：先把上一张按当前值存下，再挂上这一张 */
  show(s, raw, cutout) {
    this.flush();
    this.pending = { s, raw, cutout, video: null, frame: null, mask: null };
    this.render();
    const bar = this.el();
    if (!bar) return;
    // 贴在相机控件之上（不挡快门）；不在拍摄页时退到标签栏之上
    const camBottom = document.querySelector(".cam-bottom");
    const base = camBottom && camBottom.offsetHeight ? camBottom.offsetHeight + 10 : 92;
    bar.style.bottom = `calc(${base}px + env(safe-area-inset-bottom, 0px))`;
    document.getElementById("cf-thumb").src = raw;
    document.getElementById("cf-sub").textContent = "可以继续拍，回来再补也行";
    bar.classList.add("on");
    this.bind();
  },

  /* 3 秒 Live 录完回填 */
  attachVideo(url) {
    if (!this.pending) return;
    const p = this.pending;
    p.video = url;
    const sub = document.getElementById("cf-sub");
    if (sub) sub.textContent = "Live 片段已就绪";
    // §3.2 第一二级兜底：从这 3 秒里挑最清晰且最稳的一帧，替换「按下瞬间」那张
    Keyframe.analyze(url).then(({ frames, best }) => {
      if (!frames.length || best < 0 || ConfirmBar.pending !== p) return;
      p.raw = frames[best].url;
      p.s.photo = p.raw;
      p.frame = null; p.mask = null; // 换了帧，之前修的抠图不再对应
      ConfirmBar.render();
      const thumb = document.getElementById("cf-thumb");
      if (thumb) thumb.src = p.raw;
      const s2 = document.getElementById("cf-sub");
      if (s2) s2.textContent = `Live 已就绪 · 自动选了第 ${best + 1} 帧`;
    }).catch(() => { });
  },

  render() {
    const p = this.pending; if (!p) return;
    const s = p.s;
    // 「修一修」只在抠图模式下有意义：相框模式的产物是白边方卡，没有主体轮廓可修
    const fixRow = document.getElementById("cf-fix");
    if (fixRow) fixRow.hidden = !p.cutout;
    // 手动修过的帧优先显示，否则显示原片（画风靠 CSS 滤镜实时预览）
    const thumbEl = document.getElementById("cf-thumb");
    if (thumbEl) {
      if (p.frame) { thumbEl.src = p.frame; thumbEl.style.filter = "none"; }
      else { thumbEl.src = p.raw; thumbEl.style.filter = styleFilter(s.style); }
    }
    this.refreshPlace(s);
    this.renderPersons();
    const row = document.getElementById("cf-styles");
    if (row) row.innerHTML = STYLES.map(x => `
      <div class="cf-style ${x.id === s.style ? "on" : ""}" data-id="${x.id}">
        <img src="${x.thumb}" style="filter:${x.filter}"><span>${x.name}</span>
      </div>`).join("");
    const msg = document.getElementById("cf-msg");
    if (msg) msg.value = s.message || "";
  },

  renderPersons() {
    const box = document.getElementById("cf-persons"); if (!box) return;
    const ps = this.pending.s.persons || [];
    const chips = ps.map((n, i) => `<span class="cf-chip" data-i="${i}">${escapeHtml(n)} ×</span>`).join("");
    box.innerHTML = chips + (ps.length < 3 ? `<span class="cf-chip add" data-add="1">+ 加人</span>` : "");
  },

  bind() {
    if (this._bound) return;
    this._bound = true;
    const bar = this.el(); if (!bar) return;
    document.getElementById("cf-x").onclick = () => this.commit();

    const fixRow = document.getElementById("cf-fix");
    if (fixRow) fixRow.onclick = () => this.fixCutout();

    document.getElementById("cf-styles").onclick = e => {
      const it = e.target.closest(".cf-style");
      if (!it || !this.pending) return;
      // 画风只改封面；点开播放的永远是真实原片（§3.2 核心原则）
      this.pending.s.style = it.dataset.id;
      // 画风变了，之前手修的抠图是基于旧滤镜算的，必须作废重来
      this.pending.frame = null; this.pending.mask = null;
      this.render();
    };

    document.getElementById("cf-persons").onclick = async e => {
      if (!this.pending) return;
      const s = this.pending.s;
      s.persons = s.persons || [];
      const del = e.target.closest("[data-i]");
      if (del) { s.persons.splice(+del.dataset.i, 1); this.renderPersons(); return; }
      if (!e.target.closest("[data-add]") || s.persons.length >= 3) return;
      const picked = await this.pickPerson();
      if (picked === null) return;
      const name = String(picked).trim().slice(0, 12);
      if (!name || s.persons.includes(name)) return;
      s.persons.push(name);
      this.notePerson(name);
      this.renderPersons();
    };

    document.getElementById("cf-msg").oninput = e => {
      if (this.pending) this.pending.s.message = e.target.value.slice(0, 200);
    };

    // 长按缩略图 = 换一帧（§3.2 用户兜底）
    const thumb = document.getElementById("cf-thumb");
    if (thumb) {
      let lp = null;
      const cancel = () => { if (lp) { clearTimeout(lp); lp = null; } };
      thumb.addEventListener("pointerdown", () => {
        cancel();
        lp = setTimeout(() => { lp = null; FramePicker.openPending(); }, 480);
      });
      ["pointerup", "pointercancel", "pointerleave"].forEach(ev => thumb.addEventListener(ev, cancel));
    }

    // 向下滑走 = 保存收起（照片已在，不丢）
    let y0 = null;
    bar.addEventListener("pointerdown", e => { y0 = e.clientY; });
    bar.addEventListener("pointerup", e => {
      if (y0 !== null && e.clientY - y0 > 42) this.commit();
      y0 = null;
    });
  },

  /* 人物选择：历史标签按使用次数置顶（§3.1「上次一起的人」置顶） */
  async pickPerson() {
    const hist = (Store.data.personTags || []).slice().sort((a, b) => b.useCount - a.useCount);
    const options = [
      ...hist.map(v => ({ value: v.name, label: v.name, sub: `一起 ${v.useCount} 次` })),
      { value: "__new", label: "＋ 新的人", sub: "" },
    ];
    const picked = await Sheet.list({ title: "和谁一起？", options });
    if (picked === null) return null;
    if (picked !== "__new") return picked;
    return Sheet.input({ title: "新的人", placeholder: "名字（最多 3 个）" });
  },

  notePerson(name) {
    const list = Store.data.personTags = Store.data.personTags || [];
    const hit = list.find(v => v.name === name);
    if (hit) hit.useCount++;
    else list.push({ name, useCount: 1 });
    Store.save();
  },

  /* 地点二级选择（A-23 / 产品 §3.1「省 + 市/景点名，可手改」）。
     改动前是所有省份 + 贵州 9 市州 + 贵州景点 + 最近地点混在一个平铺列表里，
     几十项挤在一个弹层，用户既看不出层级，也没法输入本地才知道的地名
     （景区门口、小店、朋友家），只能从预置项里挑一个不准确的。
     现在：先选省 → 再选市/景点，两级都留「自己写一个」。 */
  async pickPlace() {
    if (!this.pending || this._picking) return;
    this._picking = true;
    const s = this.pending.s;

    // 一级：省份。最近用过的排前面，其余按拼音序。
    const recent = (Store.data.settings.recentPlaces || []).filter(n => PROVINCES.includes(n));
    const provOpts = [
      ...recent.map(n => ({ value: n, label: n, sub: "最近用过" })),
      ...PROVINCES.filter(p => !recent.includes(p)).map(p => ({ value: p, label: p, sub: "" })),
      { value: "__custom_prov__", label: "输入省份名", sub: "列表里没有？自己写" },
    ];
    const prov = await Sheet.list({
      title: "这张是在哪个省拍的？",
      options: provOpts,
      value: s.province || "",
    });
    this._picking = false;
    if (prov === null) return;

    let provinceName = prov;
    if (prov === "__custom_prov__") {
      const v = await Sheet.input({
        title: "省份",
        placeholder: "如 云南",
        value: s.province || "",
      });
      if (v === null || !v.trim()) return;
      provinceName = v.trim();
    }

    /* 二级：城市 / 景点。只有贵州有市州与景点库，别的省直接给「自己写一个」。
       选完等级后再统一写回，避免中途取消留下半改状态。 */
    let city = "";
    let place = null;
    if (provinceName === "贵州") {
      const recentCity = (Store.data.settings.recentPlaces || [])
        .filter(n => CITIES.includes(n))
        .slice(0, 3);
      const opts = [
        { value: "__only_prov__", label: "只记到省", sub: "不细分城市" },
        ...recentCity.map(n => ({ value: "市:" + n, label: n, sub: "最近用过" })),
        ...CITIES.filter(c => !recentCity.includes(c)).map(c => ({ value: "市:" + c, label: c, sub: "贵州 · 市州" })),
        ...POIS.map(x => ({ value: "点:" + x.name, label: x.name, sub: `贵州 · ${x.city}` })),
        { value: "__custom__", label: "自己写具体地点", sub: "景区门口 / 小店 / 朋友家" },
      ];
      const pick2 = await Sheet.list({
        title: `在${provinceName}的哪里？`,
        options: opts,
        value: s.city ? "市:" + s.city : (s.place ? "点:" + s.place : "__only_prov__"),
      });
      if (pick2 === null) return; // 二级取消 = 整个流程取消，不改任何东西
      if (pick2 !== "__only_prov__") {
        if (pick2 === "__custom__") {
          const v = await Sheet.input({
            title: "具体地点",
            placeholder: "如 青岩古镇北门",
            value: s.place || "",
          });
          if (v === null) return;
          place = v.trim() || null;
        } else if (pick2.startsWith("市:")) {
          city = pick2.slice(2);
        } else if (pick2.startsWith("点:")) {
          const poi = POIS.find(x => x.name === pick2.slice(2));
          if (poi) { city = poi.city; place = poi.name; }
        }
      }
    } else {
      // 非贵州：给一次「具体地点」的自由输入，跳过也可以
      const v = await Sheet.input({
        title: `在${provinceName}的具体地点`,
        placeholder: "可留空，只记到省",
        value: s.place || "",
      });
      if (v === null) return;
      place = v.trim() || null;
    }

    // 统一写回
    s.province = provinceName;
    s.city = city;
    s.place = place;
    s.title = place || city || provinceName;
    Store.data.settings.lastProvince = provinceName;
    Store.data.settings.lastCity = city;
    const rp = Store.data.settings.recentPlaces = Store.data.settings.recentPlaces || [];
    [provinceName, city].filter(Boolean).forEach((n) => {
      const i = rp.indexOf(n);
      if (i >= 0) rp.splice(i, 1);
      rp.unshift(n);
    });
    Store.data.settings.recentPlaces = rp.slice(0, 6);
    Store.save();
    this.refreshPlace(s);
  },

  /* 确认条上那行地点文字的刷新（原 pickPlace 尾部内联，抽出来给 restyle 等复用） */
  refreshPlace(s) {
    const el = document.getElementById("cf-place");
    if (!el) return;
    const bits = [s.province, s.city, s.place].filter(Boolean);
    el.textContent = bits.length ? bits.join(" · ") : "选择地点";
  },

  commit() {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    const bar = this.el(); if (bar) bar.classList.remove("on");
    this.save(p);
  },

  /* X-16：手动修整抠图。自动分割只是起点，边缘切坏了要让用户自己补/擦/圈选。
     编辑结果存成 p.frame，落盘时优先使用，不再从 raw 重算。 */
  async fixCutout() {
    const p = this.pending;
    if (!p) return;
    if (typeof CutoutEditor === "undefined") { Toast.show("这个浏览器还加载不了修图器"); return; }
    // 重开时带着上一次的 mask，避免每开一次就把用户的修整丢掉
    let mask = p.mask || null;
    if (!mask && p.s && p.s.cutoutMask) {
      try { mask = await CutoutSticker.toCanvas(p.s.cutoutMask); } catch (e) { mask = null; }
    }
    // 进编辑器前先冻住取景：省电，也防止编辑器里拖动时后台还在解码
    const video = document.getElementById("cam-video");
    const wasPlaying = !!(video && !video.paused && !video.ended);
    if (wasPlaying) { try { video.pause(); } catch (e) {} }
    const out = await CutoutEditor.open({
      raw: p.raw,
      filter: styleFilter(p.s.style),
      mask,
      border: p.s.cutoutBorder,
      feather: p.s.cutoutFeather,
    });
    if (wasPlaying && video) { const play = video.play(); if (play && play.catch) play.catch(() => {}); }
    if (!out) return;                       // 取消：什么都不改
    p.frame = out.frame;
    p.mask = CutoutEditor._lastMask ? CutoutEditor._lastMask() : p.mask;
    p.s.cutout = true;
    p.s.cutoutBorder = out.border;
    p.s.cutoutFeather = out.feather;
    this.render();
    Toast.show("修好了");
  },

  /* 切页 / 再拍 / 关闭相机时把待落盘的那张存下 */
  flush() { if (this.pending) this.commit(); },

  async save(p) {
    if (p.videoReady) await p.videoReady;
    const { s, raw, cutout, video } = p;
    // X-13：写入前先看配额。超过硬上限会先自动清抽帧缓存（可再生），
    // 清完仍放不下就明确告诉用户有多大、该删点什么，而不是让 MediaDB.put 抛错。
    if (typeof Storage !== "undefined") {
      const need = (raw ? Math.round(raw.length * .75) : 0) + (video ? Math.round(video.length * .75) : 0);
      const room = await Storage.ensureRoom(need).catch(() => ({ ok: true, freed: 0 }));
      if (!room.ok) {
        Toast.show(room.hint || "存储空间不够了，先导出备份再删几张");
        return;
      }
      if (room.freed) Toast.show("清出 " + (room.freed / 1048576).toFixed(1) + "MB 缓存，继续保存");
    }
    if (p.frame) {                       // 用户手动修过：直接用，绝不再从 raw 重算
      s.frame = p.frame; s.cutout = true;
    } else {
      const r = await Camera.renderFrame(raw, s.style, cutout);
      s.frame = r.frame; s.cutout = r.cutout;
    }
    s.video = video || null;
    Store.data.stickers.push(s);
    Store.save();
    Home.render();
    if (document.body.classList.contains("book-mode")) Book.renderTray();
    this.fly(raw);
    SoundFX.pop();
    Toast.show("贴好啦");
    Camera.aiSwap(s, raw); // 需 AI 画风的，后台换封面
  },

  /* 反馈动效：缩略图从快门位置飞进手账（≤300ms，§3.1） */
  fly(raw) {
    const shutter = document.getElementById("shutter");
    const target = document.querySelector('.tabbar .tab[data-tab="home"]');
    if (!shutter || !target || !raw) return;
    const a = shutter.getBoundingClientRect(), b = target.getBoundingClientRect();
    if (!a.width) return; // 快门不可见（例如已离开拍摄页）就不飞
    const img = document.createElement("img");
    img.className = "fly-thumb";
    img.src = raw;
    img.style.cssText = `left:${a.left + a.width / 2 - 22}px;top:${a.top + a.height / 2 - 24}px;width:44px;height:48px`;
    document.body.appendChild(img);
    requestAnimationFrame(() => {
      const dx = (b.left + b.width / 2 - 11) - (a.left + a.width / 2 - 22);
      const dy = (b.top + b.height / 2 - 12) - (a.top + a.height / 2 - 24);
      img.style.transform = `translate(${dx}px,${dy}px) scale(.5)`;
      img.style.opacity = ".2";
    });
    setTimeout(() => img.remove(), 340);
  },
};
function blobToDataUrl(blob, signal) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const cleanup = () => signal && signal.removeEventListener("abort", abort);
    const abort = () => { reader.abort(); cleanup(); reject(new DOMException("Cancelled", "AbortError")); };
    reader.onload = () => { cleanup(); resolve(reader.result); };
    reader.onerror = () => { cleanup(); reject(reader.error || new Error("File read failed")); };
    reader.onabort = () => { cleanup(); reject(new DOMException("Cancelled", "AbortError")); };
    if (signal && signal.aborted) { abort(); return; }
    if (signal) signal.addEventListener("abort", abort, { once: true });
    try { reader.readAsDataURL(blob); } catch (error) { cleanup(); reject(error); }
  });
}
/* 原始帧（960 方图 jpeg，无滤镜，供 AI 生成输入） */
function rawFrame(v) {
  const s = Math.min(v.videoWidth, v.videoHeight);
  const c = document.createElement("canvas");
  c.width = 960; c.height = 960;
  c.getContext("2d").drawImage(v, (v.videoWidth - s) / 2, (v.videoHeight - s) / 2, s, s, 0, 0, 960, 960);
  return c.toDataURL("image/jpeg", .9);
}

/* 快门第一帧常常是全黑（刚授权、低端机解码慢、或流给了个占位小帧）。
   采样 24×24 求平均亮度，太黑就别落一张黑贴纸——宁可提示重按一次。 */
function videoLooksBlank(v) {
  try {
    if (!v.videoWidth || v.videoWidth < 8) return true;
    const c = document.createElement("canvas"); c.width = c.height = 24;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(v, 0, 0, 24, 24);
    const d = g.getImageData(0, 0, 24, 24).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i] * .299 + d[i + 1] * .587 + d[i + 2] * .114;
    return sum / (d.length / 4) < 6;
  } catch (e) { return false; } // 采样失败就别拦，宁可让用户拍
}

/* 任意图片 dataURL → 960 方图 jpeg：相册选图要和相机帧同规格进同一条链路 */
function squareJpeg(dataUrl, signal) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const cleanup = () => {
      img.onload = null; img.onerror = null;
      if (signal) signal.removeEventListener("abort", abort);
    };
    const abort = () => { cleanup(); img.removeAttribute("src"); reject(new DOMException("Cancelled", "AbortError")); };
    if (signal && signal.aborted) { abort(); return; }
    if (signal) signal.addEventListener("abort", abort, { once: true });
    img.onload = () => {
      try {
        const s = Math.min(img.width, img.height);
        if (!s) throw new Error("Empty image");
        const c = document.createElement("canvas");
        c.width = 960; c.height = 960;
        c.getContext("2d").drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 960, 960);
        const result = c.toDataURL("image/jpeg", .9);
        cleanup(); resolve(result);
      } catch (error) { cleanup(); reject(error); }
    };
    img.onerror = () => { cleanup(); reject(new Error("Image decode failed")); };
    img.src = dataUrl;
  });
}

/* dataURL → 白卡相纸（styleId 仅作 CSS 滤镜兜底） */
function wrapCardURL(dataUrl, styleId) {
  return new Promise(res => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(img.width, img.height);
      const c = document.createElement("canvas");
      c.width = 480; c.height = 480;
      const ctx = c.getContext("2d");
      ctx.filter = styleFilter(styleId);
      ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 480, 480);
      res(wrapCard(c));
    };
    img.onerror = () => res(null);
    img.src = dataUrl;
  });
}

/* ================= 关键帧抽取与评分（§3.2） =================
   文档：每秒 6 帧候选 → 清晰度（Laplacian 方差）+ 稳定性（帧间差分）综合评分取最优；
   最优帧过曝/欠曝（直方图截断 >30%）顺延次优；用户兜底「换一帧」左右滑动逐帧预览。 */
const Keyframe = {
  FPS: 6,
  SCORE_W: 160, // 评分用降采样边长：够判清晰度，又足够快

  async analyze(videoUrl) {
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto";
    v.src = videoUrl;
    await new Promise(res => {
      v.onloadedmetadata = res;
      v.onerror = res;
      setTimeout(res, 4000); // 元数据事件偶发不触发的兜底
    });
    const dur = isFinite(v.duration) && v.duration > 0 ? v.duration : 3;
    const frames = [];
    let prevGray = null;
    for (let t = 0.02; t < dur; t += 1 / this.FPS) {
      const shot = await this.grab(v, Math.min(t, Math.max(0.02, dur - 0.02)));
      if (!shot) continue;
      frames.push({
        t,
        url: shot.url,
        sharp: this.laplacianVar(shot.gray, this.SCORE_W, this.SCORE_W),
        stable: prevGray ? 1 / (1 + this.meanAbsDiff(prevGray, shot.gray)) : 0,
        clip: this.clippedRatio(shot.gray),
      });
      prevGray = shot.gray;
    }
    // 第二级：直方图截断 >30% 的视为废帧；全废则退回全量
    const usable = frames.filter(f => f.clip <= 0.3);
    const pool = usable.length ? usable : frames;
    if (!pool.length) return { frames: [], best: -1 };
    const maxSharp = Math.max(...pool.map(f => f.sharp)) || 1;
    const maxStable = Math.max(...pool.map(f => f.stable)) || 1;
    pool.forEach(f => { f.score = 0.72 * (f.sharp / maxSharp) + 0.28 * (f.stable / maxStable); });
    let best = 0;
    for (let i = 1; i < pool.length; i++) if (pool[i].score > pool[best].score) best = i;
    return { frames: pool, best };
  },

  grab(v, t) {
    return new Promise(res => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        try {
          const side = Math.min(v.videoWidth || 0, v.videoHeight || 0);
          if (!side) return res(null);
          const c = document.createElement("canvas");
          c.width = 480; c.height = 480;
          c.getContext("2d").drawImage(v, (v.videoWidth - side) / 2, (v.videoHeight - side) / 2, side, side, 0, 0, 480, 480);
          const g = document.createElement("canvas");
          g.width = g.height = this.SCORE_W;
          const gx = g.getContext("2d");
          gx.drawImage(c, 0, 0, this.SCORE_W, this.SCORE_W);
          const px = gx.getImageData(0, 0, this.SCORE_W, this.SCORE_W).data;
          const gray = new Float32Array(this.SCORE_W * this.SCORE_W);
          for (let i = 0, j = 0; i < px.length; i += 4, j++) {
            gray[j] = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
          }
          res({ url: c.toDataURL("image/jpeg", .9), gray });
        } catch (e) { res(null); }
      };
      v.onseeked = finish;
      try { v.currentTime = t; } catch (e) { return res(null); }
      setTimeout(finish, 900);
    });
  },

  laplacianVar(g, w, h) {
    let sum = 0, sum2 = 0, n = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const val = -4 * g[i] + g[i - 1] + g[i + 1] + g[i - w] + g[i + w];
        sum += val; sum2 += val * val; n++;
      }
    }
    if (!n) return 0;
    const mean = sum / n;
    return Math.max(0, sum2 / n - mean * mean);
  },

  meanAbsDiff(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s / a.length;
  },

  /* 直方图截断比例：亮度 <4 或 >251 的像素占比 */
  clippedRatio(g) {
    let c = 0;
    for (let i = 0; i < g.length; i++) if (g[i] < 4 || g[i] > 251) c++;
    return c / g.length;
  },
};

/* ================= 换一帧（§3.2 用户兜底） ================= */
const FramePicker = {
  src: null, frames: [], idx: 0,

  openPending() {
    const p = ConfirmBar.pending;
    if (!p) return;
    if (!p.video) { Toast.show("这张还没有 Live，暂时换不了帧"); return; }
    this.open({
      style: p.s.style,
      video: p.video,
      onPick: url => {
        p.raw = url; p.s.photo = url;
        ConfirmBar.render();
        const t = document.getElementById("cf-thumb");
        if (t) t.src = url;
      },
    });
  },

  openSticker(id) {
    const s = Store.data.stickers.find(v => v.id === id);
    if (!s) return;
    if (!s.video) { Toast.show("这张没有 Live，换不了帧"); return; }
    this.open({
      style: s.style,
      video: s.video,
      onPick: async url => {
        const r = await Camera.renderFrame(url, s.style, s.cutout);
        s.frame = r.frame; s.photo = url;
        Store.save();
        Home.render();
        if (document.body.classList.contains("book-mode")) { Book.renderTray(); Book.refreshPages(); }
        Card.open(id);
        Toast.show("换好这一帧了");
      },
    });
  },

  async open({ video, style, onPick }) {
    this.src = { style, onPick };
    Toast.show("正在挑最稳的几帧…");
    let r;
    try { r = await Keyframe.analyze(video); } catch (e) { r = { frames: [], best: -1 }; }
    if (!r.frames.length) { Toast.show("这个 Live 抽不到帧"); return; }
    this.frames = r.frames;
    this.idx = Math.max(0, r.best);
    this.mount();
    this.draw();
  },

  mount() {
    // close() 会清空 frames 与弹层，先存引用再清理，否则刚分析好的帧会被自己抹掉
    const frames = this.frames, idx = this.idx;
    this.close();
    this.frames = frames; this.idx = idx;
    const mask = document.createElement("div");
    mask.className = "fp-mask"; mask.id = "fp-mask";
    mask.innerHTML = `
      <div class="fp-card">
        <div class="fp-head"><b>换一帧</b><span>左右滑动逐帧看，松手就用这一帧</span></div>
        <img class="fp-big" id="fp-big" alt="">
        <div class="fp-strip" id="fp-strip"></div>
        <div class="fp-foot">
          <button class="btn btn-ghost" id="fp-cancel">取消</button>
          <button class="btn btn-orange" id="fp-ok">用这一帧</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const strip = document.getElementById("fp-strip");
    strip.innerHTML = this.frames.map((f, i) =>
      `<img data-i="${i}" src="${f.url}" class="fp-thumb${i === this.idx ? " on" : ""}">`).join("");
    document.getElementById("fp-cancel").onclick = () => this.close();
    document.getElementById("fp-ok").onclick = () => this.confirm();
    mask.addEventListener("pointerdown", e => {
      if (e.target === mask) { this.close(); return; }
      const x0 = e.clientX, i0 = this.idx;
      const mv = ev => this.select(i0 + Math.round((ev.clientX - x0) / 26));
      const up = () => {
        window.removeEventListener("pointermove", mv);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", mv);
      window.addEventListener("pointerup", up);
    });
    strip.addEventListener("click", e => {
      const t = e.target.closest("[data-i]");
      if (t) this.select(+t.dataset.i);
    });
  },

  select(i) {
    this.idx = Math.max(0, Math.min(this.frames.length - 1, i));
    this.draw();
  },

  draw() {
    const f = this.frames[this.idx];
    if (!f) return;
    const big = document.getElementById("fp-big");
    if (big) big.src = f.url;
    document.querySelectorAll("#fp-strip .fp-thumb").forEach((el, i) => el.classList.toggle("on", i === this.idx));
    const cur = document.querySelector(`#fp-strip [data-i="${this.idx}"]`);
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "nearest", inline: "center" });
  },

  confirm() {
    const f = this.frames[this.idx];
    const src = this.src;
    this.close();
    if (f && src) src.onPick(f.url);
  },

  close() {
    const m = document.getElementById("fp-mask");
    if (m) m.remove();
    this.frames = [];
  },
};
function wrapCard(c) {
  const out = document.createElement("canvas");
  out.width = 520; out.height = 560;
  const octx = out.getContext("2d");
  octx.fillStyle = "#fff";
  octx.fillRect(0, 0, 520, 560);
  octx.drawImage(c, 20, 20, 480, 480);
  return out.toDataURL("image/jpeg", .88);
}

/* ================= 贴纸详情（draft10/12） ================= */
const Card = {
  /* 视差：指针相对卡片的偏移 → rotateX/rotateY（±4°）
     触屏没有 pointermove，自然不会触发；重复调用有 _px 守卫。 */
  _bindParallax(el) {
    if (!el || this._px) return;
    const MAX = 4;
    const onMove = (e) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const nx = (e.clientX - r.left) / r.width - 0.5;
      const ny = (e.clientY - r.top) / r.height - 0.5;
      el.style.setProperty("--tilt-y", (nx * MAX * 2).toFixed(2) + "deg");
      el.style.setProperty("--tilt-x", (-ny * MAX * 2).toFixed(2) + "deg");
    };
    const onLeave = () => {
      el.style.setProperty("--tilt-x", "0deg");
      el.style.setProperty("--tilt-y", "0deg");
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    this._px = { el, onMove, onLeave };
  },

  /* 贴纸详情里的只读讲解：数据来自 AIStore.guides，不进 s.html，不参与编辑 */
  _guideBlock(s) {
    if (!s.guideId || !window.AIStore || typeof AIStore.getGuide !== "function") return "";
    const guide = AIStore.getGuide(s.guideId);
    if (!guide) return "";
    const place = guide.place || {};
    const placeLine = [place.province, place.city, place.name].filter(Boolean).join(" · ");
    const conf = Math.round((Number(guide.confidence) || 0) * 100);
    const facts = (Array.isArray(guide.facts) ? guide.facts : []).slice(0, 2).map(item => {
      const name = (item && item.source && item.source.name) || "";
      const label = !name || name === "未标注" ? "来源待核实" : name;
      return `<li>${escapeHtml((item && item.text) || "")}（来源：${escapeHtml(label)}）</li>`;
    }).join("");
    return `
        <div class="card-guide">
          <div class="cg-head"><b>AI 导游</b><span class="cg-conf">置信度 ${conf}%</span></div>
          ${guide.title ? `<p class="cg-title">${escapeHtml(guide.title)}</p>` : ""}
          ${placeLine ? `<p class="cg-place">${escapeHtml(placeLine)}</p>` : ""}
          ${facts ? `<ul class="cg-facts">${facts}</ul>` : ""}
          <p class="guide-disclaimer">AI 生成内容，出行前请核实；来源为模型标注，未逐条核验。</p>
        </div>`;
  },

  open(id) {
    const s = Store.data.stickers.find(v => v.id === id);
    if (!s) return;
    this._touched = this._touched || new Set();
    if (!this._touched.has(id)) { this._touched.add(id); if (typeof Storage !== "undefined") Storage.touch(id); }
    const dlg = document.getElementById("card-dialog");
    // 视差：--tilt-x/--tilt-y 设在容器上，CSS 变量会继承到 .cd-card
    this._bindParallax(dlg);
    // 文字贴纸：富文本编辑器（选中文字可单独改色/改字号）
    if (s.text) {
      const COLORS = ["#52635C", "#4F7A66", "#E2573B", "#D08A2E", "#5489C4", "#8A6B45"];
      const SIZES = [["0.75", "小"], ["1", "中"], ["1.35", "大"], ["1.7", "特大"]];
      dlg.innerHTML = `
        <div class="sd-title"><b>文字</b><span class="sd-tip">选中部分文字，再点颜色或字号</span></div>
        ${this._guideBlock(s)}
        <div class="rich-edit" id="card-note" contenteditable="true">${s.html || escapeHtml(s.text).replace(/\n/g, "<br>")}</div>
        <div class="color-row" id="color-row">
          ${COLORS.map(c => `<span class="csw" data-c="${c}" style="background:${c}"></span>`).join("")}
        </div>
        <div class="size-row" id="size-row">
          ${SIZES.map(z => `<b data-s="${z[0]}" class="${z[0] === "1" ? "on" : ""}">${z[1]}</b>`).join("")}
        </div>
        <div class="sd-btns">
          <button class="btn btn-ghost" onclick="Card.delete('${s.id}')"><i data-icon="trash-2" data-size="15"></i> 删除</button>
          <button class="btn btn-orange" onclick="Card.close()">完成</button>
        </div>`;
      document.getElementById("card-mask").style.display = "flex";
      Iconify.apply(dlg);
      const note = document.getElementById("card-note");
      const save = () => {
        s.html = note.innerHTML;
        s.text = note.innerText;
        Store.save();
        Book.refreshPages();
      };
      note.oninput = save;
      const wrapSelection = (em) => {
        // execCommand fontSize 生成 <font size="7">，统一转成带 em 字号的 span
        document.execCommand("fontSize", false, "7");
        note.querySelectorAll("font").forEach(f => {
          const sp = document.createElement("span");
          sp.style.fontSize = em + "em";
          sp.innerHTML = f.innerHTML;
          f.replaceWith(sp);
        });
        save();
      };
      document.querySelectorAll("#color-row .csw").forEach(sw => {
        sw.onclick = () => {
          note.focus();
          document.execCommand("foreColor", false, sw.dataset.c);
          note.querySelectorAll("font").forEach(f => {
            const sp = document.createElement("span");
            if (f.getAttribute("color")) sp.style.color = f.getAttribute("color");
            sp.innerHTML = f.innerHTML;
            f.replaceWith(sp);
          });
          save();
        };
      });
      document.querySelectorAll("#size-row b").forEach(b => {
        b.onclick = () => {
          note.focus();
          wrapSelection(parseFloat(b.dataset.s));
          document.querySelectorAll("#size-row b").forEach(x => x.classList.toggle("on", x === b));
        };
      });
      return;
    }
    /* §3.5 悬浮卡：左侧 ~60% Live 原片，右侧 ~40% 竖卡 */
    const week = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    const when = s.takenAt ? new Date(s.takenAt) : null;
    const pad2 = n => String(n).padStart(2, "0");
    const dateText = when
      ? `${when.getFullYear()}.${pad2(when.getMonth() + 1)}.${pad2(when.getDate())} ${week[when.getDay()]} ${pad2(when.getHours())}:${pad2(when.getMinutes())}`
      : "";
    const placeLine = `${s.province || ""}${s.city ? " · " + s.city : ""}`;
    const poi = POIS.find(p => p.name === s.place) || null;
    const ps = s.persons || [];
    const chips = ps.map((n, k) => `<span class="cd-chip" data-i="${k}">${escapeHtml(n)}<em>×</em></span>`).join("");
    const muted = !!s.muted || !!Store.data.settings.silentAll;

    dlg.innerHTML = `
      <div class="cd-card" id="cd-card">
        <div class="cd-left">
          <div class="cd-stage" id="cd-stage">
            <img class="cd-still" id="cd-still" src="${frameOf(s)}" alt="">
            ${s.video ? `<video class="cd-video" id="cd-video" src="${s.video}" playsinline preload="metadata"></video>
              <span class="cd-sound${muted ? " off" : ""}" id="cd-sound">${muted ? "静音" : "有声"}</span>` : ""}
          </div>
          <div class="cd-hint">${s.video ? "点画面重播 · 左右滑看同页其他贴纸" : "左右滑看同页其他贴纸"}</div>
        </div>
        <div class="cd-right">
          <img class="cd-mini" id="cd-mini" src="${frameOf(s)}" alt="">
          <div class="cd-title" id="cd-title">${escapeHtml(s.title || "随手拍")}</div>
          <div class="cd-place" id="cd-place"><i data-icon="map-pin" data-size="13"></i><span>${escapeHtml(placeLine)}</span><em>改</em></div>
          ${s.place ? `<div class="cd-detail" id="cd-detail">${escapeHtml(s.place)}</div>` : ""}
          <div class="cd-persons" id="cd-persons">${chips}${ps.length < 3 ? `<span class="cd-chip add" data-add="1">+ 人物</span>` : ""}</div>
          <div class="cd-date" id="cd-date">${dateText}</div>
          <div class="cd-note" id="cd-note" contenteditable="true" spellcheck="false"></div>
          ${poi && poi.oneLiner ? `<div class="cd-oneliner" id="cd-oneliner">${escapeHtml(poi.oneLiner)}</div>` : ""}
          <div class="cd-tools">
            <span class="cd-fav${s.favorite ? " on" : ""}" id="cd-fav"><i data-icon="heart" data-size="20"></i></span>
            <span class="cd-tool" id="cd-more"><i data-icon="more-horizontal" data-size="20"></i></span>
          </div>
        </div>
      </div>`;

    // 浮现起点对准贴纸位置（§3.5 交互流 2，≤300ms）
    dlg.style.transformOrigin = "50% 60%";
    if (document.body.classList.contains("book-mode")) {
      try {
        const pt = Book3D.pageToScreen(s.page || 0, s.x == null ? .5 : s.x, s.y == null ? .5 : s.y);
        const mr = document.getElementById("card-mask").getBoundingClientRect();
        dlg.style.transformOrigin = `${Math.round(pt.x - mr.left)}px ${Math.round(pt.y - mr.top)}px`;
      } catch (e) { }
    }
    document.getElementById("card-mask").style.display = "flex";
    Iconify.apply(dlg);
    this._s = s;
    this._id = id;

    // 寄语便签：无占位文案、≤200 字、可换行（§3.5）
    const note = document.getElementById("cd-note");
    note.textContent = s.message || s.note || "";
    note.addEventListener("input", () => {
      let t = note.innerText;
      if (t.length > 200) {
        // 不能直接回写 innerText：那会销毁 selection，中文 IME 的组合态被打断、
        // 光标被甩到末尾。截断后把光标放回截断点即可。
        t = t.slice(0, 200);
        note.innerText = t;
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(note);
          range.collapse(false); // 末尾
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
      s.message = t; s.note = t;
      Store.save();
      this.refreshBookSoon();
    });
    note.addEventListener("pointerdown", e => e.stopPropagation());

    document.getElementById("cd-mini").onclick = () => this.play(s);
    document.getElementById("cd-stage").onclick = () => this.play(s);
    document.getElementById("cd-place").onclick = () => this.editPlace(s);
    const dateEl = document.getElementById("cd-date");
    if (dateEl) dateEl.onclick = () => this.editDate(s);
    const sound = document.getElementById("cd-sound");
    if (sound) sound.onclick = e => {
      e.stopPropagation();
      s.muted = !s.muted;
      Store.save();
      Toast.show(s.muted ? "这一张已静音" : "已恢复声音");
      this.open(id);
    };
    document.getElementById("cd-fav").onclick = () => {
      s.favorite = !s.favorite;
      Store.save();
      Toast.show(s.favorite ? "收进展物柜啦" : "已取消收藏");
      this.open(id);
    };
    document.getElementById("cd-more").onclick = () => this.menu(id);

    const box = document.getElementById("cd-persons");
    box.onclick = async e => {
      const del = e.target.closest("[data-i]");
      if (del) { s.persons.splice(+del.dataset.i, 1); Store.save(); this.open(id); return; }
      if (!e.target.closest("[data-add]") || ps.length >= 3) return;
      const picked = await ConfirmBar.pickPerson();
      if (picked === null) return;
      const name = String(picked).trim().slice(0, 12);
      if (!name) return;
      s.persons = s.persons || [];
      if (s.persons.includes(name)) return;
      s.persons.push(name);
      ConfirmBar.notePerson(name);
      Store.save();
      this.open(id);
    };

    // 卡内左右滑切换同页贴纸、下滑收起（§3.5 交互流 5/6）
    const card = document.getElementById("cd-card");
    let x0 = null, y0 = null;
    card.addEventListener("pointerdown", e => { x0 = e.clientX; y0 = e.clientY; });
    card.addEventListener("pointerup", e => {
      if (x0 === null) return;
      const dx = e.clientX - x0, dy = e.clientY - y0;
      x0 = null;
      if (Math.abs(dy) > 80 && Math.abs(dy) > Math.abs(dx) && dy > 0) { this.close(); return; }
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) this.step(dx < 0 ? 1 : -1);
    });

    // 卡内 0.3s 后自动播放（§3.5 交互流 3）
    clearTimeout(this._autoT);
    this._autoT = setTimeout(() => this.play(s), 300);
  },

  /* 播放真实原片 + 环境音；播完停末帧 0.5s → 交叉淡出回画风封面，卡片不关 */
  play(s) {
    const v = document.getElementById("cd-video");
    if (!v || !s.video) return;
    clearTimeout(this._endT);
    // 每次都从偏好重新推导 muted。老写法在自动播放被浏览器拒绝时写死
    // muted=true 且再也不还原，之后卡内静音开关会和这个陈旧标志互相打架。
    const wantSound = !(s.muted || Store.data.settings.silentAll);
    v.muted = !wantSound;
    v.loop = false;
    try { v.currentTime = 0; } catch (e) { }
    v.onended = () => {
      this._endT = setTimeout(() => v.classList.remove("on"), 500);
    };
    v.classList.add("on");
    v.play().catch(() => {
      // 自动播放策略挡下带声音的播放：这一轮降级为静音，但不改用户偏好，
      // 下次 play() 仍按偏好重新决定。
      if (wantSound) { v.muted = true; v.play().catch(() => { }); }
    });
  },

  /* 卡内左右滑：切同页（同一跨页）上的上一张/下一张，直接播放 */
  step(dir) {
    const s = this._s;
    if (!s) return;
    const sibs = Store.data.stickers
      .filter(v => v.placed && !v.text && (v.page || 0) === (s.page || 0) && v.id !== s.id)
      .sort((a, b) => (a.x || 0) - (b.x || 0));
    if (!sibs.length) { Toast.show("这一页只有这一张"); return; }
    let target = null;
    if (dir > 0) target = sibs.find(v => (v.x || 0) > (s.x || 0)) || null;
    else {
      const before = sibs.filter(v => (v.x || 0) < (s.x || 0));
      target = before.length ? before[before.length - 1] : null;
    }
    if (!target) { Toast.show(dir > 0 ? "这一页最后一张了" : "这一页第一张了"); return; }
    this.open(target.id);
  },

  /* 已保存贴纸的「修轮廓」（X-16）。
     走的是与确认条同一套编辑器，区别只有数据从 Store 取、改完直接覆盖 s.frame。
     原图 s.photo 才是能重算掩膜的底，s.frame 已经是烤好的成品，拿它反推掩膜会把
     上一次的白边也当成主体的一部分。 */
  async fixCutout(id) {
    const s = Store.data.stickers.find(v => v.id === id);
    if (!s || s.text) return;
    if (!s.cutout) { Toast.show("这张是白卡直出，没有可修的轮廓"); return; }
    const raw = s.photo;
    if (!raw) { Toast.show("这张没有原图，没法重算轮廓"); return; }
    if (typeof CutoutEditor === "undefined") { Toast.show("修轮廓的编辑器没加载上"); return; }
    let out = null;
    try {
      out = await CutoutEditor.open({
        raw,
        filter: styleFilter(s.style),
        border: s.cutoutBorder,
        feather: s.cutoutFeather,
      });
    } catch (e) {
      Toast.show("修轮廓没打开，稍后再试");
      return;
    }
    if (!out) return;
    const still = Store.data.stickers.find(v => v.id === id);
    if (!still) return;
    still.frame = out.frame;
    still.cutout = true;
    still.cutoutBorder = out.border;
    still.cutoutFeather = out.feather;
    Store.save();
    Book.renderTray();
    Book.refreshPages();
    Home.render();
    this.open(id);
    Toast.show("修好了");
  },
  /* 按当前的 s.style 重新生成封面（换画风后调用）。
     两段式：先用本地滤镜出一张立刻可见的图，AI 生成成功再覆盖。
     s.photo 存的是未经任何滤镜的原图，只有它才能拿去重跑 AI。 */
  async restyle(id) {
    const s = Store.data.stickers.find(v => v.id === id);
    if (!s || s.text) return;
    const raw = s.photo;
    if (!raw) { Toast.show("这张没有原图，无法重画"); return; }
    const styleId = s.style;
    /* 第一段：本地滤镜，秒出。用户马上能看到"确实换了"。
       用 renderFrame 而不是直接 wrapCardURL，是为了让抠图贴纸也保持抠图。 */
    const quick = await Camera.renderFrame(raw, styleId, !!s.cutout);
    if (!Store.data.stickers.some(v => v.id === id)) return;
    s.frame = quick.frame;
    s.cutout = quick.cutout;
    Store.save();
    Book.renderTray();
    Book.refreshPages();
    Home.render();
    if (Card._id === id) this.open(id);

    /* 第二段：只有真 AI 画风（有 prompt）才继续后台重画 */
    const st = STYLES.find(x => x.id === styleId);
    if (!st || !st.prompt) return;
    const styled = await aiStyle(raw, st);
    if (!styled) {
      /* 走到这里说明这次没拿到 AI 图，封面停在上面的本地滤镜版本。
         必须说清楚，否则就是把滤镜当 AI 卖（W-02 的验收要求）。 */
      Toast.show("AI 画风没连上，已用本地滤镜代替");
      return;
    }
    if (!Store.data.stickers.some(v => v.id === id)) return; // 期间被删
    if (s.style !== styleId) return; // 期间又换了别的画风，让新一轮接管
    s.frame = await wrapCardURL(styled, "album");
    s.cutout = false;
    Store.save();
    Book.renderTray();
    Book.refreshPages();
    Home.render();
    if (Card._id === id) this.open(id);
    Toast.show("画风生成好了");
  },

  /* 「编辑信息」入口：先问改哪一项，别把三件事硬塞进一个流程 */
  async editInfo(s) {
    if (!s) return;
    const pad2 = n => String(n).padStart(2, "0");
    const d = s.takenAt ? new Date(s.takenAt) : null;
    const dateSub = d ? `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}` : "未记录";
    const placeSub = [s.province, s.city, s.place].filter(Boolean).join(" · ") || "未选择";
    const personSub = (s.persons || []).join("、") || "未添加";
    const which = await Sheet.list({
      title: "要改哪一项？",
      options: [
        { value: "place", label: "地点", sub: placeSub },
        { value: "persons", label: "人物", sub: personSub },
        { value: "date", label: "日期", sub: dateSub },
      ],
    });
    if (which === null) return;
    if (which === "place") return this.editPlace(s);
    if (which === "date") return this.editDate(s);
    return this.editPersons(s);
  },

  /* 人物增删（A-24：「人物可编辑」）。原来只能在卡里点「+ 人物」逐个加，
     加错了要返回卡片再点小叉，且没有「一次改完」的入口。 */
  async editPersons(s) {
    if (!s) return;
    const names = (s.persons || []).slice();
    for (;;) {
      const opts = [
        ...names.map((n, i) => ({ value: "del:" + i, label: n, sub: "点一下删掉" })),
        names.length < 3
          ? { value: "__add__", label: "＋ 加一个人", sub: "最多 3 个" }
          : { value: "__full__", label: "已经 3 个人了", sub: "先删一个再加" },
        { value: "__done__", label: "改好了", sub: names.join("、") || "这张不记人物" },
      ];
      const picked = await Sheet.list({ title: "和谁一起？", options: opts });
      if (picked === null || picked === "__done__" || picked === "__full__") break;
      if (picked === "__add__") {
        const v = await ConfirmBar.pickPerson();
        const name = String(v == null ? "" : v).trim().slice(0, 12);
        if (!name) continue;
        if (names.includes(name)) { Toast.show("已经有这个人了"); continue; }
        names.push(name);
        ConfirmBar.notePerson(name);
      } else if (picked.startsWith("del:")) {
        names.splice(+picked.slice(4), 1);
      }
    }
    s.persons = names;
    Store.save();
    Book.refreshPages();
    if (Card._id === s.id) this.open(s.id);
    Toast.show(names.length ? `记下了：${names.join("、")}` : "这张不记人物");
  },

  /* 编辑拍摄日期（A-24 / 产品 §3.5「日期可编辑」）。
     补拍、翻旧照片、时区错乱都可能让日期不准，而书页按日期排序、
     印章页脚也印日期，改不了就是错的。 */
  async editDate(s) {
    if (!s) return;
    const pad2 = n => String(n).padStart(2, "0");
    const fmt = t => {
      const d = new Date(t);
      return `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`;
    };
    const cur = s.takenAt || Date.now();
    const day = 864e5;
    const opts = [
      { value: String(Date.now()), label: "今天", sub: fmt(Date.now()) },
      { value: String(Date.now() - day), label: "昨天", sub: fmt(Date.now() - day) },
      { value: String(Date.now() - 2 * day), label: "前天", sub: fmt(Date.now() - 2 * day) },
      { value: String(cur), label: "保持原样", sub: fmt(cur) },
      { value: "__pick__", label: "选具体日期", sub: "年-月-日" },
    ];
    const picked = await Sheet.list({ title: "这张是哪天拍的？", options: opts, value: String(cur) });
    if (picked === null) return;

    let next = null;
    if (picked === "__pick__") {
      const v = await Sheet.input({
        title: "拍摄日期",
        placeholder: "如 2026-10-05",
        value: fmt(cur),
      });
      if (v === null) return;
      const m = String(v).trim().match(/^(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})/);
      if (!m) { Toast.show("日期格式看不懂，试试 2026-10-05"); return; }
      const d = new Date(+m[1], +m[2] - 1, +m[3], 12, 0, 0);
      if (isNaN(d.getTime())) { Toast.show("这个日期不存在"); return; }
      next = d.getTime();
    } else {
      next = +picked;
      // 只换日期不换时刻：保留原来的时分，避免同一批照片排序被打乱
      const src = new Date(cur), tgt = new Date(next);
      tgt.setHours(src.getHours(), src.getMinutes(), src.getSeconds(), 0);
      next = tgt.getTime();
    }

    s.takenAt = next;
    const d = new Date(next);
    s.date = `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`;
    Store.save();
    Book.refreshPages();
    Home.render();
    if (Card._id === s.id) this.open(s.id);
    Toast.show(`日期改成 ${s.date}`);
  },

  /* 编辑已落盘贴纸的地点（A-23 / 产品 §3.5「地点可编辑」）。
     原来只让用户改一句 place 文本，改不了 province/city —— 而章节归档看的是
     province，所以定位错到别的省时用户根本修不回来。
     现在复用确认条那套「省 → 市/景点」二级选择，改完同步刷新书页与首页。 */
  async editPlace(s) {
    if (!s) return;
    const recent = (Store.data.settings.recentPlaces || []).filter(n => PROVINCES.includes(n));
    const provOpts = [
      ...recent.map(n => ({ value: n, label: n, sub: "最近用过" })),
      ...PROVINCES.filter(p => !recent.includes(p)).map(p => ({ value: p, label: p, sub: "" })),
      { value: "__custom_prov__", label: "输入省份名", sub: "列表里没有？自己写" },
    ];
    const prov = await Sheet.list({
      title: "这一张是在哪个省拍的？",
      options: provOpts,
      value: s.province || "",
    });
    if (prov === null) return;

    let provinceName = prov;
    if (prov === "__custom_prov__") {
      const v = await Sheet.input({ title: "省份", placeholder: "如 云南", value: s.province || "" });
      if (v === null || !v.trim()) return;
      provinceName = v.trim();
    }

    let city = "";
    let place = null;
    if (provinceName === "贵州") {
      const recentCity = (Store.data.settings.recentPlaces || [])
        .filter(n => CITIES.includes(n)).slice(0, 3);
      const opts = [
        { value: "__only_prov__", label: "只记到省", sub: "不细分城市" },
        ...recentCity.map(n => ({ value: "市:" + n, label: n, sub: "最近用过" })),
        ...CITIES.filter(c => !recentCity.includes(c)).map(c => ({ value: "市:" + c, label: c, sub: "贵州 · 市州" })),
        ...POIS.map(x => ({ value: "点:" + x.name, label: x.name, sub: `贵州 · ${x.city}` })),
        { value: "__custom__", label: "自己写具体地点", sub: "景区门口 / 小店 / 朋友家" },
      ];
      const pick2 = await Sheet.list({
        title: `在${provinceName}的哪里？`,
        options: opts,
        value: s.city ? "市:" + s.city : (s.place ? "点:" + s.place : "__only_prov__"),
      });
      if (pick2 === null) return;
      if (pick2 !== "__only_prov__") {
        if (pick2 === "__custom__") {
          const v = await Sheet.input({ title: "具体地点", placeholder: "如 青岩古镇北门", value: s.place || "" });
          if (v === null) return;
          place = v.trim() || null;
        } else if (pick2.startsWith("市:")) {
          city = pick2.slice(2);
        } else if (pick2.startsWith("点:")) {
          const poi = POIS.find(x => x.name === pick2.slice(2));
          if (poi) { city = poi.city; place = poi.name; }
        }
      }
    } else {
      const v = await Sheet.input({
        title: `在${provinceName}的具体地点`,
        placeholder: "可留空，只记到省",
        value: s.place || "",
      });
      if (v === null) return;
      place = v.trim() || null;
    }

    // 封面上的标题只在「原来没有自定义标题」时才跟着地点走，不覆盖用户自己起的名字。
    // 必须在写新值之前判断 —— 拿新值比会把旧标题判成"自定义"从而永远不更新。
    const wasAuto = !s.title || [s.province, s.city, s.place].includes(s.title);
    s.province = provinceName;
    s.city = city;
    s.place = place;
    if (wasAuto) s.title = place || city || provinceName;
    Store.data.settings.lastProvince = provinceName;
    Store.data.settings.lastCity = city;
    const rp = Store.data.settings.recentPlaces = Store.data.settings.recentPlaces || [];
    [provinceName, city].filter(Boolean).forEach((n) => {
      const i = rp.indexOf(n);
      if (i >= 0) rp.splice(i, 1);
      rp.unshift(n);
    });
    Store.data.settings.recentPlaces = rp.slice(0, 6);
    Store.save();
    // 章节按 province 归档，改省必须重排书页
    Book.renderTray();
    Book.refreshPages();
    Home.render();
    if (Card._id === s.id) this.open(s.id);
    Toast.show(`地点改成 ${provinceName}${city ? " · " + city : ""}`);
  },
  /* 「···」菜单（产品文档 §3.5）：换画风 / 换一帧 / 编辑信息 / 静音此张 / 删除 / 收藏 */
  async menu(id) {
    const s = Store.data.stickers.find(v => v.id === id);
    if (!s) return;
    if (s.text) { // 文字贴纸：长按即进编辑器，无需菜单
      this.open(id);
      return;
    }
    const acts = [
      { value: "style", label: "换画风", sub: `当前：${(STYLES.find(x => x.id === s.style) || STYLES[0]).name}` },
      { value: "frame", label: "换一帧", sub: s.video ? "左右滑挑最稳的一帧" : "这张没有 Live" },
      { value: "private", label: s.privateOnly ? "允许分享这张" : "仅自己可见", sub: s.privateOnly ? "当前禁止导出分享，仍可本地回看" : "不出现在分享卡与画册分享长图中" },
      { value: "share", label: "分享成卡", sub: s.privateOnly ? "这张已设为仅自己可见" : "存成一张 3:4 的图，发微信也清楚" },
      { value: "info", label: "编辑信息", sub: "地点 / 人物 / 日期" },
      { value: "cutout", label: "修轮廓", sub: s.cutout ? "补白边、擦毛边，改完存回这张" : "这张是白卡直出，没有可修的轮廓" },
      { value: "mute", label: s.muted ? "恢复声音" : "静音此张", sub: s.muted ? "当前已静音" : "只静音这一张" },
      { value: "fav", label: s.favorite ? "取消收藏" : "收藏", sub: s.favorite ? "当前已收藏" : "钉进展物柜" },
      { value: "rename", label: "重命名", sub: s.title || "未命名" },
      { value: "delete", label: "撕掉这张", sub: "进回收确认，不会立刻消失" },
    ];
    const a = await Sheet.list({ title: "这张贴纸", options: acts });
    if (a === null) return;

    if (a === "cutout") { await this.fixCutout(id); return; }

    if (a === "style") {
      const pick = await Sheet.list({
        title: "换画风",
        options: STYLES.map(x => ({ value: x.id, label: x.name, sub: x.id === s.style ? "当前" : "" })),
        value: s.style,
      });
      if (pick === null) return;
      s.style = pick;
      Store.save();
      Book.renderTray();
      Book.refreshPages();
      Home.render();
      this.open(id);
      /* 换画风必须真的重画封面（W-02 / A-06）。
         原先只写 s.style，封面仍是旧图 —— 而 styleFilter() 又只作用于
         `style="filter:..."` 的实时预览，落盘的 s.frame 是已经烤好的 PNG，
         所以用户点完「换画风」看不出任何变化。
         这里按新画风重跑一次：先本地滤镜立刻给个可见结果（不让人干等
         90 秒），AI 成功再覆盖一次。 */
      Toast.show("画风已切换");
      this.restyle(id);
    } else if (a === "frame") {
      FramePicker.openSticker(id);
    } else if (a === "private") {
      s.privateOnly = !s.privateOnly;
      Store.saveNow();
      Toast.show(s.privateOnly ? "这张回忆仅自己可见" : "这张回忆可以导出分享");
      this.open(id);
    } else if (a === "share") {
      ShareCard.share(id);
    } else if (a === "info") {
      this.editInfo(s);
    } else if (a === "mute") {
      s.muted = !s.muted;
      Store.save();
      Toast.show(s.muted ? "这一张已静音" : "已恢复声音");
      this.open(id);
    } else if (a === "fav") {
      s.favorite = !s.favorite;
      Store.save();
      Toast.show(s.favorite ? "收进展物柜啦" : "已取消收藏");
      this.open(id);
    } else if (a === "rename") {
      const name = await Sheet.input({ title: "给它起个名字", placeholder: "随手拍", value: s.title || "" });
      if (name === null) return;
      s.title = name.trim();
      Store.save();
      Book.refreshPages();
      this.open(id);
    } else if (a === "delete") {
      this.delete(id);
    }
  },
  /* 备注会画在页纹理上（book3d.makePageTexture 读 s.note），
     所以编辑后必须让书本重绘。页纹理生成不便宜，故防抖且仅在书本打开时执行。 */
  refreshBookSoon() {
    if (!document.body.classList.contains("book-mode")) return;
    clearTimeout(this._rbT);
    this._rbT = setTimeout(() => Book.refreshPages(), 400);
  },
  async delete(id) {
    if (!(await Sheet.confirm("这张贴纸要撕掉吗？30 天内可在回收站找回", "撕掉", true))) return;
    const s = Store.data.stickers.find(v => v.id === id);
    if (s) {
      s.deletedAt = Date.now();
      Store.data.trash = Store.data.trash || [];
      Store.data.trash.push(s);
    }
    Store.data.stickers = Store.data.stickers.filter(v => v.id !== id);
    // 媒体先留着，回收站里还能看到缩略图；过期清理由 purgeTrash 负责
    Store.save();
    this.close();
    Home.render();
    if (document.body.classList.contains("book-mode")) { Book.renderTray(); Book.refreshPages(); }
    Toast.show("已撕掉");
  },
  close() {
    if (this._liveTimer) { clearInterval(this._liveTimer); this._liveTimer = null; }
    document.getElementById("card-mask").style.display = "none";
  },
};

/* ================= 广场（真实名片 + 公开范围） ================= */
/* ================= 展示柜（§4.2）=================
   软木板照片墙：收藏贴纸以图钉钉住、可自由拖动摆位；柜顶一句手写格言（≤30 字）。
   v1.0 只做一个柜子（多展示柜排 v1.1）。 */
const Showcase = {
  el() { return document.getElementById("sc-mask"); },

  open() {
    this.close();
    const favs = Store.data.stickers.filter(s => s.favorite && !s.text);
    const mask = document.createElement("div");
    mask.className = "sc-mask"; mask.id = "sc-mask";
    mask.innerHTML = `
      <div class="sc-board">
        <div class="sc-head">
          <span class="sc-close" id="sc-close"><i data-icon="chevron-left" data-size="22"></i></span>
          <span class="sc-title">我的展示柜</span>
          <span class="sc-count">${favs.length} 张</span>
        </div>
        <div class="sc-motto" id="sc-motto"></div>
        <div class="sc-wall" id="sc-wall">${favs.length ? "" : `<div class="sc-empty"><p>还没有收藏</p><span>在贴纸卡上点心形，就会钉在这里</span></div>`}</div>
      </div>`;
    document.body.appendChild(mask);
    Iconify.apply(mask);
    const motto = document.getElementById("sc-motto");
    motto.textContent = Store.data.settings.showcaseMotto || "慢慢走，欣赏啊";
    motto.onclick = () => this.editMotto();
    document.getElementById("sc-close").onclick = () => this.close();
    mask.addEventListener("pointerdown", e => { if (e.target === mask) this.close(); });

    const wall = document.getElementById("sc-wall");
    favs.forEach((s, i) => wall.appendChild(this.pin(s, i, favs.length)));
    stagger(wall, ".sc-item");
  },

  /* 一张被图钉钉住的照片 */
  pin(s, i, total) {
    if (s.showcaseX == null || s.showcaseY == null) {
      // 默认摆位：两列、按总数把行距摊开到整块板高，带轻微抖动
      // （之前固定 3 列 + 每行 0.27，只有 3 张时全挤在顶部，下方是空软木板）
      const n = Math.max(1, total || 1);
      const perCol = Math.max(1, Math.ceil(n / 2));
      const col = i % 2, row = Math.floor(i / 2);
      s.showcaseX = 0.10 + col * 0.46 + (((i * 37) % 9) - 4) / 100;
      s.showcaseY = 0.06 + (row / Math.max(1, perCol - 1)) * 0.52 + (((i * 53) % 7) - 3) / 100;
    }
    const el = document.createElement("div");
    el.className = "sc-item";
    el.style.left = (s.showcaseX * 100) + "%";
    el.style.top = (s.showcaseY * 100) + "%";
    el.style.transform = `rotate(${((s.rot || 0) * 0.6).toFixed(2)}deg)`;
    el.innerHTML = `<span class="sc-pin"></span><img src="${frameOf(s)}" alt=""><div class="sc-cap">${escapeHtml(s.title || "")}</div>`;
    let dragging = false;
    el.addEventListener("pointerdown", e => {
      e.preventDefault();
      const wall = el.parentElement.getBoundingClientRect();
      const er = el.getBoundingClientRect();
      const dx = e.clientX - er.left, dy = e.clientY - er.top;
      dragging = false;
      const move = ev => {
        dragging = true;
        const x = (ev.clientX - wall.left - dx) / wall.width;
        const y = (ev.clientY - wall.top - dy) / wall.height;
        s.showcaseX = Math.max(0, Math.min(0.9, x));
        s.showcaseY = Math.max(0, Math.min(0.88, y));
        el.style.left = (s.showcaseX * 100) + "%";
        el.style.top = (s.showcaseY * 100) + "%";
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        if (dragging) { Store.save(); return; }
        this.close();
        Card.open(s.id);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
    return el;
  },

  async editMotto() {
    const v = await Sheet.input({
      title: "柜主格言（≤30 字）", placeholder: "慢慢走，欣赏啊",
      value: Store.data.settings.showcaseMotto || "",
    });
    if (v === null) return;
    Store.data.settings.showcaseMotto = String(v).trim().slice(0, 30);
    Store.save();
    const el = document.getElementById("sc-motto");
    if (el) el.textContent = Store.data.settings.showcaseMotto || "慢慢走，欣赏啊";
    Toast.show("格言已保存");
  },

  close() { const m = this.el(); if (m) m.remove(); },
};
const Square = {
  render() {
    /* 广场现在是真信息流：交给 Community 接管，旧的白卡名片不再出现 */
    if (window.Community && typeof Community.render === "function") { Community.render(); return; }
    const s = Store.data.settings;
    const visLabel = { private: "完全私密", friends: "仅好友", public: "公开到广场" }[s.visibility || "private"];
    const placed = Store.data.stickers.filter(v => v.placed).length;
    document.getElementById("square-body").innerHTML = `
      <div class="sq-head">
        <div class="brand"><b>旅行绘本</b><span>Live 贴纸手账</span></div>
      </div>
      <h1 class="sq-title">旅行广场</h1>
      <div class="sq-sub">这个版本只有你自己的名片和公开范围；广场里暂时没有别人的内容</div>
      <div class="friend-card">
        <b>我的名片</b>
        <input class="fd-input" id="sq-name" placeholder="你的名字…" value="${escapeHtml(s.name || "")}">
        <input class="fd-input" id="sq-bio" placeholder="一句话介绍自己…" value="${escapeHtml(s.bio || "")}">
        <div style="font-size:13px;color:var(--caption);margin-top:10px">已贴入绘本 ${placed} 张贴纸 · 收藏 ${Store.data.stickers.filter(v => v.favorite).length} 张</div>
      </div>
      <div class="friend-card" style="cursor:pointer" onclick="App.go('privacy')">
        <b>公开范围</b>
        <div style="font-size:14px;color:var(--caption);margin-top:6px">当前：${visLabel} · 点击修改</div>
      </div>
      <div class="sq-empty">
        <i data-icon="users" data-size="34" class="sq-empty-ico"></i>
        <p>广场是空的</p>
        <span>当前版本是单机手账：不读取、不上传、也不展示其他用户的内容。你的贴纸只在这台设备的浏览器里</span>
      </div>`;
    document.getElementById("sq-name").oninput = e => { s.name = e.target.value.trim(); Store.save(); };
    document.getElementById("sq-bio").oninput = e => { s.bio = e.target.value.trim(); Store.save(); };
    Iconify.apply(document.getElementById("square-body"));
  },
};

/* ================= 我的（draft16） ================= */
const Profile = {
  render() {
    const all = Store.data.stickers;
    const favs = all.filter(s => s.favorite && !s.text);
    const desk = all.filter(s => !s.placed);
    const provinces = new Set(all.map(s => s.province)).size;
    const guizhouN = Guizhou.CITIES.filter(c => all.some(s2 => s2.city === c && !s2.deletedAt)).length;
    const trashN = (Store.data.trash || []).length;
    const s = Store.data.settings;
    const row = (icon, label, value, onclick, isAction) => `
      <div class="st-row${isAction ? " action" : ""}"${onclick ? ` onclick="${onclick}"` : ""}>
        <i data-icon="${icon}" data-size="19"></i>
        <span class="t">${label}</span>
        ${value ? `<span class="v">${value}</span>` : ""}
        ${onclick && !isAction ? `<i data-icon="chevron-right" data-size="18"></i>` : ""}
      </div>`;
    document.getElementById("profile-body").innerHTML = `
      <div class="pf-head"><div class="avatar mono">${escapeHtml(((s.name || "小禾").slice(0,1)))}</div>

        <div onclick="Profile.edit()" style="cursor:pointer"><b>${escapeHtml(s.name || "小禾")}</b><div class="bio">${escapeHtml(s.bio || "记录路上的风和味道")} ✎</div></div>
        <span class="settings" onclick="App.go('settings')"><i data-icon="settings" data-size="19"></i></span>
        <button type="button" class="profile-close" aria-label="收起我的选项" onclick="Workspace3D.toggleProfile()"><i data-icon="x" data-size="19"></i></button>
      </div>

      <div class="stat-row">
        <div class="stat-cell"><span class="ico" style="color:var(--c-brand)"><i data-icon="map-pin" data-size="19"></i></span><b>${provinces}</b><span>个省份</span></div>
        <div class="stat-cell"><span class="ico" style="color:var(--c-accent)"><i data-icon="camera" data-size="19"></i></span><b>${all.length}</b><span>段 Live</span></div>
        <div class="stat-cell"><span class="ico" style="color:var(--c-warn)"><i data-icon="heart" data-size="19"></i></span><b>${favs.length}</b><span>张收藏</span></div>
      </div>

      <div class="st-label">我的内容</div>
      <div class="st-group">
        ${row("sparkles", "AI 导游", (window.AIStore ? AIStore.listGuides().length : 0) ? AIStore.listGuides().length + " 段" : "", "Guide.openLast()")}
        ${row("compass", "行程计划", (window.AIStore ? AIStore.listItineraries().length : 0) ? AIStore.listItineraries().length + " 条" : "", "TripCenter.open()")}
        ${row("book-open", "我的展示柜", favs.length ? favs.length + " 张" : "", "Showcase.open()")}
        ${row("compass", "贵州 · 9 市州", guizhouN ? guizhouN + "/9 已点亮" : "专题", "App.go('guizhou')")}
        ${row("folder-open", "待整理贴纸", desk.length ? desk.length + " 张" : "", "Book.open()")}
        ${row("trash-2", "回收站", trashN ? trashN + " 张" : "空", "Trash.open()")}
      </div>

      <div class="st-label">分享与范围</div>
      <div class="st-group">
        ${row("users", "朋友的本子", "", "App.go('square')")}
        ${row("globe", "谁能看到我", ({ private: "完全私密", friends: "仅好友", public: "公开" })[s.visibility || "private"], "App.go('privacy')")}
      </div>

      <div class="st-label">数据</div>
      <div class="st-group">
        ${row("download", "导出这一次成册", "", "Booklet.export(Trip.current())", true)}
        ${row("printer", "打印 / 长图", "", "Print.open()")}
        ${row("settings", "设置与备份", "", "App.go('settings')")}
      </div>

      <div class="st-foot">
        <div><b>旅行绘本</b><span>封面是画，点开是人间</span></div>
      </div>`;    Iconify.apply(document.getElementById("profile-body"));
    stagger(document.getElementById("profile-body"), ".stat-cell, .list-row, .mini-card");
  },
  async edit() {
    const s = Store.data.settings;
    const name = await Sheet.input({ title: "你的名字", placeholder: "怎么称呼你？", value: s.name || "" });
    if (name === null) return;
    const bio = await Sheet.input({ title: "一句话介绍自己", placeholder: "记录路上的风和味道", value: s.bio || "" });
    if (bio === null) return;
    s.name = name.trim();
    s.bio = bio.trim();
    Store.save();
    this.render();
    Toast.show("名片已保存");
  },
};

/* ================= 旅行地图（draft08） ================= */
const MapView = {
  _pm: null,
  mode: null,

  /* 分省点亮图（§3.4）：内置矢量轮廓，离线、无缩放拖拽、无飞线、无轮播 */
  async render() {
    const cv = document.getElementById("pv-canvas");
    const host = document.getElementById("map-extra");
    if (!cv || !host) return;
    if (!this._pm) {
      this._pm = await ProvinceMap.mount(cv, { onPick: (name, lit) => this.pick(name, lit) });
    }
    const all = Store.data.stickers;

    const byProv = {};
    const byCityList = {};
    all.forEach(s => {
      if (s.province) byProv[s.province] = (byProv[s.province] || 0) + 1;
      const k = s.city || s.province;
      if (k) (byCityList[k] = byCityList[k] || []).push(s);
    });
    const byCity = {};
    Object.keys(byCityList).forEach(k => { byCity[k] = byCityList[k].length; });

    // 默认图幅只跟「你人在哪」走：定位在贵州才上 9 市州，其余一律全国。
    // 旧逻辑还有一条 `!here && byProv["贵州"]` —— 没有定位、但历史上贴过贵州
    // 贴纸，就默认切成「贵州 9 市州」。这正是「默认的还是贵州」的来源，删掉。
    const here = Store.data.settings.lastProvince || "";
    if (!this.mode) this.mode = here === "贵州" ? "guizhou" : "china";
    // 不在贵州、也没有贵州贴纸的人，不该看到一个贵州专属图幅入口
    const showGz = here === "贵州" || (byProv["贵州"] || 0) > 0;
    if (this.mode === "guizhou" && !showGz) this.mode = "china";
    const counts = this.mode === "guizhou" ? byCity : byProv;

    const GZ = ["贵阳", "六盘水", "遵义", "安顺", "毕节", "铜仁", "黔西南", "黔东南", "黔南"];
    const allNine = this.mode === "guizhou" && GZ.every(c => (counts[c] || 0) > 0);
    const ceremony = allNine && !Store.data.settings.guizhouCeremony;

    await this._pm.setMode(this.mode);
    const last = all.filter(v => !v.text).slice(-1)[0] || {};
    this._pm.setCounts(counts, {
      current: this.mode === "guizhou"
        ? (last.city || Store.data.settings.lastCity || "")
        : (Store.data.settings.lastProvince || ""),
      ceremony,
    });

    // 只数当前图幅上真实存在的行政区，避免把外省的「成都/昆明」算成贵州市州
    const onMap = this._pm.names ? this._pm.names() : [];
    const litN = onMap.filter(n => (counts[n] || 0) > 0).length;
    host.innerHTML = `
      <div class="map-title">我的旅行地图 2026</div>
      <div class="pv-modes">
        <b data-m="china" class="${this.mode === "china" ? "on" : ""}" onclick="MapView.setMode('china')">全国</b>
        ${showGz ? `<b data-m="guizhou" class="${this.mode === "guizhou" ? "on" : ""}" onclick="MapView.setMode('guizhou')">贵州 9 市州</b>` : ""}
      </div>
      <div class="map-stats">已点亮 <b>${litN}</b> 个${this.mode === "guizhou" ? "市州" : "省份"}　<b>${all.length}</b> 段 Live</div>
      <div class="pv-legend">
        <span><i style="background:${ProvinceMap.RAMP[1]}"></i>1-2 张</span>
        <span><i style="background:${ProvinceMap.RAMP[2]}"></i>3-5 张</span>
        <span><i style="background:${ProvinceMap.RAMP[3]}"></i>6 张以上</span>
        <span><i class="now"></i>当前所在</span>
      </div>
      ${allNine ? `<div class="pv-ceremony">9 个市州全部点亮 · 贵州手账完整了</div>` : ""}
      ${all.length ? Object.entries(byCityList).map(([city, list]) => `
        <div class="map-city">
          <div style="position:relative"><img class="thumb" src="${frameOf(list.find(v => !v.text) || list[0])}"><span class="live">LIVE 3s</span></div>
          <div class="info"><b>${escapeHtml(city)}</b><span>${list[list.length - 1].date || ""}｜${list.length} 张</span></div>
          <button class="btn btn-blue" onclick="MapView.openChapter('${escapeHtml(list[0].province || "")}')">进入手账</button>
        </div>`).join("") : `
        <div class="map-empty">
          <i data-icon="map-pin" data-size="24"></i>
          <b>还没有一个省份被点亮</b>
          <span>拍一段 Live，贴纸按拍摄时的定位归到省份，这张图就会慢慢亮起来。</span>
        </div>`}
      ${all.length ? `<button class="btn btn-orange map-poster-btn" onclick="MapView.poster()">生成旅行地图海报</button>` : ""}`;
    Iconify.apply(document.getElementById("map-body"));
    stagger(host, ".map-city");
  },

  setMode(m) {
    if (this.mode === m) return;
    this.mode = m;
    this.render();
  },

  openChapter(name) {
    if (!name) return;
    App.go("home");
    Book.open();
    setTimeout(() => Book.openChapter(name), 900);
  },

  /* 点已点亮的省份/市州 → 跳该章；未点亮只提示，不做别的（§3.4 克制） */
  pick(name, lit) {
    if (!lit) { Toast.show(`${name}还没贴过贴纸`); return; }
    this.openChapter(this.mode === "guizhou" ? "贵州" : name);
  },

  async poster() {
    const all = Store.data.stickers;
    const cv = document.getElementById("pv-canvas");
    const c = document.createElement("canvas");
    c.width = 800; c.height = 1280;
    const x = c.getContext("2d");
    x.fillStyle = "#F4F7F5"; x.fillRect(0, 0, 800, 1280);
    x.fillStyle = "#17231F"; x.font = "bold 44px 'LXGW WenKai', serif";
    x.fillText("我的旅行地图 2026", 60, 96);
    if (cv && cv.width) x.drawImage(cv, 60, 140, 680, 680 * cv.height / cv.width);
    const litN = new Set(all.map(s => s.province)).size;
    x.fillStyle = "#17231F"; x.font = "30px 'LXGW WenKai', serif";
    x.fillText(`已点亮 ${litN} 个省份 · ${all.length} 段 Live`, 60, 940);
    x.fillStyle = "#74847C"; x.font = "24px 'LXGW WenKai', serif";
    const cities = [...new Set(all.map(s => s.city || s.province))].filter(Boolean);
    x.fillText(cities.join(" · ") + " —— 旅行绘本", 60, 990);
    const a = document.createElement("a");
    a.download = "travel-picturebook-map.png";
    a.href = c.toDataURL("image/png");
    a.click();
  },
};
/* ================= 回收站（§6.1：软删除 30 天）================= */
const Trash = {
  open() {
    this.close();
    const list = (Store.data.trash || []).slice().sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    const mask = document.createElement("div");
    mask.className = "cs-mask"; mask.id = "trash-mask";
    mask.innerHTML = `
      <div class="cs-card">
        <div class="cs-head"><b>回收站</b><span>撕掉的贴纸保留 30 天，过期自动清理</span><button class="tr-x" id="tr-close">关闭</button></div>
        <div class="tr-list" id="tr-list">
          ${list.length ? list.map(s => `
            <div class="tr-row" data-id="${s.id}">
              <img src="${frameOf(s)}" alt="">
              <div class="tr-info"><b>${escapeHtml(s.title || "未命名")}</b><span>${s.deletedAt ? new Date(s.deletedAt).toLocaleDateString("zh-CN") : ""}</span></div>
              <button class="btn btn-ghost btn-sm" data-act="restore">找回</button>
              <button class="btn btn-ghost btn-sm" data-act="purge">彻底删除</button>
            </div>`).join("") : `<div class="sc-empty" style="position:static;padding:26px 0"><p>回收站是空的</p><span>撕掉的贴纸会先来这里</span></div>`}
        </div>

      </div>`;
    document.body.appendChild(mask);
    document.getElementById("tr-close").onclick = () => this.close();
    mask.addEventListener("pointerdown", e => { if (e.target === mask) this.close(); });
    document.getElementById("tr-list").onclick = e => {
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      const row = btn.closest(".tr-row");
      const id = row && row.dataset.id;
      if (!id) return;
      if (btn.dataset.act === "restore") this.restore(id);
      else this.purge(id);
    };
  },

  restore(id) {
    const trash = Store.data.trash || [];
    const i = trash.findIndex(v => v.id === id);
    if (i < 0) return;
    const s = trash.splice(i, 1)[0];
    delete s.deletedAt;
    s.placed = false;      // 先回到收纳盘，由用户重新贴
    Store.data.stickers.push(s);
    Store.save();
    Store.hydrate();
    this.open();
    Toast.show("已找回，先放在待整理贴纸里");
  },

  async purge(id) {
    if (!(await Sheet.confirm("彻底删除后无法恢复，确定吗？", "彻底删除", true))) return;
    Store.data.trash = (Store.data.trash || []).filter(v => v.id !== id);
    MediaDB.del(id);
    Store.save();
    this.open();
    Toast.show("已彻底删除");
  },

  close() { const m = document.getElementById("trash-mask"); if (m) m.remove(); },
};
/* ================= 贵州 9 市州（§5 v2.0 轻量页）=================
   这是「贵州专题」页，不是默认起点 —— 默认起点由定位决定（见顶部 Geo）。
   贵州 9 市州点亮进度 + 画风图鉴 + 分享图。
   非遗画风（蜡染/苗绣）尚未接入真实素材，按 §10 风险对策如实标注「待授权」。 */
const Guizhou = {
  CITIES: ["贵阳", "遵义", "安顺", "黔东南", "黔南", "黔西南", "毕节", "铜仁", "六盘水"],
  ATLAS: {
    album: "原图直出，不经过任何模型——记忆的底色",
    cartoon: "平滑色块 + 描边，像动画分镜",
    oil: "厚涂笔触，印象派光影",
    abstract: "色块拼接与点线面构成",
    sticker: "粗黑描边 + 高饱和，像从杂志上剪下来",
  },

  stats() {
    const all = Store.data.stickers.filter(s => !s.text);
    const byCity = {};
    all.forEach(s => { if (s.city) byCity[s.city] = (byCity[s.city] || 0) + 1; });
    const lit = this.CITIES.filter(c => byCity[c] > 0);
    return { all, byCity, lit };
  },

  render() {
    const host = document.getElementById("guizhou-body");
    if (!host) return;
    const { all, byCity, lit } = this.stats();
    host.innerHTML = `
      <div class="map-title"><span class="back" onclick="App.go('profile')"><i data-icon="chevron-left" data-size="24"></i></span>贵州 9 市州</div>

      <div class="gz-head">
        <div class="gz-head-top"><span>贵州 ${lit.length}/9 市州</span><span>${all.length} 段回忆</span></div>
        <div class="gz-bar"><i style="width:${(lit.length / 9 * 100).toFixed(1)}%"></i></div>
        <div class="gz-head-sub">${lit.length ? "点亮：" + lit.join("、") : "还没在贵州贴过贴纸"}</div>
      </div>

      <div class="gz-list">
        ${this.CITIES.map(c => {
          const n = byCity[c] || 0;
          return `<div class="gz-row${n ? " on" : ""}">
            <i class="gz-dot"></i><b>${c}</b><span>${n ? n + " 张" : "还没去过"}</span>
          </div>`;
        }).join("")}
      </div>

      <div class="st-label">画风图鉴</div>
      <div class="gz-atlas">
        ${STYLES.map(x => `
          <div class="gz-atlas-item">
            <img src="${x.thumb}" style="filter:${x.filter}" alt="">
            <div><b>${x.name}</b><span>${this.ATLAS[x.id] || ""}</span></div>
          </div>`).join("")}
        ${[["蜡染", "靛蓝底 + 冰裂纹白描 · 苗族蜡染（国家级非遗）"], ["苗绣", "高饱和丝线色块 + 纹样描边 · 苗族刺绣"]].map(([n, d]) => `
          <div class="gz-atlas-item soon">
            <div class="gz-soon">待授权</div>
            <div><b>${n}</b><span>${d}<em>素材须取得传承人书面授权后接入</em></span></div>
          </div>`).join("")}
      </div>

      <button class="btn btn-orange gz-share" onclick="Guizhou.poster()">生成我的手账分享图</button>`;
    Iconify.apply(host);
    // 选择器曾是 ".gz-cell"——那是旧版九宫格时代的地名，现行 DOM 里叫 .gz-row，
    // 所以市州列表的错峰入场一直没播过（只有图鉴那几项在动）。改对即可。
    stagger(host, ".gz-row, .gz-atlas-item");
  },

  poster() {
    const { all, byCity, lit } = this.stats();
    const c = document.createElement("canvas");
    c.width = 820; c.height = 1320;
    const x = c.getContext("2d");
    x.fillStyle = "#F4F7F5"; x.fillRect(0, 0, 820, 1320);
    x.fillStyle = "#17231F"; x.font = "bold 52px 'LXGW WenKai', serif";
    x.fillText("贵州 9 市州", 64, 110);
    x.fillStyle = "#74847C"; x.font = "24px 'LXGW WenKai', serif";
    x.fillText(`${lit.length}/9 市州点亮 · ${all.length} 段回忆 · ${new Date().toLocaleDateString("zh-CN")}`, 64, 156);

    // 九宫格进度
    const gx = 64, gy = 200, cw = 224, ch = 108, gap = 14;
    this.CITIES.forEach((city, i) => {
      const col = i % 3, row = Math.floor(i / 3);
      const px = gx + col * (cw + gap), py = gy + row * (ch + gap);
      const on = (byCity[city] || 0) > 0;
      x.fillStyle = on ? "#9CC3AB" : "#EAF0ED";
      x.beginPath(); x.roundRect(px, py, cw, ch, 16); x.fill();
      x.fillStyle = on ? "#FFFFFF" : "#74847C";
      x.font = "30px 'LXGW WenKai', serif";
      x.fillText(city, px + 18, py + 46);
      x.font = "20px 'LXGW WenKai', serif";
      x.fillText(`${byCity[city] || 0} 张`, px + 18, py + 80);
    });

    // 画风图鉴
    const ty = gy + 3 * (ch + gap) + 40;
    x.fillStyle = "#214E40"; x.font = "bold 26px 'LXGW WenKai', serif";
    x.fillText("画风图鉴", 64, ty);
    x.font = "22px 'LXGW WenKai', serif";
    STYLES.forEach((st, i) => {
      x.fillStyle = "#52635C";
      x.fillText(`· ${st.name}　${this.ATLAS[st.id] || ""}`, 64, ty + 44 + i * 36);
    });
    x.fillStyle = "#74847C"; x.font = "20px 'LXGW WenKai', serif";
    x.fillText("蜡染 / 苗绣 待传承人授权后接入", 64, ty + 44 + STYLES.length * 36 + 12);

    x.fillStyle = "#74847C"; x.font = "24px 'LXGW WenKai', serif";
    x.fillText("封面是画，点开是人间 —— 旅行绘本", 64, 1256);

    const a = document.createElement("a");
    a.download = "guizhou-journal.png";
    a.href = c.toDataURL("image/png");
    a.click();
    Toast.show("分享图已生成");
  },
};
/* ================= 设置（§5）================= */
const Settings = {
  /* 存储行按语义分块：块内禁止断行，只在块之间换行，
     避免「浏览器上限 20GB」被 max-width 截成「浏览 / 览器上限」。 */
  storageSegments(list) {
    return list.filter(Boolean).map(t => `<span class="st-v-seg">${t}</span>`).join("");
  },

  render() {
    const s = Store.data.settings;
    const all = Store.data.stickers;
    const withVideo = all.filter(v => v.video).length;
    const bytes = all.reduce((n, v) => n + (v.frame ? v.frame.length : 0) + (v.video ? v.video.length : 0), 0);
    const mb = (bytes * 0.75 / 1048576).toFixed(1); // dataURL 的 base64 体积粗估
    const visLabel = { private: "完全私密", friends: "仅好友", public: "公开到广场" }[s.visibility || "private"];
    const syncText = typeof CloudSync !== "undefined" ? CloudSync.settingText() : { value: "登录后可跨设备同步行程与讲解" };
    const syncLan = typeof CloudSync !== "undefined" ? CloudSync.lanWarning() : "";
    document.getElementById("settings-body").innerHTML = `
      <div class="map-title"><span class="back" onclick="App.go('profile')"><i data-icon="chevron-left" data-size="24"></i></span>设置</div>
      <p class="settings-intro">让绘本更合你的习惯</p>

      <div class="st-hero">
        <div class="st-hero-cell"><b>${new Set(all.map(v => v.province).filter(Boolean)).size}</b><span>省份</span></div>
        <div class="st-hero-cell"><b>${all.length}</b><span>贴纸</span></div>
        <div class="st-hero-cell"><b>${all.filter(v => v.favorite).length}</b><span>收藏</span></div>
        <div class="st-hero-cell"><b>${withVideo}</b><span>Live</span></div>
      </div>

      <div class="st-label">隐私与展示</div>
      <div class="st-group">
        <div class="st-row" onclick="App.go('privacy')">
          <i data-icon="lock" data-size="19"></i><span class="t">隐私与公开范围</span>
          <span class="v">${visLabel}</span><i data-icon="chevron-right" data-size="18"></i>
        </div>
        <div class="st-row" onclick="Showcase.open()">
          <i data-icon="heart" data-size="19"></i><span class="t">我的展示柜</span>
          <span class="v">${all.filter(v => v.favorite && !v.text).length} 张</span><i data-icon="chevron-right" data-size="18"></i>
        </div>
      </div>

      <div class="st-label">体验</div>
      <div class="st-group">
        <button class="st-row st-switch-row" onclick="Settings.toggle('silentAll')" data-setting="silentAll" type="button" role="switch" aria-checked="${s.silentAll ? "true" : "false"}">
          <i data-icon="sliders-horizontal" data-size="19"></i><span class="t">全局静音</span>
          <span class="v">${s.silentAll ? "所有 Live 默认静音" : "点开时保留原声"}</span>
          <b class="sw${s.silentAll ? " on" : ""}"></b>
        </button>
        <button class="st-row st-switch-row" onclick="Settings.toggle('lockRotation')" data-setting="lockRotation" type="button" role="switch" aria-checked="${s.lockRotation ? "true" : "false"}">
          <i data-icon="scaling" data-size="19"></i><span class="t">锁定贴纸旋转</span>
          <span class="v">${s.lockRotation ? "新贴纸保持水平" : "轻微倾斜更像手账"}</span>
          <b class="sw${s.lockRotation ? " on" : ""}"></b>
        </button>
      </div>

      <div class="st-label">账号与同步</div>
      <div class="st-group">
        <button class="st-row st-switch-row" type="button" onclick="CloudSync.open()">
          <i data-icon="user" data-size="19"></i><span class="t">账号与同步</span>
          <span class="v" id="st-sync-v">${syncText.value}</span>
        </button>
      </div>
      ${syncLan ? `<p class="st-hint st-sync-hint">${syncLan}</p>` : ""}
      <div class="st-label">存储与备份</div>
      <div class="st-group">
        <div class="st-row" onclick="Settings.storageDetail()">
          <i data-icon="image" data-size="19"></i><span class="t">存储</span>
          <span class="v" id="st-storage-v">${this.storageSegments([`${all.length} 张`, `${withVideo} 段 Live`, `约 ${mb} MB`])}</span>
          <i data-icon="chevron-right" data-size="18"></i>
        </div>
        <div class="st-row" onclick="Print.open()">
          <i data-icon="printer" data-size="19"></i><span class="t">打印 / 导出长图</span>
          <i data-icon="chevron-right" data-size="18"></i>
        </div>
        <div class="st-row" onclick="Trash.open()">
          <i data-icon="trash-2" data-size="19"></i><span class="t">回收站</span>
          <span class="v">${(Store.data.trash || []).length} 张</span><i data-icon="chevron-right" data-size="18"></i>
        </div>
        <div class="st-row" onclick="Settings.exportAll()">
          <i data-icon="download" data-size="19"></i><span class="t">导出备份</span>
          <i data-icon="chevron-right" data-size="18"></i>
        </div>
        <div class="st-row" onclick="Settings.importAll()">
          <i data-icon="folder-open" data-size="19"></i><span class="t">导入备份</span>
          <i data-icon="chevron-right" data-size="18"></i>
        </div>
      </div>
      <div class="st-label">重新开始</div>
      <div class="st-group st-danger-group">
        <div class="st-row" onclick="Settings.resetAll()">
          <i data-icon="trash-2" data-size="19"></i><span class="t danger">清空并重新开始</span>
          <span class="v">不可恢复</span><i data-icon="chevron-right" data-size="18"></i>
        </div>
      </div>

      <div class="st-label">关于</div>
      <div class="st-group">
        <div class="st-row" onclick="Toast.show('旅行绘本 v2.0.0 · 封面是画，点开是人间')">
          <i data-icon="sparkles" data-size="19"></i><span class="t">关于</span>
          <span class="v">v2.0.0</span>
        </div>
      </div>

      <div class="st-foot">
        <div><b>旅行绘本 v2.0.0</b><span>封面是画，点开是人间</span></div>
      </div>
      <div class="st-hint">贴纸与 Live 只保存在当前浏览器。更换设备或清理浏览器数据前，请先导出备份。</div>`;
    Iconify.apply(document.getElementById("settings-body"));
    stagger(document.getElementById("settings-body"), ".st-group");
    this.fillStorage();
  },

  /* 把「约 x MB」换成 IndexedDB 里真实测出来的字节数（元数据里的长度估算不含 frames 抽帧） */
  async fillStorage() {
    const el = document.getElementById("st-storage-v");
    if (!el || typeof Storage === "undefined") return;
    const all = Store.data.stickers || [];
    const withVideo = all.filter(v => v.video).length;
    const { used, quota } = await Storage.ledger().catch(() => ({ used: 0, quota: 0 }));
    if (!document.body.contains(el)) return;
    const mb = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);
    const cap = n => n >= 1073741824
      ? (n / 1073741824).toFixed(n >= 10737418240 ? 0 : 1).replace(/\.0$/, "") + "GB"
      : mb(n) + "MB";
    el.innerHTML = this.storageSegments([
      all.length + " 张",
      withVideo + " 段 Live",
      mb(used) + "MB",
      quota > 0 ? "浏览器上限 " + cap(quota) : "",
    ]);
  },

  /* 存储详情：把字节数摊开说清楚，并给出「清理空间」的唯一入口。
     自动降级只清 frames（可从 video 重新抽），用户内容只有这里能动。 */
  async storageDetail() {
    if (typeof Storage === "undefined") { Toast.show("存储模块没加载上"); return; }
    const info = await Storage.ledger();
    const mb = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);
    const liveBytes = info.rows.filter(r => !r.inTrash).reduce((n, r) => n + r.bytes, 0);
    const trashBytes = info.rows.filter(r => r.inTrash).reduce((n, r) => n + r.bytes, 0);
    const budgetPct = Math.min(100, Math.round(info.used / Storage.BUDGET * 100));
    const over = info.used > Storage.BUDGET;
    const line = [
      "已用 " + mb(info.used) + "MB（软预算 " + mb(Storage.BUDGET) + "MB，已占 " + budgetPct + "%）",
      "贴纸 " + mb(liveBytes) + "MB · 回收站 " + mb(trashBytes) + "MB",
      info.quota ? "浏览器配额 " + mb(info.quota) + "MB" : "",
    ].filter(Boolean).join("<br>");
    const ok = await Sheet.confirm(
      line + (over ? "<br><b>超过软预算</b>：抽帧缓存会被自动清掉，Live 本身不会动。" : ""),
      over ? "清理抽帧缓存" : "知道了",
      false,
    );
    if (!ok || !over) return;
    const res = await Storage.prune();
    Store.saveNow();
    this.render();
    Toast.show(res.freed ? "清出 " + mb(res.freed) + "MB" : "没有可清的抽帧缓存了");
  },

  toggle(key) {
    if (!["silentAll", "lockRotation"].includes(key)) return;
    const restoreFocus = document.activeElement?.dataset.setting === key;
    const s = Store.data.settings;
    s[key] = !s[key];
    Store.save();
    this.render();
    if (restoreFocus) document.querySelector(`[data-setting="${key}"]`)?.focus({ preventScroll: true });
    const msg = {
      silentAll: s.silentAll ? "已全局静音" : "已恢复声音",
      lockRotation: s.lockRotation ? "贴纸将保持水平" : "贴纸可随机倾斜",
    }[key] || "已保存";
    Toast.show(msg);
  },

  /* 全部初始化：清空本地一切数据并回到引导页重新定位。
     这不是「恢复出厂设置」的委婉说法——贴纸、回收站、涂鸦、装饰、
     媒体（IndexedDB）、定位与昵称全部真的删掉，所以要求二次确认文字。 */
  async resetAll() {
    const ok = await Sheet.confirm(
      "将清空本机所有贴纸、Live、手账笔迹与定位记录，并回到引导页重新开始。<br><b>此操作不可恢复</b>，建议先「导出备份」。",
      "全部清空", true,
    );
    if (!ok) return;
    try {
      await MediaDB.clear();
    } catch (e) {
      console.warn("[reset] MediaDB.clear", e);
      Toast.show("媒体清理失败，已保留现有手账");
      return;
    }
    // 2) 元数据层：直接抹掉 localStorage 键，避免 Store.save 的防抖把旧数据写回去
    clearTimeout(Store._t);
    Store._sig = new Map();
    try { localStorage.removeItem(Store.key); } catch (e) { console.warn("[reset] localStorage", e); }
    // 3) 内存层：重新 load() 得到一份全新默认值
    Store.data = null;
    Store.load();
    // 4) 关掉所有浮层与书本，回到引导页
    try { if (document.body.classList.contains("book-mode")) Book.close(); } catch (e) {}
    ["sheet-mask", "sc-mask", "fp-mask"]
      .forEach(id => { const n = document.getElementById(id); if (n) n.remove(); });
    const cardMask = document.getElementById("card-mask");
    if (cardMask) { cardMask.style.display = "none"; document.getElementById("card-dialog").innerHTML = ""; }
    const trashMask = document.getElementById("trash-mask");
    if (trashMask) trashMask.remove();
    const placeOverlay = document.getElementById("place-overlay");
    if (placeOverlay) placeOverlay.style.display = "none";
    const placeBar = document.getElementById("place-bar");
    if (placeBar) placeBar.style.display = "none";
    Camera._locTried = false;
    OB.idx = 0;
    OB.start();
    Toast.show("已清空，重新开始");
  },

  /* 导出：元数据 + IndexedDB 里的媒体整体打包成 JSON（§5「导出备份」） */
  async exportAll() {
    Toast.show("正在打包…");
    // 先落盘：name/bio 等设置改动有 250ms 防抖，晚于防抖窗口导出会漏掉刚改的字段
    Store.saveNow();
    await Promise.all([...Store.data.stickers, ...(Store.data.trash || [])].map(item => MediaDB.put(item)));
    const media = await MediaDB.getAll();
    const light = Store.data.stickers.map(v => {
      const c = { ...v };
      delete c.frame; delete c.photo; delete c.video; delete c.frames;
      return c;
    });
    // 回收站/表情贴/涂鸦此前都不在备份里：导入后回收站是空的、
    // 表情和笔迹全部消失（#5 BUG）。trash 的媒体由 media 一起带走。
    const dump = {
      app: "guikesong-web", version: 2, exportedAt: new Date().toISOString(),
      settings: Store.data.settings, personTags: Store.data.personTags || [],
      stickers: light, media,
      trash: Store.data.trash || [],
      decors: Store.data.decors || {},
      strokes: Store.data.strokes || {},
      guides: Store.data.guides || [],
      itineraries: Store.data.itineraries || [],
    };
    const blob = new Blob([JSON.stringify(dump)], { type: "application/json" });
    const proceed = await Sheet.confirm(`备份约 ${(blob.size / 1048576).toFixed(1)} MB，包含照片、Live 和寄语，文件未加密。请保存在安全位置，不要发送给他人。`, "导出备份");
    if (!proceed) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `guikesong-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    Toast.show("备份已导出");
  },

  /* 导入：按 id 去重合并，媒体写回 IndexedDB 后重新水合 */
  importAll() {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "application/json,.json";
    inp.id = "import-file";
    inp.style.display = "none";
    document.body.appendChild(inp);
    inp.onchange = async () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      try {
        if (f.size > 128 * 1024 * 1024) throw new Error("备份超过 128MB，请使用较小备份");
        const dump = JSON.parse(await f.text());
        if (!dump || dump.app !== "guikesong-web" || dump.version !== 2 || !Array.isArray(dump.stickers)) throw new Error("请选择旅行绘本 v2 备份");
        const blocked = new Set(["__proto__", "prototype", "constructor"]);
        const safeObject = value => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(k => !blocked.has(k));
        if (!safeObject(dump.media || {}) || !safeObject(dump.decors || {}) || !safeObject(dump.strokes || {}) || (dump.trash && !Array.isArray(dump.trash))) throw new Error("备份结构无效");
        const occupied = new Set([...Store.data.stickers, ...(Store.data.trash || [])].map(v => v.id));
        const incoming = new Set();
        for (const item of [...dump.stickers, ...(dump.trash || [])]) {
          if (!safeObject(item) || typeof item.id !== "string" || !item.id || blocked.has(item.id) || incoming.has(item.id)) throw new Error("备份含无效或重复贴纸");
          incoming.add(item.id);
        }
        for (const [id, rec] of Object.entries(dump.media || {})) {
          if (!incoming.has(id) || !safeObject(rec) || (rec.id && rec.id !== id)) throw new Error("备份媒体归属无效");
        }
        const writes = Object.entries(dump.media || {}).filter(([id]) => !occupied.has(id));
        await MediaDB.putMany(writes.map(([id, rec]) => ({ ...rec, id })));
        const have = new Set(occupied);
        let added = 0;
        dump.stickers.forEach(v => {
          if (v && v.id && !have.has(v.id)) { Store.data.stickers.push(v); have.add(v.id); added++; }
        });
        // 回收站同样按 id 去重合并（老版本备份没有 trash 字段时保持现状）
        const haveT = new Set(occupied);
        let addedT = 0;
        (dump.trash || []).forEach(v => {
          if (v && v.id && !haveT.has(v.id)) {
            (Store.data.trash = Store.data.trash || []).push(v); addedT++;
          }
        });
        // 表情贴与涂鸦是「页码 → 列表」结构，按页合并而不是整体覆盖，
        // 避免导入把本机已有的同页内容抹掉
        const mergeByPage = (dst, src) => {
          Object.entries(src || {}).forEach(([pg, list]) => {
            if (!Array.isArray(list) || !list.length) return;
            dst[pg] = (dst[pg] || []).concat(list);
          });
        };
        Store.data.decors = Store.data.decors || {};
        mergeByPage(Store.data.decors, dump.decors);
        mergeByPage(Store.data.strokes, dump.strokes);
        // 讲解与行程是 AI 新增数据，备份必须一起带回；按 id 去重合并，不覆盖本机已有记录
        const mergeRecords = (field, source) => {
          if (!Array.isArray(source)) return 0;
          const target = (Store.data[field] = Store.data[field] || []);
          const have = new Set(target.map(v => v && v.id).filter(Boolean));
          let added = 0;
          source.forEach(v => {
            if (!v || typeof v !== "object" || typeof v.id !== "string" || !v.id || have.has(v.id) || !safeObject(v)) return;
            target.push(v); have.add(v.id); added++;
          });
          return added;
        };
        const addedGuides = mergeRecords("guides", dump.guides);
        const addedItins = mergeRecords("itineraries", dump.itineraries);
        await Store.hydrate();
        Store.saveNow();
        this.render();
        const extra = addedT ? `，回收站 ${addedT} 张` : "";
        const ai = (addedGuides || addedItins) ? `，讲解 ${addedGuides} 段、行程 ${addedItins} 条` : "";
        Toast.show(`导入完成，新增 ${added} 张${extra}${ai}`);
      } catch (e) {
        console.warn("[backup] Import failed", e);
        Toast.show(e.message || "备份文件读不出来");
      } finally {
        inp.remove();
      }
    };
    inp.click();
  },
};
const Privacy = {
  OPTS: [
    { id: "private", name: "完全私密", sub: "只在这台设备里回看", icon: "lock" },
    { id: "friends", name: "仅好友", sub: "当前版本没有好友列表，这一档等同于「完全私密」", icon: "users" },
    { id: "public", name: "公开到广场", sub: "预设偏好，当前不会公开发布", icon: "globe" },
  ],
  render() {
    const s = Store.data.settings;
    // filter(Boolean)：导入的备份/内置行可能没有 province，
    // 不过滤就会渲染出一行字面量「undefined」的章节
    const chapters = [...new Set(Store.data.stickers.map(v => v.province).filter(Boolean))];
    document.getElementById("privacy-body").innerHTML = `
      <div class="map-title"><span class="back" onclick="App.go('profile')"><i data-icon="chevron-left" data-size="24"></i></span>谁可以看我的绘本</div>
      <p class="pv-local-note">回忆仍保存在本机。这里记录你的可见偏好，不会自动上传或发布。</p>
      <div class="pv-cards" role="group" aria-label="默认可见偏好">
        ${this.OPTS.map(o => `
          <button type="button" data-privacy="${o.id}" aria-pressed="${s.visibility === o.id}" class="pv-card ${s.visibility === o.id ? "on" : ""}" onclick="Privacy.pick('${o.id}')">
            <span class="pv-check" aria-hidden="true"><i data-icon="check" data-size="14"></i></span>
            <b>${o.name}</b><span>${o.sub}</span>
            <span class="pv-ico" aria-hidden="true"><i data-icon="${o.icon}" data-size="24"></i></span>
          </button>`).join("")}
      </div>
      <h3 style="margin-top:20px">章节单独设置</h3>
      ${chapters.length ? chapters.map(p => {
        const v = (s.chapterVis || {})[p] || s.visibility;
        const label = v === "public" ? "公开到广场" : v === "friends" ? "仅好友" : "仅自己";
        return `<div class="pv-chapter"><b>${escapeHtml(p)}</b><span class="tag ${v === "private" ? "priv" : ""}">${label}</span>
          <button class="btn btn-ghost btn-sm" onclick="Privacy.editChapter(${chapters.indexOf(p)})">修改</button></div>`;
      }).join("") : `<p class="pv-empty">还没有可单独设置的章节 —— 贴下第一张贴纸后，这里会按省份列出来。</p>`}
      <p class="pv-hint">可在贴纸详情的「更多」中设置仅自己可见。私密回忆不会进入分享卡和画册分享长图；本地打印与备份仍保留。</p>
      <p class="pv-ai-note">AI 导游会把你在本地压缩后的照片发送给模型服务（优先阿里云百炼，未配置时回退豆包）用于识别与讲解。服务端不保存照片、不写入日志；第三方模型服务按其自身条款处理请求。</p>
      <button class="btn btn-orange" onclick="Privacy.save()">保存设置</button>`;
    Iconify.apply(document.getElementById("privacy-body"));
  },
  pick(id) {
    if (!this.OPTS.some(o => o.id === id)) return;
    const focus = document.activeElement?.dataset.privacy === id;
    Store.data.settings.visibility = id;
    Store.save(); this.render();
    if (focus) document.querySelector(`[data-privacy="${id}"]`)?.focus({ preventScroll:true });
  },
  save() { Store.save(); Toast.show("设置已保存"); App.go("profile"); },
  async editChapter(index) {
    const chapters = [...new Set(Store.data.stickers.map(v => v.province).filter(Boolean))];
    const p = chapters[index];
    if (!p) return;
    const s = Store.data.settings;
    const current = (s.chapterVis || {})[p] || s.visibility;
    const picked = await Sheet.list({
      title: `${p} 给谁看？`,
      value: current,
      options: [
        { value: "private", label: "仅自己", sub: "本机可见偏好，不改变单张导出设置" },
        { value: "friends", label: "仅好友", sub: "当前版本没有好友列表，选中也不会分享给任何人" },
        { value: "public", label: "公开到广场", sub: "仅记录偏好，当前不会公开发布" },
      ],
    });
    if (!this.OPTS.some(o => o.id === picked)) return;
    s.chapterVis = s.chapterVis || {};
    Object.defineProperty(s.chapterVis, p, { value: picked, writable: true, enumerable: true, configurable: true });
    Store.save();
    this.render();
  },
};

/* ================= 打印 ================= */
const Print = {
  busy: null, // 同一时间只允许一个导出任务
  open() {
    document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
    document.getElementById("view-print").classList.add("active");
    document.getElementById("tabbar").style.display = "none";
    const all = Store.data.stickers.filter(s => !s.text && !s.privateOnly);
    document.getElementById("print-body").innerHTML = `
      <p style="color:var(--caption)">把回忆带到纸上，或分享成长图</p>
      <div class="print-actions">
        <div class="print-card" data-print-card="longImage" onclick="Print.longImage()">
          <span class="pc-ico" style="background:var(--c-brand-soft,#E2ECE7);color:var(--c-brand)"><i data-icon="image" data-size="24"></i></span>
          <div class="pc-text"><b>画册长图</b><span>整本手账导出为一张长图，适合分享</span></div>
        </div>
        <div class="print-card" data-print-card="stickerSheet" onclick="Print.stickerSheet()">
          <span class="pc-ico" style="background:var(--c-surface-2,#EAF0ED);color:var(--c-brand)"><i data-icon="printer" data-size="24"></i></span>
          <div class="pc-text"><b>贴纸打印</b><span>A4 排版输出，剪下来贴进真手账</span></div>
        </div>
      </div>
      <div id="print-out">${all.length ? "" : "<p>还没有贴纸可打印</p>"}</div>`;
    Iconify.apply(document.getElementById("print-body"));
  },
  close() { App.go("profile"); },
  download(canvas, name) {
    const a = document.createElement("a");
    a.download = name;
    a.href = canvas.toDataURL("image/png");
    a.click();
  },
  card(kind) {
    return document.querySelector('.print-card[data-print-card="' + kind + '"]');
  },
  /* 占住导出锁并给出即时反馈；锁被占时重复点击直接返回 */
  begin(kind, msg) {
    if (this.busy) { Toast.show("正在导出，请稍等"); return null; }
    this.busy = kind;
    const card = this.card(kind);
    if (card) card.setAttribute("aria-busy", "true");
    Toast.show(msg);
    return card;
  },
  end(kind) {
    this.busy = null;
    const card = this.card(kind);
    if (card) card.removeAttribute("aria-busy");
  },
  async longImage() {
    const all = Store.data.stickers.filter(s => !s.text && !s.privateOnly);
    if (!all.length) { Toast.show("没有可分享的贴纸，私密回忆不会导出"); return; }
    if (!this.begin("longImage", "正在生成长图…")) return;
    try {
      const c = document.createElement("canvas");
      c.width = 800;
      c.height = 260 + all.length * 460 + 120;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#F4F7F5";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#17231F";
      ctx.font = "bold 44px 'LXGW WenKai', serif";
      ctx.fillText("我的旅行手账", 60, 90);
      ctx.fillStyle = "#74847C";
      ctx.font = "24px 'LXGW WenKai', serif";
      ctx.fillText(new Date().toLocaleDateString("zh-CN") + " · 旅行绘本", 60, 130);
      let y = 190;
      let drawn = 0;
      for (const s of all) {
        const img = await loadImg(s.frame);
        if (!img) continue; // 帧图丢了就跳过这张，别让整张长图因为一个坏 dataURL 而导出失败
        ctx.save();
        ctx.translate(400, y + 200);
        ctx.rotate((s.rot || 0) * Math.PI / 180);
        ctx.shadowColor = "rgba(0,0,0,.2)";
        ctx.shadowBlur = 12;
        ctx.drawImage(img, -190, -200, 380, 400);
        ctx.restore();
        ctx.fillStyle = "#74847C";
        ctx.font = "italic 22px 'LXGW WenKai', serif";
        ctx.textAlign = "center";
        ctx.fillText(`${s.date || ""} · ${s.province}${s.note ? " · " + s.note.slice(0, 20) : ""}`, 400, y + 430);
        ctx.textAlign = "left";
        y += 460;
        drawn++;
      }
      if (!drawn) { Toast.show("导出失败：没有可用的贴纸画面"); return; }
      ctx.fillStyle = "#74847C";
      ctx.font = "22px 'LXGW WenKai', serif";
      ctx.fillText("封面是画，点开是人间", 60, y + 40);
      this.download(c, "travel-picturebook-journal.png");
      Toast.show("已导出画册长图 · " + drawn + " 张");
    } catch (e) {
      Toast.show("导出失败：" + (e && e.message ? e.message : e));
    } finally {
      this.end("longImage");
    }
  },
  async stickerSheet() {
    const all = Store.data.stickers.filter(s => !s.text && !s.privateOnly);
    if (!all.length) { Toast.show("没有可打印的贴纸，私密回忆不会导出"); return; }
    if (!this.begin("stickerSheet", "正在生成贴纸打印页…")) return;
    try {
      const cols = 3, cell = 340;
      const rows = Math.ceil(all.length / cols);
      const c = document.createElement("canvas");
      c.width = cols * cell + 40;
      c.height = rows * (cell + 60) + 40;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, c.width, c.height);
      let drawn = 0;
      for (let i = 0; i < all.length; i++) {
        const img = await loadImg(all[i].frame);
        if (!img) continue; // 同上：坏帧只丢这一格，整张 A4 照出
        const col = i % cols, row = Math.floor(i / cols);
        const x = 20 + col * cell + 10, y = 20 + row * (cell + 60) + 10;
        ctx.save();
        ctx.translate(x + 150, y + 150);
        ctx.rotate((all[i].rot || 0) * Math.PI / 180);
        ctx.drawImage(img, -150, -160, 300, 320);
        ctx.restore();
        ctx.strokeStyle = "#ddd";
        ctx.setLineDash([6, 6]);
        ctx.strokeRect(x - 4, y - 4, 308, 368);
        ctx.setLineDash([]);
        drawn++;
      }
      if (!drawn) { Toast.show("导出失败：没有可用的贴纸画面"); return; }
      this.download(c, "travel-picturebook-stickers.png");
      Toast.show("已导出贴纸打印页 · " + drawn + " 张");
    } catch (e) {
      Toast.show("导出失败：" + (e && e.message ? e.message : e));
    } finally {
      this.end("stickerSheet");
    }
  },
};

function loadImg(src) {
  return new Promise(res => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = src;
  });
}

/* ================= 启动 ================= */
window.Card = Card; // 相册缩略图点开详情（必须等 Card 定义完再挂）
window.Book = Book;
window.Showcase = Showcase;
App.boot();

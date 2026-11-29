/* 本机持久层：localStorage 元数据 + IndexedDB 媒体（Store）。
   从 app.js 抽出；依赖 idb.js 的 MediaDB 与 core.js 的 Toast，加载顺序必须在 app.js 之前。 */
"use strict";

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
    if (!this._mediaReady) {
      /* hydrate 之前内存里的贴纸只有元数据（媒体在 IndexedDB 里）：
         此时写媒体会用「只有 id 的空记录」覆盖掉真实照片，必须等回填完成 */
      this._pendingWrite = true;
    } else {
      writeMedia(this.data.stickers);
      writeMedia(this.data.trash);
    }
    const light = {
      ...this.data,
      trash: (this.data.trash || []).map(s => { const l = { ...s }; delete l.frame; delete l.photo; delete l.video; delete l.frames; return l; }),
      stickers: (this.data.stickers || []).map(s => {
        const l = { ...s };
        delete l.frame; delete l.photo; delete l.video; delete l.frames;
        return l;
      }),
    };
    // localStorage 写失败（配额满/隐私模式）必须让用户知道；同时不能派发 datasaved，
    // 否则自动同步会把「没存上的状态」当成新改动推上去
    let persisted = true;
    try {
      localStorage.setItem(this.key, JSON.stringify(light));
      this._quotaWarned = false;
    } catch (e) {
      persisted = false;
      if (!this._quotaWarned) {
        this._quotaWarned = true;
        Toast.show("本机存储已满，这次改动没能存到本地；请先导出备份");
      }
    }
    if (persisted) document.dispatchEvent(new CustomEvent("guikesong:datasaved"));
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
    /* 回填完成，此时内存里的媒体才是真值：预置签名，避免首屏把全部媒体重写一遍 */
    this._mediaReady = true;
    this._sig = this._sig || new Map();
    [...(this.data.stickers || []), ...(this.data.trash || [])].forEach(s => {
      if (s && s.id) this._sig.set(s.id, this.mediaSig(s));
    });
    if (this._pendingWrite) {
      this._pendingWrite = false;
      this._write();
    }
    /* hydrate 可能在 app.js 解析完成前就回填完毕（store.js 先加载），
       此时 Home/Book 还不存在；按存在性调用，避免启动即抛 ReferenceError */
    if (typeof Home !== "undefined" && Home.render) Home.render();
    if (typeof Book !== "undefined" && document.body.classList.contains("book-mode")) Book.refreshPages();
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
/* 手机端 beforeunload 不可靠：补 pagehide 与页面隐藏时落盘，避免切走/锁屏丢最后一次改动 */
window.addEventListener("pagehide", () => Store.saveNow());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") Store.saveNow();
});

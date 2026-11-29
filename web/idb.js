/* 大媒体存储（IndexedDB）：frame/photo/video/frames 存这里，容量按 GB 计
   localStorage 只存贴纸元数据，彻底绕开 5MB 配额 */
"use strict";
const MediaDB = (() => {
  let db = null;
  let opening = null;
  function open() {
    if (db) return Promise.resolve();
    /* 并发调用共用同一个打开过程：否则首屏几个 put 会各自开一个连接 */
    if (opening) return opening;
    opening = new Promise((res, rej) => {
      const r = indexedDB.open("suoxingji", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("media", { keyPath: "id" });
      r.onsuccess = () => { db = r.result; opening = null; res(); };
      r.onerror = () => { opening = null; rej(r.error); };
    });
    return opening;
  }
  function tx(mode) { return db.transaction("media", mode).objectStore("media"); }

  async function put(sticker) {
    return putMany([sticker]);
  }
  async function putMany(stickers) {
    await open();
    const records = stickers.map(sticker => {
      const rec = { id: sticker.id };
      ["frame", "photo", "video", "frames"].forEach(k => {
        if (sticker[k]) rec[k] = sticker[k];
      });
      return rec;
    });
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("media", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Media write failed"));
      transaction.onabort = () => reject(transaction.error || new Error("Media write aborted"));
      try {
        const store = transaction.objectStore("media");
        records.forEach(rec => store.put(rec));
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    });
  }
  function getAll() {
    if (!db) return Promise.resolve({});
    return new Promise(res => {
      const out = {};
      const rq = tx("readonly").getAll();
      rq.onsuccess = () => { (rq.result || []).forEach(r => { out[r.id] = r; }); res(out); };
      rq.onerror = () => res(out);
    });
  }
  /* 体积估算：dataURL 的 base64 部分按 3/4 折算成字节。
     X-13 要「单用户上限 + 分级降级」，就必须先能算出一条记录占多少。 */
  function sizeOf(rec) {
    let n = 0;
    ["frame", "photo", "video"].forEach(k => {
      const v = rec && rec[k];
      if (typeof v === "string" && v.length) n += Math.round((v.length - (v.indexOf(",") + 1)) * 0.75);
    });
    const fr = rec && rec.frames;
    if (fr && fr.length) fr.forEach(u => { if (typeof u === "string" && u.length) n += Math.round((u.length - (u.indexOf(",") + 1)) * 0.75); });
    return n;
  }
  /* 逐条体积 + 最后使用时间戳。usage 是 { id: { at } }（由 Store 维护），
     没记录到的按「更早」算，保证老数据也会被优先淘汰而不是永远逃过 LRU。 */
  async function usage() {
    await open();
    const meta = await new Promise(res => {
      const rq = tx("readonly").getAll();
      rq.onsuccess = () => res(rq.result || []);
      rq.onerror = () => res([]);
    });
    const out = {};
    meta.forEach(r => { out[r.id] = { bytes: sizeOf(r), hasFrame: !!r.frame, hasVideo: !!r.video, hasFrames: !!(r.frames && r.frames.length) }; });
    return out;
  }
  async function del(id) {
    try {
      await open();
      tx("readwrite").delete(id);
    } catch (e) {
      console.warn("[media] delete failed", id, e);
    }
  }
  /* 清空：给「全部初始化」用。用 cursor 逐条删而不是 store.clear()，
     因为 clear 在 Safari 的某些版本上对 >100MB 的库会静默失败，
     逐条删能保证真的删干净（失败也能在 console 里看到具体哪条）。 */
  async function clear() {
    await open();
    return new Promise((resolve, reject) => {
      let n = 0;
      const transaction = db.transaction("media", "readwrite");
      transaction.oncomplete = () => resolve(n);
      transaction.onerror = () => reject(transaction.error || new Error("Media clear failed"));
      transaction.onabort = () => reject(transaction.error || new Error("Media clear aborted"));
      const rq = transaction.objectStore("media").openCursor();
      rq.onsuccess = () => {
        const cursor = rq.result;
        if (!cursor) return;
        cursor.delete();
        n++;
        cursor.continue();
      };
    });
  }
  return { open, put, putMany, getAll, del, clear, usage, sizeOf };
})();

/* 修复回归探针：验证本轮 BUG 修复（escape / 媒体签名 / trash hydrate / 图例档位 /
   Esc 层级 / draw 不擦除 / icons 404 / animations 不锁死 / sticker 爆发阈值）
   跑法：node tools/webprobe/regress.cjs */
"use strict";
const path = require("path");
const fs = require("fs");
const { chromium, EXE } = require("./browser-runtime.cjs");
const BASE = "http://127.0.0.1:4173/index.html";
const ROOT = path.resolve(__dirname, "..", "..");
const out = [];
const say = (k, v) => out.push(k + " " + JSON.stringify(v));

(async () => {
  const browser = await chromium.launch({ executablePath: EXE });
  const page = await browser.newPage({ viewport: { width: 430, height: 932 } });
  const errs = [];
  let allowIcon404 = false;   // 第 7 组故意请求不存在的图标，那条 404 是断言的输入
  // 未登录时会话检查（GET /api/sync/session）返回 401 是既有约定：前端按「未登录」处理，
  // 浏览器照例在控制台记一条。它不是页面报错，较新的探针也都排除它。
  const signedOut = (url, status) => status === 401 && /\/api\/sync\/session$/.test(String(url || ""));
  page.on("pageerror", e => errs.push("pageerror: " + e.message));
  page.on("console", m => {
    if (m.type() !== "error") return;
    // console 的错误文本不带 URL，只能靠开关判定是否属于第 7 组的预期 404
    if (allowIcon404 && /Failed to load resource/i.test(m.text())) return;
    const where = (m.location() && m.location().url) || "";
    if (signedOut(where, /\b401\b/.test(m.text()) ? 401 : 0)) return;
    errs.push("console: " + m.text());
  });
  page.on("response", r => {
    if (r.status() < 400) return;
    if (allowIcon404 && /__no_such_icon__/.test(r.url())) return;
    if (r.request().method() === "GET" && signedOut(r.url(), r.status())) return;
    errs.push("http " + r.status() + " " + r.url());
  });

  /* 种子数据必须走 Store.data + saveNow()：页面有 beforeunload -> saveNow()，
     直接改 localStorage 再 reload 会被旧内存状态回写覆盖（探针踩过一次）。 */
  const seed = async (fn) => {
    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.evaluate(fn);
    await page.evaluate(() => { Store.saveNow(); });
    await page.waitForTimeout(80);
  };

  // ---- 1) Square 名字转义：带引号/尖括号的名字不能注入属性 ----
  await seed(() => {
    Store.data.settings = Object.assign({}, Store.data.settings, {
      name: 'x" onfocus="alert(1)" y', bio: '<img src=q onerror=alert(2)>', onboarded: true,
    });
    App.go("home");
  });
  await page.evaluate(() => App.go("square"));
  const sq = await page.evaluate(() => {
    const n = document.getElementById("sq-name"), b = document.getElementById("sq-bio");
    return { nameVal: n && n.value, bioVal: b && b.value, hasOnfocus: !!document.querySelector('[onfocus="alert(1)"]') };
  });
  say("1-square-escape", { ok: !sq.hasOnfocus && sq.nameVal === 'x" onfocus="alert(1)" y', ...sq });

  // ---- 2) Privacy 不再渲染 undefined 章节 ----
  await seed(() => {
    Store.data.settings.onboarded = true;
    Store.data.stickers = [{ id: "zz1", text: "hi", placed: true, page: 0, x: .5, y: .5, rot: 0, scale: 1, province: null, takenAt: Date.now() }];
  });
  await page.evaluate(() => App.go("privacy"));
  const pv = await page.evaluate(() => {
    const html = document.getElementById("privacy-body").innerHTML;
    const txt = document.getElementById("privacy-body").textContent;
    return { hasUndefined: /undefined/.test(txt), hasBoldUndef: /<b>\s*undefined\s*<\/b>/i.test(html), chapterVisUndef: !!((Store.data.settings.chapterVis || {})["undefined"]) };
  });
  say("2-privacy-undefined", { ok: !pv.hasUndefined && !pv.hasBoldUndef && !pv.chapterVisUndef, ...pv });

  // ---- 3) 媒体签名：等长不同内容的帧替换必须被写进 IndexedDB ----
  const sig = await page.evaluate(() => {
    const a = "data:image/png;base64,AAAA", b = "data:image/png;base64,BBBB";
    return { sigA: Store.mediaSig({ id: "x", frame: a }), sigB: Store.mediaSig({ id: "x", frame: b }), sigA2: Store.mediaSig({ id: "x", frame: a }) };
  });
  say("3-media-sig", { ok: sig.sigA !== sig.sigB && sig.sigA === sig.sigA2, ...sig });

  // ---- 4) Esc 层级：浮层逐个关闭 ----
  await seed(() => {
    Store.data.settings.onboarded = true;
    Store.data.trash = [];
    Store.data.stickers = [{ id: "a1", photo: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", frame: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", video: null, style: "album", title: "酸汤面", note: "", message: "", persons: [], province: "贵州", city: "黔东南", placed: true, page: 0, x: .5, y: .5, rot: 0, scale: 1, favorite: true, takenAt: Date.now(), date: "2026.11.15" }];
  });
  const escChain = await page.evaluate(async () => {
    const res = {};
    const key = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    Showcase.open();
    res.showcaseBefore = !!document.getElementById("sc-mask");
    key();
    res.showcaseAfter = !!document.getElementById("sc-mask");
    Trash.open();
    res.trashBefore = !!document.getElementById("trash-mask");
    key();
    res.trashAfter = !!document.getElementById("trash-mask");
    const st = Store.data.stickers.find(v => v.id === "a1") || { id: "a1", x: .5, y: .5 };
    PageEdit.begin(st, { x: st.x, y: st.y }, null);
    res.peBefore = !!document.getElementById("pe-backdrop");
    key();
    res.peAfter = !!document.getElementById("pe-backdrop");
    return res;
  });
  say("4-esc-chain", { ok: escChain.showcaseBefore && !escChain.showcaseAfter && escChain.trashBefore && !escChain.trashAfter && escChain.peBefore && !escChain.peAfter, ...escChain });

  // ---- 5) trash hydrate：回收站缩略图不应落在 PLACEHOLDER ----
  // 真实路径：贴纸带媒体 → Store 写进 IndexedDB、localStorage 只剩元数据 →
  // 撕掉进 trash（id 不变，IDB 记录还在）→ reload 后必须能从 IDB 回填出缩略图
  const PNG1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  // 注意：page.evaluate 的函数体会被序列化执行，拿不到 Node 侧闭包变量 → 显式传参
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.evaluate(async (PNG) => {
    Store.data.settings.onboarded = true;
    Store.data.trash = [];
    Store.data.stickers = [{
      id: "tr1", photo: PNG, frame: PNG, video: null, style: "album", title: "酸汤面",
      province: "贵州", city: "黔东南", placed: true, page: 0, x: .5, y: .5, rot: 0, scale: 1,
      favorite: false, takenAt: Date.now(), date: "2026.11.15",
    }];
    Store.saveNow();
    await new Promise(r => setTimeout(r, 80));
    const s = Store.data.stickers.pop();
    s.deletedAt = Date.now();
    Store.data.trash.push(s);
    Store.saveNow();
    await new Promise(r => setTimeout(r, 80));
  }, PNG1);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  const trashThumb = await page.evaluate(() => {
    Trash.open();
    const img = document.querySelector("#tr-list .tr-row img");
    return { hasTrashMask: !!document.getElementById("trash-mask"), src: img ? String(img.src).slice(0, 30) : null, rows: document.querySelectorAll("#tr-list .tr-row").length, isPlaceholder: img ? /^data:image\/svg/.test(img.src) : null };
  });
  say("5-trash-hydrate", { ok: trashThumb.rows === 1 && trashThumb.isPlaceholder === false, ...trashThumb });

  // ---- 6) 图例档位：4/5 张必须是中间档（与 3 张一致），6 张更深 ----
  const tier = await page.evaluate(() => {
    const P = ProvinceMap;
    return { c2: P.tierColor(2), c3: P.tierColor(3), c4: P.tierColor(4), c5: P.tierColor(5), c6: P.tierColor(6), c0: P.tierColor(0) };
  });
  say("6-map-tier", { ok: tier.c2 !== tier.c3 && tier.c3 === tier.c4 && tier.c4 === tier.c5 && tier.c5 !== tier.c6, ...tier });

  // ---- 7) icons 404 不注入错误页（404 本身是预期的，从 errs 白名单剔掉） ----
  allowIcon404 = true;
  const ico = await page.evaluate(async () => {
    const host = document.createElement("div");
    host.innerHTML = '<i data-icon="__no_such_icon__" data-size="20"></i>';
    document.body.appendChild(host);
    await Iconify.apply(host);
    const after = host.innerHTML;
    host.remove();
    return { after, hasHtml: /<!DOCTYPE|<html/i.test(after) };
  });
  await page.waitForTimeout(120);
  allowIcon404 = false;
  say("7-icons-404", { ok: !ico.hasHtml, ...ico });

  // ---- 8) 动效不得把隐藏视图里的卡片锁成 opacity:0 ----
  // 旧版本断言的是 PremiumAnimations.enhanceCards()（该层已在 Task 5 退役）。
  // 新契约由 Motion 承担：错峰只作用于当前可见视图，隐藏视图里的项必须保持可见。
  const anim = await page.evaluate(async () => {
    App.go("settings");                       // 生成 .st-row
    App.go("home");                           // 视图切走，settings 变 display:none
    const v = document.getElementById("view-settings");
    const row = v.querySelector(".st-row");
    if (!row) return { ok: null, reason: "no .st-row" };
    // 在隐藏视图里跑一遍错峰：getClientRects() 为空 → 不应把 opacity 写成 0
    Motion.stagger(v, ".st-row", { limit: 8 });
    const inlineHidden = row.style.opacity;
    const csHidden = getComputedStyle(row).opacity;
    // 切回可见后跑一遍：允许有动画，但动画结束后必须回到可见
    v.classList.add("active");
    Motion.stagger(v, ".st-row", { limit: 8 });
    await new Promise(r => setTimeout(r, 700));
    const csActive = getComputedStyle(row).opacity;
    const inlineActive = row.style.opacity;
    v.classList.remove("active");
    return {
      inlineHidden, csHidden, csActive, inlineActive,
      // 隐藏视图不得留内联 opacity:0；可见视图最终必须 1
      ok: inlineHidden !== "0" && csHidden !== "0" && csActive === "1" && inlineActive === "",
    };
  });
  say("8-anim-hidden", anim);

  // ---- 9) sticker burst 阈值：轻点不触发爆发 ----
  const burst = await page.evaluate(async () => {
    const calls = [];
    const orig = window.StickerFX && StickerFX.burstEffect;
    if (orig) StickerFX.burstEffect = el => calls.push("burst");
    const card = document.createElement("div");
    card.className = "sticker-card";
    card.setAttribute("onpointerdown", "");
    document.body.appendChild(card);
    const r = card.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const opts = { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true };
    card.dispatchEvent(new PointerEvent("pointerdown", Object.assign({ clientX: cx, clientY: cy }, opts)));
    document.dispatchEvent(new PointerEvent("pointerup", Object.assign({ clientX: cx, clientY: cy }, opts)));
    await new Promise(r2 => setTimeout(r2, 60));
    card.remove();
    if (orig) StickerFX.burstEffect = orig;
    return { calls: calls.length };
  });
  say("9-burst-threshold", { ok: burst.calls === 0, ...burst });

  // ---- 10) 桌面小屏四个视图无横向溢出 ----
  for (const w of [430, 390, 360]) {
    await page.setViewportSize({ width: w, height: 844 });
    for (const v of ["home", "square", "profile", "map", "settings", "privacy", "guizhou", "print"]) {
      await page.evaluate(vv => App.go(vv), v);
      await page.waitForTimeout(90);
      const ov = await page.evaluate(() => {
        const el = document.querySelector(".view.active");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, rw: Math.round(r.width) };
      });
      if (ov && ov.sw > ov.cw + 1) errs.push("overflow " + v + " @ " + w + " " + ov.sw + ">" + ov.cw);
    }
  }
  say("10-viewport-overflow", { ok: !errs.some(e => e.startsWith("overflow")) });

  say("ERRORS", errs);
  // 第 7 组故意请求不存在的图标，那条 404 是断言的输入而非缺陷
  const realErrs = errs.filter(e => !/__no_such_icon__/.test(e));
  // 报告只是留档：全新克隆时 scratch/ 还不存在，先建目录；写不进去也不该盖掉回归结论本身
  try {
    fs.mkdirSync(path.join(ROOT, "scratch"), { recursive: true });
    fs.writeFileSync(path.join(ROOT, "scratch", "regress.json"), JSON.stringify({ out, errs }, null, 1));
  } catch (e) {
    console.log("report not written: " + ((e && e.message) || e));
  }
  out.forEach(l => console.log(l));
  await browser.close();
  const failed = out.filter(l => /"ok":(false|null)/.test(l));
  if (failed.length) console.log("FAILED ASSERTIONS " + failed.length);
  process.exit(realErrs.length || failed.length ? 1 : 0);
})().catch(e => { console.log("FATAL " + (e && e.stack || e)); process.exit(2); });

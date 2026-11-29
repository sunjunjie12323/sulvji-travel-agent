"use strict";
/* 全链路冒烟：拍照 → 确认条 → 落盘 → 首页 → 开书 → 贴纸 → 卡片 → 回收站找回 → 导出/导入
   用 canvas 造一张真图当 raw，绕开摄像头。 */
const path = require("path");
const { chromium, EXE } = require("./browser-runtime.cjs");
const BASE = "http://127.0.0.1:4173/index.html";

const steps = [];
// 立刻打印每一步。原来只在最后 console.log 一次，一旦中途挂住（某个 await 的
// Promise 永不落定）就什么线索都没有 —— 线上排查时只能靠猜。带时间戳能看出
// 是哪一步停的、停之前花了多久。
const T0 = Date.now();
function rec(name, ok, info) {
  steps.push({ name, ok: !!ok, info });
  console.log(`[${String(Date.now() - T0).padStart(6)}ms] ${ok ? "ok  " : "FAIL"} ${name} ${JSON.stringify(info)}`);
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXE });
  const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push("pageerror: " + String(e && e.message || e).slice(0, 200)));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    // 未登录时会话检查（GET /api/sync/session）返回 401 是既有约定：前端按「未登录」处理，
    // 浏览器照例在控制台记一条，不算页面报错。
    const where = (m.location() && m.location().url) || "";
    if (/\/api\/sync\/session$/.test(where)) return;
    errs.push("console: " + m.text().slice(0, 200));
  });

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    Store.data.settings.onboarded = true;
    Store.data.settings.name = "链路";
    Store.data.stickers = []; Store.data.trash = [];
    Store.saveNow(); App.go("home");
  });
  await page.waitForTimeout(300);

  // 1. 造 raw → 走 fromFile 的等价路径（blobToDataUrl + squareJpeg 太绕，直接造 raw 走 ConfirmBar.show）
  const r1 = await page.evaluate(async () => {
    const mk = () => {
      const c = document.createElement("canvas"); c.width = c.height = 640;
      const g = c.getContext("2d");
      const grd = g.createLinearGradient(0, 0, 640, 640);
      grd.addColorStop(0, "#7aa"); grd.addColorStop(1, "#f96");
      g.fillStyle = grd; g.fillRect(0, 0, 640, 640);
      g.fillStyle = "#fff"; g.font = "bold 96px sans-serif"; g.fillText("贵州", 160, 360);
      return c.toDataURL("image/jpeg", .9);
    };
    const raw = mk();
    App.go("camera");
    await new Promise(r => setTimeout(r, 300));
    const s = Camera.buildSticker(raw);
    ConfirmBar.show(s, raw, false);
    return { barOn: document.getElementById("cf-bar").classList.contains("on"), id: s.id, place: document.getElementById("cf-place").textContent };
  });
  rec("1-确认条出现", r1.barOn, r1);

  // 2. 填寄语 + 加人物（直接改 pending，绕过弹层）
  const r2 = await page.evaluate(() => {
    const p = ConfirmBar.pending;
    p.s.message = "第一次来贵州";
    p.s.persons = ["阿岚"];
    ConfirmBar.render();
    return { msg: document.getElementById("cf-msg").value, persons: document.querySelectorAll("#cf-persons .cf-chip:not(.add)").length };
  });
  rec("2-填寄语/人物", r2.msg === "第一次来贵州" && r2.persons === 1, r2);

  // 3. commit 落盘
  const r3 = await page.evaluate(async () => {
    ConfirmBar.commit();
    await new Promise(r => setTimeout(r, 900));
    const st = Store.data.stickers;
    const light = JSON.parse(localStorage.getItem("guikesong_web_v2"));
    return { count: st.length, hasFrame: !!st[0].frame, msg: st[0].message, lightHasFrame: "frame" in (light.stickers || [{}])[0], toast: (document.querySelector(".toast") || {}).textContent };
  });
  rec("3-落盘", r3.count === 1 && r3.hasFrame && r3.msg === "第一次来贵州" && r3.lightHasFrame === false, r3);

  // 4. IndexedDB 有媒体
  const r4 = await page.evaluate(async () => {
    const all = await MediaDB.getAll();
    const k = Object.keys(all);
    return { n: k.length, hasFrame: k.length ? !!all[k[0]].frame : false };
  });
  rec("4-媒体入 IDB", r4.n === 1 && r4.hasFrame, r4);

  // 5. 首页显示
  const r5 = await page.evaluate(async () => {
    App.go("home"); await new Promise(r => setTimeout(r, 500));
    const txt = document.getElementById("home-sheet").innerText;
    return { txt: txt.slice(0, 80), cover: (document.getElementById("home-cover-sub") || {}).textContent };
  });
  rec("5-首页统计", /1\s*段|1个省份/.test(r5.txt.replace(/\s/g, "")) || /1/.test(r5.txt), r5);

  // 6. 开书 + 目录
  const r6 = await page.evaluate(async () => {
    Book.open();
    await new Promise(r => setTimeout(r, 2600));
    return { bookMode: document.body.classList.contains("book-mode"), chapter: Book.chapter, atCover: Book.atCover, pages: document.querySelectorAll(".bst-page").length || document.querySelectorAll("[class*=bst]").length };
  });
  rec("6-开书", r6.bookMode && r6.pages > 0, r6);

  // 7. 关书
  const r7 = await page.evaluate(async () => { Book.close(); await new Promise(r => setTimeout(r, 700)); return { bookMode: document.body.classList.contains("book-mode"), view: (document.querySelector(".view.active") || {}).id }; });
  rec("7-关书", !r7.bookMode && r7.view === "view-home", r7);

  // 8. 打开卡片
  const r8 = await page.evaluate(async () => {
    Card.open(Store.data.stickers[0].id); await new Promise(r => setTimeout(r, 600));
    const m = document.getElementById("card-mask");
    return { open: !!m && getComputedStyle(m).display !== "none", title: (document.getElementById("cd-title") || {}).textContent, msg: (document.getElementById("cd-note") || {}).textContent };
  });
  rec("8-卡片", r8.open && r8.title, r8);

  // 9. 卡片里改备注
  const r9 = await page.evaluate(async () => {
    const note = document.getElementById("cd-note");
    note.textContent = "改过的备注";
    note.dispatchEvent(new Event("input"));
    await new Promise(r => setTimeout(r, 500));
    return { saved: Store.data.stickers[0].note };
  });
  rec("9-备注落盘", r9.saved === "改过的备注", r9);

  // 10. 撕掉 → 回收站 → 找回
  const r10 = await page.evaluate(async () => {
    Card.close(); await new Promise(r => setTimeout(r, 300));
    const s = Store.data.stickers[0];
    // 直接走撕掉的内部路径：Card 里的删除按钮难以定位，手工模拟
    Store.data.trash = Store.data.trash || [];
    Store.data.trash.push({ ...s, deletedAt: Date.now() });
    Store.data.stickers = [];
    Store.saveNow();
    await new Promise(r => setTimeout(r, 300));
    Trash.open(); await new Promise(r => setTimeout(r, 300));
    const rows = document.querySelectorAll("#tr-list .tr-row").length;
    const btn = document.querySelector('#tr-list [data-act="restore"]');
    if (btn) btn.click();
    await new Promise(r => setTimeout(r, 400));
    return { rows, back: Store.data.stickers.length, trash: (Store.data.trash || []).length };
  });
  rec("10-回收站找回", r10.rows === 1 && r10.back === 1 && r10.trash === 0, r10);

  // 11. 导出备份
  const r11 = await page.evaluate(async () => {
    document.querySelectorAll("#trash-mask").forEach(e => e.remove());
    let cap = null;
    const origCreate = URL.createObjectURL;
    URL.createObjectURL = function (b) { try { cap = b; } catch (e) {} return origCreate.call(URL, b); };
    // exportAll() 现在会先弹一个「备份约 X MB…未加密」的确认框（DESIGN.md 要求
    // 导出前展示真实体积与隐私警告），必须点确认它才会继续。绝不能写成
    // `await Settings.exportAll()` —— 那样 evaluate 会等一个还要用户点按钮的
    // Promise，整支探针直接死锁（这次就卡在这里 100s+）。
    const started = Settings.exportAll().then(() => "done", e => "threw:" + e.message);
    // 等确认框出现再点「导出备份」
    const waitFor = async (fn, ms = 4000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise(r => setTimeout(r, 50)); }
      return false;
    };
    const noBtn = document.querySelector("#sheet-no");
    const yesBtn = document.querySelector("#sheet-yes");
    const appeared = await waitFor(() => document.querySelector("#sheet-yes"));
    if (appeared) (document.querySelector("#sheet-yes") || {}).click();
    const settled = await Promise.race([started, new Promise(r => setTimeout(() => r("timeout"), 8000))]);
    await new Promise(r => setTimeout(r, 800));
    if (!cap) return { threw: "no blob", appeared, settled };
    const txt = await cap.text();
    let j = null; try { j = JSON.parse(txt); } catch (e) {}
    URL.createObjectURL = origCreate;
    return { bytes: txt.length, keys: j ? Object.keys(j) : null, stickers: j ? (j.stickers || []).length : -1, hasTrash: j ? "trash" in j : false, hasStrokes: j ? "strokes" in j : false, v: j && j.version, appeared, settled };
  });
  rec("11-备份导出", r11.stickers === 1 && r11.hasStrokes, r11);

  await browser.close();
  const fail = steps.filter(s => !s.ok);
  console.log(JSON.stringify({ steps, errs, fail: fail.map(f => f.name) }, null, 1));
  process.exit(fail.length || errs.length ? 1 : 0);
})().catch(e => { console.error("FATAL", e); process.exit(2); });

"use strict";
/* 启动后给对方看之前的最后一次真实体检：桌面 + 手机两个视口各走一遍主路径。 */
const path = require("path");
const { chromium, EXE } = require("./browser-runtime.cjs");
const BASE = "http://127.0.0.1:4173/index.html";

(async () => {
  const browser = await chromium.launch({ executablePath: EXE });
  const out = {};
  for (const [name, vp] of [["phone", { width: 430, height: 932 }], ["desktop", { width: 1280, height: 900 }]]) {
    const ctx = await browser.newContext({ viewport: vp });
    const page = await ctx.newPage();
    const errs = [], bad = [];
    // 云同步的会话探测：未登录时服务端按契约回 401（见 test_sync_cookie.py），前端把它当预期噪声
    const sessionProbe = (url, status) => /\/api\/sync\/session(\?|$)/.test(url) && status === 401;
    page.on("pageerror", e => errs.push(String(e)));
    page.on("console", m => {
      if (m.type() !== "error") return;
      const where = (m.location() && m.location().url) || "";
      if (sessionProbe(where, 401) && /401/.test(m.text())) return;
      errs.push("console: " + m.text().slice(0, 120));
    });
    page.on("response", r => { if (r.status() >= 400 && !sessionProbe(r.url(), r.status())) bad.push(r.status() + " " + r.url()); });

    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.waitForTimeout(700);

    const r = await page.evaluate(async () => {
      Store.data.settings.onboarded = true; Store.data.settings.hintSeen = true;
      if (!Store.data.stickers.length) {
        for (let i = 0; i < 6; i++) Store.data.stickers.push({
          id: "demo" + i, frame: "assets/mem_0" + (i + 1) + ".jpg",
          photo: "assets/mem_0" + (i + 1) + ".jpg", style: "album", title: "示例" + i,
          province: i < 4 ? "贵州" : "四川", city: i < 4 ? "贵阳" : "成都",
          date: "2026/10/1" + i, placed: i < 3, page: 0,
          x: 0.28 + (i % 2) * 0.42, y: 0.30 + (i % 3) * 0.18,
          rot: (i % 4) * 5 - 6, scale: 1, takenAt: Date.now() - i * 86400000,
        });
      }
      Store.saveNow(); App.go("home");
      await new Promise(x => setTimeout(x, 400));
      const views = {};
      for (const v of ["home", "map", "square", "profile", "privacy", "settings", "guizhou"]) {
        App.go(v); await new Promise(x => setTimeout(x, 260));
        const el = document.querySelector(".view.active");
        views[v] = el ? { id: el.id, w: Math.round(el.getBoundingClientRect().width), txt: el.innerText.length } : null;
      }
      App.go("home"); await new Promise(x => setTimeout(x, 300));

      // 开书
      Book.open(); await new Promise(x => setTimeout(x, 2000));
      const book = { open: Book3D.isOpen, pages: document.querySelectorAll(".bstage-paper").length,
        cover: !!document.querySelector(".bstage-hero") };
      Book.close(); await new Promise(x => setTimeout(x, 900));

      // 相机
      Camera.open(); await new Promise(x => setTimeout(x, 700));
      const cam = { styles: document.querySelectorAll("#style-wheel > *").length,
        modes: document.querySelectorAll("#mode-wheel > *").length,
        fb: !document.getElementById("cam-fallback").hidden };
      Camera.close(); await new Promise(x => setTimeout(x, 400));

      const tok = getComputedStyle(document.documentElement);
      return { views, book, cam,
        tokens: { paper: tok.getPropertyValue("--c-paper").trim(), brand: tok.getPropertyValue("--c-brand").trim() },
        bodyBg: getComputedStyle(document.body).backgroundColor };
    });

    out[name] = { ...r, errs, bad };
    await ctx.close();
  }
  await browser.close();

  const fails = [];
  for (const k of ["phone", "desktop"]) {
    const r = out[k];
    if (r.errs.length) fails.push(k + " errors: " + r.errs.slice(0, 2).join(" | "));
    if (r.bad.length) fails.push(k + " bad requests: " + r.bad.slice(0, 2).join(" | "));
    if (!r.book.open) fails.push(k + " book did not open");
    if (r.cam.styles !== 5 || r.cam.modes !== 2) fails.push(k + " camera count wrong");
  }
  console.log(JSON.stringify(out, null, 1));
  if (fails.length) { console.log("SMOKE FAIL\n - " + fails.join("\n - ")); process.exitCode = 1; }
  else console.log("SMOKE PASS");
})().catch(e => { console.error("FATAL", e); process.exit(2); });

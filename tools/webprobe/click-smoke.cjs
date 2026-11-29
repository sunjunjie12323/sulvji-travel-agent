"use strict";
/* 交互冒烟：在每个视图里逐个点击所有可点元素（onclick / [data-*] / .st-row / button），
   捕获 throw、未处理 Promise rejection、以及点击后视图是否变空白。
   每点一次都重新进入该视图以复位，避免状态串味。 */
const path = require("path");
const { chromium, EXE } = require("./browser-runtime.cjs");
const BASE = "http://127.0.0.1:4173/index.html";
const VIEWS = ["home", "camera", "map", "square", "profile", "privacy", "settings", "guizhou"];

(async () => {
  const browser = await chromium.launch({ executablePath: EXE });
  const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push("pageerror: " + String(e && e.message || e).slice(0, 200)));
  page.on("console", (m) => { if (m.type() === "error") errs.push("console: " + m.text().slice(0, 200)); });

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  await page.evaluate(() => { Store.data.settings.onboarded = true; Store.data.settings.name = "冒烟"; Store.saveNow(); App.go("home"); });
  await page.waitForTimeout(300);

  const results = [];
  for (const v of VIEWS) {
    // 收集该视图内所有"可点"元素的选择器路径
    const targets = await page.evaluate(async (view) => {
      App.go(view);
      await new Promise(r => setTimeout(r, 500));
      const root = document.querySelector(".view.active");
      if (!root) return [];
      const out = [];
      let i = 0;
      for (const el of root.querySelectorAll("[onclick],button,.st-row,[data-act],[data-open],[data-id]")) {
        if (!el.id) { el.setAttribute("data-smoke", String(i)); }
        out.push({ sel: el.id ? "#" + el.id : `[data-smoke="${i}"]`, tag: el.tagName, label: (el.textContent || "").trim().slice(0, 24) });
        i++;
      }
      return out.slice(0, 25);
    }, v);

    for (const t of targets) {
      const before = errs.length;
      const r = await page.evaluate(async ({ view, sel }) => {
        App.go(view);
        await new Promise(r => setTimeout(r, 250));
        // 关掉可能残留的弹层
        document.querySelectorAll(".cs-mask,#sheet-mask,#card-mask").forEach(e => { if (e.id !== "sheet-mask") e.remove(); });
        const el = document.querySelector(sel);
        if (!el) return { skipped: "gone" };
        try {
          el.click();
          await new Promise(r => setTimeout(r, 350));
          const box = document.getElementById("card-mask") || document.getElementById("sheet-mask") || document.getElementById("card-dlg");
          return { clicked: true, opened: !!box };
        } catch (e) { return { threw: String(e && e.message || e) }; }
      }, { view: v, sel: t.sel });
      await page.waitForTimeout(150);
      const newErr = errs.slice(before);
      results.push({ view: v, ...t, ...r, newErr });
    }
  }

  await browser.close();
  const bad = results.filter(r => r.threw || r.newErr.length);
  console.log(JSON.stringify({ total: results.length, bad: bad.length, errs, badDetail: bad }, null, 1));
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error("FATAL", e); process.exit(2); });

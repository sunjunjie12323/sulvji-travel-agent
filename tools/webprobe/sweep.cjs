"use strict";
/* 全视图运行时体检：逐个切换 8 个视图，收集 console error/warn、pageerror、失败请求。
   assets 静态资源请求也算。输出 JSON + 非零退出码（有 ERROR 时）。 */
const path = require("path");
const fs = require("fs");
const { chromium, EXE } = require("./browser-runtime.cjs");
const BASE = "http://127.0.0.1:4173/index.html";
const VIEWS = ["home", "camera", "map", "square", "profile", "privacy", "settings", "guizhou"];

(async () => {
  const browser = await chromium.launch({ executablePath: EXE });
  const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();

  const consoleErr = [];
  const pageErr = [];
  const badReq = [];
  // 云同步的会话探测：未登录时服务端按契约回 401（见 test_sync_cookie.py），前端把它当预期噪声。
  // 只放过这一个接口的 401，其它 4xx/5xx 与它返回别的状态码照记。
  const sessionProbe = (url, status) => /\/api\/sync\/session(\?|$)/.test(url) && status === 401;
  page.on("console", (m) => {
    const t = m.text();
    const where = (m.location() && m.location().url) || "";
    if (sessionProbe(where, 401) && /401/.test(t)) return;
    // 有些 warning 是**设计内的降级路径**，不是故障。把它们记成 ERROR 只会训练
    // 大家忽略 ERROR：
    //   - preload 相关：与本应用无关的浏览器提示；
    //   - [camera] 系列：headless 没有摄像头/麦克风，必然触发 getUserMedia 拒绝，
    //     app.js:1922 会走 fallback 到「浅色照片导入页」（DESIGN.md 明确的设计），
    //     真机上则表现为用户拒绝授权后的可恢复状态。真正该抓的是 pageerror
    //     与 4xx/5xx 请求，这两类仍在下面统计。
    //
    // 注意不要把 [media]/[album]/[backup]/[reset] 也放进来 —— 那些是真正的失败证据。
    const benign = /preload|was preloaded|\[camera\]/i.test(t);
    if (m.type() === "error") consoleErr.push(t.slice(0, 300));
    else if (m.type() === "warning" && !benign) consoleErr.push("[warn] " + t.slice(0, 300));
  });
  page.on("pageerror", (e) => pageErr.push(String(e && e.message || e).slice(0, 300)));
  page.on("response", (r) => {
    if (r.status() >= 400 && !sessionProbe(r.url(), r.status())) badReq.push(r.status() + " " + r.url().replace(BASE.replace("/index.html", ""), ""));
  });
  page.on("requestfailed", (r) => badReq.push("FAILED " + r.url().replace(BASE.replace("/index.html", ""), "")));

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(900);
  // 新开 context 是 onboarded=false，App.go() 会把所有非 home 视图打回 home（app.js:458），
  // 巡检必须先置 onboarded。注意不能改 localStorage 再 reload —— beforeunload 会回写旧内存状态。
  await page.evaluate(() => {
    Store.data.settings.onboarded = true;
    Store.data.settings.name = "巡检";
    Store.saveNow();
    App.go("home");
  });
  await page.waitForTimeout(400);

  const report = [];
  for (const v of VIEWS) {
    const before = consoleErr.length + pageErr.length + badReq.length;
    const r = await page.evaluate((view) => {
      try { App.go(view); } catch (e) { return { view, thrown: String(e && e.message || e) }; }
      return { view, active: (document.querySelector(".view.active") || {}).id || null };
    }, v);
    await page.waitForTimeout(700);
    // 交互：对每个视图点一遍所有可见按钮？（危险，会触发删除等）。这里只做滚动 + 视图内首屏渲染检查
    const dom = await page.evaluate(() => {
      const a = document.querySelector(".view.active");
      if (!a) return { empty: true };
      const txt = (a.innerText || "").trim();
      return {
        empty: false,
        textLen: txt.length,
        imgCount: a.querySelectorAll("img").length,
        brokenImg: [...a.querySelectorAll("img")].filter(i => i.complete && i.naturalWidth === 0).length,
        emptyIcon: [...a.querySelectorAll("[data-icon]")].filter(i => !i.querySelector("svg")).map(i => i.dataset.icon),
        undef: /undefined|NaN|\[object Object\]/.test(txt),
        sample: txt.slice(0, 60).replace(/\s+/g, " "),
      };
    });
    report.push({ nav: r, dom, newIssues: consoleErr.length + pageErr.length + badReq.length - before });
  }

  // 交互抽查：相机真开一次（renderStyles 只在 Camera.open() 里跑）、地图等 SVG 落盘、设置开关
  const inter = await page.evaluate(async () => {
    const out = {};
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    try {
      if (typeof Camera !== "undefined" && Camera.open) { await Camera.open(); await wait(700); }
      else { App.go("camera"); await wait(500); }
      const w = document.querySelector("#style-wheel");
      out.camThumbs = w ? w.querySelectorAll("b[data-id]").length : -1;
      out.camStyleOn = (w && w.querySelector("b.on")) ? w.querySelector("b.on").dataset.id : null;
      out.camFallback = (() => { const f = document.querySelector("#cam-fallback"); return f ? getComputedStyle(f).display + "/hidden=" + f.hidden : "missing"; })();
      const mw = document.querySelector("#mode-wheel");
      out.camModes = mw ? mw.querySelectorAll("b[data-m]").length : -1;
    } catch (e) { out.camThrow = String(e && e.message || e); }
    try {
      App.go("map"); await wait(1200);
      // 分省点亮图是 canvas（#pv-canvas，见 app.js:2907 ProvinceMap.mount），不是 SVG path
      out.mapCanvas = !!document.querySelector("#pv-canvas, canvas");
      const mc = document.querySelector("#pv-canvas") || document.querySelector("canvas");
      out.mapSize = mc ? mc.width + "x" + mc.height : "noCanvas";
      out.mapPainted = mc ? (() => { try { const d = mc.getContext("2d").getImageData(0,0,mc.width,mc.height).data; let n=0; for(let i=3;i<d.length;i+=4) if(d[i]) n++; return n + "/" + (mc.width*mc.height); } catch(e){ return "err:"+e.message; } })() : "noCanvas";
      out.mapLegend = [...document.querySelectorAll("#map-extra *")].map(e=>e.textContent.trim()).filter(Boolean).slice(0,4);
    } catch (e) { out.mapThrow = String(e && e.message || e); }
    try {
      App.go("settings"); await wait(500);
      out.settingsRows = document.querySelectorAll("#view-settings .st-row").length;
    } catch (e) { out.setThrow = String(e && e.message || e); }
    return out;
  });
  await page.waitForTimeout(600);

  await browser.close();

  const ERROR = consoleErr.length + pageErr.length + badReq.length
    + report.filter(r => r.dom.empty || r.dom.undef || (r.dom.emptyIcon || []).length || r.dom.brokenImg).length;
  console.log(JSON.stringify({ views: report, inter, consoleErr, pageErr, badReq, ERROR }, null, 1));
  process.exit(ERROR ? 1 : 0);
})().catch(e => { console.error("FATAL", e); process.exit(2); });

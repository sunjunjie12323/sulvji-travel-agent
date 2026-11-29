"use strict";
/* 动效回归：Motion API 存在性 / 快速切页最终态 / 无 .leaving 残留 / 无透明锁死 /
 * reduced-motion 下无位移且无粒子。
 * 用法：node tools/webprobe/motion-regress.cjs [tag]
 * 失败打印 MOTION-REGRESS FAIL 并退出 1。 */
const path = require("path");
const fs = require("fs");
const { chromium, EXE } = require("./browser-runtime.cjs");
const BASE = process.env.BASE || "http://127.0.0.1:4173/index.html";
const TAG = process.argv[2] || "motion";
const OUT = path.resolve(__dirname, "..", "..", "scratch", "ui-upgrade", TAG);

const SEED = () => {
  Store.data.settings.onboarded = true;
  Store.saveNow();
};

const PROBE = async () => {
  const out = {};
  out.api = typeof Motion === "object" && ["enter", "leave", "stagger", "cancel", "press", "reduced", "settle"].every(k => typeof Motion[k] === "function");
  App.go("settings");
  App.go("profile");
  App.go("home");
  await new Promise(r => setTimeout(r, 420));
  const deadline = performance.now() + 6000;
  while (window.Workspace3D?.inspect().transitioning && performance.now() < deadline) {
    await new Promise(r => setTimeout(r, 50));
  }
  out.roomStuck = !!window.Workspace3D?.inspect().transitioning;
  await new Promise(r => setTimeout(r, 350));
  out.finalView = document.querySelector(".view.active")?.id;
  out.leaving = document.querySelectorAll(".view.leaving").length;
  // 透明锁死：活动视图里宽度 > 0 但计算 opacity 为 0 的元素。
  // 排除书本舞台的内部层：合书时 .bstage-open/.bstage-book/.bstage-under/.bstage-shade/.bstage-curl
  // 本来就该是 opacity:0（开书时才显形），这是分层渲染的正常状态，不是"内容被锁死"。
  out.locked = [...document.querySelectorAll(".view.active *")].filter(e => {
    if (e.closest(".bstage")) return false;
    if (e.getAttribute("aria-hidden") === "true") return false;
    const s = getComputedStyle(e), r = e.getBoundingClientRect();
    return s.opacity === "0" && r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden";
  }).length;
  // 粒子
  out.particles = document.querySelectorAll(".particle").length;
  // 切页契约：活动视图恰好 1 个，其余不含 active
  out.activeCount = document.querySelectorAll(".view.active").length;
  // 退出后旧视图不得挡住新视图（inert 应被清掉）
  out.stuckInert = [...document.querySelectorAll(".view[inert]")].filter(v => v.classList.contains("active")).length;
  // 目标视图内不应有正在跑的位移动画（转场应已结束）
  out.running = document.getAnimations().filter(a => {
    const k = a.effect && a.effect.getKeyframes ? a.effect.getKeyframes() : [];
    return k.some(f => String(f.transform || "").includes("translate"));
  }).length;
  return out;
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const bad = [];
  const b = await chromium.launch({ executablePath: EXE });
  try {
    // ── 1) 常规模式
    const ctx = await b.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    await p.goto(BASE, { waitUntil: "networkidle" });
    await p.evaluate(SEED);
    await p.waitForTimeout(300);
    const r = await p.evaluate(PROBE);
    console.log("NORMAL " + JSON.stringify(r));
    if (!r.api) bad.push("Motion api missing");
    if (r.finalView !== "view-home") bad.push("finalView=" + r.finalView);
    if (r.leaving) bad.push("leaving=" + r.leaving);
    if (r.locked) bad.push("locked=" + r.locked);
    if (r.particles) bad.push("particles=" + r.particles);
    if (r.activeCount !== 1) bad.push("activeCount=" + r.activeCount);
    if (r.stuckInert) bad.push("stuckInert=" + r.stuckInert);
    if (r.roomStuck) bad.push("room transition did not finish");
    await ctx.close();

    // ── 2) reduced-motion
    const ctx2 = await b.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
    const p2 = await ctx2.newPage();
    await p2.goto(BASE, { waitUntil: "networkidle" });
    await p2.evaluate(SEED);
    await p2.waitForTimeout(300);
    const r2 = await p2.evaluate(PROBE);
    console.log("REDUCED " + JSON.stringify(r2));
    if (r2.finalView !== "view-home") bad.push("reduced finalView=" + r2.finalView);
    if (r2.leaving) bad.push("reduced leaving=" + r2.leaving);
    if (r2.locked) bad.push("reduced locked=" + r2.locked);
    if (r2.particles) bad.push("reduced particles=" + r2.particles);
    if (r2.running) bad.push("reduced running motion=" + r2.running);
    if (r2.roomStuck) bad.push("reduced room transition did not finish");
    await ctx2.close();
  } finally { await b.close(); }
  fs.writeFileSync(path.join(OUT, "motion.json"), JSON.stringify({ bad }, null, 2));
  if (bad.length) { console.log("MOTION-REGRESS FAIL " + JSON.stringify(bad, null, 1)); process.exit(1); }
  console.log("MOTION-REGRESS PASS");
})().catch(e => { console.error("FATAL", e && e.stack || e); process.exit(2); });

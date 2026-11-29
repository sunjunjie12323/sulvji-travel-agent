"use strict";
// 真实模型 + 飞猪的整条流程实跑：行前（听讲解 → 一句话探索 → 加进行程）→ 行中（旅伴提醒 → 抬眼看看 → 按地点讲解）→ 行后。
//
// 与 ai_travel_agent.cjs 的分工：那个把 /api/ai/** 全部换成替身，守的是前端逻辑，进日常档；
// 这个不替身 AI 接口，守的是"真跑起来到底返回了什么"，并顺手留下演示截图和实际内容。
// 需要先启动服务并配好模型密钥：
//     python tools/dev_demo.py
//     node tools/webprobe/ai_live_demo.cjs
// 截图与 report.json 写到 scratch/verify/ai-live-demo/。
//
// 结果分三种：通过、失败（产品问题）、跳过（模型通道不可用或没配密钥——不是产品问题，但讲解与
// 模型规划这几步没法验）。只有失败才让脚本以非 0 退出。
const fs = require("fs");
const path = require("path");
const { chromium, EXE } = require("./browser-runtime.cjs");

const BASE = "http://127.0.0.1:4173";
const OUT = path.join(__dirname, "..", "..", "scratch", "verify", "ai-live-demo");
const WUHAN = { latitude: 30.59, longitude: 114.3 };      // 人还在武汉，行程在杭州：行前
const XIHU = { latitude: 30.245, longitude: 120.15 };     // 人站在西湖边：行中
const SLOW = 150000;                                       // 真模型一次要十几秒到一分钟

function iso(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
const clip = (value, limit) => { const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim(); return text.length > limit ? text.slice(0, limit) + "…" : text; };
const seconds = (ms) => (ms / 1000).toFixed(1) + "s";

const steps = [];
const errors = [];
const calls = [];
let modelDown = "";   // 模型通道不可用的原因；为空表示可用

async function step(name, run) {
  const started = Date.now();
  try {
    const note = await run();
    const blocked = typeof note === "string" && note.indexOf("跳过：") === 0;
    steps.push({ name: name, ok: true, blocked: blocked, ms: Date.now() - started, note: note || "" });
    console.log("%s %s  %s%s", blocked ? "skip" : "ok  ", name, seconds(Date.now() - started), note ? "  " + clip(note, 200) : "");
  } catch (e) {
    steps.push({ name: name, ok: false, blocked: false, ms: Date.now() - started, error: String((e && e.message) || e).slice(0, 300) });
    console.log("FAIL %s  %s  %s", name, seconds(Date.now() - started), String((e && e.message) || e).slice(0, 240));
  }
}

// 截图前等页面上的过渡动画走完（一直循环的呼吸点除外），不然会拍到新旧两层页面叠在一起
async function shot(page, name) {
  await page.waitForFunction(() => !document.getAnimations
    || document.getAnimations().every((animation) => animation.playState !== "running"
      || !animation.effect || animation.effect.getTiming().iterations === Infinity), null, { timeout: 2500 }).catch(() => {});
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, name) });
}

// 等到几个选择器里任意一个出现，返回命中的那个
async function waitAny(page, selectors, timeout) {
  return Promise.race(selectors.map((selector) => page.waitForSelector(selector, { timeout: timeout }).then(() => selector)));
}

// 讲解页这一刻的状态：出错了就是 { error }，否则是页面文字
async function guideState(page) {
  return page.evaluate(() => {
    const view = document.getElementById("view-guide");
    const error = view.querySelector(".ai-error");
    return { error: error ? window.__clip(error.innerText, 120) : "", text: window.__clip(view.innerText, 260) };
  });
}

/* 模型通道挂了（上游报错、没配密钥）就记下原因；之后凡是要调模型的步骤直接跳过，不算失败也不算通过 */
async function modelStep(name, run) {
  if (!modelDown) return step(name, run);
  steps.push({ name: name, ok: true, blocked: true, ms: 0, note: "跳过：" + modelDown });
  console.log("skip %s  跳过：%s", name, modelDown);
  return undefined;
}

// 最近一次调某个接口的真实返回里的错误码与说明
function lastError(apiPrefix) {
  const call = calls.filter((c) => c.api.indexOf(apiPrefix) === 0).pop();
  const error = call && call.summary && call.summary.error;
  return error && error.code ? error : null;
}

function modelReason(error) {
  if (error.code === "ai_not_configured") return "没配模型密钥";
  if (error.code === "ai_upstream_error" || error.code === "ai_timeout") {
    return "模型服务不可用（" + (error.message || error.code) + "）";
  }
  return "";
}

/* 每次真实 AI 调用都记下：请求、状态码、耗时、返回内容的摘要 */
function record(page) {
  const sentAt = new WeakMap();
  page.on("request", (request) => {
    if (/\/api\/ai\/(?!health)/.test(request.url())) sentAt.set(request, Date.now());
  });
  page.on("response", async (response) => {
    const url = response.url();
    if (!/\/api\/ai\/(?!health)/.test(url)) return;
    const request = response.request();
    const started = sentAt.get(request) || Date.now();
    let sent = null;
    if (request.method() === "POST") { try { sent = JSON.parse(request.postData() || "null"); } catch (e) { sent = null; } }
    let data = null;
    try { data = await response.json(); } catch (e) { data = null; }
    calls.push({
      api: url.replace(/^.*\/api\/ai\//, ""),
      status: response.status(),
      ms: Date.now() - started,
      request: sent,
      summary: summarize(url, data),
    });
  });
}

function summarize(url, data) {
  const api = url.replace(/^.*\/api\/ai\//, "").split("?")[0];
  const guide = data && data.guide;
  const failure = data && data.error ? { code: data.error.code, message: data.error.message } : null;
  if (api === "guide/place" || api === "guide") {
    return {
      error: failure,
      mode: guide && guide.mode, place: guide && guide.place && guide.place.name, confidence: guide && guide.confidence,
      sections: Array.isArray(guide && guide.sections) ? guide.sections.length : 0,
      text: clip(guide && (guide.spoken || (guide.sections || []).map((s) => s.text || s.body || "").join(" ")), 700),
    };
  }
  if (api === "explore/parse") return { ok: !!(data && data.ok), by: data && data.by, form: data && data.form };
  if (api === "explore") {
    const plan = data && data.plan;
    return {
      ok: !!(data && data.ok), city: data && data.city, degraded: data && data.degraded, planner: plan && plan.planner,
      title: plan && plan.title, days: Array.isArray(plan && plan.days) ? plan.days.map((d) => (d.stops || []).map((s) => s.name).join("、")) : [],
      trains: ((data && data.trains) || []).map((t) => t.trainNo || t.trainNumber || t.departure || "").slice(0, 4),
      hotels: ((data && data.hotels) || []).length,
    };
  }
  if (api === "nearby") {
    return {
      error: failure,
      ok: !!(data && data.ok), city: data && data.city, radius: data && data.radius, degraded: data && data.degraded,
      items: ((data && data.items) || []).map((i) => i.name + "｜" + i.distanceM + "m｜" + i.direction).slice(0, 8),
    };
  }
  if (api === "search") return { ok: !!(data && data.ok), text: clip(data && data.text, 400) };
  return { ok: !!(data && data.ok), error: data && data.error };
}

async function openApp(browser, geo) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: "block", geolocation: geo, permissions: ["geolocation"] });
  // 页面里取文字用的裁剪函数：page.evaluate 里拿不到 Node 这边的 clip
  await context.addInitScript(() => {
    window.__clip = (value, limit) => {
      const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
      return text.length > limit ? text.slice(0, limit) + "…" : text;
    };
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push("pageerror: " + (e && e.message)));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const where = (m.location() && m.location().url) || "";
    if (/\/api\/sync\/session|favicon/.test(where)) return; // 未登录时会话检查的 401，属既有行为
    if (/\/api\/ai\//.test(where)) return; // 接口报错由下面的 calls 记录，这里不重复
    errors.push("console: " + String(m.text() || "").slice(0, 240) + (where ? " @" + where.slice(0, 80) : ""));
  });
  record(page);
  await page.route("**/api/sync/**", (r) => r.fulfill({ status: 401, contentType: "application/json", body: '{"ok":false}' }));
  await page.route("**/favicon.ico", (r) => r.fulfill({ status: 204 }));
  await page.goto(BASE + "/index.html", { waitUntil: "networkidle" });
  await page.evaluate(() => { Store.data.settings.onboarded = true; Store.saveNow(); });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => !!(window.AI_HEALTH && Array.isArray(AI_HEALTH.features)), null, { timeout: 20000 });
  await page.waitForTimeout(600);
  return { context: context, page: page };
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EXE });
  const started = Date.now();
  try {
    /* ---------------- 行前：人还在武汉 ---------------- */
    const before = await openApp(browser, WUHAN);
    let page = before.page;

    await step("建一条还没出发的杭州行程，首页提醒先听讲解", async () => {
      await page.evaluate((o) => {
        AIStore.addItinerary({ title: "杭州两日", city: "杭州", startDate: o.start, endDate: o.end, days: [] });
        TripCenter.renderHomeCard();
      }, { start: iso(7), end: iso(8) });
      await page.waitForSelector("#companion-row .cp-row[data-kind='preview']", { timeout: 10000 });
      await shot(page, "01-home-before.png");
      return page.evaluate(() => window.__clip(document.querySelector("#companion-row .cp-row").innerText, 80));
    });

    await modelStep("行前听目的地讲解（真模型）", async () => {
      await page.click("#companion-row .cp-act");
      await waitAny(page, ["#view-guide .guide-mode-note", "#view-guide .guide-hero", "#view-guide .ai-error"], SLOW);
      await page.waitForTimeout(1500);
      await shot(page, "02-guide-hangzhou.png");
      const shown = await guideState(page);
      if (shown.error) {
        const error = lastError("guide");
        const reason = error ? modelReason(error) : "";
        if (!reason) throw new Error("讲解页出错：" + shown.error);
        modelDown = reason;
        return "跳过：" + reason + "｜页面提示：" + shown.error;
      }
      return shown.text;
    });

    await step("探索页：一句话提问", async () => {
      await page.evaluate(() => Explore.open());
      await page.waitForSelector("#explore-body .xp-ask", { timeout: 10000 });
      await shot(page, "03-explore-ask.png");
      return page.evaluate(() => window.__clip(document.querySelector("#explore-body .xp-ask").innerText, 80));
    });

    await step("一句话 → 解析 → 飞猪探索", async () => {
      await page.fill("#explore-body #xp-ask-input", "下周六从武汉去杭州，带爸妈玩两天");
      await page.click("#explore-body #xp-ask-btn");
      const hit = await waitAny(page, ["#explore-body .xp-dock", "#explore-body .xp-advice .xa-body", "#explore-body .ai-error"], SLOW);
      await page.waitForTimeout(1200);
      await shot(page, "04-explore-result.png");
      const body = await page.evaluate(() => window.__clip(document.getElementById("explore-body").innerText, 200));
      if (hit !== "#explore-body .xp-dock") throw new Error("没排出行程，落在：" + hit + " " + body);
      const parsed = calls.filter((c) => c.api === "explore/parse").pop();
      const found = calls.filter((c) => c.api === "explore").pop();
      const form = parsed && parsed.summary.form;
      const plan = found && found.summary;
      if (!form || !form.startDate) throw new Error("一句话没解析出出发日期：" + JSON.stringify(form) + "｜" + body);
      if (form.endDate === form.startDate) throw new Error("「玩两天」没解析成两天：" + JSON.stringify(form));
      const days = plan && plan.days;
      if (!days || days.length !== 2) throw new Error("排出的不是两天：" + JSON.stringify(days) + "｜" + body);
      const gaps = (plan && plan.degraded) || [];
      if (gaps.indexOf("ai_upstream_error") >= 0 && !modelDown) modelDown = modelReason({ code: "ai_upstream_error", message: "" });
      const head = await page.evaluate(() => window.__clip((document.querySelector("#explore-body .xp-heard") || {}).innerText || "", 100));
      if (gaps.indexOf("ai_upstream_error") >= 0 && !/规则编排/.test(body)) throw new Error("模型规划失败却没说明是规则编排：" + body);
      return "解析出 " + form.startDate + " 至 " + form.endDate + "（" + parsed.summary.by + "）｜高铁 " + (plan.trains || []).length + " 趟｜酒店 " + plan.hotels + " 家｜" + head + (gaps.length ? "｜缺：" + gaps.join(",") : "");
    });

    await step("加入行程，打开这条行程的计划", async () => {
      await page.evaluate(() => Explore.addPlan());
      await page.waitForFunction(() => document.getElementById("trip-body") && document.getElementById("trip-body").dataset.view === "detail", null, { timeout: 15000 });
      await page.evaluate(() => TripCenter.setTab("plan"));
      await page.waitForTimeout(800);
      await shot(page, "05-trip-plan.png");
      return page.evaluate(() => window.__clip(document.getElementById("trip-body").innerText, 160));
    });

    await step("行程面板的「抬眼看看」是去第一站踩点（真飞猪）", async () => {
      await page.evaluate(() => { TripCenter.setTab("today"); });
      await page.waitForTimeout(500);
      const has = await page.evaluate(() => Array.from(document.querySelectorAll(".trip-today-panel .tt-cta .btn")).some((b) => /抬眼看看/.test(b.textContent)));
      if (!has) throw new Error("行程面板没有「抬眼看看」：行程里没有带坐标的站点");
      await page.evaluate(() => { Array.from(document.querySelectorAll(".trip-today-panel .tt-cta .btn")).find((b) => /抬眼看看/.test(b.textContent)).click(); });
      await waitAny(page, ["#view-nearby .nb-item", "#view-nearby .nb-empty", "#view-nearby .ai-error"], SLOW);
      await page.waitForTimeout(800);
      await shot(page, "06-nearby-preview.png");
      const text = await page.evaluate(() => window.__clip(document.querySelector("#view-nearby .nb-here").innerText + "｜" + ((document.querySelector("#view-nearby .nb-list") || {}).innerText || ""), 200));
      if (!/浙江|杭州/.test(text)) throw new Error("附近页没围着杭州的站点找：" + text);
      return text;
    });
    await before.context.close();

    /* ---------------- 行中：人站在西湖边 ---------------- */
    const during = await openApp(browser, XIHU);
    page = during.page;

    await step("旅伴提醒：下一站在哪、多远、几点前出发", async () => {
      const today = iso(0);
      await page.evaluate((d) => {
        AIStore.addItinerary({ title: "杭州两日", city: "杭州", startDate: d, endDate: d, days: [{ date: d, theme: "西湖", stops: [
          { time: "10:00", name: "浙江省博物馆孤山馆区", lat: 30.2525, lng: 120.1404, note: "先看镇馆之宝" },
          { time: "14:00", name: "断桥残雪", lat: 30.259, lng: 120.1505 },
          { time: "16:30", name: "雷峰塔", lat: 30.231, lng: 120.149 },
        ] }] });
        TripCenter.renderHomeCard();
      }, today);
      await page.waitForSelector("#companion-row .cp-row[data-kind]", { timeout: 10000 });
      /* 行程是本次会话里才加的：按约定不偷偷定位，这一行先请用户点「定位」，点了才算 */
      const kind = () => page.evaluate(() => (document.querySelector("#companion-row .cp-row") || {}).getAttribute("data-kind") || "");
      if ((await kind()) === "ask") {
        await shot(page, "07a-home-ongoing-ask.png");
        await page.click("#companion-row .cp-act");
      }
      await page.waitForFunction(() => /^(next|leave|arrive|far|time)$/.test((document.querySelector("#companion-row .cp-row") || {}).getAttribute("data-kind") || ""), null, { timeout: 20000 });
      await shot(page, "07-home-ongoing.png");
      const text = await page.evaluate(() => window.__clip(document.querySelector("#companion-row .cp-row").innerText, 100));
      if (!/浙江省博物馆孤山馆区/.test(text)) throw new Error("旅伴提醒没指向下一站：" + text);
      /* 两公里以内说「步行约」，更远说「车程约」 */
      const how = /(\d+(?:\.\d+)?) (米|公里) · (步行约|车程约)/.exec(text);
      if (!how) throw new Error("提醒里没写清距离和走法：" + text);
      const meters = Number(how[1]) * (how[2] === "公里" ? 1000 : 1);
      if ((meters <= 2000) !== (how[3] === "步行约")) throw new Error("步行与车程的说法对不上距离：" + text);
      return (await kind()) + "｜" + text;
    });

    await step("抬眼看看：不传城市，按坐标认出杭州再查飞猪", async () => {
      await page.click(".home-eye");
      await waitAny(page, ["#view-nearby .nb-item", "#view-nearby .nb-empty", "#view-nearby .ai-error"], SLOW);
      await page.waitForTimeout(800);
      await shot(page, "08-nearby-onsite.png");
      const text = await page.evaluate(() => window.__clip(document.querySelector("#view-nearby .nb-here").innerText + "｜" + ((document.querySelector("#view-nearby .nb-list") || {}).innerText || ""), 220));
      if (!/杭州/.test(text)) throw new Error("附近页没认出杭州：" + text);
      return text;
    });

    await modelStep("附近的地标直接听讲解（真模型）", async () => {
      await page.click("#view-nearby .nb-item .nb-act-main");
      await waitAny(page, ["#view-guide .guide-mode-note", "#view-guide .ai-error"], SLOW);
      await page.waitForTimeout(1500);
      await shot(page, "09-guide-place.png");
      const shown = await guideState(page);
      if (shown.error) {
        const error = lastError("guide");
        const reason = error ? modelReason(error) : "";
        if (!reason) throw new Error("讲解页出错：" + shown.error);
        modelDown = reason;
        return "跳过：" + reason + "｜页面提示：" + shown.error;
      }
      return shown.text;
    });

    await step("行后：回到首页打开手账", async () => {
      await page.evaluate(() => App.go("home"));
      await page.waitForTimeout(500);
      const opened = await page.evaluate(() => {
        const button = Array.from(document.querySelectorAll(".home-sheet button, .home-sheet .btn, #view-home button")).find((b) => /打开手账/.test(b.textContent));
        if (!button) return false;
        button.click();
        return true;
      });
      await page.waitForTimeout(1500);
      await shot(page, "10-journal.png");
      return opened ? "已点「打开手账」" : "首页没有「打开手账」按钮";
    });
    await during.context.close();
  } finally {
    await browser.close();
  }

  const failed = steps.filter((s) => !s.ok);
  const skipped = steps.filter((s) => s.ok && s.blocked);
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify({
    ranAt: new Date().toISOString(), modelDown: modelDown, totalMs: Date.now() - started,
    steps: steps, calls: calls, errors: errors,
  }, null, 2), "utf8");
  console.log("\n真实 AI 调用 %d 次：%s", calls.length, calls.map((c) => c.api + " " + c.status + " " + c.ms + "ms").join("；"));
  if (errors.length) console.log("页面报错 %d 条：%s", errors.length, errors.slice(0, 3).join(" | "));
  if (modelDown) console.log("\n模型通道不可用：%s —— 需要调模型的 %d 步已跳过，恢复后重跑即可补齐讲解与模型规划的验证和截图。", modelDown, skipped.length);
  const done = steps.length - skipped.length;
  console.log("\nAI-LIVE-DEMO %s %d/%d", failed.length ? "FAIL" : "PASS", done - failed.length, done);
  process.exit(failed.length ? 1 : 0);
})();

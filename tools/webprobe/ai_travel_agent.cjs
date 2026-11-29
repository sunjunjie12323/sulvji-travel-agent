"use strict";
// AI-TRAVEL-AGENT：飞猪 AI 旅行创新大赛新增链路的浏览器回归。
//
// 行前（一句话问它 → 探索 → 高铁 → 站点讲解 → 加进行程）
// 行中（抬眼看看 / 按地点讲解 / 行中旅伴；现场、人还没到、定位被拒、认不出城市四种位置状态）
// 讲解员（按你来讲：语言 / 侧重 / 详略；建议追问；追问里的史实与来源；语音提问）
// 数据（城市坐标表逐座落进所属省界）
// 兼容（旧版服务端没有 features 时，新入口全部不显示）
//
// - /api/ai/* 全部用替身：不触网、不依赖模型；后端契约由 tools/test_travel_agent.py 守
// - 定位用浏览器模拟坐标，不动真实位置
// - 截图落在 scratch/verify/ai-travel-agent/
// 通过时打印 AI-TRAVEL-AGENT PASS。
const fs = require("fs");
const path = require("path");
const { chromium, EXE } = require("./browser-runtime.cjs");

const BASE = "http://127.0.0.1:4173";
const OUT = path.join(__dirname, "..", "..", "scratch", "verify", "ai-travel-agent");
const FEATURES = ["guide.frames", "guide.place", "guide.profile", "explore.trains", "explore.parse", "search", "nearby"];
// 与服务端 /api/ai/health 的 guideProfile 同形；具体取值由 tools/test_ai_service.py 守
const GUIDE_PROFILE = {
  langs: [["zh", "简体中文"], ["en", "English"], ["ja", "日本語"], ["ko", "한국어"]],
  focus: ["建筑", "历史", "艺术", "传说故事", "亲子", "美食"],
  depth: [["", "适中"], ["brief", "速览"], ["full", "细讲"]],
};
const DIRS = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];
const HANGZHOU = { latitude: 30.255, longitude: 120.145 }; // 西湖白堤一带，算"到了现场"
const WUHAN = { latitude: 30.59, longitude: 114.3 };       // 人还在武汉，离第一站七百多公里
const QINGHAI = { latitude: 36.0, longitude: 95.0 };       // 柴达木：谁的城市中心都不挨着

const checks = [];
const errors = [];

function check(name, ok, detail) {
  checks.push({ name: name, ok: !!ok });
  console.log((ok ? "  ok   " : "  FAIL ") + name + (ok ? "" : "  -> " + JSON.stringify(detail)));
}

function pad(n) { return (n < 10 ? "0" : "") + n; }
function iso(offset) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}
// 截图前等页面上的过渡动画走完（一直循环的呼吸点、骨架屏除外），不然会拍到新旧两层页面叠在一起的半透明状态
async function shot(page, name) {
  await page.waitForFunction(() => !document.getAnimations
    || document.getAnimations().every((animation) => animation.playState !== "running"
      || !animation.effect || animation.effect.getTiming().iterations === Infinity), null, { timeout: 2500 }).catch(() => {});
  await page.waitForTimeout(250);
  return page.screenshot({ path: path.join(OUT, name) });
}
function last(t, tail) {
  for (let i = t.calls.length - 1; i >= 0; i--) if (t.calls[i].tail === tail) return t.calls[i];
  return { tail: tail, body: null };
}
function meters(lat1, lng1, lat2, lng2) {
  const rad = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * rad / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lng2 - lng1) * rad / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(a)));
}
function bearing(lat1, lng1, lat2, lng2) {
  const rad = Math.PI / 180;
  const y = Math.sin((lng2 - lng1) * rad) * Math.cos(lat2 * rad);
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos((lng2 - lng1) * rad);
  return (Math.round(Math.atan2(y, x) / rad) + 360) % 360;
}

// ---------------------------------------------------------------- 替身数据

const POIS = [
  ["p-museum", "浙江省博物馆孤山馆区", 30.2525, 120.1404, "博物馆"],
  ["p-bridge", "断桥残雪", 30.259, 120.1505, "景点"],
  ["p-moon", "平湖秋月", 30.2535, 120.1435, "景点"],
  ["p-lotus", "曲院风荷", 30.247, 120.13, "景点"],
  ["p-causeway", "苏堤春晓", 30.24, 120.135, "景点"],
  ["p-pagoda", "雷峰塔", 30.231, 120.149, "景点"],
  ["p-lingyin", "灵隐寺", 30.241, 120.099, "寺庙"],
  ["p-xixi", "西溪湿地", 30.27, 120.06, "公园"],
  ["p-lake", "千岛湖", 29.6, 118.95, "景点"],
];

// 替身只认两座城市，够用；真正的坐标表（225 座）与"60 公里内才算"由 tools/test_travel_agent.py 守
const CITY_POINTS = [["杭州", 30.27, 120.16], ["武汉", 30.593, 114.305]];

function nearbyReply(body, forcedCity) {
  const lat = Number(body.lat), lng = Number(body.lng), radius = Number(body.radius) || 3000;
  // 与服务端一致：没带城市就按坐标认，认不出才算 nearby:no-city
  let city = body.city || "";
  if (!city) {
    const hit = CITY_POINTS.find((c) => meters(lat, lng, c[1], c[2]) < 60000);
    city = hit ? hit[0] : "";
  }
  if (!city) {
    return { ok: true, city: "", items: [], far: [], radius: radius, center: { lat: lat, lng: lng }, source: "none", degraded: ["nearby:no-city"], requestId: "r-nearby01" };
  }
  const candidates = Array.isArray(body.candidates) ? body.candidates : [];
  const taken = new Set(candidates.map((c) => c && c.name));
  const placed = POIS.filter((p) => !taken.has(p[1])).map((p) => {
    const b = bearing(lat, lng, p[2], p[3]);
    return { id: p[0], name: p[1], address: "杭州市西湖区", category: p[4], description: "示例说明", mainPic: "", rank: "1", lat: p[2], lng: p[3],
      distanceM: Math.round(meters(lat, lng, p[2], p[3])), bearing: b, direction: DIRS[Math.round(b / 45) % 8], source: "flyai" };
  }).concat(candidates.filter((c) => c && c.lat && c.lng).map((c) => Object.assign({}, c, {
    distanceM: Math.round(meters(lat, lng, c.lat, c.lng)), bearing: bearing(lat, lng, c.lat, c.lng), source: "trip",
  }))).sort((a, b) => a.distanceM - b.distanceM);
  let used = radius;
  let within = placed.filter((p) => p.distanceM <= used);
  if (within.length < 3 && used < 10000) { used = 10000; within = placed.filter((p) => p.distanceM <= used); }
  const items = within.slice(0, 12);
  return { ok: true, city: city, items: items, far: items.length ? [] : placed.slice(0, 3), radius: used, center: { lat: lat, lng: lng },
    source: candidates.length ? "mixed" : "flyai", degraded: [], requestId: "r-nearby02" };
}

const TRAINS = [
  { trainNo: "G1778", type: "高铁", depStation: "武汉站", depTime: "09:31", arrStation: "杭州东站", arrTime: "13:44", duration: "4小时13分", seatClass: "二等座", price: "3xx", transfer: "", jumpUrl: "https://m.fliggy.com/train/g1778" },
  { trainNo: "G3117", type: "高铁", depStation: "武汉站", depTime: "10:05", arrStation: "杭州东站", arrTime: "14:20", duration: "4小时15分", seatClass: "二等座", price: "3xx", transfer: "", jumpUrl: "https://m.fliggy.com/train/g3117" },
];

function exploreReply(body) {
  return {
    ok: true, city: body.city || "杭州", planner: "model",
    plan: { title: "杭州两日", summary: "围绕西湖与运河安排。", days: [
      { date: body.startDate, theme: "西湖", stops: [
        { time: "09:30", name: "浙江省博物馆孤山馆区", note: "先看镇馆之宝", lat: 30.2525, lng: 120.1404 },
        { time: "14:00", name: "断桥残雪", note: "", lat: 30.259, lng: 120.1505 },
        { time: "16:30", name: "<script>window.__xss=1</script>", note: "", lat: 30.2535, lng: 120.1435 },
      ] },
      { date: body.endDate, theme: "运河", stops: [{ time: "10:00", name: "拱宸桥", note: "" }] },
    ] },
    flights: [], hotels: [{ id: "h1", name: "西湖边的家", address: "北山街", price: "¥520", jumpUrl: "https://m.fliggy.com/hotel/h1" }],
    pois: [], trains: body.origin ? TRAINS.slice() : [], degraded: [], requestId: "r-explore1",
  };
}

const XSS_STOP = "<script>window.__xss=1</script>";
const ADVICE_MD = [
  "## 住哪儿",
  "",
  "**西湖边**最方便：",
  "",
  "- 断桥、孤山步行可达",
  "- 地铁 1 号线直达",
  "",
  "[看西湖边的酒店](https://m.fliggy.com/hotel)",
  "",
  "[x](javascript:alert(1))",
  "",
  "<img src=x onerror=alert(1)>",
  "",
  "[不安全链接](http://insecure.example/a)",
  "",
  "![风景](https://pic.example/a.jpg)",
].join("\n");

/* 与服务端一致：按请求里的口径原样返回 lang / focus / depth。换语言时正文也跟着换，
   好让探针看出「确实重新讲了」，而不是只把按钮点亮 */
function placeGuide(name, body) {
  const lang = (body && body.lang) || "zh";
  return {
    title: name, mode: "place",
    place: { name: name, city: "杭州", province: "浙江", country: "中国" },
    summary: "西湖十景之一，纵贯西湖南北。",
    confidence: 0.82,
    facts: [{ text: "北宋元祐年间疏浚西湖时堆筑而成。", source: { name: "官方文旅", url: "https://lvyou.example/causeway" } }],
    legends: [],
    versions: { child: "给孩子讲的版本。", pro: lang === "zh" ? "专业版正文。" : "Body in " + lang + ".", story: "故事版正文。" },
    questions: lang === "zh" ? ["为什么叫苏堤？", "走了多久？", "晚上亮灯吗？"] : ["Why is it called the Causeway?"],
    spoken: "你眼前就是苏堤。",
    lang: lang, focus: (body && body.focus) || "", depth: (body && body.depth) || "",
  };
}
const PHOTO_GUIDE = Object.assign({}, placeGuide("断桥", null), {
  mode: "photo", place: { name: "断桥残雪", city: "杭州", province: "浙江", country: "中国" },
});
const FOLLOWUP_REPLY = {
  ok: true, requestId: "r-follow01",
  answer: "因北宋诗人苏东坡主持修筑而得名。",
  facts: [{ text: "元祐五年疏浚西湖，堆泥筑堤。", source: { name: "官方文旅", url: "https://lvyou.example/causeway" } }],
  legends: [{ text: "民间说这条堤是苏东坡用笤帚一夜扫出来的。", source: { name: "未标注", url: "" } }],
  sources: [],
};

const WEATHER = (() => {
  const days = [];
  for (let i = 0; i < 7; i++) days.push(iso(i));
  return { daily: { time: days, weather_code: days.map(() => 1), temperature_2m_max: days.map(() => 18), temperature_2m_min: days.map(() => 8) } };
})();
const GEOCODE = JSON.stringify({ results: [{ id: 1, name: "杭州", latitude: 30.27, longitude: 120.16, country: "中国", admin1: "浙江" }] });

async function installApi(page, t, o) {
  await page.route("**/api/ai/**", async (route) => {
    const request = route.request();
    const tail = new URL(request.url()).pathname.replace(/^\/api\/ai\//, "");
    let body = null;
    if (request.method() === "POST") { try { body = JSON.parse(request.postData() || "null"); } catch (e) { body = null; } }
    t.calls.push({ tail: tail, body: body });
    const send = (status, json) => route.fulfill({ status: status, contentType: "application/json; charset=utf-8", body: JSON.stringify(json) });
    if (tail === "health") return send(200, o.health);
    if (tail === "explore/parse") return send(200, o.parse ? o.parse(body) : { ok: true, form: null, by: "rule", requestId: "r-parse001" });
    if (tail === "explore") return send(200, exploreReply(body));
    if (tail === "search") return send(200, { ok: true, text: ADVICE_MD, query: body.query, requestId: "r-search01" });
    if (tail === "nearby") return send(200, o.nearby ? o.nearby(body) : nearbyReply(body));
    if (tail === "guide/place") {
      if (o.placeError) return send(o.placeError.status, { ok: false, error: o.placeError.error, requestId: "r-placeerr" });
      return send(200, { ok: true, guide: placeGuide(String((body && body.name) || "").slice(0, 40), body), requestId: "r-place001" });
    }
    if (tail === "guide") return send(200, { ok: true, guide: PHOTO_GUIDE, requestId: "r-guide001" });
    if (tail === "guide/followup") return send(200, FOLLOWUP_REPLY);
    return send(404, { ok: false, error: { code: "not_found", message: "AI 接口不存在" }, requestId: "r-unknown1" });
  });
}

/* 以「回来再用」的身份打开：已做过引导、停在首页，等能力信息到位。
   这一步专门盯住"能力比首屏晚到"的时序：首页入口必须在不开别页的情况下自己出现。 */
async function openApp(browser, o) {
  const options = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: "block" };
  if (o.geo) { options.geolocation = o.geo; options.permissions = ["geolocation"]; }
  const context = await browser.newContext(options);
  // 场景需要在页面脚本之前动浏览器环境时用（例如把语音识别接口拿掉，看入口是否跟着消失）
  if (o.init) await context.addInitScript(o.init);
  const page = await context.newPage();
  const t = { calls: [] };
  page.on("pageerror", (e) => errors.push("pageerror: " + (e && e.message)));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const where = (m.location() && m.location().url) || "";
    if (/\/api\/sync\/session|favicon/.test(where)) return; // 未登录时会话检查的 401，属既有行为
    // 场景自己安排的失败（例如故意让按地点讲解返回 404）不算页面报错
    if (o.quiet && o.quiet.test(where)) return;
    errors.push("console: " + String(m.text() || "").slice(0, 240) + (where ? " @" + where.slice(0, 80) : ""));
  });
  await installApi(page, t, o);
  await page.route("**/api/sync/**", (r) => r.fulfill({ status: 401, contentType: "application/json", body: '{"ok":false}' }));
  await page.route("**/favicon.ico", (r) => r.fulfill({ status: 204 }));
  await page.route(/open-meteo/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: /geocoding/.test(r.request().url()) ? GEOCODE : JSON.stringify(WEATHER) }));
  await page.goto(BASE + "/index.html", { waitUntil: "networkidle" });
  await page.evaluate(() => { Store.data.settings.onboarded = true; Store.saveNow(); });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction((needFeatures) => {
    const h = window.AI_HEALTH;
    return !!h && (!needFeatures || Array.isArray(h.features));
  }, !!o.features, { timeout: 20000 });
  await page.waitForTimeout(500);
  return { context: context, page: page, t: t };
}

function health(legacy) {
  return legacy
    ? { ok: true, configured: true, interests: ["博物馆", "园林", "美食"], maxInterests: 3 }
    : { ok: true, configured: true, features: FEATURES, interests: ["博物馆", "园林", "美食"], maxInterests: 3, guideProfile: GUIDE_PROFILE };
}

async function scenario(name, run) {
  console.log("\n[" + name + "]");
  try {
    await run();
  } catch (e) {
    check(name + "：脚本自身没跑完", false, String((e && e.message) || e).slice(0, 300));
    if (e && e.stack) console.log(String(e.stack).split("\n").slice(0, 4).join("\n"));
  }
}

// ---------------------------------------------------------------- 场景

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EXE });
  try {
    /* ---------- 1. 首页入口：能力到位后自己出现 ---------- */
    await scenario("首页入口", async () => {
      const { context, page } = await openApp(browser, { features: true, geo: HANGZHOU, health: health(false) });
      check("服务端声明七项新能力", await page.evaluate((f) => JSON.stringify(window.AI_HEALTH.features) === JSON.stringify(f), FEATURES));
      check("能力到位后首页直接出现「抬眼看看」，不用切页", await page.evaluate(() => document.querySelectorAll(".home-eye").length === 1 && !!document.querySelector(".home-eye").offsetParent));
      check("没有行程时首页不显示旅伴提醒", await page.evaluate(() => document.querySelectorAll("#companion-row .cp-row").length === 0));
      check("首页没有横向溢出", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await shot(page, "01-home-empty.png");
      await context.close();
    });

    /* ---------- 1b. 城市坐标表：每一座城都要落在它所属的省界里 ---------- */
    await scenario("城市坐标表", async () => {
      const { context, page } = await openApp(browser, { features: true, geo: HANGZHOU, health: health(false) });
      const rows = [];
      let label = "";
      for (const line of fs.readFileSync(path.join(__dirname, "..", "..", "web", "city_coords.py"), "utf8").split(/\r?\n/)) {
        const comment = /^\s*#\s*(\S+)\s*$/.exec(line);
        if (comment) { label = comment[1]; continue; }
        const match = /^\s*"([^"]+)": \(([-\d.]+), ([-\d.]+)\),/.exec(line);
        if (match) rows.push({ name: match[1], lat: Number(match[2]), lng: Number(match[3]), label: label });
      }
      // 省界多边形地图是另一份数据源：地理编码库按省份字段筛过，这里再独立对一遍
      const placed = await page.evaluate(async (list) => {
        const out = [];
        for (const row of list) out.push(Object.assign({}, row, { province: (await ProvinceMap.locate(row.lat, row.lng)).province }));
        return out;
      }, rows);
      const expectedOf = (row) => row.label === "直辖市" ? row.name : row.label === "港澳台" ? (row.name === "香港" || row.name === "澳门" ? row.name : "台湾") : row.label;
      const wrong = placed.filter((row) => row.province !== expectedOf(row));
      check("坐标表盖住 cities.py 里全部 225 座城", rows.length === 225, rows.length);
      check("除川滇交界的泸沽湖外，每座城都落在自己所属的省界内", wrong.length === 1 && wrong[0].name === "泸沽湖" && wrong[0].province === "四川", wrong);
      await context.close();
    });

    /* ---------- 2. 抬眼看看（人在现场，没有行程） ---------- */
    await scenario("抬眼看看·现场", async () => {
      const hostile = "<img src=x onerror=window.__xss=1>";
      const { context, page, t } = await openApp(browser, { features: true, geo: HANGZHOU, health: health(false),
        nearby: (body) => { const r = nearbyReply(body); r.items.unshift({ id: "p-xss", name: hostile, address: "", category: "", description: "", mainPic: "", rank: "", lat: 30.255, lng: 120.145, distanceM: 5, bearing: 10, direction: "北", source: "flyai" }); return r; } });
      await page.click(".home-eye");
      await page.waitForSelector("#view-nearby .nb-item", { timeout: 20000 });
      check("点「抬眼看看」进入附近页", await page.evaluate(() => App.current === "nearby" && document.getElementById("view-nearby").classList.contains("active")));
      const req = last(t, "nearby").body;
      check("以当前位置为圆心检索", !!req && Math.abs(req.lat - HANGZHOU.latitude) < 0.002 && Math.abs(req.lng - HANGZHOU.longitude) < 0.002, req);
      check("默认范围 3 公里，并带上行程候选点", !!req && req.radius === 3000 && Array.isArray(req.candidates), req);
      const rows = await page.evaluate(() => Array.from(document.querySelectorAll("#view-nearby .nb-item")).map((el) => ({
        where: el.querySelector(".nb-where b").textContent,
        name: el.querySelector("h4").textContent,
        arrow: el.querySelector(".nb-arrow") ? el.querySelector(".nb-arrow").style.transform : "",
        walk: el.querySelector(".nb-where > span:not(.nb-arrow)").textContent,
      })));
      const toM = (s) => { const m = /([\d.]+) (米|公里)$/.exec(s || ""); return m ? Number(m[1]) * (m[2] === "公里" ? 1000 : 1) : NaN; };
      check("附近地点不少于 3 处", rows.length >= 3, rows.length);
      /* 步行距离内写「步行约 N 分钟」，更远的写「车程约 N 分钟」，两小时以上换成小时 */
      const wellFormed = (r) => /^(北|东北|东|东南|南|西南|西|西北) · [\d.]+ (米|公里)$/.test(r.where) && /^(步行约 \d+ 分钟|车程约 \d+ (分钟|小时))$/.test(r.walk);
      check("每条都写清方位、距离和路程时间", rows.length > 0 && rows.every(wellFormed), rows.filter((r) => !wellFormed(r)));
      check("由近到远排列", rows.every((r, i) => i === 0 || toM(rows[i - 1].where) <= toM(r.where)), rows.map((r) => r.where));
      const museum = rows.find((r) => r.name === "浙江省博物馆孤山馆区");
      check("方位箭头按真实朝向旋转（孤山馆区在西南）", !!museum && museum.arrow === "rotate(" + bearing(HANGZHOU.latitude, HANGZHOU.longitude, 30.2525, 120.1404) + "deg)" && museum.where.indexOf("西南") === 0, museum);
      check("浏览器只认到省、没给城市时，页面用上服务端按坐标认出的城市", !req.city
        && await page.evaluate(() => /浙江/.test(document.querySelector("#view-nearby .nb-here div span").textContent) && /杭州/.test(document.querySelector("#view-nearby .nb-here div span").textContent)),
        await page.evaluate(() => document.querySelector("#view-nearby .nb-here div span").textContent));
      check("地名里的脚本只当文字显示", await page.evaluate((h) => document.querySelector("#view-nearby .nb-item h4").textContent === h && !document.querySelector("#view-nearby .nb-item img[onerror]") && window.__xss === undefined, hostile));
      check("四个范围按钮，当前为 3 公里", await page.evaluate(() => {
        const list = Array.from(document.querySelectorAll("#view-nearby .nb-radius"));
        const on = list.find((b) => b.getAttribute("aria-pressed") === "true");
        return list.length === 4 && !!on && on.textContent === "3 公里";
      }));
      check("附近页没有横向溢出", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await shot(page, "02-nearby-onsite.png");

      await page.evaluate(() => Array.from(document.querySelectorAll("#view-nearby .nb-radius")).find((b) => b.textContent === "10 公里").click());
      await page.waitForFunction(() => !!document.querySelector("#view-nearby .nb-item") && !document.querySelector("#view-nearby .nb-loading"), null, { timeout: 15000 });
      check("换范围后按新半径重新检索，并带上刚认出的城市", last(t, "nearby").body.radius === 10000 && last(t, "nearby").body.city === "杭州", last(t, "nearby").body);

      await page.click('#view-nearby .nb-act[data-act="guide"][data-i="1"]');
      await page.waitForSelector("#view-guide .guide-mode-note", { timeout: 15000 });
      const placeReq = last(t, "guide/place").body;
      check("附近的地点可以直接听讲解", await page.evaluate(() => App.current === "guide") && placeReq.name === rows[1].name, placeReq);
      check("按地点讲解：写明资料把握度与适用场景", await page.evaluate(() => {
        const conf = document.querySelector("#view-guide .guide-conf");
        const note = document.querySelector("#view-guide .guide-mode-note");
        return !!conf && /把握度/.test(conf.textContent) && !!note && /行前|现场/.test(note.textContent);
      }), await page.evaluate(() => (document.querySelector("#view-guide .guide-mode-note") || {}).textContent));
      check("讲解页的操作：朗读 / 贴进手账 / 到现场拍一张 / 看看周围", await page.evaluate(() => {
        const acts = document.querySelector("#view-guide .guide-actions");
        const text = acts.innerText.replace(/\s+/g, "");
        return !!document.getElementById("guide-speak") && /拍/.test(text) && /周围/.test(text) && !acts.querySelector('[onclick^="Guide._pick"]');
      }), await page.evaluate(() => document.querySelector("#view-guide .guide-actions").innerText));
      await shot(page, "03-guide-place.png");

      await page.evaluate(() => Nearby.open());
      await page.waitForSelector("#view-nearby .nb-item", { timeout: 15000 });
      await page.click('#view-nearby .nb-act[data-act="add"][data-i="2"]');
      check("没有行程时「加进行程」只提示，不凭空建行程", await page.evaluate(() => AIStore.listItineraries().length === 0
        && document.querySelector('#view-nearby .nb-act[data-act="add"][data-i="2"]').getAttribute("aria-pressed") === "false"));
      await context.close();
    });

    /* ---------- 3. 行前：先听讲解 → 一句话探索 → 高铁 → 加进行程 ---------- */
    await scenario("行前·一句话探索", async () => {
      const start = iso(7), end = iso(8);
      const form = { city: "杭州", startDate: start, endDate: end, origin: "武汉", maxPrice: 800, interests: ["博物馆"], notes: "带爸妈" };
      const { context, page, t } = await openApp(browser, { features: true, geo: HANGZHOU, health: health(false),
        parse: (body) => (body && body.text === "杭州住哪方便") ? { ok: true, form: null, by: "rule", requestId: "r-parse001" } : { ok: true, form: form, by: "model", requestId: "r-parse001" } });
      const tripId = await page.evaluate((s) => {
        const rec = AIStore.addItinerary({ title: "杭州待定", city: "杭州", startDate: s.start, endDate: s.end, days: [] });
        TripCenter.renderHomeCard();
        return rec.id;
      }, { start: start, end: end });

      const preview = await page.evaluate(() => { const row = document.querySelector("#companion-row .cp-row"); return row ? { kind: row.getAttribute("data-kind"), text: row.innerText } : null; });
      check("出发前首页提醒：先听目的地讲解", !!preview && preview.kind === "preview" && /出发前，先听听「杭州」的讲解/.test(preview.text) && /听讲解/.test(preview.text), preview);
      await shot(page, "04-home-upcoming.png");
      await page.click("#companion-row .cp-act");
      await page.waitForSelector("#view-guide .guide-mode-note", { timeout: 15000 });
      check("点「听讲解」按目的地开讲", last(t, "guide/place").body.name === "杭州" && await page.evaluate(() => App.current === "guide"), last(t, "guide/place").body);

      await page.evaluate((id) => { TripCenter.open(id); TripCenter.setTab("today"); }, tripId);
      await page.waitForSelector("#tc-companion .cp-row", { timeout: 10000 });
      check("行程「今天」面板：还没出发时也有行前听讲解", await page.evaluate(() => document.querySelector("#tc-companion .cp-row").getAttribute("data-kind") === "preview"));
      const eyeBtn = () => page.evaluate(() => Array.from(document.querySelectorAll(".trip-today-panel .tt-cta .btn")).some((b) => /抬眼看看/.test(b.textContent)));
      check("行程「今天」面板：还没出发、一个站点都没有时不给「抬眼看看」", (await eyeBtn()) === false);
      await shot(page, "05-trip-today-upcoming.png");

      /* 行程里有了第一站：「抬眼看看」才出现，点进去是去第一站踩点 */
      await page.evaluate((o) => {
        const trip = AIStore.getItinerary(o.id);
        trip.days = [{ date: o.date, theme: "西湖", stops: [{ name: "浙江省博物馆孤山馆区", time: "09:30", note: "先看镇馆之宝", lat: 30.2525, lng: 120.1404 }] }];
        AIStore.updateItinerary(o.id, {});
        TripCenter.open(o.id); TripCenter.setTab("today");
      }, { id: tripId, date: start });
      await page.waitForFunction(() => /浙江省博物馆孤山馆区/.test(document.querySelector(".trip-today-panel").innerText), null, { timeout: 10000 });
      check("行程「今天」面板：有了第一站就给「抬眼看看」", (await eyeBtn()) === true);
      await shot(page, "05b-trip-today-upcoming-stop.png");
      await page.evaluate(() => { const b = Array.from(document.querySelectorAll(".trip-today-panel .tt-cta .btn")).find((x) => /抬眼看看/.test(x.textContent)); b.click(); });
      await page.waitForSelector("#view-nearby .nb-head", { timeout: 15000 });
      check("从行程面板点「抬眼看看」进入附近页", await page.evaluate(() => App.current === "nearby" && document.getElementById("view-nearby").classList.contains("active")));
      await page.evaluate(() => App.go("home"));

      await page.evaluate(() => Explore.open());
      await page.waitForSelector("#explore-body .xp-ask", { timeout: 10000 });
      check("探索页顶部是一句话提问，带三个示例", await page.evaluate(() => document.querySelectorAll("#explore-body .xp-example").length === 3 && !!document.querySelector("#explore-body .xp-ask-alt")));
      await shot(page, "06-explore-ask.png");
      const said = await page.evaluate(() => document.querySelector("#explore-body .xp-example").textContent);
      await page.click("#explore-body .xp-example");
      await page.waitForSelector("#explore-body .xp-heard", { timeout: 20000 });
      check("一句话先解析再探索", last(t, "explore/parse").body.text === said && last(t, "explore").body.city === "杭州", last(t, "explore/parse").body);
      const payload = last(t, "explore").body;
      check("解析结果原样带进探索条件", payload.startDate === start && payload.endDate === end && payload.origin === "武汉" && payload.notes === "带爸妈" && (payload.interests || []).includes("博物馆"), payload);
      const heard = await page.evaluate(() => document.querySelector("#explore-body .xp-heard").textContent);
      check("结果头回显用户原话", heard.indexOf("你说：「" + said + "」") === 0 && /已按它填好条件/.test(heard), heard);
      check("探索结果里有高铁车次", await page.evaluate(() => document.querySelectorAll('#explore-body .xp-pick[data-kind="trains"]').length === 2 && /G1778/.test(document.getElementById("explore-body").innerText)));
      check("路线每个站点都能听讲解", await page.evaluate(() => document.querySelectorAll("#explore-body .xp-stop").length === document.querySelectorAll("#explore-body .xp-stop-guide").length && document.querySelectorAll("#explore-body .xp-stop-guide").length >= 3));
      check("站点名里的脚本只当文字显示", await page.evaluate((x) => !document.querySelector("#explore-body .xp-stop script") && window.__xss === undefined
        && Array.from(document.querySelectorAll("#explore-body .xp-stop span")).some((el) => el.firstChild && el.firstChild.nodeValue === x), XSS_STOP));
      check("探索结果页没有横向溢出", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await shot(page, "07-explore-ready.png");
      await page.evaluate(() => document.querySelectorAll("#explore-body .xp-stop-guide")[0].click());
      await page.waitForSelector("#view-guide .guide-mode-note", { timeout: 15000 });
      check("点路线站点的「听讲解」直接开讲", last(t, "guide/place").body.name === "浙江省博物馆孤山馆区" && await page.evaluate(() => App.current === "guide"), last(t, "guide/place").body);

      await page.evaluate(() => Explore.open());
      await page.waitForSelector("#explore-body .xp-dock", { timeout: 10000 });
      await page.evaluate(() => Explore.addPlan());
      await page.waitForTimeout(600);
      /* 「加入行程」是从探索页直接进的（不是从某条行程里点「AI 规划」），按设计另起一条行程，不动上面那条空壳 */
      const added = await page.evaluate((shellId) => {
        const list = AIStore.listItineraries();
        const trip = list.filter((r) => r && r.city === "杭州" && Array.isArray(r.days)).sort((a, b) => b.days.length - a.days.length)[0] || null;
        return trip ? { id: trip.id, title: trip.title, fresh: trip.id !== shellId, days: trip.days.length, stops: trip.days.reduce((n, d) => n + d.stops.length, 0), trains: trip.trains.length, hotels: trip.hotels.length, geo: !!(trip.days[0].stops[0].lat && trip.days[0].stops[0].lng), view: App.current } : null;
      }, tripId);
      /* 打开的是哪一条：看行程详情里显示的标题（currentTrip() 给的是"最近一趟出行"，不是当前打开的这条） */
      const opened = await page.evaluate(() => { const body = document.getElementById("trip-body"); return { view: body ? body.dataset.view : "", title: body ? body.innerText : "" }; });
      check("「加入行程」把路线、高铁、酒店写进行程（站点带坐标）", !!added && added.days === 2 && added.stops === 4 && added.trains === 2 && added.hotels === 1 && added.geo, added);
      check("加入后跳到这条行程（不动原来那条）", !!added && added.fresh && added.view === "trips" && opened.view === "detail" && opened.title.indexOf(added.title) >= 0 && opened.title.indexOf("杭州待定") < 0, Object.assign({}, opened, { title: opened.title.slice(0, 60) }));
      await page.evaluate(() => TripCenter.setTab("plan"));
      await page.waitForTimeout(300);
      check("行程「计划」里有「坐高铁」和站点讲解按钮", await page.evaluate(() => {
        const body = document.getElementById("view-trips");
        return Array.from(body.querySelectorAll(".trip-sub h3")).some((h) => h.textContent === "坐高铁") && !!body.querySelector(".trip-booking[data-kind=\"trains\"]") && !!body.querySelector(".trip-stop.has-guide .trip-stop-guide");
      }));
      await page.click('#view-trips .trip-booking[data-kind="trains"]');
      check("高铁可标记已预订", await page.evaluate(() => document.querySelector('#view-trips .trip-booking[data-kind="trains"]').textContent === "已预订" && AIStore.listItineraries().some((r) => (r.trains[0] || {}).booking && r.trains[0].booking.status === "booked")));
      await shot(page, "08-trip-plan-trains.png");

      /* 飞猪 AI 建议：没听出城市时原话转给飞猪；Markdown 安全渲染。
         结果页只有「修改条件」和「加入行程」，再问一句要先点「修改条件」回到提问 */
      await page.evaluate(() => Explore.open());
      await page.waitForSelector("#explore-body .xp-result-head", { timeout: 10000 });
      await page.click("#explore-body .xr-btn");
      await page.waitForSelector("#explore-body .xp-ask", { timeout: 10000 });
      await page.fill("#explore-body #xp-ask-input", "杭州住哪方便");
      await page.click("#explore-body #xp-ask-btn");
      await page.waitForSelector("#explore-body .xp-advice .xa-body", { timeout: 15000 });
      check("没听出目的地时，原话转给飞猪 AI 给建议", last(t, "search").body.query === "杭州住哪方便", last(t, "search").body);
      const advice = await page.evaluate(() => {
        const box = document.querySelector("#explore-body .xa-body");
        return { links: Array.from(box.querySelectorAll("a")).map((a) => a.getAttribute("href")), bold: box.querySelectorAll("b, strong").length, items: box.querySelectorAll("li").length,
          imgs: box.querySelectorAll("img").length, xss: window.__xss, rawLink: /javascript:/.test(box.textContent), text: box.textContent };
      });
      check("飞猪建议保留排版与 https 链接", advice.bold >= 1 && advice.items >= 2 && advice.links.includes("https://m.fliggy.com/hotel"), advice);
      check("飞猪建议里的脚本、非 https 链接、外链图片一律不生效", advice.imgs === 0 && advice.xss === undefined && advice.links.every((h) => /^https:\/\//.test(h)) && !advice.rawLink, advice.links);
      await shot(page, "09-explore-advice.png");
      await context.close();
    });

    /* ---------- 4. 行中旅伴（人在现场） ---------- */
    await scenario("行中旅伴·现场", async () => {
      const today = iso(0);
      const { context, page, t } = await openApp(browser, { features: true, geo: HANGZHOU, health: health(false) });
      const tripId = await page.evaluate((d) => {
        const rec = AIStore.addItinerary({ title: "杭州一日", city: "杭州", startDate: d, endDate: d, days: [{ date: d, theme: "西湖", stops: [
          { time: "23:30", name: "浙江省博物馆孤山馆区", lat: 30.2525, lng: 120.1404 },
          { time: "23:45", name: "断桥残雪", lat: 30.259, lng: 120.1505 },
        ] }] });
        TripCenter.renderHomeCard();
        return rec.id;
      }, today);
      const kind = () => page.evaluate(() => { const row = document.querySelector("#companion-row .cp-row"); return row ? { kind: row.getAttribute("data-kind"), text: row.querySelector(".cp-text").textContent, act: row.querySelector(".cp-act") ? row.querySelector(".cp-act").textContent : "" } : null; });
      let hint = await kind();
      check("还没定位时：请用户点一下「定位」，不偷偷定位", !!hint && hint.kind === "ask" && hint.act === "定位", hint);
      await page.click("#companion-row .cp-act");
      await page.waitForFunction(() => /"next"|"leave"/.test(JSON.stringify((document.querySelector("#companion-row .cp-row") || {}).getAttribute("data-kind"))), null, { timeout: 20000 });
      hint = await kind();
      const nowMin = await page.evaluate(() => new Date().getHours() * 60 + new Date().getMinutes());
      const onTime = hint && hint.kind === "next" ? /下一站「浙江省博物馆孤山馆区」在西南方向 · 520 米 · 步行约 8 分钟 · 建议 23:22 前出发/.test(hint.text)
        : !!hint && hint.kind === "leave" && nowMin >= 23 * 60 + 22 && /该出发去「浙江省博物馆孤山馆区」了 · 520 米 · 步行约 8 分钟/.test(hint.text);
      check("定位后：下一站在哪个方向、多远、走多久、几点前出发", onTime, Object.assign({ nowMin: nowMin }, hint));
      check("旅伴用的是真实定位", await page.evaluate((g) => { const p = Store.data.settings.lastPos || {}; return Math.abs(p.lat - g.latitude) < 0.002 && Math.abs(p.lng - g.longitude) < 0.002; }, HANGZHOU));
      await shot(page, "10-home-ongoing-next.png");
      await page.evaluate((id) => TripCenter.open(id), tripId);
      await page.waitForSelector("#tc-companion .cp-row", { timeout: 10000 });
      check("行程「今天」面板与首页是同一句提醒", await page.evaluate(() => (document.querySelector("#tc-companion .cp-row") || {}).getAttribute("data-kind") !== "ask" && !!document.querySelector("#tc-companion .cp-row")));
      check("面板上有下一站讲解与附近入口", await page.evaluate(() => /听「浙江省博物馆孤山馆区」讲解/.test(document.querySelector(".trip-today-panel").innerText) && /附近有什么/.test(document.querySelector(".trip-today-panel").innerText)));
      await shot(page, "11-trip-today-ongoing.png");

      await page.evaluate((id) => { const trip = AIStore.getItinerary(id); Object.assign(trip.days[0].stops[0], { lat: 30.2553, lng: 120.1454 }); AIStore.updateItinerary(id, {}); Companion.paint(); }, tripId);
      await page.waitForFunction(() => (document.querySelector("#tc-companion .cp-row") || {}).getAttribute("data-kind") === "arrive", null, { timeout: 10000 });
      hint = await kind();
      check("走到站点 150 米内：提示到了，可以直接拍", !!hint && hint.kind === "arrive" && /已经到「浙江省博物馆孤山馆区」附近了，拍一张/.test(hint.text) && hint.act === "拍一张", hint);
      await page.click("#tc-companion .cp-act");
      check("点「拍一张」进入相机", await page.evaluate(() => App.current === "camera"));
      await page.evaluate((id) => { const trip = AIStore.getItinerary(id); delete trip.days[0].stops[0].lat; delete trip.days[0].stops[0].lng; AIStore.updateItinerary(id, {}); App.go("home"); Companion.paint(); }, tripId);
      hint = await kind();
      check("站点没有坐标时只报时间，导航交给地图", !!hint && hint.kind === "time" && hint.text === "下一站「浙江省博物馆孤山馆区」 · 23:30" && hint.act === "导航", hint);
      await page.evaluate((id) => { const trip = AIStore.getItinerary(id); trip.days[0].stops.forEach((s) => { s.done = true; }); AIStore.updateItinerary(id, {}); Companion.paint(); }, tripId);
      hint = await kind();
      check("站点都走完：请他拍一张留纪念", !!hint && hint.kind === "done" && /今天的站点都走完了/.test(hint.text), hint);
      check("旅伴全程不调用 AI 接口", t.calls.every((c) => c.tail === "health"), t.calls.map((c) => c.tail));
      await context.close();
    });

    /* ---------- 5. 人还没到目的地：行前踩点 ---------- */
    await scenario("人还没到·行前踩点", async () => {
      const today = iso(0);
      const { context, page, t } = await openApp(browser, { features: true, geo: WUHAN, health: health(false) });
      const tripId = await page.evaluate((d) => {
        const rec = AIStore.addItinerary({ title: "杭州一日", city: "杭州", startDate: d, endDate: d, days: [{ date: d, theme: "西湖", stops: [
          { time: "09:30", name: "浙江省博物馆孤山馆区", lat: 30.2525, lng: 120.1404 },
          { time: "14:00", name: "断桥残雪", lat: 30.259, lng: 120.1505 },
        ] }] });
        TripCenter.renderHomeCard();
        return rec.id;
      }, today);
      await page.click("#companion-row .cp-act");
      await page.waitForFunction(() => (document.querySelector("#companion-row .cp-row") || {}).getAttribute("data-kind") === "far", null, { timeout: 20000 });
      const far = await page.evaluate(() => { const row = document.querySelector("#companion-row .cp-row"); return { text: row.innerText, act: row.querySelector(".cp-act") ? row.querySelector(".cp-act").textContent : "" }; });
      check("人离第一站很远：不报方向车程，请他先听讲解", /还没到「浙江省博物馆孤山馆区」，先听讲解熟悉一下/.test(far.text) && far.act === "听讲解", far);
      await shot(page, "12-home-not-yet.png");
      await page.click("#companion-row .cp-act");
      await page.waitForSelector("#view-guide .guide-mode-note", { timeout: 15000 });
      check("「听讲解」按第一站开讲", last(t, "guide/place").body.name === "浙江省博物馆孤山馆区", last(t, "guide/place").body);

      await page.evaluate(() => Nearby.open());
      await page.waitForSelector("#view-nearby .nb-item", { timeout: 20000 });
      const req = last(t, "nearby").body;
      check("抬眼看看改以第一站为圆心，检索目的地城市", Math.abs(req.lat - 30.2525) < 0.002 && Math.abs(req.lng - 120.1404) < 0.002 && req.city === "杭州", req);
      const head = await page.evaluate(() => ({ title: document.querySelector("#view-nearby .nb-here b").textContent, sub: document.querySelector("#view-nearby .nb-here div span").textContent, list: document.querySelector("#view-nearby .nb-sub").textContent }));
      check("页面说清这是行前踩点，不是脚下", head.title === "行前先踩点" && /你还没到第一站（离你这儿 [\d.]+ 公里），先以「浙江省博物馆孤山馆区」为圆心/.test(head.sub) && head.list === "以第一站为圆心，由近到远", head);
      await shot(page, "13-nearby-preview.png");
      const anchorRow = await page.evaluate(() => { const el = document.querySelector("#view-nearby .nb-item"); return { where: el.querySelector(".nb-where b").textContent, name: el.querySelector("h4").textContent, time: el.querySelector(".nb-where > span:not(.nb-arrow)") ? "有" : "" }; });
      check("作为圆心的第一站：写「就在这儿」，不写方位和路程时间", anchorRow.name === "浙江省博物馆孤山馆区" && anchorRow.where === "就在这儿" && !anchorRow.time, anchorRow);
      await page.click('#view-nearby .nb-act[data-act="guide"][data-i="0"]');
      await page.waitForSelector("#view-guide .guide-mode-note", { timeout: 15000 });
      check("行前踩点里听讲解，城市按目的地算", last(t, "guide/place").body.city === "杭州", last(t, "guide/place").body);
      await context.close();
    });

    /* ---------- 5b. 两条行程出发日相同：从哪条的页面点进去，就看哪条的第一站 ----------
       真实实跑里踩到过：先建了一条空行程、探索后又加了一条，两条同一天出发。「当前行程」取的是
       排在前面那条（没有站点），于是附近页退回「以你为圆心」，把几百公里外的目的地景点列在脚下。 */
    await scenario("两条行程·从哪条进就看哪条", async () => {
      const start = iso(7);
      const { context, page, t } = await openApp(browser, { features: true, geo: WUHAN, health: health(false) });
      const ids = await page.evaluate((d) => {
        const first = AIStore.addItinerary({ title: "先建的那条", city: "杭州", startDate: d, endDate: d, days: [{ date: d, theme: "", stops: [
          { time: "09:30", name: "断桥残雪", lat: 30.259, lng: 120.1505 },
        ] }] });
        const second = AIStore.addItinerary({ title: "后建的那条", city: "杭州", startDate: d, endDate: d, days: [{ date: d, theme: "", stops: [
          { time: "09:30", name: "浙江省博物馆孤山馆区", lat: 30.2525, lng: 120.1404 },
        ] }] });
        return { first: first.id, second: second.id, current: TripCenter.currentTrip().id };
      }, start);
      check("前提：两条同一天出发时「当前行程」是先建的那条", ids.current === ids.first, ids);

      const eye = () => page.evaluate(() => {
        const button = Array.from(document.querySelectorAll(".trip-today-panel .tt-cta .btn")).find((x) => /抬眼看看/.test(x.textContent));
        if (!button) return false;
        button.click();
        return true;
      });
      const headSub = () => page.evaluate(() => (document.querySelector("#view-nearby .nb-here div span") || {}).textContent || "");

      const hasEye = () => page.waitForFunction(() => Array.from(document.querySelectorAll(".trip-today-panel .tt-cta .btn")).some((x) => /抬眼看看/.test(x.textContent)), null, { timeout: 15000 });

      await page.evaluate((id) => { TripCenter.open(id); TripCenter.setTab("today"); }, ids.second);
      await hasEye();
      if (!(await eye())) throw new Error("后建那条的「今天」面板没有「抬眼看看」");
      await page.waitForSelector("#view-nearby .nb-item", { timeout: 20000 });
      const req = last(t, "nearby").body;
      check("从后建那条的页面点「抬眼看看」：以它的第一站为圆心，不是排在前面那条的", Math.abs(req.lat - 30.2525) < 0.002 && Math.abs(req.lng - 120.1404) < 0.002 && req.city === "杭州", req);
      check("页头写的是这条行程的第一站", /先以「浙江省博物馆孤山馆区」为圆心/.test(await headSub()), await headSub());
      check("不再把人没在的行程城市拼成「湖北 · 杭州」", !/湖北 · 杭州/.test(await page.evaluate(() => (document.querySelector("#view-nearby .nb-here") || {}).textContent || "")));
      await shot(page, "13b-nearby-which-trip.png");

      /* 换一条行程再进：两分钟内的旧结果不能复用 */
      const before = t.calls.filter((c) => c.tail === "nearby").length;
      await page.evaluate((id) => { Nearby.close(); TripCenter.open(id); TripCenter.setTab("today"); }, ids.first);
      await hasEye();
      if (!(await eye())) throw new Error("先建那条的「今天」面板没有「抬眼看看」");
      await page.waitForFunction(() => /先以「断桥残雪」为圆心/.test((document.querySelector("#view-nearby .nb-here div span") || {}).textContent || ""), null, { timeout: 20000 });
      const req2 = last(t, "nearby").body;
      check("换到另一条行程再进：重新检索，以另一条的第一站为圆心", t.calls.filter((c) => c.tail === "nearby").length === before + 1 && Math.abs(req2.lat - 30.259) < 0.002, req2);
      await context.close();
    });

    /* ---------- 6. 定位被拒绝 ---------- */
    await scenario("定位被拒", async () => {
      const today = iso(0);
      const denied = { features: true, health: health(false) };
      const withTrip = await openApp(browser, denied);
      await withTrip.page.evaluate((d) => {
        AIStore.addItinerary({ title: "杭州一日", city: "杭州", startDate: d, endDate: d, days: [{ date: d, theme: "西湖", stops: [{ time: "09:30", name: "浙江省博物馆孤山馆区", lat: 30.2525, lng: 120.1404 }] }] });
      }, today);
      await withTrip.page.evaluate(() => Nearby.open());
      await withTrip.page.waitForSelector("#view-nearby .nb-item", { timeout: 25000 });
      const req = last(withTrip.t, "nearby").body;
      check("没拿到定位但有行程：仍以第一站为圆心给出结果", Math.abs(req.lat - 30.2525) < 0.002 && req.city === "杭州", req);
      check("并说明没拿到定位", await withTrip.page.evaluate(() => /^没拿到定位，先以第一站「浙江省博物馆孤山馆区」为圆心/.test(document.querySelector("#view-nearby .nb-here div span").textContent)), await withTrip.page.evaluate(() => document.querySelector("#view-nearby .nb-here div span").textContent));
      await shot(withTrip.page, "14-nearby-denied-preview.png");
      await withTrip.context.close();

      const noTrip = await openApp(browser, denied);
      await noTrip.page.evaluate(() => Nearby.open());
      await noTrip.page.waitForSelector("#view-nearby .ai-error", { timeout: 25000 });
      check("没拿到定位也没有行程：如实说明原因并留「重试」", await noTrip.page.evaluate(() => /定位/.test(document.querySelector("#view-nearby .ai-error").textContent) && Array.from(document.querySelectorAll("#view-nearby .ai-error button")).some((b) => b.textContent === "重试")));
      await noTrip.context.close();
    });

    /* ---------- 7. 既没认出城市、也没有行程：请用户说一句 ---------- */
    await scenario("没认出城市", async () => {
      const { context, page, t } = await openApp(browser, { features: true, geo: QINGHAI, health: health(false) });
      await page.click(".home-eye");
      await page.waitForSelector("#nb-city-input", { timeout: 25000 });
      check("认不出城市时请用户说一句，而不是给一个空结果", await page.evaluate(() => {
        const input = document.getElementById("nb-city-input");
        const text = document.querySelector("#view-nearby .nb-empty").textContent;
        return !!input.offsetParent && /没认出这是哪座城市/.test(text) && /例如 苏州/.test(input.placeholder);
      }), await page.evaluate(() => (document.querySelector("#view-nearby .nb-empty") || {}).textContent));
      await shot(page, "14b-nearby-ask-city.png");

      const before = t.calls.filter((c) => c.tail === "nearby").length;
      await page.click("#view-nearby .nb-ask .btn");
      check("没说城市就点「看看附近」：只提示，不发空请求", t.calls.filter((c) => c.tail === "nearby").length === before
        && await page.evaluate(() => document.body.textContent.indexOf("先说说你在哪座城市") >= 0));

      await page.fill("#nb-city-input", "  苏州 ");
      await page.press("#nb-city-input", "Enter");
      await page.waitForSelector("#view-nearby .nb-item", { timeout: 15000 });
      const told = last(t, "nearby").body;
      check("说了城市就按它检索", !!told && told.city === "苏州", told);
      check("页头跟着显示用户说的城市", await page.evaluate(() => /苏州/.test(document.querySelector("#view-nearby .nb-here div span").textContent)
        && !document.getElementById("nb-city-input")), await page.evaluate(() => document.querySelector("#view-nearby .nb-here div span").textContent));
      await shot(page, "14c-nearby-told-city.png");
      await page.click("#view-nearby .nb-refresh");
      await page.waitForFunction(() => !document.querySelector("#view-nearby .nb-loading"), null, { timeout: 15000 });
      check("刷新后仍按用户说的城市检索，不会被定位结果冲掉", last(t, "nearby").body.city === "苏州", last(t, "nearby").body);
      await context.close();
    });

    /* ---------- 8. 按地点讲解失败 → 到现场拍一张；Live 多帧 ---------- */
    await scenario("讲解失败兜底·Live 多帧", async () => {
      const { context, page, t } = await openApp(browser, { features: true, geo: HANGZHOU, health: health(false), quiet: /\/api\/ai\/guide\/place$/,
        placeError: { status: 404, error: { code: "ai_place_unknown", message: "没认出这个地点" } } });
      await page.evaluate(() => Guide.openPlace({ name: "不存在的地方", city: "杭州", province: "浙江" }));
      await page.waitForSelector("#view-guide .ai-error", { timeout: 15000 });
      check("不认识的地点：给出解释和「到现场拍一张」", await page.evaluate(() => {
        const box = document.querySelector("#view-guide .ai-error");
        return /还不熟|没认出|不认识/.test(box.textContent) && !!box.querySelector('[data-fallback="shoot"]') && !box.querySelector('[data-demo="guide"]');
      }), await page.evaluate(() => document.querySelector("#view-guide .ai-error").textContent));
      await shot(page, "15-guide-place-unknown.png");
      await page.click('#view-guide .ai-error [data-fallback="shoot"]');
      check("点「到现场拍一张」进入相机", await page.evaluate(() => App.current === "camera"));

      const urls = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 900; canvas.height = 700;
        const ctx = canvas.getContext("2d");
        const out = [];
        for (let i = 0; i < 6; i++) {
          ctx.fillStyle = "hsl(" + i * 60 + ",60%,50%)";
          ctx.fillRect(0, 0, 900, 700);
          out.push(canvas.toDataURL("image/png"));
        }
        return out;
      });
      await page.evaluate((frames) => {
        // 一张 Live 照片：6 张抽帧。讲解请求里主帧之外最多再带 3 张。
        Store.data.stickers.push({
          id: "st-live", text: "", builtin: false, placed: false, photo: frames[0],
          frames: frames.map((url, i) => ({ url: url, t: i * 0.5 })), takenAt: Date.now(),
        });
        Guide.open({ image: frames[0], stickerId: "st-live", city: "杭州" });
      }, urls);
      await page.waitForSelector("#view-guide .guide-hero", { timeout: 20000 });
      const body = last(t, "guide").body;
      check("Live 照片：主帧之外再带最多三张抽帧", !!body && /^data:image\//.test(body.image) && Array.isArray(body.frames) && body.frames.length === 3 && body.frames.every((f) => /^data:image\//.test(f)), body ? { frames: body.frames && body.frames.length } : null);
      check("按地点讲解的入口不经过照片接口", t.calls.filter((c) => c.tail === "guide").length === 1);
      await context.close();
    });

    /* ---------- 8b. 讲解员：按你来讲（语言 / 侧重 / 详略）、建议追问、追问里的史实与来源、语音提问 ----------
       命题原文：根据年龄、兴趣、语言和时间讲；多语言、语音对话与连续追问；史实与传说分开、标注来源。
       年龄由儿童 / 专业 / 故事版承担，这里守另外几项的前端契约；提示词与名单由 tools/test_ai_service.py 守。 */
    await scenario("讲解员·按你来讲", async () => {
      // 把浏览器的语音识别接口换成假的：一点麦克风就「听出」一句话，好把 识别 → 追问 这条路走完
      const fakeVoice = () => {
        window.SpeechRecognition = function () {
          const self = this;
          this.stop = function () {};
          this.start = () => setTimeout(() => {
            if (self.onresult) self.onresult({ results: [[{ transcript: " 塔有多高 " }]] });
            if (self.onend) self.onend();
          }, 80);
        };
        window.webkitSpeechRecognition = window.SpeechRecognition;
      };
      const { context, page, t } = await openApp(browser, { features: true, geo: HANGZHOU, health: health(false), init: fakeVoice });
      await page.evaluate(() => Guide.openPlace({ name: "苏堤春晓", city: "杭州", province: "浙江" }));
      await page.waitForSelector("#view-guide .guide-hero", { timeout: 15000 });
      const LANGS = "#view-guide .guide-tune-row[aria-label='讲解语言'] .guide-chip";
      const PICKS = "#view-guide .guide-chip-pick";
      const pickText = () => page.evaluate((sel) => Array.from(document.querySelectorAll(sel)).map((b) => b.textContent.replace(/\s+/g, " ").trim() + "=" + b.getAttribute("aria-pressed")), PICKS);
      check("讲解放好后出现「按你来讲」：四种语言 + 侧重 + 详略", await page.evaluate((sel) => {
        const langs = Array.from(document.querySelectorAll(sel));
        return langs.map((b) => b.textContent).join("|") === "简体中文|English|日本語|한국어"
          && langs.map((b) => b.getAttribute("aria-pressed")).join("|") === "true|false|false|false";
      }, LANGS) && (await pickText()).join("|") === "侧重自动=false|详略适中=false", await pickText());
      const first = last(t, "guide/place").body;
      check("第一次讲解按默认口径请求（中文、不偏重、适中）", first.lang === "zh" && first.focus === "" && first.depth === "", first);
      check("模型给的三个「你可以接着问」显示成可点的问题", await page.evaluate(() => Array.from(document.querySelectorAll("#view-guide .guide-idea")).map((b) => b.textContent).join("|") === "为什么叫苏堤？|走了多久？|晚上亮灯吗？"));
      check("麦克风：有语音识别接口才显示", await page.evaluate(() => !!document.getElementById("guide-mic") === !!(window.SpeechRecognition || window.webkitSpeechRecognition)), await page.evaluate(() => !!document.getElementById("guide-mic")));
      check("讲解页没有横向溢出", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await shot(page, "17-guide-tune.png");

      /* 切到 English：同一条讲解按英文重新生成，讲解库不新增第二条 */
      const countBefore = await page.evaluate(() => AIStore.listGuides().length);
      await page.evaluate((sel) => Array.from(document.querySelectorAll(sel)).find((b) => b.textContent === "English").click(), LANGS);
      await page.waitForFunction((sel) => {
        const on = document.querySelector(sel + "[aria-pressed='true']");
        const body = document.querySelector("#view-guide .guide-version p");
        return on && on.textContent === "English" && !document.querySelector("#view-guide .guide-version.is-refreshing") && body && body.textContent === "Body in en.";
      }, LANGS, { timeout: 15000 });
      const english = last(t, "guide/place").body;
      check("切到 English：带着语言重新请求，正文确实换了语言", english.lang === "en" && english.name === "苏堤春晓", english);
      check("重讲覆盖同一条记录，讲解库不新增第二条", await page.evaluate((n) => {
        const list = AIStore.listGuides();
        return list.length === n && list.every((g) => g.lang === "en");
      }, countBefore), await page.evaluate(() => AIStore.listGuides().map((g) => g.lang + ":" + g.id)));
      check("换语言后建议追问也换成新语言", await page.evaluate(() => Array.from(document.querySelectorAll("#view-guide .guide-idea")).map((b) => b.textContent).join("") === "Why is it called the Causeway?"));
      await shot(page, "18-guide-english.png");

      await page.evaluate((sel) => Array.from(document.querySelectorAll(sel)).find((b) => b.textContent === "简体中文").click(), LANGS);
      await page.waitForFunction(() => {
        const body = document.querySelector("#view-guide .guide-version p");
        return body && body.textContent === "专业版正文。" && !document.querySelector("#view-guide .guide-version.is-refreshing");
      }, null, { timeout: 15000 });

      /* 侧重：弹层里选「历史」 */
      await page.evaluate((sel) => Array.from(document.querySelectorAll(sel)).find((b) => /侧重/.test(b.textContent)).click(), PICKS);
      await page.waitForSelector("#sheet-list .sheet-opt", { timeout: 5000 });
      const focusOptions = await page.evaluate(() => Array.from(document.querySelectorAll("#sheet-list .sheet-opt")).map((o) => o.dataset.v + "=" + o.innerText.replace(/\s+/g, " ").trim()));
      check("侧重可选：自动（按这个地点最值得讲的来）+ 六个方向", focusOptions.join("|") === "=自动 按这个地点最值得讲的来|建筑=建筑|历史=历史|艺术=艺术|传说故事=传说故事|亲子=亲子|美食=美食", focusOptions);
      await page.evaluate(() => Array.from(document.querySelectorAll("#sheet-list .sheet-opt")).find((o) => o.dataset.v === "历史").click());
      await page.waitForFunction(() => {
        const b = Array.from(document.querySelectorAll("#view-guide .guide-chip-pick")).find((x) => /侧重/.test(x.textContent));
        return b && b.getAttribute("aria-pressed") === "true" && !document.querySelector("#view-guide .guide-version.is-refreshing");
      }, null, { timeout: 15000 });
      const focused = last(t, "guide/place").body;
      check("选「历史」：带着侧重重新请求，按钮高亮写「历史」", focused.focus === "历史" && focused.lang === "zh" && (await pickText())[0] === "侧重历史=true", { body: focused, picks: await pickText() });

      /* 详略：弹层里选「速览」 */
      await page.evaluate((sel) => Array.from(document.querySelectorAll(sel)).find((b) => /详略/.test(b.textContent)).click(), PICKS);
      await page.waitForSelector("#sheet-list .sheet-opt", { timeout: 5000 });
      const depthOptions = await page.evaluate(() => Array.from(document.querySelectorAll("#sheet-list .sheet-opt")).map((o) => o.dataset.v + "=" + o.innerText.replace(/\s+/g, " ").trim()));
      check("详略三档：适中 / 速览 / 细讲，各自说清差别", depthOptions.join("|") === "=适中 默认篇幅|brief=速览 只讲最要紧的|full=细讲 年代、人物和细节都讲", depthOptions);
      await page.evaluate(() => Array.from(document.querySelectorAll("#sheet-list .sheet-opt")).find((o) => o.dataset.v === "brief").click());
      await page.waitForFunction(() => {
        const b = Array.from(document.querySelectorAll("#view-guide .guide-chip-pick")).find((x) => /详略/.test(x.textContent));
        return b && b.getAttribute("aria-pressed") === "true" && !document.querySelector("#view-guide .guide-version.is-refreshing");
      }, null, { timeout: 15000 });
      const brief = last(t, "guide/place").body;
      check("选「速览」：带着详略重新请求，前面选的侧重留着", brief.depth === "brief" && brief.focus === "历史" && (await pickText()).join("|") === "侧重历史=true|详略速览=true", { body: brief, picks: await pickText() });
      await shot(page, "18b-guide-tuned.png");

      /* 建议追问点一下就问；回答里的史实、传说分区并带来源 */
      await page.click("#view-guide .guide-idea");
      await page.waitForSelector("#view-guide .guide-answer", { timeout: 15000 });
      const asked = last(t, "guide/followup").body;
      check("点「你可以接着问」里的问题：原样发出，并带上当前这段讲解", !!asked && asked.question === "为什么叫苏堤？" && asked.guide.lang === "zh"
        && asked.guide.focus === "历史" && asked.guide.depth === "brief" && Array.isArray(asked.history) && asked.history.length === 0, asked ? { q: asked.question, history: asked.history } : null);
      check("追问的回答：正文 + 史实与传说分区 + 各自的来源", await page.evaluate(() => {
        const answer = document.querySelector("#view-guide .guide-answer");
        const labels = Array.from(answer.querySelectorAll(".guide-notes-label")).map((x) => x.textContent).join("|");
        const items = Array.from(answer.querySelectorAll(".guide-notes li")).map((x) => x.textContent);
        const src = Array.from(answer.querySelectorAll(".guide-src")).map((x) => x.textContent);
        return answer.querySelector("p").textContent === "因北宋诗人苏东坡主持修筑而得名。" && labels === "史实|传说"
          && items.length === 2 && /元祐五年/.test(items[0]) && /笤帚/.test(items[1])
          && src.join("|") === "官方文旅|来源待核实";
      }), await page.evaluate(() => document.querySelector("#view-guide .guide-answer").innerText));
      check("开始追问后，建议追问收起", await page.evaluate(() => document.querySelectorAll("#view-guide .guide-idea").length === 0));
      await page.fill("#guide-question", "晚上亮灯吗");
      await page.press("#guide-question", "Enter");
      await page.waitForFunction(() => document.querySelectorAll("#view-guide .guide-answer").length === 2, null, { timeout: 15000 });
      check("打字追问照常，并带上前面的一问一答", last(t, "guide/followup").body.question === "晚上亮灯吗" && last(t, "guide/followup").body.history.length === 2, last(t, "guide/followup").body);
      await shot(page, "19-guide-followup.png");

      /* 语音提问：点麦克风 → 听出的一句话直接当作追问 */
      await page.click("#guide-mic");
      await page.waitForFunction(() => document.querySelectorAll("#view-guide .guide-answer").length === 3, null, { timeout: 15000 });
      const spoken = last(t, "guide/followup").body;
      check("点麦克风说出的问题直接发出去（首尾空格去掉）", !!spoken && spoken.question === "塔有多高" && t.calls.filter((c) => c.tail === "guide/followup").length === 3, spoken ? spoken.question : null);
      check("识别结束后麦克风恢复原状", await page.evaluate(() => {
        const btn = document.getElementById("guide-mic");
        return !!btn && btn.getAttribute("aria-pressed") === "false" && !btn.classList.contains("is-listening");
      }));
      await context.close();

      /* 浏览器没有语音识别接口：不显示麦克风，点建议追问照常能问 */
      const noVoice = await openApp(browser, { features: true, geo: HANGZHOU, health: health(false),
        init: () => { try { delete window.SpeechRecognition; delete window.webkitSpeechRecognition; } catch (e) { /* 有的浏览器不让删 */ } } });
      await noVoice.page.evaluate(() => Guide.openPlace({ name: "苏堤春晓", city: "杭州", province: "浙江" }));
      await noVoice.page.waitForSelector("#view-guide .guide-hero", { timeout: 15000 });
      check("拿掉语音识别接口后：麦克风是否显示跟着接口走", await noVoice.page.evaluate(() => !!document.getElementById("guide-mic") === !!(window.SpeechRecognition || window.webkitSpeechRecognition)), await noVoice.page.evaluate(() => [!!document.getElementById("guide-mic"), !!(window.SpeechRecognition || window.webkitSpeechRecognition)]));
      await noVoice.page.click("#view-guide .guide-idea");
      await noVoice.page.waitForSelector("#view-guide .guide-answer", { timeout: 15000 });
      check("没有麦克风时，点建议追问照常能问", await noVoice.page.evaluate(() => document.querySelectorAll("#view-guide .guide-answer").length === 1));
      await noVoice.context.close();
    });

    /* ---------- 9. 旧版服务端（没有 features） ---------- */
    await scenario("旧版服务端兼容", async () => {
      const today = iso(0);
      const { context, page, t } = await openApp(browser, { features: false, geo: HANGZHOU, health: health(true) });
      await page.evaluate((d) => {
        AIStore.addItinerary({ title: "杭州一日", city: "杭州", startDate: d, endDate: d, days: [{ date: d, theme: "西湖", stops: [{ time: "09:30", name: "浙江省博物馆孤山馆区", lat: 30.2525, lng: 120.1404 }] }] });
        TripCenter.renderHomeCard();
      }, today);
      check("首页不出现「抬眼看看」", await page.evaluate(() => document.querySelectorAll(".home-eye").length === 0));
      check("不依赖服务端的行中提醒照常显示", await page.evaluate(() => document.querySelector("#companion-row .cp-row") && document.querySelector("#companion-row .cp-row").getAttribute("data-kind") === "ask"));
      await page.evaluate(() => { Nearby.open(); });
      await page.waitForTimeout(500);
      const seen = t.calls.map((c) => c.tail);
      check("旧版服务端直接打开附近页：说明未开通，不发请求", await page.evaluate(() => /未开通|还没开通|升级/.test((document.getElementById("view-nearby") || {}).textContent || "") && document.getElementById("view-nearby").classList.contains("active")) && !seen.includes("nearby"), await page.evaluate(() => ({ text: (document.getElementById("view-nearby") || {}).textContent, cls: document.getElementById("view-nearby").className })));
      await page.evaluate(() => TripCenter.open(TripCenter.currentTrip().id));
      await page.waitForSelector(".trip-today-panel", { timeout: 10000 });
      check("行程面板不出现讲解与附近入口，站点没有讲解按钮", await page.evaluate(() => document.querySelectorAll("#view-trips .tt-ai-btn, #view-trips .trip-stop-guide").length === 0
        && !Array.from(document.querySelectorAll("#view-trips .tt-cta .btn")).some((b) => /抬眼看看/.test(b.textContent))));
      await page.evaluate(() => Explore.open());
      await page.waitForSelector("#explore-body .xp-form", { timeout: 10000 });
      check("探索页没有一句话提问，仍是原来的表单", await page.evaluate(() => document.querySelectorAll("#explore-body .xp-ask, #explore-body .xp-ask-alt").length === 0 && !!document.getElementById("xp-city")));
      check("旧版服务端下没有新接口调用、没有报错", !t.calls.some((c) => /guide\/place|explore\/parse|search|nearby/.test(c.tail)), t.calls.map((c) => c.tail));
      await shot(page, "16-legacy-trips.png");
      await page.evaluate(() => Guide.openPlace({ name: "苏堤春晓", city: "杭州" }));
      await page.waitForSelector("#view-guide .guide-hero", { timeout: 15000 });
      check("旧版服务端：讲解页不出现「按你来讲」", await page.evaluate(() => document.querySelectorAll("#view-guide .guide-tune, #view-guide .guide-chip").length === 0));
      await context.close();
    });
  } finally {
    await browser.close();
  }

  const failed = checks.filter((c) => !c.ok);
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ checks: checks, errors: errors, generatedAt: new Date().toISOString() }, null, 2));
  console.log("\n" + JSON.stringify({ total: checks.length, failed: failed.map((c) => c.name), errors: errors }, null, 2));
  console.log(failed.length || errors.length ? "AI-TRAVEL-AGENT FAIL" : "AI-TRAVEL-AGENT PASS " + checks.length + "/" + checks.length);
  process.exit(failed.length || errors.length ? 1 : 0);
})().catch((e) => { console.error("FATAL", (e && e.stack) || e); process.exit(1); });

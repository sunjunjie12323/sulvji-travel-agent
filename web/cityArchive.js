/* 城市档案与重游：把同一座城市的历次到访攒在一起，回答两个问题——
   「我上次来到底去了哪、待了几天」和「这次再来，还有哪些没去过」。
   数据只读本机：贴纸聚合出的旅行（Trip.all）在建行程时写入的每日站点（AIStore）。
   推荐来自飞猪真实景点检索；模型不可用时只拿 POI 列表，不编讲解。 */
"use strict";

const CityArchive = (() => {
  let deps = null;
  const cache = { pois: {}, at: {} };

  function init(next) { deps = next; }

  function esc(value) {
    return deps && deps.escapeHtml ? deps.escapeHtml(value) : String(value == null ? "" : value);
  }

  function placeKey(name) {
    return String(name == null ? "" : name).replace(/[（(].*?[）)]/g, "").replace(/\s+/g, "").replace(/景区$|公园$|站$|步行街$|商业街$|街区$|夜市$|广场$/g, "");
  }

  function fmtDate(value) {
    if (!value) return "";
    const date = typeof value === "number" ? new Date(value) : new Date(String(value).replace(/-/g, "/"));
    if (Number.isNaN(date.getTime())) return String(value);
    return (date.getMonth() + 1) + " 月 " + date.getDate() + " 日";
  }

  /* 把两类来源摊平成「一次到访」：贴纸旅行 + 行程记录 */
  function visitsOf(city) {
    const trips = (typeof Trip !== "undefined" && Trip.all) ? Trip.all() : [];
    const plans = deps && deps.aiStore ? deps.aiStore.listItineraries() : [];
    const key = placeKey(city);
    const visits = [];
    trips.forEach((trip) => {
      const cities = trip.cities || [];
      if (!cities.some((name) => placeKey(name) === key)) return;
      const places = (trip.stickers || []).map((s) => s.place || s.title || "").filter(Boolean);
      visits.push({ at: trip.startAt || 0, title: trip.title, days: trip.days, places, source: "trip" });
    });
    plans.forEach((plan) => {
      if (placeKey(plan.city) !== key) return;
      const days = Array.isArray(plan.days) ? plan.days : [];
      const places = days.reduce((all, day) => all.concat((day && Array.isArray(day.stops) ? day.stops : []).map((stop) => stop && stop.name).filter(Boolean)), []);
      if (!places.length && !days.length) return;
      const at = plan.startDate ? new Date(String(plan.startDate).replace(/-/g, "/")).getTime() : (plan.createdAt || 0);
      visits.push({ at: at || 0, title: plan.title || plan.city, days: days.length || 1, places, source: "plan" });
    });
    return visits.sort((a, b) => (a.at || 0) - (b.at || 0));
  }

  /* 城市清单：同一座城市的次数、天数、去过的地方（含重复次数） */
  function list() {
    const cities = new Map();
    const bump = (name) => {
      const key = placeKey(name);
      if (!key) return null;
      if (!cities.has(key)) cities.set(key, { city: String(name).trim(), visits: [] });
      return cities.get(key);
    };
    const trips = (typeof Trip !== "undefined" && Trip.all) ? Trip.all() : [];
    trips.forEach((trip) => (trip.cities || []).forEach((name) => {
      const entry = bump(name);
      if (!entry) return;
      entry.visits.push({ at: trip.startAt || 0, title: trip.title, days: trip.days, places: (trip.stickers || []).map((s) => s.place || "").filter(Boolean) });
    }));
    const plans = deps && deps.aiStore ? deps.aiStore.listItineraries() : [];
    plans.forEach((plan) => {
      const entry = bump(plan.city || "");
      if (!entry) return;
      const days = Array.isArray(plan.days) ? plan.days : [];
      entry.visits.push({
        at: plan.startDate ? new Date(String(plan.startDate).replace(/-/g, "/")).getTime() : (plan.createdAt || 0),
        title: plan.title || plan.city,
        days: days.length || 1,
        places: days.reduce((all, day) => all.concat((day && Array.isArray(day.stops) ? day.stops : []).map((stop) => stop && stop.name).filter(Boolean)), []),
      });
    });
    const out = [];
    cities.forEach((entry) => {
      if (!entry.visits.length) return;
      const seen = new Map();
      entry.visits.forEach((visit) => (visit.places || []).forEach((name) => {
        const k = placeKey(name);
        if (!k) return;
        seen.set(k, { name, times: (seen.has(k) ? seen.get(k).times : 0) + 1 });
      }));
      out.push({
        city: entry.city,
        count: entry.visits.length,
        days: entry.visits.reduce((sum, visit) => sum + (visit.days || 1), 0),
        places: [...seen.values()],
        lastAt: Math.max(...entry.visits.map((visit) => visit.at || 0)),
      });
    });
    return out.sort((a, b) => b.lastAt - a.lastAt);
  }

  /* 入口卡片：只给最近去过的那座城市，避免列表把行程页顶满 */
  function entryCard() {
    const items = list();
    if (!items.length) return "";
    const top = items[0];
    const repeat = top.count > 1 ? `第 ${top.count} 次` : "第一次";
    return `<button type="button" class="ca-entry" onclick="CityArchive.open('${esc(top.city)}')">
      <div class="ca-entry-main">
        <b>${esc(top.city)} · 城市档案</b>
        <span>${repeat} · 共 ${top.days} 天 · ${top.places.length} 个地方</span>
      </div>
      <i data-icon="chevron-right" data-size="18"></i>
    </button>`;
  }

  /* 还没去过的地方：飞猪真实景点里，排除这份档案已经记下的 */
  async function recommend(city, known) {
    const key = placeKey(city);
    const now = Date.now();
    if (cache.pois[key] && now - (cache.at[key] || 0) < 10 * 60 * 1000) return cache.pois[key];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      const response = await fetch("/api/ai/explore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ city, startDate: "", endDate: "", origin: "", interests: [], maxPrice: null, notes: "" }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (!data || data.ok !== true) return null;
      const pois = (Array.isArray(data.pois) ? data.pois : []).map((poi) => ({
        id: String(poi.id || ""),
        name: String(poi.name || ""),
        category: String(poi.category || poi.rank || ""),
        link: /^https:\/\//i.test(String(poi.jumpUrl || "")) ? poi.jumpUrl : "",
      })).filter((poi) => poi.name && !known.has(placeKey(poi.name)));
      cache.pois[key] = pois.slice(0, 8);
      cache.at[key] = now;
      return cache.pois[key];
    } catch (error) { return null; }
    finally { clearTimeout(timer); }
  }

  async function open(city) {
    close();
    const mask = document.createElement("div");
    mask.className = "ca-mask";
    mask.id = "ca-mask";
    mask.innerHTML = `<div class="ca-sheet">
      <div class="ca-head">
        <button type="button" class="ca-back" id="ca-close">关闭</button>
        <span class="ca-head-city">${esc(city)}</span>
      </div>
      <div class="ca-body" id="ca-body"></div>
    </div>`;
    document.body.appendChild(mask);
    document.getElementById("ca-close").onclick = () => close();
    mask.addEventListener("pointerdown", (event) => { if (event.target === mask) close(); });
    paint(city, null, "loading");
    const visits = visitsOf(city);
    const known = new Set(visits.reduce((all, visit) => all.concat(visit.places || []), []).map(placeKey));
    const pois = await recommend(city, known);
    paint(city, visits, "ready", pois);
  }

  function paint(city, visits, phase, pois) {
    const body = document.getElementById("ca-body");
    if (!body) return;
    const items = list().find((item) => placeKey(item.city) === placeKey(city));
    const count = visits ? visits.length : (items ? items.count : 0);
    const days = visits ? visits.reduce((sum, visit) => sum + (visit.days || 1), 0) : (items ? items.days : 0);
    const places = items ? items.places : [];
    const chronicle = (visits || []).map((visit, index) => `<div class="ca-visit">
      <b>${index === 0 ? "第一次" : "第 " + (index + 1) + " 次"} · ${esc(fmtDate(visit.at))}</b>
      <span>${esc(visit.title || "")}${visit.days ? " · " + visit.days + " 天" : ""}</span>
      ${visit.places && visit.places.length ? `<em>${visit.places.slice(0, 6).map(esc).join("、")}</em>` : ""}
    </div>`).join("");
    const placeChips = places.length
      ? places.map((item) => `<span class="ca-place${item.times > 1 ? " ca-place-repeat" : ""}">${esc(item.name)}${item.times > 1 ? " · 去过 " + item.times + " 次" : ""}</span>`).join("")
      : `<p class="ca-empty-line">还没有记下具体地点</p>`;
    const recommendHtml = phase === "loading"
      ? `<p class="ca-empty-line">正在查这座城市的景点…</p>`
      : (pois && pois.length
        ? pois.map((poi) => `<a class="ca-rec" href="${esc(poi.link || "javascript:void(0)")}"${poi.link ? ` target="_blank" rel="noopener"` : ""}>
            <b>${esc(poi.name)}</b>
            <span>${esc(poi.category || "")}${poi.link ? " · 飞猪上看详情" : ""}</span>
          </a>`).join("")
        : `<p class="ca-empty-line">${pois === null ? "景点接口暂时没连上，稍后再试" : "这座城市的景点你基本都去过了"}</p>`);
    body.innerHTML = `
      <h2 class="ca-title">${esc(city)}，你来过 ${count} 次</h2>
      <div class="ca-stats">
        <div><b>${count}</b><span>次到访</span></div>
        <div><b>${days}</b><span>天</span></div>
        <div><b>${places.length}</b><span>个地方</span></div>
      </div>
      <h3 class="ca-h">你那几次</h3>
      <div class="ca-timeline">${chronicle || `<p class="ca-empty-line">还没有记录</p>`}</div>
      <h3 class="ca-h">去过的地方</h3>
      <div class="ca-places">${placeChips}</div>
      <h3 class="ca-h">这次还没去</h3>
      <div class="ca-recs">${recommendHtml}</div>
      <p class="ca-note">档案只读取这台设备里的贴纸与行程；推荐来自飞猪景点检索，已排除你记过的地点。</p>`;
    if (deps && deps.iconify) deps.iconify.apply(body);
  }

  function close() {
    const mask = document.getElementById("ca-mask");
    if (mask) mask.remove();
  }

  return { init, list, visitsOf, entryCard, open, close };
})();
window.CityArchive = CityArchive;

/* 行程中心：打开即今天 · 三步表单 · 拇指区 dock · 首页旅行胶囊 */
(function () {
  "use strict";

  const DEFAULT_CHECKLIST = ["身份证", "充电器", "换洗衣物", "洗漱用品", "常用药", "雨具"];
  const EXPENSE_CATEGORIES = ["交通", "餐饮", "住宿", "门票", "购物", "其他"];
  const TABS = [
    ["today", "今天"],
    ["plan", "行程"],
    ["expense", "花费"],
    ["check", "清单"],
    ["summary", "总结"],
  ];
  const COMPANION_CHIPS = ["一个人", "和伴侣", "和家人", "和朋友"];
  const BUDGET_CHIPS = [1000, 3000, 5000, 10000];
  const STEP_TITLES = { 1: "第 1 步 · 去哪、何时", 2: "第 2 步 · 和谁、预算", 3: "第 3 步 · 确认" };
  const GEO_URL = "https://geocoding-api.open-meteo.com/v1/search";
  /* 分享链接把整段行程塞进 hash：超过这个长度浏览器与聊天软件都会截断，
     宁可让用户改走「分享行程」的纯文本，也不要发一条导入不了的链接。 */
  const SHARE_LINK_MAX = 3000;
  const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
  /* WMO 天气码 → 中文（官方码表常见值） */
  const WEATHER_TEXT = {
    0: "晴", 1: "晴间多云", 2: "多云", 3: "阴", 45: "雾", 48: "冻雾",
    51: "小毛雨", 53: "毛雨", 55: "大毛雨", 56: "冻毛雨", 57: "强冻毛雨",
    61: "小雨", 63: "中雨", 65: "大雨", 66: "冻雨", 67: "强冻雨",
    71: "小雪", 73: "中雪", 75: "大雪", 77: "米雪",
    80: "阵雨", 81: "强阵雨", 82: "暴阵雨", 85: "阵雪", 86: "强阵雪",
    95: "雷阵雨", 96: "雷阵雨伴冰雹", 99: "强雷阵雨伴冰雹",
  };
  const FORECAST_MAX_DAY = 15;

  const state = {
    view: "list",      // list | detail | form
    tripId: "",
    tab: "today",
    editing: false,
    formStep: 1,       // 1 | 2 | 3
    formDraft: null,
    formErrors: {},
    formInterests: new Set(),
    showTodayDone: false,
    weather: null,     // { phase: loading | ok | error, days: [] }
    weatherKey: "",
  };

  let deps = null;
  let api = null;

  function need() {
    if (!deps) throw new Error("TripCenter not initialized");
    return deps;
  }

  function esc(value) {
    return need().escapeHtml(value == null ? "" : String(value));
  }

  function el(id) {
    return document.getElementById(id);
  }

  function scroller() {
    return el("trip-scroller");
  }

  function resetScroll() {
    const box = scroller();
    if (box) box.scrollTop = 0;
  }

  /* tab 切换与局部操作都保持滚动位置（ux §2.3） */
  function keepScroll(run) {
    const box = scroller();
    const top = box ? box.scrollTop : 0;
    run();
    if (box) box.scrollTop = top;
  }

  /* 重放一次性入场动画：类名先摘再挂，强制一次回流 */
  function replay(node, className) {
    if (!node) return;
    node.classList.remove(className);
    void node.offsetWidth;
    node.classList.add(className);
  }

  /* ---------- 日期与数字 ---------- */

  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  function dateKey(date) {
    return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
  }

  function todayKey() { return dateKey(new Date()); }

  function parseDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const parts = value.split("-").map(Number);
    const date = new Date(parts[0], parts[1] - 1, parts[2]);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function addDays(date, n) {
    const next = new Date(date.getTime());
    next.setDate(next.getDate() + n);
    return next;
  }

  function daySpan(from, to) {
    const a = parseDate(from), b = parseDate(to);
    if (!a || !b) return 0;
    return Math.round((b.getTime() - a.getTime()) / 86400000);
  }

  function fmtDay(value) {
    const date = parseDate(value);
    return date ? (date.getMonth() + 1) + "月" + date.getDate() + "日" : (value || "日期待定");
  }

  function rangeText(trip) {
    const start = parseDate(trip.startDate), end = parseDate(trip.endDate);
    if (start && end) return fmtDay(trip.startDate) + " — " + fmtDay(trip.endDate);
    if (start) return fmtDay(trip.startDate) + " 出发";
    return "日期待定";
  }

  function tripLength(trip) {
    const span = daySpan(trip.startDate, trip.endDate);
    if (trip.startDate && trip.endDate && span >= 0) return span + 1;
    const days = Array.isArray(trip.days) ? trip.days.length : 0;
    return days > 0 ? days : 1;
  }

  function statusOf(trip) {
    const start = parseDate(trip.startDate), end = parseDate(trip.endDate);
    if (!start || !end) return { key: "draft", label: "草稿" };
    const today = todayKey();
    if (trip.startDate > today) {
      return { key: "upcoming", label: "还有 " + Math.max(daySpan(today, trip.startDate), 1) + " 天" };
    }
    if (trip.endDate < today) return { key: "completed", label: "已结束" };
    return { key: "ongoing", label: "旅行中 · 第 " + (daySpan(trip.startDate, today) + 1) + " 天" };
  }

  function defaultTab(statusKey) {
    if (statusKey === "ongoing") return "today";
    if (statusKey === "completed") return "summary";
    return "plan";
  }

  function validTab(key) {
    return TABS.some(item => item[0] === key);
  }

  function stopsOf(trip) {
    const days = Array.isArray(trip.days) ? trip.days : [];
    return days.reduce((acc, day) => acc.concat(day && Array.isArray(day.stops) ? day.stops : []), []);
  }

  function doneStops(trip) {
    return stopsOf(trip).filter(stop => stop && stop.done).length;
  }

  function todayRecord(trip) {
    const days = Array.isArray(trip.days) ? trip.days : [];
    const today = todayKey();
    const index = days.findIndex(day => day && day.date === today);
    return index >= 0 ? { day: days[index], index: index } : null;
  }

  /* 未完成站点（带原始下标，勾选要写回 days[day].stops[stop]） */
  function pendingStops(trip) {
    const days = Array.isArray(trip.days) ? trip.days : [];
    const list = [];
    days.forEach((day, dayIndex) => {
      const stops = day && Array.isArray(day.stops) ? day.stops : [];
      stops.forEach((stop, stopIndex) => {
        if (stop && stop.name && !stop.done) list.push({ stop: stop, dayIndex: dayIndex, stopIndex: stopIndex });
      });
    });
    return list;
  }

  function todayPending(trip) {
    const record = todayRecord(trip);
    if (!record) return [];
    const stops = Array.isArray(record.day.stops) ? record.day.stops : [];
    return stops
      .map((stop, stopIndex) => ({ stop: stop, dayIndex: record.index, stopIndex: stopIndex }))
      .filter(item => item.stop && item.stop.name && !item.stop.done);
  }

  function nextStopOf(trip) {
    const today = todayPending(trip);
    if (today.length) return today[0];
    const all = pendingStops(trip);
    return all.length ? all[0] : null;
  }

  /* 高德 URI：有坐标用 marker，否则用 search；native 决定是否唤起 App */
  function amapUrl(trip, stop, native) {
    const name = (stop && stop.name) || trip.city || "目的地";
    const lat = Number(stop && stop.lat);
    const lng = Number(stop && stop.lng);
    const callnative = native ? 1 : 0;
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0) {
      return "https://uri.amap.com/marker?position=" + lng + "," + lat
        + "&name=" + encodeURIComponent(name) + "&src=guikesong&callnative=" + callnative;
    }
    return "https://uri.amap.com/search?keyword=" + encodeURIComponent(name + " " + (trip.city || ""))
      + "&src=guikesong&callnative=" + callnative;
  }

  function openAmap(trip, stop) {
    window.open(amapUrl(trip, stop, true), "_blank", "noopener");
  }

  function spentOf(trip) {
    const expenses = Array.isArray(trip.expenses) ? trip.expenses : [];
    return expenses
      .filter(item => item && item.paid !== false)
      .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  }

  function money(value) {
    const n = Number(value) || 0;
    const rounded = Math.round(n * 100) / 100;
    return rounded.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  }

  function httpsUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" ? url.href : "";
    } catch (e) {
      return "";
    }
  }

  /* 两项行中能力是否可用：按地点讲解看服务端 features，抬眼看看同理；旧版服务端一律不显示 */
  function canGuide() {
    return !!(window.Guide && typeof Guide.can === "function" && Guide.can("guide.place"));
  }

  function canNearby() {
    return !!(window.Nearby && typeof Nearby.can === "function" && Nearby.can());
  }

  /* 行程还没开始时，「抬眼看看」点进去是去第一站踩点，不是看脚下；
     行程里没有带坐标的站点就无处可踩，这时不给这个入口（页头那行「出发前先听讲解」照常有） */
  function canLookAround(trip) {
    return canNearby() && (statusOf(trip).key !== "upcoming"
      || !!(window.Nearby && typeof Nearby.hasAnchor === "function" && Nearby.hasAnchor(trip)));
  }

  function alignDays(days, startDate, length) {
    const list = Array.isArray(days) ? days : [];
    const base = parseDate(startDate);
    const result = [];
    for (let i = 0; i < length; i++) {
      const date = base ? dateKey(addDays(base, i)) : "";
      const day = list[i];
      result.push(day && typeof day === "object"
        ? Object.assign({}, day, { date: date || day.date || "" })
        : { date: date, theme: "", stops: [] });
    }
    return result;
  }

  /* ---------- 渲染：列表 ---------- */

  function sortedTrips() {
    return need().aiStore.listItineraries()
      .slice()
      .sort((a, b) => String(b.startDate || b.createdAt || "").localeCompare(String(a.startDate || a.createdAt || "")));
  }

  function focusTrip(trips) {
    const ongoing = trips
      .filter(trip => trip && statusOf(trip).key === "ongoing")
      .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
    if (ongoing.length) return ongoing[0];
    const upcoming = trips
      .filter(trip => trip && statusOf(trip).key === "upcoming")
      .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
    return upcoming.length ? upcoming[0] : null;
  }

  function focusHtml(trip) {
    if (!trip) {
      return `<article class="trip-focus" data-status="none">
        <span class="tf-kicker">还没有行程</span>
        <h2 class="tf-city">计划第一次旅行</h2>
        <p class="tf-line">选个城市和日期，AI 帮你排一版，路上随手记账。</p>
        <button type="button" class="tf-cta" onclick="TripCenter.create()">开始</button>
      </article>`;
    }
    const status = statusOf(trip);
    if (status.key === "ongoing") {
      const pending = todayPending(trip);
      const stop = pending.length ? pending[0].stop : null;
      const line = stop ? (stop.time ? stop.time + " · " : "") + stop.name : "今天没有安排，随便走走也好";
      return `<article class="trip-focus" data-status="ongoing">
        <span class="tf-kicker">${esc(status.label)}</span>
        <h2 class="tf-city">${esc(trip.city || "城市待定")}</h2>
        <p class="tf-line">${esc(line)}</p>
        <button type="button" class="tf-cta" onclick="TripCenter.open('${esc(trip.id)}','today')">继续今天</button>
      </article>`;
    }
    return `<article class="trip-focus" data-status="upcoming">
      <span class="tf-kicker">${esc(status.label)}</span>
      <h2 class="tf-city">${esc(trip.city || "城市待定")}</h2>
      <p class="tf-line">${esc(rangeText(trip))} · ${tripLength(trip)} 天</p>
      <button type="button" class="tf-cta" onclick="TripCenter.open('${esc(trip.id)}','plan')">行前准备</button>
    </article>`;
  }

  function rowHtml(trip) {
    const status = statusOf(trip);
    const stops = stopsOf(trip);
    const done = doneStops(trip);
    const pct = stops.length ? Math.round((done / stops.length) * 100) : 0;
    return `<article class="trip-row">
      <button type="button" class="trip-row-main" onclick="TripCenter.open('${esc(trip.id)}')">
        <span class="tr-head"><b>${esc(trip.city || trip.title || "未命名行程")}</b><span class="trip-status" data-status="${status.key}">${esc(status.label)}</span></span>
        <span class="tr-meta">${esc(rangeText(trip))} · ${tripLength(trip)} 天 · ${done}/${stops.length} 站</span>
        <span class="trip-progress"><i style="width:${pct}%"></i></span>
      </button>
      <button type="button" class="trip-row-del" aria-label="删除行程" onclick="TripCenter.remove('${esc(trip.id)}')"><i data-icon="trash-2" data-size="15"></i></button>
    </article>`;
  }

  function listHtml() {
    const trips = sortedTrips();
    /* 行程页顶部先给一张城市档案：同一座城市来过几次、去过哪、这次还能去哪 */
    const archive = (window.CityArchive && CityArchive.entryCard) ? CityArchive.entryCard() : "";
    if (!trips.length) return archive + focusHtml(null);
    const focus = focusTrip(trips);
    /* 有行程但挑不出「当前这一趟」（比如全都已结束）：直接铺列表，不要再显示「计划第一次旅行」 */
    if (!focus) {
      return archive + `<div class="trip-list-head"><b>全部行程 ${trips.length}</b></div><div class="trip-list">${trips.map(rowHtml).join("")}</div>`;
    }
    const others = trips.filter(trip => !focus || trip.id !== focus.id);
    const rest = others.length
      ? `<div class="trip-list-head"><b>其他行程 ${others.length}</b></div><div class="trip-list">${others.map(rowHtml).join("")}</div>`
      : "";
    return archive + focusHtml(focus) + rest;
  }

  /* ---------- 渲染：三步表单 ---------- */

  function interestNames() {
    const health = window.AI_HEALTH;
    const list = health && health.interests;
    return Array.isArray(list) ? list.filter(name => typeof name === "string" && name) : [];
  }

  function fieldError(name) {
    const text = state.formErrors[name];
    return text ? `<p class="trip-field-err" role="alert">${esc(text)}</p>` : "";
  }

  function fieldClass(name) {
    return state.formErrors[name] ? "trip-field has-err" : "trip-field";
  }

  function stepsBar() {
    const dots = [1, 2, 3].map(step => `<i class="${step <= state.formStep ? "on" : ""}"></i>`).join("");
    return `<div class="trip-steps" role="group" aria-label="${esc(STEP_TITLES[state.formStep])}">${dots}<span>${esc(STEP_TITLES[state.formStep])}</span></div>`;
  }

  function stepOneHtml(draft) {
    const presets = [["weekend", "这个周末"], ["3", "3 天"], ["5", "5 天"]];
    return `<div class="${fieldClass("city")}">
        <label for="tc-city">城市</label>
        <input id="tc-city" type="text" value="${esc(draft.city || "")}" placeholder="例如 杭州" autocomplete="off">
        ${fieldError("city")}
      </div>
      <div class="trip-field">
        <span>快捷日期</span>
        <div class="trip-chips">${presets.map(([key, label]) =>
          `<button type="button" class="trip-chip" data-preset="${key}" aria-pressed="false" onclick="TripCenter.datePreset('${key}')">${label}</button>`).join("")}</div>
      </div>
      <div class="trip-field"><label for="tc-start">开始</label><input id="tc-start" type="date" value="${esc(draft.startDate || "")}"></div>
      <div class="${fieldClass("end")}">
        <label for="tc-end">结束</label>
        <input id="tc-end" type="date" value="${esc(draft.endDate || "")}">
        ${fieldError("end")}
      </div>`;
  }

  function stepTwoHtml(draft) {
    const companions = COMPANION_CHIPS.map(name =>
      `<button type="button" class="trip-chip" data-companion="${esc(name)}" aria-pressed="${draft.companions === name}" onclick="TripCenter.pickCompanion('${esc(name)}')">${name}</button>`).join("");
    const budgets = BUDGET_CHIPS.map(amount =>
      `<button type="button" class="trip-chip" data-budget="${amount}" aria-pressed="${Number(draft.budget) === amount}" onclick="TripCenter.pickBudget(${amount})">${amount}</button>`).join("");
    const names = interestNames();
    const interests = names.length
      ? `<div class="trip-field"><span>兴趣</span><div class="trip-chips">${names.map(name => {
        const on = state.formInterests.has(name);
        return `<button type="button" class="trip-chip" data-interest="${esc(name)}" aria-pressed="${on}">${esc(name)}</button>`;
      }).join("")}</div></div>`
      : "";
    return `<div class="trip-field">
        <label for="tc-companions">同行人</label>
        <div class="trip-chips">${companions}</div>
        <input id="tc-companions" type="text" value="${esc(draft.companions || "")}" placeholder="也可以直接写，例如 和爸妈">
      </div>
      <div class="trip-field">
        <span>预算</span>
        <div class="trip-chips">${budgets}</div>
        <input id="tc-budget" type="number" inputmode="decimal" min="0" step="100" value="${esc(draft.budget == null ? "" : draft.budget)}" placeholder="例如 3000">
      </div>
      ${interests}`;
  }

  function stepThreeHtml(draft) {
    const span = daySpan(draft.startDate, draft.endDate);
    const length = draft.startDate && draft.endDate && span >= 0 ? span + 1 : 1;
    const rows = [
      ["城市", draft.city || "—"],
      ["日期", draft.startDate && draft.endDate
        ? fmtDay(draft.startDate) + " — " + fmtDay(draft.endDate)
        : (draft.startDate ? fmtDay(draft.startDate) + " 出发" : "日期待定")],
      ["天数", length + " 天"],
      ["同行", draft.companions || "—"],
      ["预算", Number(draft.budget) > 0 ? "¥" + money(draft.budget) : "未设"],
    ];
    const interests = Array.from(state.formInterests);
    if (interests.length) rows.push(["兴趣", interests.join(" · ")]);
    return `<div class="trip-summary">${rows.map(([key, value]) =>
      `<div><span>${esc(key)}</span><b>${esc(value)}</b></div>`).join("")}</div>
      <p class="trip-summary-hint">保存后会开一条行程，接着可以让 AI 按兴趣排路线。</p>`;
  }

  function formHtml() {
    const draft = state.formDraft || {};
    const body = state.formStep === 1 ? stepOneHtml(draft)
      : state.formStep === 2 ? stepTwoHtml(draft)
      : stepThreeHtml(draft);
    return `<div class="trip-form">${stepsBar()}${body}</div>`;
  }

  /* ---------- 渲染：详情（今天优先） ---------- */

  function tabsHtml() {
    return `<div class="trip-tabs" role="tablist">${TABS.map(([key, label]) =>
      `<button type="button" class="trip-tab${key === state.tab ? " on" : ""}" role="tab" data-tab="${key}" aria-selected="${key === state.tab}" onclick="TripCenter.setTab('${key}')">${label}</button>`).join("")}</div>`;
  }

  function detailHtml(trip) {
    const meta = rangeText(trip) + " · " + tripLength(trip) + " 天 · " + doneStops(trip) + "/" + stopsOf(trip).length + " 站"
      + (trip.companions ? " · 同行 " + trip.companions : "");
    return `<section class="trip-hero">
        <h2 class="th-city">${esc(trip.city || "城市待定")}</h2>
        <p class="th-line">${esc(trip.title || "")}</p>
        <p class="th-meta">${esc(meta)}</p>
        <div class="trip-weather" id="tc-weather"></div>
      </section>
      ${tabsHtml()}
      <div id="tc-panel"></div>
      ${state.tab === "plan" ? moreHtml(trip) : ""}`;
  }

  function moreHtml(trip) {
    return `<div class="trip-more">
      <button type="button" class="trip-more-btn" onclick="TripCenter.share('${esc(trip.id)}')"><i data-icon="download" data-size="15"></i>分享</button>
      <button type="button" class="trip-more-btn" onclick="TripCenter.exportBook('${esc(trip.id)}')"><i data-icon="book-open" data-size="15"></i>成册</button>
      <button type="button" class="trip-more-btn danger" onclick="TripCenter.remove('${esc(trip.id)}')"><i data-icon="trash-2" data-size="15"></i>删除</button>
    </div>`;
  }

  function clipText(value, limit) {
    const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    return text.length > limit ? text.slice(0, limit) + "…" : text;
  }

  /* 行中三件套在「今天」面板上的落点：旅伴提醒一句 + 站点讲解 / 抬眼看看两个入口
     next 是今天还没去的第一个站点（没有时为 null） */
  function companionHtml(trip) {
    return window.Companion && typeof Companion.blockHtml === "function"
      ? `<div id="tc-companion">${Companion.blockHtml(trip)}</div>`
      : "";
  }

  function aiRowHtml(trip, next) {
    const guide = !!(next && next.name && canGuide());
    if (!guide && !canNearby()) return "";
    return `<div class="tt-ai">
      ${guide ? `<button type="button" class="tt-ai-btn" onclick="TripCenter.guideNext()"><i data-icon="sparkles" data-size="15"></i>听「${esc(clipText(next.name, 12))}」讲解</button>` : ""}
      ${canNearby() ? `<button type="button" class="tt-ai-btn" onclick="Nearby.open({ tripId: '${esc(trip.id)}' })"><i data-icon="compass" data-size="15"></i>附近有什么</button>` : ""}
    </div>`;
  }

  function todayPanel(trip) {
    const status = statusOf(trip);
    const record = todayRecord(trip);
    if (!record) {
      const kicker = status.key === "upcoming" ? "行程还没开始"
        : status.key === "completed" ? "行程已经结束"
        : "第 " + (Math.max(daySpan(trip.startDate, todayKey()), 0) + 1) + " 天";
      return `<section class="trip-today-panel">
        <p class="tt-kicker">${esc(kicker)}</p>
        <h2 class="tt-next">今天没有安排</h2>
        <p class="tt-line">加一个站点，或者干脆随便走走。</p>
        ${companionHtml(trip)}
        <div class="tt-cta">
          <button type="button" class="btn btn-orange" onclick="TripCenter.dockAddStop()">加一个站点</button>
          ${canLookAround(trip) ? `<button type="button" class="btn" onclick="Nearby.open({ tripId: '${esc(trip.id)}' })"><i data-icon="compass" data-size="16"></i>抬眼看看</button>` : ""}
        </div>
      </section>`;
    }
    const stops = Array.isArray(record.day.stops) ? record.day.stops : [];
    const pending = todayPending(trip);
    const next = pending.length ? pending[0].stop : null;
    const rest = pending.slice(1, 5);
    const done = stops
      .map((stop, stopIndex) => ({ stop: stop, stopIndex: stopIndex }))
      .filter(item => item.stop && item.stop.done);
    const line = next
      ? [next.time, next.note].filter(Boolean).join(" · ")
      : (done.length ? "已经完成 " + done.length + " 站" : "加一个站点，或者随便走走");
    return `<section class="trip-today-panel">
      <p class="tt-kicker">第 ${record.index + 1} 天 · ${esc(fmtDay(record.day.date))}${status.key === "ongoing" ? "" : " · " + esc(status.label)}</p>
      <h2 class="tt-next">${esc(next ? next.name : (done.length ? "今天的站点都去过了" : "今天没有安排"))}</h2>
      <p class="tt-line">${esc(line || "")}</p>
      ${next ? `<div class="tt-cta">
        <button type="button" class="btn btn-orange" onclick="TripCenter.navigate()">开始导航</button>
        <button type="button" class="btn" onclick="TripCenter.completeNext()">标记完成</button>
      </div>` : `<div class="tt-cta"><button type="button" class="btn" onclick="TripCenter.dockAddStop()">加一个站点</button></div>`}
      ${companionHtml(trip)}
      ${aiRowHtml(trip, next)}
      ${rest.length ? `<div class="tt-rest">
        <h3>今天剩余 <em>还有 ${pending.length - 1} 站</em></h3>
        ${rest.map(item => `<div class="tt-rest-row">
          <b>${item.stop.time ? `<em>${esc(item.stop.time)}</em>` : ""}${esc(item.stop.name)}</b>
          ${item.stop.note ? `<span>${esc(item.stop.note)}</span>` : ""}
        </div>`).join("")}
      </div>` : ""}
      ${done.length ? `<button type="button" class="tt-done" aria-expanded="${state.showTodayDone}" onclick="TripCenter.toggleTodayDone()">已完成 ${done.length} 站</button>
      ${state.showTodayDone ? `<div class="tt-done-list">${done.map(item =>
        `<div class="tt-rest-row done"><b>${esc(item.stop.name)}</b></div>`).join("")}</div>` : ""}` : ""}
    </section>`;
  }

  function stopHtml(stop, dayIndex, stopIndex, trip) {
    const done = !!(stop && stop.done);
    const name = stop && stop.name ? stop.name : "未命名站点";
    const time = stop && stop.time ? stop.time : "";
    const note = stop && stop.note ? stop.note : "";
    /* 站点旁边直接听讲解：不用先拍照，也不用离开行程 */
    const guide = canGuide() && stop && stop.name;
    return `<div class="trip-stop${done ? " done" : ""}${guide ? " has-guide" : ""}">
      <button type="button" class="trip-stop-main" aria-pressed="${done}" onclick="TripCenter.toggleStop(${dayIndex},${stopIndex})">
        <span class="trip-stop-check" aria-hidden="true"></span>
        <span class="trip-stop-body">
          <b>${time ? `<em>${esc(time)}</em> ` : ""}${esc(name)}</b>
          ${note ? `<i>${esc(note)}</i>` : ""}
        </span>
      </button>
      ${guide ? `<button type="button" class="trip-stop-guide" aria-label="听 ${esc(name)} 的讲解" onclick="TripCenter.guideStop(${dayIndex},${stopIndex})">讲解</button>` : ""}
      <a class="trip-stop-nav" href="${esc(amapUrl(trip, stop, false))}" target="_blank" rel="noopener" aria-label="在地图里打开 ${esc(name)}">地图</a>
      <button type="button" class="trip-stop-del" aria-label="删除站点" onclick="TripCenter.removeStop(${dayIndex},${stopIndex})">×</button>
    </div>`;
  }

  function planPanel(trip) {
    const days = Array.isArray(trip.days) ? trip.days : [];
    const foot = `<div class="trip-plan-foot"><button type="button" class="btn btn-orange" onclick="TripCenter.plan('${esc(trip.id)}')">${days.length ? "重新规划" : "AI 规划"}</button></div>`;
    const notes = trip.notes ? `<p class="trip-notes">${esc(trip.notes)}</p>` : "";
    if (!days.length) {
      return notes + `<div class="trip-empty">
        <p>还没有行程内容，让 AI 按城市和日期排一版，也可以自己手动加站点。</p>
      </div>` + foot;
    }
    const today = todayKey();
    const timeline = days.map((day, index) => {
      const stops = day && Array.isArray(day.stops) ? day.stops : [];
      const isToday = day && day.date === today;
      return `<section class="trip-day${isToday ? " today" : ""}">
        <div class="trip-day-head"><b>第 ${index + 1} 天</b><span>${esc(fmtDay(day && day.date))}</span>${isToday ? '<em class="trip-today">今天</em>' : ""}${day && day.theme ? `<i>${esc(day.theme)}</i>` : ""}</div>
        <div class="trip-day-stops">${stops.length
          ? stops.map((stop, stopIndex) => stopHtml(stop, index, stopIndex, trip)).join("")
          : `<p class="trip-empty-line">这一天还是空的</p>`}</div>
        <button type="button" class="trip-add-stop" onclick="TripCenter.addStop(${index})">+ 加一个站点</button>
      </section>`;
    }).join("");
    return notes + timeline + bookedHtml(trip) + foot;
  }

  /* 缺省视为待预订；状态只记录用户自己的预订进度，不涉及交易结果 */
  function bookingOf(item) {
    const booking = item && typeof item === "object" ? item.booking : null;
    const booked = !!booking && booking.status === "booked";
    return { status: booked ? "booked" : "pending", at: booked ? (Number(booking.at) || null) : null };
  }

  function bookingChip(item, kind, index) {
    const booked = bookingOf(item).status === "booked";
    return `<button type="button" class="trip-booking" data-kind="${kind}" data-index="${index}" aria-pressed="${booked}" onclick="TripCenter.toggleBooking('${kind}',${index})">${booked ? "已预订" : "待预订"}</button>`;
  }

  function bookedHtml(trip) {
    const hotels = Array.isArray(trip.hotels) ? trip.hotels : [];
    const flights = Array.isArray(trip.flights) ? trip.flights : [];
    const trains = Array.isArray(trip.trains) ? trip.trains : [];
    /* 每类票都给出两条路：平台下单 + 官方渠道。高铁走 12306 深链（带站点与出发日期），
       机票走航司官网，酒店与景点走飞猪。没有官方渠道时只留飞猪，不编第二个链接。 */
    const links = (item, kind) => {
      const parts = [];
      const link = httpsUrl(item && item.jumpUrl);
      if (kind === "trains" && window.BookingLinks && item) {
        const rail = BookingLinks.rail({ from: item.depStation, to: item.arrStation, date: trip.startDate });
        if (rail) parts.push(`<a class="trip-buy-main" href="${esc(rail)}" target="_blank" rel="noopener" onclick="BookingLinks.track('outbound',{product:'train',channel:'12306'})">12306 购票</a>`);
      }
      if (kind === "flights" && window.BookingLinks && item) {
        const carrier = BookingLinks.airline(item.airline);
        if (carrier) parts.push(`<a class="trip-buy-alt" href="${esc(carrier.url)}" target="_blank" rel="noopener" onclick="BookingLinks.track('outbound',{product:'flight',channel:'airline'})">${esc(carrier.label)}官网</a>`);
      }
      if (link) {
        const channel = window.BookingLinks ? ` onclick="BookingLinks.track('outbound',{product:'${kind === "hotels" ? "hotel" : kind === "flights" ? "flight" : "train"}',channel:'fliggy'})"` : "";
        parts.push(`<a class="${parts.length ? "trip-buy-alt" : "trip-buy-main"}" href="${esc(link)}" target="_blank" rel="noopener"${channel}>${kind === "hotels" ? "去飞猪下单" : "飞猪下单"}</a>`);
      }
      return parts.length ? `<span class="trip-buy">${parts.join("")}</span>` : `<span class="trip-line-nolink">无预订链接</span>`;
    };
    const hotelBlock = hotels.length ? `<section class="trip-sub"><h3>住哪儿</h3>
      ${hotels.map((hotel, index) => `<div class="trip-line"><b>${esc((hotel && hotel.name) || "酒店")}</b> ${links(hotel, "hotels")}
        <span>${esc((hotel && hotel.address) || "")}</span>${hotel && hotel.price ? `<em>${esc(hotel.price)}</em>` : ""}${bookingChip(hotel, "hotels", index)}</div>`).join("")}
    </section>` : "";
    const flightBlock = flights.length ? `<section class="trip-sub"><h3>怎么飞</h3>
      ${flights.map((flight, index) => `<div class="trip-line"><b>${esc(((flight && flight.airline) || "") + " " + ((flight && flight.flightNo) || ""))}</b> ${links(flight, "flights")}
        <span>${esc((flight && flight.depTime) || "")}${flight && flight.arrTime ? " → " + esc(flight.arrTime) : ""}</span>${flight && flight.price ? `<em>${esc(flight.price)}</em>` : ""}${bookingChip(flight, "flights", index)}</div>`).join("")}
    </section>` : "";
    const trainBlock = trains.length ? `<section class="trip-sub"><h3>坐高铁</h3>
      ${trains.map((train, index) => `<div class="trip-line"><b>${esc(((train && train.trainNo) || "车次") + (train && train.type ? " " + train.type : ""))}</b> ${links(train, "trains")}
        <span>${esc((train && train.depStation) || "")} ${esc((train && train.depTime) || "")}${train && train.arrStation ? " → " + esc(train.arrStation) + " " + esc(train.arrTime || "") : ""}${train && train.duration ? " · " + esc(train.duration) : ""}</span>${train && train.price ? `<em>${esc(train.price)}</em>` : ""}${bookingChip(train, "trains", index)}</div>`).join("")}
    </section>` : "";
    return hotelBlock + flightBlock + trainBlock;
  }

  function expensePanel(trip) {
    const expenses = Array.isArray(trip.expenses) ? trip.expenses : [];
    const spent = spentOf(trip);
    const budget = Number(trip.budget) || 0;
    const pct = budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0;
    const rows = expenses.map(item => {
      const paid = item.paid !== false;
      return `<div class="trip-expense-row${paid ? "" : " unpaid"}">
        <button type="button" class="trip-expense-toggle" aria-pressed="${paid}" onclick="TripCenter.toggleExpense('${esc(item.id)}')">${paid ? "已付" : "待付"}</button>
        <span class="trip-expense-cat">${esc(item.category || "其他")}</span>
        <span class="trip-expense-note">${esc(item.note || "")}<i>${esc(fmtDay(item.date))}</i></span>
        <b class="trip-expense-amt">¥${money(item.amount)}</b>
        <button type="button" class="trip-expense-del" aria-label="删除这笔花费" onclick="TripCenter.removeExpense('${esc(item.id)}')"><i data-icon="x" data-size="14"></i></button>
      </div>`;
    }).join("");
    return `<section class="trip-section trip-expense">
      <div class="trip-expense-bar">
        <div class="trip-expense-total"><b>¥${money(spent)}</b><span>${budget > 0 ? "预算 ¥" + money(budget) : "未设预算"}</span></div>
        <div class="trip-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>
      </div>
      <div class="trip-expense-form">
        <div class="trip-field"><label for="tc-exp-cat">分类</label><select id="tc-exp-cat">${EXPENSE_CATEGORIES.map(name => `<option>${name}</option>`).join("")}</select></div>
        <div class="trip-field"><label for="tc-exp-amount">金额</label><input id="tc-exp-amount" type="number" inputmode="decimal" min="0" step="1" placeholder="0"></div>
        <div class="trip-field trip-field-wide"><label for="tc-exp-note">备注</label><input id="tc-exp-note" type="text" placeholder="例如 西湖游船" maxlength="40"></div>
      </div>
      <div class="trip-actions"><button type="button" class="btn btn-orange" onclick="TripCenter.addExpense()">记一笔</button></div>
      <div class="trip-expense-list">${rows || `<p class="trip-empty-line">还没记账，门票和餐费都可以记在这里</p>`}</div>
    </section>`;
  }

  function checkPanel(trip) {
    const checklist = Array.isArray(trip.checklist) ? trip.checklist : [];
    const rows = checklist.map(item => `<div class="trip-check-row${item.done ? " done" : ""}">
      <button type="button" class="trip-check-line" aria-pressed="${!!item.done}" onclick="TripCenter.toggleCheck('${esc(item.id)}')">
        <span class="trip-check-mark" aria-hidden="true"></span><b>${esc(item.text || "")}</b>
      </button>
      <button type="button" class="trip-check-del" aria-label="删除这一项" onclick="TripCenter.removeCheck('${esc(item.id)}')"><i data-icon="x" data-size="14"></i></button>
    </div>`).join("");
    return `<section class="trip-section trip-check">
      <div class="trip-check-add">
        <input id="tc-check-new" type="text" placeholder="要带的东西" maxlength="40" aria-label="要带的东西">
        <button type="button" class="btn btn-orange" onclick="TripCenter.addCheck()">添加</button>
      </div>
      <div class="trip-check-list">${rows || `<p class="trip-empty-line">清单还是空的</p>`}</div>
    </section>`;
  }

  /* 共享行程的成员与邀请入口由 SharedTrip 渲染，这里只负责放在「分享」区里 */
  function sharedBlock(trip) {
    return window.SharedTrip && typeof window.SharedTrip.blockHtml === "function"
      ? window.SharedTrip.blockHtml(trip)
      : "";
  }

  function summaryPanel(trip) {
    const done = doneStops(trip);
    const total = stopsOf(trip).length;
    const spent = spentOf(trip);
    const budget = Number(trip.budget) || 0;
    const stickers = need().store.data.stickers;
    const start = parseDate(trip.startDate);
    const end = parseDate(trip.endDate);
    const stickerN = Array.isArray(stickers) ? stickers.filter(item => {
      if (!item) return false;
      if (item.itineraryId === trip.id) return true;
      if (item.textKind) return false;
      const date = item.takenAt ? new Date(item.takenAt) : null;
      const raw = item.date || "";
      const match = String(raw).match(/(\d{4})\.(\d{1,2})\.(\d{1,2})/);
      const shot = date || (match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null);
      if (!shot || !start || !end) return false;
      return shot >= start && shot <= end && (!trip.city || !item.city || item.city === trip.city);
    }).length : 0;
    const guideN = trip.city
      ? need().aiStore.listGuides().filter(guide => guide && (guide.city === trip.city || (guide.place && guide.place.city === trip.city))).length
      : 0;
    return `<section class="trip-stats">
      <div class="trip-stat"><b>${tripLength(trip)}</b><span>天</span></div>
      <div class="trip-stat"><b>${done}/${total}</b><span>站点完成</span></div>
      <div class="trip-stat"><b>¥${money(spent)}</b><span>${budget > 0 ? "已花 · 预算 ¥" + money(budget) : "已花"}</span></div>
      <div class="trip-stat"><b>${stickerN}</b><span>贴纸</span></div>
      <div class="trip-stat"><b>${guideN}</b><span>讲解</span></div>
      <div class="trip-stat"><b>${esc(trip.city || "—")}</b><span>城市</span></div>
    </section>
    <section class="trip-section trip-share">
      <p>把这一程分享给同行的人，或者做成一本绘本留给自己。</p>
      <div class="trip-actions">
        <button type="button" class="btn btn-orange" onclick="TripCenter.share('${esc(trip.id)}')">分享行程</button>
        <button type="button" class="btn" onclick="TripCenter.shareLink('${esc(trip.id)}')">复制同行链接</button>
        <button type="button" class="btn" onclick="TripCenter.exportBook('${esc(trip.id)}')">做成绘本</button>
      </div>
      ${sharedBlock(trip)}
    </section>`;
  }

  function panelHtml(trip) {
    if (state.tab === "today") return todayPanel(trip);
    if (state.tab === "expense") return expensePanel(trip);
    if (state.tab === "check") return checkPanel(trip);
    if (state.tab === "summary") return summaryPanel(trip);
    return planPanel(trip);
  }

  /* 旧记录可能缺新增字段：读取时就地补齐结构，写回由 updateItinerary 完成 */
  function shapeOf(trip) {
    ["interests", "days", "hotels", "flights", "trains", "expenses", "checklist", "pois"].forEach(key => {
      if (!Array.isArray(trip[key])) trip[key] = [];
    });
    trip.days.forEach(day => {
      if (day && typeof day === "object" && !Array.isArray(day.stops)) day.stops = [];
    });
    return trip;
  }

  function currentDetail() {
    if (!deps || !state.tripId) return null;
    const trip = deps.aiStore.getItinerary(state.tripId);
    return trip ? shapeOf(trip) : null;
  }

  function paintPanel() {
    const panel = el("tc-panel");
    const trip = currentDetail();
    if (!panel || !trip) return;
    panel.innerHTML = panelHtml(trip);
    need().iconify.apply(panel);
    replay(panel, "trip-fade");
  }

  /* ---------- 顶部栏与底部 dock ---------- */

  function topHtml() {
    const back = (handler, label) => `<button type="button" class="tt-back" aria-label="${esc(label)}" onclick="${handler}"><i data-icon="chevron-left" data-size="24"></i></button>`;
    if (state.view === "detail") {
      const trip = currentDetail();
      if (trip) {
        const status = statusOf(trip);
        return back("TripCenter.open()", "返回我的行程")
          + `<span class="tt-title">${esc(trip.city || "行程")}</span>`
          + `<span class="trip-status" data-status="${status.key}">${esc(status.label)}</span>`
          + `<button type="button" class="tt-act" onclick="TripCenter.edit('${esc(trip.id)}')">编辑</button>`;
      }
    }
    if (state.view === "form") {
      return back("TripCenter.cancelForm()", "取消新建") + `<span class="tt-title">${state.editing ? "编辑行程" : "新建行程"}</span>`;
    }
    return back("App.go('home')", "返回首页")
      + `<span class="tt-title">我的行程</span>`
      + `<button type="button" class="tt-act tt-add" aria-label="新建行程" onclick="TripCenter.create()">+</button>`;
  }

  function renderTop() {
    const node = el("trip-top");
    if (!node || !deps) return;
    node.innerHTML = topHtml();
    need().iconify.apply(node);
  }

  function dockHtml() {
    if (state.view === "form") {
      const last = state.formStep === 3;
      return `<div class="trip-dock-inner">
        <button type="button" class="btn btn-ghost trip-dock-sec" ${state.formStep === 1 ? "disabled" : ""} onclick="TripCenter.prevStep()">上一步</button>
        <button type="button" class="btn btn-orange trip-dock-main" onclick="TripCenter.nextStep()">${last ? "保存并规划" : "下一步"}</button>
      </div>
      ${last ? `<button type="button" class="trip-save-alt" onclick="TripCenter.save()">先保存，稍后规划</button>` : ""}`;
    }
    if (state.view === "detail") {
      const addStop = state.tab === "summary"
        ? ""
        : `<button type="button" class="trip-dock-btn" onclick="TripCenter.dockAddStop()"><i data-icon="map-pin" data-size="17"></i>加站点</button>`;
      return `<div class="trip-dock-inner">
        <button type="button" class="trip-dock-btn" onclick="TripCenter.dockExpense()"><i data-icon="pencil" data-size="17"></i>记一笔</button>
        ${addStop}
        <button type="button" class="trip-dock-btn trip-dock-primary" onclick="TripCenter.dockNav()">导航</button>
      </div>`;
    }
    return "";
  }

  function renderDock() {
    const node = el("trip-dock");
    if (!node) return;
    const html = dockHtml();
    node.innerHTML = html;
    node.hidden = !html;
    if (html) need().iconify.apply(node);
  }

  /* ---------- 天气 ---------- */

  function weatherText(code) {
    if (code == null) return "—";
    return WEATHER_TEXT[code] || "天气";
  }

  function tempText(min, max) {
    const lo = Number.isFinite(Number(min)) ? Math.round(Number(min)) : null;
    const hi = Number.isFinite(Number(max)) ? Math.round(Number(max)) : null;
    if (lo == null && hi == null) return "";
    if (lo == null) return hi + "°";
    if (hi == null) return lo + "°";
    return lo + "~" + hi + "°";
  }

  function withinForecast(start, end) {
    const today = parseDate(todayKey());
    const from = parseDate(start), to = parseDate(end);
    if (!today || !from || !to) return false;
    const fromGap = Math.round((from.getTime() - today.getTime()) / 86400000);
    const toGap = Math.round((to.getTime() - today.getTime()) / 86400000);
    return toGap >= 0 && fromGap <= FORECAST_MAX_DAY && fromGap <= toGap;
  }

  function paintWeather() {
    const box = el("tc-weather");
    if (!box || state.view !== "detail") return;
    const weather = state.weather;
    if (!weather) return;
    if (weather.phase === "loading") {
      box.innerHTML = `<p class="trip-weather-hint">天气加载中…</p>`;
      return;
    }
    if (weather.phase !== "ok" || !weather.days.length) {
      box.innerHTML = `<p class="trip-weather-hint">天气暂不可用</p>`;
      return;
    }
    box.innerHTML = `<div class="trip-weather-days">${weather.days.map(day => `<div class="trip-weather-day">
      <span>${esc(fmtDay(day.date))}</span>
      <b>${esc(weatherText(day.code))}</b>
      <em>${esc(tempText(day.min, day.max))}</em>
    </div>`).join("")}</div>`;
  }

  async function loadWeather(trip) {
    if (!trip || !trip.city) {
      state.weather = { phase: "error", days: [] };
      paintWeather();
      return;
    }
    const key = [trip.id, trip.city, trip.startDate, trip.endDate].join("|");
    if (state.weatherKey === key && state.weather && state.weather.phase !== "loading") {
      paintWeather();
      return;
    }
    state.weatherKey = key;
    state.weather = { phase: "loading", days: [] };
    paintWeather();
    try {
      const geoRes = await fetch(GEO_URL + "?name=" + encodeURIComponent(trip.city) + "&count=1&language=zh&format=json");
      const geo = await geoRes.json();
      const place = geo && Array.isArray(geo.results) ? geo.results[0] : null;
      if (!place) throw new Error("geocoding");
      const params = new URLSearchParams({
        latitude: String(place.latitude),
        longitude: String(place.longitude),
        daily: "weather_code,temperature_2m_max,temperature_2m_min",
        timezone: "auto",
      });
      if (withinForecast(trip.startDate, trip.endDate)) {
        params.set("start_date", trip.startDate);
        params.set("end_date", trip.endDate);
      }
      const res = await fetch(FORECAST_URL + "?" + params.toString());
      const data = await res.json();
      const daily = data && data.daily;
      if (!daily || !Array.isArray(daily.time) || !daily.time.length) throw new Error("forecast");
      const days = daily.time.map((date, index) => ({
        date: date,
        code: Array.isArray(daily.weather_code) ? daily.weather_code[index] : null,
        max: Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max[index] : null,
        min: Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min[index] : null,
      })).slice(0, 7);
      if (state.weatherKey !== key) return;
      state.weather = { phase: "ok", days: days };
    } catch (e) {
      if (state.weatherKey !== key) return;
      state.weather = { phase: "error", days: [] };
    }
    paintWeather();
  }

  /* ---------- 分享文本 ---------- */

  function shareText(trip) {
    const lines = [trip.title || trip.city || "我的行程", rangeText(trip) + " · " + tripLength(trip) + " 天"];
    if (trip.companions) lines.push("同行：" + trip.companions);
    const days = Array.isArray(trip.days) ? trip.days : [];
    days.forEach((day, index) => {
      const stops = day && Array.isArray(day.stops) ? day.stops : [];
      const names = stops.map(stop => stop && stop.name).filter(Boolean);
      lines.push("第 " + (index + 1) + " 天 " + fmtDay(day && day.date) + (day && day.theme ? " · " + day.theme : ""));
      if (names.length) lines.push("  " + names.join(" / "));
    });
    const spent = spentOf(trip);
    if (spent > 0) lines.push("花费 ¥" + money(spent));
    return lines.join("\n");
  }

  /* 局域网 http 演示是非安全上下文：没有 clipboard，只能靠 execCommand 兜底。
     必须是「离屏但仍可被选中」的 textarea —— display:none 会让 select() 拿不到选区。 */
  function copyViaTextarea(text) {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.setAttribute("aria-hidden", "true");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    let copied = false;
    try {
      area.select();
      area.setSelectionRange(0, area.value.length);
      copied = document.execCommand("copy");
    } catch (e) {
      copied = false;
    }
    area.remove();
    return copied;
  }

  /* 链接承载行程：只带能重建一条行程的字段，花费/照片/贴纸/原 id 都属于本机私有数据 */
  function sharePayload(trip) {
    return {
      v: 1,
      city: trip.city || "",
      title: trip.title || "",
      startDate: trip.startDate || "",
      endDate: trip.endDate || "",
      companions: trip.companions || "",
      budget: trip.budget || 0,
      notes: trip.notes || "",
      days: Array.isArray(trip.days) ? trip.days : [],
      hotels: Array.isArray(trip.hotels) ? trip.hotels : [],
      flights: Array.isArray(trip.flights) ? trip.flights : [],
      checklist: Array.isArray(trip.checklist) ? trip.checklist : [],
    };
  }

  /* base64url：hash 里不能出现 + / =，否则部分聊天软件会二次编码或断链 */
  function encodePayload(payload) {
    const base64 = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
    return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  /* 四级降级：系统分享 → 剪贴板 → execCommand → 可选中输入框。
     返回 "share" | "clipboard" | "textarea" | "sheet" | "abort" | "failed"，
     由调用方决定 toast 文案。 */
  async function deliverText(text, shareTitle, sheetTitle) {
    const nav = window.navigator || {};
    if (typeof nav.share === "function") {
      try {
        await nav.share({ title: shareTitle, text: text });
        return "share";
      } catch (e) {
        if (e && e.name === "AbortError") return "abort";
        /* 系统分享失败（如桌面浏览器无可用分享目标）继续降级 */
      }
    }
    if (nav.clipboard && typeof nav.clipboard.writeText === "function") {
      try {
        await nav.clipboard.writeText(text);
        return "clipboard";
      } catch (e) {
        /* 非安全上下文下 clipboard 抛 NotAllowedError，落到 execCommand */
      }
    }
    if (copyViaTextarea(text)) return "textarea";
    const d = deps;
    if (d && d.sheet && typeof d.sheet.input === "function") {
      try {
        void d.sheet.input({ title: sheetTitle, multiline: true, value: text, okText: "完成" });
        return "sheet";
      } catch (e) {
        /* sheet 打不开才算彻底失败 */
      }
    }
    return "failed";
  }

  /* ---------- 表单交互 ---------- */

  function toggleFormInterest(name) {
    if (!interestNames().includes(name)) return;
    if (state.formInterests.has(name)) state.formInterests.delete(name);
    else state.formInterests.add(name);
    document.querySelectorAll("#trip-body .trip-chip[data-interest]").forEach(chip => {
      chip.setAttribute("aria-pressed", String(state.formInterests.has(chip.dataset.interest)));
    });
  }

  function bindBody() {
    const body = el("trip-body");
    if (!body || body.dataset.tcBound === "1") return;
    body.dataset.tcBound = "1";
    body.addEventListener("click", event => {
      const chip = event.target.closest(".trip-chip[data-interest]");
      if (chip) toggleFormInterest(chip.dataset.interest);
    });
    body.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.isComposing) return;
      const id = event.target.id;
      if (id === "tc-check-new" || id === "tc-exp-amount" || id === "tc-exp-note") {
        event.preventDefault();
        if (id === "tc-check-new") api.addCheck();
        else api.addExpense();
      } else if ((id === "tc-city" || id === "tc-end") && state.view === "form") {
        event.preventDefault();
        api.nextStep();
      }
    });
  }

  function readField(id) {
    const node = el(id);
    return node ? node.value : "";
  }

  /* 只同步当前步骤存在的字段，否则会把别的步骤的草稿清空 */
  function syncDraft() {
    const draft = state.formDraft || (state.formDraft = {});
    if (state.formStep === 1) {
      draft.city = readField("tc-city").trim();
      draft.startDate = readField("tc-start");
      draft.endDate = readField("tc-end");
    } else if (state.formStep === 2) {
      draft.companions = readField("tc-companions").trim();
      const budget = readField("tc-budget");
      draft.budget = budget === "" ? "" : Math.max(0, Number(budget) || 0);
    }
  }

  function validateStep(step) {
    const draft = state.formDraft || {};
    const errors = {};
    if (step === 1) {
      if (!draft.city) errors.city = "填一个城市";
      const span = daySpan(draft.startDate, draft.endDate);
      if (draft.startDate && draft.endDate && span < 0) errors.end = "结束不能早于开始";
    }
    state.formErrors = errors;
    return Object.keys(errors).length === 0;
  }

  function focusStepField() {
    const node = state.formStep === 1 ? el("tc-city") : null;
    if (node) setTimeout(() => node.focus({ preventScroll: true }), 0);
  }

  /* ---------- 存储读取与变更 ---------- */

  function requireTrip(id) {
    const trip = need().aiStore.getItinerary(id);
    if (!trip) need().toast.show("行程找不到了");
    return trip;
  }

  api = {
    init(next) {
      const required = ["store", "aiStore", "app", "toast", "iconify", "escapeHtml"];
      const missing = required.filter(key => !next || !next[key]);
      if (missing.length) throw new Error("TripCenter.init missing: " + missing.join(", "));
      deps = next;
    },

    open(id, tab) {
      if (!deps) return;
      const trip = id ? deps.aiStore.getItinerary(id) : null;
      if (trip) {
        state.view = "detail";
        state.tripId = trip.id;
        state.tab = validTab(tab) ? tab : defaultTab(statusOf(trip).key);
        state.editing = false;
        state.showTodayDone = false;
        state.weather = null;
        state.weatherKey = "";
      } else {
        state.view = "list";
        state.tripId = "";
        state.editing = false;
      }
      if (deps.app.current !== "trips") deps.app.go("trips");
      else this.render();
      resetScroll();
      if (trip) loadWeather(trip);
    },

    render() {
      const body = el("trip-body");
      if (!body || !deps) return;
      if (state.view === "detail" && !currentDetail()) {
        state.view = "list";
        state.tripId = "";
        state.editing = false;
      }
      const changed = body.dataset.view !== state.view;
      body.dataset.view = state.view;
      if (state.view === "detail") {
        body.innerHTML = detailHtml(currentDetail());
        paintPanel();
      } else if (state.view === "form") {
        body.innerHTML = formHtml();
      } else {
        body.innerHTML = listHtml();
      }
      bindBody();
      need().iconify.apply(body);
      renderTop();
      renderDock();
      if (state.view === "detail") paintWeather();
      if (changed) replay(body, "trip-in");
    },

    cancelForm() {
      if (!deps) return;
      if (state.editing && state.tripId) this.open(state.tripId);
      else this.open();
    },

    create() {
      const d = need();
      state.view = "form";
      state.editing = false;
      state.tripId = "";
      state.formStep = 1;
      state.formErrors = {};
      state.formInterests = new Set();
      state.formDraft = {
        city: (d.store.data.settings && d.store.data.settings.lastCity) || "",
        title: "",
        startDate: "",
        endDate: "",
        companions: "",
        notes: "",
        budget: "",
      };
      if (d.app.current !== "trips") d.app.go("trips");
      else this.render();
      resetScroll();
      focusStepField();
    },

    edit(id) {
      const d = need();
      const trip = d.aiStore.getItinerary(id);
      if (!trip) {
        d.toast.show("行程找不到了");
        return;
      }
      state.view = "form";
      state.editing = true;
      state.tripId = trip.id;
      state.formStep = 1;
      state.formErrors = {};
      state.formInterests = new Set(Array.isArray(trip.interests) ? trip.interests : []);
      state.formDraft = {
        city: trip.city || "",
        title: trip.title || "",
        startDate: trip.startDate || "",
        endDate: trip.endDate || "",
        companions: trip.companions || "",
        notes: trip.notes || "",
        budget: trip.budget || "",
      };
      if (d.app.current !== "trips") d.app.go("trips");
      else this.render();
      resetScroll();
      focusStepField();
    },

    datePreset(kind) {
      if (state.view !== "form" || state.formStep !== 1) return;
      syncDraft();
      const draft = state.formDraft || (state.formDraft = {});
      const today = parseDate(todayKey());
      if (!today) return;
      let start, end;
      if (kind === "weekend") {
        const gap = (6 - today.getDay() + 7) % 7;
        start = addDays(today, gap);
        end = addDays(start, 1);
      } else {
        const length = kind === "5" ? 5 : 3;
        start = today;
        end = addDays(today, length - 1);
      }
      draft.startDate = dateKey(start);
      draft.endDate = dateKey(end);
      state.formErrors = {};
      const startNode = el("tc-start");
      const endNode = el("tc-end");
      if (startNode) startNode.value = draft.startDate;
      if (endNode) endNode.value = draft.endDate;
      document.querySelectorAll("#trip-body .trip-field-err").forEach(node => node.remove());
      document.querySelectorAll("#trip-body .trip-field.has-err").forEach(node => node.classList.remove("has-err"));
      document.querySelectorAll("#trip-body .trip-chip[data-preset]").forEach(chip => {
        chip.setAttribute("aria-pressed", String(chip.dataset.preset === kind));
      });
    },

    pickCompanion(text) {
      const draft = state.formDraft || (state.formDraft = {});
      draft.companions = text;
      const node = el("tc-companions");
      if (node) node.value = text;
      document.querySelectorAll("#trip-body .trip-chip[data-companion]").forEach(chip => {
        chip.setAttribute("aria-pressed", String(chip.dataset.companion === text));
      });
    },

    pickBudget(amount) {
      const draft = state.formDraft || (state.formDraft = {});
      draft.budget = amount;
      const node = el("tc-budget");
      if (node) node.value = String(amount);
      document.querySelectorAll("#trip-body .trip-chip[data-budget]").forEach(chip => {
        chip.setAttribute("aria-pressed", String(Number(chip.dataset.budget) === amount));
      });
    },

    prevStep() {
      if (state.view !== "form") return;
      syncDraft();
      if (state.formStep > 1) state.formStep -= 1;
      state.formErrors = {};
      this.render();
      resetScroll();
    },

    nextStep() {
      if (state.view !== "form") return;
      syncDraft();
      if (!validateStep(state.formStep)) {
        this.render();
        return;
      }
      if (state.formStep >= 3) {
        this.save(true);
        return;
      }
      state.formStep += 1;
      this.render();
      resetScroll();
    },

    save(andPlan) {
      const d = need();
      syncDraft();
      if (!validateStep(1)) {
        state.formStep = 1;
        this.render();
        resetScroll();
        return;
      }
      const draft = state.formDraft || {};
      const span = daySpan(draft.startDate, draft.endDate);
      const length = draft.startDate && draft.endDate && span >= 0 ? span + 1 : 1;
      const patch = {
        city: draft.city,
        title: (draft.title || "").trim() || draft.city + " " + length + " 天",
        startDate: draft.startDate || "",
        endDate: draft.endDate || "",
        companions: draft.companions || "",
        notes: draft.notes || "",
        budget: Math.max(0, Number(draft.budget) || 0),
        interests: Array.from(state.formInterests),
      };
      const hasDates = !!(parseDate(patch.startDate) && parseDate(patch.endDate));
      let record = null;
      if (state.editing && state.tripId) {
        const existing = d.aiStore.getItinerary(state.tripId);
        if (!existing) {
          d.toast.show("行程找不到了");
          return;
        }
        if (hasDates) patch.days = alignDays(existing.days, patch.startDate, length);
        record = d.aiStore.updateItinerary(state.tripId, patch);
      } else {
        if (hasDates) patch.days = alignDays([], patch.startDate, length);
        patch.checklist = DEFAULT_CHECKLIST.map(text => ({ text: text, done: false }));
        record = d.aiStore.addItinerary(patch);
      }
      if (!record) {
        d.toast.show("保存没成功");
        return;
      }
      const wasEditing = state.editing;
      state.view = "detail";
      state.tripId = record.id;
      state.tab = defaultTab(statusOf(record).key);
      state.editing = false;
      state.formStep = 1;
      state.formErrors = {};
      state.weather = null;
      state.weatherKey = "";
      this.render();
      resetScroll();
      d.toast.show(wasEditing ? "行程已保存" : "行程建好了");
      loadWeather(record);
      this.renderHomeCard();
      if (andPlan) this.plan(record.id);
    },

    async remove(id) {
      const d = need();
      const ok = d.sheet && d.sheet.confirm
        ? await d.sheet.confirm("删除这条行程吗？删掉后不能恢复。", "删除", true)
        : window.confirm("删除这条行程吗？");
      if (!ok) return;
      d.aiStore.removeItinerary(id);
      state.view = "list";
      state.tripId = "";
      state.editing = false;
      state.weather = null;
      state.weatherKey = "";
      this.render();
      resetScroll();
      d.toast.show("行程已删除");
      this.renderHomeCard();
    },

    mergePlan(id, planDays) {
      const trip = deps.aiStore.getItinerary(id);
      const list = Array.isArray(planDays) ? planDays : [];
      if (!trip) return list;
      const length = Math.max(tripLength(trip), list.length, 1);
      return alignDays(list, trip.startDate, length);
    },

    setTab(key) {
      if (!validTab(key)) return;
      state.tab = key;
      state.showTodayDone = false;
      keepScroll(() => this.render());
    },

    toggleTodayDone() {
      state.showTodayDone = !state.showTodayDone;
      keepScroll(() => this.render());
    },

    navigate() {
      this.dockNav();
    },

    completeNext() {
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const next = todayPending(trip)[0];
      if (!next) {
        d.toast.show("今天的站点都完成了");
        return;
      }
      next.stop.done = true;
      d.aiStore.updateItinerary(trip.id, { days: trip.days });
      keepScroll(() => this.render());
      d.toast.show("完成了 " + next.stop.name);
    },

    dockExpense() {
      this.setTab("expense");
      const node = el("tc-exp-amount");
      if (node) setTimeout(() => node.focus({ preventScroll: true }), 0);
    },

    dockAddStop() {
      const trip = currentDetail();
      if (!trip) return;
      const record = todayRecord(trip);
      this.addStop(record ? record.index : 0);
    },

    dockNav() {
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const next = nextStopOf(trip);
      if (!next) {
        d.toast.show("还没有要去的站点");
        return;
      }
      openAmap(trip, next.stop);
    },

    addExpense() {
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const amount = Number(readField("tc-exp-amount"));
      if (!Number.isFinite(amount) || amount <= 0) {
        d.toast.show("先填一个金额");
        return;
      }
      const category = readField("tc-exp-cat") || EXPENSE_CATEGORIES[0];
      trip.expenses.push({
        date: todayKey(),
        category: category,
        amount: amount,
        note: readField("tc-exp-note").trim(),
        paid: true,
      });
      d.aiStore.updateItinerary(trip.id, { expenses: trip.expenses });
      paintPanel();
      d.toast.show("已记一笔");
    },

    toggleExpense(id) {
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const expense = trip.expenses.find(item => item && item.id === id);
      if (!expense) return;
      expense.paid = expense.paid === false;
      d.aiStore.updateItinerary(trip.id, { expenses: trip.expenses });
      paintPanel();
    },

    toggleBooking(kind, index) {
      if (kind !== "hotels" && kind !== "flights" && kind !== "trains") return;
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const list = trip[kind];
      const item = Array.isArray(list) ? list[index] : null;
      if (!item || typeof item !== "object") return;
      const booked = bookingOf(item).status !== "booked";
      const next = list.slice();
      next[index] = Object.assign({}, item, { booking: { status: booked ? "booked" : "pending", at: booked ? Date.now() : null } });
      const patch = {};
      patch[kind] = next;
      d.aiStore.updateItinerary(trip.id, patch);
      keepScroll(() => this.render());
      d.toast.show(booked ? "已标记为已预订" : "已改回待预订");
    },

    /* 行程里的站点直接听讲解（不用先拍照） */
    guideStop(dayIndex, stopIndex) {
      const trip = currentDetail();
      const day = trip && Array.isArray(trip.days) ? trip.days[dayIndex] : null;
      const stop = day && Array.isArray(day.stops) ? day.stops[stopIndex] : null;
      if (!stop || !stop.name || !window.Guide || !Guide.openPlace) return;
      Guide.openPlace({ name: stop.name, city: trip.city || "", province: trip.province || "" });
    },

    /* 「今天」面板上的下一站讲解 */
    guideNext() {
      const trip = currentDetail();
      const next = trip ? todayPending(trip)[0] : null;
      if (next) this.guideStop(next.dayIndex, next.stopIndex);
    },

    /* 把一个地点加进行程（附近页、探索结果都可以调）：旅行中加到今天，还没出发加到第一个没走完的日子；
       行程一天都没有时按今天新建。只动当前这条行程，没有就返回 false，由调用方提示先新建。 */
    appendStop(place) {
      const d = need();
      const name = String(place && place.name ? place.name : "").trim().slice(0, 40);
      if (!name) return false;
      const trip = this.currentTrip();
      if (!trip) return false;
      const days = (Array.isArray(trip.days) ? trip.days : []).map(day =>
        Object.assign({}, day, { stops: day && Array.isArray(day.stops) ? day.stops.slice() : [] }));
      const today = todayKey();
      let index = days.findIndex(day => day.date === today);
      if (index < 0) index = days.findIndex(day => day.stops.some(stop => stop && !stop.done));
      if (index < 0) {
        days.push({ date: today, theme: "随性走走", stops: [] });
        index = days.length - 1;
      }
      const lat = Number(place.lat);
      const lng = Number(place.lng);
      days[index].stops.push({
        name: name,
        time: "",
        note: clipText(place.description || place.address || "", 48),
        poiId: place.id ? String(place.id).slice(0, 40) : "",
        lat: Number.isFinite(lat) ? lat : "",
        lng: Number.isFinite(lng) ? lng : "",
        done: false,
      });
      const saved = d.aiStore.updateItinerary(trip.id, { days: days });
      if (!saved) return false;
      if (d.app.current === "trips") this.render();
      this.renderHomeCard();
      return true;
    },

    removeExpense(id) {
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const index = trip.expenses.findIndex(item => item && item.id === id);
      if (index < 0) return;
      trip.expenses.splice(index, 1);
      d.aiStore.updateItinerary(trip.id, { expenses: trip.expenses });
      paintPanel();
      d.toast.show("这笔已删掉");
    },

    addCheck() {
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const text = readField("tc-check-new").trim();
      if (!text) return;
      trip.checklist.push({ text: text, done: false });
      d.aiStore.updateItinerary(trip.id, { checklist: trip.checklist });
      paintPanel();
      const next = el("tc-check-new");
      if (next) next.focus({ preventScroll: true });
    },

    toggleCheck(id) {
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const item = trip.checklist.find(entry => entry && entry.id === id);
      if (!item) return;
      item.done = !item.done;
      d.aiStore.updateItinerary(trip.id, { checklist: trip.checklist });
      paintPanel();
    },

    removeCheck(id) {
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const index = trip.checklist.findIndex(entry => entry && entry.id === id);
      if (index < 0) return;
      trip.checklist.splice(index, 1);
      d.aiStore.updateItinerary(trip.id, { checklist: trip.checklist });
      paintPanel();
    },

    removeStop(dayIndex, stopIndex) {
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const day = trip.days[dayIndex];
      if (!day || !Array.isArray(day.stops) || !day.stops[stopIndex]) return;
      const go = () => {
        day.stops.splice(stopIndex, 1);
        d.aiStore.updateItinerary(trip.id, { days: trip.days });
        keepScroll(() => this.render());
        d.toast.show("已删除站点");
      };
      const ask = d.sheet && d.sheet.confirm
        ? d.sheet.confirm("删除这个站点？", "删除", true)
        : Promise.resolve(window.confirm("删除这个站点？"));
      Promise.resolve(ask).then(ok => { if (ok) go(); });
    },

    toggleStop(dayIndex, stopIndex) {
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const day = trip.days[dayIndex];
      const stop = day && Array.isArray(day.stops) ? day.stops[stopIndex] : null;
      if (!stop) return;
      stop.done = !stop.done;
      d.aiStore.updateItinerary(trip.id, { days: trip.days });
      keepScroll(() => this.render());
    },

    addStop(dayIndex) {
      const d = need();
      const trip = currentDetail();
      if (!trip) return;
      const day = trip.days[dayIndex];
      if (!day) {
        d.toast.show(trip.days.length ? "没有这一天" : "先编辑行程补上日期");
        return;
      }
      const ask = d.sheet && d.sheet.input
        ? d.sheet.input({ title: "加一个站点", placeholder: "例如 河坊街", okText: "加入" })
        : Promise.resolve(window.prompt("加一个站点", ""));
      Promise.resolve(ask).then(name => {
        const text = (name || "").trim();
        if (!text) return;
        if (!Array.isArray(day.stops)) day.stops = [];
        day.stops.push({ name: text, time: "", note: "", done: false });
        d.aiStore.updateItinerary(trip.id, { days: trip.days });
        keepScroll(() => this.render());
        d.toast.show("已加入站点");
      });
    },

    plan(id) {
      const d = need();
      const trip = requireTrip(id);
      if (!trip) return;
      if (!window.Explore || typeof window.Explore.openPrefill !== "function") {
        d.toast.show("AI 探索暂不可用");
        return;
      }
      window.Explore.openPrefill({
        city: trip.city,
        startDate: trip.startDate,
        endDate: trip.endDate,
        interests: Array.isArray(trip.interests) ? trip.interests : [],
        tripId: trip.id,
      });
    },

    weather(id) {
      const trip = requireTrip(id);
      if (trip) loadWeather(trip);
    },

    async share(id) {
      const d = need();
      const trip = requireTrip(id);
      if (!trip) return;
      const mode = await deliverText(shareText(trip), trip.title || trip.city || "我的行程", "分享行程");
      if (mode === "clipboard" || mode === "textarea") d.toast.show("行程已复制，可以粘贴给同行的人");
      else if (mode === "sheet") d.toast.show("长按上面的文字复制");
      else if (mode === "failed") d.toast.show("分享没成功，稍后再试");
    },

    /* 同游者闭环：把行程编码进 #trip= 链接，对方打开即导入为一条新行程。
       返回 false 只表示「没生成链接」（长度超限），复制结果走 toast。 */
    shareLink(id) {
      const d = need();
      const trip = requireTrip(id);
      if (!trip) return false;
      const encoded = encodePayload(sharePayload(trip));
      if (encoded.length > SHARE_LINK_MAX) {
        d.toast.show("行程太长，改用「分享行程」复制文本");
        return false;
      }
      const link = location.origin + location.pathname + "#trip=" + encoded;
      void deliverText(link, trip.title || "同行链接", "复制同行链接").then(mode => {
        if (mode === "clipboard" || mode === "textarea") d.toast.show("链接已复制，发给同行的人即可导入");
        else if (mode === "sheet") d.toast.show("长按上面的文字复制");
        else if (mode === "failed") d.toast.show("分享没成功，稍后再试");
      });
      return true;
    },

    /* 共享行程复用这里的复制降级与重绘，避免各写一套 */
    copyText(text, shareTitle, sheetTitle) {
      return deliverText(text, shareTitle, sheetTitle);
    },

    /* 远端数据覆盖本地后重绘；id 为空表示「当前视图都刷新」 */
    refresh(id) {
      if (!deps) return;
      if (state.view === "detail" && (!id || state.tripId === id)) keepScroll(() => this.render());
      else if (state.view === "list") this.render();
    },

    /* 创建共享行程后本地 id 变成服务端 roomId，正在看的详情要跟着换键 */
    rekey(oldId, newId) {
      if (state.tripId !== oldId) return;
      state.tripId = newId;
      keepScroll(() => this.render());
    },

    exportBook(id) {
      const d = need();
      const trip = requireTrip(id);
      if (!trip) return;
      d.app.go("print");
      d.toast.show("把这一程做成绘本");
    },

    currentTrip() {
      const trips = deps ? deps.aiStore.listItineraries() : [];
      const ongoing = trips
        .filter(trip => trip && statusOf(trip).key === "ongoing")
        .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
      if (ongoing.length) return ongoing[0];
      const upcoming = trips
        .filter(trip => trip && statusOf(trip).key === "upcoming")
        .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
      return upcoming.length ? upcoming[0] : null;
    },

    /* 首页固定胶囊：主入口，比 #trip-now 卡片更靠拇指 */
    renderPill() {
      const node = el("trip-pill");
      if (!node || !deps) return;
      const tab = deps.app.current;
      const mini = el("home-mini");
      const miniShown = tab === "home" && !!mini && mini.classList.contains("show");
      const hidden = !tab || miniShown || tab === "trips" || tab === "camera" || tab === "print" || tab === "onboarding";
      node.hidden = hidden;
      if (hidden) return;
      const main = node.querySelector(".tp-main");
      const go = node.querySelector(".tp-go");
      const dot = node.querySelector(".tp-dot");
      if (!main || !go || !dot) return;
      const trip = this.currentTrip();
      if (!trip) {
        dot.dataset.state = "none";
        main.textContent = "计划一次旅行";
        go.textContent = "去计划";
        return;
      }
      const status = statusOf(trip);
      dot.dataset.state = status.key;
      if (status.key === "ongoing") {
        const pending = todayPending(trip);
        const stop = pending.length ? pending[0].stop : null;
        main.textContent = "旅行中 第 " + (daySpan(trip.startDate, todayKey()) + 1) + " 天 · " + (stop ? stop.name : "今天没有安排");
      } else if (status.key === "upcoming") {
        main.textContent = status.label + " · " + (trip.city || "城市待定");
      } else {
        main.textContent = (trip.city || "城市待定") + " · " + status.label;
      }
      go.textContent = "查看";
    },

    openPill() {
      const trip = this.currentTrip();
      if (trip) this.open(trip.id);
      else this.create();
    },

    /* 首页卡片下面的第二行：行前听讲解 / 行中旅伴提醒（Companion 给）+ 抬眼看看入口 */
    homeExtraHtml(trip) {
      const companion = window.Companion && typeof Companion.blockHtml === "function"
        ? `<div class="cp-slot" id="companion-row">${Companion.blockHtml(trip)}</div>`
        : "";
      /* 行程还没开始、又有能踩点的第一站：点进去看的是第一站周围，入口就照实写，不让人以为是看脚下 */
      const eye = !canNearby() ? ""
        : `<button type="button" class="home-eye" onclick="Nearby.open()"><i data-icon="compass" data-size="15"></i><span>${esc(!!trip && statusOf(trip).key === "upcoming" && !!Nearby.hasAnchor(trip)
          ? "抬眼看看 · 先看看第一站周围" : "抬眼看看，附近有什么")}</span><em aria-hidden="true">›</em></button>`;
      return companion + eye;
    },

    renderHomeCard() {
      const box = el("trip-now");
      if (!box || !deps) return;
      const trip = this.currentTrip();
      if (!trip) {
        box.innerHTML = `<div class="trip-now">
          <div class="tn-main"><b>计划下一次旅行</b><span>建一条行程，行前到行后都在这里</span></div>
          <button type="button" class="tn-go" onclick="TripCenter.create()">新建</button>
        </div>` + this.homeExtraHtml(null);
      } else {
        const status = statusOf(trip);
        let line = trip.city || "城市待定";
        if (status.key === "ongoing") {
          const pending = todayPending(trip);
          const stop = pending.length ? pending[0].stop : null;
          const prefix = trip.city ? trip.city + " · " : "";
          line = prefix + (stop ? (stop.time ? stop.time + " " : "") + stop.name : "今天就随性走走");
        } else if (status.key === "upcoming") {
          line = (trip.city || "城市待定") + " · " + rangeText(trip);
        }
        box.innerHTML = `<div class="trip-now">
          <div class="tn-main"><b>${esc(status.label)}</b><span>${esc(line)}</span></div>
          <button type="button" class="tn-go" onclick="TripCenter.open('${esc(trip.id)}')">查看</button>
        </div>` + this.homeExtraHtml(trip);
      }
      need().iconify.apply(box);
      this.renderPill();
    },
  };

  window.TripCenter = api;
})();
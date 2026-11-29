/* AI 目的地探索：城市/日期/兴趣 → /api/ai/explore → 路线 · POI · 酒店 · 机票 → 加入行程 */
"use strict";

const Explore = (() => {

  const TIMEOUT_MS = 180000;
  const ASK_TIMEOUT_MS = 60000;

  /* 评审/路演时一键可点的示例：覆盖"相对日期 + 出发地 + 目的地 + 同行人 + 天数"几种说法 */
  const EXAMPLES = [
    "下周六从武汉去杭州，带爸妈玩两天",
    "这周末去成都吃火锅，预算一千",
    "后天从北京去西安，想看博物馆",
  ];

  /* 后端是否支持某项能力（/api/ai/health 的 features）；旧版服务端没有 features，新入口一律不显示 */
  function hasFeature(name) {
    const health = window.AI_HEALTH;
    return !!(health && Array.isArray(health.features) && health.features.includes(name));
  }

  /* 兴趣上限由 /health 下发，前端不复制后端规则 */
  function maxInterests() {
    const health = window.AI_HEALTH;
    const limit = health && health.maxInterests;
    return Number.isInteger(limit) && limit > 0 ? limit : 0;
  }
  const FIELDS = {
    "xp-city": "city",
    "xp-start": "startDate",
    "xp-end": "endDate",
    "xp-origin": "origin",
    "xp-budget": "maxPrice",
    "xp-notes": "notes",
  };
  const ERRORS = {
    flyai_unavailable: "飞猪数据暂时不可用，请稍后重试",
    rate_limited: "请求太频繁，请稍后再试",
    bad_request: "请检查城市与日期",
    flyai_timeout: "飞猪响应超时，请稍后重试",
  };
  const DEGRADED = {
    "hotels:no-date": "填入住日期可查酒店",
    "flights:no-date": "填出发日期与出发地可查机票",
    "trains:no-date": "填出发日期与出发地可查高铁",
    "hotels:unavailable": "酒店暂时没查上来，可稍后重试",
    "flights:unavailable": "机票暂时没查上来，可稍后重试",
    "trains:unavailable": "车票暂时没查上来，可稍后重试",
    "ai_not_configured": "AI 路线生成未开通，当前用规则编排",
    "ai_upstream_error": "AI 路线生成这次没成功（模型服务暂时不可用），当前路线按飞猪热度与你的兴趣编排",
    "ai_timeout": "AI 路线生成超时，当前路线按飞猪热度与你的兴趣编排",
  };
  const PROVIDER_NONE_NOTE = "当前未开通 AI 路线生成，已按你的兴趣用规则安排行程。";
  const POI_PREFIX = "poi:";
  /* 对话式规划：城市与玩法都用可点的胶囊兜底，用户一个字都不用打 */
  const CITY_CHIPS = ["杭州", "成都", "西安", "厦门", "大理", "青岛"];
  const DAY_CHIPS = [["2 天", 2], ["3 天", 3], ["4 天", 4], ["还没定", 0]];
  /* 加载步骤只表达"正在做什么"，不伪造百分比 */
  const LOADING_STEPS = ["正在检索真实飞猪数据", "正在编排每日路线", "正在整理结果"];
  const STEP_GATES_MS = [9000, 26000];

  const state = {
    phase: "idle",
    result: null,
    lastRequestId: "",
    interests: new Set(),
    tripId: "",
    step: 0,
    picked: { hotels: [], flights: [], trains: [] },
    form: { city: "", startDate: "", endDate: "", origin: "", maxPrice: "", notes: "" },
    demoAt: "",
    asking: false,     /* 一句话正在解析 */
    askText: "",       /* 输入框里的原话（重渲染后回填） */
    heard: "",         /* 已据此探索过的原话：结果头回显"你说…" */
    parsedBy: "",
    advice: null,      /* 飞猪 AI 建议：{ phase: loading|ok|error, text, query } */
    /* 对话式：消息流 + 正在等用户回答的问题（city / days / style / run） */
    chat: [],
    pending: "",
    days: 0,
  };

  let controller = null;
  let askCtrl = null;
  let adviceCtrl = null;
  let planId = "";
  let stepTimer = null;
  const REQUIRED_DEPS = ["store", "aiStore", "toast", "iconify", "escapeHtml", "app"];
  let deps = null;

  function need() {
    if (!deps) throw new Error("Explore not initialized");
    return deps;
  }

  function esc(value) {
    return need().escapeHtml(value == null ? "" : String(value));
  }

  function clipText(value, limit) {
    const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    return text.length > limit ? text.slice(0, limit) + "…" : text;
  }

  /* 兴趣标签唯一来源是 /health 的 interests；未取到就不渲染，绝不回退到前端硬编码 */
  function interests() {
    const health = window.AI_HEALTH;
    const list = health && health.interests;
    if (!Array.isArray(list)) return [];
    return list.filter(name => typeof name === "string" && name);
  }

  function httpsUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" ? url.href : "";
    } catch (e) {
      return "";
    }
  }

  function imgUrl(value) {
    if (typeof value !== "string" || !value.trim()) return "";
    try {
      const url = new URL(value, window.location.href);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
    } catch (e) {
      return "";
    }
  }

  /* 飞猪的 lat/lng 偶尔是数字字符串；空值不能落进 Number() 的 0 */
  function coord(value, limit) {
    if (value === null || value === undefined || value === "") return null;
    const num = Number(value);
    if (!Number.isFinite(num) || num < -limit || num > limit) return null;
    return num;
  }

  function mapUrl(poi) {
    const lat = coord(poi.lat, 90);
    const lng = coord(poi.lng, 180);
    if (lat === null || lng === null) return "";
    const name = poi.name == null ? "" : String(poi.name);
    return `https://uri.amap.com/marker?position=${lng},${lat}&name=${encodeURIComponent(name)}&callnative=1`;
  }

  /* 日期写成「12月5日」这样的短格式（与行程列表一致，页头一行放得下）；不是今年的才带年份 */
  function shortDay(value, withYear) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return value;
    const parts = value.slice(0, 10).split("-");
    return (withYear ? parts[0] + "年" : "") + Number(parts[1]) + "月" + Number(parts[2]) + "日";
  }

  function rangeText(start, end) {
    if (!start && !end) return "日期待定";
    const thisYear = new Date().getFullYear();
    const otherYear = value => value && Number(value.slice(0, 4)) !== thisYear;
    const a = start ? shortDay(start, otherYear(start)) : "";
    const b = end ? shortDay(end, otherYear(end)) : "";
    if (start && end) return a + " — " + b;
    if (start) return a + " 出发";
    return "至 " + b;
  }

  function toggleInterest(name) {
    if (!interests().includes(name)) return;
    if (state.interests.has(name)) {
      state.interests.delete(name);
    } else {
      if (state.interests.size >= maxInterests()) {
        need().toast.show(`最多选 ${maxInterests()} 个兴趣`);
        return;
      }
      state.interests.add(name);
    }
    document.querySelectorAll("#explore-body button.xp-chip[data-interest]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(state.interests.has(btn.dataset.interest)));
    });
  }

  function readForm() {
    Object.keys(FIELDS).forEach((id) => {
      const el = document.getElementById(id);
      if (el) state.form[FIELDS[id]] = el.value;
    });
  }

  function bind(body) {
    if (body.dataset.xpBound === "1") return;
    body.dataset.xpBound = "1";
    body.addEventListener("input", (event) => {
      const key = FIELDS[event.target.id];
      if (key) state.form[key] = event.target.value;
    });
    body.addEventListener("click", (event) => {
      const chip = event.target.closest("button.xp-chip[data-interest]");
      if (chip) toggleInterest(chip.dataset.interest);
      /* 对话里的胶囊：城市 / 天数 / 玩法 / 示例 / 开始排 */
      const pick = event.target.closest("button.xq-chip[data-pick]");
      if (pick) Explore.pick(pick.dataset.pick, pick.dataset.value);
      const say = event.target.closest("button.xp-example[data-say]");
      if (say) Explore.example(say.dataset.say);
      const guide = event.target.closest("button.xp-stop-guide[data-stop]");
      if (guide) Explore.guideStop(guide.dataset.stop);
    });
  }

  /* ===================== 对话式规划 =====================
     不再让用户对着一排输入框填空：一句话说清意图，AI 只问缺的那一两件事，
     而且每个问题都配可点的胶囊 —— 懒人只需要点头。 */

  function ymd(date) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  /* 最近的周六（今天就是周六就用今天）；"2 天"=周六到周日 */
  function weekendStart() {
    const now = new Date();
    const add = (6 - now.getDay() + 7) % 7;
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + add);
  }

  function setDays(days) {
    state.days = days;
    if (!days) {
      state.form.startDate = "";
      state.form.endDate = "";
      return;
    }
    const start = state.form.startDate ? new Date(state.form.startDate + "T00:00:00") : weekendStart();
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + days - 1);
    state.form.startDate = ymd(start);
    state.form.endDate = ymd(end);
  }

  function seedChat() {
    if (state.chat.length) return;
    state.chat.push({
      role: "ai",
      text: "想去哪儿？说一句就行，比如“下周末去杭州，带爸妈”。剩下的我来问，你只管点头。",
      chips: EXAMPLES.map((text) => ({ kind: "say", value: text, label: text })),
    });
  }

  function chatBodyHtml() {
    const rows = state.chat.map((msg) => {
      if (msg.role === "me") {
        return `<div class="xq-row me"><div class="xq-bubble xq-me">${esc(msg.text)}</div></div>`;
      }
      const chips = (msg.chips || []).length
        ? `<div class="xq-chips">${msg.chips.map((c) => `<button type="button" class="xq-chip" data-pick="${esc(c.kind)}" data-value="${esc(c.value)}">${esc(c.label)}</button>`).join("")}</div>`
        : "";
      return `<div class="xq-row ai"><span class="xq-avatar" aria-hidden="true"><i data-icon="sparkles" data-size="14"></i></span><div class="xq-main"><div class="xq-bubble xq-ai">${esc(msg.text)}</div>${chips}</div></div>`;
    }).join("");
    const typing = state.asking
      ? `<div class="xq-row ai"><span class="xq-avatar" aria-hidden="true"><i data-icon="sparkles" data-size="14"></i></span><div class="xq-main"><div class="xq-bubble xq-ai xq-typing"><b></b><b></b><b></b></div></div></div>`
      : "";
    return rows + typing;
  }

  function chatHtml() {
    seedChat();
    const canParse = hasFeature("explore.parse");
    return `<section class="xq-talk">
      <header class="xq-intro">
        <span class="xq-kicker">AI 旅行搭子</span>
        <p>说一句就行，剩下的我来问</p>
      </header>
      <details class="xq-manual">
        <summary>条件我自己填</summary>
        ${formHtml()}
      </details>
      <div class="xq-chat" id="xq-chat" aria-live="polite">${chatBodyHtml()}</div>
      ${canParse ? "" : `<p class="xq-note">这台服务端没开通一句话解析，先在「条件我自己填」里选城市。</p>`}
      <div class="xq-composer">
        <input id="xq-input" type="text" maxlength="60" autocomplete="off" enterkeyhint="send" placeholder="说说想去哪，或者回答上面的问题" onkeydown="if(event.key==='Enter'){event.preventDefault();Explore.chatSend();}">
        <button type="button" class="xq-send" id="xq-send" onclick="Explore.chatSend()" aria-label="发送"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </div>
    </section>`;
  }

  function askCity() {
    state.pending = "city";
    state.chat.push({
      role: "ai",
      text: "先定个落脚的城市？点一个，或者直接说地名。",
      chips: CITY_CHIPS.map((name) => ({ kind: "city", value: name, label: name })),
    });
  }

  function askDays() {
    state.pending = "days";
    const city = state.form.city || "那儿";
    state.chat.push({
      role: "ai",
      text: `${city}，记下了。想玩几天？`,
      chips: DAY_CHIPS.map(([label, days]) => ({ kind: "days", value: String(days), label })),
    });
  }

  function askStyle() {
    state.pending = "style";
    const names = interests().slice(0, 5);
    if (!names.length) return finishChat();
    state.chat.push({
      role: "ai",
      text: "这趟想怎么玩？选一个，或者说“随便”。",
      chips: names.map((name) => ({ kind: "style", value: name, label: name }))
        .concat([{ kind: "style", value: "__skip", label: "随便走走" }]),
    });
  }

  function summaryText() {
    const bits = [state.form.city || "目的地待定"];
    if (state.days) bits.push(state.days + " 天");
    else if (state.form.startDate) bits.push(rangeText(state.form.startDate, state.form.endDate));
    else bits.push("日期待定");
    if (state.form.origin) bits.push("从" + state.form.origin + "出发");
    const picked = Array.from(state.interests);
    if (picked.length) bits.push(picked.join(" · "));
    return bits.join(" · ");
  }

  function finishChat() {
    state.pending = "";
    if (!state.form.city) return askCity();
    state.chat.push({ role: "ai", text: `${summaryText()}。我先排一版，不合适你再说。` });
    state.asking = false;
    Explore.render();
    setTimeout(() => Explore.run({ prefilled: true }), 280);
  }

  function advance() {
    if (state.pending) return;
    if (!state.form.city) {
      askCity();
      return Explore.render();
    }
    if (!state.form.startDate && !state.daysAsked) {
      state.daysAsked = true;
      askDays();
      return Explore.render();
    }
    if (!state.interests.size && !state.styleAsked && maxInterests() > 0) {
      state.styleAsked = true;
      askStyle();
      return Explore.render();
    }
    finishChat();
  }

  function pickChat(kind, value) {
    if (kind === "say") return Explore.chatSend(value);
    if (kind === "go") return finishChat();
    if (kind === "city") {
      state.form.city = value;
      state.chat.push({ role: "me", text: value });
      state.pending = "";
      return advance();
    }
    if (kind === "days") {
      const days = Number(value) || 0;
      const label = (DAY_CHIPS.find(([, d]) => d === days) || [value + " 天"])[0];
      setDays(days);
      state.chat.push({ role: "me", text: label });
      state.pending = "";
      return advance();
    }
    if (kind === "style") {
      const skip = value === "__skip";
      if (!skip) state.interests.add(value);
      state.styleAsked = true;
      state.chat.push({ role: "me", text: skip ? "随便走走" : value });
      state.pending = "";
      return advance();
    }
  }

  /* 保留给旧入口：一句话入口的按钮仍叫 ask */
  function askHtml() {
    return "";
  }

  function paintAskBusy() { /* 对话式：忙碌态由 typing 气泡承担 */ }


  /* 极简 Markdown：标题、无序/有序列表、段落。原文先整体转义，再认有限几种行内语法；
     链接只放行 https，图片只留说明文字——飞猪 AI 的回答绝不原样进 innerHTML */
  function inlineMd(escaped) {
    return escaped
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, (match, label, href) => {
        const safe = href.replace(/["<>]/g, "");
        return `<a href="${safe}" target="_blank" rel="noopener">${label}</a>`;
      })
      /* 不是 https 的链接只留文字，不把 "[x](javascript:…)" 这种原文露给用户 */
      .replace(/\[([^\]]+)\]\((?!\s)[^\s)]*\)/g, "$1")
      .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
      .replace(/`([^`\n]+)`/g, "$1");
  }

  function markdownHtml(text) {
    const lines = String(text == null ? "" : text).split(/\r?\n/);
    const out = [];
    let list = "";
    const close = () => {
      if (list) out.push(`</${list}>`);
      list = "";
    };
    lines.forEach(line => {
      const raw = line.trim();
      if (!raw) {
        close();
        return;
      }
      const heading = /^(#{1,4})\s+(.+)$/.exec(raw);
      if (heading) {
        close();
        out.push(`<p class="xa-h">${inlineMd(esc(heading[2]))}</p>`);
        return;
      }
      const bullet = /^[-*•]\s+(.+)$/.exec(raw);
      if (bullet) {
        if (list !== "ul") {
          close();
          out.push("<ul>");
          list = "ul";
        }
        out.push(`<li>${inlineMd(esc(bullet[1]))}</li>`);
        return;
      }
      const ordered = /^\d+[.、)]\s*(.+)$/.exec(raw);
      if (ordered) {
        if (list !== "ol") {
          close();
          out.push("<ol>");
          list = "ol";
        }
        out.push(`<li>${inlineMd(esc(ordered[1]))}</li>`);
        return;
      }
      close();
      out.push(`<p>${inlineMd(esc(raw))}</p>`);
    });
    close();
    return out.join("");
  }

  /* 飞猪 AI 建议：问的不是"排行程"而是"该怎么玩/住哪方便"时，原句直接问飞猪 */
  function adviceHtml() {
    const advice = state.advice;
    if (!advice) return "";
    const head = `<section class="xp-advice"><h3>飞猪 AI 建议</h3><p class="xa-q">${esc(advice.query)}</p>`;
    if (advice.phase === "loading") {
      return head + `<div class="ai-skeleton"></div><div class="ai-skeleton"></div><div class="ai-skeleton"></div></section>`;
    }
    const text = String(advice.text == null ? "" : advice.text).trim();
    if (advice.phase === "error" || !text) {
      return head + `<p class="xa-empty">飞猪这次没答上来。换个问法，或者直接在下面选城市。</p></section>`;
    }
    return head + `<div class="xa-body">${markdownHtml(text)}</div>`
      + `<p class="xa-note">内容由飞猪 AI 生成，价格与开放时间以预订页为准</p></section>`;
  }

  function applyForm(form) {
    ["city", "startDate", "endDate", "origin", "maxPrice", "notes"].forEach((key) => {
      if (form[key] !== undefined && form[key] !== null) state.form[key] = String(form[key]);
    });
    const allowed = interests();
    if (Array.isArray(form.interests)) {
      state.interests = new Set(form.interests.filter((name) => allowed.includes(name)));
    }
  }

  function formHtml() {
    const form = state.form;
    const names = interests();
    const chips = names.length && maxInterests() > 0
      ? `<div class="xp-field"><label>兴趣（最多选 ${maxInterests()} 个）</label><div class="xp-chips">${names.map((name) => {
        const on = state.interests.has(name);
        return `<button type="button" class="xp-chip" data-interest="${esc(name)}" aria-pressed="${on}">${esc(name)}</button>`;
      }).join("")}</div></div>`
      : "";
    return `<div class="xp-form">
      <div class="xp-field"><label for="xp-city">城市</label><input id="xp-city" type="text" value="${esc(form.city)}" placeholder="例如 杭州" autocomplete="off"></div>
      <div class="xp-field"><label for="xp-start">出发日期</label><input id="xp-start" type="date" value="${esc(form.startDate)}"></div>
      <div class="xp-field"><label for="xp-end">返程日期</label><input id="xp-end" type="date" value="${esc(form.endDate)}"></div>
      <div class="xp-field"><label for="xp-origin">出发地</label><input id="xp-origin" type="text" value="${esc(form.origin)}" placeholder="例如 上海" autocomplete="off"></div>
      <div class="xp-field"><label for="xp-budget">每晚预算</label><input id="xp-budget" type="number" min="0" step="50" value="${esc(form.maxPrice)}" placeholder="例如 800"></div>
      <div class="xp-field"><label for="xp-notes">同行与偏好</label><input id="xp-notes" type="text" value="${esc(form.notes)}" placeholder="例如 带娃，少走路"></div>
      ${chips}
    </div>
    <div class="xp-actions">
      <button type="button" class="btn btn-orange" onclick="Explore.run()">开始探索</button>
    </div>`;
  }

  /* 顶部结果头：城市 + 已生成 N 天 + 修改条件 / 加入行程（固定不随内容滚走） */
  function resultHeadHtml(result) {
    const city = result.city || state.form.city;
    const days = result.plan && Array.isArray(result.plan.days) ? result.plan.days.length : 0;
    return `<div class="xp-result-head">
      <div class="xr-text">
        <b>${esc(city)}</b>
        <span>${days ? "已生成 " + days + " 天" : "已生成结果"} · ${esc(rangeText(state.form.startDate, state.form.endDate))}</span>
      </div>
      <button type="button" class="xr-btn" onclick="Explore.edit()">修改条件</button>
      <button type="button" class="xr-cta" onclick="Explore.addPlan()">加入行程</button>
      ${state.demoAt ? `<p class="demo-flag">${esc("演示数据 · 非实时 · 捕获于 " + state.demoAt)}</p>` : ""}
      ${state.heard ? `<p class="xp-heard">你说：「${esc(clipText(state.heard, 40))}」 · ${state.parsedBy === "rule" ? "我只按字面认出了其中的地点和日期，其余可在「修改条件」里补" : "已按它填好条件"}</p>` : ""}
    </div>`;
  }

  /* 探索结果里的同城推广位：只放一条，明确标「推广」，曝光与点击都上报 */
  function paintPromo(city) {
    const slot = document.getElementById("xp-promo-slot");
    if (!slot) return;
    fetch("/api/sync/promos?slot=explore&city=" + encodeURIComponent(city || ""))
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        const promo = data && Array.isArray(data.promos) ? data.promos[0] : null;
        if (!promo) return;
        const href = window.BookingLinks ? window.BookingLinks.httpsUrl(promo.link) : "";
        slot.innerHTML = `<div class="xp-promo">
          <span class="xp-promo-tag">推广</span>
          <div class="xp-promo-main"><b>${esc(promo.title)}</b>${promo.body ? `<span>${esc(promo.body)}</span>` : ""}</div>
          ${href ? `<a class="xp-promo-go" href="${esc(href)}" target="_blank" rel="noopener sponsored">去看看</a>` : ""}
        </div>`;
        if (window.BookingLinks) window.BookingLinks.track("promo_view", { promo: promo.id, channel: "explore", city: city });
        const go = slot.querySelector("a.xp-promo-go");
        if (go && window.BookingLinks) go.addEventListener("click", () => window.BookingLinks.track("promo_click", { promo: promo.id, channel: "explore", city: city }));
      })
      .catch(() => {});
  }

  function resultHtml(result) {
    const pois = (Array.isArray(result.pois) ? result.pois : []).map(poiCard).join("");
    const hotels = (Array.isArray(result.hotels) ? result.hotels : []).map((hotel, index) => hotelCard(hotel, index)).join("");
    const flights = (Array.isArray(result.flights) ? result.flights : []).map((flight, index) => flightCard(flight, index)).join("");
    const trains = (Array.isArray(result.trains) ? result.trains : []).map((train, index) => trainCard(train, index)).join("");
    return resultHeadHtml(result)
      + `<div id="xp-promo-slot"></div>`
      + providerNoneHtml()
      + gapsHtml(result, providerNone())
      + planHtml(result)
      + (pois ? `<section><h3>值得去</h3>${pois}</section>` : "")
      + (hotels ? `<section><h3>住哪儿</h3>${hotels}</section>` : "")
      + (trains ? `<section><h3>坐高铁</h3>${trains}</section>` : "")
      + (flights ? `<section><h3>怎么飞</h3>${flights}</section>` : "")
      ;
  }

  /* 加载态：表单折叠成摘要行，下面三步进度 + 当前步骤文案（三点脉冲由 CSS 给） */
  function foldHtml() {
    const bits = [rangeText(state.form.startDate, state.form.endDate)];
    const names = Array.from(state.interests);
    if (names.length) bits.push(names.join(" · "));
    return `<div class="xp-fold">
      <b>${esc(state.form.city || "城市待定")}</b>
      <span>${esc(bits.join(" · "))}</span>
    </div>`;
  }

  function progressHtml() {
    return `<div class="xp-progress" id="xp-progress" role="status" aria-live="polite"></div>`;
  }

  function paintProgress() {
    const box = document.getElementById("xp-progress");
    if (!box) return;
    box.innerHTML = `<div class="xp-pulse" aria-hidden="true"><i></i><i></i><i></i></div>`
      + LOADING_STEPS.map((label, index) => `<div class="xp-step${index < state.step ? " done" : ""}${index === state.step ? " on" : ""}">
        <span class="xp-point" aria-hidden="true"></span><span>${esc(label)}</span>
      </div>`).join("");
    box.setAttribute("aria-label", LOADING_STEPS[state.step] || LOADING_STEPS[0]);
  }

  function startSteps() {
    stopSteps();
    const started = Date.now();
    state.step = 0;
    stepTimer = setInterval(() => {
      const elapsed = Date.now() - started;
      const next = elapsed < STEP_GATES_MS[0] ? 0 : elapsed < STEP_GATES_MS[1] ? 1 : 2;
      if (next !== state.step) {
        state.step = next;
        paintProgress();
      }
    }, 1000);
  }

  function stopSteps() {
    if (stepTimer) clearInterval(stepTimer);
    stepTimer = null;
  }

  function loadingHtml() {
    return foldHtml()
      + progressHtml()
      + `<div class="xp-actions"><button type="button" class="btn btn-orange" disabled>探索中…</button></div>`
      + `<div class="xp-loading">
        <div class="ai-skeleton"></div>
        <div class="ai-skeleton"></div>
        <div class="ai-skeleton"></div>
      </div>`;
  }

  function planHtml(result) {
    const plan = result.plan;
    if (!plan || !Array.isArray(plan.days) || !plan.days.length) return "";
    const badge = result.planner === "model" ? "" : `<span class="xp-chip">规则编排</span>`;
    /* 服务端支持按地点讲解时，每个站点都能先听一段，再决定去不去 */
    const canGuide = !!(window.Guide && typeof Guide.can === "function" && Guide.can("guide.place"));
    const days = plan.days.map((day) => {
      const stops = (Array.isArray(day.stops) ? day.stops : []).map((stop) => `<div class="xp-stop">
        <b class="xp-time">${esc(stop.time)}</b>
        <span>${esc(stop.name)}${canGuide && stop.name ? `<button type="button" class="xp-stop-guide" data-stop="${esc(stop.name)}">听讲解</button>` : ""}</span>
        <em>${esc(clipText(stop.note, 48))}</em>
      </div>`).join("");
      return `<div class="xp-day">
        <h4>${esc(day.date)} · ${esc(day.theme)}</h4>
        ${stops}
      </div>`;
    }).join("");
    return `<div class="xp-plan">
      <h3>${esc(plan.title)} ${badge}</h3>
      <p>${esc(plan.summary)}</p>
      ${days}
    </div>`;
  }

  function pickButton(kind, index, on) {
    const label = on ? "已加入" : "加入行程";
    const method = kind === "hotels" ? "addHotel" : kind === "trains" ? "addTrain" : "addFlight";
    return `<button type="button" class="xp-pick" data-kind="${kind}" data-index="${index}" aria-pressed="${on}" onclick="Explore.${method}(${index})">${label}</button>`;
  }

  function poiCard(poi) {
    const pic = imgUrl(poi.mainPic);
    const link = httpsUrl(poi.jumpUrl);
    const desc = String(poi.description == null ? "" : poi.description).trim();
    const map = mapUrl(poi);
    return `<article class="xp-card">
      ${pic ? `<div class="xp-card-media"><img src="${esc(pic)}" alt="${esc(poi.name)}" loading="lazy"></div>` : ""}
      <div class="xp-card-body">
        <h4>${esc(poi.name)}</h4>
        <p>${esc(poi.address)}</p>
        <p>${esc(poi.category || poi.rank)}</p>
        ${desc ? `<p class="xp-card-desc">${esc(desc)}</p>` : ""}
        ${map ? `<a class="xp-map" href="${esc(map)}" target="_blank" rel="noopener">在地图上看看</a>` : ""}
        ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">飞猪上看详情</a>` : ""}
      </div>
    </article>`;
  }

  function hotelCard(hotel, index) {
    const pic = imgUrl(hotel.mainPic);
    const link = httpsUrl(hotel.jumpUrl);
    const picked = state.picked.hotels.includes(index);
    return `<article class="xp-card">
      ${pic ? `<div class="xp-card-media"><img src="${esc(pic)}" alt="${esc(hotel.name)}" loading="lazy"></div>` : ""}
      <div class="xp-card-body">
        <h4>${esc(hotel.name)}</h4>
        <p>${esc(hotel.address)}</p>
        <p>${esc(hotel.star)} ${esc(hotel.price)}</p>
        ${pickButton("hotels", index, picked)}
        ${link ? `<div class="xp-buy"><a class="xp-buy-main" href="${esc(link)}" target="_blank" rel="noopener" onclick="BookingLinks.track('outbound',{product:'hotel',channel:'fliggy'})">去飞猪下单</a></div>` : ""}
      </div>
    </article>`;
  }

  function flightCard(flight, index) {
    const link = httpsUrl(flight.jumpUrl);
    const picked = state.picked.flights.includes(index);
    /* 航司官网：飞猪这边只到检索和跳转，官方渠道用来按航班号核对与改签 */
    const carrier = window.BookingLinks ? BookingLinks.airline(flight.airline) : null;
    return `<article class="xp-card xp-card-single">
      <div class="xp-card-body">
        <h4>${esc(flight.airline)} ${esc(flight.flightNo)}</h4>
        <p>${esc(flight.depTime)} → ${esc(flight.arrTime)}</p>
        <p>${esc(flight.price)}</p>
        ${pickButton("flights", index, picked)}
        ${(link || carrier) ? `<div class="xp-buy">
          ${link ? `<a class="xp-buy-main" href="${esc(link)}" target="_blank" rel="noopener" onclick="BookingLinks.track('outbound',{product:'flight',channel:'fliggy'})">去飞猪下单</a>` : ""}
          ${carrier ? `<a class="xp-buy-alt" href="${esc(carrier.url)}" target="_blank" rel="noopener" onclick="BookingLinks.track('outbound',{product:'flight',channel:'airline'})">${esc(carrier.label)}官网</a>` : ""}
        </div>` : ""}
      </div>
    </article>`;
  }

  /* 高铁/火车：车次、发到站与时刻、历时；中转与座位类型跟在历时后面。
     12306 那条深链带出发站/到达站/日期，点开就是那一天的查询页，能直接选座下单。 */
  function trainCard(train, index) {
    const link = httpsUrl(train.jumpUrl);
    const picked = state.picked.trains.includes(index);
    const trail = [train.duration, train.transfer, train.seatClass].filter(Boolean).join(" · ");
    const rail = window.BookingLinks
      ? BookingLinks.rail({ from: train.depStation, to: train.arrStation, date: state.form.startDate })
      : "";
    return `<article class="xp-card xp-card-single">
      <div class="xp-card-body">
        <h4>${esc(train.trainNo || "车次待定")}${train.type ? ` <span class="xp-tag">${esc(train.type)}</span>` : ""}</h4>
        <p>${esc(train.depStation)} ${esc(train.depTime)} → ${esc(train.arrStation)} ${esc(train.arrTime)}</p>
        ${trail ? `<p>${esc(trail)}</p>` : ""}
        <p>${esc(train.price)}</p>
        ${pickButton("trains", index, picked)}
        ${(rail || link) ? `<div class="xp-buy">
          ${rail ? `<a class="xp-buy-main" href="${esc(rail)}" target="_blank" rel="noopener" onclick="BookingLinks.track('outbound',{product:'train',channel:'12306'})">去 12306 购票</a>` : ""}
          ${link ? `<a class="xp-buy-alt" href="${esc(link)}" target="_blank" rel="noopener" onclick="BookingLinks.track('outbound',{product:'train',channel:'fliggy'})">飞猪订票</a>` : ""}
        </div>` : ""}
      </div>
    </article>`;
  }

  function providerNone() {
    const health = window.AI_HEALTH;
    return !!(health && health.configured === false);
  }

  function degradeText(key) {
    if (typeof key !== "string") return "";
    if (key.indexOf(POI_PREFIX) === 0) {
      return `「${key.slice(POI_PREFIX.length)}」没有找到合适的目的地`;
    }
    /* 没配文案的内部错误码（如 ai_xxx、xxx:yyy）不上屏，免得把代码露给用户 */
    return DEGRADED[key] || (/^[a-z0-9:_-]+$/.test(key) ? "" : key);
  }

  function gapsHtml(result, skipModelGap) {
    const gaps = (Array.isArray(result.degraded) ? result.degraded : [])
      .filter((key) => !(skipModelGap && key === "ai_not_configured"))
      .map(degradeText)
      .filter(Boolean);
    return gaps.length ? `<div class="xp-degraded">${gaps.map((text) => `<p>${esc(text)}</p>`).join("")}</div>` : "";
  }

  function providerNoneHtml() {
    return providerNone() ? `<div class="xp-degraded"><p>${esc(PROVIDER_NONE_NOTE)}</p></div>` : "";
  }

  function errorHtml() {
    return `<div class="ai-error">
      <p>${esc(state.error || "探索没成功，请稍后重试")}</p>
      <div class="ai-error-actions">
        <button type="button" class="btn" onclick="Explore.run()">重试</button>
        <button type="button" class="btn btn-ghost" data-demo="explore" onclick="Explore.loadDemo()">看演示数据</button>
      </div>
    </div>`;
  }

  function emptyHtml() {
    return `<div class="xp-empty">
      <p>选一个城市，先看看当地人正在去的地方</p>
    </div>`;
  }

  /* 选中的酒店/机票：未选则全部写入，选了就只写选中的 */
  function pickList(list, picked) {
    const all = Array.isArray(list) ? list : [];
    const chosen = picked.length
      ? picked.slice().sort((a, b) => a - b).map((index) => all[index]).filter(Boolean)
      : all;
    return chosen.map((item) => {
      const copy = Object.assign({}, item);
      /* 源项自带进度就保留（重复加入同一条行程不丢「已预订」），否则按待预订写入 */
      const booking = item && typeof item.booking === "object" ? item.booking : null;
      const booked = !!booking && booking.status === "booked";
      copy.booking = booked ? { status: "booked", at: Number(booking.at) || null } : { status: "pending", at: null };
      return copy;
    });
  }

  function togglePick(kind, index) {
    const list = state.result && Array.isArray(state.result[kind]) ? state.result[kind] : [];
    if (!list[index]) return;
    if (!state.tripId) {
      need().toast.show("先点「加入行程」，再挑酒店和车票");
      return;
    }
    const picked = state.picked[kind];
    const at = picked.indexOf(index);
    if (at >= 0) picked.splice(at, 1);
    else picked.push(index);
    const on = picked.includes(index);
    document.querySelectorAll(`#explore-body .xp-pick[data-kind="${kind}"][data-index="${index}"]`).forEach((btn) => {
      btn.setAttribute("aria-pressed", String(on));
      btn.textContent = on ? "已加入" : "加入行程";
    });
  }

  function resetPicks() {
    state.picked = { hotels: [], flights: [], trains: [] };
  }

  return {
    state,

    /* 依赖由 App.boot() 注入；模块内不再读 Store / Toast / Iconify / escapeHtml 全局 */
    init(next) {
      const missing = REQUIRED_DEPS.filter((key) => !next || !next[key]);
      if (missing.length) throw new Error("Explore.init missing: " + missing.join(", "));
      deps = next;
    },

    open() {
      const d = need();
      state.tripId = "";
      if (!state.form.city) {
        const settings = (d.store.data && d.store.data.settings) || {};
        state.form.city = settings.lastCity || "";
      }
      d.app.go("explore");
    },

    /* 行程中心「AI 规划」：带上这条行程的城市/日期/兴趣，规划结果写回同一条记录 */
    openPrefill(options) {
      const d = need();
      const opts = options || {};
      if (opts.city !== undefined) state.form.city = opts.city || "";
      state.form.startDate = opts.startDate || "";
      state.form.endDate = opts.endDate || "";
      const allowed = interests();
      state.interests = new Set(
        (Array.isArray(opts.interests) ? opts.interests : []).filter((name) => allowed.includes(name))
      );
      state.tripId = opts.tripId || "";
      state.phase = "idle";
      state.result = null;
      state.demoAt = "";
      state.heard = "";
      state.askText = "";
      state.pending = "";
      state.days = 0;
      state.chat = [];
      resetPicks();
      if (d.app.current !== "explore") d.app.go("explore");
      seedChat();
      const bits = [state.form.city || "这条行程", rangeText(state.form.startDate, state.form.endDate)];
      if (state.interests.size) bits.push(Array.from(state.interests).join(" · "));
      state.chat.push({
        role: "ai",
        text: `按「${bits.filter(Boolean).join(" · ")}」排一版？`,
        chips: [{ kind: "go", value: "1", label: "开始排" }],
      });
      this.render();
    },

    render() {
      const body = document.getElementById("explore-body");
      if (!body) return;
      const blocks = [];
      if (state.phase === "ready" && state.result) {
        blocks.push(resultHtml(state.result));
      } else if (state.phase === "loading") {
        blocks.push(loadingHtml());
      } else {
        blocks.push(chatHtml());
        if (state.phase === "error") blocks.push(errorHtml());
        if (state.advice) blocks.push(adviceHtml());
      }
      body.innerHTML = blocks.join("");
      body.classList.toggle("xp-has-result", state.phase === "ready" && !!state.result);
      if (state.phase === "ready" && state.result) paintPromo(state.result.city || state.form.city);
      bind(body);
      need().iconify.apply(body);
      if (state.phase === "loading") paintProgress();
      const scroller = body.closest(".page-body") || body;
      if (state.phase === "ready") scroller.scrollTop = 0;
      else if (state.phase !== "loading" && !state.advice) scroller.scrollTop = scroller.scrollHeight;
    },

    edit() {
      stopSteps();
      state.phase = "idle";
      state.heard = "";
      state.pending = "";
      seedChat();
      state.chat.push({ role: "ai", text: "想改哪一块？直接说城市或天数，也可以点下面的胶囊。" });
      this.render();
    },

    /* 对话输入：说一句 → 解析成条件 → 只问缺的那一件 → 排行程 */
    async chatSend(preset) {
      const d = need();
      const input = document.getElementById("xq-input");
      const text = String(preset != null ? preset : ((input && input.value) || "")).trim();
      if (!text) {
        if (input) input.focus();
        return;
      }
      if (input) input.value = "";
      state.chat.push({ role: "me", text });
      state.asking = true;
      state.pending = "";
      this.render();

      if (!hasFeature("explore.parse")) {
        state.asking = false;
        state.chat.push({
          role: "ai",
          text: "这台服务端没开通一句话解析，先在「条件我自己填」里选城市吧。",
        });
        this.render();
        return;
      }

      if (askCtrl) askCtrl.abort();
      const current = new AbortController();
      askCtrl = current;
      const timer = setTimeout(() => current.abort(), ASK_TIMEOUT_MS);
      try {
        const response = await fetch("/api/ai/explore/parse", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
          signal: current.signal,
        });
        const data = await response.json().catch(() => null);
        if (askCtrl !== current) return;
        const form = response.ok && data && data.ok === true ? data.form : null;
        state.asking = false;
        if (!form) {
          state.chat.push({
            role: "ai",
            text: "这句我没听出目的地。点一个城市，或者说“杭州”就行。",
            chips: CITY_CHIPS.slice(0, 4).map((name) => ({ kind: "city", value: name, label: name })),
          });
          this.render();
          return;
        }
        applyForm(form);
        state.heard = text;
        state.parsedBy = data.by === "rule" ? "rule" : "";
        if (form.interests && form.interests.length) state.styleAsked = true;
        if (form.startDate) state.daysAsked = true;
        this.render();
        advance();
      } catch (e) {
        if (askCtrl !== current) return undefined;
        state.asking = false;
        state.chat.push({ role: "ai", text: "刚才没连上解析服务，再说一次就行。" });
        this.render();
        return undefined;
      } finally {
        clearTimeout(timer);
        if (askCtrl === current) askCtrl = null;
      }
    },

    /* 旧入口保留：等价于在对话里说一句 */
    ask(preset) {
      return this.chatSend(preset);
    },

    /* 对话里的胶囊 */
    pick(kind, value) {
      pickChat(kind, value);
      this.render();
    },


    /* 示例句：点一下就替用户说 */
    example(text) {
      return this.chatSend(String(text == null ? "" : text));
    },

    /* 飞猪 AI 建议（FlyAI ai-search）：回答一段带预订入口的文字，安全渲染 */
    async search(text) {
      const d = need();
      if (!hasFeature("search")) {
        d.toast.show("飞猪 AI 建议暂未开通，请在下面选城市");
        return;
      }
      const query = String(text || state.askText || "").trim().slice(0, 120);
      if (query.length < 2) {
        d.toast.show("先说说想问什么");
        return;
      }
      if (adviceCtrl) adviceCtrl.abort();
      const current = new AbortController();
      adviceCtrl = current;
      state.advice = { phase: "loading", text: "", query: query };
      if (state.phase === "loading") stopSteps();
      if (state.phase !== "idle") state.phase = "idle";
      this.render();
      const timer = setTimeout(() => current.abort(), ASK_TIMEOUT_MS);
      try {
        const response = await fetch("/api/ai/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query }),
          signal: current.signal,
        });
        const data = await response.json().catch(() => null);
        if (adviceCtrl !== current) return;
        if (!response.ok || !data || data.ok !== true) {
          const code = data && data.error && data.error.code;
          throw Object.assign(new Error(code || "unknown"), { code: code || (response.status === 429 ? "rate_limited" : "unknown") });
        }
        state.advice = { phase: "ok", text: String((data && data.text) || ""), query: query };
      } catch (e) {
        if (adviceCtrl !== current) return;
        state.advice = { phase: "error", text: "", query: query };
      } finally {
        clearTimeout(timer);
        if (adviceCtrl === current) adviceCtrl = null;
      }
      this.render();
    },

    /* 路线里的站点先听讲解 */
    guideStop(name) {
      const place = String(name == null ? "" : name).trim();
      if (!place || !window.Guide || !Guide.openPlace) return;
      Guide.openPlace({
        name: place,
        city: (state.result && state.result.city) || state.form.city || "",
        province: "",
      });
    },

    async run(opts) {
      /* 一句话探索已把条件写进 state.form：此时不能再用页面上的旧输入覆盖它 */
      const prefilled = !!(opts && opts.prefilled);
      if (!prefilled) readForm();
      if (!prefilled) state.heard = "";
      const city = (state.form.city || "").trim();
      if (!city) {
        need().toast.show("先填一个城市");
        return;
      }
      if (controller) controller.abort();
      const token = "q" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const current = new AbortController();
      controller = current;
      state.lastRequestId = token;
      state.phase = "loading";
      state.error = "";
      startSteps();
      this.render();

      const budget = state.form.maxPrice === "" ? NaN : Number(state.form.maxPrice);
      const payload = {
        city,
        startDate: state.form.startDate || "",
        endDate: state.form.endDate || "",
        origin: state.form.origin || "",
        interests: Array.from(state.interests),
        maxPrice: Number.isFinite(budget) ? budget : null,
        notes: state.form.notes || "",
      };
      const timer = setTimeout(() => current.abort(), TIMEOUT_MS);

      try {
        const response = await fetch("/api/ai/explore", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: current.signal,
        });
        const data = await response.json().catch(() => null);
        if (token !== state.lastRequestId) return;
        if (!response.ok || !data || data.ok !== true) {
          const code = data && data.error && data.error.code;
          stopSteps();
          state.error = ERRORS[code] || "探索没成功，请稍后重试";
          state.phase = "error";
          this.render();
          return;
        }
        stopSteps();
        state.result = data;
        state.demoAt = "";
        state.phase = "ready";
        planId = "";
        resetPicks();
        this.render();
      } catch (e) {
        if (token !== state.lastRequestId) return;
        stopSteps();
        state.error = "探索没成功，请稍后重试";
        state.phase = "error";
        this.render();
      } finally {
        clearTimeout(timer);
        if (controller === current) controller = null;
      }
    },

    /* 现场兜底：真实链路抖动时读预捕获结果；只展示，不写 AIStore（不污染用户行程） */
    async loadDemo() {
      const d = need();
      try {
        const response = await fetch("demo/explore.json", { cache: "no-store" });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data || data.ok !== true) throw new Error("demo_unavailable");
        stopSteps();
        state.result = data;
        state.demoAt = (data.demo && data.demo.capturedAt) || "";
        state.phase = "ready";
        state.error = "";
        state.tripId = "";
        planId = "";
        resetPicks();
        this.render();
      } catch (e) {
        d.toast.show("演示数据没加载出来");
      }
    },

    addHotel(index) {
      togglePick("hotels", index);
    },

    addFlight(index) {
      togglePick("flights", index);
    },

    addTrain(index) {
      togglePick("trains", index);
    },

    addPlan() {
      const result = state.result;
      const plan = result && result.plan;
      const d = need();
      if (!plan) {
        d.toast.show("先探索一次，再把行程加进来");
        return;
      }
      const aiStore = d.aiStore;
      aiStore.ensure();
      const wasTrip = !!state.tripId;
      const days = state.tripId && window.TripCenter && window.TripCenter.mergePlan
        ? window.TripCenter.mergePlan(state.tripId, plan.days)
        : (Array.isArray(plan.days) ? plan.days : []);
      if (!state.tripId && !planId) planId = "i" + Date.now();
      const targetId = state.tripId || planId;
      const itinerary = aiStore.addItinerary({
        id: targetId,
        city: result.city || state.form.city,
        title: plan.title || `${state.form.city}行程`,
        startDate: state.form.startDate || "",
        endDate: state.form.endDate || "",
        interests: Array.isArray(result.interests) && result.interests.length
          ? result.interests
          : Array.from(state.interests),
        days: days,
        hotels: pickList(result.hotels, state.picked.hotels),
        flights: pickList(result.flights, state.picked.flights),
        trains: pickList(result.trains, state.picked.trains),
        pois: Array.isArray(result.pois) ? result.pois : [],
        source: "flyai",
      });
      aiStore.pinItineraryAsSticker(itinerary);
      state.tripId = itinerary.id;
      d.toast.show(wasTrip ? "已更新到这条行程" : "已加入行程并贴进手账");
      if (window.TripCenter) {
        setTimeout(() => window.TripCenter.open(itinerary.id), 300);
      }
    },
  };
})();

window.Explore = Explore;
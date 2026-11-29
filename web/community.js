/* 旅行广场：真信息流。
   以前这里只有自己的名片和一句「广场是空的」，现在能发布、能浏览、能把别人的计划抄成自己的。
   读接口匿名可用，写接口要登录（Cloud 的账号体系），发布只存行程本体 + 一张 https 封面，不传本机照片。 */
"use strict";

const Community = (() => {  let deps = null;
  const state = {
    view: "feed",       // feed | post | publish | merchant
    loading: false,
    posts: [],
    next: null,
    city: "",
    promos: [],
    post: null,
    error: "",
  };

  const esc = (value) => (deps && deps.escapeHtml ? deps.escapeHtml(value) : String(value == null ? "" : value));
  const when = (seconds) => {
    const at = Number(seconds) * 1000;
    if (!at) return "";
    const diff = Date.now() - at;
    if (diff < 3600000) return Math.max(1, Math.round(diff / 60000)) + " 分钟前";
    if (diff < 86400000) return Math.round(diff / 3600000) + " 小时前";
    if (diff < 86400000 * 30) return Math.round(diff / 86400000) + " 天前";
    const d = new Date(at);
    return (d.getMonth() + 1) + "月" + d.getDate() + "日";
  };

  function body() { return document.getElementById("square-body"); }

  function request(path, data) {
    if (deps && deps.cloud && deps.cloud.request) return deps.cloud.request(path, data);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    return fetch("/api/sync/" + path, {
      method: data === undefined ? "GET" : "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Guikesong-Sync": "1" },
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: controller.signal,
    }).then((r) => r.json().then((json) => {
      if (!r.ok || !json.ok) { const e = new Error(json.error || "服务暂不可用"); e.status = r.status; throw e; }
      return json;
    })).finally(() => clearTimeout(timer));
  }

  function loggedIn() {
    return !!(deps && deps.cloud && deps.cloud.state && deps.cloud.state.user);
  }

  function needLogin() {
    if (deps && deps.toast) deps.toast.show("先登录账号，才能发布和点赞");
    if (deps && deps.cloud && deps.cloud.open) deps.cloud.open();
  }

  function init(next) {
    deps = next;
    if (next && next.squareRenderHook !== undefined) return;
  }

  /* ---------------- 信息流 ---------------- */

  async function refresh() {
    state.loading = true;
    paintFeed();
    try {
      const q = state.city ? "&city=" + encodeURIComponent(state.city) : "";
      const feed = await request("community/feed?limit=12" + q);
      state.posts = Array.isArray(feed.posts) ? feed.posts : [];
      state.next = feed.next || null;
      state.error = "";
    } catch (error) {
      state.error = error && error.message ? error.message : "广场暂时打不开";
      state.posts = [];
    }
    try {
      const promos = await request("promos?slot=feed" + (state.city ? "&city=" + encodeURIComponent(state.city) : ""));
      state.promos = Array.isArray(promos.promos) ? promos.promos : [];
    } catch (error) { state.promos = []; }
    state.loading = false;
    paintFeed();
  }

  async function loadMore() {
    if (!state.next || state.loading) return;
    try {
      const q = "limit=12&before=" + state.next + (state.city ? "&city=" + encodeURIComponent(state.city) : "");
      const feed = await request("community/feed?" + q);
      state.posts = state.posts.concat(Array.isArray(feed.posts) ? feed.posts : []);
      state.next = feed.next || null;
    } catch (error) { /* 加载失败就保持现状 */ }
    paintFeed();
  }

  /* 推广位：跟游记同一套卡片，只在左上角标「推广」，点击才计费，不伪装成游记 */
  function promoCard(promo) {
    const link = /^https:\/\//i.test(String(promo.link || "")) ? promo.link : "";
    const shop = String(promo.advertiser || promo.title || "本地小店").split("·")[0].trim();
    return `<article class="cm-card cm-card-promo" data-promo="${esc(promo.id)}">
      <span class="cm-promo-tag">推广</span>
      <b class="cm-card-title">${esc(promo.title)}</b>
      ${promo.body ? `<p class="cm-card-desc">${esc(promo.body)}</p>` : ""}
      <div class="cm-card-foot">
        <span class="cm-author"><i>店</i>${esc(shop)}</span>
        ${link ? `<a class="cm-promo-go" href="${esc(link)}" target="_blank" rel="noopener sponsored" onclick="Community.promoClick('${esc(promo.id)}')">去看看</a>` : `<span class="cm-promo-go is-dim">暂无链接</span>`}
      </div>
    </article>`;
  }

  function postCard(post) {
    const cover = /^https:\/\//i.test(String(post.cover || "")) ? post.cover : "";
    const city = String(post.city || "").trim();
    const initial = String(city || post.title || "旅").slice(0, 1);
    const liked = Number(post.likes || 0);
    return `<article class="cm-card" onclick="Community.open('${esc(post.id)}')">
      <div class="cm-cover${cover ? "" : " cm-cover-plain"}"${cover ? ` style="background-image:url('${esc(cover)}')"` : ""}>${cover ? "" : `<span>${esc(initial)}</span>`}
        ${city ? `<i class="cm-badge">${esc(city)}${post.days ? " · " + esc(post.days) + " 天" : ""}</i>` : ""}
      </div>
      <div class="cm-card-body">
        <b class="cm-card-title">${esc(post.title)}</b>
        ${post.summary ? `<p class="cm-card-desc">${esc(post.summary)}</p>` : ""}
        <div class="cm-card-foot">
          <span class="cm-author"><i>${esc(String(post.author || "旅").slice(0, 1))}</i>${esc(post.author)}</span>
          <span class="cm-likes">♡ ${liked}</span>
        </div>
      </div>
    </article>`;
  }

  function paintFeed() {
    const el = body();
    if (!el) return;
    if (state.view !== "feed") return;
    /* 「我的城市」取最近一条行程的城市，不拿昵称冒充 */
    const mine = (() => {
      const trips = deps && deps.aiStore ? deps.aiStore.listItineraries() : [];
      const trip = trips.find((item) => item && item.city);
      return trip ? String(trip.city) : "";
    })();
    const cards = [];
    state.posts.forEach((post, index) => {
      cards.push(postCard(post));
      if (state.promos.length && index === 0) cards.push(promoCard(state.promos[0]));
    });
    if (!state.posts.length && state.promos.length) cards.push(promoCard(state.promos[0]));
    /* 城市快捷筛选：只出现在「全部」视图下，点了就按该城市过滤 */
    const cities = Array.from(new Set(
      state.posts.map((post) => String(post.city || "").trim()).filter(Boolean)
    )).slice(0, 6);
    const cityRow = !state.city && cities.length
      ? `<div class="cm-cities">${cities.map((name) => `<button type="button" class="cm-city-chip" onclick="Community.filterCity('${esc(name)}')">${esc(name)}</button>`).join("")}</div>`
      : "";
    el.innerHTML = `
      <div class="cm-top">
        <div class="cm-top-text">
          <h1 class="cm-h1">旅行广场</h1>
          <p class="cm-h1-sub">别人的真实行程，看中了就抄成自己的</p>
        </div>
        <button type="button" class="cm-publish" onclick="Community.compose()">发布</button>
      </div>
      <div class="cm-tabs">
        <button type="button" class="cm-tab${state.city ? "" : " on"}" onclick="Community.filterCity('')">推荐</button>
        <button type="button" class="cm-tab${state.city && state.city === mine ? " on" : ""}" onclick="Community.filterMine('${esc(mine)}')">我的城市</button>
      </div>
      ${cityRow}
      ${state.loading ? `<div class="cm-loading"><div class="ai-skeleton"></div><div class="ai-skeleton"></div></div>` : ""}
      ${state.error ? `<div class="cm-empty"><p>${esc(state.error)}</p><span>广场依赖本机同步服务，请确认它正在运行</span></div>` : ""}
      ${!state.loading && !state.error && !state.posts.length ? `<div class="cm-empty">
        <p>还没有人发布</p>
        <span>你可以第一个：把一条行程公开出来，别人就能参考。</span>
        <button type="button" class="cm-empty-go" onclick="Community.compose()">发布第一条</button>
      </div>` : ""}
      <div class="cm-feed">${cards.join("")}</div>
      ${state.next ? `<button type="button" class="cm-more" onclick="Community.more()">再看一些</button>` : ""}
    `;
    if (deps && deps.iconify) deps.iconify.apply(el);
    if (state.promos.length && window.BookingLinks) {
      BookingLinks.track("promo_view", { promo: state.promos[0].id, channel: "feed", city: state.city || "" });
    }
  }

  /* ---------------- 详情 ---------------- */

  async function open(id) {
    state.view = "post";
    const el = body();
    if (el) el.innerHTML = `<div class="cm-loading"><div class="ai-skeleton"></div><div class="ai-skeleton"></div></div>`;
    try {
      const result = await request("community/post/" + encodeURIComponent(id));
      state.post = result.post || null;
    } catch (error) {
      state.post = null;
      if (deps && deps.toast) deps.toast.show(error.message || "这条游记打不开了");
    }
    paintPost();
  }

  function paintPost() {
    const el = body();
    if (!el || state.view !== "post") return;
    const post = state.post;
    if (!post) {
      el.innerHTML = `<div class="cm-bar"><button type="button" class="cm-back" onclick="Community.back()">返回广场</button></div>
        <div class="cm-empty"><p>这条游记不在了</p><span>可能已被作者撤下</span></div>`;
      return;
    }
    const payload = post.payload && typeof post.payload === "object" ? post.payload : {};
    const days = Array.isArray(payload.days) ? payload.days : [];
    const dayHtml = days.map((day) => {
      const stops = Array.isArray(day.stops) ? day.stops : [];
      return `<div class="cm-day">
        <h4>${esc(day.date || "")}${day.theme ? " · " + esc(day.theme) : ""}</h4>
        ${stops.map((stop) => `<div class="cm-stop"><b>${esc(stop.time || "")}</b><span>${esc(stop.name || "")}</span>${stop.note ? `<em>${esc(stop.note)}</em>` : ""}</div>`).join("")}
      </div>`;
    }).join("");
    const mine = !!(deps && deps.cloud && deps.cloud.state && deps.cloud.state.user
      && deps.cloud.state.user.name === post.author);
    const cover = /^https:\/\//i.test(String(post.cover || "")) ? post.cover : "";
    const planDays = (payload.days || []).length;
    const subParts = [post.city, post.days ? post.days + " 天" : ""];
    if (planDays && planDays !== Number(post.days)) subParts.push(planDays + " 天安排");
    el.innerHTML = `
      <div class="cm-bar">
        <button type="button" class="cm-back" onclick="Community.back()">返回广场</button>
        <span class="cm-bar-meta">${esc(post.author)} · ${when(post.created)}</span>
      </div>
      ${cover ? `<div class="cm-hero" style="background-image:url('${esc(cover)}')"></div>` : ""}
      <h1 class="cm-title">${esc(post.title)}</h1>
      <div class="cm-sub">${subParts.filter(Boolean).map(esc).join(" · ")}</div>
      ${post.summary ? `<p class="cm-summary">${esc(post.summary)}</p>` : ""}
      <div class="cm-plan">
        <h3>这份计划怎么走</h3>
        ${dayHtml || `<p class="cm-empty-line">作者没有留下每日安排</p>`}
      </div>
      <div class="cm-actions">
        <button type="button" class="cm-main" onclick="Community.usePlan()">参考这份计划，生成我的行程</button>
        <button type="button" class="cm-alt" onclick="Community.like('${esc(post.id)}')">${post.likes ? "已赞 · " + post.likes : "觉得有用"}</button>
        ${mine ? `<button type="button" class="cm-alt cm-danger" onclick="Community.unpin('${esc(post.id)}')">撤下</button>` : ""}
      </div>
      <p class="cm-note">参考计划只复制每日站点与主题，作者的照片和评价不会跟着过来。</p>`;
    if (deps && deps.iconify) deps.iconify.apply(el);
  }

  /* ---------------- 发布 ---------------- */

  function compose() {
    if (!loggedIn()) { needLogin(); return; }
    const trips = deps && deps.aiStore ? deps.aiStore.listItineraries() : [];
    if (!trips.length) {
      if (deps && deps.toast) deps.toast.show("先做一条行程（行前探索或手动新建），再来发布");
      return;
    }
    state.view = "publish";
    const el = body();
    const options = trips.map((trip) => {
      const city = trip.city || "";
      const days = Array.isArray(trip.days) ? trip.days.length : 0;
      return `<option value="${esc(trip.id)}">${esc((trip.title || city || "未命名") + (days ? " · " + days + " 天" : ""))}</option>`;
    }).join("");
    const first = trips[0] || {};
    el.innerHTML = `
      <div class="cm-bar"><button type="button" class="cm-back" onclick="Community.back()">返回广场</button></div>
      <h1 class="sq-title">发布一条旅行</h1>
      <div class="sq-sub">只公开行程结构与一句话总结；本机照片、评价、花费都不会上传。</div>
      <div class="cm-form">
        <label>选一条行程<select id="cm-trip">${options}</select></label>
        <label>标题<input id="cm-title" maxlength="60" value="${esc(first.title || first.city || "")}" placeholder="例如 武汉三天，吃到不想走"></label>
        <label>一句话总结<input id="cm-summary" maxlength="200" placeholder="去了哪、值不值、给谁看"></label>
        <label>封面图（可留空，填 https 图片地址）<input id="cm-cover" placeholder="https://..."></label>
      </div>
      <div class="cm-actions">
        <button type="button" class="cm-main" onclick="Community.submit()">公开这条行程</button>
        <button type="button" class="cm-alt" onclick="Community.back()">先不发布</button>
      </div>
      <p class="cm-note">发布后所有人都能看到；随时可以撤下。</p>`;
  }

  function currentTrip() {
    const el = document.getElementById("cm-trip");
    if (!el || !deps || !deps.aiStore) return null;
    return deps.aiStore.getItinerary(el.value);
  }

  function stripPayload(trip) {
    if (!trip) return null;
    const days = Array.isArray(trip.days) ? trip.days.map((day) => ({
      date: day && day.date ? String(day.date) : "",
      theme: day && day.theme ? String(day.theme) : "",
      stops: Array.isArray(day && day.stops) ? day.stops.map((stop) => ({
        name: stop && stop.name ? String(stop.name) : "",
        time: stop && stop.time ? String(stop.time) : "",
        note: stop && stop.note ? String(stop.note).slice(0, 80) : "",
      })) : [],
    })) : [];
    return {
      title: String(trip.title || ""),
      city: String(trip.city || ""),
      startDate: String(trip.startDate || ""),
      endDate: String(trip.endDate || ""),
      days,
    };
  }

  async function submit() {
    const trip = currentTrip();
    if (!trip) { if (deps && deps.toast) deps.toast.show("先选一条行程"); return; }
    const title = (document.getElementById("cm-title").value || "").trim();
    const summary = (document.getElementById("cm-summary").value || "").trim();
    const cover = (document.getElementById("cm-cover").value || "").trim();
    if (!title) { if (deps && deps.toast) deps.toast.show("标题不能空"); return; }
    try {
      await request("community/publish", {
        title,
        city: trip.city || "",
        days: Array.isArray(trip.days) ? trip.days.length : 0,
        summary,
        cover,
        payload: stripPayload(trip),
      });
      if (deps && deps.toast) deps.toast.show("已发布到广场");
      state.view = "feed";
      await refresh();
    } catch (error) {
      if (error.status === 401) { needLogin(); return; }
      if (deps && deps.toast) deps.toast.show(error.message || "发布失败");
    }
  }

  /* ---------------- 动作 ---------------- */

  async function like(id) {
    if (!loggedIn()) { needLogin(); return; }
    try {
      const result = await request("community/like", { id });
      if (state.post && state.post.id === id) state.post.likes = result.likes;
      paintPost();
    } catch (error) { if (deps && deps.toast) deps.toast.show(error.message || "点赞失败"); }
  }

  async function unpin(id) {
    if (!loggedIn()) { needLogin(); return; }
    try {
      await request("community/unpublish", { id });
      if (deps && deps.toast) deps.toast.show("已撤下");
      state.view = "feed";
      state.post = null;
      await refresh();
    } catch (error) { if (deps && deps.toast) deps.toast.show(error.message || "撤下失败"); }
  }

  function usePlan() {
    const post = state.post;
    if (!post || !deps || !deps.aiStore) return;
    const payload = post.payload && typeof post.payload === "object" ? post.payload : {};
    const copy = {
      title: String(post.title || payload.title || "参考行程"),
      city: String(post.city || payload.city || ""),
      startDate: String(payload.startDate || ""),
      endDate: String(payload.endDate || ""),
      days: Array.isArray(payload.days) ? payload.days.map((day) => ({
        date: String(day && day.date || ""),
        theme: String(day && day.theme || ""),
        stops: Array.isArray(day && day.stops) ? day.stops.map((stop) => ({
          name: String(stop && stop.name || ""),
          time: String(stop && stop.time || ""),
          note: String(stop && stop.note || ""),
        })) : [],
      })) : [],
      source: "community",
      sourceAuthor: String(post.author || ""),
    };
    try {
      const record = deps.aiStore.addItinerary(copy);
      if (deps.toast) deps.toast.show("已生成一条行程，可继续改日期和站点");
      if (deps.app && record) deps.app.go("trips");
      if (deps.tripCenter && record) deps.tripCenter.open(record.id, "plan");
    } catch (error) { if (deps && deps.toast) deps.toast.show("复制失败，请稍后再试"); }
  }

  function promoClick(id) {
    if (window.BookingLinks) BookingLinks.track("promo_click", { promo: id, channel: "feed", city: state.city });
  }

  function filterCity(city) {
    state.city = state.city === city ? "" : city;
    refresh();
  }

  /* 「我的城市」：没有行程时不知道城市，就直接提示，不去猜一个 */
  function filterMine(city) {
    if (!city) {
      if (deps && deps.toast) deps.toast.show("先做一条行程，才知道你的城市");
      return;
    }
    filterCity(city);
  }

  function back() {
    state.view = "feed";
    state.post = null;
    paintFeed();
    refresh();
  }

  function more() { loadMore(); }

  /* ---------------- 商家入驻 ---------------- */

  function merchantForm() {
    state.view = "merchant";
    const el = body();
    el.innerHTML = `
      <div class="cm-bar"><button type="button" class="cm-back" onclick="Community.back()">返回广场</button></div>
      <h1 class="sq-title">商家入驻</h1>
      <div class="sq-sub">提交后进入审核队列。通过前不会出现在任何推荐位，也不会产生费用。</div>
      <div class="cm-form">
        <label>商家名称<input id="cm-m-name" maxlength="60" placeholder="店名或品牌"></label>
        <label>所在城市<input id="cm-m-city" maxlength="40" placeholder="例如 武汉"></label>
        <label>品类<input id="cm-m-cat" maxlength="30" placeholder="民宿 / 餐厅 / 体验 / 景区"></label>
        <label>联系方式<input id="cm-m-contact" maxlength="80" placeholder="手机号或微信"></label>
        <label>一句话介绍<textarea id="cm-m-intro" maxlength="400" rows="3" placeholder="你能给旅行者提供什么"></textarea></label>
        <label>详情链接（选填）<input id="cm-m-link" maxlength="500" placeholder="https:// 你的店铺页 / 小程序 / H5"></label>
      </div>
      <div class="cm-actions">
        <button type="button" class="cm-main" onclick="Community.merchantSubmit()">提交申请</button>
        <button type="button" class="cm-alt" onclick="Community.myMerchants()">我的申请</button>
        <button type="button" class="cm-alt" onclick="Community.back()">返回</button>
      </div>`;
  }

  async function merchantSubmit() {
    if (!loggedIn()) { needLogin(); return; }
    const name = (document.getElementById("cm-m-name").value || "").trim();
    if (!name) { if (deps && deps.toast) deps.toast.show("请填商家名称"); return; }
    try {
      await request("merchants/apply", {
        name,
        city: (document.getElementById("cm-m-city").value || "").trim(),
        category: (document.getElementById("cm-m-cat").value || "").trim(),
        contact: (document.getElementById("cm-m-contact").value || "").trim(),
        intro: (document.getElementById("cm-m-intro").value || "").trim(),
        link: (document.getElementById("cm-m-link").value || "").trim(),
      });
      if (deps && deps.toast) deps.toast.show("申请已提交，等待审核");
      myMerchants();
    } catch (error) {
      if (error.status === 401) { needLogin(); return; }
      if (deps && deps.toast) deps.toast.show(error.message || "提交失败");
    }
  }

  /* 我的入驻申请：审核状态 + 演示用的「通过并上推荐位」 */
  async function myMerchants() {
    if (!loggedIn()) { needLogin(); return; }
    state.view = "merchants";
    const el = body();
    if (el) el.innerHTML = `<div class="cm-loading"><div class="ai-skeleton"></div></div>`;
    let list = [];
    try {
      const result = await request("merchants");
      list = Array.isArray(result.merchants) ? result.merchants : [];
    } catch (error) {
      if (error.status === 401) { needLogin(); return; }
    }
    const statusText = { pending: "审核中", approved: "已通过 · 已上推荐位", rejected: "未通过" };
    const rows = list.map((item) => `<div class="cm-merchant-row">
      <div class="cm-merchant-row-main">
        <b>${esc(item.name)}</b>
        <span>${[item.city, item.category].filter(Boolean).map(esc).join(" · ") || "未填城市"}</span>
        ${item.intro ? `<em>${esc(item.intro)}</em>` : ""}
      </div>
      <div class="cm-merchant-row-side">
        <span class="cm-merchant-status st-${esc(item.status)}">${esc(statusText[item.status] || item.status)}</span>
        ${item.status === "pending" ? `<button type="button" onclick="Community.approveMerchant('${esc(item.id)}')">通过并上推荐位</button>` : ""}
      </div>
    </div>`).join("");
    el.innerHTML = `
      <div class="cm-bar"><button type="button" class="cm-back" onclick="Community.back()">返回广场</button></div>
      <h1 class="sq-title">我的入驻申请</h1>
      <div class="sq-sub">审核通过后，商家会以「推广」标记出现在对应城市的广场与推荐位，不会伪装成游记。</div>
      ${list.length ? rows : `<div class="cm-empty"><p>还没有申请</p><span>提交后在这里看审核进度</span></div>`}
      <div class="cm-actions"><button type="button" class="cm-alt" onclick="Community.merchantForm()">再提交一个</button></div>`;
  }

  /* 投放数据看板：曝光、点击、点击率、在投位次与商家数，都摊开成真数字 */
  async function statsPanel() {
    if (!loggedIn()) { needLogin(); return; }
    state.view = "stats";
    const el = body();
    if (el) el.innerHTML = `<div class="cm-loading"><div class="ai-skeleton"></div></div>`;
    let data = null;
    try {
      data = await request("stats");
    } catch (error) {
      if (error.status === 401) { needLogin(); return; }
    }
    const kinds = (data && Array.isArray(data.kinds)) ? data.kinds : [];
    const sum = (kind) => kinds.filter((row) => row.kind === kind).reduce((total, row) => total + (row.n || 0), 0);
    const views = sum("promo_view");
    const clicks = sum("promo_click");
    const outbound = sum("outbound");
    const rate = views ? Math.round((clicks / views) * 1000) / 10 : 0;
    const cities = (data && Array.isArray(data.cities)) ? data.cities.filter((row) => row.city) : [];
    const slots = (data && Array.isArray(data.slots)) ? data.slots : [];
    const merchants = (data && Array.isArray(data.merchants)) ? data.merchants : [];
    const slotName = { feed: "旅行广场", explore: "目的地探索", glance: "抬眼看看" };
    const approved = merchants.filter((row) => row.status === "approved").reduce((n, row) => n + (row.n || 0), 0);
    el.innerHTML = `
      <div class="cm-bar"><button type="button" class="cm-back" onclick="Community.back()">返回广场</button></div>
      <h1 class="sq-title">投放数据</h1>
      <div class="sq-sub">每一次推广曝光、点击、跳去官方渠道买票都记在这里。商家按位次付费，平台按点击结算。</div>
      <div class="cm-stats">
        <div><b>${views}</b><span>推广曝光</span></div>
        <div><b>${clicks}</b><span>推广点击</span></div>
        <div><b>${rate}%</b><span>点击率</span></div>
        <div><b>${outbound}</b><span>跳官方渠道</span></div>
      </div>
      <div class="cm-stats-line">已通过商家 ${approved} 家 · 在投推广位 ${slots.reduce((n, row) => n + (row.n || 0), 0)} 个</div>
      ${slots.length ? `<div class="cm-stats-block"><h3>位次分布</h3>${slots.map((row) => `<div class="cm-stats-row"><span>${esc(slotName[row.slot] || row.slot)}</span><b>${row.n}</b></div>`).join("")}</div>` : ""}
      ${cities.length ? `<div class="cm-stats-block"><h3>城市 Top</h3>${cities.map((row) => `<div class="cm-stats-row"><span>${esc(row.city)}</span><b>${row.n}</b></div>`).join("")}</div>` : ""}
      <div class="cm-plans-note">曝光 = 推广卡片出现在屏幕上；点击 = 真的点了「去看看」。只有点击才计入商家结算，投流不按展示收冤枉钱。</div>`;
  }

  async function approveMerchant(id) {
    if (!loggedIn()) { needLogin(); return; }
    try {
      await request("merchants/approve", { id });
      if (deps && deps.toast) deps.toast.show("已通过，推荐位已生效");
      myMerchants();
    } catch (error) {
      if (deps && deps.toast) deps.toast.show(error.message || "审核失败");
    }
  }

  /* 广场页入口：App.go('square') 会先建页面骨架，再由这里接管内容 */
  function render() {
    state.view = "feed";
    state.city = "";
    refresh();
  }

  return { init, render, open, back, like, unpin, usePlan, compose, submit, filterCity, filterMine, more, promoClick, merchantForm, merchantSubmit, myMerchants, approveMerchant, statsPanel, _state: state };
})();
window.Community = Community;

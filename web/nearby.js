/* 抬眼看看：以你站的位置为圆心，回答"附近有什么、多远、在哪个方向"。
   - 数据 = 飞猪地点（按城市检索后按距离筛）∪ 行程里还没去的站点；距离与方位由服务端算好
   - 定位只在打开本页或点「刷新」时做；被拒绝就如实说明并给出路，不假装定位成功
   - 方位是"上北下南"的地图方位（没有读手机朝向），页面上写明，不冒充罗盘 */
(function () {
  "use strict";

  const REQUEST_TIMEOUT = 30000;
  const LOCATE_TIMEOUT = 9000;
  const POS_FRESH_MS = 120000;
  const WALK_LIMIT_M = 2000;
  /* 离第一站超过这个距离就算"人还没到"：不讲脚下，改以第一站为圆心做行前踩点 */
  const ONSITE_KM = 50;
  /* 隔了几十公里的地方，怎么去要看坐什么车，不再给「车程约 N 小时」的假数，只写直线距离 */
  const FAR_LIMIT_M = 50000;
  const RADII = [500, 1000, 3000, 10000];

  const TEXT = {
    sub: "以你为圆心，由近到远",
    locating: "正在定位…",
    searching: "正在找你周围值得一看的地方",
    previewTitle: "行前先踩点",
    previewSub: "你还没到第一站（离你这儿 {far}），先以「{name}」为圆心看看周围",
    previewNoPos: "没拿到定位，先以第一站「{name}」为圆心看看周围",
    previewSearching: "正在找第一站周围值得一看的地方",
    previewList: "以第一站为圆心，由近到远",
    previewFar: "第一站附近 {radius} 内没有找到，离它最近的是这几处",
    denied: "没拿到定位。请在浏览器地址栏允许定位，然后点「重试」",
    unsupported: "这台设备不支持定位，没法算「离你多远」",
    noBackend: "当前服务端还没开通「抬眼看看」",
    empty: "附近暂时没有收录到的地方，换个范围试试",
    farTitle: "附近 {radius} 内没有找到，离你最近的是这几处",
    here: "你在这儿",
    rightHere: "就在这儿",
    unnamedHere: "位置已获取",
    guide: "听讲解",
    navigate: "导航",
    add: "加进行程",
    added: "已加入",
    addedToast: "已加进行程",
    needTrip: "先新建一条行程，再加站点",
    failed: "附近检索没成功，请稍后重试",
    retry: "重试",
    refresh: "刷新",
    tripTag: "行程中",
    updated: "更新于 {time}",
    foot: "地点数据来自飞猪 · 距离按直线估算，步行/车程只是粗估 · 方位为上北下南",
    noCity: "没认出所在城市，飞猪是按城市检索的，这里只列得出你行程里的地点",
    noCityAsk: "没认出这是哪座城市。告诉我一声，再帮你看看周围",
    cityRequired: "先说说你在哪座城市",
    lookAround: "看看附近",
    flyaiDown: "飞猪数据暂时没取到，先显示行程里的地点",
  };
  const ERRORS = {
    flyai_unavailable: "飞猪数据暂时不可用，请稍后重试",
    rate_limited: "请求太频繁，请稍后再试",
    bad_request: "定位坐标不合法，请刷新重试",
    flyai_timeout: "飞猪响应超时，请稍后重试",
  };
  const DEGRADED = { "nearby:no-city": TEXT.noCity, "poi:unavailable": TEXT.flyaiDown };

  const state = {
    phase: "idle",     /* idle | loading | ready | error | unsupported */
    error: "",
    items: [],
    far: [],
    radius: 3000,
    source: "none",
    degraded: [],
    pos: null,
    posAt: 0,
    label: "",
    city: "",
    /* 城市是用户自己说的：之后定位认出的空结果不能把它冲掉 */
    told: false,
    at: 0,
    added: {},
    /* 行前踩点：{ name, far } —— 人还没到第一站（或没拿到定位）时，以第一站为圆心 */
    preview: null,
    /* 这次是围着哪条行程看：从行程页进来的就是那条（它未必是「当前行程」），空串表示当前行程 */
    tripId: "",
    /* 现有结果是按哪条行程算的：换了行程就不能复用两分钟内的旧结果 */
    tripKey: "",
  };
  let deps = null;
  let ctrl = null;

  function need() {
    if (!deps) throw new Error("Nearby not initialized");
    return deps;
  }

  function esc(value) {
    return need().escapeHtml(value == null ? "" : String(value));
  }

  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  function clockText(ts) {
    const d = new Date(ts);
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function fmt(text, values) {
    return String(text).replace(/\{(\w+)\}/g, (match, key) => (values && values[key] != null ? values[key] : match));
  }

  function hasFeature(name) {
    const health = window.AI_HEALTH;
    return !!(health && Array.isArray(health.features) && health.features.includes(name));
  }

  /* 只放行 https 的链接，别的协议一律丢掉 */
  function httpsUrl(value) {
    if (typeof value !== "string") return "";
    try {
      const url = new URL(value);
      return url.protocol === "https:" ? url.href : "";
    } catch (e) {
      return "";
    }
  }

  function coord(value, limit) {
    if (value === null || value === undefined || value === "") return null;
    const num = Number(value);
    if (!Number.isFinite(num) || num < -limit || num > limit) return null;
    return num;
  }

  function distText(meters) {
    if (meters < 1000) return Math.max(10, Math.round(meters / 10) * 10) + " 米";
    if (meters < 100000) return (meters / 1000).toFixed(1) + " 公里";
    return Math.round(meters / 1000) + " 公里";
  }

  function travelText(meters) {
    if (meters > FAR_LIMIT_M) return "";
    const perMin = meters <= WALK_LIMIT_M ? 72 : 330;
    const minutes = Math.max(1, Math.ceil(meters / perMin));
    /* 隔了半个中国的地点不写「车程约 7097 分钟」 */
    if (minutes >= 120) return "车程约 " + Math.round(minutes / 60) + " 小时";
    return (meters <= WALK_LIMIT_M ? "步行约 " : "车程约 ") + minutes + " 分钟";
  }

  function radiusText(meters) {
    return meters < 1000 ? meters + " 米" : meters / 1000 + " 公里";
  }

  function distanceKm(lat1, lng1, lat2, lng2) {
    const rad = Math.PI / 180;
    const dphi = (lat2 - lat1) * rad;
    const dlmb = (lng2 - lng1) * rad;
    const a = Math.sin(dphi / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dlmb / 2) ** 2;
    return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  /* 行前踩点的圆心：行程里第一个还没去、且带坐标的站点（探索结果与附近页加进来的站点都带坐标） */
  function anchor(trip) {
    if (!trip || !Array.isArray(trip.days)) return null;
    for (const day of trip.days) {
      const stops = day && Array.isArray(day.stops) ? day.stops : [];
      for (const stop of stops) {
        if (!stop || !stop.name || stop.done) continue;
        const lat = Number(stop.lat);
        const lng = Number(stop.lng);
        if (Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng)) {
          return { name: String(stop.name).slice(0, 40), lat, lng };
        }
      }
    }
    return null;
  }

  /* 服务端给的每一条都过一遍类型：距离、方位、坐标必须是真的数，文本截断后再渲染 */
  function cleanItem(raw) {
    if (!raw || typeof raw !== "object") return null;
    const name = String(raw.name == null ? "" : raw.name).trim().slice(0, 40);
    const distance = Number(raw.distanceM);
    if (!name || !Number.isFinite(distance) || distance < 0) return null;
    const lat = coord(raw.lat, 90);
    const lng = coord(raw.lng, 180);
    if (lat === null || lng === null) return null;
    const bearing = Number(raw.bearing);
    return {
      id: String(raw.id == null ? "" : raw.id).slice(0, 40),
      name: name,
      address: String(raw.address == null ? "" : raw.address).slice(0, 80),
      category: String(raw.category == null ? "" : raw.category).slice(0, 12),
      rank: String(raw.rank == null ? "" : raw.rank).slice(0, 8),
      description: String(raw.description == null ? "" : raw.description).slice(0, 160),
      jumpUrl: httpsUrl(raw.jumpUrl),
      mainPic: httpsUrl(raw.mainPic),
      lat: lat,
      lng: lng,
      distanceM: Math.round(distance),
      direction: String(raw.direction == null ? "" : raw.direction).slice(0, 4),
      bearing: Number.isFinite(bearing) ? ((Math.round(bearing) % 360) + 360) % 360 : null,
      source: raw.source === "trip" ? "trip" : "flyai",
    };
  }

  function amapUrl(item) {
    return "https://uri.amap.com/marker?position=" + item.lng + "," + item.lat
      + "&name=" + encodeURIComponent(item.name) + "&src=guikesong&callnative=1";
  }

  function itemHtml(item, index) {
    const added = !!state.added[item.id || item.name];
    /* 行前踩点时，圆心就是第一站自己：对它谈「北 · 10 米 · 步行约 1 分钟」没有意义，直接说就在这儿。
       离你很近的别的地点不在此列，照常写方位、距离和路程时间 */
    const here = item.distanceM < 10 && !!state.preview && state.preview.name === item.name;
    const where = here ? TEXT.rightHere : (item.direction ? item.direction + " · " : "") + distText(item.distanceM);
    const time = travelText(item.distanceM);
    const arrow = here || item.bearing === null ? "" : `<span class="nb-arrow" style="transform:rotate(${item.bearing}deg)" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="14" height="14" focusable="false"><path d="M12 3l5.2 16.4L12 15.6 6.8 19.4z" fill="currentColor"/></svg>
      </span>`;
    const pic = item.mainPic;
    return `<article class="nb-item${pic ? " has-pic" : ""}" data-index="${index}">
      ${pic ? `<img class="nb-pic" src="${esc(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}
      <div class="nb-body">
        <div class="nb-where">${arrow}<b>${esc(where)}</b>${here ? "" : `<span>${esc(time)}</span>`}${item.source === "trip" ? `<em class="nb-tag">${esc(TEXT.tripTag)}</em>` : ""}</div>
        <h4>${esc(item.name)}</h4>
        ${item.category || item.rank ? `<p class="nb-cat">${esc([item.category, item.rank].filter(Boolean).join(" · "))}</p>` : ""}
        ${item.description ? `<p class="nb-desc">${esc(item.description)}</p>` : ""}
        <div class="nb-acts">
          <button type="button" class="nb-act nb-act-main" data-act="guide" data-i="${index}">${esc(TEXT.guide)}</button>
          <a class="nb-act" href="${esc(amapUrl(item))}" target="_blank" rel="noopener">${esc(TEXT.navigate)}</a>
          <button type="button" class="nb-act" data-act="add" data-i="${index}" aria-pressed="${added}">${esc(added ? TEXT.added : TEXT.add)}</button>
          ${item.jumpUrl ? `<a class="nb-act nb-act-more" href="${esc(item.jumpUrl)}" target="_blank" rel="noopener">飞猪上看详情</a>` : ""}
        </div>
      </div>
    </article>`;
  }

  function listHtml(items) {
    return items.map((raw, index) => itemHtml(raw, index)).join("");
  }

  /* 页头那一行：定位认出的省市在前；实际拿去检索的城市不在这行里（服务端按坐标认出的、或用户自己说的）就补在后面。
     渲染时现拼，不往旧文案后面追加，用户改口说了别的城市也不会摞在一起 */
  function hereText(s) {
    const city = s.city || "";
    if (!s.label) return city || (s.pos ? TEXT.unnamedHere : TEXT.locating);
    return city && s.label.indexOf(city) === -1 ? s.label + " · " + city : s.label;
  }

  function bodyHtml() {
    const s = state;
    if (s.phase === "unsupported") {
      return `<div class="ai-error" role="alert"><p>${esc(s.error || TEXT.unsupported)}</p></div>`;
    }
    if (s.phase === "error") {
      return `<div class="ai-error" role="alert">
        <p>${esc(s.error || TEXT.failed)}</p>
        <div class="ai-error-actions"><button type="button" class="btn btn-orange" onclick="Nearby.refresh()">${esc(TEXT.retry)}</button></div>
      </div>`;
    }
    const loading = s.phase === "idle" || s.phase === "loading";
    const notes = (s.degraded || []).map(key => DEGRADED[key] || "").filter(Boolean);
    /* 既没认出城市、也没有可参照的第一站：请用户说一句城市名，而不是让人干瞪着一个空结果 */
    const asking = !loading && !s.items.length && !s.far.length && !s.city && !s.preview;
    /* 请用户说城市名时，下面那张卡片已经解释了原因，更新时间后面不再重复一遍 */
    const shown = asking ? [] : notes;
    const head = `<div class="nb-head">
      <div class="nb-here">
        <span class="nb-dot" aria-hidden="true"></span>
        <div><b>${esc(s.preview ? TEXT.previewTitle : TEXT.here)}</b><span>${esc(s.preview
          ? fmt(s.preview.far ? TEXT.previewSub : TEXT.previewNoPos, { name: s.preview.name, far: s.preview.far })
          : hereText(s))}</span></div>
      </div>
      <button type="button" class="nb-refresh" onclick="Nearby.refresh()">${esc(loading ? "…" : TEXT.refresh)}</button>
    </div>
    <div class="nb-radii" role="group" aria-label="搜索范围">
      ${RADII.map(r => `<button type="button" class="nb-radius" aria-pressed="${s.radius === r}" onclick="Nearby.setRadius(${r})">${radiusText(r)}</button>`).join("")}
    </div>
    ${s.at && !loading ? `<p class="nb-meta">${esc(fmt(TEXT.updated, { time: clockText(s.at) }))}${shown.length ? " · " + esc(shown.join("；")) : ""}</p>` : ""}`;
    if (loading) {
      return head + `<div class="nb-loading" role="status" aria-live="polite">
        <p>${esc(s.preview ? TEXT.previewSearching : (s.pos ? TEXT.searching : TEXT.locating))}</p>
        <div class="ai-skeleton"></div><div class="ai-skeleton"></div><div class="ai-skeleton"></div>
      </div>`;
    }
    if (!s.items.length && !s.far.length) {
      /* 既没认出城市、也没有可参照的第一站：请用户说一句城市名，而不是让人干瞪着一个空结果 */
      const ask = asking
        ? `<div class="nb-ask"><input id="nb-city-input" type="text" maxlength="20" autocomplete="off" enterkeyhint="go" placeholder="例如 苏州" aria-label="你所在的城市" onkeydown="if(event.key==='Enter'){event.preventDefault();Nearby.setCity();}"><button type="button" class="btn btn-orange" onclick="Nearby.setCity()">${esc(TEXT.lookAround)}</button></div>`
        : "";
      /* 请求用户说城市名时，上面那句话已经解释了原因，不再重复一条说明 */
      return head + `<div class="nb-empty"><p>${esc(ask ? TEXT.noCityAsk : TEXT.empty)}</p>${ask}</div>` + (ask ? "" : notesHtml(notes)) + footHtml();
    }
    const farTitle = s.items.length ? "" : `<p class="nb-far-title">${esc(fmt(s.preview ? TEXT.previewFar : TEXT.farTitle, { radius: radiusText(s.radius) }))}</p>`;
    return head + farTitle + `<div class="nb-list">${listHtml(s.items.length ? s.items : s.far)}</div>`
      + notesHtml(notes) + footHtml();
  }

  function notesHtml(notes) {
    return notes.length ? `<div class="xp-degraded">${notes.map(text => `<p>${esc(text)}</p>`).join("")}</div>` : "";
  }

  function footHtml() {
    return `<p class="nb-foot">${esc(TEXT.foot)}</p>`;
  }

  function errorOf(status, data) {
    const code = data && data.error && data.error.code;
    const err = new Error(code || "unknown");
    err.code = code || (status === 429 ? "rate_limited" : "unknown");
    return err;
  }

  /* 行程里还没去、且有坐标的站点：一起参与"离你多远"的计算 */
  function candidates(trip) {
    if (!trip || !Array.isArray(trip.days)) return [];
    const out = [];
    trip.days.forEach(day => {
      (day && Array.isArray(day.stops) ? day.stops : []).forEach(stop => {
        if (!stop || !stop.name || stop.done) return;
        const lat = Number(stop.lat);
        const lng = Number(stop.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || (!lat && !lng)) return;
        out.push({
          id: String(stop.poiId == null ? "" : stop.poiId),
          name: String(stop.name).slice(0, 40),
          address: String(stop.address == null ? "" : stop.address).slice(0, 80),
          lat: lat,
          lng: lng,
        });
      });
    });
    return out.slice(0, 40);
  }

  function currentTrip() {
    return window.TripCenter && typeof window.TripCenter.currentTrip === "function"
      ? window.TripCenter.currentTrip()
      : null;
  }

  /* 这次是围着哪条行程看：从某条行程的页面进来的就是那条（它未必是「当前行程」——
     两条行程出发日相同时「当前行程」取排在前面的一条，不一定是用户正在看的那条） */
  function tripFor() {
    const store = deps ? deps.aiStore : null;
    if (state.tripId && store && typeof store.getItinerary === "function") {
      const own = store.getItinerary(state.tripId);
      if (own) return own;
    }
    return currentTrip();
  }

  /* 去飞猪检索哪个城市：行前踩点时一定是行程城市；现场时只用「你所在的城市」——
     人还没到目的地的话，拿行程城市去检索只会搜出几百公里外的地点，不如不传，让服务端按坐标认 */
  function searchCity(trip) {
    const own = state.city;
    const destination = (trip && trip.city) || "";
    return String((state.preview ? destination || own : own) || "");
  }

  window.Nearby = {
    /* 行程里有没有能当圆心的站点（还没去、带坐标）：行程还没开始时，「抬眼看看」是去第一站踩点，没有这样的站点就不给这个入口 */
    hasAnchor(trip) {
      return !!anchor(trip || currentTrip());
    },
    /* 后端是否开通了空间感知（/api/ai/health 的 features） */
    can() {
      return hasFeature("nearby");
    },

    /* 依赖由 App.boot() 注入 */
    init(next) {
      const missing = ["store", "aiStore", "toast", "iconify", "escapeHtml", "app"].filter(key => !next || !next[key]);
      if (missing.length) throw new Error("Nearby.init missing: " + missing.join(", "));
      deps = next;
    },

    open(opts) {
      const d = need();
      if (!this.can()) {
        state.phase = "unsupported";
        state.error = TEXT.noBackend;
      }
      const tripId = opts && opts.tripId ? String(opts.tripId) : "";
      const sameTrip = tripId === state.tripId;
      state.tripId = tripId;
      if (d.app.current !== "nearby") d.app.go("nearby");
      else this.render();
      if (state.phase === "unsupported") return;
      /* 两分钟内的结果直接复用；刷新按钮、范围切换、换了一条行程才重新检索 */
      if (state.phase === "ready" && sameTrip && Date.now() - state.at < POS_FRESH_MS && !(opts && opts.force)) return;
      this.refresh();
    },

    close() {
      if (ctrl) ctrl.abort();
      state.phase = state.items.length ? "ready" : "idle";
      need().app.go("home");
    },

    render() {
      const box = document.getElementById("nearby-body");
      if (!box || !deps) return;
      box.innerHTML = `<p class="nb-sub">${esc(state.preview ? TEXT.previewList : TEXT.sub)}</p>` + bodyHtml();
      if (box.dataset.nbBound !== "1") {
        box.dataset.nbBound = "1";
        box.addEventListener("click", event => {
          const btn = event.target.closest("button[data-act][data-i]");
          if (!btn) return;
          /* 下标相对于当前渲染的那一份列表（附近结果，或"附近没有"时的最近几处） */
          const list = state.items.length ? state.items : state.far;
          const item = list[Number(btn.dataset.i)];
          if (!item) return;
          if (btn.dataset.act === "guide") this.guide(item);
          else if (btn.dataset.act === "add") this.add(item);
        });
      }
      deps.iconify.apply(box);
    },

    setRadius(meters) {
      if (!RADII.includes(meters) || state.radius === meters) return;
      state.radius = meters;
      state.at = 0;
      this.refresh();
    },

    /* 定位（位置过期才重新定）→ 检索 → 渲染 */
    async refresh() {
      const d = need();
      if (!this.can()) {
        state.phase = "unsupported";
        state.error = TEXT.noBackend;
        this.render();
        return;
      }
      if (ctrl) ctrl.abort();
      const current = new AbortController();
      ctrl = current;
      state.error = "";
      state.phase = "loading";
      this.render();

      const fail = (kind, text) => {
        if (ctrl !== current) return true;
        /* 设备不支持定位：没有重试的余地；被拒绝：说明原因并留「重试」 */
        state.phase = kind === "unsupported" ? "unsupported" : "error";
        state.error = text || TEXT.failed;
        ctrl = null;
        this.render();
        return true;
      };

      /* 换了一条行程：上一条留下的「行前踩点」页头不能带到这里 */
      if (state.tripKey !== state.tripId) state.preview = null;
      const trip = tripFor();
      const first = anchor(trip);
      if (!state.pos || Date.now() - state.posAt > POS_FRESH_MS) {
        let found = null;
        if (typeof Geo !== "undefined" && navigator.geolocation) {
          found = await Geo.resolve({ timeout: LOCATE_TIMEOUT });
          if (ctrl !== current) return;
        }
        if (found && found.pos) {
          state.pos = found.pos;
          state.posAt = Date.now();
          /* 用户自己说过城市名的，以他说的为准 */
          if (!state.told) {
            state.city = String(found.city || "").slice(0, 20);
            state.label = [found.province, found.city, found.place].filter(Boolean).join(" · ");
          }
          /* 与拍照页共用同一份位置：之后拍的照片也落在真实的省市 */
          Geo.apply(found, { refresh: false });
        } else if (!first) {
          /* 设备不支持定位：没有重试的余地；被拒绝：说明原因并留「重试」 */
          return typeof Geo === "undefined" || !navigator.geolocation || Geo.status === "unsupported"
            ? fail("unsupported", TEXT.unsupported)
            : fail("denied", TEXT.denied);
        } else {
          /* 没拿到定位，但行程里有第一站：下面改以第一站为圆心 */
          state.pos = null;
          state.posAt = 0;
        }
      }

      /* 人离第一站还很远（或者没拿到定位）：不讲"脚下"，以第一站为圆心做行前踩点 */
      state.preview = null;
      let center = state.pos;
      if (first && (!center || distanceKm(center.lat, center.lng, first.lat, first.lng) > ONSITE_KM)) {
        const far = center ? distanceKm(center.lat, center.lng, first.lat, first.lng) * 1000 : 0;
        center = { lat: first.lat, lng: first.lng };
        state.preview = { name: first.name, far: far > 0 ? distText(far) : "" };
      }
      state.tripKey = state.tripId;
      this.render();

      const city = searchCity(trip);
      const timer = setTimeout(() => current.abort(), REQUEST_TIMEOUT);
      try {
        const response = await fetch("/api/ai/nearby", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lat: center.lat,
            lng: center.lng,
            /* 行政区没认出城市时退回当前行程的城市；实在没有就只算行程里的地点 */
            city: city.slice(0, 20),
            radius: state.radius,
            candidates: candidates(trip),
          }),
          signal: current.signal,
        });
        const data = await response.json().catch(() => null);
        if (ctrl !== current) return;
        if (!response.ok || !data || data.ok !== true) throw errorOf(response.status, data);
        state.items = (Array.isArray(data.items) ? data.items : []).map(cleanItem).filter(Boolean);
        state.far = (Array.isArray(data.far) ? data.far : []).map(cleanItem).filter(Boolean);
        /* 服务端按坐标认出的城市：浏览器的行政区地图只到省级，靠它补上，换范围时不必再猜。
           这次是我们自己报的城市名（服务端原样回传），就不能当成「你在这座城市」 */
        const resolved = typeof data.city === "string" ? data.city.trim().slice(0, 20) : "";
        if (resolved && !state.city && !city) state.city = resolved;
        /* 服务端在半径内不足 3 处时会自动放宽到 10 公里：范围按钮跟着显示实际用的半径 */
        const used = Number(data.radius);
        state.radius = Number.isFinite(used) && used > 0 ? used : state.radius;
        state.degraded = Array.isArray(data.degraded) ? data.degraded.filter(key => typeof key === "string") : [];
        state.phase = "ready";
        state.at = Date.now();
      } catch (err) {
        if (ctrl !== current) return;
        state.phase = "error";
        state.error = (err && err.name === "AbortError") ? ERRORS.flyai_timeout
          : (err && ERRORS[err.code]) || TEXT.failed;
      } finally {
        clearTimeout(timer);
        if (ctrl === current) ctrl = null;
      }
      this.render();
    },

    /* 没认出城市时请用户说一句：这次会话里都按它检索 */
    setCity() {
      const input = document.getElementById("nb-city-input");
      const name = String(input ? input.value : "").trim().slice(0, 20);
      if (!name) {
        need().toast.show(TEXT.cityRequired);
        return;
      }
      state.city = name;
      state.told = true;
      this.refresh();
    },

    /* 每个地点都能先听讲解：地名交给 AI 私人讲解员 */
    guide(item) {
      if (!window.Guide || !Guide.openPlace) return;
      Guide.openPlace({ name: item.name, city: searchCity(tripFor()).slice(0, 20), province: "" });
    },

    /* 看顺眼了就加进行程：今天（或第一天）多一个站点 */
    add(item) {
      const d = need();
      const key = item.id || item.name;
      if (state.added[key]) return;
      if (!window.TripCenter || typeof TripCenter.appendStop !== "function") {
        d.toast.show(TEXT.needTrip);
        return;
      }
      const saved = TripCenter.appendStop(item);
      if (!saved) {
        d.toast.show(TEXT.needTrip);
        return;
      }
      state.added[key] = true;
      d.toast.show(TEXT.addedToast);
      this.render();
    },
  };
})();

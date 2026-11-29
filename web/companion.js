/* 行中旅伴：把「下一站还有多远、几点该出发、到了没有」变成一句主动提醒。
   - 浏览器已授权定位时，本次会话每分钟静默刷新一次；没授权就只是一个「定位」按钮，绝不偷偷定位
   - 没有进行中的行程、或没有下一站时什么都不显示，也不弹错打扰
   - 距离按直线估算，路程时间只是粗估，导航交给地图 App */
(function () {
  "use strict";

  const WALK_M_PER_MIN = 72;   /* 步行约 4.3 km/h */
  const CAR_M_PER_MIN = 330;   /* 市内车程粗估约 20 km/h，含等车 */
  const WALK_LIMIT_M = 2000;   /* 两公里以内才说"步行约"，更远说"车程约" */
  const ARRIVE_M = 150;        /* 离站点 150 米内算"到了" */
  const ONSITE_M = 50000;      /* 离站点 50 公里以外算"人还没到"：不讲方向和车程，改请他先听讲解 */
  const REFRESH_MS = 60000;
  const TIMEOUT_MS = 9000;
  const DIRS = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];

  const TEXT = {
    ask: "看看离下一站还有多远",
    locate: "定位",
    busy: "正在定位…",
    denied: "没拿到定位，请在浏览器里允许定位后再试",
    unsupported: "这台设备不支持定位",
    done: "今天的站点都走完了，拍一张留个纪念",
    arrive: "已经到「{name}」附近了，拍一张让导游讲讲",
    shoot: "拍一张",
    leave: "该出发去「{name}」了 · {how}",
    next: "下一站「{name}」在{dir}方向 · {how}",
    nextLeave: " · 建议 {time} 前出发",
    plain: "下一站「{name}」{day}{time}",
    far: "还没到「{name}」，先听讲解熟悉一下",
    navigate: "导航",
    preview: "出发前，先听听「{name}」的讲解",
    listen: "听讲解",
  };

  const state = {
    hint: null,       /* 当前提醒：{ kind, text, act, actText, name, lat, lng } */
    pos: null,        /* 本次会话拿到的位置 { lat, lng } */
    locating: false,
    granted: false,
    timer: null,
  };
  let deps = null;

  function esc(value) {
    return deps ? deps.escapeHtml(value == null ? "" : String(value)) : String(value == null ? "" : value);
  }

  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  function todayKey() {
    const d = new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function nowMin() {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  }

  function fmt(text, values) {
    return String(text).replace(/\{(\w+)\}/g, (match, key) => (values && values[key] != null ? values[key] : match));
  }

  function isDated(trip) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(trip.startDate || "")) && /^\d{4}-\d{2}-\d{2}$/.test(String(trip.endDate || ""));
  }

  function isOngoing(trip) {
    const today = todayKey();
    return isDated(trip) && trip.startDate <= today && trip.endDate >= today;
  }

  function isUpcoming(trip) {
    return isDated(trip) && trip.startDate > todayKey();
  }

  /* 行前预习的「听讲解」要靠服务端的按地点讲解；旧版服务端没有这项能力时，行前这一行整行不显示。
     行中的提醒只用定位和本地行程，不依赖服务端，照常显示。 */
  function canGuide() {
    const health = window.AI_HEALTH;
    return !!(health && Array.isArray(health.features) && health.features.includes("guide.place"));
  }

  /* 下一站：今天的未完成站点优先；今天排完了才看后面几天（只报时间，不算距离） */
  function nextStop(trip) {
    const days = Array.isArray(trip.days) ? trip.days : [];
    const today = todayKey();
    let later = null;
    for (let dayIndex = 0; dayIndex < days.length; dayIndex++) {
      const day = days[dayIndex];
      const stops = day && Array.isArray(day.stops) ? day.stops : [];
      for (let stopIndex = 0; stopIndex < stops.length; stopIndex++) {
        const stop = stops[stopIndex];
        if (!stop || !stop.name || stop.done) continue;
        const item = { stop: stop, day: day, today: !!day && day.date === today };
        if (item.today) return item;
        if (!later) later = item;
      }
    }
    return later;
  }

  function distanceM(lat1, lng1, lat2, lng2) {
    const rad = Math.PI / 180;
    const dphi = (lat2 - lat1) * rad;
    const dlmb = (lng2 - lng1) * rad;
    const a = Math.sin(dphi / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dlmb / 2) ** 2;
    return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function bearingDeg(lat1, lng1, lat2, lng2) {
    const rad = Math.PI / 180;
    const dlng = (lng2 - lng1) * rad;
    const y = Math.sin(dlng) * Math.cos(lat2 * rad);
    const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos(dlng);
    return (Math.round(Math.atan2(y, x) / rad) + 360) % 360;
  }

  function distText(meters) {
    if (meters < 1000) return Math.max(10, Math.round(meters / 10) * 10) + " 米";
    return (meters / 1000).toFixed(1) + " 公里";
  }

  function travelText(meters) {
    const perMin = meters <= WALK_LIMIT_M ? WALK_M_PER_MIN : CAR_M_PER_MIN;
    const minutes = Math.max(1, Math.ceil(meters / perMin));
    return (meters <= WALK_LIMIT_M ? "步行约 " : "车程约 ") + minutes + " 分钟";
  }

  /* 站点时间只认明确写出来的时刻，如 14:00 / 14:00-16:00；"上午"这类不参与出发提醒 */
  function clockMin(value) {
    const match = /(\d{1,2}):(\d{2})/.exec(String(value == null ? "" : value));
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!(hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59)) return null;
    return hours * 60 + minutes;
  }

  function clockText(totalMin) {
    return pad2(Math.floor(totalMin / 60)) + ":" + pad2(totalMin % 60);
  }

  function dayText(day) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String((day && day.date) || ""));
    return match ? Number(match[2]) + "月" + Number(match[3]) + "日" : "";
  }

  /* 把行程与当前位置合成一句提醒 */
  function compute(trip) {
    if (!deps || !trip) return null;
    const next = nextStop(trip);
    if (isUpcoming(trip)) {
      if (!canGuide()) return null;
      const name = next ? String(next.stop.name) : "";
      if (!name) {
        return trip.city
          ? { kind: "preview", text: fmt(TEXT.preview, { name: trip.city }), act: "guide", actText: TEXT.listen, name: trip.city }
          : null;
      }
      return { kind: "preview", text: fmt(TEXT.preview, { name: name }), act: "guide", actText: TEXT.listen, name: name };
    }
    if (!isOngoing(trip)) return null;
    if (!next) return { kind: "done", text: TEXT.done, act: "shoot", actText: TEXT.shoot };
    const name = String(next.stop.name);
    const lat = Number(next.stop.lat);
    const lng = Number(next.stop.lng);
    const hasGeo = Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0);
    if (state.locating) return { kind: "busy", text: TEXT.busy, act: "", actText: "", name: name };
    if (!state.pos || !hasGeo) {
      /* 还没定位：先请用户点一下；站点没有坐标时只报时间，导航交给地图按名字搜 */
      const time = clockMin(next.stop.time);
      const day = next.today ? "" : " · " + dayText(next.day);
      return {
        kind: state.pos ? "time" : "ask",
        text: state.pos
          ? fmt(TEXT.plain, { name: name, day: day, time: time === null ? "" : " · " + clockText(time) })
          : TEXT.ask,
        act: state.pos ? "navigate" : "locate",
        actText: state.pos ? TEXT.navigate : TEXT.locate,
        name: name,
      };
    }
    const dist = distanceM(state.pos.lat, state.pos.lng, lat, lng);
    /* 人离站点还很远（多半是出发前在家里翻行程）：报"东南方向 1100 公里"没有意义，请他先听讲解 */
    if (dist > ONSITE_M) {
      return {
        kind: "far",
        text: fmt(TEXT.far, { name: name }),
        act: canGuide() ? "guide" : "",
        actText: canGuide() ? TEXT.listen : "",
        name: name,
      };
    }
    const how = distText(dist) + " · " + travelText(dist);
    const base = { act: "navigate", actText: TEXT.navigate, name: name, lat: lat, lng: lng };
    if (dist <= ARRIVE_M) {
      return { kind: "arrive", text: fmt(TEXT.arrive, { name: name }), act: "shoot", actText: TEXT.shoot, name: name };
    }
    const time = clockMin(next.stop.time);
    if (next.today && time !== null) {
      const travel = Math.ceil(dist / (dist <= WALK_LIMIT_M ? WALK_M_PER_MIN : CAR_M_PER_MIN));
      if (time - travel <= nowMin()) {
        return Object.assign(base, { kind: "leave", text: fmt(TEXT.leave, { name: name, how: how }) });
      }
      return Object.assign(base, {
        kind: "next",
        text: fmt(TEXT.next, { name: name, dir: DIRS[Math.round(bearingDeg(state.pos.lat, state.pos.lng, lat, lng) / 45) % 8], dist: distText(dist), how: how })
          + fmt(TEXT.nextLeave, { time: clockText(time - travel) }),
      });
    }
    return Object.assign(base, {
      kind: "next",
      text: fmt(TEXT.next, { name: name, dir: DIRS[Math.round(bearingDeg(state.pos.lat, state.pos.lng, lat, lng) / 45) % 8], dist: distText(dist), how: how }),
    });
  }

  const ICONS = { arrive: "sparkles", preview: "sparkles", far: "sparkles", done: "check", busy: "compass", ask: "map-pin" };

  function rowHtml(hint) {
    if (!hint) return "";
    return `<div class="cp-row" data-kind="${esc(hint.kind)}" role="status" aria-live="polite">
      <i data-icon="${esc(ICONS[hint.kind] || "compass")}" data-size="15"></i>
      <span class="cp-text">${esc(hint.text)}</span>
      ${hint.act ? `<button type="button" class="cp-act" onclick="Companion.act('${esc(hint.act)}')">${esc(hint.actText)}</button>` : ""}
    </div>`;
  }

  function amapUrl(name, trip, lat, lng) {
    const city = (trip && trip.city) || "";
    if (lat !== undefined && lng !== undefined) {
      return "https://uri.amap.com/marker?position=" + lng + "," + lat + "&name=" + encodeURIComponent(name) + "&src=guikesong&callnative=1";
    }
    return "https://uri.amap.com/search?keyword=" + encodeURIComponent(name + " " + city) + "&src=guikesong&callnative=1";
  }

  window.Companion = {
    /* 依赖由 App.boot() 注入；TripCenter 渲染首页时会先于 init 调用 blockHtml，所以每个方法都要能空跑 */
    init(next) {
      if (!next || !next.escapeHtml || !next.iconify || !next.toast || !next.app) throw new Error("Companion.init missing deps");
      deps = next;
      this._watchPermission();
    },

    /* 首页卡片 / 今天面板共用的一行 */
    blockHtml(trip) {
      if (!deps || !trip) return "";
      state.hint = compute(trip);
      return rowHtml(state.hint);
    },

    paint() {
      if (!deps) return;
      const trip = this.currentTrip();
      state.hint = trip ? compute(trip) : null;
      const box = document.getElementById("tc-companion");
      if (box) {
        box.innerHTML = rowHtml(state.hint);
        deps.iconify.apply(box);
      }
      if (document.getElementById("companion-row") && window.TripCenter) window.TripCenter.renderHomeCard();
    },

    currentTrip() {
      return window.TripCenter && typeof window.TripCenter.currentTrip === "function"
        ? window.TripCenter.currentTrip()
        : null;
    },

    /* 用户点了行上的按钮 */
    act(kind) {
      if (!deps) return;
      const hint = state.hint || {};
      if (kind === "locate") {
        this.refresh();
        return;
      }
      if (kind === "navigate") {
        if (hint.name) window.open(amapUrl(hint.name, this.currentTrip(), hint.lat, hint.lng), "_blank", "noopener");
        return;
      }
      if (kind === "shoot") {
        if (typeof Camera !== "undefined" && Camera.open) Camera.open();
        return;
      }
      if (kind === "guide" && hint.name && window.Guide && Guide.openPlace) {
        const trip = this.currentTrip() || {};
        Guide.openPlace({ name: hint.name, city: trip.city || "", province: trip.province || "" });
      }
    },

    /* 定位一次并重算提醒；silent=true 用于后台定时刷新，失败不弹提示、不丢上一次的位置 */
    async refresh(opts) {
      if (!deps || state.locating) return;
      if (typeof Geo === "undefined" || !navigator.geolocation) {
        state.pos = null;
        state.granted = false;
        deps.toast.show(TEXT.unsupported);
        this.paint();
        return;
      }
      const silent = !!(opts && opts.silent);
      state.locating = true;
      this.paint();
      const found = await Geo.resolve({ timeout: TIMEOUT_MS });
      state.locating = false;
      if (!found || !found.pos) {
        if (!silent) {
          state.pos = null;
          state.granted = false;
          deps.toast.show(Geo.status === "unsupported" ? TEXT.unsupported : TEXT.denied);
          this._stop();
        }
        this.paint();
        return;
      }
      state.pos = found.pos;
      state.granted = true;
      /* 与拍照页共用同一份位置：之后拍的照片也落在真实的省市 */
      Geo.apply(found, { refresh: false });
      this.paint();
      this._start();
    },

    /* 已授权（浏览器权限为 granted）时每分钟静默刷新；页面在后台时不算 */
    _start() {
      this._stop();
      if (!state.granted) return;
      state.timer = setInterval(() => {
        if (!deps || !state.granted || document.visibilityState !== "visible") return;
        if (deps.app.current !== "home" && deps.app.current !== "trips") return;
        this.refresh({ silent: true });
      }, REFRESH_MS);
    },

    _stop() {
      if (state.timer) clearInterval(state.timer);
      state.timer = null;
    },

    /* 浏览器明确说"已授权"才自动刷新；查询不了的浏览器以用户点过「定位」为准 */
    async _watchPermission() {
      try {
        if (!navigator.permissions || typeof navigator.permissions.query !== "function") return;
        const status = await navigator.permissions.query({ name: "geolocation" });
        const sync = () => {
          if (status.state !== "granted") return;
          state.granted = true;
          const trip = this.currentTrip();
          /* 只在真的在旅途中、且下一站等着一句话提醒时才定位，平时不白跑一次 */
          if (trip && isOngoing(trip) && nextStop(trip)) this.refresh({ silent: true });
          else this._start();
        };
        if (status.addEventListener) status.addEventListener("change", sync);
        sync();
      } catch (e) { /* 不支持权限查询：保持手动触发 */ }
    },
  };
})();

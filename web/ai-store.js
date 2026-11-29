/* AI 本地持久层 · 讲解记录 / 行程记录 / 贴进手账的贴纸 */
(function () {
  "use strict";

  let injected = null;

  function resolveStore() {
    if (!injected || !injected.data) throw new Error("AIStore not initialized");
    return injected;
  }

  function prepare() {
    const s = resolveStore();
    if (!Array.isArray(s.data.guides)) s.data.guides = [];
    if (!Array.isArray(s.data.itineraries)) s.data.itineraries = [];
    return s;
  }

  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  function todayStamp(ts) {
    const d = new Date(ts);
    return d.getFullYear() + "." + pad2(d.getMonth() + 1) + "." + pad2(d.getDate());
  }

  function newId(prefix, list) {
    const base = prefix + Date.now();
    let id = base;
    let n = 1;
    while (list.some(rec => rec && rec.id === id)) id = base + "-" + n++;
    return id;
  }

  function mergeRecord(existing, incoming, extra) {
    const id = existing.id;
    const createdAt = existing.createdAt != null ? existing.createdAt : Date.now();
    const merged = Object.assign({}, existing, incoming);
    merged.id = id;
    merged.createdAt = createdAt;
    Object.keys(extra || {}).forEach(key => {
      if (extra[key] !== undefined && extra[key] !== null) merged[key] = extra[key];
    });
    return merged;
  }

  function upsert(list, record, idPrefix, fieldDefaults, extra) {
    let index = -1;
    if (record.id) {
      index = list.findIndex(rec => rec && rec.id === record.id);
    }
    if (index >= 0) {
      const merged = mergeRecord(list[index], record, extra);
      list[index] = merged;
      return merged;
    }
    const created = Object.assign({}, fieldDefaults(), record, extra || {});
    if (!record.id) created.id = newId(idPrefix, list);
    list.push(created);
    return created;
  }

  function guideDefaults() {
    return { stickerId: "", city: "", createdAt: Date.now() };
  }

  function itineraryDefaults() {
    return {
      city: "",
      title: "",
      startDate: "",
      endDate: "",
      companions: "",
      notes: "",
      budget: 0,
      interests: [],
      days: [],
      hotels: [],
      flights: [],
      trains: [],
      expenses: [],
      checklist: [],
      pois: [],
      source: "flyai",
      createdAt: Date.now(),
    };
  }

  const ITINERARY_LISTS = ["interests", "days", "hotels", "flights", "trains", "expenses", "checklist", "pois"];

  /* 补齐旧记录与 AI 结果里缺失的结构字段：只填空值，不覆盖已有内容 */
  function fillItinerary(record) {
    if (!record || typeof record !== "object") return record;
    const defaults = itineraryDefaults();
    Object.keys(defaults).forEach(key => {
      if (record[key] === undefined || record[key] === null) record[key] = defaults[key];
    });
    ITINERARY_LISTS.forEach(key => {
      if (!Array.isArray(record[key])) record[key] = [];
    });
    record.days.forEach(day => {
      if (!day || typeof day !== "object") return;
      if (!Array.isArray(day.stops)) day.stops = [];
      day.stops.forEach(stop => {
        if (stop && typeof stop === "object" && stop.done === undefined) stop.done = false;
      });
    });
    record.expenses.forEach(item => {
      if (item && typeof item === "object" && !item.id) item.id = newId("e", record.expenses.filter(Boolean));
    });
    record.checklist.forEach(item => {
      if (item && typeof item === "object" && !item.id) item.id = newId("c", record.checklist.filter(Boolean));
    });
    return record;
  }

  function guideStickerText(guide) {
    return "【AI 导游】" + (guide.title || "") + "\n" + (guide.summary || "");
  }

  function itineraryStickerText(itinerary) {
    const days = (itinerary.days || []).map(day => {
      const stops = (day.stops || []).map(stop => stop && stop.name).filter(Boolean).slice(0, 3);
      return (day.date || "") + " " + (day.theme || "") + " · " + stops.join(" / ");
    });
    return "【行程】" + (itinerary.title || "") + "\n" + days.join("\n");
  }

  function baseSticker(id, text, textKind, city, province) {
    const ts = Date.now();
    return {
      id: id,
      text: text,
      textKind: textKind,
      frame: null,
      video: null,
      style: "album",
      title: "",
      note: "",
      message: "",
      persons: [],
      province: province || "",
      city: city || "",
      placed: false,
      page: 0,
      x: 0.5,
      y: 0.5,
      rot: 0,
      scale: 1,
      favorite: false,
      takenAt: ts,
      date: todayStamp(ts),
    };
  }

  function pinSticker(s, matchField, recordId, text, textKind, city, province) {
    if (!Array.isArray(s.data.stickers)) s.data.stickers = [];
    const stickers = s.data.stickers;
    const existing = stickers.find(item => item && item[matchField] === recordId);
    if (existing) return existing;
    const sticker = baseSticker(newId("t", stickers), text, textKind, city, province);
    sticker[matchField] = recordId;
    stickers.push(sticker);
    s.save();
    return sticker;
  }

  window.AIStore = {
    /* 唯一的 Store 来源：由 App.boot() 注入，模块内不再猜测全局 */
    init(store) {
      if (!store || !store.data) throw new Error("AIStore.init requires a Store");
      injected = store;
    },

    ensure() {
      const s = prepare();
      s.save();
      return s.data;
    },

    listGuides() {
      const data = resolveStore().data;
      return Array.isArray(data.guides) ? data.guides.slice() : [];
    },

    getGuide(id) {
      const data = resolveStore().data;
      if (!Array.isArray(data.guides)) return null;
      return data.guides.find(rec => rec && rec.id === id) || null;
    },

    addGuide(guide, options) {
      const s = prepare();
      const opts = options || {};
      const extra = {};
      if (opts.stickerId !== undefined) extra.stickerId = opts.stickerId;
      if (opts.city !== undefined) extra.city = opts.city;
      const record = upsert(s.data.guides, Object.assign({}, guide), "g", guideDefaults, extra);
      s.save();
      return record;
    },

    updateGuide(id, patch) {
      const s = prepare();
      const record = s.data.guides.find(rec => rec && rec.id === id);
      if (!record) return null;
      if (patch && typeof patch === "object") Object.assign(record, patch);
      s.save();
      return record;
    },

    listItineraries() {
      const data = resolveStore().data;
      return Array.isArray(data.itineraries) ? data.itineraries.slice() : [];
    },

    getItinerary(id) {
      const data = resolveStore().data;
      if (!Array.isArray(data.itineraries)) return null;
      return data.itineraries.find(rec => rec && rec.id === id) || null;
    },

    addItinerary(itinerary) {
      const s = prepare();
      const record = upsert(s.data.itineraries, Object.assign({}, itinerary || {}), "i", itineraryDefaults, null);
      fillItinerary(record);
      s.save();
      return record;
    },

    updateItinerary(id, patch) {
      const s = prepare();
      const record = s.data.itineraries.find(rec => rec && rec.id === id);
      if (!record) return null;
      Object.assign(record, patch && typeof patch === "object" ? patch : {}, { updatedAt: Date.now() });
      fillItinerary(record);
      s.save();
      return record;
    },

    removeItinerary(id) {
      const s = prepare();
      const list = s.data.itineraries;
      const index = list.findIndex(rec => rec && rec.id === id);
      if (index < 0) return false;
      list.splice(index, 1);
      s.save();
      return true;
    },

    pinGuideAsSticker(guide, stickerId) {
      const s = prepare();
      if (!Array.isArray(s.data.stickers)) s.data.stickers = [];
      const stickers = s.data.stickers;
      const existing = stickers.find(item => item && item.guideId === guide.id);
      if (existing) return existing;
      if (stickerId) {
        const hit = stickers.find(item => item && item.id === stickerId);
        if (hit) {
          hit.guideId = guide.id;
          hit.note = guide.title || "";
          s.save();
          return hit;
        }
      }
      const place = guide.place || {};
      return pinSticker(
        s,
        "guideId",
        guide.id,
        guideStickerText(guide),
        "guide",
        place.city || "",
        place.province || ""
      );
    },

    pinItineraryAsSticker(itinerary) {
      const s = prepare();
      return pinSticker(
        s,
        "itineraryId",
        itinerary.id,
        itineraryStickerText(itinerary),
        "itinerary",
        itinerary.city || "",
        itinerary.province || ""
      );
    },
  };
})();
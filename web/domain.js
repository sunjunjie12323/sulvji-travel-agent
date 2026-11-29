/* ==========================================================================
   领域模型层 domain.js
   从 app.js（3500+ 行单文件）中切出的四个领域模块：
     Trip      一次旅行的自动聚合（相邻拍摄 ≤72h 视为同一次）
     Booklet   一键成册（多页排版 → 导出 PNG）
     Recall    回顾提醒（一年前的今天）
     ShareCard Live 分享卡（3:4 竖卡）
   约定：本文件只放"与界面无关的领域逻辑"，不操作 DOM 事件、不写样式。
   它依赖 app.js 里的 Store / Toast / loadImg / frameOf / escapeHtml / Iconify ——
   这些都是调用期依赖，所以本文件必须先于 app.js 加载。
   ========================================================================== */
/* ================= Trip：一次旅行（核心模型） =================
   产品主线是「一次旅行 → 一本书」，所以"旅行"必须是一等公民，而不是让用户
   手工去建章节。规则：按拍摄时间排序，相邻两张间隔 ≤ 72 小时视为同一次旅行。
   这样用户什么都不用做，打开就已经是"这一次"。 */
const Trip = {
  GAP_MS: 72 * 3600 * 1000,

  /* 把贴纸聚成若干次旅行，最近的在前 */
  all() {
    const list = Store.data.stickers
      .filter(s => !s.text && !s.deletedAt)
      .slice()
      .sort((a, b) => (a.takenAt || 0) - (b.takenAt || 0));
    if (!list.length) return [];
    const trips = [];
    let cur = null;
    for (const s of list) {
      const t = s.takenAt || 0;
      if (!cur || t - cur.lastAt > this.GAP_MS) {
        cur = { stickers: [], firstAt: t, lastAt: t };
        trips.push(cur);
      }
      cur.stickers.push(s);
      cur.lastAt = Math.max(cur.lastAt, t);
    }
    return trips.map((tr, i) => this.describe(tr, trips.length - i)).reverse();
  },

  describe(tr, seq) {
    const ss = tr.stickers;
    const days = Math.max(1, Math.round((tr.lastAt - tr.firstAt) / 86400000) + 1);
    const nights = Math.max(0, days - 1);
    // 主城市：出现最多的城市；没有则取省份
    const tally = {};
    ss.forEach(s => { const k = s.city || s.province || ""; if (k) tally[k] = (tally[k] || 0) + 1; });
    const mainCity = Object.keys(tally).sort((a, b) => tally[b] - tally[a])[0] || "";
    const cities = Object.keys(tally);
    const provinces = [...new Set(ss.map(s => s.province).filter(Boolean))];
    const cover = ss.find(s => s.frame || s.photo) || ss[0];
    const title = mainCity
      ? `${mainCity} · ${days}天${nights > 0 ? nights + "夜" : ""}`
      : `第 ${seq} 次旅行`;
    return {
      seq, title, days, nights,
      startAt: tr.firstAt, endAt: tr.lastAt,
      count: ss.length,
      cities, provinces,
      cover,
      stickers: ss,
      isCurrent: false,
    };
  },

  /* 最近一次旅行 = 首页要回答的"我现在在干嘛" */
  current() {
    const all = this.all();
    if (!all.length) return null;
    const t = all[0];
    t.isCurrent = Date.now() - t.lastAt < 7 * 86400000;  // 一周内算"正在进行"
    return t;
  },

  /* 供 UI 的一句话摘要：标题已经有城市与天数，这里补"多少段 + 什么时候" */
  subtitle(t) {
    if (!t) return "还没有记录，拍下第一段回忆吧";
    const parts = [`${t.count} 段回忆`];
    const md = (ts) => {
      const d = new Date(ts);
      return `${d.getMonth() + 1}.${String(d.getDate()).padStart(2, "0")}`;
    };
    if (t.endAt && t.startAt && t.endAt - t.startAt >= 86400000) {
      parts.push(`${md(t.startAt)}–${md(t.endAt)}`);
    } else if (t.endAt) {
      parts.push(md(t.endAt));
    }
    if (t.cities.length > 1) parts.push(`${t.cities.length} 个地方`);
    return parts.join(" · ");
  },
};
/* ================= 成册：一键把一次旅行导出成一册 =================
   产品主张的落点——不是"存了 42 张照片"，而是"我有了一本可以送人的书"。
   输出：封面（旅程标题 / 天数 / 张数 / 地点）+ 每页 4 张的正文页 + 尾页落款。 */
const Booklet = {
  W: 1240, PAGE_H: 1654, PAD: 96, PER_PAGE: 4,

  /* AI 数据源由 App.boot() 显式注入：guides 提供 getGuide，itineraries 提供 listItineraries */
  _deps: null,

  init(deps) {
    if (!deps || !deps.guides || !deps.itineraries) {
      throw new Error("Booklet.init requires guides and itineraries");
    }
    this._deps = { guides: deps.guides, itineraries: deps.itineraries };
  },

  _itineraries() {
    if (!this._deps) throw new Error("Booklet not initialized");
    return this._deps.itineraries;
  },

  _guides() {
    if (!this._deps) throw new Error("Booklet not initialized");
    return this._deps.guides;
  },

  /* 有 AI 行程时封面后多插一页；没有行程时保持原版式 */
  itineraryPage() {
    const src = this._itineraries();
    return src && src.listItineraries().length ? 1 : 0;
  },

  /* 成册只排一条行程，取最新创建的一条 */
  itineraryRecord() {
    const src = this._itineraries();
    if (!src) return null;
    const list = src.listItineraries();
    if (!Array.isArray(list) || !list.length) return null;
    return list.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
  },

  /* 私密贴纸不进入任何导出：画册长图、打印页、分享卡同一口径 */
  exportableStickers(trip) {
    return (trip.stickers || []).filter((s) => !s.privateOnly);
  },

  plan(trip) {
    const pages = Math.max(1, Math.ceil(this.exportableStickers(trip).length / this.PER_PAGE));
    const itineraryPage = this.itineraryPage();
    // 封面 + 行程页（可选）+ 正文页 + 尾页
    return { cover: 1, itineraryPage, body: pages, total: 1 + itineraryPage + pages + 1 };
  },

  /* 贴纸挂的讲解注脚：标题 + 一条史实与来源，无讲解返回 null */
  guideNote(sticker) {
    const src = this._guides();
    if (!sticker || !sticker.guideId || !src) return null;
    const g = src.getGuide(sticker.guideId);
    if (!g) return null;
    const fact = (g.facts && g.facts[0]) || null;
    return {
      title: String(g.title || ""),
      fact: fact ? String(fact.text || "") : "",
      source: fact && fact.source && fact.source.name ? String(fact.source.name) : "",
    };
  },

  async build(trip, opts) {
    const only = !!(opts && opts.onlyOne);
    const plan = this.plan(trip);
    const H = plan.total * this.PAGE_H;
    const c = document.createElement("canvas");
    c.width = this.W; c.height = H;
    const x = c.getContext("2d");
    const P = this.PAD, W = this.W;

    // 纸底
    x.fillStyle = "#F4F7F5"; x.fillRect(0, 0, W, H);

    /* ---- 封面 ---- */
    x.fillStyle = "#214E40"; x.fillRect(0, 0, W, this.PAGE_H);
    // 封面照（压暗做底）
    const cover = trip.cover && (trip.cover.frame || trip.cover.photo);
    if (cover) {
      const img = await loadImg(cover);
      if (img) {
        x.save();
        x.globalAlpha = .38;
        const sc = Math.max(W / img.width, this.PAGE_H / img.height);
        x.drawImage(img, (W - img.width * sc) / 2, (this.PAGE_H - img.height * sc) / 2, img.width * sc, img.height * sc);
        x.restore();
      }
    }
    x.fillStyle = "rgba(20,40,30,.42)"; x.fillRect(0, 0, W, this.PAGE_H);
    x.textAlign = "center";
    x.fillStyle = "#FFFFFF";
    x.font = "600 84px 'LXGW WenKai', serif";
    x.fillText(trip.title, W / 2, 620);
    x.font = "34px 'LXGW WenKai', serif";
    x.fillStyle = "rgba(255,255,255,.92)";
    const meta = [`${trip.days} 天`, `${trip.count} 段回忆`, ...(trip.cities.length ? [`${trip.cities.length} 个地方`] : [])].join("  ·  ");
    x.fillText(meta, W / 2, 690);
    const d = t => (t ? new Date(t).toISOString().slice(0, 10).replace(/-/g, ".") : "");
    x.font = "26px 'LXGW WenKai', serif";
    x.fillStyle = "rgba(255,255,255,.72)";
    x.fillText(`${d(trip.startAt)} — ${d(trip.endAt)}`, W / 2, 748);
    x.font = "24px 'LXGW WenKai', serif";
    x.fillStyle = "rgba(255,255,255,.55)";
    x.fillText("旅行绘本 · 封面是画，点开是人间", W / 2, this.PAGE_H - 110);

    /* ---- 行程页（封面后） ---- */
    if (plan.itineraryPage === 1) {
      const iy0 = this.PAGE_H;
      const rec = this.itineraryRecord() || {};
      x.textAlign = "center";
      x.fillStyle = "#214E40"; x.font = "600 56px 'LXGW WenKai', serif";
      x.fillText(String(rec.title || ""), W / 2, iy0 + P + 96);
      x.fillStyle = "#8A9189"; x.font = "24px Georgia, serif";
      x.fillText([rec.startDate, rec.endDate].filter(Boolean).join(" — "), W / 2, iy0 + P + 150);

      const days = Array.isArray(rec.days) ? rec.days : [];
      const bottom = iy0 + this.PAGE_H - 140;
      let y = iy0 + P + 236;
      for (const day of days) {
        if (y > bottom) break;      // 多日行程不溢出页面，超出部分不出现在册
        x.textAlign = "left";
        x.fillStyle = "#3A4038"; x.font = "600 28px 'LXGW WenKai', serif";
        x.fillText([day.date, day.theme].filter(Boolean).join(" · "), P, y);
        y += 34;
        const stops = (Array.isArray(day.stops) ? day.stops : []).slice(0, 4);
        for (const st of stops) {
          if (y > bottom) break;
          x.fillStyle = "#5A625C"; x.font = "20px 'LXGW WenKai', serif";
          x.fillText([st.time, st.name].filter(Boolean).join(" · "), P + 18, y);
          y += 28;
        }
        y += 26;
      }

      x.textAlign = "center"; x.fillStyle = "#B7AC94"; x.font = "20px 'LXGW WenKai', serif";
      x.fillText("旅行绘本 · 计划", W / 2, iy0 + this.PAGE_H - 56);
    }

    /* ---- 正文页（私密贴纸不导出） ---- */
    const list = this.exportableStickers(trip);
    for (let p = 0; p < plan.body; p++) {
      const top = (p + 1 + plan.itineraryPage) * this.PAGE_H;
      const slice = list.slice(p * this.PER_PAGE, p * this.PER_PAGE + this.PER_PAGE);
      const cols = 2, cellW = (W - P * 2 - 28) / cols, cellH = cellW * 1.08;
      for (let i = 0; i < slice.length; i++) {
        const s2 = slice[i];
        const cx = P + (i % cols) * (cellW + 28);
        const cy = top + P + Math.floor(i / cols) * (cellH + 118);
        const img = await loadImg(s2.frame || s2.photo);
        // 白卡
        x.save();
        x.shadowColor = "rgba(60,45,25,.16)"; x.shadowBlur = 18; x.shadowOffsetY = 8;
        x.fillStyle = "#FFFFFF";
        x.beginPath(); x.roundRect(cx, cy, cellW, cellH, 10); x.fill();
        x.restore();
        if (img) {
          const s3 = Math.min(img.width, img.height);
          x.save();
          x.beginPath(); x.roundRect(cx + 12, cy + 12, cellW - 24, cellH - 24, 6); x.clip();
          x.drawImage(img, (img.width - s3) / 2, (img.height - s3) / 2, s3, s3, cx + 12, cy + 12, cellW - 24, cellH - 24);
          x.restore();
        }
        // 落款
        x.fillStyle = "#8A9189"; x.textAlign = "left";
        x.font = "20px Georgia, serif";
        x.fillText([s2.date, s2.place || s2.city || s2.province].filter(Boolean).join(" · "), cx + 4, cy + cellH + 30);
        if (s2.message) {
          x.fillStyle = "#5A625C"; x.font = "22px 'LXGW WenKai', serif";
          const msg = s2.message.length > 18 ? s2.message.slice(0, 18) + "…" : s2.message;
          x.fillText(msg, cx + 4, cy + cellH + 62);
        }
        // AI 讲解注脚：贴纸挂过讲解时追加标题与一条史实（不改变卡片尺寸与行距）
        const note = this.guideNote(s2);
        if (note) {
          x.fillStyle = "#5A625C"; x.font = "18px 'LXGW WenKai', serif";
          if (note.title) {
            x.fillText(note.title.length > 16 ? note.title.slice(0, 16) + "…" : note.title, cx + 4, cy + cellH + 84);
          }
          if (note.fact) {
            let line = note.fact.length > 26 ? note.fact.slice(0, 26) + "…" : note.fact;
            if (note.source) line += `（来源：${note.source}）`;
            x.fillText(line, cx + 4, cy + cellH + 106);
          }
        }
      }
      // 页脚
      x.fillStyle = "#B7AC94"; x.textAlign = "center"; x.font = "20px 'LXGW WenKai', serif";
      x.fillText(`${p + 1} / ${plan.body}`, W / 2, top + this.PAGE_H - 56);
    }

    /* ---- 尾页 ---- */
    const ty = (plan.body + 1 + plan.itineraryPage) * this.PAGE_H;
    x.textAlign = "center";
    x.fillStyle = "#214E40"; x.font = "600 46px 'LXGW WenKai', serif";
    x.fillText("这一段，就到这里", W / 2, ty + this.PAGE_H / 2 - 30);
    x.fillStyle = "#8A9189"; x.font = "24px 'LXGW WenKai', serif";
    x.fillText("旅行绘本", W / 2, ty + this.PAGE_H / 2 + 30);

    return c;
  },

  async export(trip) {
    if (!trip) { Toast.show("还没有旅行可以成册"); return null; }
    if (!this.exportableStickers(trip).length) {
      Toast.show("私密回忆不会导出，先取消「仅自己可见」再成册");
      return null;
    }
    // 忙碌态：排版是异步的，连点会导出多份
    if (this._busy) return null;
    this._busy = true;
    try {
    Toast.show("正在排版…");
    const c = await this.build(trip);
    const a = document.createElement("a");
    a.download = `旅行绘本-${trip.title.replace(/[ ·/]+/g, "-").replace(/^-+|-+$/g, "")}.png`;
    a.href = c.toDataURL("image/png");
    a.click();
    Toast.show("成册好了，已保存为图片");
    return c;
    } finally {
      // 必须 finally 释放：中途抛错（如图片加载失败）否则会永久卡在忙碌态
      this._busy = false;
    }
  },
};
/* ================= 回顾提醒：一年前的今天 =================
   留存钩子。规则：某次旅行的开始日期与今天的月/日相差 ≤1 天，且已过去 ≥300 天。 */
const Recall = {
  find(now) {
    const t0 = now || Date.now();
    const today = new Date(t0);
    const trips = Trip.all();
    for (const tr of trips) {
      if (!tr.startAt) continue;
      const d = new Date(tr.startAt);
      const days = (t0 - tr.startAt) / 86400000;
      if (days < 300) continue;
      const delta = Math.abs(this.dayOfYear(d) - this.dayOfYear(today));
      if (delta <= 1 || delta >= 364) {
        return { trip: tr, yearsAgo: Math.max(1, Math.round(days / 365)) };
      }
    }
    return null;
  },

  dayOfYear(d) {
    const start = new Date(d.getFullYear(), 0, 0);
    return Math.floor((d - start) / 86400000);
  },

  card(r) {
    if (!r) return "";
    const y = r.yearsAgo > 1 ? `${r.yearsAgo} 年前` : "一年前";
    return `<div class="recall-card" onclick="Recall.open()">
      <img src="${frameOf(r.trip.cover || r.trip.stickers[0])}" alt="">
      <div class="recall-text">
        <b>${y}的今天，你在${escapeHtml(r.trip.cities[0] || r.trip.provinces[0] || "路上")}</b>
        <span>${escapeHtml(r.trip.title)} · ${r.trip.count} 段回忆</span>
      </div>
      <i data-icon="chevron-right" data-size="18"></i>
    </div>`;
  },

  open() {
    const r = this.find();
    if (!r) return;
    const prov = r.trip.provinces[0];
    Book.open();
    if (prov) setTimeout(() => Book.openChapter(prov), 900);
  },
};

/* ================= 分享卡：把一段 Live 做成可传播的卡 =================
   3:4 竖卡（1080×1350）：真实原片 + 落款 + 寄语 + 品牌。分享到微信也能看清楚。 */
const ShareCard = {
  W: 1080, H: 1350,

  async build(sticker) {
    const c = document.createElement("canvas");
    c.width = this.W; c.height = this.H;
    const x = c.getContext("2d");
    x.fillStyle = "#F4F7F5"; x.fillRect(0, 0, this.W, this.H);

    // 画面：方形居中，四周留白
    const pad = 72, side = this.W - pad * 2;
    const img = await loadImg(sticker.frame || sticker.photo);
    if (img) {
      const s = Math.min(img.width, img.height);
      x.save();
      x.beginPath(); x.roundRect(pad, pad, side, side, 12); x.clip();
      x.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, pad, pad, side, side);
      x.restore();
    } else {
      x.fillStyle = "#F3EFE7"; x.fillRect(pad, pad, side, side);
    }

    // 标题 + 落款
    let y = pad + side + 82;
    x.textAlign = "left"; x.fillStyle = "#1F2421";
    x.font = "600 52px 'LXGW WenKai', serif";
    const title = sticker.title || sticker.place || sticker.city || "一段回忆";
    x.fillText(title.length > 14 ? title.slice(0, 14) + "…" : title, pad, y);
    x.font = "28px Georgia, serif"; x.fillStyle = "#5A625C";
    y += 46;
    x.fillText([sticker.date, sticker.place || sticker.city, sticker.province].filter(Boolean).join(" · "), pad, y);

    // 寄语
    if (sticker.message) {
      y += 62;
      x.font = "32px 'LXGW WenKai', serif"; x.fillStyle = "#3A4038";
      const msg = sticker.message.length > 24 ? sticker.message.slice(0, 24) + "…" : sticker.message;
      x.fillText(msg, pad, y);
    }

    // 品牌条
    x.fillStyle = "#214E40"; x.fillRect(0, this.H - 112, this.W, 112);
    x.fillStyle = "#FFFFFF"; x.font = "30px 'LXGW WenKai', serif";
    x.fillText("旅行绘本", pad, this.H - 46);
    x.textAlign = "right"; x.fillStyle = "rgba(255,255,255,.72)"; x.font = "22px 'LXGW WenKai', serif";
    x.fillText("封面是画，点开是人间", this.W - pad, this.H - 46);
    return c;
  },

  async share(id) {
    const s = Store.data.stickers.find(v => v.id === id);
    if (!s || this._busy) return null;
    if (s.privateOnly) { Toast.show("这张回忆仅自己可见，不能导出分享"); return null; }
    this._busy = true;
    try {
    const c = await this.build(s);
    const a = document.createElement("a");
    a.download = `旅行绘本-分享卡-${(s.title || "回忆").replace(/[ ·/]+/g, "-").replace(/^-+|-+$/g, "")}.png`;
    a.href = c.toDataURL("image/png");
    a.click();
    Toast.show("分享卡已生成");
    return c;
    } finally {
      this._busy = false;
    }
  },
};

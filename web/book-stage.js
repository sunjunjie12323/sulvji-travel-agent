/* 书页舞台：DOM 纸页叠在 Blender 渲染的实景摊开书上
 * （原 Three.js 3D 书 book3d.js / real-journal.js / obj-loader.js / page-curl.js 的替代）
 * 对外的 Book3D 接口与旧实现保持一致，app.js 的调用点无需改动。
 *
 * 翻页模型（v2）：
 *   书下面压着一张"下一页"（.bstage-under），当前页是一张可以绕书脊翻走的纸（.bstage-leaf）。
 *   翻下一页：leaf 从 0° 转到 -170°，露出下面的 target 页；转完把 leaf 内容换成 target、角度归零、
 *             藏起 under —— 因为 leaf 和 under 内容完全相同，归零那一刻没有跳变。
 *   翻上一页：反过来，leaf 先带着 prev 的内容停在 -170°，再转回 0°，盖住 under 里的当前页。
 * 这样"翻过去"的是纸本身，不是内容淡入淡出。
 */
(function () {
  const TOC_LAYOUT = { top: 178, rowH: 60, maxRows: 8 };

  /* 成品实景图（Blender 渲染）：右页在 1242×2688 底图里的四角像素坐标，
     由 tools/blender/make_open_spread.py 的 solve() 反解相机得到，写入 open_page_rect.json。
     顺序固定：0=下左 1=下右 2=上右 3=上左。
     书在桌面上绕 z 转了 9°，而相机方位角保持 0 → 投影是相似变换（矩形→矩形），
     所以 DOM 纸页只要"同一个角度、同一个尺寸"旋转就能精确贴合，不需要单应性矩阵。 */
  /* v2 实景：程序化建模的深蓝烫金精装书 + 开书镜头序列（tools/blender/make_book_anim.py 渲染）。
     f00 = 合上态首帧，f17 = 摊开态末帧（与 OPEN_IMG 同一张），中间 16 帧是「镜头拉近 + 封面翻开」。
     序列没加载齐时退回旧的淡入换图，所以这几行资源缺失也不会坏。 */
  const V2 = { dir: "assets/v2/", hero: "assets/v2/hero.webp", open: "assets/v2/open.webp", n: 30 };
  const OPEN_IMG = {
    src: V2.open,
    iw: 1242, ih: 2688,
    corners: [[198.7, 1582.3], [993.6, 1582.3], [988.3, 487.5], [204.7, 487.5]],
    pw: 0, ph: 0, ang: 0, x: 0, y: 0,
  };

  const FLIP_MS = 460;
  const FLIP_BACK_MS = 380;

  const S = {
    root: null, hero: null, heroTag: null, book: null,
    under: null, underPaper: null,
    leaf: null, front: null, back: null,
    defs: [], index: 0, opened: false, busy: false, cb: {}, coverText: "",
    seq: null, cv: null, playing: false, raf: 0,
    /* 翻页动画与手势的状态。
       flipAnim 是当前那张纸的 WAAPI 动画（用来取消/接管）；
       gesture 是手指拖动中的临时记录（起点、进度、是否已越过阈值）。 */
    flipAnim: null, gesture: null,
  };

  const stage = () => S.root;
  const cur = () => S.defs[S.index] || null;

  function el(tag, cls, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  }

  /* ---------- 页面渲染 ---------- */
  function frameOf(def) {
    if (!def) return null;
    return def.frame || def.photo || null;
  }

  /* 贴纸尺寸：照片相纸的宽度默认是纸宽的 27%，但竖长的图这样会高过纸面——
     所以让「高度」也有上限：外接高度不超过纸面高度的 44%，超出的按高度反推宽度。
     卡片自身的高 = 宽 ÷ 图片宽高比 + 白边（上下左右 20/520 与底部多出的 40/520 折成系数）。 */
  const K_W = 0.27, K_MAX_H = 0.44;
  function pageAspect() {
    const r = PAGE && PAGE.w && PAGE.h ? PAGE.w / PAGE.h : 0;
    return r > 0.2 && r < 5 ? r : 0.78;
  }
  function cardHeightPerWidth(ar) {      // 卡片高/宽：图高 + 白边与相纸下沿
    return 1 / ar + 0.12;
  }
  function stickerWidthFrac(ar) {        // 纸宽为 1 的卡片宽度
    const byHeight = K_MAX_H / (cardHeightPerWidth(ar) * pageAspect());
    return Math.max(0.12, Math.min(K_W, byHeight));
  }
  function stickerExtent(s) {
    const sc = s.scale || 1, a = Math.abs(((s.rot || 0) * Math.PI) / 180);
    const ar = s.ar > 0.1 && s.ar < 10 ? s.ar : 1;
    const w = stickerWidthFrac(ar) * sc / 2;                    // 半宽（纸宽单位）
    const h = w * cardHeightPerWidth(ar);                       // 半高（纸宽单位）
    const bw = w * Math.cos(a) + h * Math.sin(a);
    const bh = w * Math.sin(a) + h * Math.cos(a);
    return { hx: bw, hy: bh * pageAspect() };                   // 高方向：纸宽单位 × (W/H) = 纸高单位
  }
  /* 把中心点限制在「整张贴纸都在纸内」的范围；脏数据（x=1.4）也被拉回，但不改存档 */
  function clampOnPage(s) {
    const e = stickerExtent(s), mx = Math.min(e.hx, .46), my = Math.min(e.hy, .46);
    const x = Number.isFinite(s.x) ? s.x : .5, y = Number.isFinite(s.y) ? s.y : .5;
    return { x: Math.min(1 - mx, Math.max(mx, x)), y: Math.min(1 - my, Math.max(my, y)) };
  }

  /* 文字贴纸的宽高随内容变化，公式里没法预知：渲染后量真实外接框，再把中心点推回纸内。
     host 此时已在 DOM 里；量不到（页面未显示）就保持公式结果。 */
  function fitTextSticker(node, host, s, pos) {
    const pr = host.getBoundingClientRect();
    if (!pr.width || !pr.height) return;
    const r = node.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const hx = Math.min(r.width / pr.width / 2, .48), hy = Math.min(r.height / pr.height / 2, .48);
    const x = Math.min(1 - hx, Math.max(hx, pos.x)), y = Math.min(1 - hy, Math.max(hy, pos.y));
    node.style.left = (x * 100) + "%";
    node.style.top = (y * 100) + "%";
  }

  /* 文字贴纸的 html 来自 contenteditable：只保留 span/br/b/i 与 color / font-size 两个样式 */
  function sanitizeRich(html) {
    const t = document.createElement("template");
    t.innerHTML = String(html);
    const out = document.createElement("div");
    const walk = (src, dst) => {
      src.childNodes.forEach(n => {
        if (n.nodeType === 3) { dst.appendChild(document.createTextNode(n.textContent)); return; }
        if (n.nodeType !== 1) return;
        const tag = n.tagName.toLowerCase();
        if (tag === "br") { dst.appendChild(document.createElement("br")); return; }
        if (!["span", "b", "i", "div", "font"].includes(tag)) { walk(n, dst); return; }
        const el2 = document.createElement(tag === "div" ? "div" : tag === "font" ? "span" : tag);
        const col = (n.style && n.style.color) || n.getAttribute("color") || "";
        const fs = n.style && n.style.fontSize;
        if (/^(#[0-9a-f]{3,8}|rgb\([\d\s,.%]+\)|[a-z]+)$/i.test(col)) el2.style.color = col;
        if (/^[\d.]+em$/.test(fs || "")) el2.style.fontSize = fs;
        walk(n, el2);
        dst.appendChild(el2);
      });
    };
    walk(t.content, out);
    return out.innerHTML;
  }

  function textNode(cls, txt, parent) {
    const n = el("div", cls, parent);
    n.textContent = txt == null ? "" : String(txt);
    return n;
  }

  /* 目录页：标题 + 章节行 + 空态 */
  function renderToc(host, d) {
    const wrap = el("div", "bst-toc", host);
    textNode("bst-toc-h", "目录", wrap);
    const rows = (d.rows || []).slice(0, TOC_LAYOUT.maxRows);

    if (!rows.length) {
      const e = el("div", "bst-toc-empty", wrap);
      textNode("bst-toc-empty-b", "还没有章节", e);
      textNode("bst-toc-empty-s", "拍下一段回忆，它会自动按省份收进这一册", e);
      const cta = el("button", "bst-toc-cta", wrap);
      cta.type = "button";
      cta.textContent = "拍一段，开第一卷";
      cta.addEventListener("pointerdown", ev => ev.stopPropagation());
      cta.addEventListener("click", ev => {
        ev.stopPropagation();
        call("onCta", "camera");
      });
      return;
    }

    const list = el("div", "bst-toc-list", wrap);
    rows.forEach((r, i) => {
      const row = el("div", "bst-toc-row", list);
      textNode("bst-toc-no", String(i + 1).padStart(2, "0"), row);
      const mid = el("div", "bst-toc-mid", row);
      textNode("bst-toc-name", r.name || "未命名", mid);
      const meta = [r.count ? r.count + " 段" : "", r.visits ? r.visits + " 次" : ""]
        .filter(Boolean).join(" · ");
      if (meta) textNode("bst-toc-meta", meta, mid);
      el("i", "bst-toc-dot", row);
      row.addEventListener("pointerdown", ev => ev.stopPropagation());
      row.addEventListener("click", ev => {
        ev.stopPropagation();
        call("onChapter", r.name);
      });
    });
  }

  /* 章节扉页：省名 + 段数/次数 + 时间跨度 + 到访批次（A-12）
     「N 次到访」原来只给一个数字，用户看不出是哪几次。现在按 Trip 的 72h 批次
     列出每次的日期区间与张数；只有一次到访时不列（列表页已经写了「N 段」）。 */
  function renderChapter(host, d) {
    const wrap = el("div", "bst-chap", host);
    if (d.bg) wrap.style.setProperty("--chap-bg", d.bg);
    textNode("bst-chap-k", "第 " + String((d.pageNo || 1)) + " 卷", wrap);
    textNode("bst-chap-name", d.province || d.title || "未命名", wrap);
    const meta = [];
    if (d.visits) meta.push(d.visits + " 次到访");
    if (d.count) meta.push(d.count + " 段回忆");
    if (meta.length) textNode("bst-chap-meta", meta.join(" · "), wrap);
    if (d.rangeText) textNode("bst-chap-range", d.rangeText, wrap);

    const vs = Array.isArray(d.visitList) ? d.visitList : [];
    if (vs.length > 1) {
      const list = el("div", "bst-chap-visits", wrap);
      const SHOWN = 4;
      vs.slice(0, SHOWN).forEach(v => {
        const row = el("div", "bst-chap-visit", list);
        el("i", "bst-chap-vdot", row);
        textNode("bst-chap-vdate", d.visitRange ? d.visitRange(v) : "", row);
        const sub = [v.count ? v.count + " 段" : "", (v.cities || []).slice(0, 2).join(" / ")]
          .filter(Boolean).join(" · ");
        if (sub) textNode("bst-chap-vsub", sub, row);
      });
      if (vs.length > SHOWN) textNode("bst-chap-vmore", "另有 " + (vs.length - SHOWN) + " 次", list);
    }

    textNode("bst-chap-hint", "轻点翻到贴纸页", wrap);
  }

  function renderInto(host, d) {
    if (!host) return;
    host.innerHTML = "";
    // is-toc/is-chapter 没有任何 CSS 规则命中（属死类名），只保留 data-kind
    // 作为可查询语义；要加差异化样式请直接写 [data-kind="toc"]。
    host.dataset.kind = (d && d.kind) || "page";
    if (!d) return;

    if (d.kind === "toc") renderToc(host, d);
    else if (d.kind === "chapter") renderChapter(host, d);

    // 贴纸
    // 层级：z 大的在上；没有 z 的老数据按数组先后
    (d.stickers || []).map((s, i) => [s, i]).sort((p, q) => ((Number.isFinite(p[0].z) ? p[0].z : p[1]) - (Number.isFinite(q[0].z) ? q[0].z : q[1])) || (p[1] - q[1])).map(v => v[0]).forEach(s => {
      const isText = !!s.text && !frameOf(s);
      // 刀模图案（内置图案、抠图）本身带透明边，不再套白色相纸；照片才是相纸
      const kind = isText ? " is-text" : (s.builtin || s.cutout) ? " is-die" : " is-photo";
      const paper = isText && /^(plain|note|tape|kraft|ghost)$/.test(s.paper || "") ? s.paper : "plain";
      const align = isText && /^(left|center|right)$/.test(s.align || "") ? s.align : "left";
      const w = el("div", "bst-k" + kind + (isText ? " paper-" + paper + " align-" + align : "") + (s.favorite ? " is-fav" : ""), host);
      if (isText) {
        const body = el("div", "bst-k-text", w);
        if (s.html) body.innerHTML = sanitizeRich(s.html);
        else body.textContent = s.text;
      } else {
        const im = el("img", "", w);
        im.src = frameOf(s) || "";
        im.alt = "";
        im.draggable = false;
        // 图没解码完时先按方形占位；解码后用真实宽高比，竖长/横长照片不再被裁，并重新钳制位置
        const fit = () => {
          if (!im.naturalWidth || !im.naturalHeight) return;
          const ar = im.naturalWidth / im.naturalHeight;
          w.style.setProperty("--ar", ar.toFixed(4));
          w.dataset.ar = ar.toFixed(4);
          w.style.width = (stickerWidthFrac(ar) * 100).toFixed(2) + "%";
          const q = clampOnPage(Object.assign({}, s, { ar }));
          w.style.left = (q.x * 100) + "%"; w.style.top = (q.y * 100) + "%";
        };
        if (im.complete) fit(); else im.addEventListener("load", fit, { once: true });
      }
      // 真实比例只在图解码后才知道；同步已解码的由上面的 fit 处理，这里不能再用没有 ar 的 s 覆盖它
      const pos = clampOnPage(w.dataset.ar ? Object.assign({}, s, { ar: parseFloat(w.dataset.ar) }) : s);
      w.style.left = (pos.x * 100) + "%";
      w.style.top = (pos.y * 100) + "%";
      w.style.transform = `translate(-50%,-50%) rotate(${s.rot || 0}deg) scale(${s.scale || 1})`;
      w.dataset.id = s.id;
      if (s.favorite) el("i", "bst-fav", w);
      if (isText) fitTextSticker(w, host, s, pos);
    });

    // 文字/装饰
    (d.texts || []).forEach(t => {
      const n = el("div", "bst-t", host);
      n.textContent = t.text || "";
      n.style.left = (t.x * 100) + "%";
      n.style.top = (t.y * 100) + "%";
      n.style.transform = `translate(-50%,-50%) rotate(${t.rot || 0}deg)`;
    });

    // 表情贴（decors）
    (d.decors || []).forEach(c => {
      const n = el("div", "bst-d", host);
      n.textContent = c.content || "";
      n.style.left = (c.x * 100) + "%";
      n.style.top = (c.y * 100) + "%";
    });

    // 页码
    if (d.kind !== "toc" || d.pageNo) {
      if (d.kind !== "chapter") textNode("bst-pn", String(S.index + 1), host);
    }
  }

  function renderPage() {
    renderInto(S.front, cur());
    if (S.back) S.back.innerHTML = "";
  }

  /* ---------- 开合 ---------- */
  function applyOpen(on) {
    if (!S.root) return;
    S.root.classList.toggle("is-open", on);
    S.opened = on;
  }

  function call(k, ...a) {
    const f = S.cb[k];
    if (typeof f === "function") {
      try { return f(...a); } catch (e) { console.warn("[book-stage]", k, e); }
    }
    return undefined;
  }

  /* ---------- 公共 API ---------- */
  function init(canvas, cb) {
    S.cb = cb || {};
    const host = canvas.parentElement || document.body;
    canvas.style.display = "none";

    let root = document.getElementById("bstage");
    if (!root) {
      root = el("div", "bstage", host);
      root.id = "bstage";
      S.hero = el("img", "bstage-hero", root);
      S.hero.src = V2.hero;
      S.hero.alt = "";
      S.hero.draggable = false;
      S.fold = el("img", "bstage-open", root);
      S.fold.src = OPEN_IMG.src;
      S.fold.alt = "";
      S.fold.draggable = false;
      S.grain = el("div", "bstage-grain", root);
      // 跟着指针走的暖光斑（soft-light）。放在 grain 之后、书之前：桌面吃光，纸面保持干净
      S.lamp = el("div", "bstage-lamp", root);
      S.heroTag = el("div", "bstage-tag", root);

      S.book = el("div", "bstage-book", root);
      S.under = el("div", "bstage-under", S.book);
      S.underPaper = el("div", "bstage-paper", S.under);
      // 投影压在 under 之上、leaf 之下：纸翻过去时下页被遮暗
      S.shade = el("div", "bstage-shade", S.book);
      S.cast = el("div", "bstage-cast", S.book);   // 翻起的纸投在下一页/桌面上的影子
      S.leaf = el("div", "bstage-leaf", S.book);
      S.front = el("div", "bstage-paper bstage-front", S.leaf);
      S.back = el("div", "bstage-paper bstage-back", S.leaf);
      /* 纸是软的：翻动时外沿（离书脊最远的那条边）会被空气顶起来，晚半个节拍再跟上。
         做法是把外沿 18% 单独拉出来当"卷边"，绕它自己的内边再转最多 16°，
         于是一张平纸翻到中途会有一点弯——这是纯 CSS 3D 能做到的"卷曲"，不用 WebGL。 */
      S.curl = el("div", "bstage-curl", S.leaf);

      S.hero.addEventListener("click", () => call("onBookTap"));
      S.front.addEventListener("pointerdown", e => {
        // 贴纸：交给 app.js 的 pageDown（轻点=详情、长按=编辑、拖动=移动），但不启动翻页手势，
        // 否则在贴纸上拖动会同时翻页。
        if (e.target.closest(".bst-k")) {
          call("onPageDown", pageUV(e.clientX, e.clientY), e);
          return;
        }
        if (e.target.closest(".bst-toc-row") || e.target.closest(".bst-toc-cta")) return;
        startGesture(e);
        call("onPageDown", pageUV(e.clientX, e.clientY), e);
      });
      S.front.addEventListener("click", e => {
        if (e.target.closest(".bst-k")) return;
        if (e.target.closest(".bst-toc-row")) return;
        if (e.target.closest(".bst-toc-cta")) return;
        const uv = pageUV(e.clientX, e.clientY);
        if (uv) call("onPageTap", uv.page, uv.x, uv.y);
      });
    }
    S.root = root;
    S.hero = root.querySelector(".bstage-hero");
    S.fold = root.querySelector(".bstage-open");
    S.book = root.querySelector(".bstage-book");
    S.under = root.querySelector(".bstage-under");
    S.underPaper = root.querySelector(".bstage-under .bstage-paper");
    S.leaf = root.querySelector(".bstage-leaf");
    S.front = root.querySelector(".bstage-front");
    S.back = root.querySelector(".bstage-back");
    S.curl = root.querySelector(".bstage-curl");
    S.shade = root.querySelector(".bstage-shade");
    S.cast = root.querySelector(".bstage-cast");
    S.heroTag = root.querySelector(".bstage-tag");

    resize(canvas);
    observeTray();
    trackPointer();
    preloadSeq();
    return true;
  }

  /* 纸页下边界贴着贴纸托盘的顶边，而托盘高度随贴纸增减/空态变化，
     所以托盘尺寸一变就重算（手机分支读它，桌面分支照旧重投影，都是幂等的）。 */
  function observeTray() {
    if (observeTray._on || typeof ResizeObserver !== "function") return;
    const tray = document.getElementById("sticker-tray");
    if (!tray) return;
    observeTray._on = true;
    new ResizeObserver(() => resize()).observe(tray);
  }

  /* 指针 / 陀螺仪 → 两个 CSS 变量：
     --par-x/--par-y 给前景（吉祥物）做反向微位移，--lamp-x/--lamp-y 让暖光斑跟着走。
     两个都只写 documentElement，纯 CSS 消费；几何（纸页 UV）完全不受影响。 */
  function trackPointer() {
    if (trackPointer._on) return;
    trackPointer._on = true;
    const doc = document.documentElement;
    let raf = 0, nx = 0, ny = 0;

    const apply = () => {
      raf = 0;
      doc.style.setProperty("--par-x", (-nx * 9).toFixed(2) + "px");
      doc.style.setProperty("--par-y", (-ny * 6).toFixed(2) + "px");
      doc.style.setProperty("--lamp-x", (50 + nx * 26).toFixed(1) + "%");
      doc.style.setProperty("--lamp-y", (32 + ny * 20).toFixed(1) + "%");
    };
    const kick = () => { if (!raf) raf = requestAnimationFrame(apply); };

    window.addEventListener("pointermove", e => {
      if (reduced()) return;
      nx = (e.clientX / window.innerWidth - .5) * 2;
      ny = (e.clientY / window.innerHeight - .5) * 2;
      kick();
    }, { passive: true });
    window.addEventListener("pointerleave", () => { nx = 0; ny = 0; kick(); });

    window.addEventListener("deviceorientation", e => {
      if (reduced() || e.gamma == null) return;
      nx = Math.max(-1, Math.min(1, e.gamma / 26));
      ny = Math.max(-1, Math.min(1, ((e.beta || 45) - 45) / 26));
      kick();
    }, { passive: true });
  }

  /* DOM 纸页的"版面矩形"（未旋转的 left/top/width/height）+ 旋转角，由 resize() 缓存。
     pageUV / pageToScreen 必须用它而不是 getBoundingClientRect ——
     旋转后的元素，getBoundingClientRect 返回的是外接框（AABB），会把坐标算歪。 */
  let PAGE = { x: 0, y: 0, w: 0, h: 0, ang: 0, cx: 0, cy: 0 };

  /* 手机（≤720px）没有可读的 3D 右页：实景图裁切后纸页只剩 150px 宽、字全糊在一起。
     手机上直接把纸页铺成一块视口内边距矩形（左右各 12、顶部让开顶栏 76、
     底部让开贴纸托盘），仍写同一个 PAGE，所以贴纸 UV / 命中测试不用另算一套。 */
  const PHONE_MAX_W = 720;
  const PHONE_PAD = { left: 12, right: 12, top: 76, trayGap: 16 };
  const PHONE_FALLBACK = { top: 64, bottomGap: 300 };
  const PHONE_MIN_H = 220;   // 小屏展开托盘时纸面可以矮到 220，宁可变矮也不被托盘盖住

  const isPhoneLayout = () =>
    !!(window.matchMedia && window.matchMedia("(max-width: " + PHONE_MAX_W + "px)").matches);

  function phonePageRect() {
    const vh = window.innerHeight;
    const tray = document.getElementById("sticker-tray");
    const trayTop = tray ? tray.getBoundingClientRect().top : 0;
    // 顶栏在窄屏会折成两行（返回/卷导航/撤销重做 + 翻页器），纸面顶边要躲开它的真实底边，
    // 写死 76 会让翻页器压在纸上、挡住贴在上沿的贴纸（实测 360 宽盖住 7000+ 平方像素）
    const topBar = document.querySelector("#book-overlays .ov-top, .ov-top");
    let barBottom = 0;
    if (topBar) {
      topBar.querySelectorAll(":scope > *").forEach(c => {
        const r = c.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) barBottom = Math.max(barBottom, r.bottom);
      });
    }
    const barTop = Math.max(PHONE_PAD.top, Math.ceil(barBottom) + 8);
    let top = barTop;
    let bottom = trayTop - PHONE_PAD.trayGap;
    // 托盘不存在、或不可见（rect.top 为 0：书合着 / 空态）时高度算出来是负的，走回退；
    // 回退的顶边也不能低于顶栏底边，否则翻页器会压在纸上
    if (!tray || trayTop <= 0 || bottom - top < PHONE_MIN_H) {
      top = Math.max(PHONE_FALLBACK.top, barTop);
      bottom = vh - PHONE_FALLBACK.bottomGap;
    }
    if (bottom - top < PHONE_MIN_H) bottom = top + PHONE_MIN_H;
    const w = Math.max(0, window.innerWidth - PHONE_PAD.left - PHONE_PAD.right);
    const h = bottom - top;
    return { x: PHONE_PAD.left, y: top, w: w, h: h, ang: 0,
      cx: PHONE_PAD.left + w / 2, cy: top + h / 2 };
  }

  function layoutPhone() {
    const p = phonePageRect();
    PAGE = p;
    if (S.book) {
      S.book.style.width = p.w.toFixed(2) + "px";
      S.book.style.height = p.h.toFixed(2) + "px";
      S.book.style.left = p.x.toFixed(2) + "px";
      S.book.style.top = p.y.toFixed(2) + "px";
      S.book.style.marginTop = "0px";
      S.book.style.transformOrigin = (p.w / 2).toFixed(2) + "px " + (p.h / 2).toFixed(2) + "px";
      S.book.style.transform = "none";
    }
    return p;
  }

  // Project the editable DOM page onto the actual mesh, using the same camera.
  // Keep this homography for hit testing too: stickers and drawing share its UVs.
  function syncRoomPage() {
    if (isPhoneLayout()) return false;
    if (!S.book || !S.opened || !window.Workspace3D?.paperProjection) return false;
    const q = Workspace3D.paperProjection(), o = rootOffset();
    const [p0,p1,p2,p3] = q.map(p => ({x:p.x-o.x,y:p.y-o.y}));
    const dx1=p1.x-p2.x,dx2=p3.x-p2.x,dy1=p1.y-p2.y,dy2=p3.y-p2.y;
    const sx=p0.x-p1.x+p2.x-p3.x,sy=p0.y-p1.y+p2.y-p3.y;
    const det=dx1*dy2-dx2*dy1;
    if (Math.abs(det)<.01) return false;
    const g=(sx*dy2-dx2*sy)/det,h=(dx1*sy-sx*dy1)/det;
    const a=p1.x-p0.x+g*p1.x,b=p3.x-p0.x+h*p3.x,c=p0.x;
    const d=p1.y-p0.y+g*p1.y,e=p3.y-p0.y+h*p3.y,f=p0.y;
    const w=Math.hypot(p1.x-p0.x,p1.y-p0.y),ph=w*1.78/2.28;
    PAGE={x:c,y:f,w,h:ph,ang:0,cx:(p0.x+p2.x)/2,cy:(p0.y+p2.y)/2,projection:{a,b,c,d,e,f,g,h}};
    Object.assign(S.book.style,{width:w+'px',height:ph+'px',left:'0px',top:'0px',marginTop:'0px',transformOrigin:'0 0',
      transform:`matrix3d(${a/w},${d/w},0,${g/w},${b/ph},${e/ph},0,${h/ph},0,0,1,0,${c},${f},0,1)`});
    S.root.dataset.live='true';
    return true;
  }

  function resize() {
    if (!S.root) return;
    if (isPhoneLayout()) { layoutPhone(); return; }
    if (syncRoomPage()) return;
    const w = S.root.clientWidth || window.innerWidth;
    const h = S.root.clientHeight || window.innerHeight;
    const k = Math.max(w / OPEN_IMG.iw, h / OPEN_IMG.ih);
    const ox = (w - OPEN_IMG.iw * k) / 2;
    const oy = (h - OPEN_IMG.ih * k) / 2;
    const C = OPEN_IMG.corners.map(p => [ox + p[0] * k, oy + p[1] * k]);
    const pw = Math.hypot(C[1][0] - C[0][0], C[1][1] - C[0][1]);
    const ph = Math.hypot(C[3][0] - C[0][0], C[3][1] - C[0][1]);
    const ang = Math.atan2(C[1][1] - C[0][1], C[1][0] - C[0][0]);
    const cx = (C[0][0] + C[2][0]) / 2, cy = (C[0][1] + C[2][1]) / 2;
    PAGE = { x: cx - pw / 2, y: cy - ph / 2, w: pw, h: ph, ang: ang, cx: cx, cy: cy };
    OPEN_IMG.pw = pw; OPEN_IMG.ph = ph; OPEN_IMG.ang = ang;
    OPEN_IMG.x = PAGE.x; OPEN_IMG.y = PAGE.y;
    if (S.book) {
      S.book.style.width = pw.toFixed(2) + "px";
      S.book.style.height = ph.toFixed(2) + "px";
      S.book.style.left = PAGE.x.toFixed(2) + "px";
      S.book.style.top = PAGE.y.toFixed(2) + "px";
      S.book.style.marginTop = "0px";
      S.book.style.transformOrigin = (pw / 2).toFixed(2) + "px " + (ph / 2).toFixed(2) + "px";
      S.book.style.transform = "rotate(" + (ang * 180 / Math.PI).toFixed(3) + "deg)";
    }
  }

  async function setPages(defs) {
    S.defs = Array.isArray(defs) ? defs : [];
    if (S.index > S.defs.length - 1) S.index = Math.max(0, S.defs.length - 1);
    renderPage();
    return true;
  }

  async function switchPages(defs, dir) {
    S.defs = Array.isArray(defs) ? defs : [];
    const target = dir === "prev" ? Math.max(0, S.index - 1) : Math.min(S.defs.length - 1, S.index + 1);
    return flipTo(target, dir);
  }

  const reduced = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* 翻页收尾：所有清理只在这里做一次。
     以前散落在 anim.onfinish 和 reduced() 两条分支里，一旦动画被取消（快速连点、
     手势接管）就没人收尾，S.busy 永久为 true —— 表现为"书卡住不翻页"。 */
  function finishFlip(target, ctx) {
    if (!ctx || ctx.done) return;
    ctx.done = true;
    if (ctx.anim) { try { ctx.anim.cancel(); } catch (e) {} }
    if (ctx.shadeAnim) { try { ctx.shadeAnim.cancel(); } catch (e) {} }
    if (ctx.curlAnim) { try { ctx.curlAnim.cancel(); } catch (e) {} }
    if (ctx.castAnim) { try { ctx.castAnim.cancel(); } catch (e) {} }
    if (S.cast) { try { S.cast.style.opacity = ""; } catch (e) {} }
    S.flipAnim = null;
    if (S.curl) { try { S.curl.style.opacity = ""; } catch (e) {} }
    if (S.shade) { try { S.shade.style.opacity = ""; } catch (e) {} }
    S.leaf.classList.remove("is-flipping");
    S.leaf.style.transform = "";
    S.index = target;
    renderPage();
    // 翻页结束后 under 只是被隐藏（opacity:0），innerHTML 仍留着上一轮的目标页，
    // 与 front 形成两份重复 DOM（querySelectorAll('.bst-toc-row') 翻倍）。显式清掉。
    renderInto(S.underPaper, null);
    S.under.classList.remove("is-on");
    S.back.classList.remove("is-blank");
    S.busy = false;
    call("onFlipDone");
  }

  /* 翻页：纸绕着书脊转。
     纸的正面对着"翻走的那一页"，under 里已经放好了"翻完之后露出来的那一页"；
     转到 -170° 时看不见纸了，此刻换内容、角度归零，因为 leaf 与 under 内容相同，归零没有跳变。
     back=true 表示往回翻：纸先带着上一页停在 -170°，再转回 0° 盖住 under 里的当前页。
     fromOverride：手势松手时纸已经停在某个中间角度，动画要从那里接着走，不能跳回起点。 */
  function runFlip(target, back, leafHTML, fromOverride) {
    if (!S.leaf || S.busy) return false;
    S.busy = true;

    renderInto(S.underPaper, S.defs[target] || null);
    S.under.classList.add("is-on");

    if (leafHTML != null) S.front.innerHTML = leafHTML;
    else if (!fromOverride) renderInto(S.front, S.defs[S.index] || null);
    renderInto(S.back, null);
    S.back.classList.add("is-blank");

    const from = fromOverride == null ? (back ? -170 : 0) : fromOverride;
    const to = back ? 0 : -170;
    const ctx = { anim: null, shadeAnim: null, curlAnim: null, done: false };

    if (reduced()) {
      finishFlip(target, ctx);
      return true;
    }

    const dur = back ? FLIP_BACK_MS : FLIP_MS;
    S.leaf.style.transform = `rotateY(${from}deg)`;

    // 纸背的明暗 + 落 under 上的投影，都跟着角度走
    const shadeAnim = S.shade && S.shade.animate(
      back ? [{ opacity: 0.5 }, { opacity: 0.04 }] : [{ opacity: 0 }, { opacity: 0.55 }],
      { duration: dur, easing: "cubic-bezier(.4,.05,.3,1)", fill: "forwards" });

    /* 卷边：外沿比整张纸晚半个节拍（滞后），所以相对角度跟整张纸反号；
       中段最明显（15°），两头归零，收回时看不见跳变 */
    const sgn = back ? -1 : 1;
    const curlAnim = S.curl && S.curl.animate([
      { opacity: 0, transform: "rotateY(0deg)" },
      { opacity: .95, transform: `rotateY(${sgn * 7}deg)`, offset: .26 },
      { opacity: .95, transform: `rotateY(${sgn * 15}deg)`, offset: .62 },
      { opacity: 0, transform: "rotateY(0deg)" },
    ], { duration: dur, easing: "cubic-bezier(.4,.05,.3,1)", fill: "forwards" });

    // 投影：纸被抬起时最浓、平放时消失；比纸本身多出一点范围，边缘柔
    const castAnim = S.cast && S.cast.animate(back ? [
      { opacity: 0, transform: "translateX(-9%) scaleX(.15)" },
      { opacity: .9, transform: "translateX(-4%) scaleX(.62)", offset: .45 },
      { opacity: .0, transform: "translateX(0) scaleX(1)" },
    ] : [
      { opacity: 0, transform: "translateX(0) scaleX(1)" },
      { opacity: .9, transform: "translateX(-4%) scaleX(.62)", offset: .45 },
      { opacity: 0, transform: "translateX(-9%) scaleX(.15)" },
    ], { duration: dur, easing: "cubic-bezier(.4,.05,.3,1)", fill: "forwards" });
    ctx.castAnim = castAnim;

    // 添加翻页动画 class 触发光效
    S.leaf.classList.add("is-flipping");

    const anim = S.leaf.animate([
      { transform: `rotateY(${from}deg)`, easing: "cubic-bezier(.42,.02,.22,1)" },
      { transform: `rotateY(${to}deg)` },
    ], { duration: dur, fill: "forwards" });

    ctx.anim = anim; ctx.shadeAnim = shadeAnim; ctx.curlAnim = curlAnim;
    S.flipAnim = anim;
    anim.onfinish = () => finishFlip(target, ctx);
    return true;
  }

  /* ---------- 手势跟随翻页 ---------- */
  /* 模型：手指按住纸往左拖 = 翻下一页（纸从 0° 转到 -170°）；往右拖 = 翻上一页
     （纸先停在 -170°，再转回 0° 盖住当前页）。整个过程只写 transform，
     不碰布局；松手按"位移距离 或 甩动速度"决定翻完还是弹回。 */
  /* 手势判定阈值。
     commitPx / commitRatio：位移够远就翻（取两者较大值，窄屏也够用）。
     commitV：快速甩动也能翻 —— 但必须再叠一条最短距离（flickMin），
              否则"轻点后手指抖几像素"会被算成高速甩动，
              表现为"我只点了一下，页却翻过去了"。
     restore：未达阈值时弹回起点用的时长。 */
  const GEST = { start: 8, commitRatio: 0.20, commitPx: 56, commitV: 0.55, flickMin: 24, restore: 180 };

  function gestureClear() {
    const g = S.gesture;
    if (!g) return;
    window.removeEventListener("pointermove", gestureMove);
    window.removeEventListener("pointerup", gestureUp);
    window.removeEventListener("pointercancel", gestureCancel);
    S.gesture = null;
    if (g.captured && S.front && S.front.releasePointerCapture) {
      try { S.front.releasePointerCapture(g.pointerId); } catch (e) {}
    }
  }

  /* 手势结束但没翻页：把纸从当前角度平滑送回起点，然后清掉所有临时状态 */
  function gestureRestore(g) {
    const to = g.back ? -170 : 0;
    const from = g.angle;
    gestureClear();
    if (reduced() || Math.abs(from - to) < 1) {
      S.leaf.style.transform = "";
      renderInto(S.underPaper, null);
      S.under.classList.remove("is-on");
      S.back.classList.remove("is-blank");
      if (S.shade) S.shade.style.opacity = "";
      if (S.curl) S.curl.style.opacity = "";
      return;
    }
    const a = S.leaf.animate(
      [{ transform: `rotateY(${from}deg)` }, { transform: `rotateY(${to}deg)` }],
      { duration: GEST.restore, easing: "cubic-bezier(.22,.9,.3,1)", fill: "forwards" });
    const shadeFrom = S.shade ? (parseFloat(getComputedStyle(S.shade).opacity) || 0) : 0;
    const shadeAnim = S.shade && S.shade.animate(
      [{ opacity: shadeFrom }, { opacity: 0 }],
      { duration: GEST.restore, easing: "ease-out", fill: "forwards" });
    if (S.curl) S.curl.style.opacity = "";
    a.onfinish = () => {
      try { a.cancel(); } catch (e) {}
      if (shadeAnim) { try { shadeAnim.cancel(); } catch (e) {} }
      if (S.shade) S.shade.style.opacity = "";
      S.leaf.style.transform = "";
      renderInto(S.underPaper, null);
      S.under.classList.remove("is-on");
      S.back.classList.remove("is-blank");
    };
  }

  function gestureSetup(g, dir) {
    g.dir = dir;
    if (dir > 0) {
      // 下一页：under 放目标页，纸从 0° 开始翻走
      const target = S.index + 1;
      if (!S.defs[target]) return false; // 没有下一页，交给松手时的 flipNext() 去申请
      g.target = target;
      g.assigned = true;
      g.back = false;
      renderInto(S.underPaper, S.defs[target]);
      S.under.classList.add("is-on");
      renderInto(S.back, null);
      S.back.classList.add("is-blank");
      return true;
    }
    // 上一页：under 放当前页（保持可见），纸载着上一页从 -170° 转回来
    if (S.index <= 0) return false;
    g.target = S.index - 1;
    g.assigned = true;
    g.back = true;
    renderInto(S.underPaper, S.defs[S.index]);
    S.under.classList.add("is-on");
    renderInto(S.front, S.defs[g.target]);
    renderInto(S.back, null);
    S.back.classList.add("is-blank");
    S.leaf.style.transform = "rotateY(-170deg)";
    return true;
  }

  function gestureMove(ev) {
    const g = S.gesture;
    if (!g) return;
    const dx = ev.clientX - g.x0;
    const dy = ev.clientY - g.y0;
    if (!g.active) {
      if (Math.abs(dx) < GEST.start && Math.abs(dy) < GEST.start) return;
      // 纵向为主：不是翻页手势，直接放弃，避免和页面内的滚动/长按抢
      if (Math.abs(dy) > Math.abs(dx) * 1.15) { gestureClear(); return; }
      g.active = true;
      g.t0 = performance.now();
      g.xLast = g.x0;
      if (!gestureSetup(g, dx < 0 ? 1 : -1)) {
        // 没有可翻的那一页：记一笔方向，松手时若够远就走 flipNext/flipPrev
        g.dir = dx < 0 ? 1 : -1;
        g.angle = 0;
        return;
      }
      if (S.front.setPointerCapture && ev.pointerId != null) {
        try { S.front.setPointerCapture(ev.pointerId); g.captured = true; g.pointerId = ev.pointerId; } catch (e) {}
      }
    }
    if (!g.assigned) return; // 没有可跟随的页（首页右拖 / 末页左拖），松手时再决定
    const w = (S.root && S.root.clientWidth) || 400;
    let p = Math.min(1, Math.abs(dx) / (w * 0.72));
    // 上一页是反着走的：progress 0 → 纸在 -170，progress 1 → 0
    g.progress = p;
    g.angle = g.back ? -170 + 170 * p : -170 * p;
    S.leaf.style.transform = `rotateY(${g.angle.toFixed(2)}deg)`;
    if (S.shade) S.shade.style.opacity = String((g.back ? 0.5 - 0.46 * p : 0.55 * p).toFixed(3));
    if (S.curl) S.curl.style.opacity = String((0.95 * Math.sin(Math.PI * Math.min(1, p))).toFixed(3));
  }

  function gestureUp(ev) {
    const g = S.gesture;
    if (!g) return;
    const dt = Math.max(1, performance.now() - g.t0);
    const dx = ev.clientX - g.x0;
    const v = Math.abs(dx) / dt; // px/ms
    const w = (S.root && S.root.clientWidth) || 400;
    const far = Math.abs(dx) > Math.max(GEST.commitPx, w * GEST.commitRatio);
    /* 速度判据必须叠一条最短距离：小幅移动若耗时很短（<100ms 的抖动），
       |dx|/dt 也会超过 commitV，于是"手指没动多少"就被判成甩动翻页。 */
    const fast = v > GEST.commitV && Math.abs(dx) > GEST.flickMin;
    const complete = g.active && g.assigned && (far || fast);
    const dir = g.dir;
    if (!g.active) { gestureClear(); return; }
    if (complete) {
      const target = g.target, back = g.back, angle = g.angle;
      gestureClear();
      S.leaf.style.transform = `rotateY(${angle.toFixed(2)}deg)`;
      runFlip(target, back, null, angle);
      return;
    }
    if (!g.assigned && (far || fast)) {
      // 首页右拖 / 末页左拖：没有可跟随的页，松手后走正常翻页（会向 onNewPage 申请新页）
      gestureClear();
      if (dir > 0) flipNext();
      else if (dir < 0) flipPrev();
      return;
    }
    if (!g.assigned) { gestureClear(); return; }
    gestureRestore(g);
  }

  function gestureCancel() {
    const g = S.gesture;
    if (!g) return;
    if (!g.active) { gestureClear(); return; }
    gestureRestore(g);
  }

  function startGesture(e) {
    if (S.busy || S.gesture || !S.opened) return;
    if (reduced()) return;
    // 正在编辑页上贴纸时不抢手势
    if (typeof PageEdit !== "undefined" && PageEdit && PageEdit.s) return;
    S.gesture = {
      x0: e.clientX, y0: e.clientY, t0: performance.now(), xLast: e.clientX,
      active: false, dir: 0, target: 0, back: false, angle: 0, progress: 0, captured: false,
    };
    window.addEventListener("pointermove", gestureMove);
    window.addEventListener("pointerup", gestureUp);
    window.addEventListener("pointercancel", gestureCancel);
  }

  function flipTo(target, dir) {
    if (S.busy) return false;
    if (target === S.index || target < 0 || target > S.defs.length - 1) return false;
    return runFlip(target, dir === "prev" || dir === -1);
  }

  /* 换卷：defs 整组替换，同时把"旧页"作为翻走的纸，目标页从书脊另一侧露出来。
     不能用 setPages() —— 那是原地换内容，没有翻页感；也不能用 switchPages(±1)，那是同卷内的相对步进。 */
  function goTo(defs, target, dir) {
    if (S.busy) return false;
    const oldHTML = S.front ? S.front.innerHTML : "";
    const nextDefs = Array.isArray(defs) ? defs : [];
    const t = Math.max(0, Math.min(nextDefs.length - 1, target | 0));
    S.defs = nextDefs;
    if (reduced()) {
      S.index = t;
      renderPage();
      call("onFlipDone");
      return true;
    }
    const ok = runFlip(t, dir === "prev" || dir === -1, oldHTML);
    if (!ok) { S.index = t; renderPage(); call("onFlipDone"); }
    return true;
  }

  function flipNext() {
    if (S.index >= S.defs.length - 1) {
      const idx = S.index + 1;
      Promise.resolve(call("onNewPage", idx)).then(d => {
        if (d) {
          S.defs.push(d);
          flipTo(idx, "next");
        } else {
          call("onFlipBlocked", "next");
        }
      });
      return;
    }
    flipTo(S.index + 1, "next");
  }

  function flipPrev() {
    if (S.index <= 0) { call("onFlipBlocked", "prev"); return; }
    flipTo(Math.max(0, S.index - 1), "prev");
  }

  function getPageIndex() { return S.index; }

  /* ---------- 开书镜头序列 ---------- */
  function preloadSeq() {
    if (S.seq || reduced() || document.getElementById('workspace-3d')) return;
    const frames = new Array(V2.n).fill(null);
    let ok = 0;
    S.seq = { frames, ready: false };
    const load = (i, src) => {
      const im = new Image();
      im.decoding = "async";
      im.onload = () => { frames[i] = im; if (++ok === V2.n) S.seq.ready = true; };
      im.onerror = () => { S.seq.failed = true; };
      im.src = src;
    };
    const go = () => {
      for (let i = 0; i < V2.n; i++) {
        const src = i === 0 ? V2.hero : i === V2.n - 1 ? V2.open : V2.dir + "seq/f" + String(i).padStart(2, "0") + ".webp";
        load(i, src);
      }
    };
    // 先让首屏的 hero 抢带宽，序列放到空闲时再拉
    (window.requestIdleCallback || (f => setTimeout(f, 900)))(go);
  }

  function ensureCanvas() {
    if (S.cv) return S.cv;
    S.cv = el("canvas", "bstage-seq", S.root);
    // 放在 grain/lamp 之下、纸页之下：保持和静态图同一套调色
    S.root.insertBefore(S.cv, S.grain);
    return S.cv;
  }

  function drawSeq(pos) {
    const cv = ensureCanvas();
    const r = S.root.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const ctx = cv.getContext("2d");
    const F = S.seq.frames;
    const i0 = Math.max(0, Math.min(V2.n - 1, Math.floor(pos)));
    const i1 = Math.min(V2.n - 1, i0 + 1);
    const f = pos - i0;
    const put = (im, a) => {
      if (!im) return;
      const k = Math.max(w / im.naturalWidth, h / im.naturalHeight);
      const dw = im.naturalWidth * k, dh = im.naturalHeight * k;
      ctx.globalAlpha = a;
      ctx.drawImage(im, (w - dw) / 2, (h - dh) / 2, dw, dh);
    };
    put(F[i0], 1);
    if (f > 0.001 && i1 !== i0) put(F[i1], f);   // 相邻两帧交叉淡化，帧间过渡不会"一格一格"
    ctx.globalAlpha = 1;
  }

  const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  function playSeq(dir, done) {
    const dur = dir > 0 ? 1150 : 850;
    const t0 = performance.now();
    S.playing = true;
    document.body.classList.add("book-seq");
    S.root.classList.add("is-seq");
    cancelAnimationFrame(S.raf);
    const tick = now => {
      const t = Math.min(1, (now - t0) / dur);
      const e = ease(dir > 0 ? t : 1 - t);
      drawSeq(e * (V2.n - 1));
      if (t < 1) { S.raf = requestAnimationFrame(tick); return; }
      done();
    };
    drawSeq(dir > 0 ? 0 : V2.n - 1);
    S.cv.style.display = "block";
    S.raf = requestAnimationFrame(tick);
  }

  function endSeq() {
    // 先让静态图就位（无过渡），下一帧再撤掉画布 → 末帧与静态图逐像素相同，没有闪
    requestAnimationFrame(() => {
      if (S.cv) S.cv.style.display = "none";
      S.root.classList.remove("is-seq");
      document.body.classList.remove("book-seq");
      S.playing = false;
    });
  }

  function startOpen() {
    if (S.playing) return;
    if (S.opened) return;
    if (window.Workspace3D) {
      applyOpen(true);
      syncRoomPage();
      call('onOpened');
      return;
    }
    if (S.seq && S.seq.ready && !reduced()) {
      playSeq(1, () => {
        applyOpen(true);
        endSeq();
        call("onOpened");
      });
      return;
    }
    applyOpen(true);
    setTimeout(() => call("onOpened"), 420);
  }

  function closeBook() {
    if (S.playing) { cancelAnimationFrame(S.raf); S.playing = false; if (S.cv) S.cv.style.display = "none"; S.root.classList.remove("is-seq"); document.body.classList.remove("book-seq"); }
    const wasOpen = S.opened;
    if (wasOpen && S.seq && S.seq.ready && !reduced()) {
      S.root.classList.add("is-seq");
      drawSeq(V2.n - 1);
      S.cv.style.display = "block";
      applyOpen(false);
      S.index = 0;
      renderPage();
      playSeq(-1, endSeq);
      return;
    }
    applyOpen(false);
    S.index = 0;
    renderPage();
  }

  /* 屏幕坐标 <-> 纸页 uv */
  function paperRect() {
    if (!S.front || !PAGE.w) return null;
    return { left: PAGE.x, top: PAGE.y, width: PAGE.w, height: PAGE.h, cx: PAGE.cx, cy: PAGE.cy, ang: PAGE.ang, projection: PAGE.projection };
  }

  /* PAGE / paperRect 都是"舞台内部坐标"（以 #bstage 的原点为 0,0），
     而 pageUV / pageToScreen 的入参出参是客户端坐标（clientX/Y）。
     宽屏下 #bstage 并不在视口左上角（居中在 505px），不减这个偏移的话
     点纸面永远落在纸外 → 桌面上贴纸点不动、放位置也会偏一整页。 */
  function rootOffset() {
    const r = S.root ? S.root.getBoundingClientRect() : null;
    return { x: r ? r.left : 0, y: r ? r.top : 0 };
  }

  function pageToScreen(page, u, v) {
    const r = paperRect();
    if (!r) return { x: 0, y: 0 };
    const o = rootOffset();
    if (r.projection) {
      const {a,b,c,d,e,f,g,h}=r.projection,den=g*u+h*v+1;
      return {x:o.x+(a*u+b*v+c)/den,y:o.y+(d*u+e*v+f)/den};
    }
    const c = Math.cos(r.ang), s = Math.sin(r.ang);
    const dx = u * r.width - r.width / 2;
    const dy = v * r.height - r.height / 2;
    return { x: o.x + r.cx + dx * c - dy * s, y: o.y + r.cy + dx * s + dy * c };
  }

  function pageUV(cx, cy) {
    const r = paperRect();
    if (!r) return null;
    const o = rootOffset();
    if (r.projection) {
      const {a,b,c,d,e,f,g,h}=r.projection,x=cx-o.x,y=cy-o.y;
      const aa=a-x*g,bb=b-x*h,dd=d-y*g,ee=e-y*h,det=aa*ee-bb*dd;
      if (Math.abs(det)<.001) return null;
      const u=((x-c)*ee-bb*(y-f))/det,v=(aa*(y-f)-(x-c)*dd)/det;
      return u>=0 && u<=1 && v>=0 && v<=1 ? {page:S.index,x:u,y:v} : null;
    }
    const c = Math.cos(-r.ang), s = Math.sin(-r.ang);
    const px = cx - o.x - r.cx, py = cy - o.y - r.cy;
    const dx = px * c - py * s + r.width / 2;
    const dy = px * s + py * c + r.height / 2;
    if (dx < 0 || dx > r.width || dy < 0 || dy > r.height) return null;
    return { page: S.index, x: dx / r.width, y: dy / r.height };
  }

  function updateCover(text) {
    S.coverText = text || "";
    if (S.heroTag) S.heroTag.textContent = S.coverText;
  }

  function makePageTexture() { return null; }

  window.Book3D = {
    TOC_LAYOUT, init, resize, setPages, switchPages, goTo, flipNext, flipPrev,
    getPageIndex, startOpen, closeBook, pageToScreen, pageUV, updateCover, syncRoomPage,
    clampOnPage, sanitizeRich,
    makePageTexture,
    get openGeom() {
      return { src: OPEN_IMG.src, iw: OPEN_IMG.iw, ih: OPEN_IMG.ih,
               corners: OPEN_IMG.corners.map(p => [p[0], p[1]]),
               pw: OPEN_IMG.pw, ph: OPEN_IMG.ph, ang: OPEN_IMG.ang };
    },
    get _tries() { return 0; },
    get seqState() { const q = S.seq; return q ? { ready: !!q.ready, failed: !!q.failed, loaded: q.frames.filter(Boolean).length, n: V2.n, playing: S.playing } : null; },
    get isOpen() { return S.opened; },
    get isBusy() { return S.busy; },
    get canNext() { return S.index < S.defs.length - 1; },
    get canPrev() { return S.index > 0; },
  };
})();

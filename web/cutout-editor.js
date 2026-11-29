/* 抠图修整编辑器（X-16）：自动分割之后，让人手动选区 / 擦除 / 恢复 / 调白边。
   设计原则：
   - 自动结果永远只是「起点」，用户不修也能直接确认（默认按钮就是「就这样」）。
   - 遮罩只存一张单通道 alpha 画布，所有工具都往这张上画，撤销靠整张快照。
   - 支持画笔增（恢复主体）/ 画笔删（擦掉多余）/ 矩形选区（全选或全清）/ 套索（圈内清或圈内留）。
   - 白边宽度与边缘羽化实时预览，改完才重新模切。
   入口：CutoutEditor.open({ raw, filter, mask, sticker, onDone }) —— 返回新 frame 或 null（取消）。 */
"use strict";
const CutoutEditor = (() => {
  const UNDO_MAX = 12;

  let S = null; // 当前会话

  /* ---------- 遮罩画布工具 ---------- */

  // 用画布做一次「撤销点」。480×480 的 alpha 画布约 0.9MB，12 步约 11MB，可接受。
  function snapshot() {
    if (!S) return;
    const c = document.createElement("canvas");
    c.width = S.mask.width; c.height = S.mask.height;
    c.getContext("2d").drawImage(S.mask, 0, 0);
    S.undo.push(c);
    if (S.undo.length > UNDO_MAX) S.undo.shift();
    updateUndoBtn();
  }

  function restore(c) {
    const x = S.mask.getContext("2d");
    x.clearRect(0, 0, S.mask.width, S.mask.height);
    x.drawImage(c, 0, 0);
    redraw();
  }

  function undo() {
    if (!S || !S.undo.length) return;
    restore(S.undo.pop());
    updateUndoBtn();
  }

  function updateUndoBtn() {
    const b = document.getElementById("ce-undo");
    if (b) b.classList.toggle("disabled", !S || !S.undo.length);
  }

  /* 画笔：在遮罩上画实心圆。add=true 加回主体，false 擦掉。 */
  function paintMask(nx, ny, add) {
    const x = S.mask.getContext("2d");
    const r = S.brush;
    x.save();
    x.globalCompositeOperation = add ? "source-over" : "destination-out";
    x.fillStyle = "#fff";
    x.beginPath();
    x.arc(nx * S.mask.width, ny * S.mask.height, r, 0, Math.PI * 2);
    x.fill();
    x.restore();
  }

  /* 两点之间补插值，避免快速拖动变成一串断点 */
  function paintLine(x0, y0, x1, y1, add) {
    const d = Math.hypot(x1 - x0, y1 - y0) * Math.max(S.mask.width, S.mask.height);
    const step = Math.max(1, S.brush / 2.2);
    const n = Math.min(400, Math.ceil(d / step) || 1);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      paintMask(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, add);
    }
  }

  /* 矩形选区：inside=true 只保留框内（清框外），false 清框内 */
  function applyRect(x0, y0, x1, y1, keepInside) {
    snapshot();
    const W = S.mask.width, H = S.mask.height;
    const ax = Math.round(Math.min(x0, x1) * W), bx = Math.round(Math.max(x0, x1) * W);
    const ay = Math.round(Math.min(y0, y1) * H), by = Math.round(Math.max(y0, y1) * H);
    const x = S.mask.getContext("2d");
    x.save();
    if (keepInside) {
      // 保留框内：先把框内抠出来，清空全图，再画回去
      const cut = document.createElement("canvas");
      cut.width = W; cut.height = H;
      const cx = cut.getContext("2d");
      cx.drawImage(S.mask, 0, 0);
      cx.globalCompositeOperation = "destination-in";
      cx.fillStyle = "#fff";
      cx.fillRect(ax, ay, bx - ax, by - ay);
      x.clearRect(0, 0, W, H);
      x.drawImage(cut, 0, 0);
    } else {
      x.globalCompositeOperation = "destination-out";
      x.fillStyle = "#fff";
      x.fillRect(ax, ay, bx - ax, by - ay);
    }
    x.restore();
    redraw();
  }

  /* 套索：pts 是归一化坐标数组。keepInside=true 只保留圈内 */
  function applyLasso(pts, keepInside) {
    if (!pts || pts.length < 3) return;
    snapshot();
    const W = S.mask.width, H = S.mask.height;
    const path = new Path2D();
    path.moveTo(pts[0][0] * W, pts[0][1] * H);
    for (let i = 1; i < pts.length; i++) path.lineTo(pts[i][0] * W, pts[i][1] * H);
    path.closePath();
    const x = S.mask.getContext("2d");
    x.save();
    if (keepInside) {
      const cut = document.createElement("canvas");
      cut.width = W; cut.height = H;
      const cx = cut.getContext("2d");
      cx.drawImage(S.mask, 0, 0);
      cx.globalCompositeOperation = "destination-in";
      cx.fillStyle = "#fff";
      cx.fill(path);
      x.clearRect(0, 0, W, H);
      x.drawImage(cut, 0, 0);
    } else {
      x.globalCompositeOperation = "destination-out";
      x.fillStyle = "#fff";
      x.fill(path);
    }
    x.restore();
    redraw();
  }

  function clearAll() {
    snapshot();
    const x = S.mask.getContext("2d");
    x.clearRect(0, 0, S.mask.width, S.mask.height);
    redraw();
  }

  function fillAll() {
    snapshot();
    const x = S.mask.getContext("2d");
    x.save();
    x.globalCompositeOperation = "source-over";
    x.fillStyle = "#fff";
    x.fillRect(0, 0, S.mask.width, S.mask.height);
    x.restore();
    redraw();
  }

  /* ---------- 渲染 ---------- */

  /* 主画布：底图 + 当前遮罩形态的白边预览 + 半透明红色遮罩提示 */
  function redraw() {
    if (!S) return;
    const cv = document.getElementById("ce-canvas");
    if (!cv) return;
    const ctx = cv.getContext("2d");
    const size = cv.width;
    ctx.clearRect(0, 0, size, size);

    // 底图（暗化，让遮罩边缘看得清）
    ctx.save();
    ctx.globalAlpha = 0.42;
    ctx.drawImage(S.base, 0, 0, size, size);
    ctx.restore();

    // 遮罩区域高亮：把 mask 染成半透明蓝绿叠上去
    ctx.save();
    const tint = document.createElement("canvas");
    tint.width = S.mask.width; tint.height = S.mask.height;
    const tx = tint.getContext("2d");
    tx.drawImage(S.mask, 0, 0);
    tx.globalCompositeOperation = "source-in";
    tx.fillStyle = "rgba(33,78,64,.55)";
    tx.fillRect(0, 0, tint.width, tint.height);
    ctx.drawImage(tint, 0, 0, size, size);
    ctx.restore();

    // 选区框 / 套索轨迹（拖动中）
    if (S.drag && S.drag.mode === "rect") {
      const g = S.drag;
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,.95)";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(g.x0 * size, g.y0 * size, (g.x1 - g.x0) * size, (g.y1 - g.y0) * size);
      ctx.restore();
    }
    if (S.lasso && S.lasso.length > 1) {
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,.95)";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(S.lasso[0][0] * size, S.lasso[0][1] * size);
      for (let i = 1; i < S.lasso.length; i++) ctx.lineTo(S.lasso[i][0] * size, S.lasso[i][1] * size);
      ctx.stroke();
      ctx.restore();
    }

    // 画笔光标
    if (S.cursor) {
      ctx.save();
      ctx.strokeStyle = S.tool === "erase" ? "rgba(179,66,56,.95)" : "rgba(33,78,64,.95)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(S.cursor[0] * size, S.cursor[1] * size, S.brush, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    schedulePreview();
  }

  let previewTimer = null;
  function schedulePreview() {
    if (previewTimer) return;
    previewTimer = setTimeout(() => { previewTimer = null; renderPreview(); }, 90);
  }

  /* 右侧/下方的小预览：真实模切结果 */
  function renderPreview() {
    if (!S) return;
    const img = document.getElementById("ce-preview");
    if (!img) return;
    let url = null;
    try {
      url = CutoutSticker.dieCut(S.base, S.mask, { border: S.border, feather: S.feather });
    } catch (e) { url = null; }
    if (url) {
      img.src = url;
      img.classList.remove("empty");
      const note = document.getElementById("ce-preview-note");
      if (note) note.textContent = "白边 " + S.border + "px · 羽化 " + S.feather + "px";
    } else {
      img.removeAttribute("src");
      img.classList.add("empty");
      const note = document.getElementById("ce-preview-note");
      if (note) note.textContent = "整张都擦掉了，补一点回来";
    }
  }

  /* ---------- 交互 ---------- */

  function pos(ev) {
    const cv = document.getElementById("ce-canvas");
    const r = cv.getBoundingClientRect();
    return [
      Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)),
      Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height)),
    ];
  }

  function setTool(t) {
    if (!S) return;
    S.tool = t;
    document.querySelectorAll("#ce-tools .ce-tool").forEach(b => {
      b.classList.toggle("on", b.dataset.tool === t);
    });
    const hint = document.getElementById("ce-hint");
    if (hint) hint.textContent = HINTS[t] || "";
    redraw();
  }

  const HINTS = {
    brush: "在主体上拖，把漏掉的部分补回来",
    erase: "在多余的部分上拖，把它擦掉",
    rect: "拖一个框：框内留下 / 框外清掉（按住 = 只清框内）",
    lasso: "绕着主体画一圈：圈内留下 / 圈外清掉（按住 = 只清圈内）",
  };

  function bindCanvas() {
    const cv = document.getElementById("ce-canvas");
    if (!cv) return;
    let painting = false, last = null;

    cv.addEventListener("pointerdown", ev => {
      if (!S) return;
      ev.preventDefault();
      cv.setPointerCapture(ev.pointerId);
      const p = pos(ev);
      if (S.tool === "brush" || S.tool === "erase") {
        snapshot();
        painting = true;
        last = p;
        paintMask(p[0], p[1], S.tool === "brush");
        redraw();
      } else if (S.tool === "rect") {
        S.drag = { mode: "rect", x0: p[0], y0: p[1], x1: p[0], y1: p[1] };
        redraw();
      } else if (S.tool === "lasso") {
        S.lasso = [p];
        redraw();
      }
    });

    cv.addEventListener("pointermove", ev => {
      if (!S) return;
      const p = pos(ev);
      S.cursor = p;
      if (painting && (S.tool === "brush" || S.tool === "erase")) {
        paintLine(last[0], last[1], p[0], p[1], S.tool === "brush");
        last = p;
        redraw();
        return;
      }
      if (S.drag && S.drag.mode === "rect") {
        S.drag.x1 = p[0]; S.drag.y1 = p[1];
        redraw();
        return;
      }
      if (S.lasso) {
        const l = S.lasso[S.lasso.length - 1];
        if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 0.004) { S.lasso.push(p); redraw(); }
        return;
      }
      redraw();
    });

    const end = ev => {
      if (!S) return;
      if (painting) { painting = false; last = null; schedulePreview(); return; }
      if (S.drag && S.drag.mode === "rect") {
        const g = S.drag;
        S.drag = null;
        // 太小的框多半是误触，忽略
        if (Math.abs(g.x1 - g.x0) > 0.01 && Math.abs(g.y1 - g.y0) > 0.01) {
          applyRect(g.x0, g.y0, g.x1, g.y1, !ev.shiftKey);
        } else redraw();
        return;
      }
      if (S.lasso) {
        const pts = S.lasso;
        S.lasso = null;
        if (pts.length >= 3) applyLasso(pts, !ev.shiftKey);
        else redraw();
        return;
      }
    };
    cv.addEventListener("pointerup", end);
    cv.addEventListener("pointercancel", end);
    cv.addEventListener("pointerleave", () => { if (S) { S.cursor = null; if (!painting && !S.drag && !S.lasso) redraw(); } });
  }

  /* ---------- 弹层 ---------- */

  function html() {
    return `
    <div class="ce-mask" id="ce-mask">
      <div class="ce-card" id="ce-card">
        <div class="ce-head">
          <b>修一修抠图</b>
          <span class="ce-x" id="ce-x" title="取消"><i data-icon="x" data-size="16"></i></span>
        </div>
        <div class="ce-stage">
          <canvas id="ce-canvas" width="480" height="480"></canvas>
        </div>
        <div class="ce-tools" id="ce-tools">
          <b class="ce-tool on" data-tool="brush"><i data-icon="pencil" data-size="15"></i>补回来</b>
          <b class="ce-tool" data-tool="erase"><i data-icon="trash-2" data-size="15"></i>擦掉</b>
          <b class="ce-tool" data-tool="rect"><i data-icon="shapes" data-size="15"></i>方框</b>
          <b class="ce-tool" data-tool="lasso"><i data-icon="pen-tool" data-size="15"></i>套索</b>
        </div>
        <div class="ce-hint" id="ce-hint">在主体上拖，把漏掉的部分补回来</div>
        <div class="ce-rows">
          <div class="ce-row">
            <span class="k">笔刷</span>
            <input type="range" id="ce-brush" min="6" max="60" step="2" value="22">
            <span class="v" id="ce-brush-v">22</span>
          </div>
          <div class="ce-row">
            <span class="k">白边</span>
            <input type="range" id="ce-border" min="0" max="16" step="1" value="6">
            <span class="v" id="ce-border-v">6</span>
          </div>
          <div class="ce-row">
            <span class="k">羽化</span>
            <input type="range" id="ce-feather" min="0" max="6" step="1" value="2">
            <span class="v" id="ce-feather-v">2</span>
          </div>
        </div>
        <div class="ce-foot">
          <div class="ce-preview-wrap">
            <img id="ce-preview" class="ce-preview" alt="">
            <span id="ce-preview-note">白边 6px · 羽化 2px</span>
          </div>
          <div class="ce-acts">
            <b class="ce-btn ghost" id="ce-undo">撤销</b>
            <b class="ce-btn ghost" id="ce-clear">全清</b>
            <b class="ce-btn ghost" id="ce-fill">全留</b>
          </div>
        </div>
        <div class="ce-final">
          <b class="ce-btn ghost" id="ce-cancel">取消</b>
          <b class="ce-btn primary" id="ce-ok">就这样</b>
        </div>
      </div>
    </div>`;
  }

  let resolveFn = null;

  function close(result) {
    const m = document.getElementById("ce-mask");
    if (m) m.remove();
    document.removeEventListener("keydown", onKey, true);
    // 留存这次编辑后的遮罩：同一张贴纸再进编辑器时不用重算自动分割
    if (S && S.mask) {
      lastMask = document.createElement("canvas");
      lastMask.width = S.mask.width; lastMask.height = S.mask.height;
      lastMask.getContext("2d").drawImage(S.mask, 0, 0);
    }
    const r = resolveFn; resolveFn = null;
    S = null;
    if (r) r(result);
  }

  function onKey(e) {
    if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(null); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
  }

  function bindUI() {
    document.querySelectorAll("#ce-tools .ce-tool").forEach(b => {
      b.onclick = () => setTool(b.dataset.tool);
    });
    document.getElementById("ce-x").onclick = () => close(null);
    document.getElementById("ce-cancel").onclick = () => close(null);
    document.getElementById("ce-undo").onclick = undo;
    document.getElementById("ce-clear").onclick = clearAll;
    document.getElementById("ce-fill").onclick = fillAll;

    const brush = document.getElementById("ce-brush");
    brush.oninput = () => {
      S.brush = +brush.value;
      document.getElementById("ce-brush-v").textContent = brush.value;
      redraw();
    };
    const border = document.getElementById("ce-border");
    border.oninput = () => {
      S.border = +border.value;
      document.getElementById("ce-border-v").textContent = border.value;
      schedulePreview();
    };
    const feather = document.getElementById("ce-feather");
    feather.oninput = () => {
      S.feather = +feather.value;
      document.getElementById("ce-feather-v").textContent = feather.value;
      schedulePreview();
    };

    document.getElementById("ce-ok").onclick = () => {
      let url = null;
      try { url = CutoutSticker.dieCut(S.base, S.mask, { border: S.border, feather: S.feather }); } catch (e) { url = null; }
      if (!url) {
        const n = document.getElementById("ce-preview-note");
        if (n) n.textContent = "整张都擦掉了，先「全留」或补一点再确认";
        return;
      }
      close({ frame: url, border: S.border, feather: S.feather });
    };

    document.addEventListener("keydown", onKey, true);
  }

  /* ---------- 对外入口 ---------- */

  /* opts: { raw, filter, mask?, title? } → Promise<{frame,border,feather}|null> */
  async function open(opts) {
    if (resolveFn) close(null); // 上一轮还开着：先收掉
    const base = await CutoutSticker.toCanvas(opts.raw, opts.filter);
    if (!base) return null;

    // 没给 mask 就现算一次自动分割（失败也要能进编辑器，从空白开始手画）
    let mask = opts.mask || null;
    if (!mask) {
      /* 给 4 秒上限：CDN 慢时宁可让用户从空白掩膜起手，
         也不能把整个弹层卡在「正在算轮廓」上 —— 那看起来就是点了没反应。 */
      try { mask = await CutoutSticker.analyze(base, 4000); } catch (e) { mask = null; }
    }
    if (!mask) {
      mask = document.createElement("canvas");
      mask.width = base.width; mask.height = base.height;
    }
    mask = CutoutSticker.binarize(mask);

    const host = document.getElementById("ce-host") || document.body;
    host.insertAdjacentHTML("beforeend", html());

    S = {
      base, mask,
      tool: "brush",
      brush: 22,
      border: opts.border == null ? CutoutSticker.DEF.border : opts.border,
      feather: opts.feather == null ? CutoutSticker.DEF.feather : opts.feather,
      undo: [],
      drag: null, lasso: null, cursor: null,
    };
    document.getElementById("ce-brush").value = S.brush;
    document.getElementById("ce-brush-v").textContent = S.brush;
    document.getElementById("ce-border").value = S.border;
    document.getElementById("ce-border-v").textContent = S.border;
    document.getElementById("ce-feather").value = S.feather;
    document.getElementById("ce-feather-v").textContent = S.feather;

    bindUI();
    bindCanvas();
    if (window.Iconify) Iconify.apply(document.getElementById("ce-mask"));
    redraw();
    renderPreview();
    updateUndoBtn();

    return new Promise(res => { resolveFn = res; });
  }

  /* 给探针用：不弹 UI，直接拿数据判断 */
  function _state() {
    if (!S) return null;
    const W = S.mask.width, H = S.mask.height;
    const d = S.mask.getContext("2d").getImageData(0, 0, W, H).data;
    let cov = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 110) cov++;
    return {
      open: true, tool: S.tool, brush: S.brush, border: S.border, feather: S.feather,
      undoDepth: S.undo.length,
      coverage: +(cov / (W * H)).toFixed(4),
      hasPreview: !!document.getElementById("ce-preview").getAttribute("src"),
    };
  }

  /* 关闭后仍可取出最后一次的遮罩，供调用方缓存（同一张贴纸再开时不用重算自动分割） */
  let lastMask = null;
  function _lastMask() { return lastMask; }

  return { open, _state, _lastMask };
})();

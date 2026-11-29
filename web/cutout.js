/* 抠图贴纸引擎：主体分割（MediaPipe 人像 → 显著性启发式兜底）→ 异形模切白边
   X-16 之后这一层可以只负责「算出 mask」，把 mask 交给 CutoutEditor 让人手动修；
   白边宽度与边缘羽化也变成参数，不再是写死的 6px / blur(2px)。 */
"use strict";
const CutoutSticker = (() => {
  let seg = null, segReady = false, segFailed = false;

  /* 模切参数的默认值。改之前先看 tools/webprobe/cutout-edit.cjs 的断言。 */
  const DEF = { border: 6, feather: 2, threshold: 110 };

  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement("script");
      let done = false;
      const fail = (why) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { s.remove(); } catch (e) {}
        rej(new Error(why));
      };
      /* 网络差 / CDN 被墙时 onerror 不一定会触发，脚本请求会一直挂着。
         不给超时的话「修一修」会永远转不出来，用户只会觉得点了没反应。 */
      const timer = setTimeout(() => fail("seg-timeout"), 6000);
      s.src = src;
      s.onload = () => { if (done) return; done = true; clearTimeout(timer); res(); };
      s.onerror = () => fail("seg-error");
      document.head.appendChild(s);
    });
  }

  async function ensureSeg() {
    if (segReady || segFailed) return;
    try {
      await loadScript("https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1/selfie_segmentation.js");
      seg = new SelfieSegmentation({ locateFile: f => `https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1/${f}` });
      seg.setOptions({ modelSelection: 1 });
      segReady = true;
    } catch (e) { segFailed = true; }
  }

  /* 只给「确认条那张还没落盘的贴纸」用：给 analyze() 一个能等的上限。
     没人等的场景（编辑器已经从掩膜起手）不该被 CDN 拖住。 */
  function raceTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise(res => setTimeout(() => res(null), ms)),
    ]);
  }

  function personMask(canvas) {
    return new Promise(res => {
      if (!segReady) return res(null);
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; res(null); } }, 4000);
      seg.onResults(r => { if (!done) { done = true; clearTimeout(timer); res(r.segmentationMask); } });
      seg.send({ image: canvas }).catch(() => { if (!done) { done = true; clearTimeout(timer); res(null); } });
    });
  }

  /* 显著性兜底：饱和度 × 亮度梯度 × 中心先验，取最大连通区 */
  function saliencyMask(canvas) {
    const w = canvas.width, h = canvas.height;
    const g = 48;
    const small = document.createElement("canvas");
    small.width = g; small.height = g;
    const sx = small.getContext("2d");
    sx.drawImage(canvas, 0, 0, g, g);
    const d = sx.getImageData(0, 0, g, g).data;
    const score = new Float32Array(g * g);
    const lum = new Float32Array(g * g);
    for (let i = 0; i < g * g; i++) {
      const r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2];
      const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
      const sat = mx ? (mx - mn) / mx : 0;
      lum[i] = 0.299 * r + 0.587 * gg + 0.114 * b;
      const cx = (i % g - g / 2) / (g / 2), cy = ((i / g | 0) - g / 2) / (g / 2);
      const prior = Math.exp(-(cx * cx + cy * cy) * 1.4);
      score[i] = sat * 0.7 + prior * 0.3;
    }
    for (let y = 1; y < g - 1; y++) for (let x = 1; x < g - 1; x++) {
      const i = y * g + x;
      const grad = Math.abs(lum[i] - lum[i - 1]) + Math.abs(lum[i] - lum[i - g]);
      score[i] += Math.min(0.5, grad / 255);
    }
    let mean = 0; for (const v of score) mean += v;
    mean /= score.length;
    let std = 0; for (const v of score) std += (v - mean) ** 2;
    std = Math.sqrt(std / score.length);
    const th = mean + std * 0.6;
    const mask = new Uint8Array(g * g);
    const seen = new Uint8Array(g * g);
    let bestI = 0, bestV = -1;
    for (let i = 0; i < g * g; i++) if (score[i] > bestV) { bestV = score[i]; bestI = i; }
    const stack = [bestI];
    while (stack.length) {
      const i = stack.pop();
      if (seen[i]) continue;
      seen[i] = 1;
      if (score[i] < th * 0.75) continue;
      mask[i] = 1;
      const x = i % g, y = (i / g) | 0;
      if (x > 0) stack.push(i - 1);
      if (x < g - 1) stack.push(i + 1);
      if (y > 0) stack.push(i - g);
      if (y < g - 1) stack.push(i + g);
    }
    let cov = 0; for (const v of mask) cov += v;
    if (cov < g * g * 0.04) { // 没找到主体 → 中心椭圆兜底
      for (let y = 0; y < g; y++) for (let x = 0; x < g; x++) {
        const cx = (x - g / 2) / (g * 0.32), cy = (y - g / 2) / (g * 0.32);
        if (cx * cx + cy * cy < 1) mask[y * g + x] = 1;
      }
    }
    const mc = document.createElement("canvas");
    mc.width = g; mc.height = g;
    const mx = mc.getContext("2d");
    const mid = mx.createImageData(g, g);
    for (let i = 0; i < g * g; i++) { mid.data[i * 4] = mid.data[i * 4 + 1] = mid.data[i * 4 + 2] = 255; mid.data[i * 4 + 3] = mask[i] * 255; }
    mx.putImageData(mid, 0, 0);
    const big = document.createElement("canvas");
    big.width = w; big.height = h;
    big.getContext("2d").drawImage(mc, 0, 0, w, h);
    return big;
  }

  /* 自动分割一次，返回与源图同尺寸的 mask 画布（白=主体，alpha 通道承载）。
     X-16：这一步的结果可以交给 CutoutEditor 让人手动补/擦，不必直接出贴纸。
     budget：等人像模型的毫秒上限。确认条出贴纸时会传一个，避免 CDN 慢时快门
     按下去几十秒没反应；编辑器自己从空白/已有掩膜起手，传 0 直接走兜底。 */
  async function analyze(c, budget) {
    const wait = budget == null ? 9000 : budget;
    if (wait > 0) await raceTimeout(ensureSeg(), wait);
    let mask = segReady ? await personMask(c) : null;
    if (mask) {
      const mc = document.createElement("canvas");
      mc.width = 480; mc.height = 480;
      mc.getContext("2d").drawImage(mask, 0, 0, 480, 480);
      const md = mc.getContext("2d").getImageData(0, 0, 480, 480).data;
      let cov = 0, n = 0;
      for (let i = 3; i < md.length; i += 16) { n++; if (md[i] > 110) cov++; }
      mask = cov > n * 0.03 ? mc : null; // 人像太少视为非人像场景
    }
    if (!mask) mask = saliencyMask(c);
    // 统一到源图尺寸，编辑器与模切都按这个尺寸对齐
    if (mask.width !== c.width || mask.height !== c.height) {
      const m2 = document.createElement("canvas");
      m2.width = c.width; m2.height = c.height;
      m2.getContext("2d").drawImage(mask, 0, 0, c.width, c.height);
      mask = m2;
    }
    return mask;
  }

  /* 把任意 mask 归一成「二值 alpha」画布：给编辑器一个干净的起点 */
  function binarize(maskCanvas, threshold) {
    const th = threshold == null ? DEF.threshold : threshold;
    const w = maskCanvas.width, h = maskCanvas.height;
    const out = document.createElement("canvas");
    out.width = w; out.height = h;
    const c = out.getContext("2d");
    c.drawImage(maskCanvas, 0, 0);
    const d = c.getImageData(0, 0, w, h);
    for (let i = 0; i < w * h; i++) {
      const a = d.data[i * 4 + 3] >= th ? 255 : 0;
      d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = 255;
      d.data[i * 4 + 3] = a;
    }
    c.putImageData(d, 0, 0);
    return out;
  }

  /* 源图 + mask(白=主体) → 异形模切 PNG dataURL
     opts.border 白边宽度(px，0–16)，opts.feather 边缘羽化(px，0–6)，opts.threshold 二值化阈值
     白边在「四周各外扩 m」的画布上做：人像照片十有八九顶到底边，
     不扩画布的话贴边那一侧的白边会被直接裁成 0，看起来就像没加白边。 */
  function dieCut(canvas, maskCanvas, opts) {
    const o = opts || {};
    const th = o.threshold == null ? DEF.threshold : o.threshold;
    const border = o.border == null ? DEF.border : Math.max(0, Math.min(16, Math.round(Number(o.border) || 0)));
    const feather = o.feather == null ? DEF.feather : Math.max(0, Math.min(6, Number(o.feather) || 0));
    const w = canvas.width, h = canvas.height;
    const m = border + Math.ceil(feather * 2) + 2;   // 外扩量：白边 + 羽化余量 + 2px 呼吸
    const W = w + m * 2, H = h + m * 2;

    // 主体：按阈值抠成二值 alpha，摆到外扩画布的中间
    const sub = document.createElement("canvas");
    sub.width = W; sub.height = H;
    const sx = sub.getContext("2d");
    sx.drawImage(canvas, m, m);
    const md = maskCanvas.getContext("2d").getImageData(0, 0, w, h).data;
    const id = sx.getImageData(0, 0, W, H);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const di = ((y + m) * W + (x + m)) * 4 + 3;
      id.data[di] = md[(y * w + x) * 4 + 3] >= th ? 255 : 0;
    }
    sx.putImageData(id, 0, 0);

    // 白边：mask 平移 m 叠印成一圈，再整体涂白
    const out = document.createElement("canvas");
    out.width = W; out.height = H;
    const ox = out.getContext("2d");
    if (border > 0) {
      ox.filter = "blur(1px)";
      for (let dy = -border; dy <= border; dy += border)
        for (let dx = -border; dx <= border; dx += border) ox.drawImage(maskCanvas, m + dx, m + dy);
      ox.globalCompositeOperation = "source-in";
      ox.fillStyle = "#fff";
      ox.fillRect(0, 0, W, H);
      ox.globalCompositeOperation = "source-over";
      ox.filter = "none";
    }
    ox.drawImage(sub, 0, 0);

    // 羽化：主体与白边一起做一次轻度模糊，避免锯齿硬边
    let final = out;
    if (feather > 0) {
      final = document.createElement("canvas");
      final.width = W; final.height = H;
      const fx = final.getContext("2d");
      fx.filter = `blur(${feather}px)`;
      fx.drawImage(out, 0, 0);
      fx.filter = "none";
    }

    // 内容包围盒
    const bd = final.getContext("2d").getImageData(0, 0, W, H).data;
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
      if (bd[(y * W + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    // 全透明（用户把主体擦光了）：明确返回 null，让调用方提示，别产出 0×0 画布
    if (x1 <= x0 || y1 <= y0) return null;
    const pad = 8;
    const crop = document.createElement("canvas");
    crop.width = x1 - x0 + pad * 2; crop.height = y1 - y0 + pad * 2;
    crop.getContext("2d").drawImage(final, x0 - pad, y0 - pad);
    return crop.toDataURL("image/png");
  }

  /* 把一张图按统一规则摆进 480×480 画布（居中裁正方形 + 画风滤镜）。
     编辑器与自动流程必须走同一个函数，否则 mask 会和图对不上。 */
  async function toCanvas(src, filterCss) {
    if (src && typeof src === "object" && src.getContext) return src;
    const img = await new Promise(res => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => res(null);
      i.src = src;
    });
    if (!img) return null;
    const s = Math.min(img.width, img.height);
    const c = document.createElement("canvas");
    c.width = 480; c.height = 480;
    const ctx = c.getContext("2d");
    ctx.filter = filterCss || "none";
    ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 480, 480);
    ctx.filter = "none";
    return c;
  }

  async function fromCanvas(c, opts) {
    const mask = await analyze(c, opts && opts.budget);
    return dieCut(c, mask, opts);
  }

  async function fromVideo(video, filterCss, opts) {   // opts.budget 传给 analyze
    const s = Math.min(video.videoWidth, video.videoHeight);
    const c = document.createElement("canvas");
    c.width = 480; c.height = 480;
    const ctx = c.getContext("2d");
    ctx.filter = filterCss || "none";
    ctx.drawImage(video, (video.videoWidth - s) / 2, (video.videoHeight - s) / 2, s, s, 0, 0, 480, 480);
    ctx.filter = "none";
    return fromCanvas(c, opts);
  }

  async function fromDataURL(url, filterCss, opts) {
    const c = await toCanvas(url, filterCss);
    if (!c) return null;
    return fromCanvas(c, opts);
  }

  return { fromVideo, fromDataURL, fromCanvas, analyze, binarize, dieCut, toCanvas, DEF };
})();

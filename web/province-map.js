/* 分省点亮图（产品文档 §3.4）
   内置矢量轮廓，离线、静态、非交互地图 SDK：
   - 未点亮省份灰暗，当前省份描边高亮
   - 点亮深浅与贴纸数正相关，3 档封顶
   - 首次点亮 ≤600ms 柔和填色（全图唯一动效）
   - 点击已点亮省份 → 跳该省章节
   - 在黔自动切贵州 9 市州细颗粒版，攒齐触发一次点亮仪式
   合规：素材为完整 34 个省级行政区（含台湾省、港澳、南海诸岛），不自绘省界 */
"use strict";
const ProvinceMap = (() => {
  const SRC = {
    china: "map/china_provinces.json",
    guizhou: "map/guizhou_cities.json",
  };
  // 3 档色阶（未点亮 → 最深）；冷杉绿体系。
  // 旧色阶 #E7E1D3 / #CBDECF / #9CC3AB / #6FA287 是奶油米 + 旧绿，
  // 在云雾白卡面上整片发黄，是「这一页素材很丑」的主因之一。
  // 未点亮不能太浅：试过 #E1EAE5，配白卡几乎看不出省界，等于地图消失。
  const RAMP = ["#D9E6DF", "#AFD0BE", "#74A88F", "#3A7660"];
  const STROKE = "rgba(116,132,124,.55)";   // 省界描边（冷灰，不用旧暖灰）
  const NOW = "#214E40";                    // 当前所在省份描边
  const ANIM_MS = 600;

  const cache = {};           // mode -> { paths: [{name, path, box, ring}], view }
  let ctx = null, canvas = null, dpr = 1, mode = "china", onPick = null;
  let counts = new Map();     // 短名 -> 张数
  let current = "";           // 当前所在省（短名）
  let anim = null;            // { t0, from: Map, to: Map }
  let ceremony = false;

  /* 省名归一：让「黔东南苗族侗族自治州」「贵州省」都能对上「贵州」「黔东南」 */
  function normName(n) {
    let s = String(n || "");
    s = s.replace(/(特别行政区|自治区|自治州|省|市|盟|地区)$/, "");
    s = s.replace(/(维吾尔|壮族|回族|布依族|苗族|侗族|土家族|藏族|蒙古族|彝族|傣族|白族|朝鲜族|满族|羌族)+$/, "");
    return s;
  }

  /* 提环：不假设 Polygon/MultiPolygon 的固定层级，按「元素是不是坐标对」递归到底，
     否则遇到嵌套层数不同的要素会得到「一堆数字」而不是环（曾因此整个地图挂掉）。 */
  function rings(geom) {
    const c = geom && geom.coordinates;
    if (!Array.isArray(c)) return [];
    const isPos = a => Array.isArray(a) && a.length >= 2 && typeof a[0] === "number" && typeof a[1] === "number";
    const out = [];
    (function walk(a) {
      if (!Array.isArray(a) || !a.length) return;
      if (isPos(a[0])) { out.push(a); return; }
      a.forEach(walk);
    })(c);
    return out;
  }

  async function load(m) {
    if (cache[m]) return cache[m];
    let j;
    try {
      const res = await fetch(SRC[m]);
      // fetch 只在网络层失败时 reject；404 会 resolve 成错误页 HTML，然后
      // res.json() 才抛「Unexpected token <」。判了 ok 就能提前给出可读错误，
      // 否则 MapView.render 的整条 await 链会把 #pv-canvas 留在空白状态。
      if (!res.ok) throw new Error("HTTP " + res.status);
      j = await res.json();
    } catch (e) {
      cache[m] = { error: String(e && e.message || e), raw: [] };
      return cache[m];
    }
    const feats = (j.features || []).filter(f => f.geometry);
    // 投影：等距圆柱 + 中纬余弦校正，够看且简单（文档要求不做缩放/交互）
    let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    feats.forEach(f => rings(f.geometry).forEach(poly => poly.forEach(([lon, lat]) => {
      if (lon < minX) minX = lon; if (lon > maxX) maxX = lon;
      if (lat < minY) minY = lat; if (lat > maxY) maxY = lat;
    })));
    const midLat = (minY + maxY) / 2;
    const kx = Math.cos(midLat * Math.PI / 180);
    cache[m] = { raw: feats, minX, maxX, minY, maxY, kx, paths: null, box: null };
    return cache[m];
  }

  /* 把经纬度投影成像素，并预先构建 Path2D（动画时只改颜色，不重建路径） */
  function buildPaths(d, w, h) {
    const pad = 6;
    const spanX = (d.maxX - d.minX) * d.kx || 1;
    const spanY = (d.maxY - d.minY) || 1;
    const s = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
    const ox = (w - spanX * s) / 2;
    const oy = (h - spanY * s) / 2;
    const P = (lon, lat) => [
      ox + (lon - d.minX) * d.kx * s,
      oy + (d.maxY - lat) * s,
    ];
    const out = [];
    d.raw.forEach(f => {
      // rings() 返回的是「环」的数组（外环 + 洞 + 各岛），逐环闭合；
      // 填充用 evenodd，洞会自动留空
      const loops = rings(f.geometry);
      const path = new Path2D();
      let bx0 = 1e9, bx1 = -1e9, by0 = 1e9, by1 = -1e9;
      let biggest = null, biggestLen = -1;
      loops.forEach(ring => {
        if (!ring.length) return;
        ring.forEach(([lon, lat], i) => {
          const [x, y] = P(lon, lat);
          if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
          if (y < by0) by0 = y; if (y > by1) by1 = y;
          if (i === 0) path.moveTo(x, y); else path.lineTo(x, y);
        });
        path.closePath();
        if (ring.length > biggestLen) {
          biggestLen = ring.length;
          biggest = ring.map(([lon, lat]) => P(lon, lat));
        }
      });
      out.push({
        name: normName(f.properties.name || f.properties.adcode),
        raw: f.properties.name || "",
        path,
        box: [bx0, by0, bx1, by1],
        ring: biggest || [],
      });
    });
    return out;
  }

  function colorFor(n) {
    if (!n) return RAMP[0];
    return RAMP[Math.min(3, n)];
  }

  /* 线性插值两个 hex 颜色，t∈[0,1]；t=0 返回纯 a */
  function mixHex(a, b, t) {
    const A = parseInt(a.slice(1), 16), B = parseInt(b.slice(1), 16);
    const r = Math.round(((A >> 16) & 255) * (1 - t) + ((B >> 16) & 255) * t);
    const g = Math.round(((A >> 8) & 255) * (1 - t) + ((B >> 8) & 255) * t);
    const bl = Math.round((A & 255) * (1 - t) + (B & 255) * t);
    return `rgb(${r},${g},${bl})`;
  }

  /* 按贴纸数取色，必须与图例（app.js 1-2 / 3-5 / 6+）逐档对齐。
     老公式 mixHex(...,0) 恒返回纯 a，于是 4~5 张也被涂成「6 张以上」的最深档。 */
  function tierColor(n) {
    if (!n) return RAMP[0];
    if (n <= 2) return RAMP[1];
    if (n <= 5) return RAMP[2];
    return RAMP[3];
  }

  function paint() {
    if (!ctx) return;
    const w = canvas.width / dpr, h = canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const d = cache[mode];
    if (!d || !d.paths) return;
    const t = anim ? Math.min(1, (performance.now() - anim.t0) / ANIM_MS) : 1;
    const ease = 1 - Math.pow(1 - t, 3);
    d.paths.forEach(p => {
      const to = counts.get(p.name) || 0;
      const from = anim ? (anim.from.get(p.name) || 0) : to;
      const n = anim ? from + (to - from) * ease : to;
      // 档位按最终值定，档内用 ease 做同档深浅渐变：颜色不会在帧间跳档，
      // 也不会出现「4 张显示成 6+ 档」的图例不符。
      const tier = tierColor(to);
      const prev = to > 2 && to <= 5 ? RAMP[1] : (to > 5 ? RAMP[2] : RAMP[0]);
      ctx.fillStyle = anim && to !== from ? mixHex(prev, tier, ease) : tier;
      ctx.fill(p.path, "evenodd");
      // 当前所在：冷杉绿描边 + 一圈极淡外发光。图例里「当前所在」就是这个圈，
      // 未点亮的省份也能一眼看到自己站在哪，不靠改填充色（那会和档位图例打架）。
      const isCur = p.name === current;
      if (isCur) { ctx.shadowColor = "rgba(33,78,64,.34)"; ctx.shadowBlur = 9; }
      ctx.lineWidth = isCur ? 2.4 : 1;
      ctx.strokeStyle = isCur ? NOW : STROKE;
      ctx.stroke(p.path);
      if (isCur) { ctx.shadowBlur = 0; ctx.shadowColor = "transparent"; }
    });
    // 攒齐 9 市州的一次性点亮仪式（≤600ms，全图唯一额外动效）
    if (ceremony && t < 1) {
      ctx.save();
      ctx.globalAlpha = (1 - t) * 0.5;
      ctx.strokeStyle = NOW; ctx.lineWidth = 3;
      d.paths.forEach(p => ctx.stroke(p.path));
      ctx.restore();
    }
    if (t < 1) requestAnimationFrame(paint);
    else { anim = null; if (ceremony) { ceremony = false; Store.data.settings.guizhouCeremony = true; Store.save(); } }
  }

  /* 点在多边形内（evenodd）：把所有环一起算跨数奇偶——外环 + 洞 + 各岛
     用同一个多边形判据，洞会自动被偶数次穿越抵消。 */
  function pointIn(loops, lat, lng) {
    let inside = false;
    for (const ring of loops) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0], yi = ring[i][1];
        const xj = ring[j][0], yj = ring[j][1];
        if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
      }
    }
    return inside;
  }

  /* 经纬度 → { province, city }
     这是「从用户定位位置开始」的核心：此前全仓没有逆地理能力，只能靠
     nearestPoi() 的 12 个贵州景点硬匹配，出了贵州就什么都不知道。
     省来自 china_provinces.json 的省界多边形，市只在贵州用 9 市州图幅细化。 */
  async function locate(lat, lng) {
    const out = { province: "", city: "", ok: false };
    if (!isFinite(lat) || !isFinite(lng)) return out;
    const d = await load("china");
    if (!d || d.error || !d.raw) return out;
    for (const f of d.raw) {
      const loops = rings(f.geometry);
      // 先用外接矩形粗筛，再进多边形；中国 35 个要素用不上空间索引也够快
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      loops.forEach(rg => rg.forEach(([lo, la]) => {
        if (lo < x0) x0 = lo; if (lo > x1) x1 = lo;
        if (la < y0) y0 = la; if (la > y1) y1 = la;
      }));
      if (lng < x0 || lng > x1 || lat < y0 || lat > y1) continue;
      if (pointIn(loops, lat, lng)) {
        out.province = normName(f.properties.name || "");
        out.ok = true;
        break;
      }
    }
    // 省级图幅只到「贵州」；其余省份没有市/州数据，city 留空由调用方兜底
    if (out.province === "贵州") {
      const g = await load("guizhou");
      if (g && !g.error && g.raw) {
        for (const f of g.raw) {
          if (pointIn(rings(f.geometry), lat, lng)) {
            out.city = normName(f.properties.name || "");
            break;
          }
        }
      }
    }
    return out;
  }

  function hit(x, y) {
    const d = cache[mode];
    if (!d || !d.paths) return null;
    for (const p of d.paths) {
      const [x0, y0, x1, y1] = p.box;
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      if (!p.ring.length) continue;
      let inside = false;
      for (let i = 0, j = p.ring.length - 1; i < p.ring.length; j = i++) {
        const xi = p.ring[i][0], yi = p.ring[i][1];
        const xj = p.ring[j][0], yj = p.ring[j][1];
        if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
      }
      if (inside) return p.name;
    }
    return null;
  }

  /* 投影后的版图长宽比（宽/高）。画布高度靠它贴合版图，
     否则固定 56vh/520px 会在上下各留一大片白（中国 1.40、贵州 1.06）。 */
  function aspectOf(d) {
    if (!d || d.error || !isFinite(d.minX) || !isFinite(d.maxX)) return 1.4;
    const spanX = (d.maxX - d.minX) * d.kx;
    const spanY = d.maxY - d.minY;
    if (!(spanX > 0) || !(spanY > 0)) return 1.4;
    return spanX / spanY;
  }

  async function render(nextMode) {
    mode = nextMode || mode;
    const d = await load(mode);
    const w = canvas.clientWidth || 360;
    const asp = aspectOf(d);
    // 宽高都封顶，避免窄屏把贵州图幅拉得过高、也避免横版把中国图压扁
    const h = Math.round(Math.max(200, Math.min(w * 1.14, (w - 12) / asp + 12)));
    canvas.style.height = h + "px";
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    // 数据没拿到（404/断网/JSON 坏）：给一句可读提示，别把画布留在纯白
    if (d.error) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "#8A8577";
      ctx.font = "13px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("地图数据没加载出来（" + d.error + "）", w / 2, h / 2);
      return;
    }
    d.paths = buildPaths(d, w, h);
    paint();
  }

  async function mount(cv, opts) {
    canvas = cv; ctx = cv.getContext("2d");
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    onPick = (opts && opts.onPick) || null;
    canvas.onclick = e => {
      const r = canvas.getBoundingClientRect();
      const name = hit(e.clientX - r.left, e.clientY - r.top);
      if (name && onPick) onPick(name, (counts.get(name) || 0) > 0);
    };
    await render(mode);
    window.addEventListener("resize", () => { if (canvas.clientWidth) render(mode); });
    return {
      render,
      setMode: m => render(m),
      setCounts,
      hitTest: hit,
      names: () => ((cache[mode] && cache[mode].paths) || []).map(p => p.name),
    };
  }

  function setCounts(map, opts) {
    // 调用方传的是普通对象（省名 → 张数），Map 需要 entries
    const next = new Map(Object.entries(map || {}));
    const o = opts || {};
    if (o.current) current = o.current;
    const from = new Map(counts);
    counts = next;
    const changed = [...next.keys()].some(k => (next.get(k) || 0) !== (from.get(k) || 0));
    if (o.ceremony) ceremony = true;
    if (changed || o.ceremony) { anim = { t0: performance.now(), from }; paint(); }
    else paint();
  }

  return { mount, normName, locate, RAMP, tierColor };
})();

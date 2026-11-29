/* ==========================================================================
   波浪裁边（die-cut）蒙版
   设计稿里贴纸是"手剪"的不规则边，不是圆角方块 —— 这是这套设计最强的品牌签名。

   实现：把"圆角方形"参数化成超椭圆，再对半径做低频调制（扇贝边），
   生成一条闭合折线路径，做成 SVG data-URI 蒙版。
   为什么不直接写死一个 path：蒙版会被拉伸到不同尺寸，折线点数足够多时
   在各尺寸下都平滑；而且调制参数可调（振幅、瓣数）。

   用法：
     DieCut.install();            // 注入 --diecut 变量到 :root
     CSS: img.diecut { mask-image: var(--diecut); }
   ========================================================================== */
(function (global) {
  "use strict";

  const N = 200;          // 折线点数
  const VIEW = 100;       // viewBox 尺寸

  /**
   * 扇贝状超椭圆路径。
   * @param {number} scallops 瓣数（越大越密，设计稿约 9~12）
   * @param {number} amp      振幅（相对半径，0.02 ≈ 2%）
   */
  function scallopPath(scallops, amp) {
    const a = 46, b = 46, cx = 50, cy = 50;
    const n = 6.2;                       // 超椭圆指数：越大越接近方形
    const pts = [];
    for (let i = 0; i < N; i++) {
      const t = (i / N) * Math.PI * 2;
      const ct = Math.cos(t), st = Math.sin(t);
      // 超椭圆
      let x = Math.sign(ct) * Math.pow(Math.abs(ct), 2 / n) * a;
      let y = Math.sign(st) * Math.pow(Math.abs(st), 2 / n) * b;
      // 沿法线做等幅调制（不是乘半径——乘半径会在四个角炸出尖刺）
      const len = Math.hypot(x, y) || 1;
      const A = amp * 46;
      const wave = A * Math.sin(scallops * t)
                 + A * 0.42 * Math.sin(scallops * 2.7 * t + 1.3)
                 + A * 0.22 * Math.sin(3 * t + 2.4);
      x += (x / len) * wave;
      y += (y / len) * wave;
      pts.push([cx + x, cy + y]);
    }
    let d = "M" + pts[0][0].toFixed(2) + " " + pts[0][1].toFixed(2);
    for (let i = 1; i < pts.length; i++) d += "L" + pts[i][0].toFixed(2) + " " + pts[i][1].toFixed(2);
    return d + "Z";
  }

  function toDataUri(path) {
    const svg =
      "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 " + VIEW + " " + VIEW + "' " +
      "preserveAspectRatio='none'><path d='" + path + "' fill='#fff'/></svg>";
    return "url(\"data:image/svg+xml;utf8," + encodeURIComponent(svg) + "\")";
  }

  function install(opts) {
    const o = opts || {};
    const path = scallopPath(o.scallops || 11, o.amp === undefined ? 0.045 : o.amp);
    const uri = toDataUri(path);
    const root = document.documentElement;
    root.style.setProperty("--diecut", uri);
    // 同时给一个更"碎"的版本，给大尺寸贴纸用（卡片、书页）
    const bigPath = scallopPath(o.bigScallops || 14, o.bigAmp === undefined ? 0.038 : o.bigAmp);
    root.style.setProperty("--diecut-lg", toDataUri(bigPath));
    return { path, uri };
  }

  global.DieCut = { install, scallopPath, toDataUri, N, VIEW };
})(window);

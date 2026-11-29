"use strict";
const http = require("http");
http.get("http://127.0.0.1:4173/index.html", res => {
  let d = "";
  res.on("data", c => (d += c));
  res.on("end", () => {
    const tags = [...d.matchAll(/<(?:link|script)\b[^>]*>/g)].map(m => m[0]);
    // sticker-premium.js 是有意保留的活代码（StickerFX：拖拽/落页/涟漪的驱动），
    // 只是名字还带着 premium —— 它不在退役名单里（退役的是 sticker-premium.css）。
    const KEEP = new Set(["sticker-premium.js"]);
    const bad = tags.filter(t => /premium|genshin/.test(t) && ![...KEEP].some(k => t.includes(k)));
    const css = tags.filter(t => t.includes('rel="stylesheet"'));
    const js = tags.filter(t => t.includes("<script") && t.includes('src="'));
    console.log("link/script tags total:", tags.length);
    console.log("BAD tags referencing retired layers:", JSON.stringify(bad));
    console.log("stylesheets (" + css.length + "):");
    css.forEach(t => console.log("  " + t.trim()));
    console.log("scripts (" + js.length + "):");
    js.forEach(t => console.log("  " + t.trim()));
    if (bad.length) { console.log("SERVED-CLEAN FAIL"); process.exitCode = 1; }
    else console.log("SERVED-CLEAN PASS");
  });
}).on("error", e => { console.error("FATAL", e); process.exit(2); });

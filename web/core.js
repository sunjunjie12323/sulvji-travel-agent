/* 通用工具：占位图、HTML 转义、分享链接解码、Toast。
   从 app.js 抽出，供所有视图与模块共用；加载顺序必须在 app.js 之前。 */
"use strict";

const PLACEHOLDER_SRC = "data:image/svg+xml;utf8,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%27240%27 height=%27240%27%3E%3Crect width=%27240%27 height=%27240%27 fill=%27%23F3EFE7%27/%3E%3Cpath d=%27M60 150l35-45 30 35 25-28 30 38%27 stroke=%27%23C9C1B2%27 stroke-width=%276%27 fill=%27none%27/%3E%3C/svg%3E";

function frameOf(s) {
  return (s && (s.frame || s.photo)) || PLACEHOLDER_SRC;
}

/* 备份的导入上限：导出侧用同一个数提示，避免「导得出来、导不回去」 */
const BACKUP_MAX_BYTES = 128 * 1024 * 1024;

function escapeHtml(t) {
  return String(t)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/* 分享链接解码：base64url → JSON，并做最低限度的结构校验。
   返回 null 表示链接不可用（损坏、编码错、版本不符）。 */
const TRIP_LINK_KEYS = ["city", "title", "startDate", "endDate", "companions", "budget", "notes", "days", "hotels", "flights", "checklist"];

/* 链接只允许带行程本体：原 id、shared、expenses、source 都属本机私有状态，不能被链接写入 */
function pickTripLinkPayload(source) {
  const out = {};
  if (!source || typeof source !== "object") return out;
  TRIP_LINK_KEYS.forEach(key => {
    const value = source[key];
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) out[key] = value.filter(entry => entry && typeof entry === "object").slice(0, 400);
    else if (typeof value === "string") out[key] = value.slice(0, 2000);
    else if (typeof value === "number") out[key] = Number.isFinite(value) ? value : 0;
  });
  return out;
}

function decodeTripHash(raw) {
  try {
    const base64 = String(raw).replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
    const payload = JSON.parse(decodeURIComponent(escape(atob(padded))));
    if (!payload || payload.v !== 1 || !Array.isArray(payload.days)) return null;
    return Object.assign({ v: 1 }, pickTripLinkPayload(payload));
  } catch (e) {
    return null;
  }
}

/* 纸质提示条（替代原生 alert/confirm/prompt） */
const Toast = {
  _t: null,
  show(msg) {
    let el = document.getElementById("toast-pill");
    if (!el) {
      el = document.createElement("div");
      el.id = "toast-pill";
      el.setAttribute("role", "status"); // 读屏播报，不抢焦点
      el.setAttribute("aria-live", "polite");
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.remove("show");
    void el.offsetWidth; // 重新触发动画
    el.classList.add("show");
    clearTimeout(this._t);
    this._t = setTimeout(() => el.classList.remove("show"), 2200);
  },
  hide() {
    const el = document.getElementById("toast-pill");
    if (el) el.classList.remove("show");
    clearTimeout(this._t);
  },
};

/* WebAudio 合成音效（零资产）：翻页纸擦 / 贴纸落位 / 快门 */

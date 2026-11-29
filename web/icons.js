/* Lucide 图标内联器：<i data-icon="name"> → 内联 SVG（currentColor，随 CSS 着色） */
const Iconify = (() => {
  const cache = {};
  async function load(name) {
    if (!cache[name]) {
      cache[name] = fetch("icons/" + name + ".svg")
        .then(res => res.ok ? res.text() : "")
        .catch(() => { delete cache[name]; return ""; });
    }
    return cache[name];
  }
  async function apply(root = document) {
    const jobs = [];
    root.querySelectorAll("i[data-icon]").forEach(el => {
      jobs.push((async () => {
        const name = el.dataset.icon;
        try {
          const svgText = await load(name);
          if (!svgText) return; // 404 / 空响应：什么都不注入，也不留 broken span
          const span = document.createElement("span");
          span.className = "ico";
          span.dataset.icon = name; // 保留图标名，a11y.js 据此给纯图标按钮补读屏名称
          span.setAttribute("aria-hidden", "true");
          span.innerHTML = svgText;
          const svg = span.querySelector("svg");
          if (svg) {
            svg.setAttribute("width", el.dataset.size || 20);
            svg.setAttribute("height", el.dataset.size || 20);
          }
          el.replaceWith(span);
        } catch (e) { /* 图标缺失时静默 */ }
      })());
    });
    await Promise.all(jobs);
  }
  return { apply };
})();

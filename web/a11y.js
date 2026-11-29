/* 无障碍增强器
   页面里大量交互元素是 <span|div|b onclick="…">：键盘聚焦不到、读屏不报"按钮"、纯图标按钮没有名字。
   逐个改模板会散落在 3000+ 行里，这里统一补：
     · role=button（含开关的行 → role=switch + aria-checked）
     · tabindex=0 + Enter / Space 触发 click
     · 纯图标按钮的 aria-label（先按选择器，再按图标名兜底）
   只补属性、不改任何样式与行为；模板重绘后由 MutationObserver 自动再补。 */
(function () {
  "use strict";

  // 已经是原生可聚焦控件的不处理
  const NATIVE = /^(BUTTON|A|INPUT|TEXTAREA|SELECT|SUMMARY)$/;

  // 选择器 → 名称（优先级最高；这些元素里的图标含义取决于位置，不能只看图标）
  const LABEL_BY_SELECTOR = [
    [".head-ico:has([data-icon='folder-open'])", "打开手账"],
    [".head-ico:has([data-icon='user'])", "我的"],
    [".ov-close", "返回"],
    [".cam-x", "关闭相机"],
    [".cam-flash", "闪光灯"],
    ["#shutter", "拍摄"],
    [".cf-x", "收起确认条"],
    [".hm-exp", "展开面板"],
    ["#cd-more", "更多操作"],
    ["#pe-scale", "缩放"],
    [".back", "返回"],
    [".settings", "设置"],
    ["b[data-m='china']", "中国地图"],
    ["b[data-m='guizhou']", "贵州地图"],
  ];

  // 图标名 → 名称（兜底）
  const LABEL_BY_ICON = {
    "x": "关闭", "chevron-left": "返回", "chevron-right": "下一步", "more-horizontal": "更多",
    "settings": "设置", "user": "我的", "camera": "拍摄", "refresh-cw": "翻转",
    "zap": "闪光灯", "trash-2": "删除", "heart": "收藏", "download": "导出",
    "printer": "打印", "pencil": "编辑", "check": "确认", "folder-open": "打开",
    "scaling": "缩放", "type": "文字", "shapes": "整理", "image": "相册",
  };

  const isMask = el => /(^|[\s-])mask($|[\s-])/.test(el.className || "") || el.id === "drag-ghost";
  const hasInteractiveChild = el => !!el.querySelector("button, a, input, textarea, select");

  function accessibleText(el) {
    return (el.getAttribute("aria-label") || el.textContent || "").trim();
  }

  function nameFor(el) {
    for (const [sel, name] of LABEL_BY_SELECTOR) {
      try { if (el.matches(sel)) return name; } catch (e) { /* 旧浏览器不认 :has */ }
    }
    if (accessibleText(el)) return "";
    const ico = el.querySelector("[data-icon]");
    return ico ? LABEL_BY_ICON[ico.dataset.icon] || "" : "";
  }

  function enhance(el) {
    if (el.__a11y || NATIVE.test(el.tagName) || isMask(el) || hasInteractiveChild(el)) return;
    el.__a11y = true;

    const sw = el.querySelector(".sw");
    el.setAttribute("role", sw ? "switch" : "button");
    if (sw) el.setAttribute("aria-checked", sw.classList.contains("on") ? "true" : "false");
    if (!el.hasAttribute("tabindex")) el.tabIndex = 0;

    const name = nameFor(el);
    if (name && !el.hasAttribute("aria-label")) el.setAttribute("aria-label", name);

    el.addEventListener("keydown", e => {
      if (e.target !== el) return; // 内部输入框里的按键不拦
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.click(); }
    });
  }

  function scan(root = document.body) {
    if (root.nodeType !== 1) return;
    if (root.hasAttribute && root.hasAttribute("onclick")) enhance(root);
    root.querySelectorAll("[onclick]").forEach(enhance);
  }

  // 开关状态变化时同步 aria-checked
  function syncSwitch(sw) {
    const row = sw.closest("[role='switch']");
    if (row) row.setAttribute("aria-checked", sw.classList.contains("on") ? "true" : "false");
  }

  let queue = [], raf = 0;
  function flush() {
    raf = 0;
    const batch = queue; queue = [];
    batch.forEach(scan);
  }

  new MutationObserver(muts => {
    for (const m of muts) {
      if (m.type === "attributes") { if (m.target.classList && m.target.classList.contains("sw")) syncSwitch(m.target); continue; }
      m.addedNodes.forEach(n => queue.push(n));
    }
    if (queue.length && !raf) raf = requestAnimationFrame(flush);
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });

  scan(document.body);
  window.A11y = { scan };
})();

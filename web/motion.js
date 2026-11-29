/* ==========================================================================
   动效核心（2026-10-26 全面升级 · Task 5）
   --------------------------------------------------------------------------
   只做三件事：可取消的进出场、列表错峰、按压反馈。
   为什么不用 CSS 类做转场：退出动画需要"完成后才隐藏旧视图"，
   而 CSS 无法在不动 async 的前提下把完成时刻交回调用方；
   Web Animations 的 onfinish + Promise 可以，且能被 cancel() 干净中断。

   契约（已批准）：
   · 页面转场 180–240ms、位移 8–12px；进入向下淡入、退出向上淡出（方向相反）。
   · 列表最多前 8 项错峰，总延迟 ≤240ms。
   · 只动画 transform / opacity，不动布局属性。
   · prefers-reduced-motion 下全部退化为瞬时切换（不位移、不淡入）。
   · 任何动画都不得把内容永久锁在 opacity:0。
   ========================================================================== */
(function () {
  "use strict";

  /* 每元素只允许一个在跑的动画记录；主动画必须能被打断并让挂起的 Promise 结算，
     否则快速连点会积累一堆永不 resolve 的等待者。 */
  const active = new WeakMap();
  const reduced = () => {
    try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; }
    catch (e) { return false; }
  };

  /* 清掉所有临时内联状态。只用 removeProperty，绝不写空字符串，
     避免把作者样式表里的同名属性一起抹掉。 */
  function clear(el) {
    if (!el || !el.style) return;
    el.classList.remove("leaving");
    el.style.removeProperty("opacity");
    el.style.removeProperty("transform");
    el.style.removeProperty("will-change");
  }

  function cancel(el) {
    if (!el) return;
    const rec = active.get(el);
    if (rec) {
      const a = rec.animation;
      a.onfinish = null;
      a.oncancel = null;
      try { a.cancel(); } catch (e) {}
      active.delete(el);
      if (typeof rec.resolve === "function") rec.resolve();
    }
    clear(el);
  }

  /* 为什么用独立的 translate 属性而不是 transform：
     桌面档（≥520px）大量元素靠 `transform: translateX(-50%)` 居中（.view / .tabbar /
     .ov-top 等），而 WAAPI 的 transform keyframes 会整体替换掉那个值 ——
     实测切页时视图会从 425px 瞬间跳到 640px 再跳回，来回横移 215px。
     独立 translate 与 transform 是合成关系（translate → rotate → scale → transform），
     只叠加位移，不动业务 transform。 */
  function enter(el, options) {
    if (!el) return null;
    options = options || {};
    cancel(el);
    if (reduced() || typeof el.animate !== "function") { clear(el); return null; }
    const dy = options.dy == null ? 8 : options.dy;
    /* 横向入场：房内转场（书桌↔相机柜↔镜子）要按镜头的横向方向滑入，
       只叠加 translate，不去碰业务 transform（见下方注释）。 */
    const dx = options.dx == null ? 0 : options.dx;
    const duration = options.duration == null ? 220 : options.duration;
    let a;
    try {
      a = el.animate(
        [{ opacity: 0, translate: dx + "px " + dy + "px" },
         { opacity: 1, translate: "0 0" }],
        { duration: duration, delay: options.delay || 0, easing: "cubic-bezier(.22,.9,.3,1)", fill: "backwards" }
      );
    } catch (e) { clear(el); return null; }
    active.set(el, { animation: a, resolve: null });
    a.onfinish = () => {
      // 结束时把 fill 动画撤掉，让元素回到样式表定义的状态（不再残留内联 opacity）
      try { a.cancel(); } catch (e) {}
      active.delete(el);
      clear(el);
    };
    return a;
  }

  function leave(el, options) {
    if (!el) return Promise.resolve();
    options = options || {};
    cancel(el);
    /* 立即让出 .active：整个应用必须时刻只有一个 .view.active。
       淡出期间靠 .leaving 维持 display（见 motion.css），
       否则大量以 .view.active 为前缀的布局规则会同时命中两层。 */
    el.classList.remove("active");
    if (reduced() || typeof el.animate !== "function") {
      el.classList.remove("leaving");
      return Promise.resolve();
    }
    /* 退出的元素必须立刻退出可达树与点击命中：
       inert 挡掉焦点与点击，aria-hidden 让读屏忽略，
       leaving 类负责 pointer-events:none + display:flex（见 motion.css）。 */
    el.inert = true;
    el.setAttribute("aria-hidden", "true");
    el.classList.add("leaving");
    const dy = options.dy == null ? -8 : options.dy;
    const duration = options.duration == null ? 170 : options.duration;
    let a;
    try {
      a = el.animate(
        [{ opacity: 1, translate: "0 0" },
         { opacity: 0, translate: "0 " + dy + "px" }],
        { duration: duration, easing: "cubic-bezier(.4,0,1,1)", fill: "forwards" }
      );
    } catch (e) {
      el.classList.remove("leaving");
      return Promise.resolve();
    }
    return new Promise(resolve => {
      const done = () => {
        // 完成回调只允许动自己：绝不碰别的视图，尤其是新目标
        el.classList.remove("leaving");
        el.inert = false;
        el.removeAttribute("aria-hidden");
        try { a.cancel(); } catch (e) {}
        active.delete(el);
        clear(el);
        resolve();
      };
      active.set(el, { animation: a, resolve: done });
      a.onfinish = done;
    });
  }

  /* 列表错峰：给每个可见项单独跑 enter，delay 递增但总延迟封顶 240ms。
     只处理视口内已经能看到的项（getClientRects 非空），
     长列表不会把整屏之外的元素也拉进动画队列。 */
  function stagger(container, selector, options) {
    if (!container) return;
    options = options || {};
    if (reduced()) return;
    /* 只给当前活动视图里的列表做错峰。
       退出中的视图仍挂着 .leaving（display:flex，为了让淡出看得见），
       它的子元素照样有 client rects —— 若不拦，退场过程中会有一半列表
       重新淡入，观感是"页面走的时候还在往里长"。 */
    if (container.classList && container.classList.contains("view") && !container.classList.contains("active")) return;
    const limit = options.limit == null ? 8 : options.limit;
    const step = options.step == null ? 30 : options.step;
    const cap = options.cap == null ? 240 : options.cap;
    const items = Array.prototype.slice.call(container.querySelectorAll(selector))
      .filter(function (e) { return e.getClientRects().length > 0; })
      .slice(0, limit);
    items.forEach(function (e, i) {
      enter(e, { dy: options.dy == null ? 8 : options.dy, duration: 200, delay: Math.min(i * step, cap) });
    });
  }

  /* 按压反馈：给"没有自己 active 态"的元素补一次短促缩放。
     用 composite:"add" 叠加而不是覆盖，元素原有的 transform 不会被吃掉。 */
  function press(el) {
    if (!el || reduced() || typeof el.animate !== "function") return;
    let a;
    try {
      a = el.animate(
        [{ transform: "scale(1)" }, { transform: "scale(.97)" }, { transform: "scale(1)" }],
        { duration: 130, easing: "ease-out", composite: "add" }
      );
    } catch (e) { return; }
    a.onfinish = () => { try { a.cancel(); } catch (e) {} };
  }

  /* 落定回弹：贴纸落到纸上、卡片插入列表时用。
     只跑一次、结束即摘，不留内联样式；reduced-motion 下直接跳过。
     注意：动画对象必须是没有业务 transform 的那一层（例如 .bst-k 里的 img），
     否则会和 rotate/scale 抢同一个属性，观感是贴纸跳一下。 */
  function settle(el, options) {
    if (!el || reduced() || typeof el.animate !== "function") return null;
    options = options || {};
    const from = options.from == null ? 0.86 : options.from;
    const over = options.over == null ? 1.035 : options.over;
    let a;
    try {
      a = el.animate(
        [{ opacity: 0, scale: String(from) },
         { opacity: 1, scale: String(over), offset: 0.72 },
         { opacity: 1, scale: "1" }],
        { duration: options.duration == null ? 260 : options.duration, easing: "cubic-bezier(.22,.9,.3,1)" }
      );
    } catch (e) { return null; }
    a.onfinish = () => { try { a.cancel(); } catch (e) {} };
    return a;
  }

  window.Motion = { reduced: reduced, enter: enter, leave: leave, stagger: stagger, press: press, settle: settle, cancel: cancel };
})();

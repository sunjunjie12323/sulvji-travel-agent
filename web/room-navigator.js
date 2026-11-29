/* ==========================================================================
   room-navigator.js —— 书屋转场的唯一 (from,to) 真值（2026-11-19）
   --------------------------------------------------------------------------
   为什么必须有它：
   三维相机层（workspace-3d.js）的转场起点本来取的就是"屏幕上的真实机位"
   （`if(frame){position.copy(camera.position);...}`），所以镜头本身是
   镜子移到书桌的。但从镜子回书桌时，DOM 层仍然对目标视图无差别重播一
   「从下往上淡入」的入场，于是观感变成"又从书桌起步"——用户原话：
   「又从书桌转换转到书桌」。
   修法：把 from→to 提升为全局唯一真值，并让 DOM 入场与 3D 镜头同源
   · 方向 dir 取三站点在房间里的真实横向位移（书桌 -2.94 → 相机 2.4 → 镜子 5.0）；
   · 时长/延迟取 workspace-3d 刚刚那一趟镜头的真实 duration（lastTravel）；
   · from === to → **绝不重播入场**，只做一次极轻的呼吸（这正是要修的病）
   非房内页面（地图/广场/设置…）不经这里，仍走 App.go 的统一入场
   ========================================================================== */
(function () {
  "use strict";

  const ROOM_TABS = ["home", "camera", "profile"];
  /* 三站点相机在房间里的横向坐标。默认值与 workspace-3d.js 的 preset() 一致；
     3D 就绪后会被 Workspace3D.stations() 覆盖（移动端只是 z/y 不同，x 相同）。*/
  const DEFAULT_X = { home: -1.40, camera: 0.80, profile: 1.62 };
  const stationX = Object.assign({}, DEFAULT_X);
  const history = [];
  let last = null;
  let firstPaint = true;

  function isRoom(tab) { return ROOM_TABS.indexOf(tab) >= 0; }
  function xOf(tab) { return typeof stationX[tab] === "number" ? stationX[tab] : DEFAULT_X[tab]; }

  /* 镜头往右（+1）还是往左（-1）走。阈值 0.4m 过滤掉同站点附近的抖动。*/
  function direction(from, to) {
    if (!isRoom(from) || !isRoom(to) || from === to) return 0;
    const d = xOf(to) - xOf(from);
    return d > 0.4 ? 1 : (d < -0.4 ? -1 : 0);
  }

  /* 与 workspace-3d 的距离换算式同源：1400 + distance*100，封顶 2200
  只在 3D 尚未给出 lastTravel 时（降级/失败）作为兜底时长。*/
  function estimate(from, to) {
    if (!isRoom(from) || !isRoom(to) || from === to) return 0;
    const dx = xOf(to) - xOf(from);
    const distance = Math.hypot(dx, 1.1); // 站点间高度/进深差约 1.1m，够近似
    return Math.min(2200, Math.round(1400 + distance * 100));
  }

  function setStationX(map) {
    if (!map) return;
    Object.keys(DEFAULT_X).forEach(function (k) {
      if (typeof map[k] === "number") stationX[k] = map[k];
    });
  }

  /* 3D 场景就绪后同步真实站点坐标；失败/降级时保留默认值，逻辑照样成立。*/
  window.addEventListener("workspace-ready", function () {
    const api = window.Workspace3D;
    if (api && typeof api.stations === "function") {
      try { setStationX(api.stations()); } catch (e) {}
    }
  });

  /* App.go 在把 .active 交给目标视图之后调用
  返回 true = 房内转场已接管，App.go 不要再跑通用入场。*/
  function enterView(next, from, to) {
    if (!isRoom(to)) return false;
    const wasFirst = firstPaint;
    firstPaint = false;
    if (isRoom(from)) last = to;

    // 同一站点：绝不重播入场。只做一次几乎察觉不到的呼吸，避免点了没反应
    if (from === to && !wasFirst) {
      const M = window.Motion;
      if (M && next) M.enter(next, { dx: 0, dy: 4, duration: 180 });
      history.push({ from: from, to: to, dir: 0, dur: 180, delay: 0, replay: false, at: Date.now() });
      if (history.length > 24) history.shift();
      return true;
    }

    const M = window.Motion, api = window.Workspace3D;
    const dir = direction(from, to);
    const lt = api && api.lastTravel;
    const travelled = lt && lt.to === to && lt.from === from;
    // 有真实镜头记录就用它的时长（含 mid-flight 改道的实际值），否则用估计
    const dur = travelled ? lt.duration : estimate(from, to);
    // 入场在当前镜头快到位时才发生（约 58%），让"还没到就已经换好界面"不再出现
    const delay = dur > 320 ? Math.round(dur * 0.58) : 0;
    if (!M || !next) return true;

    if (wasFirst) {
      // 冷启动：唯一允许"从下轻轻浮起"的例外，作为进门的仪式感
      M.enter(next, { dx: 0, dy: 12, duration: 460 });
    } else if (dir) {
      // 房内移动：面板从"要去的方向"滑入（往右走 → 从右侧进），与镜头同侧
      M.enter(next, { dx: dir * 24, dy: 0, duration: 400, delay: delay });
    } else {
      // 从子页面回到房间：镜头没有动，用下沉淡入，不要假装在房间里走动
      M.enter(next, { dx: 0, dy: 10, duration: 300 });
    }

    history.push({ from: from, to: to, dir: dir, dur: dur, delay: delay, replay: false, at: Date.now() });
    if (history.length > 24) history.shift();
    return true;
  }

  window.RoomNavigator = {
    ROOM_TABS: ROOM_TABS,
    isRoom: isRoom,
    direction: direction,
    estimate: estimate,
    setStationX: setStationX,
    enterView: enterView,
    get stationX() { return Object.assign({}, stationX); },
    get last() { return last; },
    get history() { return history.slice(); },
    /* 供回归探针断言：最近一次房内转场的 from/to/dir/时长是否与镜头一致。*/
    inspect: function () {
      const lt = window.Workspace3D && window.Workspace3D.lastTravel;
      const h = history[history.length - 1] || null;
      return {
        ready: true,
        lastRoom: last,
        stationX: Object.assign({}, stationX),
        lastTravel: lt ? { from: lt.from, to: lt.to, duration: lt.duration, dir: lt.dir } : null,
        lastEnter: h,
        history: history.slice(-6),
        firstPaintDone: !firstPaint
      };
    }
  };
})();

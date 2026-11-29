/* Routing moves the camera through one persistent room.
   from 与 to 都必须是真值：转场方向、面板滑入的侧别、以及"同站点不重播"
   全靠它。room-navigator.js 是唯一权威，这里只做路由与主题接线。 */
(function () {
  "use strict";
  const spaces = { home: "desk", camera: "camera", profile: "mirror" };
  let current = "home";
  function navigate(from, to) {
    current = to;
    document.body.dataset.roomTheme = spaces[to] || "library";
    document.body.dataset.roomView = to;
    /* 三维镜头：从屏幕真实机位走到 to（workspace-3d 内部已按 from 记录
       lastTravel，room-navigator 随后读取它来对齐 DOM 的延迟与方向）。 */
    window.Workspace3D?.transitionTo(to);
    /* DOM 面板的入场不在这里：App.go 把 .active 交给目标视图之后调用
       RoomNavigator.enterView(next, from, to)，那里才拿得到已渲染的 DOM。 */
  }
  window.RoomStage = {
    navigate: navigate,
    setTheme: to => navigate(current, to),
    get current() { return current; }
  };
})();

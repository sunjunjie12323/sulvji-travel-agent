"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { chromium, EXE } = require("./browser-runtime.cjs");

const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["camera", "microphone"] });
    const page = await context.newPage();
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
        const ctx = canvas.getContext('2d'); ctx.fillStyle = '#65a278'; ctx.fillRect(0, 0, 640, 480);
        return canvas.captureStream(15);
      };
    });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("http://127.0.0.1:4173/index.html", { waitUntil: "networkidle" });
    await page.evaluate(() => { Store.data.settings.onboarded = true; App.go("home"); });
    await page.waitForFunction(() => window.Workspace3D && !Workspace3D.inspect().transitioning);
    const home = await page.evaluate(() => Workspace3D.inspect());
    assert.equal(home.rendererCount, 1);
    assert.equal(home.stations.length, 3);
    assert.ok(home.stations.every(station => station.visible));
    assert.ok(home.mirror && home.drawCalls > 0 && home.triangles > 0);

    const handle = page.locator("#hs-handle");
    assert.equal(await handle.getAttribute("aria-controls"), "home-sheet");
    await handle.click();
    assert.equal(await handle.getAttribute("aria-expanded"), "false");
    await page.locator(".hm-exp").click();
    assert.equal(await handle.getAttribute("aria-expanded"), "true");
    await page.waitForFunction(() => RoomAudio.getState().state === "running");
    assert.equal(await page.evaluate(() => RoomAudio.getState().contexts), 1);
    await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 48;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#d75532'; ctx.fillRect(0, 0, 64, 48);
      Store.data.stickers.push({ id: 'room-qa-photo', photo: canvas.toDataURL(), takenAt: Date.now() });
    });

    await page.locator('[data-tab="camera"]').click();
    await page.waitForFunction(() => Workspace3D.inspect().transitioning);
    await page.waitForTimeout(250);
    const movingCamera = await page.evaluate(() => ({
      ...Workspace3D.inspect(),
      /* 2026-11-19 起，转场途中不再由样式表把子面板一律淡出（那样面板要等最后才突然出现）。
         改由 room-navigator 在镜头快到位时（约 58%）让整个目的视图从要去的方向滑入，
         Motion.enter 的延迟期里视图透明度为 0。这里断言的是视图本身，不是 .cam-bottom。 */
      panel: getComputedStyle(document.querySelector('#view-camera')).opacity,
      travel: RoomNavigator.inspect().lastTravel,
      enter: RoomNavigator.inspect().lastEnter,
    }));
    const firstFrame = await page.locator('#reading-room-canvas').screenshot();
    await page.waitForTimeout(400);
    const nextFrame = await page.locator('#reading-room-canvas').screenshot();
    assert.ok(distance(home.cameraPosition, movingCamera.cameraPosition) > .01, 'camera moves during navigation');
    assert.ok(Number(movingCamera.panel) < .05, 'destination view does not appear while the camera is still travelling');
    assert.deepEqual([movingCamera.travel.from, movingCamera.travel.to, movingCamera.enter.from, movingCamera.enter.to], ['home', 'camera', 'home', 'camera'], 'panel entrance describes the same move as the camera');
    assert.equal(movingCamera.enter.delay, Math.round(movingCamera.travel.duration * .58), 'panel enters only when the camera is nearly there');
    assert.equal(movingCamera.enter.dir, movingCamera.travel.dir, 'panel slides in from the side the camera moves towards');
    assert.notEqual(createHash('sha256').update(firstFrame).digest('hex'), createHash('sha256').update(nextFrame).digest('hex'), 'rendered room changes during movement');
    await page.waitForFunction(() => !Workspace3D.inspect().transitioning && Workspace3D.inspect().photoId === 'room-qa-photo' && document.querySelector('#cam-video').readyState >= 2);
    const camera = await page.evaluate(() => Workspace3D.inspect());
    assert.equal(camera.sceneId, home.sceneId);
    assert.ok(distance(home.position, camera.position) > 2);
    assert.equal(await page.locator('.cam-bottom #cam-video').isVisible(), true);
    await page.waitForFunction(() => !videoLooksBlank(document.querySelector('#cam-video')));
    await page.locator('.cam-mode-top [data-m="photo"]').click();
    await page.locator('#shutter').click();
    await page.waitForFunction(() => !!ConfirmBar.pending).catch(async error => {
      console.error('capture state', await page.evaluate(() => ({ blank: videoLooksBlank(document.querySelector('#cam-video')), mode: Camera.mode, stream: !!Camera.stream, toast: document.querySelector('#toast')?.textContent })), errors);
      throw error;
    });
    await page.locator('[data-tab="profile"]').click();
    await page.waitForFunction(() => !Workspace3D.inspect().transitioning);
    const profile = await page.evaluate(() => Workspace3D.inspect());
    assert.equal(profile.sceneId, home.sceneId);
    // 相机柜与镜子在现在的布局里离得近（横向 0.80 → 1.62，位移约 0.82 个场景单位），但镜头确实要挪过去
    assert.ok(distance(camera.position, profile.position) > .5, 'camera travels from the cabinet to the mirror');
    assert.ok(profile.photoId, 'saved photos remain on the cabinet screen after leaving the camera');
    assert.equal(await page.locator('#profile-body').getAttribute('aria-hidden'), 'true');
    await page.locator('#mirror-control').click();
    assert.equal(await page.locator('#profile-body').getAttribute('aria-hidden'), 'false');
    assert.equal(await page.locator('#mirror-control').getAttribute('aria-expanded'), 'true');
    await page.locator('.profile-close').click();
    assert.equal(await page.locator('#profile-body').getAttribute('aria-hidden'), 'true');

    await page.evaluate(() => App.go("home"));
    await page.waitForTimeout(400);
    const before = await page.evaluate(() => Workspace3D.inspect().cameraPosition);
    const after = await page.evaluate(() => { App.go("camera"); return Workspace3D.inspect().cameraPosition; });
    assert.ok(distance(before, after) < .1, "interrupted travel starts from the visible camera position");
    await page.waitForFunction(() => !Workspace3D.inspect().transitioning && Workspace3D.inspect().active === "camera");
    await page.evaluate(() => { App.go("map"); App.go("profile"); });
    await page.waitForFunction(() => !Workspace3D.inspect().transitioning && Workspace3D.inspect().active === "profile");
    assert.equal((await page.evaluate(() => Workspace3D.inspect())).sceneId, home.sceneId);

    for (const [width, height] of [[360, 640], [390, 844], [1280, 900]]) {
      await page.setViewportSize({ width, height });
      for (const view of ["home", "camera", "profile"]) {
        await page.evaluate(view => App.go(view), view);
        await page.waitForFunction(() => !Workspace3D.inspect().transitioning);
        const layout = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, viewport: innerWidth, canvas: document.querySelector("#reading-room-canvas").getBoundingClientRect().toJSON() }));
        assert.ok(layout.width <= layout.viewport + 1, `${view} overflows at ${width}px`);
        assert.equal(layout.canvas.width, width);
        assert.equal(layout.canvas.height, height);
      }
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => App.go("home"));
    await page.waitForFunction(() => !Workspace3D.inspect().transitioning);
    // 回到首页时底部那张手账卡片是展开的，会盖住桌上的绘本（投影点上落在卡片标题）：
    // 要点实体书，先把卡片收起，并确认这个点上真的是 3D 画布
    if ((await page.locator('#hs-handle').getAttribute('aria-expanded')) === 'true') await page.locator('#hs-handle').click();
    await page.waitForFunction(() => {
      const point = Workspace3D.project('interactive-travel-journal');
      const element = document.elementFromPoint(point.x, point.y);
      return !!element && element.id === 'reading-room-canvas';
    }, null, { timeout: 10000 });
    const bookStart = await page.evaluate(() => Workspace3D.inspect().cameraPosition);
    const bookPoint = await page.evaluate(() => Workspace3D.project('interactive-travel-journal'));
    await page.mouse.click(bookPoint.x, bookPoint.y);
    await page.waitForFunction(() => Workspace3D.inspect().bookProgress > .05 && Workspace3D.inspect().bookProgress < .95);
    assert.equal(await page.evaluate(() => document.body.classList.contains('room-book-opening')), true, 'book tools wait for the physical opening');
    assert.equal(Number(await page.locator('#book-overlays').evaluate(el => getComputedStyle(el).opacity)), 0);
    await page.waitForFunction(() => !Workspace3D.inspect().transitioning && Workspace3D.inspect().bookProgress >= .9 && !document.body.classList.contains('room-book-opening'));
    assert.ok(distance(bookStart, await page.evaluate(() => Workspace3D.inspect().cameraPosition)) > 1, 'camera pushes in to the journal');
    // 「可编辑书页贴在 3D 纸面上」（#bstage[data-live]）只在桌面档（宽于 720px）成立；
    // 手机档的书页是盖在房间上的独立版面（book-stage 的 layoutPhone）：翻书完成后它才淡入，
    // 这里等它显示出来（而不是在翻开刚结束、还没开始淡入的那一帧判定）
    const phoneLayout = await page.evaluate(() => window.matchMedia('(max-width: 720px)').matches);
    if (phoneLayout) await page.waitForFunction(() => Number(getComputedStyle(document.getElementById('book-overlays')).opacity) >= .99, null, { timeout: 10000 });
    else assert.equal(await page.locator("#bstage").getAttribute("data-live"), "true");
    const projection = await page.evaluate(() => Workspace3D.paperProjection());
    assert.ok(projection.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
    await page.locator('.ov-close').click();
    await page.waitForFunction(() => !Workspace3D.inspect().bookOpen && Workspace3D.inspect().bookProgress < .95);
    await page.waitForFunction(() => !Workspace3D.inspect().transitioning && Workspace3D.inspect().bookProgress < .05);
    assert.deepEqual(errors, []);
    console.log("ROOM-STAGE REGRESSION PASS");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

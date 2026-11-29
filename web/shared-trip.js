/* 共享行程：成员模型 + 邀请码 + 乐观锁。
   轮询负责「看到别人的改动」，保存事件负责「把自己的改动推上去」；
   两边都以服务端 revision 为准，冲突时云端优先落在本机，不静默覆盖任何一方。 */
(function () {
  "use strict";

  const POLL_MS = 3000;
  /* 一次编辑常常伴随连续几次落盘（勾选 + 备注），等手停下来再推。 */
  const PUSH_MS = 1500;
  const USER_WATCH_MS = 1500;
  /* 新页面带 #join= 打开时 CloudSync.resume() 还在恢复会话，给它一个等待窗口 */
  const JOIN_WAIT_MS = 3000;
  const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
  /* 与 trip-center 分享链接同一套字段；共享 payload 不带 v（那是链接格式的版本号） */
  const PAYLOAD_KEYS = ["city", "title", "startDate", "endDate", "companions", "budget", "notes", "days", "hotels", "flights", "checklist"];

  const state = {
    deps: null,
    user: null,
    started: false,
    polling: false,
    pollTimer: null,
    watchTimer: null,
    pushTimers: {},
    inflight: {},
    queued: {},
    members: {},
    membersSig: {},
    sigs: {},
    pendingCode: "",
  };

  function need() {
    if (!state.deps) throw new Error("SharedTrip not initialized");
    return state.deps;
  }

  function esc(value) {
    const escape = window.escapeHtml;
    const text = value == null ? "" : String(value);
    return typeof escape === "function" ? escape(text) : text;
  }

  function sleep(ms) {
    return new Promise(done => setTimeout(done, ms));
  }

  /* FNV-1a + 长度：只用来判断「内容是否变了」，不做安全用途 */
  function signature(value) {
    const text = JSON.stringify(value);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = (hash * 0x01000193) >>> 0;
    }
    return hash.toString(36) + ":" + text.length;
  }

  /* 服务端可能带回来任意字段：只取契约里的行程本体，避免把别人的 id/花费塞进本机记录 */
  function pickPayload(source) {
    const out = {};
    if (!source || typeof source !== "object") return out;
    PAYLOAD_KEYS.forEach(key => {
      if (source[key] !== undefined && source[key] !== null) out[key] = source[key];
    });
    return out;
  }

  function userOf() {
    const cloud = state.deps && state.deps.cloud;
    return (cloud && cloud.state && cloud.state.user) || null;
  }

  function sharedTrips() {
    if (!state.deps) return [];
    return state.deps.aiStore.listItineraries()
      .filter(trip => trip && trip.shared && trip.shared.roomId);
  }

  function refresh(id) {
    const tripCenter = state.deps && state.deps.tripCenter;
    if (tripCenter && typeof tripCenter.refresh === "function") tripCenter.refresh(id);
  }

  /* 只观察不赋值：state.user 的切换必须由 syncUser 完成，
     否则「首次检测到登录」会被这里提前吃掉，轮询永远不会启动。 */
  async function ensureUser(waitMs) {
    if (state.user) return state.user;
    const until = Date.now() + (Number(waitMs) || JOIN_WAIT_MS);
    for (;;) {
      const user = userOf();
      if (user) {
        syncUser();
        return user;
      }
      if (Date.now() >= until) return null;
      await sleep(200);
    }
  }

  function report(error) {
    const d = state.deps;
    if (!d) return;
    if (error && error.status === 401) { dropSession(); return; }
    if (error && error.name === "AbortError") { d.toast.show("同步超时，请重试"); return; }
    d.toast.show((error && error.message) || "同步服务暂不可用");
  }

  function storeMembers(roomId, list) {
    const next = Array.isArray(list) ? list.filter(m => m && typeof m === "object") : [];
    const sig = signature(next);
    const changed = sig !== state.membersSig[roomId];
    state.members[roomId] = next;
    state.membersSig[roomId] = sig;
    return changed;
  }

  /* 本地记录 id 必须等于服务端 roomId，两端才能用同一个键读写同一条行程 */
  function adopt(trip, roomId, shared) {
    const d = need();
    const next = Object.assign({}, trip, { id: roomId, shared: shared });
    d.aiStore.removeItinerary(trip.id);
    d.aiStore.addItinerary(next);
    state.sigs[roomId] = signature(pickPayload(next));
    if (d.tripCenter && typeof d.tripCenter.rekey === "function") d.tripCenter.rekey(trip.id, roomId);
    return next;
  }

  function applyRemote(roomId, remote) {
    const d = state.deps;
    const trip = d.aiStore.getItinerary(roomId);
    if (!trip) return;
    const payload = pickPayload(remote.payload);
    state.sigs[roomId] = signature(payload);
    d.aiStore.updateItinerary(roomId, Object.assign({}, payload, {
      shared: Object.assign({}, trip.shared, {
        roomId: roomId,
        revision: Number(remote.revision) || 0,
        syncedAt: Date.now(),
      }),
    }));
  }

  function detachLocal(roomId) {
    const d = state.deps;
    const trip = d.aiStore.getItinerary(roomId);
    clearTimeout(state.pushTimers[roomId]);
    delete state.pushTimers[roomId];
    delete state.sigs[roomId];
    delete state.members[roomId];
    delete state.membersSig[roomId];
    if (trip && trip.shared) d.aiStore.updateItinerary(roomId, { shared: null });
    d.toast.show("你已不在这个共享行程里，副本仍在本地");
    refresh(roomId);
  }

  function dropSession() {
    state.user = null;
    stopTimers();
    const d = state.deps;
    if (d) { d.toast.show("登录已过期，请重新登录"); refresh(); }
  }

  async function refreshMembers(roomId) {
    const d = need();
    try {
      const remote = await d.cloud.request("trips/" + encodeURIComponent(roomId));
      storeMembers(roomId, remote.members);
      const trip = d.aiStore.getItinerary(roomId);
      const me = (remote.members || []).find(m => m && m.id === (state.user || {}).id);
      if (trip && trip.shared && me && me.role !== trip.shared.role) {
        d.aiStore.updateItinerary(roomId, { shared: Object.assign({}, trip.shared, { role: me.role }) });
      }
      return remote;
    } catch (error) {
      if (error.status === 404) detachLocal(roomId);
      return null;
    }
  }

  /* 409：先拉云端再覆盖本地——绝不用本机数据硬盖云端 */
  async function pullLatest(roomId, text) {
    const d = state.deps;
    let remote;
    try { remote = await d.cloud.request("trips/" + encodeURIComponent(roomId)); }
    catch (error) { if (error.status === 404) detachLocal(roomId); else report(error); return; }
    storeMembers(roomId, remote.members);
    applyRemote(roomId, remote);
    refresh(roomId);
    d.toast.show(text);
  }

  /* 请求串行化：同一条行程同时只允许一个在飞，后来者排队而不是丢掉 */
  function releaseInFlight(roomId) {
    state.inflight[roomId] = false;
    const queued = state.queued[roomId];
    if (queued === undefined) return;
    delete state.queued[roomId];
    if (!state.user || state.sigs[roomId] === queued) return;
    setTimeout(() => {
      if (state.inflight[roomId]) { state.queued[roomId] = queued; return; }
      void push(roomId, queued);
    }, 60);
  }

  async function push(roomId, sig) {
    const d = state.deps;
    if (!d || !state.user) return;
    const trip = d.aiStore.getItinerary(roomId);
    if (!trip || !trip.shared || trip.shared.roomId !== roomId) return;
    const payload = pickPayload(trip);
    const nextSig = sig || signature(payload);
    if (state.sigs[roomId] === nextSig) return;
    if (state.inflight[roomId]) { state.queued[roomId] = nextSig; return; }
    state.inflight[roomId] = true;
    try {
      const result = await d.cloud.request("trips/" + encodeURIComponent(roomId), {
        revision: Number(trip.shared.revision) || 1,
        payload: payload,
      });
      state.sigs[roomId] = nextSig;
      const fresh = d.aiStore.getItinerary(roomId);
      if (fresh && fresh.shared) {
        d.aiStore.updateItinerary(roomId, {
          shared: Object.assign({}, fresh.shared, { revision: result.revision, syncedAt: Date.now() }),
        });
      }
    } catch (error) {
      if (error.status === 409) { await pullLatest(roomId, "同行刚改过，已同步到最新"); return; }
      if (error.status === 404) { detachLocal(roomId); return; }
      if (error.status === 401) { dropSession(); return; }
      /* 网络失败：静默；下一轮轮询会发现同版本内容不一致并补推 */
    } finally {
      releaseInFlight(roomId);
    }
  }

  async function syncOne(roomId) {
    const d = state.deps;
    if (!d || !state.user || state.inflight[roomId]) return;
    const trip = d.aiStore.getItinerary(roomId);
    if (!trip || !trip.shared || trip.shared.roomId !== roomId) return;
    state.inflight[roomId] = true;
    let remote;
    try {
      remote = await d.cloud.request("trips/" + encodeURIComponent(roomId));
    } catch (error) {
      if (error.status === 404) detachLocal(roomId);
      else if (error.status === 401) dropSession();
      return;
    } finally {
      releaseInFlight(roomId);
    }
    const membersChanged = storeMembers(roomId, remote.members);
    const localRevision = Number(trip.shared.revision) || 0;
    const remoteRevision = Number(remote.revision) || 0;
    if (remoteRevision > localRevision) {
      applyRemote(roomId, remote);
      d.toast.show("同行更新了行程");
      refresh(roomId);
      return;
    }
    const localSig = signature(pickPayload(trip));
    const remoteSig = signature(pickPayload(remote.payload));
    if (!state.sigs[roomId]) state.sigs[roomId] = localSig;
    if (localSig === remoteSig) {
      state.sigs[roomId] = localSig;
      if (membersChanged) refresh(roomId);
      return;
    }
    /* 同版本但内容不同：上一次推送没发出去，这里补一次 */
    if (remoteRevision === localRevision) void push(roomId, localSig);
    if (membersChanged) refresh(roomId);
  }

  function schedulePoll() {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
    if (!state.started || !state.user) return;
    state.pollTimer = setTimeout(() => {
      state.pollTimer = null;
      void pollOnce();
    }, POLL_MS);
  }

  async function pollOnce() {
    if (!state.deps || !state.user) return;
    if (state.polling) { schedulePoll(); return; }
    state.polling = true;
    try {
      for (const trip of sharedTrips()) {
        if (!state.user) break;
        await syncOne(trip.shared.roomId);
      }
    } finally {
      state.polling = false;
      schedulePoll();
    }
  }

  function stopTimers() {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
    Object.keys(state.pushTimers).forEach(key => clearTimeout(state.pushTimers[key]));
    state.pushTimers = {};
    state.queued = {};
  }

  /* 登录态由 CloudSync 自己维护（登录成功后只改内存状态），这里轻量跟随它 */
  function syncUser() {
    if (!state.deps) return;
    const next = userOf();
    const previous = state.user;
    state.user = next;
    if (next && !previous) {
      state.sigs = {};
      if (state.pendingCode) {
        const code = state.pendingCode;
        state.pendingCode = "";
        void api.join(code);
      }
      void pollOnce();
      refresh();
      return;
    }
    if (!next && previous) {
      stopTimers();
      refresh();
    }
  }

  function onSaved() {
    if (!state.deps || !state.user) return;
    sharedTrips().forEach(trip => {
      const roomId = trip.shared.roomId;
      const sig = signature(pickPayload(trip));
      if (state.sigs[roomId] === sig) return;
      clearTimeout(state.pushTimers[roomId]);
      state.pushTimers[roomId] = setTimeout(() => {
        delete state.pushTimers[roomId];
        void push(roomId, sig);
      }, PUSH_MS);
    });
  }

  async function createRoom(trip) {
    const d = need();
    const created = await d.cloud.request("trips/create", { payload: pickPayload(trip) });
    adopt(trip, created.id, { roomId: created.id, role: "owner", revision: created.revision, syncedAt: Date.now() });
    refresh(created.id);
    return created.id;
  }

  async function showInvite(code) {
    const d = need();
    const link = location.origin + location.pathname + "#join=" + code;
    const picked = await d.sheet.list({
      title: "邀请码 " + code,
      options: [
        { value: "copy", label: "复制邀请链接", sub: link },
        { value: "done", label: "完成", sub: "把码或链接发给同行的人，24 小时内有效" },
      ],
    });
    if (picked !== "copy") return;
    const mode = await d.tripCenter.copyText(link, "邀请同行", "复制邀请链接");
    if (mode === "clipboard" || mode === "textarea") d.toast.show("邀请链接已复制，发给同行的人即可加入");
    else if (mode === "sheet") d.toast.show("长按上面的文字复制");
    else if (mode === "failed") d.toast.show("复制没成功，稍后再试");
  }

  function membersText(roomId) {
    const list = state.members[roomId];
    if (!Array.isArray(list) || !list.length) return "";
    const owner = list.find(m => m && m.role === "owner");
    const editors = list.filter(m => m && m.role !== "owner");
    return (owner ? [owner] : []).concat(editors).map(m => m.name).filter(Boolean).join("、");
  }

  function clearJoinHash() {
    if (String(location.hash || "").indexOf("#join=") === 0) {
      history.replaceState(null, "", location.pathname + location.search);
    }
  }

  const api = {
    init(deps) {
      const required = ["aiStore", "cloud", "sheet", "toast", "tripCenter"];
      const missing = required.filter(key => !deps || !deps[key]);
      if (missing.length) throw new Error("SharedTrip.init missing: " + missing.join(", "));
      state.deps = deps;
    },

    start() {
      if (state.started || !state.deps) return;
      state.started = true;
      document.addEventListener("guikesong:datasaved", onSaved);
      state.watchTimer = setInterval(syncUser, USER_WATCH_MS);
      syncUser();
      const hash = String(location.hash || "");
      if (hash.indexOf("#join=") === 0) void this.join(hash.slice("#join=".length));
    },


    /* 分享区里的共享区块：未共享给邀请入口，已共享给成员行与 owner/editor 各自的动作 */
    blockHtml(trip) {
      if (!trip) return "";
      const id = esc(trip.id);
      const shared = trip.shared && trip.shared.roomId ? trip.shared : null;
      if (!shared) {
        return `<div class="trip-shared">
          <p class="trip-shared-hint">邀请同行后，两边改的行程会实时同步。</p>
          <div class="trip-shared-actions"><button type="button" class="trip-shared-btn" onclick="SharedTrip.invite('${id}')">邀请同行</button></div>
        </div>`;
      }
      const online = !!state.user;
      const names = membersText(shared.roomId);
      const line = names ? "同行：" + esc(names) : "同行：已共享";
      const controls = online
        ? `<div class="trip-shared-actions">
            <button type="button" class="trip-shared-btn" onclick="SharedTrip.invite('${id}')">再邀请一位</button>
            ${shared.role === "owner"
              ? `<button type="button" class="trip-shared-btn" onclick="SharedTrip.manage('${id}')">管理成员</button>`
              : `<button type="button" class="trip-shared-btn" onclick="SharedTrip.leave('${id}')">退出共享</button>`}
          </div>`
        : "";
      const hint = online
        ? "改动会自动同步给同行的人 · 版本 " + (Number(shared.revision) || 0)
        : "已离线共享 · 登录后继续同步";
      return `<div class="trip-shared">
        <p class="trip-shared-members">${line}</p>
        <p class="trip-shared-hint">${esc(hint)}</p>
        ${controls}
      </div>`;
    },

    async invite(tripId) {
      const d = need();
      const trip = d.aiStore.getItinerary(tripId);
      if (!trip) { d.toast.show("行程找不到了"); return null; }
      const user = await ensureUser(800);
      if (!user) {
        d.toast.show("先登录账号，才能邀请同行");
        d.cloud.open();
        return null;
      }
      let roomId = trip.shared && trip.shared.roomId ? trip.shared.roomId : "";
      if (!roomId) {
        try { roomId = await createRoom(trip); }
        catch (error) { report(error); return null; }
      }
      let invite;
      try { invite = await d.cloud.request("trips/" + encodeURIComponent(roomId) + "/invite", {}); }
      catch (error) { report(error); return null; }
      await refreshMembers(roomId);
      refresh(roomId);
      void showInvite(invite.code);
      return invite.code;
    },

    async manage(tripId) {
      const d = need();
      const trip = d.aiStore.getItinerary(tripId);
      if (!trip || !trip.shared) return;
      const roomId = trip.shared.roomId;
      const members = state.members[roomId] || [];
      const others = members.filter(m => m && m.role !== "owner");
      if (!others.length) { d.toast.show("现在只有你自己，先邀请一位同行"); return; }
      const picked = await d.sheet.list({
        title: "管理成员",
        options: others.map(m => ({ value: m.id, label: m.name, sub: "同行" })),
      });
      if (!picked) return;
      const target = others.find(m => m.id === picked);
      const ok = await d.sheet.confirm(
        `把「${target ? target.name : "这位同行"}」移出共享行程？对方会失去访问，本机副本仍在。`,
        "移出", true);
      if (!ok) return;
      try { await d.cloud.request("trips/" + encodeURIComponent(roomId) + "/remove", { uid: picked }); }
      catch (error) { report(error); return; }
      await refreshMembers(roomId);
      d.toast.show("已移出这位同行");
      refresh(roomId);
    },

    async leave(tripId) {
      const d = need();
      const trip = d.aiStore.getItinerary(tripId);
      if (!trip || !trip.shared) return false;
      const roomId = trip.shared.roomId;
      const ok = await d.sheet.confirm("退出这个共享行程？本机副本会保留，但不再和同行同步。", "退出共享");
      if (!ok) return false;
      try { await d.cloud.request("trips/" + encodeURIComponent(roomId) + "/leave", {}); }
      catch (error) { report(error); return false; }
      clearTimeout(state.pushTimers[roomId]);
      delete state.pushTimers[roomId];
      delete state.sigs[roomId];
      d.aiStore.updateItinerary(trip.id, { shared: null });
      d.toast.show("已退出共享行程");
      refresh(trip.id);
      return true;
    },

    /* 邀请码：#join= 打开页面时自动调用；未登录先引导登录，登录后由 syncUser 重试 */
    async join(code) {
      const d = need();
      const text = String(code == null ? "" : code).trim().toUpperCase();
      if (!CODE_RE.test(text)) {
        clearJoinHash();
        d.toast.show("邀请码无效或已过期");
        return null;
      }
      const user = await ensureUser();
      if (!user) {
        state.pendingCode = text;
        d.toast.show("先登录账号，才能加入共享行程");
        d.cloud.open();
        return null;
      }
      state.pendingCode = "";
      let remote;
      try { remote = await d.cloud.request("trips/join", { code: text }); }
      catch (error) {
        clearJoinHash();
        if (error.status === 404) d.toast.show("邀请码无效或已过期");
        else report(error);
        return null;
      }
      clearJoinHash();
      const existing = d.aiStore.getItinerary(remote.id);
      const shared = {
        roomId: remote.id,
        role: (existing && existing.shared && existing.shared.role) || "editor",
        revision: remote.revision,
        syncedAt: Date.now(),
      };
      let record;
      if (existing) {
        record = d.aiStore.updateItinerary(remote.id, Object.assign({}, pickPayload(remote.payload), { shared: shared }));
      } else {
        record = d.aiStore.addItinerary(Object.assign({}, pickPayload(remote.payload), {
          id: remote.id,
          createdAt: Date.now(),
          shared: shared,
        }));
      }
      if (!record) return null;
      state.sigs[remote.id] = signature(pickPayload(record));
      await refreshMembers(remote.id);
      d.toast.show("已加入共享行程");
      d.tripCenter.open(record.id);
      return record;
    },


    /* 只读的健康快照：验收脚本用它判断轮询是否还在跑 */
    health() {
      return {
        started: state.started,
        polling: state.polling,
        user: !!state.user,
        timer: !!state.pollTimer,
        watch: !!state.watchTimer,
        inflight: Object.keys(state.inflight),
      };
    },

    members(roomId) {
      return Array.isArray(state.members[roomId]) ? state.members[roomId].slice() : [];
    },
  };

  window.SharedTrip = api;

  function boot() {
    if (state.deps) return;
    if (!window.AIStore || !window.CloudSync || !window.TripCenter) return;
    api.init({
      aiStore: window.AIStore,
      cloud: window.CloudSync,
      sheet: Sheet,
      toast: Toast,
      tripCenter: window.TripCenter,
    });
    api.start();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
/* 账号与跨设备同步：登录后自动同步行程、讲解与非私密贴纸。
   上传由 Store 保存事件触发（3s debounce）；云端版本冲突时绝不静默覆盖，
   方向由用户在 Sheet 里选择。 */
(function () {
  "use strict";

  const MAX_BYTES = 32 * 1024 * 1024;
  const AI_MAX_BYTES = 2 * 1024 * 1024;
  const STICKER_KEYS = ["id", "title", "note", "message", "province", "city", "place", "style", "cutout", "placed", "page", "x", "y", "rot", "scale", "favorite", "takenAt", "date", "muted", "persons", "frame", "photo", "video", "frames", "privateOnly", "text"];
  const LOOPBACK = ["localhost", "127.0.0.1", "::1", "[::1]"];

  /* ai 快照禁止任何 data: 媒体串（服务端会整体拒绝），这里递归剔除以保证可上传 */
  function stripMedia(value) {
    if (Array.isArray(value)) return value.map(stripMedia).filter(item => item !== undefined);
    if (value && typeof value === "object") {
      const out = {};
      Object.keys(value).forEach(key => {
        const next = stripMedia(value[key]);
        if (next !== undefined) out[key] = next;
      });
      return out;
    }
    if (typeof value === "string" && /^data:/.test(value)) return undefined;
    return value;
  }

  window.CloudSync = {
    store: null,
    aiStore: null,
    sheet: null,
    toast: null,
    state: { user: null, revision: 0, syncedAt: 0, lastSig: "", auto: true, ready: false },
    KEY: "guikesong_sync_v2",
    _timer: null,
    _uploading: false,
    _queued: false,
    _conflictOpen: false,
    _suppressAuto: 0,
    _started: false,

    init(deps) {
      this.store = deps.store;
      this.aiStore = deps.aiStore;
      this.sheet = deps.sheet;
      this.toast = deps.toast;
    },

    start() {
      if (this._started || !this.store) return;
      this._started = true;
      document.addEventListener("guikesong:datasaved", () => this._schedule());
      void this.resume();
    },

    async request(path, data) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      try {
        const response = await fetch("/api/sync/" + path, {
          method: data === undefined ? "GET" : "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-Guikesong-Sync": "1" },
          body: data === undefined ? undefined : JSON.stringify(data),
          signal: controller.signal,
        });
        let result = {};
        try { result = await response.json(); } catch (error) { result = {}; }
        if (!response.ok || !result.ok) {
          const failure = new Error(result.error || "同步服务暂不可用");
          failure.status = response.status;
          throw failure;
        }
        return result;
      } finally { clearTimeout(timer); }
    },

    _stickerSnapshot() {
      const stickers = (this.store.data.stickers || []).filter(s => s && !s.privateOnly && !s.builtin);
      return stickers.map(s => Object.fromEntries(STICKER_KEYS.filter(k => s[k] !== undefined).map(k => [k, s[k]])));
    },

    _aiSnapshot() {
      return {
        guides: stripMedia(this.aiStore ? this.aiStore.listGuides() : []),
        itineraries: stripMedia(this.aiStore ? this.aiStore.listItineraries() : []),
      };
    },

    _composeSnapshot() {
      const snapshot = { format: 2, stickers: this._stickerSnapshot(), ai: this._aiSnapshot() };
      if (new Blob([JSON.stringify(snapshot.ai)]).size > AI_MAX_BYTES) throw new Error("行程数据过大，请先清理过长的讲解记录");
      if (new Blob([JSON.stringify(snapshot)]).size > MAX_BYTES) throw new Error("同步数据超过32MiB，请先使用本地备份");
      return snapshot;
    },

    async makeSnapshot() {
      await this.store.hydrate();
      return this._composeSnapshot();
    },

    /* 内容签名：JSON 全文 FNV-1a + 长度，用来判断「本机是否还有没上传的改动」 */
    _sig(snapshot) {
      const text = JSON.stringify(snapshot);
      let hash = 0x811c9dc5;
      for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = (hash * 0x01000193) >>> 0; }
      return hash.toString(36) + ":" + text.length;
    },

    _hasLocal() {
      const stickers = (this.store.data.stickers || []).filter(s => s && !s.builtin);
      if (stickers.length) return true;
      if (!this.aiStore) return false;
      try { return this.aiStore.listGuides().length > 0 || this.aiStore.listItineraries().length > 0; } catch (error) { return false; }
    },

    _isDirty() {
      try { return this._sig(this._composeSnapshot()) !== this.state.lastSig; } catch (error) { return false; }
    },

    _counts(snapshot) {
      if (!snapshot) return { stickers: 0, guides: 0, itineraries: 0 };
      const ai = snapshot.ai || {};
      return {
        stickers: Array.isArray(snapshot.stickers) ? snapshot.stickers.length : 0,
        guides: Array.isArray(ai.guides) ? ai.guides.length : 0,
        itineraries: Array.isArray(ai.itineraries) ? ai.itineraries.length : 0,
      };
    },

    _persist() {
      try {
        localStorage.setItem(this.KEY, JSON.stringify({
          user: this.state.user,
          revision: this.state.revision,
          syncedAt: this.state.syncedAt,
          lastSig: this.state.lastSig,
        }));
      } catch (error) { /* 本地状态写不进去不影响本次同步 */ }
    },

    _read() {
      try { return JSON.parse(localStorage.getItem(this.KEY) || "null"); } catch (error) { return null; }
    },

    _forget() {
      clearTimeout(this._timer);
      this._timer = null;
      this.state.user = null;
      this.state.revision = 0;
      this.state.syncedAt = 0;
      this.state.lastSig = "";
      try { localStorage.removeItem(this.KEY); } catch (error) { /* 忽略 */ }
    },

    lanWarning() {
      return LOOPBACK.includes(location.hostname) ? "" : "当前通过局域网访问，未启用 HTTPS，仅建议在可信网络使用";
    },

    _timeText(ts) {
      const d = new Date(ts);
      const pad = n => String(n).padStart(2, "0");
      return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    },

    settingText() {
      if (!this.state.user) return { title: "账号与同步", value: "登录后可跨设备同步行程与讲解" };
      if (!this.state.syncedAt) return { title: "账号与同步", value: "已登录 · 等待首次同步" };
      return { title: "账号与同步", value: `已同步 · 最近 ${this._timeText(this.state.syncedAt)}` };
    },

    _render() {
      const el = document.getElementById("st-sync-v");
      if (el) el.textContent = this.settingText().value;
    },

    /* Store 每次落盘都会派发 datasaved；这里吞掉「云端数据刚写回本机」的一次事件 */
    _schedule() {
      if (this._suppressAuto > 0) { this._suppressAuto--; return; }
      if (!this._started || !this.state.user || !this.state.auto) return;
      clearTimeout(this._timer);
      this._timer = setTimeout(() => { this._timer = null; void this._push(); }, 3000);
    },

    async _sendSnapshot(options) {
      const opts = options || {};
      if (!this.state.user) return { status: "offline" };
      if (this._uploading) { this._queued = true; return { status: "busy" }; }
      this._uploading = true;
      try {
        let snapshot;
        try { snapshot = opts.snapshot || await this.makeSnapshot(); }
        catch (error) { this.toast.show(error.message); return { status: "error" }; }
        const sig = this._sig(snapshot);
        if (!opts.force && sig === this.state.lastSig) return { status: "same" };
        const revision = opts.revision !== undefined ? opts.revision : this.state.revision;
        const result = await this.request("snapshot", { revision, snapshot });
        this.state.revision = result.revision;
        this.state.syncedAt = result.updated ? result.updated * 1000 : Date.now();
        this.state.lastSig = sig;
        this._persist();
        this._render();
        return { status: "ok", revision: result.revision };
      } catch (error) {
        if (error.status === 409) return { status: "conflict" };
        if (error.status === 401) {
          this._forget();
          this._render();
          this.toast.show("登录已过期，请重新登录");
          return { status: "auth" };
        }
        console.warn("[sync] 上传失败", error);
        return { status: "error" };
      } finally {
        this._uploading = false;
        if (this._queued) { this._queued = false; this._schedule(); }
      }
    },

    async _push() {
      const result = await this._sendSnapshot();
      if (result.status === "conflict") await this._resolveConflict();
      return result;
    },

    async _resolveConflict() {
      if (this._conflictOpen) return;
      this._conflictOpen = true;
      try {
        const overwrite = await this.sheet.confirm("另一台设备已更新云端数据，用这台设备的数据覆盖云端？", "用本机覆盖");
        let remote;
        try { remote = await this.request("snapshot"); }
        catch (error) { this._report(error); return; }
        if (overwrite) {
          const result = await this._sendSnapshot({ force: true, revision: remote.revision });
          if (result.status === "ok") this.toast.show("已用本机数据覆盖云端");
          else if (result.status === "conflict") this.toast.show("云端仍在更新，请稍后再试");
          return;
        }
        if (!remote.snapshot) { this.toast.show("云端快照已被删除，可点「立即同步」重新上传"); return; }
        const pull = await this.sheet.confirm("用云端的最新数据覆盖本机？", "用云端覆盖");
        if (pull) { await this._applyRemote(remote); this.toast.show("已用云端数据覆盖本机"); return; }
        this.toast.show("已保持现状，可稍后手动同步");
      } finally { this._conflictOpen = false; }
    },

    /* 云端数据写回本机：贴纸只增不覆盖（私密/本机媒体优先），AI 记录按 mode 合并或整体替换 */
    async applySnapshot(snapshot, options) {
      const mode = options && options.mode === "replace" ? "replace" : "merge";
      if (!snapshot || (snapshot.format !== 1 && snapshot.format !== 2) || !Array.isArray(snapshot.stickers)) throw new Error("云端快照无效");
      const occupied = new Set([...this.store.data.stickers, ...(this.store.data.trash || [])].map(s => s.id));
      const additions = snapshot.stickers.filter(s => s && !occupied.has(s.id));
      const records = additions.map(s => structuredClone(s));
      if (records.length) {
        await MediaDB.putMany(records);
        const current = new Set([...this.store.data.stickers, ...(this.store.data.trash || [])].map(s => s.id));
        this.store.data.stickers.push(...records.filter(s => !current.has(s.id)));
      }
      if (snapshot.format === 2 && snapshot.ai) {
        this._applyAi("guides", snapshot.ai.guides, mode);
        this._applyAi("itineraries", snapshot.ai.itineraries, mode);
      }
      this._suppressAuto++;
      this.store.saveNow();
      Home.render();
      return { added: records.length, skipped: snapshot.stickers.length - records.length };
    },

    _applyAi(key, incoming, mode) {
      if (!Array.isArray(incoming)) return;
      const current = Array.isArray(this.store.data[key]) ? this.store.data[key] : [];
      if (mode === "replace") {
        this.store.data[key] = incoming.filter(rec => rec && typeof rec === "object").map(rec => structuredClone(rec));
        return;
      }
      const byId = new Map(current.filter(rec => rec && rec.id).map(rec => [rec.id, rec]));
      incoming.forEach(rec => {
        if (!rec || typeof rec !== "object") return;
        if (rec.id && byId.has(rec.id)) { Object.assign(byId.get(rec.id), structuredClone(rec)); return; }
        const copy = structuredClone(rec);
        if (!copy.id) return;
        current.push(copy);
        byId.set(copy.id, copy);
      });
    },

    async mergeSnapshot(snapshot) {
      return this.applySnapshot(snapshot, { mode: "merge" });
    },

    async _applyRemote(remote) {
      if (!remote || !remote.snapshot) return false;
      await this.applySnapshot(remote.snapshot, { mode: "replace" });
      this.state.revision = remote.revision;
      this.state.syncedAt = remote.updated ? remote.updated * 1000 : Date.now();
      this.state.lastSig = this._sig(this._composeSnapshot());
      this._persist();
      this._render();
      return true;
    },

    async _firstSync(remote) {
      if (!this._hasLocal()) {
        await this._applyRemote(remote);
        this.toast.show("已同步云端数据");
        return;
      }
      const choice = await this.sheet.list({
        title: "这个账号在云端已有数据",
        options: [
          { value: "cloud", label: "用云端覆盖本机", sub: "本机同名行程与讲解会被云端替换，私密贴纸保留" },
          { value: "local", label: "用本机覆盖云端", sub: "把本机现有的行程与讲解上传到账号" },
          { value: "later", label: "先不动", sub: "之后可在「账号与同步」里手动处理" },
        ],
      });
      if (choice === "cloud") { await this._applyRemote(remote); this.toast.show("已用云端数据覆盖本机"); }
      else if (choice === "local") {
        const result = await this._sendSnapshot({ force: true, revision: remote.revision });
        if (result.status === "ok") this.toast.show("已用本机数据覆盖云端");
        else if (result.status === "conflict") await this._resolveConflict();
      }
    },

    async resume() {
      if (!this.store) return;
      let session;
      try { session = await this.request("session"); }
      catch (error) {
        if (error.status === 401) { this._forget(); this._render(); return; }
        console.warn("[sync] 会话检查失败", error);
        return;
      }
      const saved = this._read();
      const same = !!(saved && saved.user && saved.user.id === session.user.id);
      this.state.user = session.user;
      this.state.revision = same ? Number(saved.revision) || 0 : 0;
      this.state.syncedAt = same ? Number(saved.syncedAt) || 0 : 0;
      this.state.lastSig = same ? String(saved.lastSig || "") : "";
      this._render();
      let remote;
      try { remote = await this.request("snapshot"); }
      catch (error) { this._report(error); return; }
      if (!remote.snapshot) {
        if (this._hasLocal()) await this._sendSnapshot({ force: true, revision: remote.revision });
        else { this.state.revision = remote.revision; this._persist(); this._render(); }
        return;
      }
      if (!same) { await this._firstSync(remote); return; }
      if (remote.revision > this.state.revision) {
        if (this._isDirty()) await this._resolveConflict();
        else await this._applyRemote(remote);
        return;
      }
      if (this._isDirty()) await this._push();
      this._render();
    },

    async syncNow() {
      if (!this.state.user) return false;
      let remote;
      try { remote = await this.request("snapshot"); }
      catch (error) { this._report(error); return false; }
      if (!remote.snapshot) {
        const result = await this._sendSnapshot({ force: this._hasLocal(), revision: remote.revision });
        if (result.status === "ok") this.toast.show("已同步到云端");
        else if (result.status === "same") this.toast.show("已是最新");
        return result.status === "ok";
      }
      if (remote.revision > this.state.revision) {
        if (this._isDirty()) { await this._resolveConflict(); return true; }
        await this._applyRemote(remote);
        this.toast.show("已同步云端最新数据");
        return true;
      }
      const result = await this._push();
      if (result.status === "same") this.toast.show("已是最新");
      else if (result.status === "ok") this.toast.show("已同步");
      return result.status === "ok" || result.status === "same";
    },

    async _loginFlow() {
      const action = await this.sheet.list({
        title: this.lanWarning() ? "账号与同步（局域网访问）" : "账号与同步",
        options: [
          { value: "login", label: "登录已有账号", sub: "在其它设备上创建过账号" },
          { value: "register", label: "创建账号", sub: "用同一个账号在多台设备间同步行程与讲解" },
        ],
      });
      if (!action) return;
      const name = await this.sheet.input({ title: "账号名称", placeholder: "3–32位字母、数字或下划线" });
      if (name === null) return;
      const password = await this.sheet.input({ title: "密码（10–128位）", password: true });
      if (password === null) return;
      if (action === "register") {
        const again = await this.sheet.input({ title: "再次输入密码", password: true });
        if (again === null) return;
        if (again !== password) { this.toast.show("两次密码不一致"); return; }
      }
      let session;
      try { session = await this.request(action, { name: String(name).trim(), password }); }
      catch (error) { this.toast.show(error.message); return; }
      this.state.user = session.user;
      this.state.revision = 0;
      this.state.syncedAt = 0;
      this.state.lastSig = "";
      this._persist();
      this._render();
      this.toast.show("已登录，正在同步");
      let remote;
      try { remote = await this.request("snapshot"); }
      catch (error) { this._report(error); return; }
      if (!remote.snapshot) {
        if (this._hasLocal()) await this._sendSnapshot({ force: true, revision: remote.revision });
        else { this.state.revision = remote.revision; this._persist(); }
        this._render();
        return;
      }
      await this._firstSync(remote);
    },

    async _restoreFlow() {
      let remote;
      try { remote = await this.request("snapshot"); }
      catch (error) { this._report(error); return; }
      const counts = this._counts(remote.snapshot);
      const choice = await this.sheet.list({
        title: remote.snapshot ? "云端数据" : "云端还没有数据",
        options: [
          { value: "pull", label: "用云端覆盖本机", sub: `${counts.itineraries} 条行程 · ${counts.guides} 条讲解 · ${counts.stickers} 张贴纸` },
          { value: "delete", label: "删除云端快照", sub: "只删除云端副本，不影响本机手账" },
        ],
      });
      if (choice === "pull") {
        if (!remote.snapshot) { this.toast.show("云端还没有数据"); return; }
        if (!await this.sheet.confirm("用云端数据覆盖本机？本机同名行程与讲解会被云端替换，私密贴纸保留。", "用云端覆盖")) return;
        await this._applyRemote(remote);
        this.toast.show("已用云端数据覆盖本机");
      } else if (choice === "delete") {
        if (!await this.sheet.confirm("只删除当前账号的云端快照，不影响本机手账。此操作不可撤销。", "删除云端快照", true)) return;
        try {
          const result = await this.request("snapshot", { revision: remote.revision, snapshot: null });
          this.state.revision = result.revision;
          this._persist();
          this._render();
          this.toast.show("云端快照已删除");
        } catch (error) { this._report(error); }
      }
    },

    async _logout() {
      try { await this.request("logout", {}); }
      catch (error) { if (error.status !== 401) { this._report(error); return; } }
      this._forget();
      this._render();
      this.toast.show("已退出，本机数据仍保留");
    },

    _report(error) {
      if (error && error.status === 401) {
        this._forget();
        this._render();
        this.toast.show("登录已过期，请重新登录");
        return;
      }
      if (error && error.name === "AbortError") { this.toast.show("同步超时，请重试"); return; }
      if (error && error.message) { this.toast.show(error.message); return; }
      this.toast.show("同步服务暂不可用");
    },

    async open() {
      if (!this.store) return;
      this._render();
      let session = null;
      try { session = await this.request("session"); }
      catch (error) {
        if (error.status !== 401) { this._report(error); return; }
      }
      if (!session) { await this._loginFlow(); return; }
      this.state.user = session.user;
      this._render();
      let remote = null;
      try { remote = await this.request("snapshot"); } catch (error) { remote = null; }
      const rev = remote ? remote.revision : this.state.revision;
      const updated = remote && remote.updated ? this._timeText(remote.updated * 1000) : "尚未同步";
      const action = await this.sheet.list({
        title: this.lanWarning() ? `账号：${session.user.name}（局域网访问）` : `账号：${session.user.name}`,
        options: [
          { value: "sync", label: "立即同步", sub: `云端版本 ${rev} · ${updated}` },
          { value: "restore", label: "从云端恢复", sub: "查看云端数据，或删除云端快照" },
          { value: "logout", label: "退出登录", sub: "本机数据保留，云端快照不删除" },
        ],
      });
      if (action === "sync") await this.syncNow();
      else if (action === "restore") await this._restoreFlow();
      else if (action === "logout") await this._logout();
    },
  };
})();
/* AI 私人讲解员：拍照/相册识图 → 史实与传说分区讲解 → 朗读 / 追问 / 贴进手账 */
(() => {
  "use strict";

  const TEXT = {
    title: "AI 私人讲解员",
    empty: "在拍照页拍一张，或从相册选一张",
    pick: "选一张照片",
    change: "换一张",
    speak: "朗读",
    stop: "停止朗读",
    pin: "贴进手账",
    askPlaceholder: "再问问这位导游…",
    askSend: "发送",
    retry: "重试",
    demo: "看演示数据",
    demoFailed: "演示数据没加载出来",
    loading: "导游正在看这一景…",
    noFacts: "这一段还没有把握得住的史实，先听听当地人的说法。",
    noLegends: "这一段暂时没有流传下来的传说。",
    unknownPlace: "地点待确认",
    unknownTitle: "未识别的旅途一景",
    confLabel: "识别置信度",
    lowConf: "识别可能不准",
    correct: "改成我认识的地点",
    correctPlaceholder: "输入地点名，如 河坊街",
    corrected: "已按你的更正显示",
    rerunning: "正在按你的更正重新识别…",
    rerunFailed: "重新讲解失败，已保留你的地点更正",
    correctFailed: "更正没保存上，请再试一次",
    unverified: "来源待核实",
    noPending: "先拍一张，再让导游讲讲",
    noText: "这一版还没有可朗读的文字",
    noSpeech: "当前设备不支持朗读",
    pinned: "已贴进手账",
    pinFailed: "贴进手账失败，请稍后再试",
    fileFailed: "这张照片读不出来，换一张试试",
    placeAsk: "不用拍照，先听讲",
    placeAskTitle: "想先听哪个地点",
    placeAskPlaceholder: "输入地点名，比如 苏堤",
    placeLoading: "导游正在翻这个地点的资料…",
    placeConf: "资料把握度",
    placeNote: "行前预习 · 到现场拍一张，导游会结合实景再讲一遍",
    shoot: "到现场拍一张",
    nearby: "看看周围",
    nearbyHint: "抬眼看看周围有什么",
    placeUnknown: "这个地点我还不熟，换个说法，或者到现场拍一张",
    /* 按你来讲：语言 / 侧重 / 详略 */
    tuneLang: "讲解语言",
    tuneFocus: "侧重",
    tuneDepth: "详略",
    tuneAuto: "自动",
    tuneFocusAutoSub: "按这个地点最值得讲的来",
    tuneDefaultSub: "默认篇幅",
    tuneBriefSub: "只讲最要紧的",
    tuneFullSub: "年代、人物和细节都讲",
    retuning: "正在按这个讲法重新讲…",
    retuneFailed: "换一种讲法没成功，已保留原来的讲解",
    /* 追问 */
    ideasLabel: "你可以接着问",
    /* 紧跟正文的小标题：讲解换成别的语言时由 GUIDE_WORDS 接管 */
    facts: "史实",
    legends: "传说",
    /* 语音提问 */
    mic: "语音提问",
    micOn: "正在听，点一下结束",
    noVoice: "当前浏览器不支持语音提问，直接打字就好",
    voiceNone: "没听清，再说一次或直接打字",
    voiceDenied: "麦克风没有权限，请在浏览器地址栏里允许麦克风"
  };

  const VERSION_LABEL = { child: "儿童版", pro: "专业版", story: "故事版" };
  const VERSION_ORDER = ["child", "pro", "story"];
  /* 朗读与语音提问认的语言代码：讲解语言 → 浏览器用的写法 */
  const SPEECH_LANG = { zh: "zh-CN", en: "en-US", ja: "ja-JP", ko: "ko-KR" };
  const PROFILE_KEY = /^[a-z]{0,8}$/;
  /* 讲解换成别的语言时，紧跟正文的小标题与空状态也跟着换；界面其余部分（按钮、提示）仍是中文 */
  const GUIDE_WORDS = {
    en: {
      facts: "Facts", legends: "Legends",
      noFacts: "No verified facts have been recorded for this spot yet.",
      noLegends: "No legend has been recorded for this spot.",
      ideasLabel: "You may also ask", askPlaceholder: "Ask the guide…", unverified: "Source unverified"
    },
    ja: {
      facts: "史実", legends: "伝説",
      noFacts: "確実な史実はまだ記録されていません。",
      noLegends: "この場所に伝わる伝説はまだ記録されていません。",
      ideasLabel: "こんなことも聞けます", askPlaceholder: "ガイドに聞いてみる…", unverified: "出典未確認"
    },
    ko: {
      facts: "사실", legends: "전설",
      noFacts: "확인된 사실이 아직 기록되지 않았습니다.",
      noLegends: "이곳에 전해지는 전설이 아직 기록되지 않았습니다.",
      ideasLabel: "이것도 물어보세요", askPlaceholder: "가이드에게 물어보기…", unverified: "출처 미확인"
    }
  };
  const MAX_SIDE = 1280;
  const JPEG_QUALITY = 0.82;
  const REQUEST_TIMEOUT = 300000;
  const HISTORY_KEEP = 6;
  /* Live 多帧：最多带几张抽帧给模型、压到多长的边（帧只用来"看清楚过程"，不必高清） */
  const FRAME_MAX = 3;
  const FRAME_SIDE = 640;

  const ERROR_TEXT = {
    ai_not_configured: "AI 导游暂未开通，当前无法生成讲解",
    rate_limited: "请求太频繁，请一分钟后再试",
    payload_too_large: "照片太大，换一张小一点的",
    ai_timeout: "讲解超时，请重试",
    ai_place_unknown: TEXT.placeUnknown,
    flyai_unavailable: "飞猪数据暂时不可用，请稍后重试"
  };
  const ERROR_FALLBACK = "讲解暂时没接上，请稍后再试";
  const DISCLAIMER = "AI 生成内容，出行前请核实；来源为模型标注，未逐条核验。";
  const EMPTY_CONFIG_NOTE = "AI 导游需要服务端开通模型后才能生成讲解。";

  const REQUIRED_DEPS = ["store", "aiStore", "toast", "iconify", "escapeHtml", "app", "sheet"];
  const LOW_CONFIDENCE = 0.7;
  let deps = null;

  function plain(text) {
    return deps.escapeHtml(text == null ? "" : String(text));
  }

  /* 两点距离（米）：边走边讲用它判断“是不是走出了一段路” */
  function distance(a, b) {
    const R = 6371000;
    const rad = d => d * Math.PI / 180;
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const s = Math.sin(dLat / 2) * Math.sin(dLat / 2)
      + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function errorOf(status, data) {
    const code = data && data.error && data.error.code;
    const err = new Error(code || "unknown");
    err.code = code || (status === 413 ? "payload_too_large"
      : status === 429 ? "rate_limited"
        : status === 504 ? "ai_timeout" : "unknown");
    return err;
  }

  /* 讲解口径的可选项（语言 / 侧重 / 详略）只从 /api/ai/health 取；旧版服务端没有就不显示 */
  function profileOptions() {
    const health = window.AI_HEALTH;
    const options = health && health.guideProfile;
    if (!options || !Array.isArray(options.langs) || !Array.isArray(options.focus) || !Array.isArray(options.depth)) return null;
    return options;
  }

  /* 浏览器自带的语音识别（Edge / Chrome 有，别的浏览器多半没有）；没有就不显示麦克风 */
  function voiceInput() {
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }

  const Guide = {
    _deps: null,

    /* 依赖由 App.boot() 注入；模块内不再读 Store / Toast / Iconify / escapeHtml 全局 */
    init(next) {
      const missing = REQUIRED_DEPS.filter(key => !next || !next[key]);
      if (missing.length) throw new Error("Guide.init missing: " + missing.join(", "));
      this._deps = next;
      deps = next;
    },

    _d() {
      if (!this._deps) throw new Error("Guide not initialized");
      return this._deps;
    },

    state: {
      phase: "empty",
      guide: null,
      version: "pro",
      followups: [],
      error: "",
      stickerId: "",
      image: "",
      city: "",
      place: "",
      requestId: "",
      guideRecordId: "",
      correctTargetId: "",
      rerunning: false,
      demoAt: "",
      mode: "photo",   /* photo = 拍照识图；place = 按地点名讲解（无图） */
      province: "",
      /* 这段讲解按什么口径讲：语言 / 侧重 / 详略（以服务端返回的为准） */
      lang: "zh",
      focus: "",
      depth: "",
      /* 边走边讲：定位移动 120 米就自动讲下一处 */
      live: false
    },

    _runCtrl: null,
    _asking: false,
    _speaking: false,
    _rec: null,           /* 正在进行的语音识别 */
    _watch: null,         /* 边走边讲的地理位置监听 */
    _lastLiveAt: null,
    _lastLiveName: "",
    _rerunKind: "",       /* 重讲的原因：correct = 改了地点；profile = 换了讲法 */
    /* 行前预习 →「到现场拍一张」：把地点线索留给下一张照片的讲解 */
    _hintPlace: null,

    /* 后端是否支持某项能力（/api/ai/health 的 features）；旧版服务端没有 features，新入口一律不显示 */
    can(feature) {
      const health = window.AI_HEALTH;
      return !!(health && Array.isArray(health.features) && health.features.includes(feature));
    },

    open(opts = {}) {
      const s = this.state;
      const d = this._d();
      const settings = (d.store.data && d.store.data.settings) || {};
      this._abortRun();
      this._stopSpeak();
      this._stopListen();
      this._stopLive();
      s.phase = "empty";
      s.guide = null;
      s.version = "pro";
      s.followups = [];
      s.error = "";
      s.requestId = "";
      s.guideRecordId = "";
      s.correctTargetId = "";
      s.rerunning = false;
      s.demoAt = "";
      s.mode = "photo";
      s.province = "";
      s.lang = "zh";
      s.focus = "";
      s.depth = "";
      this._rerunKind = "";
      s.stickerId = opts.stickerId || "";
      s.image = opts.image || "";
      s.city = opts.city != null ? opts.city : (settings.lastCity || "");
      s.place = opts.place != null ? opts.place : (settings.lastPlace || "");
      d.app.go("guide");
      if (s.image && opts.autoRun !== false) this.run();
      else this.render();
    },

    openLast() {
      const d = this._d();
      const list = d.aiStore.listGuides().slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const rec = list[0];
      if (!rec) {
        d.toast.show("还没有讲解，先选一张照片");
        return;
      }
      this._abortRun();
      this._stopSpeak();
      this._stopListen();
      const s = this.state;
      s.phase = "ready";
      s.guide = rec;
      s.version = "pro";
      s.followups = [];
      s.error = "";
      s.requestId = "";
      s.guideRecordId = rec.id || "";
      s.correctTargetId = "";
      s.rerunning = false;
      s.demoAt = "";
      s.stickerId = rec.stickerId || "";
      s.image = "";
      s.city = rec.city || (rec.place && rec.place.city) || "";
      // 讲解库里存的是哪一种讲法，就按那一种显示；照片没留底，按地点讲的才能重讲
      s.mode = rec.mode === "place" ? "place" : "photo";
      s.place = s.mode === "place" ? ((rec.place && rec.place.name) || "") : "";
      s.province = (rec.place && rec.place.province) || "";
      this._syncProfileFrom(rec);
      this._rerunKind = "";
      d.app.go("guide");
    },

    fromPending() {
      const bar = typeof ConfirmBar !== "undefined" ? ConfirmBar : null;
      const pending = bar && bar.pending;
      const sticker = (pending && pending.s) || {};
      const image = pending && (pending.frame || pending.raw || sticker.photo);
      if (!image) {
        this._d().toast.show(TEXT.noPending);
        return;
      }
      /* 行前预习留下的地点线索：这张照片没写地点时，接着讲那个地点（用一次就清） */
      const hint = this._hintPlace || {};
      this._hintPlace = null;
      this.open({
        image,
        stickerId: sticker.id || "",
        city: sticker.city || hint.city || undefined,
        place: sticker.place || hint.name || undefined
      });
    },

    /* 按地点名讲解：行前预习、行程站点、附近地点共用；不依赖照片 */
    openPlace(opts = {}) {
      const s = this.state;
      const d = this._d();
      const name = String(opts.name == null ? "" : opts.name).trim();
      if (!name) return;
      this._abortRun();
      this._stopSpeak();
      this._stopListen();
      s.phase = "loading";
      s.guide = null;
      s.version = "pro";
      s.followups = [];
      s.error = "";
      s.requestId = "";
      s.guideRecordId = "";
      s.correctTargetId = "";
      s.rerunning = false;
      s.demoAt = "";
      s.mode = "place";
      s.stickerId = "";
      s.image = "";
      s.place = name.slice(0, 40);
      s.city = opts.city != null ? String(opts.city).slice(0, 20) : "";
      s.province = opts.province != null ? String(opts.province).slice(0, 20) : "";
      s.lang = "zh";
      s.focus = "";
      s.depth = "";
      this._rerunKind = "";
      d.app.go("guide");
      this.run();
    },

    /* 空态里的第二入口：报一个地点名就能听 */
    async askPlace() {
      const d = this._d();
      const settings = (d.store.data && d.store.data.settings) || {};
      const input = await d.sheet.input({
        title: TEXT.placeAskTitle,
        placeholder: TEXT.placeAskPlaceholder,
        value: ""
      });
      const name = String(input == null ? "" : input).trim();
      if (!name) return;
      this.openPlace({ name, city: settings.lastCity || "", province: settings.lastProvince || "" });
    },

    close() {
      this._abortRun();
      this._stopSpeak();
      this._stopListen();
      this._stopLive();
      this._d().app.go("home");
    },

    render() {
      const box = document.getElementById("guide-body");
      if (!box) return;
      const s = this.state;
      if (s.phase === "loading") box.innerHTML = this._tplLoading();
      else if (s.phase === "error") box.innerHTML = this._tplError();
      else if (s.phase === "ready" && s.guide) box.innerHTML = this._tplReady();
      else box.innerHTML = this._tplEmpty();
      this._d().iconify.apply(box);
      this._syncSpeakLabel();
    },

    async run() {
      const s = this.state;
      const d = this._d();
      const placeMode = s.mode === "place";
      if (!placeMode && !s.image) {
        this.render();
        return;
      }
      this._abortRun();
      const rerunId = s.correctTargetId || "";
      const ctrl = new AbortController();
      this._runCtrl = ctrl;
      const requestId = "r-" + Date.now().toString(36) + Math.random().toString(16).slice(2, 6);
      s.requestId = requestId;
      s.error = "";
      s.demoAt = "";
      if (rerunId) {
        /* 重讲沿用当前记录与正文，只把提示条换成识别中，不整页退回骨架 */
        s.rerunning = true;
        s.phase = "ready";
      } else {
        s.phase = "loading";
        this._stopSpeak();
      }
      this.render();
      const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT);
      const profile = { lang: s.lang || "zh", focus: s.focus || "", depth: s.depth || "" };
      try {
        const body = placeMode
          ? { name: s.place, city: s.city || "", province: s.province || "", ...profile }
          : {
            image: await this._compress(s.image),
            frames: await this._frames(s.stickerId, s.image),
            city: s.city || "",
            place: s.place || "",
            stickerId: s.stickerId || "",
            ...profile
          };
        const res = await fetch(placeMode ? "/api/ai/guide/place" : "/api/ai/guide", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: ctrl.signal
        });
        const data = await res.json().catch(() => null);
        if (s.requestId !== requestId) return;
        if (!res.ok || !data || data.ok === false) throw errorOf(res.status, data);
        s.phase = "ready";
        s.error = "";
        s.rerunning = false;
        this._rerunKind = "";
        if (data.guide) {
          // 服务端认定的口径才是准的（不在名单里的值会被它改回默认）
          this._syncProfileFrom(data.guide);
          if (rerunId) {
            /* 重讲结果覆盖同一条记录（不得新增第二条）；记录 id 是主键，不允许被响应体改写 */
            const patch = Object.assign({}, data.guide);
            delete patch.id;
            const rec = d.aiStore.updateGuide(rerunId, patch);
            s.guide = rec || data.guide;
            s.guideRecordId = rec ? (rec.id || rerunId) : "";
            s.correctTargetId = "";
          } else {
            s.guide = data.guide;
            try {
              const rec = d.aiStore.addGuide(data.guide, {
                stickerId: s.stickerId,
                city: (data.guide.place && data.guide.place.city) || s.city || ""
              });
              if (rec) {
                s.guide = rec;
                s.guideRecordId = rec.id || "";
              }
            } catch (e) { /* 本地落库失败不影响本次展示 */ }
          }
        } else if (rerunId) {
          s.correctTargetId = "";
        }
        this.render();
      } catch (err) {
        if (s.requestId !== requestId) return;
        s.rerunning = false;
        if (rerunId) {
          /* 重讲失败保留已落库的地点更正与原正文，只提示重试；
             换讲法没换成时，口径也跟着原正文退回去（按钮高亮不能指向一段并不存在的讲解） */
          s.phase = "ready";
          s.correctTargetId = "";
          this._syncProfileFrom(s.guide);
          const retune = this._rerunKind === "profile";
          this._rerunKind = "";
          this.render();
          d.toast.show(retune ? TEXT.retuneFailed : TEXT.rerunFailed);
          return;
        }
        s.phase = "error";
        s.error = this._msgOf(err);
        this.render();
      } finally {
        clearTimeout(timer);
        if (this._runCtrl === ctrl) this._runCtrl = null;
      }
    },

    setVersion(v) {
      if (!VERSION_LABEL[v]) return;
      if (this.state.version !== v) this._stopSpeak();
      this.state.version = v;
      this.render();
    },

    speak() {
      const s = this.state;
      const guide = s.guide;
      if (!guide) return;
      if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
        this._d().toast.show(TEXT.noSpeech);
        return;
      }
      if (this._speaking) {
        this._stopSpeak();
        return;
      }
      const text = String(
        (guide.versions && guide.versions[s.version]) || guide.spoken || guide.summary || ""
      ).trim();
      if (!text) {
        this._d().toast.show(TEXT.noText);
        return;
      }
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      // 朗读用的语音跟着讲解的语言走（中文 / English / 日本語 / 한국어）
      const speechLang = SPEECH_LANG[s.lang] || "zh-CN";
      const language = speechLang.slice(0, 2).toLowerCase();
      utter.lang = speechLang;
      const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
      const matched = (voices || []).find(v => v && v.lang && String(v.lang).toLowerCase().startsWith(language));
      if (matched) utter.voice = matched;
      utter.onend = () => {
        this._speaking = false;
        this._syncSpeakLabel();
      };
      utter.onerror = () => {
        this._speaking = false;
        this._syncSpeakLabel();
      };
      this._speaking = true;
      window.speechSynthesis.speak(utter);
      this._syncSpeakLabel();
    },

    /* preset：点「你可以接着问」里的问题，或语音识别出来的一句话；不传就读输入框 */
    async ask(preset) {
      const s = this.state;
      if (!s.guide || this._asking) return;
      const input = document.getElementById("guide-question");
      const question = String(preset != null ? preset : ((input && input.value) || "")).trim();
      if (!question) return;
      const history = s.followups.slice(-HISTORY_KEEP).map(f => ({ role: f.role, content: f.content }));
      s.followups.push({ role: "user", content: question });
      if (input) input.value = "";
      this._asking = true;
      this.render();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT);
      try {
        const res = await fetch("/api/ai/guide/followup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ guide: s.guide, question, history }),
          signal: ctrl.signal
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || data.ok === false) throw errorOf(res.status, data);
        // 回答里新出现的史实与传说也留着：和正文一样分区、带来源，不只剩一段话
        s.followups.push({
          role: "assistant",
          content: (data && data.answer) || "",
          facts: data && Array.isArray(data.facts) ? data.facts : [],
          legends: data && Array.isArray(data.legends) ? data.legends : []
        });
        this.render();
      } catch (err) {
        this._d().toast.show(this._msgOf(err));
      } finally {
        clearTimeout(timer);
        this._asking = false;
      }
    },

    askAbout(button) {
      this.ask(button && button.textContent ? button.textContent : "");
    },

    /* 换一种讲法（语言 / 侧重 / 详略）：同一条讲解重新生成并覆盖原记录，不新增第二条 */
    setProfile(patch) {
      const s = this.state;
      const options = profileOptions();
      if (!patch || !options || !s.guide || s.demoAt || s.rerunning) return;
      const next = {};
      if (patch.lang != null && options.langs.some(item => Array.isArray(item) && item[0] === patch.lang)) next.lang = patch.lang;
      if (patch.focus != null && (patch.focus === "" || options.focus.includes(patch.focus))) next.focus = patch.focus;
      if (patch.depth != null && options.depth.some(item => Array.isArray(item) && item[0] === patch.depth)) next.depth = patch.depth;
      if (!Object.keys(next).length) return;
      if (Object.keys(next).every(key => (s[key] || "") === next[key])) return;
      if (s.mode !== "place" && !s.image) return;   // 照片没留底的重讲不了：入口本来也不显示
      this._abortRun();
      this._stopSpeak();
      this._stopListen();
      Object.assign(s, next);
      s.followups = [];        // 换了语言，之前的追问对话对不上号
      s.version = "pro";
      this._rerunKind = "profile";
      s.correctTargetId = s.guideRecordId || "";
      this.run();
    },

    async pickFocus() {
      const options = profileOptions();
      if (!options) return;
      const picked = await this._d().sheet.list({
        title: TEXT.tuneFocus,
        value: this.state.focus || "",
        options: [{ value: "", label: TEXT.tuneAuto, sub: TEXT.tuneFocusAutoSub }]
          .concat(options.focus.map(name => ({ value: name, label: name })))
      });
      if (picked != null) this.setProfile({ focus: picked });
    },

    async pickDepth() {
      const options = profileOptions();
      if (!options) return;
      const subs = { "": TEXT.tuneDefaultSub, brief: TEXT.tuneBriefSub, full: TEXT.tuneFullSub };
      const picked = await this._d().sheet.list({
        title: TEXT.tuneDepth,
        value: this.state.depth || "",
        options: options.depth
          .filter(item => Array.isArray(item) && item[0] != null)
          .map(([code, label]) => ({ value: code, label, sub: subs[code] || "" }))
      });
      if (picked != null) this.setProfile({ depth: picked });
    },

    /* 口径以讲解记录里存的为准（服务端返回什么就是什么） */
    _syncProfileFrom(guide) {
      const s = this.state;
      s.lang = guide && PROFILE_KEY.test(guide.lang || "") ? (guide.lang || "zh") : "zh";
      s.focus = guide && typeof guide.focus === "string" ? guide.focus : "";
      s.depth = guide && PROFILE_KEY.test(guide.depth || "") ? (guide.depth || "") : "";
    },

    /* 语音：浏览器自带的识别；识别完交给调用方（追问 / 说地名） */
    _startVoice(btnId, onText) {
      const d = this._d();
      const SR = voiceInput();
      if (!SR) {
        d.toast.show(TEXT.noVoice);
        return;
      }
      if (this._rec) {
        try { this._rec.stop(); } catch (e) { /* 已经结束 */ }
        return;
      }
      let rec;
      try { rec = new SR(); } catch (e) { d.toast.show(TEXT.noVoice); return; }
      const said = { text: "", error: "" };
      rec.lang = SPEECH_LANG[this.state.lang] || "zh-CN";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = event => {
        const first = event.results && event.results[0];
        said.text = first && first[0] ? String(first[0].transcript || "").trim() : "";
      };
      rec.onerror = event => { said.error = (event && event.error) || ""; };
      rec.onend = () => {
        if (this._rec !== rec) return;
        this._rec = null;
        const btn = document.getElementById(btnId);
        if (btn) {
          btn.classList.remove("is-listening");
          btn.setAttribute("aria-pressed", "false");
        }
        if (said.text) onText(said.text);
        else d.toast.show(said.error === "not-allowed" || said.error === "service-not-allowed" ? TEXT.voiceDenied : TEXT.voiceNone);
      };
      this._stopSpeak();       // 别让朗读的声音被麦克风录进去
      this._rec = rec;
      const btn = document.getElementById(btnId);
      if (btn) {
        btn.classList.add("is-listening");
        btn.setAttribute("aria-pressed", "true");
      }
      try {
        rec.start();
      } catch (e) {
        this._rec = null;
        if (btn) btn.classList.remove("is-listening");
        d.toast.show(TEXT.voiceNone);
      }
    },

    listen() {
      this._startVoice("guide-mic", text => this.ask(text));
    },

    listenPlace() {
      this._startVoice("gd-place-mic", text => this._sayPlace(text));
    },

    /* 直接说个地名就开始讲（空状态输入框与语音都走这里） */
    _sayPlace(name) {
      const clean = String(name == null ? "" : name).trim().slice(0, 24);
      if (!clean) {
        this._d().toast.show("说个地点，比如 西湖");
        return;
      }
      const input = document.getElementById("gd-place-input");
      if (input) input.value = "";
      this.openPlace({ name: clean, city: this.state.city || "", province: "" });
    },

    placeTyped() {
      const input = document.getElementById("gd-place-input");
      this._sayPlace(input ? input.value : "");
    },

    /* 讲我附近：定位 → 500 米内最近的一处 → 直接开讲 */
    async liveNearby() {
      const d = this._d();
      if (!this.can("nearby")) {
        d.toast.show("这台服务端没开通附近检索，直接说个地名也行");
        return;
      }
      if (typeof Geo === "undefined" || !navigator.geolocation) {
        d.toast.show("这台设备不给定位，直接说个地名也行");
        return;
      }
      this._abortRun();
      this._stopSpeak();
      const s = this.state;
      s.phase = "loading";
      s.mode = "place";
      s.error = "";
      s.followups = [];
      this.render();
      try {
        const found = await Geo.resolve({ timeout: 9000 });
        if (!found || !found.pos) throw new Error("no_position");
        const res = await fetch("/api/ai/nearby", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lat: found.pos.lat,
            lng: found.pos.lng,
            radius: 500,
            city: String(found.city || "").slice(0, 20),
          }),
        });
        const data = await res.json().catch(() => null);
        const item = data && data.ok && Array.isArray(data.items) ? data.items[0] : null;
        if (!item) {
          s.phase = "empty";
          s.error = "这附近没找到能讲的地方。说个地名，或者拍一张眼前的。";
          this.render();
          return;
        }
        this._lastLiveName = item.name;
        this.openPlace({ name: item.name, city: String(data.city || found.city || "").slice(0, 20), province: found.province || "" });
      } catch (e) {
        s.phase = "empty";
        s.error = e && e.message === "no_position"
          ? "定位没成功。在浏览器里允许定位，或者直接说个地名。"
          : "附近检索没接上。说个地名也行。";
        this.render();
      }
    },

    /* 边走边讲：移动 120 米就换下一处；只在这台设备给了定位时可用 */
    toggleLive() {
      if (this.state.live) {
        this._stopLive();
        this._d().toast.show("边走边讲已关");
        this.render();
        return;
      }
      if (typeof Geo === "undefined" || !navigator.geolocation) {
        this._d().toast.show("这台设备不给定位，边走边讲开不了");
        return;
      }
      this.state.live = true;
      this._lastLiveAt = null;
      this._watch = navigator.geolocation.watchPosition(pos => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const last = this._lastLiveAt;
        this._lastLiveAt = { lat, lng, at: Date.now() };
        if (!last) return;
        const dist = Math.round(distance(last, { lat, lng }));
        if (dist < 120) return;
        this._narrateHere(lat, lng);
      }, () => {
        this._stopLive();
        this._d().toast.show("定位不可用，边走边讲关掉了");
        this.render();
      }, { enableHighAccuracy: false, maximumAge: 60000, timeout: 12000 });
      this.render();
      this._d().toast.show("已开启：走出一段路，自动讲下一处");
    },

    _stopLive() {
      if (this._watch != null && navigator.geolocation && navigator.geolocation.clearWatch) {
        navigator.geolocation.clearWatch(this._watch);
      }
      this._watch = null;
      this.state.live = false;
    },

    async _narrateHere(lat, lng) {
      const s = this.state;
      if (this._asking || this.state.phase === "loading") return;
      try {
        const res = await fetch("/api/ai/nearby", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lat, lng, radius: 200 }),
        });
        const data = await res.json().catch(() => null);
        const item = data && data.ok && Array.isArray(data.items) ? data.items[0] : null;
        if (!item || !item.name) return;
        const current = (s.guide && s.guide.place && s.guide.place.name) || "";
        if (item.name === current || item.name === this._lastLiveName) return;
        this._lastLiveName = item.name;
        this.openPlace({ name: item.name, city: String(data.city || s.city || "").slice(0, 20), province: "" });
        this._d().toast.show("前方：" + item.name + "，接着讲");
      } catch (e) { /* 走动着网络抖动：不打断当前讲解 */ }
    },

    _stopListen() {
      if (!this._rec) return;
      const rec = this._rec;
      this._rec = null;
      rec.onend = null;
      rec.onresult = null;
      rec.onerror = null;
      try { rec.stop(); } catch (e) { /* 已经结束 */ }
    },

    pin() {
      const s = this.state;
      if (!s.guide) return;
      const d = this._d();
      try {
        const rec = d.aiStore.addGuide(s.guide, {
          stickerId: s.stickerId,
          city: (s.guide.place && s.guide.place.city) || s.city || ""
        });
        d.aiStore.pinGuideAsSticker(rec, s.stickerId || "");
        d.toast.show(TEXT.pinned);
      } catch (e) {
        d.toast.show(TEXT.pinFailed);
      }
    },

    /* 低置信度才给纠正入口；已更正过的记录只回显结果，不再重复引导 */
    _tplCorrect(guide) {
      if (!(Number(guide.confidence) < LOW_CONFIDENCE) && !guide.corrected) return "";
      if (this.state.rerunning) {
        return `
        <div class="guide-correct is-busy" role="status" aria-live="polite">
          <span class="guide-correct-text">${plain(TEXT.rerunning)}</span>
          <button class="guide-correct-btn" type="button" disabled>${plain(TEXT.correct)}</button>
        </div>`;
      }
      if (guide.corrected) {
        return `
        <p class="guide-correct-note" role="status">
          <i data-icon="check" data-size="14"></i><span>${plain(TEXT.corrected)}</span>
        </p>`;
      }
      return `
        <div class="guide-correct">
          <span class="guide-correct-text">${plain(TEXT.lowConf)}</span>
          <button class="guide-correct-btn" type="button" onclick="Guide.correctPlace()">${plain(TEXT.correct)}</button>
        </div>`;
    },

    async correctPlace() {
      const s = this.state;
      const guide = s.guide;
      const d = this._d();
      if (!guide || !(Number(guide.confidence) < LOW_CONFIDENCE) || guide.corrected) return;
      if (!s.guideRecordId) {
        d.toast.show(TEXT.correctFailed);
        return;
      }
      const input = await d.sheet.input({
        title: TEXT.correct,
        placeholder: TEXT.correctPlaceholder,
        value: (guide.place && guide.place.name) || ""
      });
      const name = String(input == null ? "" : input).trim();
      if (!name) return;
      const place = Object.assign({}, guide.place || {}, { name });
      const rec = d.aiStore.updateGuide(s.guideRecordId, { place, corrected: true });
      if (!rec) {
        d.toast.show(TEXT.correctFailed);
        return;
      }
      /* 先落库并渲染，保证即使重讲失败用户更正也留得下来；随后带地点线索重讲 */
      s.guide = rec;
      s.guideRecordId = rec.id || s.guideRecordId;
      s.place = name;
      s.correctTargetId = s.guideRecordId;
      this._rerunKind = "correct";
      this.render();
      this.run();
    },

    /* 相册选图：空态与「换一张」共用，不属于对外接口 */
    _pick() {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.style.display = "none";
      input.addEventListener("change", () => {
        const file = input.files && input.files[0];
        input.remove();
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          this.open({
            image: String(reader.result || ""),
            stickerId: this.state.stickerId,
            city: this.state.city,
            place: this.state.place,
            autoRun: true
          });
        };
        reader.onerror = () => this._d().toast.show(TEXT.fileFailed);
        reader.readAsDataURL(file);
      });
      document.body.appendChild(input);
      input.click();
    },

    /* Live 贴纸的其余抽帧一并带给模型（最多 3 张，按时间均匀取）：
       一张图看不清的动作与过程，靠这几帧补足。服务端不支持、抽帧已被清空或读不出来时不带，讲解照常 */
    async _frames(stickerId, mainImage) {
      if (!stickerId || !this.can("guide.frames")) return [];
      const data = (this._d().store && this._d().store.data) || {};
      const sticker = (Array.isArray(data.stickers) ? data.stickers : [])
        .find(item => item && item.id === stickerId);
      const frames = sticker && Array.isArray(sticker.frames) ? sticker.frames : [];
      const pool = frames.filter(frame => frame && frame.url && frame.url !== mainImage);
      const count = Math.min(FRAME_MAX, pool.length);
      const out = [];
      for (let i = 0; i < count; i++) {
        const index = Math.round(i * (pool.length - 1) / Math.max(count - 1, 1));
        const image = await this._compress(pool[index].url, FRAME_SIDE);
        if (/^data:image\//.test(image)) out.push(image);
      }
      return out;
    },

    _compress(src, maxSide) {
      const limit = maxSide || MAX_SIDE;
      return new Promise(resolve => {
        const img = new Image();
        img.onload = () => {
          try {
            const longest = Math.max(img.naturalWidth || 0, img.naturalHeight || 0);
            const scale = longest > limit ? limit / longest : 1;
            const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
            const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
            const c = document.createElement("canvas");
            c.width = w;
            c.height = h;
            c.getContext("2d").drawImage(img, 0, 0, w, h);
            resolve(c.toDataURL("image/jpeg", JPEG_QUALITY));
          } catch (e) {
            resolve(src);
          }
        };
        img.onerror = () => resolve(src);
        img.src = src;
      });
    },

    /* 行前预习之后：去相机页拍实景，把地点线索留给这张照片的讲解 */
    _shoot() {
      const s = this.state;
      this._stopSpeak();
      if (s.place) this._hintPlace = { name: s.place, city: s.city || "" };
      if (typeof Camera !== "undefined" && Camera.open) Camera.open();
      else this._pick();
    },

    _abortRun() {
      if (!this._runCtrl) return;
      try { this._runCtrl.abort(); } catch (e) { /* 已结束的请求无需处理 */ }
      this._runCtrl = null;
    },

    _stopSpeak() {
      if (this._speaking && window.speechSynthesis) window.speechSynthesis.cancel();
      this._speaking = false;
      this._syncSpeakLabel();
    },

    _syncSpeakLabel() {
      const btn = document.getElementById("guide-speak");
      const label = btn && btn.querySelector("span");
      if (label) label.textContent = this._speaking ? TEXT.stop : TEXT.speak;
    },

    _msgOf(err) {
      if (err && err.name === "AbortError") return ERROR_TEXT.ai_timeout;
      return (err && ERROR_TEXT[err.code]) || ERROR_FALLBACK;
    },

    _tplEmpty() {
      const s = this.state;
      const askPlace = this.can("guide.place");
      const configured = !!(window.AI_HEALTH && window.AI_HEALTH.configured);
      const nearby = !!(askPlace && window.Nearby && window.Nearby.can && window.Nearby.can());
      const settings = (this._d().store.data && this._d().store.data.settings) || {};
      const last = String(settings.lastPlace || "").slice(0, 20);
      const mic = voiceInput()
        ? `<button class="gd-mic" type="button" id="gd-place-mic" aria-pressed="false" aria-label="${plain(TEXT.mic)}" onclick="Guide.listenPlace()"><i data-icon="mic" data-size="18"></i></button>`
        : "";
      return `
      <div class="gd-live gd-live-empty">
        <div class="gd-stage">
        <div class="gd-hero">
          <span class="gd-kicker">LIVE GUIDE</span>
          <h2>不用挑照片，直接开口</h2>
          <p>讲你眼前、你脚下、你正要去的地方；讲到一半也能打断追问。</p>
        </div>
        <div class="gd-acts">
          ${nearby ? `<button class="gd-act gd-act-main" type="button" onclick="Guide.liveNearby()">
            <span class="gd-act-ico"><i data-icon="compass" data-size="20"></i></span>
            <b>讲我附近</b><span class="gd-act-sub">定位，从最近的一处讲起</span>
          </button>` : ""}
          <button class="gd-act" type="button" onclick="Guide._pick()">
            <span class="gd-act-ico"><i data-icon="image" data-size="20"></i></span>
            <b>拍一张眼前</b><span class="gd-act-sub">看懂画面再讲</span>
          </button>
          ${askPlace ? `<button class="gd-act" type="button" onclick="Guide.askPlace()">
            <span class="gd-act-ico"><i data-icon="map-pin" data-size="20"></i></span>
            <b>说个地名</b><span class="gd-act-sub">没到现场也能先听</span>
          </button>` : ""}
        </div>
        ${last ? `<button class="gd-resume" type="button" onclick="Guide.openPlace({name:'${plain(last)}'})">接着讲「${plain(last)}」<i data-icon="arrow-right" data-size="15"></i></button>` : ""}
        <div class="gd-hint"><i data-icon="map-pin" data-size="16"></i><div><b>走起来也能听</b><span>开着「边走边讲」，每走 120 米我自动换到下一处，不用一直掏手机。</span></div></div>
        ${s.error ? `<p class="gd-error" role="alert">${plain(s.error)}</p>` : ""}
        ${configured ? "" : `<p class="gd-note">${plain(EMPTY_CONFIG_NOTE)}</p>`}
        </div>
        ${askPlace ? `<div class="gd-composer">
          ${mic}
          <input id="gd-place-input" type="text" maxlength="24" autocomplete="off" enterkeyhint="go" placeholder="说个地点，比如 西湖 / 甲秀楼" onkeydown="if(event.key==='Enter'){event.preventDefault();Guide.placeTyped();}">
          <button class="gd-send" type="button" onclick="Guide.placeTyped()" aria-label="开始讲"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        </div>` : ""}
      </div>`;
    },

    _tplLoading() {
      return `
      <div class="guide-loading" role="status" aria-live="polite">
        <p>${plain(this.state.mode === "place" ? TEXT.placeLoading : TEXT.loading)}</p>
        <div class="ai-skeleton"></div>
        <div class="ai-skeleton"></div>
        <div class="ai-skeleton"></div>
      </div>`;
    },

    _tplError() {
      /* 按地点讲解失败（多半是这个地点没资料）：不留"看演示数据"，直接请用户去现场拍一张 */
      const fallback = this.state.mode === "place"
        ? `<button class="btn btn-ghost" type="button" data-fallback="shoot" onclick="Guide._shoot()">${plain(TEXT.shoot)}</button>`
        : `<button class="btn btn-ghost" type="button" data-demo="guide" onclick="Guide.loadDemo()">${plain(TEXT.demo)}</button>`;
      return `
      <div class="ai-error" role="alert">
        <p>${plain(this.state.error || ERROR_FALLBACK)}</p>
        <div class="ai-error-actions">
          <button class="btn btn-orange" type="button" onclick="Guide.run()">
            <i data-icon="refresh-cw" data-size="16"></i>${plain(TEXT.retry)}
          </button>
          ${fallback}
        </div>
      </div>`;
    },

    /* 现场兜底：真实模型抖动时读预捕获的讲解，展示但不写 AIStore（不污染用户讲解库） */
    async loadDemo() {
      const s = this.state;
      const d = this._d();
      try {
        const res = await fetch("demo/guide.json", { cache: "no-store" });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || data.ok === false || !data.guide) throw new Error("demo_unavailable");
        s.guide = data.guide;
        s.demoAt = (data.demo && data.demo.capturedAt) || "";
        s.phase = "ready";
        s.error = "";
        s.rerunning = false;
        s.guideRecordId = "";
        s.correctTargetId = "";
        this.render();
      } catch (e) {
        d.toast.show(TEXT.demoFailed);
      }
    },

    _tplReady() {
      const s = this.state;
      const guide = s.guide || {};
      const placeMode = s.mode === "place" || guide.mode === "place";
      const place = guide.place || {};
      const placeLine = [place.province, place.city, place.name].filter(Boolean).join(" · ") || TEXT.unknownPlace;
      const conf = Math.round((Number(guide.confidence) || 0) * 100);
      const body = String(
        (guide.versions && guide.versions[s.version]) || guide.spoken || guide.summary || ""
      );
      const tabs = VERSION_ORDER.map(v => `
        <button class="guide-tab" type="button" role="tab" aria-selected="${s.version === v}" onclick="Guide.setVersion('${v}')">${VERSION_LABEL[v]}</button>`).join("");
      const canNearby = !!(placeMode && window.Nearby && typeof window.Nearby.open === "function" && window.Nearby.can());
      const canLive = !!(placeMode && this.can("nearby") && typeof Geo !== "undefined" && navigator.geolocation);
      return `
      <div class="gd-live">
        <div class="gd-top">
          <div class="gd-top-main">
            <span class="gd-kicker">${placeMode ? (s.live ? "正在讲" : "按地点讲解") : "照片讲解"} · ${plain(placeLine)}</span>
            <h2>${plain(guide.title || TEXT.unknownTitle)}</h2>
          </div>
          <button class="gd-play" type="button" id="guide-speak" onclick="Guide.speak()">
            <i data-icon="play" data-size="16"></i><span>${plain(TEXT.speak)}</span>
          </button>
        </div>
        <div class="gd-bar">
          <div class="gd-vers" role="tablist" aria-label="讲解口径">${tabs}</div>
          ${canLive ? `<button class="gd-auto${s.live ? " on" : ""}" type="button" aria-pressed="${s.live}" onclick="Guide.toggleLive()">
            <i data-icon="compass" data-size="15"></i>${s.live ? "边走边讲中" : "边走边讲"}
          </button>` : ""}
        </div>
        <p class="gd-conf">${plain(placeMode ? TEXT.placeConf : TEXT.confLabel)} ${conf}%${!placeMode && conf < LOW_CONFIDENCE * 100 ? " · " + plain(TEXT.lowConf) : ""}</p>
        ${s.demoAt ? `<p class="demo-flag">${plain("演示数据 · 非实时 · 捕获于 " + s.demoAt)}</p>` : ""}
        ${placeMode ? "" : this._tplCorrect(guide)}
        ${guide.summary ? `<p class="gd-sum">${plain(guide.summary)}</p>` : ""}
        ${body ? `<section class="gd-body${s.rerunning ? " is-refreshing" : ""}" aria-busy="${s.rerunning ? "true" : "false"}"><p>${plain(body)}</p></section>` : ""}
        <div class="gd-quick">
          ${(Array.isArray(guide.questions) ? guide.questions : []).filter(q => typeof q === "string" && q.trim()).slice(0, 3).map(q => `<button type="button" onclick="Guide.askAbout(this)">${plain(q.trim())}</button>`).join("") || `
          <button type="button" onclick="Guide.ask('再讲细一点')">再讲细一点</button>
          <button type="button" onclick="Guide.ask('这里有什么传说？')">这里有什么传说</button>
          <button type="button" onclick="Guide.ask('适合带小孩听吗？')">带娃能听懂吗</button>`}
        </div>
        <div class="gd-actions">
          <button class="btn btn-orange" type="button" onclick="Guide.pin()">
            <i data-icon="book-open" data-size="16"></i>${plain(TEXT.pin)}
          </button>
          ${placeMode
            ? `<button class="btn btn-ghost" type="button" onclick="Guide._shoot()">
                <i data-icon="camera" data-size="16"></i>${plain(TEXT.shoot)}
              </button>${canNearby ? `<button class="btn btn-ghost" type="button" onclick="Nearby.open()">
                <i data-icon="compass" data-size="16"></i>${plain(TEXT.nearby)}
              </button>` : ""}`
            : `<button class="btn btn-ghost" type="button" onclick="Guide._pick()">
                <i data-icon="image" data-size="16"></i>${plain(TEXT.change)}
              </button>`}
        </div>
        <details class="gd-more">
          <summary>讲法、史实与来源</summary>
          ${this._tplTune()}
          <section class="guide-section guide-fact">
            <h3>${plain(this._t("facts"))}</h3>
            ${this._items(guide.facts, this._t("noFacts"))}
          </section>
          <section class="guide-section guide-legend">
            <h3>${plain(this._t("legends"))}</h3>
            ${this._items(guide.legends, this._t("noLegends"))}
          </section>
          <p class="guide-disclaimer">${plain(DISCLAIMER)}</p>
        </details>
        ${this._tplAsk()}
      </div>`;
    },

    /* 按你来讲：语言 / 侧重 / 详略。换一项就要重新生成，所以只有还能重讲的记录才显示
       （演示数据、照片没留底的旧记录都不显示）。可选项由 /api/ai/health 下发，旧版服务端没有就不显示 */
    _tplTune() {
      const s = this.state;
      const options = this.can("guide.profile") ? profileOptions() : null;
      if (!options || s.demoAt) return "";
      if (s.mode !== "place" && !s.image) return "";
      const currentLang = s.lang || "zh";
      const langs = options.langs
        .filter(item => Array.isArray(item) && PROFILE_KEY.test(item[0] || "") && item[0])
        .map(([code, name]) => `
          <button type="button" class="guide-chip" aria-pressed="${currentLang === code}" onclick="Guide.setProfile({lang:'${code}'})">${plain(name)}</button>`).join("");
      const focusLabel = s.focus || TEXT.tuneAuto;
      const depth = options.depth.filter(item => Array.isArray(item) && item[0] != null);
      const depthLabel = (depth.find(item => item[0] === (s.depth || "")) || [])[1] || TEXT.tuneAuto;
      const retuning = s.rerunning && this._rerunKind === "profile";
      return `
      <div class="guide-tune" role="group" aria-label="怎么讲">
        <div class="guide-tune-row" role="group" aria-label="${plain(TEXT.tuneLang)}">${langs}</div>
        <div class="guide-tune-row">
          <button type="button" class="guide-chip guide-chip-pick" aria-pressed="${!!s.focus}" onclick="Guide.pickFocus()"><span>${plain(TEXT.tuneFocus)}</span><b>${plain(focusLabel)}</b></button>
          <button type="button" class="guide-chip guide-chip-pick" aria-pressed="${!!s.depth}" onclick="Guide.pickDepth()"><span>${plain(TEXT.tuneDepth)}</span><b>${plain(depthLabel)}</b></button>
        </div>
        ${retuning ? `<p class="guide-tune-status" role="status" aria-live="polite">${plain(TEXT.retuning)}</p>` : ""}
      </div>`;
    },

    _tplAsk() {
      const bubbles = this.state.followups.map(f => {
        if (f.role === "user") return `<div class="gd-bubble me">${plain(f.content)}</div>`;
        const notes = this._answerNotes(f);
        return `<div class="gd-bubble ai${notes ? " has-notes" : ""}"><p>${plain(f.content)}</p>${notes}</div>`;
      }).join("");
      // 模型给的「可以接着问」已经放在正文下方的快捷追问里；这里只留对话和输入条
      return `
      <div class="gd-ask">
        ${bubbles}
        <div class="gd-composer" id="gd-ask-row">
          ${voiceInput() ? `<button type="button" class="gd-mic" id="guide-mic" aria-pressed="false" aria-label="${plain(TEXT.mic)}" onclick="Guide.listen()"><i data-icon="mic" data-size="18"></i></button>` : ""}
          <input id="guide-question" type="text" placeholder="${plain(this._t("askPlaceholder"))}" onkeydown="if(event.key==='Enter'){event.preventDefault();Guide.ask();}">
          <button class="gd-send" type="button" onclick="Guide.ask()" aria-label="${plain(TEXT.askSend)}"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        </div>
      </div>`;
    },

    /* 追问回答里新出现的史实 / 传说：和正文一样分区、带来源 */
    _answerNotes(answer) {
      const group = (items, label) => {
        const list = (Array.isArray(items) ? items : []).filter(item => item && typeof item.text === "string" && item.text.trim());
        if (!list.length) return "";
        return `<p class="guide-notes-label">${plain(label)}</p><ul class="guide-notes">${list.map(item => `<li>${plain(item.text)}${this._src(item.source)}</li>`).join("")}</ul>`;
      };
      const notes = group(answer && answer.facts, this._t("facts")) + group(answer && answer.legends, this._t("legends"));
      return notes ? `<div class="guide-notes-box">${notes}</div>` : "";
    },

    /* 文案：讲解语言不是中文时，跟正文走的那几句换成对应语言 */
    _t(key) {
      const words = GUIDE_WORDS[this.state.lang];
      return (words && words[key]) || TEXT[key];
    },

    _items(list, emptyText) {
      if (!Array.isArray(list) || !list.length) return `<p class="guide-hint">${plain(emptyText)}</p>`;
      return `<ul>${list.map(item => `<li>${plain(item && item.text)}${this._src(item && item.source)}</li>`).join("")}</ul>`;
    },

    _src(source) {
      const name = (source && source.name) || "";
      const label = !name || name === "未标注" ? this._t("unverified") : name;
      const url = (source && source.url) || "";
      let safe = false;
      try { safe = new URL(url).protocol === "https:"; } catch (e) { safe = false; }
      if (safe) {
        return `<a class="guide-src" href="${plain(url)}" target="_blank" rel="noopener">${plain(label)}</a>`;
      }
      return `<span class="guide-src">${plain(label)}</span>`;
    }
  };

  window.Guide = Guide;
})();
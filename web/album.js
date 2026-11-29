/* 相册：底栏第二个位子。
   照片本来就是拍出来的，所以「拍照」不是一页，是相册里的第一个格子。 */
/* 格子上的一行小字：先认地方，再认日子，日期只留月日 */
function captionOf(s) {
  const place = String((s && (s.city || s.province)) || "").trim();
  const raw = String((s && s.date) || "");
  const day = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw.slice(5) : raw;
  return [place, day].filter(Boolean).join(" · ");
}

const Album = {
  filter: "",
  fromCamera: false,

  body() { return document.getElementById("album-body"); },

  open() {
    if (App.current !== "album") App.go("album");
    this.render();
  },

  shoot() {
    this.fromCamera = true;
    if (window.Camera) Camera.open();
  },

  setFilter(city) {
    this.filter = String(city || "");
    this.render();
  },

  photos() {
    const all = (Store.data.stickers || []).filter(s => s && !s.builtin && !s.text && (s.frame || s.photo));
    const list = this.filter
      ? all.filter(s => String(s.city || s.province || "") === this.filter)
      : all;
    return list.sort((a, b) => (b.takenAt || 0) - (a.takenAt || 0));
  },

  render() {
    const el = this.body();
    if (!el) return;
    const photos = this.photos();
    const cities = Array.from(new Set(
      (Store.data.stickers || [])
        .filter(s => s && !s.builtin && !s.text && (s.frame || s.photo))
        .map(s => String(s.city || s.province || "").trim())
        .filter(Boolean)
    )).slice(0, 6);

    const cell = (s) => `<button type="button" class="album-cell" onclick="Card.open('${escapeHtml(s.id)}')" aria-label="${escapeHtml(s.title || s.city || '照片')}">
      <img src="${frameOf(s)}" alt="" loading="lazy">
      <em>${escapeHtml(captionOf(s))}</em>
    </button>`;

    el.innerHTML = `
      <div class="album-top">
        <div class="album-heading">
          <span class="album-kicker">TRAVEL ROOM / 03</span>
          <h1 class="album-title">相册</h1>
          <p class="album-sub">${photos.length ? `${photos.length} 张照片${cities.length ? " · " + cities.length + " 个地方" : ""}` : "拍下来的，都会先落在这里"}</p>
        </div>
        <button type="button" class="album-shoot" onclick="Album.shoot()"><i data-icon="camera" data-size="17"></i>拍照</button>
      </div>

      ${cities.length > 1 ? `<div class="album-chips">
        <button type="button" class="album-chip${this.filter ? "" : " on"}" onclick="Album.setFilter('')">全部</button>
        ${cities.map(c => `<button type="button" class="album-chip${this.filter === c ? " on" : ""}" onclick="Album.setFilter('${escapeHtml(c)}')">${escapeHtml(c)}</button>`).join("")}
      </div>` : ""}

      ${photos.length ? `<div class="album-grid">
        <button type="button" class="album-cell album-cell-shoot" onclick="Album.shoot()">
          <i data-icon="camera" data-size="24"></i><span>拍一张</span>
        </button>
        ${photos.map(cell).join("")}
      </div>` : `<div class="album-empty">
        <div class="album-empty-frame"><i data-icon="image" data-size="30"></i></div>
        <b>这里还空着</b>
        <p>在房间里按下快门，或者现在拍一张；照片会先落进这个相册，再等你贴进手账。</p>
        <button type="button" class="album-shoot album-shoot-lg" onclick="Album.shoot()"><i data-icon="camera" data-size="18"></i>拍第一张</button>
      </div>`}
    `;
    if (typeof Iconify !== "undefined" && Iconify.apply) Iconify.apply(el);
  },
};

window.Album = Album;

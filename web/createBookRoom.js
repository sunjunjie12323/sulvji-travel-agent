import { THREE } from './createMintTravelBookModel.js';
import { createUprightJournal } from './createUprightJournal.js';
import { createWallPrints } from './createWallPrints.js';
import { Reflector } from './vendor/Reflector.js';
import { GLTFLoader } from './vendor/three-addons/loaders/GLTFLoader.js';

// The bookroom itself is authored in Blender (scripts/blender/build_bookroom.py)
// and exported as one GLB: a 6.4 x 5.2 m study with wainscot, beams, a real window
// bay, the writing desk, the east bookcase, the camera cabinet and the vanity.
// Blender (x, y, z) becomes Three (x, z, -y), so everything below stays in Blender
// numbers and is converted once through `to3`.
const ROOM_URL = 'assets/room/bookroom.glb';
const to3 = (x, y, z) => new THREE.Vector3(x, z, -y);

// glTF cannot carry the MixRGB tint node that Blender uses to turn one scanned
// veneer into four finishes, so a tinted material exports as baseColorFactor
// (1,1,1) and the scan arrives at full strength: pale plywood instead of walnut.
// These are the same sRGB tints as build_materials() and they are multiplied
// into MeshStandardMaterial.color, which is exactly the multiply we baked in
// Blender.
const TINTS = {
  floor: [0.86, 0.72, 0.60],
  wall: [1.20, 1.13, 1.00],
  ceiling: [1.34, 1.30, 1.22],
  oak: [0.66, 0.53, 0.41],
  walnut: [0.60, 0.46, 0.36],
  leather: [0.92, 0.86, 0.82],
  'camera-leather': [1.18, 1.05, 0.95],
  linen: [1.32, 1.06, 0.60],
  wool: [1.00, 0.96, 0.90]
};

function applyTints(root) {
  const seen = new Set();
  root.traverse(node => {
    if (!node.isMesh) return;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    materials.forEach(material => {
      if (!material || seen.has(material)) return;
      seen.add(material);
      const tint = TINTS[material.name];
      if (!tint) return;
      material.color.setRGB(tint[0], tint[1], tint[2], THREE.SRGBColorSpace);
      material.needsUpdate = true;
    });
  });
}

function canvasTexture(w, h, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  paint(canvas.getContext('2d'), w, h);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function invisibleHit(width, height, depth, position, action, label) {
  // Glass cabinets and book pages are thin; an aimed invisible box is what the
  // raycaster can actually hit on a touch screen.
  const hit = new THREE.Mesh(
    new THREE.BoxGeometry(width, height, depth),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
  );
  hit.position.copy(position);
  hit.userData.action = action;
  hit.userData.label = label;
  hit.renderOrder = -1;
  return hit;
}

export async function createBookRoom() {
  const room = new THREE.Group();
  room.name = 'my-bookroom';
  const interactive = [];
  const resources = new Set();
  const keep = value => { if (value) resources.add(value); return value; };

  const gltf = await new GLTFLoader().loadAsync(ROOM_URL);
  const shell = gltf.scene;
  shell.name = 'bookroom-shell';
  shell.traverse(node => {
    if (!node.isMesh) return;
    node.castShadow = true;
    node.receiveShadow = true;
    keep(node.geometry);
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    materials.forEach(material => {
      if (!material) return;
      keep(material);
      if (material.map) keep(material.map);
      if (material.normalMap) keep(material.normalMap);
      if (material.roughnessMap) keep(material.roughnessMap);
      // The shell is modelled as single-sided inward faces, so a front-face-only
      // shadow pass culls every wall and the sun floods the whole room. Rendering
      // both sides into the shadow map is what lets the walls occlude and the two
      // windows throw real beams across the floor.
      material.shadowSide = THREE.DoubleSide;
      material.needsUpdate = true;
      // Glass and emissive panes should never write shadows.
      // Glass and truly emissive panes should never write shadows. Note that
      // every glTF material arrives with emissiveIntensity = 1 even when its
      // emissive colour is black, so the colour itself has to be the test --
      // otherwise the whole shell silently stops casting and the sun floods it.
      const glow = material.emissive
        && (material.emissive.r + material.emissive.g + material.emissive.b) > 0.01
        && material.emissiveIntensity > 0;
      if (material.transparent || glow) node.castShadow = false;
    });
  });
  applyTints(shell);
  room.add(shell);
  room.add(createWallPrints());

  const find = name => shell.getObjectByName(name);
  const anchorOf = name => {
    const node = find(name);
    if (!node) return null;
    node.updateWorldMatrix(true, false);
    const out = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld);
    return out;
  };

  // ------------------------------------------------------------------ mirror
  // The Blender mirror is a single flat pane, so its geometry is rebased to the
  // centre and driven by a Reflector with a fixed matrix: same pixels as before,
  // 640 x 640, and the DOM control frame is projected from the real pane size.
  const glass = find('mirror-glass');
  let mirror = null;
  let mirrorExtents = [[-0.62, -0.92], [0.62, -0.92], [0.62, 0.92], [-0.62, 0.92]];
  if (glass) {
    glass.visible = false;
    glass.updateWorldMatrix(true, false);
    const geometry = glass.geometry.clone();
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    const center = new THREE.Vector3();
    box.getCenter(center);
    // Rebase all three axes: the exported vertices are already in world space, so
    // leaving z behind and then translating by center.z in the matrix would push
    // the pane a full wall-depth behind the room (and hide it inside the plaster).
    geometry.translate(-center.x, -center.y, -center.z);
    const hw = (box.max.x - box.min.x) / 2;
    const hh = (box.max.y - box.min.y) / 2;
    mirrorExtents = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
    mirror = new Reflector(geometry, {
      clipBias: 0.003,
      textureWidth: 640,
      textureHeight: 640,
      // A real mirror is a nearly white multiplier: any tint here reads as a grey
      // pane, so the reflection colour is kept almost neutral with a hint of cool.
      color: 0xeef0ee
    });
    mirror.name = 'vanity-mirror';
    mirror.matrixAutoUpdate = false;
    // The exported pane keeps its vertices in world space, so all three centre
    // components have to come back — dropping z pulled the glass off the north
    // wall and parked a full-height reflector a metre in front of the vanity.
    mirror.matrix.copy(glass.matrixWorld)
      .multiply(new THREE.Matrix4().makeTranslation(center.x, center.y, center.z));
    keep(geometry);
    keep(mirror.material);
    room.add(mirror);
  }

  // ------------------------------------------------------------------ screen
  // The photo light box inside the cabinet hutch is the room's own photo screen.
  const screenIdle = canvasTexture(512, 284, (ctx, w, h) => {
    const glow = ctx.createLinearGradient(0, 0, 0, h);
    glow.addColorStop(0, '#3b352c');
    glow.addColorStop(1, '#141210');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(255,240,214,.28)';
    ctx.lineWidth = 2;
    ctx.strokeRect(9, 9, w - 18, h - 18);
    ctx.fillStyle = 'rgba(255,242,220,.72)';
    ctx.font = '600 30px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText('select a frame', w / 2, h / 2 - 6);
    ctx.fillStyle = 'rgba(255,242,220,.42)';
    ctx.font = '400 20px Georgia, serif';
    ctx.fillText('照片会在这里显影', w / 2, h / 2 + 30);
  });
  keep(screenIdle);
  const screenGlass = find('screen-glass');
  const screenMaterial = new THREE.MeshBasicMaterial({ map: screenIdle });
  keep(screenMaterial);
  let screen = null;
  if (screenGlass) {
    screenGlass.material = screenMaterial;
    screenGlass.castShadow = false;
    screen = screenGlass;
  }

  // ---------------------------------------------------------------- curtains
  // Both panels are hung from their own rod pivot so the group can sway without
  // tearing the geometry away from the rod.
  const curtains = new THREE.Group();
  curtains.name = 'linen-curtains';
  room.add(curtains);
  ['curtain-l', 'curtain-r'].forEach(name => {
    const panel = find(name);
    if (!panel) return;
    panel.updateWorldMatrix(true, false);
    const geometry = panel.geometry.clone().applyMatrix4(panel.matrixWorld);
    const box = new THREE.Box3().setFromBufferAttribute(geometry.attributes.position);
    const pivot = new THREE.Vector3().addVectors(box.min, box.max).multiplyScalar(0.5);
    pivot.y = box.max.y;
    const swing = new THREE.Group();
    swing.position.copy(pivot);
    panel.geometry = geometry;
    panel.position.set(-pivot.x, -pivot.y, -pivot.z);
    panel.rotation.set(0, 0, 0);
    panel.scale.set(1, 1, 1);
    keep(geometry);
    swing.add(panel);
    curtains.add(swing);
  });

  // ------------------------------------------------------------------- book
  const book = createUprightJournal();
  book.name = 'interactive-travel-journal';
  // the model is authored around a 2.3-unit spread, so 0.14 lands the open
  // journal at roughly 32x25 cm on a 1.7 m desk instead of swallowing it.
  book.scale.setScalar(0.14);
  const bookAnchor = anchorOf('book-anchor') || to3(-2.28, 2.12, 0.78);
  const spot = bookAnchor.clone();
  // 让开桌前的椅子：原锚点贴着桌沿，翻开的书页下沿会压到椅背（截图里表现为
  // 深色物体从纸下穿出）。往桌内侧收 12cm，既不悬空也不碰椅背。
  spot.z -= 0.12;
  // 桌面正中偏右：原来的锚点让笔筒正好立在书脊前，从首页机位看会切掉封面一半。
  // 往右让 34cm，笔筒落在书的左侧，封面整片露出来。
  spot.x += 0.40;
  // 书底边（back-cover 的 y0=0.73）比桌面 0.77 还低，等于插在桌板里；抬到
  // 桌面上再给几度偏转，免得正对镜头时像一张贴上去的图。
  spot.y += 0.018;

  // 新模型本身就是竖版（宽 2.10、高 3.50），长边已经落在纵深方向，不用再绕
  // 竖直轴转；只要把它平平放到桌上，封面文字朝屋里。
  const bookSpin = new THREE.Group();
  bookSpin.name = 'journal-orient';
  bookSpin.position.copy(spot);
  bookSpin.rotation.y = 0;
  book.rotation.set(-Math.PI / 2, 0, 0.055);
  bookSpin.add(book);
  book.userData.action = 'book';
  book.userData.label = '打开今日手账';
  book.traverse(node => { if (node.isMesh) { node.castShadow = true; node.receiveShadow = true; } });
  room.add(bookSpin);

  // 书本接触阴影：桌面是整块合并网格，实时阴影在书底几乎看不出来，书就像一张
  // 贴纸浮在木头上。这里压一张软边渐变的暗面（径向衰减），书才真的坐在桌上。
  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = shadowCanvas.height = 128;
  const sctx = shadowCanvas.getContext('2d');
  const grad = sctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, 'rgba(44,30,18,.52)');
  grad.addColorStop(0.5, 'rgba(44,30,18,.26)');
  grad.addColorStop(1, 'rgba(44,30,18,0)');
  sctx.fillStyle = grad;
  sctx.fillRect(0, 0, 128, 128);
  const shadowTex = new THREE.CanvasTexture(shadowCanvas);
  shadowTex.colorSpace = THREE.SRGBColorSpace;
  keep(shadowTex);
  const shadowGeo = new THREE.PlaneGeometry(0.36, 0.56);
  keep(shadowGeo);
  const bookShadow = new THREE.Mesh(shadowGeo, new THREE.MeshBasicMaterial({
    map: shadowTex, transparent: true, depthWrite: false, opacity: 0.9
  }));
  keep(bookShadow.material);
  bookShadow.rotation.x = -Math.PI / 2;
  bookShadow.rotation.z = 0.055;
  bookShadow.position.set(spot.x, 0.7726, spot.z);
  bookShadow.renderOrder = 2;
  room.add(bookShadow);

  // ------------------------------------------------------------------- motes
  const moteCount = 120;
  const positions = new Float32Array(moteCount * 3);
  let seed = 20261120;
  const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  for (let i = 0; i < moteCount; i++) {
    positions[i * 3] = (rand() - 0.5) * 5.8;
    positions[i * 3 + 1] = 0.35 + rand() * 2.2;
    positions[i * 3 + 2] = (rand() - 0.5) * 4.6;
  }
  const moteGeometry = new THREE.BufferGeometry();
  moteGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const moteMaterial = new THREE.PointsMaterial({
    color: 0xfff2d8, size: 0.012, transparent: true, opacity: 0.5,
    depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true
  });
  const motes = new THREE.Points(moteGeometry, moteMaterial);
  motes.name = 'sunlit-dust';
  keep(moteGeometry);
  keep(moteMaterial);
  room.add(motes);

  // -------------------------------------------------------------- hit regions
  const hits = [
    ['hit-camera', 'camera', '打开相机', 0.62, 0.62, 0.5],
    ['hit-album', 'album', '最近的相册', 0.46, 0.4, 0.3],
    ['hit-collection', 'collection', '展示柜', 0.7, 0.4, 0.34]
  ];
  hits.forEach(([name, action, label, w, h, d]) => {
    const at = anchorOf(name);
    if (!at) return;
    const hit = invisibleHit(w, h, d, at, action, label);
    hit.name = `${name}-region`;
    keep(hit.geometry);
    keep(hit.material);
    room.add(hit);
    interactive.push(hit);
  });
  interactive.push(book);

  const desk = find('station-desk') || new THREE.Object3D();
  const cabinet = find('station-cabinet') || new THREE.Object3D();
  const vanity = find('station-vanity') || new THREE.Object3D();
  [desk, cabinet, vanity].forEach(station => {
    if (!station.parent) {
      station.position.copy(to3(0, 0, 0));
      room.add(station);
    }
  });

  function dispose() {
    room.traverse(node => {
      if (node.isMesh || node.isPoints) {
        if (node.geometry && !resources.has(node.geometry)) node.geometry.dispose();
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        (materials || []).forEach(material => {
          if (!material) return;
          Object.keys(material).forEach(key => {
            const value = material[key];
            if (value && value.isTexture && !resources.has(value)) value.dispose();
          });
          material.dispose();
        });
      }
    });
    resources.forEach(item => item.dispose?.());
    screenIdle.dispose();
    room.clear();
  }

  return {
    room, desk, cabinet, vanity, book, mirror, mirrorExtents,
    screen, screenIdle, motes, curtains, interactive,
    ready: true, dispose
  };
}

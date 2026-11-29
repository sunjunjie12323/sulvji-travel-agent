import * as THREE from './vendor/three.module.js'

// 桌上的旅行绘本：竖版，深墨绿皮封面 + 米色书页 + 烫金字 + 书签丝带。
// 之前那本宽 2.74、深 2.34 是横着建的，比例和翻开的手账对不上；这里按竖版重做。
// 单靠一块薄荷绿的圆角板看着像鼠标垫，所以厚度、纸边、书脊、丝带都要能看见。
const mobile = matchMedia('(max-width: 820px), (prefers-reduced-motion: reduce)').matches

// 局部坐标：x = 书宽，y = 书高（旋转后指向桌面纵深），z = 书厚（旋转后朝上）
const W = 2.10
const H = 4.20

function roundRect(w, h, r) {
  const s = new THREE.Shape()
  const x = -w / 2
  const y = -h / 2
  s.moveTo(x + r, y)
  s.lineTo(x + w - r, y)
  s.quadraticCurveTo(x + w, y, x + w, y + r)
  s.lineTo(x + w, y + h - r)
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  s.lineTo(x + r, y + h)
  s.quadraticCurveTo(x, y + h, x, y + h - r)
  s.lineTo(x, y + r)
  s.quadraticCurveTo(x, y, x + r, y)
  return s
}

function slab(w, h, d, r, mat) {
  const geo = new THREE.ExtrudeGeometry(roundRect(w, h, r), {
    depth: d,
    bevelEnabled: true,
    bevelSize: r * 0.55,
    bevelThickness: r * 0.32,
    bevelSegments: mobile ? 2 : 4,
    curveSegments: mobile ? 5 : 10,
  })
  geo.center()
  const mesh = new THREE.Mesh(geo, mat)
  mesh.castShadow = true
  mesh.receiveShadow = true
  return mesh
}

function textPlane(text, { canvasW, canvasH, color, font, planeW, planeH }) {
  const c = document.createElement('canvas')
  c.width = canvasW
  c.height = canvasH
  const ctx = c.getContext('2d')
  ctx.clearRect(0, 0, canvasW, canvasH)
  ctx.fillStyle = color
  ctx.font = font
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, canvasW / 2, canvasH / 2)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = mobile ? 1 : 4
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(planeW, planeH), mat)
  mesh.renderOrder = 5
  return mesh
}

// 皮革颗粒：给封面一点粗糙度变化，不然深绿在光下就是一整片纯色塑料
function leatherMaps() {
  const size = mobile ? 64 : 128
  const c = document.createElement('canvas')
  c.width = c.height = size
  const ctx = c.getContext('2d')
  const img = ctx.createImageData(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const h = Math.sin((x + 11) * 12.9898 + (y + 23) * 78.233) * 43758.5453
      const n = Math.floor(((h - Math.floor(h)) * 30) + 110)
      img.data[i] = img.data[i + 1] = img.data[i + 2] = n
      img.data[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(6, 6)
  return tex
}

export function createUprightJournal() {
  const root = new THREE.Group()
  root.name = 'upright-travel-journal'

  const grain = leatherMaps()
  const leather = new THREE.MeshStandardMaterial({
    color: 0x18332a, roughness: 0.9, metalness: 0,
    bumpMap: grain, bumpScale: 0.006,
  })
  const leatherDark = new THREE.MeshStandardMaterial({ color: 0x142b22, roughness: 0.86, metalness: 0 })
  const paper = new THREE.MeshStandardMaterial({ color: 0xe3cda6, roughness: 0.95, metalness: 0 })
  const paperEdge = new THREE.MeshStandardMaterial({ color: 0xd6bd8f, roughness: 0.96, metalness: 0 })

  // 封底 / 纸垛 / 封面：三层要有明确厚度，从斜上方才看得出这是一本压实的书
  const back = slab(W - 0.04, H - 0.04, 0.09, 0.025, leather)
  back.name = 'back-cover'
  back.position.set(0, 0, -0.125)
  root.add(back)

  const pages = slab(W - 0.14, H - 0.16, 0.165, 0.018, paper)
  pages.name = 'page-block'
  pages.position.set(0, 0, -0.045)
  root.add(pages)

  // 纸边：比纸垛大一圈、薄薄一片，露出书页的白边
  const edge = slab(W - 0.10, H - 0.12, 0.02, 0.015, paperEdge)
  edge.name = 'page-edge'
  edge.position.set(0, 0, 0.045)
  root.add(edge)

  const cover = slab(W, H, 0.10, 0.025, leather)
  cover.name = 'front-cover'

  // 封面正面直接铺实拍的皮面（烫金书名、压线、四角花饰都在图上）。
  // 纯程序化材质堆到头也只是"一块塑料"，这是之前一直不像书的原因。
  const coverTex = new THREE.TextureLoader().load('./assets/room/journal-cover.jpg')
  coverTex.colorSpace = THREE.SRGBColorSpace
  coverTex.anisotropy = mobile ? 1 : 8
  const coverFace = new THREE.Mesh(
    new THREE.PlaneGeometry(W - 0.015, H - 0.015),
    new THREE.MeshStandardMaterial({ map: coverTex, roughness: 0.55, metalness: 0.03 })
  )
  coverFace.name = 'cover-face'
  coverFace.receiveShadow = true

  // 封面必须挂在书脊上的铰链上，否则点书之后只能把整本推近、翻不开。
  // hinge 的 z 由物理每帧写成 0.02+0.04*progress，所以封面在这里要退 0.02。
  const hinge = new THREE.Group()
  hinge.name = 'cover-hinge'
  hinge.position.set(-W / 2, 0, 0.02)
  cover.position.set(W / 2, 0, 0.035)
  coverFace.position.set(W / 2, 0, 0.0946)
  hinge.add(cover, coverFace)
  root.add(hinge)

  // 书脊：半圆压在封面左侧，比封面高一点，像真的书脊鼓起来
  const spine = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.062, H - 0.01, 18), leatherDark)
  spine.name = 'spine'
  spine.position.set(-W / 2 + 0.012, 0, 0.02)
  spine.scale.set(1, 1, 1.2)
  spine.castShadow = true
  root.add(spine)

  // 书签丝带
  const ribbonMat = new THREE.MeshStandardMaterial({ color: 0x8c3b2e, roughness: 0.92, metalness: 0 })
  const ribbon = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.86, 0.006), ribbonMat)
  ribbon.name = 'bookmark-ribbon'
  ribbon.position.set(0.42, -H / 2 - 0.30, -0.055)
  ribbon.rotation.x = -0.12
  ribbon.castShadow = true
  root.add(ribbon)

  // 开书动画的物理骨架：只保留铰链这一个活动件，弹簧参数沿用旧绘本的手感。
  // strapLocked 必须为 false —— 新书的书签丝带是装饰，不参与锁扣。
  root.userData.bookRig = {
    hinge,
    coverContent: coverFace,
    closureWrap: null,
    strapHinge: null,
    charmPivot: null,
    openProgress: 0,
    targetOpen: 0,
    angle: 0,
    angularVelocity: 0,
    coverSpring: 34,
    coverDamping: 9.5,
    minAngle: 0,
    maxAngle: Math.PI * 0.93,
    strapLocked: false,
    strapReleaseAt: 0.08,
    strapAngle: 0,
    strapVelocity: 0,
    strapTargetAngle: 0,
    strapSpring: 46,
    strapDamping: 10.8,
    strapLockKick: 0,
    maxStrapVelocity: 5.2,
    charmAngle: 0,
    charmVelocity: 0,
    charmRestAngle: 0,
    charmLength: 0.42,
    charmDamping: 2.8,
    maxCoverVelocity: 7.5,
    maxCharmVelocity: 3.8,
    accumulator: 0,
    fixedStep: 1 / 120,
    maxSubSteps: 8,
    sleeping: true,
    sleepTimer: 0,
    sleepDelay: 0.18,
    sleepAngleEpsilon: 0.012,
    sleepVelocityEpsilon: 0.028,
    strapPulse: 0,
    lastEvent: 'idle',
  }

  return root
}


import * as THREE from './vendor/three.module.js'

const mobileLowPower = matchMedia('(max-width: 820px), (prefers-reduced-motion: reduce)').matches
const bevelSegments = mobileLowPower ? 2 : 3
const radialSegments = mobileLowPower ? 14 : 20

const MAT = {
  mintLeather: new THREE.MeshPhysicalMaterial({ color: 0x82b096, roughness: 0.88, metalness: 0, clearcoat: 0.04, clearcoatRoughness: 0.7, sheen: 0, sheenColor: new THREE.Color(0xb9ddc9) }),
  mintDark: new THREE.MeshStandardMaterial({ color: 0x3b705a, roughness: 0.74, metalness: 0 }),
  mintRelief: new THREE.MeshStandardMaterial({ color: 0x568d74, roughness: 0.68, metalness: 0 }),
  page: new THREE.MeshStandardMaterial({ color: 0xe7d3ad, roughness: 0.9, metalness: 0 }),
  pageShade: new THREE.MeshStandardMaterial({ color: 0xd9c396, roughness: 0.95, metalness: 0 }),
  liner: new THREE.MeshStandardMaterial({ color: 0xc6dece, roughness: 0.9, metalness: 0 }),
  paperLine: new THREE.MeshBasicMaterial({ color: 0xd9c49a }),
  snap: new THREE.MeshPhysicalMaterial({ color: 0xb8c55c, roughness: 0.24, metalness: 0, clearcoat: 0.72, clearcoatRoughness: 0.18 }),
  cord: new THREE.MeshStandardMaterial({ color: 0xb86c32, roughness: 0.82 }),
  pinecone: new THREE.MeshStandardMaterial({ color: 0x8e512d, roughness: 0.86, metalness: 0 }),
  pineconeScales: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, metalness: 0, vertexColors: true }),
  shadow: new THREE.MeshBasicMaterial({ color: 0x3a2f25, transparent: true, opacity: 0.08, depthWrite: false }),
}

const ownedTextures = new Set()
const ownedGeometries = new Set()
const ownedMaterials = new Set(Object.values(MAT))

function rememberGeometry(geo) { ownedGeometries.add(geo); return geo }
function rememberMaterial(mat) { ownedMaterials.add(mat); return mat }

function makeGrainTexture(size = 96) {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  const image = ctx.createImageData(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const wave = Math.sin(x * 0.42) * 5 + Math.sin(y * 0.57) * 4
      const hash = ((x * 17 + y * 31 + x * y * 7) % 19) - 9
      const value = Math.max(88, Math.min(168, 128 + wave + hash))
      image.data[i] = value
      image.data[i + 1] = value
      image.data[i + 2] = value
      image.data[i + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(8, 8)
  texture.generateMipmaps = false
  texture.minFilter = THREE.LinearFilter
  ownedTextures.add(texture)
  return texture
}

function makeMaterialField({ size = 128, base = 128, variation = 18, fiber = 0, seed = 17, repeat = 6 } = {}) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')
  const image = ctx.createImageData(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const hash = Math.sin((x + seed) * 12.9898 + (y + seed) * 78.233) * 43758.5453
      const noise = (hash - Math.floor(hash)) * 2 - 1
      const directional = fiber ? Math.sin(y * fiber) * variation * 0.22 + Math.sin(y * fiber * 0.37) * variation * 0.12 : 0
      const value = Math.max(0, Math.min(255, base + noise * variation + directional))
      image.data[i] = image.data[i + 1] = image.data[i + 2] = value
      image.data[i + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(repeat, repeat)
  texture.generateMipmaps = false
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  ownedTextures.add(texture)
  return texture
}

// 使用 img2threejs 提取的粗糙度范围与频率信息，重建无语义污染的程序材质场。
const leatherRoughness = makeMaterialField({ size: mobileLowPower ? 64 : 128, base: 184, variation: 22, seed: 29, repeat: 7 })
const leatherBump = makeMaterialField({ size: mobileLowPower ? 64 : 128, base: 128, variation: 16, seed: 41, repeat: 9 })
const paperRoughness = makeMaterialField({ size: 96, base: 222, variation: 12, fiber: .52, seed: 53, repeat: 4 })
const paperBump = makeMaterialField({ size: 96, base: 128, variation: 9, fiber: .74, seed: 67, repeat: 5 })

MAT.mintLeather.roughnessMap = leatherRoughness
MAT.mintLeather.bumpMap = leatherBump
MAT.mintLeather.bumpScale = mobileLowPower ? .008 : .014
MAT.mintLeather.needsUpdate = true
MAT.page.roughnessMap = paperRoughness
MAT.page.bumpMap = paperBump
MAT.page.bumpScale = mobileLowPower ? .004 : .007
MAT.page.needsUpdate = true
MAT.pinecone.roughnessMap = null
MAT.pinecone.normalMap = null
MAT.pinecone.aoMap = null
MAT.pinecone.needsUpdate = true

function loadImageTexture(path) {
  const texture = new THREE.TextureLoader().load(path)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = mobileLowPower ? 1 : 4
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  ownedTextures.add(texture)
  return texture
}
const leftPageTexture = loadImageTexture('./assets/formal/book-left.webp')
const rightPageTexture = loadImageTexture('./assets/formal/book-right.webp')
const leftPageMaterial = rememberMaterial(new THREE.MeshBasicMaterial({ map: leftPageTexture, transparent: true, toneMapped: false, side: THREE.DoubleSide }))
const rightPageMaterial = rememberMaterial(new THREE.MeshBasicMaterial({ map: rightPageTexture, transparent: true, toneMapped: false, side: THREE.DoubleSide }))

function roundedBox(w, h, d, r = 0.08, mat = MAT.mintLeather, bevel = true) {
  const shape = new THREE.Shape()
  const x = -w / 2, y = -h / 2
  shape.moveTo(x + r, y)
  shape.lineTo(x + w - r, y)
  shape.quadraticCurveTo(x + w, y, x + w, y + r)
  shape.lineTo(x + w, y + h - r)
  shape.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  shape.lineTo(x + r, y + h)
  shape.quadraticCurveTo(x, y + h, x, y + h - r)
  shape.lineTo(x, y + r)
  shape.quadraticCurveTo(x, y, x + r, y)
  const geo = rememberGeometry(new THREE.ExtrudeGeometry(shape, {
    depth: d,
    bevelEnabled: bevel,
    bevelSize: bevel ? r * 0.3 : 0,
    bevelThickness: bevel ? r * 0.22 : 0,
    bevelSegments,
    curveSegments: mobileLowPower ? 5 : 8,
  }))
  geo.center()
  if (geo.attributes.uv && !geo.attributes.uv2) {
    geo.setAttribute('uv2', geo.attributes.uv.clone())
  }
  const mesh = new THREE.Mesh(geo, mat)
  mesh.castShadow = true
  mesh.receiveShadow = true
  return mesh
}

function capsule(w, h, d, mat) {
  return roundedBox(w, h, d, Math.min(w, h) * 0.34, mat)
}

function add(group, obj, x, y, z, rx = 0, ry = 0, rz = 0) {
  obj.position.set(x, y, z)
  obj.rotation.set(rx, ry, rz)
  group.add(obj)
  return obj
}

function makeTextSprite(text, { color = '#4f8b73', font = 'bold 88px system-ui', w = 512, h = 160, planeW = 1.8, planeH = 0.58 } = {}) {
  const canvas = document.createElement('canvas')
  canvas.width = mobileLowPower ? Math.round(w * 0.72) : w
  canvas.height = mobileLowPower ? Math.round(h * 0.72) : h
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = color
  const px = Math.round((parseInt(font, 10) || 88) * (mobileLowPower ? 0.72 : 1))
  ctx.font = font.replace(/\d+px/, `${px}px`)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const lines = text.split('\n')
  lines.forEach((line, i) => ctx.fillText(line, canvas.width / 2, canvas.height / 2 + (i - (lines.length - 1) / 2) * px * 0.8))
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.generateMipmaps = false
  tex.minFilter = THREE.LinearFilter
  ownedTextures.add(tex)
  const mat = rememberMaterial(new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: true, side: THREE.FrontSide }))
  const plane = new THREE.Mesh(rememberGeometry(new THREE.PlaneGeometry(planeW, planeH)), mat)
  plane.renderOrder = 4
  return plane
}

function makeEmbossedStroke(points, radius, material, name) {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal')
  const stroke = new THREE.Mesh(
    rememberGeometry(new THREE.TubeGeometry(curve, mobileLowPower ? 18 : 30, radius, 6, false)),
    material,
  )
  stroke.name = name
  stroke.castShadow = !mobileLowPower
  return stroke
}

function makeMountain() {
  const group = new THREE.Group()
  const relief = rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x3f7d63, roughness: 0.82 }))
  const highlight = rememberMaterial(new THREE.MeshStandardMaterial({ color: 0xa9cfba, roughness: 0.9 }))
  const ridges = [
    [
      new THREE.Vector3(-0.58, -0.14, 0), new THREE.Vector3(-0.42, -0.02, 0.003),
      new THREE.Vector3(-0.27, 0.22, 0.005), new THREE.Vector3(-0.08, -0.01, 0.003),
      new THREE.Vector3(0.09, 0.18, 0.005), new THREE.Vector3(0.24, -0.02, 0.003),
      new THREE.Vector3(0.39, 0.25, 0.005), new THREE.Vector3(0.58, -0.14, 0),
    ],
    [
      new THREE.Vector3(-0.56, -0.17, -0.002), new THREE.Vector3(-0.27, -0.12, 0),
      new THREE.Vector3(0.02, -0.16, 0), new THREE.Vector3(0.29, -0.1, 0),
      new THREE.Vector3(0.56, -0.17, -0.002),
    ],
  ]
  group.add(makeEmbossedStroke(ridges[0], 0.012, relief, 'mountain-outline'))
  group.add(makeEmbossedStroke(ridges[1], 0.007, relief, 'mountain-ground-line'))
  group.add(makeEmbossedStroke([
    new THREE.Vector3(-0.36, 0.03, 0.009), new THREE.Vector3(-0.27, 0.15, 0.011),
    new THREE.Vector3(-0.2, 0.07, 0.009),
  ], 0.006, highlight, 'mountain-snow-line-left'))
  group.add(makeEmbossedStroke([
    new THREE.Vector3(0.29, 0.07, 0.009), new THREE.Vector3(0.39, 0.18, 0.011),
    new THREE.Vector3(0.48, 0.05, 0.009),
  ], 0.006, highlight, 'mountain-snow-line-right'))
  return group
}

function makePineTree() {
  const group = new THREE.Group()
  const relief = rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x386b56, roughness: 0.84 }))
  group.add(makeEmbossedStroke([
    new THREE.Vector3(0, -0.25, 0), new THREE.Vector3(-0.005, -0.03, 0.004),
    new THREE.Vector3(0, 0.23, 0),
  ], 0.012, relief, 'pine-trunk'))
  const widths = [0.19, 0.25, 0.31, 0.36]
  widths.forEach((width, index) => {
    const y = 0.12 - index * 0.1
    group.add(makeEmbossedStroke([
      new THREE.Vector3(0, y + 0.055, 0.004),
      new THREE.Vector3(-width * 0.48, y - 0.04, 0),
      new THREE.Vector3(0, y + 0.005, 0.003),
      new THREE.Vector3(width * 0.48, y - 0.04, 0),
    ], 0.01, relief, `pine-bough-${index}`))
  })
  return group
}

function makePageLines() {
  const group = new THREE.Group()
  group.name = 'page-edge-detail'
  const geo = rememberGeometry(new THREE.BoxGeometry(1, 1, 1))
  const count = mobileLowPower ? 14 : 22
  const lines = new THREE.InstancedMesh(geo, MAT.paperLine, count)
  const dummy = new THREE.Object3D()
  for (let i = 0; i < count; i++) {
    dummy.position.set(0.1, -1.21 + i * (0.17 / count), -0.014)
    dummy.scale.set(2.42, 0.0034, 0.005)
    dummy.updateMatrix()
    lines.setMatrixAt(i, dummy.matrix)
  }
  lines.instanceMatrix.needsUpdate = true
  lines.name = 'page-lines'
  group.add(lines)

  const sideGeo = rememberGeometry(new THREE.BoxGeometry(1, 1, 1))
  const sideLines = new THREE.InstancedMesh(sideGeo, MAT.paperLine, 6)
  for (let i = 0; i < 6; i++) {
    dummy.position.set(1.37, -0.2 + i * 0.28, -0.035)
    dummy.scale.set(0.006, 0.19, 0.006)
    dummy.updateMatrix()
    sideLines.setMatrixAt(i, dummy.matrix)
  }
  sideLines.instanceMatrix.needsUpdate = true
  sideLines.name = 'page-side-lines'
  group.add(sideLines)
  return group
}

function makePineconeScaleGeometry() {
  const shape = new THREE.Shape()
  shape.moveTo(0, 0.036)
  shape.bezierCurveTo(-0.025, 0.019, -0.026, -0.014, 0, -0.034)
  shape.bezierCurveTo(0.026, -0.014, 0.025, 0.019, 0, 0.036)
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.008,
    bevelEnabled: true,
    bevelSize: 0.003,
    bevelThickness: 0.002,
    bevelSegments: 1,
    curveSegments: 5,
  })
  geometry.center()
  return rememberGeometry(geometry)
}

function makePinecone() {
  const group = new THREE.Group()
  const profile = [
    new THREE.Vector2(0.012, -0.11),
    new THREE.Vector2(0.052, -0.075),
    new THREE.Vector2(0.067, -0.012),
    new THREE.Vector2(0.058, 0.06),
    new THREE.Vector2(0.032, 0.12),
    new THREE.Vector2(0.008, 0.145),
  ]
  const core = new THREE.Mesh(rememberGeometry(new THREE.LatheGeometry(profile, radialSegments, 0, Math.PI * 2)), MAT.pinecone)
  core.name = 'pinecone-core'
  core.rotation.x = Math.PI
  group.add(core)

  const crown = new THREE.Mesh(
    rememberGeometry(new THREE.CylinderGeometry(0.014, 0.024, 0.045, 7)),
    rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x6f4328, roughness: 0.92 })),
  )
  crown.name = 'pinecone-stem'
  add(group, crown, 0, 0.153, 0)

  const rows = mobileLowPower ? 5 : 6
  const scaleGeometry = makePineconeScaleGeometry()
  const rowMaterials = [0x7b442a, 0x8b4d2c, 0x9b5a31, 0xaa6738, 0xb87642, 0xc0854d]
    .slice(0, rows)
    .map((color, index) => rememberMaterial(new THREE.MeshStandardMaterial({
      color,
      roughness: 0.9 - index * 0.012,
      metalness: 0,
    })))
  for (let row = 0; row < rows; row++) {
    const t = row / Math.max(rows - 1, 1)
    const y = 0.105 - t * 0.185
    const widest = Math.sin((t * 0.82 + 0.08) * Math.PI)
    const bodyRadius = 0.025 + widest * 0.032
    const count = mobileLowPower ? 6 : (row < 2 ? 7 : 8)
    for (let column = 0; column < count; column++) {
      const angle = column / count * Math.PI * 2 + row * 0.45
      const scale = new THREE.Mesh(scaleGeometry, rowMaterials[row])
      scale.name = `pinecone-scale-${row}-${column}`
      scale.position.set(Math.cos(angle) * bodyRadius, y, Math.sin(angle) * bodyRadius)
      scale.rotation.order = 'YXZ'
      scale.rotation.set(0.18 + t * 0.16, angle + Math.PI / 2, -0.05)
      const size = 0.72 + widest * 0.2
      scale.scale.set(size, size * 0.88, 0.58)
      scale.castShadow = !mobileLowPower
      group.add(scale)
    }
  }
  group.rotation.z = -0.05
  return group
}

function makeCoverAssembly() {
  const hinge = new THREE.Group()
  hinge.name = 'cover-hinge'
  hinge.position.set(-1.46, 0.03, 0.02)

  const coverContent = new THREE.Group()
  coverContent.name = 'front-cover-assembly'
  coverContent.position.x = 1.46
  hinge.add(coverContent)

  const liner = roundedBox(2.63, 2.23, 0.045, 0.05, MAT.liner)
  liner.name = 'front-liner'
  liner.position.z = -0.085
  coverContent.add(liner)
  const leftPageBacking = roundedBox(2.42, 1.94, 0.014, 0.065, MAT.page, false)
  leftPageBacking.name = 'left-page-backing'
  add(coverContent, leftPageBacking, 0.08, -0.09, -0.116)
  const leftPage = new THREE.Mesh(rememberGeometry(new THREE.PlaneGeometry(2.28, 1.78)), leftPageMaterial)
  leftPage.name = 'left-travel-journal-page'
  leftPage.rotation.set(0, 0, 0)
  leftPage.scale.x = -1
  add(coverContent, leftPage, 0.08, -0.09, -0.142)

  const front = roundedBox(2.74, 2.34, 0.15, 0.06, MAT.mintLeather)
  front.name = 'front-cover'
  front.position.z = 0.015
  coverContent.add(front)

  const hingeRail = new THREE.Mesh(rememberGeometry(new THREE.CylinderGeometry(0.06, 0.06, 2.12, 12)), MAT.mintDark)
  hingeRail.rotation.z = Math.PI / 2
  add(coverContent, hingeRail, -1.29, 0.03, -0.02)
  hingeRail.name = 'front-hinge-rail'

  const stitchMat = rememberMaterial(new THREE.MeshBasicMaterial({ color: 0x39705c, transparent: true, opacity: 0.55 }))
  add(coverContent, new THREE.Mesh(rememberGeometry(new THREE.BoxGeometry(2.24, 0.022, 0.006)), stitchMat), -0.02, 1.02, 0.098)
  add(coverContent, new THREE.Mesh(rememberGeometry(new THREE.BoxGeometry(2.24, 0.022, 0.006)), stitchMat), -0.02, -0.92, 0.098)
  add(coverContent, new THREE.Mesh(rememberGeometry(new THREE.BoxGeometry(0.022, 1.82, 0.006)), stitchMat), -1.2, 0.04, 0.098)
  add(coverContent, new THREE.Mesh(rememberGeometry(new THREE.BoxGeometry(0.022, 1.82, 0.006)), stitchMat), 1.17, 0.04, 0.098)

  const emblem = new THREE.Group()
  emblem.name = 'cover-emblem'
  add(emblem, makePineTree(), -0.42, 0.1, 0)
  add(emblem, makeMountain(), 0.22, 0.05, 0)
  emblem.scale.setScalar(0.67)
  // 书整体转成竖放之后，封面内容也跟着转 90 度；emblem 和书名各自反向转回来，
  // 山和字才立得住，不会被侧过来读。
  emblem.rotation.z = Math.PI / 2
  add(coverContent, emblem, -0.66, 0.16, 0.128)

  const title = makeTextSprite('我的旅行绘本', {
    w: 900, h: 150, color: '#2f6350',
    font: 'bold 92px PingFang SC, Microsoft YaHei, sans-serif', planeW: 1.74, planeH: 0.31,
  })
  title.rotation.z = Math.PI / 2
  add(coverContent, title, 0, -0.34, 0.13)

  const subTitle = makeTextSprite('把旅途写成一本书', {
    w: 900, h: 96, color: '#3c7259',
    font: '600 54px PingFang SC, Microsoft YaHei, sans-serif', planeW: 1.24, planeH: 0.2,
  })
  subTitle.rotation.z = Math.PI / 2
  add(coverContent, subTitle, 0, -0.72, 0.128)

  const strapUnder = capsule(0.31, 0.115, 0.008, MAT.mintDark)
  strapUnder.name = 'closure-strap-underlap'
  add(coverContent, strapUnder, 1.225, 0.22, 0.065)
  const strap = capsule(0.34, 0.12, 0.012, MAT.mintLeather)
  strap.name = 'closure-strap'
  add(coverContent, strap, 1.08, 0.22, 0.098)
  const snap = new THREE.Mesh(rememberGeometry(new THREE.CylinderGeometry(0.027, 0.027, 0.008, radialSegments)), MAT.snap)
  snap.rotation.x = Math.PI / 2
  snap.name = 'snap-button'
  add(coverContent, snap, 1.1, 0.22, 0.111)

  return { hinge, coverContent }
}

export function createMintTravelBookModel() {
  const root = new THREE.Group()
  root.name = 'MintTravelBook'

  // 接触阴影由场景灯光/地面负责，禁止作为模型子节点，否则根节点旋转时会变成竖直椭圆。
  const backCover = roundedBox(2.72, 2.34, 0.14, 0.06, MAT.mintLeather)
  backCover.name = 'back-cover'
  add(root, backCover, 0, -0.05, -0.23)

  const backLiner = roundedBox(2.61, 2.21, 0.035, 0.05, MAT.liner)
  backLiner.name = 'back-liner'
  add(root, backLiner, 0.02, -0.07, -0.145)

  const pageBlock = roundedBox(2.55, 2.08, 0.17, 0.03, MAT.page)
  pageBlock.name = 'page-block'
  add(root, pageBlock, 0.055, -0.15, -0.055)

  // 顶页略大于页芯且仅有轻薄起伏，让跨页像纸张而不是直立硬板。
  const topPage = roundedBox(2.46, 1.98, 0.012, 0.02, MAT.page, false)
  topPage.name = 'top-page-sheet'
  add(root, topPage, 0.055, -0.12, 0.041)
  const rightPage = new THREE.Mesh(rememberGeometry(new THREE.PlaneGeometry(2.28, 1.78)), rightPageMaterial)
  rightPage.name = 'right-travel-journal-page'
  add(root, rightPage, 0.08, -0.12, 0.049)
  const gutter = capsule(0.038, 1.87, 0.016, MAT.pageShade)
  gutter.name = 'inner-gutter'
  add(root, gutter, -1.2, -0.12, 0.052)
  const pageForeEdge = roundedBox(0.032, 1.94, 0.135, 0.008, MAT.pageShade)
  pageForeEdge.name = 'page-fore-edge'
  add(root, pageForeEdge, 1.315, -0.15, -0.055)
  root.add(makePageLines())

  const spine = new THREE.Mesh(rememberGeometry(new THREE.CylinderGeometry(0.075, 0.075, 2.34, radialSegments)), MAT.mintLeather)
  spine.rotation.z = Math.PI / 2
  spine.name = 'spine'
  add(root, spine, -1.33, 0.03, -0.03)

  const ringGeo = rememberGeometry(new THREE.TorusGeometry(0.095, 0.010, 5, 14, Math.PI * 1.35))
  const rings = new THREE.InstancedMesh(ringGeo, MAT.mintDark, 4)
  const ringDummy = new THREE.Object3D()
  for (let i = 0; i < 4; i++) {
    ringDummy.position.set(-1.34, 0.68 - i * 0.43, -0.015)
    ringDummy.rotation.set(Math.PI / 2, 0, Math.PI / 2)
    ringDummy.updateMatrix()
    rings.setMatrixAt(i, ringDummy.matrix)
  }
  rings.instanceMatrix.needsUpdate = true
  rings.name = 'spine-binding-rings'
  root.add(rings)

  const { hinge, coverContent } = makeCoverAssembly()
  root.add(hinge)

  // 封底锚点固定；翻片以右侧书口为铰链连续折回，避免旋转整个组件造成漂浮。
  const closureWrap = new THREE.Group()
  closureWrap.name = 'closure-wrap-assembly'
  closureWrap.position.set(1.22, 0.22, -0.31)
  root.add(closureWrap)
  const backAnchor = capsule(0.29, 0.125, 0.012, MAT.mintDark)
  backAnchor.name = 'closure-back-anchor'
  backAnchor.position.set(0, 0, 0)
  closureWrap.add(backAnchor)
  const strapHinge = new THREE.Group()
  strapHinge.name = 'closure-strap-hinge'
  strapHinge.position.set(0.175, 0, 0.01)
  closureWrap.add(strapHinge)
  const edgeBridge = roundedBox(0.028, 0.105, 0.4, 0.012, MAT.mintLeather, false)
  edgeBridge.name = 'closure-edge-bridge'
  add(strapHinge, edgeBridge, 0.015, 0, 0.2)
  const foldLeaf = capsule(0.21, 0.118, 0.01, MAT.mintLeather)
  foldLeaf.name = 'closure-fold-leaf'
  add(strapHinge, foldLeaf, -0.075, 0, 0.445)

  // 挂件以封底侧边为真实挂点，绳与松果共享同一摆锤 pivot。
  const charmPivot = new THREE.Group()
  charmPivot.name = 'charm-pivot'
  charmPivot.position.set(1.46, -0.1, -0.2)
  root.add(charmPivot)
  const cordCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.05, -0.22, 0.015),
    new THREE.Vector3(0.015, -0.5, 0.05),
  ])
  const cord = new THREE.Mesh(rememberGeometry(new THREE.TubeGeometry(cordCurve, 16, 0.014, 6, false)), MAT.cord)
  cord.name = 'charm-cord'
  charmPivot.add(cord)
  const pinecone = makePinecone()
  pinecone.name = 'pinecone-charm'
  add(charmPivot, pinecone, 0.05, -0.62, 0.06, -0.18, 0.18)

  // 整本书压薄：0.46 单位的书厚等于 6.5 厘米，摆在桌上像鞋盒。沿书厚方向
  // 收到 0.58，约 3.7 厘米，才像一本 35 厘米的画册。
  const body = new THREE.Group()
  body.name = 'book-body'
  while (root.children.length) body.add(root.children[0])
  body.scale.z = 0.58
  root.add(body)

  root.traverse(obj => {
    if (obj.geometry?.attributes?.uv && !obj.geometry.attributes.uv2) {
      obj.geometry.setAttribute('uv2', obj.geometry.attributes.uv.clone())
    }
  })

  root.userData.bookRig = {
    hinge,
    coverContent,
    closureWrap,
    strapHinge,
    charmPivot,
    openProgress: 0,
    targetOpen: 0,
    angle: 0,
    angularVelocity: 0,
    coverSpring: 34,
    coverDamping: 9.5,
    minAngle: 0,
    maxAngle: Math.PI * 0.93,
    strapLocked: true,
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
  root.userData.sculptRuntime = {
    assetId: 'mint-travel-book',
    nodes: ['cover-hinge', 'front-cover', 'front-liner', 'back-cover', 'back-liner', 'page-block', 'top-page-sheet', 'inner-gutter', 'page-fore-edge', 'spine', 'spine-binding-rings', 'closure-strap-underlap', 'closure-strap', 'closure-wrap-assembly', 'closure-strap-hinge', 'closure-edge-bridge', 'closure-back-anchor', 'closure-fold-leaf', 'cover-emblem', 'charm-pivot', 'charm-cord', 'pinecone-charm'],
    sockets: {
      hinge: [-1.46, 0.03, 0.02],
      strap: [1.28, 0.22, 0.145],
      charm: [1.35, -0.12, -0.16],
    },
    interactions: ['openCover', 'closeCover', 'highlightStickerDropZone', 'swingCharm', 'applyImpulse'],
    physics: {
      cover: { type: 'spring-damper-hinge', axis: 'Y', minAngle: 0, maxAngle: Math.PI * 0.93, softLimit: true },
      strap: { type: 'hinged-threshold-release', releaseAt: 0.08, foldAngle: -Math.PI * 0.62 },
      charm: { type: 'damped-pendulum', length: 0.62, pivot: 'charm-pivot' },
      readState: () => ({
        coverAngle: root.userData.bookRig.angle,
        coverAngularVelocity: root.userData.bookRig.angularVelocity,
        openProgress: root.userData.bookRig.openProgress,
        strapLocked: root.userData.bookRig.strapLocked,
        strapAngle: root.userData.bookRig.strapAngle,
        strapAngularVelocity: root.userData.bookRig.strapVelocity,
        charmAngle: root.userData.bookRig.charmAngle,
        charmAngularVelocity: root.userData.bookRig.charmVelocity,
        sleeping: root.userData.bookRig.sleeping,
        event: root.userData.bookRig.lastEvent,
        strapPulse: root.userData.bookRig.strapPulse,
      }),
    },
  }

  return root
}

export function setBookOpen(root, open) {
  if (!root.userData.bookRig) return
  const rig = root.userData.bookRig
  rig.targetOpen = open ? 1 : 0
  rig.sleeping = false
  rig.sleepTimer = 0
  rig.accumulator = 0
  rig.lastEvent = open ? 'opening' : 'closing'
  if (!open && rig.openProgress < 0.08) rig.strapLocked = true
}

export function applyBookImpulse(root, impulse = 0.12) {
  const rig = root.userData.bookRig
  if (!rig) return
  rig.angularVelocity += THREE.MathUtils.clamp(impulse, -0.4, 0.4)
  rig.charmVelocity += THREE.MathUtils.clamp(impulse * 1.8, -0.7, 0.7)
  rig.sleeping = false
  rig.sleepTimer = 0
  rig.accumulator = 0
  rig.lastEvent = 'impulse'
}

function stepBookPhysics(rig, dt) {
  const targetAngle = rig.targetOpen * rig.maxAngle
  const springTorque = (targetAngle - rig.angle) * rig.coverSpring
  const dampingTorque = -rig.angularVelocity * rig.coverDamping
  rig.angularVelocity += (springTorque + dampingTorque) * dt
  rig.angularVelocity = THREE.MathUtils.clamp(rig.angularVelocity, -rig.maxCoverVelocity, rig.maxCoverVelocity)
  rig.angle += rig.angularVelocity * dt

  if (rig.strapLocked && rig.targetOpen > 0 && rig.angle >= rig.strapReleaseAt) {
    rig.strapLocked = false
    rig.strapPulse = 1
    rig.strapLockKick = 0
    rig.strapVelocity -= 0.48
    rig.angularVelocity += 0.2
    rig.charmVelocity -= 0.42
    rig.lastEvent = 'strap-release'
  }
  if (rig.targetOpen === 0 && rig.angle <= rig.strapReleaseAt * 0.52 && !rig.strapLocked) {
    rig.strapLocked = true
    rig.strapPulse = 1
    rig.strapLockKick = 1
    rig.strapVelocity += 0.62
    rig.lastEvent = 'strap-lock'
  }
  if (rig.strapLocked && rig.targetOpen > 0) rig.angle = Math.min(rig.angle, rig.strapReleaseAt)
  if (rig.angle < rig.minAngle) { rig.angle = rig.minAngle; rig.angularVelocity = Math.max(0, rig.angularVelocity) * 0.24 }
  if (rig.angle > rig.maxAngle) { rig.angle = rig.maxAngle; rig.angularVelocity = Math.min(0, rig.angularVelocity) * 0.28 }

  const releaseRatio = rig.strapLocked ? 0 : THREE.MathUtils.smoothstep(rig.angle / rig.maxAngle, 0.015, 0.32)
  rig.strapTargetAngle = releaseRatio * -Math.PI * 0.46
  const strapTorque = (rig.strapTargetAngle - rig.strapAngle) * rig.strapSpring - rig.strapVelocity * rig.strapDamping
  rig.strapVelocity += strapTorque * dt
  rig.strapVelocity += -rig.angularVelocity * 0.012
  rig.strapVelocity = THREE.MathUtils.clamp(rig.strapVelocity, -rig.maxStrapVelocity, rig.maxStrapVelocity)
  rig.strapAngle += rig.strapVelocity * dt
  rig.strapAngle = THREE.MathUtils.clamp(rig.strapAngle, -Math.PI * 0.5, 0.07)
  rig.strapLockKick = Math.max(0, rig.strapLockKick - dt * 4.8)

  const gravity = 9.81
  const angularAccel = -(gravity / rig.charmLength) * Math.sin(rig.charmAngle) - rig.charmDamping * rig.charmVelocity
  rig.charmVelocity += angularAccel * dt
  rig.charmVelocity += -rig.angularVelocity * 0.018
  rig.charmVelocity = THREE.MathUtils.clamp(rig.charmVelocity, -rig.maxCharmVelocity, rig.maxCharmVelocity)
  rig.charmAngle += rig.charmVelocity * dt
  if (rig.charmAngle <= -0.45 || rig.charmAngle >= 0.45) rig.charmVelocity *= -0.28
  rig.charmAngle = THREE.MathUtils.clamp(rig.charmAngle, -0.45, 0.45)
  rig.strapPulse = Math.max(0, rig.strapPulse - dt * 3.2)
}

function applyRigPose(rig) {
  rig.openProgress = THREE.MathUtils.clamp(rig.angle / rig.maxAngle, 0, 1)
  rig.hinge.rotation.y = -rig.angle
  rig.hinge.position.z = 0.02 + rig.openProgress * 0.04
  if (rig.strapHinge) {
    const releaseProgress = THREE.MathUtils.clamp(Math.abs(rig.strapAngle) / (Math.PI * 0.46), 0, 1)
    const pulseWave = Math.sin(rig.strapPulse * Math.PI)
    const lockCompression = Math.sin(rig.strapLockKick * Math.PI) * 0.018
    rig.strapHinge.rotation.y = rig.strapAngle + pulseWave * 0.035
    rig.strapHinge.rotation.z = releaseProgress * 0.026 + rig.strapVelocity * 0.004
    rig.strapHinge.position.z = 0.01 - releaseProgress * 0.02 - lockCompression
    rig.strapHinge.position.x = 0.175 - releaseProgress * 0.014 + lockCompression * 0.28
    rig.strapHinge.scale.set(1 - Math.abs(lockCompression) * 0.9, 1 + Math.abs(lockCompression) * 0.34, 1)
  }
  if (rig.closureWrap) {
    rig.closureWrap.position.set(1.22, 0.22, -0.31)
    rig.closureWrap.rotation.set(0, 0, 0)
    rig.closureWrap.scale.setScalar(1)
    rig.closureWrap.visible = true
  }
}

export function animateMintTravelBook(root, t, delta = 1 / 30) {
  const rig = root.userData.bookRig
  if (!rig) return false
  if (rig.sleeping) return false

  rig.accumulator += Math.min(delta, 0.12)
  let steps = 0
  while (rig.accumulator >= rig.fixedStep && steps < rig.maxSubSteps) {
    stepBookPhysics(rig, rig.fixedStep)
    rig.accumulator -= rig.fixedStep
    steps += 1
  }
  if (steps >= rig.maxSubSteps) rig.accumulator = 0
  applyRigPose(rig)

  if (rig.charmPivot) rig.charmPivot.rotation.z = rig.charmAngle

  const targetAngle = rig.targetOpen * rig.maxAngle
  const settled = Math.abs(targetAngle - rig.angle) < 0.002 && Math.abs(rig.angularVelocity) < 0.01
  const strapSettled = Math.abs(rig.strapTargetAngle - rig.strapAngle) < 0.004 && Math.abs(rig.strapVelocity) < 0.018
  const charmSettled = Math.abs(rig.charmAngle - rig.charmRestAngle) < rig.sleepAngleEpsilon && Math.abs(rig.charmVelocity) < rig.sleepVelocityEpsilon
  if (settled && strapSettled && charmSettled && rig.strapPulse <= 0.01 && rig.strapLockKick <= 0.01) {
    rig.sleepTimer += delta
    if (rig.sleepTimer > rig.sleepDelay) {
      rig.sleeping = true
      rig.angularVelocity = 0
      rig.charmVelocity = 0
      rig.lastEvent = rig.targetOpen > 0 ? 'open-rest' : 'closed-rest'
    }
  } else {
    rig.sleepTimer = 0
  }
  return !rig.sleeping
}

export function disposeMintTravelBookModel(root) {
  root.traverse(obj => {
    if (obj.geometry && !ownedGeometries.has(obj.geometry)) obj.geometry.dispose()
    if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose())
  })
  ownedTextures.forEach(t => t.dispose())
  ownedGeometries.forEach(g => g.dispose())
  ownedMaterials.forEach(m => m.dispose())
  ownedTextures.clear()
  ownedGeometries.clear()
  ownedMaterials.clear()
}

export { THREE }



import { THREE } from './createMintTravelBookModel.js'

const ownedGeometries = new Set()
const ownedMaterials = new Set()
function rememberGeometry(geometry) { ownedGeometries.add(geometry); return geometry }
function rememberMaterial(material) { ownedMaterials.add(material); return material }

const MAT = {
  shelf: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0xb8ac93, roughness: 0.54, metalness: 0 })),
  shelfEdge: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0xc6aa82, roughness: 0.76, metalness: 0 })),
  mintCamera: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0xa8d2bc, roughness: 0.42, metalness: 0.02 })),
  cameraDark: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x2f3b36, roughness: 0.5, metalness: 0.05 })),
  lensGlass: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x17201e, roughness: 0.08, metalness: 0.18, transparent: true, opacity: 0.92 })),
  coral: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0xee7254, roughness: 0.55, metalness: 0 })),
  brass: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0xcaa46d, roughness: 0.3, metalness: 0.38 })),
  fabric: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x8b8070, roughness: 0.94, metalness: 0 })),
  fabricDark: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x5d554a, roughness: 0.96, metalness: 0 })),
  card: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x3f4744, roughness: 0.7, metalness: 0.02 })),
  cardLabel: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0xded9cc, roughness: 0.75, metalness: 0 })),
  screen: rememberMaterial(new THREE.MeshBasicMaterial({ color: 0x243832 })),
  glow: rememberMaterial(new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.24, depthWrite: false })),
}

function box(w, h, d, material, radius = 0.02) {
  const shape = new THREE.Shape()
  const x = -w / 2, y = -h / 2
  shape.moveTo(x + radius, y)
  shape.lineTo(x + w - radius, y)
  shape.quadraticCurveTo(x + w, y, x + w, y + radius)
  shape.lineTo(x + w, y + h - radius)
  shape.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  shape.lineTo(x + radius, y + h)
  shape.quadraticCurveTo(x, y + h, x, y + h - radius)
  shape.lineTo(x, y + radius)
  shape.quadraticCurveTo(x, y, x + radius, y)
  const geometry = rememberGeometry(new THREE.ExtrudeGeometry(shape, { depth: d, bevelEnabled: true, bevelSize: radius * 0.25, bevelThickness: radius * 0.2, bevelSegments: 2, curveSegments: 8 }))
  geometry.center()
  const mesh = new THREE.Mesh(geometry, material)
  mesh.castShadow = true
  mesh.receiveShadow = true
  return mesh
}
function add(parent, child, x, y, z, rx = 0, ry = 0, rz = 0) {
  child.position.set(x, y, z)
  child.rotation.set(rx, ry, rz)
  parent.add(child)
  return child
}
function label(text, color = '#315f4c', width = 256, height = 80) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, width, height)
  ctx.fillStyle = 'rgba(255,253,247,.94)'
  ctx.fillRect(4, 8, width - 8, height - 16)
  ctx.strokeStyle = 'rgba(79,139,115,.28)'
  ctx.lineWidth = 3
  ctx.strokeRect(5, 9, width - 10, height - 18)
  ctx.fillStyle = color
  ctx.font = '700 36px PingFang SC, Microsoft YaHei, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, width / 2, height / 2)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.generateMipmaps = false
  texture.minFilter = THREE.LinearFilter
  const material = rememberMaterial(new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }))
  return new THREE.Mesh(rememberGeometry(new THREE.PlaneGeometry(0.78, 0.24)), material)
}
function markInteractive(group, action, labelText) {
  group.userData.action = action
  group.userData.label = labelText
  group.traverse((node) => {
    node.userData.action = action
    node.userData.label = labelText
    node.userData.pickRoot = group
  })
  return group
}

function makeCamera() {
  const group = new THREE.Group()
  group.name = 'doke-camera-entry'
  add(group, box(1.42, 0.74, 0.38, MAT.mintCamera, 0.1), 0, 0, 0)
  add(group, box(0.46, 0.25, 0.18, MAT.mintCamera, 0.06), -0.38, 0.48, 0.02)
  const lensBarrel = new THREE.Mesh(rememberGeometry(new THREE.CylinderGeometry(0.22, 0.25, 0.18, 20)), MAT.cameraDark)
  lensBarrel.rotation.x = Math.PI / 2
  add(group, lensBarrel, 0, 0.03, 0.28, Math.PI / 2)
  const lens = new THREE.Mesh(rememberGeometry(new THREE.CylinderGeometry(0.16, 0.17, 0.035, 20)), MAT.lensGlass)
  lens.rotation.x = Math.PI / 2
  add(group, lens, 0, 0.03, 0.385, Math.PI / 2)
  for(let i=0;i<4;i++) {
    const ring=new THREE.Mesh(rememberGeometry(new THREE.TorusGeometry(.224-i*.013,.012,8,40)),i===3?MAT.brass:MAT.cameraDark)
    add(group,ring,0,.03,.24+i*.045)
  }
  const glint=new THREE.Mesh(rememberGeometry(new THREE.CircleGeometry(.09,24)),rememberMaterial(new THREE.MeshPhysicalMaterial({color:0x46728a,metalness:.65,roughness:.12,clearcoat:1})))
  add(group,glint,0,.03,.407)
  const rearScreen = box(0.42, 0.24, 0.026, MAT.screen, 0.04)
  rearScreen.name = 'camera-rear-screen'
  add(group, rearScreen, 0.34, 0.04, -0.206)
  const frontGrip = box(0.2, 0.42, 0.07, MAT.cameraDark, 0.035)
  frontGrip.name = 'camera-front-grip'
  add(group, frontGrip, 0.5, -0.04, 0.225)
  const shutter = new THREE.Mesh(rememberGeometry(new THREE.CylinderGeometry(0.08, 0.08, 0.045, 24)), MAT.coral)
  shutter.name = 'camera-shutter-button'
  add(group, shutter, 0.48, 0.51, 0.04)
  const dial = new THREE.Mesh(rememberGeometry(new THREE.CylinderGeometry(0.1, 0.1, 0.05, 24)), MAT.brass)
  dial.name = 'camera-mode-dial'
  add(group, dial, 0.14, 0.52, 0.03)
  add(group, label('进入相机'), 0, -0.27, 0.58, -0.05, 0, 0)
  return markInteractive(group, 'camera', '进入 Doke 相机')
}

function makeCameraBag() {
  const group = new THREE.Group()
  group.name = 'camera-bag-entry'
  add(group, box(0.88, 0.62, 0.38, MAT.fabric, 0.08), 0, 0, 0)
  add(group, box(0.8, 0.12, 0.42, MAT.fabricDark, 0.04), 0, 0.26, 0.02)
  const strapCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.46, 0.18, 0.02),
    new THREE.Vector3(-0.25, 0.72, 0.05),
    new THREE.Vector3(0.25, 0.72, 0.05),
    new THREE.Vector3(0.46, 0.18, 0.02),
  ])
  const strap = new THREE.Mesh(rememberGeometry(new THREE.TubeGeometry(strapCurve, 22, 0.026, 8, false)), MAT.fabricDark)
  strap.name = 'camera-bag-strap'
  group.add(strap)
  const buckle = new THREE.Mesh(rememberGeometry(new THREE.TorusGeometry(0.1, 0.014, 6, 18)), MAT.brass)
  buckle.scale.y = 0.62
  add(group, buckle, 0.32, 0.08, 0.23)
  add(group, label('照片包'), 0, -0.25, 0.56, -0.05, 0, 0)
  return markInteractive(group, 'album', '打开已拍照片')
}

function makeMemoryCard() {
  const group = new THREE.Group()
  group.name = 'memory-card-entry'
  add(group, box(0.56, 0.42, 0.035, MAT.card, 0.035), 0, 0, 0)
  add(group, box(0.36, 0.12, 0.014, MAT.cardLabel, 0.015), 0, 0.08, 0.028)
  for (let index = 0; index < 4; index += 1) add(group, box(0.055, 0.105, 0.012, MAT.brass, 0.006), -0.18 + index * 0.12, -0.14, 0.03)
  add(group, label('上传照片'), 0, -0.12, 0.42, -0.05, 0, 0)
  return markInteractive(group, 'upload', '上传照片')
}

export function createCameraCabinetScene() {
  const root = new THREE.Group()
  root.name = 'camera-cabinet-scene'
  root.visible = false

  const cabinet = new THREE.Group()
  cabinet.name = 'camera-display-cabinet'
  root.add(cabinet)
  const cabinetShelf = box(3.4, 0.18, 1.32, MAT.shelf, 0.06)
  cabinetShelf.name = 'camera-cabinet-shelf'
  add(cabinet, cabinetShelf, 0, -0.72, 0)
  const cabinetPlinth = box(3.54, 0.09, 1.42, MAT.shelfEdge, 0.035)
  cabinetPlinth.name = 'camera-cabinet-plinth'
  add(cabinet, cabinetPlinth, 0, -0.84, 0.02)
  add(cabinet, box(0.08, 1.1, 1.28, MAT.shelf, 0.04), -1.75, -0.2, 0)
  add(cabinet, box(0.08, 1.1, 1.28, MAT.shelf, 0.04), 1.75, -0.2, 0)
  add(cabinet, box(3.42, 0.08, 1.22, MAT.shelf, 0.04), 0, 0.42, -0.02)

  const camera = makeCamera()
  add(root, camera, -0.08, -0.28, 0.06, -0.05, -0.04, 0.01)
  const bag = makeCameraBag()
  add(root, bag, 1.18, -0.31, 0.18, -0.08, -0.18, 0.025)
  const memoryCard = makeMemoryCard()
  add(root, memoryCard, -1.2, -0.47, 0.38, -0.34, 0.12, -0.08)

  const detailGroup = new THREE.Group()
  detailGroup.name = 'camera-cabinet-detail-props'
  detailGroup.visible = false
  root.add(detailGroup)
  const cardTray = box(0.92, 0.08, 0.58, MAT.shelfEdge, 0.035)
  cardTray.name = 'memory-card-tray'
  add(root, cardTray, -1.16, -0.67, 0.18)
  const lensCap = new THREE.Mesh(rememberGeometry(new THREE.CylinderGeometry(0.17, 0.17, 0.045, 24)), MAT.cameraDark)
  lensCap.name = 'lens-cap'
  lensCap.rotation.x = Math.PI / 2
  add(detailGroup, lensCap, 0.5, -0.66, 0.4, 0, 0.08, 0)
  const photoStrip = box(0.72, 0.22, 0.018, MAT.cardLabel, 0.018)
  photoStrip.name = 'camera-photo-strip'
  add(detailGroup, photoStrip, 0.68, -0.65, 0.34, -0.18, 0.06, 0.08)
  for (let index = 0; index < 3; index += 1) {
    add(detailGroup, box(0.16, 0.14, 0.012, index === 1 ? MAT.coral : MAT.mintCamera, 0.012), 0.47 + index * 0.2, -0.65, 0.36, -0.18, 0.06, 0.08)
  }
  const lightBar = box(2.8, 0.035, 0.035, MAT.glow, 0.012)
  lightBar.name = 'cabinet-light-bar'
  add(detailGroup, lightBar, 0, 0.34, 0.5)

  const glow = new THREE.Mesh(rememberGeometry(new THREE.PlaneGeometry(3.7, 2.1)), MAT.glow)
  glow.name = 'camera-cabinet-soft-backdrop'
  add(root, glow, 0, -0.1, -0.58)

  root.userData.sceneId = 'camera'
  root.userData.detailGroup = detailGroup
  root.userData.interactiveRoots = [camera, bag, memoryCard]
  root.userData.cameraPreset = {
    position: new THREE.Vector3(0.08, 1.72, 4.15),
    target: new THREE.Vector3(-0.12, -0.28, 0.08),
  }
  return root
}

export function animateCameraCabinetScene(root) {
  if (!root?.visible) return
  root.userData.interactiveRoots?.forEach((entry) => {
    if (typeof entry.userData.restY !== 'number') entry.userData.restY = entry.position.y
    entry.position.y = entry.userData.restY
  })
}

export function disposeCameraCabinetScene() {
  ownedGeometries.forEach((geometry) => geometry.dispose())
  ownedMaterials.forEach((material) => {
    if (material.map) material.map.dispose()
    material.dispose()
  })
  ownedGeometries.clear()
  ownedMaterials.clear()
}


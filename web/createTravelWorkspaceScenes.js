
import { THREE } from './createMintTravelBookModel.js'

const ownedGeometries = new Set()
const ownedMaterials = new Set()
const ownedTextures = new Set()
const rememberGeometry = (geometry) => { ownedGeometries.add(geometry); return geometry }
const rememberMaterial = (material) => { ownedMaterials.add(material); return material }

const MAT = {
  wood: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0xc9aa7d, roughness: 0.78 })),
  woodDark: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x8e6e49, roughness: 0.84 })),
  cream: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0xf6ead3, roughness: 0.9 })),
  mint: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x92c5aa, roughness: 0.66 })),
  mintDeep: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x4f8b73, roughness: 0.62 })),
  coral: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0xee7254, roughness: 0.56 })),
  brass: rememberMaterial(new THREE.MeshPhysicalMaterial({ color: 0xcaa46d, roughness: 0.3, metalness: 0.34, clearcoat: 0.2 })),
  paper: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0xfffbf2, roughness: 0.94 })),
  dark: rememberMaterial(new THREE.MeshStandardMaterial({ color: 0x34453f, roughness: 0.72 })),
}

function box(w, h, d, material, radius = 0.035) {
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
  const geometry = rememberGeometry(new THREE.ExtrudeGeometry(shape, { depth: d, bevelEnabled: true, bevelSize: radius * 0.22, bevelThickness: radius * 0.18, bevelSegments: 2, curveSegments: 7 }))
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
function imageMaterial(path) {
  const texture = new THREE.TextureLoader().load(path)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.minFilter = THREE.LinearFilter
  ownedTextures.add(texture)
  return rememberMaterial(new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide }))
}
function makePin(colorMaterial = MAT.coral) {
  const group = new THREE.Group()
  group.name = 'atlas-map-pin'
  const stem = new THREE.Mesh(rememberGeometry(new THREE.CylinderGeometry(0.018, 0.024, 0.2, 10)), MAT.brass)
  stem.name = 'atlas-pin-stem'
  add(group, stem, 0, 0.04, 0)
  const head = new THREE.Mesh(rememberGeometry(new THREE.SphereGeometry(0.075, 14, 10)), colorMaterial)
  head.name = 'atlas-pin-head'
  add(group, head, 0, 0.16, 0)
  return group
}

function createAtlasScene() {
  const root = new THREE.Group()
  root.name = 'travel-atlas-scene'
  root.visible = false
  add(root, box(3.4, 0.18, 2.35, MAT.wood, 0.08), 0, -0.78, 0)
  add(root, box(3.1, 0.08, 2.05, MAT.cream, 0.08), 0, -0.64, 0.04)
  const provinceShape = new THREE.Shape()
  provinceShape.moveTo(-0.95, -0.38)
  provinceShape.lineTo(-0.62, -0.72)
  provinceShape.lineTo(-0.18, -0.62)
  provinceShape.lineTo(0.12, -0.82)
  provinceShape.lineTo(0.52, -0.55)
  provinceShape.lineTo(0.88, -0.62)
  provinceShape.lineTo(1.02, -0.15)
  provinceShape.lineTo(0.72, 0.12)
  provinceShape.lineTo(0.78, 0.55)
  provinceShape.lineTo(0.28, 0.76)
  provinceShape.lineTo(-0.06, 0.56)
  provinceShape.lineTo(-0.5, 0.68)
  provinceShape.lineTo(-0.82, 0.34)
  provinceShape.closePath()
  const mapMesh = new THREE.Mesh(rememberGeometry(new THREE.ExtrudeGeometry(provinceShape, { depth: 0.12, bevelEnabled: true, bevelSize: 0.035, bevelThickness: 0.025, bevelSegments: 2 })), MAT.mint)
  mapMesh.rotation.x = -Math.PI / 2
  add(root, mapMesh, 0, -0.5, 0.02, -Math.PI / 2, 0, -0.06)
  add(root, makePin(MAT.coral), -0.28, -0.36, 0.25)
  add(root, makePin(MAT.mintDeep), 0.48, -0.36, 0.05)
  add(root, makePin(MAT.coral), 0.34, -0.34, -0.48)
  const routeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.28, -0.43, 0.25),
    new THREE.Vector3(0.05, -0.43, 0.16),
    new THREE.Vector3(0.48, -0.43, 0.05),
    new THREE.Vector3(0.42, -0.43, -0.28),
    new THREE.Vector3(0.34, -0.43, -0.48),
  ])
  const route = new THREE.Mesh(rememberGeometry(new THREE.TubeGeometry(routeCurve, 30, 0.015, 6, false)), MAT.coral)
  route.name = 'travel-route-thread'
  root.add(route)
  const compass = new THREE.Group()
  compass.name = 'atlas-compass'
  const compassRing = new THREE.Mesh(rememberGeometry(new THREE.TorusGeometry(0.22, 0.022, 8, 28)), MAT.brass)
  compassRing.rotation.x = Math.PI / 2
  compass.add(compassRing)
  const compassNeedle = box(0.035, 0.32, 0.025, MAT.mintDeep, 0.01)
  add(compass, compassNeedle, 0, 0, 0.02, -Math.PI / 2, 0, 0.42)
  add(root, compass, -1.15, -0.5, -0.62)
  const ticket = box(0.66, 0.3, 0.02, MAT.paper, 0.025)
  ticket.name = 'atlas-ticket-stub'
  add(root, ticket, 1.12, -0.58, 0.58, -Math.PI / 2, 0, -0.1)
  const ticketBand = box(0.48, 0.055, 0.012, MAT.mintDeep, 0.012)
  add(root, ticketBand, 1.12, -0.565, 0.58, -Math.PI / 2, 0, -0.1)
  root.userData.sceneId = 'map'
  return root
}

function createSquareScene() {
  const root = new THREE.Group()
  root.name = 'travel-square-scene'
  root.visible = false
  add(root, box(3.5, 0.16, 1.45, MAT.wood, 0.07), 0, -0.78, 0)
  add(root, box(3.3, 0.08, 1.28, MAT.woodDark, 0.04), 0, -0.9, 0.02)
  const rackBack = box(3.28, 1.72, 0.08, MAT.cream, 0.05)
  add(root, rackBack, 0, 0.12, -0.5)
  const rail = new THREE.Mesh(rememberGeometry(new THREE.CylinderGeometry(0.025, 0.025, 2.85, 10)), MAT.brass)
  rail.rotation.z = Math.PI / 2
  rail.name = 'photo-hanging-rail'
  add(root, rail, 0, 0.72, 0.02)
  for (const x of [-1.32, 1.32]) {
    const bracket = box(0.08, 0.16, 0.5, MAT.brass, 0.018)
    bracket.name = `photo-rail-bracket-${x < 0 ? 'left' : 'right'}`
    add(root, bracket, x, 0.72, -0.23)
  }
  const photos = [
    { x: -0.78, y: 0.08, rotation: -0.08, material: imageMaterial('./assets/formal/qingyan-live.webp') },
    { x: 0.78, y: 0.12, rotation: 0.07, material: imageMaterial('./assets/formal/book-miao.webp') },
  ]
  photos.forEach((photo, index) => {
    const frame = new THREE.Group()
    frame.name = `travel-photo-frame-${index + 1}`
    add(frame, box(1.22, 1.3, 0.08, MAT.paper, 0.04), 0, 0, 0)
    const picture = new THREE.Mesh(rememberGeometry(new THREE.PlaneGeometry(1.02, 0.88)), photo.material)
    add(frame, picture, 0, 0.12, 0.055)
    add(root, frame, photo.x, photo.y, 0, 0, 0, photo.rotation)
    const clip = new THREE.Mesh(rememberGeometry(new THREE.TorusGeometry(0.09, 0.014, 6, 18, Math.PI * 1.4)), MAT.brass)
    clip.name = `photo-clip-${index + 1}`
    add(root, clip, photo.x, 0.72, 0.08, 0, Math.PI / 2, 0)
    const clipJaw = box(0.18, 0.08, 0.035, MAT.brass, 0.012)
    clipJaw.name = `photo-clip-jaw-${index + 1}`
    add(root, clipJaw, photo.x, 0.67, 0.08)
    const hanger = box(0.045, 0.09, 0.028, MAT.brass, 0.01)
    hanger.name = `photo-hanger-tab-${index + 1}`
    add(root, hanger, photo.x, 0.62, 0.065)
  })
  const note = box(0.58, 0.42, 0.02, MAT.mint, 0.035)
  note.name = 'square-sticky-note'
  add(root, note, 0.02, -0.68, 0.18, -Math.PI / 2, 0, -0.05)
  const noteLineA = box(0.38, 0.025, 0.012, MAT.mintDeep, 0.006)
  add(root, noteLineA, 0.02, -0.665, 0.18, -Math.PI / 2, 0, -0.05)
  const noteLineB = box(0.28, 0.02, 0.012, MAT.mintDeep, 0.006)
  add(root, noteLineB, -0.02, -0.662, 0.12, -Math.PI / 2, 0, -0.05)
  const ticket = box(0.48, 0.24, 0.018, MAT.paper, 0.02)
  ticket.name = 'square-ticket-stub'
  add(root, ticket, -1.28, -0.68, 0.2, -Math.PI / 2, 0, 0.08)
  const ticketStripe = box(0.36, 0.045, 0.012, MAT.coral, 0.008)
  add(root, ticketStripe, -1.28, -0.665, 0.2, -Math.PI / 2, 0, 0.08)
  root.userData.sceneId = 'square'
  return root
}

function createProfileScene() {
  const root = new THREE.Group()
  root.name = 'travel-collection-scene'
  root.visible = false
  add(root, box(3.35, 2.05, 0.88, MAT.wood, 0.09), 0, -0.02, -0.15)
  for (let index = 0; index < 3; index += 1) {
    const drawer = box(2.92, 0.48, 0.18, index === 0 ? MAT.cream : MAT.paper, 0.055)
    drawer.name = `collection-drawer-${index + 1}`
    add(root, drawer, 0, 0.55 - index * 0.62, 0.38)
    const handle = new THREE.Mesh(rememberGeometry(new THREE.TorusGeometry(0.16, 0.025, 8, 22, Math.PI)), MAT.brass)
    handle.name = `drawer-handle-${index + 1}`
    add(root, handle, 0, 0.56 - index * 0.62, 0.51)
  }
  const sticker = new THREE.Mesh(rememberGeometry(new THREE.PlaneGeometry(0.68, 0.5)), imageMaterial('./assets/formal/qingyan-sticker.webp'))
  add(root, sticker, -0.85, 0.58, 0.51, 0, 0, -0.08)
  const card = box(0.68, 0.5, 0.035, MAT.mint, 0.045)
  add(root, card, 0.84, 0.58, 0.5, 0, 0, 0.06)
  for (let index = 0; index < 3; index += 1) {
    const labelPlate = box(0.54, 0.13, 0.025, index === 0 ? MAT.mint : MAT.cream, 0.025)
    labelPlate.name = `drawer-label-${index + 1}`
    add(root, labelPlate, -0.95, 0.56 - index * 0.62, 0.52)
  }
  const collectionLedge = box(3.0, 0.1, 0.58, MAT.woodDark, 0.035)
  collectionLedge.name = 'collection-display-ledge'
  add(root, collectionLedge, 0, -0.98, 0.38)
  const albumStack = new THREE.Group()
  albumStack.name = 'collection-album-stack'
  add(albumStack, box(0.72, 0.1, 0.48, MAT.mintDeep, 0.025), 0, 0, 0)
  add(albumStack, box(0.68, 0.09, 0.46, MAT.coral, 0.025), 0.04, 0.11, 0.01, 0, 0, 0.04)
  add(albumStack, box(0.7, 0.08, 0.45, MAT.paper, 0.025), -0.03, 0.21, 0.02, 0, 0, -0.03)
  add(root, albumStack, 1.15, -0.88, 0.38)
  const filmCan = new THREE.Mesh(rememberGeometry(new THREE.CylinderGeometry(0.18, 0.18, 0.28, 18)), MAT.dark)
  filmCan.name = 'collection-film-canister'
  filmCan.rotation.z = Math.PI / 2
  add(root, filmCan, -1.12, -0.75, 0.38)
  root.userData.sceneId = 'profile'
  return root
}

export function createTravelWorkspaceScenes() {
  return {
    map: createAtlasScene(),
    square: createSquareScene(),
    profile: createProfileScene(),
  }
}

export function animateTravelWorkspaceScene(root) {
  if (!root?.visible) return
  root.rotation.y = 0
}

export function disposeTravelWorkspaceScenes() {
  ownedTextures.forEach((texture) => texture.dispose())
  ownedGeometries.forEach((geometry) => geometry.dispose())
  ownedMaterials.forEach((material) => material.dispose())
  ownedTextures.clear()
  ownedGeometries.clear()
  ownedMaterials.clear()
}


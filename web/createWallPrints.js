import * as THREE from './vendor/three.module.js'

// 墙上那两幅画原本是 GLB 里烘死的纯色块（一块绿棕、一块蓝棕），近看就是色卡。
// 这里在两块画心的位置各贴一张真的旅行照片，压在原来的色块上面。
// 坐标取自 raycast 实测的画心表面点（法线 +z），尺寸按画心内框估。
const PRINTS = [
  { url: './assets/room/art-a.jpg', center: [-2.503, 1.830], size: [0.332, 0.436] },
  { url: './assets/room/art-b.jpg', center: [-1.612, 1.900], size: [0.322, 0.420] },
]

export function createWallPrints() {
  const group = new THREE.Group()
  group.name = 'wall-prints'
  const loader = new THREE.TextureLoader()
  for (const print of PRINTS) {
    const tex = loader.load(print.url)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(print.size[0], print.size[1]),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.86, metalness: 0, envMapIntensity: 0.2 })
    )
    mesh.name = 'wall-print'
    mesh.position.set(print.center[0], print.center[1], -2.522)
    group.add(mesh)
  }
  return group
}

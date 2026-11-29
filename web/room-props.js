// Real props for the reading room, baked offline with Aholo Lux3D (G1) and
// dropped into the live scene at exact spots. Nothing here is generated at
// runtime — the GLB files ship with the site.
//
// Placement is solved, not hard-coded: every prop is ray-cast down onto the
// furniture beneath its anchor, so a stack of sweaters sits on the desk top
// instead of floating in the air. If the manifest or a file is missing the room
// simply renders without props, so the 3D room can never be broken by assets.

import { THREE } from './createMintTravelBookModel.js';
import { GLTFLoader } from './vendor/three-addons/loaders/GLTFLoader.js';

const MODELS = 'assets/models/';
const MANIFEST = MODELS + 'props-manifest.json';
const loader = new GLTFLoader();
const cache = new Map();

function loadGLB(file) {
  // Manifest paths are written relative to assets/models/ so the entry reads
  // like "camera-bag/camera-bag.glb" rather than repeating the folder.
  const url = MODELS + file;
  if (cache.has(url)) return cache.get(url);
  const task = loader.loadAsync(url).then(gltf => gltf.scene);
  cache.set(url, task);
  return task;
}

function fitTo(source, target) {
  const box = new THREE.Box3().setFromObject(source);
  const size = new THREE.Vector3();
  box.getSize(size);
  const largest = Math.max(size.x, size.y, size.z) || 1;
  const scale = target / largest;
  source.scale.setScalar(scale);
  source.updateMatrixWorld(true);
  const fitted = new THREE.Box3().setFromObject(source);
  const center = new THREE.Vector3();
  fitted.getCenter(center);
  const sizeAfter = new THREE.Vector3();
  fitted.getSize(sizeAfter);
  // Origin at the footprint centre, resting exactly on y = 0.
  source.position.set(-center.x, -fitted.min.y, -center.z);
  const holder = new THREE.Group();
  holder.add(source);
  holder.userData.propSize = sizeAfter.toArray();
  return holder;
}

function surfaceY(room, x, z) {
  const ray = new THREE.Raycaster(new THREE.Vector3(x, 6.5, z), new THREE.Vector3(0, -1, 0), 0, 12);
  const hits = ray.intersectObject(room, true);
  for (const hit of hits) {
    // 光柱里的浮尘、灯光辅助体这类不是台面，落上去道具就悬在半空。
    if (!hit.object.isMesh) continue;
    if (hit.object.userData.noPropSurface) continue;
    return hit.point.y;
  }
  return null;
}

export async function loadRoomProps(room, onReady) {
  const report = { loaded: 0, failed: [], skipped: [], placed: [] };
  const done = () => { if (typeof onReady === 'function') onReady(report); return report; };
  let manifest;
  try {
    const response = await fetch(MANIFEST, { cache: 'no-store' });
    if (!response.ok) { report.skipped.push('no manifest'); return done(); }
    manifest = await response.json();
  } catch (error) {
    report.skipped.push('manifest unreadable');
    return done();
  }
  const entries = Array.isArray(manifest?.props) ? manifest.props : [];
  for (const entry of entries) {
    if (!entry?.file) continue;
    try {
      const source = await loadGLB(entry.file);
      const holder = fitTo(source.clone(true), entry.size || 0.5);
      holder.name = 'prop-' + (entry.slug || entry.file);
      holder.traverse(node => {
        if (!node.isMesh) return;
        node.castShadow = true;
        node.receiveShadow = true;
        if (node.material) node.material.side = THREE.FrontSide;
      });
      const y = entry.y != null ? entry.y : surfaceY(room, entry.x, entry.z);
      if (y == null) { report.failed.push(entry.slug + ': no surface'); continue; }
      holder.position.set(entry.x, y + (entry.lift || 0), entry.z);
      holder.rotation.y = entry.rotY || 0;
      room.add(holder);
      report.loaded += 1;
      // Keep where each prop landed in the report: a prop at the wrong height
      // is invisible from the front and only shows up as a number.
      report.placed.push({
        slug: entry.slug || entry.file,
        at: holder.position.toArray().map(v => +v.toFixed(3)),
        size: (holder.userData.propSize || []).map(v => +v.toFixed(3)),
      });
    } catch (error) {
      report.failed.push((entry.slug || entry.file) + ': ' + (error?.message || 'load failed'));
    }
  }
  if (typeof onReady === 'function') onReady(report);
  return report;
}
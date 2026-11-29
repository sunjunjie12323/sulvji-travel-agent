import { THREE, animateMintTravelBook, setBookOpen } from './createMintTravelBookModel.js';
import { createBookRoom } from './createBookRoom.js';
import { createReadingRoom } from './createReadingRoom.js';
import { loadRoomProps } from './room-props.js';

const host=document.getElementById('workspace-3d');
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const primary=new Set(['home','camera','profile']);
let renderer, world, raf=0, contextLost=false, disposed=false, frame=0, last=performance.now(), active='home', route='home', travel=null;
let width=innerWidth,height=innerHeight,ratio=Math.min(devicePixelRatio||1,innerWidth<700?1.5:1.75);
let overview=false, mirrorTime=-Infinity, framesSlow=0, opened=false, profileOpen=false, lastTravel=null, propsReport=null, propsRequested=false;
let photoKey=null, photoId=null, photoRequest=0, blankScreen=null;
const position=new THREE.Vector3(),target=new THREE.Vector3(),pointer=new THREE.Vector2(),offset=new THREE.Vector3(),look=new THREE.Vector3();
const camera=new THREE.PerspectiveCamera(43,width/height,.08,65);
const scene=new THREE.Scene();scene.background=new THREE.Color(0xd8d4c4);scene.fog=new THREE.Fog(0xd8d4c4,19,42);
const raycaster=new THREE.Raycaster(), ndc=new THREE.Vector2();
const button=document.getElementById('room-overview');
const status=document.getElementById('room-status');
const mirrorControl=document.getElementById('mirror-control');
function preset(id) {
  const phone=width<700, lift=phone?.30:0;
  // Portrait is the constraint, not the viewport width: a 43° vertical fov on a
  // 390x844 screen leaves about 21° of horizontal arc, which is a letterbox slot
  // through the middle of the room. On phones the camera steps back and opens up
  // so the station still reads as a corner of a room rather than a wall.
  const fov=phone?56:43, back=phone?.58:0;
  if(overview)return {position:new THREE.Vector3(0,phone?1.86:1.74,2.28+lift),target:new THREE.Vector3(0,1.02,-1.80),fov:phone?70:62};
  if(id==='camera')return {position:new THREE.Vector3(0.80,phone?1.58:1.48,0.88+back+lift),target:new THREE.Vector3(0.35,phone?1.14:1.10,-2.15),fov};
  if(id==='profile')return {position:new THREE.Vector3(1.62,phone?1.56:1.46,0.92+back+lift),target:new THREE.Vector3(2.28,phone?1.30:1.28,-2.10),fov};
  if(opened){
    // 开书取景必须框住整本对开页：先前只对准右页中心，左页/封面被切出画面，
    // 看起来就像「书被裁掉一半」，拖动贴纸也只剩右半边可落。
    // 书本是平放在桌上的（绕 X 轴 -90°），所以屏幕横向对应世界 X、纵向对应世界 Z，
    // 直接用包围盒的 XZ 尺寸算距离，比猜单页宽度可靠。
    world.book.updateWorldMatrix(true,true);
    const box=new THREE.Box3().setFromObject(world.book);
    const size=box.getSize(new THREE.Vector3());
    const center=box.getCenter(new THREE.Vector3());
    const fov=43,tan=Math.tan(fov*Math.PI/360);
    const aspect=Math.max(camera.aspect,.2);
    const fitWidth=size.x/(2*tan*aspect);
    const fitDepth=size.z/(2*tan);
    const distance=Math.max(fitWidth,fitDepth)*1.14;
    const view=new THREE.Vector3(0,1,.18).normalize();
    return {position:center.clone().addScaledVector(view,distance),target:center.clone(),fov};
  }
  // 首页：镜头落在书桌这一站的正前方，桌上的旅行绘本必须在画面里。
  // 原来的机位朝向左侧书架、高度几乎与桌面齐平，书整个落在画面外——
  // 于是"点桌上的绘本翻开手账"这个核心动作在屏幕上根本无从下手。
  if(id==='home')return {position:new THREE.Vector3(-1.02,2.18,.02),target:new THREE.Vector3(-1.98,1.00,-2.22),fov:60};
  return {position:new THREE.Vector3(-1.40,phone?1.56:1.44,1.02+back+lift),target:new THREE.Vector3(-2.02,phone?1.04:1.02,-2.10),fov};
}
function startTravel(id, immediate=false, fromId=null) {
  if(!world)return;
  // Snapshot the camera actually on screen, including any pointer offset.
  if(frame){position.copy(camera.position);offset.set(0,0,0);}
  const destination=preset(id),distance=position.distanceTo(destination.position);
  // 横向方向＝真实相机位置到目标位置的符号：这就是用户看到的镜头往哪边走。
  const dir=Math.sign(destination.position.x-position.x)||0;
  travel={from:position.clone(),lookFrom:target.clone(),to:destination.position,lookTo:destination.target,fovFrom:camera.fov,fovTo:destination.fov,start:performance.now(),duration:immediate||reduced.matches?0:Math.min(3400,1900+distance*200),distance,fromId,toId:id,dir};
  // 交给 room-navigator：DOM 面板的滑入方向与延迟必须与这趟镜头同源。
  lastTravel={from:fromId,to:id,duration:travel.duration,dir};
  document.body.classList.toggle('room-travelling',travel.duration>0);
  host.dataset.destination=id;
  status.textContent=overview?'环顾我的书屋':({home:'书桌 · 今日手账',camera:'相机柜 · 捕捉此刻',profile:'镜前 · 回望旅程'}[id]);
  requestFrame();
}
// Real cloth / leather props baked with Aholo Lux3D. Optional by design: if the
// manifest or a file is absent the room renders exactly as before. Loaded on the
// first arrival at the cabinet rather than at boot — the GLB is tens of megabytes
// and the desk must never wait on an object standing in another corner.
function ensureProps() {
  if (propsRequested || !world?.room) return;
  propsRequested = true;
  loadRoomProps(world.room, report => { propsReport = report; requestFrame(); });
}
function transitionTo(view) {
  const previous=active;
  if(view!==route)setProfileOpen(false);
  route=view;
  document.body.classList.toggle('in-room',primary.has(view));
  if(!primary.has(view)){requestFrame();return;}
  if(view==='camera')ensureProps();
  const changed=active!==view,wasOverview=overview;active=view;
  overview=false;button?.setAttribute('aria-pressed','false');
  if(changed||wasOverview||!world?.ready)startTravel(active,false,previous);
  requestFrame();
}
function resize() {
  width=innerWidth;height=innerHeight;camera.aspect=width/height;camera.updateProjectionMatrix();
  renderer?.setSize(width,height,false);
  if(world)startTravel(active,reduced.matches);
}
function requestFrame(){if(!raf&&!disposed&&!document.hidden&&!contextLost)raf=requestAnimationFrame(render);}
function setProfileOpen(value) {
  profileOpen=!!value;
  document.body.classList.toggle('room-profile-open',profileOpen);
  const body=document.getElementById('profile-body');
  body.inert=!profileOpen;body.setAttribute('aria-hidden',String(!profileOpen));
  mirrorControl.setAttribute('aria-expanded',String(profileOpen));
  mirrorControl.setAttribute('aria-label',profileOpen?'收起我的选项':'打开我的选项');
}
function positionMirrorControl() {
  if(active!=='profile'||route!=='profile')return;
  // 镜面尺寸由 Blender 里那块玻璃决定，DOM 控件不再猜一个固定矩形。
  const extents=world.mirrorExtents||[[-.91,-1.2],[.91,-1.2],[.91,1.35],[-.91,1.35]];
  const points=extents.map(([x,y])=>world.mirror.localToWorld(new THREE.Vector3(x,y,0)).project(camera));
  const xs=points.map(p=>(p.x+1)*width/2),ys=points.map(p=>(1-p.y)*height/2);
  Object.assign(mirrorControl.style,{left:`${Math.min(...xs)}px`,top:`${Math.min(...ys)}px`,width:`${Math.max(...xs)-Math.min(...xs)}px`,height:`${Math.max(...ys)-Math.min(...ys)}px`});
}
function refreshPhotoScreen() {
  if(!world||document.hidden)return;
  const photos=(typeof Store!=='undefined'?(Store.data?.stickers||[]):[]).filter(item=>!item.deletedAt&&!item.text&&!item.builtin&&(item.photo||item.frame));
  const item=photos.length?photos[Math.floor(Date.now()/7000)%photos.length]:null;
  const src=item&&(item.photo||item.frame);
  if(src===photoKey)return;
  photoKey=src;const request=++photoRequest;
  const canvas=world.screenIdle.image,ctx=canvas.getContext('2d');
  if(!src){ctx.putImageData(blankScreen,0,0);photoId=null;world.screenIdle.needsUpdate=true;requestFrame();return;}
  const image=new Image();
  if(/^https?:/i.test(src))image.crossOrigin='anonymous';
  image.onload=()=>{
    if(request!==photoRequest)return;
    const scale=Math.max(canvas.width/image.naturalWidth,canvas.height/image.naturalHeight);
    const w=image.naturalWidth*scale,h=image.naturalHeight*scale;
    ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,(canvas.width-w)/2,(canvas.height-h)/2,w,h);
    photoId=item.id;world.screenIdle.needsUpdate=true;requestFrame();
  };
  image.onerror=()=>{if(request===photoRequest){ctx.putImageData(blankScreen,0,0);photoId=null;world.screenIdle.needsUpdate=true;requestFrame();}};
  image.src=src;
}
function render(now) {
  raf=0;if(disposed||contextLost)return;
  const dt=Math.min((now-last)/1000,.05);last=now;
  if(travel){
    const t=travel.duration?Math.min(1,(now-travel.start)/travel.duration):1;
    const p=t*t*t*(t*(t*6-15)+10);
    position.lerpVectors(travel.from,travel.to,p);target.lerpVectors(travel.lookFrom,travel.lookTo,p);
    // Pull slightly into the aisle during long moves; a new route starts at this live position.
    position.z+=Math.sin(Math.PI*p)*Math.min(.75,travel.distance*.075);
    position.y+=Math.sin(Math.PI*p)*Math.min(.2,travel.distance*.025);
    camera.fov=THREE.MathUtils.lerp(travel.fovFrom,travel.fovTo,p);camera.updateProjectionMatrix();
    if(t===1){travel=null;document.body.classList.remove('room-travelling');host.dataset.arrived=active;}
  }
  const bookMode=document.body.classList.contains('book-mode');
  if(bookMode!==opened){
    opened=bookMode;
    document.body.classList.toggle('room-book-opening',opened&&!reduced.matches);
    setBookOpen(world.book,opened);
    if(route==='home')startTravel(active);
  }
  const ease=1-Math.exp(-dt*3.5);
  offset.lerp(new THREE.Vector3(reduced.matches||travel?0:pointer.x*.10,reduced.matches||travel?0:-pointer.y*.055,0),ease);
  camera.position.copy(position).add(offset);look.copy(target);camera.lookAt(look);
  animateMintTravelBook(world.book,now/1000,dt);
  if(opened&&!travel&&world.book.userData.bookRig.openProgress>=.9)document.body.classList.remove('room-book-opening');
  if(!reduced.matches){world.motes.position.y=Math.sin(now*.00013)*.065;world.curtains.rotation.z=Math.sin(now*.0004)*.0012;}
  camera.updateMatrixWorld();
  positionMirrorControl();
  renderer.render(scene,camera);frame++;
  if(opened)window.Book3D?.syncRoomPage?.();
  // Slow hardware reduces pixel work once, without removing scene objects.
  if(dt>.038&&frame>100)framesSlow++;else framesSlow=Math.max(0,framesSlow-1);
  if(framesSlow>100&&ratio>1){ratio=1;renderer.setPixelRatio(ratio);framesSlow=0;}
  if(primary.has(route)&&!reduced.matches||travel||world.book.userData.bookRig?.sleeping===false)requestFrame();
}
function invoke(action) {
  if(action==='book')window.Book?.open?.();
  if(action==='camera'){window.Camera?.open?.();}
  if(action==='album')window.Camera?.openRecent?.();
  if(action==='upload')window.Camera?.pickFile?.();
  if(action==='profile'){if(route==='profile')setProfileOpen(!profileOpen);else window.App?.go('profile');}
  if(action==='collection')window.Showcase?.open?.();
}
function hit(event) {
  ndc.set(event.clientX/width*2-1,-event.clientY/height*2+1);raycaster.setFromCamera(ndc,camera);
  const hits=raycaster.intersectObjects(world.interactive,true);
  for(const hit of hits){let node=hit.object;while(node&&!node.userData.action)node=node.parent;if(node)return node.userData;}
  return null;
}
try {
  renderer=new THREE.WebGLRenderer({antialias:ratio<1.6,alpha:false,powerPreference:'high-performance'});
  renderer.setPixelRatio(ratio);renderer.setSize(width,height,false);renderer.outputColorSpace=THREE.SRGBColorSpace;
  renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=0.70;
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  renderer.domElement.id='reading-room-canvas';renderer.domElement.setAttribute('aria-label','可探索的三维书屋，点击桌上绘本可以打开手账');renderer.domElement.setAttribute('role','img');
  host.appendChild(renderer.domElement);
  scene.add(new THREE.HemisphereLight(0xfff6e8,0x59574c,.30));
  // A tiny stand-in room, not a single card: IBL needs direction, otherwise
  // brass and marble only ever reflect one flat blob and the whole scene keeps
  // the plastic look of an unlit preview.
  const environment=new THREE.Scene();
  const envPanel=(w,h,pos,rgb,k)=>{
    const mesh=new THREE.Mesh(new THREE.PlaneGeometry(w,h),
      new THREE.MeshBasicMaterial({color:new THREE.Color(rgb[0]*k,rgb[1]*k,rgb[2]*k),side:THREE.DoubleSide}));
    mesh.position.set(pos[0],pos[1],pos[2]);mesh.lookAt(0,1.1,0);environment.add(mesh);return mesh;
  };
  envPanel(7,5,[0,2.2,4.2],[1.0,0.93,0.80],2.9);      // the rank of south windows
  envPanel(5,4,[-4.4,2.0,0],[1.0,0.92,0.82],0.55);    // warm bounce off the west shelves
  envPanel(5,4,[4.4,2.0,0],[0.86,0.94,1.0],0.42);     // cooler bounce off the east wall
  envPanel(9,9,[0,5.2,0],[0.95,0.94,0.90],0.75);      // ceiling
  envPanel(9,9,[0,-0.4,0],[0.30,0.22,0.16],0.7);      // dark floor so the bounce is not uniform
  const pmrem=new THREE.PMREMGenerator(renderer),environmentMap=pmrem.fromScene(environment,.02,.1,30);
  scene.environment=environmentMap.texture;scene.environmentIntensity=.55;pmrem.dispose();
  environment.traverse(n=>{if(n.isMesh){n.geometry.dispose();n.material.dispose();}});
  // A low, raking afternoon sun. The south wall now casts a real shadow, so the
  // only light that reaches the room is what squeezes through the two windows --
  // at this height it rakes across the depth of the room and lands as a pair of
  // window-shaped patches on the north wall, which is what makes the desk read as
  // sunlit instead of evenly lit like a showroom.
  const sunlight=new THREE.DirectionalLight(0xffdfb4,7.4);sunlight.position.set(1.50,2.40,9.00);sunlight.target.position.set(-0.10,0.60,-1.00);sunlight.castShadow=true;
  sunlight.shadow.mapSize.set(1536,1536);sunlight.shadow.camera.left=-7;sunlight.shadow.camera.right=7;sunlight.shadow.camera.top=6;sunlight.shadow.camera.bottom=-5;sunlight.shadow.normalBias=.03;sunlight.shadow.bias=-.00015;sunlight.shadow.radius=3;
  scene.add(sunlight,sunlight.target);
  const fill=new THREE.DirectionalLight(0xdbe8e4,.34);fill.position.set(5.2,3.4,4.6);scene.add(fill);
  // Two practicals do what the flat ambient could not: a warm pool under the
  // banker's lamp and the glow spilling out of the cabinet glass, so nearby
  // objects separate from the wall instead of all sitting in one grey value.
  const deskLamp=new THREE.PointLight(0xffc98a,6.0,3.4,2);deskLamp.position.set(-1.38,1.02,-2.36);scene.add(deskLamp);
  const cabGlow=new THREE.PointLight(0xffd9a6,3.0,2.3,2);cabGlow.position.set(0.35,1.52,-2.26);scene.add(cabGlow);
  // The south-east shelf corner only ever reaches the viewer through the vanity
  // mirror, which faces it, so it gets its own two practicals: the lamp on the
  // shelf top and a soft fill in front of the spines. Without them the corner is
  // lit by bounce alone and the mirror is a dark rectangle with a lamp in it.
  const shelfLamp=new THREE.PointLight(0xffd7a4,5.4,2.7,2);shelfLamp.position.set(2.83,2.43,2.40);scene.add(shelfLamp);
  const shelfFill=new THREE.PointLight(0xffe6c6,2.6,2.1,2);shelfFill.position.set(2.80,1.34,1.94);scene.add(shelfFill);
  try{world=await createBookRoom();}
  catch(error){console.error('[bookroom]',error);world=createReadingRoom(renderer);}
  scene.add(world.room);world.ready=true;
  const screenCanvas=world.screenIdle.image;blankScreen=screenCanvas.getContext('2d').getImageData(0,0,screenCanvas.width,screenCanvas.height);
  refreshPhotoScreen();setInterval(refreshPhotoScreen,1000);
  const cameraPanel=document.querySelector('#view-camera .cam-bottom');
  cameraPanel.insertBefore(document.getElementById('cam-video'),cameraPanel.firstChild);
  setProfileOpen(false);
  mirrorControl.addEventListener('click',()=>setProfileOpen(!profileOpen));
  const reflect=world.mirror.onBeforeRender;
  world.mirror.onBeforeRender=function(...args){
    if((active==='profile'||overview||travel)&&performance.now()-mirrorTime>(travel?80:150)){mirrorTime=performance.now();reflect.apply(this,args);}
  };
  // 开场先给一个房间全景再推近到书桌：一上来就怼着桌面，书架、窗、柜子全白搭了。
  const initial=preset(active);position.set(0.62,1.80,2.46);target.set(-2.36,1.04,-2.18);camera.fov=66;
  document.body.classList.add('room-3d-ready');host.dataset.ready='true';route=window.App?.current||window.RoomStage?.current||'home';active=primary.has(route)?route:'home';
  // 调试出口（只读）：量书房里那本可点的旅行绘本落在屏幕上的位置，给机位定标用。
  window.__roomDebug={THREE,scene,camera,preset,get world(){return world;},setView(p,t){position.set(p[0],p[1],p[2]);target.set(t[0],t[1],t[2]);camera.position.copy(position);camera.lookAt(target);camera.updateMatrixWorld();},get state(){return{position:position.toArray(),target:target.toArray(),fov:camera.fov,active,route,overview,opened,book:(()=>{const w=window.__roomDebug.world;if(!w?.book)return null;const b=new THREE.Box3().setFromObject(w.book),c=b.getCenter(new THREE.Vector3()),s=b.getSize(new THREE.Vector3());return{center:c.toArray(),size:s.toArray(),worldPos:w.book.getWorldPosition(new THREE.Vector3()).toArray()};})()};}};
  document.body.classList.toggle('in-room',primary.has(route));startTravel(active,reduced.matches);
  let down=null;
  renderer.domElement.addEventListener('pointerdown',event=>{down={x:event.clientX,y:event.clientY};});
  renderer.domElement.addEventListener('pointerup',event=>{
    if(down&&Math.hypot(event.clientX-down.x,event.clientY-down.y)<9&&!travel){const entry=hit(event);if(entry)invoke(entry.action);}down=null;
  });
  window.addEventListener('pointermove',event=>{
    if(event.pointerType==='touch')return;
    pointer.set(event.clientX/width*2-1,event.clientY/height*2-1);
    if(event.target===renderer.domElement&&!travel){const entry=hit(event);renderer.domElement.style.cursor=entry?'pointer':'default';host.dataset.hover=entry?.action||'';}
    requestFrame();
  },{passive:true});
  window.addEventListener('blur',()=>{pointer.set(0,0);requestFrame();});
  renderer.domElement.addEventListener('webglcontextlost',event=>{event.preventDefault();contextLost=true;cancelAnimationFrame(raf);raf=0;host.dataset.ready='recovering';});
  renderer.domElement.addEventListener('webglcontextrestored',()=>{contextLost=false;host.dataset.ready='true';last=performance.now();requestFrame();});
  button?.addEventListener('click',()=>{overview=!overview;button.setAttribute('aria-pressed',String(overview));startTravel(active);});
  document.addEventListener('visibilitychange',()=>{if(document.hidden){cancelAnimationFrame(raf);raf=0;}else{last=performance.now();requestFrame();}});
  window.addEventListener('resize',resize,{passive:true});reduced.addEventListener('change',()=>{startTravel(active,true);});
  new MutationObserver(()=>requestFrame()).observe(document.body,{attributes:true,attributeFilter:['class']});
  window.addEventListener('pagehide',()=>{cancelAnimationFrame(raf);raf=0;});
  window.addEventListener('pageshow',()=>{last=performance.now();requestFrame();});
  window.Workspace3D={transitionTo,
    // 三站点镜头的横向坐标：room-navigator 用它判断"往左还是往右走"
    stations:()=>{const o=overview,op=opened;overview=false;opened=false;const s={home:preset('home').position.x,camera:preset('camera').position.x,profile:preset('profile').position.x};overview=o;opened=op;return s;},
    get lastTravel(){return lastTravel;},
    get props(){return propsReport;},
    // 探针需要知道这个点上到底压着什么：道具是用射线求桌面高度落位的，落点错了从正面看不见。
    surface:(x,z)=>{const ray=new THREE.Raycaster(new THREE.Vector3(x,6.5,z),new THREE.Vector3(0,-1,0),0,12);return ray.intersectObject(world.room,true).slice(0,5).map(hit=>({name:hit.object.name||hit.object.type,y:+hit.point.y.toFixed(3)}));},
    // 镜面热区必须和真实玻璃同框：探针用它对齐 DOM 矩形与投影矩形。
    mirrorFrame:()=>{
      const extents=world.mirrorExtents||[[-.62,-.92],[.62,-.92],[.62,.92],[-.62,.92]];
      const pts=extents.map(([x,y])=>world.mirror.localToWorld(new THREE.Vector3(x,y,0)).project(camera));
      const xs=pts.map(p=>(p.x+1)*width/2),ys=pts.map(p=>(1-p.y)*height/2);
      const corners=extents.map(([x,y])=>world.mirror.localToWorld(new THREE.Vector3(x,y,0)).toArray().map(v=>+v.toFixed(3)));
      return {extents,left:Math.min(...xs),top:Math.min(...ys),right:Math.max(...xs),bottom:Math.max(...ys),corners};
    },
    // 镜面朝向是 Reflector 能不能照出房间的判据：法线若指向墙内，镜子就是一块平涂。
    mirrorFacing:()=>{
      const m=world.mirror;
      if(!m)return null;
      const normal=new THREE.Vector3(0,0,1).transformDirection(m.matrixWorld);
      const toRoom=new THREE.Vector3(0,0,0).sub(m.getWorldPosition(new THREE.Vector3())).normalize();
      return {normal:normal.toArray().map(v=>+v.toFixed(3)),toRoom:toRoom.toArray().map(v=>+v.toFixed(3)),dot:+normal.dot(toRoom).toFixed(3)};
    },
    toggleProfile:()=>setProfileOpen(!profileOpen), setProfile:(v)=>setProfileOpen(v), inspect:()=>({ready:true,rendererCount:host.querySelectorAll('canvas').length,sceneId:world.room.uuid,active,route,transitioning:!!travel,position:position.toArray(),cameraPosition:camera.position.toArray(),target:target.toArray(),destination:travel?.to.toArray()||null,stations:[world.desk,world.cabinet,world.vanity].map(node=>({name:node.name,visible:node.visible,world:node.position.toArray()})),mirror:world.mirror.isMesh,frames:frame,drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles,pixelRatio:renderer.getPixelRatio(),photoId,profileOpen,overview,bookOpen:opened,bookProgress:world.book.userData.bookRig.openProgress,contextLost}),
    paperProjection:()=>{
      const paper=world.book.getObjectByName('right-travel-journal-page');
      return [[-1.14,.89],[1.14,.89],[1.14,-.89],[-1.14,-.89]].map(([x,y])=>{
        const p=paper.localToWorld(new THREE.Vector3(x,y,.002)).project(camera);
        return {x:(p.x+1)*width/2,y:(1-p.y)*height/2};
      });
    },
    // 探针：找出与书本包围盒相交的场景对象（穿模排查用，不参与渲染）
    overlaps:()=>{
      const box=new THREE.Box3().setFromObject(world.book);
      const rows=[];
      world.room.traverse(node=>{
        if(!node.isMesh)return;
        for(let p=node;p;p=p.parent){if(p===world.book)return;}
        const b=new THREE.Box3().setFromObject(node);
        if(!b.intersectsBox(box))return;
        const inter=box.clone().intersect(b),s=inter.getSize(new THREE.Vector3());
        const vol=s.x*s.y*s.z;
        if(vol<=0)return;
        rows.push({name:node.name||node.type,vol:+vol.toExponential(2),min:b.min.toArray().map(v=>+v.toFixed(2)),max:b.max.toArray().map(v=>+v.toFixed(2))});
      });
      rows.sort((a,b)=>b.vol-a.vol);
      return {book:{min:box.min.toArray().map(v=>+v.toFixed(2)),max:box.max.toArray().map(v=>+v.toFixed(2)),center:box.getCenter(new THREE.Vector3()).toArray().map(v=>+v.toFixed(2))},rows:rows.slice(0,12)};
    },
    project: name=>{const node=scene.getObjectByName(name);if(!node)return null;const p=node.getWorldPosition(new THREE.Vector3()).project(camera);return {x:(p.x+1)*width/2,y:(1-p.y)*height/2};} };
  window.dispatchEvent(new Event('workspace-ready'));
} catch(error) {
  console.error('[reading-room]',error);renderer?.dispose();host.dataset.ready='failed';
  const fallback=document.getElementById('room-render-error');fallback.hidden=false;
}


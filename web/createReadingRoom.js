import { THREE, createMintTravelBookModel } from './createMintTravelBookModel.js';
import { createCameraCabinetScene } from './createCameraCabinetScene.js';
import { Reflector } from './vendor/Reflector.js';

// All dimensions are in the same world; furniture never gets replaced on navigation.
export function createReadingRoom(renderer) {
  const room = new THREE.Group();
  room.name = 'my-reading-room';
  const interactive = [];
  const resources = new Set();
  const keep = value => { resources.add(value); return value; };
  let seed = 512;
  const random = () => { seed = (1664525 * seed + 1013904223) >>> 0; return seed / 4294967296; };
  function texture(draw, w = 512, h = 512) {
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    draw(canvas.getContext('2d'), w, h);
    const tex = keep(new THREE.CanvasTexture(canvas));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return tex;
  }
  const woodMap = texture((ctx, w, h) => {
    ctx.fillStyle = '#c9b18d'; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 1100; i++) {
      const y = random() * h;
      ctx.strokeStyle = `rgba(${random() > .5 ? '70,57,39' : '255,248,223'},${.018 + random() * .045})`;
      ctx.lineWidth = .2 + random() * 1.1;
      ctx.beginPath(); ctx.moveTo(0, y);
      for (let x = 0; x <= w; x += 8) ctx.lineTo(x, y + Math.sin(x / 80 + i) * (1 + random() * 2));
      ctx.stroke();
    }
  });
  const plasterMap = texture((ctx, w, h) => {
    ctx.fillStyle = '#e5dfd0'; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 20000; i++) {
      ctx.fillStyle = random() > .5 ? 'rgba(90,76,52,.035)' : 'rgba(255,255,255,.12)';
      ctx.fillRect(random() * w, random() * h, 1 + random() * 2, 1 + random() * 2);
    }
  });
  const linenMap = texture((ctx,w,h) => {
    ctx.fillStyle = '#ada68e'; ctx.fillRect(0,0,w,h);
    ctx.strokeStyle = '#bfb8a3'; ctx.lineWidth = 1;
    for (let i=0;i<w;i+=4) { ctx.beginPath();ctx.moveTo(i,0);ctx.lineTo(i,h);ctx.stroke(); }
    for (let i=0;i<h;i+=4) { ctx.beginPath();ctx.moveTo(0,i);ctx.lineTo(w,i);ctx.stroke(); }
  },256,256);
  const mat = (color, roughness=.75, extras={}) => keep(new THREE.MeshStandardMaterial({color, roughness, ...extras}));
  const M = {
    oak: mat(0xf1e2c8,.58,{map:woodMap,bumpMap:woodMap,bumpScale:.012}), walnut: mat(0x927c63,.48,{map:woodMap,bumpMap:woodMap,bumpScale:.008}),
    wall: mat(0xf5f1e7,.98,{map:plasterMap}), green: mat(0x52685d,.68), mint: mat(0xaabaaa,.7),
    brass: mat(0xb89556,.27,{metalness:.78}), ink: mat(0x26372f,.64),
    paper: mat(0xf5eedb,.96), ceramic: mat(0xe9dfc8,.3), fabric: mat(0xd6cbb0,1,{map:linenMap}),
    lamp: mat(0xffe4ae,.5,{emissive:0xffcc77,emissiveIntensity:1.4}), leaf: mat(0x476d45,.76),
  };
  const cube = keep(new THREE.BoxGeometry(1,1,1));
  const rounded = new Map();
  function furnitureGeometry(w,h,d) {
    const key=`${w}/${h}/${d}`;
    if(rounded.has(key))return rounded.get(key);
    const r=Math.min(.035,w*.12,h*.12,d*.12),shape=new THREE.Shape();
    shape.moveTo(-w/2+r,-h/2);shape.lineTo(w/2-r,-h/2);shape.quadraticCurveTo(w/2,-h/2,w/2,-h/2+r);
    shape.lineTo(w/2,h/2-r);shape.quadraticCurveTo(w/2,h/2,w/2-r,h/2);shape.lineTo(-w/2+r,h/2);shape.quadraticCurveTo(-w/2,h/2,-w/2,h/2-r);
    shape.lineTo(-w/2,-h/2+r);shape.quadraticCurveTo(-w/2,-h/2,-w/2+r,-h/2);
    const geometry=keep(new THREE.ExtrudeGeometry(shape,{depth:Math.max(.001,d-r*2),bevelEnabled:true,bevelSize:r*.45,bevelThickness:r,bevelSegments:2,curveSegments:3}));
    geometry.center();rounded.set(key,geometry);return geometry;
  }
  function box(parent, name, w,h,d,x,y,z, material=M.oak) {
    const architectural = w>8 || h>5 || name.includes('beam');
    const node = new THREE.Mesh(architectural?cube:furnitureGeometry(w,h,d),material);node.name=name;
    if(architectural)node.scale.set(w,h,d);
    node.position.set(x,y,z);node.castShadow=true;node.receiveShadow=true;parent.add(node);return node;
  }
  function mesh(parent, name, geometry, material, x=0,y=0,z=0) {
    const node = new THREE.Mesh(keep(geometry),material);node.name=name;node.position.set(x,y,z);
    node.castShadow=true;node.receiveShadow=true;parent.add(node);return node;
  }
  function cylinder(parent,name,radius,height,x,y,z,material=M.brass) {
    return mesh(parent,name,new THREE.CylinderGeometry(radius,radius,height,24),material,x,y,z);
  }
  function actionable(group,action,label) { group.userData.action=action;group.userData.label=label;interactive.push(group);return group; }
  const shadowTex=texture((ctx,w,h)=> {
    const g=ctx.createRadialGradient(w/2,h/2,0,w/2,h/2,w/2);g.addColorStop(0,'rgba(26,22,15,.35)');g.addColorStop(.55,'rgba(26,22,15,.15)');g.addColorStop(1,'rgba(26,22,15,0)');
    ctx.fillStyle=g;ctx.fillRect(0,0,w,h);
  },128,128);
  function contact(parent,x,y,z,w,d) {
    const node=mesh(parent,'contact-shadow',new THREE.PlaneGeometry(w,d),keep(new THREE.MeshBasicMaterial({map:shadowTex,transparent:true,depthWrite:false})),x,y,z);
    node.rotation.x=-Math.PI/2;node.castShadow=false;return node;
  }

  // Continuous oak floor, sage wainscot and a generous window set the room scale.
  box(room,'floor-underlay',17,.12,15,0,-1.62,2,M.walnut);
  const boards=new THREE.InstancedMesh(cube,M.oak,160);boards.name='oak-floorboards';boards.receiveShadow=true;
  const dummy=new THREE.Object3D(), color=new THREE.Color();
  for(let i=0;i<160;i++) {
    const row=Math.floor(i/10),col=i%10;
    dummy.position.set(-7.9+col*1.65+(row%2)*.5,-1.54,-4.65+row*.88);dummy.scale.set(1.635,.05,.865);dummy.updateMatrix();boards.setMatrixAt(i,dummy.matrix);
    color.setHSL(.095,.10,.76+random()*.10);boards.setColorAt(i,color);
  }
  room.add(boards);
  box(room,'back-plaster',17,6,.18,0,2.1,-2.45,M.wall);
  box(room,'back-wainscot',17,1.7,.22,0,-.64,-2.3,M.green);
  box(room,'back-dado-rail',17,.09,.32,0,.24,-2.22,M.oak);
  box(room,'back-skirting',17,.13,.28,0,-1.38,-2.2,M.walnut);
  for(let x=-8;x<8;x+=1.1) box(room,'wainscot-upright',.035,1.45,.05,x,-.65,-2.16,M.mint);
  box(room,'left-wall',.18,6,11,-8.2,2.1,2.7,M.wall);
  box(room,'right-wall',.18,6,11,8.4,2.1,2.7,M.wall);
  box(room,'right-wall-panelling',.22,1.7,11,8.26,-.64,2.7,M.green);
  box(room,'crown-moulding',17,.15,.32,0,4.95,-2.3,M.paper);
  const sky=texture((ctx,w,h)=> {
    const g=ctx.createLinearGradient(0,0,0,h);g.addColorStop(0,'#b7d5d4');g.addColorStop(.58,'#e4e9cf');g.addColorStop(1,'#78906d');ctx.fillStyle=g;ctx.fillRect(0,0,w,h);
    for(let i=0;i<40;i++){ctx.fillStyle=`rgba(75,106,75,${.08+random()*.1})`;ctx.beginPath();ctx.ellipse(random()*w,h*.7+random()*h*.4,20+random()*45,40+random()*80,0,0,7);ctx.fill();}
  });
  const windowPane=mesh(room,'garden-window',new THREE.PlaneGeometry(2.6,2.9),keep(new THREE.MeshBasicMaterial({map:sky})), -6.1,2.35,-2.32);
  for(const x of [-7.47,-6.1,-4.73])box(room,'window-frame-vertical',.1,3.12,.22,x,2.35,-2.15,M.paper);
  for(const y of [.83,2.35,3.87])box(room,'window-frame-crossbar',2.8,.1,.23,-6.1,y,-2.13,M.paper);
  box(room,'window-sill',3.0,.12,.5,-6.1,.79,-2.03,M.oak);
  // Linen curtains have actual depth and folds rather than a flat image.
  const curtains=new THREE.Group();curtains.name='window-linen-curtains';room.add(curtains);
  for(const side of [-1,1])for(let i=0;i<9;i++) {
    const fold=mesh(curtains,'linen-curtain-fold',new THREE.CylinderGeometry(.09,.12,3.2,14),M.fabric,-6.1+side*(1.34+i*.055),2.3,-1.99+Math.sin(i)*.045);
    fold.scale.z=.5;
  }
  curtains.userData.batchExempt=true;
  const curtainRod=cylinder(room,'curtain-rod',.035,3.5,-6.1,4,-1.96);curtainRod.rotation.z=Math.PI/2;

  function bookcase(x, width=1.85) {
    const group=new THREE.Group();group.name='wall-bookcase';group.position.set(x,0,-1.85);room.add(group);
    box(group,'bookcase-backing',width,4.25,.13,0,.65,-.34,M.green);
    for(const dx of [-width/2,width/2])box(group,'bookcase-side',.1,4.4,.65,dx,.65,0,M.walnut);
    const bookMaterial=mat(0xffffff,.86);
    const books=new THREE.InstancedMesh(cube,bookMaterial,72);books.name='collected-books';books.castShadow=true;
    let n=0;
    for(let shelf=0;shelf<4;shelf++) {
      const y=-1.37+shelf*1.05;box(group,'library-shelf',width+.1,.095,.75,0,y,0,M.walnut);
      for(let k=0;k<18;k++) {
        const h=.45+random()*.38;
        dummy.position.set(-width*.43+k*width*.049,y+h/2+.05,.12+random()*.04);
        dummy.scale.set(width*.042,h,.37+random()*.1);dummy.rotation.z=(random()-.5)*.055;dummy.updateMatrix();books.setMatrixAt(n,dummy.matrix);
        color.setHSL([.09,.13,.32,.43,.03][k%5],.17+random()*.18,.25+random()*.29);books.setColorAt(n++,color);
      }
    }
    dummy.rotation.z=0;group.add(books);return group;
  }
  bookcase(-.55,1.35);bookcase(7.15,1.3);
  function plant(parent,x,y,z,scale=1) {
    const group=new THREE.Group();group.name='potted-plant';group.position.set(x,y,z);group.scale.setScalar(scale);parent.add(group);
    mesh(group,'terracotta-pot',new THREE.CylinderGeometry(.22,.16,.35,22),mat(0xb77f5a,.9),0,.18,0);
    cylinder(group,'pot-soil',.19,.015,0,.365,0,M.walnut);
    const leafGeometry=keep(new THREE.SphereGeometry(1,8,6));
    for(let i=0;i<12;i++){
      const a=i*2.4;const leaf=new THREE.Mesh(leafGeometry,M.leaf);leaf.position.set(Math.cos(a)*.18,.52+i*.033,Math.sin(a)*.18);leaf.scale.set(.10,.28,.035);leaf.rotation.set(.3,a,.7);group.add(leaf);
    }
    return group;
  }
  plant(room,-7,-1.45,.8,2.4);

  const desk=new THREE.Group();desk.name='writing-desk-station';desk.position.set(-3.65,0,.05);room.add(desk);
  box(desk,'solid-oak-desktop',4.15,.17,2.3,0,.93,0,M.oak);
  box(desk,'desk-apron',3.85,.36,.16,0,.64,-.86,M.walnut);
  for(const x of [-1.77,1.77])for(const z of [-.88,.88])box(desk,'desk-tapered-leg',.16,2.34,.16,x,-.34,z,M.walnut);
  box(desk,'desk-drawer',1.08,.34,1.7,1.25,.64,0,M.walnut);
  const handle=cylinder(desk,'desk-drawer-handle',.035,.3,1.25,.64,.9);handle.rotation.z=Math.PI/2;
  box(desk,'linen-desk-mat',2.55,.025,1.76,-.1,1.035,.15,M.fabric);
  contact(desk,-.15,1.055,.2,2.6,2.0);
  const book=createMintTravelBookModel();book.name='interactive-travel-journal';book.scale.setScalar(.46);book.position.set(-.22,1.18,.23);book.rotation.set(-Math.PI/2,0,-.08);desk.add(book);
  actionable(book,'book','翻开旅行绘本');
  // Adjustable reading lamp, ceramic cup, pencils and loose travel prints.
  cylinder(desk,'lamp-foot',.27,.06,-1.55,1.06,-.63,M.ink);
  cylinder(desk,'lamp-stem',.022,1.05,-1.55,1.6,-.63);
  const arm=cylinder(desk,'lamp-arm',.018,.62,-1.31,2.04,-.6);arm.rotation.z=-1.0;
  const shade=mesh(desk,'green-metal-lampshade',new THREE.ConeGeometry(.38,.36,36,1,true),keep(new THREE.MeshStandardMaterial({color:0x456459,roughness:.3,metalness:.35,side:THREE.DoubleSide})),-1.05,2.12,-.58);shade.rotation.z=-.14;
  cylinder(desk,'warm-lamp-diffuser',.33,.015,-1.05,1.96,-.58,M.lamp);
  const lampLight=new THREE.PointLight(0xffd7a6,3,4,2);lampLight.position.set(-1.05,1.9,-.58);desk.add(lampLight);
  const cup=mesh(desk,'ceramic-teacup',new THREE.CylinderGeometry(.18,.14,.29,24),M.ceramic,1.29,1.18,.56);
  const cupHandle=mesh(desk,'teacup-handle',new THREE.TorusGeometry(.11,.025,8,18),M.ceramic,1.49,1.18,.56);
  cylinder(desk,'tea-surface',.153,.008,1.29,1.33,.56,mat(0x62432a,.15));
  cylinder(desk,'cup-saucer',.27,.027,1.29,1.05,.56,M.ceramic);
  cylinder(desk,'pencil-pot',.14,.28,1.5,1.18,-.69,M.green);
  for(let i=0;i<5;i++){const p=cylinder(desk,'wooden-pencil',.013,.43,1.45+random()*.12,1.44,-.69+random()*.09,M.walnut);p.rotation.z=(i-2)*.08;}
  const printMaterial=keep(new THREE.MeshBasicMaterial({map:keep(new THREE.TextureLoader().load('./assets/formal/qingyan-live.webp'))}));printMaterial.map.colorSpace=THREE.SRGBColorSpace;
  const print=box(desk,'loose-travel-print',.54,.014,.42,-1.36,1.05,.68,M.paper);print.rotation.y=.18;
  const printImage=mesh(desk,'travel-photo-emulsion',new THREE.PlaneGeometry(.46,.31),printMaterial,-1.36,1.061,.65);printImage.rotation.set(-Math.PI/2,0,.18);
  plant(desk,1.61,1.03,-.27,.65);
  // Chair behind the desk and woven rug continue below the tabletop.
  box(room,'woven-reading-rug',4.4,.025,3.2,-3.6,-1.49,1.85,M.fabric);
  const chair=new THREE.Group();chair.name='reading-chair';chair.position.set(-3.6,-.7,1.95);room.add(chair);
  box(chair,'chair-seat',.95,.17,.9,0,0,0,M.green);box(chair,'chair-back',.94,.9,.12,0,.65,.39,M.walnut);
  for(const x of [-.36,.36])for(const z of [-.33,.33])box(chair,'chair-leg',.07,.75,.07,x,-.43,z,M.walnut);

  const cabinet=createCameraCabinetScene();cabinet.visible=true;cabinet.name='camera-cabinet-station';cabinet.position.set(2.05,1.3,-.45);room.add(cabinet);
  cabinet.userData.detailGroup.visible=true;
  // The old labels floated in front of the lens; the real objects themselves are clickable.
  cabinet.traverse(node=>{if(node.isMesh && node.material?.map?.isCanvasTexture)node.visible=false;});
  cabinet.getObjectByName('camera-cabinet-soft-backdrop').visible=false;
  cabinet.userData.interactiveRoots.forEach(node=>interactive.push(node));
  box(room,'camera-console-base',3.62,1.92,1.42,2.05,-.49,-.42,M.walnut);
  for(const x of [.95,2.05,3.15]){
    box(room,'camera-console-door',1.02,1.6,.06,x,-.42,.325,M.green);
    cylinder(room,'console-door-knob',.035,.07,x+.36,-.28,.39,M.brass).rotation.x=Math.PI/2;
  }
  box(room,'cabinet-back-panel',3.6,3.45,.12,2.05,1.35,-1.25,M.green);
  for(const x of [.23,3.87])box(room,'cabinet-side',.1,3.6,.88,x,1.4,-.86,M.walnut);
  for(const y of [1.88,3.16])box(room,'camera-display-upper-shelf',3.7,.1,1.02,2.05,y,-.8,M.oak);
  box(room,'under-shelf-light',3.2,.025,.05,2.05,3.09,-.31,M.lamp);
  // The cabinet display shows saved travel photographs.
  const monitor=new THREE.Group();monitor.name='photo-display-monitor';monitor.position.set(2.0,2.48,-.47);room.add(monitor);
  box(monitor,'photo-screen-body',1.72,1.02,.14,0,0,0,M.ink);
  const screenMaterial=keep(new THREE.MeshBasicMaterial({color:0xffffff}));
  const screen=mesh(monitor,'saved-photo-screen',new THREE.PlaneGeometry(1.56,.86),screenMaterial,0,0,.076);screen.castShadow=false;
  const screenStand=cylinder(monitor,'monitor-stand',.035,.18,0,-.59,0);box(monitor,'monitor-foot',.62,.035,.33,0,-.7,0,M.brass);
  const screenIdle=texture((ctx,w,h)=> {
    ctx.fillStyle='#182b25';ctx.fillRect(0,0,w,h);ctx.strokeStyle='#7c9d8e';ctx.lineWidth=2;ctx.strokeRect(35,30,w-70,h-60);
    ctx.fillStyle='#d5d7bc';ctx.textAlign='center';ctx.font='24px Microsoft YaHei';ctx.fillText('旅行相册',w/2,h/2+8);
    ctx.font='12px sans-serif';ctx.fillStyle='#a4b5a7';ctx.fillText('YOUR TRAVEL MEMORIES',w/2,h*.75);
  },512,284);screenMaterial.map=screenIdle;
  plant(room,3.42,1.94,-.64,.6);
  const film=mesh(room,'spare-camera-lens',new THREE.CylinderGeometry(.17,.17,.36,22),M.ink,.72,2.1,-.63);film.rotation.z=.12;

  const vanity=new THREE.Group();vanity.name='mirror-vanity-station';vanity.position.set(5.45,0,-.72);room.add(vanity);
  box(vanity,'vanity-top',2.65,.13,1.12,0,.4,0,M.oak);
  for(const x of [-1.13,1.13])box(vanity,'vanity-leg',.11,1.82,.8,x,-.54,0,M.walnut);
  for(let i=0;i<3;i++){
    box(vanity,'keepsake-drawer',2.14,.41,.88,0,.12-i*.45,0,M.green);
    const pull=mesh(vanity,'drawer-brass-pull',new THREE.TorusGeometry(.085,.016,8,18,Math.PI),M.brass,0,.11-i*.45,.46);
  }
  actionable(vanity,'collection','打开我的收藏');
  // An arched reflector uses the same room and camera, so the reflection moves in 3D.
  const arch=new THREE.Shape();arch.moveTo(-.95,-1.26);arch.lineTo(.95,-1.26);arch.lineTo(.95,.45);arch.absarc(0,.45,.95,0,Math.PI,false);arch.closePath();
  const frame=mesh(vanity,'arched-walnut-mirror-frame',new THREE.ExtrudeGeometry(arch,{depth:.1,bevelEnabled:true,bevelSize:.04,bevelThickness:.035,bevelSegments:2,curveSegments:32}),M.walnut,0,2.02,-.37);
  const mirror=new Reflector(keep(new THREE.ShapeGeometry(arch,32)),{clipBias:.003,textureWidth:640,textureHeight:640,color:0xd6ddd3});
  mirror.name='real-time-arched-mirror';mirror.scale.set(.91,.93,1);mirror.position.set(0,2.02,-.19);vanity.add(mirror);
  const mirrorLip=mesh(vanity,'brushed-brass-mirror-trim',new THREE.ExtrudeGeometry(arch,{depth:.018,bevelEnabled:false,curveSegments:32}),M.brass,0,2.02,-.215);mirrorLip.scale.set(.94,.96,1);
  actionable(mirror,'profile','镜前 · 我的旅程');
  const backReflection=box(room,'opposite-wall',16,5,.15,0,1.0,9.1,M.wall);
  box(room,'opposite-wall-dado',16,1.6,.2,0,-.65,9,M.green);
  // Geometry behind the viewer is visible in the mirror: book shelves and framed photographs.
  for(const x of [3.6,5.2,6.8]){
    box(room,'reflected-picture-frame',1.05,1.45,.12,x,2.1,8.96,M.walnut);
    const art=mesh(room,'reflected-travel-print',new THREE.PlaneGeometry(.88,1.26),printMaterial,x,2.1,8.88);art.rotation.y=Math.PI;
  }
  const photo=box(vanity,'keepsake-photo-frame',.4,.5,.06,-.84,.73,.05,M.brass);photo.rotation.z=.08;
  plant(vanity,.9,.48,-.07,.72);
  for(let i=0;i<3;i++)box(vanity,'travel-notebooks',.53,.065,.4,.68,.49+i*.07,.19,i===1?M.paper:M.mint);
  cylinder(vanity,'brass-keepsake-dish',.19,.04,-.52,.5,.23,M.brass);

  // The other half of the room remains furnished, including what the mirror sees.
  const lounge=new THREE.Group();lounge.name='reading-corner';lounge.position.set(-5,-.7,5.5);lounge.rotation.y=.35;room.add(lounge);
  const leather=mat(0x92765a,.62);
  box(lounge,'armchair-seat',1.35,.27,1.35,0,.15,0,leather);
  const cushion=box(lounge,'armchair-cushion',1.13,.19,1.15,0,.34,.06,M.fabric);
  const back=box(lounge,'armchair-back',1.35,1.35,.24,0,.88,-.56,leather);back.rotation.x=-.13;
  for(const x of [-.72,.72]){box(lounge,'armchair-arm',.2,.36,1.4,x,.58,0,leather);for(const z of [-.53,.53])cylinder(lounge,'armchair-leg',.045,.62,x,-.32,z,M.walnut);}
  cylinder(room,'reading-side-table',.55,.09,-2.9,-.1,5.45,M.walnut);
  cylinder(room,'side-table-stem',.055,1.35,-2.9,-.83,5.45,M.brass);
  cylinder(room,'side-table-base',.38,.05,-2.9,-1.48,5.45,M.brass);
  box(room,'reading-corner-book',.51,.07,.4,-2.9,0,5.45,M.mint);
  cylinder(room,'floor-lamp-base',.34,.06,-6.4,-1.47,5.1,M.brass);
  cylinder(room,'floor-lamp-pole',.025,3.3,-6.4,.17,5.1,M.brass);
  mesh(room,'pleated-floor-lampshade',new THREE.CylinderGeometry(.29,.48,.63,48,1,true),M.fabric,-6.4,1.91,5.1);
  plant(room,7.5,-1.47,5.5,2.1);

  // A wall clock, travel map and ceiling beams complete the shared room.
  const clock=mesh(room,'wall-clock',new THREE.CylinderGeometry(.35,.35,.08,40),M.paper,-2.8,3.24,-2.21);clock.rotation.x=Math.PI/2;
  const clockRim=mesh(room,'clock-brass-rim',new THREE.TorusGeometry(.35,.023,8,40),M.brass,-2.8,3.24,-2.15);
  const minute=box(room,'clock-minute-hand',.018,.25,.015,-2.8,3.34,-2.14,M.ink);minute.rotation.z=-.45;
  const hour=box(room,'clock-hour-hand',.022,.18,.015,-2.87,3.23,-2.135,M.ink);hour.rotation.z=1.4;
  for(const x of [-7.5,-1.3,4.2])box(room,'ceiling-timber-beam',.16,.25,12,x,5.1,2.4,M.walnut);

  const motesGeometry=keep(new THREE.BufferGeometry());const motesArray=new Float32Array(100*3);
  for(let i=0;i<100;i++){motesArray[i*3]=-7+random()*14;motesArray[i*3+1]=.5+random()*3.6;motesArray[i*3+2]=-1.5+random()*5;}
  motesGeometry.setAttribute('position',new THREE.BufferAttribute(motesArray,3));
  const motes=new THREE.Points(motesGeometry,keep(new THREE.PointsMaterial({color:0xffefcc,size:.017,transparent:true,opacity:.35,depthWrite:false})));motes.name='sunlit-dust';room.add(motes);

  // Static furniture shares material batches; interactive and moving meshes keep their identity.
  room.updateMatrixWorld(true);
  const batches=new Map();
  room.traverse(node=>{
    if(!node.isMesh||node.isInstancedMesh||!node.material?.isMeshStandardMaterial||node.material.transparent)return;
    for(let p=node;p&&p!==room;p=p.parent)if(p.userData.action||p.userData.batchExempt)return;
    const geometry=node.geometry.index?node.geometry.toNonIndexed():node.geometry.clone();geometry.applyMatrix4(node.matrixWorld);
    if(!batches.has(node.material))batches.set(node.material,[]);batches.get(node.material).push({node,geometry});
  });
  for(const [material,entries]of batches){
    const geometry=keep(new THREE.BufferGeometry());
    for(const name of ['position','normal','uv']){
      const length=entries.reduce((n,e)=>n+e.geometry.getAttribute(name).array.length,0),array=new Float32Array(length);let cursor=0;
      for(const e of entries){const data=e.geometry.getAttribute(name).array;array.set(data,cursor);cursor+=data.length;}
      geometry.setAttribute(name,new THREE.BufferAttribute(array,name==='uv'?2:3));
    }
    const batch=new THREE.Mesh(geometry,material);batch.name='furniture-material-batch';batch.castShadow=true;batch.receiveShadow=true;room.add(batch);
    entries.forEach(({node,geometry})=>{node.removeFromParent();geometry.dispose();});
  }

  return { room, desk, book, cabinet, vanity, mirror, screen, screenIdle, motes, curtains, interactive,
    dispose() { resources.forEach(r=>r.dispose?.());mirror.getRenderTarget().dispose(); } };
}

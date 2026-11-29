
"use strict";
const { chromium, EXE } = require('./browser-runtime.cjs');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
(async () => {
 const browser = await chromium.launch({executablePath:EXE});
 try {
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.goto('http://127.0.0.1:4173/index.html');
  const result=await page.evaluate(async()=>{
   Store.data.settings.onboarded=true;
   App.go('camera'); Camera.renderStyles(); Camera.renderRecent();
   Camera.fallback('未开启相机，也可以从相册导入旅行照片。');
   const original=blobToDataUrl, sound=SoundFX.click;
   SoundFX.click=()=>{};
   const waiting=[];
   blobToDataUrl=(file,signal)=>new Promise((resolve,reject)=>{
    waiting.push({resolve,reject,signal});
    signal.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true});
   });
   const sample={type:'image/png',size:100};
   const first=Camera.fromFile(sample);
   const busy=Camera._importing && !document.getElementById('cam-import-status').hidden;
   Camera.cancelImport(); await first;
   const cancelled=!Camera._importing && !ConfirmBar.pending;
   const second=Camera.fromFile(sample);
   App.go('home'); await second;
   const leftClean=!Camera._importing && !ConfirmBar.pending;
   App.go('camera');
   const old=Camera.fromFile(sample);
   const fresh=Camera.fromFile(sample);
   await old;
   const latestOnly=waiting[2].signal.aborted && !waiting[3].signal.aborted && Camera._importing;
   Camera.cancelImport(); await fresh;
   blobToDataUrl=original;
   await Camera.fromFile(new File(['not an image'],'bad.png',{type:'image/png'}));
   const corruptReleased=!Camera._importing && !ConfirmBar.pending;
   const canvas=document.createElement('canvas');canvas.width=canvas.height=32;
   const ctx=canvas.getContext('2d');ctx.fillStyle='#214e40';ctx.fillRect(0,0,32,32);
   const blob=await new Promise(resolve=>canvas.toBlob(resolve));
   Camera.mode2='cutout';Camera.style='album';
   await Camera.fromFile(new File([blob],'photo.png',{type:'image/png'}));
   const cutoutRetained=ConfirmBar.pending?.cutout===true;
   const fallbackRetained=!document.getElementById('cam-fallback').hidden;
   ConfirmBar.pending=null;document.getElementById('cf-bar').classList.remove('on');
   SoundFX.click=sound;
   return {busy,cancelled,leftClean,latestOnly,corruptReleased,cutoutRetained,fallbackRetained};
  });
  for(const [k,v] of Object.entries(result)) assert.equal(v,true,k);
  // 正常取景态验证快门布局；无相机态按设计隐藏拍摄控件。
  await page.evaluate(()=>Camera.hideFallback());
  const geometry=[];
  for(const width of [360,390,430]) {
   await page.setViewportSize({width,height:844});
   const g=await page.evaluate(()=>{
    const bounds=id=>{const r=document.getElementById(id).getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right};};
    const view=bounds('view-camera'),shutter=bounds('shutter'),album=bounds('cam-album');
    return {view,shutter,album,scroll:document.documentElement.scrollWidth,viewport:innerWidth};
   });
   assert.ok(g.album.w>=44 && g.album.h>=44,'album touch target');
   assert.ok(g.album.right<=g.shutter.x,'album must not cover shutter');
   assert.ok(Math.abs((g.shutter.x+g.shutter.w/2)-(g.view.x+g.view.w/2))<=2,'shutter centered');
   assert.ok(g.scroll<=g.viewport+1,'no horizontal overflow');
   geometry.push({width,...g});
  }
  const out=path.resolve(__dirname,'../../scratch/camera-upgrade');fs.mkdirSync(out,{recursive:true});
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>Camera.fallback('相机暂不可用，你仍可以从相册导入旅行照片。'));
  await page.screenshot({path:path.join(out,'camera-idle.png')});
  await page.evaluate(()=>Camera.setImportBusy(true));
  await page.screenshot({path:path.join(out,'camera-loading.png')});
  fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({result,geometry},null,2));
  console.log('CAMERA-IMPORT PASS '+JSON.stringify(result));
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});


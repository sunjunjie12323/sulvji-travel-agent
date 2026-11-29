
"use strict";
const {chromium,EXE}=require('./browser-runtime.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
(async()=>{
 const browser=await chromium.launch({executablePath:EXE});
 try {
  const page=await browser.newPage();
  await page.goto('http://127.0.0.1:4173/index.html');
  await page.evaluate(()=>{Store.data.settings.onboarded=true;App.go('settings');});
  const reports=[];
  const out=path.resolve(__dirname,'../../scratch/sheet-layout');fs.mkdirSync(out,{recursive:true});
  for(const [width,height] of [[320,568],[360,640],[390,360],[430,932],[1280,900]]) {
   await page.setViewportSize({width,height});
   for(const kind of ['confirm','list','input']) {
    await page.evaluate(kind=>{
     Sheet.close();
     if(kind==='confirm')void Sheet.confirm('删除前请确认：照片、Live与寄语将从本机移除。'.repeat(24),'确认删除',true);
     if(kind==='list')void Sheet.list({title:'选择这段回忆的地点',options:Array.from({length:40},(_,i)=>({value:String(i),label:'旅行地点 '+i,sub:'地点说明与旅途记忆。'.repeat(6)})),value:'39'});
     if(kind==='input')void Sheet.input({title:'写一段旅行寄语'.repeat(8),value:'今天的旅途值得记住。'.repeat(30),multiline:true});
    },kind);
    await page.waitForTimeout(260);
    // 固定 260ms 不够：无头浏览器冷启动后出帧很慢，过渡会卡在 currentTime=0
    // （startTime 一直是 null、playState 却已经是 running），这时量到的还是场外位置。
    // 改成等真正的过渡跑完 —— 断言不变，只是不再赌时间。
    await page.evaluate(async()=>{
     const card=document.querySelector('#sheet-mask .sheet-card');
     const mask=document.querySelector('#sheet-mask');
     if(!card||!mask)return;
     const anims=card.getAnimations().concat(mask.getAnimations());
     await Promise.race([
      Promise.all(anims.map(a=>a.finished.catch(()=>{}))),
      new Promise(r=>setTimeout(r,1500)),
     ]);
    });
    const r=await page.evaluate(()=>{
     const box=document.querySelector('#sheet-mask .sheet-card').getBoundingClientRect();
     const footer=document.querySelector('#sheet-mask .sheet-btns').getBoundingClientRect();
     const buttons=[...document.querySelectorAll('#sheet-mask .sheet-btns button')];
     return {top:box.top,bottom:box.bottom,footerTop:footer.top,footerBottom:footer.bottom,overflow:document.documentElement.scrollWidth>innerWidth+1,
      clickable:buttons.every(b=>{const r=b.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return r.width>=44&&r.height>=44&&hit&&b.contains(hit);})};
    });
    reports.push({width,height,kind,...r});
    assert.ok(r.top>=-1 && r.bottom<=height+1,`${kind} outside viewport at ${width}x${height}: ${JSON.stringify(r)}`);
    assert.ok(r.clickable && !r.overflow && r.footerBottom<=height+1,'footer must remain visible/clickable');
    if (kind==='list') assert.ok(await page.evaluate(()=>{
      const selected=document.querySelector('#sheet-mask .sheet-opt.on').getBoundingClientRect();
      const body=document.querySelector('#sheet-mask .sheet-content').getBoundingClientRect();
      return selected.top>=body.top-1 && selected.bottom<=body.bottom+1;
    }),'selected option must be visible on opening');
    if(width===390 || width===360)await page.screenshot({path:path.join(out,`${width}-${kind}.png`)});
   }
  }
  await page.evaluate(()=>Sheet.close());
  fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(reports,null,2));
  console.log('SHEET-LAYOUT PASS');
 } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});


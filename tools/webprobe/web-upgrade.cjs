
"use strict";
const { chromium, EXE } = require('./browser-runtime.cjs');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({ executablePath: EXE });
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    await page.goto('http://127.0.0.1:4173/index.html');
    const result = await page.evaluate(async () => {
      await MediaDB.open();
      await MediaDB.put({id:'test-persist',frame:'data:image/png;base64,AAAA',photo:'data:image/png;base64,BBBB'});
      let media=await MediaDB.getAll();
      const committed=media['test-persist'].frame==='data:image/png;base64,AAAA';
      await MediaDB.put({id:'test-persist',frame:'data:image/png;base64,CCCC'});
      media=await MediaDB.getAll();
      const removedOldPhoto=!media['test-persist'].photo;
      Store.data.settings.onboarded=true;
      Store.data.stickers=[];
      Home.render();
      const homeEmpty=!!document.querySelector('.home-empty') && document.getElementById('trip-title').textContent.includes('你的旅行绘本');
      Store.data.stickers=[{id:'private-test',title:'回忆',privateOnly:true,frame:'assets/mem_01.jpg',province:'贵州" onclick="alert(1)'}];
      Store.saveNow();
      const persisted=JSON.parse(localStorage.getItem(Store.key)).stickers[0].privateOnly===true;
      const blocked=await ShareCard.share('private-test')===null;
      App.go('settings');
      document.querySelector('[data-setting="silentAll"]').focus();
      Settings.toggle('silentAll');
      const switchFocus=document.activeElement?.dataset.setting==='silentAll' && document.querySelector('[data-setting="silentAll"]').getAttribute('aria-checked')==='true';
      App.go('privacy');
      document.querySelector('[data-privacy="friends"]').focus();
      Privacy.pick('friends');
      const privacyFocus=document.activeElement?.dataset.privacy==='friends' && Store.data.settings.visibility==='friends';
      const privacyEscaped=!document.querySelector('[onclick="alert(1)"]') && document.getElementById('privacy-body').textContent.includes('贵州" onclick="alert(1)');
      const hint=document.getElementById('settings-body').textContent.includes('更换设备');
      const messages=[];
      const toast=Toast.show;
      Toast.show=message=>messages.push(message);
      const originalCreate=document.createElement.bind(document);
      async function importDump(dump) {
        let input;
        document.createElement=function(tag,...args){
          const element=originalCreate(tag,...args);
          if(tag==='input'){input=element;element.click=()=>{};}
          return element;
        };
        try {
          Settings.importAll();
          Object.defineProperty(input,'files',{value:[{size:100,text:async()=>JSON.stringify(dump)}]});
          await input.onchange();
        } finally { document.createElement=originalCreate; }
      }
      const valid={app:'guikesong-web',version:2,stickers:[{id:'import-test',title:'导入回忆'}],media:{'import-test':{frame:'data:image/png;base64,DDDD'}}};
      await importDump(valid);
      const imported=Store.data.stickers.some(v=>v.id==='import-test' && v.frame==='data:image/png;base64,DDDD');
      await importDump(valid);
      const deduped=Store.data.stickers.filter(v=>v.id==='import-test').length===1;
      const persistedImport=JSON.parse(localStorage.getItem(Store.key)).stickers.some(v=>v.id==='import-test');
      const count=Store.data.stickers.length;
      await importDump({...valid,app:'other-app'});
      const rejected=Store.data.stickers.length===count && messages.some(m=>m.includes('v2 备份'));
      let rolledBack=false;
      try {
        await MediaDB.putMany([{id:'atomic-first',frame:'data:image/png;base64,AAAA'},{id:'atomic-bad',frame:()=>{}}]);
      } catch (error) {
        const after=await MediaDB.getAll();
        rolledBack=!after['atomic-first'] && !after['atomic-bad'];
      }
      const realClear=MediaDB.clear, confirm=Sheet.confirm;
      Sheet.confirm=async()=>true;
      const beforeReset=JSON.stringify(Store.data);
      MediaDB.clear=async()=>{throw new Error('synthetic clear failure');};
      await Settings.resetAll();
      const resetFailureProtected=JSON.stringify(Store.data)===beforeReset;
      MediaDB.clear=realClear;
      await Settings.resetAll();
      const resetCommitted=Object.keys(await MediaDB.getAll()).length===0 && Store.data.stickers.length===0;
      const containersPreserved=['card-mask','card-dialog','place-overlay','place-bar'].every(id=>document.getElementById(id));
      Sheet.confirm=confirm;
      const albumControl=!!document.getElementById('cam-album') && document.getElementById('cam-album').textContent.includes('相册');
      const badFile={type:'text/plain',size:16};
      await Camera.fromFile(badFile);
      const typeRejected=messages.some(m=>m.includes('请选择图片文件'));
      await Camera.fromFile({type:'image/png',size:25*1024*1024});
      const sizeRejected=messages.some(m=>m.includes('超过24MB'));
      const realSound=SoundFX.click;
      SoundFX.click=()=>{};
      const canvas=document.createElement('canvas'); canvas.width=32;canvas.height=32;
      canvas.getContext('2d').fillRect(0,0,32,32);
      const imageBlob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      await Camera.fromFile(new File([imageBlob],'memory.png',{type:'image/png'}));
      const albumDecoded=!!ConfirmBar.pending && document.getElementById('cf-bar').classList.contains('on');
      ConfirmBar.pending=null; clearTimeout(ConfirmBar._t); document.getElementById('cf-bar').classList.remove('on');
      SoundFX.click=realSound;
      Toast.show=toast;
      return {committed,removedOldPhoto,persisted,blocked,hint,homeEmpty,switchFocus,privacyFocus,privacyEscaped,imported,deduped,persistedImport,rejected,rolledBack,resetFailureProtected,resetCommitted,containersPreserved,albumControl,typeRejected,sizeRejected,albumDecoded};
    });
    for(const [key,value] of Object.entries(result)) assert.equal(value,true,key);
    console.log('WEB-UPGRADE PASS '+JSON.stringify(result));
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});


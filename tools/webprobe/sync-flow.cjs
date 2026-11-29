
"use strict";
const {chromium,EXE}=require('./browser-runtime.cjs');
const assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({executablePath:EXE});try{
 const contexts=await Promise.all([browser.newContext(),browser.newContext(),browser.newContext()]);
 const pages=await Promise.all(contexts.map(c=>c.newPage()));
 for(const p of pages)await p.goto('http://127.0.0.1:4173/index.html');
 const name='sync_'+Date.now(),password='test-only-password-123';
 const req=(p,path,data)=>p.evaluate(async({path,data})=>{const r=await fetch('/api/sync/'+path,{method:data===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-Guikesong-Sync':'1'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,...await r.json()};},{path,data});
 assert.equal((await req(pages[0],'register',{name,password})).status,200);
 assert.equal((await req(pages[1],'login',{name,password})).status,200);
 const cookies=await contexts[0].cookies();assert.ok(cookies.find(c=>c.name==='gks_session'&&c.httpOnly&&c.sameSite==='Strict'));
 await pages[0].evaluate(()=>{Store.data.settings.onboarded=true;Store.data.stickers=[{id:'shared1',title:'旅行',photo:'data:image/png;base64,AAAA',privateOnly:false},{id:'private1',privateOnly:true,title:'私密'}];});
 const snapshot=await pages[0].evaluate(()=>CloudSync.makeSnapshot());assert.equal(snapshot.stickers.length,1);
 assert.equal((await req(pages[0],'snapshot',{revision:0,snapshot})).revision,1);
 const remote=await req(pages[1],'snapshot');assert.equal(remote.snapshot.stickers[0].id,'shared1');
 const restored=await pages[1].evaluate(async remote=>{Store.data.settings.onboarded=true;const x=await CloudSync.mergeSnapshot(remote.snapshot);return {x,items:Store.data.stickers};},remote);
 assert.equal(restored.x.added,1);assert.equal(restored.items[0].title,'旅行');
 await pages[1].reload();await pages[1].waitForTimeout(150);
 assert.equal(await pages[1].evaluate(()=>Store.data.stickers[0].photo),'data:image/png;base64,AAAA');
 assert.equal((await pages[1].evaluate(s=>CloudSync.mergeSnapshot(s),remote.snapshot)).skipped,1);
 assert.equal((await req(pages[1],'snapshot',{revision:0,snapshot})).status,409);
 assert.equal((await req(pages[0],'snapshot',{revision:1,snapshot:{format:1,stickers:[{id:'secret',privateOnly:true}]}})).status,400);
 assert.equal((await req(pages[2],'snapshot')).status,401);
 assert.equal((await req(pages[2],'register',{name:name+'_other',password})).status,200);
 assert.equal((await req(pages[2],'snapshot')).snapshot,null);
 const noCsrf=await pages[0].evaluate(async()=>{const r=await fetch('/api/sync/snapshot',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});return r.status;});assert.equal(noCsrf,403);
 assert.equal((await req(pages[0],'snapshot',{revision:1,snapshot:null})).revision,2);
 assert.equal((await req(pages[1],'snapshot')).snapshot,null);
 await req(pages[0],'logout',{});assert.equal((await req(pages[0],'snapshot')).status,401);
 console.log('SYNC-FLOW PASS: two-client restore, persistence, dedupe, conflict, isolation, private filter, CSRF, logout');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});


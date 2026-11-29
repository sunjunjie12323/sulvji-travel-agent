
"use strict";
const {chromium,EXE}=require('./browser-runtime.cjs');
const assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({executablePath:EXE});try{
 const page=await browser.newPage();await page.goto('http://127.0.0.1:4173/index.html');
 await page.evaluate(()=>{Store.data.settings.onboarded=true;App.go('settings');document.querySelector('[data-setting="silentAll"]').focus();window.sheetResult='pending';Sheet.list({title:'选一个',options:[{value:'a',label:'甲'},{value:'b',label:'乙'}],value:'b'}).then(v=>window.sheetResult=v);});
 await page.locator('.sheet-opt.on').waitFor();await page.waitForTimeout(80);
 assert.equal(await page.evaluate(()=>document.activeElement.dataset.v),'b');
 await page.keyboard.press('Enter');await page.waitForTimeout(40);
 assert.equal(await page.evaluate(()=>window.sheetResult),'b');
 assert.equal(await page.evaluate(()=>document.activeElement.dataset.setting),'silentAll');
 await page.evaluate(()=>{window.sheetResult='pending';Sheet.confirm('确认吗').then(v=>window.sheetResult=v);});await page.waitForTimeout(80);
 await page.locator('#sheet-yes').focus();await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>document.activeElement.id),'sheet-no');
 await page.keyboard.press('Shift+Tab');assert.equal(await page.evaluate(()=>document.activeElement.id),'sheet-yes');
 await page.keyboard.press('Escape');assert.equal(await page.evaluate(()=>window.sheetResult),false);
 const replaced=await page.evaluate(async()=>{const old=Sheet.input({title:'旧',value:'保留初值'});const next=Sheet.list({title:'新',options:[]});const result=await old;Sheet.close();return [result,await next];});assert.deepEqual(replaced,[null,null]);
 await page.evaluate(()=>{window.sheetResult='pending';Sheet.input({title:'<img src=x onerror=alert(1)>',placeholder:'" autofocus="true',value:'原文'}).then(v=>window.sheetResult=v);});await page.waitForTimeout(80);
 assert.equal(await page.locator('#sheet-field').inputValue(),'原文');assert.equal(await page.locator('.sheet-card img').count(),0);
 await page.locator('#sheet-field').dispatchEvent('keydown',{key:'Enter',isComposing:true,bubbles:true});assert.equal(await page.evaluate(()=>window.sheetResult),'pending');
 await page.keyboard.press('Enter');assert.equal(await page.evaluate(()=>window.sheetResult),'原文');
 console.log('SHEET-INTERACTION PASS');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});


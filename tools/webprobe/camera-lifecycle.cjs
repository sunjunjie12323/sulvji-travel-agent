
"use strict";
const {chromium,EXE}=require('./browser-runtime.cjs');
const assert=require('node:assert/strict');
(async()=>{const b=await chromium.launch({executablePath:EXE});try{
 const page=await b.newPage();await page.goto('http://127.0.0.1:4173/index.html');
 const result=await page.evaluate(async()=>{
  Store.data.settings.onboarded=true;App.go('camera');
  const pending=[];const original=navigator.mediaDevices.getUserMedia;
  navigator.mediaDevices.getUserMedia=()=>new Promise((resolve,reject)=>pending.push({resolve,reject}));
  const makeStream=()=>{const c=document.createElement('canvas');c.width=c.height=32;return c.captureStream();};
  const first=Camera.initStream();App.go('home');const late=makeStream();pending[0].resolve(late);await first;
  const lateStopped=late.getTracks().every(t=>t.readyState==='ended')&&!Camera.stream;
  App.go('camera');const old=Camera.initStream();const fresh=Camera.retry();
  const a=makeStream(),z=makeStream();pending[2].resolve(z);await fresh;pending[1].resolve(a);await old;
  const newestWins=Camera.stream===z&&a.getTracks().every(t=>t.readyState==='ended');
  App.go('home');const exitStopped=z.getTracks().every(t=>t.readyState==='ended')&&document.getElementById('cam-video').srcObject===null;
  App.go('camera');const denied=Camera.initStream();App.go('home');pending[3].reject(new Error('denied'));await denied;
  const noRetryAfterExit=pending.length===4;
  navigator.mediaDevices.getUserMedia=original;
  const flash=document.getElementById('cam-flash');flash.classList.remove('on');
  let fail=true;
  const track={getCapabilities:()=>({torch:true}),applyConstraints:async()=>{if(fail)throw new Error('denied');}};
  Camera.stream={getVideoTracks:()=>[track],getTracks:()=>[]};
  await Camera.toggleTorch();const torchReject=!flash.classList.contains('on');fail=false;await Camera.toggleTorch();
  const torchSuccess=flash.classList.contains('on')&&flash.getAttribute('aria-pressed')==='true';
  Camera.releaseStream();
  const realRecorder=window.MediaRecorder;
  class Recorder {
   static isTypeSupported(){return true;}
   constructor(){this.state='inactive';this.mimeType='video/webm';}
   start(){this.state='recording';}
   stop(){this.state='inactive';queueMicrotask(()=>{this.ondataavailable({data:new Blob(['video'],{type:'video/webm'})});this.onstop();});}
  }
  window.MediaRecorder=Recorder;Camera.stream=makeStream();
  const recording=Camera.record3s();Camera.releaseStream();const video=await recording;
  const recordingClosed=video.startsWith('data:video/webm;base64,')&&!Camera.recorder;
  window.MediaRecorder=undefined;
  let fallback=false;try{await Camera.record3s();}catch(e){fallback=true;}
  window.MediaRecorder=realRecorder;
  // 保存必须等录制返回，不能先解构出空video。
  const frame=Camera.renderFrame,swap=Camera.aiSwap,pop=SoundFX.pop,fly=ConfirmBar.fly;
  Camera.renderFrame=async()=>({frame:'data:image/png;base64,AAAA',cutout:false});Camera.aiSwap=()=>{};SoundFX.pop=()=>{};ConfirmBar.fly=()=>{};
  let release;const p={s:{id:'record-save',style:'album'},raw:'x',cutout:false,video:null,videoReady:new Promise(r=>release=r)};
  const saving=ConfirmBar.save(p);const waits=!Store.data.stickers.some(s=>s.id==='record-save');p.video=video;release(video);await saving;
  const savedVideo=Store.data.stickers.find(s=>s.id==='record-save').video===video;
  Camera.renderFrame=frame;Camera.aiSwap=swap;SoundFX.pop=pop;ConfirmBar.fly=fly;
  return {lateStopped,newestWins,exitStopped,noRetryAfterExit,torchReject,torchSuccess,recordingClosed,fallback,waits,savedVideo};
 });
 for(const [key,val]of Object.entries(result))assert.equal(val,true,key);
 console.log('CAMERA-LIFECYCLE PASS '+JSON.stringify(result));
}finally{await b.close();}})().catch(e=>{console.error(e);process.exitCode=1;});


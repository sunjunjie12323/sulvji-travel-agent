/* A quiet, original piano-and-pad score. One persistent audio graph for the room. */
(function () {
  'use strict';
  let ctx, master, reverb, compressor, analyser, samples, timer=0, next=0, step=0, started=false;
  let enabled=true;
  try { enabled=localStorage.getItem('travel-room-music') !== 'off'; } catch (_) {}
  const button=()=>document.getElementById('room-music');
  const notes=[60,64,67,71, 62,67,69,74, 59,62,67,71, 57,60,64,69];
  const melody=[0,2,1,3,2,1,0,2, 1,3,2,0,2,3,1,0];
  function update() {
    const b=button();if(!b)return;
    b.setAttribute('aria-pressed',String(enabled));
    b.setAttribute('aria-label', enabled ? '关闭书屋音乐' : '开启书屋音乐');
    b.title=enabled ? (started ? '书屋音乐 · 播放中' : '书屋音乐 · 点击后响起') : '书屋音乐 · 已关闭';
    b.classList.toggle('is-playing',enabled && started && ctx?.state==='running');
    b.querySelector('.room-music-label').textContent=enabled?(started?'音乐开':'开启音乐'):'音乐关';
  }
  function graph() {
    if(ctx)return true;
    const Audio=window.AudioContext||window.webkitAudioContext;if(!Audio)return false;
    try {
      ctx=new Audio();master=ctx.createGain();master.gain.value=0;
      compressor=ctx.createDynamicsCompressor();compressor.threshold.value=-22;compressor.ratio.value=3;
      analyser=ctx.createAnalyser();analyser.fftSize=256;samples=new Float32Array(analyser.fftSize);
      master.connect(compressor);compressor.connect(analyser);analyser.connect(ctx.destination);
      ctx.addEventListener('statechange',update);
      const impulse=ctx.createBuffer(2,ctx.sampleRate*2.8,ctx.sampleRate);
      for(let c=0;c<2;c++){const data=impulse.getChannelData(c);for(let i=0;i<data.length;i++)data[i]=(Math.random()*2-1)*Math.pow(1-i/data.length,3.3)*.4;}
      reverb=ctx.createConvolver();reverb.buffer=impulse;
      const wet=ctx.createGain();wet.gain.value=.24;reverb.connect(wet);wet.connect(master);
      return true;
    } catch (_) {ctx=null;return false;}
  }
  function tone(midi,when,duration,volume,pad=false) {
    const gain=ctx.createGain(),filter=ctx.createBiquadFilter();filter.type='lowpass';filter.frequency.value=pad?850:2700;
    gain.gain.setValueAtTime(.0001,when);gain.gain.exponentialRampToValueAtTime(volume,when+(pad?.8:.018));
    gain.gain.exponentialRampToValueAtTime(.0001,when+duration);
    filter.connect(gain);gain.connect(master);gain.connect(reverb);
    const frequency=440*Math.pow(2,(midi-69)/12);
    for(const [multiple,amount] of (pad?[[1,1],[2,.15]]:[[1,1],[2,.28],[3,.07]])) {
      const oscillator=ctx.createOscillator(),level=ctx.createGain();oscillator.type='sine';oscillator.frequency.value=frequency*multiple;level.gain.value=amount;
      oscillator.connect(level);level.connect(filter);oscillator.start(when);oscillator.stop(when+duration+.1);
      oscillator.onended=()=>{oscillator.disconnect();level.disconnect();};
    }
    // Disconnect the shared voice after its tail has finished.
    const cleanup=ctx.createOscillator();const silence=ctx.createGain();silence.gain.value=0;cleanup.connect(silence);silence.connect(ctx.destination);
    cleanup.start(when);cleanup.stop(when+duration+.2);cleanup.onended=()=>{gain.disconnect();filter.disconnect();cleanup.disconnect();silence.disconnect();};
  }
  function schedule() {
    if(!enabled||ctx?.state!=='running'||document.hidden)return;
    if(next<ctx.currentTime)next=ctx.currentTime+.08;
    while(next<ctx.currentTime+.7){
      const bar=Math.floor(step/8)%4,base=bar*4;
      if(step%8===0)for(let i=0;i<3;i++)tone(notes[base+i]-12,next,7.4,.035,true);
      const m=notes[base+melody[step%melody.length]];
      tone(m+(step%4===3?12:0),next,3.4,step%2===0?.13:.075);
      if(step%4===0)tone(notes[base]-12,next,3.8,.075);
      next+=.78;step++;
    }
  }
  async function start() {
    if(!enabled||document.hidden||!graph())return;
    try {await ctx.resume();if(ctx.state!=='running'){update();return;}started=true;master.gain.setTargetAtTime(.36,ctx.currentTime,.7);if(!timer)timer=setInterval(schedule,200);schedule();update();}catch(_){update();}
  }
  async function toggle() {
    if(enabled && (!started || ctx?.state!=='running')){await start();return;}
    enabled=!enabled;try{localStorage.setItem('travel-room-music',enabled?'on':'off');}catch(_){}
    if(enabled)await start();else if(ctx){master.gain.setTargetAtTime(.0001,ctx.currentTime,.12);clearInterval(timer);timer=0;}
    update();
  }
  ['pointerdown','keydown'].forEach(type=>window.addEventListener(type,event=>{if(event.isTrusted && !started && event.target?.closest?.('#room-music')===null)start();},{passive:true}));
  document.addEventListener('visibilitychange',()=>{
    if(!ctx)return;
    if(document.hidden){clearInterval(timer);timer=0;ctx.suspend().catch(()=>{});}else if(enabled&&started)start();
  });
  window.addEventListener('pagehide',()=>{clearInterval(timer);timer=0;ctx?.suspend().catch(()=>{});});
  window.addEventListener('pageshow',()=>{if(enabled&&started)start();});
  button()?.addEventListener('click',toggle);update();
  window.RoomAudio={toggle,getState:()=>{
    let rms=0;if(analyser){analyser.getFloatTimeDomainData(samples);rms=Math.sqrt(samples.reduce((sum,v)=>sum+v*v,0)/samples.length);}
    return {enabled,started,state:ctx?.state||'locked',step,contexts:ctx?1:0,rms};
  }};
})();

// Run in the Crosscheck tree. Synthetic engine and audio, real Obsidian UI and mouse/keyboard.
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const {open,wait}=await import(pathToFileURL(path.resolve('test/obsidian/harness.mjs')).href);
const o=await open({entry:'test/ui/main.ts',args:['--use-fake-device-for-media-stream']});
const p=o.page;p.setDefaultTimeout(6000);
const failed=[];
try{
 console.log('Obsidian',o.version);
 await p.evaluate(async()=>{
   const plug=app.plugins.plugins.crosscheck,path='Crosscheck/Input.md';
   await plug.fake.add(path,{title:'Input',goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
   const w=window.rig={live:0,requests:0,transcribed:0,plug,log:[],list:new Map()};
   Object.defineProperties(speechSynthesis,{getVoices:{value:()=>[]},speak:{value:()=>{throw Error('No speech expected')}},cancel:{value:()=>{}}});
   navigator.mediaDevices.getUserMedia=async()=>{
     w.requests++;w.live++;const t=w.track=Object.assign(new EventTarget(),{stop(){w.live--}});
     return {getTracks:()=>[t],getAudioTracks:()=>[t]};
   };
   window.AudioContext=class{createAnalyser(){return {fftSize:8,getFloatTimeDomainData(){}}}createMediaStreamSource(){return {connect(){}}}close(){}};
   window.MediaRecorder=class extends EventTarget{state='inactive';start(){this.state='recording'}stop(){this.state='inactive';this.dispatchEvent(new Event('stop'))}};
   window.OfflineAudioContext=class{async decodeAudioData(){return {getChannelData:()=>new Float32Array([0.5])}}};
   plug.engine.transcribe=async()=>{w.transcribed++;return {text:'Synthetic question'}};
   for (const name of ['addEventListener','removeEventListener']){
     const orig=window[name];
     window[name]=function(type,fn,opts){
       if(type==='pointerup' && (opts===true||opts?.capture) && new Error().stack.includes('plugin:crosscheck')){
         if(name==='addEventListener')w.list.set(fn,fn.toString());else w.list.delete(fn);
       }
       return orig.call(this,type,fn,opts);
     };
   }
   w.setup=async()=>{
     const l=w.leaf=app.workspace.getLeaf('tab');
     await l.setViewState({type:'crosscheck-page',state:{path},active:true});app.workspace.setActiveLeaf(l,{focus:true});
     const m=w.m=l.view.composer.mic;w.v=l.view.host.voice;
     for(const type of ['click','pointerdown','pointerup','keydown','keyup','pointercancel'])m.button.addEventListener(type,e=>w.log.push([type,e.pointerType?e.pointerType+e.pointerId:e.key??e.pointerId,e.isTrusted,w.v.step,m.button.getAttribute('aria-label'),Math.round(performance.now())]),true);
     const draw=m.draw.bind(m);
     m.draw=()=>{if(w.failIdle&&w.v.step==='idle'){w.failIdle=false;throw Error('FAKE_DRAW_FAILURE')}draw()};
     w.cancel=()=>m.line.querySelector('[data-cc=cancel-voice]').click();
     w.snap=()=>({step:w.v.step,live:w.live,requests:w.requests,transcribed:w.transcribed,sent:plug.fake.calls.filter(c=>c[0]==='send').length,events:w.log});
   };
   await w.setup();
 });
 const button=pg=>pg.locator('[data-cc=mic]:visible').last();
 const aim=async pg=>{const r=await button(pg).boundingBox();await pg.mouse.move(r.x+3,r.y+r.height/2)};
 const busy=async()=>{for(let i=0;i<50;i++){if(await p.evaluate(()=>rig.v.step==='listening'))return;await wait(50)}throw Error('Expected recording')};
 await p.evaluate(()=>{
   const m=rig.m,draw=m.draw.bind(m);
   m.draw=()=>{if(rig.breakLive&&rig.v.step==='listening'){rig.breakLive=false;rig.threw=true;throw Error('FAKE_LIVE_FAILURE')}draw()};
 });
 for(const mode of ['cancel','automatic end','live draw failed','stale Stop','explicit Stop']){
   for(const click of [false,true]){
     await wait(390);
     const before=await p.evaluate(mode=>{rig.log=[];rig.threw=false;rig.breakLive=mode==='live draw failed';return rig.snap()},mode);
     await button(p).click();
     if(mode==='live draw failed')await p.waitForFunction(()=>rig.threw&&rig.v.step==='idle');
     else{
       await busy();
       if(mode==='cancel')await p.locator('[data-cc=cancel-voice]:visible').last().click();
       if(mode==='automatic end')await p.evaluate(()=>rig.track.dispatchEvent(new Event('ended')));
       if(mode==='stale Stop')await p.evaluate(()=>{rig.failIdle=true;rig.cancel()});
       if(mode==='explicit Stop')await button(p).click();
       await p.waitForFunction(()=>rig.v.step==='idle');
     }
     const prior=await p.evaluate(()=>({...rig.snap(),label:rig.m.button.getAttribute('aria-label')}));
     assert.equal(prior.live,0);assert.equal(prior.requests,before.requests+1);
     if(mode==='stale Stop')assert.match(prior.label,/^Stop/);else assert.equal(prior.label,'Talk');
     if(click)await p.evaluate(()=>rig.m.button.click());
     await wait(420);
     const after=await p.evaluate(()=>{const s=rig.snap();rig.v.cancel();return s});
     console.log(mode,click?'click-only':'no click',JSON.stringify({label:prior.label,newRequests:after.requests-prior.requests,step:after.step,live:after.live,sent:after.sent,events:after.events}));
     if(after.step!=='idle'||after.live||after.requests!==prior.requests||after.transcribed!==prior.transcribed||after.sent)failed.push([mode,click]);
   }
 }
 assert.deepEqual(failed,[]);
}finally{await o.close()}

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
   const matches=n=>n.innerText.includes('Microphone is off. Press Talk again to start.');
   rig.seen=new Set();
   rig.visible=()=>[...document.querySelectorAll('.notice')].filter(matches).filter(n=>n.checkVisibility()&&Number(getComputedStyle(n).opacity)>0.05);
   new MutationObserver(()=>[...document.querySelectorAll('.notice')].filter(matches).forEach(n=>rig.seen.add(n))).observe(document.body,{childList:true,subtree:true,characterData:true});
   rig.report=()=>({step:rig.v.step,live:rig.live,requests:rig.requests,total:rig.seen.size,visible:rig.visible().length,visibleTexts:rig.visible().map(n=>n.innerText),transcribed:rig.transcribed,sent:rig.plug.fake.calls.filter(c=>c[0]==='send').length});
 });
 const report=async label=>{const s=await p.evaluate(()=>rig.report());console.log(label,JSON.stringify(s));return s};
 await button(p).click();await busy();await wait(100);
 await p.evaluate(async()=>{
   rig.cancel();if(rig.v.step!=='idle')throw Error('not idle');
   for(let i=0;i<3;i++){rig.m.button.click();await new Promise(done=>setTimeout(done,35))}
 });
 await wait(115);
 const blocked=await report('three clicks within 100 ms of Cancel');
 if(blocked.step!=='idle'||blocked.live||blocked.requests!==1||blocked.sent||blocked.transcribed)failed.push('unexpected activity');
 if(blocked.total>1||blocked.visible>1)failed.push('duplicate off notices');
 await wait(500);
 const after=await report('nothing queued');
 if(after.live||after.requests!==1||after.sent||after.transcribed)failed.push('queued start');
 await button(p).click();await busy();
 for(const ms of [100,560]){
   await wait(ms);
   const live=await report('fresh recording +'+ms+' ms');
   if(live.live!==1||live.requests!==2||live.visible>0)failed.push('visible off notice while listening +'+ms);
 }
 await p.evaluate(()=>rig.cancel());assert.deepEqual(failed,[]);
}finally{await o.close()}

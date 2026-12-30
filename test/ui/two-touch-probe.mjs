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
     w.requests++;w.live++;const t=Object.assign(new EventTarget(),{stop(){w.live--}});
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
     for(const type of ['click','pointerdown','pointerup','keydown','keyup','pointercancel'])m.button.addEventListener(type,e=>w.log.push([type,e.pointerType||e.key,e.isTrusted,w.v.step,m.button.getAttribute('aria-label'),Math.round(performance.now())]),true);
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
 const run=async (pg,name,fn,transcribed=0)=>{
   await wait(375);
   const before=await p.evaluate(()=>{rig.log=[];return rig.snap()});
   await button(pg).click();await busy();await wait(50);
   await fn();
   await wait(425);
   const after=await p.evaluate(()=>{const state=rig.snap();rig.v.cancel();return state});
   console.log(name,JSON.stringify(after));
   if(after.step!=='idle'||after.live!==0||after.requests!==before.requests+1||after.transcribed!==before.transcribed+transcribed||after.sent)failed.push(name);
 };
 const stale=async()=>p.evaluate(()=>{
   rig.failIdle=true;rig.cancel();rig.m.button.focus();
   if(rig.v.step!=='idle'||!rig.m.button.hasClass('is-listening'))throw Error('Need stale Stop');
 });
 for(const mode of ['Enter control','Space control','Space then Enter','Space then Enter refocus','two IDs control','two IDs overlap']){
   await wait(450);
   const before=await p.evaluate(()=>{rig.log=[];return rig.snap()});
   await button(p).click();await busy();await button(p).focus();await wait(120);
   if(mode.startsWith('two')){
     await p.evaluate(()=>{
       rig.touch=(type,id)=>rig.m.button.dispatchEvent(new PointerEvent(type,{pointerId:id,pointerType:'touch',isPrimary:id===33,bubbles:true,detail:type==='click'?1:0}));
       rig.touch('pointerdown',33);
     });
     if(mode.endsWith('overlap'))await p.evaluate(()=>{rig.touch('pointerdown',34);rig.touch('pointerup',34);rig.touch('click',34)});
     else await p.keyboard.press('Enter');
   }else{
     if(mode!=='Enter control')await p.keyboard.down('Space');
     if(mode!=='Space control')await p.keyboard.press('Enter');
   }
   await wait(480);
   const middle=await p.evaluate(()=>({step:rig.v.step,focus:document.activeElement===rig.m.button,label:rig.m.button.getAttribute('aria-label')}));
   if(mode.endsWith('refocus'))await button(p).focus();
   if(mode.startsWith('two'))await p.evaluate(()=>{rig.touch('pointerup',33);rig.touch('click',33)});
   else if(mode!=='Enter control')await p.keyboard.up('Space');
   await wait(280);
   const after=await p.evaluate(()=>{const s=rig.snap();rig.v.cancel();return s});
   console.log(JSON.stringify({mode,middle,requests:after.requests-before.requests,transcribed:after.transcribed-before.transcribed,step:after.step,live:after.live,sent:after.sent,events:after.events}));
 }
}finally{await o.close()}

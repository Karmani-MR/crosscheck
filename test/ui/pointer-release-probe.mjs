// Run from the Crosscheck root. Only fake input devices and synthetic speech.
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const {open,wait}=await import(pathToFileURL(path.resolve('test/obsidian/harness.mjs')).href);
const o=await open({entry:'test/ui/main.ts',args:['--use-fake-device-for-media-stream']});
const p=o.page;p.setDefaultTimeout(6000);
try{
 console.log('Obsidian',o.version);
 await p.evaluate(async()=>{
   const plug=app.plugins.plugins.crosscheck,path='Crosscheck/Two panes.md';
   await plug.fake.add(path,{title:'Two panes',goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
   const w=window.rig={live:0,requests:0,transcribed:0,plug,log:[]};
   Object.defineProperties(speechSynthesis,{getVoices:{value:()=>[]},speak:{value:()=>{throw Error('No speech expected')}},cancel:{value:()=>{}}});
   navigator.mediaDevices.getUserMedia=async()=>{
     w.requests++;w.live++;const t=Object.assign(new EventTarget(),{stop(){w.live--}});
     return {getTracks:()=>[t],getAudioTracks:()=>[t]};
   };
   window.AudioContext=class{createAnalyser(){return {fftSize:8,getFloatTimeDomainData(){}}}createMediaStreamSource(){return {connect(){}}}close(){}};
   window.MediaRecorder=class extends EventTarget{state='inactive';start(){this.state='recording'}stop(){this.state='inactive';this.dispatchEvent(new Event('stop'))}};
   window.OfflineAudioContext=class{async decodeAudioData(){return {getChannelData:()=>new Float32Array([0.5])}}};
   plug.engine.transcribe=async()=>{w.transcribed++;return {text:'Synthetic question'}};
   for(const key of ['A','B']){
    const l=app.workspace.getLeaf(key==='A'?'tab':'split','vertical');
    await l.setViewState({type:'crosscheck-page',state:{path},active:true});app.workspace.setActiveLeaf(l,{focus:true});
    const m=w[key]=l.view.composer.mic;w.v=l.view.host.voice;
    for(const type of ['click','pointerdown','pointercancel','keydown'])m.button.addEventListener(type,e=>w.log.push([key,type,e.detail,e.key,w.v.step,m.button.getAttribute('aria-label')]),true);
   }
   const draw=w.A.draw.bind(w.A);
   w.A.draw=()=>{if(w.failIdle&&w.v.step==='idle'){w.failIdle=false;throw Error('FAKE_DRAW_FAILURE')}draw()};
   w.snap=()=>({step:w.v.step,live:w.live,requests:w.requests,transcribed:w.transcribed,sent:plug.fake.calls.filter(c=>c[0]==='send').length,events:w.log});
 });
 const at=key=>p.evaluate(k=>{const r=rig[k].button.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]},key);
 const press=async(key,count)=>{await p.mouse.move(...await at(key));await p.mouse.down({clickCount:count});await p.mouse.up({clickCount:count})};
 const report=async mode=>{
   const s=await p.evaluate(()=>({...rig.snap(),label:rig.A.button.getAttribute('aria-label')}));
   console.log(mode,JSON.stringify(s));
   await p.evaluate(()=>{rig.v.cancel();rig.log=[]});await wait(400);
 };
 await p.evaluate(()=>{for(const type of ['pointerup','keyup'])window.addEventListener(type,e=>rig.log.push(['window',type,e.detail,e.key,rig.v.step,rig.A.button.getAttribute('aria-label')]),true)});
 await p.mouse.move(...await at('A'));await p.mouse.down();await p.mouse.move(15,20,{steps:4});await p.mouse.up();
 await wait(70);await press('A',1);await wait(120);await report('orphan Talk then ordinary Talk');
 await press('B',1);await p.waitForFunction(()=>rig.v.step==='listening');
 await p.mouse.move(...await at('A'));await p.mouse.down();await p.mouse.move(15,20,{steps:4});await p.mouse.up();
 await p.evaluate(()=>rig.B.line.querySelector('[data-cc=cancel-voice]').click());await wait(60);
 await p.evaluate(()=>rig.A.button.click());await wait(120);await report('orphan Stop then deliberate click-only Talk');
 for(const mode of ['delayed click still stale','delayed click after retry','held Space control','held Space unrelated pointer release']){
   await press('B',1);await p.waitForFunction(()=>rig.v.step==='listening');
   if(mode.includes('unrelated')){
     await p.mouse.move(15,20);await p.mouse.down();
   }
   await p.evaluate(()=>{
     rig.failIdle=true;rig.B.line.querySelector('[data-cc=cancel-voice]').click();rig.A.button.focus();
     if(!rig.A.button.hasClass('is-listening')||rig.v.step!=='idle')throw Error('expected stale Stop');
   });
   if(mode.startsWith('delayed')){
     await p.evaluate(()=>{
       for(const type of ['pointerdown','pointerup'])rig.A.button.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:5,pointerType:'touch'}));
     });
     await wait(mode.endsWith('retry')?420:50);
     await p.evaluate(()=>rig.A.button.dispatchEvent(new PointerEvent('click',{bubbles:true,detail:1,pointerId:5,pointerType:'touch'})));
   }else{
     await p.keyboard.down('Space');if(mode.includes('unrelated'))await p.mouse.up();await wait(420);await p.keyboard.up('Space');
   }
   await wait(160);await report(mode);
 }
}finally{await o.close()}

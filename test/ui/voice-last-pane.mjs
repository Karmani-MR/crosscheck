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
 await p.evaluate(async()=>{
   const w=rig;
   w.about=w.m.speech.about;
   w.path='Crosscheck/Input.md';w.other='Crosscheck/Independent.md';
   await w.plug.fake.add(w.other,{title:'Independent',goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
   w.owner=()=>Array.from(w.v.listeners.values()).filter(who=>who===w.about).length;
   w.open=async(path,isPop=false)=>{
     const l=w.leaf=isPop?app.workspace.openPopoutLeaf():app.workspace.getLeaf('tab');
     await l.setViewState({type:'crosscheck-page',state:{path},active:true});app.workspace.setActiveLeaf(l,{focus:true});
     w.m=l.view.composer.mic;
     return w.m.speech.about===w.about;
   };
   w.state=()=>({same:w.m.speech.about===w.about,step:w.v.step,live:w.live,requests:w.requests,words:w.transcribed,subs:w.owner(),sent:w.plug.fake.calls.filter(c=>c[0]==='send').length});
 });
 const report=async label=>{const state=await p.evaluate(()=>rig.state());console.log(label,state);return state};
 const check=(v,s)=>{if(!v)failed.push(s)};
 const activation=async(label,expected)=>{
   const before=await p.evaluate(()=>{const n=rig.requests;rig.m.button.click();return n});
   await wait(125);const s=await report(label);
   check(s.live===expected&&s.requests===before+expected&&!s.sent,label);
   if(s.live)await p.evaluate(()=>rig.v.cancel());
 };
 const quiet=()=>p.waitForFunction(()=>rig.v.step==='idle'&&rig.live===0);
 await wait(375);await button(p).click();await busy();
 await p.evaluate(()=>rig.leaf.detach());await quiet();await wait(600);
 const gone=await report('last pane closed, automatic end before reopen');
 assert.equal(gone.subs,0);assert.equal(gone.live,0);check(gone.words===0,'last live pane must discard, not transcribe');
 assert.equal(await p.evaluate(()=>rig.open(rig.path)),true);
 await wait(480);
 await activation('click-only in reopened chat after 480 ms',1);
 await wait(1200);
 await activation('click-only after another 1200 ms',1);
 await p.evaluate(()=>rig.leaf.detach());assert.equal(await p.evaluate(()=>rig.open(rig.other)),false);
 await activation('unrelated chat unaffected',1);
 await p.evaluate(()=>rig.leaf.detach());
 const opened=p.context().waitForEvent('page');
 assert.equal(await p.evaluate(()=>rig.open(rig.path,true)),true);
 const own=await opened;own.setDefaultTimeout(6000);
 await own.setViewportSize({width:1100,height:700});await own.bringToFront();
 await own.evaluate(()=>{window.focus();window.dispatchEvent(new Event('focus'))});
 await button(own).waitFor();await wait(425);
 await activation('same chat reopened in popout',1);
 await button(own).click();await busy();await button(own).press('Enter');await quiet();
 const physical=await report('fresh pointer Talk and Enter Stop');
 assert.equal(physical.live,0);assert.ok(physical.same);
 await wait(430);await activation('click-only after fresh ordinary start and stop',1);
 await p.evaluate(()=>{rig.leaf.detach()});await wait(1000);
 assert.equal(await p.evaluate(()=>rig.open(rig.path)),true);
 await wait(420);await activation('reopened after idle closure',1);
 assert.deepEqual(failed,[]);
}finally{await o.close()}

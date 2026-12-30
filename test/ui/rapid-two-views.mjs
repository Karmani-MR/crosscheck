// From the Crosscheck checkout root, Linux synthetic Obsidian harness: node test/ui/voice-always-stop.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const {open,wait}=await import(pathToFileURL(path.resolve('test/obsidian/harness.mjs')).href);
const o=await open({entry:'test/ui/main.ts',args:['--use-fake-device-for-media-stream']});
const p=o.page;p.setDefaultTimeout(6000);
try{
 console.log('version',o.version);
 await p.evaluate(async()=>{
   const plug=app.plugins.plugins.crosscheck,path='Crosscheck/Live microphone.md';
   await plug.fake.add(path,{title:'Live microphone',goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
   const w=window.rig={tracks:[],requests:0,transcribed:0,plug,log:[]};
   Object.defineProperties(speechSynthesis,{getVoices:{value:()=>[]},speak:{value:()=>{throw Error('No speech expected')}},cancel:{value:()=>{}}});
   navigator.mediaDevices.getUserMedia=async()=>{
     w.requests++;const t=Object.assign(new EventTarget(),{live:true,stop(){this.live=false}});
     w.tracks.push(t);return {getTracks:()=>[t],getAudioTracks:()=>[t]};
   };
   window.AudioContext=class{createAnalyser(){return {fftSize:8,getFloatTimeDomainData(){}}}createMediaStreamSource(){return {connect(){}}}close(){}};
   window.MediaRecorder=class extends EventTarget{state='inactive';start(){this.state='recording'}stop(){this.state='inactive';this.dispatchEvent(new Event('stop'))}};
   window.OfflineAudioContext=class{async decodeAudioData(){return {getChannelData:()=>new Float32Array([0.5])}}};
   plug.engine.transcribe=async()=>{w.transcribed++;return {text:'My short question'}};
   w.add=async function(key){
     const l=app.workspace.getLeaf(key==='A'?'tab':'split','vertical');
     await l.setViewState({type:'crosscheck-page',state:{path},active:true});app.workspace.setActiveLeaf(l,{focus:true});
     const m=w[key]=l.view.composer.mic;w.v=l.view.host.voice;
     for(const type of ['click','keydown','pointerdown','pointercancel']){
       m.button.addEventListener(type,e=>{w.log.push({key,type,repeat:!!e.repeat,at:Math.round(performance.now()),step:w.v.step,label:m.button.getAttribute('aria-label')})},true);
     }
   };
   await w.add('A');
   w.snap=()=>({step:w.v.step,live:w.tracks.filter(t=>t.live).length,requested:w.requests,transcribed:w.transcribed,
     sent:plug.fake.calls.filter(c=>c[0]==='send').length,log:w.log});
 });
 await p.evaluate(async()=>{await rig.add('B');for(const k of ['A','B'])rig[k].button.dataset.check=k;});
 await wait(450);
 const click=async k=>{const box=await p.locator('[data-check='+k+']').boundingBox();await p.mouse.click(box.x+4,box.y+box.height/2)};
 const record=async (name,n,live,transcribed)=>{
   await wait(40);
   const state=await p.evaluate(()=>({...rig.snap(),labels:[rig.A,rig.B].map(m=>m.button.getAttribute('aria-label')),same:rig.A.speech.about===rig.B.speech.about}));
   console.log(JSON.stringify({name,...state}));
   assert.equal(state.same,true);assert.equal(state.requested,n);assert.equal(state.live,live);assert.equal(state.transcribed,transcribed);
   assert.equal(state.sent,0);assert.equal(state.step,live?'listening':'idle');
   assert.ok(state.labels.every(label=>live?label.startsWith('Stop'):label==='Talk'));
   await p.evaluate(()=>{rig.log=[]});
 };
 await click('A');await record('A starts',1,1,0);
 await click('B');await record('B stops',1,0,1);
 await click('A');await record('A deliberately restarts',2,1,1);
 await click('B');await record('B stops again',2,0,2);
 await click('B');await record('B deliberately restarts',3,1,2);
 await click('A');await record('A stops',3,0,3);
 await click('B');await record('B starts before Cancel',4,1,3);
 await p.evaluate(()=>rig.A.line.querySelector('[data-cc=cancel-voice]').click());await record('A cancels',4,0,3);
 await click('A');await record('A restarts after Cancel',5,1,3);
 await p.evaluate(()=>rig.B.line.querySelector('[data-cc=cancel-voice]').click());await record('B cancels',5,0,3);
 assert.deepEqual(o.errors,[]);
}finally{await o.close()}

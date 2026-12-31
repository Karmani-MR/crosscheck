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
 const mic=p.locator('[data-cc=mic]:visible').first(),cancel=p.locator('[data-cc=cancel-voice]:visible').first();
 await mic.waitFor();
 const failures=[];
 const ensure=(ok,why)=>{if(!ok)failures.push(why)};
 const point=async el=>{const b=await el.boundingBox();return [b.x+b.width/2,b.y+b.height/2]};
 const press=async kind=>{
   if(kind==='mouse')await p.mouse.click(...await point(mic));
   else if(kind==='assistive')await p.evaluate(()=>rig.A.button.click());
   else if(kind==='cancel')await p.mouse.click(...await point(cancel));
   else {await mic.focus();await p.keyboard.press(kind)}
 };
 for(const mode of ['mouse','Enter','Space','assistive','cancel','held Enter','ordinary']){
   await wait(340);await p.evaluate(()=>{rig.log=[]});const before=await p.evaluate(()=>rig.snap());
   if(mode==='held Enter'){await mic.focus();await p.keyboard.down('Enter')}
   else await press(mode==='cancel'||mode==='ordinary'?'mouse':mode);
   await p.waitForFunction(()=>rig.v.step==='listening'&&rig.A.button.classList.contains('is-listening'));
   await wait(mode==='ordinary'||mode==='held Enter'?370:55);
   if(mode==='held Enter'){await p.keyboard.down('Enter');await p.keyboard.up('Enter')}
   else await press(mode==='ordinary'?'mouse':mode);
   await wait(370);const s=await p.evaluate(()=>rig.snap());
   const clicks=s.log.filter(e=>e.type==='click'),delta=clicks[1]?.at-clicks[0]?.at;
   console.log(mode,{step:s.step,live:s.live,clicks:clicks.length,delta,repeat:s.log.some(e=>e.repeat),transcribed:s.transcribed-before.transcribed});
   ensure(s.requested===before.requested+1&&s.sent===0,mode+': unexpected start/send');
   if(mode==='held Enter'){
     ensure(s.log.some(e=>e.repeat)&&clicks.length===1&&s.live===1,'A held Enter generated another click');
   }else{
     if(!['cancel','ordinary'].includes(mode)){
       ensure(delta>=0&&delta<300&&clicks[1].step==='listening'&&/Stop/.test(clicks[1].label),mode+': did not exercise an explicit quick Stop');
     }
     ensure(s.live===0&&s.step==='idle',mode+': live mic after explicit Stop or Cancel');
     ensure(s.transcribed===before.transcribed+(mode==='cancel'?0:1),mode+': wrong number of transcriptions');
   }
   await p.evaluate(()=>rig.v.cancel());
 }
 // An abandoned Talk press in the first pane must not override a later click-only Stop there.
 await p.evaluate(()=>rig.add('B'));await wait(400);
 const cross=await p.evaluate(async()=>{
   const w=rig;w.log=[];
   if(w.A.speech.about!==w.B.speech.about||!w.A.button.isShown()||!w.B.button.isShown())throw Error('Expected two visible views of the same chat');
   const a=w.A.button;
   a.dispatchEvent(new PointerEvent('pointerdown',{pointerId:66,bubbles:true}));
   a.dispatchEvent(new PointerEvent('pointercancel',{pointerId:66,bubbles:true}));
   w.B.button.click();
   await new Promise(r=>setTimeout(r,360));
   const first=w.snap();if(!a.classList.contains('is-listening'))throw Error('Expected Stop');
   a.click();
   await new Promise(r=>setTimeout(r,120));
   const second=w.snap();w.v.cancel();return {first,second};
 });
 console.log('abandoned pointer then assistive click',cross.second);
 ensure(cross.first.live===1&&cross.second.live===0&&cross.second.step==='idle','Orphan pointerdown swallowed a later assistive Stop');
 assert.deepEqual(o.errors,[]);assert.deepEqual(failures,[]);
}finally{await o.close()}

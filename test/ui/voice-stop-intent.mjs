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
 const results=[];
 for(const mode of ['double','third click other pane','stale Enter','stale Space held','abandoned Talk then click-only stale Stop']){
  await wait(380);
  const before=await p.evaluate(()=>{rig.log=[];return rig.snap()});
  if(mode.startsWith('abandoned')){
    // A down on Talk followed by a real release elsewhere yields no click or pointercancel on the original button.
    await p.mouse.move(...await at('A'));await p.mouse.down();await p.mouse.move(15,20,{steps:4});await p.mouse.up();
    const orphan=await p.evaluate(()=>rig.snap());assert.deepEqual(orphan.events.map(e=>e[1]),['pointerdown']);
  }
  const stale=mode.includes('stale');
  await press(mode==='double'?'A':'B',1);
  await p.waitForFunction(()=>rig.v.step==='listening'&&rig.A.button.hasClass('is-listening'));
  if(!stale)await press('A',mode==='double'?2:3);
  else{
   await p.evaluate(()=>{
     rig.A.button.focus();rig.failIdle=true;rig.B.line.querySelector('[data-cc=cancel-voice]').click();
     rig.A.button.focus();if(rig.v.step!=='idle'||!rig.A.button.hasClass('is-listening'))throw Error('Need stale Stop');
   });
   if(mode==='stale Enter')await p.keyboard.press('Enter');
   else if(mode==='stale Space held'){await p.keyboard.down('Space');await wait(410);await p.keyboard.up('Space')}
   else await p.evaluate(()=>rig.A.button.click());
  }
  await wait(420);
  const after=await p.evaluate(()=>{const s=rig.snap();rig.v.cancel();return s});
  console.log(mode,JSON.stringify(after));
  const clicks=after.events.filter(e=>e[1]==='click');
  assert.equal(clicks.length,2);
  if(!stale){assert(clicks[1][2]>1);assert.equal(clicks[1][4],'listening');assert.match(clicks[1][5],/Stop/)}
  if(after.step!=='idle'||after.live!==0||after.requests!==before.requests+1||after.transcribed!==before.transcribed+(stale?0:1)||after.sent)results.push(mode);
 }
 assert.deepEqual(results,[]);
}finally{await o.close()}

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
   const w=rig;w.path='Crosscheck/Input.md';w.other='Crosscheck/NotInput.md';w.about=w.m.speech.about;
   await w.plug.fake.add(w.other,{title:'NotInput',goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
   w.starts=0;w.decodes=0;
   const get=navigator.mediaDevices.getUserMedia,rec=MediaRecorder.prototype.start,decode=OfflineAudioContext.prototype.decodeAudioData;
   w.plug.engine.check=async()=>{if(w.stage==='check')await new Promise(r=>w.release=r)};
   navigator.mediaDevices.getUserMedia=async()=>{if(w.stage==='permission')await new Promise(r=>w.release=r);return get()};
   MediaRecorder.prototype.start=function(){w.starts++;return rec.call(this)};
   OfflineAudioContext.prototype.decodeAudioData=function(){w.decodes++;return decode.call(this)};
   w.plug.engine.transcribe=async()=>{w.transcribed++;if(w.stage==='writing')await new Promise(r=>w.release=r);return {text:'Kept dictation '+w.transcribed}};
   w.state=()=>({step:w.v.step,live:w.live,requests:w.requests,starts:w.starts,decodes:w.decodes,calls:w.transcribed,sent:w.plug.fake.calls.filter(c=>c[0]==='send').length,shown:w.about.shownBy?.size,question:w.leaf.view.composer?.question?.value});
   w.extra=async(path=w.path)=>{
     const leaf=w.second=app.workspace.getLeaf('split','vertical');
     await leaf.setViewState({type:'crosscheck-page',state:{path},active:true});
     app.workspace.setActiveLeaf(leaf,{focus:true});
     leaf.view.composer.mic.button.dataset.extra='yes';
     return leaf.view.composer.mic.speech.about===w.about;
   };
 });
 const log=async label=>{const s=await p.evaluate(()=>rig.state());console.log(label,JSON.stringify(s));assert.equal(s.sent,0);return s};
 const check=(v,label)=>{if(!v)failed.push(label)};
 const stage=mode=>p.evaluate(mode=>{rig.stage=mode;rig.release=null},mode);
 const release=()=>p.evaluate(()=>{rig.stage='';rig.release()});
 const pending=()=>p.waitForFunction(()=>!!rig.release);
 const idle=()=>p.waitForFunction(()=>rig.v.step==='idle'&&rig.live===0);
 const reopen=async()=>{await p.evaluate(()=>rig.setup());await wait(410);assert.ok(await p.evaluate(()=>rig.about===rig.m.speech.about))};
 const question=p.locator('[data-cc=question]:visible').last();
 const detach=()=>p.evaluate(()=>rig.leaf.detach());
 const unload=()=>p.evaluate(()=>app.plugins.disablePlugin('crosscheck'));
 if(['check','permission'].includes(process.argv[2])){
   const mode=process.argv[2];await stage(mode);await button(p).click();await pending();await wait(300);
   await unload();await wait(370);
   const before=await log('unloaded pending '+mode);check(before.step==='idle'&&!before.live,'unload canceled immediately');
   await release();await wait(490);const after=await log('late resolution '+mode);
   check(!after.starts&&!after.decodes&&!after.calls&&!after.live&&after.step==='idle','unload during '+mode);
 } else {
   await question.fill('My original typed words');
   for(const mode of ['check','permission']){
     await stage(mode);await button(p).click();await pending();await wait(280);
     await detach();await wait(390);const closing=await log('last closed during '+mode);
     check(closing.step==='idle'&&!closing.live,'last close must cancel pending '+mode);
     await reopen();await release();await wait(480);
     const late=await log('late resolution '+mode+' after reopen');
     check(!late.starts&&!late.decodes&&!late.calls&&!late.live&&late.step==='idle','late '+mode+' restarted');
     check(late.question==='My original typed words','typed words after '+mode);
     if(late.step!=='idle')await p.evaluate(()=>rig.v.cancel());
   }
   await button(p).click();await busy();await wait(430);
   assert.equal(await p.evaluate(()=>rig.extra(rig.other)),false);
   await detach();await wait(570);const alone=await log('last closed during listening, unrelated chat remains');
   check(alone.step==='idle'&&!alone.live&&!alone.calls&&!alone.decodes,'closing last did not discard');
   await p.evaluate(()=>rig.second.detach());await reopen();
   check(await question.inputValue()==='My original typed words','unasked words in reopened draft');
   await question.fill('Before explicit stop');await stage('writing');await button(p).click();await busy();await wait(250);
   await button(p).press('Enter');await pending();const writing=await log('Stop requested');
   assert.equal(writing.step,'writing');assert.equal(writing.live,0);
   await wait(300);await detach();await wait(350);
   assert.equal(await p.evaluate(()=>rig.extra(rig.other)),false);
   await release();await idle();await wait(200);
   const other=await question.inputValue();check(!other,'dictation leaked to other chat');
   await p.evaluate(()=>rig.second.detach());await reopen();
   const restored=await log('reopened after words finished without any pane');
   check(restored.calls===writing.calls&&restored.question==='Before explicit stop Kept dictation '+writing.calls,'words not restored exactly once');
   await p.evaluate(()=>rig.m.button.click());await wait(170);
   const afterWriting=await log('click-only after last pane closed while writing');check(afterWriting.live===1,'sticky hold after writing');
   await p.evaluate(()=>rig.v.cancel());await wait(440);
   await question.fill('');await button(p).click();await busy();
   assert.equal(await p.evaluate(()=>rig.extra()),true);
   await wait(320);await detach();await wait(580);
   const remaining=await log('origin closed, second visible');
   check(remaining.live===1&&remaining.step==='listening'&&remaining.calls===restored.calls,'failed to keep recording in visible sibling');
   if(remaining.live){
     const stop=p.locator('[data-extra=yes]');assert.ok((await stop.getAttribute('aria-label')).startsWith('Stop'));
     await stop.click();await idle();const stopped=await log('Stop from surviving pane');
     check(stopped.calls===remaining.calls+1&&!stopped.live,'sibling Stop failed');
   }
   await p.evaluate(()=>rig.second.detach());await reopen();
   await log('words from surviving Stop on reopen');
   await button(p).click();await busy();await wait(380);
   const beforeUnload=await log('before unload');await unload();await wait(480);
   const off=await log('unloaded while listening');
   check(!off.live&&off.step==='idle'&&off.calls===beforeUnload.calls&&off.decodes===beforeUnload.decodes,'unload failed to discard');
 }
 assert.deepEqual(failed,[]);
}finally{await o.close()}

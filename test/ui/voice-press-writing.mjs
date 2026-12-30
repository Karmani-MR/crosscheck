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
     for(const type of ['click','pointerdown','pointerup','keydown','keyup','pointercancel'])m.button.addEventListener(type,e=>w.log.push([type,e.pointerType?e.pointerType+e.pointerId:e.key??e.pointerId,e.isTrusted,w.v.step,m.button.getAttribute('aria-label'),Math.round(performance.now()),e.detail,m.button.getAttribute('aria-disabled')]),true);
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
 const run=async (pg,name,fn,transcribed=0,starts=1)=>{
   await wait(375);
   const before=await p.evaluate(()=>{rig.log=[];return rig.snap()});
   await button(pg).click();await busy();await wait(50);
   await fn();
   await wait(425);
   const after=await p.evaluate(()=>{const state=rig.snap();rig.v.cancel();return state});
   console.log(name,JSON.stringify(after));
   if(after.step!=='idle'||after.live!==0||after.requests!==before.requests+starts||after.transcribed!==before.transcribed+transcribed||after.sent)failed.push(name);
 };
 const cdp=await p.context().newCDPSession(p);
 await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
 const xy=async()=>{const box=await button(p).boundingBox();return {x:Math.round(box.x+5),y:Math.round(box.y+box.height/2)}};
 const tdown=async id=>cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id,...await xy()}]});
 const tup=async()=>cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
 const pen=async press=>cdp.send('Input.dispatchMouseEvent',{type:press?'mousePressed':'mouseReleased',pointerType:'pen',button:'left',buttons:press?1:0,clickCount:1,...await xy()});
 const down=async kind=>{
   if(kind==='pen')await pen(true);
   else if(kind==='touch')await tdown(33);
   else {await aim(p);await p.mouse.down()}
 };
 const up=async kind=>{
   if(kind==='pen')await pen(false);
   else if(kind==='touch')await tup();
   else await p.mouse.up();
 };
 const before=async()=>p.evaluate(()=>{rig.log=[];return rig.snap()});
 const status=async()=>p.evaluate(()=>rig.snap());
 const press=async kind=>{
   if(kind==='click-only')await p.evaluate(()=>rig.m.button.click());
   else if(kind==='Enter'||kind==='Space')await button(p).press(kind);
   else {await down(kind);await wait(32);await up(kind)}
 };
 for(const how of ['mouse','Space']){
   await wait(430);const s=await before();
   await p.evaluate(()=>{rig.plug.engine.transcribe=async()=>{rig.transcribed++;return new Promise(r=>rig.done=()=>r({text:'Synthetic question'}))}});
   await press('mouse');await busy();await press('mouse');
   await p.waitForFunction(()=>rig.v.step==='writing' && rig.done);
   assert.equal(await button(p).getAttribute('aria-disabled'),'true');
   if(how==='mouse')await down('mouse');else{await button(p).focus();await p.keyboard.down('Space')}
   await p.evaluate(()=>{rig.done();rig.done=undefined});
   await p.waitForFunction(()=>rig.v.step==='idle');
   await wait(80);
   if(how==='mouse')await up('mouse');else await p.keyboard.up('Space');
   await wait(400);
   const end=await status();console.log('disabled during writing',how,JSON.stringify(end));
   if(end.requests!==s.requests+1||end.live||end.transcribed!==s.transcribed+1||end.sent)failed.push('disabled '+how);
   await p.evaluate(()=>rig.v.cancel());
 }
 await p.evaluate(()=>{rig.plug.engine.transcribe=async()=>{rig.transcribed++;return {text:'Synthetic question'}}});
 for(const stale of [true,false]){
   await wait(500);const s=await before();
   await press('mouse');await busy();await wait(360);
   if(stale)await p.evaluate(()=>{rig.failIdle=true;rig.cancel();if(!rig.m.button.hasClass('is-listening'))throw Error('expected stale')});
   await press('touch');await wait(35);await press('touch');await wait(430);
   const end=await status();console.log('double tap',stale?'stale':'live',JSON.stringify(end));
   if(end.requests!==s.requests+1||end.live||end.transcribed!==s.transcribed+(stale?0:1)||end.sent)failed.push(stale?'stale double tap':'live double tap');
   await p.evaluate(()=>rig.v.cancel());
 }
 console.log('errors',o.errors);assert.deepEqual(failed,[]);
}finally{await o.close()}

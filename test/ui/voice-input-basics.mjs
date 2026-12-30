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
 for(const kind of ['mouse','touch','pen','Space','Enter','click-only']){
   await wait(390);
   const s=await before();await press(kind);await wait(110);const mid=await status();
   if(mid.live)await press(kind);await wait(195);const end=await status();
   console.log(kind,JSON.stringify({during:mid.step,...end}));
   if(mid.live!==1||end.requests!==s.requests+1||end.step!=='idle'||end.live!==0||end.transcribed!==s.transcribed+1||end.sent)failed.push(kind);
   await p.evaluate(()=>rig.v.cancel());
 }
 for(const kind of ['mouse','touch','pen','Enter','Space']){
   await wait(350);const s=await before();await press('mouse');await busy();
   await p.locator('[data-cc=cancel-voice]:visible').last().click();
   await press(kind);await wait(90);const mid=await status();
   if(mid.live)await press(kind);await wait(150);const end=await status();
   console.log('fresh after Cancel',kind,JSON.stringify({during:mid.step,...end}));
   if(mid.live!==1||end.requests!==s.requests+2||end.step!=='idle'||end.live!==0||end.transcribed!==s.transcribed+1||end.sent)failed.push('after Cancel '+kind);
   await p.evaluate(()=>rig.v.cancel());
 }
 await wait(400);await before();await press('mouse');await busy();await p.evaluate(()=>rig.cancel());
 await press('click-only');await wait(95);const fast=await status();await wait(310);await press('click-only');await wait(100);
 const late=await status();console.log('assistive click after Cancel',fast.step,late.step);
 if(fast.live||late.live!==1)failed.push('assistive settle');
 await p.evaluate(()=>rig.v.cancel());
 const opened=p.context().waitForEvent('page');
 await p.evaluate(()=>{app.workspace.moveLeafToPopout(rig.leaf)});
 const own=await opened;own.setDefaultTimeout(6000);
 await own.setViewportSize({width:1100,height:700});await own.bringToFront();
 await own.evaluate(()=>{window.focus();window.dispatchEvent(new Event('focus'))});
 await p.evaluate(()=>{app.workspace.setActiveLeaf(rig.leaf,{focus:true})});
 await button(own).waitFor();await wait(375);
 console.log('main and popout clocks',await p.evaluate(()=>[performance.now(),rig.m.button.win.performance.now()]));
 for(const kind of ['mouse','Enter','Space','click-only']){
   await wait(340);const s=await before();
   if(kind==='mouse')await button(own).click();
   else if(kind==='click-only')await press(kind);
   else await button(own).press(kind);
   await wait(130);const mid=await status();
   if(mid.live)await button(own).click();
   await wait(120);const end=await status();console.log('after move',kind,JSON.stringify({during:mid.step,...end}));
   if(mid.live!==1||end.requests!==s.requests+1||end.step!=='idle'||end.live||end.transcribed!==s.transcribed+1||end.sent)failed.push('after move '+kind);
   await p.evaluate(()=>rig.v.cancel());
 }
 console.log('errors',o.errors);assert.deepEqual(failed,[]);
}finally{await o.close()}

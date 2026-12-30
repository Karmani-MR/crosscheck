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
     for(const type of ['click','pointerdown','pointerup','keydown','keyup','pointercancel'])m.button.addEventListener(type,e=>w.log.push([type,e.pointerType?e.pointerType+e.pointerId:e.key,e.isTrusted,w.v.step,m.button.getAttribute('aria-label'),Math.round(performance.now())]),true);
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
 const stale=async()=>p.evaluate(()=>{
   rig.failIdle=true;rig.cancel();rig.m.button.focus();
   if(rig.v.step!=='idle'||!rig.m.button.hasClass('is-listening'))throw Error('Need stale Stop');
 });
 await p.evaluate(()=>{
   rig.touch=(type,id,primary=true)=>rig.m.button.dispatchEvent(new PointerEvent(type,{pointerId:id,pointerType:'touch',isPrimary:primary,bubbles:true,detail:type==='click'?1:0}));
 });
 const waitIdle=async()=>{for(let i=0;i<100;i++){if(await p.evaluate(()=>rig.v.step==='idle'))return;await wait(25)}throw Error('Stop failed')};
 for(const delay of [0,1130]){
   await run(p,'mouse held across Enter Stop, release handler '+delay+'ms',async()=>{
     await aim(p);await p.mouse.down();await p.keyboard.press('Enter');await waitIdle();await wait(400);
     if(delay)await p.evaluate(ms=>{
       // Simulate an overloaded renderer, without dispatching a single artificial input event.
       rig.m.button.addEventListener('pointerup',()=>{const until=performance.now()+ms;while(performance.now()<until){}},{once:true});
     },delay);
     await p.mouse.up();
     const events=await p.evaluate(()=>rig.log);
     assert.ok(events.every(row=>row[2])&&events.at(-1)[0]==='click'&&events.at(-1)[1].startsWith('mouse'));
     assert.ok(events.filter(row=>row[0]==='pointerdown').at(-1)[4].startsWith('Stop'));
   },1);
 }
 await run(p,'overlapping Space and Enter, live Stop',async()=>{
   await button(p).focus();await p.keyboard.down('Space');await p.keyboard.press('Enter');
   await waitIdle();await wait(410);await p.keyboard.up('Space');
 },1);
 await run(p,'Space and Enter, stale Stop',async()=>{
   await stale();await p.keyboard.down('Space');await p.keyboard.press('Enter');await wait(430);await p.keyboard.up('Space');
 });
 await run(p,'Space, lost focus, release on another element, fresh Talk and Stop',async()=>{
   await button(p).focus();await p.keyboard.down('Space');await p.keyboard.press('Tab');
   assert.equal(await p.evaluate(()=>rig.m.button===document.activeElement),false);
   await p.keyboard.up('Space');await p.evaluate(()=>rig.cancel());await wait(390);
   await button(p).click();await busy();await button(p).click();
 },1,2);
 await run(p,'second touch cancelled, primary still held',async()=>{
   await p.evaluate(()=>{rig.touch('pointerdown',51);rig.touch('pointerdown',52,false);rig.touch('pointercancel',52,false);rig.cancel()});
   await wait(415);await p.evaluate(()=>{rig.touch('pointerup',51);rig.touch('click',51)});
 });
 await run(p,'touch after 1100 ms',async()=>{
   await p.evaluate(()=>{rig.touch('pointerdown',53);rig.touch('pointerup',53);rig.cancel()});
   await wait(1100);await p.evaluate(()=>rig.touch('click',53));
 });
 await run(p,'new touch reusing cancelled ID starts then genuine Stop',async()=>{
   await p.evaluate(()=>{rig.touch('pointerdown',54);rig.touch('pointercancel',54);rig.cancel()});
   await wait(400);await p.evaluate(()=>{rig.touch('pointerdown',54);rig.touch('pointerup',54);rig.touch('click',54)});
   await busy();await button(p).click();
 },1,2);
 await run(p,'missing pointerup cannot block a live Stop',async()=>{
   await p.evaluate(()=>{rig.touch('pointerdown',55);rig.m.button.click();rig.touch('pointercancel',55)});
 },1);
 const pop=p.context().waitForEvent('page');
 await p.evaluate(()=>{app.workspace.moveLeafToPopout(rig.leaf)});
 const own=await pop;own.setDefaultTimeout(6000);
 const use=async pg=>{await pg.bringToFront();await pg.evaluate(()=>{window.focus();window.dispatchEvent(new Event('focus'))})};
 await own.setViewportSize({width:1100,height:700});await use(own);
 await p.evaluate(()=>{app.workspace.setActiveLeaf(rig.leaf,{focus:true})});
 await button(own).waitFor();
 await own.evaluate(()=>{
   window.releases=new Set();
   for (const name of ['addEventListener','removeEventListener']){
     const orig=window[name];
     window[name]=function(type,fn,opts){
       if(type==='pointerup' && (opts===true||opts?.capture) && new Error().stack.includes('plugin:crosscheck')){
         if(name==='addEventListener')releases.add(fn);else releases.delete(fn);
       }
       return orig.call(this,type,fn,opts);
     };
   }
 });
 await run(own,'popout ordinary Stop listener',async()=>{
   await aim(own);await own.mouse.down();
   console.log('pointer held popout/main counts',await own.evaluate(()=>releases.size),await p.evaluate(()=>rig.list.size));
   await own.mouse.up();console.log('pointer released popout/main counts',await own.evaluate(()=>releases.size),await p.evaluate(()=>rig.list.size));
 },1);
 await run(own,'popout lost Space keyup on window switch, next deliberate Talk and Stop',async()=>{
   await button(own).focus();await own.keyboard.down('Space');await use(p);
   await p.keyboard.up('Space');await p.evaluate(()=>rig.cancel());await wait(395);
   await use(own);await button(own).click();await wait(140);
   if(await p.evaluate(()=>rig.v.step==='listening'))await button(own).click();
 },1,2);
 console.log('errors',o.errors);assert.deepEqual(failed,[]);
}finally{await o.close()}

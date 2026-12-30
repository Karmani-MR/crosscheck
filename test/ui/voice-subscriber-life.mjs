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
   const w=rig;w.A=w.m;w.a=w.leaf;
   w.listens=mic=>Array.from(w.v.listeners).filter(([fn,who])=>who===mic.speech.about).map(([fn])=>fn);
   w.newPane=async(key,path)=>{
     const leaf=w[key.toLowerCase()]=app.workspace.getLeaf('split','vertical');
     await leaf.setViewState({type:'crosscheck-page',state:{path},active:true});app.workspace.setActiveLeaf(leaf,{focus:true});
     const m=w[key]=leaf.view.composer.mic;m.button.dataset.name=key;
     const log=w.order=[];
     for(const [obj,method] of [[m.gate,'began'],[m.gate,'ended'],[m,'draw']]){
       const orig=obj[method].bind(obj);
       obj[method]=(...args)=>{log.push([key,method,w.v.step]);return orig(...args)};
     }
   };
   w.A.button.dataset.name='A';
   w.throwing=w.v.subscribe(()=>{if(w.fail){w.failCount++;throw Error('PRIVATE_SUBSCRIBER_EXCEPTION')}});
   w.failCount=0;w.same='Crosscheck/Input.md';
   w.plug.engine.transcribe=async()=>{w.transcribed++;if(w.hold)return new Promise(r=>w.resolve=()=>r({text:'Synthetic question'}));return {text:'Synthetic words'}};
   w.state=()=>({live:w.live,step:w.v.step,requests:w.requests,transcribed:w.transcribed,throws:w.failCount,sent:w.plug.fake.calls.filter(c=>c[0]==='send').length,order:w.order,subs:w.listens(w.A).length,other:w.C?w.listens(w.C).length:null});
 });
 const press=async key=>p.locator('[data-name='+key+']').last().click();
 const log=async label=>{const s=await p.evaluate(()=>rig.state());console.log(label,JSON.stringify(s));return s};
 const idle=()=>p.waitForFunction(()=>rig.v.step==='idle');
 const cancel=()=>p.evaluate(()=>rig.v.cancel());
 const check=(value,name)=>{if(!value)failed.push(name)};
 const base=await log('start');assert.equal(base.subs,2);
 await press('A');await busy();
 await p.evaluate(async()=>{
   rig.hold=true;await rig.newPane('B',rig.same);
   if(rig.B.speech.about!==rig.A.speech.about||!rig.B.button.hasClass('is-listening'))throw Error('expected a duplicate listening chat');
   rig.fail=false;
 });
 const joined=await log('second pane, already listening');assert.equal(joined.subs,4);
 await press('B');await p.waitForFunction(()=>rig.v.step==='writing'&&!!rig.resolve);
 await wait(500);
 await p.evaluate(()=>{rig.hold=false;rig.resolve()});await idle();
 await p.evaluate(async()=>{await new Promise(done=>setTimeout(done,150));rig.B.button.click()});await wait(100);
 const early=await log('new pane click-only 150 ms after words');
 assert.equal(early.throws,0);
 check(early.requests===1&&early.live===0,'new pane started too soon after words');
 await cancel();await wait(390);
 await p.evaluate(()=>{rig.fail=true});
 await p.evaluate(()=>{rig.B.button.click()});await wait(100);
 const late=await log('new pane click-only after hold');
 check(late.live===1&&late.throws>0,'stuck after throwing subscriber');
 await cancel();await wait(380);
 await p.evaluate(()=>{rig.fail=false;rig.order.length=0});
 await press('B');await busy();await cancel();
 const normal=await log('gate before draw');
 check(normal.order[0][1]==='began'&&normal.order.some(row=>row[1]==='ended')&&normal.order.findIndex(row=>row[1]==='ended')<normal.order.findIndex(row=>row[1]==='draw'&&row[2]==='idle'),'subscriber order');
 await p.evaluate(async()=>{
   const other='Crosscheck/Other.md';await rig.plug.fake.add(other,{title:'Other',goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
   await rig.newPane('C',other);rig.fail=true;
 });
 // Decided behaviour: closing one of several panes of the same chat keeps recording; the survivor has Stop and Cancel.
 await press('A');await busy();const before=await log('before detach');await p.evaluate(()=>rig.a.detach());await wait(300);
 const kept=await log('owner pane detached mid-recording, sibling still open');
 check(kept.subs===2&&kept.other===2&&kept.live===1&&kept.step==='listening'&&kept.transcribed===before.transcribed,'survivor must stay live until an explicit Stop or Cancel');
 await cancel();await idle();
 const gone=await log('survivor cancelled explicitly');
 check(gone.live===0,'owner leaked');
 await wait(425);await p.evaluate(()=>rig.B.button.click());await wait(100);
 const survivor=await log('surviving pane after hold');check(survivor.live===1,'survivor stuck');
 await cancel();await p.evaluate(()=>rig.C.button.click());await wait(120);
 const separate=await log('independent chat');check(separate.live===1,'other chat incorrectly held');
 await p.evaluate(async()=>{rig.throwing();rig.fail=false;await app.plugins.disablePlugin('crosscheck')});await wait(450);
 const final=await log('unload while recording');
 check(!final.subs&&!final.other&&!final.live&&!final.sent,'unload');
 check(!o.errors.some(t=>t.includes('PRIVATE_SUBSCRIBER_EXCEPTION')),'exception escaped');
 assert.deepEqual(failed,[]);
}finally{await o.close()}

// From the Crosscheck root, in the disposable fake-device harness: node test/ui/voice-quick-stop.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const {open,wait}=await import(pathToFileURL(path.resolve('test/obsidian/harness.mjs')).href);
const o=await open({entry:'test/ui/main.ts',args:['--use-fake-device-for-media-stream']});
const p=o.page;p.setDefaultTimeout(7000);
try{
 console.log('version',o.version);
 await p.evaluate(async()=>{
   const plug=window.app.plugins.plugins.crosscheck,path='Crosscheck/Voice press test.md';
   await plug.fake.add(path,{title:'Voice press test',goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
   Object.defineProperties(speechSynthesis,{getVoices:{value:()=>[]},speak:{value:()=>{throw Error('No speech expected')}},cancel:{value:()=>{}}});
   const leaf=app.workspace.getLeaf('tab');
   await leaf.setViewState({type:'crosscheck-page',state:{path},active:true});
   app.workspace.setActiveLeaf(leaf,{focus:true});
   const v=leaf.view.host.voice,m=leaf.view.composer.mic;
   const w=window.review={v,m,plug,tracks:[],requests:0,failures:0};
   const request=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
   navigator.mediaDevices.getUserMedia=async conf=>{
     w.requests++;const s=await request(conf);w.tracks.push(...s.getTracks());return s;
   };
   const draw=m.draw.bind(m);
   m.draw=()=>{if(w.breakIdle&&v.step==='idle'){w.failures++;throw Error('PRIVATE_FAKE_DRAW_DETAILS')}return draw()};
   w.snap=()=>({step:v.step,live:w.tracks.filter(t=>t.readyState==='live').length,
     label:m.button.getAttribute('aria-label'),icon:m.button.querySelector('svg')?.getAttribute('class'),
     styled:m.button.classList.contains('is-listening'),cancel:!!m.line.querySelector('[data-cc=cancel-voice]')?.isShown(),
     requests:w.requests,throws:w.failures,transcribed:plug.engine.files.length,sent:plug.fake.calls.filter(c=>c[0]==='send').length});
 });
 const mic=p.locator('[data-cc="mic"]:visible').last();
 const snap=()=>p.evaluate(()=>review.snap());
 const listen=async()=>{await mic.click();await p.waitForFunction(()=>review.v.step==='listening');const s=await snap();assert.equal(s.live,1);assert(s.cancel)};
 await listen();await wait(950);await mic.click();
 await p.waitForFunction(()=>review.v.step==='idle'&&review.plug.engine.files.length===1);
 const stopped=await snap();console.log('ordinary Stop',stopped);assert.equal(stopped.live,0);assert.equal(stopped.requests,1);assert.equal(stopped.sent,0);
 assert.match(await p.locator('[data-cc=question]:visible').last().inputValue(),/What should/);
 await listen();await p.locator('[data-cc=cancel-voice]:visible').last().click();
 const cancelled=await snap();console.log('ordinary Cancel',cancelled);assert.equal(cancelled.live,0);assert.equal(cancelled.transcribed,1);
 await listen();
 const clicks=await p.evaluate(async()=>{
   const w=review,delay=ms=>new Promise(done=>setTimeout(done,ms));
   w.breakIdle=true;
   w.m.line.querySelector('[data-cc=cancel-voice]').click();
   const shots=[w.snap()];
   for(let n=0;n<2;n++){
     await delay(65);
     // Only press Stop if it still actually looks like Stop.
     const before=w.snap();
     if(before.styled||/stop/i.test(before.label)||/square/i.test(before.icon))w.m.button.click();
     shots.push(w.snap());
   }
   return shots;
 });
 console.log('Cancel, then two rapid presses on stale Stop',clicks);
 await wait(520);const after=await snap();console.log('settled',after);
 await p.evaluate(()=>{review.breakIdle=false;review.v.cancel()});
 assert.equal(after.requests,cancelled.requests+1,'Pressing an apparent Stop while idle requested the microphone again');
 assert.equal(after.live,0);assert.equal(after.step,'idle');assert.equal(after.transcribed,1);assert.equal(after.sent,0);
 assert(!after.styled);assert.equal(after.label,'Talk');assert(!/square/i.test(after.icon));
 assert(!o.errors.some(e=>e.includes('PRIVATE_FAKE_DRAW_DETAILS')));
}finally{await o.close()}

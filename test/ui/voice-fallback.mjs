// From the Crosscheck root: node test/ui/voice-fallback.mjs
// Real Obsidian, a fake engine and synthetic audio. No real audio or provider.
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const {open,wait}=await import(pathToFileURL(path.resolve('test/obsidian/harness.mjs')).href);
const o=await open({entry:'test/ui/main.ts',args:['--use-fake-device-for-media-stream']});
const p=o.page;p.setDefaultTimeout(6500);
const samples=[];
try{
 await p.evaluate(async()=>{
   const plug=window.app.plugins.plugins.crosscheck,path='Crosscheck/Voice display.md';
   await plug.fake.add(path,{title:'Voice display',goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
   Object.defineProperties(speechSynthesis,{getVoices:{value:()=>[]},speak:{value:()=>{throw Error('No speech expected')}},cancel:{value:()=>{}}});
   const leaf=app.workspace.getLeaf('tab');
   await leaf.setViewState({type:'crosscheck-page',state:{path},active:true});
   app.workspace.setActiveLeaf(leaf,{focus:true});
   const v=leaf.view.host.voice,m=leaf.view.composer.mic;
   const w=window.review={v,m,plug,tracks:[],draws:0,throws:0};
   const request=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
   navigator.mediaDevices.getUserMedia=async conf=>{
     if(w.mode==='denied')throw new DOMException('fake permission denied','NotAllowedError');
     const s=await request(conf);w.tracks.push(...s.getTracks());return s;
   };
   const draw=m.draw.bind(m);
   m.draw=()=>{
     w.draws++;
     if(w.draws===2||w.mode==='persistent'&&v.problem){w.throws++;throw Error('PRIVATE_FAKE_DRAW_DETAILS')}
     return draw();
   };
 });
 const mic=p.locator('[data-cc="mic"]:visible').last();await mic.waitFor();
 for(const mode of ['missing','denied','persistent','listening']){
   await p.evaluate(mode=>{
     const w=window.review;w.mode=mode;w.draws=w.throws=0;
     w.plug.engine.missing=['missing','persistent'].includes(mode);
     w.oldNotices=new Set(document.querySelectorAll('.notice'));
   },mode);
   await mic.click();await p.waitForFunction(()=>window.review.throws>=1);
   await wait(400);
   const sample=await p.evaluate(()=>{
     const {m,v,mode,tracks,oldNotices,throws,plug}=window.review;
     return {mode,step:v.step,throws,live:tracks.filter(t=>t.readyState==='live').length,
       disabled:m.button.disabled||m.button.getAttribute('aria-disabled')==='true',
       line:m.line.isShown()?m.line.innerText:'',problem:v.problem?.message,
       notices:[...document.querySelectorAll('.notice')].filter(n=>!oldNotices.has(n)&&n.isShown()).map(n=>n.innerText),
       sent:plug.fake.calls.filter(c=>c[0]==='send').length,transcribed:plug.engine.files.length};
   });
   samples.push(sample);console.log(mode,sample);
   await p.evaluate(()=>{window.review.draws=100;window.review.v.cancel()});
 }
 assert(!o.errors.some(e=>e.includes('PRIVATE_FAKE_DRAW_DETAILS')),'Never log the exception text');
 for(const s of samples){
   assert.equal(s.step,'idle');assert.equal(s.live,0);assert.equal(s.sent,0);assert.equal(s.transcribed,0);
   assert(s.throws>=1 && s.throws<=2,'At most one retry after a failed draw');
   const visible=[s.line,...s.notices].join('\n');
   assert(!visible.includes('PRIVATE_FAKE_DRAW_DETAILS'));
   assert.equal(s.notices.length,1,s.mode+': exactly one safe fallback, not '+JSON.stringify(visible));
   assert.ok(s.notices[0].trim().length>0);
   assert(!s.line.includes('Turning the microphone on'),'No stale starting message');
   assert.equal(s.disabled,false,'Talk is usable again');
 }
}finally{await o.close()}

// From the checkout root, in a throwaway test vault: node test/ui/voice-guard-races.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const {open,wait}=await import(pathToFileURL(path.resolve('test/obsidian/harness.mjs')).href);
const o=await open({entry:'test/ui/main.ts',args:['--use-fake-device-for-media-stream']});
const p=o.page;p.setDefaultTimeout(6000);
try{
 console.log('Obsidian',o.version);
 await p.evaluate(async()=>{
  const app=window.app,plug=app.plugins.plugins.crosscheck,workspace=app.workspace;
  Object.defineProperties(speechSynthesis,{getVoices:{value:()=>[]},speak:{value:()=>{throw Error('No speech expected')}},cancel:{value:()=>{}}});
  const state=window.rig={tracks:[],plug};
  const request=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia=async conf=>{
    const s=await request(conf);state.tracks.push(...s.getTracks());return s;
  };
  for(const name of ['B','A']){
    const path='Crosscheck/Chat '+name+'.md';
    await plug.fake.add(path,{title:'Chat '+name,goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
    const leaf=workspace.getLeaf('tab');await leaf.setViewState({type:'crosscheck-page',state:{path},active:true});
    workspace.setActiveLeaf(leaf,{focus:true});
    const mic=leaf.view.composer.mic,draw=mic.draw.bind(mic),voice=leaf.view.host.voice;
    const m=state[name]={mic,leaf,draw,voice,draws:0,throws:0};
    mic.draw=()=>{
      m.draws++;
      if(m.fail?.()){m.throws++;throw Error('PRIVATE_FAKE_DRAW_DETAILS')}
      return draw();
    };
  }
  const {A,B}=state;
  if(A.voice!==B.voice||A.mic.speech.about===B.mic.speech.about)throw Error('not two independent chats');
  state.snapshot=()=>({
   step:A.voice.step,live:state.tracks.filter(t=>t.readyState==='live').length,
   mic:A.mic.button.getAttribute('aria-label'),disabled:A.mic.button.getAttribute('aria-disabled'),
   line:A.mic.line.isShown()?A.mic.line.innerText:null,
   cancel:!!A.mic.line.querySelector('[data-cc=cancel-voice]')?.isShown(),
   notices:[...document.querySelectorAll('.notice')].filter(n=>!state.old.has(n)&&n.isShown()).map(n=>n.innerText),
   aThrows:A.throws,bThrows:B.throws,sent:plug.fake.calls.filter(c=>c[0]==='send').length,heard:plug.engine.files.length
  });
  state.reset=()=>{A.fail=B.fail=undefined;A.voice.cancel();A.throws=B.throws=A.draws=B.draws=0;state.old=new Set(document.querySelectorAll('.notice'))};
  state.reset();
  B.fail=()=>A.voice.step==='listening'&&!B.throws;
 });
 const press=()=>p.evaluate(()=>{rig.A.mic.button.click()});
 await press();await p.waitForFunction(()=>rig.A.voice.step==='listening');await wait(430);
 const other=await p.evaluate(()=>rig.snapshot());console.log('B failed while A is speaking',other);
 await p.evaluate(()=>{
  rig.reset();const {A}=rig;let n=0;
  // The first paint fails; a second press before 300 ms goes through. The old retry must never hide the new Cancel button.
  A.fail=()=>A.voice.step==='listening'&&++n!==2;
 });
 // This start is a real pointer down/up too, since a click-only press within 300 ms of Talk appearing is held back by design.
 {const b=await p.evaluate(()=>{const r=rig.A.mic.button.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}});await p.mouse.click(b.x,b.y);}
 await p.waitForFunction(()=>rig.A.throws===1&&rig.A.voice.step==='idle');
 // A real pointer down/up: a click with no down of its own is held for 300 ms after Talk appears, by the build lead's rule.
 const box=await p.evaluate(()=>{const r=rig.A.mic.button.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}});
 await p.mouse.click(box.x,box.y);await p.waitForFunction(()=>rig.A.voice.step==='listening');
 const early=await p.evaluate(()=>rig.snapshot());console.log('New press',early);
 await wait(550);
 const late=await p.evaluate(()=>rig.snapshot());console.log('After old redraw deadline',late);
 // The presses in this part are real pointer down/up at each button's centre, since a click-only press within 300 ms of Talk appearing is held back by design.
 const centre=who=>p.evaluate(w=>{const r=rig[w].mic.button.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}},who);
 await p.evaluate(()=>{
   rig.reset();const {B}=rig;
   rig.plug.engine.missing=true;
   B.fail=()=>!!B.voice.problem;
   window.app.workspace.setActiveLeaf(B.leaf,{focus:true});
 });
 await wait(120);{const c=await centre('B');await p.mouse.click(c.x,c.y);}
 await wait(40);
 await p.evaluate(()=>{const {A,B}=rig;window.__before=B.draws;B.leaf.detach();rig.plug.engine.missing=false;window.app.workspace.setActiveLeaf(A.leaf,{focus:true});});
 await wait(100);{const c=await centre('A');await p.mouse.click(c.x,c.y);}
 await wait(450);
 const closing=await p.evaluate(()=>{const {A,B}=rig;const result={before:window.__before,after:B.draws,...rig.snapshot()};A.voice.cancel();return result;});
 console.log('B closed before its retry, A recording',closing);
 const results=[];
 function check(test,why){if(!test)results.push(why)}
 check(other.bThrows===1&&other.live===1&&other.cancel,'An unrelated draw failure must not interrupt A');
 check(!other.notices.some(t=>/voice is off|microphone off|recording (?:stopped|cancelled)|microphone is off/i.test(t)),'B falsely says the microphone is off while A is live');
 check(early.aThrows===1&&early.live===1&&early.cancel,'The early second press must have usable recording controls');
 check(late.live===1&&late.cancel&&late.disabled==='false'&&late.line?.includes('Listening'),'Stale retry hid the newer recording or took away its Cancel button');
 check(closing.bThrows===1&&closing.before===closing.after&&closing.live===1&&closing.cancel,'A detached view redrew or disrupted the other recording');
 check([other,early,late,closing].every(s=>s.heard===0&&s.sent===0),'An automatic transcription or send was attempted');
 check(!o.errors.some(e=>e.includes('PRIVATE_FAKE_DRAW_DETAILS')),'Exception contents reached the console');
 assert.deepEqual(results,[]);
}finally{await o.close()}

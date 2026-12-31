// Run from the candidate root: node ../close-discard-probe.mjs <mode>
// One fresh harness per mode. No production changes. Synthetic audio and delayed simulated permission.
import {readFileSync} from 'node:fs';
const modes=['permission-last','listening-last','permission-survivor','listening-survivor','listening-other','permission-unload','listening-unload'];
const mode=process.argv[2];
if(!modes.includes(mode))throw Error(modes.join(' '));
const base=readFileSync('test/ui/voice-after-end.mjs','utf8');
const cut=base.indexOf(' const button=pg=>');
if(cut<0||!base.slice(0,cut).includes('navigator.mediaDevices.getUserMedia=async')||!base.includes('--use-fake-device-for-media-stream'))throw Error('Unexpected fixture');
const run=async function(){
 const pending=mode.startsWith('permission'),survivor=mode.endsWith('survivor'),unload=mode.endsWith('unload'),other=mode.endsWith('other');
 const check=(ok,label)=>{if(!ok)failed.push(label)};
 const state=async label=>{
   const s=await p.evaluate(()=>{
     const w=rig,m=w.B??w.m;
     return {step:w.v.step,live:w.live,requests:w.requests,prompts:w.prompts,started:w.started,stopped:w.stopped,transcribed:w.transcribed,
       sent:w.snap().sent,views:app.workspace.getLeavesOfType('crosscheck-page').length,files:w.v.files?.size,
       same:m.speech.about===w.owner,visible:m.button.isShown(),label:m.button.ariaLabel,disabled:m.button.ariaDisabled,
       cancel:!!m.line.querySelector('[data-cc=cancel-voice]')?.isShown(),elapsed:w.closed?Math.round(performance.now()-w.closed):null};
   });
   console.log(mode,label,JSON.stringify(s));check(!s.sent,'unexpected send at '+label);return s;
 };
 await p.evaluate(async({pending,survivor,other})=>{
   const w=rig;w.owner=w.m.speech.about;w.m.button.dataset.probe='A';w.prompts=w.started=w.stopped=0;
   const grant=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
   navigator.mediaDevices.getUserMedia=async(...args)=>{
     w.prompts++;
     if(pending&&w.prompts===1)await new Promise(resolve=>w.grant=resolve);
     const stream=await grant(...args),track=stream.getTracks()[0],stop=track.stop.bind(track);
     track.stop=()=>{w.stopped++;stop()};return stream;
   };
   const start=MediaRecorder.prototype.start;
   MediaRecorder.prototype.start=function(...args){w.started++;return start.apply(this,args)};
   if(survivor||other){
     const path=other?'Crosscheck/Other.md':'Crosscheck/Input.md';
     if(other)await w.plug.fake.add(path,{title:'Other',goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
     const l=app.workspace.getLeaf('split','vertical');
     await l.setViewState({type:'crosscheck-page',state:{path},active:true});
     w.B=l.view.composer.mic;w.B.button.dataset.probe='B';
   }
 },{pending,survivor,other});
 const press=k=>p.locator('[data-probe='+k+']').click();
 await press('A');
 await p.waitForFunction(pending=>pending?!!rig.grant&&rig.v.step==='starting':rig.v.step==='listening',pending);
 const before=await state('before');check(before.live===(pending?0:1)&&before.prompts===1&&!before.transcribed,'precondition');
 if(survivor||other)check(before.same===survivor&&before.visible,'wrong second pane');
 await p.evaluate(async unload=>{rig.closed=performance.now();if(unload)await app.plugins.disablePlugin('crosscheck');else rig.leaf.detach()},unload);
 const closed=await state('closed');
 if(!unload)check(closed.views===(survivor||other?1:0),'wrong leaf count');
 if(pending){
   await wait(400);const still=await state('before late grant');
   check(!still.live&&!still.transcribed&&!still.started&&still.step===(survivor?'starting':'idle'),'pending after close');
   await p.evaluate(()=>rig.grant());
 }
 await wait(650);
 const settled=await state('settled');
 if(survivor){
   check(settled.live===1&&settled.step==='listening'&&settled.started===1&&settled.requests===1&&!settled.transcribed&&settled.cancel&&settled.label.startsWith('Stop')&&settled.disabled==='false','surviving pane');
   if(settled.live===1&&settled.label.startsWith('Stop'))await press('B');
   await wait(350);const done=await state('explicit Stop');
   check(done.step==='idle'&&!done.live&&done.stopped===1&&done.transcribed===1&&!done.files,'explicit Stop did not finish exactly once');
 }else{
   check(settled.step==='idle'&&!settled.live&&settled.stopped===1&&settled.requests===1&&settled.started===(pending?0:1)&&!settled.transcribed&&!settled.files,'discard');
   if(!unload&&!other&&settled.step==='idle'){
     await p.evaluate(async()=>{await rig.setup();rig.m.button.dataset.probe='R'});
     const reopened=await state('reopen');check(reopened.visible&&reopened.label==='Talk'&&reopened.disabled==='false','reopened button');
     await p.evaluate(()=>rig.m.button.click());await wait(160);
     const assist=await state('click-only');check(assist.live===1&&assist.requests===2&&assist.label.startsWith('Stop')&&assist.cancel,'click-only recovery');
     if(assist.live)await p.evaluate(()=>rig.cancel());
     await press('R');await wait(130);
     const mouse=await state('pointer');check(mouse.live===1&&mouse.step==='listening'&&mouse.label.startsWith('Stop')&&mouse.cancel,'pointer recovery');
     if(mouse.live)await p.evaluate(()=>rig.cancel());
     await wait(400);const end=await state('final');check(!end.live&&!end.transcribed&&!end.files&&end.requests===end.stopped,'final discard');
   }
 }
 console.log('errors',o.errors);check(!o.errors.length,'harness errors');assert.deepEqual(failed,[]);
};
const program=base.slice(0,cut)+'const mode='+JSON.stringify(mode)+';await ('+run.toString()+')();}finally{await o.close()}';
if(process.argv[3]==='syntax'){console.log(program);process.exit(0)}
await import('data:text/javascript;base64,'+Buffer.from(program).toString('base64'));

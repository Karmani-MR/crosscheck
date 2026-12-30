// From the Crosscheck root: node test/ui/voice-owner-draft.mjs [empty]
// Real Linux Obsidian, disposable vault, fake engine/store and synthetic audio only.
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const {open,wait}=await import(pathToFileURL(path.resolve('test/obsidian/harness.mjs')).href);
const o=await open({entry:'test/ui/main.ts',args:['--use-fake-device-for-media-stream']});
const p=o.page;
p.setDefaultTimeout(6000);
const empty=process.argv.includes('empty');
const owner=empty?'':'Owner text', survivor=empty?'':'Existing text', unrelated='Separate text';
const words='Synthetic question', expected=[owner,words].filter(Boolean).join(' ');
try {
  console.log('Obsidian',o.version,empty?'empty':'typed');
  await p.evaluate(async words=>{
    const plug=app.plugins.plugins.crosscheck;
    const w=window.rig={live:0,requests:0,transcribed:0};
    Object.defineProperties(speechSynthesis,{getVoices:{value:()=>[]},speak:{value:()=>{throw Error('Unexpected speech')}},cancel:{value:()=>{}}});
    navigator.mediaDevices.getUserMedia=async()=>{
      w.requests++;w.live++;
      const track=Object.assign(new EventTarget(),{stop(){w.live--}});
      return {getTracks:()=>[track],getAudioTracks:()=>[track]};
    };
    window.AudioContext=class{createAnalyser(){return {fftSize:8,getFloatTimeDomainData(){}}}createMediaStreamSource(){return {connect(){}}}close(){}};
    window.MediaRecorder=class extends EventTarget{state='inactive';start(){this.state='recording'}stop(){this.state='inactive';this.dispatchEvent(new Event('stop'))}};
    window.OfflineAudioContext=class{async decodeAudioData(){return {getChannelData:()=>new Float32Array([0.5])}}};
    plug.engine.transcribe=async()=>{w.transcribed++;return {text:words}};
    for(const title of ['Input','Separate']){
      await plug.fake.add('Crosscheck/'+title+'.md',{title,goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
    }
    w.add=async key=>{
      const leaf=w[key]=app.workspace.getLeaf(key==='A'?'tab':'split','vertical');
      const path=key==='C'?'Crosscheck/Separate.md':'Crosscheck/Input.md';
      await leaf.setViewState({type:'crosscheck-page',state:{path},active:true});
      app.workspace.setActiveLeaf(leaf,{focus:true});
      const c=leaf.view.composer;
      c.mic.button.dataset.probe='mic'+key;
      c.question.dataset.probe='field'+key;
    };
    for(const k of ['A','B','C'])await w.add(k);
    const composer=k=>w[k].view.composer;
    const draft=k=>composer(k).mic.speech.about;
    const shared=draft('A');
    if(shared!==draft('B')||shared===draft('C'))throw Error('Expected two views of Input and one unrelated view');
    const voice=w.A.view.host.voice;
    w.report=()=>({
      live:w.live,requests:w.requests,transcribed:w.transcribed,step:voice.step,
      sent:plug.fake.calls.filter(c=>c[0]==='send').length,
      views:app.workspace.getLeavesOfType('crosscheck-page').length,
      B:composer('B').question.value,C:composer('C').question.value,Cdraft:draft('C').question,
      D:w.D?composer('D').question.value:null,same:w.D?draft('D')===shared:null,
      button:composer('B').mic.button.ariaLabel,cancel:!!composer('B').mic.line.querySelector('[data-cc=cancel-voice]')?.isShown(),
      notices:[...document.querySelectorAll('.notice')].filter(n=>n.isShown()).map(n=>n.innerText)
    });
  },words);
  const el=id=>p.locator('[data-probe="'+id+'"]');
  const snapshot=async label=>{
    const s=await p.evaluate(()=>rig.report());
    console.log(label,JSON.stringify(s));
    assert.equal(s.sent,0);assert.equal(s.requests,1);
    assert.equal(s.B,survivor);assert.equal(s.C,unrelated);assert.equal(s.Cdraft,unrelated);
    return s;
  };
  await el('fieldC').fill(unrelated);
  await el('fieldB').fill(survivor);
  await el('fieldA').fill(owner);
  assert.equal(await el('fieldA').inputValue(),owner);
  await el('micA').click();
  await p.waitForFunction(()=>rig.report().step==='listening');
  const live=await snapshot('owner recording');
  assert.equal(live.live,1);assert.equal(live.views,3);assert.equal(live.transcribed,0);
  await p.evaluate(()=>rig.A.detach());
  await wait(630); // longer than the visibility poll and the click-only hold
  const kept=await snapshot('owner closed');
  assert.equal(kept.views,2);assert.equal(kept.live,1);assert.equal(kept.step,'listening');
  assert.equal(kept.transcribed,0);assert.match(kept.button,/^Stop/);assert.ok(kept.cancel);
  await el('micB').click();
  await p.waitForFunction(()=>rig.report().step==='idle');
  await p.waitForFunction(()=>rig.report().notices.some(t=>t.includes('What you said is kept')));
  const stopped=await snapshot('survivor explicitly stopped');
  assert.equal(stopped.live,0);assert.equal(stopped.transcribed,1);
  assert.deepEqual(stopped.notices.filter(t=>t.includes('What you said is kept')),
    ['What you said is kept. It is in the question field when you open "Input" again.']);
  await p.evaluate(()=>rig.add('D'));
  await el('fieldD').waitFor({state:'visible'});
  await wait(500);
  const reopened=await snapshot('reopened owner draft');
  assert.equal(reopened.views,3);assert.equal(reopened.same,true);
  assert.equal(reopened.step,'idle');assert.equal(reopened.live,0);assert.equal(reopened.transcribed,1);
  assert.equal(reopened.D,expected);
  assert.equal([reopened.B,reopened.C,reopened.D].join('\n').split(words).length-1,1);
  assert.deepEqual(o.errors,[]);
  console.log('PASS: owner draft restored once; survivor and unrelated draft unchanged; no sends');
}finally{await o.close()}

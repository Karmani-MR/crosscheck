import assert from 'node:assert/strict';
import {open,wait} from '../obsidian/harness.mjs';
for (const mode of ['continuous']) {
  const o=await open({entry:'test/ui/main.ts',args:['--use-fake-device-for-media-stream']});
  const {page}=o;
  page.setDefaultTimeout(6000);
  try {
    await page.evaluate(async mode=>{
      const p=app.plugins.plugins.crosscheck;
      const counts=window.counts={check:0,media:0,started:0,stopped:0,closed:0,transcribed:0,threw:0};
      navigator.mediaDevices.getUserMedia=async()=>{
        counts.media++;
        const track=new EventTarget();
        track.stop=()=>counts.stopped++;
        return {getTracks:()=>[track],getAudioTracks:()=>[track]};
      };
      window.AudioContext=class {
        createAnalyser(){return {fftSize:256,getFloatTimeDomainData(){}}}
        createMediaStreamSource(){return {connect(){}}}
        close(){counts.closed++}
      };
      window.MediaRecorder=class extends EventTarget { start(){counts.started++} };
      p.engine.check=async()=>{counts.check++;if(!['listening','continuous'].includes(mode))throw new Error('synthetic check');};
      p.engine.transcribe=async()=>{counts.transcribed++;return {text:'synthetic'};};
      await p.fake.setSettings({mute:false});
      await p.fake.add('Crosscheck/New chat.md',{title:'New chat',goal:'',sample:false,decisions:[],questions:[],next:[],turns:[]});
      app.commands.executeCommandById('crosscheck:open-assistant');
    },mode);
    const button=page.locator('.crosscheck-assistant [data-cc="mic"]:visible').first();
    await button.waitFor();
    await page.evaluate(mode=>{
      const find=root=>root.mic?.button?.isShown()?root.mic:(root._children??[]).map(find).find(Boolean);
      const m=window.probe=find(app.workspace.getLeavesOfType('crosscheck-assistant')[0].view);
      const draw=m.draw.bind(m), v=m.host.voice;
      window.notices=new Set();
      new MutationObserver(()=>document.querySelectorAll('.notice').forEach(n=>window.notices.add(n))).observe(document.body,{childList:true,subtree:true});
      counts.draws=0;
      m.draw=()=>{
        counts.draws++;
        if(mode==='continuous' && (window.afterListening) || mode==='once' && m.mine && v.problem && !counts.threw){
          counts.threw++;throw new Error('synthetic draw');
        }
        if(m.mine && v.step===mode && (mode==='listening'||v.problem)){
          counts.threw++;throw new Error('synthetic draw');
        }
        draw();
      };
    },mode);
    await button.click();
    const cancel=page.locator('.crosscheck-assistant [data-cc="cancel-voice"]:visible').first();
    await cancel.waitFor();
    await page.evaluate(()=>{window.afterListening=true});
    await cancel.click();
    await wait(800);
    const snapshot=()=>page.evaluate(()=>{
      const m=window.probe,v=m.host.voice;
      return {counts,icon:m.button.querySelector('svg')?.getAttribute('class'),noticeCount:window.notices.size,label:m.button.getAttribute('aria-label'),nativeDisabled:m.button.disabled,listeningClass:m.button.classList.contains('is-listening'),step:v.step,problem:v.problem?.message??null,owner:m.mine,
        visibleLine:m.line.isShown()?m.line.innerText:null,disabled:m.button.getAttribute('aria-disabled'),
        notices:[...document.querySelectorAll('.notice')].filter(n=>n.isShown()).map(n=>n.innerText),
        problemInBody:document.body.innerText.includes('The speech engine could not be checked'),
        question:document.querySelector('.crosscheck-assistant [data-cc="question"]').value,
        sends:app.plugins.plugins.crosscheck.fake.calls.filter(c=>c[0]==='send').length};
    });
    const r=await snapshot();
    console.log(JSON.stringify({mode,version:o.version,...r,errors:o.errors}));
    await o.shot('owner-cancel');
    await wait(2800);
    const late=await snapshot();console.log(JSON.stringify({mode:mode+'-after-3.6s',...late}));
    assert.deepEqual(r.counts,late.counts);
    assert.equal(late.noticeCount,mode==='control'?0:1);
    assert.equal(late.label,'Talk');
    assert.equal(late.nativeDisabled,false);
    assert.equal(late.disabled,'false');
    assert.equal(late.listeningClass,false);
    assert.ok(!late.visibleLine?.includes('Turning the microphone on'));
    assert.equal(late.step,'idle');
    assert.equal(late.counts.transcribed,0);
    assert.equal(late.sends,0);
    if(mode==='once')assert.equal(late.problemInBody,true);
    assert.equal(r.counts.check,1);
    assert.equal(r.counts.transcribed,0);
    assert.equal(r.sends,0);
    assert.equal(r.question,'');
    assert.equal(r.step,'idle');
    assert.equal(r.counts.threw,({idle:2,listening:1,control:0,once:1,continuous:2})[mode]);
    assert.equal(r.counts.media,['listening','continuous'].includes(mode)?1:0);
    if(['listening','continuous'].includes(mode)){
      assert.equal(r.counts.stopped,1);
      assert.equal(r.counts.closed,1);
      assert.equal(r.owner,false);
      assert.doesNotMatch(r.notices.join(' '),/Voice is off/);
      assert.ok(r.notices.some(n=>n.includes('Crosscheck turned the microphone off because this chat could not show it. Nothing was written down.')||n.includes('Crosscheck could not update this microphone button. Try it again.')));
    }else{
      assert.match(r.problem,/could not be checked/);
      if(mode==='control')assert.equal(r.problemInBody,true);
    }
  }finally{await o.close()}
}

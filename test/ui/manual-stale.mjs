import assert from 'node:assert/strict';
import {open,wait} from '../obsidian/harness.mjs';
for (const mode of [process.argv[2]]) {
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
      p.engine.check=async()=>{counts.check++;};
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
        if(window.afterListening && v.step==='idle' && counts.threw<2){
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
    await page.evaluate(()=>{
      const m=window.probe,v=m.host.voice;
      window.eventsLog=[];
      window.snap=type=>({type,t:Math.round(performance.now()-window.startClock),step:v.step,
        label:m.button.getAttribute('aria-label'),icon:m.button.querySelector('svg')?.getAttribute('class'),
        listening:m.button.classList.contains('is-listening'),media:counts.media,starts:counts.started,throws:counts.threw});
      for(const type of ['pointerdown','pointerup','click'])m.button.addEventListener(type,()=>eventsLog.push(snap(type)),true);
      window.afterListening=true;
    });
    const box=await button.boundingBox();
    await page.mouse.move(box.x+(mode==='held-edge'?3:box.width/2),box.y+box.height/2);
    await page.evaluate(()=>{
      window.startClock=performance.now();
      probe.line.querySelector('[data-cc="cancel-voice"]').click();
      eventsLog.push(snap('after cancel'));
    });
    if(mode.startsWith('held')){
      await page.mouse.down();
      await wait(480);
      await page.evaluate(()=>eventsLog.push(snap('after retry')));
      await page.mouse.up();
    }else{
      await page.mouse.down();await page.mouse.up();
      if(mode==='double'){
        await wait(50);
        await page.mouse.down({clickCount:2});await page.mouse.up({clickCount:2});
      }
    }
    await wait(650);
    const result=await page.evaluate(()=>{
      eventsLog.push(snap('end'));
      const sent=app.plugins.plugins.crosscheck.fake.calls.filter(c=>c[0]==='send').length;
      return {eventsLog,counts,sent};
    });
    console.log(JSON.stringify({mode,version:o.version,...result}));
    await o.shot('manual-'+mode);
    await page.evaluate(()=>{window.afterListening=false;probe.host.voice.cancel()});
    assert.equal(result.eventsLog[0].step,'idle');
    assert.ok(result.eventsLog[0].icon.includes('square'));
    const downs=result.eventsLog.filter(e=>e.type==='pointerdown');
    assert.equal(downs.length,mode==='double'?2:1);
    assert.ok(downs.every(e=>e.step==='idle' && e.t<300));
    assert.ok(downs[0].icon.includes('square'));
    assert.equal(downs[0].listening,true);
    assert.match(downs[0].label,/^Stop/);
    const restored=e=>{
      assert.equal(e.step,'idle');
      assert.equal(e.label,'Talk');
      assert.ok(e.icon.includes('lucide-mic') && !e.icon.includes('square'));
      assert.equal(e.listening,false);
    };
    // The first stale Stop repairs the button immediately, before the scheduled retry.
    if(mode==='double') restored(downs[1]);
    restored(result.eventsLog.at(-1));
    assert.equal(result.eventsLog.filter(e=>e.type==='click').length,mode==='double'?2:1);
    assert.equal(result.sent,0);assert.equal(result.counts.transcribed,0);
    assert.equal(result.counts.started,1,'stale Stop must not start another recording');
    assert.equal(result.counts.media,1);
    assert.equal(result.counts.stopped,1);
    assert.equal(result.counts.closed,1);
  }finally{await o.close()}
}

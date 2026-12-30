import assert from 'node:assert/strict';
import {open,wait} from '../obsidian/harness.mjs';
for (const mode of ['probe']) {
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
      window.MediaRecorder=class extends EventTarget { start(){counts.started++} stop(){this.dispatchEvent(new Event('stop'))} };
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
    await page.evaluate(()=>{
      window.OfflineAudioContext=class {async decodeAudioData(){return {getChannelData:()=>new Float32Array()}}};
      window.ev=[];
      const m=probe;
      window.snap=()=>({t:Math.round(performance.now()),step:m.host.voice.step,live:counts.started-counts.stopped,starts:counts.started,
        label:m.button.getAttribute('aria-label'),icon:m.button.querySelector('svg')?.getAttribute('class'),
        sent:app.plugins.plugins.crosscheck.fake.calls.filter(c=>c[0]==='send').length,transcribed:counts.transcribed});
      for(const type of ['click','keydown','keyup'])m.button.addEventListener(type,e=>ev.push({type,detail:e.detail,key:e.key,repeat:e.repeat,...snap()}),true);
    });
    console.log('version',o.version);
    const snap=()=>page.evaluate(()=>snap());
    const log=async name=>{await wait(40);console.log(JSON.stringify({name,events:await page.evaluate(()=>ev.splice(0)),after:await snap()}))};
    const reset=async()=>{await page.evaluate(()=>{window.afterListening=false;probe.host.voice.cancel();counts.threw=0;ev.length=0});await wait(430)};
    const start=async()=>{await button.click();await page.waitForFunction(()=>probe.host.voice.step==='listening')};
    const press=async n=>{if(n===1){const b=await button.boundingBox();await page.mouse.move(b.x+4,b.y+b.height/2)}await page.mouse.down({clickCount:n});await page.mouse.up({clickCount:n})};
    for(const key of ['pointer','Space','Enter']){
      await reset();await start();await wait(75);
      if(key==='pointer')await press(1);else await button.press(key);
      await wait(360);await log('early Stop '+key);
    }
    await reset();await start();await wait(400);await press(1);await wait(375);await press(2);await log('slow double click on live Stop');
    await reset();await start();await wait(400);await page.evaluate(()=>{window.afterListening=true;probe.host.voice.cancel()});await press(1);await wait(375);await press(2);await log('slow double click on stale Stop');
    await reset();await start();await wait(400);await press(1);await wait(850);await press(1);await log('deliberate start after stop');
    for(const key of ['Space','Enter']){
      await reset();await button.focus();await page.keyboard.press(key);await wait(450);await page.keyboard.press(key);await log('ordinary '+key);
    }
    await reset();await start();await wait(450);await button.focus();
    await page.evaluate(()=>{window.afterListening=true;probe.host.voice.cancel()});
    await page.keyboard.down('Space');await wait(450);await page.keyboard.up('Space');await log('Space across stale Stop retry');
    await reset();await start();await wait(450);await button.focus();
    await page.keyboard.down('Enter');await wait(450);await page.keyboard.down('Enter');await page.keyboard.up('Enter');await log('held Enter repeat on Stop');
    await reset();
  }finally{await o.close()}
}

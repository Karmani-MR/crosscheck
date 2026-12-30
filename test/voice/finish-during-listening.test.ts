// From Crosscheck root: node --import tsx --test test/voice/finish-during-listening.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
test('Done during the listening update leaves no poll to cancel the words being written down',async()=>{
 const {Voice}=await import(pathToFileURL(path.resolve('src/voice/voice.ts')).href);
 const g=globalThis as any,timers=new Set<()=>void>();let live=0,started=0;
 const saved=new Map(['window','navigator','AudioContext','MediaRecorder','OfflineAudioContext'].map(key=>[key,Object.getOwnPropertyDescriptor(g,key)]));
 let release!:()=>void;
 const gate=new Promise<void>(done=>{release=done});
 const voice=new Voice({async check(){},async transcribe(){started++;await gate;return {text:'My complete question'}}});
 try{
  g.window={setInterval(fn:()=>void){timers.add(fn);return fn},clearInterval(fn:()=>void){timers.delete(fn)},setTimeout:(fn:()=>void,ms:number)=>setTimeout(fn,ms).unref(),clearTimeout};
  Object.defineProperty(g,'navigator',{configurable:true,value:{mediaDevices:{async getUserMedia(){
   live++;const t=Object.assign(new EventTarget(),{stop(){live--}});return {getTracks:()=>[t],getAudioTracks:()=>[t]};
  }}}});
  g.AudioContext=class{createAnalyser(){return {fftSize:8}}createMediaStreamSource(){return {connect(){}}}close(){}};
  g.MediaRecorder=class extends EventTarget{state='inactive';start(){this.state='recording'}stop(){this.state='inactive';this.dispatchEvent(new Event('stop'))}};
  g.OfflineAudioContext=class{async decodeAudioData(){return {getChannelData:()=>new Float32Array([0.5])}}};
  const filled:string[]=[];let done:Promise<void>|undefined;
  voice.subscribe(()=>{if(voice.step==='listening')done=voice.finish()});
  let closed=false;
  await voice.start({about:{},began(){},visible(){if(closed)throw Error('closed view');return true},words(text:string){filled.push(text)}});
  await new Promise(r=>setImmediate(r));assert.equal(voice.step,'writing');assert.equal(live,0);assert.equal(started,1);
  const leftover=timers.size;
  closed=true;for(const fn of [...timers])fn();
  release();await done;
  assert.deepEqual(filled,['My complete question'],'A listening timer ran after Done and discarded the finished recording');
  assert.equal(leftover,0,'No new listening timer after Done');
 }finally{
  release();voice.close();
  for(const [k,desc] of saved){if(desc)Object.defineProperty(g,k,desc);else delete g[k]}
 }
});

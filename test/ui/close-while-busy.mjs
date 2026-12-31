import {readFileSync} from "node:fs";
let code=readFileSync("test/ui/voice-after-end.mjs","utf8").split(" await p.evaluate(()=>{\n   const m=rig.m,draw=")[0];
code+=`
for(const [mode,delay,how] of [["Cancel",155,"click"],["listening",440,"click"],["listening",750,"click"],["listening",450,"pointer"],["writing",470,"click"],["writing",470,"pointer"],["listening",160,"click"],["Cancel",455,"click"]]){
 await wait(410);
 await p.evaluate(()=>{rig.log=[];rig.prev=rig.m.speech.about;rig.prevVoice=rig.v;rig.base=rig.requests});
 await button(p).click();await busy();
 if(mode==="writing"){
  await p.evaluate(()=>{rig.orig=rig.plug.engine.transcribe;rig.plug.engine.transcribe=async()=>{rig.transcribed++;await new Promise(r=>rig.resume=r);return {text:"Synthetic"}}});
  await button(p).click();await p.waitForFunction(()=>rig.v.step==="writing"&&!!rig.resume);
 }
 const closed=await p.evaluate(mode=>{
   if(mode==="Cancel")rig.cancel();
   const before=rig.v.step;rig.leaf.detach();rig.end=performance.now();
   if(mode==="writing"){rig.resume();rig.resume=null;rig.plug.engine.transcribe=rig.orig}
   return {before,after:rig.v.step,live:rig.live,count:app.workspace.getLeavesOfType("crosscheck-page").length};
 },mode);
 await wait(delay);
 const opened=await p.evaluate(async()=>{
  const beforeOpen={step:rig.v.step,live:rig.live,count:app.workspace.getLeavesOfType("crosscheck-page").length};
  await rig.setup();
  return {beforeOpen,same:rig.prev===rig.m.speech.about,sameVoice:rig.prevVoice===rig.v,shown:rig.m.button.isShown(),label:rig.m.button.ariaLabel,at:Math.round(performance.now()-rig.end)};
 });
 if(how==="pointer")await button(p).click();else await p.evaluate(()=>rig.m.button.click());
 await wait(110);
 const result=await p.evaluate(()=>({step:rig.v.step,live:rig.live,delta:rig.requests-rig.base,label:rig.m.button.ariaLabel,sent:rig.snap().sent,events:rig.log.slice(-3)}));
 if(result.live){await button(p).click();await p.waitForFunction(()=>rig.v.step==="idle")}
 const final=await p.evaluate(()=>({live:rig.live,step:rig.v.step,sent:rig.snap().sent}));
 console.log(JSON.stringify({mode,delay,how,closed,opened,result,final}));
}
console.log("errors",o.errors);
}finally{await o.close()}`;
await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));

// Run from candidate root. Reuse the suite's synthetic media and real Obsidian split setup.
import {readFileSync} from "node:fs";
let code=readFileSync("test/ui/rapid-two-views.mjs","utf8").split(" await p.evaluate(async()=>{await rig.add('B')")[0];
code+=`
const results=[];
for(const [i,mode] of ["Cancel","Stop","repaint","slow writing","already live","Cancel repeated"].entries()){
 await wait(450);
 const result=await p.evaluate(async({i,mode})=>{
   const w=rig,k="new"+i,delay=n=>new Promise(r=>setTimeout(r,n));
   const until=async fn=>{for(let j=0;j<100;j++){if(fn())return;await delay(10)}throw Error("State timeout "+mode)};
   w.log=[];const before=w.requests;
   w.A.button.click();await until(()=>w.v.step==="listening");
   if(mode==="already live")await w.add(k);
   let release,original=w.plug.engine.transcribe;
   if(mode==="slow writing"){
     w.plug.engine.transcribe=async()=>{await new Promise(r=>release=r);return original()};
     w.A.button.click();await until(()=>!!release);await delay(420);release();
   }else if(mode==="Stop")w.A.button.click();else w.v.cancel();
   await until(()=>w.v.step==="idle");
   const end=performance.now(),elapsed=()=>Math.round(performance.now()-end);
   w.plug.engine.transcribe=original;
   if(mode==="repaint"||mode==="slow writing"){
     w.A.button.click();await delay(80);
     const early=w.requests-before;
     if(mode==="repaint"){await delay(150);w.A.draw()}
     await delay(115+Number(mode==="slow writing")*150);
     const preLate=w.requests-before,lateAt=elapsed();w.A.button.click();await delay(75);
     const report={mode,early,preLate,lateAt,after:w.requests-before,live:w.snap().live,step:w.v.step,sent:w.snap().sent};
     w.v.cancel();return report;
   }
   if(mode!=="already live")await w.add(k);
   const same=w.A.speech.about===w[k].speech.about;
   const visible=w[k].button.isShown(),label=w[k].button.ariaLabel;
   const oldAt=elapsed();w.A.button.click();await delay(25);
   const oldRequests=w.requests-before,newAt=elapsed();w[k].button.click();await delay(100);
   const {step,live,sent,log}=w.snap();
   const report={mode,same,visible,label,oldAt,oldRequests,newAt,newRequests:w.requests-before,step,live,sent,log};
   w.v.cancel();return report;
 },{i,mode});
 console.log(JSON.stringify(result));results.push(result);
}
console.log("errors",o.errors);
}finally{await o.close()}`;
await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));

// From the Crosscheck root: node --import tsx --test test/voice/mic-guard-recovery.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const load=()=>import(pathToFileURL(path.resolve('src/ui/mic-guard.ts')).href);
test('A throwing notice cannot disable the bounded recovery after an idle problem draw fails',async()=>{
 const {guard}=await load();const pending:Array<()=>void>=[];let notices=0,fallback=0,draws=0;
 const run=guard({recording:()=>false,draw(){draws++;throw Error('display')},notice(){notices++;throw Error('notice')},
   later(fn:()=>void){pending.push(fn)},fallback(){fallback++}});
 try{run()}catch{/* Voice.tell catches this; recovery is still required */}
 for(const fn of pending.splice(0))fn();
 assert.equal(notices,1);assert.equal(fallback,1,'Without a notice there must still be a usable button');
 assert(draws<=2);assert.equal(pending.length,0);
});
test('An old retry never hides Cancel on a new recording',async()=>{
 const {guard}=await load();const pending:Array<()=>void>=[];let live=false,failure=true,fallback=0;
 const draw=guard({recording:()=>live,draw(){if(failure)throw Error('display')},notice(){},
   later(fn:()=>void){pending.push(fn)},fallback(){fallback++}});
 draw();failure=false;live=true;draw();failure=true;
 for(const fn of pending.splice(0))fn();
 assert.equal(fallback,0,'A stale retry replaced the new listening controls');
});

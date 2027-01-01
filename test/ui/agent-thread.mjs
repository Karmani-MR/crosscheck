// Display-only agent history, with a real temporary vault and the stand-in.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-thread-')), script = path.join(box, 'script.json');
const env = { FAKE_TOOL_SCRIPT: script, XDG_STATE_HOME: box };
const o = await open({ env, dark: theme === 'dark', size: '1540x1790' }), { page } = o;
const desk = page.locator('.crosscheck-desk');
const action = name => desk.locator((name === 'run' ? '[data-run]' : '[data-action="' + name + '"]') + ':visible').first();
const press = name => action(name).click();
const status = () => page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().runs[0], manifest.id);
const until = async predicate => {
  for (let i = 0; i < 100; i++) { if (await predicate()) return; await wait(75); }
  throw Error('Timed out. ' + JSON.stringify(await status()));
};
const job = async (index, task, notes, operations, pause = false) => {
  writeFileSync(script, JSON.stringify({ operations, delayMs: pause ? 60000 : 0 }));
  // Saving an agent has the notes read anew. Preparing shows what would go out and sends nothing.
  await until(() => page.evaluate(([id, i, task, notes]) => {
    const agents = window.app.plugins.plugins[id].store.agents;
    const plan = agents.prepare({ agent: agents.get().agents[i].id, task, notes });
    return plan.ok && !plan.value.skipped.length;
  }, [manifest.id, index, task, notes]));
  const result = await page.evaluate(([id, i, task, notes]) => {
    const agents = window.app.plugins.plugins[id].store.agents;
    const plan = agents.prepare({ agent: agents.get().agents[i].id, task, notes });
    return plan.ok ? agents.run(plan.value) : plan;
  }, [manifest.id, index, task, notes]);
  assert.ok(result.ok, result.message);
  if (!pause) {
    await until(async () => !['working', 'changing'].includes((await status()).state));
    const r = await status();
    assert.ok(['done', 'needs-you'].includes(r.state), r.message);
  }
  return result.value;
};
const shots = async (name, widths = [900, 450, 300]) => {
  mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  for (const width of widths) {
    await page.evaluate(w => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = w + 'px'; }, width);
    await wait(120);
    await page.mouse.move(1, 1);
    const sheet = desk.locator('.crosscheck-sheet');
    await desk.evaluate(el => { el.scrollTop = 0; });
    const clip = await desk.boundingBox();
    assert.equal(clip.width, width);
    clip.height = Math.ceil((await sheet.boundingBox()).height);
    await page.screenshot({ clip, path: path.join(root, 'artifacts', name + '-' + width + '-' + theme + '.png') });
    assert.deepEqual(await desk.evaluate(el => [...el.querySelectorAll('*')].filter(e => e.checkVisibility() && e.clientWidth && e.scrollWidth > e.clientWidth + 3 && !e.closest('.crosscheck-unseen, textarea, .crosscheck-live') && getComputedStyle(e).overflowX === 'visible').map(e => [e.className, e.scrollWidth, e.clientWidth])), []);
  }
};

const engine = (method,...args) => page.evaluate(([id, method,args]) => window.app.plugins.plugins[id].store.agents[method](...args),[manifest.id,method,args]);
const go = name => desk.locator('[data-place="' + name + '"]:visible').first().click();
const task = desk.locator('[data-field="task"]:visible');
const thread = desk.locator('.crosscheck-agent-thread:visible');
try {
  console.log('Obsidian', o.version,theme);
  await page.evaluate(async ([id, file]) => {
    const {vault,plugins}=window.app;
    await plugins.plugins[id].store.setProvider('codex',{file});
    await vault.createFolder('Guide');
    await vault.create('Guide/Packing list.md','Bring a hat.\n');
    await vault.create('Guide/Front desk.md','Open at nine.\n');
  },[manifest.id,path.join(root,'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();
  assert.ok((await engine('turnOn',true)).ok);
  const settings = {job:'Update the guide',instructions:'',model:'',enabled:true,folders:[{path:'Guide',edit:true,create:true}]};
  const a = await engine('saveAgent',{...settings,name:'Guide editor'});
  const initial = await job(0,'Check the opening time.',[],[]);
  assert.equal((await status()).agentId,a.value);
  assert.ok((await engine('saveAgent',{...settings,name:'Editor'},a.value)).ok);
  const b = await engine('saveAgent',{...settings,name:'Guide editor'});
  await job(1,'Check the pickup times.',[],[]);
  await job(0,'Add a life jacket check to the packing list.',['Guide/Packing list.md'],[{kind:'append',file:'Packing list.md',text:'Check every life jacket.'}]);
  const latest = await job(0,'Remove the old opening time.',['Guide/Front desk.md'],[{kind:'delete',file:'Front desk.md'}]);
  await page.evaluate(()=>window.app.commands.executeCommandById('crosscheck:open-agents'));
  await desk.waitFor();
  await shots('thread-home');
  await go('run:'+latest);
  const turns=thread.locator('[data-turn]');
  assert.equal(await turns.count(),3);
  assert.equal(await turns.first().getAttribute('data-turn'),initial);
  assert.equal(await turns.last().getAttribute('data-turn'),latest);
  assert.match(await turns.first().innerText(),/Guide editor/);
  assert.doesNotMatch(await thread.innerText(),/pickup/);
  await press('next-task');
  await task.fill('Add a spare dry bag to the packing list.');
  await press('add-notes');
  await desk.locator('[data-note="Guide/Packing list.md"]:visible').click();
  await press('add-notes');
  await until(()=>action('run').isEnabled());
  assert.match(await thread.innerText(),/3 earlier messages/);
  const exact = await thread.locator('.crosscheck-exact-text').inputValue();
  assert.ok(exact.includes('spare dry bag'));
  assert.match(exact,/Check the opening time/);
  assert.match(exact,/Remove the old opening time/);
  assert.doesNotMatch(exact,/pickup/);
  await shots('thread');
  await press('waiting');
  await press('review');
  await until(()=>action('approve').isEnabled());
  await shots('thread-review');
  await desk.evaluate(el=>el.style.height='620px');
  await press('next-task');
  await task.evaluate(e=>e.setSelectionRange(2,7));
  const before = await task.boundingBox();
  const live = await job(0,'Check the dock inventory.',[],[],true);
  await until(()=>action('stop').isVisible());
  const stop = await action('stop').boundingBox();
  const frame = await desk.boundingBox();
  assert.ok(stop.y>=frame.y && stop.y+stop.height<=frame.y+frame.height);
  await desk.screenshot({path:path.join(root,'artifacts','thread-active-300-'+theme+'.png')});
  assert.ok(await action('approve').isDisabled());
  await engine('stop', live);
  await until(async ()=>(await status()).state==='stopped');
  assert.deepEqual(await page.evaluate(()=>[document.activeElement.dataset.field,document.activeElement.selectionStart,document.activeElement.selectionEnd]),['task',2,7]);
  assert.equal(await task.inputValue(),'Add a spare dry bag to the packing list.');
  const after = await task.boundingBox();
  console.log('Cursor y before/after',before.y,after.y);
  assert.ok(Math.abs(before.y-after.y)<2);
  await desk.evaluate(el=>el.style.height='');
  await press('back');
  assert.ok((await engine('removeAgent',a.value)).ok);
  const c=await engine('saveAgent',{...settings,name:'Editor'});
  await go('task:'+c.value);
  assert.equal(await turns.count(),0);
  await press('back');
  await go('archive:'+a.value);
  assert.equal(await turns.count(),4);
  assert.equal(await task.count(),0);
  await press('review');
  assert.equal(await action('approve').count(),0);
  assert.ok(await action('leave-out').isVisible());
  await shots('thread-archive',[450]);
  await press('back');
  await go('task:'+b.value);
  assert.equal(await turns.count(),1);
  assert.match(await thread.innerText(),/pickup times/);
  await page.evaluate(id => {
    const agents = window.app.plugins.plugins[id].store.agents, get = agents.get, data = agents.get();
    const base = data.runs.find(r => r.task.includes('pickup'));
    const runs = Array.from({length: 15}, (_, i) => ({...base, id:'older-'+i, task:'Task '+i}));
    agents.get = () => ({...data, runs:[{...base, id:'missing', agentId:'',task:''}, ...runs]});
    const view = window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view;
    view.draw();
    window.restoreRuns = () => {agents.get = get; view.draw();};
  }, manifest.id);
  await press('back');
  await go('task:'+b.value);
  assert.equal(await turns.count(),8);
  await desk.evaluate(el => { el.style.height = '540px'; el.scrollTop=0; });
  const old = thread.locator('[data-turn="older-7"]');
  const y = (await old.boundingBox()).y;
  await press('earlier');
  assert.equal(await turns.count(),15);
  assert.ok(Math.abs((await old.boundingBox()).y-y)<2);
  await press('back');
  await go('archive:receipt:missing');
  assert.equal(await turns.count(),1);
  assert.equal(await task.count(),0);
  assert.match(await thread.innerText(),/task record is missing/);
  await page.evaluate(()=>window.restoreRuns());
  assert.deepEqual(o.errors,[]);
  console.log('passed');
} catch(e) {
  await o.shot('thread-failure-'+theme);
  console.log(o.errors,(await desk.innerText().catch(()=>'' )).slice(0,1200));
  throw e;
} finally {await o.close();rmSync(box,{recursive:true,force:true});}

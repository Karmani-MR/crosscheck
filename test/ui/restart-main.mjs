import assert from 'node:assert/strict';
import { open, wait, root } from '../obsidian/harness.mjs';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const box = mkdtempSync(path.join(tmpdir(), 'settings-main-'));
const log = path.join(box, 'fake-tool-log');
const o = await open({ env: { XDG_STATE_HOME: box, HOME: box, PATH: '/usr/bin:/bin', FAKE_TOOL_LOG: log } });
const guidance = 'The questions about exclusions changed or could not be checked. Restart Obsidian before using notes.';
const { page } = o;
page.setDefaultTimeout(8000);
const permission = () => page.evaluate(() => app.plugins.plugins.crosscheck.store.notes.permission('codex'));
try {
  // A fresh install starts with the whole vault on. This walk starts from everything off.
  assert.equal(await permission(), 'on');
  assert.equal(await page.evaluate(() => {
    const { notes } = app.plugins.plugins.crosscheck.store;
    return notes.allow('codex', false).ok && notes.choose({ scope: 'off' }).ok;
  }), true);
  assert.equal(await permission(), 'off');
  await page.evaluate(async () => {
    const { workspace } = app, store = app.plugins.plugins.crosscheck.store;
    const made = await store.newChat();
    if (!made.ok) throw new Error('Chat fixture failed');
    const leaf = workspace.getLeaf('tab');
    await leaf.setViewState({ type: 'crosscheck-page', state: {path: made.value}, active: true });
    workspace.setActiveLeaf(leaf, {focus:true});
  });
  const cc = name => page.locator('.workspace-leaf.mod-active [data-cc="' + name + '"]:visible').first();
  await cc('provider').selectOption('codex');
  await cc('question').fill('What is the kayak rental weather policy?');
  const state = async expected => {
    for (let i=0; i<50; i++) {
      const text = await cc('context').innerText();
      if (expected.test(text)) { console.log('Matched', expected); return; }
      await wait(200);
    }
    assert.match(await cc('context').innerText(), expected);
  };
  await state(/Off\. None are used/);
  let s = await o.openSettings();
  await s.locator('[data-key="scope"] select:not([aria-hidden])').selectOption('whole');
  await o.closeSettings();
  await state(/Codex may not get any yet/);
  s = await o.openSettings();
  await s.locator('[data-key="ai:codex"] .checkbox-container').click();
  await o.closeSettings();
  await state(/Weather policy|Kayak rental plan/);
  const ready = await page.evaluate(async file => {
    const store = app.plugins.plugins.crosscheck.store;
    await store.setProvider('codex', {file});
    const {agents,notes} = store;
    if (!agents.turnOn(true).ok) return false;
    const saved = agents.saveAgent({ name: 'Test', job: 'Check the plan', instructions: '', model: '', enabled: true, folders: [{ path: 'Harbor', edit: true, create: true }] });
    if (!saved.ok) return false;
    window.askAgent = {agent:saved.value,task:'Check both demo notes',notes:['Harbor/Kayak rental plan.md','Harbor/Fleet.md']};
    window.before = agents.prepare(window.askAgent);
    const path = window.askAgent.notes[0], who = {kind:'chat',ai:'codex',model:''};
    const note = await notes.open(who,path);
    if (!note || !window.before.ok) return false;
    window.kept = [{path,print:note.print,text:note.text}];
    return (await notes.pack(who,window.kept)).ok;
  },path.join(root,'test/fixtures/fake-tool.mjs'));
  assert.equal(ready,true,'two-note teammate preview and chat note initially permitted');
  writeFileSync(path.join(o.vault,'.obsidian/plugins/crosscheck/note-questions-late.json'), JSON.stringify({open:['Private'],missing:[]}), {flag:'wx'});
  if (process.argv.includes('answer')) {
    const answer = await page.evaluate(() => app.plugins.plugins.crosscheck.store.notes.confirm({entry:'Private', print:'stale'}));
    assert.deepEqual(answer,{ok:false,message:guidance});
    console.log('PASS: stale answer is refused with restart guidance');
  }
  await cc('question').fill('What is the kayak rental weather policy now?');
  await state(/Restart Obsidian before using notes/);
  assert.doesNotMatch(await cc('context').innerText(), /Try again|Off\. None|None was found/);
  const outcome = await page.evaluate(async () => {
    const {agents,notes} = app.plugins.plugins.crosscheck.store;
    const first = agents.prepare(window.askAgent), folder = agents.prepare({...window.askAgent,notes:[]});
    const held = await notes.pack({kind:'chat',ai:'codex',model:''},window.kept);
    const oldPlan = agents.run(window.before.value);
    return {first:first.message,folder:folder.message,held:held.ok ? 'accepted' : notes.words(held.changed,'codex'), oldPlan:oldPlan.ok,
      runs:agents.get().runs.length,problem:notes.get().problem,questions:notes.questions().length};
  });
  assert.deepEqual(outcome,{first:guidance,folder:guidance,held:guidance,oldPlan:false,runs:0,problem:guidance,questions:0});
  assert.equal(existsSync(log),false);
  s = await o.openSettings();
  assert.equal(await s.locator('[data-cc="notes-problem"]').innerText(),guidance);
  assert.equal(await s.locator('[data-part="questions"] button,[data-key="state"] button').count(),0);
  assert.deepEqual(o.errors,[]);
  console.log('PASS: real restart, retained note refused, stale questions hidden, whole mixed task and folder refused, prior plan blocked, no runs or tool calls.', o.version);
} finally { await o.close(); }

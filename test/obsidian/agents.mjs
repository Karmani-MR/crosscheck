// An agent run in a real Obsidian with a stand-in for Codex: the switch in the settings, what is sent,
// changes, Stop, a crash in the middle and Undo after a restart. The private folder is a throwaway one.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ATTRIBUTES, canMark, mark, marks } from '../fixtures/attributes.mjs';
import { manifest, open, root, wait } from './harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'agents-test-'));
const script = path.join(box, 'script.json'), gate = path.join(box, 'gate'), log = path.join(box, 'log'), state = path.join(box, 'state');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: state };
const tool = value => { rmSync(gate, { force: true }); writeFileSync(script, JSON.stringify(value)); };
// What comes after the last line break is still being written.
const asked = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l)) : [];
const ended = pid => { try { return / Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; } };

// Existing install with no choices: fresh profiles now start with whole-vault notes.
const demo = path.join(mkdtempSync(path.join(tmpdir(), 'obsidian-test-')), 'Demo');
cpSync(path.join(root, 'test/obsidian/vault'), demo, { recursive: true });
const pluginDir = path.join(demo, '.obsidian/plugins', manifest.id);
mkdirSync(pluginDir, { recursive: true });
writeFileSync(path.join(pluginDir, 'data.json'), '{}');
let o = await open({ vault: demo, env });
console.log('Obsidian', o.version);
const agents = (name, ...args) => o.page.evaluate(([id, name, args]) => window.app.plugins.plugins[id].store.agents[name](...args), [manifest.id, name, args]);
const good = async (name, ...args) => { const r = await agents(name, ...args); assert.ok(r.ok, `${name}: ${r.message}`); return r.value; };
const until = async (what, test) => { for (let i = 0; i < 150; i++) { if (await test()) return; await wait(100); } throw new Error(`Timed out: ${what}`); };
const last = async () => (await agents('get')).runs[0];
const over = () => until('the run ends', async () => !['working', 'changing'].includes((await last()).state));
// The plan must be the object `prepare` gave, so it cannot leave the page.
const start = (agent, task, notes) => o.page.evaluate(([id, ask]) => {
  const { agents } = window.app.plugins.plugins[id].store, plan = agents.prepare(ask);
  if (!plan.ok) return plan;
  const run = agents.run(plan.value);
  return run.ok ? { ok: true, id: run.value, text: plan.value.text } : run;
}, [manifest.id, { agent, task, notes }]);
const begin = async (...args) => { const before = asked().length, r = await start(...args); assert.ok(r.ok, r.message); await until('the tool starts', () => asked().length > before); return r; };
const step = name => console.log('-', name);
const PLAN = 'Harbor/Kayak rental plan.md', FLEET = 'Harbor/Fleet.md', WEATHER = 'Notes/Weather policy.md';
try {
  step('off, and nothing outside the vault, until the switch in the settings is pressed');
  await o.page.evaluate(([id, file]) => window.app.plugins.plugins[id].store.setProvider('codex', { file }), [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  assert.equal((await agents('get')).on, false);
  assert.equal(await o.page.evaluate(id => window.app.plugins.plugins[id].store.freshProfile, manifest.id), false);
  assert.equal(existsSync(state), false);
  const settings = await o.openSettings();
  const toggle = settings.locator('[data-agents="switch"] .checkbox-container'), problem = settings.locator('[data-agents="switch"] [role="alert"]');
  const label = await toggle.getAttribute('aria-labelledby') ?? await toggle.locator('input').getAttribute('aria-labelledby');
  assert.equal(await settings.locator(`#${label}`).textContent(), 'Let teammates change notes in this vault');
  await toggle.scrollIntoViewIfNeeded();
  await o.shot('agents-switch', settings);
  // The private folder cannot be made: it stays off and says why.
  writeFileSync(state, '');
  await toggle.click();
  await until('the reason shows', async () => await problem.textContent() !== '');
  assert.equal((await agents('get')).on, false);
  assert.equal(await toggle.evaluate(el => el.classList.contains('is-enabled')), false);
  rmSync(state);
  await toggle.click();
  await until('agents are on', async () => (await agents('get')).on);
  assert.equal(await problem.textContent(), '');
  const shown = on => until(`the switch shows ${on}`, () => toggle.evaluate((el, on) => el.classList.contains('is-enabled') === on, on));
  await agents('turnOn', false); await shown(false);
  await agents('turnOn', true); await shown(true);
  await o.closeSettings();
  const own = path.join(state, 'crosscheck', readdirSync(path.join(state, 'crosscheck'))[0]);
  assert.equal(statSync(own).mode & 0o777, 0o700);

  step('only folders and notes that may be used are offered');
  mkdirSync(path.join(o.vault, 'Crosscheck answers'), { recursive: true });
  await until('the answers folder is known', () => o.page.evaluate(() => !!window.app.vault.getAbstractFileByPath('Crosscheck answers')));
  assert.deepEqual(await agents('folders'), ['Harbor', 'Notes', 'Tasks']);
  const draft = { name: 'Editor', job: 'Keep the plan up to date', instructions: 'Short lines.', model: '', enabled: true, folders: [{ path: 'Harbor', edit: true, create: true }] };
  const agent = await good('saveAgent', draft);
  assert.ok((await agents('notes', agent)).every(p => p.startsWith('Harbor/')));
  assert.equal((await start(agent, 'x', [WEATHER])).ok, false);

  step('the agent switch grants no notes or destination names until the note settings allow them');
  const noNotes = { ok: false, message: 'Choose which notes Crosscheck may use in settings first.' };
  assert.deepEqual(await start(agent, 'Read the selection.', [PLAN]), noNotes);
  assert.deepEqual(await start(agent, 'Make a new note.', []), noNotes);
  assert.deepEqual((await agents('get')).runs, []);
  assert.deepEqual(asked(), []);

  const choices = await o.openSettings();
  await choices.locator('[data-key="scope"] select:not([aria-hidden])').selectOption('whole');
  await choices.locator('[data-key="ai:codex"][data-permission="off"] .checkbox-container').click();
  await choices.locator('[data-key="ai:codex"][data-permission="on"]').waitFor();
  await o.closeSettings();

  step('two changes go straight in, one waits, and what was shown is what was sent');
  const before = o.read(PLAN), fleet = o.read(FLEET), weather = o.read(WEATHER);
  tool({ reply: 'Ana owns the plan now.', operations: [{ kind: 'append', file: 'Kayak rental plan.md', text: '- Owner: Ana.' }, { kind: 'create', folder: 'Harbor', name: 'Handoff.md', text: '# Handoff\nCall Ana.' }, { kind: 'delete', file: 'Fleet.md' }] });
  const first = await begin(agent, 'Add an owner.', [PLAN, FLEET]);
  await over();
  const sent = asked().at(-1);
  assert.equal(sent.prompt, first.text);
  assert.ok(!sent.prompt.includes(weather.trim().split('\n').at(-1)));
  assert.ok(sent.args.includes('features.shell_tool=false'));
  let run = await last();
  assert.equal(run.state, 'needs-you', JSON.stringify(run));
  assert.deepEqual(run.changes.map(c => c.state), ['applied', 'applied', 'held']);
  assert.match(o.read(PLAN), /- Owner: Ana\./);
  assert.equal(run.reply, 'Ana owns the plan now.');
  assert.equal(run.changes[0].steps[0].before, before);
  assert.equal(run.changes[0].steps[0].after, o.read(PLAN));
  assert.equal(o.read(FLEET), fleet);
  await until('the new note is in the vault', () => o.page.evaluate(() => !!window.app.vault.getFileByPath('Harbor/Handoff.md')));

  step('the message goes into the next task while its notes are there, changed by Obsidian or not, and stays out once one was renamed');
  assert.deepEqual(await agents('latest', agent), [first.id], 'Obsidian writes into the same file');
  const rename = (from, to) => o.page.evaluate(([from, to]) => window.app.vault.rename(window.app.vault.getFileByPath(from), to), [from, to]);
  await rename(FLEET, 'Harbor/Boats.md');
  assert.deepEqual(await agents('latest', agent), []);
  await rename('Harbor/Boats.md', FLEET);
  assert.deepEqual(await agents('latest', agent), [first.id]);
  assert.equal(statSync(path.join(own, 'replies')).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(path.join(own, 'replies')).map(f => statSync(path.join(own, 'replies', f)).mode & 0o777), [0o600]);

  step('Stop while Codex works ends its process, and no note changes');
  tool({ gate, operations: [{ kind: 'append', file: 'Fleet.md', text: '- Never.' }] });
  const second = await begin(agent, 'Never.', [FLEET]);
  await agents('stop', second.id);
  await over();
  assert.equal((await last()).state, 'stopped');
  await until('the process is gone', () => ended(asked().at(-1).pid));
  writeFileSync(gate, '');
  await wait(1000);
  assert.equal(o.read(FLEET), fleet);

  step('a crash while Codex works: marked at the next start, not sent again, and the earlier run still has its changes');
  tool({ gate, operations: [{ kind: 'append', file: 'Fleet.md', text: '- Never.' }] });
  await begin(agent, 'Cut off.', [FLEET]);
  const count = asked().length, vault = o.vault;
  await o.close({ kill: true, keep: true });
  writeFileSync(gate, '');
  await wait(1500);
  assert.equal(readFileSync(path.join(vault, FLEET), 'utf8'), fleet);
  o = await open({ env, vault });
  await until('agents are on again', async () => (await agents('get')).on);
  const view = await agents('get');
  assert.deepEqual(view.historyProblems, []);
  assert.deepEqual(view.runs.map(r => r.state), ['interrupted', 'stopped', 'needs-you']);
  assert.match(view.runs[0].message, /Your task may or may not have been sent\. Nothing was sent again\. No notes were changed\./);
  assert.equal(asked().length, count);
  assert.equal(o.read(FLEET), fleet);

  step('after the restart: approve the deletion, then undo each change');
  const now = async () => (await agents('get')).runs.find(r => r.id === first.id);
  run = await now();
  assert.equal(run.changes[0].steps[0].before, before);
  // Another path for Codex takes the approval away, and whoever shows the run is told.
  const told = await o.page.evaluate(([id, file]) => {
    const { store } = window.app.plugins.plugins[id], said = [], stop = store.agents.subscribe(() => said.push(store.agents.get().runs.map(r => r.noApproval)));
    store.setProvider('codex', { file: '/somewhere/else' });
    store.setProvider('codex', { file });
    stop();
    return said;
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  assert.equal(told.length, 2);
  assert.match(told[0][2], /path set for Codex has changed/);
  assert.equal(told[1][2], '');
  // Tagged and opened outside Obsidian while it waited: the text is still the one shown.
  if (canMark(path.join(o.vault, FLEET))) for (const name of Object.values(ATTRIBUTES)) mark(path.join(o.vault, FLEET), name);
  await good('approve', first.id, run.version, 2, []);
  assert.equal(existsSync(path.join(o.vault, FLEET)), false);
  assert.ok(!(await agents('latest', agent)).includes(first.id), 'a note behind it is gone');
  assert.equal((await agents('undo', first.id, run.version, { change: 0 })).ok, false, 'a version from before is refused');
  await good('undo', first.id, (await now()).version, { change: 2 });
  assert.equal(o.read(FLEET), fleet);
  // A later edit is kept. With the agent's text back in the note, it can be undone after all.
  const left = o.read(PLAN), save = text => o.page.evaluate(([file, text]) => window.app.vault.modify(window.app.vault.getFileByPath(file), text), [PLAN, text]);
  await save(left + 'Mine\n');
  assert.match(JSON.stringify([await agents('undo', first.id, (await now()).version, { change: 0 }), await now()]), /changed after this run/);
  assert.equal(o.read(PLAN), left + 'Mine\n');
  await save(left);
  // A Mac adds these when the note is tagged or opened outside Obsidian. They change the file, not its text, and stay.
  const plan = path.join(o.vault, PLAN), tagged = canMark(plan) ? Object.values(ATTRIBUTES) : [];
  for (const name of tagged) mark(plan, name);
  await good('undo', first.id, (await now()).version, { change: 0 });
  assert.equal(o.read(PLAN), before);
  assert.deepEqual(marks(plan), tagged);
  if (!tagged.length) console.log('  not tested here: extended attributes');
  // An open note is left alone. Closed, it is free, even while the Outgoing links pane still names it.
  const made = 'Harbor/Handoff.md';
  const naming = () => o.page.evaluate(file => { const types = []; window.app.workspace.iterateAllLeaves(l => { if (l.getViewState().state?.file === file) types.push(l.view.getViewType()); }); return types; }, made);
  await o.page.evaluate(async file => {
    const { workspace, vault } = window.app;
    await workspace.getRightLeaf(false).setViewState({ type: 'outgoing-link', active: true });
    window.madeTab = workspace.getLeaf('tab');
    await window.madeTab.openFile(vault.getFileByPath(file));
  }, made);
  await until('the pane names the note', async () => (await naming()).includes('outgoing-link') && (await naming()).includes('markdown'));
  await agents('undo', first.id, (await now()).version, { change: 1, trash: true });
  assert.ok(existsSync(path.join(o.vault, made)), 'open in a tab');
  await o.page.evaluate(() => window.madeTab.detach());
  await wait(500);
  assert.deepEqual([...new Set(await naming())], ['outgoing-link'], 'only the pane still names it');
  // A card being edited in a canvas has no tab of its own, and can hold text that is not saved yet.
  await o.page.evaluate(async file => {
    const { workspace, vault } = window.app;
    const canvas = await vault.create('Board.canvas', JSON.stringify({ nodes: [{ id: 'a', type: 'file', file, x: 0, y: 0, width: 500, height: 400 }], edges: [] }));
    window.madeTab = workspace.getLeaf('tab');
    await window.madeTab.openFile(canvas);
  }, made);
  await until('the card is edited', () => o.page.evaluate(file => {
    const { canvas } = window.madeTab.view, node = canvas && [...canvas.nodes.values()][0];
    if (window.app.workspace.activeEditor?.file?.path === file) return true;
    if (node) { canvas.selectOnly(node); node.startEditing(); }
    return false;
  }, made));
  const refused = await agents('undo', first.id, (await now()).version, { change: 1, trash: true });
  assert.ok(existsSync(path.join(o.vault, made)), 'edited in a canvas');
  assert.match(JSON.stringify([refused, await now()]), /Close the note in every tab/);
  await o.page.evaluate(() => window.madeTab.detach());
  await wait(500);
  await good('undo', first.id, (await now()).version, { change: 1, trash: true });
  assert.equal(existsSync(path.join(o.vault, 'Harbor/Handoff.md')), false);

  step('a folder right taken away, and agents turned off, stay so when Obsidian is killed at once');
  const reader = { ...draft, name: 'Second' }, other = await good('saveAgent', reader);
  await wait(6000);
  const crash = async () => { const vault = o.vault; await o.close({ kill: true, keep: true }); o = await open({ env, vault }); await until('the store is ready', () => o.page.evaluate(id => window.app.plugins.plugins[id]?.store.ready, manifest.id)); await wait(500); };
  await good('saveAgent', { ...reader, folders: [{ path: 'Harbor', edit: false, create: false }] }, other);
  await crash();
  assert.deepEqual((await agents('get')).agents.find(a => a.id === other)?.folders, [{ path: 'Harbor', edit: false, create: false }]);
  await wait(6000);
  await good('turnOn', false);
  await crash();
  assert.equal((await agents('get')).on, false);
  assert.equal((await agents('get')).agents.length, 2);
  await good('turnOn', true);

  step('nothing of it is in the vault');
  assert.equal(readdirSync(path.join(o.vault, '.obsidian/plugins', manifest.id)).includes('runs.json'), false);
  assert.deepEqual(o.errors, []);

  step('turned off with the plugin: nothing starts any more');
  const off = await o.page.evaluate(async ([id, ask]) => {
    const { agents } = window.app.plugins.plugins[id].store, plan = agents.prepare(ask);
    await window.app.plugins.disablePlugin(id);
    return [agents.run(plan.value), agents.turnOn(true)].map(r => r.ok);
  }, [manifest.id, { agent, task: 'x', notes: [FLEET] }]);
  assert.deepEqual(off, [false, false]);
  assert.equal(asked().length, count);
  console.log('passed');
} finally { await o.close(); rmSync(box, { recursive: true, force: true }); }

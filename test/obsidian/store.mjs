// The store in a real Obsidian with a stand-in tool: what happens to the user's
// notes when they type, rename, delete, stop or crash while an answer is on its way.
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'store-test-'));
const script = path.join(box, 'script.json'), gate = path.join(box, 'gate'), log = path.join(box, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log };
const tool = (value) => { rmSync(gate, { force: true }); writeFileSync(script, JSON.stringify(value)); };
const asked = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0;

let o = await open({ env });
const call = (name, ...args) => o.page.evaluate(([id, name, args]) => window.app.plugins.plugins[id].store[name](...args), [manifest.id, name, args]);
const good = async (name, ...args) => { const r = await call(name, ...args); assert.ok(r.ok, `${name}: ${r.message}`); return r.value; };
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(100); } throw new Error(`Timed out: ${what}`); };
const ask = async (file, question = 'What is quickest?', provider = 'codex') => {
  const input = { path: file, provider, model: '', question };
  const { text } = await good('preview', input), before = asked();
  const turn = await good('send', { ...input, packet: text });
  await until('the tool starts', () => asked() > before);
  return turn;
};
const useTool = () => Promise.all(['codex', 'claude', 'perplexity'].map(id => call('setProvider', id, { file: path.join(root, 'test/fixtures/fake-tool.mjs') })));
const step = name => console.log('-', name);
await useTool();

step('a page made from a task note, which itself stays as it was');
const tasks = readdirSync(path.join(o.vault, 'Tasks')), task = `Tasks/${tasks[0]}`, before = o.read(task);
await call('setSettings', { taskFolder: 'Tasks' });
await until('the task is listed', async () => (await call('get')).tasks.some(t => t.path === task));
const started = await good('startFromNote', task);
assert.equal(started.provider, 'codex');
await until('the task is no longer listed', async () => !(await call('get')).tasks.some(t => t.path === task));
assert.equal(o.read(task), before);
const target = link => o.page.evaluate(([l, from]) => window.app.metadataCache.getFirstLinkpathDest(l, from)?.path, [link, started.path]);
assert.equal(await target(path.basename(task, '.md')), task, "the user's links to the task note still reach it");

step('a full round with two tools');
const page = started.path;
tool({ mode: 'decide' });
await ask(page);
await until('answer', () => /\^p2/.test(o.read(page)));
await good('settle', page, 'p1', { accept: true });
tool({ mode: 'challenge', target: 'd1' });
await ask(page, 'Check this.', 'claude');
await until('challenge', () => /\^p3/.test(o.read(page)));
await until('it needs you', async () => (await call('get')).pages.find(p => p.path === page).reason.includes('1 challenge'));
await good('answerChallenge', page, 'p3', 'reopen');
assert.match(o.read(page), /~~.*~~|reopened/i);

step('a tool counts as working only at the path that answered');
const moved = path.join(box, 'other-tool.mjs');
copyFileSync(path.join(root, 'test/fixtures/fake-tool.mjs'), moved);
chmodSync(moved, 0o755);
const codex = async () => (await call('get')).providers.find(p => p.id === 'codex');
// `call` waits for the answer, so a test question is started without waiting.
const testCodex = () => o.page.evaluate(id => { void window.app.plugins.plugins[id].store.testProvider('codex'); }, manifest.id);
for (const kind of ['a test question', 'a question on a page']) {
  await useTool();
  tool({ mode: 'none', gate });
  const count = asked();
  if (kind === 'a test question') await testCodex(); else await ask(await good('createPage', { title: 'Path changes', goal: 'Stay honest' }));
  await until('the tool starts', () => asked() > count);
  await call('setProvider', 'codex', { file: moved });
  await until('the new path is checked', async () => (await codex()).state === 'signed-in');
  writeFileSync(gate, '');
  await wait(2000);
  const { state, answeredAt } = await codex();
  assert.deepEqual([state, answeredAt ?? null], ['signed-in', null], `${kind} to the old path says nothing about the new one`);
}
await useTool();
tool({ mode: 'none', gate });
await o.page.evaluate(([id, file]) => { const { store } = window.app.plugins.plugins[id]; store.setProvider('codex', { file }); void store.testProvider('codex'); }, [manifest.id, moved]);
await wait(2500);
assert.equal((await codex()).state, 'testing', 'the check that a new path starts does not hide a running test');
writeFileSync(gate, '');
await until('the test answers', async () => (await codex()).state === 'answered');
await useTool();

step('typing in the note while the answer arrives');
const typed = await good('createPage', { title: 'Typed in', goal: 'Start here' });
tool({ mode: 'decide', gate });
await ask(typed);
await o.page.evaluate(async file => { const leaf = window.app.workspace.getLeaf('tab'); await leaf.openFile(window.app.vault.getAbstractFileByPath(file), { state: { mode: 'source' } }); }, typed);
await o.page.evaluate(() => { const e = window.app.workspace.activeEditor.editor; const n = e.getValue().split('\n').indexOf('Start here'); e.focus(); e.setCursor(n, 10); });
await o.page.keyboard.type(' AND MY OWN WORDS', { delay: 15 });
writeFileSync(gate, '');
await o.page.keyboard.type(' WHILE IT ARRIVED', { delay: 90 });
await until('answer', () => /\^p1/.test(o.read(typed)));
await wait(3500);
const editor = await o.page.evaluate(() => window.app.workspace.activeEditor.editor.getValue());
for (const text of [o.read(typed), editor]) {
  assert.match(text, /Start here AND MY OWN WORDS WHILE IT ARRIVED/);
  assert.match(text, /\^p1/);
  assert.equal(text.match(/hosted calendar is the quickest/g)?.length, 1);
}
await o.shot('store-typed');

step('renaming the page during a run');
const old = await good('createPage', { title: 'Old name', goal: 'Rename me' });
tool({ mode: 'decide', gate });
await ask(old);
const renamed = old.replace('Old name', 'New name');
await o.page.evaluate(([a, b]) => window.app.fileManager.renameFile(window.app.vault.getAbstractFileByPath(a), b), [old, renamed]);
writeFileSync(gate, '');
await until('answer', () => /\^p1/.test(o.read(renamed)));
assert.ok(!existsSync(path.join(o.vault, old)));

step('a page renamed or deleted while it is being read');
const moving = await good('createPage', { title: 'Moving', goal: 'Keep up' });
const problems = o.errors.length;
await o.page.evaluate(async path => {
  const { vault } = window.app, store = window.app.plugins.plugins.crosscheck.store, file = vault.getAbstractFileByPath(path), { cachedRead, read } = vault;
  vault.cachedRead = vault.read = async () => { throw new Error('ENOENT: moved while it was read'); };
  try {
    const seen = store.watch(path, () => {});
    store.changed(file);
    window.crosscheckMoved = [await store.preview({ path, provider: 'codex', model: '', question: 'Why?' }), await store.copyPage(path), await store.startFromNote(path)].map(r => r.ok);
    seen();
  } finally { vault.cachedRead = cachedRead; vault.read = read; }
}, moving);
await wait(300);
assert.deepEqual(await o.page.evaluate(() => window.crosscheckMoved), [false, false, false]);
assert.deepEqual(o.errors.slice(problems), []);

step('deleting the page during a run keeps the answer');
const gone = await good('createPage', { title: 'Deleted', goal: 'Delete me' });
tool({ mode: 'decide', gate });
await ask(gone);
await o.page.evaluate(file => window.app.vault.trash(window.app.vault.getAbstractFileByPath(file), false), gone);
writeFileSync(gate, '');
const recovered = title => readdirSync(path.join(o.vault, 'Crosscheck')).filter(n => n.startsWith('Answer from')).map(n => o.read(`Crosscheck/${n}`)).find(t => t.includes(title));
await until('saved elsewhere', () => recovered('called "Deleted"'));
assert.match(recovered('called "Deleted"'), /> What is quickest\?[\s\S]*hosted calendar is the quickest[\s\S]*Proposed/);
assert.ok(!existsSync(path.join(o.vault, gone)));

const alive = pid => { try { process.kill(pid, 0); return !/\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
const lastRun = () => JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1));
const trash = file => o.page.evaluate(f => window.app.vault.trash(window.app.vault.getAbstractFileByPath(f), false), file);
const orphans = async () => (await call('get')).orphans.map(r => [r.title, r.stopping]);

step('another page with the same name never gets the answer');
const first = await good('createPage', { title: 'Same name', goal: 'The first page' });
tool({ mode: 'none', gate, reply: 'Only for the first page' });
await ask(first);
await trash(first);
await until('listed', async () => (await orphans()).length === 1);
assert.equal(await good('createPage', { title: 'Same name', goal: 'Different work' }), first);
await wait(600);
const second = o.read(first);
assert.deepEqual(await orphans(), [['Same name', false]]);
writeFileSync(gate, '');
await until('kept apart', () => recovered('Only for the first page'));
assert.equal(o.read(first), second);
await until('no longer listed', async () => !(await orphans()).length);

step('a deleted page that comes back gets its run and its answer');
const back = await good('createPage', { title: 'Comes back', goal: 'Undo' });
tool({ mode: 'none', gate, reply: 'Back where it belongs' });
await ask(back);
const whole = o.read(back);
await trash(back);
await until('listed', async () => (await orphans()).length === 1);
await o.page.evaluate(([f, t]) => window.app.vault.create(f, t).then(() => {}), [back, whole]);
await until('running again', async () => (await call('get')).pages.some(p => p.path === back && p.group === 'running'));
assert.deepEqual(await orphans(), []);
assert.equal(o.read(back), whole, 'not marked interrupted');
writeFileSync(gate, '');
await until('answer', () => /Back where it belongs/.test(o.read(back)));
assert.equal((await call('get')).pages.filter(p => p.path === back).length, 1);
assert.ok(!recovered('Back where it belongs'));

step('a run without a page can be stopped');
const lost = await good('createPage', { title: 'Lost', goal: 'Stop me' });
tool({ mode: 'slow' });
await ask(lost);
const lostRun = lastRun();
await trash(lost);
await until('listed', async () => (await orphans()).length === 1);
await call('stopOrphan', (await call('get')).orphans[0].id);
await until('stopped', async () => !alive(lostRun.pid) && !(await orphans()).length);

step('an online run that was not confirmed stopped is never called stopped');
const online = await good('createPage', { title: 'Online', goal: 'Doubt' });
tool({ mode: 'silent' });
await ask(online, 'Which one?', 'perplexity');
await call('stop', online);
await until('doubt', () => /may still be working in the cloud/.test(o.read(online)));
assert.ok(!/You stopped/i.test(o.read(online).replace('You stopped waiting', '')));

step('a blank answer is not an answer');
const blank = await good('createPage', { title: 'Blank', goal: 'Nothing' });
tool({ mode: 'blank' });
await ask(blank);
await until('failed', () => /without an answer/.test(o.read(blank)));
await until('not proof', async () => (await call('get')).providers.find(p => p.id === 'codex').state === 'failed');

step('words taken out of a message do not go out with the next one unseen');
const redacted = await good('createPage', { title: 'Redacted', goal: 'Keep SECRET out' });
tool({ mode: 'none' });
const about = question => ({ path: redacted, provider: 'codex', model: '', question });
await good('send', { ...about('PRIVATE question'), packet: 'ONLY THIS' });
await until('answer', () => /Morning demand/.test(o.read(redacted)));
assert.equal(lastRun().prompt, 'ONLY THIS');
assert.match(o.read(redacted), /this question was not in it/);
await until('idle', async () => !(await call('get')).pages.some(p => p.path === redacted && p.group === 'running'));
const again = await good('preview', about('Next?'));
assert.ok(again.mustShow && !again.text.includes('PRIVATE') && again.text.includes('SECRET'));
const count0 = asked();
assert.equal((await call('send', { ...about('Next?'), packet: again.text })).ok, false);
await good('send', { ...about('Next?'), packet: again.text, seen: true });
await until('sent', () => asked() === count0 + 1);
await until('settled', async () => !(await good('preview', about('Third?'))).mustShow);

step('a run on another computer that ran out of time');
const elsewhere = await good('createPage', { title: 'Elsewhere', goal: 'Wait' });
await o.page.evaluate(([f, until]) => window.app.vault.append(window.app.vault.getAbstractFileByPath(f), `\n### 2026-01-02 03:04 Codex ^t1\n\n> [!question] You asked\n> Old?\n\n> [!todo] Waiting for Codex\n> Run elsewhere, gives up at ${until}\n`), [elsewhere, new Date(Date.now() + 3000).toISOString()]);
await wait(1000);
assert.match(o.read(elsewhere), /Waiting for Codex/);
await until('interrupted', () => /Interrupted/.test(o.read(elsewhere)));

step('stop, a failure, and a broken page');
const other = await good('createPage', { title: 'Trouble', goal: 'Trouble' });
tool({ mode: 'slow' });
await ask(other);
await call('stop', other);
await until('stopped', () => /Stopped/i.test(o.read(other)));
tool({ mode: 'failing' });
await ask(other);
await until('failed', () => /told to fail/.test(o.read(other)));
const file = path.join(o.vault, other);
writeFileSync(file, readFileSync(file, 'utf8').replace(/^## /gm, '## x'));
await wait(1500);
const broken = readFileSync(file, 'utf8');
tool({ mode: 'decide' });
await ask(other);
await until('appended', () => (o.read(other).match(/hosted calendar is the quickest/g) ?? []).length === 1);
assert.ok(o.read(other).startsWith(broken.trimEnd()), 'nothing above the added turn changed');

step('the sample');
const sample = await good('createSample');
assert.match(o.read(sample), /sample/i);

step('a waiting turn whose heading was edited by hand never makes the page grow');
const edited = await good('createPage', { title: 'Edited heading', goal: 'Stay small' });
const stale = `${o.read(edited).trimEnd()}\n\n### 2026-01-02 03:04  Codex ^t1\n\n> [!question] You asked\n> Which one?\n\n> [!todo] Waiting for Codex\n> Run elsewhere, gives up at 2026-01-02T03:14:00.000Z\n`;
writeFileSync(path.join(o.vault, edited), stale);
await wait(4000);
assert.equal(o.read(edited).match(/^### /gm).length, 1);

step('the plugin changes a page by itself only so many times');
const many = await good('createPage', { title: 'Many waiting', goal: 'Stay small' });
const turns = Array.from({ length: 14 }, (_, i) => `### 2026-01-02 03:${10 + i} Codex ^t${i + 1}\n\n> [!question] You asked\n> Number ${i}\n\n> [!todo] Waiting for Codex\n> Run elsewhere, gives up at 2026-01-02T03:14:00.000Z\n`);
writeFileSync(path.join(o.vault, many), `${o.read(many).trimEnd()}\n\n${turns.join('\n')}`);
await wait(5000);
assert.deepEqual([o.read(many).match(/^### /gm).length, o.read(many).match(/Interrupted/g).length], [14, 10]);

step('an answer the page cannot take is kept, with the real reason');
const refused = await good('createPage', { title: 'Not a page now', goal: 'Refuse' });
tool({ mode: 'none', gate });
await ask(refused);
writeFileSync(path.join(o.vault, refused), o.read(refused).replace('crosscheck: 1\n', ''));
await wait(1500);
const mine = o.read(refused);
writeFileSync(gate, '');
const kept = () => readdirSync(path.join(o.vault, 'Crosscheck')).map(n => o.read(`Crosscheck/${n}`)).find(t => t.includes('This answer could not be added to [[Not a page now]]'));
await until('the answer is kept', kept);
assert.match(kept(), /Crosscheck property[\s\S]*Morning demand/);
assert.equal(o.read(refused), mine);

step('turning the plugin off during the sign-in check sends nothing');
const off = await good('createPage', { title: 'Turned off', goal: 'Quiet' });
tool({ mode: 'none', signInMs: 1500 });
const sent = asked();
const early = { path: off, provider: 'codex', model: '', question: 'Too late?' };
await good('send', { ...early, packet: (await good('preview', early)).text });
await until('sign-in check', () => existsSync(`${log}.sign-in`));
await o.page.evaluate(() => window.app.plugins.disablePlugin('crosscheck'));
await wait(2500);
assert.equal(asked(), sent);
await o.page.evaluate(() => window.app.plugins.enablePlugin('crosscheck'));
await until('interrupted', () => /Interrupted/.test(o.read(off)));

step('a crash during a run');
const crashed = await good('createPage', { title: 'Crashed', goal: 'Crash me' });
tool({ mode: 'slow' });
await ask(crashed);
await wait(1500);
const { pid } = JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1)), count = asked();
assert.deepEqual(o.errors, []);
await o.close({ kill: true, keep: true });
o = await open({ vault: o.vault, env });
await until('interrupted', () => /Interrupted/.test(o.read(crashed)));
await until('the old tool is stopped', () => { try { process.kill(pid, 0); return / Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; } });
assert.equal(asked(), count, 'nothing was sent again');
await wait(500);
console.log(o.read(page)); console.log(o.read(crashed));
assert.deepEqual(o.errors, []);
await o.close();
rmSync(box, { recursive: true, force: true });
console.log('ok');

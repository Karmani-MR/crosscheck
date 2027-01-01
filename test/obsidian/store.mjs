// The store in a real Obsidian with a stand-in tool: what happens to the user's
// notes when they type, rename, delete, stop or crash while an answer is on its way.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fakeServer } from '../fixtures/fake-server.mjs';
import { manifest, open, root, wait } from './harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'store-test-'));
const script = path.join(box, 'script.json'), gate = path.join(box, 'gate'), log = path.join(box, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log };
const tool = (value) => { rmSync(gate, { force: true }); writeFileSync(script, JSON.stringify(value)); };
// The last line can still be on its way into the file.
const asked = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').length - 1 : 0;

let o = await open({ env });
/** `send` gets who is set at that moment, as from a press. */
const call = (name, ...args) => o.page.evaluate(([id, name, args]) => { const { store } = window.app.plugins.plugins[id]; return store[name](...args, ...name === 'send' ? [store.recipient(args[0])] : []); }, [manifest.id, name, args]);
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
const ended = pid => { try { return / Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; } };
const ANSWERS = 'Crosscheck answers';
const names = file => [...o.read(file).matchAll(/([0-9a-f]{64}\.json) \^t\d+$/gm)].map(m => m[1]);
const answerFile = name => path.join(o.vault, ANSWERS, name);
const turnsOf = file => names(file).filter(n => existsSync(answerFile(n))).map(n => JSON.parse(readFileSync(answerFile(n), 'utf8')));
/** The note and every word in the answer files it points to. */
const full = file => [o.read(file), ...turnsOf(file).flatMap(t => [t.question, t.reply, t.message, ...t.proposals.flatMap(p => [`**Proposed** ${p.kind}: ${p.text}`, p.source])])].join('\n');
/** A question asked on another computer, as the page engine writes it. Returns its line in the note. */
const waitingLine = (id, question, until, { at = '2026-01-02 03:04', save = true } = {}) => {
  const body = JSON.stringify({ version: 2, id, by: 'Codex', at, question, state: 'waiting', run: { device: 'elsewhere', until }, reply: '', proposals: [] });
  const name = `${createHash('sha256').update(body).digest('hex')}.json`;
  if (save) writeFileSync(answerFile(name), body);
  return { name, body, line: `- ${at} · Codex · waiting · ${name} ^${id}` };
};
const state = (file, id) => new RegExp(`· (\\w+) · [0-9a-f]{64}\\.json \\^${id}$`, 'm').exec(o.read(file))?.[1];
const view = file => o.page.evaluate(([id, file]) => new Promise(done => { const off = window.app.plugins.plugins[id].store.watch(file, v => { if (v.status === 'loading') return; done(v); setTimeout(() => off()); }); }), [manifest.id, file]);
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

step('task notes at the top of the vault, and one with empty properties');
writeFileSync(path.join(o.vault, 'Top task.md'), before);
await call('setSettings', { taskFolder: '/' });
await until('it is listed', async () => (await call('get')).tasks.some(t => t.path === 'Top task.md'));
rmSync(path.join(o.vault, 'Top task.md'));
await call('setSettings', { taskFolder: 'Tasks' });
await o.page.evaluate(async () => { await window.app.vault.create('Empty properties.md', '---\n---\nVisit May 18\n\n---\n\nCall Tuesday'); });
const { path: emptied } = await good('startFromNote', 'Empty properties.md');
// The note leaves the divider out, because it would end the goal there. The exact text is what an AI gets.
assert.match(o.read(emptied), /Visit May 18\s+Call Tuesday/);
assert.match((await view(emptied)).page.goal, /^From [^\n]+\n\nVisit May 18\n\n---\n\nCall Tuesday$/);

step('a page that only mentions a task note does not hide the task');
writeFileSync(path.join(o.vault, 'Tasks/Mentioned.md'), before);
const listed = async () => (await call('get')).tasks.some(t => t.path === 'Tasks/Mentioned.md');
await until('the second task is listed', listed);
const mentions = await good('createPage', { title: 'Mentions it', goal: 'See LINK for other work.' });
writeFileSync(path.join(o.vault, mentions), o.read(mentions).replace('LINK', '[[Mentioned]]'));
await until('its link is read', () => o.page.evaluate(from => 'Tasks/Mentioned.md' in (window.app.metadataCache.resolvedLinks[from] ?? {}), mentions));
await wait(500);
assert.ok(await listed());
rmSync(path.join(o.vault, 'Tasks/Mentioned.md'));
await until('it is gone', async () => !await listed());

step("a note's name cannot put code into the page made from it");
for (const markdown of [false, true]) {
  await o.page.evaluate(on => window.app.vault.setConfig('useMarkdownLinks', on), markdown);
  for (const [name, linked] of [["`$= x = ('y')` Ten tools", false], ["<%* x = ('y') %> Ten tools", false], ["&lt;%+ x = ('y') %&gt; Ten tools", false], ['1. My_notes (May), done!', true]]) {
    const file = `${name}${markdown ? ' b' : ''}.md`;
    await o.page.evaluate(async f => { await window.app.vault.create(f, 'Which one?'); }, file);
    const made = (await good('startFromNote', file)).path, from = o.read(made).split('\n').find(l => l.startsWith('From '));
    if (linked) await until('the page links to the note', () => o.page.evaluate(([a, b]) => !!window.app.metadataCache.resolvedLinks[a]?.[b], [made, file]));
    else assert.doesNotMatch(from, /[`$<>&*=[\]]/);
    assert.match(from, linked ? /My_notes/ : /Ten tools/);
  }
}
await o.page.evaluate(() => window.app.vault.setConfig('useMarkdownLinks', false));

step('a full round with two tools');
const page = started.path;
tool({ mode: 'decide' });
await ask(page);
await until('answer', () => /\^p2/.test(o.read(page)));
await good('settle', page, 'p1', { accept: true }, 'Use a hosted booking calendar');
tool({ mode: 'challenge', target: 'd1' });
await ask(page, 'Check this.', 'claude');
await until('challenge', () => /\^p3/.test(o.read(page)));
await until('it needs you', async () => (await call('get')).pages.find(p => p.path === page).reason.includes('1 challenge'));
await good('answerChallenge', page, 'p3', 'reopen', 'The free plan takes no deposits, so no-shows would cost the shop', 'Use a hosted booking calendar');
assert.match(o.read(page), /~~.*~~|reopened/i);
assert.deepEqual(turnsOf(page).map(t => t.state), ['answered', 'answered']);
assert.ok(!o.read(page).includes('hosted calendar is the quickest'), 'the answer itself stays out of the note');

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

step('a test question that cannot even start does not stay on "testing"');
const temporary = await o.page.evaluate(() => { const before = process.env.TMPDIR; process.env.TMPDIR = '/no/such/folder'; return before; });
await call('testProvider', 'codex');
assert.equal((await codex()).state, 'failed');
await o.page.evaluate(before => { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before; }, temporary);
await call('testProvider', 'codex');
assert.equal((await codex()).state, 'answered');

step('a list of models that could not be read once is asked for again');
await call('checkProvider', 'codex');
tool({ mode: 'none', noModels: true });
assert.deepEqual(await call('models', 'codex'), []);
tool({ mode: 'none' });
assert.equal((await call('models', 'codex')).length, 2);

step('sending does not wait for the model list, and uses the ID until a readable name is ready');
const modelChat = await good('createPage', { title: 'Model names', goal: '' });
const selected = { path: modelChat, provider: 'perplexity', model: 'stand_in_large', question: 'Is it ready?' };
const sendSelected = async () => {
  const { text } = await good('preview', selected);
  const id = await good('send', { ...selected, packet: text });
  await until('model answer', () => state(modelChat, id) === 'answered');
  const { args } = JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1));
  assert.equal(args[args.indexOf('--model') + 1], selected.model);
  return turnsOf(modelChat).at(-1).model;
};
const holdModels = async () => {
  tool({ mode: 'none', modelsGate: gate });
  rmSync(gate + '.started', { force: true });
  await call('checkProvider', 'perplexity');
  const list = call('models', 'perplexity');
  await until('model list starts', () => existsSync(gate + '.started'));
  return async () => { writeFileSync(gate, ''); assert.ok((await list).length); };
};
const releaseModels = await holdModels();
const beforeList = asked(), withoutList = sendSelected();
try {
  await until('send while the model list is still blocked', () => asked() > beforeList);
  assert.equal(await withoutList, selected.model);
} finally { await releaseModels(); await withoutList; }
assert.equal(await sendSelected(), 'Stand-in Large');
assert.match(o.read(modelChat), /Perplexity \(Stand-in Large\)/);

step('a failed model list cannot inherit names from a previous program, even if its list arrives late');
const otherTool = path.join(box, 'alternate-tool.mjs');
copyFileSync(path.join(root, 'test/fixtures/fake-tool.mjs'), otherTool);
tool({ mode: 'none', noModels: true });
await call('setProvider', 'perplexity', { file: otherTool });
assert.deepEqual(await call('models', 'perplexity'), []);
assert.equal(await sendSelected(), selected.model);
assert.match(o.read(modelChat).normalize('NFKC'), /Perplexity \(stand_in_large\)/);
await useTool();
const releaseOld = await holdModels();
tool({ mode: 'none', noModels: true });
await call('setProvider', 'perplexity', { file: otherTool });
assert.deepEqual(await call('models', 'perplexity'), []);
await releaseOld();
assert.equal(await sendSelected(), selected.model);
await useTool();

step('a tool that says a lot about what it is doing does not redraw the page each time');
const busy = await good('createPage', { title: 'Busy', goal: 'Stay quick' });
tool({ mode: 'none', activity: 20000 });
await o.page.evaluate(id => { const { store } = window.app.plugins.plugins[id], { changed } = store; window.crosscheckDrawn = 0; store.changed = function (...args) { window.crosscheckDrawn++; return changed.apply(this, args); }; }, manifest.id);
await ask(busy);
await until('answer', () => state(busy, 't1') === 'answered');
await o.page.evaluate(id => { delete window.app.plugins.plugins[id].store.changed; }, manifest.id);
const drawn = await o.page.evaluate(() => window.crosscheckDrawn);
assert.ok(drawn < 100, `drawn ${drawn} times`);

step('an added program and an added server answer in one chat, next to a built-in tool');
const program = path.join(root, 'test/fixtures/fake-program.mjs'), server = await fakeServer();
const ai = async id => (await call('get')).providers.find(p => p.id === id);
const mineId = await good('saveOwn', { kind: 'program', name: 'Mine', file: program, args: ['ask', '--model', '{model}'] }, 'first');
const localId = await good('saveOwn', { kind: 'server', name: 'Local', url: server.url }, 'stand-in:small');
for (const [setup, why] of [
  [{ kind: 'server', name: 'mine', url: server.url }, /already an AI/], [{ kind: 'server', name: 'Codex', url: server.url }, /already an AI/],
  [{ kind: 'server', name: 'Far', url: 'https://example.com/v1' }, /on this computer/], [{ kind: 'program', name: 'Gone', file: '/no/such/file', args: [] }, /No program/],
]) { const refused = await call('saveOwn', setup, ''); assert.equal(refused.ok, false); assert.match(refused.message, why); }
await until('both are found', async () => (await ai(mineId)).state === 'unknown' && (await ai(localId)).state === 'unknown');
assert.deepEqual((await call('models', localId)).map(m => m.id), ['stand-in:small', 'stand-in/large']);
const mixed = await good('createPage', { title: 'Mixed', goal: 'Hear them all' });
const next = async (provider, model, question) => {
  const input = { path: mixed, provider, model, question };
  const turn = await good('send', { ...input, packet: (await good('preview', input)).text, seen: true });
  await until('answer', () => state(mixed, turn) === 'answered');
  return turn;
};
await next(mineId, 'typed-by-hand', 'What is quickest?');
assert.deepEqual(JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1)).args, ['--model', 'typed-by-hand']);
await o.page.evaluate(([id, mine]) => { window.app.plugins.plugins[id].store.setProvider(mine, { model: 'typed-by-hand' }); }, [manifest.id, mineId]);
assert.ok((await call('models', mineId)).some(m => m.id === 'typed-by-hand'), 'a typed name is offered again');
await good('settle', mixed, 'p1', { accept: true }, 'Use a hosted booking calendar');
server.next = `I doubt it.\n\n\`\`\`crosscheck\n${JSON.stringify({ proposals: [{ kind: 'challenge', target: 'd1', text: 'It takes no deposits', source: null, restsOn: [] }] })}\n\`\`\``;
await next(localId, 'stand-in:small', 'Check D1.');
assert.match(server.asked.at(-1).messages[0].content, /Check D1\./);
tool({ mode: 'none' });
await next('codex', '', 'And you?');
const mixedPage = (await view(mixed)).page;
assert.deepEqual(mixedPage.turns.map(t => [t.by, t.state]), [['Mine (added)', 'answered'], ['Local (added)', 'answered'], ['Codex', 'answered']]);
assert.equal(mixedPage.decisions[0].state, 'challenged', 'an added AI can challenge a decision');
assert.equal((await ai(mineId)).state, 'answered');

step('an answer without a stated length says so when a window closed while it arrived');
const pieces = await fakeServer(), body = JSON.stringify({ choices: [{ message: { content: 'All of it, twice.' }, finish_reason: 'stop' }] });
const piecesId = await good('saveOwn', { kind: 'server', name: 'Pieces', url: pieces.url }, 'stand-in:small');
const popout = open => o.page.evaluate(async open => { if (open) window.testLeaf = window.app.workspace.openPopoutLeaf(); else window.testLeaf.detach(); await new Promise(done => setTimeout(done, 1000)); }, open);
for (const [name, headers, during, marked] of [
  ['closed', {}, () => popout(false), true],
  ['opened and closed', {}, async () => { await popout(true); await popout(false); }, true],
  ['only open', {}, () => popout(true), false],
  ['length stated', { 'content-length': body.length }, () => popout(false), false],
  ['closed just before', {}, undefined, true],
  ['closed long before', {}, undefined, false],
]) {
  if (name.startsWith('closed')) await popout(true);
  let finish;
  pieces.next = response => {
    const first = () => { response.writeHead(200, headers); response.write(body.slice(0, 40)); };
    if (during) first();
    finish = () => { if (!during) first(); response.end(body.slice(40)); };
  };
  const chat = await good('createPage', { title: `Window ${name}`, goal: '' }), input = { path: chat, provider: piecesId, model: 'stand-in:small', question: 'All?' };
  const turn = await good('send', { ...input, packet: (await good('preview', input)).text, seen: true });
  await until('the question is there', () => finish);
  await wait(300);
  if (during) await during();
  else { await popout(false); if (name === 'closed long before') await wait(2500); }
  finish();
  await until('answer', () => state(chat, turn) === 'answered');
  const { reply } = turnsOf(chat)[0];
  assert.match(reply, /^All of it, twice\./);
  assert.equal(reply.includes('**Comment** This answer may be missing text, because an Obsidian window closed'), marked, `${name}: ${reply}`);
}
await pieces.close();
await good('removeOwn', piecesId);

step('what an added AI runs is kept out of the vault, and it cannot be taken away while it answers');
const vaultText = () => readdirSync(o.vault, { recursive: true, withFileTypes: true }).filter(f => f.isFile() && /\.(json|md)$/.test(f.name)).map(f => readFileSync(path.join(f.parentPath, f.name), 'utf8')).join('\n');
assert.ok(!vaultText().includes('fake-program') && !vaultText().includes(String(server.port)) && !vaultText().includes(mineId));
server.next = () => {};
const input = { path: mixed, provider: localId, model: 'stand-in:small', question: 'Still there?' };
await good('send', { ...input, packet: (await good('preview', input)).text, seen: true });
await until('the server is asked', () => server.asked.length === 2);
for (const result of [await call('removeOwn', localId), await call('saveOwn', { kind: 'server', name: 'Local', url: server.url }, '', localId)]) { assert.equal(result.ok, false); assert.match(result.message, /still answering/); }
await call('stop', mixed);
await until('stopped', () => state(mixed, 't4') === 'stopped');

step('a chat keeps the name of an AI that was removed, and goes on with another');
// The note says so a moment before the run itself is over.
await until('it can be removed', async () => (await call('removeOwn', localId)).ok);
assert.equal(await ai(localId), undefined);
assert.equal((await view(mixed)).page.turns[1].by, 'Local (added)');
assert.equal((await call('preview', input)).ok, false);
await next(mineId, 'first', 'Go on?');
await server.close();

step('a service online is contacted only on a press, and its key stays out of everything saved or shown');
const KEY = 'stand-in-key-0123456789', pem = name => path.join(box, name);
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', pem('key.pem'), '-out', pem('cert.pem')], { stdio: 'ignore' });
const far = await fakeServer({ tls: { key: readFileSync(pem('key.pem')), cert: readFileSync(pem('cert.pem')) } }), farUrl = far.url.replace('127.0.0.1', 'localhost');
const setup = { kind: 'online', name: 'Far', url: farUrl, key: { secret: 'made-up' } };
// This system has no encrypted storage, so a key in Obsidian is refused before anything is saved.
const unsafe = await call('saveOwn', setup, '');
assert.equal(unsafe.ok, false);
assert.match(unsafe.message, /cannot keep a key safely/);
// The stand-in's certificate is trusted, and a stand-in for the storage has a made-up key. The rest is the plugin's own.
await o.page.evaluate(([ca, key]) => {
  const https = window.require('https'), real = https.request;
  https.request = (url, options, ...rest) => real(url, { ...options, ca }, ...rest);
  window.keysRead = 0;
  Object.defineProperty(window.app, 'secretStorage', { configurable: true, value: { isEncryptionAvailable: () => true, getSecret: name => { window.keysRead++; return name === 'made-up' ? key : null; } } });
}, [readFileSync(pem('cert.pem'), 'utf8'), KEY]);
const farId = await good('saveOwn', setup, 'stand-in:small');
await until('it is listed', async () => (await ai(farId)).state === 'unknown');
assert.match((await ai(farId)).message, /Not contacted yet/);
await call('models', farId);
await wait(500);
assert.deepEqual([far.seen, await o.page.evaluate(() => window.keysRead)], [[], 0], 'saving and choosing contact nobody and read no key');
await call('checkProvider', farId);
assert.deepEqual([far.seen, far.keys], [['GET /v1/models'], [`Bearer ${KEY}`]]);
assert.deepEqual((await call('models', farId)).map(m => m.id), ['stand-in:small', 'stand-in/large']);
far.next = `The key is ${KEY}.`;
const farTurn = await next(farId, 'stand-in:small', 'And from far away?');
assert.match(JSON.stringify((await view(mixed)).page.turns.find(t => t.id === farTurn)), /The key is \[hidden\]/);
far.next = (response, reply) => reply(response, 401, { error: { message: `Bad key ${KEY}` } });
const denied = { path: mixed, provider: farId, model: 'stand-in:small', question: 'Again?' };
const deniedTurn = await good('send', { ...denied, packet: (await good('preview', denied)).text, seen: true });
await until('refused', () => state(mixed, deniedTurn) === 'failed');
assert.match((await ai(farId)).message, /did not accept the key/);
const asksSoFar = far.seen.length;
far.next = () => {};
const halted = await good('send', { ...denied, packet: (await good('preview', denied)).text, seen: true });
await until('it is asked', () => far.seen.length === asksSoFar + 1);
await call('stop', mixed);
await until('stopped', () => state(mixed, halted) === 'stopped');
await wait(500);
assert.equal(far.seen.length, asksSoFar + 1, 'stopping does not contact it again');
const kept = await o.page.evaluate(() => JSON.stringify({ ...localStorage }) + document.documentElement.outerHTML);
assert.ok(kept.includes('made-up') && !kept.includes(KEY) && !vaultText().includes(KEY) && !vaultText().includes('made-up'));
await o.page.evaluate(() => { delete window.app.secretStorage; });
await good('removeOwn', farId);
await far.close();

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
  assert.equal(text.match(/\^t\d+$/gm)?.length, 1);
}
assert.match(full(typed), /hosted calendar is the quickest/);
await o.shot('store-typed');

step('Obsidian saves what is being typed over an answer that was written a moment before: the answer goes back');
const over = await good('createPage', { title: 'Saved over', goal: 'Start here' });
tool({ mode: 'decide', gate });
await ask(over);
await o.page.evaluate(async file => {
  const { vault, workspace } = window.app, { modify, process } = vault;
  await workspace.getLeaf('tab').openFile(vault.getAbstractFileByPath(file), { state: { mode: 'source' } });
  const { editor } = workspace.activeEditor;
  editor.focus();
  editor.setCursor(editor.getValue().split('\n').indexOf('Start here'), 10);
  // The answer waits until Obsidian begins its own save, and is written just before it. This also happens by itself, within a few milliseconds.
  let go, written, begins = new Promise(done => { go = done; });
  vault.process = async (...args) => {
    vault.process = process;
    let done;
    written = new Promise(yes => { done = yes; });
    await begins;
    try { return await process.apply(vault, args); } finally { done(); }
  };
  vault.modify = async (...args) => {
    if (written) { vault.modify = modify; go(); await written; window.testSavedOver = args[1].includes('· waiting ·'); }
    return modify.apply(vault, args);
  };
}, over);
writeFileSync(gate, '');
await o.page.keyboard.type(' AND MY OWN WORDS WHILE IT ARRIVED', { delay: 90 });
await until('the older text was saved', () => o.page.evaluate(() => window.testSavedOver));
await wait(3500);
const overEditor = await o.page.evaluate(() => window.app.workspace.activeEditor.editor.getValue());
for (const text of [o.read(over), overEditor]) {
  assert.match(text, /Start here AND MY OWN WORDS WHILE IT ARRIVED/);
  assert.match(text, /· answered · .* \^t1$/m);
  assert.match(text, /\^p1/);
}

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
const recovered = title => readdirSync(path.join(o.vault, 'Crosscheck')).filter(n => n.startsWith('Answer from')).map(n => full(`Crosscheck/${n}`)).find(t => t.includes(title));
await until('saved elsewhere', () => recovered('called "Deleted"'));
assert.match(recovered('called "Deleted"'), /What is quickest\?[\s\S]*hosted calendar is the quickest[\s\S]*Proposed/);
assert.ok(!existsSync(path.join(o.vault, gone)));

const alive = pid => { try { process.kill(pid, 0); return !/\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
const lastRun = () => JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1));
const trash = file => o.page.evaluate(f => window.app.vault.trash(window.app.vault.getAbstractFileByPath(f), false), file);
const orphans = async () => (await call('get')).orphans.map(r => [r.title, r.stopping]);

step('notes made at the same moment never replace each other');
const twins = await o.page.evaluate(async () => {
  const { store } = window.app.plugins.plugins.crosscheck, { folder } = store.get().settings;
  // The folder is new too, so all three find it missing.
  await store.setSettings({ folder: 'New folder' });
  try { return (await Promise.all(['one', 'two', 'three'].map(goal => store.createPage({ title: 'Twins', goal: `Goal ${goal}` })))).map(r => r.value ?? r.message); }
  finally { await store.setSettings({ folder }); }
});
assert.deepEqual(twins.map(p => /Goal \w+/.exec(o.read(p))[0]), ['Goal one', 'Goal two', 'Goal three']);
const both = [];
for (const n of ['one', 'two']) {
  both.push(await good('createPage', { title: `Both deleted ${n}`, goal: 'Delete me' }));
  tool({ mode: 'none', gate, reply: `Reply number ${n}` });
  await ask(both.at(-1));
}
for (const file of both) await trash(file);
writeFileSync(gate, '');
for (const n of ['one', 'two']) await until(`the answer for ${n} is kept`, () => new RegExp(`Reply number ${n}`).test(recovered(`called "Both deleted ${n}"`) ?? ''));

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

step('other work put into the same file never gets the answer');
const swapped = await good('createPage', { title: 'Swapped', goal: 'The first work' });
const unrelated = o.read(await good('createPage', { title: 'Unrelated', goal: 'Different work' }));
const put = (f, t) => o.page.evaluate(([f, t]) => window.app.vault.modify(window.app.vault.getAbstractFileByPath(f), t), [f, t]);
tool({ mode: 'none', gate, reply: 'Only for the swapped page' });
await ask(swapped);
const waiting = o.read(swapped);
await put(swapped, unrelated);
await until('listed', async () => (await orphans()).length === 1);
assert.notEqual((await call('get')).pages.find(p => p.path === swapped).group, 'running', 'the other work is not shown as waiting');
await put(swapped, waiting);
await until('back on its page', async () => !(await orphans()).length && (await call('get')).pages.find(p => p.path === swapped).group === 'running');
assert.equal(o.read(swapped), waiting, 'not marked interrupted');
await put(swapped, unrelated);
await until('listed again', async () => (await orphans()).length === 1);
writeFileSync(gate, '');
await until('kept apart', () => recovered('Only for the swapped page'));
assert.match(recovered('Only for the swapped page'), /\[\[Swapped\]\][\s\S]*Its question is no longer waiting there/);
assert.equal(o.read(swapped), unrelated);
await until('no longer listed', async () => !(await orphans()).length);

step('other work put into the file at the last moment never gets the answer');
tool({ mode: 'none', gate, reply: 'Just too late' });
await put(swapped, waiting.replace(/\n- [^\n]*\^t1[\s\S]*$/, '\n'));
await ask(swapped);
await o.page.evaluate(([f, t]) => {
  // Replaced on disk in the same moment the answer is saved, before Obsidian has reported any change.
  const { vault } = window.app, { process } = vault;
  vault.process = async (file, act) => { if (file.path !== f) return process.call(vault, file, act); vault.process = process; await vault.adapter.write(f, t); return process.call(vault, file, act); };
}, [swapped, unrelated]);
writeFileSync(gate, '');
await until('kept apart', () => recovered('Just too late'));
assert.equal(o.read(swapped), unrelated);

step('what an answer says about its page is kept without the page');
const cut = await good('createPage', { title: 'Cut out', goal: 'Lose the question' });
tool({ mode: 'decide' });
await ask(cut);
await until('answer', () => /\^p2/.test(o.read(cut)));
await good('settle', cut, 'p1', { accept: true }, 'Use a hosted booking calendar');
await good('settle', cut, 'p2', { accept: true }, 'Does the calendar take deposits?');
const shorter = o.read(cut).replace(/\n- [^\n]*\^t2[\s\S]*$/, '\n');
const d1 = 'd1 "Use a hosted booking calendar"';
// An answer has at most two proposals.
for (const [reply, proposals, found] of [
  ['About a decision', [
    { kind: 'challenge', target: 'd1', text: 'It takes no deposits', source: 'https://example.com/plans', restsOn: [] },
    { kind: 'next', target: null, text: 'Compare the plans', source: null, restsOn: ['d1'] },
  ], [`Challenge to ${d1}: It takes no deposits (source given by the model, not checked: https://example.com/plans)`, '**Proposed** next: Compare the plans', `"Compare the plans" rests on ${d1}`]],
  ['About a question', [{ kind: 'close', target: 'q1', text: 'Only on the paid plan', source: null, restsOn: [] }],
    ['Answer to q1 "Does the calendar take deposits?": Only on the paid plan']],
]) {
  tool({ mode: 'none', gate, reply, proposals });
  await ask(cut, 'Does it hold?');
  // The question deleted by hand, with its heading.
  await put(cut, shorter);
  await until('listed', async () => (await orphans()).length === 1);
  writeFileSync(gate, '');
  await until('kept', () => recovered(reply));
  for (const words of ['[[Cut out]]', 'Does it hold?', ...found]) assert.ok(recovered(reply).includes(words), `${words}\n${recovered(reply)}`);
  assert.equal(o.read(cut), shorter);
  await until('no longer listed', async () => !(await orphans()).length);
}
// The longest question and answer still fit when the decision they speak of is very long too.
const wordy = shorter.replace('Use a hosted booking calendar', '\u754c'.repeat(300000)), longest = '\u672c'.repeat(520000);
await put(cut, wordy);
tool({ mode: 'none', gate, reply: longest, proposals: [
  { kind: 'challenge', target: 'd1', text: 'Too long to quote', source: null, restsOn: [] },
  { kind: 'next', target: null, text: 'Shorten it', source: null, restsOn: ['d1'] },
] });
await ask(cut, 'Q'.repeat(999000));
await put(cut, wordy);
await until('listed', async () => (await orphans()).length === 1);
writeFileSync(gate, '');
await until('kept', () => recovered('Challenge to d1 "\u754c'));
assert.ok(recovered('Challenge to d1 "\u754c').includes(longest));
assert.match(recovered('Challenge to d1 "\u754c'), /Challenge to d1 "\u754c{300}" \(shortened\): Too long to quote/);

step('a click never settles something the user did not see');
const unseen = await good('createPage', { title: 'Unseen', goal: 'Look first' });
tool({ mode: 'decide' });
await ask(unseen);
await until('answer', () => /\^p2/.test(o.read(unseen)));
await good('settle', unseen, 'p1', { accept: true }, 'Use a hosted booking calendar');
tool({ mode: 'challenge', target: 'd1' });
await ask(unseen);
await until('challenge', () => /\^p3/.test(o.read(unseen)));
// The same challenge, but the decision it is about says something else by now.
const reworded = o.read(unseen), objection = 'The free plan takes no deposits, so no-shows would cost the shop';
await put(unseen, reworded.replace('Use a hosted booking calendar', 'Take bookings by phone'));
for (const choice of ['keep', 'reopen']) {
  assert.deepEqual(await call('answerChallenge', unseen, 'p3', choice, objection, 'Use a hosted booking calendar'), { ok: false, message: 'This changed in the note just now. Look at it again.' });
}
assert.equal(o.read(unseen), reworded.replace('Use a hosted booking calendar', 'Take bookings by phone'));
await put(unseen, reworded);
let swap = o.read(unseen).replaceAll('Use a hosted booking calendar', 'Close the shop');
for (const name of names(unseen)) {
  const body = readFileSync(answerFile(name), 'utf8').replaceAll('Does the calendar take deposits', 'Who gets the money').replaceAll('The free plan takes no deposits', 'It would be a mistake');
  const other = `${createHash('sha256').update(body).digest('hex')}.json`;
  writeFileSync(answerFile(other), body);
  swap = swap.replace(name, other);
}
await wait(1000);
await put(unseen, swap);
for (const args of [['settle', unseen, 'p2', { accept: true, text: 'My own words' }, 'Does the calendar take deposits?'], ['settle', unseen, 'p2', { accept: false }, 'Does the calendar take deposits?'],
  ['answerChallenge', unseen, 'p3', 'keep', 'The free plan takes no deposits, so no-shows would cost the shop'], ['stillHolds', unseen, 'd1', 'Use a hosted booking calendar']]) {
  assert.deepEqual(await call(...args), { ok: false, message: 'This changed in the note just now. Look at it again.' });
}
assert.equal(o.read(unseen), swap);
await good('settle', unseen, 'p2', { accept: true, text: 'My own words' }, 'Who gets the money?');
assert.match(o.read(unseen), /My own words/);

step('an edit that had to wait does not land in a note that took the place of the page');
const overtaken = await good('createPage', { title: 'Swapped', goal: 'Mine' });
tool({ mode: 'decide' });
await ask(overtaken);
await until('proposed', () => /\^p1/.test(o.read(overtaken)));
await until('idle', async () => !(await call('get')).pages.some(p => p.path === overtaken && p.group === 'running'));
const copy = o.read(overtaken);
await o.page.evaluate(path => {
  const { vault } = window.app, { process } = vault;
  vault.process = async (file, act) => {
    vault.process = process;
    const text = await vault.read(file);
    await vault.delete(file);
    await vault.create(path, text);
    return vault.process(file, act);
  };
}, overtaken);
assert.equal((await call('settle', overtaken, 'p1', { accept: true }, 'Use a hosted booking calendar')).ok, false);
assert.equal(o.read(overtaken), copy);

step('a reply that cannot be saved anywhere is not lost in silence');
tool({ mode: 'none', gate, reply: 'Nowhere to go' });
await ask(cut, 'And now?');
await put(cut, shorter);
await until('listed', async () => (await orphans()).length === 1);
await o.page.evaluate(() => { const { vault } = window.app, { create } = vault; vault.create = async () => { vault.create = create; throw new Error('The disk is full.'); }; });
// Obsidian shows a notice in the window in use. Closing that one must not take the news away.
const settings = await o.openSettings();
writeFileSync(gate, '');
const lostNews = page => page.locator('.notice', { hasText: 'could not be saved. The disk is full.' });
await lostNews(settings).waitFor();
await o.closeSettings();
await lostNews(o.page).waitFor();
await until('no longer listed', async () => !(await orphans()).length);

step('an answer that had arrived is kept when its run is stopped or fails');
for (const mode of ['hang', 'fails late']) for (const provider of ['codex', 'claude', 'perplexity']) {
  const cut = await good('createPage', { title: `Cut off ${provider} ${mode}`, goal: 'Stop me' });
  tool({ mode });
  await ask(cut, undefined, provider);
  if (mode === 'hang') {
    await wait(1000);
    await call('stop', cut);
  }
  // The note is read straight off the disk and can be caught half written, which shows no turn. That is not an end.
  await until('ended', async () => ![undefined, 'waiting'].includes(turnsOf(cut)[0]?.state));
  const [turn] = turnsOf(cut);
  assert.notEqual(turn.state, 'answered');
  assert.match(turn.reply, /^A hosted calendar is the quickest[^]*Decision: Use a hosted booking calendar\n\nQuestion: Does the calendar take deposits\?$/);
}

step('a run whose question was replaced can be stopped');
const taken = await good('createPage', { title: 'Taken over', goal: 'Stop me' });
tool({ mode: 'slow' });
await ask(taken);
const takenRun = lastRun();
await put(taken, unrelated);
await until('listed', async () => (await orphans()).length === 1);
await call('stop', taken);
await until('stopped', async () => !alive(takenRun.pid) && !(await orphans()).length);
assert.equal(o.read(taken), unrelated);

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
await until('answer', () => /Back where it belongs/.test(full(back)));
assert.equal((await call('get')).pages.filter(p => p.path === back).length, 1);
assert.ok(!recovered('Back where it belongs'));

step('a run without a page is gone from the list when it ends, also when the tool was changed meanwhile');
const unlisted = await good('createPage', { title: 'Unlisted', goal: 'Leave the list' });
tool({ mode: 'blank', gate });
await ask(unlisted);
await trash(unlisted);
await until('listed', async () => (await orphans()).length === 1);
await call('setProvider', 'codex', { file: moved });
await until('the new path is checked', async () => (await codex()).state !== 'checking');
writeFileSync(gate, '');
await until('not listed', async () => !(await orphans()).length);
await useTool();

step('a page that is renamed to something else than a note leaves the list');
const turned = await good('createPage', { title: 'Turned', goal: 'Not a note' });
await until('listed', async () => (await call('get')).pages.some(p => p.title === 'Turned'));
await o.page.evaluate(async f => { await window.app.vault.rename(window.app.vault.getAbstractFileByPath(f), f.replace(/md$/, 'txt')); }, turned);
await until('not listed', async () => !(await call('get')).pages.some(p => p.title === 'Turned'));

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
await until('doubt', () => /may still be working in the cloud/.test(full(online)));
assert.ok(state(online, 't1') === 'failed' && !/You stopped/i.test(full(online).replace('You stopped waiting', '')));

step('a blank answer is not an answer');
const blank = await good('createPage', { title: 'Blank', goal: 'Nothing' });
tool({ mode: 'blank' });
await ask(blank);
await until('failed', () => /without an answer/.test(full(blank)));
await until('not proof', async () => (await codex()).state === 'failed');

step('nor is it when its page is gone, or when it was the test question');
const works = async () => { tool({ mode: 'none' }); await call('testProvider', 'codex'); assert.equal((await codex()).state, 'answered'); };
await works();
tool({ mode: 'blank', gate });
await ask(blank, 'Still nothing?');
await o.page.evaluate(f => window.app.vault.trash(window.app.vault.getAbstractFileByPath(f), false), blank);
await until('listed', async () => (await orphans()).length === 1);
writeFileSync(gate, '');
await until('not listed', async () => !(await orphans()).length);
await until('not proof', async () => (await codex()).state === 'failed');
await works();
tool({ mode: 'blank' });
await call('testProvider', 'codex');
assert.deepEqual([(await codex()).state, (await codex()).message], ['failed', 'Codex finished without an answer.']);

step('words taken out of a message do not go out with the next one unseen');
const redacted = await good('createPage', { title: 'Redacted', goal: 'Keep SECRET out' });
tool({ mode: 'none' });
const about = (question, path = redacted) => ({ path, provider: 'codex', model: '', question });
await good('send', { ...about('PRIVATE question'), packet: 'ONLY THIS' });
await until('answer', () => /Morning demand/.test(full(redacted)));
assert.equal(lastRun().prompt, 'ONLY THIS');
assert.match(full(redacted), /this question was not in it/);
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
await o.page.evaluate(([f, line]) => window.app.vault.append(window.app.vault.getAbstractFileByPath(f), `\n${line}\n`), [elsewhere, waitingLine('t1', 'Old?', new Date(Date.now() + 3000).toISOString()).line]);
await wait(1000);
assert.equal(state(elsewhere, 't1'), 'waiting');
await until('interrupted', () => state(elsewhere, 't1') === 'interrupted');
assert.match(full(elsewhere), /Old\?/);
const timers = () => o.page.evaluate(id => window.app.plugins.plugins[id].store.wakes.size, manifest.id), idle = await timers();
await o.page.evaluate(([f, line]) => window.app.vault.append(window.app.vault.getAbstractFileByPath(f), `\n${line}\n`), [elsewhere, waitingLine('t2', 'Later?', new Date(Date.now() + 300000).toISOString()).line]);
await until('it waits for the other computer', async () => await timers() === idle + 1);
await o.page.evaluate(f => window.app.vault.delete(window.app.vault.getAbstractFileByPath(f)), elsewhere);
await until('a deleted page leaves no timer', async () => await timers() === idle);

step('stop, a failure, and a broken page');
const other = await good('createPage', { title: 'Trouble', goal: 'Trouble' });
tool({ mode: 'slow' });
await ask(other);
await call('stop', other);
await until('stopped', () => state(other, 't1') === 'stopped');
tool({ mode: 'failing' });
await ask(other);
await until('failed', () => /told to fail/.test(full(other)));
const file = path.join(o.vault, other);
writeFileSync(file, readFileSync(file, 'utf8').replace(/^## /gm, '## x'));
await wait(1500);
const broken = readFileSync(file, 'utf8');
const tries = asked();
for (const result of [await call('preview', about('Next?', other)), await call('send', { ...about('Next?', other), packet: 'Next?', seen: true }), await call('pasteChat', other, { from: 'Shop', chat: 'Hello' })]) {
  assert.equal(result.ok, false);
  assert.match(result.message, /heading/);
}
await wait(1000);
assert.deepEqual([asked(), o.read(other)], [tries, broken], 'nothing was sent or written');

step('an answer for a note that cannot be read any more goes to a note of its own');
const opened = await good('createPage', { title: 'Left open', goal: 'Mine' });
tool({ mode: 'decide', gate });
await ask(opened);
const leftOpen = o.read(opened).replace('## Decided', '```\nmy own remark\n\n## Decided');
writeFileSync(path.join(o.vault, opened), leftOpen);
await wait(1500);
writeFileSync(gate, '');
const apart = title => readdirSync(path.join(o.vault, 'Crosscheck')).filter(n => n.startsWith('Answer from')).map(n => full(`Crosscheck/${n}`)).find(t => t.includes(`[[${title}]]`));
await until('the answer is kept', () => apart('Left open'));
assert.match(apart('Left open'), /hosted calendar is the quickest/);
assert.equal(o.read(opened), leftOpen);

step('a turn whose file was changed is left alone, never sent, and does not block the page');
const about1 = path => ({ path, provider: 'codex', model: '', question: 'Next?' });
const damaged = await good('createPage', { title: 'Damaged', goal: 'Mine' });
const hurtTurn = waitingLine('t1', 'SECRET-WORDS', '2026-01-02T03:14:00.000Z', { at: '2026-01-02 03:05' });
writeFileSync(answerFile(hurtTurn.name), hurtTurn.body.replace('SECRET', 'secret'));
const hurt = `${o.read(damaged).trimEnd()}\n\n${hurtTurn.line}\n`;
writeFileSync(path.join(o.vault, damaged), hurt);
await wait(3000);
assert.equal(o.read(damaged), hurt);
const row = file => call('get').then(s => s.pages.find(p => p.path === file));
assert.deepEqual([(await row(damaged)).group, (await row(damaged)).reason], ['needs-you', 'Damaged turn']);
const without = await good('preview', about1(damaged));
assert.deepEqual([without.damagedTurns, without.missingTurns, without.mustShow, /SECRET-WORDS/i.test(without.text)], [1, 0, true, false]);
tool({ mode: 'decide' });
await good('send', { ...about1(damaged), packet: without.text, seen: true });
await until('answered', () => /hosted calendar is the quickest/.test(full(damaged)));
assert.ok(o.read(damaged).startsWith(hurt.trimEnd()));

step('a turn whose file is half written, empty, a folder or far too big is damaged, not trusted');
for (const [what, spoil] of [
  ['half written', f => writeFileSync(f, readFileSync(f, 'utf8').slice(0, 60))], ['empty', f => writeFileSync(f, '')],
  ['too big', f => writeFileSync(f, Buffer.alloc(9 * 1024 * 1024, 32))],
]) {
  const spoiled = await good('createPage', { title: `Spoiled ${what}`, goal: 'Mine' });
  tool({ mode: 'decide' });
  await ask(spoiled);
  await until('answer', () => /\^p2/.test(o.read(spoiled)));
  const [name] = names(spoiled), kept = o.read(spoiled), body = readFileSync(answerFile(name), 'utf8');
  spoil(answerFile(name));
  await until(`${what} is noticed`, async () => (await row(spoiled)).reason === 'Damaged turn');
  assert.equal((await call('settle', spoiled, 'p1', { accept: true }, 'Use a hosted booking calendar')).ok, false, what);
  assert.equal(o.read(spoiled), kept);
  writeFileSync(answerFile(name), body);
  await until(`${what} is put right`, async () => (await row(spoiled)).reason === '2 proposals');
  await good('settle', spoiled, 'p1', { accept: true }, 'Use a hosted booking calendar');
}

step('a turn whose file has not arrived says so, and fills in by itself when it comes');
const late = await good('createPage', { title: 'Late', goal: 'Synced' });
tool({ mode: 'decide' });
await ask(late, 'LATE question');
await until('answer', () => /\^p2/.test(o.read(late)));
const [lateName] = names(late), held = path.join(box, lateName), lateText = o.read(late);
renameSync(answerFile(lateName), held);
await until('missing', async () => (await row(late)).reason === 'Answer not on this device yet');
let seen = await view(late);
assert.deepEqual([seen.page.turns[0].missing, seen.page.turns[0].damaged ?? false], [true, false]);
const gap = await good('preview', about1(late));
assert.deepEqual([gap.missingTurns, gap.damagedTurns, gap.mustShow, gap.text.includes('LATE')], [1, 0, true, false]);
assert.equal((await call('settle', late, 'p1', { accept: true }, 'Use a hosted booking calendar')).ok, false);
assert.equal(o.read(late), lateText);
// Sync writes a file in pieces. Neither piece may be believed.
const lateBody = readFileSync(held, 'utf8');
writeFileSync(answerFile(lateName), lateBody.slice(0, 100));
await until('half of it', async () => (await row(late)).reason === 'Damaged turn');
writeFileSync(answerFile(lateName), lateBody);
await until('all of it', async () => (await row(late)).reason === '2 proposals');
seen = await view(late);
assert.match(seen.page.turns[0].reply, /hosted calendar is the quickest/);
assert.equal(o.read(late), lateText, 'the note was not touched');

step('files are still found after the page, the folder or the setting moves');
const inApp = (from, to) => o.page.evaluate(([a, b]) => window.app.fileManager.renameFile(window.app.vault.getAbstractFileByPath(a), b), [from, to]);
await inApp(late, 'Late elsewhere.md');
assert.match((await view('Late elsewhere.md')).page.turns[0].reply, /hosted calendar is the quickest/);
await inApp(ANSWERS, 'Old answers');
await until('found in the renamed folder', async () => /hosted calendar/.test((await view('Late elsewhere.md')).page.turns[0].reply));
await call('setSettings', { answers: 'Deep/New answers' });
tool({ mode: 'none', reply: 'In the new folder' });
await ask('Late elsewhere.md', 'Where now?');
await until('answer', () => state('Late elsewhere.md', 't2') === 'answered');
assert.ok(existsSync(path.join(o.vault, 'Deep/New answers', names('Late elsewhere.md')[1])));
await good('settle', 'Late elsewhere.md', 'p1', { accept: true }, 'Use a hosted booking calendar');
assert.deepEqual((await view('Late elsewhere.md')).page.turns.map(t => !!(t.missing || t.damaged)), [false, false]);

step('a hidden chat folder is refused before anything is written');
const { folder: chats } = (await call('get')).settings;
await call('setSettings', { folder: '.hidden/chats' });
const hiddenChat = await call('createPage', { title: 'Nowhere', goal: 'x' });
assert.equal(hiddenChat.ok, false);
assert.match(hiddenChat.message, /hidden folder/);
assert.ok(!existsSync(path.join(o.vault, '.hidden')));
await call('setSettings', { folder: chats });

step('a hidden answers folder is refused, and the question is not lost or sent');
await call('setSettings', { answers: '.hidden/answers' });
const hiddenBefore = o.read('Late elsewhere.md'), hiddenAsked = asked();
const hiddenTry = await call('send', { ...about1('Late elsewhere.md'), packet: (await good('preview', about1('Late elsewhere.md'))).text });
assert.equal(hiddenTry.ok, false);
assert.match(hiddenTry.message, /hidden folder/);
assert.deepEqual([o.read('Late elsewhere.md'), asked()], [hiddenBefore, hiddenAsked]);
assert.ok(!existsSync(path.join(o.vault, '.hidden')));
await inApp('Old answers', ANSWERS);
await call('setSettings', { answers: ANSWERS });

step('a question that is too long to keep, or an empty message, is refused and not sent');
const lengthy = await good('createPage', { title: 'Lengthy', goal: 'Short' }), lengthyBefore = o.read(lengthy), lengthyAsked = asked();
const tooLong = { ...about1(lengthy), question: 'x'.repeat(1000 * 1000) };
assert.match((await call('send', { ...tooLong, packet: (await good('preview', tooLong)).text })).message, /question is too long/);
assert.equal((await call('send', { ...about1(lengthy), packet: '', seen: true })).ok, false);
await wait(500);
assert.deepEqual([o.read(lengthy), asked()], [lengthyBefore, lengthyAsked]);

step('an answer that is saved but cannot go into the note is not lost');
const locked = await good('createPage', { title: 'Locked', goal: 'Mine' });
tool({ mode: 'none', gate, reply: 'Kept beside the locked page' });
await ask(locked);
const lockedText = o.read(locked);
await o.page.evaluate(file => { const { vault } = window.app, { process } = vault; vault.process = async (f, act) => { if (f.path !== file) return process.call(vault, f, act); vault.process = process; throw new Error('The note is locked.'); }; }, locked);
writeFileSync(gate, '');
await until('kept', () => apart('Locked'));
assert.match(apart('Locked'), /The note is locked[\s\S]*Kept beside the locked page/);
await until('the question is no longer waiting', () => state(locked, 't1') === 'interrupted');
assert.equal(names(locked).length, names(locked).length && lockedText.match(/\.json/g).length);

step('a note edited between reading and writing keeps the edit and gets the answer once');
const raced = await good('createPage', { title: 'Raced', goal: 'Mine' });
tool({ mode: 'decide', gate });
await ask(raced);
await o.page.evaluate(file => { const { vault } = window.app, { process } = vault; vault.process = async (f, act) => { if (f.path !== file) return process.call(vault, f, act); vault.process = process; await vault.adapter.write(file, (await vault.adapter.read(file)).replace('Mine', 'Mine, WITH MY WORDS')); return process.call(vault, f, act); }; }, raced);
writeFileSync(gate, '');
await until('answer', () => /\^p2/.test(o.read(raced)));
assert.match(o.read(raced), /Mine, WITH MY WORDS/);
assert.equal(o.read(raced).match(/\^t\d+$/gm).length, 1);
assert.ok(!apart('Raced'));

step('an answer still reaches its page when the file of its question is gone');
const orphaned = await good('createPage', { title: 'Question file gone', goal: 'Mine' });
tool({ mode: 'none', gate, reply: 'Still arrives' });
await ask(orphaned, 'Was this kept?');
rmSync(answerFile(names(orphaned)[0]));
await wait(1000);
writeFileSync(gate, '');
await until('answer', () => state(orphaned, 't1') === 'answered');
assert.match(full(orphaned), /Was this kept\?[\s\S]*Still arrives/);

step('a copy made while the question waits is ended, and never takes the answer');
const copied = await good('createPage', { title: 'Copied', goal: 'Mine' });
tool({ mode: 'none', gate, reply: 'For the first one only' });
await ask(copied);
await o.page.evaluate(file => window.app.vault.copy(window.app.vault.getAbstractFileByPath(file), 'Crosscheck/A copy.md').then(() => {}), copied);
await until('the copy is ended', () => state('Crosscheck/A copy.md', 't1') === 'interrupted');
assert.equal(state(copied, 't1'), 'waiting');
writeFileSync(gate, '');
await until('answer', () => state(copied, 't1') === 'answered');
assert.match(full(copied), /For the first one only/);
assert.ok(!full('Crosscheck/A copy.md').includes('For the first one only'));

step('a broken copy beside a good one does no harm');
mkdirSync(path.join(o.vault, 'AAA'));
writeFileSync(path.join(o.vault, 'AAA', names(copied)[0]), '{"half":');
await wait(1500);
renameSync(answerFile(names(copied)[0]), path.join(o.vault, 'AAA/kept.json'));
await until('only the broken one is left', async () => (await row(copied)).reason === 'Damaged turn');
await inApp('AAA/kept.json', `Tasks/${names(copied)[0]}`);
await until('the good one is found', async () => (await row(copied)).group === 'quiet');

step('two pages can make the answers folder at the same moment');
await call('setSettings', { answers: 'Made twice' });
const pair = await Promise.all(['One < two', 'Two < three'].map(title => good('createPage', { title, goal: 'a = b' })));
for (const [i, file] of pair.entries()) assert.deepEqual([(await view(file)).page.title, (await view(file)).page.goal], [['One < two', 'Two < three'][i], 'a = b']);
assert.equal(readdirSync(path.join(o.vault, 'Made twice')).length, 2);
await call('setSettings', { answers: ANSWERS });

step('an exact title and goal stand until the user edits them in the note');
assert.match(o.read(pair[0]), /# One ＜ two[\s\S]*a ＝ b/);
writeFileSync(path.join(o.vault, pair[0]), o.read(pair[0]).replace('a ＝ b', 'my own goal'));
await until('the edit wins', async () => (await view(pair[0])).page?.goal === 'my own goal');
assert.equal((await view(pair[0])).page.title, 'One < two');
const own = await good('preview', about1(pair[0]));
assert.ok(own.text.includes('One < two') && own.text.includes('my own goal') && !own.text.includes('a = b'));

step('no answer file is ever changed or removed by the plugin');
for (const name of readdirSync(path.join(o.vault, ANSWERS))) {
  assert.equal(`${createHash('sha256').update(readFileSync(answerFile(name))).digest('hex')}.json`, name === hurtTurn.name ? `${createHash('sha256').update(hurtTurn.body.replace('SECRET', 'secret')).digest('hex')}.json` : name);
}

step('the sample');
const sample = await good('createSample');
assert.match(o.read(sample), /sample/i);

step('a waiting line that was edited by hand never makes the page grow');
const edited = await good('createPage', { title: 'Edited line', goal: 'Stay small' });
const stale = `${o.read(edited).trimEnd()}\n\n${waitingLine('t1', 'Which one?', '2026-01-02T03:14:00.000Z').line.replace('Codex', ' Codex')}\n`;
writeFileSync(path.join(o.vault, edited), stale);
await wait(4000);
assert.equal(o.read(edited).match(/\.json/g).length, 1);

step('the plugin changes a page by itself only so many times');
const many = await good('createPage', { title: 'Many waiting', goal: 'Stay small' });
const turns = Array.from({ length: 14 }, (_, i) => waitingLine(`t${i + 1}`, `Number ${i}`, '2026-01-02T03:14:00.000Z', { at: `2026-01-02 03:${10 + i}` }).line);
writeFileSync(path.join(o.vault, many), `${o.read(many).trimEnd()}\n\n${turns.join('\n')}\n`);
const closedOut = () => (o.read(many).match(/· interrupted ·/g) ?? []).length;
await until('ten of them', () => closedOut() === 10);
await wait(3000);
assert.deepEqual([names(many).length, closedOut()], [14, 10]);

step('an answer the page cannot take is kept, with the real reason');
const refused = await good('createPage', { title: 'Not a page now', goal: 'Refuse' });
tool({ mode: 'none', gate });
await ask(refused);
writeFileSync(path.join(o.vault, refused), o.read(refused).replace('crosscheck: 2\n', ''));
await wait(1500);
const mine = o.read(refused);
writeFileSync(gate, '');
await until('the answer is kept', () => apart('Not a page now'));
assert.match(apart('Not a page now'), /Crosscheck property[\s\S]*Morning demand/);
assert.equal(o.read(refused), mine);

step('a new chat needs no name, and an untouched one is used again');
const folder = path.dirname(refused), at = name => `${folder}/${name}.md`;
const twice = await o.page.evaluate(id => { const { store } = window.app.plugins.plugins[id]; return Promise.all([store.newChat(), store.newChat()]).then(all => all.map(r => r.value ?? r.message)); }, manifest.id);
assert.deepEqual(twice, [at('New chat'), at('New chat')]);
assert.equal(await good('newChat'), at('New chat'));
assert.match(o.read(at('New chat')), /^# New chat$/m);

step('its first question names it, and the answer follows it to the new name');
const count2 = asked();
tool({ mode: 'decide', gate });
await ask(at('New chat'), 'Where do twelve kayaks go in winter? The barn is full.');
const winter = at('Where do twelve kayaks go in winter');
assert.ok(!existsSync(path.join(o.vault, at('New chat'))) && existsSync(path.join(o.vault, winter)));
assert.match(o.read(winter), /^# Where do twelve kayaks go in winter\?$/m);
assert.equal(asked(), count2 + 1, 'naming a chat asks no AI');
assert.equal(state(winter, 't1'), 'waiting');
assert.equal((await call('get')).pages.find(p => p.path === winter).title, 'Where do twelve kayaks go in winter?');
writeFileSync(gate, '');
await until('the answer', () => state(winter, 't1') === 'answered');
assert.match(o.read(winter), /\^p1/);
tool({ mode: 'none' });
await ask(winter, 'Something else entirely?');
await until('the second answer', () => state(winter, 't2') === 'answered');
assert.match(o.read(winter), /^# Where do twelve kayaks go in winter\?$/m, 'a later question does not rename it');

step('a taken name, and signs a file name or a note cannot hold');
const reused = await good('newChat');
assert.equal(reused, at('New chat'), 'a used chat is not given again');
await ask(reused, 'Where do twelve kayaks go in winter?');
assert.ok(existsSync(path.join(o.vault, at('Where do twelve kayaks go in winter 2'))));
await ask(await good('newChat'), 'Is a/b: "<b>x</b>" #safe `$= 1`?');
const odd = (await call('get')).pages.find(p => p.title === 'Is a/b: "<b>x</b>" #safe $= 1?');
assert.ok(odd, 'the title reads as it was typed');
assert.doesNotMatch(odd.path.slice(folder.length + 1), /[\\/:*?"<>|#^[\]]/);
assert.doesNotMatch(o.read(odd.path), /<b>/);

step('a chat with a name from the user keeps it');
const write = (file, change) => o.page.evaluate(async ([f, text]) => { await window.app.vault.modify(window.app.vault.getAbstractFileByPath(f), text); }, [file, change(o.read(file))]);
let owned = await good('newChat');
await write(owned, text => text.replace('# New chat', '# My winter plan'));
assert.notEqual(await good('newChat'), owned, 'a titled chat is not empty');
await ask(owned, 'Which barn?');
assert.match(o.read(owned), /^# My winter plan$/m);
owned = (await call('newChat')).value;
await o.page.evaluate(([from, to]) => window.app.fileManager.renameFile(window.app.vault.getAbstractFileByPath(from), to), [owned, at('Barn list')]);
await ask(at('Barn list'), 'Which barn?');
assert.match(o.read(at('Barn list')), /^# New chat$/m);
assert.equal((await call('get')).pages.find(p => p.path === at('Barn list')).title, 'Barn list');

step('a pasted chat names it too, and a question after that does not');
owned = await good('newChat');
await good('pasteChat', owned, { from: 'ChatGPT', chat: 'You said: How long is a paddle?\n\nAbout two metres.' });
const paddle = at('How long is a paddle');
assert.match(o.read(paddle), /^# How long is a paddle\?$/m);
await ask(paddle, 'And a short one?');
assert.ok(existsSync(path.join(o.vault, paddle)));

step('a word taken out of the first message does not come back as the name of the chat');
owned = await good('newChat');
const insolvent = { path: owned, provider: 'codex', model: '', question: 'Is ZEBRAFISH Ltd insolvent?' };
await good('send', { ...insolvent, packet: (await good('preview', insolvent)).text.replaceAll('ZEBRAFISH', '[client]'), seen: true });
await until('its answer', () => state(owned, 't1') === 'answered');
assert.ok(!lastRun().prompt.includes('ZEBRAFISH') && lastRun().prompt.includes('Is [client] Ltd insolvent?'));
assert.match(o.read(owned), /^# New chat$/m);
assert.ok(!(await call('get')).pages.some(p => /ZEBRAFISH/i.test(p.path + p.title)));
for (const [turn, question] of [['t2', 'What should I check next?'], ['t3', 'Anything else?']]) {
  const next = { path: owned, provider: 'codex', model: '', question };
  await good('send', { ...next, packet: (await good('preview', next)).text, seen: true });
  await until('its answer', () => state(owned, turn) === 'answered');
  assert.ok(lastRun().prompt.includes(question) && !lastRun().prompt.includes('ZEBRAFISH'));
}
// An edit elsewhere in the text leaves the question as it was typed.
owned = await good('newChat');
const cheapest = { path: owned, provider: 'codex', model: '', question: 'Which rack is cheapest?' };
await good('send', { ...cheapest, packet: `Be brief.\n\n${(await good('preview', cheapest)).text}`, seen: true });
await until('its answer', () => existsSync(path.join(o.vault, at('Which rack is cheapest'))) && state(at('Which rack is cheapest'), 't1') === 'answered');

step('the question is sent even when the chat cannot be renamed');
owned = await good('newChat');
await o.page.evaluate(() => { const m = window.app.fileManager; window.realRename = m.renameFile; m.renameFile = () => Promise.reject(new Error('no')); });
await ask(owned, 'Do we need a roof rack?');
await o.page.evaluate(() => { window.app.fileManager.renameFile = window.realRename; delete window.realRename; });
await until('its answer', () => state(owned, 't1') === 'answered');
assert.match(o.read(owned), /^# Do we need a roof rack\?$/m);

step('a chat that another note links to keeps its file name');
owned = await good('newChat');
await o.page.evaluate(async ([to]) => { await window.app.vault.create('Links here.md', `[[${to}]]`); }, [path.basename(owned, '.md')]);
await until('the link is known', () => o.page.evaluate(to => !!window.app.metadataCache.resolvedLinks['Links here.md']?.[to], owned));
await ask(owned, 'Who fixes the trailer?');
await until('its answer', () => state(owned, 't1') === 'answered');
assert.match(o.read(owned), /^# Who fixes the trailer\?$/m);

step('turning the plugin off during the sign-in check ends the check and sends nothing');
const off = await good('createPage', { title: 'Turned off', goal: 'Quiet' });
tool({ mode: 'none', signInMs: 60000 });
const sent = asked();
const early = { path: off, provider: 'codex', model: '', question: 'Too late?' };
await good('send', { ...early, packet: (await good('preview', early)).text });
await until('sign-in check', () => existsSync(`${log}.sign-in`) && readFileSync(`${log}.sign-in`, 'utf8'));
await o.page.evaluate(() => window.app.plugins.disablePlugin('crosscheck'));
const checking = readFileSync(`${log}.sign-in`, 'utf8').trim().split('\n').at(-1);
await until('the sign-in check is stopped', () => ended(checking));
await wait(2500);
assert.equal(asked(), sent);
await o.page.evaluate(() => window.app.plugins.enablePlugin('crosscheck'));
await until('interrupted', () => state(off, 't1') === 'interrupted');

step('a crash during a run');
const crashed = await good('createPage', { title: 'Crashed', goal: 'Crash me' });
tool({ mode: 'slow' });
await ask(crashed);
await wait(1500);
const { pid } = JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1)), count = asked();
// Obsidian may still be reading "Top task.md" for itself when the test removes it, and then logs exactly this.
const goneNote = `Error: ENOENT: no such file or directory, open '${path.join(o.vault, 'Top task.md')}'`;
assert.deepEqual(o.errors.filter(error => error.split('\n')[0] !== goneNote), []);
await o.close({ kill: true, keep: true });
o = await open({ vault: o.vault, env });
await until('interrupted', () => state(crashed, 't1') === 'interrupted');
await until('the old tool is stopped', () => ended(pid));
assert.equal(asked(), count, 'nothing was sent again');
assert.deepEqual((await ai(mineId)).own.args, ['ask', '--model', '{model}'], 'an added AI is still there after a restart');
await wait(500);
console.log(o.read(page)); console.log(o.read(crashed));
assert.deepEqual(o.errors, []);
await o.close();
rmSync(box, { recursive: true, force: true });
console.log('ok');

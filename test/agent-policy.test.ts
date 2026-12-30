import assert from 'node:assert/strict';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from '../src/runtime/run';
import type { TestContext } from 'node:test';
import { FileGate } from '../src/agent-files';
import { folderProblem } from '../src/agent-files/permission';
import { AgentRuns } from '../src/app/agents';
import type { Result } from '../src/app/store';
import { NotesConnector } from '../src/context/connector';
import { Finder, type Bounds } from '../src/context/index';
import { fixture, monday, op, reply, test, text } from './agent-files/fixture';
import { withRaw } from '../src/context/raw';
import { shelfOf } from './context/vault';

const fakeKey = 'key-IllustrationOnly0123456789';
const named = 'Shop/' + fakeKey + '.md';
const value = <T>(v: Result<T>) => { assert.ok(v.ok, v.ok ? '' : v.message); return v.value; };
const denied = (v: Result<unknown>) => assert.ok(!v.ok);

function setup(t: TestContext, runner = false, model = '') {
  const f = fixture(t), prompts: string[] = [];
  const login = join(f.dir, 'login'), asked = join(f.dir, 'sent');
  f.write(named, text);
  const shelf = shelfOf({ [monday]: text, [named]: text, 'Shop/April/Plan.md': 'Plan' });
  const write = (path: string, body: string) => { f.write(path, body); shelf.files[path] = body; };
  const raw = withRaw({ ...shelf, folders: () => shelf.folders(), stamp: path => shelf.files[path], version: () => Object.keys(shelf.files).length });
  const finder = new Finder(raw, { pause: async () => {} });
  t.after(() => finder.close());
  const bounds: Bounds = { whole: true, folders: [], fixed: [], excluded: [], missing: [], chats: false };
  const now = { version: 0, chosen: true, allowed: true, program: false, address: '', beforeStart: () => {}, answer: (_: string) => reply() };
  const connector = new NotesConnector(finder, raw, {
    version: () => now.version,
    about: ai => ai === 'codex' ? { program: now.program, address: now.address } : undefined,
    bounds: () => now.chosen ? bounds : undefined, allowed: ai => now.allowed && ai === 'codex', always: () => [],
  });
  const gate = new FileGate({ ...f.options, history: f.history + '-policy', policy: connector });
  const agents = new AgentRuns({
    folder: () => f.dir, gate: () => gate, closed: () => false, tool: () => '',
    tree: () => ({ notes: shelf.notes(), folders: shelf.folders() }),
    ask: async input => {
      if (runner) return run({ ...input, file: resolve('test/fixtures/fake-cli.mjs'), host: {
        home: f.dir, shellPath: async () => '', env: {
          PATH: process.env.PATH, FAKE_MODE: 'slow-sign-in', FAKE_PIDS: login, FAKE_ASKED: asked, FAKE_SIGN_IN_MS: '1500',
        },
      } });
      const { prompt, stillAllowed } = input;
      now.beforeStart();
      const message = stillAllowed?.();
      if (message) return { status: 'failed', message, partial: '', mayStillBeRunning: false };
      prompts.push(prompt);
      return { status: 'answered', text: now.answer(prompt) };
    },
  });
  agents.start();
  value(agents.turnOn(true));
  const agent = value(agents.saveAgent({ name: 'Editor', job: '', model, enabled: true, instructions: 'Check.',
    folders: [{ path: 'Shop', edit: true, create: true }] }));
  const ask = { agent, task: 'Check this.', notes: [monday] };
  const prepare = () => value(agents.prepare(ask));
  const ready = async () => { connector.refresh(); await finder.ready(); };
  const open = async () => {
    const added = prepare().skipped.flatMap(row => row.review ? [row.review] : []);
    for (const review of added) assert.equal(await gate.openReview(review), true);
    return value(agents.prepare({ ...ask, added }));
  };
  const go = async (plan?: ReturnType<typeof prepare>) => {
    if (!plan) await ready();
    value(agents.run(plan ?? prepare()));
    await new Promise(resolve => setImmediate(resolve));
    return agents.get().runs[0]!;
  };
  return { ...f, gate, write, connector, finder, prompts, bounds, now, agents, ask, prepare, go, ready, open, shelf, raw, login, asked };
}

test('A folder refusal does not repeat a possible key from the name', async t => {
  const s = setup(t);
  s.shelf.files['Shop/' + fakeKey + '/Example.md'] = 'Example.';
  await s.ready();
  const reason = folderProblem(s.gate.access(s.grants), 'Shop/' + fakeKey);
  assert.match(reason, /Crosscheck doesn't give an AI the name of/);
  assert.equal(reason.includes(fakeKey), false);
});

for (const kind of ['empty', 'excluded note', 'opted out', 'personal', 'possible password', 'changed on disk'] as const) {
  test('NotesConnector: create-only destination with a single kind of content: ' + kind, async t => {
    const s = setup(t), path = 'Archive/April.md', folders = s.shelf.folders;
    s.shelf.folders = () => [...new Set([...folders(), 'Archive'])];
    if (kind === 'empty') rmSync(s.path(path));
    else s.write(path, kind === 'opted out' ? '---\ncrosscheck-context: false\n---\nOpted out' :
      kind === 'personal' ? 'Birthday: 1990-03-04' : kind === 'possible password' ? 'Password: sample-only' : 'Only note.');
    if (kind === 'excluded note') s.bounds.excluded.push(path);
    s.ask.agent = value(s.agents.saveAgent({ name: 'Writer', job: '', model: '', enabled: true, instructions: 'Write.',
      folders: [{ path: 'Shop', edit: false, create: false }, { path: 'Archive', edit: true, create: true }] }));
    s.ask.notes = [];
    await s.ready();
    if (kind === 'empty' || kind === 'excluded note' || kind === 'opted out') {
      const message = `Crosscheck doesn't give an AI the name of "Archive", because it may not use any note in it.`;
      assert.deepEqual(s.agents.prepare(s.ask), { ok: false, message });
      const mixed = value(s.agents.prepare({ ...s.ask, notes: [monday] }));
      assert.deepEqual(mixed.skipped, [{ path: 'Archive', message }]);
      assert.doesNotMatch(mixed.text, /Archive/);
      assert.equal(s.prompts.length, 0);
      return;
    }
    if (kind !== 'changed on disk') {
      const decision = s.connector.mayUse(path, s.read(path), { kind: 'agent', ai: 'codex', folders: ['Archive'] });
      assert.equal(decision.use, 'left-out');
    } else s.now.beforeStart = () => { s.write(path, 'Different.'); };
    const plan = s.prepare();
    assert.deepEqual(plan.folders, ['Archive']);
    assert.match(plan.text, /: Archive/);
    assert.doesNotMatch(plan.text, /April\.md|Birthday|1990-03-04|sample-only|Only note\./);
    const run = await s.go(plan);
    assert.equal(run.state, kind === 'changed on disk' ? 'failed' : 'done');
    assert.equal(s.prompts.length, kind === 'changed on disk' ? 0 : 1);
  });
}

test('Renaming a chosen note leaves the other selection intact without silently selecting its replacement', async t => {
  const s = setup(t), renamed = 'Shop/Boats.md', plan = 'Shop/April/Plan.md';
  await s.ready();
  const before = s.prepare();
  renameSync(s.path(monday), s.path(renamed));
  assert.deepEqual(s.agents.prepare(s.ask), { ok: false, message: 'Not sent: ' + monday + '. This note is missing.' });
  s.shelf.files[renamed] = s.shelf.files[monday]!;
  delete s.shelf.files[monday];
  const version = s.raw.version();
  s.raw.version = () => version + 1;
  s.connector.renamed(monday, renamed);
  s.connector.changed(monday);
  s.connector.changed(renamed);
  await s.ready();
  denied(s.agents.run(before));
  const message = 'The note is no longer listed in the vault.';
  assert.deepEqual(s.agents.prepare(s.ask), { ok: false, message: 'Not sent: ' + monday + '. ' + message });
  s.ask.notes = [plan, monday];
  const after = s.prepare();
  assert.deepEqual(after.skipped, [{ path: monday, message }]);
  assert.deepEqual(after.files.map(f => f.path), [plan]);
  assert.equal((await s.go(after)).state, 'done');
  assert.equal(s.prompts.length, 1);
  assert.doesNotMatch(s.prompts[0]!, /Monday|Boats|Check for closures/);
});

test('NotesConnector: no choice, no AI permission, no folders, excluded path or opt-out property', t => {
  const s = setup(t);
  const locked = setup(t, false, 'sonar');
  denied(locked.agents.prepare(locked.ask));
  s.now.program = true;
  denied(s.agents.prepare(s.ask));
  s.now.program = false;
  s.now.address = 'https://perplexity.invalid';
  denied(s.agents.prepare(s.ask));
  s.now.address = '';
  assert.equal(s.connector.mayRead(monday, { kind: 'agent', ai: 'codex' }).use, 'no');
  assert.equal(s.connector.mayRead(monday, { kind: 'agent', ai: 'codex', folders: [] }).use, 'no');
  s.bounds.whole = false;
  denied(s.agents.prepare(s.ask));
  s.bounds.whole = true;
  s.now.allowed = false;
  denied(s.agents.prepare(s.ask));
  s.now.allowed = true;
  s.bounds.excluded.push(monday);
  denied(s.agents.prepare(s.ask));
  s.bounds.excluded.length = 0;
  s.write(monday, '---\ncrosscheck-context: false\n---\nnot shared');
  denied(s.agents.prepare(s.ask));
  assert.deepEqual(s.shelf.asked, []);
  assert.deepEqual(s.prompts, []);
});

for (const restriction of ['no choice', 'no permission', 'program', 'address', 'model', 'excluded folder']) {
  test('NotesConnector: no create-only request when blocked by ' + restriction, t => {
    const s = setup(t, false, restriction === 'model' ? 'sonar' : '');
    s.ask.notes = [];
    if (restriction === 'no choice') s.now.chosen = false;
    if (restriction === 'no permission') s.now.allowed = false;
    if (restriction === 'program') s.now.program = true;
    if (restriction === 'address') s.now.address = 'https://api.perplexity.ai';
    if (restriction === 'excluded folder') s.bounds.excluded.push('Shop');
    denied(s.agents.prepare(s.ask));
    assert.deepEqual(s.shelf.asked, []);
    assert.deepEqual(s.prompts, []);
  });
}

test('NotesConnector: an allowed note can go without an excluded destination or its name', async t => {
  const s = setup(t);
  s.shelf.files['Archive/April.md'] = 'Look only';
  s.ask.agent = value(s.agents.saveAgent({ name: 'Second editor', job: '', model: '', enabled: true, instructions: 'Check.',
    folders: [{ path: 'Shop', edit: true, create: true }, { path: 'Archive', edit: true, create: true }] }));
  s.bounds.excluded.push('Archive');
  await s.ready();
  const plan = s.prepare();
  assert.deepEqual(plan.folders, ['Shop']);
  assert.equal(plan.skipped[0]?.path, 'Archive');
  assert.match(plan.skipped[0]!.message, /excluded/i);
  assert.equal(plan.skipped[0]!.review, undefined);
  value(s.agents.run(plan));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(s.prompts, [plan.text]);
  assert.match(plan.text, /Monday\.md/);
  assert.doesNotMatch(plan.text, /Archive|excluded/);
  assert.ok(!s.shelf.asked.includes('Archive/April.md'));
});

test('NotesConnector: a create folder excluded before Run or during sign-in prevents launch', async t => {
  const s = setup(t);
  s.ask.notes = [];
  await s.ready();
  const plan = s.prepare();
  s.bounds.excluded.push('Shop');
  denied(s.agents.run(plan));
  s.bounds.excluded.length = 0;
  s.now.beforeStart = () => { s.bounds.excluded.push('Shop'); };
  assert.equal((await s.go()).state, 'failed');
  assert.deepEqual(s.prompts, []);
});

test('NotesConnector: keys in titles and bodies never appear in a plan or outgoing text', async t => {
  const s = setup(t);
  s.write(monday, 'A reminder: ' + fakeKey);
  s.ask.notes.push(named);
  await s.ready();
  const first = s.prepare();
  assert.equal(first.files.length, 0);
  assert.ok(first.skipped.every(r => r.review && /password/.test(r.message)));
  const plan = await s.open();
  assert.equal(plan.files.length, 2);
  assert.ok(plan.files.every(f => !f.edit && f.reason?.includes('likely key hidden')));
  assert.ok(!JSON.stringify(plan).includes(fakeKey));
  assert.ok(plan.text.includes('[hidden].md') && plan.text.includes('A reminder: [hidden]'));
  value(s.agents.run(plan));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(s.prompts, [plan.text]);
  assert.ok(s.shelf.asked.includes(named));
});

test('NotesConnector: an unchanged masked print cannot hide a changed key', async t => {
  const s = setup(t), who = s.gate.access(s.grants).who;
  const old = fakeKey + '1', next = fakeKey + '2';
  const a = s.connector.mayUse(monday, old, who), b = s.connector.mayUse(monday, next, who);
  assert.equal(a.use, 'left-out');
  assert.deepEqual(a, b);
  s.write(monday, old);
  await s.ready();
  const plan = await s.open();
  s.write(monday, next);
  denied(s.agents.run(plan));
  assert.deepEqual(s.prompts, []);
});

test('NotesConnector: review before adding personal details; the key stays hidden after adding', async t => {
  const s = setup(t);
  s.write(monday, 'Birthday: 1990-03-04\n' + fakeKey);
  const p = s.prepare();
  assert.equal(p.files.length, 0);
  const review = p.skipped[0]!.review!;
  assert.match(review.text, /Birthday: 1990-03-04/);
  assert.ok(!review.text.includes(fakeKey));
  assert.equal(value(s.agents.prepare({ ...s.ask, added: [review] })).files.length, 0);
  assert.equal(await s.gate.openReview(review), true);
  const checked = value(s.agents.prepare({ ...s.ask, added: [review] }));
  assert.equal(checked.files[0]!.edit, false);
  assert.match(checked.text, /Birthday: 1990-03-04/);
  assert.ok(!checked.text.includes(fakeKey));
});

test('NotesConnector: changing a permission during sign-in prevents launch', async t => {
  const s = setup(t);
  s.now.beforeStart = () => { s.now.allowed = false; };
  assert.equal((await s.go()).state, 'failed');
  assert.deepEqual(s.prompts, []);
});

test('Real runner: revoke permission while the fake CLI checks sign-in and no prompt is delivered', async t => {
  const s = setup(t, true);
  value(s.agents.run(s.prepare()));
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 300 && !ready(); i++) await new Promise(r => setTimeout(r, 50));
    assert.ok(ready());
  };
  await until(() => existsSync(s.login));
  s.now.allowed = false;
  await until(() => s.agents.get().runs[0]!.state !== 'working');
  const record = s.agents.get().runs[0]!;
  assert.equal(record.state, 'failed');
  assert.match(record.message, /Nothing was sent\..*Look at the text again\. No notes were changed\./);
  assert.equal(existsSync(s.asked), false);
});

test('NotesConnector: excluding the note between Run and Approve prevents deletion', async t => {
  const s = setup(t);
  s.now.answer = prompt => reply(op('delete', { file: / id="([^"]+)"/.exec(prompt)![1]! }));
  const run = await s.go();
  s.bounds.excluded.push(monday);
  denied(await s.agents.approve(run.id, run.version, 0));
  value(await s.agents.leaveOut(run.id, run.version, 0));
  assert.equal(s.read(monday), text);
});

for (const change of ['personal', 'excluded', 'signed in', 'unreadable', 'protected'] as const) {
  test('Written-only note: the earlier message cannot reveal a name after a change (' + change + ')', async t => {
    const s = setup(t), path = 'Archive/Handoff.md';
    s.shelf.files['Archive/April.md'] = 'Look only';
    s.ask.agent = value(s.agents.saveAgent({ name: 'Maker', job: '', model: '', enabled: true, instructions: 'Check.',
      folders: [{ path: 'Shop', edit: true, create: true }, { path: 'Archive', edit: true, create: true }] }));
    s.ask.notes = [];
    s.now.answer = prompt => reply(op('create', { folder: /^- (\S+): Archive$/m.exec(prompt)![1]!, name: 'Handoff.md', text: 'Handoff' }));
    const { id } = await s.go();
    s.shelf.files[path] = s.read(path);
    s.connector.changed(path);
    await s.ready();
    const next = (changed = '') => value(s.agents.prepare({ ...s.ask, task: 'Next.', earlier: [id], addBack: [{ run: id, changed }] }));
    const shown = next();
    assert.match(shown.text, /Handoff\.md/);
    if (change === 'signed in') {
      s.now.beforeStart = () => { s.connector.changed(path); };
      assert.equal((await s.go(shown)).state, 'failed');
      assert.equal(s.prompts.length, 1);
      return;
    }
    s.write(path, 'Another handoff');
    const token = next().earlier[0]!.changed;
    assert.ok(token);
    if (change === 'excluded') s.bounds.excluded.push('Archive');
    else if (change === 'protected') s.excluded.push(path);
    else if (change === 'unreadable') s.write(path, 'unreadable\0note');
    else s.write(path, 'Birthday: 1990-03-04');
    await s.ready();
    const plan = next(token), earlier = plan.earlier[0]!;
    assert.equal(earlier.included, false);
    assert.equal(earlier.changed, '');
    assert.doesNotMatch(earlier.message, /personal|birthday|password|phone/i);
    assert.doesNotMatch(plan.text, /Handoff|1990-03-04/);
    s.now.answer = () => reply();
    await s.go(plan);
    assert.equal(s.prompts[1], plan.text);
  });
}

test('NotesConnector: an earlier message goes along only while the note behind it still may, by path, by property and by its present text', async t => {
  const s = setup(t);
  s.ask.agent = value(s.agents.saveAgent({ name: 'Reader', job: '', model: '', enabled: true, instructions: 'Check.',
    folders: [{ path: 'Shop', edit: false, create: false }] }));
  s.now.answer = () => JSON.stringify({ reply: 'The gate opens at nine.', operations: [] });
  const { id } = await s.go(), earlier = () => {
    const plan = value(s.agents.prepare({ agent: s.ask.agent, task: 'Next.', notes: [], earlier: [id] })), [message] = plan.earlier;
    assert.equal(plan.text.includes('opens at nine'), message!.included);
    return message!.included || message!.message;
  };
  assert.equal(earlier(), true);
  s.bounds.excluded.push(monday);
  assert.match(String(earlier()), /Monday\.md is not shared with this AI now/);
  s.bounds.excluded.length = 0;
  s.now.allowed = false;
  assert.match(String(earlier()), /not shared with this AI now/);
  s.now.allowed = true;
  for (const now of ['---\ncrosscheck-context: false\n---\nNot shared.', `A reminder: ${fakeKey}`, 'Birthday: 1990-03-04']) {
    s.write(monday, now);
    assert.match(String(earlier()), /Monday\.md is not shared with this AI now/);
    s.write(monday, text);
    assert.equal(earlier(), true);
  }
  renameSync(join(s.root, monday), join(s.root, 'Shop/Tuesday.md'));
  assert.match(String(earlier()), /was moved or deleted/);
  renameSync(join(s.root, 'Shop/Tuesday.md'), join(s.root, monday));
  assert.equal(earlier(), true);
  rmSync(join(s.root, monday));
  assert.match(String(earlier()), /was moved or deleted/);
});

test('NotesConnector: a change to a note with a hidden key is skipped, also when another change would land on it, and the rest goes on', async t => {
  const s = setup(t), other = 'Shop/April/Plan.md', body = 'A reminder: ' + fakeKey, id = (p: string, name: string) => p.split(`" name="${name}"`)[0]!.split(' id="').at(-1)!;
  s.write(monday, body);
  s.ask.notes.push(other, named);
  s.now.answer = p => {
    const folder = /^- (\S+): Shop$/m.exec(p)![1]!;
    return reply(op('delete', { file: id(p, 'Monday.md') }), op('delete', { file: id(p, '[hidden].md') }), op('create', { folder, name: 'Monday.md', text: 'New' }),
      op('move', { file: id(p, 'Plan.md'), folder, name: 'Monday.md' }), op('create', { folder, name: 'June.md', text: 'June' }));
  };
  await s.ready();
  const run = await s.go(await s.open());
  assert.deepEqual(run.changes.map(c => [c.state, c.message]), [
    ['conflict', 'Skipped Monday.md: This note is only for reading.'], ['conflict', 'Skipped [hidden].md: This note is only for reading.'],
    ['conflict', 'Skipped Monday.md: The destination is read-only.'], ['conflict', 'Skipped Monday.md: The destination is read-only.'], ['applied', ''],
  ]);
  assert.deepEqual([s.read(monday), s.read(named), s.read(other), s.read('Shop/June.md')], [body, text, 'Plan', 'June']);
  assert.ok(!JSON.stringify(s.agents.get().runs).includes(fakeKey));
});

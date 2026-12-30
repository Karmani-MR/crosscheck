// Integration at the agent boundary. The disk, finder, connector and file gate are real;
// the temporary notes are synthetic and the only sender is a local recorder.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import type { TestContext } from 'node:test';
import { FileGate } from '../src/agent-files';
import { AgentRuns } from '../src/app/agents';
import type { AgentDraft, Plan } from '../src/app/agents-contract';
import type { Result } from '../src/app/store';
import { NotesConnector } from '../src/context/connector';
import type { Who } from '../src/context/contract';
import { Finder, type Bounds } from '../src/context/index';
import { withRaw } from '../src/context/raw';
import { fixture, monday, op, says, test, text } from './agent-files/fixture';
import { shelfOf } from './context/vault';

const root = 'Landing.md', outside = 'Other/Other.md', nested = 'Shop/April/Plan.md';
const privateNote = 'Shop/Contact.md', optedOut = 'Shop/Skip.md';
const synthetic = 'key-' + 'IllustrationOnly0123456789';
const read = (path: string) => ({ path, edit: false, create: false });
const draft: AgentDraft = { name: 'Reader', job: '', instructions: '', model: '', enabled: true, folders: [read('Shop')] };
const every = { ...read('.'), whole: true as const };
const vault = { ...draft, folders: [every] };
const value = <T>(result: Result<T>) => { assert.ok(result.ok, result.ok ? '' : result.message); return result.value; };

function setup(t: TestContext, answer = (_prompt: string) => says('Synthetic reply.')) {
  const disk = fixture(t);
  mkdirSync(disk.path('Shop/.obsidian'));
  const files: Record<string, string> = {
    [monday]: text, [nested]: 'April marker', [outside]: 'Other marker', [root]: 'Landing marker',
    [privateNote]: 'guide@example.invalid\nReminder: ' + synthetic,
    [optedOut]: '---\ncrosscheck-context: false\n---\nOpted out marker',
    'Shop/Custom templates/Hidden.md': 'Template marker', 'Shop/Answers/Hidden.md': 'Answer marker',
    'Shop/AGENTS.md': 'Instruction marker',
    'Shop/.obsidian/Setup.md': 'System marker',
  };
  for (const [path, body] of Object.entries(files)) disk.write(path, body);
  const shelf = shelfOf(files);
  const raw = withRaw({ ...shelf, version: () => shelf.notes().length, stamp: path => files[path] });
  const finder = new Finder(raw, { pause: async () => {} });
  t.after(() => finder.close());
  const bounds: Bounds = { whole: true, folders: [], excluded: [], fixed: [...disk.excluded], chats: false, missing: [] };
  const now = { allowed: true, chosen: true, program: false, address: '', version: 0, beforeSend: () => {}, calls: 0 };
  const connector = new NotesConnector(finder, raw, {
    bounds: () => now.chosen ? bounds : undefined, allowed: ai => ai === 'codex' && now.allowed,
    about: () => ({ program: now.program, address: now.address }), always: () => [], version: () => now.version,
  });
  const gate = new FileGate({ ...disk.options, policy: connector, history: disk.history + '-integration' });
  const sent: string[] = [];
  const agents = new AgentRuns({
    folder: () => disk.dir, gate: () => gate, tool: () => '', closed: () => false,
    tree: () => ({ folders: shelf.folders(), notes: shelf.notes() }),
    ask: async ({ prompt, stillAllowed }) => {
      now.calls++;
      now.beforeSend();
      assert.ok(stillAllowed);
      const message = stillAllowed();
      if (message) return { status: 'failed', message, partial: '', mayStillBeRunning: false };
      sent.push(prompt);
      return { status: 'answered', text: answer(prompt) };
    },
  });
  agents.start();
  value(agents.turnOn(true));
  const ready = async () => { connector.refresh(); await finder.ready(); };
  const finish = async (plan: Plan) => {
    const id = value(agents.run(plan));
    await new Promise(resolve => setImmediate(resolve));
    return agents.get().runs.find(run => run.id === id)!;
  };
  return { agents, connector, now, bounds, ready, finish, sent, disk, shelf };
}

test('An empty, missing or wildcard folder list never becomes a whole-vault grant', t => {
  const { agents, connector, sent } = setup(t);
  for (const folders of [[], [read('*')]]) assert.equal(agents.saveAgent({ ...draft, folders }).ok, false);
  assert.equal(agents.get().agents.length, 0);
  const who = { kind: 'agent', ai: 'codex' } as const;
  for (const agent of [who, { ...who, folders: [] }, { ...who, folders: ['*'] }]) {
    for (const path of [monday, outside, root]) assert.equal(connector.mayRead(path, agent).use, 'no');
  }
  assert.equal(connector.mayRead(monday, { ...who, folders: ['Shop'] }).use, 'yes');
  assert.deepEqual(sent, []);
});

test('Global whole does not change a saved array grant, its descendants or its write rights', async t => {
  const { agents, ready, sent, finish } = setup(t);
  const agent = value(agents.saveAgent(draft));
  await ready();
  const prepare = (notes: string[]) => agents.prepare({ agent, task: 'Read the selected note.', notes });
  for (const path of [outside, root]) {
    assert.ok(!agents.notes(agent).includes(path));
    assert.equal(prepare([path]).ok, false);
  }
  const plan = value(prepare([nested]));
  assert.deepEqual(plan.files, [{ path: nested, edit: false }]);
  assert.deepEqual(plan.folders, []);
  assert.match(plan.text, /April marker/);
  assert.doesNotMatch(plan.text, /Landing marker|Other marker|Check for closures/);
  assert.deepEqual(sent, []);
  assert.equal((await finish(plan)).state, 'done');
  assert.deepEqual(sent, [plan.text]);
});

// Run the same controls on an older folder grant and on the explicit vault grant.
function both(name: string, work: (t: TestContext, choice: AgentDraft) => Promise<void>) {
  test('Folder: ' + name, t => work(t, draft));
  test('Whole vault: ' + name, t => work(t, vault));
}

both('agent access still needs note settings, an allowed AI and a currently allowed note', async (t, choice) => {
  const { agents, now, bounds, ready, sent } = setup(t);
  const agent = value(agents.saveAgent(choice));
  const prepare = (path: string) => agents.prepare({ agent, task: 'Check.', notes: [path] });
  now.chosen = false;
  assert.equal(prepare(monday).ok, false);
  now.chosen = true;
  bounds.whole = false;
  assert.equal(prepare(monday).ok, false);
  bounds.folders = ['Shop/April'];
  assert.equal(prepare(monday).ok, false);
  assert.ok(prepare(nested).ok);
  now.allowed = false;
  assert.equal(prepare(nested).ok, false);
  now.allowed = true;
  now.program = true;
  assert.equal(prepare(nested).ok, false);
  now.program = false;
  now.address = 'https://perplexity.invalid';
  assert.equal(prepare(nested).ok, false);
  now.address = '';
  assert.ok(prepare(nested).ok);
  value(agents.saveAgent({ ...choice, model: 'sonar' }, agent));
  assert.equal(prepare(nested).ok, false);
  value(agents.saveAgent(choice, agent));
  bounds.whole = true;
  bounds.folders = [];
  bounds.excluded = ['Shop/April'];
  await ready();
  assert.ok(prepare(monday).ok);
  const skipped = [nested, optedOut, 'Shop/AGENTS.md'];
  const protectedPaths = ['Shop/Custom templates/Hidden.md', 'Shop/Answers/Hidden.md', 'Shop/.obsidian/Setup.md'];
  for (const path of [...skipped, ...protectedPaths]) assert.equal(prepare(path).ok, false, path);
  for (const path of protectedPaths) {
    assert.equal(agents.prepare({ agent, task: 'Check.', notes: [monday, path] }).ok, false, path);
  }
  const mixed = value(agents.prepare({ agent, task: 'Check.', notes: [monday, ...skipped] }));
  assert.deepEqual(mixed.files.map(f => f.path), [monday]);
  assert.deepEqual(mixed.skipped.map(f => f.path), skipped);
  assert.doesNotMatch(mixed.text, /marker|April|Skip\.md|Hidden\.md|AGENTS\.md|Setup\.md/);
  assert.ok(mixed.skipped.every(row => !row.review));
  assert.equal(now.calls, 0);
  assert.deepEqual(sent, []);
});

both('revocation after preview or during launch stops the exact plan, even if permission returns', async (t, choice) => {
  const { agents, bounds, now, ready, sent, finish, connector } = setup(t);
  const agent = value(agents.saveAgent(choice));
  await ready();
  const prepare = () => value(agents.prepare({ agent, task: 'Read.', notes: [monday] }));
  const plan = prepare();
  bounds.excluded.push(monday);
  assert.equal(agents.run(plan).ok, false);
  assert.equal(now.calls, 0);
  bounds.excluded = [];
  await ready();
  let reached = false;
  now.beforeSend = () => {
    reached = true;
    for (const allowed of [false, true]) { now.allowed = allowed; now.version++; connector.refresh(); }
  };
  assert.equal((await finish(prepare())).state, 'failed');
  assert.ok(reached);
  assert.deepEqual(sent, []);
});

both('excluding the original note stops reuse even through an intermediate reply', async (t, choice) => {
  const { agents, bounds, ready, sent, finish } = setup(t);
  const agent = value(agents.saveAgent(choice));
  await ready();
  const original = value(agents.prepare({ agent, task: 'First.', notes: [nested] }));
  const first = await finish(original);
  assert.equal(first.state, 'done');
  const again = (id: string) => value(agents.prepare({ agent, task: 'Follow up.', notes: [monday], earlier: [id] }));
  const secondPlan = again(first.id);
  assert.equal(secondPlan.earlier[0]?.included, true);
  const second = await finish(secondPlan);
  assert.equal(second.state, 'done');
  const stale = again(second.id);
  assert.match(stale.text, /Synthetic reply/);
  bounds.excluded.push(nested);
  assert.equal(agents.run(stale).ok, false);
  const fresh = again(second.id);
  assert.equal(fresh.earlier[0]?.included, false);
  assert.equal(fresh.earlier[0]?.changed, '');
  assert.doesNotMatch(fresh.text, /Synthetic reply|April marker/);
  assert.deepEqual(sent, [original.text, secondPlan.text]);
});

both('personal notes require review and one-run addition; a synthetic secret stays masked throughout', async (t, choice) => {
  const { agents, ready, sent, finish } = setup(t);
  const agent = value(agents.saveAgent(choice));
  await ready();
  const ask = { agent, task: 'Read.', notes: [monday, privateNote] };
  const initial = value(agents.prepare(ask)), review = initial.skipped.find(row => row.path === privateNote)?.review;
  assert.ok(review);
  assert.match(review.text, /guide@example\.invalid/);
  assert.ok(!JSON.stringify(initial).includes(synthetic));
  const add = () => value(agents.prepare({ ...ask, added: [review] }));
  for (const plan of [initial, add()]) assert.doesNotMatch(plan.text, /Contact\.md|guide@example/);
  assert.equal(await agents.openReview(review), true);
  assert.doesNotMatch(value(agents.prepare(ask)).text, /guide@example/);
  const checked = add();
  assert.match(checked.text, /guide@example\.invalid\nReminder: \[hidden\]/);
  assert.ok(!JSON.stringify(checked).includes(synthetic));
  assert.equal(checked.files.find(file => file.path === privateNote)?.edit, false);
  assert.deepEqual(sent, []);
  assert.equal((await finish(checked)).state, 'done');
  assert.deepEqual(sent, [checked.text]);
  assert.equal(agents.run(checked).ok, false);
  assert.doesNotMatch(add().text, /guide@example/);
});

test('One grant reaches the root and newly created subfolders beyond 32, not 33 notes in one run', async t => {
  const { agents, disk, shelf, connector, now, ready, finish, sent } = setup(t);
  const agent = value(agents.saveAgent(vault));
  await ready();
  assert.deepEqual(agents.get().agents[0]?.folders, [every]);
  assert.ok(agents.notes(agent).includes(root));
  const later = Array.from({ length: 36 }, (_, n) => {
    const folder = 'Later ' + n + '/Deep', path = folder + '/Page.md';
    mkdirSync(disk.path(folder), { recursive: true });
    disk.write(path, shelf.files[path] = 'Page marker ' + n);
    connector.changed(path);
    return path;
  });
  await ready();
  const list = agents.notes(agent);
  assert.ok(later.every(path => list.includes(path)));
  const prepare = (notes: string[]) => agents.prepare({ agent, task: 'Read.', notes });
  assert.equal(value(prepare(later.slice(0, 32))).files.length, 32);
  assert.equal(prepare(later.slice(0, 33)).ok, false);
  const paths = [root, nested, later[35]!], plan = value(prepare(paths));
  assert.deepEqual(plan.files, paths.map(path => ({ path, edit: false })));
  assert.deepEqual(plan.folders, []);
  for (const label of ['Landing marker', 'April marker', 'Page marker 35']) assert.ok(plan.text.includes(label));
  assert.doesNotMatch(plan.text, /Other marker|Page marker 34|guide@example/);
  assert.equal(now.calls, 0);
  assert.equal((await finish(plan)).state, 'done');
  assert.deepEqual(sent, [plan.text]);
});

test('A root note has no write right by default, even with an editable folder grant', async t => {
  let attempted = false;
  const { agents, ready, finish, disk, sent } = setup(t, prompt => {
    const file = / id="([^"]+)" name="Landing\.md"/.exec(prompt)?.[1];
    assert.ok(file);
    attempted = true;
    return says('Synthetic reply.', op('append', { file, text: 'Not authorized.' }));
  });
  const agent = value(agents.saveAgent({ ...draft, folders: [every, { ...read('Shop'), edit: true }] }));
  await ready();
  const plan = value(agents.prepare({ agent, task: 'Read.', notes: [root, nested, outside] }));
  assert.deepEqual(plan.files.map(f => f.edit), [false, true, false]);
  assert.deepEqual(plan.folders, []);
  const run = await finish(plan);
  assert.ok(attempted);
  assert.deepEqual(sent, [plan.text]);
  assert.ok(!run.changes.some(c => c.state === 'applied'));
  assert.equal(disk.read(root), 'Landing marker');
});

test('Narrower settings or a new exclusion take away root and nested selections and stale plans', async t => {
  const { agents, ready, bounds, sent, now } = setup(t);
  const agent = value(agents.saveAgent(vault));
  await ready();
  const prepare = (path: string) => agents.prepare({ agent, task: 'Read.', notes: [path] });
  const first = value(prepare(root));
  bounds.whole = false;
  bounds.folders = ['Shop'];
  assert.equal(agents.run(first).ok, false);
  assert.equal(prepare(root).ok, false);
  assert.ok(!agents.notes(agent).includes(root));
  const second = value(prepare(nested));
  bounds.excluded = ['Shop/April'];
  assert.equal(agents.run(second).ok, false);
  await ready();
  assert.equal(prepare(nested).ok, false);
  assert.deepEqual(agents.notes(agent).filter(path => [nested, root, monday, outside, 'Shop/Answers/Hidden.md'].includes(path)), [monday]);
  value(agents.saveAgent(draft, agent));
  bounds.whole = true;
  await ready();
  assert.equal(prepare(root).ok, false);
  assert.ok(prepare(monday).ok);
  assert.equal(now.calls, 0);
  assert.deepEqual(sent, []);
});

test('The agent marker does not widen chat, call, draft or automatic search', async t => {
  const { connector, ready, now } = setup(t);
  await ready();
  const who = { kind: 'agent', ai: 'codex', whole: true } as const;
  const ask = { question: 'Read.', always: [], last: [], removed: [], written: {}, added: [{ path: root }, { path: monday }] };
  const agent = { ...who, folders: ['Shop'] };
  assert.equal((await connector.open(agent, root))?.text, 'Landing marker');
  // A search by a whole-vault agent reaches what the grant reaches. Without the marker it is narrowed by the folders, and none means nothing.
  const found = async (by: Who) => (await connector.find(by, ask)).notes.map(n => n.path).sort();
  assert.deepEqual(await found(agent), [root, monday]);
  assert.deepEqual(await found({ ...agent, folders: [] }), [root, monday]);
  assert.deepEqual(await found({ kind: 'agent', ai: 'codex', folders: ['Shop'] }), [monday]);
  assert.deepEqual(await found({ kind: 'agent', ai: 'codex' }), []);
  for (const kind of ['call', 'chat', 'draft'] as const) {
    // The separate provider branch adds 'draft' to Who. Exercise its runtime path on both builds.
    const other = { ...agent, kind } as Who;
    assert.equal(await connector.open(other, root), undefined, kind);
    assert.ok(await connector.open(other, monday), kind);
    assert.ok(connector.watch(other)([{ folder: '.' }]), kind);
    assert.equal(connector.mayRead(root, { ...other, folders: [] }).use, 'no', kind);
  }
  assert.equal(now.calls, 0);
});

const writer = { ...draft, folders: [{ ...every, edit: true, create: true }] };

test('A folder-only note setting must not offer the vault root for creation', async t => {
  const { agents, bounds, ready, now } = setup(t);
  bounds.whole = false;
  bounds.folders = ['Shop'];
  await ready();
  const agent = value(agents.saveAgent(writer));
  const prepare = (path: string) => agents.prepare({ agent, task: 'Summarize.', notes: [path] });
  assert.equal(prepare(root).ok, false);
  const plan = value(prepare(monday));
  assert.equal(now.calls, 0);
  assert.deepEqual(plan.folders, ['Shop']);
  assert.doesNotMatch(plan.text, /: The top of the vault$/m);
});

test('Narrowing note settings while the reply is pending must stop creation at the root', async t => {
  let answered = false;
  const { agents, bounds, now, connector, ready, finish, disk, sent } = setup(t, prompt => {
    const folder = /^- (\S+): The top of the vault$/m.exec(prompt)?.[1];
    assert.ok(folder);
    bounds.whole = false;
    bounds.folders = ['Shop'];
    now.version++;
    connector.refresh();
    answered = true;
    return says('Synthetic reply.', op('create', { folder, name: 'NewRoot.md', text: 'Synthetic note.' }));
  });
  await ready();
  const agent = value(agents.saveAgent(writer));
  const plan = value(agents.prepare({ agent, task: 'Summarize.', notes: [monday] }));
  assert.match(plan.text, /: The top of the vault$/m);
  assert.equal(disk.exists('NewRoot.md'), false);
  const run = await finish(plan);
  assert.ok(answered);
  assert.deepEqual(sent, [plan.text]);
  assert.equal(disk.exists('NewRoot.md'), false);
  assert.ok(!run.changes.some(c => c.state === 'applied'));
});

// Revocation after Send is not specific to the root or to a vault grant.
for (const [scope, grant] of [['Whole vault', every], ['Folder', read('Other')]] as const) {
  for (const action of ['append', 'create'] as const) {
    test(scope + ': narrowing to Shop during the reply stops ' + action + ' in Other', async t => {
      let answered = false;
      const { agents, bounds, now, connector, ready, finish, disk, sent } = setup(t, prompt => {
        const file = / id="([^"]+)" name="Other\.md"/.exec(prompt)?.[1];
        const folder = /^- (\S+): Other$/m.exec(prompt)?.[1];
        assert.ok(file && folder);
        bounds.whole = false;
        bounds.folders = ['Shop'];
        now.version++;
        connector.refresh();
        answered = true;
        return says('Synthetic reply.', action === 'append'
          ? op('append', { file, text: 'Synthetic appended line.' })
          : op('create', { folder, name: 'NewOther.md', text: 'Synthetic new line.' }));
      });
      await ready();
      const agent = value(agents.saveAgent({ ...draft, folders: [{ ...grant, edit: true, create: true }] }));
      const request = { agent, task: 'Summarize.', notes: [outside] };
      const plan = value(agents.prepare(request));
      assert.deepEqual(plan.files, [{ path: outside, edit: true }]);
      assert.ok(plan.folders.includes('Other'));
      assert.equal(disk.read(outside), 'Other marker');
      assert.equal(disk.exists('Other/NewOther.md'), false);
      const run = await finish(plan);
      assert.ok(answered);
      assert.deepEqual(sent, [plan.text]);
      assert.equal(agents.prepare(request).ok, false, 'A fresh request cannot use Other');
      assert.equal(disk.read(outside), 'Other marker');
      assert.equal(disk.exists('Other/NewOther.md'), false);
      assert.ok(!run.changes.some(c => c.state === 'applied'));
    });
  }
}

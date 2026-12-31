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
import { Finder, type Bounds } from '../src/context/index';
import { withRaw } from '../src/context/raw';
import { fixture, monday, says, test, text } from './agent-files/fixture';
import { shelfOf } from './context/vault';

const root = 'Landing.md', outside = 'Other/Other.md', nested = 'Shop/April/Plan.md';
const privateNote = 'Shop/Contact.md', optedOut = 'Shop/Skip.md';
const synthetic = 'key-' + 'IllustrationOnly0123456789';
const read = (path: string) => ({ path, edit: false, create: false });
const draft: AgentDraft = { name: 'Reader', job: '', instructions: '', model: '', enabled: true, folders: [read('Shop')] };
const value = <T>(result: Result<T>) => { assert.ok(result.ok, result.ok ? '' : result.message); return result.value; };

function setup(t: TestContext) {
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
      return { status: 'answered', text: says('Synthetic reply.') };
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

test('Agent access still needs note settings, an allowed AI and a currently allowed note', async t => {
  const { agents, now, bounds, ready, sent } = setup(t);
  const agent = value(agents.saveAgent(draft));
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
  value(agents.saveAgent({ ...draft, model: 'sonar' }, agent));
  assert.equal(prepare(nested).ok, false);
  value(agents.saveAgent(draft, agent));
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

test('Revocation after preview or during launch stops the exact plan, even if permission returns', async t => {
  const { agents, bounds, now, ready, sent, finish, connector } = setup(t);
  const agent = value(agents.saveAgent(draft));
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

test('Excluding the original note stops reuse even through an intermediate reply', async t => {
  const { agents, bounds, ready, sent, finish } = setup(t);
  const agent = value(agents.saveAgent(draft));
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

test('Personal notes require review and one-run addition; a synthetic secret stays masked throughout', async t => {
  const { agents, ready, sent, finish } = setup(t);
  const agent = value(agents.saveAgent(draft));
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

test('An empty list of notes says that Codex is not allowed notes, not that there are none', async t => {
  const { agents, now, ready } = setup(t);
  const agent = value(agents.saveAgent({ ...draft, folders: [{ path: '.', whole: true, edit: false, create: false }] }));
  await ready();
  assert.equal(agents.notesOff(agent), '');
  now.allowed = false;
  now.version++;
  await ready();
  assert.deepEqual(agents.notes(agent), []);
  assert.equal(agents.notesOff(agent), 'Codex isn’t allowed notes. Allow it in Settings, under Notes for AIs.');
  assert.equal(agents.notesOff('no such teammate'), '');
});

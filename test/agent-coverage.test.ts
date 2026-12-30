import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import type { TestContext } from 'node:test';
import { FileGate, type Watched } from '../src/agent-files';
import type { AgentPolicy } from '../src/agent-files/permission';
import { expectedFor, lastLook } from '../src/agent-files/send-check';
import { AgentRuns } from '../src/app/agents';
import type { Result } from '../src/app/store';
import type { Watched as Launch } from '../src/context/contract';
import { RESTART } from '../src/context/sentences';
import { fixture, monday, op, says, test } from './agent-files/fixture';

const second = 'Shop/April/Plan.md';
const value = <T>(r: Result<T>) => { assert.ok(r.ok, r.ok ? '' : r.message); return r.value; };

test('Only an independently vault-free text may use nothing; a missing note never counts as nothing', t => {
  const f = fixture(t), empty = f.gate.preview(f.grants, [], []), gone = new Set(['Shop/Gone.md']);
  assert.equal(expectedFor(empty)([], new Set()), 'nothing');
  assert.equal(expectedFor(f.p)([], new Set()), undefined);
  assert.equal(expectedFor(empty, [monday])([], new Set()), undefined);
  assert.equal(expectedFor(empty, [monday])([{ path: second, print: 'same length, different note' }], new Set()), undefined);
  assert.equal(expectedFor(empty, [], [], [...gone])([], gone), undefined);
  const check = expectedFor(empty, [], ['Shop'], [...gone]);
  assert.equal(check([], gone), undefined);
  assert.equal(check([{ folder: 'Shop' }], new Set()), undefined);
  assert.deepEqual(check([{ folder: 'Shop' }], gone), [{ folder: 'Shop' }]);
});

test('A malformed or empty list is never permission to launch a plain task', () => {
  let calls = 0;
  const allow = () => { calls++; return undefined; };
  for (const invalid of [[], undefined, null, {}, '', 'none']) {
    assert.ok(Reflect.apply(lastLook, undefined, [allow, invalid]));
  }
  assert.equal(calls, 0);
});

function items(checked: Launch) {
  assert.ok(checked !== 'nothing');
  return checked;
}

/** Real agent and file gate. The connector lets everything through, even an empty list. */
function setup(t: TestContext, create = false) {
  const f = fixture(t), sent: string[] = [], asked: Launch[] = [];
  const now = { omit: new Set<string>(), answer: (_: string) => says('Remember this answer.') };
  const policy: AgentPolicy = {
    ...f.options.policy, watch: () => checked => { asked.push(structuredClone(checked)); return undefined; },
  };
  const gate = new FileGate({ ...f.options, history: f.history + '-coverage', policy });
  const watch = gate.watch.bind(gate);
  gate.watch = (...args) => {
    const watched = watch(...args), { add, folder } = watched;
    // Simulate a lost item while assembling the last list, not a different text on screen.
    watched.add = (...args: Parameters<Watched['add']>) => {
      if (!now.omit.has(args[0].path + '/' + args[1])) add(...args);
    };
    watched.folder = grant => { if (!now.omit.has(grant.path)) folder(grant); };
    return watched;
  };
  const agents = new AgentRuns({
    folder: () => f.dir, gate: () => gate, closed: () => false, tool: () => '',
    tree: () => ({ notes: [monday, second], folders: ['Shop'] }),
    ask: async input => {
      const message = input.stillAllowed!();
      if (message) return { status: 'failed', message, partial: '', mayStillBeRunning: false };
      sent.push(input.prompt);
      return { status: 'answered', text: now.answer(input.prompt) };
    },
  });
  agents.start(); value(agents.turnOn(true));
  const agent = value(agents.saveAgent({ name: 'Check', job: '', instructions: 'Read.', enabled: true, model: '',
    folders: [{ path: 'Shop', edit: create, create }] }));
  const prepare = (notes: string[], earlier: string[] = [], addBack: { run: string; changed: string }[] = []) =>
    value(agents.prepare({ agent, task: 'Check.', notes, earlier, addBack }));
  const go = async (plan: ReturnType<typeof prepare>) => {
    const id = value(agents.run(plan));
    await new Promise(done => setImmediate(done));
    return agents.get().runs.find(r => r.id === id)!;
  };
  const tryTask = (notes: string[], earlier: string[] = []) => agents.prepare({ agent, task: 'Check.', notes, earlier });
  return { ...f, agents, policy, now, sent, asked, prepare, tryTask, go };
}

for (const [why, message] of [
  ['plugin-folder', "Crosscheck can't read its own plugin folder, so no notes are used. Check that the folder is there and can be opened, then try again."],
  ['checking', 'Your vault just changed. Please try again.'],
  ['restart', RESTART],
] as const) {
  const refuse = () => ({ use: 'no' as const, why });
  test(why + ': an earlier plain reply can go, but the same words backed by a note cannot', async t => {
    const s = setup(t), plain = await s.go(s.prepare([])), fromNote = await s.go(s.prepare([monday]));
    s.policy.mayRead = s.policy.mayUse = s.policy.mayName = refuse;
    const plan = s.prepare([], [plain.id]);
    assert.match(plan.text, /Remember this answer/);
    assert.equal((await s.go(plan)).state, 'done');
    assert.equal(s.asked.at(-1), 'nothing');
    assert.deepEqual(s.tryTask([], [fromNote.id]), { ok: false, message });
    assert.deepEqual(s.tryTask([], [plain.id, fromNote.id]), { ok: false, message });
    assert.equal(s.sent.length, 3);
  });

  test(why + ': no selected note or destination becomes an empty task', t => {
    const s = setup(t, true), fail = { ok: false, message };
    const name = s.policy.mayName;
    s.policy.mayName = refuse;
    assert.deepEqual(s.tryTask([monday]), fail);
    assert.deepEqual(s.tryTask([]), fail);
    s.policy.mayName = name;
    s.policy.mayUse = refuse;
    assert.deepEqual(s.tryTask([monday]), fail);
    s.policy.mayRead = refuse;
    assert.deepEqual(s.tryTask([monday]), fail);
    assert.deepEqual([s.sent, s.asked], [[], []]);
  });

  test(why + ': a requested reply cannot turn into a task without vault content', async t => {
    const s = setup(t), { id } = await s.go(s.prepare([monday]));
    s.policy.mayRead = refuse;
    assert.deepEqual(s.tryTask([], [id]), { ok: false, message });
    assert.equal(s.asked.length, 1);
    assert.equal(s.sent.length, 1);
    assert.equal((await s.go(s.prepare([]))).state, 'done');
  });

  test(why + ': the folder named by an earlier reply also stops the request', async t => {
    const s = setup(t), { id } = await s.go(s.prepare([monday]));
    s.policy.mayName = refuse;
    assert.deepEqual(s.tryTask([], [id]), { ok: false, message });
    assert.equal(s.sent.length, 1);
  });
}

for (const stage of ['mayRead', 'mayUse'] as const) {
  test('restart during ' + stage + ': a permitted first note cannot go alone, even beside an earlier reply', async t => {
    const s = setup(t), first = await s.go(s.prepare([second]));
    const plan = s.prepare([monday], [first.id]);
    if (stage === 'mayRead') {
      const read = s.policy.mayRead;
      s.policy.mayRead = (path, who) => path === second ? { use: 'no', why: 'restart' } : read(path, who);
    } else {
      const use = s.policy.mayUse;
      s.policy.mayUse = (path, raw, who) => path === second ? { use: 'no', why: 'restart' } : use(path, raw, who);
    }
    const blocked = { ok: false, message: RESTART };
    assert.deepEqual(s.tryTask([monday, second]), blocked);
    assert.deepEqual(s.tryTask([monday], [first.id]), blocked);
    assert.equal(s.agents.run(plan).ok, false);
    assert.equal(s.sent.length, 1);
    assert.equal(s.agents.get().runs.length, 1);
  });
}

test('restart at the last check stops new notes, earlier replies and destinations, not a plain task', async t => {
  const s = setup(t), first = await s.go(s.prepare([monday])), writer = setup(t, true);
  for (const session of [s, writer]) {
    session.policy.watch = () => checked => {
      session.asked.push(structuredClone(checked));
      return checked === 'nothing' ? undefined : RESTART;
    };
  }
  assert.equal((await s.go(s.prepare([second]))).state, 'failed');
  assert.equal((await s.go(s.prepare([], [first.id]))).state, 'failed');
  assert.equal((await writer.go(writer.prepare([]))).state, 'failed');
  assert.equal(s.sent.length, 1);
  assert.deepEqual(writer.sent, []);
  assert.deepEqual(writer.asked, [[{ folder: 'Shop' }]]);
  assert.ok(items(s.asked[1]!).some(c => 'path' in c && c.path === second));
  assert.ok(items(s.asked[2]!).some(c => 'path' in c && c.path === monday));
  assert.equal((await s.go(s.prepare([]))).state, 'done');
  assert.equal(s.asked.at(-1), 'nothing');
  assert.equal(s.sent.length, 2);
});

test('A plain question still goes through the last check', async t => {
  const s = setup(t);
  assert.equal((await s.go(s.prepare([]))).state, 'done');
  assert.deepEqual(s.asked, ['nothing']);
  assert.equal(s.sent.length, 1);
});

test('Adding back a record of a missing written-only note still requires its folder, with no selected notes', async t => {
  const s = setup(t, true);
  s.now.answer = p => says('Made it.', op('create', { folder: /^- (\S+): Shop$/m.exec(p)![1]!, name: 'Handoff.md', text: 'Ready.' }));
  const { id } = await s.go(s.prepare([]));
  rmSync(s.path('Shop/Handoff.md'));
  s.now.answer = () => says('Read it.');
  const { changed } = s.prepare([], [id]).earlier[0]!;
  assert.ok(changed);
  const next = () => s.prepare([], [id], [{ run: id, changed }]);
  assert.match(next().text, /Handoff\.md/);
  assert.equal((await s.go(next())).state, 'done');
  assert.ok(items(s.asked[1]!).some(c => 'folder' in c && c.folder === 'Shop'));
  s.now.omit.add('Shop');
  assert.equal((await s.go(next())).state, 'failed');
  assert.equal(s.asked.length, 2);
  assert.equal(s.sent.length, 2);
});

for (const lost of [[monday, second], [second]]) test('The final list lost ' + lost.length + ' of two notes: not sent even with a permissive connector', async t => {
  const s = setup(t), plan = s.prepare([monday, second]);
  assert.match(plan.text, /Monday\.md/);
  assert.match(plan.text, /Plan\.md/);
  s.now.omit = new Set(lost);
  assert.equal((await s.go(plan)).state, 'failed');
  assert.deepEqual([s.sent, s.asked], [[], []]);
});

test('Clearing the form or its public plan cannot shorten the private record of the prepared text', async t => {
  const s = setup(t), notes = [monday, second], p = s.prepare(notes), text = p.text;
  notes.length = 0;
  assert.ok(Reflect.set(p.files, 'length', 0));
  assert.equal((await s.go(p)).state, 'done');
  assert.deepEqual(s.sent, [text]);
  assert.deepEqual(items(s.asked[0]!).map(c => 'path' in c && c.path), [monday, second]);
});

test('Create-only has a folder to check, even when the form no longer shows it', async t => {
  const s = setup(t, true), plan = s.prepare([]);
  assert.match(plan.text, /: Shop/);
  assert.ok(Reflect.set(plan.folders, 'length', 0));
  s.now.omit.add('Shop');
  assert.equal((await s.go(plan)).state, 'failed');
  assert.deepEqual([s.sent, s.asked], [[], []]);
  s.now.omit.clear();
  assert.equal((await s.go(s.prepare([]))).state, 'done');
  assert.deepEqual(s.asked, [[{ folder: 'Shop' }]]);
});

for (const lost of [monday, 'Shop']) test('A reply without new notes cannot drop ' + lost + ' from its final list', async t => {
  const s = setup(t), first = await s.go(s.prepare([monday])), plan = s.prepare([], [first.id]);
  assert.match(plan.text, /Remember this answer/);
  s.now.omit.add(lost);
  assert.equal((await s.go(plan)).state, 'failed');
  assert.equal(s.sent.length, 1);
  assert.equal(s.asked.length, 1);
});

test('A note disappearing between the look and Run cannot turn a selection into an empty list', t => {
  const s = setup(t), p = s.prepare([monday]);
  rmSync(s.path(monday));
  assert.equal(s.agents.run(p).ok, false);
  assert.deepEqual([s.sent, s.asked], [[], []]);
});

test('A second follow-up still checks a note named only in the first run’s record of changes', async t => {
  const s = setup(t, true), path = 'Shop/Handoff.md';
  s.now.answer = p => says('Made it.', op('create', { folder: /^- (\S+): Shop$/m.exec(p)![1]!, name: 'Handoff.md', text: 'Ready.' }));
  const first = await s.go(s.prepare([]));
  assert.equal(s.read(path), 'Ready.');
  s.now.answer = () => says('Remember this answer.');
  const second = await s.go(s.prepare([], [first.id]));
  assert.ok(items(s.asked[1]!).some(c => 'path' in c && c.path === path));
  const plan = s.prepare([], [second.id]);
  assert.match(plan.text, /Remember this answer/);
  assert.equal((await s.go(plan)).state, 'done');
  assert.ok(items(s.asked[2]!).some(c => 'path' in c && c.path === path));
  s.now.omit.add(path);
  assert.equal((await s.go(s.prepare([], [second.id]))).state, 'failed');
  assert.equal(s.sent.length, 3);
});

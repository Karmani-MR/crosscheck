// Which earlier messages go into a later task when the rules for notes have changed since. Everything real but Codex and the connector, which answers as told.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { FileGate } from '../src/agent-files';
import type { Plan } from '../src/app/agents-contract';
import { firstRefusal, type LastCheck } from '../src/app/last-check';
import type { Refusal, Verdict, Who } from '../src/context/contract';
import { monday, op, says, test } from './agent-files/fixture';
import { ids, refused, setup as setupAgents, value } from './agents-setup';

const plan2 = 'Shop/April/Plan.md', SECRET = 'MADE_UP_MARKER';
/** The note, and not why: what was found in it stays out of it. */
const NOT_SHARED = /^Left out: Shop\/Monday\.md is not shared with this AI now\.$/;
const keys = (hidden: number) => (text: string): Verdict => hidden ? { use: 'keys-hidden', text, hidden, print: text } : { use: 'yes', text, hidden: 0, print: text };
const personal = (hidden = 0) => (text: string): Verdict => ({ use: 'left-out', why: 'personal', details: ['phone number'], text, hidden, print: text });
const never = (why: Refusal) => (): Verdict => ({ use: 'no', why });

/** `use` and `closed` say what the connector answers for a path. */
function setup(t: TestContext, answer: (prompt: string) => string = () => says('The gate opens at nine.')) {
  const s = setupAgents(t, answer), use = new Map<string, (text: string) => Verdict>(), closed = new Map<string, Refusal>(), asked: { path: string; who: Who; read: boolean }[] = [];
  Object.assign(s.options.policy, {
    mayRead: (path: string, who: Who) => { asked.push({ path, who, read: false }); const why = closed.get(path); return why ? { use: 'no', why } : { use: 'yes' }; },
    // A real one knows of any change since it was asked to watch. This one compares what it would answer now.
    watch: () => { const rules = () => [...closed, ...use]; const then = rules(); return () => { const now = rules(); return now.length === then.length && now.every((r, i) => r[0] === then[i]![0] && r[1] === then[i]![1]) ? undefined : SECRET; }; },
    mayUse: (path: string, text: string, who: Who) => { asked.push({ path, who, read: true }); return (use.get(path) ?? keys(0))(text); },
  });
  const runs = () => JSON.parse(readFileSync(join(s.dir, 'runs.json'), 'utf8'));
  const prepare = (agent: string, earlier: string[], ask: object = {}) => s.agents.prepare({ agent, task: 'Next.', notes: [plan2], earlier, ...ask });
  const earlier = (agent: string, run: string): Plan['earlier'][number] => value(prepare(agent, [run])).earlier[0]!;
  const start = async (plan: Plan, next: (prompt: string) => string = answer) => { s.next(next); const id = value(s.agents.run(plan)); await s.begun(); s.release(); await s.over(); return id; };
  return { ...s, use, closed, seen: asked, runs, prepare, earlier, start };
}

test('An earlier message stays out, with a plain reason, once a note behind it may not go out as it did then', async t => {
  const s = setup(t), { id, runId } = await s.go();
  const out = (pattern: RegExp) => {
    const plan = value(s.prepare(id, [runId])), [message] = plan.earlier;
    assert.equal(message!.included, false);
    assert.match(message!.message, pattern);
    assert.doesNotMatch(plan.text, /opens at nine/);
    assert.deepEqual(s.agents.latest(id), []);
  };
  const back = () => { s.use.clear(); s.closed.clear(); assert.equal(s.earlier(id, runId).included, true); assert.deepEqual(s.agents.latest(id), [runId]); };
  back();
  for (const why of ['excluded', 'folder', 'ai', 'confirm'] as const) {
    s.closed.set(monday, why); s.seen.length = 0;
    out(NOT_SHARED);
    assert.ok(!s.seen.some(c => c.path === monday && c.read), 'its text is not looked at');
    back();
    // Said only on its text, as for a property in the note.
    s.use.set(monday, never(why)); out(NOT_SHARED); back();
  }
  s.use.set(monday, keys(1)); out(/^Left out: More of Shop\/Monday\.md is held back now than then\. Its reply can quote words from it\.$/); back();
  s.use.set(monday, personal()); out(NOT_SHARED); back();
  // A connector that fails counts as a no, and what it says stays inside.
  s.use.set(monday, () => { throw new Error(SECRET); }); out(NOT_SHARED);
  assert.ok(!JSON.stringify(value(s.prepare(id, [runId]))).includes(SECRET));
  back();
});

test('A key that was hidden then does not keep the message out, and one more does', async t => {
  const s = setup(t), id = s.on();
  s.use.set(monday, keys(1));
  const run = await s.start(value(s.agents.prepare({ agent: id, task: 'x', notes: [monday] })));
  assert.equal(s.runs()[0].notes[0].hidden, 1);
  assert.equal(s.earlier(id, run).included, true);
  s.use.set(monday, keys(2)); assert.match(s.earlier(id, run).message, /held back now than then/);
});

test('A personal note the user added goes along once: the message about it never does, and cannot be added back', async t => {
  const s = setup(t), id = s.on();
  s.use.set(monday, personal());
  const review = value(s.agents.prepare({ agent: id, task: 'x', notes: [monday] }));
  // Chosen and not added: there is a text to look at, and nothing runs.
  refused(s.agents.run(review), /None of the chosen notes can be used/);
  assert.equal(await s.agents.openReview(review.skipped[0]!.review!), true);
  const run = await s.start(value(s.agents.prepare({ agent: id, task: 'x', notes: [monday], added: [review.skipped[0]!.review!] })));
  assert.deepEqual(s.agents.latest(id), []);
  const message = s.earlier(id, run);
  assert.deepEqual([message.included, message.changed], [false, '']);
  assert.match(message.message, NOT_SHARED);
  assert.equal(value(s.prepare(id, [run], { addBack: [{ run, changed: message.changed }] })).earlier[0]!.included, false);
});

test('A run saved without a number of hidden keys counts as one with none', async t => {
  const s = setup(t), { id, runId } = await s.go();
  s.close();
  writeFileSync(join(s.dir, 'runs.json'), JSON.stringify(s.runs().map((r: { notes: object[] }) => ({ ...r, notes: r.notes.map(n => ({ ...n, hidden: undefined })) }))));
  const agents = s.reopen(), message = () => value(agents.prepare({ agent: id, task: 'x', notes: [], earlier: [runId] })).earlier[0]!;
  assert.equal(message().included, true);
  s.use.set(monday, keys(1)); assert.match(message().message, /held back now than then/);
});

test('The notes behind a message are passed on: excluding the first one closes every later message that knew of it', async t => {
  const s = setup(t), { id, runId } = await s.go(), chain = [runId];
  for (let i = 0; i < 3; i++) chain.push(await s.start(value(s.prepare(id, [chain.at(-1)!]))));
  // The later runs were given another note, and this one only through what was said before.
  for (const run of s.runs().slice(1)) assert.deepEqual(run.notes.map((n: { path: string }) => n.path), [monday, plan2]);
  assert.equal(s.agents.latest(id).length, 4);
  s.use.set(monday, never('excluded'));
  assert.deepEqual(s.agents.latest(id), []);
  for (const run of chain) assert.match(s.earlier(id, run).message, NOT_SHARED);
});

test('A rule that changes after the preview stops Run, and one that changes during sign-in stops the start', async t => {
  const s = setup(t), { id, runId } = await s.go(), asked = s.asked();
  const shown = value(s.prepare(id, [runId]));
  assert.match(shown.text, /opens at nine/);
  s.use.set(monday, never('excluded'));
  refused(s.agents.run(shown), /A note, its permissions or an earlier message changed\. Look at the text again\./);
  assert.equal(s.asked(), asked);
  s.use.clear();
  // The next one passes at Run. The rule changes before Codex gets the text.
  const { ask } = s.around;
  s.next(() => says('Never asked.'));
  s.around.ask = input => { s.use.set(monday, keys(1)); return ask(input); };
  value(s.agents.run(value(s.prepare(id, [runId]))));
  await s.over();
  const run = s.last();
  assert.deepEqual([run.state, run.reply, run.noteChanges], ['failed', '', 'none']);
  assert.match(run.message, /Look at the text again\. No notes were changed\./);
  assert.throws(() => readFileSync(s.sent), 'the stand-in for Codex got no text');
});

const handoff = 'Shop/Handoff.md', makes = (p: string) => says('It is there.', op('create', { folder: ids(p).folder, name: 'Handoff.md', text: '# Handoff' }));
for (const [what, change] of [
  ['excluded by its path', s => { s.closed.set(handoff, 'excluded'); }],
  ['excluded by its own text', s => { s.use.set(handoff, never('excluded')); }],
  ['personal', s => { s.use.set(handoff, personal()); }],
  ['unreadable', s => { rmSync(s.path(handoff)); mkdirSync(s.path(handoff)); }],
  ['a link', s => { rmSync(s.path(handoff)); symlinkSync(s.path(monday), s.path(handoff)); }],
  ['protected', s => { s.excluded.push(handoff); }],
  ['deleted, and its path excluded', s => { rmSync(s.path(handoff)); s.closed.set(handoff, 'excluded'); }],
] as [string, (s: ReturnType<typeof setup>) => void][]) {
  test(`A note the agent made is ${what} now: its name is not sent, the message cannot be added back, and a new run still starts`, async t => {
    const s = setup(t, makes), { id, runId } = await s.go();
    assert.deepEqual(s.earlier(id, runId).notes, ['Handoff.md']);
    const shown = value(s.prepare(id, [runId]));
    change(s);
    refused(s.agents.run(shown), /changed\. Look at the text again\./);
    const plan = value(s.prepare(id, [runId])), [message] = plan.earlier;
    assert.equal(message!.message, 'Left out: Shop/Handoff.md is not shared with this AI now.');
    assert.equal(message!.changed, '');
    assert.doesNotMatch(plan.text, /Handoff/);
    const kept = value(s.prepare(id, [runId], { addBack: [{ run: runId, changed: '' }] }));
    assert.doesNotMatch(kept.text, /Handoff/);
    // What is known of the message that stays out does not stop the task.
    await s.start(kept, () => says('Fine.'));
    assert.equal(s.agents.get().runs[0]!.state, 'done');
    assert.doesNotMatch(readFileSync(s.sent, 'utf8'), /Handoff/);
  });
}

test('A folder behind a message whose name may not go keeps the message out', async t => {
  const s = setup(t), { gate } = s.around;
  let shut = '';
  s.around.gate = history => { const g = gate(history); g.refusalName = (_, path) => path === shut ? SECRET : ''; return g; };
  const { id, runId } = await s.go();
  assert.equal(s.earlier(id, runId).included, true);
  shut = 'Shop';
  const plan = value(s.prepare(id, [runId]));
  assert.equal(plan.earlier[0]!.message, 'Left out: Shop is not shared with this AI now.');
  assert.ok(!JSON.stringify(plan).includes(SECRET));
});

// Right before the start

/** Changes the watch of every run. */
function watching(s: ReturnType<typeof setup>, change: (watched: Watched) => object) {
  const { gate } = s.around;
  s.around.gate = history => { const g = gate(history), watch = g.watch.bind(g); g.watch = (...args) => { const w = watch(...args); return Object.assign(w, change(w)); }; return g; };
}
type Watched = ReturnType<FileGate['watch']>;

test('What the watch says stops the start, and its words are kept nowhere', async t => {
  const s = setup(t);
  watching(s, () => ({ changed: () => SECRET }));
  const id = s.on();
  s.next(() => says('Never asked.'));
  value(s.agents.run(value(s.prepare(id, [])))); await s.over();
  assert.equal(s.last().message, 'Nothing was sent. A note or its permissions changed. Look at the text again. No notes were changed.');
  assert.ok(!readFileSync(join(s.dir, 'runs.json'), 'utf8').includes(SECRET));
  assert.ok(!existsSync(s.sent));
});

test('If the notes cannot be checked once more, nothing is sent, and the reason holds no words of a note', async t => {
  const s = setup(t), asked = s.asked();
  watching(s, () => ({ ready: () => Promise.reject(new Error(SECRET)) }));
  const id = s.on();
  value(s.agents.run(value(s.prepare(id, [])))); await s.over();
  assert.equal(s.last().message, 'The notes could not be checked once more. Nothing was sent. No notes were changed.');
  assert.ok(!readFileSync(join(s.dir, 'runs.json'), 'utf8').includes(SECRET));
  assert.equal(s.asked(), asked);
});

test('Stop works while the notes are checked once more', async t => {
  const s = setup(t);
  watching(s, () => ({ ready: () => new Promise(() => {}) }));
  const id = s.on(), run = value(s.agents.run(value(s.prepare(id, []))));
  s.agents.stop(run); await s.over();
  assert.equal(s.last().state, 'stopped');
  assert.ok(!existsSync(s.sent));
});

test('The watch begins before the first question at Run and is asked last', async t => {
  const s = setup(t), order: string[] = [];
  watching(s, w => { const { changed } = w; order.push('watch'); s.seen.length = 0; return { ready: async () => { order.push(s.seen.length ? 'asked' : 'nothing asked'); }, changed: () => { s.seen.length = 0; order.push('changed'); return changed.call(w); } }; });
  const { id, runId } = await s.go();
  order.length = 0;
  const shown = value(s.prepare(id, [runId]));
  assert.deepEqual(order, []);
  await s.start(shown);
  assert.deepEqual(order, ['watch', 'asked', 'changed']);
});

test('A note the agent made, gone at Run and back during the sign-in check, stops the start', async t => {
  const s = setup(t, makes), { id, runId } = await s.go();
  rmSync(s.path(handoff));
  const { changed } = s.earlier(id, runId), shown = value(s.prepare(id, [runId], { addBack: [{ run: runId, changed }] }));
  assert.match(shown.text, /create Handoff\.md/);
  assert.equal(await s.duringSignIn(shown, () => s.write(handoff, '# Handoff\nPersonal now.')), undefined);
  assert.match(s.last().message, /^Nothing was sent\. /);
  // Still gone, it does not.
  rmSync(s.path(handoff));
  s.next(() => says('Fine.'));
  const again = s.earlier(id, runId).changed, sent = value(s.prepare(id, [runId], { addBack: [{ run: runId, changed: again }] }));
  assert.equal(await s.duringSignIn(sent, () => {}), sent.text);
});

test('With every place for new notes refused, a task without notes does not become a plain question', async t => {
  const s = setup(t), { gate } = s.around;
  let shut = true;
  s.around.gate = history => { const g = gate(history), preview = g.preview.bind(g); g.preview = (...args) => { const p = preview(...args); return shut && args[2]?.length !== 0 ? { ...p, folders: [], skipped: [{ path: 'Shop', message: 'Shop is not shared.' }] } : p; }; return g; };
  const id = s.on();
  refused(s.prepare(id, [], { notes: [] }), /^Shop is not shared\.$/);
  shut = false;
  assert.equal(value(s.prepare(id, [], { notes: [] })).noChanges, '');
  // One that may make no notes anywhere can still be asked something.
  const reader = value(s.agents.saveAgent({ ...s.draft, name: 'Reader', folders: [{ path: 'Archive', edit: false, create: false }] }));
  assert.match(value(s.prepare(reader, [], { notes: [] })).noChanges, /change nothing/);
});

test('The text of a left-out note is opened only through the gate, and never with agents off', async t => {
  const s = setup(t), id = s.on();
  s.use.set(monday, personal());
  const { review } = value(s.agents.prepare({ agent: id, task: 'x', notes: [monday] })).skipped[0]!;
  assert.equal(await s.agents.openReview(review!), true);
  assert.equal(await s.agents.openReview({ ...review! }), false);
  value(s.agents.turnOn(false));
  assert.equal(await s.agents.openReview(review!), false);
});

test('Every check before the start has to say yes, and one that is missing or fails counts as no', () => {
  const yes = () => true as const, never = () => { assert.fail('asked after a no'); };
  assert.equal(firstRefusal([yes, yes], 'No.'), undefined);
  assert.equal(firstRefusal([yes, () => 'First.', never], 'No.'), 'First.');
  for (const odd of [undefined, () => { throw new Error(SECRET); }, () => undefined, () => false, () => '', async () => true] as unknown[])
    assert.equal(firstRefusal([yes, odd as LastCheck, never], 'No.'), 'No.');
  assert.equal(firstRefusal([yes, , yes] as LastCheck[], 'No.'), 'No.');
});

test('A likely key in a file name is hidden on screen and in the text, also in what was changed before', async t => {
  const key = 'key-IllustrationOnly0123456789', s = setup(t, p => says('It is there.', op('create', { folder: ids(p).folder, name: `${key}.md`, text: '# Handoff' }))), { id, runId } = await s.go();
  assert.equal(s.agents.get().runs[0]!.state, 'done');
  const plan = value(s.prepare(id, [runId]));
  assert.equal(plan.earlier[0]!.included, true);
  assert.ok(!JSON.stringify(plan).includes(key));
  s.closed.set(`Shop/${key}.md`, 'excluded');
  assert.ok(!JSON.stringify(value(s.prepare(id, [runId]))).includes(key));
});

test('Every question names this agent, its folders and its model', async t => {
  const s = setup(t), id = value((value(s.agents.turnOn(true)), s.agents.saveAgent({ ...s.draft, model: 'fixture-model' })));
  const run = await s.start(value(s.prepare(id, [], { notes: [monday] })));
  s.seen.length = 0;
  assert.equal(s.earlier(id, run).included, true);
  assert.ok(s.seen.some(c => c.path === monday && c.read));
  for (const { who } of s.seen) assert.deepEqual(who, { kind: 'agent', ai: 'codex', model: 'fixture-model', folders: ['Shop', 'Archive'] });
});

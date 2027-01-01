import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import type { TestContext } from 'node:test';
import { FileGate } from '../src/agent-files';
import { AgentRuns, type Around } from '../src/app/agents';
import type { Result } from '../src/app/store';
import type { Connector, Policy, Verdict, Watched, Who } from '../src/context/contract';
import type { Detail } from '../src/context';
import { fixture, monday, op, reply, test, text } from './agent-files/fixture';

const value = <T>(v: Result<T>) => { assert.ok(v.ok, v.ok ? '' : v.message); return v.value; };
const denied = (v: Result<unknown>, pattern: RegExp) => { assert.ok(!v.ok); assert.match(v.message, pattern); };
const other = 'Shop/April/Plan.md';
const marker = 'MADE_UP_MARKER';
const fixed = 'same print';
const yes = (text: string): Verdict => ({ use: 'yes', text, hidden: 0, print: fixed });
const masked = (): Verdict => ({ use: 'keys-hidden', text: 'Prepared [hidden]', hidden: 1, print: fixed });
const personal = (): Verdict => ({ use: 'left-out', text: 'Prepared [hidden]', why: 'personal', hidden: 1, details: ['phone number'], print: fixed });

function setup(t: TestContext, missing = false) {
  const f = fixture(t), calls: { phase: string; path: string; who: Who; raw?: string }[] = [], prompts: string[] = [];
  const now = { read: true, name: true, revision: 0, use: yes, beforeStart: () => {}, stillError: '', answer: (_: string) => reply() };
  const final: { who: Who; checked: Watched }[] = [];
  const policy: Policy & Pick<Connector, 'watch'> = {
    mayName(path, who) {
      calls.push({ phase: 'name', path, who });
      return now.name ? { use: 'yes' } : { use: 'no', why: 'excluded' };
    },
    watch(who) {
      calls.push({ phase: 'watch', path: '', who });
      const since = now.revision;
      return checked => {
        final.push({ who, checked });
        if (now.stillError) throw new Error(now.stillError);
        if (now.revision !== since || (checked !== 'nothing' && checked.some(c => 'folder' in c ? !now.name : !now.read))) return 'Permission changed. Look at the text again.';
      };
    },
    mayRead(path, who) {
      calls.push({ phase: 'read', path, who });
      return now.read ? { use: 'yes' } : { use: 'no', why: 'excluded' };
    },
    mayUse(path, raw, who) {
      calls.push({ phase: 'use', path, raw, who });
      return now.use(raw);
    },
  };
  const options = { ...f.options, policy: missing ? undefined! : policy, history: f.history + '-runs' };
  const gate = new FileGate(options);
  const around: Around = {
    gate: () => gate, folder: () => f.dir, closed: () => false, tool: () => '',
    tree: () => ({ folders: ['Shop'], notes: [monday, other] }),
    ask: async ({ prompt, stillAllowed }) => {
      now.beforeStart();
      const message = stillAllowed?.();
      if (message) return { status: 'failed', message, partial: '', mayStillBeRunning: false };
      prompts.push(prompt);
      return { status: 'answered', text: now.answer(prompt) };
    },
  };
  const agents = new AgentRuns(around);
  agents.start();
  value(agents.turnOn(true));
  const agent = value(agents.saveAgent({ name: 'Editor', job: '', model: 'fixture-model', enabled: true, instructions: 'Edit.',
    folders: [{ path: 'Shop', edit: true, create: true }] }));
  const ask = { agent, task: 'Check it.', notes: [monday] };
  const prepare = () => value(agents.prepare(ask));
  const last = () => agents.get().runs[0]!;
  const go = async () => {
    value(agents.run(prepare()));
    for (let i = 0; i < 100 && ['working', 'changing'].includes(last().state); i++) await new Promise(resolve => setImmediate(resolve));
    assert.ok(!['working', 'changing'].includes(last().state));
    return last();
  };
  return { ...f, gate, ask, agents, calls, policy, now, prompts, prepare, go, last, options, final };
}

test('Missing connector: no note goes out and a plain sentence says why', t => {
  const s = setup(t, true);
  denied(s.agents.prepare(s.ask), /cannot check.*notes/i);
  assert.deepEqual(s.prompts, []);
});

test('Permission taken away during sign-in stops the launch, without saving thrown text', async t => {
  const s = setup(t);
  s.now.beforeStart = () => { s.now.stillError = marker; };
  const run = await s.go();
  assert.deepEqual(s.prompts, []);
  assert.equal(run.state, 'failed');
  assert.match(run.message, /Look at the text again/);
  assert.ok(!JSON.stringify(run).includes(marker));
});

test('Taking permission away then granting it again during sign-in does not revive the old request', async t => {
  const s = setup(t);
  s.now.beforeStart = () => {
    s.now.read = false;
    s.now.revision++;
    s.now.read = true;
    s.calls.length = 0;
  };
  const record = await s.go();
  assert.deepEqual(s.prompts, []);
  assert.equal(record.state, 'failed');
  assert.match(record.message, /Look at the text again/);
  assert.deepEqual(s.calls, [], 'the last policy check uses the original watch, not a fresh authorization');
  assert.deepEqual(s.final.at(-1), { who: { kind: 'agent', ai: 'codex', model: 'fixture-model', folders: ['Shop'] },
    checked: [{ path: monday, print: fixed }, { folder: 'Shop' }] });
});

test('Capture the permission state before the first read at Run', async t => {
  const s = setup(t);
  const p = s.prepare();
  s.calls.length = 0;
  value(s.agents.run(p));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(s.calls.slice(0, 2).map(c => c.phase), ['watch', 'read']);
  assert.equal(s.calls.filter(c => c.phase === 'watch').length, 1);
  assert.deepEqual(s.prompts, [p.text]);
});

test('A change between watch and the first permission check invalidates the request', async t => {
  const s = setup(t);
  const plan = s.prepare(), read = s.policy.mayRead;
  s.policy.mayRead = (path, who) => { s.now.revision++; return read(path, who); };
  s.agents.run(plan);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(s.prompts, []);
});

test('An empty preview checks the original watch with no vault content, and still stops after a changed choice', t => {
  const s = setup(t);
  s.now.name = s.now.read = false;
  const p = s.gate.preview(s.grants, [], []);
  const watched = s.gate.watch(p);
  assert.deepEqual(s.gate.packet(p, s.control, watched), { files: [], folders: [] });
  assert.equal(watched.changed(), undefined);
  assert.equal(s.final.at(-1)?.checked, 'nothing');
  s.now.revision++;
  assert.ok(watched.changed());
  assert.equal(s.final.at(-1)?.checked, 'nothing');
  assert.deepEqual(s.calls.map(c => c.phase), ['watch']);
});

test('With no notes a denied folder is not a plain question; refusal stops prepare', t => {
  const s = setup(t);
  s.ask.notes = [];
  s.now.name = false;
  denied(s.agents.prepare(s.ask), /excluded/);
  assert.deepEqual(s.prompts, []);
});

test('Folder checks at preview, packet and Run: no empty-name bypass and no synthetic note read', t => {
  const s = setup(t);
  s.ask.notes = [];
  const plan = s.prepare();
  assert.deepEqual(s.calls.map(c => [c.phase, c.path]), [['name', 'Shop'], ['name', 'Shop']]);
  const p = s.gate.preview(s.grants, []);
  s.now.name = false;
  assert.throws(() => s.gate.packet(p, s.control), /excluded/);
  denied(s.agents.run(plan), /again/);
  assert.deepEqual(s.prompts, []);
});

test('An excluded create folder is omitted beside an allowed note, with a local reason and no Add', async t => {
  const s = setup(t);
  s.now.name = false;
  const plan = s.prepare();
  assert.equal(plan.files.length, 1);
  assert.deepEqual(plan.folders, []);
  assert.equal(plan.skipped[0]?.path, 'Shop');
  assert.match(plan.skipped[0]!.message, /excluded/);
  assert.equal(plan.skipped[0]!.review, undefined);
  assert.doesNotMatch(plan.text, /Shop|excluded/);
  value(s.agents.run(plan));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(s.prompts, [plan.text]);
  assert.deepEqual(s.final.at(-1)?.checked, [{ path: monday, print: fixed }]);
});

test('A folder excluded during sign-in stops a create-only launch even when note access remains', async t => {
  const s = setup(t);
  s.ask.notes = [];
  s.now.beforeStart = () => { s.now.name = false; s.calls.length = 0; };
  assert.equal((await s.go()).state, 'failed');
  assert.deepEqual(s.prompts, []);
  assert.deepEqual(s.final.at(-1)?.checked, [{ folder: 'Shop' }]);
  assert.deepEqual(s.calls, []);
});

test('The final check still compares the raw file when the permission state allows launch', async t => {
  const s = setup(t);
  s.now.use = masked;
  s.now.beforeStart = () => { s.write(monday, marker); s.calls.length = 0; };
  assert.equal((await s.go()).state, 'failed');
  assert.deepEqual(s.prompts, []);
  assert.deepEqual(s.calls, []);
});

test('A different file with identical text and print during sign-in also stops launch', async t => {
  const s = setup(t);
  s.now.beforeStart = () => {
    renameSync(s.path(monday), s.path('Shop/Original.md'));
    s.write(monday, text);
    s.calls.length = 0;
  };
  assert.equal((await s.go()).state, 'failed');
  assert.deepEqual(s.prompts, []);
  assert.deepEqual(s.calls, []);
});

test('A thrown folder check never exposes exception text or grants the folder', t => {
  const s = setup(t);
  s.ask.notes = [];
  s.policy.mayName = () => { throw new Error(marker); };
  const result = s.agents.prepare(s.ask);
  denied(result, /cannot check/i);
  assert.ok(!JSON.stringify(result).includes(marker));
  assert.deepEqual(s.prompts, []);
});

test('A thrown watch stops the Run without exposing the exception', t => {
  const s = setup(t);
  const plan = s.prepare();
  s.policy.watch = () => { throw new Error(marker); };
  const result = s.agents.run(plan);
  denied(result, /again|cannot check/i);
  assert.ok(!JSON.stringify(result).includes(marker));
  assert.deepEqual(s.prompts, []);
});

test('Both questions before the preview and again at Run, for this AI and agent only', async t => {
  const s = setup(t);
  s.write(monday, marker);
  s.now.use = masked;
  const plan = s.prepare();
  const check = () => {
    assert.equal(s.calls.find(c => c.phase !== 'watch')?.phase, 'read');
    assert.ok(s.calls.some(c => c.phase === 'use' && c.raw === marker));
    for (const c of s.calls) assert.deepEqual(c.who, { kind: 'agent', ai: 'codex', model: 'fixture-model', folders: ['Shop'] });
    s.calls.length = 0;
  };
  check();
  assert.deepEqual(plan.files, [{ path: monday, edit: false, reason: "likely key hidden, so this run can't change it" }]);
  assert.ok(!JSON.stringify(plan).includes(marker));
  assert.match(plan.text, /name="Monday.md" edit="no">\nPrepared \[hidden\]/);
  value(s.agents.run(plan));
  check();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(s.prompts, [plan.text]);
});

for (const [why, message] of [
  ['missing', 'The note is no longer listed in the vault.'],
  ['excluded', 'This note is excluded.'],
  ['ai', 'This AI is not allowed to receive notes.'],
  ['unreadable', 'Crosscheck cannot read this note.'],
] as const) for (const phase of ['read', 'use'] as const) {
  test('A chosen note refused at ' + phase + ' (' + why + ') is named locally, alone and next to a usable note', async t => {
    const s = setup(t), read = s.policy.mayRead, use = s.policy.mayUse;
    s.write(monday, marker);
    const no = { use: 'no' as const, why };
    if (phase === 'read') s.policy.mayRead = (path, who) => path === monday ? no : read(path, who);
    else s.policy.mayUse = (path, text, who) => path === monday ? no : use(path, text, who);
    assert.deepEqual(s.agents.prepare(s.ask), { ok: false, message: 'Not sent: ' + monday + '. ' + message });
    assert.deepEqual(s.prompts, []);
    s.ask.notes = [monday, other];
    const plan = s.prepare();
    assert.deepEqual(plan.skipped, [{ path: monday, message }]);
    assert.deepEqual(plan.files.map(f => f.path), [other]);
    assert.doesNotMatch(plan.text, /Monday|MADE_UP_MARKER/);
    assert.match(plan.text, /Plan\.md/);
    assert.equal((await s.go()).state, 'done');
    assert.equal(s.prompts.length, 1);
    assert.doesNotMatch(s.prompts[0]!, /Monday|MADE_UP_MARKER/);
    assert.deepEqual(s.final.at(-1)!.checked, [{ path: other, print: fixed }, { folder: 'Shop' }]);
    if (phase === 'read') assert.equal(s.calls.some(c => c.phase === 'use' && c.path === monday), false);
  });
}

test('When neither selected note may go, each gets its reason and no task starts', t => {
  const s = setup(t);
  s.policy.mayRead = path => ({ use: 'no', why: path === monday ? 'missing' : 'excluded' });
  const result = s.agents.prepare({ ...s.ask, notes: [monday, other] });
  assert.ok(!result.ok);
  assert.match(result.message, /Not sent: Shop\/Monday\.md\. The note is no longer listed in the vault\./);
  assert.match(result.message, /Not sent: Shop\/April\/Plan\.md\. This note is excluded\./);
  assert.deepEqual(s.prompts, []);
});

test('A connector failure beside a usable note still stops the whole task without exposing its error', t => {
  const s = setup(t), check = s.policy.mayUse;
  s.policy.mayUse = (path, text, who) => {
    if (path === monday) throw new Error(marker);
    return check(path, text, who);
  };
  const result = s.agents.prepare({ ...s.ask, notes: [other, monday] });
  denied(result, /cannot check/i);
  assert.equal(JSON.stringify(result).includes(marker), false);
});

test('A denied path is not opened, and policy errors do not expose note text', t => {
  const s = setup(t);
  s.now.read = false;
  s.busy.add(monday);
  denied(s.agents.prepare(s.ask), /not allowed|excluded/i);
  assert.deepEqual(s.calls.map(c => c.phase), ['read']);
  s.busy.clear();
  s.now.read = true;
  s.now.use = () => ({ use: 'no', why: 'excluded' });
  denied(s.agents.prepare(s.ask), /not allowed|excluded/i);
  s.now.use = () => { throw new Error(marker); };
  const result = s.agents.prepare(s.ask);
  denied(result, /cannot check/i);
  assert.ok(!JSON.stringify(result).includes(marker));
  assert.deepEqual(s.prompts, []);
});

test('The connector decides which AI is allowed, before reading; a malformed exclusion never grants access', t => {
  const s = setup(t);
  s.policy.mayRead = () => ({ use: 'no', why: 'ai' });
  denied(s.agents.prepare(s.ask), /AI is not allowed/);
  s.policy.mayRead = () => ({ use: 'yes' });
  s.excluded.push('../x');
  denied(s.agents.prepare(s.ask), /protected folder settings/);
  assert.deepEqual(s.prompts, []);
});

test('A personal note explicitly added with hidden > 0 is read-only even when body text is unchanged', async t => {
  const s = setup(t);
  s.now.use = raw => ({ use: 'left-out', why: 'personal', text: raw, hidden: 1, print: fixed, details: ['phone number'] });
  const review = s.gate.preview(s.grants, [monday]).skipped![0]!.review!;
  assert.equal(await s.gate.openReview(review), true);
  const p = s.gate.preview(s.grants, [monday], undefined, [review]);
  const file = p.files[0]!;
  assert.deepEqual([file.added, file.hidden, file.edit], [true, 1, false]);
  assert.match(file.reason!, /likely key hidden/);
  assert.equal(s.gate.packet(p, s.control).files[0]!.edit, false);
  await assert.rejects(s.gate.apply(p, reply({ ...s.append, file: file.id }), s.control), /only for reading/);
});

for (const kind of ['append', 'replace', 'move', 'delete'] as const) {
  test('A hidden key rules out ' + kind + ' in the gate, not just on screen', async t => {
    const s = setup(t);
    s.now.use = masked;
    const p = s.gate.preview(s.grants, [monday]), file = p.files[0]!.id;
    const action = op(kind, kind === 'move' ? { file, folder: p.folders[0]!.id, name: 'Later.md' } :
      kind === 'delete' ? { file } : { file, text: 'Later' });
    await assert.rejects(s.gate.apply(p, reply(action), s.control), /only for reading/);
    assert.equal(s.read(monday), text);
    assert.deepEqual(s.gate.history(), []);
  });
}

test('No overwrite by create or move; a reply cannot add edit rights', async t => {
  const s = setup(t);
  s.now.use = raw => raw === text ? masked() : yes(raw);
  for (const kind of ['create', 'move'] as const) {
    const p = s.gate.preview(s.grants, [monday, other]);
    const action = op(kind, { folder: p.folders[0]!.id, name: 'Monday.md',
      ...(kind === 'create' ? { text: 'Other' } : { file: p.files[1]!.id }) });
    await assert.rejects(s.gate.apply(p, reply(action), s.control), /read-only/);
  }
  const p = s.gate.preview(s.grants, [monday]);
  await assert.rejects(s.gate.apply(p, JSON.stringify({ operations: [{ ...s.append, file: p.files[0]!.id, edit: true }] }), s.control));
  assert.equal(s.read(monday), text);
  assert.deepEqual(s.gate.history(), []);
});

test('A single protected-path list blocks append, replace, move and delete, even after preview', async t => {
  const s = setup(t);
  const protectedPaths = [monday, 'Shop/Reserved.md'];
  for (const kind of ['append', 'replace', 'move', 'delete'] as const) {
    const p = s.gate.preview(s.grants, [monday]), file = p.files[0]!.id;
    const action = op(kind, kind === 'move' ? { file, folder: p.folders[0]!.id, name: 'Later.md' } :
      kind === 'delete' ? { file } : { file, text: 'Later' });
    s.excluded.push(...protectedPaths);
    assert.throws(() => s.gate.preview(s.grants, [monday]), /protected/);
    assert.throws(() => s.gate.packet(p, s.control), /protected/);
    let receipt = await s.gate.apply(p, reply(action), s.control);
    if (receipt.entries[0]!.state === 'held') receipt = await s.gate.approve(receipt, s.control, [0]);
    assert.equal(receipt.entries[0]!.state, 'conflict');
    assert.equal(s.read(monday), text);
    assert.ok(!s.exists('Shop/Later.md'));
    s.excluded.splice(-protectedPaths.length);
  }
});

test('Shortened text with no hidden keys is still read-only, and no grant can be widened', async t => {
  const s = setup(t);
  s.now.use = raw => yes(raw.slice(0, 5));
  const p = s.gate.preview(s.grants, [monday]);
  assert.equal(s.gate.packet(p, s.control).files[0]!.edit, false);
  assert.equal(p.files[0]!.text, text.slice(0, 5));
  await assert.rejects(s.gate.apply(p, reply({ ...s.append, file: p.files[0]!.id }), s.control), /only for reading/);
  s.now.use = yes;
  assert.equal(s.gate.preview(s.grants, ['Archive/April.md']).files[0]!.edit, false);
});

test('No Run on a changed policy, verdict, key or file, even at the same print', t => {
  const s = setup(t);
  const first = s.prepare();
  s.now.read = false;
  denied(s.agents.run(first), /Look at the text again/);
  s.now.read = true;
  for (const next of [personal, () => ({ ...masked(), hidden: 2 } as Verdict), () => yes('Prepared [hidden]')]) {
    s.now.use = masked;
    const plan = s.prepare();
    s.now.use = next;
    denied(s.agents.run(plan), /Look at the text again/);
  }
  s.now.use = yes;
  const whole = s.prepare();
  s.write(monday, marker);
  s.now.use = masked;
  denied(s.agents.run(whole), /Look at the text again/);
  const hidden = s.prepare();
  s.write(monday, marker + '2');
  denied(s.agents.run(hidden), /Look at the text again/);
  assert.deepEqual(s.prompts, []);
});

test('Explicit add after seeing a left-out note is tied to that note and its exact version', async t => {
  const s = setup(t);
  s.now.use = personal;
  s.write(monday, marker);
  const plan = s.prepare();
  assert.ok(!plan.text.includes('Prepared') && !plan.text.includes('Monday'));
  const shown = plan.skipped[0]!.review!;
  assert.equal(shown.text, 'Prepared [hidden]');
  const add = (review: typeof shown) => value(s.agents.prepare({ ...s.ask, added: [review] }));
  assert.equal(add(shown).files.length, 0);
  assert.equal(await s.gate.openReview(shown), true);
  assert.equal(add({ ...shown }).files.length, 0);
  assert.match(add(shown).text, /name="Monday.md" edit="no">\nPrepared \[hidden\]/);
  s.write(monday, marker + '2');
  assert.equal(add(shown).files.length, 0);
});

test('A left-out note added for the teammate as it was is asked again after a switch, also one that switched back', async t => {
  const s = setup(t);
  s.now.use = personal;
  s.write(monday, marker);
  const review = s.prepare().skipped[0]!.review!;
  assert.equal(await s.gate.openReview(review), true);
  const add = () => value(s.agents.prepare({ ...s.ask, added: [review] }));
  assert.equal(add().files.length, 1);
  value(s.agents.switchAi(s.ask.agent, { ai: 'codex', model: 'other' }));
  value(s.agents.switchAi(s.ask.agent, { ai: 'codex', model: '' }));
  const after = add();
  assert.equal(after.files.length, 0);
  assert.notEqual(after.skipped[0]!.review, review);
});

test('Two open previews cannot reuse the same addition for two runs', async t => {
  const s = setup(t);
  s.now.use = personal;
  const added = [s.prepare().skipped[0]!.review!];
  assert.equal(await s.gate.openReview(added[0]!), true);
  const make = () => value(s.agents.prepare({ ...s.ask, added }));
  const first = make(), otherPlan = make();
  value(s.agents.run(first));
  await new Promise(resolve => setImmediate(resolve));
  denied(s.agents.run(otherPlan), /again/);
  assert.equal(make().files.length, 0);
  assert.equal(s.prompts.length, 1);
});

// The new Detail is supplied by the vault connector. This fixture names no actual password.
const possiblePasswords = 'possible password' as Detail;
for (const details of [['phone number'], [possiblePasswords], ['phone number', possiblePasswords]] as Detail[][]) {
  test('Review a left-out note for one run: ' + details.join(' and '), async t => {
    const s = setup(t);
    s.write(monday, marker);
    s.now.use = () => ({ use: 'left-out', why: 'personal', text: 'Prepared [hidden]', hidden: 1, details, print: fixed });
    const plan = s.prepare();
    assert.equal(plan.files.length, 0);
    assert.doesNotMatch(plan.text, /Monday\.md|Prepared|MADE_UP_MARKER/);
    const { review, message } = plan.skipped[0]!;
    assert.equal(review?.text, 'Prepared [hidden]');
    assert.equal(await s.gate.openReview(review!), true);
    const add = () => value(s.agents.prepare({ ...s.ask, added: [review!] }));
    const added = add();
    assert.equal(added.files[0]!.edit, false);
    assert.match(added.text, /Monday\.md" edit="no">\nPrepared \[hidden\]/);
    assert.ok(!added.text.includes(marker));
    s.now.answer = prompt => reply({ ...s.append, file: / id="([^"]+)"/.exec(prompt)![1]! });
    value(s.agents.run(added));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(s.last().state, 'failed');
    assert.deepEqual(s.prompts, [added.text]);
    assert.equal(s.read(monday), marker);
    assert.equal(s.prepare().files.length, 0);
    assert.equal(add().files.length, 0);
    assert.equal(/password/i.test(message), details.includes(possiblePasswords), message);
    assert.equal(/personal details|phone number/i.test(message), details.includes('phone number'), message);
  });
}

test('New password concern invalidates a prior review even if text and print match', async t => {
  const s = setup(t);
  s.now.use = personal;
  const review = s.prepare().skipped[0]!.review!;
  assert.equal(await s.gate.openReview(review), true);
  const add = () => value(s.agents.prepare({ ...s.ask, added: [review] }));
  const plan = add();
  s.now.use = () => ({ use: 'left-out', why: 'personal', text: review.text, hidden: 1, details: ['phone number', possiblePasswords], print: fixed });
  assert.equal(add().files.length, 0);
  denied(s.agents.run(plan), /Look at the text again/);
  assert.deepEqual(s.prompts, []);
});

test('Approve asks mayRead for the existing source and mayName for the new destination; refusal leaves Leave out available', async t => {
  const s = setup(t);
  s.now.answer = prompt => reply(op('move', { file: / id="([^"]+)"/.exec(prompt)![1]!,
    folder: /^- (\S+): Shop$/m.exec(prompt)![1]!, name: 'Later.md' }));
  const run = await s.go();
  s.calls.length = 0;
  const read = s.policy.mayRead;
  s.policy.mayRead = (path, who) => {
    const result = read(path, who);
    return path === monday ? { use: 'no', why: 'excluded' } : result;
  };
  denied(await s.agents.approve(run.id, run.version, 0), /not allowed|excluded/i);
  assert.deepEqual(s.calls.map(c => [c.phase, c.path]), [['name', 'Shop'], ['read', monday]]);
  for (const c of s.calls) assert.deepEqual(c.who, { kind: 'agent', ai: 'codex', model: 'fixture-model', folders: ['Shop'] });
  s.calls.length = 0;
  value(await s.agents.leaveOut(run.id, s.last().version, 0));
  assert.deepEqual(s.calls, []);
  assert.equal(s.read(monday), text);
  assert.ok(!s.exists('Shop/Later.md'));
});

for (const changed of [false, true]) test('Undo and recovery never ask the connector; changed = ' + changed, async t => {
  const s = setup(t);
  s.now.answer = prompt => reply({ ...s.append, file: / id="([^"]+)"/.exec(prompt)![1]! });
  const run = await s.go();
  assert.notEqual(s.read(monday), text);
  s.calls.length = 0;
  s.now.read = false;
  s.write(changed ? monday : other, marker);
  new FileGate(s.options).history();
  const done = await s.agents.undo(run.id, run.version, { change: 0 });
  if (changed) denied(done, /changed after this run/i); else value(done);
  assert.equal(s.read(monday), changed ? marker : text);
  assert.deepEqual(s.calls, []);
});

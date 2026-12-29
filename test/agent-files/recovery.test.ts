import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  chmodSync, linkSync, lstatSync, readFileSync, readdirSync, renameSync, symlinkSync, truncateSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { FileGate, type Control, type RecoveryControl } from '../../src/agent-files';
// @ts-expect-error The Obsidian tests share this plain JavaScript file.
import { ATTRIBUTES, canMark, mark, marks } from '../fixtures/attributes.mjs';
import { fixture, monday, op, reply, test, text } from './fixture';

test('store run IDs survive restart and cannot overwrite any existing receipt', async t => {
  const f = fixture(t);
  const runId = randomUUID();
  f.control.runId = runId;
  const applied = await f.apply(f.append);
  assert.equal(applied.id, runId);
  const gate = new FileGate(f.options);
  assert.deepEqual(gate.history(), [applied]);
  const again = (id: string) => {
    const p = gate.preview(f.grants, []);
    return gate.apply(p, reply({ ...f.create, folder: p.folders[0]!.id }), { ...f.control, runId: id });
  };
  await assert.rejects(again('bad run ID'), /Invalid run ID/);
  await assert.rejects(again(runId), /already exists/);
  assert.deepEqual(gate.history(), [applied]);
  const damaged = randomUUID();
  const path = join(f.history, damaged + '.json');
  writeFileSync(path, 'Interrupted');
  await assert.rejects(again(damaged), /already exists/);
  assert.equal(readFileSync(path, 'utf8'), 'Interrupted');
  assert.ok(!f.exists('Shop/Handoff.md'));
  await gate.undo(gate.history()[0]!, f.recovery);
  assert.equal(f.read(monday), text);
});

test('local recovery can restore or leave out, never approve, send or make fresh changes', async t => {
  const f = fixture(t);
  const held = await f.apply(f.append, { ...f.create, text: '---\ncohort: fall\n---\nBody' });
  const wrong = { ...f.control, runId: randomUUID() };
  await assert.rejects(f.gate.approve(held, wrong, [1]), /different run/);
  await assert.rejects(f.gate.leaveOut(held, wrong, [1]), /different run/);
  await assert.rejects(f.gate.undo(held, { ...f.recovery, runId: wrong.runId }), /different run/);
  await assert.rejects(f.gate.undo(held, f.control as unknown as RecoveryControl), /recovery control/);
  f.control.authorized = () => false;
  const p = f.preview();
  const mistaken = f.recovery as unknown as Control;
  assert.throws(() => f.gate.packet(p, mistaken));
  await assert.rejects(f.gate.apply(p, reply({ ...f.create, folder: p.folders[0]!.id }), mistaken));
  await assert.rejects(f.gate.approve(held, mistaken, [1], ['cohort']), /recovery control/);
  assert.deepEqual(f.gate.history(), [held]);
  const left = await f.gate.leaveOut(held, f.recovery, [1]);
  assert.equal(left.entries[1]!.state, 'left-out');
  assert.equal(f.read(monday), text + f.append.text);
  const done = await f.gate.undoEntry(left, f.recovery, 0);
  assert.deepEqual(done.entries.map(e => e.state), ['undone', 'left-out']);
  assert.equal(f.read(monday), text);
  assert.ok(!f.exists('Shop/Handoff.md'));
  assert.ok(!readdirSync(f.history).includes('properties'));
});

test('recovery of a creation requires explicit confirmation before trash', async t => {
  const f = fixture(t);
  const made = await f.apply(f.create);
  const held = await f.gate.undoEntry(made, f.recovery, 0, 'false' as unknown as boolean);
  assert.equal(f.read('Shop/Handoff.md'), f.create.text);
  assert.deepEqual(f.trashed, []);
  await f.gate.undoEntry(held, f.recovery, 0, true);
  assert.deepEqual(f.trashed, ['Shop/Handoff.md']);
});

test('compare inside process and never write over a concurrent user edit', async t => {
  const f = fixture(t);
  f.host.process = async (path, compare) => {
    const stale = f.read(path);
    f.write(path, 'New text');
    f.write(path, compare(stale));
  };
  const receipt = await f.apply(f.append, f.create);
  assert.equal(receipt.entries[0]!.state, 'conflict');
  assert.doesNotMatch(receipt.entries[0]!.message!, /interrupted/);
  assert.equal(f.read(monday), 'New text');
  assert.equal(f.read('Shop/Handoff.md'), f.create.text);
});

test('a late change blocks deletion even after approval', async t => {
  const f = fixture(t);
  const held = await f.apply(op('delete', { file: f.file }));
  const trash = f.host.trash;
  f.host.trash = async (path, verify) => {
    f.write(path, 'User edit');
    await trash(path, verify);
  };
  const result = await f.gate.approve(held, f.control, [0]);
  assert.equal(result.entries[0]!.state, 'conflict');
  assert.equal(f.read(monday), 'User edit');
  assert.deepEqual(f.trashed, []);
});

test('stop and revocation are checked inside process, not just at the start', async t => {
  for (const action of ['stop', 'revoke']) {
    const f = fixture(t);
    f.host.process = async (path, compare) => {
      if (action === 'stop') f.abort.abort();
      else f.control.authorized = () => false;
      f.write(path, compare(f.read(path)));
    };
    const receipt = await f.apply(f.append, f.create);
    assert.deepEqual(receipt.entries.map(e => e.state), ['stopped', 'stopped']);
    assert.equal(f.read(monday), text);
    assert.ok(!f.exists('Shop/Handoff.md'));
  }
});

test('stop after one atomic write records it and never starts the next', async t => {
  const f = fixture(t);
  const process = f.host.process;
  f.host.process = async (path, compare) => { await process(path, compare); f.abort.abort(); };
  const receipt = await f.apply(f.append, f.create);
  assert.deepEqual(receipt.entries.map(e => e.state), ['applied', 'stopped']);
  assert.equal(f.read(monday), text + f.append.text);
  assert.ok(!f.exists('Shop/Handoff.md'));
  const restarted = new FileGate(f.options);
  const [saved] = restarted.history();
  assert.deepEqual(saved, receipt);
  await restarted.undo(saved!, { ...f.recovery, signal: new AbortController().signal });
  assert.equal(f.read(monday), text);
});

test('Undo refuses a note that was edited, is open, or is no longer allowed', async t => {
  for (const change of ['edited', 'opened', 'revoked']) {
    const f = fixture(t);
    const run = await f.apply(f.append, f.create);
    if (change === 'edited') f.write(monday, 'Later edit');
    if (change === 'opened') f.busy.add(monday);
    if (change === 'revoked') f.recovery.authorized = () => false;
    const before = f.read(monday);
    f.write('Shop/Handoff.md', 'My handoff');
    const undo = await f.gate.undo(run, f.recovery, true);
    if (change === 'opened') assert.match(undo.entries[0]!.message!, /Close the note/);
    if (change === 'edited') assert.match(undo.entries[0]!.message!, /changed after this run/);
    assert.ok(undo.entries.every(e => e.state !== 'undone'));
    assert.equal(f.read(monday), before);
    assert.equal(f.read('Shop/Handoff.md'), 'My handoff');
    assert.deepEqual(f.trashed, []);
  }
});

test('Undo works again once the note holds the text the agent left', async t => {
  for (const how of ['put back', 'swapped by an editor']) {
    const f = fixture(t);
    const run = await f.apply(f.append, f.create);
    const left = f.read(monday);
    f.write(monday, 'Later edit');
    const refused = await f.gate.undo(run, f.recovery, false);
    assert.match(refused.entries[0]!.message!, /changed after this run/);
    assert.equal(f.read(monday), 'Later edit');
    if (how === 'put back') f.write(monday, left);
    else { writeFileSync(join(f.dir, 'new'), left); renameSync(join(f.dir, 'new'), f.path(monday)); }
    f.write('Shop/Handoff.md', f.read('Shop/Handoff.md'));
    const undo = await f.gate.undo(refused, f.recovery, true);
    assert.deepEqual(undo.entries.map(e => e.state), ['undone', 'undone']);
    assert.equal(f.read(monday), text);
    assert.deepEqual(f.trashed, ['Shop/Handoff.md']);
  }
});

test('Undo works after a Finder tag or a new "last opened" date, and leaves both on the note', async t => {
  for (const name of Object.values<string>(ATTRIBUTES)) {
    const f = fixture(t);
    if (!canMark(f.path('Other/Other.md'))) { t.skip('this disk or computer has no extended attributes'); return; }
    const run = await f.apply(f.append);
    const before = lstatSync(f.path(monday), { bigint: true }).ctimeNs;
    mark(f.path(monday), name);
    assert.notEqual(lstatSync(f.path(monday), { bigint: true }).ctimeNs, before);
    const undo = await f.gate.undo(run, f.recovery);
    assert.equal(undo.entries[0]!.state, 'undone', name);
    assert.equal(f.read(monday), text);
    assert.deepEqual(marks(f.path(monday)), [name]);
  }
});

test('Approve accepts a note that was saved again or tagged with the text the user was shown, and a run does not', async t => {
  const wanted = (f: ReturnType<typeof fixture>) => [op('delete', { file: f.file }), op('replace', { file: f.file, text: '# Monday\n' }),
    op('move', { file: f.file, folder: f.folder, name: 'Later.md' })];
  for (const i of [0, 1, 2]) for (const how of ['saved', 'swapped by an editor', 'permissions', 'tagged']) {
    const f = fixture(t);
    chmodSync(f.path(monday), 0o644);
    const p = f.preview();
    const touch = () => {
      if (how === 'saved') f.write(monday, text);
      if (how === 'swapped by an editor') { writeFileSync(join(f.dir, 'new'), text); renameSync(join(f.dir, 'new'), f.path(monday)); }
      if (how === 'permissions') chmodSync(f.path(monday), 0o600);
      if (how === 'tagged' && canMark(f.path(monday))) for (const name of Object.values(ATTRIBUTES)) mark(f.path(monday), name);
    };
    const change = { ...wanted(f)[i]!, file: p.files[0]!.id, folder: i === 2 ? p.folders[0]!.id : null };
    const held = await f.gate.apply(p, reply(change), f.control);
    assert.equal(held.entries[0]!.state, 'held');
    touch();
    const approved = await f.gate.approve(held, f.control, [0]);
    assert.equal(approved.entries[0]!.state, 'applied', change.kind + ', ' + how);
    // Undo gives back the text, and the permissions the note had when it was approved.
    const undo = await f.gate.undo(approved, f.recovery, true);
    assert.equal(undo.entries[0]!.state, 'undone', change.kind + ', ' + how);
    assert.equal(f.read(monday), text);
    if (how === 'permissions') assert.equal(lstatSync(f.path(monday)).mode & 0o777, 0o600);
  }
  const f = fixture(t);
  // A new file, because two saves within one tick of the file clock look like one.
  writeFileSync(join(f.dir, 'new'), text);
  renameSync(join(f.dir, 'new'), f.path(monday));
  const run = await f.apply(f.append);
  assert.equal(run.entries[0]!.state, 'conflict');
  assert.equal(f.read(monday), text);
});

test('Approve refuses other text, a link, a moved note, and text typed right before the write', async t => {
  for (const kind of ['delete', 'replace', 'move'] as const) for (const how of ['edited', 'symbolic link', 'hard link', 'moved', 'typed just now']) {
    const f = fixture(t);
    const held = await f.apply(op(kind, { file: f.file, text: kind === 'replace' ? '# Monday\n' : null,
      folder: kind === 'move' ? f.folder : null, name: kind === 'move' ? 'Later.md' : null }));
    assert.equal(held.entries[0]!.state, 'held');
    let expected = text;
    if (how === 'edited') f.write(monday, expected = text + 'Mine\n');
    if (how === 'typed just now') {
      f.write(monday, text);
      expected = 'Typed just now';
      const { process, trash } = f.host;
      f.host.process = async (path, compare) => { f.write(path, expected); await process(path, compare); };
      f.host.trash = async (path, verify) => { f.write(path, expected); await trash(path, verify); };
    }
    if (/link|moved/.test(how)) renameSync(f.path(monday), f.path('Other/Mine.md'));
    if (how === 'symbolic link') symlinkSync(f.path('Other/Mine.md'), f.path(monday));
    if (how === 'hard link') linkSync(f.path('Other/Mine.md'), f.path(monday));
    const run = await f.gate.approve(held, f.control, [0]);
    assert.notEqual(run.entries[0]!.state, 'applied', kind + ', ' + how);
    assert.equal(f.read(/link|moved/.test(how) ? 'Other/Mine.md' : monday), expected, kind + ', ' + how);
    assert.deepEqual(f.trashed, []);
  }
});

test('Undo refuses a link or a moved note, even with the text the agent left', async t => {
  for (const change of ['symbolic link', 'hard link', 'moved']) {
    const f = fixture(t);
    const run = await f.apply(f.append);
    const left = f.read(monday);
    renameSync(f.path(monday), f.path('Other/Mine.md'));
    if (change === 'symbolic link') symlinkSync(f.path('Other/Mine.md'), f.path(monday));
    if (change === 'hard link') linkSync(f.path('Other/Mine.md'), f.path(monday));
    const undo = await f.gate.undo(run, f.recovery, true);
    assert.equal(undo.entries[0]!.state, 'conflict', change);
    assert.equal(f.read('Other/Mine.md'), left);
    assert.equal(f.exists(monday), change !== 'moved');
  }
});

test('Undo checks the text again right before it writes or trashes', async t => {
  const f = fixture(t);
  const run = await f.apply(f.append, f.create);
  for (const note of [monday, 'Shop/Handoff.md']) f.write(note, f.read(note));
  const { process, trash } = f.host;
  f.host.process = async (path, compare) => { f.write(path, 'Typed just now'); await process(path, compare); };
  f.host.trash = async (path, verify) => { f.write(path, 'Typed just now'); await trash(path, verify); };
  const undo = await f.gate.undo(run, f.recovery, true);
  assert.deepEqual(undo.entries.map(e => e.state), ['conflict', 'conflict']);
  for (const note of [monday, 'Shop/Handoff.md']) assert.equal(f.read(note), 'Typed just now');
  assert.deepEqual(f.trashed, []);
});

test('a crash while undoing a note that was saved again does not end Undo for it', async t => {
  const f = fixture(t);
  const run = await f.apply(f.append);
  f.write(monday, f.read(monday));
  let crashed: string | undefined;
  const path = join(f.history, run.id + '.json');
  const { process } = f.host;
  const left = f.read(monday);
  // The record as it was just before the write, with the note not yet changed.
  f.host.process = async () => { crashed = readFileSync(path, 'utf8'); throw new Error('Crash'); };
  await f.gate.undo(run, f.recovery);
  writeFileSync(path, crashed!);
  f.host.process = process;
  const restarted = new FileGate(f.options);
  const [saved] = restarted.history();
  assert.equal(saved!.entries[0]!.steps[0]!.state, 'done');
  assert.equal(f.read(monday), left);
  const undo = await restarted.undo(saved!, f.recovery);
  assert.equal(undo.entries[0]!.state, 'undone');
  assert.equal(f.read(monday), text);
});

test('Undo never trashes a move destination after a later edit', async t => {
  const f = fixture(t);
  const run = await f.apply(op('move', { file: f.file, folder: f.folder, name: 'Later.md' }));
  const moved = await f.gate.approve(run, f.control, [0]);
  f.write('Shop/Later.md', 'Later edit');
  const undo = await f.gate.undo(moved, f.recovery, true);
  assert.equal(undo.entries[0]!.state, 'conflict');
  assert.ok(!f.exists(monday));
  assert.equal(f.read('Shop/Later.md'), 'Later edit');
});

test('Stop between the two halves of a move leaves the source intact', async t => {
  const f = fixture(t);
  const run = await f.apply(op('move', { file: f.file, folder: f.folder, name: 'Later.md' }));
  f.control.changed = () => f.abort.abort();
  const stopped = await f.gate.approve(run, f.control, [0]);
  assert.equal(stopped.entries[0]!.state, 'stopped');
  assert.equal(f.read(monday), text);
  assert.equal(f.read('Shop/Later.md'), text);
  assert.deepEqual(f.trashed, []);
});

test('a move rechecks the other copy in the trash callback, including on Undo', async t => {
  for (const undo of [false, true]) {
    const f = fixture(t);
    const held = await f.apply(op('move', { file: f.file, folder: f.folder, name: 'Later.md' }));
    const run = undo ? await f.gate.approve(held, f.control, [0]) : held;
    const original = f.host.trash;
    f.host.trash = async (path, verify) => {
      f.write(undo ? monday : 'Shop/Later.md', 'Changed copy');
      await original(path, verify);
    };
    const result = undo ? await f.gate.undo(run, f.recovery, true) : await f.gate.approve(run, f.control, [0]);
    assert.equal(result.entries[0]!.state, 'conflict');
    assert.equal(f.read(undo ? 'Shop/Later.md' : monday), text);
  }
});

test('Undo keeps the only copy of a moved note when a crash left its old place unclear', async t => {
  for (const cut of ['approve', 'undo']) for (const taken of [true, false]) {
    const f = fixture(t), { trash } = f.host;
    const held = await f.apply(op('move', { file: f.file, folder: f.folder, name: 'Later.md' }));
    let reached = () => {};
    const cutOff = new Promise<void>(resolve => { reached = resolve; }), hang = () => { reached(); return new Promise<never>(() => {}); };
    if (cut === 'approve') {
      f.host.trash = async (path, verify) => { await trash(path, verify); await hang(); };
      void f.gate.approve(held, f.control, [0]);
    } else {
      const run = await f.gate.approve(held, f.control, [0]);
      Object.assign(f.gate, { change: hang });
      void f.gate.undo(run, f.recovery, true);
    }
    await cutOff;
    f.host.trash = trash;
    assert.ok(!f.exists(monday));
    if (taken) f.write(monday, 'My own note');
    const restarted = new FileGate(f.options), [saved] = restarted.history();
    const undo = await restarted.undo(saved!, f.recovery, true);
    if (taken) {
      assert.equal(f.read(monday), 'My own note');
      assert.equal(f.read('Shop/Later.md'), text);
      assert.notEqual(undo.entries[0]!.state, 'undone');
      assert.ok(undo.entries[0]!.message);
    } else assert.equal(f.read(f.exists(monday) ? monday : 'Shop/Later.md'), text);
  }
});

test('Undo of a move that was stopped halfway takes away the copy only while the original is there', async t => {
  for (const original of ['kept', 'edited', 'gone']) {
    const f = fixture(t);
    const held = await f.apply(op('move', { file: f.file, folder: f.folder, name: 'Later.md' }));
    f.control.changed = () => f.abort.abort();
    const run = await f.gate.approve(held, f.control, [0]);
    if (original === 'edited') f.write(monday, 'Later edit');
    if (original === 'gone') renameSync(f.path(monday), join(f.dir, 'elsewhere.md'));
    await f.gate.undo(run, { ...f.recovery, signal: new AbortController().signal }, true);
    assert.equal(f.exists('Shop/Later.md'), original !== 'kept');
    if (original !== 'gone') assert.equal(f.read(monday), original === 'kept' ? text : 'Later edit');
  }
});

test('Stop also cancels an earlier held operation', async t => {
  const f = fixture(t);
  f.control.changed = () => f.abort.abort();
  const run = await f.apply(op('delete', { file: f.file }), f.create);
  assert.equal(run.entries[0]!.state, 'stopped');
  await assert.rejects(f.gate.approve(run, { ...f.control, signal: new AbortController().signal }, [0]));
  assert.equal(f.read(monday), text);
});

test('before-image and intended hash are durable before writing; restart reconciles and never resumes', async t => {
  const f = fixture(t);
  let snapshot: Buffer | undefined;
  const process = f.host.process;
  f.host.process = async (path, compare) => {
    const name = readdirSync(f.history).find(n => n.endsWith('.json'))!;
    snapshot = readFileSync(join(f.history, name));
    await process(path, compare);
  };
  const run = await f.apply(f.append);
  assert.ok(snapshot);
  const step = JSON.parse(snapshot.toString().slice(65)).entries[0].steps[0];
  assert.equal(step.before.text, text);
  assert.equal(step.after.text, text + f.append.text);
  assert.equal(step.after.hash, run.entries[0]!.steps[0]!.after!.hash);
  assert.equal(step.state, 'writing');
  writeFileSync(join(f.history, run.id + '.json'), snapshot);
  const gate = new FileGate(f.options);
  const [recovered] = gate.history();
  assert.equal(recovered!.entries[0]!.state, 'interrupted');
  assert.equal(recovered!.entries[0]!.steps[0]!.state, 'uncertain');
  assert.equal(f.read(monday), text + f.append.text);
  await gate.undo(recovered!, f.recovery);
  assert.equal(f.read(monday), text + f.append.text);
});

test('history is owner-only and tampered local records and forged receipts do not authorize Undo', async t => {
  const f = fixture(t);
  const run = await f.apply(f.append);
  assert.equal(lstatSync(f.history).mode & 0o777, 0o700);
  for (const name of readdirSync(f.history)) assert.equal(lstatSync(join(f.history, name)).mode & 0o777, 0o600);
  await assert.rejects(f.gate.undo(structuredClone(run), f.recovery));
  const path = join(f.history, run.id + '.json');
  const original = readFileSync(path, 'utf8');
  writeFileSync(path, original.replace('Monday', 'Friday'));
  await assert.rejects(f.gate.undo(run, f.recovery), /Undo is not available/);
  writeFileSync(path, original);
  const tampered = f.gate.history()[0]!;
  tampered.entries[0]!.steps[0]!.before!.text = 'Forged';
  await assert.rejects(f.gate.undo(tampered, f.recovery));
  chmodSync(path, 0o644);
  assert.deepEqual(f.gate.history(), []);
  assert.ok(f.gate.historyProblems[0]?.includes(run.id + '.json'));
  assert.equal(f.read(monday), text + f.append.text);
});

test('full history refuses work before the first note write', async t => {
  const f = fixture(t);
  const file = join(f.history, 'older');
  writeFileSync(file, '');
  truncateSync(file, 32 * 1024 * 1024);
  await assert.rejects(f.apply(f.append, f.create), /history is full/);
  assert.equal(f.read(monday), text);
  assert.ok(!f.exists('Shop/Handoff.md'));
});

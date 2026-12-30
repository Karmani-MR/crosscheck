import assert from 'node:assert/strict';
import { CHANGE_SCHEMA, FileGate } from '../../src/agent-files';
import { fixture, monday, op, reply, test, text } from './fixture';

test('strict schema and all-or-nothing validation, including duplicate or escaped keys', async t => {
  const f = fixture(t);
  const schema = CHANGE_SCHEMA.properties.operations.items;
  assert.deepEqual(schema.required, Object.keys(schema.properties));
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(CHANGE_SCHEMA.required, Object.keys(CHANGE_SCHEMA.properties));
  for (const bad of ['null', '[]', '{}', 'partial', '```json\n{}\n```', '{"reply":"","operations":null}', '{"reply":"","operations":[null]}',
    '{"reply":"","operations":[],"extra":true}', '{"reply":"","operations":[],"operati\\u006fns":[]}',
    '{"reply":"","operations":[{"kind":"move","kind":"delete"}]}', '{"reply":"","operations":[]}\n{}',
    // The words are part of the answer: without them, or with something else in their place, nothing is used.
    '{"operations":[]}', '{"reply":null,"operations":[]}', '{"reply":["x"],"operations":[]}', '{"reply":"a","repl\\u0079":"b","operations":[]}']) {
    await assert.rejects(f.gate.apply(f.preview(), bad, f.control));
  }
  for (const extra of [{ kind: 'run' }, { kind: 'delete' }, { text: null }, { file: null }, { file: 'any' },
    { folder: 'extra' }, { removeProperties: true }, { removeProperties: ['tags'] }, { authorized: true },
    { command: 'anything' }]) {
    const p = f.preview();
    const raw = JSON.stringify({ reply: '', operations: [{ ...f.create, folder: p.folders[0]!.id },
      { ...f.append, file: p.files[0]!.id, ...extra }] });
    await assert.rejects(f.gate.apply(p, raw, f.control));
  }
  assert.ok(!f.exists('Shop/Handoff.md'));
  const mixed = await f.apply(f.create, { ...f.append, text: '---\ncrosscheck: 2\n---\ntext' });
  assert.deepEqual(mixed.entries.map(e => e.state), ['applied', 'conflict']);
  assert.equal(f.read(monday), text);
});

test('safe changes continue past a pending deletion; approval is bound to the exact receipt', async t => {
  const f = fixture(t);
  const held = await f.apply(op('delete', { file: f.file }), f.create);
  assert.deepEqual(held.decisionIds, ['d1']);
  assert.deepEqual(held.entries.map(e => e.state), ['held', 'applied']);
  assert.equal(held.entries[0]!.steps[0]!.before!.text, text);
  assert.equal(held.entries[0]!.steps[0]!.after, null);
  assert.equal(f.read(monday), text);
  assert.equal(f.read('Shop/Handoff.md'), f.create.text);
  await assert.rejects(f.gate.approve(structuredClone(held), f.control, [0]));
  const receipt = await f.gate.approve(held, f.control, [0]);
  assert.deepEqual(f.trashed, [monday]);
  await assert.rejects(f.gate.approve(held, f.control, [0]));
  const undo = await f.gate.undo(receipt, f.recovery);
  assert.equal(f.read(monday), text);
  assert.ok(f.exists('Shop/Handoff.md'));
  await f.gate.undo(undo, f.recovery, true);
  assert.deepEqual(f.trashed, [monday, 'Shop/Handoff.md']);
});

test('an open note refuses the whole selection without spending approval', async t => {
  const f = fixture(t);
  const held = await f.apply({ ...f.create, text: '---\nsemester: fall\n---\nBody' }, op('delete', { file: f.file }));
  f.busy.add(monday);
  await assert.rejects(f.gate.approve(held, f.control, [0, 1], ['semester']), /Close the note/);
  assert.deepEqual(f.gate.history(), [held]);
  assert.ok(!f.exists('Shop/Handoff.md'));
  assert.ok(!f.exists('../history/properties'));
  assert.equal(f.read(monday), text);
  assert.deepEqual(f.trashed, []);
  f.busy.delete(monday);
  const approved = await f.gate.approve(held, f.control, [0, 1], ['semester']);
  assert.deepEqual(approved.entries.map(e => e.state), ['applied', 'applied']);
  assert.deepEqual(f.trashed, [monday]);
});

test('decide one held entry at a time, including after restart, without granting neighboring properties', async t => {
  const f = fixture(t);
  const field = (name: string) => ({ ...f.create, name: name + '.md', text: '---\n' + name + ': fall\n---\nBody' });
  const held = await f.apply(op('delete', { file: f.file }), field('semester'), field('cohort'), f.create);
  assert.deepEqual(held.entries.map(e => e.state), ['held', 'held', 'held', 'applied']);
  for (const invalid of [[], [0, 0], [0, -1], [1.5], [0, 4], [0, 3], [NaN], ['0'] as unknown as number[]]) {
    await assert.rejects(f.gate.approve(held, f.control, invalid));
    await assert.rejects(f.gate.leaveOut(held, f.control, invalid));
  }
  await assert.rejects(f.gate.approve(held, f.control, [1], ['cohort']));
  await assert.rejects(f.gate.leaveOut(held, { ...f.control, authorized: () => false }, [0]));
  assert.deepEqual(f.gate.history(), [held]);
  assert.ok(!f.exists('Shop/semester.md'));
  const approved = await f.gate.approve(held, f.control, [1], ['semester']);
  assert.deepEqual(approved.entries.map(e => e.state), ['held', 'applied', 'held', 'applied']);
  assert.equal(f.read('Shop/semester.md'), field('semester').text);
  await assert.rejects(f.gate.leaveOut(held, f.control, [0]), /stale/);
  const changed: string[] = [];
  const left = await f.gate.leaveOut(approved, { ...f.control, changed: path => changed.push(path) }, [0]);
  assert.deepEqual(changed, []);
  assert.deepEqual(left.entries.map(e => e.state), ['left-out', 'applied', 'held', 'applied']);
  assert.deepEqual(f.trashed, []);
  assert.equal(f.read(monday), text);
  assert.ok(!f.exists('Shop/cohort.md'));
  const restarted = new FileGate(f.options);
  const [saved] = restarted.history();
  assert.deepEqual(saved, left);
  await assert.rejects(restarted.approve(saved!, f.control, [0, 2]));
  await assert.rejects(restarted.leaveOut(saved!, f.control, [0]));
  const finished = await restarted.approve(saved!, f.control, [2]);
  assert.deepEqual(finished.entries.map(e => e.state), ['left-out', 'applied', 'applied', 'applied']);
  assert.equal(f.read(monday), text);
  const p = restarted.preview(f.grants, []);
  const next = await restarted.apply(p, reply(...['semester', 'cohort'].map(key =>
    ({ ...field(key), folder: p.folders[0]!.id, name: key + '2.md' }))), f.control);
  assert.deepEqual(next.entries.map(e => e.state), ['applied', 'held']);
});

test('stop, conflict and a busy gate never decide another pending deletion', async t => {
  for (const outcome of ['stop', 'conflict', 'busy']) {
    const f = fixture(t);
    const run = await f.apply(op('delete', { file: f.file }),
      { ...f.create, text: '---\nsemester: fall\n---\nBody' });
    if (outcome === 'stop') f.abort.abort();
    if (outcome === 'conflict') f.write('Shop/Handoff.md', 'Mine');
    const approving = f.gate.approve(run, f.control, [1], ['semester']);
    if (outcome === 'busy') await assert.rejects(f.gate.leaveOut(run, f.control, [0]), /in progress/);
    const current = await approving;
    assert.deepEqual(current.entries[0], run.entries[0]);
    assert.equal(current.entries[1]!.state, outcome === 'stop' ? 'stopped' : outcome === 'busy' ? 'applied' : 'conflict');
    assert.deepEqual(f.trashed, []);
    if (outcome !== 'busy') assert.ok(!f.exists('../history/properties'));
    const control = { ...f.control, signal: new AbortController().signal };
    const deleted = await f.gate.approve(current, control, [0]);
    assert.deepEqual(f.trashed, [monday]);
    assert.equal(deleted.entries[0]!.state, 'applied');
  }
});

test('one review handles a move, a lossy edit and an overwrite, without pausing independent work', async t => {
  const f = fixture(t);
  f.write('Shop/April/Plan.md', 'Plan\nMore details');
  f.write('Shop/Copy.md', 'Original');
  const p = f.preview([monday, 'Shop/April/Plan.md', 'Shop/Copy.md']);
  const folder = p.folders[0]!.id;
  const held = await f.gate.apply(p, reply(
    op('move', { file: p.files[0]!.id, folder, name: 'Later.md' }),
    op('replace', { file: p.files[1]!.id, text: 'Shorter' }),
    { ...f.create, folder, name: 'Copy.md' }, { ...f.create, folder },
  ), f.control);
  assert.deepEqual(held.entries.map(e => e.state), ['held', 'held', 'held', 'applied']);
  assert.equal(f.read('Shop/Copy.md'), 'Original');
  assert.ok(!f.exists('Shop/Later.md'));
  const done = await f.gate.approve(held, f.control, [0, 1, 2]);
  assert.equal(f.read('Shop/Later.md'), text);
  assert.ok(!f.exists(monday));
  assert.equal(f.read('Shop/April/Plan.md'), 'Shorter');
  assert.equal(f.read('Shop/Copy.md'), f.create.text);
  await f.gate.undo(done, f.recovery, true);
  assert.equal(f.read(monday), text);
  assert.ok(!f.exists('Shop/Later.md'));
  assert.equal(f.read('Shop/April/Plan.md'), 'Plan\nMore details');
  assert.equal(f.read('Shop/Copy.md'), 'Original');
});

test('a new destination collision never silently expands the set of selected files', async t => {
  const f = fixture(t);
  f.write('Shop/Handoff.md', 'Written elsewhere');
  const receipt = await f.apply(f.create, f.append);
  assert.deepEqual(receipt.entries.map(e => e.state), ['conflict', 'applied']);
  await assert.rejects(f.gate.approve(receipt, f.control, [0]));
  assert.equal(f.read('Shop/Handoff.md'), 'Written elsewhere');
});

test('a destination appearing while the earlier edit runs cannot be overwritten', async t => {
  const f = fixture(t);
  f.control.changed = () => f.write('Shop/Handoff.md', 'Mine');
  const receipt = await f.apply(f.append, f.create);
  assert.equal(receipt.entries[1]!.state, 'conflict');
  assert.equal(f.read('Shop/Handoff.md'), 'Mine');
});

test('existing properties survive both omissions and ordinary edits; named property removals wait', async t => {
  const f = fixture(t);
  const header = '\ufeff---\r\nowner: Alex\r\ncost: 100\r\ntags:\r\n  - bookings\r\n---\r\n';
  f.write(monday, header + text);
  const run = async (body: string, removeProperties: string[] = []) => {
    const p = f.preview();
    return f.gate.apply(p, reply(op('replace', { file: p.files[0]!.id, text: body, removeProperties })), f.control);
  };
  const next = text + '- New task\n';
  await run(next);
  assert.equal(f.read(monday), header + next);
  const edit = await run('---\r\nowner: Kim\r\n---\r\n' + next);
  assert.equal(edit.entries[0]!.state, 'applied');
  const updated = header.replace('Alex', 'Kim') + next;
  assert.equal(f.read(monday), updated);
  const pending = await run(next, ['cost']);
  assert.equal(pending.entries[0]!.state, 'held');
  assert.equal(f.read(monday), updated);
  await f.gate.approve(pending, f.control, [0]);
  assert.equal(f.read(monday), updated.replace('cost: 100\r\n', ''));
  await assert.rejects(run('---\ncrosscheck: 2\n---\n' + next));
  await assert.rejects(run(next, ['crosscheck']));
});

test('new active syntax, plugin-controlled properties and changes inside active blocks wait', async t => {
  const f = fixture(t);
  for (const body of ['```dataviewjs\nexample\n```', '<%* example %>', '`$= example`', '  $= example',
    '![image](https://example.com/note.png)', '<script>example</script>', '%%comment%%',
    '---\ncssclasses: wide\n---\nShop', '---\npublish: true\n---\nShop', '---\nprice: `$= example`\n---\nShop']) {
    const p = f.preview();
    const receipt = await f.gate.apply(p, reply({ ...f.create, folder: p.folders[0]!.id, text: body }), f.control);
    assert.equal(receipt.entries[0]!.state, 'held', body);
    assert.ok(!f.exists('Shop/Handoff.md'));
  }
  f.write(monday, '```dataviewjs\nOpen');
  const p = f.preview();
  const receipt = await f.gate.apply(p, reply({ ...f.append, file: p.files[0]!.id }), f.control);
  assert.equal(receipt.entries[0]!.state, 'held');
});

test('whole-line additions go through; removals, repeated-line loss and reordering do not', async t => {
  for (const [body, state] of [['A\nMore\nB\nB\n', 'applied'], ['A\nB\n', 'held'], ['B\nA\nB\n', 'held'],
    ['A\nBC\nB\n', 'held'], ['A\nC\nB\n', 'held'], ['', 'held']]) {
    const f = fixture(t);
    f.write(monday, 'A\nB\nB\n');
    const p = f.preview();
    const receipt = await f.gate.apply(p, reply(op('replace', { file: p.files[0]!.id, text: body! })), f.control);
    assert.equal(receipt.entries[0]!.state, state);
  }
});

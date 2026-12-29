import assert from 'node:assert/strict';
import test from 'node:test';
import { CHANGE_SCHEMA } from '../../src/agent-files';
import { fixture, monday, op, reply, text } from './fixture';

test('strict schema and all-or-nothing validation, including duplicate or escaped keys', async t => {
  const f = fixture(t);
  const schema = CHANGE_SCHEMA.properties.operations.items;
  assert.deepEqual(schema.required, Object.keys(schema.properties));
  assert.equal(schema.additionalProperties, false);
  for (const bad of ['null', '[]', '{}', 'partial', '```json\n{}\n```', '{"operations":null}', '{"operations":[null]}',
    '{"operations":[],"extra":true}', '{"operations":[],"operati\\u006fns":[]}',
    '{"operations":[{"kind":"move","kind":"delete"}]}', '{"operations":[]}\n{}']) {
    await assert.rejects(f.gate.apply(f.preview(), bad, f.control));
  }
  for (const extra of [{ kind: 'run' }, { kind: 'delete' }, { text: null }, { file: null }, { file: 'any' },
    { folder: 'extra' }, { removeProperties: true }, { removeProperties: ['tags'] }, { authorized: true },
    { command: 'anything' }]) {
    const p = f.preview();
    const raw = JSON.stringify({ operations: [{ ...f.create, folder: p.folders[0]!.id },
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
  await assert.rejects(f.gate.approve(structuredClone(held), f.control));
  const receipt = await f.gate.approve(held, f.control);
  assert.deepEqual(f.trashed, [monday]);
  await assert.rejects(f.gate.approve(held, f.control));
  const undo = await f.gate.undo(receipt, f.control);
  assert.equal(f.read(monday), text);
  assert.ok(f.exists('Shop/Handoff.md'));
  await f.gate.undo(undo, f.control, true);
  assert.deepEqual(f.trashed, [monday, 'Shop/Handoff.md']);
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
  const done = await f.gate.approve(held, f.control);
  assert.equal(f.read('Shop/Later.md'), text);
  assert.ok(!f.exists(monday));
  assert.equal(f.read('Shop/April/Plan.md'), 'Shorter');
  assert.equal(f.read('Shop/Copy.md'), f.create.text);
  await f.gate.undo(done, f.control, true);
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
  await f.gate.approve(receipt, f.control);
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
  await f.gate.approve(pending, f.control);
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
    ['A\nBC\nB\n', 'applied'], ['A\nC\nB\n', 'applied'], ['', 'held']]) {
    const f = fixture(t);
    f.write(monday, 'A\nB\nB\n');
    const p = f.preview();
    const receipt = await f.gate.apply(p, reply(op('replace', { file: p.files[0]!.id, text: body! })), f.control);
    assert.equal(receipt.entries[0]!.state, state);
  }
});

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { FileGate } from '../../src/agent-files';
import { noteName } from '../../src/agent-files/guard';
import { fixture, monday, op, reply, test, text } from './fixture';

const cap = '1\ufe0f\u20e3 Inbox';
const party = '\u{1f389} Party.md', other = '\u{1f389}\ufe0f Party.md';
const invisible = ['\u115f', '\u1160', '\u034f', '\ufe0f', '\u2800', '\u180b', '\u{e0100}', '\u{13441}', '\u{13442}', '\u{16fe4}'];

test('A disguised reserved folder does not grant access even when it is already on disk', t => {
  const f = fixture(t);
  const folder = 'Crosscheck\u034f answers';
  mkdirSync(f.path(folder));
  f.write(folder + '/Example.md', 'Private fixture');
  assert.throws(() => f.gate.bind(folder, true, false), /reserved/);
  assert.deepEqual(f.gate.selectableFolders([folder]), []);
});

test('A disguised reserved note cannot be read from an existing grant', t => {
  const f = fixture(t);
  for (const name of ['AGENTS\ufe0f.md', 'C\u034fLAUDE.md', 'Team.instruc\ufe00tions.md']) {
    const path = 'Shop/' + name;
    f.write(path, 'Private fixture');
    assert.throws(() => f.preview([path]), /reserved/);
    const p = f.preview([path, monday]);
    assert.deepEqual(p.files.map(item => item.path), [monday]);
    assert.match(p.skipped![0]!.message, /reserved/);
    assert.ok(!JSON.stringify(f.gate.packet(p, f.control)).includes('Private fixture'));
  }
});

test('Compatibility: every single-character addition accepted in a 49f58e0 folder remains valid', () => {
  // The same component rule runs on each folder and on the note before its extension check.
  const first = /^[\p{L}\p{N}\p{Sc}\p{Extended_Pictographic}()_¿¡-]$/u;
  const later = /^[\p{L}\p{M}\p{N}\p{Sc}\p{Extended_Pictographic} &!,()'’+%_.=;@–—“”，。、¿¡-]$/u;
  for (let c = 0; c <= 0x10ffff; c++) {
    const ch = String.fromCodePoint(c);
    if (!later.test(ch)) continue;
    for (const name of [first.test(ch) ? ch + 'x' : '', 'A' + ch + 'x']) {
      if (!name || name.normalize('NFKC') !== name.replace(/，/g, ',')) continue;
      noteName(name + '.md');
    }
  }
});

test('Existing names, including a keycap folder and a stray selector, keep their grants, edits and Undo after reload', async t => {
  const f = fixture(t);
  for (const folder of [cap, 'Shelf\ufe0f']) {
    const path = folder + '/Diary\ufe0f.md';
    mkdirSync(f.path(folder));
    f.write(path, 'Original');
    const grants = [...f.grants, f.gate.bind(folder, true, true)];
    const p = f.gate.preview(grants, [path, monday]);
    assert.equal(p.skipped, undefined);
    assert.equal(f.gate.packet(p, f.control).files.length, 2);
    const receipt = await f.gate.apply(p, reply(op('delete', { file: p.files[0]!.id })), f.control);
    const removed = await f.gate.approve(receipt, f.control, [0]);
    assert.equal(removed.entries[0]!.state, 'applied');
    assert.equal(f.exists(path), false);
    const again = new FileGate(f.options);
    const saved = again.history().find(h => h.id === receipt.id)!;
    assert.equal((await again.undo(saved, f.recovery)).entries[0]!.state, 'undone');
    assert.equal(f.read(path), 'Original');
  }
});

test('Allow regular emoji, digit keycaps, joined and modified emoji, and Mongolian and Han selectors', async t => {
  const f = fixture(t);
  for (const label of [...[...'0123456789'].map(c => c + '\ufe0f\u20e3 Inbox'),
    '\u2764\ufe0f Plan', '\u2708\ufe0e Travel', '\u{1f469}\u200d\u{1f4bb} Dev',
    '\u{1f44d}\u{1f3fd} Done', '\u{1f1e9}\u{1f1ea} Berlin', 'ᠮᠣᠩ\u180bᠭᠣᠯ', '葛\u{e0100}城', '山\ufe00水',
    'يوميات العمل', 'कार्य योजना', 'แผนงาน', 'יומן עבודה']) {
    mkdirSync(f.path(label));
    f.gate.bind(label);
    const p = f.preview(), name = label + '.md';
    const r = await f.gate.apply(p, reply({ ...f.create, name, folder: p.folders[0]!.id }), f.control);
    assert.equal(r.entries[0]!.state, 'applied', name);
    assert.equal(f.read('Shop/' + name), f.create.text);
  }
  for (const bad of ['# Work.md', '* Work.md', '#\ufe0f Work.md', '*\u20e3 Work.md', 'a\u200db.md']) {
    assert.throws(() => noteName(bad));
  }
});

for (const symbol of ['#', '*']) test('Keep existing keycap paths and Undo but refuse new names containing ' + symbol, async t => {
  const f = fixture(t);
  const cap = symbol + '\ufe0f\u20e3', folder = 'Shop/' + cap + ' Inbox', existing = folder + '/' + cap + ' Entry.md';
  mkdirSync(f.path(folder));
  f.write(existing, 'Original');
  f.gate.bind(folder, true, true);
  const p = f.preview([existing]);
  const held = await f.gate.apply(p, reply(op('delete', { file: p.files[0]!.id })), f.control);
  const deleted = await f.gate.approve(held, f.control, [0]);
  assert.equal(f.exists(existing), false);
  assert.equal((await f.gate.undo(deleted, f.recovery)).entries[0]!.state, 'undone');
  assert.equal(f.read(existing), 'Original');
  for (const kind of ['create', 'move'] as const) {
    const preview = f.preview(), name = 'New ' + cap + '.md';
    const item = op(kind, { name, folder: preview.folders[0]!.id, ...(kind === 'create' ? { text: 'New' } : { file: preview.files[0]!.id }) });
    await assert.rejects(f.gate.apply(preview, reply(item), f.control), /name/);
    assert.equal(f.exists('Shop/' + name), false);
  }
});

test('New create and move names reject stray invisible marks, including in reserved names', async t => {
  const f = fixture(t);
  for (const mark of invisible) for (const base of ['Diary', 'AGENTS']) for (const kind of ['create', 'move'] as const) {
    const p = f.preview(), name = base + mark + '.md';
    const item = op(kind, { name, folder: p.folders[0]!.id, ...(kind === 'create' ? { text: 'New' } : { file: p.files[0]!.id }) });
    await assert.rejects(f.gate.apply(p, reply(item), f.control), /visible name|reserved/);
    assert.equal(f.exists('Shop/' + name), false);
  }
  assert.deepEqual(f.gate.history(), []);
});

test('A second selector is not part of an emoji, Mongolian letter or Han character', async t => {
  for (const name of ['ᠮ\u180b\u180b.md', '山\ufe00\ufe00.md', '\u2764\ufe0f\ufe0f.md']) {
    const f = fixture(t);
    await assert.rejects(f.apply({ ...f.create, name }), /visible name/);
  }
});

test('No create or move beside a look-alike, in either direction; the originals remain untouched', async t => {
  for (const [have, make] of [[party, other], [other, party], ['\u2764\ufe0f Plan.md', '\u2764 Plan.md'],
    ['山.md', '山\ufe00.md'], ...invisible.map(c => ['Diary' + c + '.md', 'Diary.md'] as const)] as const) {
    const f = fixture(t);
    f.write('Shop/' + have, 'Mine');
    for (const kind of ['create', 'move'] as const) {
      const p = f.preview();
      const item = op(kind, { name: make, folder: p.folders[0]!.id, ...(kind === 'create' ? { text: 'New' } : { file: p.files[0]!.id }) });
      await assert.rejects(f.gate.apply(p, reply(item), f.control), /looks the same|ambiguous spelling/i);
    }
    assert.equal(f.read('Shop/' + have), 'Mine');
    assert.equal(f.read(monday), text);
  }
});

test('A single response cannot propose two visually identical new notes', async t => {
  const f = fixture(t);
  await assert.rejects(f.apply({ ...f.create, name: party }, { ...f.create, name: other }), /ambiguous spelling/);
  assert.equal(f.exists('Shop/' + party), false);
  assert.equal(f.exists('Shop/' + other), false);
});

test('A look-alike arriving after proposal blocks approval before the original is trashed', async t => {
  const f = fixture(t);
  const pending = await f.apply(op('move', { name: party, folder: f.folder, file: f.file }));
  assert.equal(pending.entries[0]!.state, 'held');
  f.write('Shop/' + other, 'Mine');
  const finished = await f.gate.approve(pending, f.control, [0]);
  assert.equal(finished.entries[0]!.state, 'conflict');
  assert.equal(f.read('Shop/' + other), 'Mine');
  assert.equal(f.read(monday), text);
  assert.deepEqual(f.trashed, []);
});

test('Protected folder and descendants match with or without selectors, but a grant still needs the exact path', t => {
  for (const [actual, setting] of [['\u2764\ufe0f Plan', '\u2764 Plan'], ['\u2764 Plan', '\u2764\ufe0f Plan'],
    ['Private\u{13442}', 'Private'], [cap, '1\u20e3 Inbox']] as const) {
    const f = fixture(t), folder = 'Shop/' + actual;
    mkdirSync(f.path(folder + '/April'), { recursive: true });
    f.gate.bind(folder);
    assert.throws(() => f.gate.bind('Shop/' + setting));
    f.excluded.push('Shop/' + setting);
    assert.throws(() => f.gate.bind(folder), /protected/);
    assert.throws(() => f.gate.bind(folder + '/April'), /protected/);
    assert.deepEqual(f.gate.selectableFolders([folder, folder + '/April']), []);
  }
});

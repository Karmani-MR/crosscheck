import { test } from './fixture';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Guard } from '../../src/agent-files/guard';
import { Organization, type OrganizationHost } from '../../src/agent-files/organize';

// No installed vault or plugin. The host below is single-writer and only for this fixture.
function demo(text = '# Kayaks\r\nA blue one.') {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'organize-')));
  const at = (p: string) => join(root, p), read = (p: string) => readFileSync(at(p), 'utf8');
  for (const dir of ['Shop', 'Archive', 'Private']) mkdirSync(at(dir));
  const from = 'Shop/Kayaks.md', target = 'Shop/Tours.md';
  writeFileSync(at(from), text);
  writeFileSync(at(target), 'Guided trips');
  const state = { allow: true, busy: false, revision: 'one', target, beforeWrite: () => {}, afterWrite: () => {}, writes: 0 };
  const host: OrganizationHost = {
    revision: () => state.revision, allowed: () => state.allow, busy: () => state.busy,
    resolves: () => state.target, parseYaml: () => ({}),
    async process(path, compare, committed) {
      state.beforeWrite();
      const next = compare(read(path));
      writeFileSync(at(path), next); state.writes++;
      committed(); state.afterWrite();
    },
    async renameExclusive(old, next, verify, committed) {
      state.beforeWrite();
      verify();
      assert.equal(existsSync(at(next)), false);
      renameSync(at(old), at(next)); state.writes++;
      committed(); state.afterWrite();
    },
  };
  const guard = new Guard(root, () => ['Private']);
  const org = new Organization(guard, host, [from, target], ['Archive']);
  const { notes, folders } = org.choices();
  const note = notes[0]!.id;
  return { org, at, from, text, target, read, host, state, guard,
    move: { kind: 'move', note, folder: folders[0]!.id },
    rename: { kind: 'rename', note, name: 'Boats.md' },
    tag: { kind: 'tag', note, tag: 'trips/summer' },
    link: { kind: 'link', note, target: notes[1]!.id } };
}

test('exact local previews, one user action, and independent Undo on a disposable vault', async () => {
  const cases = [
    ['move', 'Archive/Kayaks.md', ''], ['rename', 'Shop/Boats.md', ''],
    ['tag', 'Shop/Kayaks.md', '#trips/summer'], ['link', 'Shop/Kayaks.md', '[[Shop/Tours.md]]'],
  ] as const;
  await Promise.all(cases.map(async ([kind, to, line]) => {
    const d = demo(), view = d.org.preview(d[kind]);
    assert.ok(Object.isFrozen(view));
    assert.deepEqual([view.from, view.to, view.before, view.after], [d.from, to, d.text, d.text + (line ? '\r\n' + line + '\r\n' : '')]);
    assert.equal(d.state.writes, 0);
    await assert.rejects(d.org.approve({ ...view }));
    const approved = d.org.approve(view);
    await assert.rejects(d.org.approve(view));
    const receipt = await approved;
    assert.equal(d.read(to), view.after);
    assert.equal(existsSync(d.at(d.from)), to === d.from);
    assert.equal(d.read(d.target), 'Guided trips');
    assert.equal(d.state.writes, 1);
    await assert.rejects(d.org.undo(receipt), /Review/);
    await wait(850);
    await assert.rejects(d.org.undo({ ...receipt }));
    await d.org.undo(receipt);
    assert.equal(d.read(d.from), d.text);
    assert.equal(existsSync(d.at(to)), to === d.from);
    assert.equal(d.state.writes, 2);
    await assert.rejects(d.org.undo(receipt));
  }));
});

test('only selected IDs; no deletion, overwrite, hidden paths, arbitrary edits or permissions', () => {
  const d = demo();
  for (const op of [
    null, [d.tag], { ...d.tag, approved: true }, { ...d.rename, kind: 'delete' }, { ...d.move, folder: 'Private' },
    { ...d.tag, note: d.from }, { ...d.tag, tag: 'summer\n![[other]]' }, { ...d.link, target: d.tag.note },
    ...['../Bad.md', 'AGENTS.md', 'Tours.md', 'tours.md', 'A\u200bB.md', '.hidden.md', 'Other.txt'].map(name => ({ ...d.rename, name })),
  ]) assert.throws(() => d.org.preview(op));
  assert.throws(() => new Organization(d.guard, d.host, [d.from], ['Private']));
  d.host.renameExclusive = undefined;
  assert.throws(() => d.org.preview(d.move));
  assert.equal(d.state.writes, 0);
});

test('opt-outs, links on disk, stale previews, a closed session and a changed selection fail closed', async () => {
  const blocked = demo('---\ncrosscheck-context: false\n---\nKayaks');
  assert.throws(() => blocked.org.preview(blocked.tag));
  const d = demo(), first = d.org.preview(d.tag);
  d.org.preview(d.link);
  await assert.rejects(d.org.approve(first));
  const second = d.org.preview(d.link);
  d.org.dismiss();
  await assert.rejects(d.org.approve(second));
  const third = d.org.preview(d.move);
  renameSync(d.at('Archive'), d.at('Spare'));
  symlinkSync(d.at('Private'), d.at('Archive'));
  await assert.rejects(d.org.approve(third));
  const last = d.org.preview(d.tag);
  d.org.close();
  await assert.rejects(d.org.approve(last));
  assert.equal(d.state.writes, 0);
});

test('repeat checks inside the write boundary, including on destination collision and a changed link target', async () => {
  for (const cause of ['permissions', 'editor', 'revision', 'collision', 'draft', 'link', 'closed']) {
    const d = demo(), view = d.org.preview(cause === 'collision' ? d.move : d.link);
    d.state.beforeWrite = () => {
      if (cause === 'permissions') d.state.allow = false;
      if (cause === 'editor') d.state.busy = true;
      if (cause === 'revision') d.state.revision = 'another';
      if (cause === 'collision') writeFileSync(d.at(view.to), 'Existing');
      if (cause === 'draft') writeFileSync(d.at(d.from), 'Later edit');
      if (cause === 'link') d.state.target = 'Another.md';
      if (cause === 'closed') d.org.close();
    };
    await assert.rejects(d.org.approve(view), cause);
    assert.equal(d.state.writes, 0);
    assert.equal(d.read(d.from), cause === 'draft' ? 'Later edit' : d.text);
    if (cause === 'collision') assert.equal(d.read(view.to), 'Existing');
  }
});

test('a second press cannot approve another change; Undo never erases a later edit', async () => {
  const d = demo(), receipt = await d.org.approve(d.org.preview(d.tag));
  const next = d.org.preview(d.link);
  await assert.rejects(d.org.approve(next));
  writeFileSync(d.at(d.from), 'New wording');
  await wait(850);
  await assert.rejects(d.org.undo(receipt));
  assert.equal(d.read(d.from), 'New wording');
  assert.equal(d.state.writes, 1);
});

test('selected IDs and post-write receipts never adopt a replacement with identical bytes', async () => {
  const d = demo();
  renameSync(d.at(d.from), d.at('Spare.md'));
  writeFileSync(d.at(d.from), d.text);
  assert.throws(() => d.org.preview(d.tag));
  for (const op of ['move', 'tag'] as const) {
    const x = demo(), view = x.org.preview(x[op]);
    x.state.afterWrite = () => {
      renameSync(x.at(view.to), x.at('Spare.md'));
      writeFileSync(x.at(view.to), view.after);
    };
    await assert.rejects(x.org.approve(view), /may have been applied/);
    assert.equal(x.state.writes, 1);
  }
});

test('a move must be authorized in both directions before it is offered', () => {
  const d = demo();
  d.host.allowed = (path, action) => path !== d.from || action !== 'destination';
  assert.throws(() => d.org.preview(d.move));
  d.host.allowed = (path, action) => path !== 'Archive/Kayaks.md' || action !== 'edit';
  assert.throws(() => d.org.preview(d.move));
  assert.equal(d.state.writes, 0);
});

test('a lookalike sibling blocks a move before review or if it arrives during approval', async () => {
  const d = demo(), sibling = 'Shop/Kaya\u200bks.md';
  writeFileSync(d.at(sibling), 'Another file');
  assert.throws(() => d.org.preview(d.rename), /prevent Undo/);
  const x = demo(), view = x.org.preview(x.move);
  x.state.beforeWrite = () => writeFileSync(x.at(sibling), 'Another file');
  await assert.rejects(x.org.approve(view));
  assert.equal(x.state.writes, 0);
  assert.equal(x.read(x.from), x.text);
});

test('a pinned read refuses a changed stamp before decoding the replacement', () => {
  const d = demo(), dir = d.guard.bind('Shop', true, false);
  const stamp = d.guard.noteStamp(dir, 'Kayaks.md')!;
  renameSync(d.at(d.from), d.at('Old.md'));
  writeFileSync(d.at(d.from), Buffer.from([255]));
  assert.throws(() => d.guard.read(dir, 'Kayaks.md', stamp), /before it could be read/);
  assert.throws(() => d.guard.read(dir, 'Kayaks.md'), /UTF-8/);
});

test('no post-write body read after revocation, and no rename if the old name cannot be restored', async () => {
  for (const close of [true, false]) {
    const d = demo(), view = d.org.preview(d.tag);
    let reads = 0;
    d.state.afterWrite = () => {
      if (close) d.org.close(); else d.state.allow = false;
      d.guard.read = () => { reads++; return null; };
    };
    // Left out after the write: it stands, and its Undo waits. A closed chat keeps no Undo.
    if (close) await assert.rejects(d.org.approve(view), /may have been applied/);
    else assert.ok(d.org.canUndo(await d.org.approve(view)));
    assert.equal(reads, 0);
  }
  const d = demo(), name = 'Shop/Key#\uFE0F\u20E3.md';
  writeFileSync(d.at(name), 'Temporary example');
  const org = new Organization(d.guard, d.host, [name], []);
  assert.throws(() => org.preview({ ...d.rename, note: org.choices().notes[0]!.id }));
});

test('a move into a new folder makes it on approval, and Undo removes it only if it is still empty', async () => {
  for (const left of [false, true]) {
    const d = demo(), org = new Organization(d.guard, d.host, [d.from], [], 'Archive/Trips'), { notes, folders } = org.choices();
    const view = org.preview({ kind: 'move', note: notes[0]!.id, folder: folders[0]!.id });
    assert.deepEqual([view.to, view.makes], ['Archive/Trips/Kayaks.md', 'Archive/Trips']);
    assert.ok(!existsSync(d.at('Archive/Trips')), 'not before approval');
    const receipt = await org.approve(view);
    assert.equal(d.read('Archive/Trips/Kayaks.md'), d.text);
    if (left) writeFileSync(d.at('Archive/Trips/Mine.md'), 'mine');
    await wait(850);
    assert.deepEqual(await org.undo(receipt), { folder: 'Archive/Trips', removed: !left });
    assert.equal(d.read(d.from), d.text);
    assert.equal(existsSync(d.at('Archive/Trips')), left);
    if (left) assert.equal(d.read('Archive/Trips/Mine.md'), 'mine');
  }
});

test('a new folder is refused if its name is taken, protected or not a plain name, and none is left after a failed move', async () => {
  const d = demo();
  for (const path of ['Archive', 'archive', 'Private/New', 'Nowhere/New', '../Out', '.hidden', 'AGENTS', 'Archive/a/../b', 'Shop/Kayaks.md'])
    assert.throws(() => new Organization(d.guard, d.host, [d.from], [], path), path);
  const org = new Organization(d.guard, d.host, [d.from], [], 'Trips'), { notes, folders } = org.choices(), move = { kind: 'move', note: notes[0]!.id, folder: folders[0]!.id };
  // Taken between the preview and the press: left alone.
  let view = org.preview(move);
  mkdirSync(d.at('Trips'));
  await assert.rejects(org.approve(view));
  assert.ok(existsSync(d.at('Trips')) && existsSync(d.at(d.from)));
  rmdirSync(d.at('Trips'));
  await wait(850);
  view = org.preview(move);
  d.host.renameExclusive = async (_from, _to, verify) => { verify(); throw new Error('no'); };
  await assert.rejects(org.approve(view));
  assert.ok(!existsSync(d.at('Trips')), 'the empty folder it made is taken away');
  assert.equal(d.read(d.from), d.text);
});

test('a new folder deeper than may be used is refused before anything is made', async () => {
  const d = demo(), parent = Array.from({ length: 16 }, (_, i) => `d${i}`).join('/');
  mkdirSync(d.at(parent), { recursive: true });
  assert.throws(() => new Organization(d.guard, d.host, [d.from], [], `${parent}/New`), /shallower/);
  assert.ok(!existsSync(d.at(`${parent}/New`)));
  // One level less is allowed, and the move works.
  const at = `${parent.slice(0, parent.lastIndexOf('/'))}/New`, org = new Organization(d.guard, d.host, [d.from], [], at), { notes, folders } = org.choices();
  await org.approve(org.preview({ kind: 'move', note: notes[0]!.id, folder: folders[0]!.id }));
  assert.equal(d.read(`${at}/Kayaks.md`), d.text);
});

test('when the made folder is refused it is removed, but not a folder put in its place', async () => {
  for (const replaced of [false, true]) {
    const d = demo(), org = new Organization(d.guard, d.host, [d.from], [], 'New'), { notes, folders } = org.choices();
    const change = org.preview({ kind: 'move', note: notes[0]!.id, folder: folders[0]!.id }), bind = d.guard.bind.bind(d.guard);
    d.guard.bind = (path, edit, create) => {
      if (path !== 'New' || !existsSync(d.at(path))) return bind(path, edit, create);
      if (replaced) { renameSync(d.at('New'), d.at('Taken')); mkdirSync(d.at('New')); }
      throw new Error('refused');
    };
    await assert.rejects(async () => org.approve(change));
    assert.equal(existsSync(d.at('New')), replaced);
    assert.equal(d.read(d.from), '# Kayaks\r\nA blue one.');
  }
});

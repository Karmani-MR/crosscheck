import { test } from './fixture';
import assert from 'node:assert/strict';
import * as disk from 'node:fs';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Guard } from '../../src/agent-files/guard';
import { Organization, type OrganizationHost } from '../../src/agent-files/organize';
import { moveNote, replaceNote, type Disk } from '../../src/agent-files/safe-write';

const fail = (code: string) => () => { throw Object.assign(new Error(`${code}: /a/private/path`), { code }); };
const TEXT = '# Kayaks\nA blue one.\n';

/** The real organizing steps on a real folder, with a disk that can be told to fail. */
function demo() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'safe-')));
  const at = (p: string) => join(root, p), read = (p: string) => readFileSync(at(p), 'utf8');
  mkdirSync(at('Shop'));
  writeFileSync(at('Shop/Sample.md'), TEXT);
  writeFileSync(at('Shop/Tours.md'), 'Trips\n');
  const fs: { -readonly [K in keyof Disk]: Disk[K] } = { ...disk };
  const host: OrganizationHost = {
    revision: () => 'one', allowed: () => true, busy: () => false, resolves: () => 'Shop/Tours.md', parseYaml: () => ({}),
    async process(path, compare, committed) { const current = read(path); committed(replaceNote(at(path), current, compare(current), () => true, fs)); },
    async renameExclusive(from, to, verify, committed) { verify(); moveNote(at(from), at(to), fs); committed(); },
  };
  const org = new Organization(new Guard(root, () => []), host, ['Shop/Sample.md', 'Shop/Tours.md'], []);
  const [note, other] = org.choices().notes.map(n => n.id);
  return { org, fs, at, read, host, names: () => readdirSync(at('Shop')).sort(),
    tag: { kind: 'tag', note, tag: 'summer' }, link: { kind: 'link', note, target: other }, rename: { kind: 'rename', note, name: 'Boats.md' } };
}
const AS_BEFORE = ['Sample.md', 'Tours.md'];

for (const step of ['openSync', 'writeFileSync', 'fsyncSync', 'renameSync'] as const) {
  for (const kind of ['tag', 'link'] as const) {
    test(`a full disk at ${step} leaves the note whole for a ${kind}, and for its Undo`, async () => {
      const d = demo(), real = d.fs[step];
      d.fs[step] = fail('ENOSPC') as never;
      await assert.rejects(d.org.approve(d.org.preview(d[kind])), { message: 'The disk is full, so nothing was changed.' });
      assert.equal(d.read('Shop/Sample.md'), TEXT);
      assert.deepEqual(d.names(), AS_BEFORE);
      d.fs[step] = real as never;
      await wait(850);
      const view = d.org.preview(d[kind]), receipt = await d.org.approve(view);
      assert.equal(d.read('Shop/Sample.md'), view.after);
      assert.deepEqual(d.names(), AS_BEFORE);
      d.fs[step] = fail('ENOSPC') as never;
      await wait(850);
      await assert.rejects(d.org.undo(receipt), /disk is full/);
      assert.equal(d.read('Shop/Sample.md'), view.after);
      assert.ok(d.org.canUndo(receipt), 'the Undo is kept');
      d.fs[step] = real as never;
      await wait(850);
      await d.org.undo(receipt);
      assert.equal(d.read('Shop/Sample.md'), TEXT);
      assert.deepEqual(d.names(), AS_BEFORE);
    });
  }
}

test('the old text is on disk before the note is touched', async () => {
  const d = demo(), rename = d.fs.renameSync;
  let kept: string[] = [];
  d.fs.renameSync = ((a: string, b: string) => { kept = d.names().filter(n => n.startsWith('.crosscheck-recovery-')).map(n => d.read(`Shop/${n}`)); rename(a, b); }) as never;
  await d.org.approve(d.org.preview(d.tag));
  assert.deepEqual(kept, [TEXT]);
});

test('a save that arrives during the write is kept, also in the last instant', async () => {
  for (const [when, how] of [['fsyncSync', 'in place'], ['fsyncSync', 'as a new file'], ['linkSync', 'in place'], ['linkSync', 'as a new file'], ['renameSync', 'in place']] as const) {
      const d = demo(), real = d.fs[when] as (...a: unknown[]) => unknown;
      let done = false;
      d.fs[when] = ((...a: unknown[]) => {
        if (!done) {
          done = true;
          if (how === 'in place') writeFileSync(d.at('Shop/Sample.md'), 'Newer\n');
          else { writeFileSync(d.at('Shop/Other.md'), 'Newer\n'); renameSync(d.at('Shop/Other.md'), d.at('Shop/Sample.md')); }
        }
        return real(...a);
      }) as never;
      await assert.rejects(d.org.approve(d.org.preview(d.tag)), /changed just now/, `${when} ${how}`);
      assert.equal(d.read('Shop/Sample.md'), 'Newer\n');
      assert.deepEqual(d.names(), AS_BEFORE);
  }
});

test('a rename on a disk without hard links says so and changes nothing', async () => {
  for (const code of ['EPERM', 'ENOTSUP', 'EOPNOTSUPP']) {
    const d = demo();
    d.fs.linkSync = fail(code) as never;
    await assert.rejects(d.org.approve(d.org.preview(d.rename)), /without risking another file/);
    assert.deepEqual(d.names(), AS_BEFORE);
    assert.equal(d.read('Shop/Sample.md'), TEXT);
  }
});

test('a file saved at the old name while it is renamed is never removed', async () => {
  const d = demo(), link = d.fs.linkSync;
  let first = true;
  d.fs.linkSync = ((a: string, b: string) => {
    link(a, b);
    if (first) { first = false; writeFileSync(d.at('Shop/Other.md'), 'Newer\n'); renameSync(d.at('Shop/Other.md'), a); }
  }) as never;
  await assert.rejects(d.org.approve(d.org.preview(d.rename)), /changed just now/);
  assert.equal(d.read('Shop/Sample.md'), 'Newer\n');
  assert.deepEqual(d.names(), AS_BEFORE);
});

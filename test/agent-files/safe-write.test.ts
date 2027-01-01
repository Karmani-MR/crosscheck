import { test } from './fixture';
import assert from 'node:assert/strict';
import * as disk from 'node:fs';
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Guard } from '../../src/agent-files/guard';
import { Organization, type OrganizationHost } from '../../src/agent-files/organize';
import { clone, moveNote, replaceNote, restoreNotes, type Disk } from '../../src/agent-files/safe-write';

const fail = (code: string) => () => { throw Object.assign(new Error(`${code}: /a/private/path`), { code }); };
const TEXT = '# Kayaks\nA blue one.\n';

/** The real organizing steps on a real folder, with a disk that can be told to fail. */
function demo() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'safe-')));
  const at = (p: string) => join(root, p), read = (p: string) => readFileSync(at(p), 'utf8');
  mkdirSync(at('Shop'));
  const away = realpathSync.native(mkdtempSync(join(tmpdir(), 'kept-')));
  writeFileSync(at('Shop/Sample.md'), TEXT);
  writeFileSync(at('Shop/Tours.md'), 'Trips\n');
  const fs: { -readonly [K in keyof Disk]: Disk[K] } = { ...disk, clone };
  const host: OrganizationHost = {
    revision: () => 'one', allowed: () => true, busy: () => false, resolves: () => 'Shop/Tours.md', parseYaml: () => ({}),
    async process(path, compare, committed) { const current = read(path); committed(replaceNote(at(path), current, compare(current), () => true, fs, () => away)?.made); },
    async renameExclusive(from, to, verify, committed) { verify(); moveNote(at(from), at(to), fs); committed(); },
  };
  const guard = new Guard(root, () => []);
  const org = new Organization(guard, host, ['Shop/Sample.md', 'Shop/Tours.md'], []);
  const [note, other] = org.choices().notes.map(n => n.id);
  return { org, guard, fs, at, read, host, away, names: () => readdirSync(at('Shop')).sort(),
    tag: { kind: 'tag', note, tag: 'summer' }, link: { kind: 'link', note, target: other }, rename: { kind: 'rename', note, name: 'Boats.md' } };
}
const AS_BEFORE = ['Sample.md', 'Tours.md'];
/** What Undo kept outside the vault, and any copy left beside the note. */
const kept = (folder: string) => readdirSync(folder).filter(n => !n.endsWith('.pending'));
const copies = (d: { away: string; names(): string[]; read(p: string): string }) => [
  ...kept(d.away).map(n => readFileSync(join(d.away, n), 'utf8')),
  ...d.names().filter(n => n.startsWith('.crosscheck-recovery-')).map(n => d.read(`Shop/${n}`))];

for (const step of ['openSync', 'writeFileSync', 'fsyncSync', 'writeSync'] as const) {
  for (const kind of ['tag', 'link'] as const) {
    test(`a full disk at ${step} leaves the note whole for a ${kind}, and for its Undo`, async () => {
      const d = demo(), real = d.fs[step];
      // Undo writes no new bytes: it cuts a copy.
      const undoFails = step !== 'writeSync';
      d.fs[step] = fail('ENOSPC') as never;
      await assert.rejects(d.org.approve(d.org.preview(d[kind])), { message: 'The disk is full, so nothing was changed.' });
      assert.equal(d.read('Shop/Sample.md'), TEXT);
      assert.deepEqual(d.names(), AS_BEFORE);
      d.fs[step] = real as never;
      await wait(850);
      const view = d.org.preview(d[kind]), receipt = await d.org.approve(view);
      assert.equal(d.read('Shop/Sample.md'), view.after);
      assert.deepEqual(d.names(), AS_BEFORE);
      if (undoFails) {
        d.fs[step] = fail('ENOSPC') as never;
        await wait(850);
        await assert.rejects(d.org.undo(receipt), /disk is full/);
        assert.equal(d.read('Shop/Sample.md'), view.after);
        assert.ok(d.org.canUndo(receipt), 'the Undo is kept');
        d.fs[step] = real as never;
      }
      await wait(850);
      await d.org.undo(receipt);
      assert.equal(d.read('Shop/Sample.md'), TEXT);
      assert.deepEqual(d.names(), AS_BEFORE, 'no new file in the vault');
      assert.deepEqual(copies(d), [view.after], 'Undo keeps the note from before it');
    });
  }
}

test('the old text is on disk before the note is touched', async () => {
  const d = demo(), write = d.fs.writeSync;
  let kept: string[] = [];
  d.fs.writeSync = ((...a: Parameters<typeof write>) => { kept = d.names().filter(n => n.startsWith('.crosscheck-recovery-')).map(n => d.read(`Shop/${n}`)); return write(...a); }) as never;
  await d.org.approve(d.org.preview(d.tag));
  assert.deepEqual(kept, [TEXT]);
});

const NEWER = 'Newer\n';
/** Another program saves at `path`, into the file or as a new one. */
function save(d: ReturnType<typeof demo>, path: string, how: string) {
  if (how === 'in place') writeFileSync(path, NEWER);
  else { writeFileSync(d.at('Shop/Other.md'), NEWER); renameSync(d.at('Shop/Other.md'), path); }
}
/** Whether some file, hidden ones too, holds this. */
const holds = (d: ReturnType<typeof demo>, text: string) => d.names().some(n => d.read(`Shop/${n}`) === text) || readdirSync(d.away).some(n => readFileSync(join(d.away, n), 'utf8') === text);
/** Every call the write makes to these, so that a save can be put right before or right after each one. */
const STEPS = ['openSync', 'fsyncSync', 'linkSync', 'renameSync', 'readFileSync', 'lstatSync', 'fstatSync', 'writeSync', 'ftruncateSync', 'closeSync', 'unlinkSync', 'clone'] as const;

for (const op of ['tag', 'link', 'rename'] as const) {
  for (const how of ['in place', 'as a new file']) {
    for (const at of ['Sample.md', ...op === 'rename' ? ['Boats.md'] : []]) {
      test(`a save at ${at}, ${how}, before or after any step of a ${op}, is never lost`, async () => {
        for (const step of STEPS) {
          for (const side of ['before', 'after']) {
            for (let nth = 1; nth <= 12; nth++) {
              const d = demo(), real = d.fs[step] as (...a: unknown[]) => unknown;
              let calls = 0, saved = false, underway = false;
              const maybe = () => {
                // A save into a file needs one to be there.
                if (how === 'in place' && !d.names().includes(at)) return;
                // Writing over the only copy left is that program's own doing; with a second copy about, ours must survive.
                underway = d.names().some(n => n !== at && d.read(`Shop/${n}`) === TEXT) && (d.names().includes('Sample.md') || d.names().some(n => n.startsWith('.crosscheck-moving-')));
                save(d, d.at(`Shop/${at}`), how);
                saved = true;
              };
              d.fs[step] = ((...a: unknown[]) => {
                const mine = ++calls === nth;
                if (mine && side === 'before') maybe();
                const out = real(...a);
                if (mine && side === 'after') maybe();
                return out;
              }) as never;
              const ok = await d.org.approve(d.org.preview(d[op])).then(() => true, () => false);
              if (!saved) continue;
              const where = `${step} ${nth} ${side}, ${ok ? 'done' : 'refused'}: ${d.names().join()}`;
              // An addition goes to the end, also the end of a save that just came in.
              assert.ok(holds(d, NEWER) || op !== 'rename' && d.names().some(n => d.read(`Shop/${n}`).startsWith(NEWER)), `the newer save is gone: ${where}`);
              // The note as it was, or as it was to be, is somewhere too unless the newer save was made into that very file.
              if (how === 'as a new file' && at === 'Boats.md' && underway) assert.ok(holds(d, TEXT), `the note is gone: ${where}`);
            }
          }
        }
      });
    }
  }
}

for (const how of ['in place', 'as a new file']) {
  test(`a save ${how} around any step of the Undo of a tag is never lost`, async () => {
    for (const step of STEPS) {
      for (const side of ['before', 'after']) {
        for (let nth = 1; nth <= 12; nth++) {
          const d = demo(), receipt = await d.org.approve(d.org.preview(d.tag));
          await wait(850);
          let calls = 0, saved = false;
          for (const name of STEPS) {
            const plain = (d.fs[name] as (...a: unknown[]) => unknown).bind(null);
            d.fs[name] = ((...a: unknown[]) => {
              const mine = name === step && ++calls === nth;
              if (mine && side === 'before') { save(d, d.at('Shop/Sample.md'), how); saved = true; }
              const out = plain(...a);
              if (mine && side === 'after') { save(d, d.at('Shop/Sample.md'), how); saved = true; }
              return out;
            }) as never;
          }
          await d.org.undo(receipt).catch(() => {});
          // No exception for the moment before the cut: the note is out of the way by then.
          if (saved) assert.ok(holds(d, NEWER), `${step} ${nth} ${side}: ${d.names().join()}`);
          if (!saved) break;
        }
      }
    }
  });
}

test('a tag or link keeps the same file; Undo keeps that file aside, and on a Mac the date and attributes stay on the note', async () => {
  for (const op of ['tag', 'link'] as const) {
    const d = demo(), path = d.at('Shop/Sample.md'), mac = process.platform === 'darwin';
    chmodSync(path, 0o640);
    if (mac) execFileSync('xattr', ['-w', 'com.example.mark', 'kept', path]);
    const was = statSync(path, { bigint: true });
    const marked = (at: string) => { if (mac) assert.equal(execFileSync('xattr', ['-p', 'com.example.mark', at], { encoding: 'utf8' }).trim(), 'kept'); };
    await wait(30);
    const view = d.org.preview(d[op]), receipt = await d.org.approve(view);
    const added = statSync(path, { bigint: true });
    assert.deepEqual([added.ino, added.birthtimeNs, added.mode], [was.ino, was.birthtimeNs, was.mode]);
    marked(path);
    await wait(850);
    await d.org.undo(receipt);
    const now = statSync(path, { bigint: true }), kept = join(d.away, readdirSync(d.away)[0]!);
    assert.equal(statSync(kept, { bigint: true }).ino, was.ino, 'the file itself was not cut');
    assert.equal(now.mode, was.mode);
    if (mac) assert.equal(now.birthtimeNs, was.birthtimeNs);
    marked(path);
    assert.equal(d.read('Shop/Sample.md'), TEXT);
    assert.equal(readFileSync(kept, 'utf8'), view.after);
    assert.deepEqual(d.names(), AS_BEFORE, 'no new file in the vault');
  }
});

test('an earlier Undo still works after a later one replaced the file', async () => {
  const d = demo(), tag = await d.org.approve(d.org.preview(d.tag));
  await wait(850);
  const link = await d.org.approve(d.org.preview(d.link));
  await wait(850);
  await d.org.undo(link);
  await wait(850);
  // The first press does it: nothing of the earlier change was touched.
  await d.org.undo(tag);
  assert.equal(d.read('Shop/Sample.md'), TEXT);
});

test('a name that can\u2019t be given with a link because the disk fails is not given by a rename: the note is said to be where it is', async () => {
  const d = demo(), view = d.org.preview(d.tag), receipt = await d.org.approve(view), link = d.fs.linkSync, path = d.at('Shop/Sample.md');
  d.fs.linkSync = ((a: string, b: string) => { if (b === path) fail('ENOSPC')(); link(a, b); }) as never;
  await wait(850);
  await assert.rejects(d.org.undo(receipt), (error: Error) => {
    assert.doesNotMatch(error.message, /save arrived|disk is full|nothing was changed/);
    assert.ok(error.message.includes(join(d.away, kept(d.away)[0]!)), 'names the file');
    return true;
  });
  assert.deepEqual(copies(d), [view.after]);
  // The record stayed, so the next start gives the name back.
  assert.deepEqual(restoreNotes(d.away, d.guard.root), { restored: ['Sample.md'], failed: [] });
  assert.equal(d.read('Shop/Sample.md'), view.after);
  assert.deepEqual(readdirSync(d.away), []);
});

/** A save that arrives right after the name was seen to be free, for the `nth` time. Says how often a rename went onto the name. */
const saveInGap = (fs: ReturnType<typeof demo>['fs'], path: string, nth: number) => {
  const lstat = fs.lstatSync as (...a: unknown[]) => unknown, rename = fs.renameSync, onto = { renames: 0 };
  let seen = 0;
  fs.lstatSync = ((at: string, ...rest: unknown[]) => {
    try { return lstat(at, ...rest); } catch (error) { if (at === path && ++seen === nth) writeFileSync(path, 'newer\n'); throw error; }
  }) as never;
  fs.renameSync = ((a: string, b: string) => { if (b === path) onto.renames++; rename(a, b); }) as never;
  return onto;
};
const pending = (folder: string) => readdirSync(folder).filter(n => n.endsWith('.pending')).length;

test('a save that arrives while Undo fails to give the name back is never replaced', async () => {
  const d = demo(), view = d.org.preview(d.tag), receipt = await d.org.approve(view), path = d.at('Shop/Sample.md'), link = d.fs.linkSync;
  d.fs.linkSync = ((a: string, b: string) => { if (b === path) fail('ENOSPC')(); link(a, b); }) as never;
  const onto = saveInGap(d.fs, path, 1);
  await wait(850);
  await assert.rejects(d.org.undo(receipt), (error: Error) => { assert.ok(error.message.includes(join(d.away, kept(d.away)[0]!))); assert.doesNotMatch(error.message, /disk is full|nothing was changed/); return true; });
  assert.equal(onto.renames, 0);
  if (d.names().includes('Sample.md')) assert.equal(d.read('Shop/Sample.md'), 'newer\n');
  assert.deepEqual(copies(d), [view.after]);
  assert.equal(pending(d.away), 1);
});

test('a save that arrives while the start gives a name back is never replaced, and it is not called restored', () => {
  for (const taken of [false, true]) {
    const d = demo(), path = d.at('Shop/Sample.md'), aside = join(d.away, 'aside Sample.md'), link = d.fs.linkSync;
    renameSync(path, aside);
    writeFileSync(join(d.away, 'a.pending'), JSON.stringify({ note: path, copies: [aside], trimmed: '' }));
    // The link is refused because of a save, or it fails for the disk and a save comes after the name is looked at again.
    d.fs.linkSync = taken ? ((a: string, b: string) => { writeFileSync(path, 'newer\n'); link(a, b); }) as never : fail('EIO') as never;
    const onto = saveInGap(d.fs, path, 2);
    const out = restoreNotes(d.away, d.guard.root, d.fs);
    assert.deepEqual(out.restored, []);
    assert.equal(out.failed.length, 1);
    assert.ok(out.failed[0]!.includes(aside));
    assert.equal(onto.renames, 0);
    if (taken) assert.equal(d.read('Shop/Sample.md'), 'newer\n');
    assert.equal(readFileSync(aside, 'utf8'), TEXT);
    assert.deepEqual(readdirSync(d.away).sort(), ['a.pending', 'aside Sample.md']);
  }
});

test('after a later tag, the earlier Undo is refused and stays; after the later one it works at the first press', async () => {
  const d = demo(), first = d.org.preview(d.tag), summer = await d.org.approve(first);
  await wait(850);
  const winter = await d.org.approve(d.org.preview({ ...d.tag, tag: 'winter' }));
  await wait(850);
  const both = d.read('Shop/Sample.md');
  await assert.rejects(d.org.undo(summer));
  assert.equal(d.read('Shop/Sample.md'), both);
  assert.ok(d.org.canUndo(summer));
  await wait(850);
  await d.org.undo(winter);
  await wait(850);
  await d.org.undo(summer);
  assert.equal(d.read('Shop/Sample.md'), TEXT);
});

test('an addition that stops partway is left as it is, with the copy, and nothing is cut', async () => {
  for (const newer of [false, true]) {
    const d = demo(), write = d.fs.writeSync, path = d.at('Shop/Sample.md');
    let first = true, cut = 0;
    d.fs.ftruncateSync = (() => { cut++; }) as never;
    d.fs.writeSync = ((fd: number, b: Buffer, at: number) => {
      // Another program can save into the file between the part that got in and the failure.
      if (!first) { if (newer) writeFileSync(path, TEXT + '#su and what I just typed\n'); fail('ENOSPC')(); }
      first = false;
      return write(fd, b, at, 3);
    }) as never;
    await assert.rejects(d.org.approve(d.org.preview(d.tag)), /may be at the end of the note\. Nothing was cut off.*hidden file \.crosscheck-recovery-/);
    assert.equal(cut, 0);
    assert.equal(d.read('Shop/Sample.md'), newer ? TEXT + '#su and what I just typed\n' : TEXT + '#su');
    assert.deepEqual(copies(d), [TEXT]);
  }
});

test('an addition that can\u2019t be synced is not taken off again, also over a newer save', async () => {
  for (const newer of [false, true]) {
    const d = demo(), sync = d.fs.fsyncSync, write = d.fs.writeSync, path = d.at('Shop/Sample.md');
    const view = d.org.preview(d.tag);
    let added = false, cut = 0;
    d.fs.ftruncateSync = (() => { cut++; }) as never;
    d.fs.writeSync = ((...a: Parameters<typeof write>) => { added = true; return write(...a); }) as never;
    d.fs.fsyncSync = ((fd: number) => {
      if (added) { if (newer) writeFileSync(path, view.after + 'Typed since\n'); fail('ENOSPC')(); }
      sync(fd);
    }) as never;
    await assert.rejects(d.org.approve(view), /may be at the end of the note/);
    assert.equal(cut, 0);
    assert.equal(d.read('Shop/Sample.md'), newer ? view.after + 'Typed since\n' : view.after);
    assert.deepEqual(copies(d), [TEXT]);
  }
});

test('an Undo whose cut copy can\u2019t be synced leaves the note as it was', async () => {
  const d = demo(), view = d.org.preview(d.tag), receipt = await d.org.approve(view);
  const cut = d.fs.ftruncateSync, sync = d.fs.fsyncSync;
  let done = false;
  d.fs.ftruncateSync = ((...a: Parameters<typeof cut>) => { done = true; return cut(...a); }) as never;
  d.fs.fsyncSync = ((fd: number) => { if (done) fail('ENOSPC')(); sync(fd); }) as never;
  await wait(850);
  await assert.rejects(d.org.undo(receipt), /disk is full/);
  assert.equal(d.read('Shop/Sample.md'), view.after);
  assert.deepEqual(d.names(), AS_BEFORE);
});

test('a save to the note\u2019s name during Undo is not touched', async () => {
  for (const how of ['in place', 'as a new file']) {
    const d = demo(), view = d.org.preview(d.tag), receipt = await d.org.approve(view), cut = d.fs.ftruncateSync;
    const newer = view.after + 'Typed since\n';
    d.fs.ftruncateSync = ((...a: Parameters<typeof cut>) => {
      if (how === 'in place') writeFileSync(d.at('Shop/Sample.md'), newer);
      else { writeFileSync(d.at('Shop/Other.md'), newer); renameSync(d.at('Shop/Other.md'), d.at('Shop/Sample.md')); }
      return cut(...a);
    }) as never;
    await wait(850);
    await assert.rejects(d.org.undo(receipt), /save arrived during the change.*earlier file is kept as the file .*Sample\.md/);
    assert.equal(d.read('Shop/Sample.md'), newer);
    assert.deepEqual(copies(d), [view.after]);
  }
});

test('what a program that already had the file open writes during or after Undo is never lost', async () => {
  for (const when of ['before the cut', 'after the name is given', 'after Undo']) {
    const d = demo(), view = d.org.preview(d.tag), receipt = await d.org.approve(view), cut = d.fs.ftruncateSync, link = d.fs.linkSync, path = d.at('Shop/Sample.md');
    const open = disk.openSync(path, 'a'), late = () => disk.writeSync(open, 'Late words\n');
    if (when === 'before the cut') d.fs.ftruncateSync = ((...a: Parameters<typeof cut>) => { late(); return cut(...a); }) as never;
    if (when === 'after the name is given') d.fs.linkSync = ((a: string, b: string) => { link(a, b); if (b === path) late(); }) as never;
    await wait(850);
    const ok = await d.org.undo(receipt).then(() => true, () => false);
    if (when === 'after Undo') late();
    disk.closeSync(open);
    assert.equal(ok, when === 'after Undo', when);
    assert.ok(holds(d, view.after + 'Late words\n'), when);
  }
});

test('an Undo on a disk without hard links changes nothing, and one that fails after the note is out of the way puts it back', async () => {
  for (const step of ['linkSync', 'ftruncateSync'] as const) {
    const d = demo(), view = d.org.preview(d.tag), receipt = await d.org.approve(view);
    d.fs[step] = fail(step === 'linkSync' ? 'ENOTSUP' : 'EIO') as never;
    await wait(850);
    await assert.rejects(d.org.undo(receipt), step === 'linkSync' ? /cannot undo that without risking/ : /could not be written/);
    assert.equal(d.read('Shop/Sample.md'), view.after);
    assert.deepEqual(d.names(), AS_BEFORE);
  }
});

test('exclusions that can\u2019t be checked after the write leave an Undo for later, and read nothing', async () => {
  for (const op of ['tag', 'rename'] as const) {
    const d = demo(), read = d.guard.read.bind(d.guard), rename = d.host.renameExclusive!, change = d.host.process;
    let allowed = true, reads = 0;
    d.host.allowed = () => allowed;
    d.host.process = async (...a) => { await change(...a); allowed = false; };
    d.host.renameExclusive = async (...a) => { await rename(...a); allowed = false; };
    d.guard.read = (...a) => { if (!allowed) reads++; return read(...a); };
    const receipt = await d.org.approve(d.org.preview(d[op]));
    assert.equal(reads, 0);
    allowed = true;
    d.host.process = change; d.host.renameExclusive = rename;
    await wait(850);
    await d.org.undo(receipt);
    assert.equal(d.read('Shop/Sample.md'), TEXT);
  }
});

test('a destination that is no longer this note is left where it is', async () => {
  for (const step of ['renameSync', 'lstatSync'] as const) {
    const d = demo(), real = d.fs[step] as (...a: unknown[]) => unknown;
    let done = false;
    d.fs[step] = ((...a: unknown[]) => {
      if (!done && d.names().includes('Boats.md')) { done = true; save(d, d.at('Shop/Boats.md'), 'as a new file'); }
      return real(...a);
    }) as never;
    await assert.rejects(d.org.approve(d.org.preview(d.rename)));
    assert.equal(d.read('Shop/Boats.md'), NEWER);
    assert.equal(d.read('Shop/Sample.md'), TEXT);
  }
  const d = demo(), rename = d.fs.renameSync;
  d.fs.renameSync = ((a: string, b: string) => {
    if (a === d.at('Shop/Sample.md')) { d.fs.renameSync = rename; save(d, d.at('Shop/Boats.md'), 'as a new file'); fail('EACCES')(); }
    rename(a, b);
  }) as never;
  await assert.rejects(d.org.approve(d.org.preview(d.rename)));
  assert.equal(d.read('Shop/Boats.md'), NEWER);
  assert.equal(d.read('Shop/Sample.md'), TEXT);
});

test('a destination saved over after the old name went keeps a copy of the note', async () => {
  const d = demo(), unlink = d.fs.unlinkSync;
  d.fs.unlinkSync = ((path: string) => {
    unlink(path);
    if (path.includes('.crosscheck-moving-')) save(d, d.at('Shop/Boats.md'), 'as a new file');
  }) as never;
  await assert.rejects(d.org.approve(d.org.preview(d.rename)), /A copy of the note is the hidden file/);
  assert.equal(d.read('Shop/Boats.md'), NEWER);
  assert.ok(holds(d, TEXT));
});

test('no denied preview, approval or Undo reads a note', async () => {
  for (const op of ['tag', 'rename'] as const) {
    const d = demo(), read = d.guard.read.bind(d.guard), file = d.fs.readFileSync;
    let reads = 0, allowed = true, busy = false, revision = 'one';
    d.host.allowed = () => allowed;
    d.host.busy = () => busy;
    d.host.revision = () => revision;
    d.guard.read = (...a) => { reads++; return read(...a); };
    d.fs.readFileSync = ((...a: Parameters<typeof file>) => { reads++; return file(...a); }) as never;
    const denials = [() => { allowed = false; }, () => { busy = true; }, () => { revision = '2'; }];
    const restore = () => { allowed = true; busy = false; revision = 'one'; };
    // Approval of something shown while it was still allowed.
    for (const deny of denials) {
      const view = d.org.preview(d[op]);
      deny(); reads = 0;
      await assert.rejects(d.org.approve(view));
      assert.equal(reads, 0);
      assert.throws(() => d.org.preview(d[op]));
      assert.equal(reads, 0);
      restore(); await wait(850);
    }
    const receipt = await d.org.approve(d.org.preview(d[op]));
    for (const deny of denials) {
      await wait(850);
      deny(); reads = 0;
      await assert.rejects(d.org.undo(receipt));
      assert.equal(reads, 0, op);
      restore();
    }
  }
});

test('an Undo that is not allowed reads no note', async () => {
  const d = demo(), receipt = await d.org.approve(d.org.preview(d.tag));
  let reads = 0, allowed = true;
  d.host.allowed = () => allowed;
  const read = d.guard.read.bind(d.guard);
  d.guard.read = (...a) => { reads++; return read(...a); };
  await wait(850);
  allowed = false;
  await assert.rejects(d.org.undo(receipt));
  assert.equal(reads, 0);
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
  await assert.rejects(d.org.approve(d.org.preview(d.rename)), /also a file named Boats\.md/);
  assert.equal(d.read('Shop/Sample.md'), 'Newer\n');
  assert.equal(d.read('Shop/Boats.md'), TEXT);
});

test('if the file can\u2019t be moved out of the vault, it stays beside the note under a hidden name', async () => {
  const d = demo(), view = d.org.preview(d.tag), receipt = await d.org.approve(view), rename = d.fs.renameSync;
  d.fs.renameSync = ((a: string, b: string) => { if (b.startsWith(d.away)) fail('EXDEV')(); rename(a, b); }) as never;
  await wait(850);
  await d.org.undo(receipt);
  assert.equal(d.read('Shop/Sample.md'), TEXT);
  assert.deepEqual(readdirSync(d.away), []);
  assert.deepEqual(copies(d), [view.after]);
  assert.equal(d.names().length, 3);
});

for (const when of ['before the trimmed copy has the name', 'before the copy is made'] as const) {
  test(`a crash during Undo ${when} is put right at the next start`, async () => {
    const d = demo(), view = d.org.preview(d.tag);
    await d.org.approve(view);
    const note = d.at('Shop/Sample.md'), script = `
      const disk = require('node:fs');
      const { clone, replaceNote } = require(${JSON.stringify(join(process.cwd(), 'src/agent-files/safe-write.ts'))});
      const die = () => process.kill(process.pid, 'SIGKILL');
      const fs = { ...disk, clone, linkSync: (a, b) => { if (b === ${JSON.stringify(note)}) die(); disk.linkSync(a, b); } };
      if (${when === 'before the copy is made'}) fs.clone = die;
      replaceNote(${JSON.stringify(note)}, ${JSON.stringify(view.after)}, ${JSON.stringify(TEXT)}, () => true, fs, () => ${JSON.stringify(d.away)});`;
    assert.throws(() => execFileSync(process.execPath, ['--import', 'tsx', '-e', script], { stdio: 'ignore' }), (e: { signal?: string }) => e.signal === 'SIGKILL');
    assert.equal(d.names().includes('Sample.md'), false);
    assert.deepEqual(restoreNotes(d.away, d.guard.root), { restored: ['Sample.md'], failed: [] });
    assert.equal(d.read('Shop/Sample.md'), view.after);
    assert.deepEqual(d.names(), AS_BEFORE);
    assert.deepEqual(readdirSync(d.away), []);
  });
}

test('the start never puts a note over a file that has its name, and leaves other places alone', () => {
  const d = demo(), kept = join(d.away, 'old Sample.md');
  writeFileSync(kept, 'older\n');
  writeFileSync(join(d.away, 'a.pending'), JSON.stringify({ note: d.at('Shop/Sample.md'), copies: [kept], trimmed: '' }));
  writeFileSync(join(d.away, 'b.pending'), JSON.stringify({ note: join(tmpdir(), 'elsewhere.md'), copies: [kept], trimmed: '' }));
  writeFileSync(join(d.away, 'c.pending'), 'not a record');
  // A path that only looks as if it were inside, and a file that is not where Undo puts one.
  writeFileSync(join(d.away, 'd.pending'), JSON.stringify({ note: `${d.guard.root}/../outside.md`, copies: [kept], trimmed: '' }));
  writeFileSync(join(d.away, 'e.pending'), JSON.stringify({ note: d.at('Shop/Gone.md'), copies: [`${d.away}/../nowhere/x.md`, d.at('Shop/Tours.md')], trimmed: '' }));
  const out = restoreNotes(d.away, d.guard.root);
  assert.deepEqual(out.restored, []);
  assert.equal(out.failed.length, 1, 'says where the other file is when it drops the record');
  assert.ok(out.failed[0]!.includes(kept));
  assert.equal(d.names().includes('Gone.md'), false);
  assert.equal(d.read('Shop/Sample.md'), TEXT);
  assert.equal(readFileSync(kept, 'utf8'), 'older\n');
  assert.deepEqual(readdirSync(d.away).sort(), ['b.pending', 'c.pending', 'd.pending', 'e.pending', 'old Sample.md']);
});

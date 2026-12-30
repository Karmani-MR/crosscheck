// A text on screen and the print of what was read have to be from the same reading. Here the file changes at every wait of a search, of opening a note and of packing, and another part of Crosscheck reads the new text first.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { NotesConnector } from '../../src/context/connector';
import type { Kept, Who } from '../../src/context/contract';
import { diskLook, diskReader } from '../../src/context/disk';
import { Finder } from '../../src/context/index';
import { diskStamp, withRaw } from '../../src/context/raw';
import { shelfOf } from './vault';

const CODEX: Who = { kind: 'chat', ai: 'codex' }, KAYAK = 'Work/Kayak.md', OTHER = 'Work/Other.md';
const folders: string[] = [];
after(() => { for (const folder of folders) rmSync(folder, { recursive: true, force: true }); });

// Both look the same once the key is hidden.
const long = Array.from({ length: 400 }, (_, i) => `Line ${i} says a little about the harbour.`).join('\n\n');
const texts = { short: (key: string) => `A kayak tour needs ${key} to be booked.`, shortened: (key: string) => `A kayak tour needs ${key} to be booked.\n\n${long}` };
const OLD = 'sk-proj-OLD1234567890abcdefghijkl', NEW = 'sk-proj-NEW9876543210zyxwvutsrqpo';

/** `at`: before or after which reading the file changes. Every reading of Crosscheck's own work is counted, those of the intruder are not. */
async function vault(text: (key: string) => string) {
  const root = mkdtempSync(path.join(tmpdir(), 'readings-')), put = (file: string, words: string) => writeFileSync(path.join(root, file), words);
  folders.push(root);
  mkdirSync(path.join(root, 'Work'));
  put(KAYAK, text(OLD));
  put(OTHER, 'Another kayak note.');
  const disk = diskReader(root), it = { root, put, at: -1, step: 0, reads: 0, now: OLD, gave: [] as string[], on: false, act: async () => {} };
  const pass = async () => { if (it.on && it.step++ === it.at) { it.on = false; await it.act(); it.on = true; } };
  const shelf = withRaw({
    notes: () => [KAYAK, OTHER], folders: () => ['Work'], links: () => ({}), version: () => 1, gone: diskLook(root), stamp: diskStamp(root),
    read: async (file, may) => {
      const own = it.on;
      if (own) await pass();
      const given = await disk(file, may);
      if (own && file === KAYAK && given) it.gave.push(given);
      if (own) await pass();
      return given;
    },
  });
  let always: { path: string; print: string }[] = [];
  const finder = new Finder(shelf, { pause: async () => {} }), notes = new NotesConnector(finder, shelf, {
    bounds: () => ({ whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: false }), about: () => ({}), allowed: () => true, always: () => always, version: () => 1,
  });
  notes.refresh();
  await finder.ready();
  // A place where a key was hidden needs his yes, so the note is marked, as he would do it.
  always = [{ path: KAYAK, print: (await finder.open(KAYAK))!.print }];
  return { it, text, shelf, notes, always };
}
type Vault = Awaited<ReturnType<typeof vault>>;

const ways: Record<string, (v: Vault) => Promise<Kept | undefined>> = {
  open: async ({ notes }) => { const note = await notes.open(CODEX, KAYAK); return note && { path: KAYAK, print: note.print, text: note.text }; },
  find: async ({ notes, always }) => {
    const { notes: rows } = await notes.find(CODEX, { question: 'kayak', always, last: [], added: [{ path: OTHER }], removed: [], written: {} }), row = rows.find(one => one.path === KAYAK);
    return row?.state === 'included' ? { path: KAYAK, print: row.print, text: row.text } : undefined;
  },
};
const change = (v: Vault, read: boolean) => async () => { v.it.put(KAYAK, v.text(v.it.now = NEW)); if (read) await v.shelf.read(KAYAK, () => true); };

for (const [size, text] of Object.entries(texts)) for (const [way, see] of Object.entries(ways)) for (const read of [true, false]) {
  test(`${way}, ${size} note${read ? ', read by something else at once' : ''}: only what was on screen can go`, async () => {
    // Without a change it goes, also if something else reads the same text at every wait.
    const calm = await vault(text);
    calm.it.on = true;
    const kept = await see(calm);
    calm.it.on = false;
    assert.ok(kept);
    const steps = calm.it.step;
    assert.ok(steps >= 2);
    if (size === 'shortened' && way === 'find') assert.ok(kept.text.length < text(OLD).length, 'it is shortened');
    assert.equal((await calm.notes.pack(CODEX, [kept])).ok, true);
    let refused = 0, went = 0;
    for (let at = 0; at < steps; at++) {
      const same = await vault(text);
      Object.assign(same.it, { at, on: true, act: async () => { await same.shelf.read(KAYAK, () => true); } });
      const calmly = await see(same);
      same.it.on = false;
      assert.ok(calmly);
      assert.equal((await same.notes.pack(CODEX, [calmly])).ok, true, `a second reading of the same text at wait ${at}`);

      const v = await vault(text).then(v => { Object.assign(v.it, { at, on: true, act: change(v, read) }); return v; }), shown = await see(v);
      v.it.on = false;
      assert.equal(v.it.now, NEW);
      if (!shown) continue;
      const packed = await v.notes.pack(CODEX, [shown]), right = v.it.gave.every(given => given === text(NEW));
      assert.ok(!packed.ok || right, `an older text went out after a change at wait ${at}`);
      if (packed.ok) went++; else refused++;
    }
    assert.ok(refused > 0 && went > 0, `both happen: ${refused} refused, ${went} went`);
  });
}

test('pack: a change at any wait stops it, or it stops right before the send', async () => {
  for (const text of Object.values(texts)) for (const see of Object.values(ways)) {
    const calm = await vault(text), kept = (await see(calm))!;
    calm.it.on = true;
    assert.equal((await calm.notes.pack(CODEX, [kept])).ok, true);
    for (let at = 0; at < calm.it.step; at++) {
      const v = await vault(text), shown = (await see(v))!;
      Object.assign(v.it, { at, on: true, act: change(v, true) });
      const packed = await v.notes.pack(CODEX, [shown]);
      v.it.on = false;
      assert.equal(v.it.now, NEW);
      assert.ok(!packed.ok || packed.still() !== undefined, `wait ${at}`);
    }
  }
});

test('opened only for him: nothing is saved from a note that changed at any wait', async () => {
  for (let at = 0; at < 2; at++) {
    const v = await vault(texts.short);
    Object.assign(v.it, { at, on: true, act: change(v, true) });
    const note = (await v.notes.openForUser(KAYAK))!;
    v.it.on = false;
    // Before the reading, he saw the new text. After it, the old one.
    assert.equal(v.notes.stillForUser(KAYAK, note.print) === undefined, at === 0);
  }
});

test('a folder name goes only if that folder is on the disk now, by this name, and neither it nor one above is a link', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'readings-')), outside = path.join(root, 'outside'), base = path.join(root, 'vault'), at = (file: string) => path.join(base, file);
  folders.push(root);
  const files = ['Work/Tours/Kayak.md', 'Work/Plan.md'], dirs = ['Work', 'Work/Tours'];
  const lay = () => { for (const one of [base, outside]) rmSync(one, { recursive: true, force: true }); for (const one of [at('Work/Tours'), path.join(outside, 'Tours')]) mkdirSync(one, { recursive: true }); for (const file of files) writeFileSync(at(file), 'A kayak note.'); };
  const cases: Record<string, () => void> = {
    'the folder is gone': () => rmSync(at('Work/Tours'), { recursive: true }),
    'a link in its place': () => { rmSync(at('Work/Tours'), { recursive: true }); symlinkSync(path.join(outside, 'Tours'), at('Work/Tours')); },
    'a link to a place in the vault': () => { renameSync(at('Work/Tours'), at('Work/Real')); symlinkSync(at('Work/Real'), at('Work/Tours')); },
    'a link above it': () => { rmSync(at('Work'), { recursive: true }); symlinkSync(outside, at('Work')); },
    'a file in its place': () => { rmSync(at('Work/Tours'), { recursive: true }); writeFileSync(at('Work/Tours'), 'x'); },
    'only the case differs': () => renameSync(at('Work/Tours'), at('Work/tours')),
  };
  for (const [what, act] of Object.entries(cases)) {
    lay();
    const shelf = withRaw({ notes: () => files, folders: () => dirs, links: () => ({}), version: () => 1, gone: diskLook(base), stamp: diskStamp(base), read: diskReader(base) });
    const finder = new Finder(shelf, { pause: async () => {} }), notes = new NotesConnector(finder, shelf, {
      bounds: () => ({ whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: false }), about: () => ({}), allowed: () => true, always: () => [], version: () => 1,
    });
    notes.refresh();
    await finder.ready();
    const still = notes.watch({ kind: 'agent', ai: 'codex', folders: ['Work'] });
    assert.equal(still([{ folder: 'Work/Tours' }]), undefined);
    act();
    const said = still([{ folder: 'Work/Tours' }]);
    assert.ok(said, what);
    assert.ok(!/Tours|Work/.test(said), 'it names no folder');
  }
});

test('the name of a folder only goes while a note that carries it is on the disk as it was read', async () => {
  const base = mkdtempSync(path.join(realpathSync(tmpdir()), 'carried-')), at = (name: string) => path.join(base, name), only = 'Work/Tours/Kayak.md', no = '---\ncrosscheck-context: false\n---\nA kayak note.';
  folders.push(base);
  const files = [only, 'Work/Plan.md', 'Other/Chat.md'], dirs = ['Work', 'Work/Tours', 'Other'], who: Who = { kind: 'agent', ai: 'codex', folders: ['Work', 'Other'] };
  const lay = () => { rmSync(base, { recursive: true, force: true }); for (const dir of dirs) mkdirSync(at(dir), { recursive: true }); for (const file of files) writeFileSync(at(file), 'A kayak note.'); };
  // Another program does it, and Obsidian has not said so yet.
  const cases: Record<string, (notes: NotesConnector) => void> = {
    'it opts out': () => writeFileSync(at(only), no),
    'it opts out and keeps its size and time': () => { const { mtime, atime } = statSync(at(only)), size = statSync(at(only)).size; writeFileSync(at(only), 'x'.repeat(size)); utimesSync(at(only), atime, mtime); },
    'it is moved out': () => renameSync(at(only), at('Other/Kayak.md')),
    'it is deleted': () => rmSync(at(only)),
    'it is a link now': () => { rmSync(at(only)); symlinkSync(at('Work/Plan.md'), at(only)); },
    'Obsidian says it changed, and nobody has read it since': notes => notes.changed(only),
  };
  for (const [what, act] of Object.entries(cases)) for (const second of [false, true]) {
    lay();
    const names = second ? [...files, 'Work/Tours/Second.md'] : files;
    if (second) writeFileSync(at('Work/Tours/Second.md'), 'Another note.');
    const shelf = withRaw({ notes: () => names, folders: () => dirs, links: () => ({}), version: () => 1, gone: diskLook(base), stamp: diskStamp(base), read: diskReader(base) });
    const finder = new Finder(shelf, { pause: async () => {} }), notes = new NotesConnector(finder, shelf, {
      bounds: () => ({ whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: false }), about: () => ({}), allowed: () => true, always: () => [], version: () => 1,
    });
    notes.refresh();
    await finder.ready();
    const still = notes.watch(who);
    assert.equal(still([{ folder: 'Work/Tours' }]), undefined, what);
    act(notes);
    const said = still([{ folder: 'Work/Tours' }]);
    if (second) assert.equal(said, undefined, `${what}, but another note carries it`);
    else { assert.ok(said, what); assert.doesNotMatch(said, /Tours|Work|Kayak/); }
    // The folder above has a note of its own.
    assert.equal(still([{ folder: 'Work' }]), undefined, what);
  }
});

test('a note that keeps the name of its folder to itself does not carry it, even if it is unchanged', async () => {
  const files: Record<string, string> = { 'Work/Private.md': '---\ncrosscheck-context: false\n---\nx', 'Work/Plan.md': 'A plan.' }, shelf = shelfOf(files);
  let old = '';
  const below = withRaw({ ...shelf, version: () => 1, stamp: name => name === 'Work/Plan.md' ? old || 'new' : files[name] }), finder = new Finder(below, { pause: async () => {} });
  const notes = new NotesConnector(finder, below, { bounds: () => ({ whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: false }), about: () => ({}), allowed: () => true, always: () => [], version: () => 1 });
  notes.refresh();
  await finder.ready();
  // Somebody read all of it for another reason.
  await below.read('Work/Private.md', () => true);
  assert.equal(below.unchanged('Work/Private.md'), true);
  const still = notes.watch({ kind: 'chat', ai: 'codex' });
  assert.equal(still([{ folder: 'Work' }]), undefined);
  old = 'another file';
  assert.ok(still([{ folder: 'Work' }]));
});

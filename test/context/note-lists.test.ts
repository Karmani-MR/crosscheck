// His answers about exclusions in a file of this computer, with a stand-in for Obsidian's storage and a real temporary folder. All paths are made up.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { noteLists } from '../../src/app/note-lists';
import { NotesConnector } from '../../src/context/connector';
import type { Who } from '../../src/context/contract';
import { Finder, type Saved } from '../../src/context/index';
import { withRaw } from '../../src/context/raw';
import { NOT_SAVED } from '../../src/context/sentences';
import { shelfOf } from './vault';

const CODEX: Who = { kind: 'chat', ai: 'codex' }, NONE: Saved = { open: [], missing: [] };
const asking = { question: 'What about the kayak tour?', always: [], last: [], added: [], removed: [], written: {} };
const folders: string[] = [];
after(() => { for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true }); });

interface Whole extends Saved { asked: [string, string][]; seen: [string, string[]][] }
const whole = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Whole;
/** Obsidian's storage on one computer, and the plugin's folder, which can be shared with another one. */
function computer(folder = fs.mkdtempSync(path.join(tmpdir(), 'note-lists-'))) {
  folders.push(folder);
  const kept = new Map<string, string>(), it = {
    folder, kept, write: (key: string, value: unknown) => { kept.set(key, JSON.stringify(value)); },
    loadLocalStorage: (key: string): unknown => { const text = kept.get(key); return text === undefined ? null : JSON.parse(text); },
    saveLocalStorage: (key: string, value: unknown) => { it.write(key, value); },
    names: () => fs.readdirSync(folder).sort(),
    /** The file of this computer. */
    file: () => path.join(folder, `note-questions-${(it.loadLocalStorage('crosscheck-this-computer') as { id?: string } | null)?.id}.json`),
    lists: () => { const { open, missing } = whole(it.file()); return { open, missing }; },
  };
  return it;
}
type Computer = ReturnType<typeof computer>;
const sorted = (all: string[]) => [...all].sort();
const GONE = { 'Old/Diary.md': 'kayak MARKER-PRIVATE', 'Shop/Rain.md': 'A kayak tour is cancelled.' }, SWAPPED = { ...GONE, 'Private/New.md': 'kayak MARKER-NEW' };
function start(app: Computer = computer(), files: Record<string, string> = { ...GONE }, limit?: number, excluded = ['Private']) {
  const shelf = shelfOf(files), hook: { stuck?: boolean } = {}, lists = noteLists(app, app.folder);
  let last = '', version = 0;
  const below = withRaw({ ...shelf, stamp: path => files[path], read: (path, may) => hook.stuck ? new Promise(() => {}) : shelf.read(path, may), version: () => { const now = Object.keys(files).join('\n'); if (now !== last) { last = now; version++; } return version; } });
  const finder = new Finder(below, { pause: async () => {}, save: next => { lists.save(next); }, ...(limit ? { limit } : {}) });
  const notes = new NotesConnector(finder, below, { bounds: () => ({ whole: true, folders: [], excluded, fixed: [], chats: false, ...lists.read(excluded) }), about: () => ({}), allowed: () => true, always: () => [], version: () => 0, unread: () => lists.unread() });
  notes.refresh();
  return { app, files, hook, lists, finder, notes, asks: () => finder.doubts().map(one => one.entry) };
}
/** With a question open, not one note is given out. */
async function closed(it: ReturnType<typeof start>, asks: string[], what?: string, why = 'confirm') {
  assert.deepEqual(sorted(it.asks()), sorted(asks), what);
  assert.equal(it.notes.standing('Shop/Rain.md'), why, what);
  assert.equal((await it.notes.find(CODEX, asking)).refusal, why, what);
  assert.equal(await it.notes.openForUser('Old/Diary.md'), undefined, what);
}
const answer = (it: ReturnType<typeof start>, entry = 'Private') => it.notes.confirm(entry, it.finder.doubts().find(one => one.entry === entry)!.print);

/** Lets one call of Node fail. */
function failing(name: 'openSync' | 'closeSync' | 'writeFileSync' | 'fsyncSync' | 'renameSync' | 'readFileSync' | 'readdirSync' | 'rmSync' | 'statSync', how: (real: (...args: never[]) => unknown) => (...args: never[]) => unknown) {
  const all = fs as unknown as Record<string, (...args: never[]) => unknown>, real = all[name]!;
  all[name] = how(real);
  syncBuiltinESMExports();
  return () => { all[name] = real; syncBuiltinESMExports(); };
}
const refuse = () => () => { throw new Error("EACCES: permission denied, open '/Users/someone/Private'"); };

test('a question is in the file in the same turn, an answer too, and only entries of the exclusion list are stored', async () => {
  const it = start();
  assert.deepEqual(it.app.lists(), { open: ['Private'], missing: [] });
  const saved = answer(it);
  assert.equal(await saved, true);
  assert.deepEqual(it.app.lists(), { open: [], missing: ['Private'] });
  assert.deepEqual(it.app.names(), [path.basename(it.app.file())]);
  // Windows has no owner-only file modes.
  if (process.platform !== 'win32') assert.equal(fs.statSync(it.app.file()).mode & 0o077, 0);
  assert.doesNotMatch([...it.app.kept.values(), fs.readFileSync(it.app.file(), 'utf8')].join(), /MARKER|kayak|Diary|Old|Rain/);
  assert.deepEqual(start(it.app).asks(), []);
  // A folder goes to a new name while the program runs. Nothing is awaited here.
  const other = start(undefined, { 'Private/Diary.md': 'MARKER-PRIVATE', 'Shop/Rain.md': 'x' });
  assert.deepEqual(other.app.names(), []);
  other.files['Moved/Diary.md'] = other.files['Private/Diary.md']!;
  delete other.files['Private/Diary.md'];
  other.notes.renamed('Private', 'Moved');
  assert.deepEqual(other.app.lists(), { open: ['Private'], missing: [] });
});

test('an open question holds after a restart, also with something new under the old name', async () => {
  const it = start();
  await closed(start(it.app, { ...SWAPPED }), ['Private']);
});

test('a write that fails at any step leaves the question open, says no path, and a second press works', async () => {
  const steps: [string, (app: Computer) => () => void][] = [
    ['taking away a left-over', () => failing('rmSync', refuse)],
    ['making the new file', () => failing('openSync', refuse)],
    ['writing', () => failing('writeFileSync', refuse)],
    ['fsync', () => failing('fsyncSync', refuse)],
    ['close', () => failing('closeSync', real => (...args) => { real(...args); throw new Error('EIO /Users/someone/Private'); })],
    ['rename', () => failing('renameSync', refuse)],
    ['reading back', app => failing('readFileSync', real => (...args) => String(args[0]) === app.file() ? '{"open":["Private"],"missing":["Private"]}' : real(...args))],
    ['reading back at all', () => failing('readFileSync', refuse)],
  ];
  for (const [what, fail] of steps) {
    const it = start(), undo = fail(it.app);
    try {
      await assert.rejects(answer(it), (error: Error) => error.message === NOT_SAVED && error.cause === undefined, what);
      assert.equal(it.notes.standing('Shop/Rain.md'), 'confirm', what);
    } finally { undo(); }
    // Killed now, he is asked again.
    await closed(start(it.app, { ...SWAPPED }), ['Private'], what);
    assert.equal(await answer(it), true, what);
    assert.deepEqual(it.app.lists(), { open: [], missing: ['Private'] }, what);
    assert.deepEqual(it.app.names(), [path.basename(it.app.file())], what);
    assert.equal(it.notes.standing('Shop/Rain.md'), 'yes', what);
  }
  // The lists themselves: what failed does not count in memory either, whatever was there before.
  for (const [what, fail] of steps) for (const before of [undefined, { open: ['Private'], missing: ['Letters'] }]) {
    const app = computer(), excluded = ['Private', 'Letters'];
    if (!before) fs.writeFileSync(path.join(app.folder, 'note-questions-00000000-0000-4000-8000-000000000000.json'), 'x');
    const lists = noteLists(app, app.folder);
    if (before) lists.save(before); else lists.read(excluded);
    const undo = fail(app);
    try { assert.throws(() => lists.save({ open: [], missing: ['Private'] }), (error: Error) => error.message === NOT_SAVED && error.cause === undefined && !/[\\/]|EACCES/.test(String(error.stack).split('\n')[0]!), what); } finally { undo(); }
    // The question is as before, and no confirmation counts that the new lists had no more. Without a file of its own he was asked about everything.
    const held = { open: before?.open ?? excluded, missing: [] };
    assert.deepEqual(lists.read(excluded), held, what);
    // That look wrote them again, so a restart has them too.
    assert.deepEqual(noteLists(app, app.folder).read(excluded), held, what);
    lists.save({ open: [], missing: ['Private'] });
    assert.deepEqual(lists.read(excluded), { open: [], missing: ['Private'] }, what);
  }
});

test('a question that cannot be written keeps every note closed, and the next look writes it', async () => {
  const files: Record<string, string> = { 'Private/Diary.md': 'kayak MARKER-PRIVATE', 'Shop/Rain.md': 'A kayak tour is cancelled.', 'Old/Diary.md': 'x' }, it = start(undefined, files);
  await it.finder.ready();
  assert.equal(it.notes.standing('Shop/Rain.md'), 'yes');
  const undo = failing('openSync', refuse);
  try {
    files['Moved/Diary.md'] = files['Private/Diary.md']!;
    delete files['Private/Diary.md'];
    it.notes.renamed('Private', 'Moved');
    await closed(it, ['Private']);
    assert.equal(await it.notes.openForUser('Moved/Diary.md'), undefined);
    await assert.rejects(answer(it), { message: NOT_SAVED });
    await closed(it, ['Private']);
    assert.deepEqual(it.app.names(), []);
  } finally { undo(); }
  await it.notes.find(CODEX, asking);
  assert.deepEqual(it.app.lists(), { open: ['Private'], missing: [] });
});

test('a folder that cannot be flushed does not stop a save', async () => {
  let calls = 0;
  const it = start(), undo = failing('fsyncSync', real => (...args) => { if (++calls % 2 === 0) throw new Error('EINVAL'); return real(...args); });
  try { assert.equal(await answer(it), true); } finally { undo(); }
  assert.equal(calls, 2);
});

test('a damaged or unreadable file asks about every exclusion and gives out nothing', async () => {
  const files = { ...SWAPPED, 'Letters/One.md': 'MARKER-LETTER' }, excluded = ['Private', 'Letters'];
  for (const text of ['', 'null', '5', '{"open":["Pri', '{"open":[]}', '{"open":[1],"missing":["Private"]}', '{"open":"Private","missing":["Private"]}', undefined]) {
    const app = start().app;
    // Not a plain file, so it cannot be read as one.
    if (text === undefined) { fs.rmSync(app.file()); fs.mkdirSync(app.file()); } else fs.writeFileSync(app.file(), text);
    const it = start(app, { ...files }, undefined, excluded);
    await closed(it, excluded, String(text));
    if (text === undefined) continue;
    // Asked again until each has its answer, and one answer does not count for the other.
    assert.equal(await answer(it), true);
    assert.deepEqual(app.lists(), { open: ['Letters'], missing: [] });
    await closed(start(app, { ...files }, undefined, excluded), ['Letters']);
  }
  // If the startup listing failed, even recovery cannot establish what was there before.
  const app = start().app, text = '{"open":["Old/Diary "],"missing":["Private"]}', undo = failing('readdirSync', refuse);
  fs.writeFileSync(app.file(), text);
  let it;
  try {
    it = start(app, { ...files }, undefined, excluded);
    assert.equal(it.lists.current(), false);
    // This legacy fixture has no current hook. It must still report the unreadable folder.
    await closed(it, [], undefined, 'plugin-folder');
    assert.deepEqual((await it.notes.find(CODEX, asking)).notes, []);
    assert.equal(fs.readFileSync(app.file(), 'utf8'), text);
  } finally { undo(); }
  assert.deepEqual((await it.notes.find(CODEX, asking)).notes, []);
  assert.equal(it.lists.current(), false);
  await closed(it, [], undefined, 'plugin-folder');
  assert.equal(fs.readFileSync(app.file(), 'utf8'), text);
  await closed(start(app, { ...files }, undefined, excluded), ['Old/Diary ']);
});

test('without an ID and without any file it is the first day, which asks about an exclusion that names nothing', async () => {
  assert.deepEqual(noteLists(computer(), computer().folder).read(['Private']), NONE);
  await closed(start(), ['Private']);
  assert.deepEqual(start(undefined, { ...SWAPPED }).asks(), []);
  // Nothing that a test build kept there is read.
  const old = computer();
  old.kept.set('crosscheck-note-exclusions', JSON.stringify({ open: [], missing: ['Private'] }));
  await closed(start(old), ['Private']);
});

test('an ID without its file: there were lists once, so every exclusion is asked, and what is open elsewhere too', async () => {
  const files = { ...SWAPPED, 'Letters/One.md': 'x' }, excluded = ['Private', 'Letters'];
  for (const other of [false, true]) {
    const { app } = start();
    fs.rmSync(app.file());
    if (other) fs.writeFileSync(path.join(app.folder, 'note-questions-00000000-0000-4000-8000-000000000000.json'), '{"open":["Old/"],"missing":["Private"]}');
    assert.deepEqual(noteLists(app, app.folder).read(excluded), { open: [...excluded, ...other ? ['Old/'] : []], missing: [] });
    fs.rmSync(app.file());
    await closed(start(app, { ...files }, undefined, excluded), [...excluded, ...other ? ['Old/'] : []]);
    assert.deepEqual(app.lists().open.slice(0, 2), excluded, 'and it is saved at once');
  }
});

test('a question of another computer is written here before anything else, and again if that fails', async () => {
  // One that is open there, and one that is asked because that file is damaged.
  for (const text of ['{"open":["Private"],"missing":[]}', 'x']) for (const fails of [false, true]) {
    const here = computer(), there = path.join(here.folder, 'note-questions-00000000-0000-4000-8000-000000000000.json');
    fs.writeFileSync(there, text);
    const undo = fails ? failing('renameSync', refuse) : () => {};
    let it;
    try { it = start(here, { ...SWAPPED }); await closed(it, ['Private']); if (fails) assert.equal(here.names().length, 1); } finally { undo(); }
    if (fails) { assert.equal(it.notes.standing('Shop/Rain.md'), 'confirm'); await closed(it, ['Private']); }
    assert.deepEqual(here.lists(), { open: ['Private'], missing: [] });
    // He quits here, answers there, and something new has the old name.
    fs.writeFileSync(there, '{"open":[],"missing":["Private"]}');
    await closed(start(here, { ...SWAPPED }), ['Private'], 'answered there only');
  }
});

test('if no write works from the moment a question opens until a restart, every exclusion is asked', async () => {
  for (const name of ['rmSync', 'openSync', 'writeFileSync', 'fsyncSync', 'closeSync', 'renameSync', 'readFileSync'] as const) for (const kept of [false, true]) {
    const files: Record<string, string> = { 'Private/Diary.md': 'kayak MARKER-PRIVATE', 'Shop/Rain.md': 'A kayak tour is cancelled.' }, app = computer();
    // With and without a file from before. One from before says that nothing is open, and is emptied.
    if (kept) noteLists(app, app.folder).save({ open: [], missing: [] });
    const it = start(app, files);
    await it.finder.ready();
    const undo = failing(name, name === 'closeSync' ? real => (...args) => { real(...args); throw new Error('EIO'); } : refuse);
    try {
      files['Moved/Diary.md'] = files['Private/Diary.md']!;
      delete files['Private/Diary.md'];
      it.notes.renamed('Private', 'Moved');
      await closed(it, ['Private'], name);
    } finally { undo(); }
    await closed(start(app, { ...files, 'Private/New.md': 'x' }), ['Private'], name);
  }
});

/** An exclusion with a folder of its own for each, and a file that says that nothing is open. */
async function quiet(excluded: string[]) {
  const files: Record<string, string> = { 'Shop/Rain.md': 'A kayak tour is cancelled.' }, app = computer();
  for (const one of excluded) files[`${one}/One.md`] = 'x';
  noteLists(app, app.folder).save({ open: [], missing: [] });
  const it = start(app, files, undefined, excluded);
  await it.finder.ready();
  assert.deepEqual(it.asks(), []);
  const away = (name: string) => { files[`${name} away/One.md`] = files[`${name}/One.md`]!; delete files[`${name}/One.md`]; it.notes.renamed(name, `${name} away`); };
  /** Something new has each old name. */
  const again = () => start(app, { ...files, ...Object.fromEntries(excluded.map(one => [`${one}/One.md`, 'new'])) }, undefined, excluded);
  return { ...it, excluded, away, again };
}
/** A full disk: a new file holds nothing, and one that is there can still be made empty. */
const full = () => failing('writeFileSync', () => () => { throw new Error('ENOSPC: no space left on device'); });

test('a new question that cannot be written leaves an empty file, so a restart asks about every exclusion', async () => {
  const excluded = ['Private', 'Letters', 'Health'];
  for (const fail of [full, () => failing('renameSync', refuse)]) {
    const it = await quiet(excluded), undo = fail();
    try { it.away('Private'); await closed(it, ['Private']); } finally { undo(); }
    assert.equal(fs.readFileSync(it.app.file(), 'utf8'), '');
    // The old one has a new name, if the disk could give it one.
    assert.equal(it.app.names().length, fail === full ? 2 : 1);
    // Another computer without a file of its own cannot take the empty one for a no.
    const other = computer(it.app.folder);
    await closed(start(other, { ...SWAPPED, 'Letters/One.md': 'x', 'Health/One.md': 'x' }, undefined, excluded), excluded);
    assert.deepEqual(other.lists().open, excluded);
    // This computer still knows better than the disk.
    await closed(it.again(), excluded);
  }
});

test('a save that works again holds the newest questions, and only the real ones', async () => {
  const excluded = ['Private', 'Letters', 'Health'];
  const it = await quiet(excluded), undo = full();
  try { it.away('Private'); it.away('Letters'); await closed(it, ['Private', 'Letters']); } finally { undo(); }
  // Any look is enough, also one that only asks about a note.
  it.notes.mayRead('Shop/Rain.md', CODEX);
  assert.deepEqual(it.app.lists(), { open: ['Private', 'Letters'], missing: [] });
  await closed(it.again(), ['Private', 'Letters']);
});

test('an answer that could not be saved is never written later by itself', async () => {
  const it = await quiet(['Private', 'Letters']);
  it.away('Private');
  const undo = full();
  try { await assert.rejects(answer(it), { message: NOT_SAVED }); it.away('Letters'); await closed(it, ['Private', 'Letters']); } finally { undo(); }
  it.notes.mayRead('Shop/Rain.md', CODEX);
  assert.deepEqual(it.app.lists(), { open: ['Private', 'Letters'], missing: [] });
  await closed(it.again(), ['Private', 'Letters']);
  assert.equal(await answer(it), true);
  assert.deepEqual(it.app.lists(), { open: ['Letters'], missing: ['Private'] });
});

test('the second try writes what was asked, whatever his list says by then', async () => {
  const { app } = start();
  fs.writeFileSync(app.file(), 'x');
  const lists = noteLists(app, app.folder), undo = failing('renameSync', refuse);
  try { assert.deepEqual(lists.read(['Private', 'Letters']).open, ['Private', 'Letters']); } finally { undo(); }
  lists.read(['Kitchen']);
  assert.deepEqual(app.lists(), { open: ['Private', 'Letters'], missing: [] });
});

test('a first write that fails: a question that opens after it is in the file as soon as one works', async () => {
  // Another computer takes that question over.
  for (const again of [false, true]) {
    const excluded = ['Private', 'Letters'], one = await quiet(excluded);
    one.away('Letters');
    assert.deepEqual(one.app.lists().open, ['Letters']);
    const here = computer(one.app.folder), files: Record<string, string> = { 'Shop/Rain.md': 'A kayak tour.', 'Private/One.md': 'x', 'Letters/One.md': 'x' }, undo = failing('renameSync', refuse);
    let it;
    try {
      it = start(here, files, undefined, excluded);
      await closed(it, ['Letters']);
      if (again) { files['Old P/One.md'] = 'kayak MARKER'; delete files['Private/One.md']; it.notes.renamed('Private', 'Old P'); await closed(it, excluded); }
    } finally { undo(); }
    if (again) { it.notes.mayRead('Shop/Rain.md', CODEX); assert.deepEqual(new Set(here.lists().open), new Set(excluded)); }
    const last = start(here, { ...files, 'Private/One.md': 'new' }, undefined, excluded);
    // Without a write that worked every exclusion is asked.
    await closed(last, excluded);
    await answer(last, 'Letters');
    await closed(last, ['Private']);
  }
});

test('a question about an exclusion that is not in the list of this computer stays, also in its file and after a restart', async () => {
  const app = computer(), open = ['Old/', 'private', 'Never here'];
  fs.writeFileSync(path.join(app.folder, 'note-questions-00000001-0000-4000-8000-000000000000.json'), JSON.stringify({ open, missing: [] }));
  for (let n = 0; n < 2; n++) {
    const it = start(app, { ...SWAPPED });
    await it.finder.ready();
    for (const one of open) assert.ok(it.asks().includes(one), one);
    assert.equal(it.notes.standing('Shop/Rain.md'), 'confirm');
    it.notes.changed('Shop/Rain.md');
    await it.finder.ready();
    for (const one of open) assert.ok(app.lists().open.includes(one), one);
  }
});

test('confirming that only the note "X.md" is there for "X" is kept exactly as it is, also after a restart', async () => {
  const app = computer(), files = { 'Private.md': 'x', 'Shop/Rain.md': 'A kayak tour is cancelled.' }, it = start(app, files);
  await closed(it, ['Private']);
  assert.equal(await answer(it), true);
  assert.deepEqual(app.lists(), { open: [], missing: ['Private\n'] });
  const again = start(app, files);
  assert.deepEqual(again.asks(), []);
  assert.equal(again.notes.standing('Private.md'), 'excluded');
  assert.deepEqual(app.lists(), { open: [], missing: ['Private\n'] });
});

test('a correction or giving an exclusion up counts only once it is saved, and says no path if it is not', async () => {
  for (const how of ['corrected', 'drop'] as const) {
    const excluded = ['Private'], it = start(undefined, { 'Private/One.md': 'kayak', 'Shop/Rain.md': 'A kayak tour.' }, undefined, excluded);
    await it.finder.ready();
    it.files['New/One.md'] = 'kayak'; delete it.files['Private/One.md'];
    it.notes.renamed('Private', 'New');
    await closed(it, ['Private']);
    const press = () => it.notes[how]('Private', it.finder.doubts()[0]!.print);
    assert.equal(await press(), false, 'not before his list says so');
    excluded.splice(0, 1, ...how === 'corrected' ? ['New'] : []);
    // His list alone answers nothing.
    await closed(it, ['Private']);
    assert.equal(it.notes.standing('Private/One.md'), 'confirm');
    const undo = failing('renameSync', refuse);
    try { await assert.rejects(press(), { message: NOT_SAVED }); await closed(it, ['Private']); } finally { undo(); }
    await closed(start(it.app, { ...it.files }, undefined, excluded), ['Private'], 'after a restart');
    assert.equal(await press(), true, how);
    assert.deepEqual(it.app.lists().open, []);
    assert.equal(it.notes.standing('Shop/Rain.md'), 'yes');
    assert.equal(it.notes.standing('New/One.md'), how === 'corrected' ? 'excluded' : 'yes');
    // Given up is given up, also here.
    it.files['Private/Two.md'] = 'x';
    it.notes.changed('Private/Two.md');
    assert.equal(it.notes.standing('Private/Two.md'), 'yes');
    assert.deepEqual(start(it.app, { ...it.files }, undefined, excluded).asks(), []);
  }
});

test('an exclusion taken out of the list that names nothing any more is not ended by confirming, only by giving it up', async () => {
  for (const again of [false, true]) for (const now of [[], ['Private/'], ['Letters']]) {
    const excluded = ['Private'], what = JSON.stringify([again, now]);
    let it = start(undefined, { 'Private/One.md': 'kayak MARKER', 'Shop/Rain.md': 'A kayak tour.' }, undefined, excluded);
    await it.finder.ready();
    // Gone without a word from Obsidian, so nobody knows where to.
    delete it.files['Private/One.md'];
    it.notes.changed('Private/One.md');
    await it.finder.ready();
    await closed(it, ['Private'], what);
    excluded.splice(0, 1, ...now);
    if (again) it = start(it.app, { ...it.files }, undefined, excluded);
    it.notes.refresh();
    await it.finder.ready();
    assert.ok(it.asks().includes('Private'), what);
    assert.equal(await answer(it), false, what);
    assert.ok(it.asks().includes('Private') && it.app.lists().open.includes('Private'), what);
    assert.equal(it.notes.standing('Shop/Rain.md'), 'confirm', what);
    // Under its old name it is still closed.
    it.files['Private/One.md'] = 'kayak MARKER';
    it.notes.changed('Private/One.md');
    await it.finder.ready();
    assert.notEqual(it.notes.standing('Private/One.md'), 'yes', what);
    assert.equal(await it.notes.drop('Private', it.finder.doubts().find(one => one.entry === 'Private')!.print), true, what);
    assert.ok(!it.app.lists().open.includes('Private'), what);
  }
});

test('while the disk goes on changing a search ends and says to try again', { timeout: 60000 }, async () => {
  const files: Record<string, string> = { 'Private/One.md': 'x', 'Shop/Rain.md': 'A kayak tour is cancelled.' }, shelf = shelfOf(files);
  let on = false, n = 0;
  // Each look at the disk finds something else gone, and the next one has it back.
  const below = withRaw({ ...shelf, stamp: path => files[path], gone: paths => on && ++n % 2 ? paths.filter(path => path === 'Private/One.md') : [], version: () => n });
  const finder = new Finder(below, { pause: async () => {} }), notes = new NotesConnector(finder, below, { bounds: () => ({ whole: true, folders: [], excluded: ['Private'], fixed: [], missing: [], chats: false }), about: () => ({}), allowed: () => true, always: () => [], version: () => 0 });
  notes.refresh();
  await finder.ready();
  assert.equal((await notes.find(CODEX, asking)).notes.length, 1);
  on = true;
  const found = await notes.find(CODEX, asking);
  assert.deepEqual([found.state, found.refusal, found.notes], ['checking', 'checking', []]);
  on = false;
  assert.equal((await notes.find(CODEX, asking)).notes.length, 1);
});

test('an emptied or damaged file on one computer closes no question on another', async () => {
  const one = start(), here = computer(one.app.folder);
  await closed(start(here, { ...SWAPPED }), ['Private']);
  for (const text of ['', 'x']) { fs.writeFileSync(one.app.file(), text); await closed(start(here, { ...SWAPPED }), ['Private']); }
});

test('a lost ID: every open question is asked again, no confirmation counts, and no other file is touched', async () => {
  for (const lost of [undefined, 'null', '"../../data"', '5', '{}']) {
    const { app } = start(), before = app.file(), text = fs.readFileSync(before, 'utf8');
    if (lost === undefined) app.kept.clear(); else for (const key of app.kept.keys()) app.kept.set(key, lost);
    const it = start(app, { ...SWAPPED });
    await closed(it, ['Private'], lost);
    assert.equal(await answer(it), true);
    assert.equal(fs.readFileSync(before, 'utf8'), text);
    assert.equal(app.names().length, 2);
    assert.notEqual(app.file(), before);
    assert.deepEqual(start(app, { ...SWAPPED }).asks(), [], 'its own file counts now');
  }
});

test('another computer: its open question is asked here too, its confirmation does not count, and its file stays as it is', async () => {
  const one = start(), here = computer(one.app.folder);
  await closed(start(here, { ...SWAPPED }), ['Private']);
  assert.equal(await answer(one), true);
  const text = fs.readFileSync(one.app.file(), 'utf8');
  assert.deepEqual(one.app.lists(), { open: [], missing: ['Private'] });
  const it = start(here, { ...SWAPPED });
  await closed(it, ['Private'], 'confirmed there only');
  assert.equal(await answer(it), true);
  assert.equal(fs.readFileSync(one.app.file(), 'utf8'), text);
  assert.notEqual(here.file(), one.app.file());
  assert.deepEqual(start(here, { ...SWAPPED }).asks(), [], 'once');
  // One of the others cannot be read, so nobody knows what was asked there.
  fs.writeFileSync(one.app.file(), 'x');
  await closed(start(computer(one.app.folder), { ...SWAPPED }), ['Private']);
});

test('questions of other computers are taken over exactly as written, whatever the list of now says', () => {
  const dir = computer().folder;
  const put = (n: number, open: string[]) => fs.writeFileSync(path.join(dir, `note-questions-0000000${n}-0000-4000-8000-000000000000.json`), JSON.stringify({ open, missing: ['Private'] }));
  put(1, ['Private/', ' private', 'Old diary']);
  put(2, ['Old diary', 'Pr\u0131vate']);
  const read = () => { const { open, missing } = noteLists(computer(dir), dir).read(['Private', 'Letters']); return { open: sorted(open), missing }; };
  assert.deepEqual(read(), { open: sorted(['Private/', ' private', 'Old diary']), missing: [] }, 'the same form once, with the first foreign spelling');
  fs.writeFileSync(path.join(dir, 'note-questions-00000003-0000-4000-8000-000000000000.json'), 'x');
  assert.deepEqual(read(), { open: sorted(['Letters', 'Private/', ' private', 'Old diary']), missing: [] }, 'and every exclusion, if one file cannot be read');
});

test('an answer here does not close a question that is open on another computer', async () => {
  const there = start(computer(), { ...GONE }), here = computer(there.app.folder), text = fs.readFileSync(there.app.file(), 'utf8');
  assert.deepEqual(there.app.lists(), { open: ['Private'], missing: [] });
  const it = start(here, { ...SWAPPED });
  await closed(it, ['Private']);
  assert.equal(await answer(it), true);
  assert.equal(it.notes.standing('Shop/Rain.md'), 'yes');
  assert.equal(fs.readFileSync(there.app.file(), 'utf8'), text);
  await closed(start(there.app, { ...SWAPPED }), ['Private'], 'still open there after its restart');
});

test('a temporary file that a crash left behind is no list, and the next save takes it away', async () => {
  const it = start(), left = `${it.app.file()}.new`, other = path.join(it.app.folder, 'note-questions-00000000-0000-4000-8000-000000000000.json.new');
  for (const file of [left, other]) fs.writeFileSync(file, '{"open":[],"missing":["Private"]}');
  const again = start(it.app, { ...SWAPPED });
  await closed(again, ['Private']);
  assert.equal(await answer(again), true);
  assert.deepEqual(it.app.names(), [path.basename(it.app.file()), path.basename(other)].sort());
  assert.deepEqual(it.app.lists(), { open: [], missing: [] });
});

test('a disk that never answers holds nothing up for good: every question ends with no', { timeout: 20000 }, async () => {
  const it = start(undefined, { 'Private/Diary.md': 'MARKER-PRIVATE', 'Shop/Rain.md': 'A kayak tour is cancelled.' }, 40), path = 'Shop/Rain.md';
  await it.finder.ready();
  const kept = (await it.notes.find(CODEX, asking)).notes.map(({ path, print, text }) => ({ path, print, text }));
  assert.equal(kept.length, 1);
  const sent = await it.notes.pack(CODEX, kept);
  assert.ok(sent.ok && sent.still() === undefined);
  it.hook.stuck = true;
  assert.equal(await it.notes.open(CODEX, path), undefined);
  assert.equal(await it.notes.openForUser(path), undefined);
  assert.deepEqual(await it.notes.pack(CODEX, kept), { ok: false, changed: [{ path, why: 'unreadable' }] });
  // Without an event the file is still the one that was read, so that text may go. After one it may not, because the new reading never ends.
  assert.equal(sent.still(), undefined);
  it.notes.changed(path);
  await it.finder.ready();
  assert.match(sent.still()!, /A note changed/);
  assert.deepEqual((await it.notes.find(CODEX, asking)).notes, []);
  it.hook.stuck = false;
  it.notes.changed(path);
  await it.finder.ready();
  assert.equal((await it.notes.find(CODEX, asking)).notes.length, 1);
});

/** "Old" has an open question and is no longer in his list. Then the disk fails, and "Private" gets a question too. */
async function old(fail: () => () => void, act: (it: Awaited<ReturnType<typeof quiet>>, excluded: string[]) => unknown = () => {}) {
  const excluded = ['Old', 'Private'], it = await quiet(excluded);
  it.away('Old');
  excluded.shift();
  it.notes.refresh();
  assert.deepEqual(it.app.lists().open, ['Old']);
  const undo = fail();
  try { it.away('Private'); await closed(it, ['Old', 'Private']); await act(it, excluded); } finally { undo(); }
  const others = () => it.app.names().filter(name => name !== path.basename(it.app.file()));
  return { it, others, read: (name: string) => fs.readFileSync(path.join(it.app.folder, name), 'utf8') };
}
test('a full disk keeps the question about an exclusion that his list has no more', async () => {
  const { it, others, read } = await old(full, async it => { for (let i = 0; i < 5; i++) { it.notes.mayRead('Shop/Rain.md', CODEX); await assert.rejects(answer(it), { message: NOT_SAVED }); } });
  // However often it failed, there is one.
  assert.deepEqual(others().map(name => (JSON.parse(read(name)) as Saved).open), [['Old']]);
  const original = read(others()[0]!);
  assert.equal(read(path.basename(it.app.file())), '');
  await closed(it.again(), ['Private', 'Old']);
  assert.deepEqual(sorted(it.app.lists().open), ['Old', 'Private']);
  // It took the renamed one over as from another computer. Both that one and the empty original stay.
  assert.deepEqual(others().map(read).sort(), ['', original]);
  // It is not read again, so an answer ends the question for good.
  const last = it.again();
  await closed(last, ['Private', 'Old']);
  for (const entry of ['Private', 'Old']) { const one = last.finder.doubts().find(one => one.entry === entry)!; assert.equal(await (entry === 'Old' ? last.notes.drop(entry, one.print) : last.notes.confirm(entry, one.print)), true, entry); }
  assert.deepEqual(it.again().asks(), []);
});

test('the renamed file goes with the first good save that holds all of its questions, and no other file does', async () => {
  const foreign = 'note-questions-00000000-0000-4000-8000-000000000000.json';
  const { it, others } = await old(full, it => { fs.symlinkSync('/nowhere', path.join(it.app.folder, 'x')); fs.renameSync(path.join(it.app.folder, 'x'), path.join(it.app.folder, foreign)); });
  assert.equal(others().length, 2);
  it.notes.mayRead('Shop/Rain.md', CODEX);
  assert.deepEqual(sorted(it.app.lists().open), ['Old', 'Private']);
  assert.deepEqual(others(), [foreign]);
  await closed(it.again(), it.app.lists().open);
  assert.deepEqual(others(), [foreign]);
  // One that got another question since then stays.
  const changed = computer(), its = noteLists(changed, changed.folder);
  its.save({ open: ['Old'], missing: [] });
  const back = full();
  try { assert.throws(() => { its.save({ open: ['Old', 'Private'], missing: [] }); }, { message: NOT_SAVED }); } finally { back(); }
  const renamed = path.join(changed.folder, changed.names().find(name => name !== path.basename(changed.file()))!), had = whole(renamed);
  fs.writeFileSync(renamed, JSON.stringify({ ...had, asked: [...had.asked, ['Letters', 'x']] }));
  its.save(NONE);
  assert.ok(fs.existsSync(renamed));
  // His answer in the next good save counts for the question in it too, so it goes, and another computer still gets both.
  const app = computer(), lists = noteLists(app, app.folder);
  lists.save({ open: ['Old'], missing: [] });
  const undo = full();
  try { assert.throws(() => { lists.save({ open: ['Old', 'Private'], missing: [] }); }, { message: NOT_SAVED }); } finally { undo(); }
  lists.save({ open: ['Private'], missing: [] });
  assert.equal(app.names().length, 1);
  assert.deepEqual(sorted(noteLists(computer(app.folder), app.folder).read(['Old', 'Private']).open), ['Old', 'Private']);
  lists.save({ open: ['Private', 'Old'], missing: [] });
  assert.deepEqual(sorted(noteLists(app, app.folder).read([]).open), ['Old', 'Private']);
});

test('if the old file cannot be renamed it is emptied, and only what his list has is asked: the limit in contract.ts', async () => {
  const { it, others, read } = await old(() => failing('renameSync', refuse));
  assert.deepEqual([others(), read(path.basename(it.app.file()))], [[], '']);
  await closed(it.again(), ['Private']);
  // If nothing at all can be opened, renaming still works, and the ID has no file.
  const blocked = await old(() => failing('openSync', refuse));
  assert.equal(fs.existsSync(blocked.it.app.file()), false);
  assert.equal(blocked.others().length, 1);
  await closed(blocked.it.again(), ['Private', 'Old']);
});

test('three computers: a renamed file makes the others ask once more, and loses nothing', async () => {
  const { it, others, read } = await old(full), files = { ...SWAPPED, 'Old/New.md': 'x' }, name = others()[0]!, text = read(name);
  // One that never had a file, and one that has its own.
  const second = computer(it.app.folder), third = computer(it.app.folder);
  noteLists(third, third.folder).save({ open: [], missing: ['Private'] });
  await closed(start(second, { ...files }, undefined, ['Private']), ['Private', 'Old']);
  await closed(start(third, { ...files }, undefined, ['Private']), ['Private', 'Old']);
  const again = start(second, { ...files }, undefined, ['Private']);
  for (const entry of ['Private', 'Old']) assert.equal(await again.notes.drop(entry, again.finder.doubts().find(one => one.entry === entry)!.print), entry === 'Old', entry);
  assert.equal(await answer(again), true);
  assert.deepEqual(start(second, { ...files }, undefined, ['Private']).asks(), [], 'once');
  // Neither of them touched it, and the first still has its questions.
  assert.equal(read(name), text);
  await closed(it.again(), ['Private', 'Old']);
});

test('a renamed file that is damaged asks about every exclusion and stays', async () => {
  for (const when of ['before', 'after']) {
    const app = computer(), lists = noteLists(app, app.folder), excluded = ['Private', 'Letters'], others = () => app.names().filter(name => name !== path.basename(app.file()));
    lists.save({ open: ['Old'], missing: [] });
    if (when === 'before') fs.writeFileSync(app.file(), '{"open":["Ol');
    const undo = full();
    try { assert.throws(() => { lists.save({ open: ['Old', 'Private'], missing: [] }); }, { message: NOT_SAVED }); } finally { undo(); }
    assert.equal(others().length, 1);
    if (when === 'after') fs.writeFileSync(path.join(app.folder, others()[0]!), '{"open":["Ol');
    for (const from of [app, computer(app.folder)]) assert.deepEqual(noteLists({ loadLocalStorage: key => from.loadLocalStorage(key) as string | null, saveLocalStorage: () => {} }, app.folder).read(excluded).open, excluded, when);
    lists.save({ open: ['Old', 'Private'], missing: [] });
    // Nobody knows what was in it.
    assert.ok(others().some(name => fs.readFileSync(path.join(app.folder, name), 'utf8') === '{"open":["Ol'), when);
    const later = noteLists(app, app.folder);
    assert.deepEqual(sorted(later.read(excluded).open), ['Letters', 'Old', 'Private'], 'and he is asked about it, but once');
    later.save(NONE);
    assert.deepEqual(noteLists(app, app.folder).read(excluded), NONE);
  }
});

test('if the storage drops the ID or throws, the question is in one file that every start finds again', async () => {
  const drops = () => {}, throws = () => { throw new Error('QuotaExceededError /Users/someone/Private'); };
  for (const how of [drops, throws]) for (const loads of [true, false]) {
    const app = computer();
    app.write = how;
    if (!loads) app.loadLocalStorage = throws;
    const excluded = ['Private'], files: Record<string, string> = { 'Shop/Rain.md': 'A kayak tour is cancelled.', 'Private/One.md': 'kayak MARKER' }, it = start(app, files, undefined, excluded);
    await it.finder.ready();
    assert.deepEqual([it.asks(), app.names()], [[], []]);
    files['Away/One.md'] = files['Private/One.md']!; delete files['Private/One.md'];
    it.notes.renamed('Private', 'Away');
    await closed(it, ['Private']);
    // Something new has the old name, start after start.
    files['Private/New.md'] = 'x';
    let last = it;
    for (let i = 0; i < 4; i++) { last = start(app, files, undefined, excluded); await closed(last, ['Private']); assert.equal(app.names().length, 1); }
    // The answer counts at the next start too.
    assert.equal(await answer(last), true);
    assert.deepEqual([start(app, files, undefined, excluded).asks(), app.names().length], [[], 1]);
    // So does the one that nothing is there for it.
    const empty = start(Object.assign(computer(), { write: how }));
    await closed(empty, ['Private']);
    assert.equal(await answer(empty), true);
    assert.deepEqual(start(empty.app).asks(), []);
    // Another computer with the same trouble has its own file. Here only the folder tells them apart.
    const copy = computer();
    copy.write = how;
    for (const name of app.names()) fs.copyFileSync(path.join(app.folder, name), path.join(copy.folder, name));
    noteLists(copy, copy.folder).save({ open: ['Private'], missing: [] });
    assert.equal(copy.names().length, 2);
  }
});

test('a storage that keeps the ID again: the questions of both files count, once', () => {
  for (const damaged of [false, true]) for (const fails of [false, true]) {
    const app = computer(), excluded = ['Private', 'Letters'], { write } = app;
    noteLists(app, app.folder).save({ open: [], missing: ['Private'] });
    const kept = app.kept.get('crosscheck-this-computer')!;
    app.kept.clear(); app.write = () => {};
    noteLists(app, app.folder).save({ open: ['Old'], missing: [] });
    app.kept.set('crosscheck-this-computer', kept); app.write = write;
    const spare = app.names().find(name => name !== path.basename(app.file()))!;
    if (damaged) fs.writeFileSync(path.join(app.folder, spare), 'x');
    const all = damaged ? excluded : ['Old'], undo = fails ? full() : () => {}, lists = noteLists(app, app.folder);
    try { assert.deepEqual(lists.read(excluded).open, all); } finally { undo(); }
    lists.read(excluded);
    assert.deepEqual(app.lists().open, all);
    lists.save(NONE);
    assert.deepEqual([noteLists(app, app.folder).read(excluded), app.names().length], [NONE, 2]);
  }
});

test('a copied ID belongs to the old folder: all questions once, no marks or writes to that file', () => {
  const key = 'crosscheck-this-computer', excluded = ['Private', 'Letters'];
  for (const how of ['copy', 'new inode', 'legacy', 'no digest', 'wrong digest', 'unavailable']) {
    const first = computer(), original = noteLists(first, first.folder);
    original.save({ open: ['Old'], missing: ['Private'] });
    const record = first.loadLocalStorage(key) as { id: string; digest: string };
    assert.match(record.digest, /^[0-9a-f]{32}$/);
    assert.equal(first.kept.size, 1);
    assert.equal([...first.kept.values()].join().includes(first.folder), false);
    const app = how === 'copy' ? computer() : first;
    if (how === 'copy') {
      app.kept.set(key, first.kept.get(key)!);
      fs.copyFileSync(first.file(), app.file());
    }
    const old = app.file(), bytes = fs.readFileSync(old);
    if (how === 'new inode') {
      const other = path.join(computer().folder, 'original');
      fs.renameSync(app.folder, other);
      fs.mkdirSync(app.folder);
      fs.copyFileSync(path.join(other, path.basename(old)), old);
    }
    if (how === 'legacy') app.write(key, record.id);
    if (how === 'no digest') app.write(key, { id: record.id });
    if (how === 'wrong digest') app.write(key, { ...record, digest: 'wrong' });
    const undo = how === 'unavailable' ? failing('statSync', refuse) : () => {};
    let lists;
    try { lists = noteLists(app, app.folder); } finally { undo(); }
    assert.deepEqual(lists.read(excluded), { open: [...excluded, 'Old'], missing: [] }, how);
    assert.notEqual(app.file(), old, how);
    assert.deepEqual(whole(app.file()).asked, [], how);
    lists.save(NONE);
    if (how === 'unavailable') {
      // The first healthy start still cannot trust the ID made without a digest.
      const recovered = noteLists(app, app.folder);
      assert.deepEqual(recovered.read(excluded).open, [...excluded, 'Old']);
      assert.deepEqual(whole(app.file()).asked, []);
      recovered.save(NONE);
    }
    const current = app.file();
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(noteLists(app, app.folder).read(excluded), NONE, how);
      assert.equal(app.file(), current);
      assert.deepEqual(fs.readFileSync(old), bytes);
    }
  }
});

test('an answer that failed after a question that failed is no answer', () => {
  const app = computer(), lists = noteLists(app, app.folder), asks = { open: ['Private'], missing: [] };
  lists.save(NONE);
  const undo = full();
  try { for (const next of [asks, NONE]) assert.throws(() => { lists.save(next); }, { message: NOT_SAVED }); } finally { undo(); }
  assert.deepEqual(lists.read(['Private']), asks);
  assert.deepEqual(noteLists(app, app.folder).read(['Private']), asks);
});

test('a confirmation that counts no more, because the folder is there again, does not come back after a save that failed', () => {
  // Also if the old file can only be emptied.
  for (const fail of [full, () => failing('renameSync', refuse)]) {
    const app = computer(), lists = noteLists(app, app.folder);
    lists.save({ open: [], missing: ['Private'] });
    const undo = fail();
    try { assert.throws(() => { lists.save(NONE); }, { message: NOT_SAVED }); } finally { undo(); }
    assert.deepEqual(noteLists(app, app.folder).read(['Private']), { open: ['Private'], missing: [] });
  }
});

test('a save that fails never touches what a link leads to', () => {
  const app = computer(), lists = noteLists(app, app.folder), away = path.join(computer().folder, 'his.txt');
  lists.save({ open: ['Private'], missing: [] });
  fs.writeFileSync(away, 'his text'); fs.rmSync(app.file()); fs.symlinkSync(away, app.file());
  const undo = failing('renameSync', refuse);
  try { assert.throws(() => { lists.save({ open: ['Work'], missing: [] }); }, { message: NOT_SAVED }); } finally { undo(); }
  assert.equal(fs.readFileSync(away, 'utf8'), 'his text');
  assert.equal(fs.lstatSync(app.file()).isSymbolicLink(), true);
});

test('while nothing can be saved, a question stays although his list has it no more and the file it came from is gone', () => {
  const other = computer(), here = computer(other.folder);
  noteLists(other, other.folder).save({ open: ['Private'], missing: [] });
  const undo = failing('writeFileSync', refuse);
  try {
    const lists = noteLists(here, here.folder);
    assert.deepEqual(lists.read(['Private']).open, ['Private']);
    fs.rmSync(other.file());
    assert.deepEqual(lists.read([]).open, ['Private']);
  } finally { undo(); }
});

test('once the folder can be read again nothing says any more that it cannot', () => {
  const app = computer(), lists = noteLists(app, app.folder), undo = failing('readdirSync', refuse);
  try { assert.throws(() => lists.read(['Private'])); assert.equal(lists.unread(), true); } finally { undo(); }
  // He is asked about everything after that.
  assert.deepEqual(lists.read(['Private']).open, ['Private']);
  assert.equal(lists.unread(), false);
});

type Two = [ReturnType<typeof shared>[0], ReturnType<typeof shared>[0]];
/** Computers that share the plugin's folder. Each look is a start of Obsidian. */
function shared(...lists: string[][]) {
  const folder = computer().folder, all = lists.map(excluded => {
    const app = computer(folder);
    let on = noteLists(app, folder);
    const save = (open: string[], missing: string[] = []) => { on.save({ open, missing }); }, open = () => on.read(excluded).open;
    return { app, excluded, save, start: () => { on = noteLists(app, folder); return sorted(open()); }, open, ask: (entry: string) => { save([...open(), entry]); }, answer: (entry: string) => { save(open().filter(one => one !== entry)); } };
  });
  for (const one of all) one.save([]);
  for (const one of all) one.start(); // Everyone starts with all the initial files already present.
  return all;
}

test('a question of another computer is asked here once, open or answered, although there is a file of its own', () => {
  for (const answered of [false, true]) {
    const [a, b] = shared(['Private'], ['Private']) as Two;
    a.ask('Private');
    if (answered) a.answer('Private');
    const text = fs.readFileSync(a.app.file(), 'utf8');
    assert.deepEqual([b.start(), b.start()], [['Private'], ['Private']]);
    b.answer('Private');
    assert.deepEqual([b.start(), b.start()], [[], []]);
    // Its answer is no answer there.
    assert.equal(fs.readFileSync(a.app.file(), 'utf8'), text);
    assert.deepEqual(a.start(), answered ? [] : ['Private']);
    if (!answered) a.answer('Private');
    assert.deepEqual(b.start(), [], 'an answer there is no new question');
    // A new one there.
    a.ask('Private');
    if (answered) a.answer('Private');
    assert.deepEqual(b.start(), ['Private'], 'a new question');
    b.answer('Private');
    assert.deepEqual(b.start(), []);
    if (!answered) a.answer('Private');
    // A new computer: once for each.
    const c = computer(a.app.folder), again = () => noteLists(c, c.folder);
    const lists = again();
    assert.deepEqual(lists.read(['Private', 'Letters']).open, ['Private']);
    lists.save(NONE);
    assert.deepEqual([again().read(['Private', 'Letters']).open, a.start(), b.start()], [[], [], []]);
  }
  // An open one also counts if the list here does not have it, and the answers may differ.
  const [a, b] = shared(['Private'], []) as Two;
  a.ask('Private');
  assert.deepEqual(b.start(), ['Private']);
  b.answer('Private');
  a.save([], ['Private']);
  assert.deepEqual([b.start(), b.app.lists(), a.start(), a.app.lists()], [[], NONE, [], { open: [], missing: ['Private'] }]);
});

test('a question that another computer answered is asked for every exclusion here that has to do with it', () => {
  for (const [there, here, asks] of [
    ['Private', ['private/'], ['private/']], ['Work', ['Work/Private', 'Letters'], ['Work/Private']], ['Work/Private', ['Work'], ['Work']], ['Health', ['Health.md'], ['Health.md']],
    ['../x', ['Letters'], ['Letters']], ['Private', ['../x'], ['../x']], ['Trips', ['Private'], []], ['Work', ['Workshop'], []], ['Private', [], []],
  ] as [string, string[], string[]][]) {
    const [a, b] = shared([there], here) as Two, what = `${there}, ${here}`;
    a.ask(there); a.answer(there);
    assert.deepEqual(b.start(), asks, what);
    for (const one of asks) b.answer(one);
    assert.deepEqual(b.start(), [], what);
    // Not known here yet, so it is asked once his list has it, for example because his settings came later.
    if (!asks.length) { b.save([]); b.excluded.push(there); assert.deepEqual(b.start(), [there], what); b.answer(there); assert.deepEqual(b.start(), [], what); }
  }
});

test('computers that start in turn do not ask each other without end', () => {
  for (const n of [2, 3]) for (const damaged of [false, true]) {
    const all = shared(...Array.from({ length: n }, () => ['Private', 'Letters'])), [a] = all, asked = all.map(() => 0);
    if (damaged) fs.writeFileSync(path.join(a!.app.folder, 'note-questions-old.json'), 'x'); else a!.ask('Private');
    for (let round = 0; round < 5; round++) all.forEach((one, i) => { for (const entry of one.start()) { asked[i]!++; one.answer(entry); } });
    assert.deepEqual(asked, all.map(() => damaged ? 2 : 1));
  }
});

test('an open question travels as written with every distinct overlap here, without starting a second round', () => {
  for (const [there, here, extra] of [
    ['Private', ['private', 'Letters'], []], ['Private', ['private/'], ['private/']], ['Work', ['Work/Private', 'Work/Other'], ['Work/Private', 'Work/Other']],
    ['Work/Private', ['Work'], ['Work']], ['Health', ['Health.md'], ['Health.md']], ['Health.md', ['Health'], ['Health']],
    ['../x', ['Letters', 'Private'], ['Letters', 'Private']], ['Private', ['../x'], ['../x']],
  ] as [string, string[], string[]][]) {
    const [a, b] = shared([there], here) as Two;
    a.ask(there);
    assert.deepEqual(b.start(), sorted([there, ...extra]));
    assert.deepEqual(whole(b.app.file()).asked, []);
    for (const e of b.open()) b.answer(e);
    assert.deepEqual([b.start(), a.start()], [[], [there]]);
    a.answer(there);
    assert.deepEqual([a.start(), b.start()], [[], []]);
  }
});

test('a real move or disappearance while already open gets a new mark, even after takeover or restart', async () => {
  for (const taken of [false, true]) for (const rename of [false, true]) {
    const [a, b] = shared(['Private'], ['Private']) as Two;
    if (taken) { b.ask('Private'); a.start(); b.answer('Private'); }
    else { a.ask('Private'); b.start(); b.answer('Private'); }
    const before = whole(a.app.file()).asked;
    const it = start(a.app, { ...SWAPPED });
    await it.finder.ready();
    assert.deepEqual(whole(a.app.file()).asked, before, 'no change on restart');
    delete it.files['Private/New.md'];
    if (rename) { it.files['Away/New.md'] = 'x'; it.notes.renamed('Private', 'Away'); }
    else it.notes.changed('Private/New.md');
    await it.finder.ready();
    assert.deepEqual(it.asks(), ['Private']);
    const after = whole(a.app.file()).asked;
    assert.equal(after.length, 1);
    assert.notDeepEqual(after, before);
    assert.equal(await answer(it), true);
    assert.deepEqual(b.start(), ['Private']);
    b.answer('Private');
    assert.deepEqual([b.start(), a.start(), b.start()], [[], [], []]);
  }
});

test('an unreadable open foreign entry with no local overlap to stand for it still blocks until dropped', async () => {
  const [a, b] = shared(['../x'], []) as Two;
  a.ask('../x');
  const it = start(b.app, { ...SWAPPED }, undefined, []);
  await closed(it, ['../x']);
  const shown = it.finder.doubts()[0]!.print;
  assert.equal(await it.notes.confirm('../x', shown), false);
  assert.equal(await it.notes.drop('../x', shown), true);
  assert.deepEqual(b.start(), []);
});

test('one failed mark-only save keeps that move through retry and close', async () => {
  const [a, b] = shared(['Private'], ['Private']) as Two;
  a.ask('Private'); b.start(); b.answer('Private');
  const old = whole(a.app.file()).asked;
  const it = start(a.app, { ...SWAPPED });
  await it.finder.ready();
  const undo = full();
  try {
    delete it.files['Private/New.md']; it.files['Away/New.md'] = 'x';
    it.notes.renamed('Private', 'Away');
    await it.finder.ready();
  } finally { undo(); }
  it.finder.close();
  assert.notDeepEqual(whole(a.app.file()).asked, old);
  assert.deepEqual(b.start(), ['Private']);
});

test('a lost or damaged own file issues fresh marks, while a failed preservation leaves every byte intact', () => {
  for (const damage of [false, true]) {
    const [a, b] = shared(['Private', 'Work'], ['Private', 'Work']) as Two;
    const file = a.app.file(), broken = '{"open":["Old"';
    if (damage) fs.writeFileSync(file, broken); else fs.rmSync(file);
    const lists = noteLists(a.app, a.app.folder);
    if (damage) {
      const undo = failing('renameSync', refuse);
      try {
        assert.deepEqual(lists.read(a.excluded).open, a.excluded);
        assert.throws(() => lists.save(NONE), { message: NOT_SAVED });
        assert.equal(fs.readFileSync(file, 'utf8'), broken);
      } finally { undo(); }
    }
    assert.deepEqual(lists.read(a.excluded).open, a.excluded);
    if (damage) assert.ok(a.app.names().some(name => fs.readFileSync(path.join(a.app.folder, name), 'utf8') === broken));
    assert.deepEqual(whole(file).asked.map(([e]) => e), a.excluded);
    lists.save(NONE);
    assert.deepEqual(b.start(), b.excluded);
    for (const e of b.open()) b.answer(e);
    assert.deepEqual([a.start(), b.start(), a.start()], [[], [], []]);
  }
});

test('a failed readback after replacing an answer restores the pending question before restart', () => {
  const app = computer(), lists = noteLists(app, app.folder), pending = { open: ['Private'], missing: [] };
  lists.save(pending);
  let failed = false;
  const undo = failing('readFileSync', real => (...args) => {
    if (!failed && String(args[0]) === app.file() && String(real(...args)).includes('"open":[]')) { failed = true; throw new Error('EIO'); }
    return real(...args);
  });
  try { assert.throws(() => lists.save(NONE), { message: NOT_SAVED }); } finally { undo(); }
  assert.ok(failed);
  assert.deepEqual(noteLists(app, app.folder).read(['Private']), pending);
});

test('confirm rechecks the current settings even when the caller skipped refresh', async () => {
  const excluded = ['Private'], it = start(undefined, { ...GONE }, undefined, excluded), shown = it.finder.doubts()[0]!.print;
  excluded.pop();
  assert.equal(await it.notes.confirm('Private', shown), false);
  assert.deepEqual(it.app.lists().open, ['Private']);
});

test('the file of another computer that comes late, is damaged or has a copy of a sync program', () => {
  const [a, b] = shared(['Private', 'Letters'], ['Private', 'Letters']) as Two, file = a.app.file(), before = fs.readFileSync(file);
  const reply = () => { for (const one of b.open()) b.answer(one); };
  a.ask('Private');
  const text = fs.readFileSync(file);
  fs.writeFileSync(file, before);
  assert.deepEqual(b.start(), [], 'the limit: not here yet');
  fs.writeFileSync(file, text);
  assert.deepEqual(b.start(), ['Private']);
  reply();
  // Each damaged state asks about everything once, and what was seen stays seen.
  for (const bad of ['{"open":["Pri', 'x', '', '{"open":[],"missing":[],"asked":[["Private"]]}', '{"open":[],"missing":[],"asked":{},"seen":[]}', '{"open":[],"missing":[],"asked":[],"seen":[["x",1]]}']) {
    fs.writeFileSync(file, bad);
    assert.deepEqual(b.start(), ['Letters', 'Private'], bad);
    reply();
    assert.deepEqual(b.start(), [], bad);
    fs.writeFileSync(file, text);
    assert.deepEqual(b.start(), [], bad);
  }
  // Empty again at another time is another state, and one that cannot be opened has none.
  for (const time of [1000, 2000]) { fs.writeFileSync(file, ''); fs.utimesSync(file, time, time); assert.deepEqual(b.start(), ['Letters', 'Private']); reply(); assert.deepEqual(b.start(), []); }
  fs.rmSync(file); fs.mkdirSync(file);
  for (let i = 0; i < 2; i++) { assert.deepEqual(b.start(), ['Letters', 'Private']); reply(); }
  fs.rmdirSync(file); fs.writeFileSync(file, text);
  for (const name of [file.replace('.json', ' (conflict).json'), file.replace('.json', '.sync-conflict-20260101.json'), b.app.file().replace('.json', ' 2.json')]) {
    fs.writeFileSync(name, name.startsWith(file.slice(0, -5)) ? text : fs.readFileSync(b.app.file()));
    assert.deepEqual([b.start(), a.start()], [[], ['Private']], name);
    // What only the copy has counts.
    fs.writeFileSync(name, JSON.stringify({ open: ['Letters'], missing: [], asked: [['Letters', path.basename(name)]], seen: [] }));
    assert.deepEqual(b.start(), ['Letters'], name);
    reply();
    assert.deepEqual(b.start(), [], name);
    fs.rmSync(name);
  }
  // From before there were marks: once as well.
  fs.writeFileSync(file, '{"open":["Private"],"missing":[]}');
  assert.deepEqual(b.start(), ['Private']);
  reply();
  assert.deepEqual(b.start(), []);
  fs.writeFileSync(file, text);
  // An older copy of its own file is no new question.
  a.start(); a.answer('Private');
  const copy = file.replace('.json', ' 3.json');
  fs.writeFileSync(copy, text);
  assert.deepEqual(a.start(), []);
  fs.rmSync(copy);
  // Marks of files that are gone go too, with the next save.
  b.start(); b.save([]);
  assert.deepEqual(whole(b.app.file()).seen.map(([name]) => name), [path.basename(file)]);
});

test('a damaged own file makes a fresh mark that survives loss of the ID', () => {
  const app = computer(), read = () => noteLists(app, app.folder).read(['Private']).open;
  noteLists(app, app.folder).save(NONE);
  fs.writeFileSync(app.file(), 'x');
  assert.deepEqual(read(), ['Private']);
  assert.deepEqual(whole(app.file()).asked.map(([entry]) => entry), ['Private']);
  app.kept.clear();
  assert.deepEqual(read(), ['Private']);
});

test('nothing counts as seen before its question is saved', () => {
  const [a, b] = shared(['Private'], ['Private']) as Two;
  assert.deepEqual(b.start(), []);
  a.ask('Private'); a.answer('Private');
  const undo = failing('writeFileSync', () => () => { throw new Error('ENOSPC'); });
  try { for (let i = 0; i < 3; i++) assert.deepEqual(b.open(), []); assert.deepEqual(b.start(), ['Private']); assert.deepEqual(b.open(), ['Private']); } finally { undo(); }
  assert.deepEqual(b.open(), ['Private'], 'retry before restart, so the empty placeholder is not mistaken for a new loss');
  assert.deepEqual(b.start(), ['Private']);
  assert.equal(whole(b.app.file()).seen.flat(2).includes(whole(a.app.file()).asked[0]![1]), true);
  assert.deepEqual(whole(b.app.file()).asked, [], 'no mark of its own');
});

test('a question that could not be saved keeps its mark for the next try, and a restart in between asks about everything', () => {
  const [a, b] = shared(['Private', 'Letters'], ['Private', 'Letters']) as Two;
  a.ask('Letters');
  const [mark] = whole(a.app.file()).asked, undo = full();
  try { assert.throws(() => { a.ask('Private'); }, { message: NOT_SAVED }); assert.deepEqual(sorted(a.open()), ['Letters', 'Private']); } finally { undo(); }
  // The renamed file and the empty one: here he is asked about everything, once.
  assert.deepEqual(b.start(), ['Letters', 'Private']);
  for (const one of b.open()) b.answer(one);
  a.open();
  const { asked } = whole(a.app.file());
  assert.deepEqual([asked[0], asked[1]![0], a.app.names().length], [mark, 'Private', 2]);
  // Its question had never been on the disk with its mark, so that one is asked here, and the other one is not.
  assert.deepEqual(b.start(), ['Private']);
  b.answer('Private');
  assert.deepEqual(b.start(), []);
  const again = full();
  try { assert.throws(() => { a.save([]); }, { message: NOT_SAVED }); } finally { again(); }
  assert.deepEqual([a.start(), whole(a.app.file()).asked], [['Letters', 'Private'], asked]);
});

test('with the finder: what one computer asked and answered is asked on the other before a note goes out', async () => {
  for (const how of ['open', 'confirm', 'drop'] as const) {
    const a = await quiet(['Private']), list = ['Private'], other = computer(a.app.folder), before = { 'Private/One.md': 'x', 'Shop/Rain.md': 'A kayak tour is cancelled.' };
    noteLists(other, other.folder).save(NONE);
    assert.deepEqual(start(other, { ...before }, undefined, list).asks(), []);
    a.away('Private');
    // The other vault went along, and something new has the old name. Its list still has the exclusion.
    const files = { ...a.files, 'Private/New.md': 'x' }, exposed = 'Private away/One.md';
    if (how === 'confirm') assert.equal(await answer(a), true);
    if (how === 'drop') { a.excluded.pop(); a.notes.refresh(); assert.equal(await a.notes.drop('Private', a.finder.doubts()[0]!.print), true); }
    const b = start(other, { ...files }, undefined, list);
    await closed(b, ['Private'], how);
    assert.notEqual(b.notes.standing(exposed), 'yes');
    assert.equal(await answer(b), true, how);
    assert.equal(b.notes.standing('Private/New.md'), 'excluded', 'it stays excluded here');
    assert.deepEqual(start(other, { ...files }, undefined, list).asks(), [], how);
  }
});

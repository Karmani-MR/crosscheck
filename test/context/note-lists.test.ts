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

/** Obsidian's storage on one computer, and the plugin's folder, which can be shared with another one. */
function computer(folder = fs.mkdtempSync(path.join(tmpdir(), 'note-lists-'))) {
  folders.push(folder);
  const kept = new Map<string, string>(), it = {
    folder, kept, write: (key: string, value: unknown) => { kept.set(key, JSON.stringify(value)); },
    loadLocalStorage: (key: string): unknown => { const text = kept.get(key); return text === undefined ? null : JSON.parse(text); },
    saveLocalStorage: (key: string, value: unknown) => { it.write(key, value); },
    names: () => fs.readdirSync(folder).sort(),
    /** The file of this computer. */
    file: () => path.join(folder, `note-questions-${it.loadLocalStorage('crosscheck-this-computer') as string}.json`),
    lists: () => JSON.parse(fs.readFileSync(it.file(), 'utf8')) as Saved,
  };
  return it;
}
type Computer = ReturnType<typeof computer>;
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
  assert.deepEqual(it.asks(), asks, what);
  assert.equal(it.notes.standing('Shop/Rain.md'), why, what);
  assert.equal((await it.notes.find(CODEX, asking)).refusal, why, what);
  assert.equal(await it.notes.openForUser('Old/Diary.md'), undefined, what);
}
const answer = (it: ReturnType<typeof start>, entry = 'Private') => it.notes.confirm(entry, it.finder.doubts().find(one => one.entry === entry)!.print);

/** Lets one call of Node fail. */
function failing(name: 'openSync' | 'closeSync' | 'writeFileSync' | 'fsyncSync' | 'renameSync' | 'readFileSync' | 'readdirSync' | 'rmSync', how: (real: (...args: never[]) => unknown) => (...args: never[]) => unknown) {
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
  assert.equal(fs.statSync(it.app.file()).mode & 0o077, 0);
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
  const id = (app: Computer) => { const good = app.write; return (how: typeof good) => { app.write = how; return () => { app.write = good; }; }; };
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
    const app = computer(), lists = noteLists(app, app.folder), excluded = ['Private', 'Letters'];
    if (before) lists.save(before); else { fs.writeFileSync(path.join(app.folder, 'note-questions-00000000-0000-4000-8000-000000000000.json'), 'x'); lists.read(excluded); }
    const undo = fail(app);
    try { assert.throws(() => lists.save({ open: [], missing: ['Private'] }), (error: Error) => error.message === NOT_SAVED && error.cause === undefined && !/[\\/]|EACCES/.test(String(error.stack).split('\n')[0]!), what); } finally { undo(); }
    assert.ok(lists.read(excluded).open.includes('Private'), what);
    assert.ok(!lists.read(excluded).missing.includes('Private'), what);
    assert.deepEqual(noteLists(app, app.folder).read(excluded).open.includes('Private'), true, what);
    lists.save({ open: [], missing: ['Private'] });
    assert.deepEqual(lists.read(excluded), { open: [], missing: ['Private'] }, what);
  }
  // The first save also needs the ID.
  for (const how of [() => { throw new Error('QuotaExceededError /Users/someone/Private'); }, () => {}]) {
    const app = computer(), undo = id(app)(how), it = start(app);
    await assert.rejects(answer(it), (error: Error) => error.message === NOT_SAVED && error.cause === undefined);
    assert.deepEqual(app.names(), []);
    undo();
    assert.equal(await answer(it), true);
    assert.deepEqual(app.lists(), { open: [], missing: ['Private'] });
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
  // A folder that cannot be listed: nothing may be used, and nothing is written over a file nobody read. Once it can be, he is asked about everything.
  const app = start().app, text = '{"open":["Old/Diary "],"missing":["Private"]}', undo = failing('readdirSync', refuse);
  fs.writeFileSync(app.file(), text);
  let it;
  try {
    it = start(app, { ...files }, undefined, excluded);
    // The screen can tell this from a question and from nothing found.
    await closed(it, [], undefined, 'plugin-folder');
    assert.equal(fs.readFileSync(app.file(), 'utf8'), text);
  } finally { undo(); }
  // Any look tries again, also a search.
  await it.notes.find(CODEX, asking);
  assert.deepEqual(app.lists().open.filter(one => excluded.includes(one)), excluded);
  await closed(it, it.asks());
  for (const one of excluded) assert.ok(it.asks().includes(one));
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
    // The limit in contract.ts: what fails for every file keeps the old one from being emptied too.
    if (kept && ['openSync', 'fsyncSync', 'closeSync'].includes(name)) { if (name === 'openSync') continue; }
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
  return { ...it, away, again };
}
/** A full disk: a new file holds nothing, and one that is there can still be made empty. */
const full = () => failing('writeFileSync', () => () => { throw new Error('ENOSPC: no space left on device'); });

test('a new question that cannot be written empties the old good file, so a restart asks about every exclusion', async () => {
  const excluded = ['Private', 'Letters', 'Health'];
  for (const fail of [full, () => failing('renameSync', refuse)]) {
    const it = await quiet(excluded), undo = fail();
    try { it.away('Private'); await closed(it, ['Private']); } finally { undo(); }
    assert.equal(fs.readFileSync(it.app.file(), 'utf8'), '');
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
  // With a file of its own, only that counts.
  fs.writeFileSync(one.app.file(), '{"open":["Private"],"missing":[]}');
  assert.deepEqual(start(here, { ...SWAPPED }).asks(), []);
  // One of the others cannot be read, so nobody knows what was asked there.
  fs.writeFileSync(one.app.file(), 'x');
  await closed(start(computer(one.app.folder), { ...SWAPPED }), ['Private']);
});

test('questions of other computers are taken over exactly as written, whatever the list of now says', () => {
  const dir = computer().folder;
  const put = (n: number, open: string[]) => fs.writeFileSync(path.join(dir, `note-questions-0000000${n}-0000-4000-8000-000000000000.json`), JSON.stringify({ open, missing: ['Private'] }));
  put(1, ['Private/', ' private', 'Old diary']);
  put(2, ['Old diary', 'Pr\u0131vate']);
  const read = () => noteLists(computer(dir), dir).read(['Private']);
  assert.deepEqual(read(), { open: ['Private/', ' private', 'Old diary', 'Pr\u0131vate'], missing: [] });
  fs.writeFileSync(path.join(dir, 'note-questions-00000003-0000-4000-8000-000000000000.json'), 'x');
  assert.deepEqual(read(), { open: ['Private', 'Private/', ' private', 'Old diary', 'Pr\u0131vate'], missing: [] }, 'and every exclusion, if one file cannot be read');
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

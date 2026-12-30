// His answers about exclusions in Obsidian's own storage, with a stand-in for it. All paths are made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteLists } from '../../src/app/note-lists';
import { NotesConnector } from '../../src/context/connector';
import type { Who } from '../../src/context/contract';
import { Finder, type Saved } from '../../src/context/index';
import { withRaw } from '../../src/context/raw';
import { NOT_SAVED } from '../../src/context/sentences';
import { shelfOf } from './vault';

const CODEX: Who = { kind: 'chat', ai: 'codex' }, NONE: Saved = { open: [], missing: [] };
const asking = { question: 'What about the kayak tour?', always: [], last: [], added: [], removed: [], written: {} };

/** Keeps text, as the real one does. `write` and `limit` are changed by a test. */
function storage() {
  const kept = new Map<string, string>(), it = {
    kept, write: (key: string, value: unknown) => { kept.set(key, JSON.stringify(value)); },
    loadLocalStorage: (key: string): unknown => { const text = kept.get(key); return text === undefined ? null : JSON.parse(text); },
    saveLocalStorage: (key: string, value: unknown) => { it.write(key, value); },
  };
  return it;
}
function start(app = storage(), files: Record<string, string> = { 'Old/Diary.md': 'kayak MARKER-PRIVATE', 'Shop/Rain.md': 'A kayak tour is cancelled.' }, limit?: number) {
  const shelf = shelfOf(files), hook: { stuck?: boolean } = {}, lists = noteLists(app);
  let last = '', version = 0;
  const below = withRaw({ ...shelf, stamp: path => files[path], read: (path, may) => hook.stuck ? new Promise(() => {}) : shelf.read(path, may), version: () => { const now = Object.keys(files).join('\n'); if (now !== last) { last = now; version++; } return version; } });
  const finder = new Finder(below, { pause: async () => {}, save: next => { lists.save(next); }, ...(limit ? { limit } : {}) });
  const notes = new NotesConnector(finder, below, { bounds: () => ({ whole: true, folders: [], excluded: ['Private'], fixed: [], chats: false, ...lists.read() }), about: () => ({}), allowed: () => true, always: () => [], version: () => 0 });
  notes.refresh();
  return { app, files, hook, lists, finder, notes };
}
const only = (app: ReturnType<typeof storage>) => JSON.parse([...app.kept.values()][0] ?? 'null') as unknown;

test('an answer is stored at once, holds after a restart, and only paths are stored', async () => {
  const it = start(), { print } = it.finder.doubts()[0]!;
  assert.deepEqual(only(it.app), { open: ['Private'], missing: [] });
  assert.equal(await it.notes.confirm('Private', print), true);
  assert.deepEqual(only(it.app), { open: [], missing: ['Private'] });
  assert.doesNotMatch([...it.app.kept.values()].join(), /MARKER|kayak/);
  assert.deepEqual(start(it.app).finder.doubts(), []);
});

test('a storage that fails, keeps nothing or keeps something else leaves the question open, and a second press works', async () => {
  const fails: ((app: ReturnType<typeof storage>) => (key: string, value: unknown) => void)[] = [
    () => () => { throw new Error('QuotaExceededError /Users/someone/Private'); },
    () => () => {},
    app => key => { app.kept.set(key, JSON.stringify({ open: ['Private'], missing: ['Private'] })); },
    app => key => { app.kept.set(key, '{"open":["Pri'); },
  ];
  for (const fail of fails) {
    const it = start(), good = it.app.write;
    it.app.write = fail(it.app);
    await assert.rejects(it.notes.confirm('Private', it.finder.doubts()[0]!.print), (error: Error) => error.message === NOT_SAVED && error.cause === undefined);
    assert.equal(it.notes.standing('Shop/Rain.md'), 'confirm');
    assert.equal((await it.notes.find(CODEX, asking)).refusal, 'confirm');
    it.app.write = good;
    assert.equal(await it.notes.confirm('Private', it.finder.doubts()[0]!.print), true);
    assert.deepEqual(only(it.app), { open: [], missing: ['Private'] });
    assert.equal(it.notes.standing('Shop/Rain.md'), 'yes');
  }
});

test('without lists that can be read it starts like the first day, and asks about an exclusion that names nothing', () => {
  for (const text of [undefined, 'null', '5', '{"open":["Pri', '{"open":[]}', '{"open":[1],"missing":["Private"]}', '{"open":"Private","missing":["Private"]}']) {
    const app = storage();
    if (text !== undefined) for (const key of [...start(storage()).app.kept.keys()]) app.kept.set(key, text);
    assert.deepEqual(noteLists(app).read(), NONE, text);
    const it = start(app);
    assert.deepEqual(it.finder.doubts().map(one => one.entry), ['Private'], text);
    assert.equal(it.notes.standing('Shop/Rain.md'), 'confirm');
  }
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

// The last look before a send: Obsidian's events, and the files themselves. All notes are made up.
import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { NotesConnector, type Rules } from '../../src/context/connector';
import type { Kept, Who } from '../../src/context/contract';
import { Finder, diskLook, diskReader, type Found } from '../../src/context/index';
import { diskStamp, withRaw } from '../../src/context/raw';
import { shelfOf, stampOf } from './vault';

const CODEX: Who = { kind: 'chat', ai: 'codex' }, AGENT: Who = { kind: 'agent', ai: 'codex', folders: ['Shop'] };
const RAIN = 'Shop/Rain policy.md', WIND = 'Shop/Wind policy.md', TRAIL = 'Shop/Trail.md', TOOL = 'Shop/Tool.md', NEVER = '---\ncrosscheck-context: false\n---\nMARKER-LATER';
const others = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Kitchen/Recipe ${i}.md`, `# Recipe ${i}\n\nStir the rice and add ${i} onions.`]));
const base = (): Record<string, string> => ({
  ...others,
  [RAIN]: '# Rain policy\n\nIn a thunderstorm every kayak tour is cancelled with a full refund.',
  [WIND]: '# Wind policy\n\nIn strong wind a kayak tour stays close to the river bank.',
  [TRAIL]: '# Trail\n\nThe kayak tour in a thunderstorm or strong wind ends early at the bridge.',
});
const asking = (more = {}) => ({ question: 'What happens to a kayak tour in a thunderstorm or strong wind?', always: [], last: [], added: [], removed: [], written: {}, ...more });
const kept = (notes: Found[]): Kept[] => notes.filter(note => note.state === 'included').map(({ path, print, text }) => ({ path, print, text }));
const wait = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

const rulesOf = (now: { version: number; address?: string }): Rules => ({ bounds: () => ({ whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: false }), about: () => ({ address: now.address }), allowed: () => true, always: () => [], version: () => now.version });

/** The files never look different here, so that only the events can tell. */
async function told(files = base()) {
  const shelf = shelfOf(files), hook: { slow?: () => Promise<void>; stamp: (path: string) => string | undefined } = { stamp: () => 'the same' }, now: { version: number; address?: string } = { version: 0 };
  const below = withRaw({ ...shelf, stamp: path => hook.stamp(path), version: () => Object.keys(files).length, read: async (path, may) => { const text = files[path]; await hook.slow?.(); if (text === undefined) throw new Error('ENOENT'); return shelfOf({ [path]: text }).read(path, may); } });
  const finder = new Finder(below, { pause: async () => {} }), notes = new NotesConnector(finder, below, rulesOf(now));
  notes.refresh();
  await finder.ready();
  return { files, hook, now, below, finder, notes };
}

/** `ask` says whether the chat and the agent may still send this note. */
async function ready(it: { notes: NotesConnector; files: Record<string, string> }, path = RAIN) {
  const packed = await it.notes.pack(CODEX, kept((await it.notes.find(CODEX, asking())).notes)), stop = it.notes.watch(AGENT);
  assert.ok(packed.ok && packed.notes.some(note => note.path === path));
  const yes = it.notes.mayUse(path, it.files[path]!, AGENT);
  assert.ok(yes.use === 'yes');
  const ask = () => [packed.still(), stop([{ path, print: yes.print }])].map(said => said === undefined);
  assert.deepEqual(ask(), [true, true]);
  return ask;
}
const YES = [true, true], NO = [false, false];

test('from the event on a note may not go, also while it is still being read again', async () => {
  const ways: [string, (files: Record<string, string>) => void, boolean[]][] = [
    ['marked false', files => { files[RAIN] = NEVER; }, NO],
    ['edited', files => { files[RAIN] = 'New words.'; }, NO],
    ['replaced', files => { delete files[RAIN]; files[RAIN] = 'Another note.'; }, NO],
    ['gone', files => { delete files[RAIN]; }, NO],
    ['saved without a change', () => {}, YES],
  ];
  for (const [name, change, end] of ways) {
    const it = await told(), ask = await ready(it);
    it.hook.slow = () => wait(60);
    change(it.files);
    it.notes.changed(RAIN);
    assert.deepEqual(ask(), NO, `${name}, at once`);
    await wait(20);
    assert.deepEqual(ask(), NO, `${name}, while it is read`);
    await it.finder.ready();
    assert.deepEqual(ask(), end, `${name}, after it was read`);
  }
});

test('a reading that began before the event does not bring the old text back', async () => {
  const it = await told(), ask = await ready(it);
  let end!: () => void;
  it.hook.slow = () => new Promise(done => { end = done; });
  const early = it.notes.openForUser(RAIN);
  await wait(0);
  const first = end;
  it.files[RAIN] = NEVER;
  // The finder reads it later, so that only the early reading ends now.
  it.below.changed(RAIN);
  first();
  assert.match((await early)!.text, /thunderstorm/);
  assert.deepEqual(ask(), NO);
  // Nor does a look at the properties alone.
  it.hook.slow = undefined;
  await it.below.read(RAIN, () => false);
  assert.deepEqual(ask(), NO);
});

test('what he saw may be stored only as long as the note is exactly that, and may be used', async () => {
  const start = async (files = { ...base(), 'Private/Diary.md': 'Walked home.' }) => {
    const it = await told(files), note = await it.notes.openForUser(RAIN), ask = (print = note!.print) => it.notes.stillForUser(RAIN, print);
    assert.equal(ask(), undefined, 'right after he saw it');
    return { ...it, print: note!.print, ask };
  };
  const NOTE = 'A note changed, moved or may no longer be used, so nothing was saved.';
  let it = await start();
  assert.equal(it.ask('made up'), NOTE);
  assert.equal(it.notes.stillForUser(WIND, it.print), NOTE);
  assert.deepEqual(await it.notes.pack(CODEX, [{ path: RAIN, print: it.print, text: it.files[RAIN]! }]), { ok: false, changed: [{ path: RAIN, why: 'changed' }] }, 'it counts for no AI');
  it.notes.changed(RAIN);
  assert.equal(it.ask(), NOTE, 'an event');
  it = await start();
  it.hook.stamp = () => 'another';
  assert.equal(it.ask(), NOTE, 'a changed file without an event');
  it = await start();
  delete it.files[RAIN];
  assert.equal(it.ask(), NOTE, 'gone');
  it = await start();
  it.files[`Private/${RAIN.split('/')[1]!}`] = it.files[RAIN]!; delete it.files[RAIN];
  it.notes.renamed(RAIN, `Private/${RAIN.split('/')[1]!}`);
  assert.equal(it.ask(), NOTE, 'moved');
  // An answer of the disk that began before the event must not make the older text count.
  it = await start();
  let go = () => {};
  it.files[RAIN] = 'An older text.';
  it.hook.slow = () => new Promise(done => { go = done; });
  const late = it.notes.openForUser(RAIN);
  await wait(0);
  it.notes.changed(RAIN);
  const end = go;
  it.hook.slow = undefined;
  it.files[RAIN] = 'A newer text.';
  end();
  const older = await late;
  assert.equal(older?.text, 'An older text.');
  assert.equal(it.notes.stillForUser(RAIN, older.print), NOTE);
});

test('a reading that never ends leaves the mark of the event, and without an event the file itself tells', async () => {
  const it = await told(), ask = await ready(it);
  it.hook.slow = () => new Promise(() => {});
  void it.below.read(RAIN, () => true);
  await wait(0);
  assert.deepEqual(ask(), YES, 'nothing happened to it');
  it.hook.stamp = () => 'another';
  assert.deepEqual(ask(), NO);
  it.hook.stamp = () => 'the same';
  assert.deepEqual(ask(), YES);
  it.below.changed(RAIN);
  void it.below.read(RAIN, () => true);
  await wait(0);
  assert.match(it.below.raw(RAIN)!, /^changed/);
  assert.deepEqual(ask(), NO);
});

test('an event counts while the finder is off, and a rename counts for both paths', async () => {
  const it = await told(), ask = await ready(it);
  it.finder.use(undefined);
  it.notes.changed(RAIN);
  assert.match(it.below.raw(RAIN)!, /^changed/);
  assert.deepEqual(ask(), NO);
  const next = await told();
  await ready(next);
  next.notes.renamed(RAIN, WIND);
  for (const path of [RAIN, WIND]) assert.match(next.below.raw(path)!, /^changed/);
});

test('right after a start a note he added goes out, while the rest is still being read', async () => {
  const files = base(), shelf = shelfOf(files), rest: (() => void)[] = [];
  let slow = false;
  const below = withRaw({ ...shelf, stamp: stampOf(files), version: () => 1, read: async (path, may) => { if (slow && path !== RAIN) await new Promise<void>(done => { rest.push(done); }); return shelf.read(path, may); } });
  const finder = new Finder(below, { pause: async () => {} }), notes = new NotesConnector(finder, below, rulesOf({ version: 0 }));
  slow = true;
  notes.refresh();
  const { print, text } = (await notes.open(CODEX, RAIN))!, packed = await notes.pack(CODEX, [{ path: RAIN, print, text }]);
  assert.ok(rest.length, 'the index is not done');
  assert.ok(packed.ok);
  assert.equal(packed.still(), undefined);
  slow = false;
  for (const go of rest) go();
  await finder.ready();
});

test('a file that cannot be looked at counts as changed, and its error goes nowhere', async () => {
  const fails: ((path: string) => string | undefined)[] = [() => undefined, path => { throw new Error(`ENOENT /Users/someone/${path}`); }];
  for (const stamp of fails) {
    const it = await told(), ask = await ready(it), packed = await it.notes.pack(CODEX, kept((await it.notes.find(CODEX, asking())).notes));
    it.hook.stamp = stamp;
    assert.deepEqual(ask(), NO);
    assert.ok(packed.ok);
    assert.doesNotMatch(packed.still()!, /ENOENT|Users|Rain/);
    // Also if it failed while the note was read.
    await it.notes.openForUser(RAIN);
    assert.deepEqual(ask(), NO);
    it.hook.stamp = () => 'the same';
    assert.deepEqual(ask(), NO);
    await it.notes.openForUser(RAIN);
    assert.deepEqual(it.below.raw(RAIN), it.below.raw(RAIN));
  }
  const raw = withRaw({ ...shelfOf(base()), version: () => 1, stamp: () => undefined });
  await raw.read(RAIN, () => true);
  assert.notEqual(raw.raw(RAIN), raw.raw(RAIN), 'never the same mark twice');
});

test('what was read when he saw a text is taken once, so that opening the note again changes nothing for an older list', async () => {
  const key = (word: string) => `# Tool\n\nThe kayak tour tool uses the key sk-proj-${word}secret0123456789abcdefghijklmnop here.`;
  const it = await told({ ...base(), [TOOL]: key('MARKER') }), { print, text } = (await it.notes.open(CODEX, TOOL))!;
  const packed = await it.notes.pack(CODEX, [{ path: TOOL, print, text }]);
  assert.ok(packed.ok);
  assert.equal(packed.still(), undefined);
  it.files[TOOL] = key('OTHERS');
  it.notes.changed(TOOL);
  await it.finder.ready();
  assert.equal((await it.notes.open(CODEX, TOOL))!.print, print, 'only the hidden key is another one');
  assert.ok(packed.still());
});

test('another address of an AI counts, also there and back, and so does a version that is no number', async () => {
  const it = await told(), ask = await ready(it);
  it.now.address = 'https://other.example'; it.now.version++;
  it.now.address = undefined; it.now.version++;
  assert.deepEqual(ask(), NO);
  const next = await told();
  next.now.version = NaN;
  assert.deepEqual(next.notes.mayRead(RAIN, CODEX), { use: 'no', why: 'confirm' });
  assert.equal((await next.notes.pack(CODEX, [{ path: RAIN, print: '', text: '' }])).ok, false);
});

test('only a real yes counts as added', async () => {
  const path = 'Shop/Ada.md', it = await told({ ...base(), [path]: '# Ada\n\nBirthday: 1990-03-04\nAda joins the kayak tour.' });
  const stop = it.notes.watch(AGENT), { print } = (await it.notes.open(AGENT, path))!;
  assert.equal(it.notes.mayUse(path, it.files[path]!, AGENT).use, 'left-out');
  assert.ok(stop([{ path, print, added: 'yes' as unknown as true }]));
  assert.equal(stop([{ path, print, added: true }]), undefined);
});

test('the finder and the connector cannot have two shelves', () => {
  const make = () => withRaw({ ...shelfOf(base()), stamp: () => '', version: () => 1 });
  assert.throws(() => new NotesConnector(new Finder(make()), make(), rulesOf({ version: 0 })), /the same shelf/);
});

/** A vault in a real folder. Nothing tells the connector of a change, unless a test does. */
async function onDisk() {
  const root = mkdtempSync(join(tmpdir(), 'crosscheck-last-look-')), files = base(), at = (path: string) => join(root, path), hook: { fn?: (n: number) => Promise<void> | void; n: number } = { n: 0 };
  const put = (path: string, text: string) => { mkdirSync(dirname(at(path)), { recursive: true }); writeFileSync(at(path), text); };
  // Whole seconds, because a program can put no finer time back.
  for (const [path, text] of Object.entries(files)) { put(path, text); utimesSync(at(path), 1_700_000_000, 1_700_000_000); }
  // A file system may count time in steps of a few milliseconds.
  await wait(12);
  const shelf = shelfOf(files), read = diskReader(root);
  const below = withRaw({ ...shelf, gone: diskLook(root), stamp: diskStamp(root), version: () => 1, read: async (path, may) => { hook.n++; await hook.fn?.(hook.n); return read(path, may); } });
  const finder = new Finder(below, { pause: async () => {} }), notes = new NotesConnector(finder, below, rulesOf({ version: 0 }));
  notes.refresh();
  await finder.ready();
  return { root, files, at, put, hook, below, finder, notes, end: () => { rmSync(root, { recursive: true, force: true }); } };
}
type Disk = Awaited<ReturnType<typeof onDisk>>;

/** Same length and the old time, as a sync program may leave it. */
const sameSize = ({ at, put, files }: Disk, path: string) => { const { atime, mtime } = statSync(at(path)); put(path, files[path]!.replace(/kayak/, 'canoe')); utimesSync(at(path), atime, mtime); assert.equal(statSync(at(path)).mtimeMs, mtime.getTime()); };
const WAYS: Record<string, (it: Disk, path: string) => void> = {
  'edited': ({ put, files }, path) => { put(path, `New ${files[path]}`); },
  'edited, with the size and time of before': sameSize,
  'marked false': ({ put }, path) => { put(path, NEVER); },
  'replaced': ({ at, put, files }, path) => { put('new.tmp', files[path]!.replace(/tour/, 'trip')); renameSync(at('new.tmp'), at(path)); },
  'gone': ({ at }, path) => { rmSync(at(path)); },
  'a link to a file outside': ({ at, root }, path) => { const away = `${root}-away.md`; renameSync(at(path), away); symlinkSync(away, at(path)); setTimeout(() => { rmSync(away, { force: true }); }, 500); },
  'a second name for the file': ({ at }, path) => { linkSync(at(path), at('second.tmp')); },
};

test('a change that nothing read and nobody told of stops the send, wherever it happens', async () => {
  let runs = 0;
  for (const [name, change] of Object.entries(WAYS)) for (const which of [0, 1, 2]) for (let at = 1; at <= 7; at++) {
    const it = await onDisk();
    try {
      const list = kept((await it.notes.find(CODEX, asking())).notes), { path } = list[which]!;
      assert.equal(list.length, 3);
      let done = false;
      it.hook.n = 0;
      it.hook.fn = n => { if (n === at) { done = true; change(it, path); } };
      const packed = await it.notes.pack(CODEX, list);
      if (!done) { assert.ok(packed.ok); assert.equal(packed.still(), undefined); change(it, path); }
      assert.ok(!packed.ok || packed.still() !== undefined, `${name}, note ${which + 1}, before reading ${at}`);
      runs++;
    } finally { it.end(); }
  }
  assert.equal(runs, 7 * 3 * 7);
});

test('the same holds for an agent, and a file that is only touched goes again once it was read', async () => {
  for (const [name, change] of Object.entries(WAYS)) {
    const it = await onDisk();
    try { const ask = await ready(it); change(it, RAIN); assert.deepEqual(ask(), NO, name); } finally { it.end(); }
  }
  const it = await onDisk();
  try {
    const ask = await ready(it), later = new Date(Date.now() + 5000);
    utimesSync(it.at(RAIN), later, later);
    assert.deepEqual(ask(), NO);
    await it.notes.openForUser(RAIN);
    assert.deepEqual(ask(), YES);
    // He is never stuck: the same list can be packed again.
    utimesSync(it.at(RAIN), new Date(), new Date());
    const again = await it.notes.pack(CODEX, kept((await it.notes.find(CODEX, asking())).notes));
    assert.ok(again.ok);
    assert.equal(again.still(), undefined);
  } finally { it.end(); }
});

test('nothing outside the vault is looked at', async () => {
  const it = await onDisk();
  try {
    const stamp = diskStamp(it.root);
    writeFileSync(`${it.root}-away.md`, 'x');
    symlinkSync(dirname(it.root), it.at('Link'));
    assert.ok(stamp(RAIN));
    assert.match(stamp('Shop') ?? '', /^folder /);
    for (const path of [`../${it.root.split('/').at(-1)}-away.md`, `Link/${it.root.split('/').at(-1)}-away.md`, 'Link', 'Shop/None.md', 'Shop/./Trail.md', '\0']) assert.equal(stamp(path), undefined, path);
  } finally { rmSync(`${it.root}-away.md`, { force: true }); it.end(); }
});

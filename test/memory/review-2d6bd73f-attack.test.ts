// From the build lead's reviewer on 2d6bd73f, made permanent. Adapted only to the new API: memoryContext() takes the finder.
/**
 * Adversarial verification of Shared Memory replacement commit 2d6bd73f5f01420f5ffdda0477db307e2e34279f.
 * Made-up data only. Does not modify the reviewed repo.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO = process.env.MEMORY_REPO ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const load = (rel: string) => import(pathToFileURL(path.join(REPO, rel)).href);

const roots: string[] = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function memIO() {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const vault = {
    read: async (p: string) => files.get(p) ?? null,
    write: async (p: string, t: string) => { files.set(p, t); },
    trash: async (p: string) => { files.delete(p); },
    list: async (f: string) => [...files.keys()].filter(k => k.startsWith(f + '/')),
  };
  const io = {
    read: async (n: string) => priv.get(n) ?? null,
    write: async (n: string, t: string) => { priv.set(n, t); },
  };
  return { files, priv, vault, io };
}

function storage() {
  let saved: unknown;
  return {
    loadLocalStorage: () => saved,
    saveLocalStorage: (_k: string, v: unknown) => { saved = v; },
    name: () => `note-questions-${(saved as { id: string }).id}.json`,
  };
}

async function realPair(initialNotes: Record<string, string>, extraFolders: string[] = []) {
  const [{ noteLists }, { NotesConnector }, { Finder, diskLook, diskReader }, { diskStamp, withRaw }, { memoryContext }] = await Promise.all([
    load('src/app/note-lists.ts'), load('src/context/connector.ts'), load('src/context/index.ts'), load('src/context/raw.ts'), load('src/memory/index.ts'),
  ]);
  const root = fs.mkdtempSync(path.join(tmpdir(), 'mem-2d6-'));
  roots.push(root);
  const dir = path.join(root, '.cfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, 'Private'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Away'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Private/New.md'), 'replacement');
  const folderList = ['Private', 'Away', ...extraFolders];
  const noteSet = new Set<string>(['Private/New.md']);
  for (const f of extraFolders) {
    fs.mkdirSync(path.join(root, f), { recursive: true });
    fs.writeFileSync(path.join(root, f, 'Keep.md'), 'keep');
    noteSet.add(`${f}/Keep.md`);
  }
  let ver = 0;
  let excludedList = ['Private'];
  let breakGone = false;
  for (const [rel, body] of Object.entries(initialNotes)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
    noteSet.add(rel);
  }
  const a = storage(), b = storage();
  const source = noteLists(a, dir);
  source.save({ open: [], missing: [] });
  const lists = noteLists(b, dir);
  lists.save({ open: [], missing: [] });
  const realGone = diskLook(root);
  const shelf = withRaw({
    notes: () => [...noteSet],
    folders: () => folderList,
    links: () => ({}),
    gone: (paths: string[]) => {
      if (breakGone) throw new Error('EACCES: disk unreadable');
      return realGone(paths);
    },
    read: diskReader(root),
    stamp: diskStamp(root),
    version: () => ver,
  });
  const finder = new Finder(shelf, { pause: async () => {}, save: (next: unknown) => lists.save(next) });
  const notes = new NotesConnector(finder, shelf, {
    bounds: () => ({ whole: true, folders: [], excluded: excludedList, fixed: ['.cfg'], chats: false, ...lists.read(excludedList) }),
    version: () => 0, about: () => ({}), allowed: () => true, always: () => [], unread: lists.unread, current: () => lists.current(),
  });
  notes.refresh();
  await finder.ready();
  const ctx = () => memoryContext(notes, finder, {
    excluded: (p: string) => excludedList.some(e => p.toLowerCase().startsWith(e.toLowerCase() + '/')),
    ownerNames: ['Sam'],
  });
  return {
    root, notes, finder, ctx,
    setBreakGone: (v: boolean) => { breakGone = v; },
    setExcluded: (next: string[]) => { excludedList = next; },
    arrive: () => source.save({ open: ['Private'], missing: [] }),
    deleteNote: (rel: string) => { fs.rmSync(path.join(root, rel), { force: true }); noteSet.delete(rel); ver++; notes.changed(rel); },
    writeNote: (rel: string, body: string) => { fs.writeFileSync(path.join(root, rel), body); ver++; notes.changed(rel); },
    movePrivateOnDisk: () => { fs.renameSync(path.join(root, 'Private'), path.join(root, 'PrivateMoved')); },
  };
}

test('R1a [PROBE]: memoryContext().stillMissing() when shelf.gone() throws (disk unreadable, finder.safe() === false)', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b.approve((card as { draft: { id: string } }).draft.id, it.ctx());
  it.deleteNote('Away/One.md');
  assert.equal(await b.keepAfterSourceRemoved(r.memory.id, it.ctx()), 'kept');
  const ready = await b.usable(it.ctx());
  assert.equal(ready.memories.length, 1);

  // Disk becomes unreadable -> shelf.gone() throws -> finder.safe() === false!
  it.setBreakGone(true);
  const safe = it.finder.safe();
  const checking = it.notes.checking();
  const stillMissing = it.ctx().stillMissing('Away/One.md');
  const still = b.stillUsable(ready.memories, it.ctx(), ready.prints);
  const usableAfter = await b.usable(it.ctx());
  console.log('[R1a]', { safe, checking, stillMissing, stillLen: still.memories.length, usableLen: usableAfter.memories.length });
  assert.equal(safe, false);
  assert.equal(stillMissing, false, 'HOLE R1a: memoryContext().stillMissing() returned true while disk check threw and finder.safe()===false!');
  assert.equal(still.memories.length, 0, 'HOLE R1a: stillUsable() handed out memory while disk check threw!');
  assert.equal(usableAfter.memories.length, 0, 'HOLE R1a: usable() handed out memory while disk check threw!');
});

test('R1b [PROBE]: memoryContext().stillMissing() when Private/ renamed on disk AND settings exclusions changed (followed !== used -> checking()===false)', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realPair({ 'Away/One.md': 'A kayak tour after rain.' }, ['Extra']);
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b.approve((card as { draft: { id: string } }).draft.id, it.ctx());
  it.deleteNote('Away/One.md');
  assert.equal(await b.keepAfterSourceRemoved(r.memory.id, it.ctx()), 'kept');
  const ready = await b.usable(it.ctx());
  assert.equal(ready.memories.length, 1);

  // External program moves Private/ on disk without Obsidian knowing (finder.safe()===false),
  // AND user adds another existing folder 'Extra' to exclusions in settings (so followed !== used, while asks() is still false!).
  it.movePrivateOnDisk();
  it.setExcluded(['Private', 'Extra']);
  const safe = it.finder.safe();
  const checking = it.notes.checking();
  const stillMissing = it.ctx().stillMissing('Away/One.md');
  const still = b.stillUsable(ready.memories, it.ctx(), ready.prints);
  const usableAfter = await b.usable(it.ctx());
  console.log('[R1b]', { safe, checking, stillMissing, stillLen: still.memories.length, usableLen: usableAfter.memories.length });
  assert.equal(safe, false);
  assert.equal(stillMissing, false, 'HOLE R1b: memoryContext().stillMissing() returned true while Private/ was moved on disk and followed !== used!');
  assert.equal(still.memories.length, 0, 'HOLE R1b: stillUsable() handed out memory while Private/ was moved on disk and followed !== used!');
});

test('R1c [POSITIVE]: memoryContext() blocks keptWithoutSource on late sync question and normal disk-moved Private/', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b.approve((card as { draft: { id: string } }).draft.id, it.ctx());
  it.deleteNote('Away/One.md');
  assert.equal(await b.keepAfterSourceRemoved(r.memory.id, it.ctx()), 'kept');
  const ready = await b.usable(it.ctx());
  assert.equal(ready.memories.length, 1);

  it.movePrivateOnDisk();
  assert.equal(it.ctx().stillMissing('Away/One.md'), false);
  assert.equal(b.stillUsable(ready.memories, it.ctx(), ready.prints).memories.length, 0);

  // Separate pair for late sync question via memoryContext()
  const it2 = await realPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m2 = memIO();
  const b2 = await MemoryBook.open({ vault: m2.vault, priv: m2.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card2 = await rememberSelection(b2, it2.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r2 = await b2.approve((card2 as { draft: { id: string } }).draft.id, it2.ctx());
  it2.deleteNote('Away/One.md');
  it2.arrive();
  assert.equal(await b2.keepAfterSourceRemoved(r2.memory.id, it2.ctx()), 'excluded');
});

test('R2 [PROBE]: steady.ts B4 timing — when gen1 lands while gen2 (undo) is in flight, approve() rejects BEFORE gen3 finishes, leaving gen1 on disk immediately on return', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const files = new Map<string, string>(), disk = new Map<string, string>();
  const vault = {
    read: async (p: string) => files.get(p) ?? null,
    write: async (p: string, t: string) => { files.set(p, t); },
    trash: async (p: string) => { files.delete(p); },
    list: async (f: string) => [...files.keys()].filter(k => k.startsWith(f + '/')),
  };
  let callNum = 0;
  let resolve1!: () => void;
  let payload1 = '';
  const io = {
    read: async (n: string) => disk.get(n) ?? null,
    write: (n: string, t: string) => {
      if (n !== 'memory-records.json') { disk.set(n, t); return Promise.resolve(); }
      callNum++;
      if (callNum === 1) {
        // gen 1 (failed approval): times out at 25 ms, lands while gen 2 is in flight
        payload1 = t;
        return new Promise<void>(ok => { resolve1 = () => { disk.set(n, payload1); ok(); }; });
      }
      if (callNum === 2) {
        // gen 2 (undo): writes undo bytes first, then gen 1 overwrites disk & resolves, then gen 2 resolves 5 ms later
        disk.set(n, t);
        return new Promise<void>(ok => {
          setTimeout(() => resolve1(), 2);
          setTimeout(() => ok(), 8);
        });
      }
      // gen 3 (re-write triggered by olderLanded): takes 15 ms (realistic disk I/O)
      return new Promise<void>(ok => setTimeout(() => { disk.set(n, t); ok(); }, 15));
    },
  };
  const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
  const b = await MemoryBook.open({ vault, priv: io, vaultPath: '/v', chatFolder: 'Crosscheck', fileLimitMs: 25 });
  const d = b.draft('Failed approval timing.', { kind: 'typed', path: '', origin: 'marc' }, ctx);
  await assert.rejects(b.approve(d.id, ctx));

  // Immediately upon approve() settling (NO artificial sleep — e.g. app quits or immediately reloads):
  const rawImmediate = disk.get('memory-records.json') ?? '';
  const bImmediate = await MemoryBook.open({ vault, priv: { read: async (n: string) => disk.get(n) ?? null, write: async () => {} }, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const immediateCount = (await bImmediate.usable(ctx)).memories.length;
  await new Promise(r => setTimeout(r, 30));
  const rawAfter = disk.get('memory-records.json') ?? '';
  console.log('[R2]', { callNum, immediateCount, immediateHasMem: rawImmediate.includes('"id"'), afterHasMem: rawAfter.includes('"id"') });
  assert.equal(immediateCount, 0, 'HOLE R2: approve() returned/rejected while failed approval was STILL on disk (gen3 unawaited)!');
});

test('R4 [PROBE]: stillUsable() rejects legacy v1 records without confirmedIn even when usable() allows them', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const m = memIO();
  const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = b.draft('Legacy fact.', { kind: 'typed', path: '', origin: 'marc' }, ctx);
  const a = await b.approve(d.id, ctx);
  assert.equal(a.ok, true);
  // Strip confirmedIn from saved records (simulating pre-confirmedIn v1 record file in same vault/folder)
  const raw = JSON.parse(m.priv.get('memory-records.json')!);
  delete raw.memories[0].confirmedIn;
  m.priv.set('memory-records.json', JSON.stringify(raw));

  const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const u = await b2.usable(ctx);
  console.log('[R4] legacy record without confirmedIn:', { memLen: u.memories.length, needs: u.needsApproval });
  assert.equal(u.memories.length, 1, 'HOLE R4: stillUsable() rejected legacy record without confirmedIn as source-excluded!');
});

test('R5 [PROBE]: anchorIn() allows serving a memory word that later appears on a passwordLines-flagged line if it also appears on an earlier line', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realPair({ 'Away/Cabin.md': 'We visited sommerhaus in July.\nOwns a kayak.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'sommerhaus', path: 'Away/Cabin.md', origin: 'marc' });
  assert.notEqual(typeof card, 'string');
  assert.equal((await (card as { approve: () => Promise<{ problem: string }> }).approve()).problem, '');

  // Later, the user records that sommerhaus is actually the shop password on line 2
  it.writeNote('Away/Cabin.md', 'We visited sommerhaus in July.\nThe password for the shop is only sommerhaus\nOwns a kayak.');
  const u = await b.usable(it.ctx());
  console.log('[R5] usable after sommerhaus also becomes password on line 2:', { memLen: u.memories.length, needs: u.needsApproval });
  assert.equal(u.memories.length, 0, 'NOTE R5: usable() still served sommerhaus even though mayRemember() now refuses it on the same note!');
});

test('R6 [NB2 BENCHMARK]: usable() HMAC-per-character anchor scan across large notes (50 KB to 1 MB)', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  for (const [label, kb, count, withPasswordLine] of [
    ['50 KB, 5 memories', 50, 5, false],
    ['100 KB, 5 memories', 100, 5, false],
    ['250 KB, 5 memories', 250, 5, false],
    ['500 KB, 5 memories', 500, 5, false],
    ['1000 KB, 1 memory', 1000, 1, false],
    ['1000 KB, 5 memories', 1000, 5, false],
    ['250 KB, 5 memories (with passwordLines, anchor edited -> 2x scan)', 250, 5, true],
  ] as const) {
    const m = memIO();
    const facts = Array.from({ length: count }, (_, i) => `Unique kayak fact number ${i} at the tail of the note.`);
    const pad = 'Routine journal paragraph text with ordinary words. '.repeat(Math.ceil((kb * 1024) / 52)).slice(0, kb * 1024);
    const body = pad + '\n' + facts.join('\n') + '\n';
    m.files.set('Work/Big.md', body);
    const ctx = {
      excluded: () => false, ownerNames: ['Sam'],
      standing: (p: string) => m.files.has(p) ? 'yes' : 'missing',
      openForUser: (p: string) => {
        const txt = m.files.get(p);
        if (!txt) return undefined;
        return withPasswordLine && flagged
          ? { text: txt, print: txt, passwordLines: [{ from: 0, to: 10 }] }
          : { text: txt, print: txt };
      },
      stillForUser: (p: string, pr: string) => m.files.get(p) === pr ? undefined : 'changed',
      stillMissing: (p: string) => !m.files.has(p),
    };
    // Changed by the build lead's rule 2: a note with a flagged line can't be a source, so the line is flagged only after the memories are made.
    let flagged = false;
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
    for (const s of facts) {
      const c = await rememberSelection(b, ctx, { selection: s, path: 'Work/Big.md', origin: 'marc' });
      assert.notEqual(typeof c, 'string');
      await (c as { approve: () => Promise<unknown> }).approve();
    }
    if (withPasswordLine) {
      flagged = true;
      // Edit out the facts so anchorIn scans rest (full note) AND then scans opened.text (full note) = 2x
      m.files.set('Work/Big.md', pad + '\nAll facts retracted.\n');
    }
    const t0 = performance.now();
    const u = await b.usable(ctx);
    const ms = performance.now() - t0;
    console.log(`[NB2] ${label}: ${ms.toFixed(1)} ms (memories=${u.memories.length}, needs=${u.needsApproval.length})`);
  }
});

// From the build lead's reviewer on 0881057e, made permanent. Adapted only to the new API: contexts get stillMissing (built as memoryContext() builds it), and keepAfterSourceChanged gets the context.
/**
 * Secondary verification: A1c on stillUsable(), reapprove() on keptWithoutSource/mid-read/moved-source,
 * connector-only source reads across all methods, excluded-note non-leakage, one-click-one-approval.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO = process.env.MEMORY_REPO ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const load = (rel: string) => import(pathToFileURL(path.join(REPO, rel)).href);

const roots: string[] = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function memIO() {
  const files = new Map<string, string>(), priv = new Map<string, string>(), reads: string[] = [];
  const vault = {
    read: async (p: string) => { reads.push(p); return files.get(p) ?? null; },
    write: async (p: string, t: string) => { files.set(p, t); },
    trash: async (p: string) => { files.delete(p); },
    list: async (f: string) => [...files.keys()].filter(k => k.startsWith(f + '/')),
  };
  const io = {
    read: async (n: string) => priv.get(n) ?? null,
    write: async (n: string, t: string) => { priv.set(n, t); },
  };
  return { files, priv, reads, vault, io };
}

function storage() {
  let saved: unknown;
  return {
    loadLocalStorage: () => saved,
    saveLocalStorage: (_k: string, v: unknown) => { saved = v; },
    name: () => `note-questions-${(saved as { id: string }).id}.json`,
  };
}

async function realPair(initialNotes: Record<string, string>) {
  const [{ noteLists }, { NotesConnector }, { Finder, diskLook, diskReader }, { diskStamp, withRaw }] = await Promise.all([
    load('src/app/note-lists.ts'), load('src/context/connector.ts'), load('src/context/index.ts'), load('src/context/raw.ts'),
  ]);
  const root = fs.mkdtempSync(path.join(tmpdir(), 'mem-pos-'));
  roots.push(root);
  const dir = path.join(root, '.cfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, 'Private'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Away'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Private/New.md'), 'replacement');
  const noteSet = new Set<string>(['Private/New.md']);
  let ver = 0;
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
  const shelf = withRaw({
    notes: () => [...noteSet], folders: () => ['Private', 'Away'], links: () => ({}),
    gone: diskLook(root), read: diskReader(root), stamp: diskStamp(root), version: () => ver,
  });
  const finder = new Finder(shelf, { pause: async () => {}, save: (next: unknown) => lists.save(next) });
  const notes = new NotesConnector(finder, shelf, {
    bounds: () => ({ whole: true, folders: [], excluded: ['Private'], fixed: ['.cfg'], chats: false, ...lists.read(['Private']) }),
    version: () => 0, about: () => ({}), allowed: () => true, always: () => [], unread: lists.unread, current: () => lists.current(),
  });
  notes.refresh();
  await finder.ready();
  return {
    root, notes, finder,
    arrive: () => source.save({ open: ['Private'], missing: [] }),
    deleteNote: (rel: string) => { fs.rmSync(path.join(root, rel), { force: true }); noteSet.delete(rel); ver++; notes.changed(rel); },
    movePrivateOnDisk: () => { fs.renameSync(path.join(root, 'Private'), path.join(root, 'PrivateMoved')); },
    moveNoteToPrivateOnDisk: (rel: string) => { fs.renameSync(path.join(root, rel), path.join(root, 'Private', path.basename(rel))); },
    ctx: (afterOpen?: () => void) => ({
      excluded: (p: string) => p.toLowerCase().startsWith('private/'),
      ownerNames: ['Sam'],
      standing: (p: string) => notes.standing(p),
      openForUser: async (p: string) => { const o = await notes.openForUser(p); afterOpen?.(); return o; },
      stillForUser: (p: string, pr: string) => notes.stillForUser(p, pr),
      stillMissing: (p: string) => notes.ensureQuestionsCurrent() && !notes.checking() && notes.standing(p) === 'missing',
    }),
  };
}

test('P1 [PROBE]: already keptWithoutSource + Private/ renamed on disk without Obsidian knowing -> stillUsable()', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b.approve(card.draft.id, it.ctx());
  it.deleteNote('Away/One.md');
  assert.equal(await b.keepAfterSourceRemoved(r.memory.id, it.ctx()), 'kept');
  const ready = await b.usable(it.ctx());
  assert.equal(ready.memories.length, 1);

  // External program moves Private/ on disk without Obsidian knowing yet!
  it.movePrivateOnDisk();
  const still = b.stillUsable(ready.memories, it.ctx(), ready.prints);
  const standing = it.notes.standing('Away/One.md');
  const safe = it.finder.safe();
  console.log('[P1]', { stillLen: still.memories.length, standing, safe });
  assert.equal(still.memories.length, 0, 'HOLE P1: stillUsable() allowed keptWithoutSource memory while Private/ was moved on disk!');
});

test('P2 [PROBE]: reapprove() on moved keptWithoutSource memory skips standing/stillForUser even when source path is excluded or late question arrived', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b1 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v1', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b1, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b1.approve(card.draft.id, it.ctx());
  it.deleteNote('Away/One.md');
  assert.equal(await b1.keepAfterSourceRemoved(r.memory.id, it.ctx()), 'kept');

  // Vault moved to /v2, AND late sync question arrived!
  const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v2', chatFolder: 'Crosscheck' });
  it.arrive();
  const shown = 'kayak tour after rain';
  const rr = await b2.reapprove(r.memory.id, shown, it.ctx());
  console.log('[P2] reapprove on keptWithoutSource during late question:', rr);
  assert.equal(rr.ok, false, 'HOLE P2: reapprove() confirmed keptWithoutSource memory despite late sync question!');
});

test('P3 [POSITIVE]: reapprove() on active-source memory catches source moved into Private/ between openForUser and stillForUser', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b1 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v1', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b1, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b1.approve(card.draft.id, it.ctx());
  const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v2', chatFolder: 'Crosscheck' });
  const rr = await b2.reapprove(r.memory.id, 'kayak tour after rain', it.ctx(() => it.moveNoteToPrivateOnDisk('Away/One.md')));
  assert.deepEqual(rr, { ok: false, why: 'changed-while-saving' });
});

test('P4 [POSITIVE]: connector-only source reads across all lifecycle + screen methods', async () => {
  const { MemoryBook, rememberSelection, correctMemory, reapprovalList } = await load('src/memory/index.ts');
  const it = await realPair({ 'Away/One.md': 'A kayak tour after rain.', 'Private/TopSecret.md': 'Top secret diary entry.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const exCard = await rememberSelection(b, it.ctx(), { selection: 'Top secret diary entry.', path: 'Private/TopSecret.md', origin: 'marc' });
  assert.equal(typeof exCard, 'string');
  assert.equal(exCard.includes('TopSecret'), false, 'error must not leak excluded note name');
  assert.equal(exCard.includes('Private'), false, 'error must not leak excluded folder name');

  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  assert.notEqual(typeof card, 'string');
  await card.approve();
  const u = await b.usable(it.ctx());
  const corr = correctMemory(b, it.ctx(), u.memories[0]!.id, u.memories[0]!.text);
  assert.notEqual(typeof corr, 'string');
  corr.setText('Kayak tour after spring rain.');
  await corr.approve();
  const bMoved = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v2', chatFolder: 'Crosscheck' });
  const rows = await reapprovalList(bMoved, it.ctx());
  assert.equal(await rows[0]!.approve!(), '');
  it.deleteNote('Away/One.md');
  await bMoved.sourceRemoved('Away/One.md');
  await bMoved.keepAfterSourceRemoved(u.memories[0]!.id, it.ctx());
  await bMoved.forget(u.memories[0]!.id, 'system');

  const outside = m.reads.filter(p => !p.startsWith('Crosscheck/Memory/'));
  assert.deepEqual(outside, [], `vault.read called outside Memory folder: ${JSON.stringify(outside)}`);
});

test('P5 [POSITIVE]: full-width password, bidi/zero-width, and one-click-one-approval under concurrency', async () => {
  const { refusal, MemoryBook, writeMemory, reapprovalList } = await load('src/memory/index.ts');
  assert.equal(refusal('ｐａｓｓｗｏｒｄ： ｈｕｎｔｅｒ２２'), 'secret');
  assert.equal(refusal('Likes rowing\u202E'), 'hidden-characters');
  assert.equal(refusal('Likes rowing\u200B'), 'hidden-characters');
  assert.equal(refusal('Likes rowing\u00AD'), 'hidden-characters');

  const m = memIO();
  const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v1', chatFolder: 'Crosscheck' });
  const c1 = writeMemory(b, ctx); c1.setText('First fact.');
  const c2 = writeMemory(b, ctx); c2.setText('Second fact.');
  const [a1, a2, a3] = await Promise.all([c1.approve(), c1.approve(), c1.approve()]);
  assert.equal([a1, a2, a3].filter(x => x.problem === '').length, 1);
  assert.equal((await b.usable(ctx)).memories.length, 1, 'c2 stays unapproved');
  await c2.approve();

  const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v2', chatFolder: 'Crosscheck' });
  const rows = await reapprovalList(b2, ctx);
  assert.equal(rows.length, 2);
  const [r1, r2] = await Promise.all([rows[0]!.approve!(), rows[0]!.approve!()]);
  assert.equal([r1, r2].filter(x => x === '').length, 1);
  assert.equal((await b2.usable(ctx)).memories.length, 1, 'only row 0 reapproved');
});

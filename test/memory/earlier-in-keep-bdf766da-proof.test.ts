// Proof test for Task 2 (review of 0dd13f4b / bdf766da):
// Verify that when Forget arrives EARLIER in Keep (during gate() OR during Save #1),
// keepAfterSourceChanged returns false, keepAfterSourceRemoved returns 'missing',
// and the memory is NEVER usable (in-memory, via stillUsable, via usable, or after restart).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const load = (rel: string) => import(pathToFileURL(path.join(ROOT, rel)).href);

function makeMemoryEnv() {
  const files = new Map<string, string>();
  const trashed: string[] = [];
  const privFiles = new Map<string, string>();
  return {
    files, trashed, privFiles,
    vault: {
      read: async (p: string) => files.get(p) ?? null,
      write: async (p: string, t: string) => { files.set(p, t); },
      trash: async (p: string) => { trashed.push(p); files.delete(p); },
      list: async (folder: string) => [...files.keys()].filter(k => k.startsWith(folder + '/')),
    },
    io: {
      read: async (n: string) => privFiles.get(n) ?? null,
      write: async (n: string, t: string) => { privFiles.set(n, t); },
    },
  };
}

async function makeGateEnv(initial: Record<string, string>) {
  const [{ noteLists }, { NotesConnector }, { Finder, diskLook, diskReader }, { diskStamp, withRaw }, { memoryContext }] = await Promise.all([
    load('src/app/note-lists.ts'),
    load('src/context/connector.ts'),
    load('src/context/index.ts'),
    load('src/context/raw.ts'),
    load('src/memory/index.ts'),
  ]);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'earlier-keep-')));
  const cfg = path.join(root, '.cfg');
  fs.mkdirSync(cfg, { recursive: true });
  const noteSet = new Set<string>();
  const folderSet = new Set<string>(['Notes']);
  let ver = 0;
  const writeDisk = (rel: string, body: string) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body, 'utf8');
    noteSet.add(rel);
    ver++;
  };
  const deleteDisk = (rel: string) => {
    fs.rmSync(path.join(root, rel), { force: true });
    noteSet.delete(rel);
    ver++;
  };
  for (const [rel, body] of Object.entries(initial)) writeDisk(rel, body);

  let saved: unknown;
  const stor = {
    loadLocalStorage: () => saved,
    saveLocalStorage: (v: unknown) => { saved = v; },
  };
  const lists = noteLists(stor, cfg);
  lists.save({ open: [], missing: [] });
  const shelf = withRaw({
    notes: () => [...noteSet],
    folders: () => [...folderSet],
    links: () => ({}),
    gone: diskLook(root),
    read: diskReader(root),
    stamp: diskStamp(root),
    version: () => ver,
  });
  const finder = new Finder(shelf, { pause: async () => {}, save: (next: unknown) => lists.save(next) });
  const notes = new NotesConnector(finder, shelf, {
    bounds: () => ({ whole: true, folders: [], excluded: [], fixed: ['.cfg'], chats: false, ...lists.read([]) }),
    version: () => 0,
    about: () => ({}),
    allowed: () => true,
    always: () => [],
    unread: lists.unread,
    current: () => lists.current(),
  });
  notes.refresh();
  await finder.ready();
  const ctx = memoryContext(notes, finder, { excluded: () => false, ownerNames: ['Marc'] });
  return {
    root, finder, notes, ctx,
    writeDisk(rel: string, body: string) { writeDisk(rel, body); finder.changed(rel); },
    deleteDisk(rel: string) { deleteDisk(rel); finder.changed(rel); },
    stop() { fs.rmSync(root, { recursive: true, force: true }); },
  };
}

test('earlier-in-Keep: Forget during keepAfterSourceChanged gate() returns false and memory is never usable (now or after restart)', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const env = await makeGateEnv({ 'Notes/Fact.md': 'Original fact delta.' });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Original fact delta.', { kind: 'note', path: 'Notes/Fact.md', origin: 'marc' }, env.ctx, 'Original fact delta.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);
    const initial = await b.usable(env.ctx);
    assert.equal(initial.memories.length, 1);

    env.writeDisk('Notes/Fact.md', 'Completely different words.');

    let atGate = () => {}, releaseGate = () => {};
    const reached = new Promise<void>(r => { atGate = r; });
    const gateHold = new Promise<void>(r => { releaseGate = r; });
    let holdOnce = true;
    const heldCtx = {
      ...env.ctx,
      openForUser: async (p: string) => {
        if (holdOnce) { holdOnce = false; atGate(); await gateHold; }
        return env.ctx.openForUser(p);
      },
    };

    const keepP = b.keepAfterSourceChanged(d.id, heldCtx);
    await reached;
    const forgetP = b.forget(d.id, 'local');
    assert.equal(b.stillUsable(initial.memories, env.ctx, initial.prints).memories.length, 0);

    releaseGate();
    const [kept, forgot] = await Promise.all([keepP, forgetP]);
    assert.equal(kept, false);
    assert.ok(forgot);
    assert.equal(b.records.file.memories.length, 0);
    assert.equal((await b.usable(env.ctx)).memories.length, 0);
    assert.equal(m.files.size, 0);

    const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    assert.equal(b2.records.file.memories.length, 0);
    assert.equal((await b2.usable(env.ctx)).memories.length, 0);
  } finally { env.stop(); }
});

test('earlier-in-Keep: Forget during keepAfterSourceChanged Save #1 (pending:true) returns false and memory is never usable (now or after restart)', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const env = await makeGateEnv({ 'Notes/Fact.md': 'Original fact delta.' });
  try {
    const m = makeMemoryEnv();
    let armed = false, held = false, reached = () => {}, release = () => {};
    const atPending = new Promise<void>(r => { reached = r; });
    const pendingHold = new Promise<void>(r => { release = r; });
    const io = {
      ...m.io,
      write: async (n: string, t: string) => {
        if (armed && n === 'memory-records.json' && (JSON.parse(t).memories as { pending?: boolean }[]).some(x => x.pending)) {
          armed = false; held = true; reached(); await pendingHold;
        }
        await m.io.write(n, t);
      },
    };
    const b = await MemoryBook.open({ vault: m.vault, priv: io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Original fact delta.', { kind: 'note', path: 'Notes/Fact.md', origin: 'marc' }, env.ctx, 'Original fact delta.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);
    const initial = await b.usable(env.ctx);
    assert.equal(initial.memories.length, 1);

    env.writeDisk('Notes/Fact.md', 'Completely different words.');

    armed = true;
    const keepP = b.keepAfterSourceChanged(d.id, env.ctx);
    await Promise.race([atPending, keepP]);
    assert.ok(held, 'Keep reached Save #1 (pending:true)');
    const forgetP = b.forget(d.id, 'local');
    assert.equal(b.stillUsable(initial.memories, env.ctx, initial.prints).memories.length, 0);
    release();
    const [kept, forgot] = await Promise.all([keepP, forgetP]);
    assert.equal(kept, false);
    assert.ok(forgot);
    assert.equal(b.records.file.memories.length, 0);
    assert.equal((await b.usable(env.ctx)).memories.length, 0);
    assert.equal(m.files.size, 0);

    const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    assert.equal(b2.records.file.memories.length, 0);
    assert.equal((await b2.usable(env.ctx)).memories.length, 0);
  } finally { env.stop(); }
});

test('earlier-in-Keep: Forget during keepAfterSourceRemoved Save #1 returns missing and memory is never usable (now or after restart)', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const env = await makeGateEnv({ 'Notes/Fact.md': 'Original fact delta.' });
  try {
    const m = makeMemoryEnv();
    let armed = false, held = false, reached = () => {}, release = () => {};
    const atPending = new Promise<void>(r => { reached = r; });
    const pendingHold = new Promise<void>(r => { release = r; });
    const io = {
      ...m.io,
      write: async (n: string, t: string) => {
        if (armed && n === 'memory-records.json' && (JSON.parse(t).memories as { pending?: boolean }[]).some(x => x.pending)) {
          armed = false; held = true; reached(); await pendingHold;
        }
        await m.io.write(n, t);
      },
    };
    const b = await MemoryBook.open({ vault: m.vault, priv: io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Original fact delta.', { kind: 'note', path: 'Notes/Fact.md', origin: 'marc' }, env.ctx, 'Original fact delta.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);
    const initial = await b.usable(env.ctx);
    assert.equal(initial.memories.length, 1);

    env.deleteDisk('Notes/Fact.md');
    await b.sourceRemoved('Notes/Fact.md');

    armed = true;
    const keepP = b.keepAfterSourceRemoved(d.id, env.ctx);
    await Promise.race([atPending, keepP]);
    assert.ok(held, 'keepAfterSourceRemoved reached Save #1 (pending:true)');
    const forgetP = b.forget(d.id, 'local');
    assert.equal(b.stillUsable(initial.memories, env.ctx, initial.prints).memories.length, 0);
    release();
    const [kept, forgot] = await Promise.all([keepP, forgetP]);
    assert.equal(kept, 'missing');
    assert.ok(forgot);
    assert.equal(b.records.file.memories.length, 0);
    assert.equal((await b.usable(env.ctx)).memories.length, 0);
    assert.equal(m.files.size, 0);

    const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    assert.equal(b2.records.file.memories.length, 0);
    assert.equal((await b2.usable(env.ctx)).memories.length, 0);
  } finally { env.stop(); }
});

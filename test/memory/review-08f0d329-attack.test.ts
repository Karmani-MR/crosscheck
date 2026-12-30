/**
 * Adversarial review attacks for shared memory commit 08f0d3290949ed6a45e0281b824d399df72d40fa.
 * Tests: queue serialization / starvation / timeout late writes, external mutations during
 * operations, Rule 2 across every entry point and flag variant, and linear-time plain().
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const load = (rel: string) => import(pathToFileURL(path.join(REPO, rel)).href);

const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

let _mods: any;
async function mods() {
  if (!_mods) {
    const [lc, sc, ca, ci, cn, rw, nl] = await Promise.all([
      load('src/memory/lifecycle.ts'),
      load('src/memory/screens.ts'),
      load('src/memory/context-adapter.ts'),
      load('src/context/index.ts'),
      load('src/context/connector.ts'),
      load('src/context/raw.ts'),
      load('src/app/note-lists.ts'),
    ]);
    _mods = { ...lc, ...sc, ...ca, ...ci, ...cn, ...rw, ...nl };
  }
  return _mods;
}

async function makeRealEnv(initialFiles: Record<string, string>, excluded: string[] = ['Private']) {
  const { Finder, NotesConnector, diskLook, diskReader, diskStamp, withRaw, noteLists, memoryContext } = await mods();
  const root = mkdtempSync(path.join(os.tmpdir(), 'mem-08f0d329-'));
  roots.push(root);
  const listsDir = path.join(root, '.cfg');
  mkdirSync(listsDir, { recursive: true });
  mkdirSync(path.join(root, 'Private'), { recursive: true });
  writeFileSync(path.join(root, 'Private/Diary.md'), 'private diary');

  const noteSet = new Set<string>(['Private/Diary.md']);
  const folderSet = new Set<string>(['Private']);
  let ver = 0;

  const put = (rel: string, text: string) => {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text, 'utf8');
    noteSet.add(rel);
    const parts = rel.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) folderSet.add(parts.slice(0, i).join('/'));
    ver++;
  };
  const del = (rel: string) => {
    rmSync(path.join(root, rel), { recursive: true, force: true });
    noteSet.delete(rel);
    ver++;
  };
  for (const [k, v] of Object.entries(initialFiles)) put(k, v);

  let curExcluded = [...excluded];
  let saved: unknown;
  const stor = { read: () => saved, write: (v: unknown) => { saved = v; }, name: () => `note-questions-${(saved as { id: string }).id}.json` };
  const lists = noteLists(stor, listsDir);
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
    bounds: () => ({ whole: true, folders: [], excluded: curExcluded, fixed: ['.cfg'], chats: false, ...lists.read(curExcluded) }),
    version: () => 0,
    about: () => ({}),
    allowed: () => true,
    always: () => [],
    unread: lists.unread,
    current: () => lists.current(),
  });
  notes.refresh();
  await finder.ready();

  const ctx = memoryContext(notes, finder, {
    excluded: (p: string) => curExcluded.some(e => p.toLowerCase().startsWith(e.toLowerCase() + '/')),
    ownerNames: ['Marc'],
  });
  return {
    root, shelf, finder, notes, ctx, put, del,
    changed: (p: string) => notes.changed(p),
    setExcluded: (ex: string[]) => { curExcluded = [...ex]; notes.refresh(); },
    stop: () => { finder.stop?.(); },
  };
}

function makeMemoryEnv(hooks?: {
  onVaultWrite?: (p: string, t: string, orig: () => Promise<void>) => Promise<void>;
  onVaultTrash?: (p: string, w: 'system' | 'local', orig: () => Promise<void>) => Promise<void>;
  onPrivWrite?: (n: string, t: string, orig: () => Promise<void>) => Promise<void>;
  onVaultRead?: (p: string, orig: () => Promise<string | null>) => Promise<string | null>;
}) {
  const notes = new Map<string, string>();
  const trashed = new Map<string, string>();
  const priv = new Map<string, string>();
  const vault = {
    read: async (p: string) => {
      const orig = async () => notes.get(p) ?? null;
      return hooks?.onVaultRead ? hooks.onVaultRead(p, orig) : orig();
    },
    write: async (p: string, t: string) => {
      const orig = async () => { notes.set(p, t); };
      return hooks?.onVaultWrite ? hooks.onVaultWrite(p, t, orig) : orig();
    },
    trash: async (p: string, w: 'system' | 'local') => {
      const orig = async () => {
        if (!notes.has(p)) throw new Error('missing');
        trashed.set(p, notes.get(p)!);
        notes.delete(p);
      };
      return hooks?.onVaultTrash ? hooks.onVaultTrash(p, w, orig) : orig();
    },
    list: async (f: string) => [...notes.keys()].filter(k => k.startsWith(f + '/')),
  };
  const io = {
    read: async (n: string) => priv.get(n) ?? null,
    write: async (n: string, t: string) => {
      const orig = async () => { priv.set(n, t); };
      return hooks?.onPrivWrite ? hooks.onPrivWrite(n, t, orig) : orig();
    },
  };
  return { notes, trashed, priv, vault, io };
}

// =========================================================================
// A1: _usable() unpause save window — external change DURING records.save()
//     leaves rec.paused DELETED in memory AND on disk!
// =========================================================================
test('A1a [ATTACK]: external source deletion DURING await records.save() in _usable() leaves keptWithoutSource memory permanently unpaused in memory and on disk', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({ 'Notes/UnpauseWin.md': 'Sam drinks oolong tea.' });
  try {
    let deleteDuringUnpauseSave = false;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, t, orig) => {
        if (n === 'memory-records.json' && deleteDuringUnpauseSave) {
          deleteDuringUnpauseSave = false;
          // Source note is deleted WHILE _usable()'s records.save() is in flight!
          env.del('Notes/UnpauseWin.md');
          env.notes.refresh();
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });

    // 1. Approve memory
    const d = b.draft('Sam drinks oolong tea.', { kind: 'note', path: 'Notes/UnpauseWin.md', origin: 'marc' }, env.ctx, 'Sam drinks oolong tea.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    // 2. Source deleted -> sourceRemoved -> Marc keeps without source (sets keptWithoutSource: true)
    env.del('Notes/UnpauseWin.md');
    env.notes.refresh();
    await b.sourceRemoved('Notes/UnpauseWin.md');
    assert.equal(await b.keepAfterSourceRemoved(d.id, env.ctx), 'kept');

    // 3. Source returns, then is removed again -> sourceRemoved sets paused: true (while keptWithoutSource: true stays!)
    env.put('Notes/UnpauseWin.md', 'Sam drinks oolong tea.');
    env.notes.refresh();
    env.del('Notes/UnpauseWin.md');
    env.notes.refresh();
    await b.sourceRemoved('Notes/UnpauseWin.md');
    assert.equal(b.records.file.memories[0].paused, true);
    assert.equal(b.records.file.memories[0].keptWithoutSource, true);

    // 4. Source briefly returns -> usable() runs -> unpause triggers records.save() -> source deleted mid-save!
    env.put('Notes/UnpauseWin.md', 'Sam drinks oolong tea.');
    env.notes.refresh();
    deleteDuringUnpauseSave = true;
    const u1 = await b.usable(env.ctx);

    const memPausedAfterU1 = b.records.file.memories[0].paused;
    const diskRecs = JSON.parse(m.priv.get('memory-records.json')!);
    const diskPausedAfterU1 = diskRecs.memories[0].paused;

    // 5. Next usable() call — and after restart!
    const u2 = await b.usable(env.ctx);
    const bRestart = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const uRestart = await bRestart.usable(env.ctx);

    console.log('[A1a]', {
      u1MemLen: u1.memories.length,
      memPausedAfterU1,
      diskPausedAfterU1,
      u2MemLen: u2.memories.length,
      uRestartMemLen: uRestart.memories.length,
    });
    assert.equal(u1.memories.length, 0, 'u1 must drop memory deleted mid-save');
    assert.equal(memPausedAfterU1, true, 'HOLE A1a: _usable() deleted rec.paused in memory even though final check failed!');
    assert.equal(diskPausedAfterU1, true, 'HOLE A1a: _usable() persisted paused=undefined to disk even though final check failed!');
    assert.equal(u2.memories.length, 0, 'HOLE A1a: next usable() served memory that failed unpause check!');
    assert.equal(uRestart.memories.length, 0, 'HOLE A1a: restarted book served memory that failed unpause check!');
  } finally { env.stop(); }
});

test('A1b [ATTACK]: records.save() failure/timeout during _usable() unpause leaves rec.paused deleted in memory (no rollback!)', async () => {
  const { MemoryBook, rememberSelection, reapprovalList, forgetQuestion, plain, mayRemember } = await mods();
  const env = await makeRealEnv({ 'Notes/UnpauseFail.md': 'Sam drinks sencha.' });
  try {
    let failNextPrivWrite = false;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, t, orig) => {
        if (n === 'memory-records.json' && failNextPrivWrite) {
          failNextPrivWrite = false;
          throw new Error('disk-full');
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Sam drinks sencha.', { kind: 'note', path: 'Notes/UnpauseFail.md', origin: 'marc' }, env.ctx, 'Sam drinks sencha.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    // Give it keptWithoutSource: true AND paused: true
    env.del('Notes/UnpauseFail.md');
    env.notes.refresh();
    await b.sourceRemoved('Notes/UnpauseFail.md');
    assert.equal(await b.keepAfterSourceRemoved(d.id, env.ctx), 'kept');
    await b.sourceRemoved('Notes/UnpauseFail.md');
    assert.equal(b.records.file.memories[0].paused, true);

    // Source comes back, usable() tries to save unpause, save FAILS!
    env.put('Notes/UnpauseFail.md', 'Sam drinks sencha.');
    env.notes.refresh();
    failNextPrivWrite = true;
    // Changed by the fail-closed rule: a failed unpause save no longer throws; the memory just stays paused.
    await b.usable(env.ctx);

    const pausedInMem = b.records.file.memories[0].paused;
    const diskPaused = JSON.parse(m.priv.get('memory-records.json')!).memories[0].paused;

    // Now source is deleted again, next usable() runs:
    env.del('Notes/UnpauseFail.md');
    env.notes.refresh();
    const uNext = await b.usable(env.ctx);

    console.log('[A1b]', { pausedInMem, diskPaused, uNextMemLen: uNext.memories.length });
    assert.equal(pausedInMem, true, 'HOLE A1b: failed records.save() in _usable() did not roll back rec.paused in memory!');
    assert.equal(uNext.memories.length, 0, 'HOLE A1b: memory whose unpause save FAILED is now served as usable!');
  } finally { env.stop(); }
});

// =========================================================================
// B1: Timed-out vault.write in approve() keeps writing AFTER next queued
//     operation (forget()!) completes -> RECREATES TRASHED NOTE ON DISK!
// =========================================================================
test('B1 [ATTACK]: timed-out vault.write in correction approve() lands AFTER subsequent forget() and RECREATES the trashed vault note!', async () => {
  const { MemoryBook, rememberSelection, reapprovalList, forgetQuestion, plain, mayRemember } = await mods();
  const env = await makeRealEnv({ 'Notes/SlowVault.md': 'Sam likes jazz.' });
  try {
    let delayVaultWriteMs = 0;
    const m = makeMemoryEnv({
      onVaultWrite: async (_p, _t, orig) => {
        if (delayVaultWriteMs > 0) {
          const ms = delayVaultWriteMs;
          delayVaultWriteMs = 0;
          await new Promise(r => setTimeout(r, ms));
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 40 });
    const d = b.draft('Sam likes jazz.', { kind: 'note', path: 'Notes/SlowVault.md', origin: 'marc' }, env.ctx, 'Sam likes jazz.');
    const r1 = await b.approve(d.id, env.ctx);
    assert.equal(r1.ok, true);
    const memPath = r1.memory.path;

    // Start a correction whose vault.write stalls for 120ms (> 40ms limit)
    const corr = b.correct(d.id, 'Sam likes bebop jazz.', env.ctx)!;
    delayVaultWriteMs = 120;
    await assert.rejects(() => b.approve(corr.id, env.ctx), /write-failed/);

    // Queue immediately moved on! User clicks Forget!
    // Changed by the in-flight rule: while the timed-out write is still going, Forget refuses and changes nothing.
    const { IN_FLIGHT } = await import(pathToFileURL(path.join(REPO, 'src/memory/steady.ts')).href);
    await assert.rejects(() => b.forget(d.id, 'local'), (e: Error) => e.message === IN_FLIGHT);
    // Now wait for the timed-out vault.write from the failed approve() to land; then Forget works and nothing comes back.
    await new Promise(r => setTimeout(r, 140));
    assert.ok(await b.forget(d.id, 'local'));
    assert.equal(m.notes.has(memPath), false, 'forget() trashed the note');
    await new Promise(r => setTimeout(r, 50));
    const recreated = m.notes.has(memPath);
    const recreatedText = m.notes.get(memPath) ?? null;
    const uAfter = await b.usable(env.ctx);

    console.log('[B1]', { recreated, hasText: !!recreatedText, usableMems: uAfter.memories.length, needsApproval: uAfter.needsApproval });
    assert.equal(recreated, false, 'HOLE B1: timed-out vault.write from failed approve() landed AFTER forget() and RECREATED the forgotten note in the vault!');
  } finally { env.stop(); }
});

// =========================================================================
// B2: Timed-out saveOrUndoOne() when undo write loses IPC answer (electron#52964)
//     -> late approval write STAYS ON DISK FOREVER -> FAILED MEMORY USABLE AFTER RESTART!
// =========================================================================
test('B2 [ATTACK]: timed-out approve() whose undo save loses its IPC reply (electron#52964) lets the late approval write persist on disk FOREVER and become usable after restart!', async () => {
  const { MemoryBook, rememberSelection, reapprovalList, forgetQuestion, plain, mayRemember } = await mods();
  const env = await makeRealEnv({ 'Notes/LostUndo.md': 'Sam runs marathons.' });
  try {
    let privWriteCount = 0;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, _t, orig) => {
        if (n === 'memory-records.json') {
          privWriteCount++;
          if (privWriteCount === 1) {
            // Gen 1 (approval with M1): slow, times out at 40ms, lands at 110ms!
            await new Promise(r => setTimeout(r, 110));
            await orig();
            return;
          }
          if (privWriteCount === 2) {
            // Gen 2 (undo without M1): lost Electron IPC reply (never settles, never writes)!
            return new Promise<void>(() => {});
          }
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 40 });
    const d = b.draft('Sam runs marathons.', { kind: 'note', path: 'Notes/LostUndo.md', origin: 'marc' }, env.ctx, 'Sam runs marathons.');

    // Approve FAILS — Marc is told "Crosscheck could not save this as a memory."
    await assert.rejects(() => b.approve(d.id, env.ctx), /write-failed/);
    assert.equal(b.records.file.memories.length, 0, 'in-memory rolled back');

    // Wait for late Gen 1 to land and see if steady.ts rewrites Gen 2!
    await new Promise(r => setTimeout(r, 150));

    const diskRaw = m.priv.get('memory-records.json') ?? '{}';
    // Changed by the commit-marker rule: the late first write may land, but only marked pending, which is never used.
    const diskCount = (JSON.parse(diskRaw).memories ?? []).filter((x: { pending?: boolean }) => !x.pending).length;

    // Simulate Obsidian restart: open a fresh MemoryBook from disk!
    const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 40 });
    const u2 = await b2.usable(env.ctx);

    console.log('[B2]', { privWriteCount, diskCount, usableAfterRestart: u2.memories.length });
    assert.equal(diskCount, 0, 'HOLE B2: late timed-out approval write stayed on disk because Writes never marked timed-out Gen 2 as settled!');
    assert.equal(u2.memories.length, 0, 'HOLE B2: FAILED approval became an APPROVED, USABLE memory after restart!');
  } finally { env.stop(); }
});

// =========================================================================
// B3: _forget() when vault.trash() succeeds but records.save() fails:
//     in-memory already deleted, disk stale, screens.ts says "nothing was forgotten"
// =========================================================================
test('B3 [CHECK]: _forget() when records.save() fails after vault.trash() succeeds — verify state & screens.ts message', async () => {
  const { MemoryBook, rememberSelection, reapprovalList, forgetQuestion, plain, mayRemember } = await mods();
  const env = await makeRealEnv({ 'Notes/ForgetSaveFail.md': 'Sam plays violin.' });
  try {
    let failPriv = false;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, _t, orig) => {
        if (n === 'memory-records.json' && failPriv) { failPriv = false; throw new Error('io-err'); }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Sam plays violin.', { kind: 'note', path: 'Notes/ForgetSaveFail.md', origin: 'marc' }, env.ctx, 'Sam plays violin.');
    const r = await b.approve(d.id, env.ctx);
    assert.equal(r.ok, true);

    failPriv = true;
    const q = forgetQuestion(b, d.id, 'violin', 'local');
    const msg = await q.run();
    const inMemCount = b.records.file.memories.length;
    const diskCount = JSON.parse(m.priv.get('memory-records.json')!).memories.length;
    const noteTrashed = !m.notes.has(r.memory.path);
    const bRestart = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const uRestart = await bRestart.usable(env.ctx);

    console.log('[B3]', { msg, inMemCount, diskCount, noteTrashed, usableAfterRestart: uRestart.memories.length, needsAfterRestart: uRestart.needsApproval });
    // Safe (not usable after restart because note was trashed -> missing), but UI message is factually false
    assert.equal(uRestart.memories.length, 0);
  } finally { env.stop(); }
});

// =========================================================================
// Q1: Queue coverage, starvation on hung ctx.openForUser(), and non-queued
//     book.edit() mutating a draft while approve() is waiting in the queue
// =========================================================================
test('Q1a [ATTACK]: hung async ctx.openForUser() has NO timeout in MemoryBook and permanently starves the entire queue', async () => {
  const { MemoryBook, rememberSelection, reapprovalList, forgetQuestion, plain, mayRemember } = await mods();
  const m = makeMemoryEnv();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck', fileLimitMs: 40 });
  const okCtx = {
    excluded: () => false, ownerNames: ['Marc'],
    standing: () => 'yes',
    openForUser: () => ({ text: 'Sam drinks water.', print: 'p1' }),
    stillForUser: () => undefined,
    stillMissing: () => false,
  };
  const d = b.draft('Sam drinks water.', { kind: 'note', path: 'Notes/W.md', origin: 'marc' }, okCtx, 'Sam drinks water.');
  assert.equal((await b.approve(d.id, okCtx)).ok, true);

  // Call usable() with a ctx whose openForUser hangs forever (simulating non-NotesConnector or stalled IPC)
  const hungCtx = { ...okCtx, openForUser: () => new Promise<never>(() => {}) };
  void b.usable(hungCtx);

  // Now queue forget() behind it — wait 250ms (> 6x fileLimitMs=40ms)
  const race = await Promise.race([
    b.forget(d.id, 'local').then(() => 'completed'),
    new Promise<string>(r => setTimeout(() => r('STARVED'), 250)),
  ]);
  console.log('[Q1a] forget() queued behind hung ctx.openForUser (fileLimitMs=40ms):', race);
  assert.equal(race, 'completed', 'HOLE Q1a: hung ctx.openForUser() starved MemoryBook single queue indefinitely (not wrapped in limit())!');
});

test('Q1b [ATTACK]: non-queued book.edit() mutates draft text WHILE approve() is waiting in queue behind usable()', async () => {
  const { MemoryBook, rememberSelection, reapprovalList, forgetQuestion, plain, mayRemember } = await mods();
  const env = await makeRealEnv({ 'Notes/EditQueue.md': 'Original fact. Mutated fact.' });
  try {
    let releaseRead!: () => void;
    let firstRead = true;
    const m = makeMemoryEnv({
      onVaultRead: async (_p, orig) => {
        if (firstRead) {
          firstRead = false;
          await new Promise<void>(r => { releaseRead = r; });
        }
        return orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d0 = b.draft('Original fact.', { kind: 'note', path: 'Notes/EditQueue.md', origin: 'marc' }, env.ctx, 'Original fact.');
    assert.equal((await b.approve(d0.id, env.ctx)).ok, true);

    const d1 = b.draft('Original fact.', { kind: 'typed', path: '', origin: 'marc' }, env.ctx);

    // Start usable() which suspends in vault.read (holding the queue)
    const uP = b.usable(env.ctx);
    await new Promise(r => setTimeout(r, 20));

    // User presses approve on d1 while text is 'Original fact.'
    const appP = b.approve(d1.id, env.ctx);

    // Before _approve actually runs, direct book.edit() mutates d1.text!
    b.edit(d1.id, 'Mutated fact.', env.ctx);

    releaseRead();
    await uP;
    const res = await appP;
    console.log('[Q1b] approved text after queued edit():', res.ok ? res.memory.text : res);
    assert.equal(res.ok && res.memory.text, 'Original fact.', 'Q1b: non-queued book.edit() mutated draft while approve() was waiting in queue!');
  } finally { env.stop(); }
});

// =========================================================================
// E1: External changes DURING an operation (password line added, note edited,
//     deleted, excluded during findAnchor in approve/reapprove/keep/usable)
// =========================================================================
test('E1 [CHECK]: external password-line edit / deletion / exclusion DURING findAnchor yields in usable(), correction approve(), reapprove(), keepAfterSourceChanged(), keepAfterSourceRemoved()', async () => {
  const { MemoryBook, rememberSelection, reapprovalList, forgetQuestion, plain, mayRemember } = await mods();
  const pad = 'x'.repeat(250000);
  const env = await makeRealEnv({
    'Notes/Ext1.md': `Target fact alpha.\n${pad}\nEnd.`,
    'Notes/Ext2.md': `Target fact beta.\n${pad}\nEnd.`,
    'Notes/Ext3.md': `Target fact gamma.\n${pad}\nEnd.`,
    'Notes/Ext4.md': `Target fact delta.\n${pad}\nEnd.`,
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });

    const mk = async (p: string, txt: string) => {
      const d = b.draft(txt, { kind: 'note', path: p, origin: 'marc' }, env.ctx, txt);
      const r = await b.approve(d.id, env.ctx);
      assert.equal(r.ok, true);
      return d.id;
    };
    const id1 = await mk('Notes/Ext1.md', 'Target fact alpha.');
    const id2 = await mk('Notes/Ext2.md', 'Target fact beta.');
    const id3 = await mk('Notes/Ext3.md', 'Target fact gamma.');
    const id4 = await mk('Notes/Ext4.md', 'Target fact delta.');

    // Move facts to end of 250KB notes so findAnchor yields multiple slices!
    env.put('Notes/Ext1.md', `${pad}\nTarget fact alpha.\n`);
    env.put('Notes/Ext2.md', `${pad}\nTarget fact beta.\n`);
    env.put('Notes/Ext3.md', `${pad}\nTarget fact gamma.\n`);
    env.put('Notes/Ext4.md', `${pad}\nTarget fact delta.\n`);
    env.notes.refresh();

    // 1. Add password line to Ext1 DURING correction approve() findAnchor
    const corr = b.correct(id1, 'Corrected alpha.', env.ctx)!;
    const origOpen = env.ctx.openForUser;
    let mutated1 = false;
    const hook1 = {
      ...env.ctx,
      openForUser: async (p: string) => {
        const res = await origOpen(p);
        if (p === 'Notes/Ext1.md' && !mutated1) {
          mutated1 = true;
          setTimeout(() => { env.put('Notes/Ext1.md', `wifi password: hunter2\n${pad}\nTarget fact alpha.\n`); env.notes.refresh(); }, 10);
        }
        return res;
      },
    };
    const rCorr = await b.approve(corr.id, hook1);

    // 2. Add password line to Ext2 DURING reapprove() findAnchor
    const rec2 = b.records.file.memories.find((r: { id: string }) => r.id === id2)!;
    m.notes.set(rec2.path, m.notes.get(rec2.path)!.replace('Target fact beta.', 'Target fact beta edited.'));
    let mutated2 = false;
    const hook2 = {
      ...env.ctx,
      openForUser: async (p: string) => {
        const res = await origOpen(p);
        if (p === 'Notes/Ext2.md' && !mutated2) {
          mutated2 = true;
          setTimeout(() => { env.put('Notes/Ext2.md', `wifi password: hunter2\n${pad}\nTarget fact beta.\n`); env.notes.refresh(); }, 10);
        }
        return res;
      },
    };
    const rReapp = await b.reapprove(id2, 'Target fact beta edited.', hook2);

    // 3. Delete Ext3 DURING keepAfterSourceChanged() (note: keepAfterSourceChanged has changedOk=true so skips findAnchor, test exclusion right after openForUser via async open)
    env.put('Notes/Ext3.md', 'Different text completely.');
    env.notes.refresh();
    const hook3 = {
      ...env.ctx,
      openForUser: async (p: string) => {
        const res = await origOpen(p);
        if (p === 'Notes/Ext3.md') {
          env.put('Notes/Ext3.md', 'wifi password: hunter2\nDifferent text completely.');
          env.notes.refresh();
        }
        return res;
      },
    };
    const rKeepCh = await b.keepAfterSourceChanged(id3, hook3);

    // 4. Recreate Ext4 WITH PASSWORD LINE while keepAfterSourceRemoved() runs
    env.del('Notes/Ext4.md');
    env.notes.refresh();
    await b.sourceRemoved('Notes/Ext4.md');
    const hook4 = {
      ...env.ctx,
      standing: async (p: string) => {
        const st = env.ctx.standing(p);
        if (p === 'Notes/Ext4.md') {
          // Recreate with password line right after standing() says 'missing'!
          env.put('Notes/Ext4.md', 'wifi password: hunter2\nTarget fact delta.');
          env.notes.refresh();
        }
        return st;
      },
    };
    const rKeepRem = await b.keepAfterSourceRemoved(id4, hook4);

    console.log('[E1]', { rCorr, rReapp, rKeepCh, rKeepRem });
    assert.deepEqual(rCorr, { ok: false, why: 'changed-while-saving' });
    assert.deepEqual(rReapp, { ok: false, why: 'changed-while-saving' });
    assert.equal(rKeepCh, false);
    assert.equal(rKeepRem, 'excluded');
  } finally { env.stop(); }
});

// =========================================================================
// R2: Exhaustive Rule 2 verification across ALL 3 password flag variants &
//     ALL paths that create, keep, unpause, or return a memory!
// =========================================================================
test('R2 [EXHAUSTIVE]: Rule 2 across passwordLines, passwordPlace, personal:["possible password"], chat sources, anchorless kept memories, and keptWithoutSource returning with password', async () => {
  const { MemoryBook, rememberSelection, reapprovalList, forgetQuestion, plain, mayRemember } = await mods();
  const variants: { label: string; flag: Record<string, unknown> }[] = [
    { label: 'passwordLines', flag: { passwordLines: [{ from: 0, to: 10 }] } },
    { label: 'passwordPlace', flag: { passwordPlace: true } },
    { label: 'personal-possible-password', flag: { personal: ['possible password'] } },
  ];

  for (const v of variants) {
    let flagged = false;
    let missing = false;
    const noteText = 'Clean fact here.\nUnrelated second line.';
    const ctx = {
      excluded: () => false,
      ownerNames: ['Marc'],
      standing: (_p: string) => (missing ? 'missing' : 'yes'),
      openForUser: (_p: string) => (missing ? undefined : { text: noteText, print: flagged ? 'p-flag' : 'p-clean', ...(flagged ? v.flag : {}) }),
      stillForUser: (_p: string, pr: string) => (!missing && pr === (flagged ? 'p-flag' : 'p-clean') ? undefined : 'changed'),
      stillMissing: (_p: string) => missing,
    };

    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });

    // Create 3 memories while clean: (1) normal note, (2) chat-sourced, (3) anchorless (after keepAfterSourceChanged), (4) keptWithoutSource
    const dNote = b.draft('Clean fact here.', { kind: 'note', path: 'Notes/N.md', origin: 'marc' }, ctx, 'Clean fact here.');
    const dChat = b.draft('Clean fact here.', { kind: 'chat', path: 'Crosscheck/C.md', ai: 'Claude', turn: 1, origin: 'ai' }, ctx, 'Clean fact here.');
    const dNoAnchor = b.draft('Clean fact here.', { kind: 'note', path: 'Notes/NA.md', origin: 'marc' }, ctx, 'Clean fact here.');
    const dKeptNoSrc = b.draft('Clean fact here.', { kind: 'note', path: 'Notes/KNS.md', origin: 'marc' }, ctx, 'Clean fact here.');
    for (const d of [dNote, dChat, dNoAnchor, dKeptNoSrc]) assert.equal((await b.approve(d.id, ctx)).ok, true);

    // Drop anchor on dNoAnchor via keepAfterSourceChanged while clean
    assert.equal(await b.keepAfterSourceChanged(dNoAnchor.id, ctx), true);
    assert.equal(b.records.file.memories.find((r: { id: string }) => r.id === dNoAnchor.id)!.anchor, undefined);

    // Mark dKeptNoSrc as keptWithoutSource while missing
    missing = true;
    await b.sourceRemoved('Notes/KNS.md');
    assert.equal(await b.keepAfterSourceRemoved(dKeptNoSrc.id, ctx), 'kept');
    missing = false;

    // NOW enable the password flag!
    flagged = true;

    // 1. rememberSelection (note & chat)
    const rsNote = await rememberSelection(b, ctx, { selection: 'Clean fact here.', path: 'Notes/N.md', origin: 'marc' });
    const rsChat = await rememberSelection(b, ctx, { selection: 'Clean fact here.', path: 'Crosscheck/C.md', chatAi: 'Claude', turn: 1 });
    assert.equal(typeof rsNote, 'string', `${v.label}: rememberSelection(note) must refuse`);
    assert.equal(typeof rsChat, 'string', `${v.label}: rememberSelection(chat) must refuse`);

    // 2. mayRemember directly
    assert.deepEqual(mayRemember({ text: noteText, ...(v.flag as object) }, noteText, 'Clean fact here.'), { ok: false, why: 'source-password' });

    // 3. draft + approve (new note & new chat)
    const dNew = b.draft('Clean fact here.', { kind: 'note', path: 'Notes/N.md', origin: 'marc' }, ctx, 'Clean fact here.');
    assert.deepEqual(await b.approve(dNew.id, ctx), { ok: false, why: 'source-password' });
    const dNewChat = b.draft('Clean fact here.', { kind: 'chat', path: 'Crosscheck/C.md', ai: 'Claude', origin: 'ai' }, ctx, 'Clean fact here.');
    assert.deepEqual(await b.approve(dNewChat.id, ctx), { ok: false, why: 'source-password' });

    // 4. correct + approve
    const corr = b.correct(dNote.id, 'Edited fact.', ctx)!;
    assert.deepEqual(await b.approve(corr.id, ctx), { ok: false, why: 'source-password' });

    // 5. usable() pauses ALL 4 (including chat, anchorless, AND keptWithoutSource whose source came back flagged!)
    const u = await b.usable(ctx);
    assert.equal(u.memories.length, 0, `${v.label}: 0 memories usable`);
    assert.equal(u.needsApproval.length, 4, `${v.label}: all 4 paused`);
    for (const n of u.needsApproval) assert.equal(n.why, 'source-password', `${v.label}: why must be source-password`);

    // 6. reapprovalList UI rows offer NO Keep and NO Approve, ONLY Forget!
    const rows = await reapprovalList(b, ctx);
    assert.equal(rows.length, 4);
    for (const row of rows) {
      assert.equal(row.keep, null, `${v.label}: NO Keep button`);
      assert.equal(row.approve, null, `${v.label}: NO Approve button`);
      assert.ok(row.forgetId, `${v.label}: Forget available`);
    }

    // 7. keepAfterSourceChanged & keepAfterSourceRemoved refuse!
    assert.equal(await b.keepAfterSourceChanged(dNote.id, ctx), false);
    assert.equal(await b.keepAfterSourceRemoved(dNote.id, ctx), 'excluded');

    // 8. reapprove refuses even if note was edited!
    const rec = b.records.file.memories.find((r: { id: string }) => r.id === dNote.id)!;
    m.notes.set(rec.path, m.notes.get(rec.path)!.replace('Clean fact here.', 'Changed outside.'));
    assert.deepEqual(await b.reapprove(dNote.id, 'Changed outside.', ctx), { ok: false, why: 'source-password' });

    // 9. stillUsable rejects previously-fetched memory if print changed!
    const st = b.stillUsable([{ id: dNote.id, path: rec.path, text: 'Clean fact here.', record: rec }], ctx, new Map([[dNote.id, 'p-clean']]));
    assert.equal(st.memories.length, 0);
  }
  console.log('[R2] ALL 3 password flag variants x ALL 9 entry points PASSED');
});

// =========================================================================
// L1: Hostile linear-time benchmark on plain() across 10 adversarial shapes
// =========================================================================
test('L1 [BENCHMARK]: plain() linear-time scaling and no infinite loops on 10 hostile inputs up to 200 KB', async () => {
  const { plain } = await mods();
  const shapes: [string, (n: number) => string][] = [
    ['unclosed [[', n => '[['.repeat(n)],
    ['unclosed [a](', n => '[a]('.repeat(n)],
    ['many [ + one ]( no )', n => '['.repeat(n) + '](' + 'a'.repeat(n)],
    ['many ![', n => '!['.repeat(n)],
    ['many ![[', n => '![['.repeat(n)],
    ['many [a] no (', n => '[a]'.repeat(n)],
    ['[[ + many a| + ]]', n => '[[' + 'a|'.repeat(n) + ']]'],
    ['many a]( + )', n => 'a]('.repeat(n) + ')'],
    ['many ![[a[b](c)', n => '![a![b](c)'.repeat(n)],
    ['many markdown list lines', n => '   - [x] item\n'.repeat(n)],
  ];

  for (const [name, gen] of shapes) {
    const t1Start = performance.now();
    plain(gen(10_000));
    const t1 = performance.now() - t1Start;

    const t4Start = performance.now();
    plain(gen(40_000));
    const t4 = performance.now() - t4Start;

    const t16Start = performance.now();
    plain(gen(160_000));
    const t16 = performance.now() - t16Start;

    console.log(`[L1] ${name}: 10k=${t1.toFixed(1)}ms, 40k=${t4.toFixed(1)}ms, 160k=${t16.toFixed(1)}ms`);
    assert.ok(t16 < 250, `HOLE L1: plain() too slow on "${name}" at 160k (${t16.toFixed(1)} ms)`);
    // At 4x scale (40k -> 160k), quadratic would be ~16x; linear is ~4x (allow generous jitter up to 10x when base >= 5ms)
    if (t4 >= 5) {
      assert.ok(t16 / t4 < 10, `HOLE L1: super-linear scaling on "${name}": 40k=${t4.toFixed(1)}ms -> 160k=${t16.toFixed(1)}ms (ratio ${(t16 / t4).toFixed(1)}x)`);
    }
  }
});

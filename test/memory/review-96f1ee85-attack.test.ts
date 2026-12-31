/**
 * Adversarial review attacks for shared memory commit 96f1ee85a06185a68b5b32f081b475320ed9b07f.
 * Tests:
 * - F1/F1b/F2/F3: busy-file lock wedging on lost IPC & Forget fail-open behavior (usable + stillUsable + forgetQuestion)
 * - P1: keepAfterSourceChanged() / keepAfterSourceRemoved() clearing pending:true on failed/unconfirmed approvals
 * - P2: crash between Save #1 (pending:true) and Save #2 (commit) across approve/reapprove/keep*
 * - P3/P3b: unpause Save #2 timeout + blocked sourceRemoved() + restart resurrecting paused keptWithoutSource memory
 * - P4: legacy records without a pending field
 * - Q1: L1 (gate standing/openForUser closed, sourceIsBack still missing limit) & L2 (edit during queued approve)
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
    const [lc, sc, ca, st, ci, cn, rw, nl] = await Promise.all([
      load('src/memory/lifecycle.ts'),
      load('src/memory/screens.ts'),
      load('src/memory/context-adapter.ts'),
      load('src/memory/steady.ts'),
      load('src/context/index.ts'),
      load('src/context/connector.ts'),
      load('src/context/raw.ts'),
      load('src/app/note-lists.ts'),
    ]);
    _mods = { ...lc, ...sc, ...ca, ...st, ...ci, ...cn, ...rw, ...nl };
  }
  return _mods;
}

async function makeRealEnv(initialFiles: Record<string, string>, excluded: string[] = ['Private']) {
  const { Finder, NotesConnector, diskLook, diskReader, diskStamp, withRaw, noteLists, memoryContext } = await mods();
  const root = mkdtempSync(path.join(os.tmpdir(), 'mem-96f1ee85-'));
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
  return { root, shelf, finder, notes, ctx, put, del, stop: () => { finder.stop?.(); } };
}

function makeMemoryEnv(hooks?: {
  onVaultWrite?: (p: string, t: string, orig: () => Promise<void>) => Promise<void>;
  onVaultTrash?: (p: string, w: 'system' | 'local', orig: () => Promise<void>) => Promise<void>;
  onPrivWrite?: (n: string, t: string, orig: () => Promise<void>) => Promise<void>;
}) {
  const notes = new Map<string, string>();
  const trashed = new Map<string, string>();
  const priv = new Map<string, string>();
  const vault = {
    read: async (p: string) => notes.get(p) ?? null,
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
// F1: MUST-FIX — busy-file lock on M1.path (from lost-IPC vault.write in
//     correction approve() or reapprove() repair) wedges FOREVER, blocks
//     forget(M1) & forgetQuestion().run(), AND usable()/stillUsable() KEEP
//     SENDING M1 TO AIs!
// =========================================================================
test('F1 [ATTACK]: lost-IPC vault.write wedges busy lock on M1.path forever, blocks forget(M1), and usable()/stillUsable() KEEP SENDING M1!', async () => {
  const { MemoryBook, IN_FLIGHT, forgetQuestion } = await mods();
  const env = await makeRealEnv({ 'Notes/Secret.md': 'Sam has a peanut allergy.' });
  try {
    let hangNextVaultWrite = false;
    const m = makeMemoryEnv({
      onVaultWrite: async (_p, _t, orig) => {
        if (hangNextVaultWrite) {
          hangNextVaultWrite = false;
          // Electron lost IPC reply (electron/electron#52964): promise never settles
          return new Promise<void>(() => {});
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const d = b.draft('Sam has a peanut allergy.', { kind: 'note', path: 'Notes/Secret.md', origin: 'marc' }, env.ctx, 'Sam has a peanut allergy.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    const uBefore = await b.usable(env.ctx);
    assert.equal(uBefore.memories.length, 1);

    // Correction approve() loses IPC reply on vault.write(M1.path) -> busy.add(M1.path) FOREVER
    const corr = b.correct(d.id, 'Sam has a severe peanut allergy.', env.ctx)!;
    hangNextVaultWrite = true;
    await assert.rejects(() => b.approve(corr.id, env.ctx), /write-failed/);

    // Direct forget() and UI forgetQuestion().run() BOTH fail and leave M1 active!
    // Changed by the stop-first rule: Forget stops the memory at once and no longer fails because a file is busy.
    const uiMsg = await forgetQuestion(b, d.id, 'Memory', 'local').run();
    assert.match(uiMsg, /stopped using this memory/);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(await b.forget(d.id, 'local'), null, 'already gone');

    // CRITICAL: usable() and stillUsable() STILL return M1 to be sent to AIs!
    const uAfter = await b.usable(env.ctx);
    const stillAfter = b.stillUsable(uBefore.memories, env.ctx, uBefore.prints);

    console.log('[F1]', {
      uiMsg,
      usableAfterBlockedForget: uAfter.memories.length,
      stillUsableAfterBlockedForget: stillAfter.memories.length,
      recPaused: b.records.file.memories[0]?.paused,
    });
    assert.equal(uAfter.memories.length, 0, 'HOLE F1: blocked forget() kept M1 being sent by usable()!');
    assert.equal(stillAfter.memories.length, 0, 'HOLE F1: blocked forget() kept M1 passing stillUsable()!');
  } finally { env.stop(); }
});

// =========================================================================
// F2: MUST-FIX — lost-IPC vault.trash during forget(M1) wedges busy lock on
//     M1.path FOREVER, blocks every retry of forget(M1), AND usable() +
//     stillUsable() KEEP SENDING M1 TO AIs!
// =========================================================================
test('F2 [ATTACK]: lost-IPC vault.trash during forget(M1) wedges busy lock forever AND usable()/stillUsable() KEEP SENDING M1!', async () => {
  const { MemoryBook, IN_FLIGHT } = await mods();
  const env = await makeRealEnv({ 'Notes/ForgetHang.md': 'Sam lives in Boston.' });
  try {
    let hangTrash = true;
    const m = makeMemoryEnv({
      onVaultTrash: async (_p, _w, orig) => {
        if (hangTrash) {
          hangTrash = false;
          return new Promise<void>(() => {});
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const d = b.draft('Sam lives in Boston.', { kind: 'note', path: 'Notes/ForgetHang.md', origin: 'marc' }, env.ctx, 'Sam lives in Boston.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    const uBefore = await b.usable(env.ctx);
    assert.equal(uBefore.memories.length, 1);

    // Marc clicks Forget -> vault.trash loses IPC reply -> times out -> busy.add(M1.path) FOREVER
    // Changed by the stop-first rule: Forget stops the memory at once and no longer fails because a file is busy.
    const fr = await b.forget(d.id, 'local');
    assert.equal(fr?.trashFailed, true, 'Marc is told the note was not trashed yet');
    assert.equal(await b.forget(d.id, 'local'), null, 'already gone');

    // CRITICAL: usable() and stillUsable() STILL send M1 after Marc pressed Forget!
    const uAfter = await b.usable(env.ctx);
    const stillAfter = b.stillUsable(uBefore.memories, env.ctx, uBefore.prints);

    console.log('[F2]', {
      usableAfterTimedOutForget: uAfter.memories.length,
      stillUsableAfterTimedOutForget: stillAfter.memories.length,
      recCount: b.records.file.memories.length,
    });
    assert.equal(uAfter.memories.length, 0, 'HOLE F2: timed-out forget() kept M1 being sent by usable()!');
    assert.equal(stillAfter.memories.length, 0, 'HOLE F2: timed-out forget() kept M1 passing stillUsable()!');
  } finally { env.stop(); }
});

// =========================================================================
// F3: Lost-IPC on memory-records.json (from unrelated M2) wedges
//     memory-records.json FOREVER until restart; verify forget(M1) fails closed
// =========================================================================
test('F3 [CHECK]: lost-IPC on memory-records.json wedges all future record writes until restart; forget(M1) still fails closed', async () => {
  const { MemoryBook, IN_FLIGHT } = await mods();
  const env = await makeRealEnv({
    'Notes/One.md': 'Fact one.',
    'Notes/Two.md': 'Fact two.',
    'Notes/Three.md': 'Fact three.',
  });
  try {
    let hangPrivWrite = false;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, _t, orig) => {
        if (n === 'memory-records.json' && hangPrivWrite) {
          hangPrivWrite = false;
          return new Promise<void>(() => {});
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const d1 = b.draft('Fact one.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, env.ctx, 'Fact one.');
    assert.equal((await b.approve(d1.id, env.ctx)).ok, true);

    // Unrelated M2 loses IPC on memory-records.json -> busy.add('memory-records.json') FOREVER
    const d2 = b.draft('Fact two.', { kind: 'note', path: 'Notes/Two.md', origin: 'marc' }, env.ctx, 'Fact two.');
    hangPrivWrite = true;
    await assert.rejects(() => b.approve(d2.id, env.ctx), /write-failed/);

    // forget(d1): note IS trashed & d1 removed in memory before records.save() throws IN_FLIGHT
    // Changed by the stop-first rule: Forget stops the memory at once and no longer fails because a file is busy.
    assert.ok(await b.forget(d1.id, 'local'));
    const uAfterForget = await b.usable(env.ctx);

    // After restart, d1 is NOT usable (note was trashed -> missing)
    const bRestart = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const uRestart = await bRestart.usable(env.ctx);

    // Unrelated M3 is wedged FOREVER until restart
    const d3 = b.draft('Fact three.', { kind: 'note', path: 'Notes/Three.md', origin: 'marc' }, env.ctx, 'Fact three.');
    const wedgeErr = await b.approve(d3.id, env.ctx).catch((e: Error) => e.message);

    console.log('[F3]', {
      usableAfterForget: uAfterForget.memories.length,
      usableAfterRestart: uRestart.memories.length,
      wedgedM3Error: wedgeErr === IN_FLIGHT ? 'IN_FLIGHT (wedged until restart)' : wedgeErr,
    });
    assert.equal(uAfterForget.memories.length, 0);
    assert.equal(uRestart.memories.length, 0);
    assert.equal(wedgeErr, IN_FLIGHT);
  } finally { env.stop(); }
});

// =========================================================================
// P1: MUST-FIX — keepAfterSourceChanged() and keepAfterSourceRemoved()
//     do NOT check m.pending and call records.change(), which unconditionally
//     deletes rec.pending and turns a FAILED/UNCONFIRMED approval into a
//     USABLE memory!
// =========================================================================
test('P1 [ATTACK]: keepAfterSourceChanged() and keepAfterSourceRemoved() clear pending:true on failed approvals and make them USABLE!', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({
    'Notes/PendA.md': 'Pending fact A.',
    'Notes/PendB.md': 'Pending fact B.',
  });
  try {
    let delayNextPrivWriteMs = 0;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, _t, orig) => {
        if (n === 'memory-records.json' && delayNextPrivWriteMs > 0) {
          const ms = delayNextPrivWriteMs;
          delayNextPrivWriteMs = 0;
          await new Promise(r => setTimeout(r, ms));
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });

    // Failed approval A: Save #1 times out (Marc told it FAILED), lands late as pending:true
    const dA = b.draft('Pending fact A.', { kind: 'note', path: 'Notes/PendA.md', origin: 'marc' }, env.ctx, 'Pending fact A.');
    delayNextPrivWriteMs = 80;
    await assert.rejects(() => b.approve(dA.id, env.ctx), /write-failed/);
    await new Promise(r => setTimeout(r, 110));

    // Restart: dA is unconfirmed (pending:true)
    const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const uBefore = await b2.usable(env.ctx);
    assert.equal(uBefore.memories.length, 0);
    assert.equal(uBefore.needsApproval[0]?.why, 'unconfirmed');

    // keepAfterSourceChanged() strips pending:true and makes failed approval usable!
    const keptA = await b2.keepAfterSourceChanged(dA.id, env.ctx);
    const uAfterA = await b2.usable(env.ctx);

    // Same for keepAfterSourceRemoved() on failed approval B!
    const dB = b2.draft('Pending fact B.', { kind: 'note', path: 'Notes/PendB.md', origin: 'marc' }, env.ctx, 'Pending fact B.');
    delayNextPrivWriteMs = 80;
    await assert.rejects(() => b2.approve(dB.id, env.ctx), /write-failed/);
    await new Promise(r => setTimeout(r, 110));
    const b3 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    env.del('Notes/PendB.md');
    env.notes.refresh();
    const keptB = await b3.keepAfterSourceRemoved(dB.id, env.ctx);
    const uAfterB = await b3.usable(env.ctx);

    console.log('[P1]', {
      keptA,
      uAfterAUsableIds: uAfterA.memories.map((x: { id: string }) => x.id),
      keptB,
      uAfterBUsableIds: uAfterB.memories.map((x: { id: string }) => x.id),
    });
    assert.equal(keptA, false, 'HOLE P1a: keepAfterSourceChanged() cleared pending:true on failed approval!');
    assert.equal(uAfterA.memories.some((x: { id: string }) => x.id === dA.id), false);
    assert.notEqual(keptB, 'kept', 'HOLE P1b: keepAfterSourceRemoved() cleared pending:true on failed approval!');
    assert.equal(uAfterB.memories.some((x: { id: string }) => x.id === dB.id), false);
  } finally { env.stop(); }
});

// =========================================================================
// P2: Crash between Save #1 (pending:true) and Save #2 (commit) across
//     approve(), reapprove(), keepAfterSourceRemoved(), keepAfterSourceChanged()
// =========================================================================
test('P2 [CHECK]: crash between Save #1 (pending:true) and Save #2 (commit) leaves record unconfirmed and NEVER usable after restart', async () => {
  const { MemoryBook, reapprovalList } = await mods();
  const env = await makeRealEnv({ 'Notes/Crash.md': 'Crash test fact.' });
  try {
    let crashOnSecondWrite = false;
    let writeNum = 0;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, _t, orig) => {
        if (n === 'memory-records.json' && crashOnSecondWrite) {
          writeNum++;
          if (writeNum === 2) throw new Error('simulated-crash-before-commit');
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Crash test fact.', { kind: 'note', path: 'Notes/Crash.md', origin: 'marc' }, env.ctx, 'Crash test fact.');
    crashOnSecondWrite = true; writeNum = 0;
    await assert.rejects(() => b.approve(d.id, env.ctx), /unconfirmed/);
    crashOnSecondWrite = false;

    const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const u = await b2.usable(env.ctx);
    assert.equal(u.memories.length, 0);
    assert.equal(u.needsApproval[0]?.why, 'unconfirmed');

    const rec = b2.records.file.memories[0];
    assert.equal(b2.stillUsable([{ id: rec.id, path: rec.path, text: 'Crash test fact.', record: rec }], env.ctx, new Map([[rec.id, 'any']])).memories.length, 0);

    // Crash between Save #1 and Save #2 on reapprove() too
    crashOnSecondWrite = true; writeNum = 0;
    await assert.rejects(() => b2.reapprove(d.id, 'Crash test fact.', env.ctx), /unconfirmed/);
    crashOnSecondWrite = false;
    const b3 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    assert.equal((await b3.usable(env.ctx)).memories.length, 0);
    assert.equal((await b3.usable(env.ctx)).needsApproval[0]?.why, 'unconfirmed');

    // Full re-approval via reapprovalList works and clears pending
    const rows = await reapprovalList(b3, env.ctx);
    assert.equal(rows.length, 1);
    assert.ok(rows[0].approve);
    assert.equal(rows[0].keep, null);
    assert.equal(await rows[0].approve!(), '');
    assert.equal((await b3.usable(env.ctx)).memories.length, 1);
    console.log('[P2] crash between Save #1 and Save #2: PASS (never usable until re-approved)');
  } finally { env.stop(); }
});

// =========================================================================
// P3: MUST-FIX — _sourceRemoved() fails to persist paused:true when
//     memory-records.json is busy (IN_FLIGHT), sets resave=true, and a
//     restart (which IN_FLIGHT explicitly recommends!) resurrects a
//     keptWithoutSource memory whose source was deleted & paused!
//     (Both via late unpause Save #2 AND via unrelated IN_FLIGHT!)
// =========================================================================
test('P3 [ATTACK]: sourceRemoved() blocked by IN_FLIGHT leaves paused:undefined on disk; restart resurrects paused keptWithoutSource memory!', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({
    'Notes/KeepGone.md': 'Sam drinks matcha.',
    'Notes/Other.md': 'Other note.',
  });
  try {
    let hangPrivWrite = false;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, _t, orig) => {
        if (n === 'memory-records.json' && hangPrivWrite) {
          hangPrivWrite = false;
          return new Promise<void>(() => {});
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const d1 = b.draft('Sam drinks matcha.', { kind: 'note', path: 'Notes/KeepGone.md', origin: 'marc' }, env.ctx, 'Sam drinks matcha.');
    assert.equal((await b.approve(d1.id, env.ctx)).ok, true);

    // Source removed -> Marc clicks Keep without source -> source later comes back (active + keptWithoutSource:true)
    env.del('Notes/KeepGone.md'); env.notes.refresh();
    await b.sourceRemoved('Notes/KeepGone.md');
    assert.equal(await b.keepAfterSourceRemoved(d1.id, env.ctx), 'kept');
    env.put('Notes/KeepGone.md', 'Sam drinks matcha.'); env.notes.refresh();
    assert.equal((await b.usable(env.ctx)).memories.length, 1);

    // Unrelated d2 loses IPC on memory-records.json -> busy lock wedged until restart!
    const d2 = b.draft('Other note.', { kind: 'note', path: 'Notes/Other.md', origin: 'marc' }, env.ctx, 'Other note.');
    hangPrivWrite = true;
    await assert.rejects(() => b.approve(d2.id, env.ctx), /write-failed/);

    // Now KeepGone.md is deleted again -> sourceRemoved() pauses d1 in memory, save fails with IN_FLIGHT -> resave=true
    env.del('Notes/KeepGone.md'); env.notes.refresh();
    await b.sourceRemoved('Notes/KeepGone.md');
    assert.equal(b.records.file.memories.find((r: { id: string }) => r.id === d1.id)?.paused, true, 'paused in memory');

    // Marc restarts Obsidian (as IN_FLIGHT error tells him to!) -> resave never ran -> disk has paused:undefined!
    const bRestart = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const uRestart = await bRestart.usable(env.ctx);

    console.log('[P3]', {
      diskPaused: JSON.parse(m.priv.get('memory-records.json')!).memories.find((r: { id: string }) => r.id === d1.id)?.paused,
      usableAfterRestart: uRestart.memories.length,
    });
    assert.equal(uRestart.memories.length, 0, 'HOLE P3: sourceRemoved() pause was lost on restart and resurrected keptWithoutSource memory!');
  } finally { env.stop(); }
});

// =========================================================================
// P4: Legacy records without a `pending` field
// =========================================================================
test('P4 [CHECK]: old records without a pending field stay usable, and corrections/keeps/forget work normally', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({ 'Notes/Legacy.md': 'Sam plays chess.' });
  try {
    const m = makeMemoryEnv();
    const b1 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b1.draft('Sam plays chess.', { kind: 'note', path: 'Notes/Legacy.md', origin: 'marc' }, env.ctx, 'Sam plays chess.');
    assert.equal((await b1.approve(d.id, env.ctx)).ok, true);

    const parsed = JSON.parse(m.priv.get('memory-records.json')!);
    delete parsed.memories[0].pending;
    assert.equal('pending' in parsed.memories[0], false);
    m.priv.set('memory-records.json', JSON.stringify(parsed));

    const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const u = await b2.usable(env.ctx);
    assert.equal(u.memories.length, 1);
    assert.equal(u.memories[0].text, 'Sam plays chess.');
    assert.equal(b2.stillUsable(u.memories, env.ctx, u.prints).memories.length, 1);
    console.log('[P4] legacy records without pending field: PASS');
  } finally { env.stop(); }
});

// =========================================================================
// Q1: Verify L1 (gate standing & openForUser closed; sourceIsBack STILL
//     missing limit() -> queue starvation) and L2 (edit during queued approve)
// =========================================================================
test('Q1 [CHECK]: L1 closed in gate() + L2 closed in edit(), but _sourceIsBack() still lacks limit() and starves queue!', async () => {
  const { MemoryBook } = await mods();
  let releaseBlocker!: () => void;
  let blockFirstRead = false;
  const m = makeMemoryEnv();
  const origRead = m.vault.read;
  m.vault.read = async (p: string) => {
    if (blockFirstRead) { blockFirstRead = false; await new Promise<void>(r => { releaseBlocker = r; }); }
    return origRead(p);
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck', fileLimitMs: 30 });
  const okCtx = {
    excluded: () => false, ownerNames: ['Marc'],
    standing: () => 'yes',
    openForUser: () => ({ text: 'Fact A.', print: 'p1' }),
    stillForUser: () => undefined,
    stillMissing: () => false,
  };
  const d = b.draft('Fact A.', { kind: 'note', path: 'Notes/A.md', origin: 'marc' }, okCtx, 'Fact A.');
  assert.equal((await b.approve(d.id, okCtx)).ok, true);

  // L2 check: edit() returns null while approve() is waiting in queue
  blockFirstRead = true;
  const uBlocker = b.usable(okCtx);
  await new Promise(r => setTimeout(r, 5));
  const d2 = b.draft('Original text.', { kind: 'typed', path: '', origin: 'marc' }, okCtx);
  const appP = b.approve(d2.id, okCtx);
  const editRes = b.edit(d2.id, 'Mutated text.', okCtx);
  releaseBlocker();
  await uBlocker;
  const appRes = await appP;
  assert.equal(editRes, null, 'L2: edit() blocked while approve() is queued');
  assert.equal(appRes.ok && appRes.memory.text, 'Original text.', 'L2: original wording saved');

  // L1 check in gate(): hung standing() and hung openForUser() both time out cleanly
  const u1 = await b.usable({ ...okCtx, standing: () => new Promise<never>(() => {}) });
  assert.equal(u1.memories.length, 1); // typed d2 usable, note d excluded
  assert.equal(u1.needsApproval[0]?.why, 'source-excluded');
  const u2 = await b.usable({ ...okCtx, openForUser: () => new Promise<never>(() => {}) });
  assert.equal(u2.memories.length, 1);
  assert.equal(u2.needsApproval[0]?.why, 'source-excluded');

  // L1 remaining gap: _sourceIsBack() does NOT wrap ctx.standing() in limit() -> starves queue!
  const sbRace = await Promise.race([
    b.sourceIsBack(d.id, { standing: () => new Promise<never>(() => {}) }).then(() => 'completed'),
    new Promise<string>(r => setTimeout(() => r('STARVED'), 180)),
  ]);
  console.log('[Q1]', { l2EditBlocked: editRes === null, l1GateStandingTimeout: true, l1GateOpenTimeout: true, sourceIsBackHungStanding: sbRace });
  assert.equal(sbRace, 'completed', 'L1 gap: _sourceIsBack() still does not wrap ctx.standing() in limit()!');
});

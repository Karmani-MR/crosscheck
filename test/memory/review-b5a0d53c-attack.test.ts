/**
 * Adversarial review attacks for shared memory commit b5a0d53c345205a6a78deb5e166cf55ece38c713.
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

async function makeRealEnv(initialFiles: Record<string, string>, opts: { excluded?: string[]; fileLimitMs?: number } = {}) {
  const m = await mods();
  const { Finder, NotesConnector, diskLook, diskReader, diskStamp, withRaw, noteLists, memoryContext, MemoryBook } = m;
  const root = mkdtempSync(path.join(os.tmpdir(), 'mem-b5a0d53c-'));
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

  const curExcluded = [...(opts.excluded ?? ['Private'])];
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

  const privMap = new Map<string, string>();
  const vaultMap = new Map<string, string>();
  const trashed: string[] = [];

  const vault = {
    read: async (p: string) => vaultMap.get(p) ?? null,
    write: async (p: string, t: string) => { vaultMap.set(p, t); },
    trash: async (p: string) => { vaultMap.delete(p); trashed.push(p); },
    list: async (f: string) => [...vaultMap.keys()].filter(k => k.startsWith(f + '/')),
  };
  const priv = {
    read: async (n: string) => privMap.get(n) ?? null,
    write: async (n: string, t: string) => { privMap.set(n, t); },
  };

  async function open(customPriv?: typeof priv, customVault?: typeof vault) {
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
    const book = await MemoryBook.open({
      vault: customVault ?? vault,
      priv: customPriv ?? priv,
      vaultPath: root,
      chatFolder: 'Crosscheck',
      fileLimitMs: opts.fileLimitMs ?? 80,
    });
    return { m, finder, notes, ctx, book };
  }

  return { root, privMap, vaultMap, trashed, vault, priv, put, del, open };
}

// ============================================================================
// T1a & T1b: keptWithoutSource NOT cleared on reapprove() or correction approve() when source returns!
// ============================================================================
test('T1a [ATTACK]: reapprove() after keptWithoutSource + source returns leaves keptWithoutSource:true -> later offline source deletion serves memory without asking!', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'I prefer trains over planes for short trips.' });
  const { notes, ctx, book } = await env.open();
  const d = book.draft('Prefers trains over planes.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, ctx, 'prefer trains over planes');
  assert.equal((await book.approve(d.id, ctx)).ok, true);

  // 1. Delete source -> pause -> Marc clicks Keep without source (keptWithoutSource: true).
  env.del('Notes/One.md');
  notes.refresh();
  await book.sourceRemoved('Notes/One.md');
  assert.equal(await book.keepAfterSourceRemoved(d.id, ctx), 'kept');
  assert.equal(book.records.file.memories[0]!.keptWithoutSource, true);

  // 2. Source comes BACK, AND memory note was edited outside Crosscheck -> needs re-approval.
  env.put('Notes/One.md', 'I prefer trains over planes for short trips.');
  notes.refresh();
  const recPath = book.records.file.memories[0]!.path;
  const origNote = env.vaultMap.get(recPath)!;
  env.vaultMap.set(recPath, origNote.replace('Prefers trains over planes.', 'Prefers trains over planes for regional trips.'));

  const u1 = await book.usable(ctx);
  assert.equal(u1.memories.length, 0);
  assert.equal(u1.needsApproval[0]?.why, 'changed');

  // 3. Marc approves the reapproval card while Notes/One.md IS BACK (!g.gone).
  const card = await book.reapprovalCard(d.id, ctx);
  assert.ok(card);
  const reapp = await book.reapprove(d.id, card.text, ctx);
  assert.equal(reapp.ok, true);

  const kwsAfterReapprove = book.records.file.memories[0]!.keptWithoutSource;

  // 4. Obsidian closes; Notes/One.md is deleted again; Obsidian restarts.
  env.del('Notes/One.md');
  const r2 = await env.open();
  const uAfterRestart = await r2.book.usable(r2.ctx);

  console.log('[T1a]', {
    kwsAfterReapprove,
    usableAfterOfflineDelete: uAfterRestart.memories.length,
    needsAfterOfflineDelete: uAfterRestart.needsApproval,
  });
  assert.equal(kwsAfterReapprove, undefined, 'reapprove() must clear keptWithoutSource when source is back');
  assert.equal(uAfterRestart.memories.length, 0, 'memory must pause when returned source is deleted again');
});

test('T1b [ATTACK]: correction approve() after keptWithoutSource + source returns leaves keptWithoutSource:true -> later offline source deletion serves memory without asking!', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'I prefer trains over planes for short trips.' });
  const { notes, ctx, book } = await env.open();
  const d = book.draft('Prefers trains over planes.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, ctx, 'prefer trains over planes');
  assert.equal((await book.approve(d.id, ctx)).ok, true);

  // 1. Delete source -> pause -> Marc clicks Keep without source.
  env.del('Notes/One.md');
  notes.refresh();
  await book.sourceRemoved('Notes/One.md');
  assert.equal(await book.keepAfterSourceRemoved(d.id, ctx), 'kept');

  // 2. Source returns; Marc corrects the memory wording (without usable() running in between).
  env.put('Notes/One.md', 'I prefer trains over planes for short trips.');
  notes.refresh();
  const corr = book.correct(d.id, 'Prefers regional trains over planes.', ctx);
  assert.ok(corr);
  const cr = await book.approve(corr.id, ctx);
  assert.equal(cr.ok, true);

  const kwsAfterCorr = book.records.file.memories[0]!.keptWithoutSource;

  // 3. Obsidian closes; Notes/One.md is deleted again; Obsidian restarts.
  env.del('Notes/One.md');
  const r2 = await env.open();
  const uAfterRestart = await r2.book.usable(r2.ctx);

  console.log('[T1b]', {
    kwsAfterCorr,
    usableAfterOfflineDelete: uAfterRestart.memories.length,
    needsAfterOfflineDelete: uAfterRestart.needsApproval,
  });
  assert.equal(kwsAfterCorr, undefined, 'correction approve() must clear keptWithoutSource when source is back');
  assert.equal(uAfterRestart.memories.length, 0, 'memory must pause when returned source is deleted again');
});

// ============================================================================
// T2: records.ts:90 undo rollback strips pending:true from unconfirmed memory!
// ============================================================================
test('T2 [ATTACK]: records.ts:90 undo rollback strips pending:true from unconfirmed memory when forget() interrupts reapprove() mid-Save #1!', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'Fact about bikes.' });
  let writeCount = 0;
  let blockSave1: (() => void) | null = null;
  let inSave1: (() => void) | null = null;
  const inSave1P = new Promise<void>(r => { inSave1 = r; });
  let failSave2Once = true;
  let mode: 'init' | 'reapprove' | 'normal' = 'init';

  const priv = {
    read: async (n: string) => env.privMap.get(n) ?? null,
    write: async (n: string, t: string) => {
      if (n === 'memory-records.json') {
        writeCount++;
        if (mode === 'init' && writeCount === 2 && failSave2Once) {
          failSave2Once = false;
          throw new Error('disk-err');
        }
        if (mode === 'reapprove') {
          mode = 'normal';
          env.privMap.set(n, t);
          inSave1?.();
          await new Promise<void>(r => { blockSave1 = r; });
          return;
        }
      }
      env.privMap.set(n, t);
    },
  };

  const { ctx, book } = await env.open(priv);
  const d = book.draft('Rides a gravel bike.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, ctx, 'Fact about bikes');
  await assert.rejects(() => book.approve(d.id, ctx), /unconfirmed/);

  const beforeDisk = JSON.parse(env.privMap.get('memory-records.json')!);
  assert.equal(beforeDisk.memories[0].pending, true);
  assert.equal((await book.usable(ctx)).memories.length, 0);

  // Marc starts reapprove() on the unconfirmed memory; during Save #1, Marc clicks Forget!
  mode = 'reapprove';
  const pReapp = book.reapprove(d.id, 'Rides a gravel bike.', ctx);
  await inSave1P;

  const pForget = book.forget(d.id, 'local');
  let diskRightAfterUndo: any = null;
  const origStop = book.records.stop.bind(book.records);
  book.records.stop = async (id: string) => {
    diskRightAfterUndo = JSON.parse(env.privMap.get('memory-records.json')!);
    return origStop(id);
  };
  blockSave1!();
  const [reappRes, forgetRes] = await Promise.all([pReapp, pForget]);

  const undoMem = diskRightAfterUndo?.memories?.[0];
  console.log('[T2]', {
    reappRes,
    forgetDone: !!forgetRes,
    undoMemPendingOnDiskBeforeForgetRan: undoMem?.pending,
  });
  assert.equal(reappRes.ok, false);
  assert.equal(undoMem?.pending, true, 'undo rollback of an unconfirmed memory must preserve pending:true on disk!');
});

// ============================================================================
// T3a: Read paths while forget(M1) is queued behind a slow op
// ============================================================================
test('T3a [CHECK]: all read paths while forget(M1) is queued behind a slow op', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'Fact one.' });
  const { m, ctx, book } = await env.open();
  const d = book.draft('Fact one.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, ctx, 'Fact one.');
  assert.equal((await book.approve(d.id, ctx)).ok, true);
  const u0 = await book.usable(ctx);
  assert.equal(u0.memories.length, 1);

  let releaseSlow!: () => void;
  let enteredSlow!: () => void;
  const enteredP = new Promise<void>(r => { enteredSlow = r; });
  const slowCtx = {
    ...ctx,
    openForUser: async (p: string) => {
      enteredSlow();
      await new Promise<void>(r => { releaseSlow = r; });
      return ctx.openForUser(p);
    },
  };

  const pUsable = book.usable(slowCtx);
  await enteredP;

  const pForget = book.forget(d.id, 'local');

  const still = book.stillUsable(u0.memories, ctx, u0.prints);
  const corrCard = m.correctMemory(book, ctx, d.id, 'Edited fact.');
  const prot = book.protectedPaths();

  releaseSlow();
  const [u1, fRes] = await Promise.all([pUsable, pForget]);

  let corrApproveRes: { problem: string } | null = null;
  if (typeof corrCard !== 'string') {
    corrApproveRes = await corrCard.approve();
  }
  const listAfter = await m.reapprovalList(book, ctx);
  const cardAfter = await book.reapprovalCard(d.id, ctx);
  const backAfter = await book.sourceIsBack(d.id, ctx);

  console.log('[T3a]', {
    stillLen: still.memories.length,
    usableLen: u1.memories.length,
    usableNeeds: u1.needsApproval,
    corrReturnedCardWhileQueued: typeof corrCard !== 'string',
    corrApproveProblem: corrApproveRes?.problem,
    prot,
    listAfterLen: listAfter.length,
    cardAfter,
    backAfter,
    forgetOk: !!fRes,
  });
  assert.equal(still.memories.length, 0);
  assert.equal(u1.memories.length, 0);
  assert.equal(u1.needsApproval.length, 0);
  if (corrApproveRes) assert.ok(corrApproveRes.problem.length > 0);
  assert.equal(listAfter.length, 0);
  assert.equal(cardAfter, null);
  assert.equal(backAfter, false);
});

// ============================================================================
// T3c: keepAfterSourceChanged() ignores 'undone' and returns true!
// ============================================================================
test('T3c [ATTACK]: keepAfterSourceChanged() returns true (UI reports success) even when undone by queued sourceRemoved()!', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'Original words here.' });
  let enteredSave1!: () => void;
  const enteredP = new Promise<void>(r => { enteredSave1 = r; });
  let releaseSave1!: () => void;
  let intercept = false;

  const priv = {
    read: async (n: string) => env.privMap.get(n) ?? null,
    write: async (n: string, t: string) => {
      env.privMap.set(n, t);
      if (n === 'memory-records.json' && intercept) {
        intercept = false;
        enteredSave1();
        await new Promise<void>(r => { releaseSave1 = r; });
      }
    },
  };
  const { m, notes, ctx, book } = await env.open(priv);
  const d = book.draft('Remembers original words.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, ctx, 'Original words here');
  assert.equal((await book.approve(d.id, ctx)).ok, true);

  env.put('Notes/One.md', 'Completely different words.');
  notes.refresh();
  const rows = await m.reapprovalList(book, ctx);
  assert.equal(rows.length, 1);
  assert.ok(rows[0]!.keep);

  intercept = true;
  const pKeep = rows[0]!.keep!();
  await enteredP;
  const pRem = book.sourceRemoved('Notes/One.md');
  releaseSave1();
  const [uiMsg, pausedIds] = await Promise.all([pKeep, pRem]);

  console.log('[T3c]', {
    uiMsg,
    pausedIds,
    anchorRestored: !!book.records.file.memories[0]?.anchor,
    pausedNow: book.records.file.memories[0]?.paused,
  });
  assert.equal(!!book.records.file.memories[0]?.anchor, true, 'anchor was restored by undo');
  assert.equal(book.records.file.memories[0]?.paused, true, 'memory is paused');
  assert.notEqual(uiMsg, '', 'keepAfterSourceChanged() must return false when undone, not report UI success');
});

// ============================================================================
// T4a & T4b & T4e: pausing set release timing & forget during initial approve Save #1
// ============================================================================
test('T4a [CHECK]: overlapping sourceRemoved(path) calls with keepAfterSourceRemoved queued in between', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'Fact alpha.' });
  let enteredSlow!: () => void;
  const enteredP = new Promise<void>(r => { enteredSlow = r; });
  let releaseSlow!: () => void;
  let holdNextSave = false;

  const priv = {
    read: async (n: string) => env.privMap.get(n) ?? null,
    write: async (n: string, t: string) => {
      env.privMap.set(n, t);
      if (n === 'memory-records.json' && holdNextSave) {
        holdNextSave = false;
        enteredSlow();
        await new Promise<void>(r => { releaseSlow = r; });
      }
    },
  };
  const { notes, ctx, book } = await env.open(priv);
  const d = book.draft('Fact alpha.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, ctx, 'Fact alpha.');
  assert.equal((await book.approve(d.id, ctx)).ok, true);
  const u0 = await book.usable(ctx);

  env.del('Notes/One.md');
  notes.refresh();

  holdNextSave = true;
  const pRem1 = book.sourceRemoved('Notes/One.md');
  await enteredP;
  const pKeep = book.keepAfterSourceRemoved(d.id, ctx);
  const pRem2 = book.sourceRemoved('Notes/One.md');

  assert.equal(book.stillUsable(u0.memories, ctx, u0.prints).memories.length, 0);

  releaseSlow();
  const [r1, kRes, r2] = await Promise.all([pRem1, pKeep, pRem2]);
  console.log('[T4a]', { r1, kRes, r2, paused: book.records.file.memories[0]?.paused, kws: book.records.file.memories[0]?.keptWithoutSource });
  assert.equal(kRes, 'missing');
  assert.equal(book.records.file.memories[0]?.paused, true);
  assert.equal(book.records.file.memories[0]?.keptWithoutSource, undefined);
});

test('T4b [CHECK]: sourceRemoved(path) firing during _usable() unpause Save #2 (commit)', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'Fact beta.' });
  let writeNum = 0;
  let enteredCommit!: () => void;
  const enteredP = new Promise<void>(r => { enteredCommit = r; });
  let releaseCommit!: () => void;
  let watchUnpause = false;

  const priv = {
    read: async (n: string) => env.privMap.get(n) ?? null,
    write: async (n: string, t: string) => {
      env.privMap.set(n, t);
      if (n === 'memory-records.json' && watchUnpause) {
        writeNum++;
        if (writeNum === 2) {
          watchUnpause = false;
          enteredCommit();
          await new Promise<void>(r => { releaseCommit = r; });
        }
      }
    },
  };
  const { notes, ctx, book } = await env.open(priv);
  const d = book.draft('Fact beta.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, ctx, 'Fact beta.');
  assert.equal((await book.approve(d.id, ctx)).ok, true);

  env.del('Notes/One.md');
  notes.refresh();
  await book.sourceRemoved('Notes/One.md');
  env.put('Notes/One.md', 'Fact beta.');
  notes.refresh();

  watchUnpause = true;
  const pUsable = book.usable(ctx);
  await enteredP;

  env.del('Notes/One.md');
  notes.refresh();
  const pRem = book.sourceRemoved('Notes/One.md');
  releaseCommit();

  const [uRes, remRes] = await Promise.all([pUsable, pRem]);
  console.log('[T4b]', {
    usableLen: uRes.memories.length,
    remRes,
    pausedAfter: book.records.file.memories[0]?.paused,
    diskPaused: JSON.parse(env.privMap.get('memory-records.json')!).memories[0]?.paused,
  });
  assert.equal(uRes.memories.length, 0);
  assert.equal(book.records.file.memories[0]?.paused, true);
  assert.equal(JSON.parse(env.privMap.get('memory-records.json')!).memories[0]?.paused, true);
});

test('T4e [PROBE]: forget(d_new.id) called during initial approve(d_new) Save #1 — check orphaned vault note', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'Fact gamma.' });
  let enteredSave1!: () => void;
  const enteredP = new Promise<void>(r => { enteredSave1 = r; });
  let releaseSave1!: () => void;
  let intercept = true;

  const priv = {
    read: async (n: string) => env.privMap.get(n) ?? null,
    write: async (n: string, t: string) => {
      env.privMap.set(n, t);
      if (n === 'memory-records.json' && intercept) {
        intercept = false;
        enteredSave1();
        await new Promise<void>(r => { releaseSave1 = r; });
      }
    },
  };
  const { ctx, book } = await env.open(priv);
  const d = book.draft('Fact gamma.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, ctx, 'Fact gamma.');
  const pApp = book.approve(d.id, ctx);
  await enteredP;
  const pForget = book.forget(d.id, 'local');
  releaseSave1();
  const [appRes, forgetRes] = await Promise.all([pApp, pForget]);
  const uAfter = await book.usable(ctx);

  console.log('[T4e]', {
    appRes,
    forgetRes,
    vaultFilesLeft: [...env.vaultMap.keys()],
    usableMems: uAfter.memories.length,
    usableNeeds: uAfter.needsApproval,
  });
  assert.equal(appRes.ok, false);
  assert.equal(uAfter.memories.length, 0);
});

// ============================================================================
// T4c: sourceRemoved() when records.save() fails — after pausing is released,
//      rec.paused === true must STILL hold in RAM for stillUsable() and usable()
// ============================================================================
test('T4c [CHECK]: after sourceRemoved() finishes with failing records.save(), pausing release still keeps memory paused', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'Marc runs a bakery in Lyon.' });
  let failRecordsWrite = false;
  const priv = {
    read: async (n: string) => env.privMap.get(n) ?? null,
    write: async (n: string, t: string) => {
      if (n === 'memory-records.json' && failRecordsWrite) throw new Error('disk-full');
      env.privMap.set(n, t);
    },
  };
  const { book, ctx } = await env.open(priv);

  const d = book.draft('Marc runs a bakery in Lyon.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, ctx, 'Marc runs a bakery in Lyon.');
  assert.equal((await book.approve(d.id, ctx)).ok, true);
  const u1 = await book.usable(ctx);
  assert.equal(u1.memories.length, 1);

  failRecordsWrite = true;
  env.del('Notes/One.md');
  await book.sourceRemoved('Notes/One.md');
  // pausing has now been released (.finally() ran), and records.save() failed.
  const still = book.stillUsable(u1.memories, ctx, u1.prints);
  const u2 = await book.usable(ctx);
  console.log('[T4c]', { stillLen: still.memories.length, u2Len: u2.memories.length, pausedInRam: book.records.file.memories[0]?.paused });
  assert.equal(still.memories.length, 0);
  assert.equal(u2.memories.length, 0);
  assert.equal(book.records.file.memories[0]?.paused, true);
});

// ============================================================================
// T5a: same-session restore(oldDraft) after forget(d.id) must be refused
// ============================================================================
test('T5a [CHECK]: same-session book.restore(oldDraft) + approve() after forget(d.id) is refused by halted', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'Marc prefers dark roast.' });
  const { book, ctx } = await env.open();

  const d = book.draft('Marc prefers dark roast.', { kind: 'typed', path: '', origin: 'marc' }, ctx);
  assert.equal((await book.approve(d.id, ctx)).ok, true);
  assert.ok(await book.forget(d.id, 'local'));

  book.restore(d);
  const r = await book.approve(d.id, ctx);
  console.log('[T5a]', r);
  assert.equal(r.ok, false);
  assert.equal((await book.usable(ctx)).memories.length, 0);
});

// ============================================================================
// T5c: Same ID re-created across restart via restore() + approve()
// ============================================================================
test('T5c [PROBE]: after restart, book.restore(oldDraftWithStoppedId) + book.approve() — halted is empty so stopped ID is re-approved!', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'Fact delta.' });
  const r1 = await env.open();
  const d = r1.book.draft('Fact delta.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, r1.ctx, 'Fact delta.');
  assert.equal((await r1.book.approve(d.id, r1.ctx)).ok, true);
  await r1.book.forget(d.id, 'local');
  assert.deepEqual(JSON.parse(env.privMap.get('memory-stopped.json')!), [d.id]);

  const r2 = await env.open();
  r2.book.restore(d);
  const app2 = await r2.book.approve(d.id, r2.ctx);
  const u2 = await r2.book.usable(r2.ctx);

  const r3 = await env.open();
  const u3 = await r3.book.usable(r3.ctx);

  console.log('[T5c]', {
    app2Ok: app2.ok,
    usableInSession2: u2.memories.length,
    usableInSession3: u3.memories.length,
  });
  assert.equal(app2.ok, false, 'approve() should refuse an ID already in memory-stopped.json across restarts');
});

// ============================================================================
// T6a-c & T6e: memory-stopped.json unreadable at write time & simultaneous merge race
// ============================================================================
test('T6a-c [CHECK]: memory-stopped.json corrupt / malformed / EACCES at write time is NEVER overwritten and fails closed on restart', async () => {
  for (const mode of ['corrupt-json', 'wrong-shape-obj', 'wrong-shape-num', 'read-throws'] as const) {
    const env = await makeRealEnv({ 'Notes/One.md': 'Fact epsilon.' });
    let stoppedWrites = 0;
    let triggerBad = false;
    const priv = {
      read: async (n: string) => {
        if (n === 'memory-stopped.json' && triggerBad) {
          if (mode === 'corrupt-json') return '{not valid json';
          if (mode === 'wrong-shape-obj') return '{"a":1}';
          if (mode === 'wrong-shape-num') return '[123]';
          if (mode === 'read-throws') throw new Error('EACCES');
        }
        return env.privMap.get(n) ?? null;
      },
      write: async (n: string, t: string) => {
        if (n === 'memory-stopped.json') stoppedWrites++;
        env.privMap.set(n, t);
      },
    };
    const { ctx, book } = await env.open(priv);
    const d = book.draft('Fact epsilon.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, ctx, 'Fact epsilon.');
    assert.equal((await book.approve(d.id, ctx)).ok, true);

    if (mode !== 'read-throws') {
      env.privMap.set('memory-stopped.json', mode === 'corrupt-json' ? '{not valid json' : mode === 'wrong-shape-obj' ? '{"a":1}' : '[123]');
    }
    triggerBad = true;
    const fRes = await book.forget(d.id, 'local');

    assert.equal(stoppedWrites, 0, `${mode}: must NEVER overwrite unreadable memory-stopped.json`);
    assert.equal((await book.usable(ctx)).memories.length, 0);

    if (mode !== 'read-throws') {
      const r2 = await env.open();
      assert.equal(r2.book.records.broken, true, `${mode}: restart must fail closed`);
      assert.equal((await r2.book.usable(r2.ctx)).memories.length, 0);
    }
    console.log(`[T6 ${mode}]`, { stoppedWrites, unsaved: fRes?.unsaved, trashFailed: fRes?.trashFailed });
  }
});

test('T6e [PROBE]: simultaneous interleaved merge race on memory-stopped.json between two writers (TOCTOU)', async () => {
  const env = await makeRealEnv({ 'Notes/One.md': 'Fact one.', 'Notes/Two.md': 'Fact two.' });
  const r0 = await env.open();
  const d1 = r0.book.draft('Fact one.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, r0.ctx, 'Fact one.');
  const d2 = r0.book.draft('Fact two.', { kind: 'note', path: 'Notes/Two.md', origin: 'marc' }, r0.ctx, 'Fact two.');
  assert.equal((await r0.book.approve(d1.id, r0.ctx)).ok, true);
  assert.equal((await r0.book.approve(d2.id, r0.ctx)).ok, true);

  let reads = 0;
  let releaseReads!: () => void;
  const bothRead = new Promise<void>(r => { releaseReads = r; });

  const makeRacyPriv = () => ({
    read: async (n: string) => {
      const val = env.privMap.get(n) ?? null;
      if (n === 'memory-stopped.json') {
        reads++;
        if (reads === 2) releaseReads();
        await bothRead;
      }
      return val;
    },
    write: async (n: string, t: string) => {
      if (n === 'memory-records.json') throw new Error('records-locked');
      env.privMap.set(n, t);
    },
  });
  const failingTrashVault = {
    ...env.vault,
    trash: async () => { throw new Error('trash-locked'); },
  };

  const wA = await env.open(env.priv, failingTrashVault);
  const wB = await env.open(env.priv, failingTrashVault);
  (wA.book.records as any).io = makeRacyPriv();
  (wB.book.records as any).io = makeRacyPriv();

  await Promise.all([wA.book.forget(d1.id, 'local'), wB.book.forget(d2.id, 'local')]);

  const stoppedDisk = JSON.parse(env.privMap.get('memory-stopped.json')!);
  const rAfter = await env.open();
  const uAfter = await rAfter.book.usable(rAfter.ctx);

  console.log('[T6e]', {
    d1: d1.id,
    d2: d2.id,
    stoppedDisk,
    resurrectedIds: uAfter.memories.map((x: any) => x.id),
  });
  assert.ok(Array.isArray(stoppedDisk));
});

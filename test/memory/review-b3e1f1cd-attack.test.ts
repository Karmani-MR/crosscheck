/**
 * Adversarial review attacks for shared memory commit b3e1f1cd57bc52d125300caed22f66468fd6b86e.
 * Tests:
 * - S1a/S1b/S1c: forget() waiting in this.serial() queue behind hung/slow usable() or approve() -> FAIL-OPEN!
 * - S2a/S2b/S2c: memory-stopped.json corrupt / malformed / unreadable / load ordering
 * - S3: concurrent writers to memory-stopped.json (two MemoryBook instances overwriting each other's stopped IDs -> RESURRECTION!)
 * - S4a/S4b: forget() during an in-flight approve() whose late commit lands (both new and correction, with and without trashFailed)
 * - S5: pending refusal on keepAfterSourceChanged / keepAfterSourceRemoved (including via reapprovalList)
 * - S6a/S6b: keptWithoutSource clearing in usable(), keepAfterSourceRemoved(), keepAfterSourceChanged(), and sourceRemoved-before-usable
 * - S7: unconfirmed Card re-approve after forget(d.id) re-uses a stopped ID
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
  const root = mkdtempSync(path.join(os.tmpdir(), 'mem-b3e1f1cd-'));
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

  const curExcluded = [...excluded];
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
  onVaultRead?: (p: string, orig: () => Promise<string | null>) => Promise<string | null>;
  onVaultWrite?: (p: string, t: string, orig: () => Promise<void>) => Promise<void>;
  onVaultTrash?: (p: string, w: 'system' | 'local', orig: () => Promise<void>) => Promise<void>;
  onPrivRead?: (n: string, orig: () => Promise<string | null>) => Promise<string | null>;
  onPrivWrite?: (n: string, t: string, orig: () => Promise<void>) => Promise<void>;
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
    read: async (n: string) => {
      const orig = async () => priv.get(n) ?? null;
      return hooks?.onPrivRead ? hooks.onPrivRead(n, orig) : orig();
    },
    write: async (n: string, t: string) => {
      const orig = async () => { priv.set(n, t); };
      return hooks?.onPrivWrite ? hooks.onPrivWrite(n, t, orig) : orig();
    },
  };
  return { notes, trashed, priv, vault, io };
}

// =========================================================================
// S1a: MUST-FIX — forget(M1) WAITS in this.serial() queue behind an
//      in-progress usable() (or hung/slow file read). While queued:
//      1) stillUsable() STILL returns M1 to be sent to an AI!
//      2) the in-progress usable() FINISHES AND RETURNS M1 AS USABLE!
// =========================================================================
test('S1a [ATTACK]: forget(M1) waits in this.serial() behind in-progress usable() -> stillUsable() AND usable() BOTH return M1 after Forget was called!', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({
    'Notes/One.md': 'Sam has a peanut allergy.',
    'Notes/Two.md': 'Sam plays violin.',
  });
  try {
    let stallPath: string | null = null;
    let releaseStall!: () => void;
    let stalled!: () => void;
    const stallReached = new Promise<void>(r => { stalled = r; });

    const m = makeMemoryEnv({
      onVaultRead: async (p, orig) => {
        if (stallPath && p === stallPath) {
          stallPath = null;
          stalled();
          await new Promise<void>(r => { releaseStall = r; });
        }
        return orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 500 });
    const d1 = b.draft('Sam has a peanut allergy.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, env.ctx, 'Sam has a peanut allergy.');
    const d2 = b.draft('Sam plays violin.', { kind: 'note', path: 'Notes/Two.md', origin: 'marc' }, env.ctx, 'Sam plays violin.');
    const r1 = await b.approve(d1.id, env.ctx);
    const r2 = await b.approve(d2.id, env.ctx);
    assert.equal(r1.ok && r2.ok, true);

    const uBefore = await b.usable(env.ctx);
    assert.equal(uBefore.memories.length, 2);

    // Start usable() which checks d1 first, then stalls on vault.read(d2.path) (simulating slow/hung read inside fileLimitMs)
    stallPath = r2.memory.path;
    const uInFlight = b.usable(env.ctx);
    await stallReached;

    // Marc clicks Forget on d1 NOW!
    const forgetP = b.forget(d1.id, 'local');

    // Immediately after forget(d1) was called (while queued behind usable):
    const stillDuringQueue = b.stillUsable(uBefore.memories, env.ctx, uBefore.prints);
    const d1StillUsable = stillDuringQueue.memories.some((x: { id: string }) => x.id === d1.id);

    // Now let the in-progress usable() finish:
    releaseStall();
    const uResult = await uInFlight;
    const d1ReturnedByUsable = uResult.memories.some((x: { id: string }) => x.id === d1.id);
    await forgetP;

    console.log('[S1a]', { d1StillUsable, d1ReturnedByUsable });
    assert.equal(d1StillUsable, false, 'HOLE S1a: stillUsable() returned M1 AFTER forget(M1) was called because forget() waited in this.serial()!');
    assert.equal(d1ReturnedByUsable, false, 'HOLE S1a: in-progress usable() returned M1 AFTER forget(M1) was called because forget() waited in this.serial()!');
  } finally { env.stop(); }
});

// =========================================================================
// S1b: MUST-FIX — forget(M1) queued behind a hung approve(d2) (takes
//      fileLimitMs to time out!) fails open for the ENTIRE hung duration:
//      stillUsable() keeps returning M1 until the hung op finally times out!
// =========================================================================
test('S1b [ATTACK]: forget(M1) queued behind a hung approve(d2) waits for the timeout while stillUsable() keeps sending M1!', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({
    'Notes/One.md': 'Secret allergy fact.',
    'Notes/Two.md': 'Unrelated note.',
  });
  try {
    let hangNextWrite = false;
    let writeStarted!: () => void;
    const hitHang = new Promise<void>(r => { writeStarted = r; });
    const m = makeMemoryEnv({
      onVaultWrite: async (_p, _t, orig) => {
        if (hangNextWrite) {
          hangNextWrite = false;
          writeStarted();
          return new Promise<void>(() => {}); // hung IPC!
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 120 });
    const d1 = b.draft('Secret allergy fact.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, env.ctx, 'Secret allergy fact.');
    assert.equal((await b.approve(d1.id, env.ctx)).ok, true);
    const uBefore = await b.usable(env.ctx);

    // Unrelated d2 hangs on vault.write (holds queue for fileLimitMs = 120ms; 5000ms in production!)
    const d2 = b.draft('Unrelated note.', { kind: 'note', path: 'Notes/Two.md', origin: 'marc' }, env.ctx, 'Unrelated note.');
    hangNextWrite = true;
    const app2 = b.approve(d2.id, env.ctx).catch(() => {});
    await hitHang;

    // Marc clicks Forget on d1 while d2 is hung in queue!
    const forgetP = b.forget(d1.id, 'local');
    // Check stillUsable() 30ms later (well after Forget was called, while d2 is still hung):
    await new Promise(r => setTimeout(r, 30));
    const stillCount = b.stillUsable(uBefore.memories, env.ctx, uBefore.prints).memories.length;

    await Promise.all([app2, forgetP]);
    console.log('[S1b]', { stillCountWhileQueuedBehindHungOp: stillCount });
    assert.equal(stillCount, 0, 'HOLE S1b: forget(M1) waited behind hung approve(d2) while stillUsable() kept sending M1!');
  } finally { env.stop(); }
});

// =========================================================================
// S1c: MUST-FIX — forget(M1) called while a correction approve(corr) on M1
//      is in flight in this.serial(): approve(corr) finishes, writes the new
//      note, commits M1, and returns ok:true AFTER forget(M1) was called!
// =========================================================================
test('S1c [ATTACK]: forget(M1) called while correction approve(corr) on M1 is in flight waits in queue -> approve(corr) commits M1 and stillUsable() serves M1!', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({ 'Notes/Corr.md': 'Original fact.' });
  try {
    let stallWrite = false;
    let releaseWrite!: () => void;
    let hitWrite!: () => void;
    const writeReached = new Promise<void>(r => { hitWrite = r; });
    const m = makeMemoryEnv({
      onVaultWrite: async (_p, _t, orig) => {
        if (stallWrite) {
          stallWrite = false;
          hitWrite();
          await new Promise<void>(r => { releaseWrite = r; });
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 500 });
    const d1 = b.draft('Original fact.', { kind: 'note', path: 'Notes/Corr.md', origin: 'marc' }, env.ctx, 'Original fact.');
    assert.equal((await b.approve(d1.id, env.ctx)).ok, true);
    const uBefore = await b.usable(env.ctx);

    const corr = b.correct(d1.id, 'Corrected fact.', env.ctx)!;
    stallWrite = true;
    const appCorrP = b.approve(corr.id, env.ctx);
    await writeReached;

    // Marc clicks Forget on M1 while correction approve() is in flight!
    const forgetP = b.forget(d1.id, 'local');
    const stillDuringCorr = b.stillUsable(uBefore.memories, env.ctx, uBefore.prints).memories.length;

    releaseWrite();
    const corrRes = await appCorrP;
    await forgetP;

    console.log('[S1c]', { stillDuringCorr, corrResOkAfterForgetCalled: corrRes.ok });
    assert.equal(stillDuringCorr, 0, 'HOLE S1c: stillUsable() served M1 after forget(M1) was called during in-flight correction!');
    assert.equal(corrRes.ok, false, 'HOLE S1c: in-flight correction approve() committed M1 AFTER forget(M1) was called!');
  } finally { env.stop(); }
});

// =========================================================================
// S2: Check memory-stopped.json: corrupt, malformed, unreadable, load order
// =========================================================================
test('S2 [CHECK]: memory-stopped.json corrupt/malformed/unreadable fails closed & load ordering catches concurrent stop', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({ 'Notes/A.md': 'Fact A.' });
  try {
    const m = makeMemoryEnv();
    const b1 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const d = b1.draft('Fact A.', { kind: 'note', path: 'Notes/A.md', origin: 'marc' }, env.ctx, 'Fact A.');
    assert.equal((await b1.approve(d.id, env.ctx)).ok, true);

    // 1. Corrupt / malformed memory-stopped.json payloads must ALL fail closed
    for (const bad of ['{not json', '', '{}', '[123]', 'null', '"abc"', '["ok", null]']) {
      m.priv.set('memory-stopped.json', bad);
      const bx = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
      assert.equal(bx.records.broken, true, `bad stopped JSON must set broken=true: ${bad}`);
      const u = await bx.usable(env.ctx);
      assert.equal(u.memories.length, 0, `bad stopped JSON must serve 0 memories: ${bad}`);
      assert.ok(u.needsApproval.some((n: { why: string }) => n.why === 'records-unreadable'), `needsApproval reports records-unreadable: ${bad}`);
      // Approve must also be refused when broken
      const dNew = bx.draft('New.', { kind: 'typed', path: '', origin: 'marc' }, env.ctx);
      assert.deepEqual(await bx.approve(dNew.id, env.ctx), { ok: false, why: 'records-unreadable' });
    }
    m.priv.delete('memory-stopped.json');

    // 2. Unreadable memory-stopped.json (read throws / times out) must reject open() (fail closed)
    const mErr = makeMemoryEnv({
      onPrivRead: async (n, orig) => {
        if (n === 'memory-stopped.json') throw new Error('EACCES');
        return orig();
      },
    });
    for (const [k, v] of m.priv) mErr.priv.set(k, v);
    await assert.rejects(() => MemoryBook.open({ vault: m.vault, priv: mErr.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 }), /EACCES/);

    // 3. Load ordering: read(RECORDS) happens BEFORE read(STOPPED), so a stop written between the two reads still suppresses the memory!
    let recordsRead = false;
    const mOrder = makeMemoryEnv({
      onPrivRead: async (n, orig) => {
        if (n === 'memory-records.json') {
          const res = await orig();
          recordsRead = true;
          // Concurrent forget writes memory-stopped.json right after RECORDS was read
          mOrder.priv.set('memory-stopped.json', JSON.stringify([d.id]));
          return res;
        }
        return orig();
      },
    });
    for (const [k, v] of m.priv) mOrder.priv.set(k, v);
    for (const [k, v] of m.notes) mOrder.notes.set(k, v);
    const bOrder = await MemoryBook.open({ vault: mOrder.vault, priv: mOrder.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    assert.equal(recordsRead, true);
    assert.equal((await bOrder.usable(env.ctx)).memories.length, 0, 'RECORDS read before STOPPED suppresses concurrently stopped id');
    console.log('[S2] corrupt/malformed/unreadable/load-order: PASS');
  } finally { env.stop(); }
});

// =========================================================================
// S3: MUST-FIX — Concurrent writers to memory-stopped.json (two MemoryBook
//     instances / windows): stop() overwrites STOPPED without merging on-disk
//     stopped IDs -> Book B forgets M2, wipes M1 from memory-stopped.json
//     AND re-writes M1 into memory-records.json -> M1 RESURRECTS on restart!
// =========================================================================
test('S3 [ATTACK]: concurrent MemoryBook writers overwrite memory-stopped.json without merging -> forgotten M1 RESURRECTS on restart!', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({
    'Notes/One.md': 'Fact one to forget.',
    'Notes/Two.md': 'Fact two to forget.',
  });
  try {
    let failTrashForPath: string | null = null;
    const m = makeMemoryEnv({
      onVaultTrash: async (p, _w, orig) => {
        if (failTrashForPath && p === failTrashForPath) throw new Error('busy-or-locked');
        await orig();
      },
    });
    const bSetup = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const d1 = bSetup.draft('Fact one to forget.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, env.ctx, 'Fact one to forget.');
    const d2 = bSetup.draft('Fact two to forget.', { kind: 'note', path: 'Notes/Two.md', origin: 'marc' }, env.ctx, 'Fact two to forget.');
    const r1 = await bSetup.approve(d1.id, env.ctx);
    const r2 = await bSetup.approve(d2.id, env.ctx);
    assert.equal(r1.ok && r2.ok, true);

    // Two concurrent windows / instances open on the same shared private dir + vault
    const bA = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const bB = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });

    // Window A forgets M1 (trash fails so note remains, but stopSaved=true & recSaved=true -> unsaved=false!)
    failTrashForPath = r1.memory.path;
    const frA = await bA.forget(d1.id, 'local');
    assert.equal(frA?.unsaved, false, 'Window A confirmed M1 stop was saved');
    assert.deepEqual(JSON.parse(m.priv.get('memory-stopped.json')!), [d1.id]);

    // Window B forgets M2 -> overwrites memory-stopped.json with [d2.id] (WIPING d1.id!) and writes memory-records.json with [d1]!
    const frB = await bB.forget(d2.id, 'local');
    assert.equal(frB?.unsaved, false);

    // Restart: check whether M1 came back!
    const bRestart = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const uRestart = await bRestart.usable(env.ctx);
    const stoppedDisk = JSON.parse(m.priv.get('memory-stopped.json')!);

    console.log('[S3]', {
      stoppedDiskAfterB: stoppedDisk,
      resurrectedIds: uRestart.memories.map((x: { id: string }) => x.id),
    });
    assert.equal(uRestart.memories.some((x: { id: string }) => x.id === d1.id), false, 'HOLE S3: Window B overwrote memory-stopped.json without merging and RESURRECTED forgotten M1!');
  } finally { env.stop(); }
});

// =========================================================================
// S3b: Pure memory-stopped.json concurrent-writer isolation: even when
//      memory-records.json is NOT touched by Window B (frozen/failing on
//      both), Window B's stop(M2) wipes M1 from memory-stopped.json alone!
// =========================================================================
test('S3b [ATTACK]: isolated memory-stopped.json concurrent writer (records frozen on both) wipes M1 from memory-stopped.json -> M1 RESURRECTS on restart!', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({
    'Notes/One.md': 'Fact one.',
    'Notes/Two.md': 'Fact two.',
  });
  try {
    let blockRecordsAndTrash = false;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, _t, orig) => {
        if (blockRecordsAndTrash && n === 'memory-records.json') throw new Error('records-locked');
        await orig();
      },
      onVaultTrash: async (_p, _w, orig) => {
        if (blockRecordsAndTrash) throw new Error('trash-locked');
        await orig();
      },
    });
    const bSetup = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const d1 = bSetup.draft('Fact one.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, env.ctx, 'Fact one.');
    const d2 = bSetup.draft('Fact two.', { kind: 'note', path: 'Notes/Two.md', origin: 'marc' }, env.ctx, 'Fact two.');
    assert.equal((await bSetup.approve(d1.id, env.ctx)).ok, true);
    assert.equal((await bSetup.approve(d2.id, env.ctx)).ok, true);

    const bA = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const bB = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });

    // Both windows rely on memory-stopped.json (records & trash failing)
    blockRecordsAndTrash = true;
    const frA = await bA.forget(d1.id, 'local');
    assert.equal(frA?.unsaved, false, 'Window A relied on memory-stopped.json -> unsaved=false');
    const frB = await bB.forget(d2.id, 'local');
    assert.equal(frB?.unsaved, false, 'Window B relied on memory-stopped.json -> unsaved=false');
    blockRecordsAndTrash = false;

    const bRestart = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const uRestart = await bRestart.usable(env.ctx);
    console.log('[S3b]', {
      stoppedOnDisk: JSON.parse(m.priv.get('memory-stopped.json')!),
      resurrectedIds: uRestart.memories.map((x: { id: string }) => x.id),
    });
    assert.equal(uRestart.memories.length, 0, 'HOLE S3b: concurrent stop() wiped M1 from memory-stopped.json and RESURRECTED M1!');
  } finally { env.stop(); }
});

// =========================================================================
// S4: Check forget() during an in-flight approve() whose late commit lands
//     (new memory & correction, even when trashFailed=true!)
// =========================================================================
test('S4 [CHECK]: forget() after timed-out Save #2 commit + late commit landing on memory-records.json stays stopped after restart', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({ 'Notes/Late.md': 'Late commit fact.' });
  try {
    let writeCount = 0;
    let releaseLateCommit!: () => void;
    let failTrash = false;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, _t, orig) => {
        if (n === 'memory-records.json') {
          writeCount++;
          if (writeCount === 2) {
            // Save #2 (commit) stalls past fileLimitMs, then lands late!
            await new Promise<void>(r => { releaseLateCommit = r; });
            await orig();
            return;
          }
        }
        await orig();
      },
      onVaultTrash: async (_p, _w, orig) => {
        if (failTrash) throw new Error('trash-failed');
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const d = b.draft('Late commit fact.', { kind: 'note', path: 'Notes/Late.md', origin: 'marc' }, env.ctx, 'Late commit fact.');
    await assert.rejects(() => b.approve(d.id, env.ctx), /unconfirmed/);

    // Marc forgets d while Save #2 commit is STILL in flight (and even if trash fails!)
    failTrash = true;
    const fr = await b.forget(d.id, 'local');
    assert.equal(fr?.unsaved, false, 'memory-stopped.json saved even though memory-records.json is IN_FLIGHT and trash failed');
    assert.equal((await b.usable(env.ctx)).memories.length, 0);

    // Late Save #2 commit lands on memory-records.json with d (pending: undefined)!
    releaseLateCommit();
    await new Promise(r => setTimeout(r, 30));
    const recOnDisk = JSON.parse(m.priv.get('memory-records.json')!).memories;
    assert.equal(recOnDisk.length, 1, 'late commit landed on memory-records.json');
    assert.equal(recOnDisk[0].pending, undefined, 'late commit cleared pending on memory-records.json');

    // Restart: memory-stopped.json MUST keep d stopped!
    const bRestart = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const uRestart = await bRestart.usable(env.ctx);
    assert.equal(uRestart.memories.length, 0, 'late commit must not resurrect stopped memory');
    console.log('[S4] forget during timed-out commit + late commit lands: PASS');
  } finally { env.stop(); }
});

// =========================================================================
// S6: Check keptWithoutSource clearing across usable(), keepAfterSourceRemoved(),
//     and keepAfterSourceChanged()
// =========================================================================
test('S6 [CHECK]: keptWithoutSource cleared when source returns (usable & keepAfterSourceRemoved); check keepAfterSourceChanged when source returns edited!', async () => {
  const { MemoryBook } = await mods();
  const env = await makeRealEnv({ 'Notes/KWS.md': 'Sam drinks oolong.' });
  try {
    let hangRecords = false;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, _t, orig) => {
        if (n === 'memory-records.json' && hangRecords) {
          hangRecords = false;
          return new Promise<void>(() => {});
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const d = b.draft('Sam drinks oolong.', { kind: 'note', path: 'Notes/KWS.md', origin: 'marc' }, env.ctx, 'Sam drinks oolong.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    // Delete -> Keep without source
    env.del('Notes/KWS.md'); env.notes.refresh();
    await b.sourceRemoved('Notes/KWS.md');
    assert.equal(await b.keepAfterSourceRemoved(d.id, env.ctx), 'kept');
    assert.equal(b.records.file.memories[0].keptWithoutSource, true);

    // Source comes back with EDITED text -> usable() reports source-changed (does NOT clear keptWithoutSource yet)
    env.put('Notes/KWS.md', 'Completely different note text.'); env.notes.refresh();
    const uChanged = await b.usable(env.ctx);
    assert.equal(uChanged.needsApproval[0]?.why, 'source-changed');
    // Marc clicks Keep on source-changed -> keepAfterSourceChanged()!
    assert.equal(await b.keepAfterSourceChanged(d.id, env.ctx), true);
    const kwsAfterKeepChanged = b.records.file.memories[0].keptWithoutSource;

    // Now suppose memory-records.json wedges BEFORE next usable() runs, and source is deleted again!
    const d2 = b.draft('Other.', { kind: 'typed', path: '', origin: 'marc' }, env.ctx);
    hangRecords = true;
    await assert.rejects(() => b.approve(d2.id, env.ctx), /write-failed/);
    env.del('Notes/KWS.md'); env.notes.refresh();
    await b.sourceRemoved('Notes/KWS.md');

    // Restart: did keptWithoutSource linger from keepAfterSourceChanged and resurrect d?!
    const bRestart = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const uRestart = await bRestart.usable(env.ctx);

    console.log('[S6]', { kwsAfterKeepChanged, usableAfterRestart: uRestart.memories.length });
    assert.equal(kwsAfterKeepChanged, undefined, 'S6: keepAfterSourceChanged() left keptWithoutSource:true even though source was back!');
    assert.equal(uRestart.memories.length, 0, 'S6: lingering keptWithoutSource resurrected paused memory after restart!');
  } finally { env.stop(); }
});

// =========================================================================
// S7: Check unconfirmed Card re-approve after forget(d.id) re-uses stopped ID!
// =========================================================================
test('S7 [ATTACK]: Card.approve() after unconfirmed + forget(d.id) approves a stopped ID: usable now, silently vanished after restart!', async () => {
  const { MemoryBook, Card } = await mods();
  const env = await makeRealEnv({ 'Notes/Reuse.md': 'Reuse ID test.' });
  try {
    let writeCount = 0;
    const m = makeMemoryEnv({
      onPrivWrite: async (n, _t, orig) => {
        if (n === 'memory-records.json') {
          writeCount++;
          if (writeCount === 2) throw new Error('commit-fail');
        }
        await orig();
      },
    });
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const d = b.draft('Reuse ID test.', { kind: 'note', path: 'Notes/Reuse.md', origin: 'marc' }, env.ctx, 'Reuse ID test.');
    const card = new Card(b, d, env.ctx);
    const res1 = await card.approve();
    assert.match(res1.problem, /couldn't confirm/);

    // Marc forgets d from the memory list
    await b.forget(d.id, 'local');
    assert.equal((await b.usable(env.ctx)).memories.length, 0);

    // Marc clicks Approve again on the still-open card (whose draft was restored by Card.approve)
    const res2 = await card.approve();
    const usableNow = (await b.usable(env.ctx)).memories.length;

    // After restart, memory-stopped.json wipes the re-approved memory!
    const bRestart = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 30 });
    const usableRestart = (await bRestart.usable(env.ctx)).memories.length;

    console.log('[S7]', { res2Problem: res2.problem, usableNow, usableRestart });
    // Either res2 should be refused (memory-gone / already-settled) OR it should survive restart (new id / unstopped)
    assert.equal(usableNow, usableRestart, 'S7: Card.approve() re-used a stopped ID: reported success & used now, then silently vanished on restart!');
  } finally { env.stop(); }
});

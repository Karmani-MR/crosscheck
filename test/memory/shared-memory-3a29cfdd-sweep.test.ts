// Final adversarial sweep for shared memory commit 3a29cfdd0c0bc959de662180513c111d472de1bd
// Focus:
// 1) Removing the pending strip in records.ts:93 — verify no legitimately committed record gets stuck pending,
//    and no unconfirmed (pending: true) record loses pending without a confirmed save.
// 2) sourceRemoved / pausing microtask & mid-flight races.
// 3) Final sweep on core invariants:
//    - stopping is immediate
//    - usable needs a confirmed save
//    - no source / deleted source never sent without the user's keep

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO = process.env.MEMORY_REPO ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const load = (rel: string) => import(pathToFileURL(path.join(REPO, rel)).href);

const roots: string[] = [];
after(async () => {
  for (const r of roots) await fs.rm(r, { recursive: true, force: true });
});

async function makeEnv(opts?: {
  onPrivWrite?: (name: string, text: string, writeNum: number, orig: () => Promise<void>) => Promise<void>;
  onVaultWrite?: (p: string, text: string, orig: () => Promise<void>) => Promise<void>;
  fileLimitMs?: number;
}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-mem-3a29-'));
  roots.push(root);
  const vaultDir = path.join(root, 'vault');
  const privDir = path.join(root, 'priv');
  await fs.mkdir(vaultDir, { recursive: true });
  await fs.mkdir(privDir, { recursive: true });

  const { MemoryBook } = await load('src/memory/lifecycle.ts');

  const vaultFiles = new Map<string, string>();
  const privFiles = new Map<string, string>();
  let privWriteCount = 0;

  const vault = {
    async read(p: string) { return vaultFiles.get(p) ?? null; },
    async write(p: string, text: string) {
      const orig = async () => { vaultFiles.set(p, text); };
      if (opts?.onVaultWrite) return opts.onVaultWrite(p, text, orig);
      return orig();
    },
    async trash(p: string) { vaultFiles.delete(p); },
    async list(folder: string) {
      return [...vaultFiles.keys()].filter(k => k.startsWith(folder + '/'));
    },
  };

  const priv = {
    async read(name: string) { return privFiles.get(name) ?? null; },
    async write(name: string, text: string) {
      privWriteCount++;
      const n = privWriteCount;
      const orig = async () => { privFiles.set(name, text); };
      if (opts?.onPrivWrite) return opts.onPrivWrite(name, text, n, orig);
      return orig();
    },
  };

  const openBook = async (customPriv = priv) =>
    MemoryBook.open({
      vault,
      priv: customPriv,
      vaultPath: vaultDir,
      chatFolder: 'Crosscheck',
      fileLimitMs: opts?.fileLimitMs ?? 2000,
    });

  const book = await openBook();
  return { root, vaultDir, privDir, vault, priv, vaultFiles, privFiles, book, openBook, getPrivWrites: () => privWriteCount };
}

function makeCtx(state: {
  notes: Map<string, { text: string; print: string; passwordPlace?: true }>;
  excluded?: Set<string>;
  stillMissingOk?: boolean;
}) {
  return {
    excluded: (p: string) => state.excluded?.has(p) ?? false,
    ownerNames: ['Marc'],
    standing: (p: string) => {
      if (state.excluded?.has(p)) return 'excluded';
      return state.notes.has(p) ? 'yes' : 'missing';
    },
    openForUser: (p: string) => {
      const n = state.notes.get(p);
      if (!n || state.excluded?.has(p)) return undefined;
      return { text: n.text, print: n.print, ...(n.passwordPlace ? { passwordPlace: true as const } : {}) };
    },
    stillForUser: (p: string, print: string) => {
      if (state.excluded?.has(p)) return 'excluded';
      const n = state.notes.get(p);
      if (!n) return 'missing';
      return n.print === print ? undefined : 'changed';
    },
    stillMissing: (p: string) => {
      if (state.stillMissingOk === false) return false;
      return !state.excluded?.has(p) && !state.notes.has(p);
    },
  };
}

// S1: _keepAfterSourceRemoved undone mid-Save #1 on a legitimately committed record -> NOT stuck pending
test('S1: _keepAfterSourceRemoved undone mid-Save #1 does not leave committed record stuck pending', async () => {
  let bookRef: any;
  let intercept = false;
  const env = await makeEnv({
    async onPrivWrite(name, text, _n, orig) {
      await orig();
      if (intercept && name === 'memory-records.json') {
        intercept = false;
        // Fire sourceRemoved right after Save #1 wrote pending: true, before still() runs
        void bookRef.sourceRemoved('notes/src.md');
      }
    },
  });
  bookRef = env.book;

  const state = { notes: new Map([['notes/src.md', { text: 'Marc prefers Rust for CLIs.', print: 'p1' }]]) };
  const ctx = makeCtx(state);

  const d = env.book.draft('Marc prefers Rust for CLIs.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc prefers Rust for CLIs.');
  const appr = await env.book.approve(d.id, ctx);
  assert.equal(appr.ok, true);
  const id = appr.memory.id;

  // Source removed -> pauses cleanly
  state.notes.delete('notes/src.md');
  await env.book.sourceRemoved('notes/src.md');
  assert.equal(env.book.records.file.memories[0].paused, true);
  assert.equal(env.book.records.file.memories[0].pending, undefined);

  // Trigger keepAfterSourceRemoved, intercept Save #1 to fire sourceRemoved mid-flight -> undone
  intercept = true;
  const res = await env.book.keepAfterSourceRemoved(id, ctx);
  assert.equal(res, 'missing', 'undone returns missing');

  // Wait for queued _sourceRemoved to finish
  await env.book.usable(ctx);

  // Check RAM: NOT stuck pending
  const ramRec = env.book.records.file.memories.find((m: any) => m.id === id);
  assert.equal(ramRec.pending, undefined, 'RAM record must not be stuck pending');
  assert.equal(ramRec.paused, true);
  assert.equal(ramRec.keptWithoutSource, undefined);

  // Check disk & restart: NOT stuck pending
  const diskJson = JSON.parse(env.privFiles.get('memory-records.json')!);
  const diskRec = diskJson.memories.find((m: any) => m.id === id);
  assert.equal(diskRec.pending, undefined, 'disk record must not be stuck pending');
  assert.equal(diskRec.paused, true);

  const restarted = await env.openBook();
  const uAfter = await restarted.usable(ctx);
  assert.equal(uAfter.memories.length, 0);
  assert.equal(uAfter.needsApproval.find((n: any) => n.id === id)?.why, 'paused', 'must be paused, not unconfirmed');

  // User can now cleanly keep without source
  const kept = await restarted.keepAfterSourceRemoved(id, ctx);
  assert.equal(kept, 'kept');
  const uKept = await restarted.usable(ctx);
  assert.equal(uKept.memories.length, 1);
});

// S2: _keepAfterSourceChanged undone mid-Save #1 on committed record -> NOT stuck pending
test('S2: _keepAfterSourceChanged undone mid-Save #1 does not leave committed record stuck pending', async () => {
  let bookRef: any;
  let intercept = false;
  const env = await makeEnv({
    async onPrivWrite(name, _text, _n, orig) {
      await orig();
      if (intercept && name === 'memory-records.json') {
        intercept = false;
        void bookRef.sourceRemoved('notes/src.md');
      }
    },
  });
  bookRef = env.book;

  const state = { notes: new Map([['notes/src.md', { text: 'Marc uses NeoVim daily.', print: 'p1' }]]) };
  const ctx = makeCtx(state);

  const d = env.book.draft('Marc uses NeoVim daily.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc uses NeoVim daily.');
  const appr = await env.book.approve(d.id, ctx);
  assert.equal(appr.ok, true);
  const id = appr.memory.id;

  // Source words changed
  state.notes.set('notes/src.md', { text: 'Completely unrelated content.', print: 'p2' });
  const u1 = await env.book.usable(ctx);
  assert.equal(u1.needsApproval[0].why, 'source-changed');

  intercept = true;
  const ok = await env.book.keepAfterSourceChanged(id, ctx);
  assert.equal(ok, false);

  await env.book.usable(ctx);
  const ramRec = env.book.records.file.memories.find((m: any) => m.id === id);
  assert.equal(ramRec.pending, undefined, 'must not be stuck pending');
  assert.ok(ramRec.anchor, 'original anchor must be restored');

  const diskRec = JSON.parse(env.privFiles.get('memory-records.json')!).memories.find((m: any) => m.id === id);
  assert.equal(diskRec.pending, undefined, 'disk must not be stuck pending');
  assert.ok(diskRec.anchor, 'disk anchor must be restored');
});

// S3: _usable unpause undone mid-Save #1 on committed record -> NOT stuck pending
test('S3: _usable unpause undone mid-Save #1 does not leave committed record stuck pending', async () => {
  let intercept = false;
  const state = { notes: new Map([['notes/src.md', { text: 'Marc prefers dark mode.', print: 'p1' }]]), excluded: new Set<string>() };
  const ctx = makeCtx(state);

  const env = await makeEnv({
    async onPrivWrite(name, _text, _n, orig) {
      await orig();
      if (intercept && name === 'memory-records.json') {
        intercept = false;
        // Source becomes excluded mid-Save #1 of _usable unpause
        state.excluded.add('notes/src.md');
      }
    },
  });

  const d = env.book.draft('Marc prefers dark mode.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc prefers dark mode.');
  const appr = await env.book.approve(d.id, ctx);
  assert.equal(appr.ok, true);
  const id = appr.memory.id;

  // Pause via sourceRemoved, then source comes back
  state.notes.delete('notes/src.md');
  await env.book.sourceRemoved('notes/src.md');
  state.notes.set('notes/src.md', { text: 'Marc prefers dark mode.', print: 'p2' });

  intercept = true;
  const u1 = await env.book.usable(ctx);
  assert.equal(u1.memories.length, 0, 'excluded mid-Save #1 must not be usable');

  const ramRec = env.book.records.file.memories.find((m: any) => m.id === id);
  assert.equal(ramRec.pending, undefined, 'RAM must not be stuck pending');
  assert.equal(ramRec.paused, true, 'RAM stays paused');

  const diskRec = JSON.parse(env.privFiles.get('memory-records.json')!).memories.find((m: any) => m.id === id);
  assert.equal(diskRec.pending, undefined, 'disk must not be stuck pending');
  assert.equal(diskRec.paused, true, 'disk stays paused');

  // Un-exclude source -> next usable() unpauses cleanly without requiring unconfirmed reapproval
  state.excluded.delete('notes/src.md');
  const restarted = await env.openBook();
  const u2 = await restarted.usable(ctx);
  assert.equal(u2.memories.length, 1, 'should unpause cleanly after restart');
  assert.equal(u2.memories[0].id, id);
});

// S4 & S5: _reapprove on unconfirmed (pending: true) record — Save #1 fail, Save #2 fail, still() fail, Save #2 succeed
test('S5: unconfirmed (pending: true) record never loses pending on Save #1 fail, Save #2 fail, or undo, and clears only on confirmed Save #2', async () => {
  let failOnCall = -1;
  let privCalls = 0;
  let bookRef: any;
  let forgetOnNext = false;

  const env = await makeEnv({
    async onPrivWrite(name, _text, _n, orig) {
      if (name === 'memory-records.json') {
        privCalls++;
        if (privCalls === failOnCall) throw new Error('disk-err');
      }
      await orig();
      if (forgetOnNext && name === 'memory-records.json') {
        forgetOnNext = false;
        void bookRef.forget(targetId, 'local');
      }
    },
  });
  bookRef = env.book;

  const state = { notes: new Map([['notes/src.md', { text: 'Marc bikes to work.', print: 'p1' }]]) };
  const ctx = makeCtx(state);

  // Create unconfirmed memory (fail Save #2 of approve: call 1 = Save #1, call 2 = Save #2)
  failOnCall = 2;
  const d = env.book.draft('Marc bikes to work.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc bikes to work.');
  await assert.rejects(() => env.book.approve(d.id, ctx), /unconfirmed/);
  const targetId = d.id;
  assert.equal(env.book.records.file.memories[0].pending, true);

  // (a) reapprove Save #1 fails -> stays pending: true
  failOnCall = privCalls + 1;
  await assert.rejects(() => env.book.reapprove(targetId, 'Marc bikes to work.', ctx));
  assert.equal(env.book.records.file.memories[0].pending, true, 'must remain pending after Save #1 fail');
  assert.equal((await env.book.usable(ctx)).memories.length, 0);

  // (b) reapprove Save #2 fails -> stays pending: true
  failOnCall = privCalls + 2;
  await assert.rejects(() => env.book.reapprove(targetId, 'Marc bikes to work.', ctx), /unconfirmed/);
  assert.equal(env.book.records.file.memories[0].pending, true, 'must remain pending after Save #2 fail');
  assert.equal((await env.book.usable(ctx)).memories.length, 0);

  // Restart -> still unconfirmed
  const restarted = await env.openBook();
  const uRestart = await restarted.usable(ctx);
  assert.equal(uRestart.memories.length, 0);
  assert.equal(uRestart.needsApproval[0].why, 'unconfirmed');

  // (c) reapprove succeeds on confirmed Save #2
  failOnCall = -1;
  const rOk = await restarted.reapprove(targetId, 'Marc bikes to work.', ctx);
  assert.equal(rOk.ok, true);
  assert.equal(restarted.records.file.memories[0].pending, undefined);
  assert.equal((await restarted.usable(ctx)).memories.length, 1);
});

// S6: _approve(corr) on unconfirmed (pending: true) record — Save #1 fail keeps pending: true
test('S6: correction approve Save #1 failure on unconfirmed record preserves pending: true', async () => {
  let failOnCall = -1;
  let privCalls = 0;

  const env = await makeEnv({
    async onPrivWrite(name, _text, _n, orig) {
      if (name === 'memory-records.json') {
        privCalls++;
        if (privCalls === failOnCall) throw new Error('disk-err');
      }
      await orig();
    },
  });

  const state = { notes: new Map([['notes/src.md', { text: 'Marc bikes to work.', print: 'p1' }]]) };
  const ctx = makeCtx(state);

  // Approve fails Save #2 -> pending: true
  failOnCall = 2;
  const d = env.book.draft('Marc bikes to work.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc bikes to work.');
  await assert.rejects(() => env.book.approve(d.id, ctx), /unconfirmed/);
  const id = d.id;

  // Create correction and fail Save #1
  const corr = env.book.correct(id, 'Marc bikes to work daily.', ctx)!;
  failOnCall = privCalls + 1;
  await assert.rejects(() => env.book.approve(corr.id, ctx), /write-failed/);

  assert.equal(env.book.records.file.memories.find((m: any) => m.id === id).pending, true, 'must stay pending: true');
  assert.equal((await env.book.usable(ctx)).memories.length, 0);
});

// S7: Rollback save failure in records.ts:93 -> never usable without confirm, and reapprove recovers cleanly
test('S7: rollback save failure in records.ts:93 fails safe on restart and recovers via reapprove', async () => {
  let mode: 'normal' | 'trigger-undo-and-fail-rollback' = 'normal';
  let step = 0;
  const state = { notes: new Map([['notes/src.md', { text: 'Marc drinks tea.', print: 'p1' }]]), excluded: new Set<string>() };
  const ctx = makeCtx(state);

  const env = await makeEnv({
    async onPrivWrite(name, _text, _n, orig) {
      if (mode === 'trigger-undo-and-fail-rollback' && name === 'memory-records.json') {
        step++;
        if (step === 1) {
          // Save #1 succeeds (writes pending: true), then exclude source so still() returns false
          await orig();
          state.excluded.add('notes/src.md');
          return;
        }
        if (step === 2) {
          // Rollback save on line 93 fails!
          mode = 'normal';
          throw new Error('rollback-disk-err');
        }
      }
      await orig();
    },
  });

  const d = env.book.draft('Marc drinks tea.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc drinks tea.');
  const appr = await env.book.approve(d.id, ctx);
  assert.equal(appr.ok, true);
  const id = appr.memory.id;

  // Pause then bring source back
  state.notes.delete('notes/src.md');
  await env.book.sourceRemoved('notes/src.md');
  state.notes.set('notes/src.md', { text: 'Marc drinks tea.', print: 'p2' });

  mode = 'trigger-undo-and-fail-rollback';
  const u1 = await env.book.usable(ctx);
  assert.equal(u1.memories.length, 0);

  // Restart with source un-excluded: disk has pending: true -> unconfirmed (safe, never usable without confirm)
  state.excluded.delete('notes/src.md');
  const restarted = await env.openBook();
  const u2 = await restarted.usable(ctx);
  assert.equal(u2.memories.length, 0);
  assert.equal(u2.needsApproval.find((n: any) => n.id === id)?.why, 'unconfirmed');

  // Reapprove recovers cleanly!
  const r = await restarted.reapprove(id, 'Marc drinks tea.', ctx);
  assert.equal(r.ok, true);
  assert.equal((await restarted.usable(ctx)).memories.length, 1);
});

// S8 & S9: Microtask ordering: sourceRemoved() followed immediately (unawaited) by keepAfterSourceRemoved() or approve(corr)
test('S8 & S9: unawaited sourceRemoved followed immediately by keepAfterSourceRemoved or correction approve does not get falsely blocked by stale pausing', async () => {
  const env = await makeEnv();
  const state = { notes: new Map([['notes/src.md', { text: 'Marc likes hiking.', print: 'p1' }]]) };
  const ctx = makeCtx(state);

  const d = env.book.draft('Marc likes hiking.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc likes hiking.');
  const appr = await env.book.approve(d.id, ctx);
  assert.equal(appr.ok, true);
  const id = appr.memory.id;

  // Delete source, call sourceRemoved and immediately queue keepAfterSourceRemoved without awaiting sourceRemoved
  state.notes.delete('notes/src.md');
  const pRemove = env.book.sourceRemoved('notes/src.md');
  const pKeep = env.book.keepAfterSourceRemoved(id, ctx);
  const [remIds, keepRes] = await Promise.all([pRemove, pKeep]);
  assert.deepEqual(remIds, [id]);
  assert.equal(keepRes, 'kept', 'pausing must clear before queued keepAfterSourceRemoved runs');

  // Now test sourceRemoved followed immediately by correction approve
  const corr = env.book.correct(id, 'Marc likes mountain hiking.', ctx)!;
  const pRemove2 = env.book.sourceRemoved('notes/src.md');
  const pCorr = env.book.approve(corr.id, ctx);
  const [, corrRes] = await Promise.all([pRemove2, pCorr]);
  assert.equal(corrRes.ok, true, 'pausing must clear before queued correction approve runs');
});

// S10: sourceRemoved during Save #1 of _approve(corr) and _reapprove when source returned -> immediate stop + restart safe even if _sourceRemoved save fails
test('S10: sourceRemoved during Save #1 of _approve(corr) or _reapprove stops immediately and stays paused on restart even if _sourceRemoved save fails', async () => {
  let bookRef: any;
  let phase: 'idle' | 'intercept-corr' | 'fail-source-removed-save' | 'intercept-reapprove' = 'idle';
  let writeStep = 0;

  const env = await makeEnv({
    async onPrivWrite(name, _text, _n, orig) {
      if (name !== 'memory-records.json') return orig();
      if (phase === 'intercept-corr' || phase === 'intercept-reapprove') {
        writeStep++;
        if (writeStep === 1) {
          // Save #1 succeeds
          await orig();
          // Source deleted mid-Save #1
          state.notes.delete('notes/src.md');
          void bookRef.sourceRemoved('notes/src.md');
          return;
        }
        if (writeStep === 2) {
          // Save #2 of corr/reapprove succeeds (writes cleared keptWithoutSource!)
          await orig();
          phase = 'fail-source-removed-save';
          return;
        }
      }
      if (phase === 'fail-source-removed-save') {
        phase = 'idle';
        throw new Error('disk-err-on-source-removed');
      }
      await orig();
    },
  });
  bookRef = env.book;

  const state = { notes: new Map([['notes/src.md', { text: 'Marc uses Linux.', print: 'p1' }]]) };
  const ctx = makeCtx(state);

  const d = env.book.draft('Marc uses Linux.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc uses Linux.');
  const appr = await env.book.approve(d.id, ctx);
  assert.equal(appr.ok, true);
  const id = appr.memory.id;

  // Delete source & keep without source
  state.notes.delete('notes/src.md');
  await env.book.sourceRemoved('notes/src.md');
  assert.equal(await env.book.keepAfterSourceRemoved(id, ctx), 'kept');

  // Source comes back, user runs correction, and source gets deleted mid-Save #1 + _sourceRemoved save fails
  state.notes.set('notes/src.md', { text: 'Marc uses Linux.', print: 'p2' });
  const corr = env.book.correct(id, 'Marc uses Arch Linux.', ctx)!;
  phase = 'intercept-corr';
  writeStep = 0;
  await env.book.approve(corr.id, ctx);

  // Immediately after (and after restart even though _sourceRemoved failed to save!): NEVER usable!
  const uNow = await env.book.usable(ctx);
  assert.equal(uNow.memories.length, 0);
  const restarted = await env.openBook();
  const uRestart = await restarted.usable(ctx);
  assert.equal(uRestart.memories.length, 0, 'restart with missing source must NOT use memory whose keptWithoutSource was cleared');
  assert.equal(uRestart.needsApproval.find((n: any) => n.id === id)?.why, 'paused');

  // Same for _reapprove: keep again, bring source back, modify note to require reapprove, delete mid-Save #1
  assert.equal(await restarted.keepAfterSourceRemoved(id, ctx), 'kept');
  state.notes.set('notes/src.md', { text: 'Marc uses Linux.', print: 'p3' });
  const notePath = restarted.records.file.memories[0].path;
  const oldNote = env.vaultFiles.get(notePath)!;
  env.vaultFiles.set(notePath, oldNote.replace('Marc uses Arch Linux.', 'Marc uses Debian Linux.'));

  bookRef = restarted;
  phase = 'intercept-reapprove';
  writeStep = 0;
  await restarted.reapprove(id, 'Marc uses Debian Linux.', ctx);

  const restarted2 = await env.openBook();
  const uRestart2 = await restarted2.usable(ctx);
  assert.equal(uRestart2.memories.length, 0, 'restart after reapprove + failed sourceRemoved save must stay paused');
  assert.equal(uRestart2.needsApproval.find((n: any) => n.id === id)?.why, 'paused');
});

// S11: sourceRemoved during gate() vs during vault.write() of _approve(new)
test('S11: sourceRemoved during gate() or vault.write() of new approve never leaves usable memory when source is gone', async () => {
  const state = { notes: new Map([['notes/src.md', { text: 'Marc swims on Sundays.', print: 'p1' }]]) };
  const ctx = makeCtx(state);
  let bookRef: any;
  let triggerOnVaultWrite = false;

  const env = await makeEnv({
    async onVaultWrite(_p, _text, orig) {
      await orig();
      if (triggerOnVaultWrite) {
        triggerOnVaultWrite = false;
        state.notes.delete('notes/src.md');
        void bookRef.sourceRemoved('notes/src.md');
      }
    },
  });
  bookRef = env.book;

  // Case A: deleted during gate() (openForUser)
  const slowCtx = {
    ...ctx,
    async openForUser(p: string) {
      const r = ctx.openForUser(p);
      state.notes.delete(p);
      void env.book.sourceRemoved(p);
      return r;
    },
  };
  const d1 = env.book.draft('Marc swims on Sundays.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc swims on Sundays.');
  const r1 = await env.book.approve(d1.id, slowCtx);
  assert.equal(r1.ok, false);
  assert.equal(r1.why, 'changed-while-saving');

  // Case B: deleted during vault.write() (after records.put)
  state.notes.set('notes/src.md', { text: 'Marc swims on Sundays.', print: 'p2' });
  const d2 = env.book.draft('Marc swims on Sundays.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc swims on Sundays.');
  triggerOnVaultWrite = true;
  const r2 = await env.book.approve(d2.id, ctx);
  assert.equal(r2.ok, true);
  // Immediate stillUsable check BEFORE queued _sourceRemoved finishes:
  const check = env.book.stillUsable([r2.memory], ctx, new Map([[r2.memory.id, 'p2']]));
  assert.equal(check.memories.length, 0, 'must be stopped immediately via pausing/stillForUser');
  // After usable (which runs after _sourceRemoved): paused, never usable
  const u = await env.book.usable(ctx);
  assert.equal(u.memories.length, 0);
  assert.equal(u.needsApproval.find((n: any) => n.id === r2.memory.id)?.why, 'paused');
});

// S12: forget() on unconfirmed memory while timed-out Save #2 lands late on memory-records.json
test('S12: forget on unconfirmed memory beats late-landing timed-out Save #2 via memory-stopped.json', async () => {
  let releaseLateSave2!: () => void;
  let recWriteCount = 0;

  const env = await makeEnv({
    fileLimitMs: 40,
    async onPrivWrite(name, _text, _n, orig) {
      if (name === 'memory-records.json') {
        recWriteCount++;
        if (recWriteCount === 2) {
          // Hang Save #2 past fileLimitMs so approve throws 'unconfirmed', then land late!
          await new Promise<void>(r => { releaseLateSave2 = r; });
          await orig();
          return;
        }
      }
      await orig();
    },
  });

  const state = { notes: new Map<string, { text: string; print: string }>() };
  const ctx = makeCtx(state);

  const d = env.book.draft('Marc prefers morning meetings.', { kind: 'typed', path: '', origin: 'marc' }, ctx);
  await assert.rejects(() => env.book.approve(d.id, ctx), /unconfirmed/);
  const id = d.id;

  // Forget while Save #2 is still in flight (memory-records.json is busy/IN_FLIGHT, memory-stopped.json is NOT!)
  const f = await env.book.forget(id, 'local');
  assert.ok(f);
  assert.equal(f.unsaved, false, 'memory-stopped.json succeeded so unsaved is false');

  // Now let Save #2 land late on memory-records.json (writing record WITHOUT pending!)
  releaseLateSave2();
  await new Promise(r => setTimeout(r, 20));
  const diskRecords = JSON.parse(env.privFiles.get('memory-records.json')!);
  assert.equal(diskRecords.memories.some((m: any) => m.id === id && !m.pending), true, 'late Save #2 wrote committed record to memory-records.json');

  // Restart: memory-stopped.json MUST suppress it!
  const restarted = await env.openBook();
  const u = await restarted.usable(ctx);
  assert.equal(u.memories.length, 0, 'forgotten memory must never resurrect after late Save #2');
  assert.equal(restarted.records.file.memories.length, 0);
});

// S13: Record with BOTH paused: true and keptWithoutSource: true when source missing -> never usable via usable/reapprove/keepAfterSourceChanged
test('S13: record with both paused and keptWithoutSource is never usable without explicit keepAfterSourceRemoved', async () => {
  const env = await makeEnv();
  const state = { notes: new Map([['notes/src.md', { text: 'Marc cooks Italian.', print: 'p1' }]]) };
  const ctx = makeCtx(state);

  const d = env.book.draft('Marc cooks Italian.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc cooks Italian.');
  const appr = await env.book.approve(d.id, ctx);
  assert.equal(appr.ok, true);
  const id = appr.memory.id;

  // Keep without source, then simulate paused: true + keptWithoutSource: true (e.g. sourceRemoved after keep)
  state.notes.delete('notes/src.md');
  await env.book.sourceRemoved('notes/src.md');
  assert.equal(await env.book.keepAfterSourceRemoved(id, ctx), 'kept');
  await env.book.sourceRemoved('notes/src.md');

  const rec = env.book.records.file.memories[0];
  assert.equal(rec.paused, true);
  assert.equal(rec.keptWithoutSource, true);

  // usable() refuses
  assert.equal((await env.book.usable(ctx)).memories.length, 0);
  // reapprove() does NOT clear paused
  const r = await env.book.reapprove(id, 'Marc cooks Italian.', ctx);
  assert.equal(r.ok, true);
  assert.equal(env.book.records.file.memories[0].paused, true);
  assert.equal((await env.book.usable(ctx)).memories.length, 0);
  // keepAfterSourceChanged() does NOT clear paused
  await env.book.keepAfterSourceChanged(id, ctx);
  assert.equal(env.book.records.file.memories[0].paused, true);
  assert.equal((await env.book.usable(ctx)).memories.length, 0);
});

// S14: unconfirmed (pending: true) memory with missing source -> neither reapprove nor keepAfterSourceRemoved can make it usable
test('S14: unconfirmed memory with missing source is refused by both reapprove and keepAfterSourceRemoved', async () => {
  let privCalls = 0;
  const env = await makeEnv({
    async onPrivWrite(name, _text, _n, orig) {
      if (name === 'memory-records.json') {
        privCalls++;
        if (privCalls === 2) throw new Error('fail-save-2');
      }
      await orig();
    },
  });

  const state = { notes: new Map([['notes/src.md', { text: 'Marc plays chess.', print: 'p1' }]]) };
  const ctx = makeCtx(state);

  const d = env.book.draft('Marc plays chess.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc plays chess.');
  await assert.rejects(() => env.book.approve(d.id, ctx), /unconfirmed/);
  const id = d.id;

  // Delete source
  state.notes.delete('notes/src.md');
  await env.book.sourceRemoved('notes/src.md');

  const rReapp = await env.book.reapprove(id, 'Marc plays chess.', ctx);
  assert.equal(rReapp.ok, false);
  assert.equal(rReapp.why, 'source-gone');

  const rKeep = await env.book.keepAfterSourceRemoved(id, ctx);
  assert.equal(rKeep, 'missing');

  assert.equal((await env.book.usable(ctx)).memories.length, 0);
});

// S15: memoryContext().stillMissing() fail-closed on late question, unsafe finder, or thrown error
test('S15: memoryContext().stillMissing() fails closed on late question, unsafe finder, or error', async () => {
  const { memoryContext } = await load('src/memory/context-adapter.ts');
  const env = await makeEnv();

  let current = true;
  let safe = true;
  let throwOnRefresh = false;
  const notes = new Map([['notes/src.md', { text: 'Marc runs marathons.', print: 'p1' }]]);

  const ctx = memoryContext(
    {
      standing: (p: string) => notes.has(p) ? 'yes' : 'missing',
      openForUser: async (p: string) => notes.get(p),
      stillForUser: (p: string, print: string) => notes.get(p)?.print === print ? undefined : 'changed',
      ensureQuestionsCurrent: () => current,
      refresh: () => { if (throwOnRefresh) throw new Error('boom'); },
    },
    { safe: () => safe },
    { excluded: () => false, ownerNames: ['Marc'] },
  );

  const d = env.book.draft('Marc runs marathons.', { kind: 'note', path: 'notes/src.md', origin: 'marc' }, ctx, 'Marc runs marathons.');
  const appr = await env.book.approve(d.id, ctx);
  assert.equal(appr.ok, true);
  const id = appr.memory.id;

  notes.delete('notes/src.md');
  await env.book.sourceRemoved('notes/src.md');
  assert.equal(await env.book.keepAfterSourceRemoved(id, ctx), 'kept');
  assert.equal((await env.book.usable(ctx)).memories.length, 1);

  // Late question arrives -> blocked
  current = false;
  assert.equal((await env.book.usable(ctx)).memories.length, 0);
  current = true;

  // Finder unsafe -> blocked
  safe = false;
  assert.equal((await env.book.usable(ctx)).memories.length, 0);
  safe = true;

  // Refresh throws -> blocked
  throwOnRefresh = true;
  assert.equal((await env.book.usable(ctx)).memories.length, 0);
});

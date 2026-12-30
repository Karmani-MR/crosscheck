// A lost file answer (electron/electron#52964) must not hang memory, hold later writes, or leave a newer write under an older one.
// Made-up notes only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryBook, type VaultIO, type PrivateIO, type Source } from '../../src/memory';
import { limit, IN_FLIGHT, steadyPrivate, steadyVault, TimedOut } from '../../src/memory/steady';

const MS = 30;
const never = <T>() => new Promise<T>(() => {});
const typed: Source = { kind: 'typed', path: '', origin: 'marc' };
const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

function fakes() {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const hang = { vaultWrite: 0, privWrite: 0, read: 0 };
  const late: (() => void)[] = [];
  const vault: VaultIO = {
    read: async p => { if (hang.read > 0) { hang.read--; return never(); } return files.get(p) ?? null; },
    write: (p, t) => { if (hang.vaultWrite > 0) { hang.vaultWrite--; return never(); } files.set(p, t); return Promise.resolve(); },
    trash: async p => { files.delete(p); },
    list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')),
  };
  const io: PrivateIO = {
    read: async n => priv.get(n) ?? null,
    // A hung private write that lands later, when the test says so, like an answer lost while the disk still did the work.
    write: (n, t) => { if (hang.privWrite > 0) { hang.privWrite--; return new Promise<void>(ok => late.push(() => { priv.set(n, t); ok(); })); } priv.set(n, t); return Promise.resolve(); },
  };
  return { files, priv, hang, late, vault, io };
}
const open = (f: ReturnType<typeof fakes>) => MemoryBook.open({ vault: f.vault, priv: f.io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck', fileLimitMs: MS });

test('a call that never answers ends with a timeout', async () => {
  await assert.rejects(limit(never(), MS, 'x'), TimedOut);
});

test('a read that loses its answer is tried once more', async () => {
  const f = fakes(); f.files.set('a.md', 'made-up'); f.hang.read = 1;
  assert.equal(await steadyVault(f.vault, MS).read('a.md'), 'made-up');
  f.hang.read = 2;
  await assert.rejects(steadyVault(f.vault, MS).read('a.md'), TimedOut, 'two lost answers end, they do not hang');
});

test('a hung note write fails the approval, saves nothing usable, and does not hold the next one', async () => {
  const f = fakes(); const b = await open(f);
  f.hang.vaultWrite = 1;
  const d = b.draft('Likes made-up rowing.', typed, ctx);
  await assert.rejects(b.approve(d.id, ctx));
  assert.equal((await b.usable(ctx)).memories.length, 0);
  const d2 = b.draft('Studies at a made-up college.', typed, ctx);
  assert.equal((await b.approve(d2.id, ctx)).ok, true, 'the next approval is not stuck behind the lost one');
  assert.deepEqual((await b.usable(ctx)).memories.map(m => m.text), ['Studies at a made-up college.']);
});

test('a hung record save: Marc is told it failed, it is not used, and when the lost write lands late it is not used after a restart', async () => {
  const f = fakes(); const b = await open(f);
  f.hang.privWrite = 1;
  const d = b.draft('Likes made-up rowing.', typed, ctx);
  await assert.rejects(b.approve(d.id, ctx));
  assert.equal((await b.usable(ctx)).memories.length, 0, 'not used in this session');
  // The lost write lands after the undo was written.
  f.late.splice(0).forEach(go => go()); await wait(MS);
  assert.equal((await (await open(f)).usable(ctx)).memories.length, 0, 'not used after a restart either');
  assert.equal((await b.approve(d.id, ctx)).ok, true, 'Marc can press again once the disk answers');
  assert.equal((await (await open(f)).usable(ctx)).memories.length, 1);
});

// Changed by the in-flight rule (build lead, review of 08f0d329): a write that timed out still counts as under way, so a newer write
// of the same file is refused, not raced. Once the old one settles, the newer one goes through and stays on top.
test('a newer write waits for an older one that timed out: refused until it lands, then written and kept', async () => {
  const f = fakes(); f.hang.privWrite = 1;
  const io = steadyPrivate(f.io, MS);
  await assert.rejects(io.write('r', 'old'));
  await assert.rejects(io.write('r', 'new'), (e: Error) => e.message === IN_FLIGHT);
  await assert.rejects(io.write('r', 'new'), (e: Error) => e.message === IN_FLIGHT, 'still refused, not raced');
  f.late.splice(0).forEach(go => go()); await wait(MS);
  await io.write('r', 'new');
  assert.equal(f.priv.get('r'), 'new', 'the late old write does not stay on top');
});

test('a newer write of the same file is refused while an older one is still under way, whether it later lands or fails', async () => {
  for (const older of ['lands', 'fails'] as const) {
    const disk = new Map<string, string>(); let n = 0; const held: (() => void)[] = [];
    const io: PrivateIO = { read: async k => disk.get(k) ?? null, write: (k, t) => {
      n++;
      if (n === 1) return new Promise<void>((ok, no) => held.push(() => { if (older === 'lands') { disk.set(k, t); ok(); } else no(new Error('disk')); }));
      disk.set(k, t); return Promise.resolve();
    } };
    const w = steadyPrivate(io, MS);
    await assert.rejects(w.write('r', 'old'));
    await assert.rejects(w.write('r', 'new'), (e: Error) => e.message === IN_FLIGHT, older);
    assert.equal(n, 1, 'the refused write never reached the disk');
    held.shift()!(); await wait(5);
    await w.write('r', 'new');
    assert.equal(disk.get('r'), 'new', older);
  }
});

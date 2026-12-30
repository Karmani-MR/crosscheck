// One rule over every entry point (build lead, review of 96f1ee85): stopping a memory takes effect at once and never depends on a
// file call succeeding; making one usable needs a confirmed save. Every file call here can be made to never answer. Made-up notes only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryBook, type VaultIO, type PrivateIO, type Source } from '../../src/memory';

const MS = 25;
const never = <T>() => new Promise<T>(() => {});
const typed: Source = { kind: 'typed', path: '', origin: 'marc' };
const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
const RECORDS = 'memory-records.json', STOPPED = 'memory-stopped.json';

function fakes() {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  // What never answers: 'trash', 'note-write', or a private file name. Each hangs from now on, until cleared.
  const hang = new Set<string>();
  const vault: VaultIO = {
    read: async p => files.get(p) ?? null,
    write: (p, t) => hang.has('note-write') ? never() : (files.set(p, t), Promise.resolve()),
    trash: p => hang.has('trash') ? never() : (files.delete(p), Promise.resolve()),
    list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')),
  };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: (n, t) => hang.has(n) ? never() : (priv.set(n, t), Promise.resolve()) };
  return { files, priv, hang, vault, io };
}
const open = (f: ReturnType<typeof fakes>) => MemoryBook.open({ vault: f.vault, priv: f.io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck', fileLimitMs: MS });
async function oneMemory(f: ReturnType<typeof fakes>, text = 'Sam likes made-up tea.') {
  const b = await open(f); const d = b.draft(text, typed, ctx);
  const r = await b.approve(d.id, ctx); assert.equal(r.ok, true);
  const u = await b.usable(ctx); assert.equal(u.memories.length, 1);
  return { b, d, u };
}

const stopRows: { name: string; hangs: string[]; comesBackAfterRestart: boolean }[] = [
  { name: 'nothing hangs', hangs: [], comesBackAfterRestart: false },
  { name: 'trash never answers', hangs: ['trash'], comesBackAfterRestart: false },
  { name: 'records file never answers', hangs: [RECORDS], comesBackAfterRestart: false },
  { name: 'stopped list never answers', hangs: [STOPPED], comesBackAfterRestart: false },
  { name: 'records and stopped list never answer', hangs: [RECORDS, STOPPED], comesBackAfterRestart: false },
  { name: 'trash and records never answer', hangs: ['trash', RECORDS], comesBackAfterRestart: false },
  // Nothing at all can be written: it is stopped now, and Marc is told it may come back after a restart.
  { name: 'every write and trash never answers', hangs: ['trash', RECORDS, STOPPED], comesBackAfterRestart: true },
];
for (const row of stopRows) test(`Forget stops at once: ${row.name}`, async () => {
  const f = fakes(); const { b, d, u } = await oneMemory(f);
  for (const h of row.hangs) f.hang.add(h);
  const r = await b.forget(d.id, 'local');
  assert.ok(r, 'Forget answers, it never fails because a file is busy');
  assert.equal((await b.usable(ctx)).memories.length, 0, 'not used now');
  assert.equal(b.stillUsable(u.memories, ctx, u.prints).memories.length, 0, 'not sent by a message already being built');
  assert.equal(r.unsaved, row.comesBackAfterRestart, 'Marc is told only when it might come back');
  assert.equal(r.trashFailed, row.hangs.includes('trash'));
  f.hang.clear();
  assert.equal((await (await open(f)).usable(ctx)).memories.length, row.comesBackAfterRestart ? 1 : 0, 'after a restart');
});

const usableRows: { name: string; hangs: string[] }[] = [
  { name: 'records file never answers', hangs: [RECORDS] },
  { name: 'note write never answers', hangs: ['note-write'] },
];
for (const row of usableRows) test(`Approve needs a confirmed save: ${row.name}`, async () => {
  const f = fakes(); const b = await open(f); const d = b.draft('Sam likes made-up jazz.', typed, ctx);
  for (const h of row.hangs) f.hang.add(h);
  await assert.rejects(b.approve(d.id, ctx));
  assert.equal((await b.usable(ctx)).memories.length, 0, 'not used now');
  f.hang.clear();
  assert.equal((await (await open(f)).usable(ctx)).memories.length, 0, 'not used after a restart');
});

test('Approve whose commit (second save) never answers: pending now and after a restart', async () => {
  const f = fakes(); const b = await open(f); const d = b.draft('Sam likes made-up chess.', typed, ctx);
  let n = 0; const write = f.io.write; f.io.write = (k, t) => (k === RECORDS && ++n === 2) ? never() : write(k, t);
  await assert.rejects(b.approve(d.id, ctx), /unconfirmed/);
  assert.equal((await b.usable(ctx)).memories.length, 0);
  f.io.write = write;
  const b2 = await open(f); const u2 = await b2.usable(ctx);
  assert.equal(u2.memories.length, 0); assert.equal(u2.needsApproval[0]?.why, 'unconfirmed');
  // Keeps never turn a pending record into a usable one.
  const id = u2.needsApproval[0]!.id!;
  assert.equal(await b2.keepAfterSourceChanged(id, ctx), false);
  assert.equal(await b2.keepAfterSourceRemoved(id, ctx), 'missing');
  assert.equal((await b2.usable(ctx)).memories.length, 0);
  // Reapprove whose saves never answer leaves it unusable too.
  f.hang.add(RECORDS);
  await assert.rejects(b2.reapprove(id, 'Sam likes made-up chess.', ctx));
  assert.equal((await b2.usable(ctx)).memories.length, 0);
  f.hang.clear();
  assert.equal((await (await open(f)).usable(ctx)).memories.length, 0);
});

// sourceRemoved with a never-answering records file, and its restart case, are covered with real sources in
// review-3a1162c0-attack (Y5) and review-96f1ee85-attack (P3).

test('sourceRemoved pauses the moment it is reported, before it waits its turn, and even if the records file never answers', async () => {
  const f = fakes(); f.files.set('N.md', 'From N.');
  const nctx = { ...ctx, standing: (p: string) => f.files.has(p) ? 'yes' : 'missing', openForUser: (p: string) => f.files.has(p) ? { text: f.files.get(p)!, print: 'p1' } : undefined, stillForUser: (p: string, pr: string) => f.files.has(p) && pr === 'p1' ? undefined : 'changed' };
  const b = await open(f);
  const d = b.draft('From N.', { kind: 'note', path: 'N.md', origin: 'marc' }, nctx as never, 'From N.');
  const r = await b.approve(d.id, nctx as never);
  assert.equal(r.ok, true, JSON.stringify(r));
  const u = await b.usable(nctx as never); assert.equal(u.memories.length, 1);
  f.hang.add(RECORDS);
  const p = b.sourceRemoved('N.md');
  assert.equal(b.stillUsable(u.memories, nctx as never, u.prints).memories.length, 0, 'stopped before the queue gets to it');
  assert.deepEqual(await p, [d.id]);
  assert.equal(b.records.file.memories[0]!.paused, true);
});

test('Forget stops at once, before it waits its turn; a card for that id can no longer be approved', async () => {
  const f = fakes(); const { b, d, u } = await oneMemory(f);
  f.hang.add('trash');
  const p = b.forget(d.id, 'local');
  assert.equal(b.stillUsable(u.memories, ctx, u.prints).memories.length, 0, 'stopped before the queue gets to it');
  await p;
  const again = await b.approve(d.id, ctx);
  assert.equal(again.ok, false);
});

// Memory screens' logic, without Obsidian. Made-up notes only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { refusal, MemoryBook, rememberSelection, writeMemory, correctMemory, forgetQuestion, reapprovalList, Card, type VaultIO, type PrivateIO } from '../../src/memory';

function fakes() {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const vault: VaultIO = { read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); }, trash: async p => { files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  return { files, vault, io };
}
const ctx = { excluded: (p: string) => p.startsWith('Private/'), ownerNames: ['Sam'] };
const open = (f = fakes(), vaultPath = '/v') => MemoryBook.open({ vault: f.vault, priv: f.io, vaultPath, chatFolder: 'Crosscheck' });

test('write a memory: empty refused, then one press saves one, a second press does nothing', async () => {
  const b = await open(); const card = writeMemory(b, ctx);
  assert.equal(card.view().canApprove, false);
  card.setText('Studies economics.');
  const [first, second] = await Promise.all([card.approve(), card.approve()]);
  assert.equal(first.problem, ''); assert.match(second.problem, /already/);
  assert.equal((await b.usable(ctx)).memories.length, 1);
});

test('Remember this on a chat answer keeps the AI as source; on a note of unknown origin says so', async () => {
  const b = await open();
  const c = rememberSelection(b, ctx, { selection: ' Prefers trains. ', path: 'Crosscheck/Trip.md', chatAi: 'Claude', turn: 3 }) as Card;
  c.setText('Prefers trains to planes.');
  assert.equal(c.view().source, "From Claude's answer in Trip"); assert.equal(c.view().untrusted, true); assert.ok(c.view().note);
  const n = rememberSelection(b, ctx, { selection: 'Owns a kayak.', path: 'Life/Gear.md' }) as Card;
  assert.match(n.view().source, /can't tell who wrote it/);
  assert.equal(typeof rememberSelection(b, ctx, { selection: '  ', path: 'x.md' }), 'string');
  const ex = rememberSelection(b, ctx, { selection: 'Secret diary.', path: 'Private/Diary.md' }) as Card;
  assert.equal(ex.view().canApprove, false); assert.match(ex.view().refused!, /left out/);
});

test('a key is refused on the card and the text can be fixed', async () => {
  const b = await open(); const c = writeMemory(b, ctx);
  c.setText('pwd: hunter2'); assert.match(c.view().refused!, /key or password/);
  assert.match((await c.approve()).problem, /key or password/);
  c.setText('Uses a password manager.'); assert.equal((await c.approve()).problem, '');
});

test('correct shows where old wording remains; forget names the trash and what remains', async () => {
  const b = await open(); const w = writeMemory(b, ctx); w.setText('Lives in Springfield.'); await w.approve();
  const id = (await b.usable(ctx)).memories[0]!.id;
  const c = correctMemory(b, ctx, id, 'Lives in Springfield.') as Card; c.setText('Lives in Shelbyville.');
  const r = await c.approve(); assert.equal(r.problem, ''); assert.ok(r.remains.length > 0);
  const q = forgetQuestion(b, id, 'Lives in Shelbyville.', 'none');
  assert.match(q.text, /system trash/); assert.ok(q.items.some(i => /already sent/.test(i)));
  assert.equal(await q.run(), ''); assert.equal(await q.run(), 'That memory is already gone.');
});

test('forget reports a failed trash instead of claiming success', async () => {
  const f = fakes(); f.vault.trash = async () => { throw new Error('no trash'); };
  const b = await open(f); const w = writeMemory(b, ctx); w.setText('Fact.'); await w.approve();
  const id = (await b.usable(ctx)).memories[0]!.id;
  assert.match(await forgetQuestion(b, id, 'Fact.', 'system').run(), /could not/);
  assert.equal((await b.usable(ctx)).memories.length, 1);
});

test('re-approval list: one row per memory, each press approves only its own', async () => {
  const f = fakes(); const b = await open(f, '/v1');
  for (const t of ['One.', 'Two.']) { const w = writeMemory(b, ctx); w.setText(t); await w.approve(); }
  const moved = await open(f, '/v2'); const rows = await reapprovalList(moved, ctx);
  assert.equal(rows.length, 2);
  assert.equal(await rows[0]!.approve!(), ''); assert.match(await rows[0]!.approve!(), /already/);
  assert.equal((await moved.usable(ctx)).memories.length, 1);
});

import { pick, memoryGroup, memoryPart, mayRemember, type Memory } from '../../src/memory';
test('vault-context adapter: Memory group lists included and left-out; no picks means no Memory part', () => {
  const m = (id: string, text: string): Memory => ({ id, path: `Crosscheck/Memory/Memory ${id}.md`, text, record: { id, path: '', hash: '', source: { kind: 'typed', path: '', origin: 'marc' }, scope: null, approved: '2026-12-01' } });
  const r = pick({ question: 'tell me everything you know about me', memories: [m('a', 'Studies economics.'), m('b', 'Lives at 12 Maple Street.')], ai: 'claude', memoryOn: () => true });
  const g = memoryGroup(r, { open() {}, remove() {}, add() {} });
  assert.deepEqual(g.rows.map(x => x.state), ['included', 'left-out']); assert.match(g.say ?? '', /1 memory included, 1 left out/);
  assert.match(memoryPart(r)!.block, /Studies economics/); assert.ok(!memoryPart(r)!.block.includes('Maple'));
  assert.equal(memoryPart({ picked: [], leftOut: [], used: 0 }), null);
});

test('Remember this on a note goes through the connector: refused notes, hidden keys, bare key selections', () => {
  assert.deepEqual(mayRemember({ text: 'Owns a kayak.' }, 'Owns a kayak.', 'Owns a kayak.'), { ok: true });
  assert.deepEqual(mayRemember(undefined, 'x', 'x'), { ok: false, why: 'excluded-source' });
  assert.deepEqual(mayRemember({ text: 'Password: [hidden]' }, 'Password: Blue-Horse-77', 'Blue-Horse-77'), { ok: false, why: 'secret' });
  assert.deepEqual(mayRemember({ text: 'pw: hunter22' }, 'pw: hunter22', 'pw: hunter22'), { ok: false, why: 'secret' }, 'own check stays as a second one');
});

test('a failed save says so and the card can be tried again', async () => {
  const f = fakes(); const real = f.vault.write; let fail = true;
  f.vault.write = async (p, x) => { if (fail) throw new Error(p); return real(p, x); };
  const b = await open(f); const c = writeMemory(b, ctx); c.setText('Fact.');
  assert.match((await c.approve()).problem, /could not save/);
  fail = false; assert.equal((await c.approve()).problem, '');
});
test('ordinary sentences about passwords are not refused', () => {
  for (const t of ['Changed my password yesterday.', 'Reset my PIN today.']) assert.equal(refusal(t), null, t);
  assert.equal(refusal('my password hunter2.'), 'secret');
});
test('a memory changed outside Crosscheck can be approved again in the list, with its source shown', async () => {
  const f = fakes(); const b = await open(f); const w = writeMemory(b, ctx); w.setText('Old.'); await w.approve();
  const m = (await b.usable(ctx)).memories[0]!; f.files.set(m.path, f.files.get(m.path)!.replace('Old.', 'New.'));
  const rows = await reapprovalList(b, ctx);
  assert.equal(rows[0]!.text, 'New.'); assert.equal(rows[0]!.source, 'You wrote this');
  assert.equal(await rows[0]!.approve!(), ''); assert.equal((await b.usable(ctx)).memories[0]!.text, 'New.');
});

test('paused rows offer Keep (one press) and Forget; keep only works once the source is gone', async () => {
  const f = fakes(); const b = await open(f); f.files.set('Life/Gear.md', 'gear');
  const c = rememberSelection(b, ctx, { selection: 'Owns a kayak.', path: 'Life/Gear.md', origin: 'marc' }) as Card; await c.approve();
  const id = (await b.usable(ctx)).memories[0]!.id;
  assert.equal(await b.keepAfterSourceRemoved(id, { excluded: () => true }), 'excluded');
  f.files.delete('Life/Gear.md');
  const rows = await reapprovalList(b, ctx);
  assert.equal(rows[0]!.forgetId, id); assert.equal(await rows[0]!.keep!(), ''); assert.match(await rows[0]!.keep!(), /already/);
  assert.equal((await b.usable(ctx)).memories.length, 1);
});

test('a source that comes back is used again; a gone one needs Keep', async () => {
  const f = fakes(); const b = await open(f); f.files.set('N.md', 'n');
  const c = rememberSelection(b, ctx, { selection: 'Fact from N.', path: 'N.md', origin: 'marc' }) as Card; await c.approve();
  await b.sourceRemoved('N.md');
  assert.equal((await b.usable(ctx)).memories.length, 1, 'source still there and allowed: used');
  assert.deepEqual((await b.usable({ excluded: p => p === 'N.md' })).needsApproval.map(n => n.why), ['source-excluded']);
  assert.equal((await b.usable(ctx)).memories.length, 1, 'allowed again: used');
  f.files.delete('N.md');
  const rows = await reapprovalList(b, ctx); assert.equal(rows[0]!.why, 'Its source note was deleted. Choose whether to keep it.');
  f.files.set('N.md', 'n'); assert.equal((await b.usable(ctx)).memories.length, 1, 'restored: used');
});

// From the Privacy Reviewer's check of 7c07162.
test('Remember this and usable() honour a note\'s own opt-out', async () => {
  const opted = '---\ncrosscheck-context: false\n---\nOwns a kayak.';
  assert.deepEqual(mayRemember({ text: opted }, opted, 'Owns a kayak.'), { ok: false, why: 'excluded-source' });
  for (const props of ['crosscheck-context: false # private', 'crosscheck-context: 0', 'crosscheck-context: n', '{crosscheck-context: false}', 'crosscheck-context: !!bool false'])
    assert.deepEqual(mayRemember({ text: 'x' }, `---\n${props}\n---\nx`, 'x'), { ok: false, why: 'excluded-source' }, props);
  const f = fakes(); const b = await open(f); f.files.set('Life/Gear.md', 'Owns a kayak.');
  const c = rememberSelection(b, ctx, { selection: 'Owns a kayak.', path: 'Life/Gear.md', origin: 'marc' }) as Card; await c.approve();
  f.files.set('Life/Gear.md', opted);
  assert.deepEqual((await b.usable(ctx)).needsApproval.map(n => n.why), ['source-excluded']);
  f.files.set('Life/Gear.md', '---\ncrosscheck-context: false # private\n---\nOwns a kayak.');
  assert.deepEqual((await b.usable(ctx)).needsApproval.map(n => n.why), ['source-excluded']);
  f.files.set('Life/Gear.md', '---\n' + 'a'.repeat(9000) + ': 1\ncrosscheck-context: false\n---\nx');
  assert.deepEqual((await b.usable(ctx)).needsApproval.map(n => n.why), ['source-excluded']);
});
test('Forget after a folder rename trashes the note at its current path; with no note it says so', async () => {
  const f = fakes(); const trashed: string[] = []; f.vault.trash = async p => { trashed.push(p); f.files.delete(p); };
  const b = await MemoryBook.open({ vault: f.vault, priv: f.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const w = writeMemory(b, ctx); w.setText('Fact.'); await w.approve();
  const old = [...f.files.keys()][0]!; const now = old.replace('Crosscheck/', 'Chats/'); f.files.set(now, f.files.get(old)!); f.files.delete(old);
  const r = await MemoryBook.open({ vault: f.vault, priv: f.io, vaultPath: '/v', chatFolder: 'Chats' });
  const id = JSON.parse(f.io ? (await f.io.read('memory-records.json'))! : '').memories[0].id;
  assert.equal(await forgetQuestion(r, id, 'Fact.', 'system').run(), ''); assert.deepEqual(trashed, [now]);
  const w2 = writeMemory(r, ctx); w2.setText('Other.'); await w2.approve();
  const id2 = (await r.usable(ctx)).memories[0]!.id; f.files.delete((await r.usable(ctx)).memories[0]!.path);
  assert.match(await forgetQuestion(r, id2, 'Other.', 'system').run(), /No note was found, so nothing was moved/);
});
test('a correction keeps properties Marc added', async () => {
  const f = fakes(); const b = await open(f); const w = writeMemory(b, ctx); w.setText('Fact one.'); await w.approve();
  const m = (await b.usable(ctx)).memories[0]!;
  f.files.set(m.path, f.files.get(m.path)!.replace('---\n', '---\ntags: [mine]\n'));
  const c = correctMemory(b, ctx, m.id, 'Fact one.') as Card; c.setText('Fact two.'); assert.equal((await c.approve()).problem, '');
  assert.match(f.files.get(m.path)!, /tags: \[mine\]/); assert.match(f.files.get(m.path)!, /Fact two\./);
});

test('Forget from a row reports done so the row can go', async () => {
  const f = fakes(); const b = await open(f); const w = writeMemory(b, ctx); w.setText('Fact.'); await w.approve();
  const id = (await b.usable(ctx)).memories[0]!.id; let gone = false;
  assert.equal(await forgetQuestion(b, id, 'Fact.', 'system', () => { gone = true; }).run(), ''); assert.equal(gone, true);
});

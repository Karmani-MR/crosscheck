// Memory screens' logic, without Obsidian. Made-up notes only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { refusal, MemoryBook, rememberSelection, writeMemory, correctMemory, forgetQuestion, reapprovalList, Card, type VaultIO, type PrivateIO } from '../../src/memory';

function fakes() {
  const files = new Map<string, string>(); cur = files; const priv = new Map<string, string>();
  const vault: VaultIO = { read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); }, trash: async p => { files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  return { files, vault, io };
}
let cur = new Map<string, string>();
const ctx = { excluded: (p: string) => p.startsWith('Private/'), ownerNames: ['Sam'], standing: (p: string) => cur.has(p) ? 'yes' : 'missing', openForUser: (p: string) => cur.has(p) ? { text: cur.get(p)!, print: cur.get(p)! } : undefined, stillForUser: (p: string, print: string) => cur.get(p) === print ? undefined : 'Your vault changed.', stillMissing: (p: string) => !cur.has(p) };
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
  const f = fakes(); const b = await open(f); f.files.set('Crosscheck/Trip.md', 'Claude: Prefers trains.'); f.files.set('Life/Gear.md', 'Owns a kayak.'); f.files.set('Private/Diary.md', 'Secret diary.');
  const c = (await rememberSelection(b, ctx, { selection: ' Prefers trains. ', path: 'Crosscheck/Trip.md', chatAi: 'Claude', turn: 3 })) as Card;
  c.setText('Prefers trains to planes.');
  assert.equal(c.view().source, "From Claude's answer in Trip"); assert.equal(c.view().untrusted, true); assert.ok(c.view().note);
  const n = (await rememberSelection(b, ctx, { selection: 'Owns a kayak.', path: 'Life/Gear.md' })) as Card;
  assert.match(n.view().source, /can't tell who wrote it/);
  assert.equal(typeof (await rememberSelection(b, ctx, { selection: '  ', path: 'x.md' })), 'string');
  const ex = (await rememberSelection(b, ctx, { selection: 'Secret diary.', path: 'Private/Diary.md' })) as Card;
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
  // Changed by the stop-first rule (review of 96f1ee85): Forget stops the memory even when the trash fails, and says the note is still there.
  assert.match(await forgetQuestion(b, id, 'Fact.', 'system').run(), /couldn't move its note to the trash/);
  assert.equal((await b.usable(ctx)).memories.length, 0);
});

test('re-approval list: one row per memory, each press approves only its own', async () => {
  const f = fakes(); const b = await open(f, '/v1');
  for (const t of ['One.', 'Two.']) { const w = writeMemory(b, ctx); w.setText(t); await w.approve(); }
  const moved = await open(f, '/v2'); const rows = await reapprovalList(moved, ctx);
  assert.equal(rows.length, 2);
  assert.equal(await rows[0]!.approve!(), ''); assert.match(await rows[0]!.approve!(), /already/);
  assert.equal((await moved.usable(ctx)).memories.length, 1);
});

import { pick, memoryGroup, memoryPart, mayRemember, WITH_MEMORIES, type Memory } from '../../src/memory';
test('vault-context adapter: Memory group lists included and left-out; no picks means no Memory part', () => {
  const m = (id: string, text: string): Memory => ({ id, path: `Crosscheck/Memory/Memory ${id}.md`, text, record: { id, path: '', hash: '', source: { kind: 'typed', path: '', origin: 'marc' }, scope: null, approved: '2026-12-01' } });
  const r = pick({ question: 'tell me everything you know about me', memories: [m('a', 'Studies economics.'), m('b', 'Lives at 12 Maple Street.')], ai: 'claude', memoryOn: () => true });
  const g = memoryGroup(r, { open() {}, remove() {}, add() {} });
  assert.deepEqual(g.rows.map(x => x.state), ['included', 'left-out']); assert.match(g.say ?? '', /1 memory included, 1 left out/);
  const lead = `Lead. ${WITH_MEMORIES}`;
  assert.match(memoryPart(r, lead)!.block, /Studies economics/); assert.ok(!memoryPart(r, lead)!.block.includes('Maple'));
  assert.equal(memoryPart({ picked: [], leftOut: [], used: 0 }, ''), null);
  assert.throws(() => memoryPart(r, 'This question comes from Crosscheck.'), /approved memory sentence/);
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
  const f = fakes(); const b = await open(f); f.files.set('Life/Gear.md', 'Owns a kayak.');
  const c = (await rememberSelection(b, ctx, { selection: 'Owns a kayak.', path: 'Life/Gear.md', origin: 'marc' })) as Card; await c.approve();
  const id = (await b.usable(ctx)).memories[0]!.id;
  assert.equal(await b.keepAfterSourceRemoved(id, { ...ctx, excluded: () => true }), 'excluded');
  f.files.delete('Life/Gear.md');
  const rows = await reapprovalList(b, ctx);
  assert.equal(rows[0]!.forgetId, id); assert.equal(await rows[0]!.keep!(), ''); assert.match(await rows[0]!.keep!(), /already/);
  assert.equal((await b.usable(ctx)).memories.length, 1);
});

test('a source that comes back is used again; a gone one needs Keep', async () => {
  const f = fakes(); const b = await open(f); f.files.set('N.md', 'Fact from N.');
  const c = (await rememberSelection(b, ctx, { selection: 'Fact from N.', path: 'N.md', origin: 'marc' })) as Card; await c.approve();
  await b.sourceRemoved('N.md');
  assert.equal((await b.usable(ctx)).memories.length, 1, 'source still there and allowed: used');
  assert.deepEqual((await b.usable({ ...ctx, excluded: p => p === 'N.md' })).needsApproval.map(n => n.why), ['source-excluded']);
  assert.equal((await b.usable(ctx)).memories.length, 1, 'allowed again: used');
  f.files.delete('N.md');
  const rows = await reapprovalList(b, ctx); assert.equal(rows[0]!.why, 'Its source note was deleted. Choose whether to keep it.');
  f.files.set('N.md', 'Fact from N.'); assert.equal((await b.usable(ctx)).memories.length, 1, 'restored: used');
});

// From the Privacy Reviewer's check of 7c07162.
test('Remember this and usable() honour a note\'s own opt-out', async () => {
  const opted = '---\ncrosscheck-context: false\n---\nOwns a kayak.';
  assert.deepEqual(mayRemember({ text: opted }, opted, 'Owns a kayak.'), { ok: false, why: 'excluded-source' });
  for (const props of ['crosscheck-context: false # private', 'crosscheck-context: 0', 'crosscheck-context: n', '{crosscheck-context: false}', 'crosscheck-context: !!bool false'])
    assert.deepEqual(mayRemember({ text: 'x' }, `---\n${props}\n---\nx`, 'x'), { ok: false, why: 'excluded-source' }, props);
  const f = fakes(); const b = await open(f); f.files.set('Life/Gear.md', 'Owns a kayak.');
  const c = (await rememberSelection(b, ctx, { selection: 'Owns a kayak.', path: 'Life/Gear.md', origin: 'marc' })) as Card; await c.approve();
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

test('Remember this on text selected in reading view is not mistaken for a key', () => {
  const note = '# Hobbies\n- I like **rowing** a lot, see [[Boats|my boats]] and [club](https://x.example).';
  assert.deepEqual(mayRemember({ text: note }, note, 'I like rowing a lot, see my boats and club.'), { ok: true });
  assert.deepEqual(mayRemember({ text: note }, note, 'Something not there'), { ok: false, why: 'not-in-note' });
  assert.deepEqual(mayRemember({ text: 'Password: [hidden]' }, 'Password: Blue-Horse-77', 'Blue-Horse-77'), { ok: false, why: 'secret' });
});

// From the Privacy Reviewer's check of 6c790dd. Permanent.
import { isMemoryPath, pickForAgent, hasPersonalDetails } from '../../src/memory';
test('nothing in src/memory reads a note outside the memory folder itself', async () => {
  const f = fakes(); const outside: string[] = [];
  const read = f.vault.read; f.vault.read = async p => { if (!p.startsWith('Crosscheck/Memory/')) outside.push(p); return read(p); };
  f.files.set('Life/Gear.md', 'Owns a kayak.'); f.files.set('Crosscheck/Chat.md', 'Claude: Likes tea.');
  const b = await open(f);
  const c = (await rememberSelection(b, ctx, { selection: 'Owns a kayak.', path: 'Life/Gear.md', origin: 'marc' })) as Card; await c.approve();
  const d = (await rememberSelection(b, ctx, { selection: 'Likes tea.', path: 'Crosscheck/Chat.md', chatAi: 'Claude' })) as Card; await d.approve();
  const id = (await b.usable(ctx)).memories[0]!.id;
  await b.sourceRemoved('Life/Gear.md'); f.files.delete('Life/Gear.md'); await b.usable(ctx); await reapprovalList(b, ctx);
  await b.keepAfterSourceRemoved(id, ctx); await b.forget(id, 'system');
  assert.deepEqual(outside, []);
});
test('Remember this cannot skip the check: opted-out notes and bare keys are refused', async () => {
  const f = fakes(); const b = await open(f);
  f.files.set('Opt.md', '---\ncrosscheck-context: false\n---\nOwns a kayak.');
  assert.equal(typeof (await rememberSelection(b, ctx, { selection: 'Owns a kayak.', path: 'Opt.md' })), 'string');
  const hidden = { ...ctx, openForUser: () => ({ text: 'Password: [hidden]', print: 'p' }), stillForUser: () => undefined };
  assert.match(String(await rememberSelection(b, hidden, { selection: 'Blue-Horse-77', path: 'Keys.md' })), /key or password/);
  const plainNote = { ...ctx, openForUser: () => ({ text: '- I like **rowing** a lot.', print: 'p' }), stillForUser: () => undefined };
  assert.ok((await rememberSelection(b, plainNote, { selection: 'I like rowing a lot.', path: 'H.md', origin: 'marc' })) instanceof Card);
  assert.match(String(await rememberSelection(b, plainNote, { selection: 'Something else', path: 'H.md' })), /couldn't match/);
  assert.equal((await b.usable(ctx)).memories.length, 0);
});
test('personal details from the connector list are held back too', () => {
  for (const t of ['Born on 4 May 1990.', 'Email is sam@example.com', 'I was diagnosed with asthma.', 'Lives at Hauptstraße 12.'])
    assert.equal(hasPersonalDetails(t), true, t);
});
test('a combining accent does not hide a key label', () => {
  assert.equal(refusal('Pas\u0300sword: hunter22'), 'secret');
  assert.equal(refusal('Pass\u0300word: hunter22'), 'secret');
});
test('pickForAgent passes what Crosscheck knows about an added AI', () => {
  const m: Memory = { id: 'a', path: 'Crosscheck/Memory/Memory a.md', text: 'Fact.', record: { id: 'a', path: '', hash: '', source: { kind: 'typed', path: '', origin: 'marc' }, scope: null, approved: '2026-12-01' } };
  assert.equal(pickForAgent({ memories: [m], chosen: new Set(['a']), ai: 'own-1', aiInfo: { address: 'http://localhost:11434/v1', model: 'llama3' }, memoryOn: () => true }).picked.length, 1);
  assert.equal(pickForAgent({ memories: [m], chosen: new Set(['a']), ai: 'own-1', memoryOn: () => true }).picked.length, 0);
});
test('disguised memory folder paths still count as the memory folder', () => {
  for (const p of ['W/../Crosscheck/Memory/x.md', 'Crosscheck/Mem\u200Bory/x.md', 'Cross\u0000check/Memory/x.md', './Crosscheck/Memory/x.md'])
    assert.equal(isMemoryPath(p, 'Crosscheck'), true, JSON.stringify(p));
});
test('Forget trashes the note in both the old and the new folder', async () => {
  const f = fakes(); const trashed: string[] = []; f.vault.trash = async p => { trashed.push(p); f.files.delete(p); };
  const b = await MemoryBook.open({ vault: f.vault, priv: f.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const w = writeMemory(b, ctx); w.setText('Fact.'); await w.approve();
  const old = [...f.files.keys()][0]!; f.files.set(old.replace('Crosscheck/', 'Chats/'), f.files.get(old)!);
  const r = await MemoryBook.open({ vault: f.vault, priv: f.io, vaultPath: '/v', chatFolder: 'Chats' });
  const id = JSON.parse((await f.io.read('memory-records.json'))!).memories[0].id;
  await forgetQuestion(r, id, 'Fact.', 'system').run();
  assert.deepEqual(trashed.sort(), [old.replace('Crosscheck/', 'Chats/'), old].sort());
});

test('lines the connector flags as maybe holding a password can never be remembered', () => {
  const text = 'Likes tea.\nwifi thing sommerhaus\nOwns a kayak.';
  const from = text.indexOf('wifi'), to = text.indexOf('\nOwns');
  const o = { text, passwordLines: [{ from, to }] };
  // Changed by the build lead's rule 2 (3a1162c0 review): a note with any flagged password line pauses every memory from it, as 'source-password', with no Keep.
  for (const s of ['Likes tea.', 'sommerhaus', 'tea.\nwifi', 'Owns a **kayak**.']) assert.deepEqual(mayRemember(o, text, s), { ok: false, why: 'source-password' }, s);
  assert.deepEqual(mayRemember({ text, passwordPlace: true }, text, 'Likes tea.'), { ok: false, why: 'source-password' });
  assert.deepEqual(mayRemember({ text, personal: ['possible password'] }, text, 'Likes tea.'), { ok: false, why: 'source-password' }, 'flagged with no lines: refuse all');
  assert.deepEqual(mayRemember({ text, personal: ['possible password'], passwordLines: [{ from, to }] }, text, 'Likes tea.'), { ok: false, why: 'source-password' }, 'rule 2: any flagged line refuses the whole note');
});

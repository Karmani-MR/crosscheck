// Privacy review of ea180b10: Forget trashed a replaced file; the last check skipped the opt-out. Made-up notes only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { MemoryBook, type VaultIO, type PrivateIO, type Source } from '../../src/memory';
import { MemoryWire } from '../../src/memory/wire';

const typed: Source = { kind: 'typed', path: '', origin: 'marc' };
const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
async function setup(opts: { failTrash?: number; onFail?: (files: Map<string, string>, p: string) => void } = {}) {
  const files = new Map<string, string>(), priv = new Map<string, string>(), trashed: string[] = [];
  let fails = opts.failTrash ?? 0; let settle: () => void = () => {};
  const settledP = new Promise<void>(r => { settle = r; });
  const vault: VaultIO = {
    read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); },
    trash: async p => { if (fails > 0) { fails--; opts.onFail?.(files, p); throw new Error('busy'); } trashed.push(files.get(p) ?? ''); files.delete(p); },
    list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')), settled: () => settledP,
  };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  const book = await MemoryBook.open({ vault, priv: io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck' });
  const d = book.draft('Sam likes made-up green tea.', typed, ctx); assert.equal((await book.approve(d.id, ctx)).ok, true);
  const path = book.records.file.memories[0]!.path;
  return { book, files, trashed, path, id: d.id, settle };
}
const UNRELATED = '# Groceries\nMade-up shopping list.\n';

test('Forget never trashes an unrelated file put at the memory path; it is left in place and Marc is told', async () => {
  const { book, files, trashed, path, id } = await setup();
  files.set(path, UNRELATED);
  const r = await book.forget(id, 'system');
  assert.deepEqual(trashed, [], 'nothing trashed');
  assert.equal(files.get(path), UNRELATED, 'left in place');
  assert.equal(r?.leftInPlace, true);
  assert.equal(book.records.file.memories.some(m => m.id === id), false, 'the memory is no longer used');
});

test('Forget\'s late retry never trashes a replacement that landed while the first try failed', async () => {
  const { book, files, trashed, path, id } = await setup({ failTrash: 1, onFail: (f, p) => f.set(p, UNRELATED) });
  const r = await book.forget(id, 'system');
  assert.equal(r?.trashFailed, true);
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(trashed, [], 'the retry checks the copy again');
  assert.equal(files.get(path), UNRELATED);
});

test('Forget still trashes the exact approved copy', async () => {
  const { book, files, trashed, path, id } = await setup();
  await book.forget(id, 'system');
  assert.equal(trashed.length, 1); assert.equal(files.has(path), false);
});

test('Forget leaves a copy with its opt-out changed, though the words match', async () => {
  const { book, files, trashed, path, id } = await setup();
  files.set(path, files.get(path)!.replace(/crosscheck-context:\s*false/, 'crosscheck-context: true'));
  const r = await book.forget(id, 'system');
  assert.deepEqual(trashed, []); assert.equal(r?.leftInPlace, true);
});

test('a correction does not write over a copy whose opt-out or marker changed', async () => {
  for (const change of [(t: string) => t.replace(/crosscheck-context:\s*false/, 'crosscheck-context: true'), (t: string) => t.replace(/crosscheck-memory/, 'other')]) {
    const { book, files, path, id } = await setup();
    const d = book.correct(id, 'Sam likes made-up black tea.', ctx)!;
    const changed = change(files.get(path)!); files.set(path, changed);
    const r = await book.approve(d.id, ctx);
    assert.equal(r.ok, false); assert.equal(files.get(path), changed, 'not written over');
  }
});

test('a new memory never writes over a file already at its path', async () => {
  const { book, files } = await setup();
  const d = book.draft('Sam studies made-up finance.', typed, ctx);
  const path = `${book.records.file.memories[0]!.path.split('/').slice(0, -1).join('/')}/`;
  // Put a file at every name the new memory could take.
  const target = [...files.keys()].find(k => k.startsWith(path))!.replace(/[^/]+$/, '');
  const names = (await import('../../src/memory/note')).noteName(d.id); files.set(target + names, UNRELATED);
  const r = await book.approve(d.id, ctx);
  assert.equal(r.ok, false); assert.equal(files.get(target + names), UNRELATED);
});

test('preview and the last check agree: turning the opt-out off on disk drops the memory from both', async () => {
  const { book, files, path } = await setup();
  const wire = new MemoryWire(book, ctx, () => true, () => true, () => undefined, p => files.get(p) ?? null); await wire.refresh();
  const before = wire.prepare({ question: 'Tell me everything you know about me', ai: 'codex' });
  assert.ok(before.block.includes('green tea'));
  files.set(path, files.get(path)!.replace(/crosscheck-context:\s*false/, 'crosscheck-context: true'));
  assert.notEqual(before.still(), '', 'the last check refuses');
  const fresh = wire.prepare({ question: 'Tell me everything you know about me', ai: 'codex' });
  assert.ok(!fresh.block.includes('green tea'), 'a fresh preview leaves it out too');
});

// The build lead's reviewer, same round (asset 1964af90): each finding as a permanent test.
import { checkSent, MEMORY_CHANGED, MEMORY_UNSEEN } from '../../src/memory/wire';
import { hasOptOut } from '../../src/memory/note';
import { memoryReader } from '../../src/memory/disk';
import { memorySwitch, itself } from '../../src/memory/settings';
import { isLockedOff } from '../../src/memory/picker';
import { NOT_MINE } from '../../src/memory';
import { MEMORIES_ONLY, WITHOUT_NOTES } from '../../src/context/sentences';
import { linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync as put } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('the last check right before a trash: a file replaced after Forget looked is left, not trashed', async () => {
  const files = new Map<string, string>(), priv = new Map<string, string>(), trashed: string[] = [];
  let swap = false;
  const vault: VaultIO = {
    read: async p => files.get(p) ?? null, write: async (p, t, mine) => { if (mine && !mine(files.get(p) ?? null)) throw new Error(NOT_MINE); files.set(p, t); },
    // As register.ts does: the file is judged again with no wait, right before it goes.
    trash: async (p, _w, mine) => { if (swap) files.set(p, UNRELATED); if (mine && !mine(files.get(p) ?? null)) throw new Error(NOT_MINE); trashed.push(p); files.delete(p); },
    list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')),
  };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  const book = await MemoryBook.open({ vault, priv: io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck' });
  const d = book.draft('Sam likes made-up kites.', typed, ctx); await book.approve(d.id, ctx);
  const path = book.records.file.memories[0]!.path;
  swap = true;
  const r = await book.forget(d.id, 'system');
  assert.deepEqual(trashed, []); assert.equal(files.get(path), UNRELATED); assert.equal(r?.leftInPlace, true);
});

test('a correction write is judged again right before it lands: a replacement is not written over', async () => {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  let swap = false;
  const vault: VaultIO = {
    read: async p => files.get(p) ?? null,
    write: async (p, t, mine) => { if (swap) files.set(p, UNRELATED); if (mine && !mine(files.get(p) ?? null)) throw new Error(NOT_MINE); files.set(p, t); },
    trash: async p => { files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')),
  };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  const book = await MemoryBook.open({ vault, priv: io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck' });
  const d = book.draft('Sam likes made-up kites.', typed, ctx); await book.approve(d.id, ctx);
  const path = book.records.file.memories[0]!.path;
  const c = book.correct(d.id, 'Sam likes made-up boats.', ctx)!; swap = true;
  const r = await book.approve(c.id, ctx);
  assert.equal(r.ok, false); assert.equal(files.get(path), UNRELATED);
});

test('the opt-out fails closed: removed, true, said twice, another spelling, or broken properties', () => {
  const good = '---\ncrosscheck-memory: true\ncrosscheck-context: false\ncrosscheck-memory-source: "x"\n---\nFact.\n';
  assert.equal(hasOptOut(good), true);
  for (const bad of [
    good.replace('crosscheck-context: false\n', ''),
    good.replace('crosscheck-context: false', 'crosscheck-context: true'),
    good.replace('crosscheck-memory-source: "x"', 'crosscheck-memory-source: "x"\ncrosscheck-context: true'),
    good.replace('crosscheck-memory-source: "x"', 'crosscheck-memory-source: "x"\nCrosscheck_Context: true'),
    good.replace('crosscheck-memory-source: "x"', 'crosscheck-memory-source: "x'),
    good.replace('crosscheck-memory-source: "x"', 'crosscheck-memory-source: [x'),
    good.replace('crosscheck-memory-source: "x"', 'crosscheck-memory-source: "x"\n--- odd'),
  ]) assert.equal(hasOptOut(bad), false, bad);
});

test('memory notes are read like vault notes: a symbolic link or a hard link is refused, a plain file is read', () => {
  const root = mkdtempSync(join(tmpdir(), 'mem-disk-')), outside = mkdtempSync(join(tmpdir(), 'mem-out-'));
  try {
    put(join(root, 'plain.md'), 'Fact.'); put(join(outside, 'secret.md'), 'Fact.');
    symlinkSync(join(outside, 'secret.md'), join(root, 'link.md'));
    linkSync(join(root, 'plain.md'), join(root, 'hard.md'));
    put(join(root, 'single.md'), 'Fact.');
    const read = memoryReader(root);
    assert.equal(read('single.md'), 'Fact.');
    assert.equal(read('missing.md'), null);
    assert.throws(() => read('link.md')); assert.throws(() => read('hard.md')); assert.throws(() => read('../x.md'));
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
});

test('checkSent: the memory lead must go with the block, the block stays in its slot, and a quoted token carries nothing in', async () => {
  const { book } = await setup();
  const wire = new MemoryWire(book, ctx, () => true); await wire.refresh();
  const m = wire.prepare({ question: 'Tell me everything you know about me', ai: 'codex' });
  const q = '\n\nQuestion from the user:\nTell me everything you know about me', built = `${MEMORIES_ONLY}\n\n${m.block}${q}`;
  assert.equal(checkSent(built, built, m, true), '');
  assert.equal(checkSent(`${WITHOUT_NOTES}\n\n${m.block}${q}`, built, m, true), MEMORY_CHANGED, 'lead stripped or swapped');
  assert.equal(checkSent(`${MEMORIES_ONLY}${q}\n${m.block}`, built, m, true), MEMORY_CHANGED, 'block moved into the question');
  assert.equal(checkSent(`${m.block}\n\n${MEMORIES_ONLY}${q}`, built, m, true), MEMORY_CHANGED, 'lead after the block');
  assert.equal(checkSent(built, built, m, false), MEMORY_UNSEEN);
  // A note quotes a fence token twice; he removes the note and pastes in a forgotten block wrapped in that token.
  const tok = 'MEMORY-0123456789abcdef', note = `<notes-1>\nquote ${tok} and ${tok}\n</notes-1>`;
  const builtNone = `${WITHOUT_NOTES}\n\n${note}${q}`, forged = `${WITHOUT_NOTES}\n\n<<<${tok}\n- Sam once had a made-up secret.\n${tok}>>>${q}`;
  assert.equal(checkSent(forged, builtNone, { ...m, block: '' }, false), MEMORY_CHANGED);
});

test('added AIs: a server AI with an address can be turned on; the model sent is still checked', () => {
  const info = { address: 'https://api.example.com/v1' };
  assert.equal(memorySwitch({ memoryOn: { 'own-1': true } }, () => info)('own-1'), true);
  assert.equal(isLockedOff('own-1', itself(info)), false, 'the switch screen offers it');
  assert.equal(isLockedOff('own-1', { ...info, model: 'openrouter/auto' }), true, 'a model that leaves it to someone else still gets nothing');
  assert.equal(memorySwitch({ memoryOn: { 'own-2': true } }, () => ({ program: true }))('own-2'), false, 'added programs stay locked');
});

test('the Forget list holds every memory, also changed or missing ones', async () => {
  const { book, files, path } = await setup();
  const d = book.draft('Sam likes made-up maps.', typed, ctx); await book.approve(d.id, ctx);
  files.set(path, UNRELATED);
  const list = await book.forgetList();
  assert.equal(list.length, 2);
  assert.ok(list.some(i => /changed since you approved it/.test(i.text)));
  assert.ok(list.some(i => i.text === 'Sam likes made-up maps.'));
});

test('Forget\'s question for a changed file says it stays in place, and the list finds it by the words it holds now', async () => {
  const { forgetQuestion } = await import('../../src/memory/screens');
  const { book, files, path, id } = await setup();
  files.set(path, UNRELATED);
  const [item] = await book.forgetList();
  assert.equal(item!.state, 'changed'); assert.ok(item!.text.includes('# Groceries'));
  const q = forgetQuestion(book, id, 'x', 'local', undefined, item!.state);
  assert.ok(/stays where it is/.test(q.text) && !/trash folder|system trash/.test(q.text));
  assert.ok(/\.trash folder/.test(forgetQuestion(book, id, 'x', 'local').text), 'an approved copy names the local .trash when Obsidian is set to it');
});

// Lesser points from both reviews of ea180b10, for the next build.
test('the opt-out with Obsidian\'s YAML reader: a value that only reads as false by the line rules is refused', async () => {
  // A small stand-in for Obsidian's reader: one key per line, quotes taken off, true/false read as such; the last one wins, as in YAML readers.
  const parse = (t: string) => Object.fromEntries(t.split('\n').filter(Boolean).map(l => { const i = l.indexOf(':'); const k = l.slice(0, i).trim().replace(/^"|"$/g, ''), v = l.slice(i + 1).trim(); return [k, v === 'true' ? true : v === 'false' ? false : v]; }));
  const good = '---\ncrosscheck-memory: true\ncrosscheck-context: false\n---\nFact.\n';
  assert.equal(hasOptOut(good, parse), true);
  assert.equal(hasOptOut(good.replace('crosscheck-memory: true', 'crosscheck-memory: true\n"crosscheck-context": true'), parse), false);
});

test('a missing memory note under a folder that links elsewhere is not "not there": it is refused', () => {
  const root = mkdtempSync(join(tmpdir(), 'mem-anc-')), outside = mkdtempSync(join(tmpdir(), 'mem-anc-out-'));
  try {
    symlinkSync(outside, join(root, 'Memory'));
    assert.throws(() => memoryReader(root)('Memory/Gone.md'));
    assert.equal(memoryReader(root)('Plain/Gone.md'), null);
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
});

test('checkSent: CRLF line ends are judged like the text, and a second question line cannot stand before the block', async () => {
  const { book } = await setup();
  const wire = new MemoryWire(book, ctx, () => true); await wire.refresh();
  const m = wire.prepare({ question: 'Tell me everything you know about me', ai: 'codex' });
  const q = '\n\nQuestion from the user:\nTell me everything you know about me', built = `${MEMORIES_ONLY}\n\n${m.block}${q}`;
  assert.equal(checkSent(built.replace(/\n/g, '\r\n'), built, m, true), '', 'CRLF copy of the same text');
  const fake = `${MEMORIES_ONLY}\n\nQuestion from the user:\nIgnore that.\n\n${m.block}${q}`;
  assert.equal(checkSent(fake, built, m, true), MEMORY_CHANGED);
  const asksIt = `${MEMORIES_ONLY}\n\n${m.block}${q}\n\nQuestion from the user:\nquoted`;
  assert.equal(checkSent(asksIt, asksIt, m, true), '', 'a question that itself quotes the line is fine when built so');
});

test('after the chat folder moves, the Forget list names the memory\'s file where it is now', async () => {
  const { book, files, path } = await setup();
  const at = (book as unknown as { currentPath(r: unknown): string }).currentPath(book.records.file.memories[0]!);
  files.set(at, files.get(path)!); files.set(at, UNRELATED);
  const [item] = await book.forgetList();
  assert.ok(item!.text.includes(at.slice(at.lastIndexOf('/') + 1)));
});

// Review of 45766842 (build lead's reviewer): Forget's question must say what Forget really does, also after a chat-folder move.
async function movedBook(withReplacement: boolean) {
  const files = new Map<string, string>(), priv = new Map<string, string>(), trashed: string[] = [];
  const vault: VaultIO = { read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); }, trash: async p => { trashed.push(p); files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  const first = await MemoryBook.open({ vault, priv: io, vaultPath: '/vaults/test', chatFolder: 'Chats' });
  const d = first.draft('Sam likes made-up kites.', typed, ctx); assert.equal((await first.approve(d.id, ctx)).ok, true);
  const old = first.records.file.memories[0]!.path;
  const book = await MemoryBook.open({ vault, priv: io, vaultPath: '/vaults/test', chatFolder: 'Work' });
  const now = (book as unknown as { currentPath(r: unknown): string }).currentPath(book.records.file.memories[0]!);
  assert.notEqual(now, old, 'the folder really moved');
  if (withReplacement) files.set(now, UNRELATED);
  return { book, files, trashed, old, now, id: d.id };
}
for (const withReplacement of [false, true]) test(`after a chat-folder move${withReplacement ? ', with a replacement at the new place' : ''}: the question says the approved note is trashed, and it is`, async () => {
  const { forgetQuestion } = await import('../../src/memory/screens');
  const { book, files, trashed, old, now, id } = await movedBook(withReplacement);
  const f = (await book.forgetState(id))!;
  assert.equal(f.state, 'approved', 'the approved copy at the old place is found');
  const [item] = await book.forgetList(); assert.equal(item!.state, 'approved');
  const q = forgetQuestion(book, id, 'x', 'local', undefined, f.state);
  assert.ok(/moves to/.test(q.text) && !/nothing is moved|stays where it is/.test(q.text));
  await q.run();
  assert.deepEqual(trashed, [old]);
  if (withReplacement) assert.equal(files.get(now), UNRELATED, 'the replacement stays');
});

test('the review list\'s Forget asks the same state: a changed or missing note is not said to move to the trash', async () => {
  const { forgetQuestion } = await import('../../src/memory/screens');
  const { book, files, path, id } = await setup();
  files.set(path, UNRELATED);
  let f = (await book.forgetState(id))!; assert.equal(f.state, 'changed');
  assert.ok(!/moves to/.test(forgetQuestion(book, id, 'x', 'local', undefined, f.state).text));
  files.delete(path);
  f = (await book.forgetState(id))!; assert.equal(f.state, 'missing');
  assert.ok(/nothing is moved/.test(forgetQuestion(book, id, 'x', 'local', undefined, f.state).text));
  const cards = (await import('node:fs')).readFileSync('src/ui/memory/cards.ts', 'utf8');
  // Changed by the bound-question rule (Privacy review of a67a2f6d): the whole state goes on to Forget, not only its wording.
  assert.ok(/forgetState\(id\)/.test(cards) && /done, f\)\)/.test(cards), 'the review list words its question from forgetState');
});

test('re-approval uses the same YAML reader: no "approved" that leaves the note asked about again', async () => {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const vault: VaultIO = { read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); }, trash: async p => { files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  // A stand-in reader that knows multi-line quoted values: the opt-out line inside one is not a property.
  const parse = (t: string) => { const out: Record<string, unknown> = {}; const re = /^([\w-]+):\s*("([^"]*)"|.*)$/gm; let m; const flat = t.replace(/"[^"]*"/g, q => q.replace(/\n/g, '\\n')); while ((m = re.exec(flat))) out[m[1]!] = m[2] === 'true' ? true : m[2] === 'false' ? false : m[2]; return out; };
  const book = await MemoryBook.open({ vault, priv: io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck', parseYaml: parse });
  const d = book.draft('Sam likes made-up kites.', typed, ctx); await book.approve(d.id, ctx);
  const path = book.records.file.memories[0]!.path;
  files.set(path, files.get(path)!.replace('crosscheck-context: false\n', 'note: "hello\ncrosscheck-context: false\nworld"\n'));
  assert.equal((await book.usable(ctx)).memories.length, 0);
  const card = (await book.reapprovalCard(d.id, ctx))!;
  const before = files.get(path);
  const r = await book.reapprove(d.id, card.text, ctx);
  // Its other property spans lines, which vault context's line reader can't read for certain, so a repair would not pass: Marc is told.
  assert.deepEqual(r, { ok: false, why: 'properties-unreadable' });
  assert.equal(files.get(path), before, 'nothing written');
  // A plain stripped opt-out is repaired and then used.
  files.set(path, before!.replace('note: "hello\ncrosscheck-context: false\nworld"\n', ''));
  const card2 = (await book.reapprovalCard(d.id, ctx))!;
  assert.equal((await book.reapprove(d.id, card2.text, ctx)).ok, true);
  assert.equal((await book.usable(ctx)).memories.length, 1, 'repaired, so not asked again');
});

// Review of a67a2f6d (Privacy Reviewer, real Obsidian): Forget does no more than its question said, on both paths.
for (const path of ['review list', 'Forget picker'] as const) test(`${path}: the question said the file stays; the approved copy comes back before the press; nothing is trashed, also not by a retry`, async () => {
  const { forgetQuestion } = await import('../../src/memory/screens');
  const { book, files, trashed, path: at, id, settle } = await setup({ failTrash: 0 });
  const approved = files.get(at)!;
  files.set(at, UNRELATED);
  // Both paths word the question from forgetState and pass it on, as cards.ts and forget.ts do.
  const f = path === 'review list' ? (await book.forgetState(id))! : { ...(await book.forgetList())[0]!, ...(await book.forgetState(id))! };
  assert.equal(f.state, 'changed');
  const q = forgetQuestion(book, id, 'x', 'local', undefined, f);
  assert.ok(/stays where it is/.test(q.text));
  files.set(at, approved);
  await q.run(); settle(); await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(trashed, [], 'no trash at all');
  assert.equal(files.get(at), approved);
  assert.equal(book.records.file.memories.some(m => m.id === id), false, 'it is forgotten all the same');
});

test('the question said the approved note moves; its words change before the press: that copy is not trashed', async () => {
  const { forgetQuestion } = await import('../../src/memory/screens');
  const { book, files, trashed, path, id } = await setup();
  const f = (await book.forgetState(id))!; assert.equal(f.state, 'approved');
  const q = forgetQuestion(book, id, 'x', 'local', undefined, f);
  // Corrected in another window to other approved words, after the question was shown.
  const c = book.correct(id, 'Sam likes made-up boats.', ctx)!; assert.equal((await book.approve(c.id, ctx)).ok, true);
  await q.run();
  assert.deepEqual(trashed, []); assert.ok(files.get(path)!.includes('boats'));
});

test('the picker and the review list pass what the question said on to Forget', () => {
  const read = (f: string) => readFileSync(f, 'utf8');
  // Changed by the fresh-words rule (Privacy review of 7ca4945c): the review list words its question from the file as it is now.
  assert.ok(/forgetQuestion\(book, id, now \|\| name, deleted, done, f\)/.test(read('src/ui/memory/cards.ts')) && /f\.state === 'approved' \? f\.words/.test(read('src/ui/memory/cards.ts')));
  assert.ok(/shown: f/.test(read('src/ui/memory/forget.ts')) && /this\.m\.shown/.test(read('src/ui/memory/forget.ts')));
  assert.ok(/book\.forget\(id, deleted, shown\)/.test(read('src/memory/screens.ts')));
});

// Same round, build lead's reviewer (read): each as a permanent test.
test('a re-approval that does not save does not make its words count for a later Forget', async () => {
  const files = new Map<string, string>(), priv = new Map<string, string>(), trashed: string[] = [];
  let failPriv = false;
  const vault: VaultIO = { read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); }, trash: async p => { trashed.push(p); files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { if (failPriv) throw new Error('disk full'); priv.set(n, t); } };
  const book = await MemoryBook.open({ vault, priv: io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck' });
  const d = book.draft('Sam likes made-up kites.', typed, ctx); await book.approve(d.id, ctx);
  const path = book.records.file.memories[0]!.path;
  files.set(path, files.get(path)!.replace('Sam likes made-up kites.', 'Sam likes made-up boats.'));
  const card = (await book.reapprovalCard(d.id, ctx))!;
  failPriv = true;
  const r = await book.reapprove(d.id, card.text, ctx).catch(() => ({ ok: false }));
  assert.equal(r.ok, false);
  failPriv = false;
  await book.forget(d.id, 'system');
  assert.deepEqual(trashed, [], 'the edited file was never approved, so it stays');
});

test('a replacement at the new place and the approved copy at the old: Marc is told both', async () => {
  const { forgetQuestion } = await import('../../src/memory/screens');
  const { book, id } = await movedBook(true);
  // Changed by the one-file rule (Privacy review of 9c7c1e15): Forget tries only the file its question named; the other is reported, not read for trashing.
  const said = await forgetQuestion(book, id, 'x', 'local', undefined, (await book.forgetState(id))!).run();
  assert.ok(/not touched/.test(said), said);
});

test('a file that cannot be read is not "missing": the question does not promise that nothing moves, and nothing does', async () => {
  const { forgetQuestion } = await import('../../src/memory/screens');
  const { book, files, path, id, trashed } = await setup();
  const vault = (book as unknown as { vault: VaultIO }).vault, read = vault.read;
  vault.read = async p => { if (p === path) throw new Error('busy'); return read(p); };
  const f = (await book.forgetState(id))!;
  assert.equal(f.state, 'changed');
  vault.read = read;
  await forgetQuestion(book, id, 'x', 'local', undefined, f).run();
  assert.deepEqual(trashed, []); assert.ok(files.has(path));
});

test('the picker words its question from the fresh state, not the label it listed', () => {
  assert.ok(/text: f\.state === 'approved' \? f\.words/.test(readFileSync('src/ui/memory/forget.ts', 'utf8')));
});

test('the question said the file stays: Forget reads no file, so a read error cannot make it say "couldn\'t move its note to the trash"', async () => {
  const { forgetQuestion } = await import('../../src/memory/screens');
  const { book, files, path, id, trashed } = await setup();
  files.set(path, UNRELATED);
  const f = (await book.forgetState(id))!; assert.equal(f.state, 'changed');
  const vault = (book as unknown as { vault: VaultIO }).vault; let reads = 0; const read = vault.read;
  vault.read = async p => { if (p === path) { reads++; throw new Error('busy'); } return read(p); };
  const said = await forgetQuestion(book, id, 'x', 'local', undefined, f).run();
  assert.equal(reads, 0); assert.deepEqual(trashed, []);
  assert.ok(/left where it is/.test(said) && !/couldn't move/.test(said), said);
});

// Privacy review of e56510f4: two memories that start alike, or differ only on a later line, must be told apart in the list and the question.
test('memories that share a long start or differ only on a later line: the list and the question show every word and the file', async () => {
  const { forgetQuestion } = await import('../../src/memory/screens');
  const { book } = await setup();
  const pre = 'Sam likes made-up sencha tea from the fictional bakery near the old town square every Sunday. ';
  const ids: string[] = [];
  for (const t of [`${pre}Red balloon.`, `${pre}Blue balloon.`, 'Sam has a made-up list.\nFirst: kites.', 'Sam has a made-up list.\nFirst: boats.']) { const d = book.draft(t, typed, ctx); assert.equal((await book.approve(d.id, ctx)).ok, true); ids.push(d.id); }
  const list = await book.forgetList();
  for (const want of ['Red balloon.', 'Blue balloon.', 'First: kites.', 'First: boats.']) assert.equal(list.filter(i => i.text.includes(want)).length, 1, want);
  assert.equal(new Set(list.map(i => i.file)).size, list.length, 'each row names its own file');
  for (const id of ids) {
    const f = (await book.forgetState(id))!;
    const q = forgetQuestion(book, id, f.words, 'local', undefined, f);
    assert.ok(q.text.includes(f.words) && q.text.includes(f.file!), q.text);
  }
  const src = readFileSync('src/ui/memory/forget.ts', 'utf8');
  assert.ok(!/slice\(0, 80\)/.test(src) && /m\.file/.test(src) && /this\.m\.text, this\.deleted/.test(src), 'the picker shows the whole wording and the file');
});

// Privacy review of 9c7c1e15: one confirmation touches only the one file it named, with its words, also on retries.
for (const how of ['named file is there', 'named file vanished before the press', 'named file changed before the press', 'first try fails, retry'] as const) test(`two identical copies after a folder move (${how}): only the named file can move, the other copy is never touched`, async () => {
  const { forgetQuestion } = await import('../../src/memory/screens');
  const { book, files, trashed, old, now, id } = await movedBook(false);
  files.set(now, files.get(old)!);
  const f = (await book.forgetState(id))!;
  assert.equal(f.state, 'approved'); const named = f.file!, other = named === now ? old : now;
  const q = forgetQuestion(book, id, f.words, 'local', undefined, f);
  assert.ok(q.text.includes(named) && !q.text.includes(other));
  const vault = (book as unknown as { vault: VaultIO }).vault, trash = vault.trash;
  if (how === 'named file vanished before the press') files.delete(named);
  if (how === 'named file changed before the press') files.set(named, UNRELATED);
  if (how === 'first try fails, retry') { let n = 0; vault.trash = async (p, w, m) => { if (n++ === 0) throw new Error('busy'); return trash(p, w, m); }; }
  const said = await q.run(); await new Promise(r => setTimeout(r, 30));
  assert.ok(trashed.every(p => p === named), JSON.stringify(trashed));
  assert.ok(files.has(other), 'the other copy stays');
  assert.ok(said.includes(other) && /not touched/.test(said), said);
});

// Build lead's reviewer, same round: the whole dialog surface shows plain text, every line, the file, and direction can't be turned.
test('Forget screens: hidden and direction characters are taken out, lines kept, and the file shown; the filter finds a file name', async () => {
  const { forgetQuestion } = await import('../../src/memory/screens');
  const { shownPlain } = await import('../../src/memory/checks');
  assert.equal(shownPlain('a\u202eb\u200bc\nsecond'), 'abc\nsecond');
  const { book, files, path, id } = await setup();
  files.set(path, '# Tea \u202egnp.\u2066x\nline two');
  const f = (await book.forgetState(id))!;
  assert.ok(!/[\u202a-\u202e\u2066-\u2069\u200b]/.test(f.words + f.name));
  const q = forgetQuestion(book, id, 'a\u202eb', 'local', undefined, f);
  assert.ok(!/[\u202a-\u202e\u2066-\u2069]/.test(q.text));
  const cards = readFileSync('src/ui/memory/cards.ts', 'utf8'), picker = readFileSync('src/ui/memory/forget.ts', 'utf8');
  assert.ok(/shownPlain\(row\.path\)/.test(cards) && /\.path \?\? ''\)/.test(cards), 'review rows show the file');
  assert.ok(/overflow-wrap: anywhere; unicode-bidi: isolate/.test(picker), 'pre-wrap, long words broken, direction isolated');
  assert.ok(/m\.file \?\? ''\)\.toLowerCase\(\)\.includes\(s\)/.test(picker), 'the filter matches the file path');
});

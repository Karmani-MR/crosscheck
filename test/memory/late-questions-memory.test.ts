// Shared memory with a blocked-folder question that arrives late by sync from another computer: memory fails closed
// at every last step (approve, usable, keep without source), on a real late file. Made-up notes only; harness from late-questions.test.ts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { noteLists } from '../../src/app/note-lists';
import { NotesConnector } from '../../src/context/connector';
import { Finder, diskLook, diskReader } from '../../src/context/index';
import { diskStamp, withRaw } from '../../src/context/raw';
import { MemoryBook, type Context, type PrivateIO, type VaultIO } from '../../src/memory';
import { rememberSelection } from '../../src/memory/screens';

const chat = { kind: 'chat', ai: 'codex' } as const, agent = { kind: 'agent' as const, ai: 'codex', folders: ['Away'] };
const moved = 'Away/One.md', text = 'A kayak tour after rain.', none = { open: [], missing: [] };
const roots: string[] = [];
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });
void chat; void agent;

function storage() {
  let saved: unknown;
  return { loadLocalStorage: () => saved, saveLocalStorage: (_key: string, value: unknown) => { saved = value; },
    name: () => `note-questions-${(saved as { id: string }).id}.json` };
}

/** The replacement is already there at startup. Only a late question tells B what happened. */
async function pair() {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'question-sync-')), dir = path.join(root, '.cfg'), a = storage(), b = storage();
  roots.push(root);
  for (const sub of ['Private', 'Away', '.cfg']) fs.mkdirSync(path.join(root, sub));
  fs.writeFileSync(path.join(root, moved), text);
  fs.writeFileSync(path.join(root, 'Private/New.md'), 'replacement');
  const source = noteLists(a, dir);
  source.save(none);
  const lists = noteLists(b, dir);
  lists.save(none);
  const own = path.join(dir, b.name()), foreign = path.join(dir, a.name());
  const shelf = withRaw({ notes: () => [moved, 'Private/New.md'], folders: () => ['Private', 'Away'], links: () => ({}),
    gone: diskLook(root), read: diskReader(root), stamp: diskStamp(root), version: () => 0 });
  const finder = new Finder(shelf, { pause: async () => {}, save: next => lists.save(next) });
  let scans = 0;
  const notes = new NotesConnector(finder, shelf, {
    bounds: () => ({ whole: true, folders: [], excluded: ['Private'], fixed: ['.cfg'], chats: false, ...lists.read(['Private']) }),
    version: () => 0, about: () => ({}), allowed: () => true, always: () => [], unread: lists.unread, current: () => { scans++; return lists.current(); },
  });
  notes.refresh(); await finder.ready();
  const arrive = () => source.save({ open: ['Private'], missing: [] });
  const preview = async () => {
    const opened = await notes.open(chat, moved), user = await notes.openForUser(moved), watch = notes.watch(agent), v = notes.mayUse(moved, text, agent);
    assert.ok(opened && user && v.use === 'yes');
    return {
      pack: () => notes.pack(chat, [{ path: moved, print: opened.print, text: opened.text }]),
      send: () => watch([{ path: moved, print: v.print }]), folder: () => watch([{ folder: 'Away' }]),
      save: () => notes.stillForUser(moved, user.print),
    };
  };
  return { root, dir, own, foreign, lists, finder, notes, arrive, preview, scans: () => scans, restart: () => noteLists(b, dir).read(['Private']) };
}


function memIO() {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const vault: VaultIO = { read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); }, trash: async p => { files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  return { files, priv, vault, io };
}
type Pair = Awaited<ReturnType<typeof pair>>;
const ctxOf = (it: Pair, after?: () => void): Context => ({
  excluded: () => false, ownerNames: ['Sam'], standing: p => it.notes.standing(p),
  openForUser: async p => { const o = await it.notes.openForUser(p); after?.(); return o; },
  stillForUser: (p, print) => it.notes.stillForUser(p, print),
  stillMissing: p => it.notes.ensureQuestionsCurrent() && !it.notes.checking() && it.notes.standing(p) === 'missing',
});
const book = (m: ReturnType<typeof memIO>) => MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck' });
const id = (c: unknown) => (c as { draft: { id: string } }).draft.id;
const SELECT = 'kayak tour after rain';

test('a late question arriving during approve: nothing is stored, and the note then says restart', async () => {
  const it = await pair(), m = memIO(), b = await book(m);
  const card = await rememberSelection(b, ctxOf(it), { selection: SELECT, path: moved, origin: 'marc' });
  assert.notEqual(typeof card, 'string');
  const r = await b.approve(id(card), ctxOf(it, it.arrive));
  assert.equal(r.ok, false);
  assert.equal(b.records.file.memories.length, 0);
  assert.equal(m.files.size, 0, 'no memory note written');
  assert.equal(it.notes.needsRestart(), true);
  assert.equal(it.notes.standing(moved), 'restart');
  assert.equal(typeof await rememberSelection(b, ctxOf(it), { selection: SELECT, path: moved, origin: 'marc' }), 'string', 'no new card after it');
});

test('a late question arriving while memories are read for an AI: none is given out', async () => {
  const it = await pair(), m = memIO(), b = await book(m);
  assert.equal((await b.approve(id(await rememberSelection(b, ctxOf(it), { selection: SELECT, path: moved, origin: 'marc' })), ctxOf(it))).ok, true);
  const ready = await b.usable(ctxOf(it));
  assert.equal(ready.memories.length, 1);
  // Arrives after usable() and before the sender's last step.
  it.arrive();
  assert.equal(b.stillUsable(ready.memories, ctxOf(it), ready.prints).memories.length, 0, 'the sender\'s last step drops it');
  assert.equal((await b.usable(ctxOf(it))).memories.length, 0);
  // And arriving inside usable() itself.
  const it2 = await pair(), m2 = memIO(), b2 = await book(m2);
  assert.equal((await b2.approve(id(await rememberSelection(b2, ctxOf(it2), { selection: SELECT, path: moved, origin: 'marc' })), ctxOf(it2))).ok, true);
  assert.equal((await b2.usable(ctxOf(it2, it2.arrive))).memories.length, 0);
});

test('a late question blocks keeping a memory whose source is gone, and keeping one whose source is back', async () => {
  const it = await pair(), m = memIO(), b = await book(m);
  assert.equal((await b.approve(id(await rememberSelection(b, ctxOf(it), { selection: SELECT, path: moved, origin: 'marc' })), ctxOf(it))).ok, true);
  const mem = b.records.file.memories[0]!;
  it.arrive();
  assert.equal(await b.keepAfterSourceRemoved(mem.id, ctxOf(it)), 'excluded');
  assert.equal(mem.keptWithoutSource, undefined);
  assert.equal((await b.usable(ctxOf(it))).memories.length, 0);
});

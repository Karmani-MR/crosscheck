// Memory stores or sends nothing from a note on a path-only yes. The last step is the connector's stillForUser,
// with nothing awaited after it. Here another program moves the source into an excluded folder at the worst moment. Made-up notes only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { NotesConnector, type Rules } from '../../src/context/connector';
import type { Who } from '../../src/context/contract';
import type { Bounds } from '../../src/context/gate';
import { Finder } from '../../src/context/index';
import { withRaw } from '../../src/context/raw';
import { shelfOf } from '../context/vault';
import { MemoryBook, type Context, type PrivateIO, type Source, type VaultIO } from '../../src/memory';
import { rememberSelection } from '../../src/memory/screens';

const CODEX: Who = { kind: 'chat', ai: 'codex' };
const FACT = 'every kayak tour is cancelled with a full refund';
const counting = (shelf: { files: Record<string, string> }) => { let last = '', n = 0; return () => { const now = Object.keys(shelf.files).join('\n'); if (now !== last) { last = now; n++; } return n; }; };
const hooks: { mid?: () => void } = {};
function setup() {
  const shelf = shelfOf({ 'Shop/Rain.md': `# Rain\n\nIn a thunderstorm ${FACT}.`, 'Private/Diary.md': '# Diary\n\nmade-up' });
  const b: Bounds = { whole: true, folders: [], excluded: ['Private'], fixed: [], missing: [], chats: false };
  const rules: Rules = { bounds: () => b, about: () => ({}), allowed: ai => ai === 'codex', always: () => [], version: () => 0 };
  const below = withRaw({ ...shelf, stamp: path => shelf.files[path], notes: () => shelf.notes(), folders: () => shelf.folders(), read: async (p, may) => { const r = await shelf.read(p, may); const h = hooks.mid; if (h && p === 'Shop/Rain.md') { hooks.mid = undefined; h(); } return r; }, version: counting(shelf) });
  const finder = new Finder(below, { pause: async () => {} });
  const notes = new NotesConnector(finder, below, rules);
  // Another program moves the note into the excluded folder; Obsidian hasn't told the finder yet.
  const moveAway = () => { const f = shelf.files as Record<string, string>; f['Private/Rain.md'] = f['Shop/Rain.md']!; delete f['Shop/Rain.md']; };
  return { shelf, finder, notes, moveAway };
}
function memIO() {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const vault: VaultIO = { read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); }, trash: async p => { files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  return { files, priv, vault, io };
}
const ctxOf = (it: ReturnType<typeof setup>, after?: () => void): Context => ({
  excluded: () => false, ownerNames: ['Sam'],
  standing: p => it.notes.standing(p),
  openForUser: async p => { const o = await it.notes.openForUser(p); after?.(); return o; },
  stillForUser: (p, print) => it.notes.stillForUser(p, print),
  stillMissing: p => it.notes.ensureQuestionsCurrent() && !it.notes.checking() && it.notes.standing(p) === 'missing',
});
const open = (m: ReturnType<typeof memIO>) => MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck' });

test('a source moved into an excluded folder during approve is not stored, though mayRead still says yes', async () => {
  const it = setup(); await it.finder.ready();
  const m = memIO(), b = await open(m);
  const card = await rememberSelection(b, ctxOf(it), { selection: FACT, path: 'Shop/Rain.md', origin: 'marc' });
  assert.notEqual(typeof card, 'string');
  let moved = false;
  const ctx = ctxOf(it, () => { if (!moved) { moved = true; it.moveAway(); } });
  const r = await b.approve((card as unknown as { draft: { id: string } }).draft.id, ctx);
  assert.equal(moved, true);
  assert.deepEqual(r, { ok: false, why: 'changed-while-saving' });
  assert.equal(b.records.file.memories.length, 0, 'nothing in the records');
  assert.equal([...m.files.keys()].length, 0, 'no memory note written');
  assert.equal([...m.priv.values()].some(v => v.includes('Shop/Rain.md')), false);
});

test('a memory whose source moves away just before sending is not given out', async () => {
  const it = setup(); await it.finder.ready();
  const m = memIO(), b = await open(m);
  const card = await rememberSelection(b, ctxOf(it), { selection: FACT, path: 'Shop/Rain.md', origin: 'marc' });
  assert.equal((await b.approve((card as unknown as { draft: { id: string } }).draft.id, ctxOf(it))).ok, true);
  assert.equal((await b.usable(ctxOf(it))).memories.length, 1, 'usable while nothing changed');
  // The move lands after usable() opened the source and before it hands memories back.
  const u = await b.usable(ctxOf(it, it.moveAway));
  assert.equal(u.memories.length, 0, 'not given out on a path-only yes');
  assert.deepEqual(u.needsApproval.map(n => n.why), ['source-excluded']);
  // And the sender's own last step catches it too.
  assert.equal(b.stillUsable((await b.usable(ctxOf(it))).memories, ctxOf(it), new Map()).memories.length, 0);
});

test('a note that changes while it is read: neither version is stored, and words only in the new one are refused', async () => {
  const it = setup(); await it.finder.ready();
  const m = memIO(), b = await open(m);
  const card = await rememberSelection(b, ctxOf(it), { selection: FACT, path: 'Shop/Rain.md', origin: 'marc' });
  const NEW = 'SECRET-NEW-VERSION-NEVER-SEEN';
  // During approve's reading the note gets a new version that Marc never saw.
  hooks.mid = () => { (it.shelf.files as Record<string, string>)['Shop/Rain.md'] = `# Rain\n\nIn a thunderstorm ${FACT}. ${NEW}`; };
  const r = await b.approve((card as unknown as { draft: { id: string } }).draft.id, ctxOf(it));
  assert.equal(hooks.mid, undefined, 'the change happened during the read');
  assert.equal(r.ok, false, 'stored from a note that changed while it was read');
  assert.equal(b.records.file.memories.length, 0);
  assert.equal([...m.files.values(), ...m.priv.values()].some(v => v.includes(NEW)), false);
  // Remember this on words that only the unseen new version has.
  (it.shelf.files as Record<string, string>)['Shop/Rain.md'] = `# Rain\n\nIn a thunderstorm ${FACT}.`;
  hooks.mid = () => { (it.shelf.files as Record<string, string>)['Shop/Rain.md'] = `# Rain\n\n${NEW}`; };
  assert.equal(typeof await rememberSelection(b, ctxOf(it), { selection: NEW, path: 'Shop/Rain.md', origin: 'marc' }), 'string', 'a card for words he never saw');
  assert.equal(hooks.mid, undefined, 'the second change happened during the read');
  assert.equal([...m.files.values(), ...m.priv.values()].some(v => v.includes(NEW)), false);
});

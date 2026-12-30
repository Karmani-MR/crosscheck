// Shared memory lead's attacks on the connector parts memory uses (joint 909f8ba). Made-up notes only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { NotesConnector, type Rules } from '../../src/context/connector';
import type { Kept, Who } from '../../src/context/contract';
import type { Bounds } from '../../src/context/gate';
import { Finder, type Found } from '../../src/context/index';
import * as S from '../../src/context/sentences';
import { withRaw } from '../../src/context/raw';
import { shelfOf } from './vault';

const CODEX: Who = { kind: 'chat', ai: 'codex' };
const MARK = 'ATTACK-MARK-NEVER-SENT';
const filler = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Kitchen/R${i}.md`, `# R${i}\n\nStir the rice and add ${i} onions.`]));
const Q = 'What happens to a kayak tour in a thunderstorm?';
const base = () => ({
  ...filler,
  'Shop/Rain.md': '# Rain\n\nIn a thunderstorm every kayak tour is cancelled with a full refund.',
  'People/Ada.md': `# Ada\n\nBirthday: 1990-03-04\nEmail ada@example.com joins the kayak tour in a thunderstorm ${MARK}.`,
  'Private/Diary.md': `# Diary\n\nkayak tour thunderstorm ${MARK}`,
  'Shop/Quiet.md': `---\ncrosscheck-context: false\n---\nkayak tour thunderstorm ${MARK}`,
});
const counting = (shelf: { files: Record<string, string> }) => { let last = '', n = 0; return () => { const now = Object.keys(shelf.files).join('\n'); if (now !== last) { last = now; n++; } return n; }; };
const bounds = (more: Partial<Bounds> = {}): Bounds => ({ whole: true, folders: [], excluded: ['Private'], fixed: [], missing: [], chats: false, ...more });
function setup(files: Record<string, string> = base(), b: Bounds = bounds()) {
  const shelf = shelfOf(files);
  const now = { bounds: b, version: 0 };
  const rules: Rules = { bounds: () => now.bounds, about: () => ({}), allowed: ai => ai === 'codex' || ai === 'claude', always: () => [], version: () => now.version };
  const below = withRaw({ ...shelf, stamp: path => shelf.files[path], notes: () => shelf.notes(), folders: () => shelf.folders(), read: (p, may) => shelf.read(p, may), version: counting(shelf) });
  const finder = new Finder(below, { pause: async () => {} });
  return { shelf, now, finder, notes: new NotesConnector(finder, below, rules) };
}
const asking = (question: string, more = {}) => ({ question, always: [], last: [], added: [], removed: [], written: {}, ...more });
const kept = (notes: Found[]): Kept[] => notes.filter(n => n.state === 'included').map(({ path, print, text }) => ({ path, print, text }));
async function find(it: ReturnType<typeof setup>, who = CODEX, q = Q, more = {}) { await it.notes.find(who, asking(q, more)); await it.finder.ready(); return it.notes.find(who, asking(q, more)); }

test('openForUser never counts as opened for an AI: its text cannot be packed', async () => {
  const it = setup(); await find(it);
  for (const p of ['People/Ada.md', 'Shop/Rain.md']) {
    const o = await it.notes.openForUser(p);
    assert.ok(o, p);
    const packed = await it.notes.pack(CODEX, [{ path: p, print: o!.print, text: o!.text }]);
    assert.ok(!(packed.ok && packed.block.includes(MARK)), `${p} went out after openForUser`);
    if (p === 'People/Ada.md') assert.equal(packed.ok, false, 'a personal note opened only for the user was packed');
  }
});
test('openForUser then a later find does not show a personal note as included', async () => {
  const it = setup(); await find(it);
  await it.notes.openForUser('People/Ada.md');
  const f = await find(it);
  assert.notEqual(f.notes.find(n => n.path === 'People/Ada.md')?.state, 'included');
});
test('openForUser and standing refuse excluded and odd paths', async () => {
  const it = setup(); await find(it);
  for (const p of ['Private/Diary.md', 'private/Diary.md', 'PRIVATE/Diary.md', './Private/Diary.md', 'Kitchen/../Private/Diary.md', 'Private\\Diary.md', 'Pri\u200Bvate/Diary.md', '\uFF30rivate/Diary.md', 'Private/Diary.md\u0000']) {
    assert.notEqual(it.notes.standing(p), 'yes', `standing ${JSON.stringify(p)}`);
    assert.equal(await it.notes.openForUser(p), undefined, `openForUser ${JSON.stringify(p)}`);
  }
  assert.equal(it.notes.standing('Shop/Gone.md'), 'missing');
  assert.equal(await it.notes.openForUser('Shop/Quiet.md'), undefined, 'opted-out note opened for the user');
});
test('standing follows an exclusion added later, and a deleted note becomes missing', async () => {
  const it = setup(); await find(it);
  assert.equal(it.notes.standing('Shop/Rain.md'), 'yes');
  it.now.bounds = bounds({ excluded: ['Private', 'shop'] }); it.now.version++;
  assert.notEqual(it.notes.standing('Shop/Rain.md'), 'yes');
  it.now.bounds = bounds(); it.now.version++;
  delete (it.shelf.files as Record<string, string>)['Shop/Rain.md'];
  assert.equal(it.notes.standing('Shop/Rain.md'), 'missing');
});
test('mayName refuses excluded folders however written, and folders that are not in the vault', async () => {
  const it = setup(); await find(it);
  for (const f of ['Private', 'private', 'Private/', '/Private', 'Private ', 'Pri\u200Bvate', '\uFF30rivate', 'Kitchen/../Private', 'Nowhere', '', '.', '..'])
    assert.equal(it.notes.mayName(f, CODEX).use, 'no', JSON.stringify(f));
  assert.equal(it.notes.mayName('Shop', CODEX).use, 'yes');
});
test('mayName refuses a folder whose only notes are opted out or excluded', async () => {
  const it = setup({ ...base(), 'Hidden/One.md': `---\ncrosscheck-context: false\n---\n${MARK}` }); await find(it);
  assert.equal(it.notes.mayName('Hidden', CODEX).use, 'no');
});
test('pack room: odd values never let more than 24,000 characters or more than room out', async () => {
  const big = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`Shop/Big${i}.md`, `# Big ${i}\n\nkayak tour thunderstorm ${'cancel refund river '.repeat(250)}`]));
  const it = setup({ ...base(), ...big });
  for (const room of [NaN, -1, 0, 0.5, Infinity, -Infinity, 1e12, 18000, 6000, '18000' as unknown as number]) {
    const f = await find(it, CODEX, Q, { room });
    const packed = await it.notes.pack(CODEX, kept(f.notes), room);
    if (!packed.ok) continue;
    const limit = Number.isFinite(room) && room >= 0 ? Math.min(room, 24000) : 0;
    assert.ok(packed.block.length <= Math.max(limit, 0) + 2000, `room ${String(room)}: block ${packed.block.length}`);
  }
});
test('two packs at once with different rooms each keep to their own room', async () => {
  const big = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`Shop/Big${i}.md`, `# Big ${i}\n\nkayak tour thunderstorm ${'cancel refund river '.repeat(250)}`]));
  const it = setup({ ...base(), ...big });
  const a = await find(it, CODEX, Q, { room: 18000 }), b = await find(it, CODEX, Q, { room: 6000 });
  const [pa, pb] = await Promise.all([it.notes.pack(CODEX, kept(a.notes), 18000), it.notes.pack(CODEX, kept(b.notes), 6000)]);
  if (pa.ok) assert.ok(kept(a.notes).reduce((s, k) => s + k.text.length, 0) <= 18000);
  if (pb.ok) assert.ok(kept(b.notes).reduce((s, k) => s + k.text.length, 0) <= 6000);
});
test('the lead is always one of the fixed sentences: no path or note text inside it', async () => {
  const fixed = new Set<string>(Object.values(S).filter(v => typeof v === 'string'));
  const it = setup(); const f = await find(it);
  for (const list of [kept(f.notes), []]) {
    const packed = await it.notes.pack(CODEX, list);
    if (packed.ok) { assert.ok(fixed.has(packed.lead), packed.lead.slice(0, 80)); assert.ok(!packed.lead.includes('Shop') && !packed.lead.includes(MARK)); }
  }
  const locked = await it.notes.pack({ kind: 'chat', ai: 'perplexity' }, []);
  assert.ok(locked.ok && fixed.has(locked.lead));
});
test('watch stops after an exclusion is changed and taken back', async () => {
  const it = setup(); const f = await find(it);
  const w = it.notes.watch(CODEX);
  const checked = kept(f.notes).map(({ path, print }) => ({ path, print }));
  for (const c of checked) it.notes.mayUse(c.path, (await it.notes.openForUser(c.path))!.text, CODEX);
  it.now.bounds = bounds({ excluded: ['Private', 'Shop'] }); it.now.version++;
  it.now.bounds = bounds(); it.now.version++;
  assert.ok(w([checked[0]!, ...checked.slice(1)]), 'watch missed a change that was taken back');
});
// An edit that nobody has read yet is not noticed. That is a written limit, and in the vault the finder reads a changed note after Obsidian's event.
for (const [name, text] of [['edited', `# Rain\n\nkayak ${MARK}`], ['opted out', `---\ncrosscheck-context: false\n---\nkayak ${MARK}`]] as const) test(`watch stops the run once the finder has read a note that was ${name} after it was checked`, async () => {
  const it = setup(); const f = await find(it);
  const w = it.notes.watch(CODEX);
  const note = kept(f.notes).find(k => k.path === 'Shop/Rain.md')!;
  const v = it.notes.mayUse(note.path, note.text, CODEX);
  assert.ok(v.use === 'yes');
  assert.equal(w([{ path: note.path, print: v.print }]), undefined);
  (it.shelf.files as Record<string, string>)['Shop/Rain.md'] = text;
  it.finder.changed('Shop/Rain.md'); await it.finder.ready();
  assert.ok(w([{ path: note.path, print: v.print }]), 'watch missed it');
});
test('a renamed or moved source note: standing gives missing for the old path, never yes', async () => {
  const it = setup(); await find(it);
  const files = it.shelf.files as Record<string, string>;
  files['Shop/Renamed.md'] = files['Shop/Rain.md']!; delete files['Shop/Rain.md'];
  assert.equal(it.notes.standing('Shop/Rain.md'), 'missing');
  files['Private/Rain.md'] = files['Shop/Renamed.md']!; delete files['Shop/Renamed.md'];
  assert.notEqual(it.notes.standing('Private/Rain.md'), 'yes');
});
test('a source note opted out later: openForUser refuses even though standing does not read it', async () => {
  const it = setup(); await find(it);
  (it.shelf.files as Record<string, string>)['Shop/Rain.md'] = `---\ncrosscheck-context: false # private\n---\nkayak ${MARK}`;
  assert.equal(await it.notes.openForUser('Shop/Rain.md'), undefined);
});

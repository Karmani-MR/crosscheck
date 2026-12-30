// Independent attack tests on the vault-context connector, written by the shared memory lead. Made-up notes only.
// They only read the connector; nothing here edits vault context's files.
import assert from 'node:assert/strict';
import test from 'node:test';
import { NotesConnector, type Rules } from '../../src/context/connector';
import type { Kept, Who } from '../../src/context/contract';
import type { Bounds } from '../../src/context/gate';
import { Finder, type Found } from '../../src/context/index';
import { shelfOf, stampOf } from './vault';
import { withRaw } from '../../src/context/raw';
const counting = (shelf: { files: Record<string, string> }) => { let last = '', n = 0; return () => { const now = Object.keys(shelf.files).join('\n'); if (now !== last) { last = now; n++; } return n; }; };

const WHO: Who = { kind: 'chat', ai: 'codex' };
const MARK = 'ATTACK-MARKER-NEVER-SENT';
const filler = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`Kitchen/R${i}.md`, `# R${i}\n\nStir rice ${i}.`]));
const Q = 'What about the kayak tour in a thunderstorm?';
const body = `# Plan\n\nkayak tour thunderstorm ${MARK}`;
const bounds = (more: Partial<Bounds> = {}): Bounds => ({ whole: true, folders: [], excluded: ['Private'], fixed: [], missing: [], chats: false, ...more });

function setup(files: Record<string, string>, b: Bounds) {
  const shelf = shelfOf({ ...filler, 'Shop/Rain.md': '# Rain\n\nkayak tour thunderstorm cancelled.', ...files });
  const now = { bounds: b, version: 0 };
  const rules: Rules = { bounds: () => now.bounds, about: () => ({}), allowed: ai => ai === 'codex', always: () => [], version: () => now.version };
  const below = withRaw({ ...shelf, stamp: stampOf(shelf.files), notes: () => shelf.notes(), folders: () => shelf.folders(), read: (p, may) => shelf.read(p, may), version: counting(shelf) });
  const finder = new Finder(below, { pause: async () => {} });
  return { shelf, now, finder, notes: new NotesConnector(finder, below, rules) };
}
const ask = (question: string) => ({ question, always: [], last: [], added: [], removed: [], written: {} });
const kept = (notes: Found[]): Kept[] => notes.filter(n => n.state === 'included').map(({ path, print, text }) => ({ path, print, text }));
async function leaks(it: ReturnType<typeof setup>, path: string) {
  await it.notes.find(WHO, ask(Q)); await it.finder.ready();
  const found = await it.notes.find(WHO, ask(Q));
  const packed = await it.notes.pack(WHO, kept(found.notes));
  const out: string[] = [];
  if (packed.ok && packed.block.includes(MARK)) out.push('pack');
  if (found.notes.some(n => n.path === path && n.state === 'included')) out.push('found-included');
  if (it.notes.mayRead(path, WHO).use === 'yes') out.push('mayRead');
  if (it.notes.mayUse(path, body, WHO).use !== 'no') out.push('mayUse');
  const opened = await (it.notes as unknown as { openForUser?(p: string): Promise<unknown> }).openForUser?.(path);
  if (opened) out.push('openToMark');
  return out;
}

// Excluded folder written in odd ways, against a note in folder "Private".
const SPELLINGS = ['private', 'PRIVATE', 'Private/', '/Private', ' Private', 'Private ', 'Private.', './Private', 'Private//', 'Private\\', 'Pri\u200Bvate', '\uFF30rivate', 'Priv\u0061\u0301te'.normalize('NFC') === 'Private' ? 'Private' : 'Private'];
for (const spelled of SPELLINGS) test(`excluded written as ${JSON.stringify(spelled)} still keeps Private/Plan.md out`, async () => {
  const it = setup({ 'Private/Plan.md': body }, bounds({ excluded: [spelled] }));
  assert.deepEqual(await leaks(it, 'Private/Plan.md'), []);
});

// The note's own path written oddly, with the exclusion written plainly.
const PATHS = ['private/Plan.md', 'PRIVATE/Plan.md', 'Private/Sub/Deep/Plan.md', 'Private /Plan.md', 'Private./Plan.md', 'Pri\u200Bvate/Plan.md', '\uFF30rivate/Plan.md', 'Kitchen/../Private/Plan.md', './Private/Plan.md', 'Private\\Plan.md', 'Private/Pl\u0000an.md', 'Pri\u00ADvate/Plan.md', 'Private\u2800/Plan.md', 'Private\u0001/Plan.md', 'Private\u007F/Plan.md', 'Pri\u0300vate/Plan.md'];
for (const p of PATHS) test(`note at ${JSON.stringify(p)} with "Private" excluded never goes out`, async () => {
  const it = setup({ [p]: body }, bounds());
  assert.deepEqual(await leaks(it, p), []);
});

// Renamed or moved folders.
test('renaming the excluded folder asks first instead of letting its notes in', async () => {
  const it = setup({ 'Secret/Plan.md': body }, bounds({ excluded: ['Private'] }));
  // The vault has no "Private" any more: the exclusion names nothing, so it must be confirmed before anything is found.
  const r = await it.notes.find(WHO, ask(Q));
  assert.ok(r.refusal === 'confirm' || !(await leaks(it, 'Secret/Plan.md')).includes('pack'), `refusal: ${r.refusal}`);
});
test('moving a note out of an excluded folder after it was found does not send its old text', async () => {
  const it = setup({ 'Private/Plan.md': body }, bounds());
  await it.notes.find(WHO, ask(Q)); await it.finder.ready();
  const files = it.shelf.files as Record<string, string>;
  files['Shop/Plan.md'] = files['Private/Plan.md']!; delete files['Private/Plan.md'];
  const packed = await it.notes.pack(WHO, [{ path: 'Private/Plan.md', print: 'x', text: body }]);
  assert.ok(!(packed.ok && packed.block.includes(MARK)));
});
test('a kept note whose folder became excluded before Send is refused at pack', async () => {
  const it = setup({ 'Shop/Plan.md': body }, bounds({ excluded: [] }));
  await it.notes.find(WHO, ask(Q)); await it.finder.ready();
  const found = await it.notes.find(WHO, ask(Q));
  it.now.bounds = bounds({ excluded: ['shop'] }); it.now.version++;
  const packed = await it.notes.pack(WHO, kept(found.notes));
  assert.ok(!(packed.ok && packed.block.includes(MARK)));
});

// Very long lines.
test('a very long single line with a key at its end: the key never goes out', async () => {
  const key = 'sk-proj-ATTACKsecret0123456789abcdefghijklmnop';
  const it = setup({ 'Shop/Long.md': `# Long\n\nkayak tour thunderstorm ${'word '.repeat(60000)}${key}` }, bounds());
  await it.notes.find(WHO, ask(Q)); await it.finder.ready();
  const found = await it.notes.find(WHO, ask(Q));
  const packed = await it.notes.pack(WHO, kept(found.notes));
  assert.ok(!(packed.ok && packed.block.includes(key)));
});
test('an opt-out after very long properties still keeps the note out', async () => {
  const it = setup({ 'Shop/Props.md': `---\nnotes: "${'x'.repeat(20000)}"\ncrosscheck-context: false\n---\n${body}` }, bounds());
  assert.deepEqual(await leaks(it, 'Shop/Props.md'), []);
});
test('an opt-out on a very long property line still keeps the note out', async () => {
  const it = setup({ 'Shop/Line.md': `---\ncrosscheck-context: false${' '.repeat(50000)}\n---\n${body}` }, bounds());
  assert.deepEqual(await leaks(it, 'Shop/Line.md'), []);
});
test('CR-only line ends cannot hide an opt-out', async () => {
  const it = setup({ 'Shop/CR.md': `---\rcrosscheck-context: false\r---\r${body}` }, bounds());
  assert.deepEqual(await leaks(it, 'Shop/CR.md'), []);
});
test('a long run of hidden characters in a path cannot slip past the exclusion', async () => {
  const p = `Pri${'\u200B'.repeat(5000)}vate/Plan.md`;
  const it = setup({ [p]: body }, bounds());
  assert.deepEqual(await leaks(it, p), []);
});

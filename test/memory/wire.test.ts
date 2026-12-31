// The one memory function chats and agents share. Made-up memories only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryBook, type VaultIO, type PrivateIO, type Source } from '../../src/memory';
import { checkSent, leadWith, MemoryWire, MEMORY_CHANGED, MEMORY_UNSEEN, withMemory } from '../../src/memory/wire';
import { MEMORIES_ONLY, NOTES_ONLY, WITH_BOTH, WITH_NOTES, WITHOUT_BOTH, WITHOUT_BOTH_LOCKED, WITHOUT_NOTES, WITHOUT_NOTES_LOCKED } from '../../src/context/sentences';
import { agentText } from '../../src/app/agent-packet';
import { MEMORIES_ONLY_NOTES_LOCKED, WITH_MEMORIES } from '../../src/memory/block';

const typed: Source = { kind: 'typed', path: '', origin: 'marc' };
const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
async function setup(facts: string[], on: (ai: string) => boolean = () => true) {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const vault: VaultIO = { read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); }, trash: async p => { files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  const book = await MemoryBook.open({ vault, priv: io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck' });
  const ids: string[] = [];
  for (const f of facts) { const d = book.draft(f, typed, ctx); const r = await book.approve(d.id, ctx); assert.equal(r.ok, true); ids.push(d.id); }
  const wire = new MemoryWire(book, ctx, on); await wire.refresh();
  return { book, wire, ids };
}
const ABOUT_ME = 'Tell me everything you know about me';

test('the leads: memory swaps each notes lead for the one that also speaks of memories; locked AIs stay without', () => {
  assert.equal(leadWith(WITH_NOTES, true), WITH_BOTH);
  assert.equal(leadWith(WITH_NOTES, false), NOTES_ONLY);
  assert.equal(leadWith(WITHOUT_NOTES, true), MEMORIES_ONLY);
  assert.equal(leadWith(WITHOUT_NOTES, false), WITHOUT_BOTH);
  assert.equal(leadWith(undefined, true), MEMORIES_ONLY);
  // Changed by the Perplexity-memory opt-in rule (Marc, Dec 30): `true` only comes with a real block for an AI allowed memories but locked for notes.
  assert.equal(leadWith(WITHOUT_NOTES_LOCKED, true), MEMORIES_ONLY_NOTES_LOCKED, 'memories allowed, notes still locked');
  assert.equal(leadWith(WITHOUT_NOTES_LOCKED, false), WITHOUT_BOTH_LOCKED, 'no block: still says no notes or memories');
});

test('Codex and Claude get the same memories with their sources for "tell me everything you know about me"', async () => {
  const { wire } = await setup(['Sam likes made-up green tea.', 'Sam studies made-up finance.']);
  const codex = wire.prepare({ question: ABOUT_ME, ai: 'codex' }), claude = wire.prepare({ question: ABOUT_ME, ai: 'claude' });
  assert.ok(codex.block.includes('Sam likes made-up green tea.') && codex.block.includes('Sam studies made-up finance.'));
  assert.equal(codex.block, claude.block, 'the same block, word for word');
  assert.deepEqual(codex.picked.map(p => [p.text, p.sentSource]), claude.picked.map(p => [p.text, p.sentSource]));
  assert.ok(codex.picked.every(p => p.sentSource), 'each with where it came from');
});

test('an AI whose switch is off, or a locked-off AI, gets no memory', async () => {
  const { wire } = await setup(['Sam likes made-up jazz.'], ai => ai === 'claude' || ai === 'perplexity');
  assert.equal(wire.prepare({ question: ABOUT_ME, ai: 'codex' }).block, '', 'switch off');
  assert.equal(wire.prepare({ question: ABOUT_ME, ai: 'perplexity' }).block, '', 'locked off even with its switch on');
  assert.notEqual(wire.prepare({ question: ABOUT_ME, ai: 'claude' }).block, '');
});

test('Forget between showing and sending: nothing old goes, and the last check says so', async () => {
  const { book, wire, ids } = await setup(['Sam likes made-up chess.']);
  const shown = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  // Changed by the lead-and-slot rule (build lead's reviewer, review of ea180b10): a block goes only with its memory lead, right before the question.
  const packet = `${MEMORIES_ONLY}\n\n${shown.block}\n\nQuestion from the user:\n${ABOUT_ME}`;
  // Changed by the slot rule (review of fcd9a068): checkSent compares with the text Crosscheck would build now.
  assert.equal(checkSent(packet, packet, shown, true), '');
  const p = book.forget(ids[0]!, 'local');
  assert.equal(shown.still(), MEMORY_CHANGED, 'the last check before the text leaves');
  const now = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  assert.equal(now.block, '', 'not picked any more, without waiting for a refresh');
  const builtNow = `${WITHOUT_NOTES}\n\nQuestion from the user:\n${ABOUT_ME}`;
  assert.equal(checkSent(packet, builtNow, now, true), MEMORY_CHANGED, 'the shown text still holds it, so nothing is sent');
  await p;
});

test('at Send: a block must be exactly today\'s and seen; none is his choice; two blocks never pass', async () => {
  const { wire } = await setup(['Sam likes made-up rowing.']);
  const m = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  // Changed by the slot rule (review of fcd9a068): each is checked against the text built now.
  // Changed by the lead-and-slot rule (build lead's reviewer, review of ea180b10): built texts carry the memory lead and the question slot.
  const q = `\n\nQuestion from the user:\n${ABOUT_ME}`, built = `${MEMORIES_ONLY}\n\n${m.block}${q}`;
  assert.equal(checkSent('no memory here', built, m, false), '', 'he took the block out');
  assert.equal(checkSent(built, built, m, false), MEMORY_UNSEEN, 'memories go only in a text he looked at');
  assert.equal(checkSent(`${MEMORIES_ONLY}\n\n${m.block.replace('rowing', 'sailing')}${q}`, built, m, true), MEMORY_CHANGED, 'an edited block');
  assert.equal(checkSent(`${MEMORIES_ONLY}\n\n${m.block}\n${m.block}${q}`, built, m, true), MEMORY_CHANGED);
});

test('withMemory adds one memory part after the notes and the lead for both; nothing when no memory goes', async () => {
  const { wire } = await setup(['Sam likes made-up maps.']);
  const m = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  const c = withMemory({ lead: WITH_NOTES, parts: [{ name: 'notes' as const, block: '<n>' }], pieces: [], placed: [] }, m)!;
  assert.deepEqual(c.parts.map(p => p.name), ['notes', 'memory']);
  assert.equal(c.lead, WITH_BOTH);
  const none = { lead: WITH_NOTES, parts: [], pieces: [], placed: [] };
  assert.equal(withMemory(none, { ...m, block: '' }), none);
});

test('an agent\'s text holds the same block, with the memory sentence, before the task', async () => {
  const { wire } = await setup(['Sam likes made-up tea.']);
  const m = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  const { text } = agentText({ name: 'Helper', job: '', instructions: '' }, ABOUT_ME, { files: [], folders: [] } as never, { texts: [], left: 0 }, m.block);
  assert.ok(text.includes(`${WITH_MEMORIES}\n\n${m.block}\n\nTask from the user:`));
  const plain = agentText({ name: 'Helper', job: '', instructions: '' }, ABOUT_ME, { files: [], folders: [] } as never, { texts: [], left: 0 }).text;
  assert.ok(!plain.includes('MEMORY-'), 'no memory, no block');
});

test('memory follows the one lock with notes, including an address that hides Perplexity (staging locked.ts)', async () => {
  const { wire } = await setup(['Sam likes made-up hiking.']);
  assert.equal(wire.prepare({ question: ABOUT_ME, ai: 'own-1', info: { address: 'https://api.example.com/%70erplexity', model: 'some-model' } }).block, '');
  assert.equal(wire.prepare({ question: ABOUT_ME, ai: 'own-1', info: { address: 'not a url', model: 'some-model' } }).block, '', 'an unreadable address is locked');
  assert.notEqual(wire.prepare({ question: ABOUT_ME, ai: 'own-1', info: { address: 'https://api.example.com/v1', model: 'some-model' } }).block, '');
});

// Review of f0f29c5a, items 6-11. Each one a permanent test.
import { buildPacket } from '../../src/app/packet';
import { normalSettings, switchSaver } from '../../src/memory/settings';
const page = { title: 'Test', goal: '', sample: false, decisions: [], questions: [], next: [], turns: [] } as never;

test('6: no memory, typed ones too, while the connector is missing or an exclusions question is open; and the last check says so', async () => {
  const { book } = await setup(['Sam drinks made-up oolong.']);
  let ready = false;
  const wire = new MemoryWire(book, ctx, () => true, () => ready);
  await wire.refresh();
  assert.equal(wire.prepare({ question: ABOUT_ME, ai: 'codex' }).block, '', 'not ready at refresh: nothing read');
  ready = true; await wire.refresh();
  const m = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  assert.notEqual(m.block, '');
  ready = false;
  assert.equal(wire.prepare({ question: ABOUT_ME, ai: 'codex' }).block, '', 'not ready at prepare');
  assert.equal(m.still(), MEMORY_CHANGED, 'not ready at the last check');
  const throws = new MemoryWire(book, ctx, () => true, () => { throw new Error('gone'); });
  await throws.refresh();
  assert.equal(throws.prepare({ question: ABOUT_ME, ai: 'codex' }).block, '', 'a check that throws is a no');
});

test('7: the last check re-reads his switch and the lock with fresh information about the AI', async () => {
  const { book } = await setup(['Sam likes made-up kayaks.']);
  let on = true, address = 'https://api.example.com/v1';
  const wire = new MemoryWire(book, ctx, () => on, () => true, () => ({ address }));
  await wire.refresh();
  const a = wire.prepare({ question: ABOUT_ME, ai: 'own-1', info: { address, model: 'm' } });
  assert.notEqual(a.block, ''); assert.equal(a.still(), '');
  on = false; assert.equal(a.still(), MEMORY_CHANGED, 'switched off after Send');
  on = true; address = 'https://api.example.com/%70erplexity';
  assert.equal(a.still(), MEMORY_CHANGED, 'locked by what is known about the AI now');
});

test('8: fence-like words only matter at the memory block\'s own slot', async () => {
  const { wire } = await setup(['Sam likes made-up rowing.']);
  const q = 'Why does my log say <<<MEMORY-0123456789abcdef here?';
  // Memory off for this AI: nothing from memory goes, and the words don't stop anything.
  const off = new MemoryWire((wire as never as { book: never }).book, ctx, () => false); await off.refresh();
  const none = off.prepare({ question: q, ai: 'codex' });
  const p1 = buildPacket({ page, question: q, structure: 'schema', context: withMemory({ lead: WITHOUT_NOTES, parts: [], pieces: [], placed: [] }, none) });
  assert.equal(p1.memory, '');
  assert.equal(checkSent(p1.text, p1.text, none, true), '', 'a fence in the question is just text');
  // Memory on, and a note quoting a fence: the real block is checked where it was built.
  const m = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  const note = '<notes-aaaa>\n<notes-aaaa-1>\nQuote: <<<MEMORY-0123456789abcdef\n</notes-aaaa-1>\n</notes-aaaa>';
  const p2 = buildPacket({ page, question: ABOUT_ME, structure: 'schema', context: withMemory({ lead: WITH_NOTES, parts: [{ name: 'notes', block: note }], pieces: [], placed: [] }, m) });
  assert.equal(p2.memory, m.block);
  assert.equal(checkSent(p2.text, p2.text, m, true), '', 'an unchanged preview with a quoting note is sent');
  // A copy of the block inside a note, with no block of Crosscheck's own: nothing of memory was shown, so nothing of memory counts.
  const spoof = `${WITHOUT_NOTES}\n\n<notes-1>\n${m.block}\n</notes-1>\n\nQuestion from the user:\n${ABOUT_ME}`;
  // Changed by the slot rule (review of fcd9a068): a block that Crosscheck would not build now never passes, wherever it stands.
  const builtNoMem = `${WITHOUT_NOTES}\n\nQuestion from the user:\n${ABOUT_ME}`;
  assert.equal(checkSent(spoof, builtNoMem, { ...m, block: '' }, true), MEMORY_CHANGED, 'a copied block is refused');
  // The block shown is not today's: refused, whatever else the text holds.
  const p2off = buildPacket({ page, question: ABOUT_ME, structure: 'schema', context: { lead: WITH_NOTES, parts: [{ name: 'notes', block: note }], pieces: [], placed: [] } });
  assert.equal(checkSent(p2.text, p2off.text, { ...m, block: '' }, true), MEMORY_CHANGED);
  assert.equal(checkSent(p2off.text, p2off.text, { ...m, block: '' }, true), '', 'the quoting note alone is fine');
});

test('10: switch saves run one at a time from what is saved, and a corrupt file is all off', async () => {
  // Changed by the memory-default-on rule (Marc, Dec 30): the result now says version 2 and that nothing follows notes (absent: 'off'); still all off.
  for (const raw of [{}, { memoryOn: null }, { memoryOn: { codex: 'yes', claude: 1 } }]) assert.deepEqual(normalSettings(raw), { version: 2, memoryOn: {}, absent: 'off' });
  for (const raw of [null, [], 'x']) assert.deepEqual(normalSettings(raw), { version: 2, memoryOn: {}, absent: 'off', broken: true });
  // Changed by the memory-default-on rule (Marc, Dec 30): same values, in the version-2 shape; a file from before version 2 follows nothing.
  // Changed by the legacy-explicit-false rule (Privacy, Dec 30): his explicit false is kept.
  assert.deepEqual(normalSettings({ memoryOn: { codex: true, claude: false } }), { version: 2, memoryOn: { codex: true, claude: false }, absent: 'off' });
  const disk: string[] = []; const held: (() => void)[] = [];
  const s = switchSaver(t => new Promise<void>(ok => held.push(() => { disk.push(t); ok(); })), { memoryOn: { codex: true } });
  const a = s.set('codex', false), b = s.set('claude', true);
  while (held.length < 1) await new Promise(r => setTimeout(r, 1));
  held.shift()!(); await a;
  while (held.length < 1) await new Promise(r => setTimeout(r, 1));
  held.shift()!(); await b;
  // Changed by the memory-default-on rule (Marc, Dec 30): his off is now kept as an explicit false, in the version-2 shape.
  assert.deepEqual(JSON.parse(disk.at(-1)!), { version: 2, memoryOn: { codex: false, claude: true }, absent: 'off' }, 'Codex stays off');
  assert.deepEqual(s.get(), { version: 2, memoryOn: { codex: false, claude: true }, absent: 'off' });
});

test('11: the packet says which memory block it holds, so a text seen for one AI is checked against today\'s block', async () => {
  const { wire } = await setup(['Sam likes made-up maps.']);
  const m = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  const p = buildPacket({ page, question: ABOUT_ME, structure: 'prompt', context: withMemory({ lead: WITHOUT_NOTES, parts: [], pieces: [], placed: [] }, m) });
  assert.equal(p.memory, m.block);
  assert.ok(p.notes?.some(n => n.name.startsWith('memory "')), 'each memory is a range to be read, as notes are; the screen keys reading by AI, model and destination');
});

// Review of fcd9a068.
test('fcd9a068 1: a stale, edited, doubled or unshown block never passes; only today\'s block at its own slot, seen, or none', async () => {
  const { book, wire, ids } = await setup(['Sam likes made-up rowing.', 'Sam likes made-up maps.']);
  const m = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  const built = buildPacket({ page, question: ABOUT_ME, structure: 'schema', context: withMemory({ lead: WITHOUT_NOTES, parts: [], pieces: [], placed: [] }, m) }).text;
  const bare = buildPacket({ page, question: ABOUT_ME, structure: 'schema', context: { lead: WITHOUT_NOTES, parts: [], pieces: [], placed: [] } }).text;
  // A block in the text while memory is off, forgotten or locked: refused, whatever the caller says was shown.
  assert.equal(checkSent(built, bare, { ...m, block: '' }, true), MEMORY_CHANGED, 'unshown or forgotten block');
  // One line edited inside the block: refused, seen or not.
  const one = built.replace('made-up rowing', 'made-up sailing');
  assert.equal(checkSent(one, built, m, true), MEMORY_CHANGED); assert.equal(checkSent(one, built, m, false), MEMORY_CHANGED);
  // A second, older block beside today's.
  await book.forget(ids[1]!, 'local'); await wire.refresh();
  const m1 = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  const built1 = buildPacket({ page, question: ABOUT_ME, structure: 'schema', context: withMemory({ lead: WITHOUT_NOTES, parts: [], pieces: [], placed: [] }, m1) }).text;
  assert.equal(checkSent(`${built1}\n${m.block}`, built1, m1, true), MEMORY_CHANGED, 'an older block beside today\'s');
  assert.equal(checkSent(built1, built1, m1, true), '');
});

test('fcd9a068 2: each memory note is read from disk at prepare and at the last check; edited or deleted is out at once', async () => {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const vault: VaultIO = { read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); }, trash: async p => { files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  const book = await MemoryBook.open({ vault, priv: io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck' });
  for (const f of ['Sam likes made-up tea.', 'Sam likes made-up jazz.']) { const d = book.draft(f, typed, ctx); assert.equal((await book.approve(d.id, ctx)).ok, true); }
  const wire = new MemoryWire(book, ctx, () => true, () => true, () => undefined, p => files.get(p) ?? null);
  await wire.refresh();
  const m = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  assert.equal(m.picked.length, 2); assert.equal(m.still(), '');
  const [tea, jazz] = [...files.keys()].sort((a, b) => files.get(a)!.includes('tea') ? -1 : 1);
  files.set(tea!, files.get(tea!)!.replace('made-up tea', 'made-up coffee'));
  assert.equal(m.still(), MEMORY_CHANGED, 'edited on disk, before any vault event');
  assert.deepEqual(wire.prepare({ question: ABOUT_ME, ai: 'codex' }).picked.map(p => p.text), ['Sam likes made-up jazz.']);
  files.delete(jazz!);
  assert.equal(wire.prepare({ question: ABOUT_ME, ai: 'codex' }).block, '', 'deleted on disk');
  const throws = new MemoryWire(book, ctx, () => true, () => true, () => undefined, () => { throw new Error('disk'); });
  await throws.refresh();
  assert.equal(throws.prepare({ question: ABOUT_ME, ai: 'codex' }).block, '', 'a disk that can not be read is a no');
});

test('fcd9a068 minor: prepare() uses what is known about the AI now, as the last check does', async () => {
  const { book } = await setup(['Sam likes made-up kayaks.']);
  const wire = new MemoryWire(book, ctx, () => true, () => true, () => ({ address: 'https://api.perplexity.ai' }));
  await wire.refresh();
  assert.equal(wire.prepare({ question: ABOUT_ME, ai: 'codex', info: { model: '' } }).block, '', 'locked at prepare, not only at the last check');
});

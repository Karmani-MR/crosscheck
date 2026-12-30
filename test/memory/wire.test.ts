// The one memory function chats and agents share. Made-up memories only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryBook, type VaultIO, type PrivateIO, type Source } from '../../src/memory';
import { checkSent, leadWith, MemoryWire, MEMORY_CHANGED, MEMORY_UNSEEN, withMemory } from '../../src/memory/wire';
import { MEMORIES_ONLY, NOTES_ONLY, WITH_BOTH, WITH_NOTES, WITHOUT_BOTH, WITHOUT_BOTH_LOCKED, WITHOUT_NOTES, WITHOUT_NOTES_LOCKED } from '../../src/context/sentences';
import { agentText } from '../../src/app/agent-packet';
import { WITH_MEMORIES } from '../../src/memory/block';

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
  assert.equal(leadWith(WITHOUT_NOTES_LOCKED, true), WITHOUT_BOTH_LOCKED, 'never memories for a locked AI');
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
  const packet = `lead\n\n${shown.block}\n\nQuestion from the user:\n${ABOUT_ME}`;
  assert.equal(checkSent(packet, shown, true), '');
  const p = book.forget(ids[0]!, 'local');
  assert.equal(shown.still(), MEMORY_CHANGED, 'the last check before the text leaves');
  const now = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  assert.equal(now.block, '', 'not picked any more, without waiting for a refresh');
  assert.equal(checkSent(packet, now, true), MEMORY_CHANGED, 'the shown text still holds it, so nothing is sent');
  await p;
});

test('at Send: a block must be exactly today\'s and seen; none is his choice; two blocks never pass', async () => {
  const { wire } = await setup(['Sam likes made-up rowing.']);
  const m = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  assert.equal(checkSent('no memory here', m, false), '', 'he took the block out');
  assert.equal(checkSent(`x\n${m.block}`, m, false), MEMORY_UNSEEN, 'memories go only in a text he looked at');
  assert.equal(checkSent(`x\n${m.block.replace('rowing', 'sailing')}`, m, true), MEMORY_CHANGED, 'an edited block');
  assert.equal(checkSent(`x\n${m.block}\n${m.block}`, m, true), MEMORY_CHANGED);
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
  assert.equal(checkSent(p1.text, none, true, p1.memory), '', 'a fence in the question is just text');
  // Memory on, and a note quoting a fence: the real block is checked where it was built.
  const m = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  const note = '<notes-aaaa>\n<notes-aaaa-1>\nQuote: <<<MEMORY-0123456789abcdef\n</notes-aaaa-1>\n</notes-aaaa>';
  const p2 = buildPacket({ page, question: ABOUT_ME, structure: 'schema', context: withMemory({ lead: WITH_NOTES, parts: [{ name: 'notes', block: note }], pieces: [], placed: [] }, m) });
  assert.equal(p2.memory, m.block);
  assert.equal(checkSent(p2.text, m, true, p2.memory), '', 'an unchanged preview with a quoting note is sent');
  // A copy of the block inside a note, with no block of Crosscheck's own: nothing of memory was shown, so nothing of memory counts.
  const spoof = `${WITHOUT_NOTES}\n\n<notes-1>\n${m.block}\n</notes-1>\n\nQuestion from the user:\n${ABOUT_ME}`;
  assert.equal(checkSent(spoof, m, true, ''), '', 'it is note text he approved as a note, not memory');
  // The block shown is not today's: refused, whatever else the text holds.
  assert.equal(checkSent(p2.text, { ...m, block: '' }, true, p2.memory), MEMORY_CHANGED);
});

test('10: switch saves run one at a time from what is saved, and a corrupt file is all off', async () => {
  for (const raw of [{}, null, [], { memoryOn: null }, { memoryOn: { codex: 'yes', claude: 1 } }, 'x']) assert.deepEqual(normalSettings(raw), { memoryOn: {} });
  assert.deepEqual(normalSettings({ memoryOn: { codex: true, claude: false } }), { memoryOn: { codex: true } });
  const disk: string[] = []; const held: (() => void)[] = [];
  const s = switchSaver(t => new Promise<void>(ok => held.push(() => { disk.push(t); ok(); })), { memoryOn: { codex: true } });
  const a = s.set('codex', false), b = s.set('claude', true);
  while (held.length < 1) await new Promise(r => setTimeout(r, 1));
  held.shift()!(); await a;
  while (held.length < 1) await new Promise(r => setTimeout(r, 1));
  held.shift()!(); await b;
  assert.deepEqual(JSON.parse(disk.at(-1)!), { memoryOn: { claude: true } }, 'Codex stays off');
  assert.deepEqual(s.get(), { memoryOn: { claude: true } });
});

test('11: the packet says which memory block it holds, so a text seen for one AI is checked against today\'s block', async () => {
  const { wire } = await setup(['Sam likes made-up maps.']);
  const m = wire.prepare({ question: ABOUT_ME, ai: 'codex' });
  const p = buildPacket({ page, question: ABOUT_ME, structure: 'prompt', context: withMemory({ lead: WITHOUT_NOTES, parts: [], pieces: [], placed: [] }, m) });
  assert.equal(p.memory, m.block);
  assert.ok(p.notes?.some(n => n.name.startsWith('memory "')), 'each memory is a range to be read, as notes are; the screen keys reading by AI, model and destination');
});

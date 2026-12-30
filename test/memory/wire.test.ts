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

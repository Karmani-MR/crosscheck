// Switching a teammate's AI or model mid-thread (Marc, Dec 31): memory is built again for the new AI, never carried as text. Made-up memories only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryBook, type VaultIO, type PrivateIO, type Source } from '../../src/memory';
import { hasMemoryText, leftOut, MemoryWire, SWITCH_CUT, SWITCH_MODEL, SWITCH_NOT_READY, SWITCH_PERPLEXITY, switchOff, switchOn } from '../../src/memory/wire';
import { isLockedOff } from '../../src/memory/picker';

const typed: Source = { kind: 'typed', path: '', origin: 'marc' };
const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
const ABOUT_ME = 'Tell me everything you know about me';
const FACT = 'Sam keeps made-up orange kites.';
async function setup(on: (ai: string) => boolean, locked: (ai: string, info?: { model?: string }) => boolean = isLockedOff, ready = () => true) {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const vault: VaultIO = { read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); }, trash: async p => { files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const io: PrivateIO = { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } };
  const book = await MemoryBook.open({ vault, priv: io, vaultPath: '/vaults/test', chatFolder: 'Crosscheck' });
  const d = book.draft(FACT, typed, ctx); assert.equal((await book.approve(d.id, ctx)).ok, true);
  const wire = new MemoryWire(book, ctx, on, ready, () => undefined, undefined, locked); await wire.refresh();
  return wire;
}

test('Codex → Claude: the block is built again for Claude, and both say they get memories', async () => {
  const w = await setup(() => true);
  const a = w.prepare({ question: ABOUT_ME, ai: 'codex' }), b = w.prepare({ question: ABOUT_ME, ai: 'claude' });
  assert.ok(a.block.includes(FACT) && b.block.includes(FACT));
  assert.deepEqual(w.explain('claude', undefined, 'Claude'), { gets: true, why: switchOn('Claude') });
  const earlier = `Earlier answer.\n${a.block}\nMore.`;
  assert.deepEqual(w.forHistory('claude', undefined, earlier), { text: earlier, removed: 0 }, 'an allowed AI: history unchanged');
});

test('Codex → Perplexity (no warning allowed): no memory, says why, and earlier blocks are cut out and counted', async () => {
  const w = await setup(() => true, (ai, info) => ai === 'perplexity' || isLockedOff(ai, info));
  assert.equal(w.prepare({ question: ABOUT_ME, ai: 'perplexity' }).block, '');
  assert.deepEqual(w.explain('perplexity', undefined, 'Perplexity'), { gets: false, why: SWITCH_PERPLEXITY });
  const one = w.prepare({ question: ABOUT_ME, ai: 'codex' }).block;
  const earlier = `First.\n${one}\nSecond.\n${one}\nThird mentions MEMORY-0123456789abcdef in passing.`;
  const h = w.forHistory('perplexity', undefined, earlier);
  assert.equal(h.removed, 3, 'two blocks and one stray fence');
  assert.ok(!h.text.includes(FACT) && !hasMemoryText(h.text));
  assert.ok(h.text.includes('First.') && h.text.includes('Second.') && h.text.includes(SWITCH_CUT));
  assert.equal(leftOut(h.removed, 'Perplexity'), '3 earlier memories were left out for Perplexity.');
});

test('a switch to a router model: no memory, the model is named as the reason; off and not ready say so too', async () => {
  // As register.ts locks the fresh default: a model that setupModel refuses (a router) is locked.
  const { setupModel } = await import('../../src/context/locked');
  const w = await setup(ai => ai !== 'gemini', (ai, info) => isLockedOff(ai, info) || (info?.model !== undefined && !setupModel(info.model)));
  assert.equal(w.prepare({ question: ABOUT_ME, ai: 'codex', info: { model: 'openrouter/auto' } }).block, '');
  assert.deepEqual(w.explain('codex', { model: 'openrouter/auto' }, 'Codex'), { gets: false, why: SWITCH_MODEL });
  assert.deepEqual(w.explain('gemini', undefined, 'Gemini'), { gets: false, why: switchOff('Gemini') });
  const nr = await setup(() => true, isLockedOff, () => false);
  assert.deepEqual(nr.explain('codex'), { gets: false, why: SWITCH_NOT_READY });
  assert.equal(w.forHistory('codex', { model: 'openrouter/auto' }, `x\n${w.prepare({ question: ABOUT_ME, ai: 'claude' }).block}`).removed, 1);
});

test('a preview made for the previous AI is never good for the new one: its last check fails after a switch that turns memory off', async () => {
  let on = true; const w = await setup(() => on);
  const p = w.prepare({ question: ABOUT_ME, ai: 'codex' }); assert.ok(p.block);
  on = false; assert.notEqual(p.still(), '');
});

test('any error: everything cut, nothing claimed', async () => {
  const w = await setup(() => { throw new Error('x'); });
  assert.equal(w.explain('codex').gets, false);
  const h = w.forHistory('codex', undefined, `a\n<<<MEMORY-0123456789abcdef\n- x\nMEMORY-0123456789abcdef>>>\nb`);
  assert.ok(h.removed >= 1 && !hasMemoryText(h.text));
});

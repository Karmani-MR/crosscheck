// Switching a teammate's AI or model mid-thread (Marc, Dec 31): memory is built again for the new AI, never carried as text. Made-up memories only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryBook, type VaultIO, type PrivateIO, type Source } from '../../src/memory';
import { cutMemories, hasMemoryText, HISTORY_LIMIT, leftOut, MemoryWire, SWITCH_CUT, SWITCH_MODEL, SWITCH_NOT_READY, SWITCH_PERPLEXITY, switchOff, switchOn } from '../../src/memory/wire';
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
  // Changed by the never-carried-as-text rule (review of 4c772d53): history is cut for an allowed AI too; today's block comes only from prepare().
  const h = w.forHistory('claude', undefined, earlier);
  assert.equal(h.removed, 1); assert.ok(!h.text.includes(FACT) && h.text.includes('Earlier answer.') && h.text.includes('More.'));
  assert.deepEqual(w.forHistory('claude', undefined, 'No memories here.'), { text: 'No memories here.', removed: 0 });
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

test('review of 4c772d53: CRLF, quoted, indented, cut-off, missing opener and interleaved blocks never leak a memory line', async () => {
  const w = await setup(() => true);
  const B = w.prepare({ question: ABOUT_ME, ai: 'codex' }).block, lines = B.split('\n');
  const shapes = {
    crlf: B.replace(/\n/g, '\r\n'), quoted: lines.map(l => '> ' + l).join('\n'), indented: lines.map(l => '    ' + l).join('\n'),
    noClose: lines.slice(0, -1).join('\n'), noOpen: lines.slice(1).join('\n'),
    interleaved: `<<<MEMORY-aaaaaaaaaaaaaaaa\n<<<MEMORY-bbbbbbbbbbbbbbbb\nMEMORY-aaaaaaaaaaaaaaaa>>>\n- ${FACT}\nMEMORY-bbbbbbbbbbbbbbbb>>>`,
  };
  for (const [name, shape] of Object.entries(shapes)) {
    const h = w.forHistory('perplexity', undefined, `Before.\n${shape}\nAfter.`);
    assert.ok(!h.text.includes('orange kites') && !hasMemoryText(h.text), name);
    assert.ok(h.removed >= 1, name);
    if (name !== 'noOpen') assert.ok(h.text.includes('Before.'), `${name}: text before kept`);
    if (name !== 'noClose') assert.ok(h.text.includes('After.'), `${name}: text after kept`);
  }
});

test('review of 4c772d53: unknown AI information is a no; an empty model never hides a locking one; Perplexity with a model lock names the model', async () => {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const vault: VaultIO = { read: async p => files.get(p) ?? null, write: async (p, t) => { files.set(p, t); }, trash: async p => { files.delete(p); }, list: async f => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const book = await MemoryBook.open({ vault, priv: { read: async n => priv.get(n) ?? null, write: async (n, t) => { priv.set(n, t); } } as PrivateIO, vaultPath: '/vaults/test', chatFolder: 'Crosscheck' });
  const thrower = new MemoryWire(book, ctx, () => true, () => true, () => { throw new Error('x'); }, undefined, isLockedOff);
  assert.equal(thrower.explain('codex').gets, false);
  const router = new MemoryWire(book, ctx, () => true, () => true, () => ({ model: 'mixed-router' }), undefined, (_ai, info) => info?.model === 'mixed-router');
  assert.equal(router.explain('codex', { model: undefined }).gets, false, 'the known model still counts');
  assert.equal(router.explain('codex', { model: undefined }).why, SWITCH_MODEL);
  const pplx = new MemoryWire(book, ctx, () => true, () => true, () => ({ model: 'sonar-pro' }), undefined, (_ai, info) => info?.model === 'sonar-pro');
  assert.equal(pplx.explain('perplexity').why, SWITCH_MODEL);
});

test('review of 4c772d53: a huge or crafted text is fast, and above the limit all is cut', () => {
  const t0 = Date.now();
  const many = '<<<MEMORY-0123456789abcdef '.repeat(20000);
  const r = cutMemories(many); assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`); assert.ok(!hasMemoryText(r.text));
  assert.deepEqual(cutMemories('x'.repeat(HISTORY_LIMIT + 1)), { text: SWITCH_CUT, removed: 1 });
});

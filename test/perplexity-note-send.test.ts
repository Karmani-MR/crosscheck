import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPerplexityNotes, sentNotes } from '../src/app/sent-notes';
import type { Notes } from '../src/app/notes-contract';
import { asBlock } from '../src/context/index';

const note = { path: 'Demo/Rain.md', print: 'v1', text: 'Only on rainy days.' };
const block = asBlock([{ state: 'included', name: 'Rain', origin: 'unknown', text: note.text, shortened: false }]);
const packet = 'Demo question\n' + block;
const ask = { provider: 'perplexity', packet, notes: [note], seen: true };

test('an explicit review of the exact Perplexity packet is required before the chat write', () => {
  assert.equal(checkPerplexityNotes(ask, packet), '');
  for (const seen of [false, undefined]) assert.ok(checkPerplexityNotes({ ...ask, seen }, packet));
  for (const changed of [packet + ' ', packet.replace('rainy', 'sunny'), block + packet, 'Only my question'])
    assert.ok(checkPerplexityNotes({ ...ask, packet: changed }, packet));
  assert.ok(checkPerplexityNotes(ask, packet + '\nNew context'));
  assert.ok(checkPerplexityNotes({ ...ask, packet: 'missing' }, 'missing'));
});

test('a memory-only Perplexity packet needs the same exact review', () => {
  const text = '<<<MEMORY-0123456789abcdef\nDemo only\nMEMORY-0123456789abcdef>>>';
  const memory = { provider: 'perplexity', packet: text, memory: text };
  assert.ok(checkPerplexityNotes(memory, text, text));
  assert.ok(checkPerplexityNotes({ ...memory, seen: true }, text + ' changed', text));
  assert.equal(checkPerplexityNotes({ ...memory, seen: true }, text, text), '');
});

test('stripping both memory fences cannot remove the review requirement before or after revocation', () => {
  const memory = '<<<MEMORY-0123456789abcdef\nDemo only\nMEMORY-0123456789abcdef>>>';
  const edited = { provider: 'perplexity', packet: 'Demo only\nQuestion', memory, seen: true, notes: [] };
  assert.ok(checkPerplexityNotes(edited, memory + '\nQuestion', memory));
  assert.ok(checkPerplexityNotes(edited, 'Question', ''));
  assert.ok(checkPerplexityNotes(edited, edited.packet, ''));
  assert.ok(checkPerplexityNotes({ ...edited, memory: '' }, memory + '\nQuestion', memory));
  assert.ok(checkPerplexityNotes({ ...edited, memory: '' }, memory + '\nQuestion'));
});

test('old note blocks cannot ride along after removal; ordinary chat and other providers keep their behavior', () => {
  assert.ok(checkPerplexityNotes({ ...ask, notes: [] }, 'Demo question'));
  assert.ok(checkPerplexityNotes({ ...ask, notes: undefined }, 'Demo question'));
  assert.equal(checkPerplexityNotes({ provider: 'perplexity', packet: 'edited' }, 'plain'), '');
  assert.equal(checkPerplexityNotes({ ...ask, provider: 'codex', seen: false }, 'edited'), '');
});

test('permission and chat removal are checked again after preview, including a chat rename', async () => {
  let revoked = false;
  const chat = { path: 'Demo/First.md' };
  const notes = {
    pack: async () => ({ ok: true, block, lead: 'Demo', still: () => revoked ? 'Permission changed' : undefined }),
    removed: (path: string) => path === 'Demo/Renamed.md' ? [note.path] : [],
  } as unknown as Notes;
  const prepared = await sentNotes(notes, { ...ask, model: '' }, ask.provider, chat);
  assert.ok(prepared.ok);
  assert.equal(prepared.value.still(), '');
  revoked = true;
  assert.equal(prepared.value.still(), 'Permission changed');
  revoked = false;
  chat.path = 'Demo/Renamed.md';
  assert.match(prepared.value.still(), /removed/);
});

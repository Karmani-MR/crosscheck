import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asksToOrganize } from '../src/app/organize-ask';
import { asAsked, sentWords } from '../src/app/packet';

test('the chat offers Organize for words that ask for it, and not for other words about notes', () => {
  for (const words of ['organize my notes', 'Can you organise these notes?', 'please tidy up my shop notes', 'sort out the vault', 'Clean up my notes', 'I want my notes organized'])
    assert.ok(asksToOrganize(words), words);
  for (const words of ['What do my notes say about kayaks?', 'organize a kayak tour', 'write release notes', 'Sort this list. Then read my notes', ''])
    assert.ok(!asksToOrganize(words), words);
});

test('the words of a saved question are used again only if they were in what was sent, and without the note', () => {
  const asked = 'organize my notes';
  assert.equal(sentWords(asAsked(asked, asked, asked)), asked);
  assert.equal(sentWords(asAsked(asked, `before ${asked}`, `changed ${asked}`)), asked);
  assert.equal(sentWords(asAsked(asked, `before ${asked}`, 'something else')), '');
});

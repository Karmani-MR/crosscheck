import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asksToOrganize } from '../src/app/organize-ask';

test('the chat offers Organize for words that ask for it, and not for other words about notes', () => {
  for (const words of ['organize my notes', 'Can you organise these notes?', 'please tidy up my shop notes', 'sort out the vault', 'Clean up my notes', 'I want my notes organized'])
    assert.ok(asksToOrganize(words), words);
  for (const words of ['What do my notes say about kayaks?', 'organize a kayak tour', 'write release notes', 'Sort this list. Then read my notes', ''])
    assert.ok(!asksToOrganize(words), words);
});

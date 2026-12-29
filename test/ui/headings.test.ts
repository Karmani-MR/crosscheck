import assert from 'node:assert/strict';
import test from 'node:test';
import { headings } from '../../src/ui/headings';

test('headings from another note are headings again, and nothing else changes', () => {
  assert.equal(headings('\\# One\n  \\### Three ###\ntext \\# two\n\\#tag'), '# One\n  ### Three ###\ntext \\# two\n\\#tag');
  assert.equal(headings('```\n\\# code\n```\n\\## Two\n~~~\n\\# open'), '```\n\\# code\n```\n## Two\n~~~\n\\# open');
  for (const [a, b] of [['&lt;', '%'], ['&lt;', '\\%'], ['&amp;lt;', '%'], ['%', '%'], [':', ':'], ['\\!', '['], ['$', '$'], ['[', '['], ['`', '$=']]) {
    assert.equal(headings(`\\## a ${a}**${b} b **c**`), `## a ${a}**${b} b **c**`);
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { changedWords } from '../src/app/notes-words';
import { RESTART } from '../src/context/sentences';

test('restart takes priority over recoverable failures without naming notes', () => {
  assert.equal(changedWords([
    { path: 'One.md', why: 'checking' },
    { path: 'Two.md', why: 'plugin-folder' },
    { path: 'Three.md', why: 'restart' },
  ], 'Codex'), RESTART);
  assert.equal(RESTART, 'The questions about exclusions changed or could not be checked. Restart Obsidian before using notes.');
});

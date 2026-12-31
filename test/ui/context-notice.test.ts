import assert from 'node:assert/strict';
import test from 'node:test';
import { contextNotice } from '../../src/ui/context-notice';
import type { Notes } from '../../src/app/notes-contract';

test('New chat reports only active whole-vault recipients and explains what leaves the device', () => {
  const on = new Set(['codex', 'claude']);
  const state: ReturnType<Notes['get']> = {
    ready: true, problem: '', always: [], cut: false, guarded: [], cleared: '',
    choice: { scope: 'whole', folders: [], excluded: [], chats: false, leftOut: false },
  };
  const notes: Parameters<typeof contextNotice>[0] = {
    get: () => state, questions: () => [],
    permission: (ai: string) => on.has(ai) ? 'on' : 'off',
  };
  const message = () => contextNotice(notes, false);
  assert.match(message(), /access is on for Codex and Claude/);
  assert.match(message(), /Exclusions apply.*Search stays local.*Send.*note text.*memories leave this device.*selected AI/);
  assert.doesNotMatch(message(), /When enabled|Perplexity/);
  on.delete('codex');
  assert.match(message(), /on for Claude/);
  assert.doesNotMatch(message(), /Codex/);
  on.clear();
  assert.equal(message(), '');
  on.add('codex');
  state.choice.scope = 'folders';
  assert.equal(message(), '');
  state.choice.scope = 'whole';
  state.problem = 'Unable to verify access';
  assert.equal(message(), '');
  state.problem = '';
  state.ready = false;
  assert.equal(message(), '');
});

test('A setup offer is not a grant; a failed check is never described as on', () => {
  const offer = contextNotice(undefined, true);
  assert.match(offer, /Let Codex and Claude.*\?.*leave this device/);
  assert.doesNotMatch(offer, /access is on/);
  assert.equal(contextNotice(undefined, false, 'Setup failed.'), 'Setup failed.');
  assert.equal(contextNotice({ get() { throw new Error(); }, permission: () => 'on', questions: () => [] }, false), '');
});

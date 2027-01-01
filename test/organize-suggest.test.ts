import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSuggestions, suggestText } from '../src/app/organize-suggest';

const NOTES = ['Shop/Kayaks.md', 'Shop/Tours.md'], FOLDERS = ['Archive'];
const answer = (...changes: unknown[]) => JSON.stringify({ changes });
const tag = { kind: 'tag', note: 'Shop/Kayaks.md', value: 'summer' };

test('the four kinds of change, to names that were sent, are read', () => {
  const changes = [tag, { kind: 'move', note: 'Shop/Tours.md', value: 'Archive' }, { kind: 'rename', note: 'Shop/Tours.md', value: 'Trips.md' }, { kind: 'link', note: 'Shop/Tours.md', value: 'Shop/Kayaks.md' }];
  assert.deepEqual(readSuggestions(answer(...changes), NOTES, FOLDERS), changes);
  assert.deepEqual(readSuggestions('```json\n' + answer(tag) + '\n```', NOTES, FOLDERS), [tag]);
  assert.deepEqual(readSuggestions(answer(), NOTES, FOLDERS), []);
});

test('anything else refuses the whole answer', () => {
  for (const bad of [
    { kind: 'delete', note: 'Shop/Kayaks.md', value: 'x' }, { ...tag, note: 'Private/Diary.md' }, { ...tag, extra: 1 }, { ...tag, value: '' },
    { ...tag, value: 'a\nb' }, { ...tag, value: 'a\u202eb' }, { kind: 'move', note: 'Shop/Tours.md', value: 'New folder' },
    { kind: 'link', note: 'Shop/Tours.md', value: 'Shop/Tours.md' }, null, 'text',
  ]) assert.equal(readSuggestions(answer(tag, bad), NOTES, FOLDERS), undefined, JSON.stringify(bad));
  for (const raw of ['', 'Sure! ' + answer(tag), '[]', '{"changes":[],"run":1}', answer(...Array(31).fill(tag))]) assert.equal(readSuggestions(raw, NOTES, FOLDERS), undefined, raw);
});

test('the text holds the names and his words', () => {
  const text = suggestText(' Tidy up ', NOTES, FOLDERS);
  for (const part of [...NOTES, ...FOLDERS, 'Tidy up']) assert.ok(text.includes(part));
});

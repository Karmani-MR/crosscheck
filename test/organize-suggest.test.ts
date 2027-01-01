import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSuggestions, suggestText } from '../src/app/organize-suggest';
import { looksSecret, namedDetail } from '../src/context/private';
import { hiddenCharacters } from '../src/hidden';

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

test('a password shape is one, and hidden characters in a name or the words are found in the text that would go', () => {
  for (const wish of ['password: otter77Q', 'Sort these, the wifi password is heronlake7']) assert.ok(looksSecret(wish), wish);
  assert.ok(!looksSecret('Tidy up my notes'));
  assert.deepEqual(hiddenCharacters(suggestText('Tidy\u200bup', NOTES, FOLDERS)).map(it => it.code), ['U+200B']);
  assert.deepEqual(hiddenCharacters(suggestText('Tidy up', ['Tag\u{E0041}\u{E0042}\u202e.md'], FOLDERS)).map(it => it.code), ['U+E0041', 'U+E0042', 'U+202E']);
  assert.deepEqual(hiddenCharacters(suggestText('Tidy up', NOTES, FOLDERS)), []);
});

test('a personal detail in a folder above a note or folder withholds it, not only one in the last part', () => {
  for (const path of ['Shop/212-555-0143/Subfolder/Visible.md', 'Shop/212-555-0143/Subfolder', 'Shop/212-555-0143', 'ana@example.com/Notes/Visible.md']) assert.ok(namedDetail(path), path);
  for (const path of ['Shop/Subfolder/Visible.md', 'Archive', 'Shop/Kayaks.md']) assert.ok(!namedDetail(path), path);
});

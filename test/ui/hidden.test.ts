import assert from 'node:assert/strict';
import test from 'node:test';
import { hiddenPlaces, hiddenSpots, hiddenWords } from '../../src/ui/hidden';

test('the words add up each kind over all places', () => {
  const invisible = (count: number) => ({ kind: 'invisible', count }) as const, direction = (count: number) => ({ kind: 'direction', count }) as const, control = { kind: 'control', count: 1 } as const;
  assert.equal(hiddenWords([]), '');
  assert.equal(hiddenWords([invisible(1)]), '1 invisible character');
  assert.equal(hiddenWords([direction(1), invisible(30), invisible(6)]), '36 invisible characters and 1 that changes the reading direction');
  assert.equal(hiddenWords([direction(1)]), '1 character that changes the reading direction');
  assert.equal(hiddenWords([direction(1), direction(1)]), '2 characters that change the reading direction');
  assert.equal(hiddenWords([direction(2), control, invisible(2)]), '2 invisible characters, 1 control character and 2 that change the reading direction');
});

test('the places are named while there are few', () => {
  const at = (place: string, count = 1) => ({ place, kind: 'invisible', count }) as const;
  assert.equal(hiddenPlaces([at('your question')]), '1 invisible character in your question');
  assert.equal(hiddenPlaces([at('text pasted from Web', 36), { ...at('text pasted from Web'), kind: 'direction' }, at('your question')]),
    '36 invisible characters and 1 that changes the reading direction in text pasted from Web; 1 invisible character in your question');
  assert.equal(hiddenPlaces([at('an answer from A'), at('an answer from A', 2)]), '3 invisible characters in an answer from A');
  assert.equal(hiddenPlaces(['a', 'b', 'c', 'd'].map(it => at(it))), '4 invisible characters, in 4 parts of it');
});

test('each spot stands between the text around it', () => {
  assert.deepEqual(hiddenSpots('Plain.'), { spots: [], more: 0 });
  assert.deepEqual(hiddenSpots('Pay\n\u202eana\u202c now').spots, [{ before: 'Pay ', mark: 'U+202E', after: 'ana…' }, { before: '…ana', mark: 'U+202C', after: ' now' }]);
  const [one] = hiddenSpots(`${'👍'.repeat(40)}\u{e0073}\u{e0065}\u{e006e}\u{e0064}${'b'.repeat(40)}`).spots;
  assert.deepEqual(one, { before: `…${'👍'.repeat(32)}`, mark: 'U+E0073 and 3 more', after: `${'b'.repeat(32)}…` });
  const many = hiddenSpots('a\u200b'.repeat(70));
  assert.deepEqual([many.spots.length, many.more], [50, 20]);
});

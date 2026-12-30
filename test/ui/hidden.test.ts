import assert from 'node:assert/strict';
import test from 'node:test';
import { hiddenWords } from '../../src/ui/hidden';

test('the words add up each kind over all places', () => {
  const invisible = (count: number) => ({ kind: 'invisible', count }) as const, direction = (count: number) => ({ kind: 'direction', count }) as const, control = { kind: 'control', count: 1 } as const;
  assert.equal(hiddenWords([]), '');
  assert.equal(hiddenWords([invisible(1)]), '1 invisible character');
  assert.equal(hiddenWords([direction(1), invisible(30), invisible(6)]), '36 invisible characters and 1 that changes the reading direction');
  assert.equal(hiddenWords([direction(1)]), '1 character that changes the reading direction');
  assert.equal(hiddenWords([direction(1), direction(1)]), '2 characters that change the reading direction');
  assert.equal(hiddenWords([direction(2), control, invisible(2)]), '2 invisible characters, 1 control character and 2 that change the reading direction');
});

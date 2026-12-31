// Dictated words that arrive after their tab is gone. The tabs themselves are tried in test/ui/drafting.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { keepWords, takeOwn, type Owned } from '../src/ui/agents/owned';

const fresh = (own: object): Owned => ({ own, text: '' });

test('Late words go to the form that recorded them, in whichever order the tabs were closed and opened', () => {
  const alpha: Owned = { own: {}, text: 'Alpha draft' }, beta: Owned = { own: {}, text: 'Beta draft' }, waiting = [alpha, beta];
  const closed = () => assert.fail('a closed tab shows nothing');
  alpha.hear = closed;
  assert.equal(keepWords(waiting, alpha, closed, 'Alpha dictation'), true);
  assert.deepEqual(waiting.map(one => one.text), ['Alpha draft Alpha dictation', 'Beta draft']);
  assert.equal(takeOwn(waiting, alpha.own, fresh), alpha);
  assert.equal(takeOwn(waiting, undefined, fresh), beta);
});

test('A form without a box of its own never takes the box of another', () => {
  const beta: Owned = { own: {}, text: 'Beta draft' }, waiting = [beta], own = {};
  const made = takeOwn(waiting, own, fresh);
  assert.deepEqual([made.own === own, made.text, waiting], [true, '', [beta]]);
});

test('A box that was empty when its tab closed still gets its words, and one that is open again gets them there', () => {
  const box: Owned = { own: {}, text: '' }, waiting: Owned[] = [], heard: string[] = [], first = () => {};
  box.hear = first;
  keepWords(waiting, box, first, 'Sort the trips');
  assert.deepEqual([waiting, box.text], [[box], 'Sort the trips']);
  box.hear = words => { heard.push(words); };
  assert.equal(keepWords([], box, first, 'and the dates'), false);
  assert.deepEqual([heard, box.text], [['and the dates'], 'Sort the trips']);
});

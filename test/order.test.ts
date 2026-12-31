import assert from 'node:assert/strict';
import test from 'node:test';
import { readyFirst } from '../src/app/order';
import type { ProviderView } from '../src/app/store';
import { providers } from '../src/providers';

const views = (...states: ProviderView['state'][]) => states.map((state, i) => ({ id: 'abcdefg'[i]!, state }) as ProviderView);
const order = (...states: ProviderView['state'][]) => readyFirst(views(...states)).map(v => v.id).join('');
/** What a chat without a choice of its own starts with, as in the composer. */
const first = (all: ProviderView[]) => (all.find(p => ['answered', 'signed-in'].includes(p.state)) ?? all[0])?.id;

test('The AIs that are ready come first, those not installed last, and the rest keep their order', () => {
  assert.equal(order('missing', 'signed-in', 'signed-out', 'answered', 'unknown'), 'bdeca');
  assert.equal(order('checking', 'checking', 'checking'), 'abc');
  assert.equal(order('signed-in', 'testing', 'answered'), 'acb');
  assert.equal(order('checking', 'testing', 'answered', 'missing'), 'cabd');
  assert.equal(order(), '');
});

test('No order changes which AI a new chat starts with, in every mix of states', () => {
  assert.equal(order('missing', 'missing', 'unknown'), 'acb');
  const states = ['missing', 'signed-out', 'unknown', 'signed-in', 'answered', 'failed', 'checking'] as const;
  for (const a of states) for (const b of states) for (const c of states) for (const d of states) {
    const all = views(a, b, c, d);
    assert.equal(first(readyFirst(all)), first(all), [a, b, c, d].join(' '));
  }
});

test('The built-in AIs that were there before stay first, in the same order', () => {
  assert.deepEqual(providers.slice(0, 3).map(p => p.id), ['perplexity', 'codex', 'claude']);
});

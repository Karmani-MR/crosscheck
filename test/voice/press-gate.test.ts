import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pressGate } from '../../src/ui/mic-guard';

test('pointer down on Stop, up after the retry made it Talk, never starts', () => {
  const g = pressGate(); g.down('stop');
  assert.equal(g.decide(493, 'talk', false), 'redraw');
});
test('repeated Stop before 300 ms does nothing the second time', () => {
  const g = pressGate(); g.down('stop'); assert.equal(g.decide(0, 'stop', false), 'redraw');
  g.down('talk'); assert.equal(g.decide(62, 'talk', false), 'ignore');
});
test('keyboard repeats across a state change are suppressed too', () => {
  const g = pressGate(); g.down('talk'); assert.equal(g.decide(0, 'talk', false), 'start');
  g.down('stop'); assert.equal(g.decide(100, 'stop', true), 'ignore');
});
test('a normal deliberate next start works', () => {
  const g = pressGate(); g.down('stop'); assert.equal(g.decide(0, 'stop', true), 'finish');
  g.down('talk'); assert.equal(g.decide(1000, 'talk', false), 'start');
});
test('a Talk press while still listening only redraws', () => {
  const g = pressGate(); g.down('talk'); assert.equal(g.decide(0, 'talk', true), 'redraw');
});

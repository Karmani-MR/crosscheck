import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pressGate } from '../../src/ui/mic-guard';

test('pointer down on Stop, up after the retry made it Talk, never starts', () => {
  const g = pressGate(); g.down('stop');
  assert.equal(g.decide(493, 'talk', false), 'redraw');
});
test('a second press 62 ms after a stale Stop does not start', () => {
  const g = pressGate(); g.down('stop'); assert.equal(g.decide(0, 'stop', false), 'redraw');
  g.down('talk'); assert.equal(g.decide(62, 'talk', false), 'ignore');
});
for (const [how, ms] of [['mouse', 82], ['Enter', 76], ['Space', 78], ['assistive click', 68], ['mouse', 103]] as const) {
  test(`a genuine ${how} Stop ${ms} ms after Talk stops at once`, () => {
    const g = pressGate(); g.down('talk'); assert.equal(g.decide(0, 'talk', false), 'start');
    if (how !== 'assistive click') g.down('stop');
    assert.equal(g.decide(ms, 'stop', true, how === 'mouse' ? 1 : 0), 'finish');
  });
}
test('an abandoned Talk pointerdown never blocks a later click-only Stop', () => {
  const g = pressGate(); g.down('talk'); g.abandon();
  assert.equal(g.decide(361, 'stop', true), 'finish');
});
test('a stale Talk down state never blocks a Stop of the live recording', () => {
  const g = pressGate(); g.down('talk');
  assert.equal(g.decide(361, 'stop', true), 'finish');
});
test('the second click of a slow double click never starts, after a live or stale Stop', () => {
  const live = pressGate(); live.down('stop'); assert.equal(live.decide(0, 'stop', true, 1), 'finish'); live.ended();
  live.down('talk'); assert.equal(live.decide(390, 'talk', false, 2), 'ignore');
  const stale = pressGate(); stale.down('stop'); assert.equal(stale.decide(0, 'stop', false, 1), 'redraw');
  stale.down('talk'); assert.equal(stale.decide(384, 'talk', false, 2), 'ignore');
});
test('a deliberate restart at 875 ms works', () => {
  const g = pressGate(); g.down('stop'); assert.equal(g.decide(0, 'stop', true), 'finish'); g.ended();
  g.down('talk'); assert.equal(g.decide(875, 'talk', false, 1), 'start');
});
test('a start right after Cancel or a display failure is not delayed', () => {
  const g = pressGate(); g.down('talk'); assert.equal(g.decide(0, 'talk', false), 'start');
  g.ended(); g.down('talk'); assert.equal(g.decide(40, 'talk', false), 'start');
});
test('a start right after a live Stop, before it has ended, is held back', () => {
  const g = pressGate(); g.down('stop'); assert.equal(g.decide(0, 'stop', true), 'finish');
  g.down('talk'); assert.equal(g.decide(60, 'talk', false, 1), 'ignore');
});
test('a Talk press while still listening and showing Talk only redraws', () => {
  const g = pressGate(); g.down('talk'); assert.equal(g.decide(0, 'talk', true), 'redraw');
});
test('a click-only press on a stale Stop look never starts, even with a stale Talk down', () => {
  const g = pressGate(); g.down('talk');
  assert.equal(g.decide(420, 'stop', false, 0), 'redraw');
});

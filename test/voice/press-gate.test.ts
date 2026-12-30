import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pressGate } from '../../src/ui/mic-guard';

const P = 1, SPACE = 1;

test('pointer down on Stop, up after the retry made it Talk, never starts', () => {
  const g = pressGate(); g.down('pointer', 'stop', P); g.released(P, 400);
  assert.equal(g.decide(493, 'talk', false), 'redraw');
});
test('a second press 62 ms after a stale Stop does not start', () => {
  const g = pressGate(); g.down('pointer', 'stop', P); assert.equal(g.decide(0, 'stop', false), 'redraw');
  g.down('pointer', 'talk', P); assert.equal(g.decide(62, 'talk', false), 'ignore');
});
for (const [how, ms] of [['mouse', 82], ['Enter', 76], ['Space', 78], ['assistive click', 68], ['mouse', 103]] as const) {
  test(`a genuine ${how} Stop ${ms} ms after Talk stops at once`, () => {
    const g = pressGate(); g.down('pointer', 'talk', P); assert.equal(g.decide(0, 'talk', false), 'start');
    if (how === 'mouse') g.down('pointer', 'stop', P); else if (how !== 'assistive click') g.down('key', 'stop', how === 'Space' ? 1 : 2);
    assert.equal(g.decide(ms, 'stop', true, how === 'mouse' ? 1 : 0), 'finish');
  });
}
test('an abandoned or stale Talk pointer down never blocks a click-only Stop', () => {
  const a = pressGate(); a.down('pointer', 'talk', P); a.abandon('pointer', P);
  assert.equal(a.decide(361, 'stop', true), 'finish');
  const b = pressGate(); b.down('pointer', 'talk', P);
  assert.equal(b.decide(361, 'stop', true), 'finish');
});
test('the second click of a slow double click never starts, after a live or stale Stop', () => {
  const live = pressGate(); live.down('pointer', 'stop', P); assert.equal(live.decide(0, 'stop', true, 1), 'finish'); live.ended();
  live.down('pointer', 'talk', P); assert.equal(live.decide(390, 'talk', false, 2), 'ignore');
  const stale = pressGate(); stale.down('pointer', 'stop', P); assert.equal(stale.decide(0, 'stop', false, 1), 'redraw');
  stale.down('pointer', 'talk', P); assert.equal(stale.decide(384, 'talk', false, 2), 'ignore');
});
test('a deliberate restart at 875 ms works', () => {
  const g = pressGate(); g.down('pointer', 'stop', P); assert.equal(g.decide(0, 'stop', true), 'finish'); g.ended();
  g.down('pointer', 'talk', P); assert.equal(g.decide(875, 'talk', false, 1), 'start');
});
test('a start right after Cancel or a display failure is not delayed', () => {
  const g = pressGate(); g.down('pointer', 'talk', P); assert.equal(g.decide(0, 'talk', false), 'start');
  g.ended(); g.down('pointer', 'talk', P); assert.equal(g.decide(40, 'talk', false), 'start');
});
test('a start right after a live Stop, before it has ended, is held back', () => {
  const g = pressGate(); g.down('pointer', 'stop', P); assert.equal(g.decide(0, 'stop', true), 'finish');
  g.down('pointer', 'talk', P); assert.equal(g.decide(60, 'talk', false, 1), 'ignore');
});
test('a Talk press while still listening and showing Talk only redraws', () => {
  const g = pressGate(); g.down('pointer', 'talk', P); assert.equal(g.decide(0, 'talk', true), 'redraw');
});
test('a click-only press on a stale Stop look never starts, even with a stale Talk down', () => {
  const g = pressGate(); g.down('pointer', 'talk', P);
  assert.equal(g.decide(420, 'stop', false, 0), 'redraw');
});
test('Space held on a stale Stop, an unrelated pointerup elsewhere, then release after the redraw: never starts', () => {
  const g = pressGate(); g.down('key', 'stop', SPACE);
  g.abandon('pointer', 7);
  assert.equal(g.decide(300, 'talk', false, 0), 'redraw');
});
test("a pointer's abandon never clears keyboard intent, and an older pointer never clears a newer one", () => {
  const g = pressGate(); g.down('key', 'stop', SPACE); g.down('pointer', 'talk', 3);
  g.abandon('pointer', 3); g.abandon('pointer', 9);
  assert.equal(g.decide(50, 'talk', false, 0), 'redraw');
  const h = pressGate(); h.down('pointer', 'stop', 5); h.abandon('pointer', 4);
  assert.equal(h.decide(10, 'talk', false), 'redraw');
});
test('a late touch click 420 ms after pointerup on a Stop down never starts', () => {
  const g = pressGate(); g.down('pointer', 'stop', P); g.released(P, 0);
  assert.equal(g.decide(420, 'talk', false, 1), 'redraw');
});
test('pointer intent expires a second after release, so an old down cannot block a later start', () => {
  const g = pressGate(); g.down('pointer', 'stop', P); g.released(P, 0);
  assert.equal(g.decide(5000, 'talk', false, 1), 'start');
});
test('mouse held on Stop, Enter stops, release after the words came back: never starts', () => {
  const g = pressGate(); g.down('pointer', 'stop', P); g.down('key', 'stop', 2);
  assert.equal(g.decide(10, 'stop', true, 0, 'key'), 'finish'); g.ended();
  g.released(P, 425);
  assert.equal(g.decide(426, 'talk', false, 1, 'pointer'), 'redraw');
});

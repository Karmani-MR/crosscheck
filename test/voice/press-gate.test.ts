import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pressGate } from '../../src/ui/mic-guard';

// The button showed Stop while recording, then a draw turned it into Talk at `talkAt`.
function afterStop(talkAt: number) { const g = pressGate(); g.drawn('stop', -1000); g.drawn('talk', talkAt); return g; }
function live() { const g = pressGate(); g.drawn('stop', 0); return g; }

test('pointer down on Stop, up after the retry made it Talk, never starts', () => {
  const g = pressGate(); g.drawn('stop', 0); g.down('pointer', 'stop', 1, 5); g.drawn('talk', 300);
  assert.equal(g.decide(493, 'talk', false, 1, 'pointer', 1), 'redraw');
});
test('a second press 62 ms after a stale Stop does not start', () => {
  const g = pressGate(); g.drawn('stop', 0); g.down('pointer', 'stop', 1, 0);
  assert.equal(g.decide(1, 'stop', false, 1, 'pointer', 1), 'redraw');
  g.down('pointer', 'stop', 1, 60); g.drawn('talk', 61);
  assert.equal(g.decide(62, 'talk', false, 2, 'pointer', 1), 'redraw');
});
for (const [how, ms] of [['mouse', 82], ['Enter', 76], ['Space', 78], ['assistive click', 68], ['mouse', 103]] as const) {
  test(`a genuine ${how} Stop ${ms} ms after Talk stops at once`, () => {
    const g = live();
    if (how === 'mouse') { g.down('pointer', 'stop', 1, ms - 5); assert.equal(g.decide(ms, 'stop', true, 1, 'pointer', 1), 'finish'); }
    else if (how === 'assistive click') assert.equal(g.decide(ms, 'stop', true, 0), 'finish');
    else { const k = how === 'Space' ? 1 : 2; g.down('key', 'stop', k, ms - 5); assert.equal(g.decide(ms, 'stop', true, 0, 'key', k), 'finish'); }
  });
}
test('an abandoned or stale Talk pointer down never blocks a click-only Stop', () => {
  const a = live(); a.down('pointer', 'talk', 1, -500); a.abandon('pointer', 1);
  assert.equal(a.decide(361, 'stop', true, 0), 'finish');
  const b = live(); b.down('pointer', 'talk', 1, -500);
  assert.equal(b.decide(361, 'stop', true, 0), 'finish');
});
test('the second click of a slow double click never starts, after a live or stale Stop', () => {
  const g = afterStop(10); g.down('pointer', 'talk', 1, 380);
  assert.equal(g.decide(390, 'talk', false, 2, 'pointer', 1), 'ignore');
  const h = afterStop(10); h.down('pointer', 'talk', 1, 380);
  assert.equal(h.decide(384, 'talk', false, 2, 'pointer', 1), 'ignore');
});
test('a deliberate restart at 875 ms works', () => {
  const g = afterStop(400); g.down('pointer', 'talk', 1, 870);
  assert.equal(g.decide(875, 'talk', false, 1, 'pointer', 1), 'start');
});
test('a start right after Cancel or a display failure is not delayed', () => {
  const g = afterStop(30); g.down('pointer', 'talk', 1, 35);
  assert.equal(g.decide(40, 'talk', false, 1, 'pointer', 1), 'start');
  const k = afterStop(30); k.down('key', 'talk', 2, 35);
  assert.equal(k.decide(36, 'talk', false, 0, 'key', 2), 'start');
});
test('a start whose down came before the button last became Talk never starts', () => {
  const g = pressGate(); g.drawn('stop', 0); g.down('pointer', 'stop', 1, 10); g.drawn('talk', 50);
  assert.equal(g.decide(60, 'talk', false, 1, 'pointer', 1), 'redraw');
});
test('a Talk press while still listening and showing Talk only redraws', () => {
  const g = pressGate(); g.down('pointer', 'talk', 1, 0);
  assert.equal(g.decide(5, 'talk', true, 1, 'pointer', 1), 'redraw');
});
test('a click-only press on a stale Stop look never starts, even with a stale Talk down', () => {
  const g = pressGate(); g.down('pointer', 'talk', 1, 0); g.drawn('stop', 10);
  assert.equal(g.decide(420, 'stop', false, 0), 'redraw');
});
test('Space held on a stale Stop, an unrelated pointerup elsewhere, then release after the redraw: never starts', () => {
  const g = pressGate(); g.drawn('stop', 0); g.down('key', 'stop', 1, 5);
  g.abandon('pointer', 7); g.drawn('talk', 300);
  assert.equal(g.decide(310, 'talk', false, 0, 'key', 1), 'redraw');
});
test("a pointer's abandon never clears keyboard intent, and one pointer never clears another", () => {
  const g = pressGate(); g.drawn('stop', 0); g.down('key', 'stop', 1, 1); g.down('pointer', 'talk', 3, 2);
  g.abandon('pointer', 3); g.abandon('pointer', 9); g.drawn('talk', 40);
  assert.equal(g.decide(50, 'talk', false, 0, 'key', 1), 'redraw');
  const h = pressGate(); h.drawn('stop', 0); h.down('pointer', 'stop', 5, 1); h.abandon('pointer', 4); h.drawn('talk', 5);
  assert.equal(h.decide(10, 'talk', false, 1, 'pointer', 5), 'redraw');
});
test('a late touch click 420 ms after pointerup on a Stop down never starts', () => {
  const g = pressGate(); g.drawn('stop', 0); g.down('pointer', 'stop', 1, 0); g.drawn('talk', 100);
  assert.equal(g.decide(420, 'talk', false, 1, 'pointer', 1), 'redraw');
});
test('no expiry turns a Stop gesture into a start, even after a 1130 ms stall', () => {
  const g = live(); g.down('pointer', 'stop', 1, 0); g.down('key', 'stop', 2, 10);
  assert.equal(g.decide(11, 'stop', true, 0, 'key', 2), 'finish'); g.drawn('talk', 20);
  assert.equal(g.decide(1555, 'talk', false, 1, 'pointer', 1), 'redraw');
});
test('mouse held on Stop, Enter stops, release after the words came back: never starts', () => {
  const g = live(); g.down('pointer', 'stop', 1, 0); g.down('key', 'stop', 2, 5);
  assert.equal(g.decide(10, 'stop', true, 0, 'key', 2), 'finish'); g.drawn('talk', 425);
  assert.equal(g.decide(426, 'talk', false, 1, 'pointer', 1), 'redraw');
});
test('two touches: 33 down on Stop, 34 stops, 33 clicks 480 ms later: never starts', () => {
  const g = live(); g.down('pointer', 'stop', 33, 0); g.down('pointer', 'stop', 34, 10);
  assert.equal(g.decide(20, 'stop', true, 1, 'pointer', 34), 'finish'); g.drawn('talk', 30);
  assert.equal(g.decide(500, 'talk', false, 1, 'pointer', 33), 'redraw');
});
test('a pointer click with no down of its own never starts', () => {
  const g = afterStop(0);
  assert.equal(g.decide(2000, 'talk', false, 1, 'pointer', 8), 'ignore');
});
test('an assistive click starts only once the button has shown Talk for a moment', () => {
  const g = afterStop(100);
  assert.equal(g.decide(150, 'talk', false, 0), 'ignore');
  assert.equal(g.decide(450, 'talk', false, 0), 'start');
  assert.equal(pressGate().decide(0, 'talk', false, 0), 'start');
});

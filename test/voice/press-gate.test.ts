import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdBegan, holdEnded, newHold, pressGate } from '../../src/ui/mic-guard';

// The button showed Stop while recording, then a draw turned it into Talk at `talkAt`.
function afterStop(_talkAt?: number) { const g = pressGate(); g.drawn('stop'); g.drawn('talk'); return g; }
function live() { const g = pressGate(); g.drawn('stop'); return g; }

test('pointer down on Stop, up after the retry made it Talk, never starts', () => {
  const g = pressGate(); g.drawn('stop'); g.down('pointer', 'stop', 1); g.drawn('talk');
  assert.equal(g.decide('talk', false, 1, 'pointer', 1), 'redraw');
});
test('a second press 62 ms after a stale Stop does not start', () => {
  let t = 0; const g = pressGate(300, () => t);
  g.drawn('stop'); g.down('pointer', 'stop', 1);
  assert.equal(g.decide('stop', false, 1, 'pointer', 1), 'redraw');
  g.drawn('talk'); t = 62; g.down('pointer', 'talk', 1);
  assert.equal(g.decide('talk', false, 2, 'pointer', 1), 'ignore');
});
for (const [how, ms] of [['mouse', 82], ['Enter', 76], ['Space', 78], ['assistive click', 68], ['mouse', 103]] as const) {
  test(`a genuine ${how} Stop ${ms} ms after Talk stops at once`, () => {
    const g = live();
    if (how === 'mouse') { g.down('pointer', 'stop', 1); assert.equal(g.decide('stop', true, 1, 'pointer', 1), 'finish'); }
    else if (how === 'assistive click') assert.equal(g.decide('stop', true, 0), 'finish');
    else { const k = how === 'Space' ? 1 : 2; g.down('key', 'stop', k); assert.equal(g.decide('stop', true, 0, 'key', k), 'finish'); }
  });
}
test('an abandoned or stale Talk pointer down never blocks a click-only Stop', () => {
  const a = live(); a.down('pointer', 'talk', 1); a.abandon('pointer', 1);
  assert.equal(a.decide('stop', true, 0), 'finish');
  const b = live(); b.down('pointer', 'talk', 1);
  assert.equal(b.decide('stop', true, 0), 'finish');
});
test('the second click of a slow double click never starts, after a live or stale Stop', () => {
  const g = afterStop(10); g.down('pointer', 'talk', 1);
  assert.equal(g.decide('talk', false, 2, 'pointer', 1), 'ignore');
  const h = afterStop(10); h.down('pointer', 'talk', 1);
  assert.equal(h.decide('talk', false, 2, 'pointer', 1), 'ignore');
});
test('a deliberate restart at 875 ms works', () => {
  const g = afterStop(400); g.down('pointer', 'talk', 1);
  assert.equal(g.decide('talk', false, 1, 'pointer', 1), 'start');
});
test('a start right after Cancel or a display failure is not delayed', () => {
  const g = afterStop(30); g.down('pointer', 'talk', 1);
  assert.equal(g.decide('talk', false, 1, 'pointer', 1), 'start');
  const k = afterStop(30); k.down('key', 'talk', 2);
  assert.equal(k.decide('talk', false, 0, 'key', 2), 'start');
});
test('a start whose down came before the button last became Talk never starts', () => {
  const g = pressGate(); g.drawn('stop'); g.down('pointer', 'stop', 1); g.drawn('talk');
  assert.equal(g.decide('talk', false, 1, 'pointer', 1), 'redraw');
});
test('a Talk press while still listening and showing Talk only redraws', () => {
  const g = pressGate(); g.down('pointer', 'talk', 1);
  assert.equal(g.decide('talk', true, 1, 'pointer', 1), 'redraw');
});
test('a click-only press on a stale Stop look never starts, even with a stale Talk down', () => {
  const g = pressGate(); g.down('pointer', 'talk', 1); g.drawn('stop');
  assert.equal(g.decide('stop', false, 0), 'redraw');
});
test('Space held on a stale Stop, an unrelated pointerup elsewhere, then release after the redraw: never starts', () => {
  const g = pressGate(); g.drawn('stop'); g.down('key', 'stop', 1);
  g.abandon('pointer', 7); g.drawn('talk');
  assert.equal(g.decide('talk', false, 0, 'key', 1), 'redraw');
});
test("a pointer's abandon never clears keyboard intent, and one pointer never clears another", () => {
  const g = pressGate(); g.drawn('stop'); g.down('key', 'stop', 1); g.down('pointer', 'talk', 3);
  g.abandon('pointer', 3); g.abandon('pointer', 9); g.drawn('talk');
  assert.equal(g.decide('talk', false, 0, 'key', 1), 'redraw');
  const h = pressGate(); h.drawn('stop'); h.down('pointer', 'stop', 5); h.abandon('pointer', 4); h.drawn('talk');
  assert.equal(h.decide('talk', false, 1, 'pointer', 5), 'redraw');
});
test('a late touch click 420 ms after pointerup on a Stop down never starts', () => {
  const g = pressGate(); g.drawn('stop'); g.down('pointer', 'stop', 1); g.drawn('talk');
  assert.equal(g.decide('talk', false, 1, 'pointer', 1), 'redraw');
});
test('no expiry turns a Stop gesture into a start, even after a 1130 ms stall', () => {
  const g = live(); g.down('pointer', 'stop', 1); g.down('key', 'stop', 2);
  assert.equal(g.decide('stop', true, 0, 'key', 2), 'finish'); g.drawn('talk');
  assert.equal(g.decide('talk', false, 1, 'pointer', 1), 'redraw');
});
test('mouse held on Stop, Enter stops, release after the words came back: never starts', () => {
  const g = live(); g.down('pointer', 'stop', 1); g.down('key', 'stop', 2);
  assert.equal(g.decide('stop', true, 0, 'key', 2), 'finish'); g.drawn('talk');
  assert.equal(g.decide('talk', false, 1, 'pointer', 1), 'redraw');
});
test('two touches: 33 down on Stop, 34 stops, 33 clicks 480 ms later: never starts', () => {
  const g = live(); g.down('pointer', 'stop', 33); g.down('pointer', 'stop', 34);
  assert.equal(g.decide('stop', true, 1, 'pointer', 34), 'finish'); g.drawn('talk');
  assert.equal(g.decide('talk', false, 1, 'pointer', 33), 'redraw');
});
test('a pointer click with no down of its own never starts', () => {
  const g = afterStop(0);
  assert.equal(g.decide('talk', false, 1, 'pointer', 8), 'ignore');
});
test('an assistive click after Stop: ignored at once, starts after 300 ms of Talk', () => {
  let t = 0; const g = pressGate(300, () => t);
  g.began(); g.drawn('stop'); t = 100; assert.equal(g.decide('stop', true, 0), 'finish'); g.ended(); g.drawn('talk');
  t = 169; assert.equal(g.decide('talk', false, 0), 'ignore');
  t = 400; assert.equal(g.decide('talk', false, 0), 'start');
});
test('an assistive click after Cancel: ignored at once, starts after 300 ms of Talk', () => {
  let t = 0; const g = pressGate(300, () => t);
  g.began(); g.drawn('stop'); t = 50; g.ended(); g.drawn('talk');
  t = 160; assert.equal(g.decide('talk', false, 0), 'ignore');
  t = 432; assert.equal(g.decide('talk', false, 0), 'start');
});
test('a press with its own down is not delayed after Cancel', () => {
  let t = 0; const g = pressGate(300, () => t);
  g.drawn('stop'); t = 50; g.drawn('talk'); t = 60; g.down('pointer', 'talk', 1);
  assert.equal(g.decide('talk', false, 1, 'pointer', 1), 'start');
});
test('an assistive click on a fresh button starts', () => {
  assert.equal(pressGate().decide('talk', false, 0), 'start');
});
test('a down from a different window clock is still valid in its epoch', () => {
  const g = afterStop(); g.down('pointer', 'talk', 1);
  assert.equal(g.decide('talk', false, 1, 'pointer', 1), 'start');
});
test('a press that began on a disabled Talk, released after the words came back, never starts', () => {
  const g = afterStop(); g.down('pointer', 'off', 1);
  assert.equal(g.decide('talk', false, 1, 'pointer', 1), 'ignore');
  const k = afterStop(); k.down('key', 'off', 2);
  assert.equal(k.decide('talk', false, 0, 'key', 2), 'ignore');
});
test('a recording that ended before Stop was ever painted still holds a click-only press', () => {
  let t = 0; const g = pressGate(300, () => t);
  g.began(); t = 10; g.ended(); g.drawn('talk');
  t = 26; assert.equal(g.decide('talk', false, 0), 'ignore');
  t = 320; assert.equal(g.decide('talk', false, 0), 'start');
});
test('idle repaints never extend the hold', () => {
  let t = 0; const g = pressGate(300, () => t);
  g.began(); g.drawn('stop'); t = 10; g.ended(); g.drawn('talk');
  t = 200; g.drawn('talk'); t = 311; g.drawn('talk');
  assert.equal(g.decide('talk', false, 0), 'start');
});
test('the hold counts from the real end, not from a Talk look while the words are written', () => {
  let t = 0; const g = pressGate(300, () => t);
  g.began(); g.drawn('stop'); t = 10; g.drawn('off'); t = 900; g.ended(); g.drawn('talk');
  t = 950; assert.equal(g.decide('talk', false, 0), 'ignore');
});
test('a pane opened after an end shares the chat hold, with the real end time', () => {
  let t = 0; const hold = newHold();
  const a = pressGate(300, () => t, hold); a.began(); t = 100; a.ended();
  t = 157; const b = pressGate(300, () => t, hold);
  assert.equal(b.decide('talk', false, 0), 'ignore');
  t = 401; assert.equal(b.decide('talk', false, 0), 'start');
});
test('a pane opened while the chat is busy waits for its real end', () => {
  let t = 0; const hold = newHold();
  const a = pressGate(300, () => t, hold); a.began();
  t = 28; const b = pressGate(300, () => t, hold);
  assert.equal(b.decide('talk', false, 0), 'ignore');
  t = 900; b.ended(); a.ended();
  t = 950; assert.equal(b.decide('talk', false, 0), 'ignore');
  t = 1200; assert.equal(a.decide('talk', false, 0), 'start');
});
test('every pane seeing the same end never extends the hold', () => {
  let t = 0; const hold = newHold();
  const a = pressGate(300, () => t, hold), b = pressGate(300, () => t, hold);
  a.began(); b.began(); t = 10; a.ended(); t = 200; b.ended(); b.drawn('talk');
  t = 311; assert.equal(b.decide('talk', false, 0), 'start');
});
test('a genuine Stop is never throttled in a shared hold', () => {
  const hold = newHold(); const a = pressGate(300, () => 0, hold); a.began(); a.drawn('stop');
  assert.equal(a.decide('stop', true, 0), 'finish');
});
test('a pane opened during transcription waits for the real end', () => {
  let t = 0; const hold = newHold();
  const a = pressGate(300, () => t, hold); a.began(); a.drawn('stop'); t = 100; a.drawn('off');
  t = 300; const b = pressGate(300, () => t, hold); b.drawn('off');
  assert.equal(b.decide('talk', false, 0), 'ignore');
  t = 700; a.ended(); b.ended(); b.drawn('talk');
  t = 750; assert.equal(b.decide('talk', false, 0), 'ignore');
  t = 1001; assert.equal(b.decide('talk', false, 0), 'start');
});
test('B joins while listening, Stops in B, 500 ms writing, a click-only press 150 ms after the words never starts', () => {
  let t = 0; const hold = newHold();
  const a = pressGate(300, () => t, hold); a.began(); a.drawn('stop');
  t = 100; const b = pressGate(300, () => t, hold); b.began(); b.drawn('stop'); b.down('pointer', 'stop', 1);
  t = 200; assert.equal(b.decide('stop', true, 1, 'pointer', 1), 'finish'); b.drawn('off'); a.drawn('off');
  t = 700; a.ended(); b.ended(); b.drawn('talk');
  t = 850; assert.equal(b.decide('talk', false, 0), 'ignore');
});
test('a recording that ends with no pane open keeps its real end time for a reopened pane', () => {
  let t = 0; const hold = newHold();
  const a = pressGate(300, () => t, hold); a.began();
  t = 100; holdEnded(hold, t);
  t = 500; const b = pressGate(300, () => t, hold);
  assert.equal(b.decide('talk', false, 0), 'start');
  const h2 = newHold(); holdBegan(h2); holdEnded(h2, 1000); holdEnded(h2, 1200);
  assert.equal(h2.endedAt, 1000);
});

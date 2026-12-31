// Losing a hovered button should not move the turn being read.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'repro-anchor-'));
const script = path.join(box, 'script.json');
const gate = path.join(box, 'gate');
const env = { FAKE_TOOL_SCRIPT: script, XDG_STATE_HOME: box };
const o = await open({ env, dark: true, size: '1200x800' });
const { page } = o;

const E = (fn, ...a) => page.evaluate(
  ([id, src, a]) => (0, eval)('(' + src + ')')(window.app.plugins.plugins[id].store.agents, ...a),
  [manifest.id, String(fn), a],
);
const until = async (f, label) => {
  for (let i = 0; i < 120; i++) { if (await f()) return; await wait(60); }
  throw Error('Timed out: ' + label);
};

try {
  await page.evaluate(async ([id, file]) => {
    const { vault, plugins } = window.app;
    await plugins.plugins[id].store.setProvider('codex', { file });
    await vault.createFolder('Repro');
    for (const n of ['a', 'b', 'c', 'd']) await vault.create(`Repro/${n}.md`, `${n} line\n`);
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);

  await o.allowNotes({ scope: 'folders', folders: ['Repro'], excluded: [] });
  await E(g => g.turnOn(true));
  const settings = { job: 'Test', instructions: '', model: '', enabled: true, folders: [{ path: 'Repro', edit: true, create: true }] };
  const aId = (await E((g, s) => g.saveAgent({ ...s, name: 'Alpha' }), settings)).value;
  const bId = (await E((g, s) => g.saveAgent({ ...s, name: 'Beta' }), settings)).value;
  // The notes just made may not have been read yet. Preparing shows what would go out and sends nothing.
  await until(() => E((g, agent) => g.prepare({ agent, task: 'Ready?', notes: [] }).ok, aId), 'the Repro folder may be given to the agent');

  const runJob = async (ag, task, notes, ops, paused = false) => {
    rmSync(gate, { force: true });
    writeFileSync(script, JSON.stringify({ operations: ops, ...(paused ? { gate, activity: 2 } : {}) }));
    const res = await E((g, ag, task, notes) => {
      const p = g.prepare({ agent: ag, task, notes });
      return p.ok ? g.run(p.value) : p;
    }, ag, task, notes);
    assert.ok(res.ok, res.message);
    if (!paused) await until(async () => !(await E(g => g.get().runs.some(r => ['working', 'changing'].includes(r.state)))), task);
    return res.value;
  };

  const earlier = [];
  for (let i = 0; i < 5; i++) earlier.push(await runJob(aId, `Filler ${i}`, [], []));
  const rUndo = await runJob(aId, 'Edit for Undo hover jump', ['Repro/a.md', 'Repro/b.md'], [
    { kind: 'append', file: 'a.md', text: 'added a' },
    { kind: 'append', file: 'b.md', text: 'added b' },
  ]);
  const rUnder = await runJob(aId, 'Edit for the button behind Stop', ['Repro/d.md'], [
    { kind: 'append', file: 'd.md', text: 'added d' },
  ]);
  const rLeft = await runJob(aId, 'Single delete for Leave out notice', ['Repro/c.md'], [
    { kind: 'delete', file: 'c.md' },
  ]);

  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  const desk = page.locator('.crosscheck-desk:visible').first();
  await desk.waitFor();
  await desk.locator(`[data-place="task:${aId}"]`).click();
  const thread = desk.locator('.crosscheck-agent-thread:visible');
  await thread.waitFor();

  // Case 1: Undo run with pointer left on button
  const undoTurn = thread.locator(`[data-turn="${rUndo}"]`);
  const undoBtn = undoTurn.locator('[data-action="undo-run"]');
  await undoBtn.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await wait(850);
  const scrollBeforeUndo = await desk.evaluate(el => el.scrollTop);
  const turnYBeforeUndo = (await undoTurn.boundingBox()).y;
  const undoBox = await undoBtn.boundingBox();
  await page.mouse.move(undoBox.x + undoBox.width / 2, undoBox.y + undoBox.height / 2);
  await page.mouse.click(undoBox.x + undoBox.width / 2, undoBox.y + undoBox.height / 2);
  await until(async () => (await E((g, id) => g.get().runs.find(r => r.id === id)?.changes.every(c => c.state === 'undone'), rUndo)), 'rUndo undone');
  await wait(200);
  const scrollAfterUndo = await desk.evaluate(el => el.scrollTop);
  const turnYAfterUndo = (await undoTurn.boundingBox()).y;
  console.log('Case 1 (Undo run hover):', {
    scrollBeforeUndo, scrollAfterUndo, deltaScroll: scrollAfterUndo - scrollBeforeUndo,
    turnMovedBy: Math.round(turnYAfterUndo - turnYBeforeUndo), buttonAt: Math.round(undoBox.y),
  });
  await o.shot('anchor-undo');

  // Case 2: Stop with pointer left on button while scrolled down
  const first = await runJob(aId, 'Stop while reading an earlier turn', [], [], true);
  const stopBtn = thread.locator('.crosscheck-thread-top [data-action="stop"]');
  await stopBtn.waitFor();
  const reading = thread.locator(`[data-turn="${earlier[3]}"]`);
  await reading.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const readingY = (await reading.boundingBox()).y;
  assert.ok(await reading.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }));
  await stopBtn.click();
  writeFileSync(gate, '');
  const stopped = id => until(async () => (await E((g, key) => g.get().runs.find(r => r.id === key)?.state, id)) === 'stopped', 'run stopped');
  await stopped(first);
  await stopBtn.waitFor({ state: 'hidden' });
  const readingMoved = (await reading.boundingBox()).y - readingY;
  console.log('Visible turn moved by:', readingMoved);

  // Tuck Undo run behind the sticky bar, away from both scroll limits.
  const rLive = await runJob(aId, 'Live for Stop hover jump', [], [], true);
  await stopBtn.waitFor();
  const turn = thread.locator(`[data-turn="${rUnder}"]`);
  const under = turn.locator('[data-action="undo-run"]');
  const leftTurn = thread.locator(`[data-turn="${rLeft}"]`);
  const review = leftTurn.locator('[data-action="review"]');
  await review.click();
  const stopBox = await stopBtn.boundingBox();
  const x = stopBox.x + stopBox.width / 2, y = stopBox.y + stopBox.height / 2;
  const tx = await under.evaluate((button, y) => {
    const desk = button.closest('.crosscheck-desk'), r = button.getBoundingClientRect();
    desk.scrollTop += r.top + r.height / 2 - y;
    return r.left + r.width / 2;
  }, y);
  await wait(850);
  const scrollBeforeStop = await desk.evaluate(el => el.scrollTop);
  assert.ok(await desk.evaluate(el => el.scrollTop > 60 && el.scrollTop < el.scrollHeight - el.clientHeight));
  assert.ok(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.crosscheck-thread-top'), [tx, y]));
  // The next turn also loses a line of wait text above it. Measure the turn with Undo itself.
  const turnBefore = (await turn.boundingBox()).y;
  const nextBefore = (await leftTurn.boundingBox()).y;
  await o.shot('anchor-covered');
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
  writeFileSync(gate, '');
  await stopped(rLive);
  // A locator click would wait out the guard and then actually undo the edit.
  const uncovered = await under.evaluate((button, [tx, x, y]) => {
    const atStop = document.elementFromPoint(x, y)?.closest('button');
    return {
      atPoint: button.contains(document.elementFromPoint(tx, y)), disabled: button.disabled, held: button.getAttribute('aria-disabled'),
      activeAtStop: !!atStop && !atStop.disabled && atStop.getAttribute('aria-disabled') !== 'true',
    };
  }, [tx, x, y]);
  if (uncovered.atPoint) await page.mouse.click(tx, y);
  const nextHeld = await leftTurn.locator('[data-action="approve"]:visible, [data-action="leave-out"]:visible')
    .evaluateAll(buttons => buttons.map(b => b.getAttribute('aria-disabled')));
  await wait(150);
  assert.equal(await E((g, id) => g.get().runs.find(r => r.id === id).changes[0].state, rUnder), 'applied');
  assert.match(o.read('Repro/d.md'), /added d/);
  const scrollAfterStop = await desk.evaluate(el => el.scrollTop);
  const turnMoved = (await turn.boundingBox()).y - turnBefore;
  console.log('Case 2 (Stop hover):', {
    scrollBeforeStop, scrollAfterStop, deltaScroll: scrollAfterStop - scrollBeforeStop, turnMoved, uncovered,
    nextMoved: (await leftTurn.boundingBox()).y - nextBefore, nextHeld,
  });
  await o.shot('anchor-stop');

  await review.click();
  await review.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const finishes = await runJob(aId, 'Finish while hovering Review', [], [], true);
  await stopBtn.waitFor();
  await review.hover();
  const reviewBefore = (await review.boundingBox()).y;
  writeFileSync(gate, '');
  await until(async () => (await E((g, id) => g.get().runs.find(r => r.id === id)?.state, finishes)) === 'done', 'run finished');
  await stopBtn.waitFor({ state: 'hidden' });
  const reviewMoved = (await review.boundingBox()).y - reviewBefore;
  console.log('Review moved by:', reviewMoved);
  // Half a pixel of scroll rounding moves no button from under a pointer.
  assert.ok(Math.abs(reviewMoved) < 1, String(reviewMoved));
  assert.ok(await review.evaluate(el => el.matches(':hover')));
  await o.shot('anchor-review');

  // Case 3: Settled-receipt BLOCKED notice when nothing waits & canUndo === false
  await review.click();
  await wait(850);
  await leftTurn.locator('[data-action="leave-out"]').click();
  await until(async () => (await E((g, id) => g.get().runs.find(r => r.id === id)?.changes[0]?.state, rLeft)) === 'left-out', 'rLeft left-out');
  const rBeta = await runJob(bId, 'Beta live run', [], [], true);
  await wait(200);
  const blockedShown = await leftTurn.evaluate(el =>
    [...el.querySelectorAll('.crosscheck-faint')].some(n => n.checkVisibility() && /Review now\./.test(n.textContent || '')),
  );
  console.log('Case 3 (Settled receipt BLOCKED notice):', { blockedShown });
  writeFileSync(gate, '');
  await until(async () => !(await E(g => g.get().runs.some(r => ['working', 'changing'].includes(r.state)))), 'beta done');
  assert.deepEqual({
    jumpedUndo: Math.abs(turnYAfterUndo - turnYBeforeUndo) >= 30,
    jumpedStop: Math.abs(scrollAfterStop - scrollBeforeStop) >= 60,
    blockedShown,
  }, { jumpedUndo: false, jumpedStop: false, blockedShown: false });
  assert.equal(readingMoved, 0);
  assert.equal(turnMoved, 0);
  assert.deepEqual(uncovered, { atPoint: true, disabled: false, held: 'true', activeAtStop: false });
  assert.deepEqual(nextHeld, ['true', 'true']);

  assert.deepEqual(o.errors, []);
  console.log('passed');
} finally {
  await o.close();
  rmSync(box, { recursive: true, force: true });
}

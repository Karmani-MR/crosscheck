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
    for (const n of ['a', 'b', 'c']) await vault.create(`Repro/${n}.md`, `${n} line\n`);
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);

  await E(g => g.turnOn(true));
  const settings = { job: 'Test', instructions: '', model: '', enabled: true, folders: [{ path: 'Repro', edit: true, create: true }] };
  const aId = (await E((g, s) => g.saveAgent({ ...s, name: 'Alpha' }), settings)).value;
  const bId = (await E((g, s) => g.saveAgent({ ...s, name: 'Beta' }), settings)).value;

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

  for (let i = 0; i < 5; i++) await runJob(aId, `Filler ${i}`, [], []);
  const rUndo = await runJob(aId, 'Edit for Undo hover jump', ['Repro/a.md', 'Repro/b.md'], [
    { kind: 'append', file: 'a.md', text: 'added a' },
    { kind: 'append', file: 'b.md', text: 'added b' },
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
  const rLive = await runJob(aId, 'Live for Stop hover jump', [], [], true);
  const stopBtn = thread.locator('.crosscheck-thread-top [data-action="stop"]');
  await stopBtn.waitFor();
  await desk.evaluate(el => { el.scrollTop = 500; });
  await wait(100);
  const scrollBeforeStop = await desk.evaluate(el => el.scrollTop);
  const stopBox = await stopBtn.boundingBox();
  await page.mouse.move(stopBox.x + stopBox.width / 2, stopBox.y + stopBox.height / 2);
  await page.mouse.click(stopBox.x + stopBox.width / 2, stopBox.y + stopBox.height / 2);
  writeFileSync(gate, '');
  await until(async () => (await E((g, id) => g.get().runs.find(r => r.id === id)?.state, rLive)) === 'stopped', 'rLive stopped');
  await wait(200);
  const scrollAfterStop = await desk.evaluate(el => el.scrollTop);
  console.log('Case 2 (Stop hover):', {
    scrollBeforeStop, scrollAfterStop, deltaScroll: scrollAfterStop - scrollBeforeStop, buttonAt: Math.round(stopBox.y),
  });
  await o.shot('anchor-stop');

  // Case 3: Settled-receipt BLOCKED notice when nothing waits & canUndo === false
  const leftTurn = thread.locator(`[data-turn="${rLeft}"]`);
  await leftTurn.locator('[data-action="review"]').click();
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

  assert.deepEqual(o.errors, []);
  console.log('passed');
} finally {
  await o.close();
  rmSync(box, { recursive: true, force: true });
}

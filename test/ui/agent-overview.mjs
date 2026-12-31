// A run finishes while someone is reading, pressing or moving through the overview.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'agent-overview-')), script = path.join(dir, 'script.json');
mkdirSync(path.join(root, 'artifacts'), { recursive: true });
const o = await open({ size: '1450x1250', env: { FAKE_TOOL_SCRIPT: script, XDG_STATE_HOME: dir } }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible'), list = desk.locator('.crosscheck-desk-list:visible');
const title = id => list.locator('[data-place="run:' + id + '"]:visible');
const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };
const shot = async name => page.screenshot({ clip: await desk.boundingBox(), path: path.join(root, 'artifacts', 'overview-' + name + '.png') });
const start = async (task, gate, operations = []) => {
  writeFileSync(script, JSON.stringify({ reply: 'The trip starts at nine.', operations, gate }));
  const result = await page.evaluate(task => {
    const agents = window.overviewAgents;
    const plan = agents.prepare({ agent: agents.get().agents[0].id, task, notes: ['Shop/Launch.md'] });
    return plan.ok ? agents.run(plan.value) : plan;
  }, task);
  assert.ok(result.ok, result.message);
  if (gate) await list.locator('.crosscheck-running [data-place="run:' + result.value + '"]').waitFor();
  return result.value;
};
const settled = id => page.waitForFunction(id => !['working', 'changing'].includes(window.overviewAgents.get().runs.find(r => r.id === id).state), id);

try {
  console.log('Obsidian', o.version);
  await page.evaluate(async ([id, tool]) => {
    const store = window.app.plugins.plugins[id].store, agents = window.overviewAgents = store.agents;
    await store.setProvider('codex', { file: tool });
    await window.app.vault.createFolder('Shop');
    await window.app.vault.create('Shop/Launch.md', 'Kayaks at the pier.\n');
    agents.turnOn(true);
    const result = agents.saveAgent({ name: 'Trip planner', job: 'Prepare the kayak trips', instructions: '', enabled: true, model: '',
      folders: [{ path: 'Shop', edit: true, create: false }] });
    if (!result.ok) throw Error(result.message);
    window.undoAttempts = 0;
    const undo = agents.undo.bind(agents);
    agents.undo = (...args) => { window.undoAttempts++; return undo(...args); };
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();
  const done = await start('Add the launch time.', undefined, [{ kind: 'append', file: 'Launch.md', text: 'High tide at 9.' }]);
  await settled(done);
  await page.evaluate(() => {
    window.app.commands.executeCommandById('crosscheck:open-agents');
    window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = '300px';
  });
  const gate = path.join(dir, 'first'), running = await start('Check the afternoon trip.', gate);
  const undo = title(done).locator('..').locator('[data-action="undo-run"]');
  await undo.waitFor();
  assert.ok(await undo.isDisabled());
  for (const theme of ['dark', 'light']) {
    await desk.evaluate((el, theme) => {
      document.body.classList.toggle('theme-dark', theme === 'dark');
      document.body.classList.toggle('theme-light', theme === 'light');
      for (const [key, size] of [['medium', 23], ['small', 21], ['smaller', 19]]) el.style.setProperty('--font-ui-' + key, size + 'px');
    }, theme);
    await undo.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await wait(150);
    const overflow = await undo.evaluate(el => {
      const desk = el.closest('.crosscheck-desk');
      return Math.max(el.getBoundingClientRect().right - el.parentElement.getBoundingClientRect().right, desk.scrollWidth - desk.clientWidth, el.scrollWidth - el.clientWidth);
    });
    check(overflow <= 1, theme + ': overflow ' + overflow);
    await shot('large-' + theme);
  }
  await desk.evaluate(el => { for (const key of ['medium', 'small', 'smaller']) el.style.removeProperty('--font-ui-' + key); });
  await undo.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await wait(200);
  const before = await undo.boundingBox();
  await page.mouse.move(before.x + 35, before.y + before.height / 2);
  await page.mouse.down();
  writeFileSync(gate, '');
  await settled(running);
  await wait(1100);
  const during = await undo.boundingBox();
  check(during.y === before.y && during.x === before.x && await undo.isDisabled(), 'Undo moved while pressed: ' + (during.y - before.y));
  await shot('while-pressed');
  await page.mouse.up();
  check(await undo.isDisabled(), 'Undo unlocked immediately on release');
  await list.locator('.crosscheck-running').waitFor({ state: 'hidden', timeout: 2000 });
  assert.equal(await page.evaluate(() => window.undoAttempts), 0);
  await shot('released');
  await wait(800);
  // Another tab can settle the same run immediately. Change only the view, not the saved record.
  check(await undo.evaluate((button, id) => {
    const overview = window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.overview;
    const data = window.overviewAgents.get();
    button.focus();
    overview.draw({ ...data, runs: data.runs.map(r => r.id === id ? { ...r, version: r.version + 1, changes: [] } : r) });
    const kept = document.activeElement.dataset.place === 'run:' + id;
    overview.draw(data);
    return kept;
  }, done), 'Immediate Undo lost focus instead of returning to the same task');
  await undo.dblclick();
  await page.waitForFunction(() => window.overviewAgents.get().runs.some(r => r.changes.some(c => c.state === 'undone')));
  assert.equal(await page.evaluate(() => window.undoAttempts), 1);
  await undo.waitFor({ state: 'hidden' });
  check(await title(done).evaluate(el => el === document.activeElement), 'Undo lost focus instead of returning to the same task');
  await shot('undo-focus');

  const next = path.join(dir, 'second'), focused = await start('Count the blue kayaks.', next);
  await desk.evaluate(el => { el.style.height = '260px'; });
  await title(focused).focus();
  await desk.evaluate(el => { el.scrollTop = 0; });
  writeFileSync(next, '');
  await settled(focused);
  await list.locator('.crosscheck-running').waitFor({ state: 'hidden' });
  check(await title(focused).evaluate(el => el === document.activeElement), 'Focus left the completed task');
  check(await title(focused).evaluate(el => el.getBoundingClientRect().top > el.closest('.crosscheck-desk').getBoundingClientRect().bottom), 'Test needs the finished row below the fold');
  check(await desk.evaluate(el => el.scrollTop === 0), 'Focus scrolled the list');
  await desk.evaluate(el => { el.style.height = ''; });
  await shot('focus');

  // A new finish pushes the second row off the page without opening the rest of the history.
  const gate3 = path.join(dir, 'page'), newest = await start('Count the spare paddles.', gate3);
  const history = list.locator('.crosscheck-past [data-place]:visible');
  assert.equal(await history.count(), 2);
  await history.nth(1).focus();
  const older = await history.nth(1).getAttribute('data-place');
  writeFileSync(gate3, '');
  await settled(newest);
  await list.locator('.crosscheck-running').waitFor({ state: 'hidden' });
  assert.equal(await history.count(), 2);
  assert.notEqual(await history.nth(1).getAttribute('data-place'), older);
  check(await history.nth(1).evaluate(el => el === document.activeElement), 'Focus did not follow the second history slot');
  await shot('history-focus');

  const last = await start('Check the tide.', path.join(dir, 'third'));
  const heading = await list.locator('h1').boundingBox();
  await page.mouse.move(heading.x + 2, heading.y + 2);
  await page.mouse.down();
  await title(last).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await settled(last);
  assert.equal(await page.evaluate(() => window.overviewAgents.get().runs[0].state), 'stopped');
  await page.mouse.up();
  await list.locator('.crosscheck-running').waitFor({ state: 'hidden', timeout: 2000 });
  check(await title(last).evaluate(el => el === document.activeElement), 'Stop did not return to the same task');
  const fallback = await list.evaluate(el => {
    const overview = window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.overview;
    const data = window.overviewAgents.get();
    overview.draw({ ...data, runs: [] });
    const heading = document.activeElement === el.querySelector('h1');
    const outside = document.body.createEl('button');
    outside.focus();
    overview.draw(data);
    const kept = document.activeElement === outside;
    outside.remove();
    return { heading, kept };
  });
  check(fallback.heading, 'An empty section did not return focus to the page heading');
  check(fallback.kept, 'A redraw took focus from outside the overview');
  assert.deepEqual(o.errors, []);
  assert.deepEqual(failures, []);
  console.log('Passed both themes, held Undo, focus and Stop');
} finally { await o.close(); rmSync(dir, { recursive: true, force: true }); }

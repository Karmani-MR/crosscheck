// A single decision must not reach the row that takes its place, in either tab.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const light = process.argv.includes('light'), theme = light ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'crosscheck-clicks-')), script = path.join(box, 'script.json');
const env = { FAKE_TOOL_SCRIPT: script, XDG_STATE_HOME: box };
const o = await open({ env, dark: !light, size: '1540x1790' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible');
const action = (name, inBox = desk) => inBox.locator((name === 'run' ? '[data-run]' : '[data-action="' + name + '"]') + ':visible');
const front = second => page.evaluate(second => {
  const { workspace } = window.app;
  workspace.setActiveLeaf(window.agentTabs[Number(second)], { focus: true });
}, second);
const get = () => page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().runs, manifest.id);
const until = async test => {
  for (let i = 0; i < 150; i++) { if (await test()) return; await wait(50); }
  throw Error('Timed out: ' + test);
};
const job = async (notes, operations, pause = false) => {
  writeFileSync(script, JSON.stringify({operations, delayMs: pause ? 60000 : 0}));
  const result = await page.evaluate(([id, notes]) => {
    const agents = window.app.plugins.plugins[id].store.agents;
    const plan = agents.prepare({agent: agents.get().agents[0].id, task: 'Review these notes.', notes});
    return plan.ok ? agents.run(plan.value) : plan;
  }, [manifest.id, notes]);
  assert.ok(result.ok, result.message);
  if (!pause) await until(async () => !['working', 'changing'].includes((await get())[0].state));
  return result.value;
};
const hit = async (button, count) => {
  if (count === 'Enter') {
    await button.focus();
    await page.keyboard.down('Enter');
    for (let n = 0; n < 3; n++) { await wait(110); await page.keyboard.down('Enter'); }
    await page.keyboard.up('Enter');
    return;
  }
  const b = await button.boundingBox();
  await page.mouse.move(b.x + 10, b.y + 10);
  for (let i = 1; i <= count; i++) {
    await page.mouse.down({clickCount: i});
    await page.mouse.up({clickCount: i});
    if (i < count) await wait(180);
  }
};
try {
  console.log('Obsidian', o.version, theme);
  await page.evaluate(async ([id, file]) => {
    const { workspace, vault, plugins } = window.app, store = plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    const agents = store.agents;
    agents.turnOn(true);
    await vault.createFolder('Guide');
    agents.saveAgent({ name: 'Editor', job: 'Update the guide', enabled: true, instructions: '', model: '',
      folders: [{path: 'Guide', edit: true, create: true}] });
    window.agentTabs = [];
    for (let i = 0; i < 2; i++) {
      const leaf = workspace.getLeaf('tab');
      await leaf.setViewState({type: 'crosscheck-agents', active: true});
      window.agentTabs.push(leaf);
    }
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();

  let sample = 0;
  for (const name of ['approve', 'leave-out', 'undo']) {
    for (const count of [2, 3, 'Enter']) {
      const files = Array.from({length: 6}, (_, i) => 'Trip ' + sample + '-' + i + '.md');
      const notes = files.map(f => 'Guide/' + f);
      await page.evaluate(async notes => {
        for (const path of notes) await window.app.vault.create(path, 'Same length.\n');
      }, notes);
      const run = await job(notes, files.map((file, i) => i < 3 ? {kind: 'delete', file} : {kind:'append', file, text:'Added.'}));
      await front(false);
      await desk.locator('[data-place="run:' + run + '"]:visible').first().click();
      const turn = desk.locator('[data-turn="' + run + '"]:visible');
      for (const b of await action('review', turn).all()) await b.click();
      await front(true);
      // The other tab shows the team feed, where the same run has its own waiting rows.
      const rows = desk.locator('[data-turn="' + run + '"]:visible .crosscheck-pending:visible');
      for (let i = 0; i < 3; i++) await action('review', rows.nth(i)).click();
      const inline = name !== 'undo' && sample % 2 === 1;
      await front(inline);
      if (name === 'undo') for (const b of await action('expand', turn).all()) await b.click();
      const group = inline ? rows : turn;
      const buttons = action(name, group);
      assert.equal(await buttons.count(), 3);
      await buttons.first().scrollIntoViewIfNeeded();
      await until(() => buttons.first().isEnabled());
      const before = await buttons.nth(1).boundingBox();
      // A click delivered without a matching pointerdown must not work.
      await buttons.first().dispatchEvent('click', {detail: 1});
      await wait(100);
      assert.deepEqual((await get())[0].changes.map(c => c.state), ['held', 'held', 'held', 'applied', 'applied', 'applied']);
      await hit(buttons.first(), count);
      await wait(550);
      const states = (await get())[0].changes.map(c => c.state);
      assert.deepEqual(states, [name === 'approve' ? 'applied' : name === 'leave-out' ? 'left-out' : 'held',
        'held', 'held', name === 'undo' ? 'undone' : 'applied', 'applied', 'applied']);
      if (name !== 'undo') {
        const after = await buttons.first().boundingBox();
        assert.ok(Math.abs(before.y - after.y) < 1, JSON.stringify({before, after}));
        assert.equal(await desk.locator('.crosscheck-receipt:visible').count(), 1);
        assert.notEqual(await page.evaluate(() => document.activeElement.dataset.action), 'approve');
        if (count === 3) await o.shot('receipt-' + name + '-' + theme);
      }
      console.log(name, count, inline ? 'overview' : 'run', states.join(', '));
      await front(false);
      await action('back').click();
      await front(true);
      await desk.locator('[data-place="run:' + run + '"]:visible').first().click();
      await action('back').click();
      sample++;
    }
  }

  // Stay on the older run as another run finishes. The Undo button unlocks under a resting pointer.
  const older = (await get())[0].id;
  await desk.locator('[data-place="run:' + older + '"]:visible').first().click();
  const undo = action('undo-run', desk.locator('[data-turn="' + older + '"]:visible'));
  await undo.focus();
  await job([], [], true);
  assert.ok(await undo.isDisabled());
  assert.notEqual(await page.evaluate(() => document.activeElement.tagName), 'BODY');
  const b = await undo.boundingBox();
  await page.mouse.move(b.x + 10, b.y + 10);
  await page.evaluate(id => {
    const agents = window.app.plugins.plugins[id].store.agents;
    agents.stop(agents.get().runs[0].id);
  }, manifest.id);
  await until(async () => !(await undo.evaluate(el => el.disabled)));
  await wait(120);
  await page.mouse.down(); await page.mouse.up();
  assert.equal(await page.locator('.crosscheck-modal:visible').count(), 0);
  await wait(550);
  await undo.click();
  await page.locator('.crosscheck-modal:visible').getByRole('button', {name:'Cancel'}).click();
  assert.deepEqual(o.errors, []);
  console.log('passed');
} catch (e) {
  await o.shot('agent-clicks-failure-' + theme);
  console.error(o.errors, (await desk.innerText().catch(() => '')).slice(0, 900));
  throw e;
} finally { await o.close(); rmSync(box, {recursive:true, force:true}); }

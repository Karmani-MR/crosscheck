// A real Obsidian, with a counter in place of launching an agent. Run all cases even on the old form.
import assert from 'node:assert/strict';
import path from 'node:path';
import { manifest, open, root, wait, readThrough } from '../obsidian/harness.mjs';

const o = await open({ dark: true }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible');
// An agent's thread. The team page, with its own task box, is hidden beside it.
const main = desk.locator('.crosscheck-desk-main');
const action = name => desk.locator((name === 'run' ? '[data-run]' : '[data-action="' + name + '"]') + ':visible').first();
const start = action('run'), task = desk.locator('[data-field="task"]:visible'), text = main.locator('.crosscheck-exact-text');
const failures = [];
try {
  console.log('Obsidian', o.version);
  const made = await page.evaluate(async ([id, file]) => {
    const { vault, plugins } = window.app, store = plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    await vault.createFolder('Guide');
    await vault.create('Guide/Map.md', 'Original map.\n');
    await vault.create('Guide/Pier.md', 'Meet at the pier.\u200b\n');
    await vault.create('Guide/Trail.md', 'Take the south trail.\n');
    const agents = store.agents;
    agents.turnOn(true);
    window.attempts = 0;
    agents.run = () => { window.attempts++; return { ok: false, message: 'Recorded by the test.' }; };
    return agents.saveAgent({ name: 'Editor', job: 'Edit the guide', instructions: '', enabled: true, model: '',
      folders: [{ path: 'Guide', edit: true, create: true }] });
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();
  assert.ok(made.ok);
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  await desk.locator('[data-place="task:' + made.value + '"]:visible').click();
  const attempts = () => page.evaluate(() => window.attempts);
  const check = async (name, gesture) => {
    await wait(1100);
    const before = await attempts();
    await gesture();
    const n = await attempts() - before, open = await text.isVisible();
    console.log(name, 'launch attempts:', n, 'preview open:', open);
    if (n || !open) failures.push(name);
  };
  const close = async () => {
    if (!await text.isVisible()) await action('show-text').click();
    await action('show-text').click();
  };
  await task.fill('Find the dock.');
  await check('Double click', () => start.dblclick());
  await o.shot('check-double');
  await close();
  await task.fill('Find the pier.');
  await check('Held Enter', async () => {
    await start.focus();
    await page.keyboard.down('Enter');
    await wait(850);
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
  });
  await close();
  await task.fill('Find the boathouse.');
  await check('Task changed', () => start.click());
  await check('Press during the guard', async () => {
    await close();
    await task.fill('Find the jetty.');
    await wait(1100);
    await start.click();
    await wait(350);
    await start.evaluate(el => el.click());
    await wait(400);
  });
  await close();
  if (await action('add-notes').count()) await action('add-notes').click();
  await desk.locator('[data-note="Guide/Map.md"]:visible').click();
  if (await action('add-notes').count()) await action('add-notes').click();
  await check('Notes changed', () => start.click());
  await close();
  await page.evaluate(async () => {
    const { vault, workspace } = window.app;
    await vault.modify(vault.getFileByPath('Guide/Map.md'), 'Updated map.\n');
    workspace.trigger('layout-change');
  });
  await page.waitForFunction(() => document.querySelector('.crosscheck-desk-main .crosscheck-exact-text').value.includes('Updated map.'));
  await check('Note text changed', () => start.click());
  for (const change of ['Rights', 'Job']) {
    await close();
    const saved = await page.evaluate(([id, change]) => {
      const agents = window.app.plugins.plugins[id].store.agents, a = agents.get().agents[0];
      const edit = change === 'Rights' ? { folders: [{path: 'Guide', edit: false, create: false}] } : { job: 'Read the guide' };
      return agents.saveAgent({ ...a, ...edit }, a.id);
    }, [manifest.id, change]);
    assert.ok(saved.ok, saved.message);
    await check(change + ' changed', () => start.click());
  }
  const scrollAway = height => page.evaluate(height => {
    const view = window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view;
    view.containerEl.style.width = '300px';
    const desk = view.containerEl.querySelector('.crosscheck-desk');
    desk.style.height = height + 'px';
    desk.scrollTop = desk.querySelector('.crosscheck-desk-main').scrollTop = 0;
    // With the scroll bar, which the agent page has on its frame.
    return [desk.offsetWidth, desk.clientHeight];
  }, height);
  // A sticky bar can cover the centre of the preview in a short pane.
  const inView = () => text.evaluate(el => {
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2;
    for (let y = r.top + 10; y < r.bottom; y += 20) {
      if (el.ownerDocument.elementFromPoint(x, y) === el) return true;
    }
    return false;
  });
  const offscreen = async (name, height, change) => {
    assert.deepEqual(await scrollAway(height), [300, height]);
    assert.ok(await text.isVisible());
    assert.equal(await inView(), false);
    await change();
    await check(name, async () => {
      assert.ok(await text.isVisible());
      assert.equal(await inView(), false);
      await start.dblclick();
    });
    const visible = await inView();
    console.log(name, 'preview in view:', visible);
    if (!visible) failures.push(name + ': preview not in view');
    await o.shot('check-' + name.replaceAll(' ', '-').toLowerCase());
  };
  await offscreen('Picked note edited at 300x580', 580, async () => {
    await page.evaluate(async () => {
      const { vault, workspace } = window.app;
      await vault.modify(vault.getFileByPath('Guide/Map.md'), 'Map with a new route.\n');
      workspace.trigger('layout-change');
    });
    await page.waitForFunction(() => document.querySelector('.crosscheck-desk-main .crosscheck-exact-text').value.includes('Map with a new route.'));
  });
  await offscreen('Note added at 300x300', 300, async () => {
    const trail = desk.locator('[data-note="Guide/Trail.md"]:visible'), picker = action('add-notes');
    if (await picker.count()) await picker.click();
    await trail.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await trail.click();
    if (await picker.count()) await picker.click();
    await page.waitForFunction(() => document.querySelector('.crosscheck-desk-main .crosscheck-exact-text').value.includes('Take the south trail.'));
  });
  // Leave the preview open, scroll away from it and select another note.
  await scrollAway(580);
  if (await action('add-notes').count()) await action('add-notes').click();
  await desk.locator('[data-note="Guide/Pier.md"]:visible').click();
  if (await action('add-notes').count()) await action('add-notes').click();
  await page.waitForFunction(() => document.querySelector('.crosscheck-desk-main .crosscheck-exact-text').value.includes('Meet at the pier.'));
  assert.ok(await text.isVisible());
  assert.ok(await text.evaluate(el => {
    const host = el.closest('.crosscheck-desk');
    const bar = host.querySelector('.crosscheck-run-bar');
    return el.getBoundingClientRect().top >= Math.min(host.getBoundingClientRect().bottom, bar.getBoundingClientRect().top);
  }));
  await o.shot('check-offscreen');
  await check('Note added with preview offscreen', () => start.click());
  assert.ok(await text.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.ownerDocument.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el;
  }), 'The check brings the preview into view');
  assert.ok(await start.isDisabled());
  const before = await attempts();
  await wait(350);
  await start.evaluate(el => el.click());
  assert.equal(await attempts(), before);
  await wait(500);
  await readThrough(start);
  assert.equal((await start.innerText()).trim(), 'Run Editor');
  // A change during the new guard must not leave Run armed when that guard expires.
  await task.fill('Find the jetty and the pier.');
  await page.waitForFunction(() => document.querySelector('.crosscheck-desk-main .crosscheck-exact-text').value.includes('jetty and the pier.'));
  assert.equal((await start.innerText()).trim(), 'Check the text');
  assert.ok(await start.isDisabled());
  assert.ok(await task.evaluate(el => document.activeElement === el));
  await check('Task changed during the guard', () => start.click());
  await o.shot('check-reopened');
  assert.deepEqual(o.errors, []);
  assert.deepEqual(failures, []);
  console.log('passed');
} finally { await o.close(); }

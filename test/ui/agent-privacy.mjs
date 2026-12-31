// The display marks invisible characters, but the stand-in must get the original text.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait, readThrough } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-privacy-'));
const script = path.join(box, 'script.json'), log = path.join(box, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: box };
const o = await open({ env, dark: theme === 'dark', size: '1450x1310' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible');
// An agent's thread. The team page, with its own task box, is hidden beside it.
const main = desk.locator('.crosscheck-desk-main');
const action = name => desk.locator((name === 'run' ? '[data-run]' : '[data-action="' + name + '"]') + ':visible').first();
const shot = name => o.shot('privacy-' + name + '-' + theme);
const url = 'https://guide.example/launch?trip=early&place=harbor#rules';
try {
  console.log('Obsidian', o.version, theme);
  writeFileSync(script, JSON.stringify({ operations: [{ kind: 'replace', file: 'Guide.md', text: '[Map](' + url + ')' }] }));
  const made = await page.evaluate(async ([id, file]) => {
    const { vault, plugins } = window.app, store = plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    await vault.createFolder('Trips');
    await vault.create('Trips/Guide.md', 'Meet at the\u200b dock.\n');
    store.agents.turnOn(true);
    return store.agents.saveAgent({ name: 'Editor', job: 'Edit the guide', instructions: '', enabled: true, model: '',
      folders: [{ path: 'Trips', edit: true, create: true }] });
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();
  assert.ok(made.ok);
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  await desk.locator('[data-place="task:' + made.value + '"]:visible').click();
  if (theme === 'light') await page.evaluate(() => {
    window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = '300px';
  });
  const task = desk.locator('[data-field="task"]:visible');
  const start = action('run');
  const preview = main.locator('.crosscheck-exact-text');
  const unseen = main.getByText(/(Check the|Scroll through the whole) exact text before you run\./);
  await task.fill('Check the guide.');
  await unseen.waitFor();
  assert.equal((await start.innerText()).trim(), 'Check the text');
  await readThrough(start);
  await action('show-text').click();
  assert.equal((await start.innerText()).trim(), 'Run Editor');
  if (await action('add-notes').count()) await action('add-notes').click();
  await desk.locator('[data-note="Trips/Guide.md"]:visible').click();
  if (await action('add-notes').count()) await action('add-notes').click();
  await desk.getByText(/1 invisible character/).first().waitFor();
  assert.equal((await start.innerText()).trim(), 'Check the text');
  await start.scrollIntoViewIfNeeded();
  await shot('notice');
  await start.dblclick();
  await preview.waitFor();
  assert.equal(existsSync(log), false);
  assert.match(await preview.inputValue(), /the\[U\+200B\] dock/);
  assert.ok(await preview.evaluate(el => {
    const rect = el.getBoundingClientRect();
    el.scrollTop = el.scrollHeight;
    return rect.top >= 0 && rect.bottom <= window.innerHeight && el.scrollTop > 0;
  }));
  await shot('exact');
  await wait(850);
  await readThrough(start);
  assert.equal((await start.innerText()).trim(), 'Run Editor');
  assert.equal(existsSync(log), false);
  await task.fill('Check this guide.');
  await page.waitForFunction(() => document.querySelector('.crosscheck-desk-main .crosscheck-exact-text').value.includes('Check this guide.'));
  assert.equal(await task.evaluate(el => document.activeElement === el), true);
  assert.equal(await preview.isVisible(), true);
  assert.equal((await start.innerText()).trim(), 'Check the text');
  assert.equal(await unseen.isVisible(), true);
  assert.equal(await start.isDisabled(), true);
  await start.click();
  assert.equal(await start.isDisabled(), true);
  assert.equal(existsSync(log), false);
  await wait(850);
  await readThrough(start);
  await action('show-text').click();
  assert.equal(await unseen.isVisible(), false);
  await task.fill('Check\u2060 the guide.\u202e\u{e0061}');
  await unseen.waitFor();
  const marks = desk.locator('.crosscheck-marks:visible');
  await marks.getByText(/3 invisible characters/).waitFor();
  assert.match(await marks.innerText(), /direction/);
  assert.match(await marks.innerText(), /the task, Trips\/Guide.md/);
  const shown = await preview.inputValue();
  assert.match(shown, /Check\[U\+2060\] the guide\.\[U\+202E\]\[U\+E0061\]/);
  await start.click();
  assert.equal(await start.isDisabled(), true);
  await wait(300);
  await start.evaluate(el => el.click());
  assert.equal(existsSync(log), false);
  await wait(850);
  await readThrough(start);
  assert.equal(existsSync(log), false);
  await start.click();
  for (let i = 0; i < 100 && !(await action('review').count() || await action('approve').count()); i++) await wait(100);
  if (await action('review').count()) await action('review').click();
  const card = desk.locator('[data-change="0"]:visible');
  // The reason must be this whole line, with nothing of the address cut off, and the change must still wait.
  const why = card.getByText('Check the web address: [Map](' + url + ')', { exact: true });
  assert.equal(await why.count(), 1, await card.innerText());
  assert.ok(await why.isVisible());
  assert.ok(await why.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1));
  assert.equal(await page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().runs[0].changes[0].state, manifest.id), 'held');
  assert.ok(await action('approve').isVisible() && await action('leave-out').isVisible());
  assert.equal(await card.locator('a').count(), 0);
  assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const sent = JSON.parse(readFileSync(log, 'utf8').trim()).prompt;
  assert.equal(sent, shown.replace('[U+200B]', '\u200b').replace('[U+2060]', '\u2060')
    .replace('[U+202E]', '\u202e').replace('[U+E0061]', '\u{e0061}'));
  assert.equal(o.read('Trips/Guide.md'), 'Meet at the\u200b dock.\n');
  await action('approve').scrollIntoViewIfNeeded();
  await shot('address');
  assert.deepEqual(o.errors, []);
  console.log('passed');
} catch (e) {
  await shot('failure');
  console.error(o.errors, (await desk.innerText().catch(() => '')).slice(0, 1500));
  throw e;
} finally { await o.close(); rmSync(box, {recursive: true, force: true}); }

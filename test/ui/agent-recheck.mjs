// An open preview, a returned task and a reopened tab must all check changed text.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'agent-recheck-'));
const script = path.join(box, 'script.json'), log = path.join(box, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: box };
const o = await open({ env, dark: !process.argv.includes('light'), size: '1200x800' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible');
const action = name => desk.locator('[data-action="' + name + '"]:visible').first();
const task = desk.locator('[data-field="task"]:visible');
const start = action('run'), preview = desk.locator('.crosscheck-exact-text');
try {
  console.log('Obsidian', o.version);
  writeFileSync(script, JSON.stringify({ operations: [] }));
  const made = await page.evaluate(async ([id, file]) => {
    const { vault, plugins } = window.app, store = plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    await vault.createFolder('Trips');
    await vault.create('Trips/Guide.md', 'Meet at the dock.\n');
    store.agents.turnOn(true);
    return store.agents.saveAgent({ name: 'Editor', job: 'Edit the guide', instructions: '', enabled: true, model: '',
      folders: [{ path: 'Trips', edit: true, create: true }] });
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  assert.ok(made.ok, made.message);
  const editor = desk.locator('[data-place="task:' + made.value + '"]:visible');
  const openTab = async () => {
    await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
    await editor.click();
  };
  const armed = [];
  const recheck = async (label, expected) => {
    assert.ok((await preview.inputValue()).includes(expected), label);
    // Report every case on an old build without pressing an already armed Run.
    if ((await start.innerText()).trim() === 'Check the text') await start.click();
    else armed.push(label);
    assert.equal((await start.innerText()).trim(), 'Run Editor');
    assert.equal(await preview.isVisible(), true);
    assert.equal(existsSync(log), false);
    console.log(label, armed.includes(label) ? 'already armed' : 'checked, nothing sent');
  };
  await openTab();
  await task.fill('Check this guide.');
  await action('add-notes').click();
  await desk.locator('[data-note="Trips/Guide.md"]:visible').click();
  await action('add-notes').click();
  await page.waitForFunction(() => document.querySelector('.crosscheck-exact-text').value.includes('dock.'));
  await recheck('Original note', 'dock.');

  // Write outside Obsidian. No layout change warns the open form before Run.
  const file = path.join(o.vault, 'Trips/Guide.md');
  await wait(850);
  writeFileSync(file, 'Meet at the pier.\n');
  assert.match(await preview.inputValue(), /dock\./);
  await start.click();
  assert.match(await desk.locator('[role="alert"]:visible').innerText(), /Look at the text again/);
  await recheck('Silent edit', 'pier.');

  await action('back').click();
  await editor.waitFor();
  writeFileSync(file, 'Meet at the gate.\n');
  await editor.click();
  await recheck('Back from the overview', 'gate.');

  // A closed tab lends its task and note choices, not permission to send.
  await page.evaluate(() => window.app.workspace.getLeavesOfType('crosscheck-agents')[0].detach());
  await desk.waitFor({ state: 'detached' });
  await openTab();
  assert.equal(await task.inputValue(), 'Check this guide.');
  await recheck('Reopened draft', 'gate.');

  const saved = await page.evaluate(id => {
    const agents = window.app.plugins.plugins[id].store.agents, a = agents.get().agents[0];
    return agents.saveAgent({ ...a, instructions: 'Read\u200b carefully.' }, a.id);
  }, manifest.id);
  assert.ok(saved.ok, saved.message);
  assert.match(await desk.locator('.crosscheck-marks:visible').innerText(), /1 invisible character.*the instructions/s);
  await recheck('Background instructions edit', 'Read[U+200B] carefully.');
  await o.shot('agent-recheck');
  assert.deepEqual(armed, [], 'Run was armed before checking the updated text');

  const shown = await preview.inputValue();
  await start.click();
  for (let i = 0; i < 150 && !existsSync(log); i++) await wait(80);
  const calls = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0]).prompt, shown.replace('[U+200B]', '\u200b'));
  assert.deepEqual(o.errors, []);
  console.log('passed');
} catch (error) {
  await o.shot('agent-recheck-failure');
  throw error;
} finally { await o.close(); rmSync(box, { recursive: true, force: true }); }

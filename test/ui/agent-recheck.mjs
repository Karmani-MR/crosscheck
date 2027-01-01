// An open preview, a returned task and a reopened tab must all check changed text.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait, readThrough } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'agent-recheck-'));
const script = path.join(box, 'script.json'), log = path.join(box, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: box };
const theme = process.argv.includes('light') ? 'light' : 'dark';
const o = await open({ env, dark: theme === 'dark', size: '1200x800' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible');
// An agent's thread. The team page, with its own task box, is hidden beside it.
const main = desk.locator('.crosscheck-desk-main');
const action = name => desk.locator((name === 'run' ? '[data-run]' : '[data-action="' + name + '"]') + ':visible').first();
const task = desk.locator('[data-field="task"]:visible');
const start = action('run'), preview = main.locator('.crosscheck-exact-text');
try {
  console.log('Obsidian', o.version);
  writeFileSync(script, JSON.stringify({ operations: [] }));
  const made = await page.evaluate(async ([id, file]) => {
    const { vault, plugins } = window.app, store = plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    await vault.createFolder('Trips');
    await vault.create('Trips/Guide.md', 'Meet at the dock.\n');
    window.otherTab = window.app.workspace.getLeaf('tab');
    await window.otherTab.openFile(await vault.create('Other.md', 'Another tab.\n'));
    store.agents.turnOn(true);
    return store.agents.saveAgent({ name: 'Editor', job: 'Edit the guide', instructions: '', enabled: true, model: '',
      folders: [{ path: 'Trips', edit: true, create: true }] });
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes({ scope: 'folders', folders: ['Trips'], excluded: [] });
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
    if ((await start.innerText()).trim() === 'Check the text') await readThrough(start);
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
  await page.waitForFunction(() => document.querySelector('.crosscheck-desk-main .crosscheck-exact-text').value.includes('dock.'));
  // The new Trips folder is offered for new notes only once Crosscheck has read it. Until then the text says it may not
  // make new notes (fewer rights, never more), and the later, fuller text has to be checked again. So check the settled text.
  await page.waitForFunction(() => document.querySelector('.crosscheck-desk-main .crosscheck-exact-text').value.includes('Folders where you may make new notes:\n- ') && document.querySelector('.crosscheck-desk-main .crosscheck-exact-text').value.includes(': Trips'), null, { timeout: 15000 });
  await recheck('Original note', 'dock.');

  const file = path.join(o.vault, 'Trips/Guide.md');
  const size = async height => assert.deepEqual(await desk.evaluate((el, height) => {
    window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = '300px';
    el.style.height = height + 'px';
    return [el.offsetWidth, el.clientHeight];
  }, height), [300, height]);
  const switchTabs = async (height, marked) => {
    await size(height);
    assert.equal((await start.innerText()).trim(), 'Run Editor');
    await page.evaluate(() => window.app.workspace.setActiveLeaf(window.otherTab, { focus: true }));
    await desk.waitFor({ state: 'hidden' });
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await page.evaluate(() => {
      const { workspace } = window.app;
      workspace.setActiveLeaf(workspace.getLeavesOfType('crosscheck-agents')[0], { focus: true });
    });
    await desk.waitFor();
    await wait(400);
    const label = 'Tab switch ' + height + (marked ? ' marked' : ' plain');
    if (marked) await recheck(label, '[U+200B]');
    else {
      assert.equal((await start.innerText()).trim(), 'Run Editor', label);
      console.log(label, 'still checked');
    }
  };
  const silentEdit = async (height, place) => {
    await size(height);
    // A checked, closed preview has to come back on the very first press.
    if (await preview.isVisible()) await action('show-text').click();
    await wait(1100);
    assert.equal((await start.innerText()).trim(), 'Run Editor');
    assert.equal(await preview.isVisible(), false);
    writeFileSync(file, 'Meet at the ' + place + '.\n');
    assert.ok(!(await preview.inputValue()).includes('Meet at the ' + place));
    await start.click();
    const warning = desk.locator('[role="alert"]:visible');
    assert.match(await warning.innerText(), /Look at the text again/);
    const inView = el => el.evaluate(e => {
      const r = e.getBoundingClientRect(), x = r.left + r.width / 2;
      for (let y = r.top + 6; y < r.bottom; y += 12) if (e.contains(document.elementFromPoint(x, y))) return true;
      return false;
    });
    const shown = await inView(preview), told = await inView(warning);
    console.log('Silent edit', height, { shown, told });
    if (!shown || !told) armed.push('Silent edit not shown at ' + height);
    assert.ok((await preview.inputValue()).includes('Meet at the ' + place));
    assert.equal(existsSync(log), false);
    await o.shot('silent-' + height + '-' + theme);
    if ((await start.innerText()).trim() !== 'Run Editor') {
      // A long text takes more presses. None of them sends.
      await wait(850);
      await readThrough(start);
      assert.equal(existsSync(log), false);
    }
  };
  for (const height of [580, 300]) await switchTabs(height, false);
  await silentEdit(580, 'pier');
  await silentEdit(300, 'bridge');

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
  for (const height of [580, 300]) await switchTabs(height, true);
  await silentEdit(300, 'launch ramp');
  assert.deepEqual(armed, [], 'The first press must show and check the new text, never send it');

  const shown = await preview.inputValue();
  await start.click();
  for (let i = 0; i < 150; i++) {
    if (existsSync(log) && readFileSync(log, 'utf8').endsWith('\n')) break;
    await wait(80);
  }
  const calls = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0]).prompt, shown.replace('[U+200B]', '\u200b'));
  assert.deepEqual(o.errors, []);
  console.log('passed');
} catch (error) {
  await o.shot('agent-recheck-failure');
  throw error;
} finally { await o.close(); rmSync(box, { recursive: true, force: true }); }

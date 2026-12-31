// Exercise the earlier-message choices against real saved runs, without a real tool.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, readThrough } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-replies-'));
const script = path.join(box, 'script.json'), log = path.join(box, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: box };
const o = await open({ env, dark: theme === 'dark', size: '1480x1540' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible');
const action = name => desk.locator((name === 'run' ? '[data-run]' : '[data-action="' + name + '"]') + ':visible').first();
const main = page.locator('.crosscheck-desk:visible :is(.crosscheck-desk-main, .crosscheck-team):visible');
const task = main.locator('[data-field="task"]:visible'), preview = main.locator('.crosscheck-exact-text');
const start = action('run'), choices = main.locator('[data-earlier]:visible');
const snapshot = name => o.shot('replies-' + name + '-' + theme);
const runs = () => page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().runs, manifest.id);
const finished = async count => {
  await page.waitForFunction(([id, count]) => {
    const runs = window.app.plugins.plugins[id].store.agents.get().runs;
    return runs.length === count && !['working', 'changing'].includes(runs[0].state);
  }, [manifest.id, count]);
  const run = (await runs())[0];
  assert.equal(run.state, 'done', run.message);
  return run;
};
const checked = async () => {
  assert.equal((await start.innerText()).trim(), 'Check the text');
  await start.click();
  assert.ok(await preview.isVisible());
  assert.ok(await start.isDisabled());
  await readThrough(start);
};
const option = async id => {
  await main.locator('.crosscheck-history summary').click();
  await main.locator('[data-option="' + id + '"] button').click();
};
try {
  console.log('Obsidian', o.version, theme);
  const agent = await page.evaluate(async ([id, file]) => {
    const store = window.app.plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    await window.app.vault.createFolder('Guide');
    store.agents.turnOn(true);
    return store.agents.saveAgent({ name: 'Reader', job: 'Answer questions', instructions: '', enabled: true, model: '',
      folders: [{ path: 'Guide', edit: false, create: false }] });
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();
  assert.ok(agent.ok, agent.message);
  const tasks = ['Check the map.', 'Count the paddles.', 'List the stops.', 'Check the wind.',
    'Review the\u200b route.', 'Is the dock open?'];
  const answer = 'I changed the guide. <a href="https://guide.example">Open</a> [[Guide]]';
  const ids = [];
  for (let i = 0; i < tasks.length; i++) {
    writeFileSync(script, JSON.stringify({ operations: [], reply: i === 5 ? answer : i === 0 ? 'Details. '.repeat(520) : 'Answer ' + i }));
    const result = await page.evaluate(([id, agent, task]) => {
      const agents = window.app.plugins.plugins[id].store.agents;
      const plan = agents.prepare({ agent, task, notes: [] });
      return plan.ok ? agents.run(plan.value) : plan;
    }, [manifest.id, agent.value, tasks[i]]);
    assert.ok(result.ok, result.message);
    ids.push((await finished(i + 1)).id);
  }
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  await desk.locator('[data-place="task:' + agent.value + '"]:visible').first().click();
  const turn = main.locator('[data-turn="' + ids[5] + '"]');
  assert.equal(await turn.locator('.crosscheck-agent-reply').innerText(), answer);
  assert.equal(await turn.locator('a, img').count(), 0);
  assert.match(await turn.innerText(), /No notes were changed/);
  await page.evaluate(width => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = width; },
    theme === 'light' ? '300px' : '900px');
  await task.fill('Where do we meet?');
  await choices.first().waitFor();
  assert.equal(await choices.count(), theme === 'light' ? 2 : 5);
  assert.match(await desk.innerText(), /5 earlier messages/);
  assert.match(await desk.innerText(), /It may change nothing/);
  assert.match(await desk.innerText(), /Earlier replies can quote notes/);
  assert.match(await main.locator('.crosscheck-marks').innerText(), /earlier message from/);
  assert.doesNotMatch(await main.locator('.crosscheck-marks').innerText(), new RegExp(ids[4]));
  assert.ok(!(await preview.inputValue()).includes(tasks[0]));
  assert.match(await preview.inputValue(), /the\[U\+200B\] route/);
  await turn.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await snapshot('answer');
  await start.scrollIntoViewIfNeeded();
  await snapshot('sends');
  if (theme === 'light') {
    assert.match(await action('more-earlier').innerText(), /Show 3 more/);
    await action('more-earlier').click();
    assert.equal(await choices.count(), 5);
  }
  await checked();
  await choices.first().locator('[data-action="omit-one"]').dblclick();
  assert.equal(await main.locator('[data-earlier]').count(), 4);
  assert.equal((await runs())[0].leftOut, true);
  assert.equal(await preview.isVisible(), true);
  assert.ok(!(await preview.inputValue()).includes(answer));
  await checked();
  await option(ids[0]);
  if (theme === 'light') await action('more-earlier').click();
  assert.match(await choices.last().innerText(), /4,000/);
  assert.ok((await preview.inputValue()).includes(tasks[0]));
  await action('omit-all').click();
  assert.equal(await choices.count(), 0);
  assert.doesNotMatch(await desk.innerText(), /Earlier replies can quote notes/);
  assert.equal((await runs()).filter(r => r.leftOut).length, 1);
  await checked();
  const exact = await preview.inputValue();
  assert.doesNotMatch(exact, /<earlier-/);
  writeFileSync(script, JSON.stringify({ operations: [], reply: 'By the launch ramp.' }));
  await start.click();
  await finished(7);
  const calls = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(calls.length, 7);
  assert.equal(JSON.parse(calls.at(-1)).prompt, exact);
  await task.fill('How far is it?');
  await choices.first().waitFor();
  assert.equal(await main.locator('[data-earlier]').count(), 5);
  assert.ok(!(await preview.inputValue()).includes(answer));
  await option(ids[5]);
  assert.equal((await runs())[1].leftOut, false);
  assert.ok((await preview.inputValue()).includes(answer));
  await checked();
  const withHistory = await preview.inputValue();
  assert.match(withHistory, /<earlier-/);
  assert.match(withHistory, /the\[U\+200B\] route/);
  await start.click();
  await finished(8);
  const final = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(final.length, 8);
  assert.equal(JSON.parse(final.at(-1)).prompt, withHistory.replace('[U+200B]', '\u200b'));
  assert.deepEqual(o.errors, []);
  console.log('passed');
} catch (error) {
  await snapshot('failure');
  console.error(o.errors, (await desk.innerText()).slice(-1700));
  throw error;
} finally { await o.close(); rmSync(box, { recursive: true, force: true }); }

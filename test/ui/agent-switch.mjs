// Switching the AI of one agent in its thread, in real Obsidian with the stand-in tool.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-switch-')), script = path.join(box, 'script.json'), log = path.join(box, 'asked.jsonl');
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: box }, dark: theme === 'dark', size: '1540x1790', review: false }), { page } = o;
const desk = page.locator('.crosscheck-desk');
const action = name => desk.locator((name === 'run' ? '[data-run]' : `[data-action="${name}"]`) + ':visible').first();
const field = name => desk.locator(`[data-field="${name}"]:visible`);
const view = () => page.evaluate(id => window.app.plugins.plugins[id].store.agents.get(), manifest.id);
// Listing the models of an AI asks no model anything.
const asked = () => { try { return readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse).filter(q => !q.args.includes('--input-format')); } catch { return []; } };
const until = async predicate => { for (let i = 0; i < 100; i++) { if (await predicate()) return; await wait(75); } throw Error('Timed out. ' + JSON.stringify((await view()).runs[0])); };
const answer = line => writeFileSync(script, JSON.stringify({ reply: `I added: ${line}`, operations: [{ kind: 'append', file: 'Packing list.md', text: line }] }));
const shot = async (name, widths = [900, 450, 300]) => {
  mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  for (const width of widths) {
    await page.evaluate(w => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = w + 'px'; }, width);
    await wait(150);
    await page.mouse.move(1, 1);
    await desk.evaluate(el => { el.scrollTop = 0; });
    await desk.screenshot({ path: path.join(root, 'artifacts', `${name}-${width}-${theme}.png`) });
    assert.deepEqual(await desk.evaluate(el => [...el.querySelectorAll('*')].filter(e => e.checkVisibility() && e.clientWidth && e.scrollWidth > e.clientWidth + 3 && !e.closest('.crosscheck-unseen, textarea, select, input, .crosscheck-live') && getComputedStyle(e).overflowX === 'visible').map(e => [e.className, e.scrollWidth, e.clientWidth])), [], `${name} at ${width} is too wide`);
  }
  await page.evaluate(() => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = '900px'; });
  await wait(900);
};

try {
  console.log('Obsidian', o.version, theme);
  const id = await page.evaluate(async ([id, file]) => {
    const { vault, plugins } = window.app, store = plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    await store.setProvider('claude', { file });
    await vault.createFolder('Guide');
    await vault.create('Guide/Packing list.md', 'Bring a hat.\n');
    return id;
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();
  answer('Check every life jacket.');
  await page.evaluate(id => {
    const agents = window.app.plugins.plugins[id].store.agents;
    agents.turnOn(true);
    const saved = agents.saveAgent({ name: 'Guide editor', job: 'Keep the guide current', instructions: '', model: '', enabled: true, folders: [{ path: 'Guide', edit: true, create: true }] });
    if (!saved.ok) throw Error(saved.message);
  }, id);
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  await desk.waitFor();
  await page.evaluate(() => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = '900px'; });
  await desk.locator('.crosscheck-roster [data-action="prepare"]:visible').first().click();
  const thread = desk.locator('.crosscheck-agent-thread:visible');
  await thread.waitFor();

  const send = async text => {
    await field('task').fill(text);
    await wait(900);
    assert.equal((await action('run').innerText()).trim(), 'Run Guide editor');
    await action('run').click();
  };
  await action('add-notes').click();
  await desk.locator('[data-note="Guide/Packing list.md"]:visible').click();
  await action('add-notes').click();
  await send('Add a life jacket check.');
  await until(async () => (await view()).runs[0]?.state === 'done');
  assert.equal(asked().length, 1);
  // It worked: back on the teammate, the box is empty.
  await wait(900);
  if (!await field('task').count()) await desk.locator('.crosscheck-roster [data-action="prepare"]:visible').first().click();
  assert.equal(await field('task').inputValue(), '', 'the task that ran is still in the box');
  assert.equal(asked()[0].flavor, 'codex');

  // Words in the box stay through the switch.
  await field('task').fill('Add a whistle check.');
  const toggle = action('switch-ai');
  assert.match(await toggle.innerText(), /Codex, default model/);
  await toggle.focus();
  await page.keyboard.press('Enter');
  await field('switch-ai').selectOption('claude');
  const apply = action('apply-switch');
  // Just shown: a press that was meant for something else does nothing.
  await apply.click({ force: true });
  assert.equal((await view()).agents[0].ai, 'codex');
  await wait(900);
  await shot('switch-open');
  const at = await apply.boundingBox();
  await page.mouse.dblclick(at.x + at.width / 2, at.y + at.height / 2);
  await wait(300);
  assert.equal((await view()).agents[0].ai, 'claude');
  assert.equal((await view()).runs.length, 1);
  assert.equal(asked().length, 1, 'a switch asked an AI');
  assert.equal(await field('task').inputValue(), 'Add a whistle check.');
  assert.match(await thread.innerText(), /Now on Claude\. Nothing was sent\./);
  assert.match(await toggle.innerText(), /Claude, default model/);
  // Notes are allowed per AI: Claude has not been, and that is said before anything is sent.
  assert.match(await thread.innerText(), /Claude isn’t allowed notes\. Allow it in Settings/);
  await wait(900);
  await shot('switched');
  await page.evaluate(id => { const { notes } = window.app.plugins.plugins[id].store; if (!notes.allow('claude', true).ok) throw Error('not saved'); }, manifest.id);
  await wait(1700);
  await until(async () => !/isn’t allowed notes/.test(await thread.innerText()));

  answer('Check every whistle.');
  await send('Add a whistle check.');
  await until(async () => (await view()).runs.length === 2 && (await view()).runs[0].state === 'done');
  assert.equal(asked().length, 2);
  assert.equal(asked()[1].flavor, 'claude');
  assert.equal(asked()[1].args[asked()[1].args.indexOf('--tools') + 1], '');
  assert.match(asked()[1].prompt, /Add a life jacket check\./, 'the earlier task did not go along');
  await until(() => page.evaluate(async () => (await window.app.vault.adapter.read('Guide/Packing list.md')).includes('whistle')));
  assert.match(await thread.innerText(), /Claude/);
  assert.doesNotMatch(await thread.innerText(), /Now on Claude/);
  assert.equal(await toggle.locator('svg').count(), 1);
  await shot('switch-two-ais');

  // A failed run offers the switch and sends nothing again.
  writeFileSync(script, JSON.stringify({ mode: 'failing' }));
  await send('Add a map check.');
  await until(async () => (await view()).runs.length === 3 && (await view()).runs[0].state === 'failed');
  await wait(900);
  if (!await field('task').count()) await desk.locator('.crosscheck-roster [data-action="prepare"]:visible').first().click();
  assert.equal(await field('task').inputValue(), 'Add a map check.', 'a failed run lost the words');
  await wait(900);
  await shot('switch-failed', [900, 300]);
  const count = asked().length;
  await desk.locator('[data-action="switch-after-failure"]:visible').last().click();
  await field('switch-ai').waitFor();
  assert.equal(await field('task').inputValue(), 'Add a map check.');
  await field('switch-ai').selectOption('codex');
  await wait(900);
  await action('apply-switch').focus();
  await page.keyboard.press('Enter');
  await wait(1200);
  assert.ok(await toggle.evaluate(el => el === el.doc.activeElement), 'focus was lost');
  assert.equal((await view()).agents[0].ai, 'codex');
  assert.equal(asked().length, count);
  // A warning about a likely password was about one send. After a switch the next press warns again and runs nothing.
  answer('Check the map.');
  const runs = (await view()).runs.length, sent = asked().length;
  await field('task').fill('Log in with password: hunter2secret');
  await wait(900);
  await action('run').click();
  await wait(900);
  assert.match(await thread.innerText(), /Nothing was run yet\. Your task looks like it holds a password or key\./);
  const change = (ai, model = '') => page.evaluate(([id, ai, model]) => { const { agents } = window.app.plugins.plugins[id].store; const done = agents.switchAi(agents.get().agents[0].id, { ai, model }); if (!done.ok) throw Error(done.message); }, [manifest.id, ai, model]);
  await change('claude');
  await wait(900);
  assert.doesNotMatch(await thread.innerText(), /Nothing was run yet|Press Run again/);
  await action('run').click();
  await wait(900);
  assert.equal((await view()).runs.length, runs, 'one press ran it on the other AI');
  assert.equal(asked().length, sent);
  assert.match(await thread.innerText(), /Nothing was run yet/);
  await field('task').fill('');

  // The same words typed again while a run is working are the next task. Its success leaves them.
  const gate = path.join(box, 'gate');
  writeFileSync(script, JSON.stringify({ reply: 'Nothing to change.', operations: [], gate }));
  await field('task').fill('Add a torch check.');
  await wait(900);
  await action('run').click();
  await until(async () => (await view()).runs[0].state === 'working');
  await wait(900);
  if (!await field('task').count()) await desk.locator('.crosscheck-roster [data-action="prepare"]:visible').first().click();
  await field('task').fill('');
  await field('task').fill('Add a torch check.');
  writeFileSync(gate, '');
  await until(async () => (await view()).runs[0].state === 'done');
  await wait(900);
  assert.equal(await field('task').inputValue(), 'Add a torch check.', 'words typed during a run were cleared');
  await field('task').fill('');

  // An edit form left open over a switch must not put the old AI back unseen.
  const edit = async () => {
    await action('agent-tools').click();
    await action('edit').click();
    await field('job').waitFor();
  };
  await edit();
  await field('job').fill('Keep the guide short');
  await change('codex', 'stand-in-small');
  await wait(900);
  await action('save').click();
  const form = desk.locator('.crosscheck-pane:visible');
  await until(async () => /Nothing was saved\./.test(await form.innerText()));
  assert.match(await form.innerText(), /It would run on Codex, stand-in-small, as saved now\./);
  await desk.locator('details[data-more] summary:visible').click();
  assert.equal(await field('ai').inputValue(), 'codex');
  await wait(900);
  await action('save-anyway').click();
  await wait(300);
  let [saved] = (await view()).agents;
  assert.deepEqual([saved.ai, saved.model, saved.job], ['codex', 'stand-in-small', 'Keep the guide short']);

  // Changed here too: the box says what would change before it does.
  await edit();
  const more = desk.locator('details[data-more]:visible');
  if (await more.getAttribute('open') === null) await more.locator('> summary').click();
  await field('ai').selectOption('claude');
  await change('codex');
  await wait(900);
  await action('save').click();
  await until(async () => /The AI would change: from Codex, default model to Claude, default model\./.test(await form.innerText()));
  [saved] = (await view()).agents;
  assert.equal(saved.ai, 'codex');
  await shot('switch-save-anyway', [900, 300]);
  await action('cancel').click();

  // Left in a closed tab, and switched meanwhile: the older draft does not put the old AI back either.
  await edit();
  await field('job').fill('Keep the guide very short');
  await page.evaluate(() => window.app.workspace.detachLeavesOfType('crosscheck-agents'));
  await change('claude');
  await page.evaluate(id => window.app.commands.executeCommandById(`${id}:open-agents`), manifest.id);
  await desk.locator('[data-place^="task:"]:visible').first().click();
  await edit();
  await action('open-older').click();
  await action('save').click();
  await until(async () => /It would run on Claude, default model, as saved now\./.test(await form.innerText()));
  await wait(900);
  await action('save-anyway').click();
  await wait(300);
  [saved] = (await view()).agents;
  assert.deepEqual([saved.ai, saved.job], ['claude', 'Keep the guide very short']);
  console.log('agent-switch ok');
} catch (error) {
  await page.screenshot({ path: '/tmp/switch-fail.png' });
  console.log(await desk.innerText());
  throw error;
} finally {
  await o.close();
}

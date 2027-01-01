// "Add back" is a yes for one AI. After a switch the out-of-date reply is out again, and what the new AI is sent holds none of it.
// The receipt is what the stand-in got.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-recipient-')), script = path.join(box, 'script.json'), log = path.join(box, 'asked.jsonl');
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: box }, dark: theme === 'dark', size: '1540x1790', review: false }), { page } = o;
const desk = page.locator('.crosscheck-desk');
const action = name => desk.locator((name === 'run' ? '[data-run]' : `[data-action="${name}"]`) + ':visible').first();
const field = name => desk.locator(`[data-field="${name}"]:visible`);
const view = () => page.evaluate(id => window.app.plugins.plugins[id].store.agents.get(), manifest.id);
// Listing the models of an AI asks no model anything.
const asked = () => { try { return readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse).filter(q => !q.args.includes('--input-format')); } catch { return []; } };
const until = async predicate => { for (let i = 0; i < 100; i++) { if (await predicate()) return; await wait(75); } throw Error('Timed out. ' + JSON.stringify((await view()).runs[0])); };
const answer = reply => writeFileSync(script, JSON.stringify({ reply, operations: [] }));

const QUOTE = 'the boat shed code is heron';
try {
  console.log('Obsidian', o.version, theme);
  const id = await page.evaluate(async ([id, file, quote]) => {
    const { vault, plugins } = window.app, store = plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    await store.setProvider('claude', { file });
    await vault.createFolder('Guide');
    await vault.create('Guide/Map.md', `Remember: ${quote}.\n`);
    return id;
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs'), QUOTE]);
  await o.allowNotes();
  await page.evaluate(id => {
    const store = window.app.plugins.plugins[id].store, { agents } = store;
    if (!store.notes.allow('claude', true).ok) throw Error('not saved');
    agents.turnOn(true);
    const saved = agents.saveAgent({ name: 'Guide editor', job: 'Keep the guide current', instructions: '', model: '', enabled: true, folders: [{ path: 'Guide', edit: true, create: true }] });
    if (!saved.ok) throw Error(saved.message);
  }, id);
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  await desk.waitFor();
  await desk.locator('.crosscheck-roster [data-action="prepare"]:visible').first().click();
  const thread = desk.locator('.crosscheck-agent-thread:visible');
  await thread.waitFor();
  const run = async () => { await wait(900); await action('run').click(); };

  answer(`The map note says ${QUOTE}.`);
  await action('add-notes').click();
  await desk.locator('[data-note="Guide/Map.md"]:visible').click();
  await action('add-notes').click();
  await field('task').fill('What does the map note say?');
  await run();
  await until(async () => (await view()).runs[0]?.state === 'done');
  assert.ok(asked()[0].prompt.includes(QUOTE));

  // The quote is taken out of the note, so the reply that repeats it is out of date.
  await page.evaluate(async () => { const { vault } = window.app; await vault.modify(vault.getAbstractFileByPath('Guide/Map.md'), 'Nothing here now.\n'); });
  await field('task').fill('Go on.');
  await wait(1700);
  await action('details').click().catch(() => {});
  const restore = thread.locator('[data-action="restore-earlier"]:visible'), brief = thread.locator('.crosscheck-brief:visible');
  await restore.waitFor();
  await wait(900);
  await restore.click();
  await until(async () => await restore.count() === 0);
  assert.match(await thread.innerText(), /You added it back\./);

  // Now another AI. The yes was for Codex.
  await action('switch-ai').click();
  await field('switch-ai').selectOption('claude');
  await wait(900);
  await action('apply-switch').click();
  await until(async () => (await view()).agents[0].ai === 'claude');
  await wait(1700);
  await restore.waitFor();
  assert.doesNotMatch(await thread.innerText(), /You added it back\./);
  assert.equal(await field('task').inputValue(), 'Go on.');
  assert.equal(asked().length, 1, 'the switch asked an AI');
  answer('Done.');
  await run();
  await until(async () => (await view()).runs.length === 2 && (await view()).runs[0].state === 'done');
  assert.equal(asked()[1].flavor, 'claude');
  assert.ok(!asked()[1].prompt.includes(QUOTE), 'the reply added back for Codex went to Claude');
  assert.match(asked()[1].prompt, /Go on\./);
  console.log('ok: after the switch, Claude got the task without the old reply');
} finally { await o.close(); }

// A reply can disagree with the actual changes. Check both against saved runs in the same thread.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, readThrough } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-outcomes-'));
const script = path.join(box, 'script.json'), log = path.join(box, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: box };
const o = await open({ env, dark: theme === 'dark', size: '1450x1350' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible');
const action = name => desk.locator((name === 'run' ? '[data-run]' : '[data-action="' + name + '"]') + ':visible').first();
const notes = ['Shop/Launch.md', 'Guide/Tides.md'];
const append = (file, text) => ({ kind: 'append', file, text });
const run = async (task, reply, operations) => {
  writeFileSync(script, JSON.stringify({ reply, operations, delayMs: 0 }));
  const result = await page.evaluate(([id, task, notes]) => {
    const agents = window.app.plugins.plugins[id].store.agents;
    const plan = agents.prepare({ agent: agents.get().agents[0].id, task, notes });
    return plan.ok ? agents.run(plan.value) : plan;
  }, [manifest.id, task, notes]);
  assert.ok(result.ok, result.message);
  await page.waitForFunction(id => !['working', 'changing'].includes(window.app.plugins.plugins[id].store.agents.get().runs[0].state), manifest.id);
  const record = await page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().runs[0], manifest.id);
  assert.equal(record.id, result.value);
  assert.equal(record.reply, reply);
  return record;
};

const turn = run => desk.locator('[data-turn="' + run.id + '"]:visible');
const checkOrder = async (record, outcomeFirst) => {
  const row = turn(record);
  const order = await row.evaluate(el => {
    const reply = el.querySelector('.crosscheck-agent-reply'), result = el.querySelector('.crosscheck-outcome');
    const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const below = [...el.querySelectorAll('.crosscheck-change, [data-action="undo-run"], [data-action="undo"]')]
      .filter(e => e.getClientRects().length);
    return {
      dom: before(result, reply), visual: result.getBoundingClientRect().top < reply.getBoundingClientRect().top,
      notesBelow: below.every(e => before(reply, e) && reply.getBoundingClientRect().bottom <= e.getBoundingClientRect().top),
    };
  });
  assert.deepEqual(order, { dom: outcomeFirst, visual: outcomeFirst, notesBelow: true }, record.task);
  const tree = await row.ariaSnapshot();
  assert.ok(tree.includes(record.message) && tree.includes(record.reply), tree);
  assert.equal(tree.indexOf(record.message) < tree.indexOf(record.reply), outcomeFirst, tree);
};
const shots = async (name, row) => {
  mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  await page.mouse.move(1, 1);
  for (const width of [900, 300]) {
    await page.evaluate(w => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = w + 'px'; }, width);
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(120);
    const clip = await desk.boundingBox(), rect = await row.boundingBox();
    assert.equal(clip.width, width);
    assert.ok(rect.y >= clip.y && rect.y + rect.height <= clip.y + clip.height);
    assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const padding = name === 'linked' ? 2 : 10;
    clip.y = Math.floor(rect.y) - padding;
    clip.height = Math.ceil(rect.height) + 2 * padding;
    await page.screenshot({ clip, path: path.join(root, 'artifacts', 'reply-' + name + '-' + width + '-' + theme + '.png') });
  }
};

try {
  console.log('Obsidian', o.version, theme);
  const agent = await page.evaluate(async ([id, file, notes]) => {
    const { vault } = window.app, store = window.app.plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    for (const name of ['Shop', 'Guide']) if (!vault.getAbstractFileByPath(name)) await vault.createFolder(name);
    await vault.create(notes[0], 'Meet at the east ramp.');
    await vault.create(notes[1], 'High tide at 9 am.\n');
    store.agents.turnOn(true);
    return store.agents.saveAgent({ name: 'Trip planner', job: 'Prepare the kayak trips', instructions: '', enabled: true, model: '',
      folders: [{ path: 'Shop', edit: true, create: false }, { path: 'Guide', edit: false, create: false }] });
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs'), notes]);
  await o.allowNotes();
  assert.ok(agent.ok, agent.message);
  const changed = await run('Add the high tide time to the launch plan.', 'I added the 9 am tide to the launch plan.',
    [append('Launch.md', 'High tide at 9 am.')]);
  assert.equal(changed.state, 'done', changed.message);
  assert.match(o.read(notes[0]), /High tide at 9 am/);
  const plain = await run('Where do we meet?', 'At the east ramp.', []);
  assert.equal(plain.noteChanges, 'none');
  const refused = await run('Mark the boats as ready.', 'I marked the boats as ready.',
    [append('Launch.md', 'Boats ready.'), append('Unchosen.md', 'Ready.')]);
  assert.equal(refused.state, 'failed');
  assert.deepEqual(refused.changes, []);
  assert.doesNotMatch(o.read(notes[0]), /Boats ready/);
  const skipped = await run('Add the briefing time to both notes.', 'I added the 8 am briefing to both notes.',
    [append('Launch.md', 'Briefing at 8 am.'), append('Tides.md', 'Briefing at 8 am.')]);
  assert.deepEqual(skipped.changes.map(c => c.state), ['applied', 'conflict']);
  assert.match(o.read(notes[0]), /Briefing at 8 am/);
  assert.equal(o.read(notes[1]), 'High tide at 9 am.\n');
  const held = await run('Remove the launch plan.', 'I removed the launch plan.', [{ kind: 'delete', file: 'Launch.md' }]);
  assert.equal(held.state, 'needs-you');
  const silent = await run('Add a reminder to count the paddles.', '', [append('Launch.md', 'Count the paddles.')]);
  assert.equal(silent.state, 'done', silent.message);
  const warning = "The teammate didn't say whether it finished everything.";
  assert.ok(silent.message.includes(warning));
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  const team = desk.locator('.crosscheck-team:visible');
  const message = id => team.locator('.crosscheck-turn[data-turn="' + id + '"]');
  const finished = message(silent.id);
  const overview = (await finished.innerText()).includes(warning);
  // Three tasks by the same agent. The title distinguishes them even in the narrow pane.
  const runningTask = 'Check\u200b <a>the launch plan</a> for the afternoon trip.\nBring the spare paddles.';
  writeFileSync(script, JSON.stringify({ operations: [], gate: path.join(box, 'wait') }));
  const live = await page.evaluate(([id, agent, task]) => {
    const agents = window.app.plugins.plugins[id].store.agents;
    const plan = agents.prepare({ agent, task, notes: [] });
    return plan.ok ? agents.run(plan.value) : plan;
  }, [manifest.id, agent.value, runningTask]);
  assert.ok(live.ok, live.message);
  await message(live.value).locator('[data-action="stop"]').waitFor();
  for (const record of [silent, held, { id: live.value, task: runningTask }]) {
    const bubble = message(record.id).locator('.crosscheck-bubble');
    const text = record.task.replace('\u200b', '[U+200B]');
    assert.equal(await bubble.locator('.crosscheck-bubble-text').evaluate(el => el.textContent), text);
    assert.equal(await bubble.locator('a').count(), 0);
    assert.match(await message(record.id).locator('.crosscheck-author').innerText(), /Trip planner\s+.*\d+:\d+.* · .+/);
  }
  const current = message(live.value);
  await shots('overview', team.locator('.crosscheck-pending').first());
  const undo = finished.locator('[data-action="undo-run"]');
  assert.ok(await undo.isDisabled(), 'Undo is open while a teammate works');
  assert.match(await finished.innerText(), /when no teammate/i);
  await shots('running-title', current);
  await shots('finished-title', finished);
  // The narrow screenshots moved the button, and a Stop that just moved takes no press.
  await page.waitForTimeout(900);
  await current.locator('[data-action="stop"]').click();
  await current.locator('[data-action="stop"]').waitFor({ state: 'hidden' });
  assert.equal(await finished.locator('[data-action="undo-run"]').innerText(), 'Undo run');
  // The feed waits half a second after a press before it changes.
  await undo.and(page.locator(':enabled')).waitFor({ timeout: 3000 });
  await desk.locator('[data-place="task:' + agent.value + '"]:visible').first().click();
  const thread = (await turn(silent).innerText()).includes(warning);
  const conflict = turn(skipped).locator('[data-state="conflict"]');
  assert.match(await conflict.innerText(), /Skipped Tides.md: This note is only for reading/);
  assert.deepEqual({ overview, thread, skippedButtons: await conflict.locator('button').count() },
    { overview: true, thread: true, skippedButtons: 0 });

  await turn(held).locator('[data-action="review"]').click();
  await turn(held).locator('[data-action="leave-out"]').click();
  await turn(held).locator('[data-state="left-out"]').waitFor();
  const left = await page.evaluate(([id, run]) => window.app.plugins.plugins[id].store.agents.get().runs.find(r => r.id === run), [manifest.id, held.id]);
  assert.equal(left.changes[0].state, 'left-out');
  assert.match(o.read(notes[0]), /Briefing at 8 am/);
  // While its receipt holds the place of the button, the words stay below: above, they would move the next Approve.
  await checkOrder(left, false);
  for (const [name, record] of Object.entries({ changed, plain, refused, skipped, silent })) {
    const row = turn(record);
    if (record.reply) assert.equal(await row.locator('.crosscheck-agent-reply').innerText(), record.reply);
    assert.ok((await row.locator('.crosscheck-outcome').innerText()).includes(record.message));
    if (record.changes.some(c => c.state === 'applied')) {
      await row.locator('[data-action="expand"]').click();
      assert.ok(await row.locator('[data-line="added"]').first().isVisible());
    }
    if (record.reply) await checkOrder(record, record === refused || record === skipped);
    await shots(name, row);
  }

  // Reopen the log with a link in place of the replies folder. It must not be followed, even to read.
  const state = path.join(box, 'crosscheck'), replies = path.join(state, readdirSync(state)[0], 'replies');
  const other = path.join(box, 'elsewhere');
  renameSync(replies, other);
  symlinkSync(other, replies);
  await page.evaluate(id => window.app.plugins.plugins[id].store.agents.start(), manifest.id);
  assert.match(await turn(changed).innerText(), /The reply could not be read/);
  assert.ok(!await turn(changed).locator('.crosscheck-agent-reply').isVisible());
  await desk.locator('[data-field="task"]:visible').fill('How early should I arrive?');
  const start = action('run');
  await start.click();
  const preview = desk.locator('.crosscheck-exact-text:visible');
  assert.doesNotMatch(await preview.inputValue(), /I added the 9 am tide/);
  await readThrough(start);
  await start.click();
  const error = desk.locator('.crosscheck-plan .crosscheck-error:visible');
  assert.match(await error.innerText(), /not started.*not a folder of its own.*link/);
  await shots('linked', error);
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 7);
  assert.deepEqual(o.errors, []);
  console.log('passed');
} catch (error) {
  await o.shot('agent-outcomes-failure-' + theme);
  console.error(o.errors, (await desk.innerText().catch(() => '')).slice(-1800));
  throw error;
} finally { await o.close(); rmSync(box, { recursive: true, force: true }); }

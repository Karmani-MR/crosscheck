// Live overview and run review, backed by the real gate in a disposable vault.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-overview-')), script = path.join(box, 'script.json');
const env = { FAKE_TOOL_SCRIPT: script, XDG_STATE_HOME: box };
const o = await open({ env, dark: theme === 'dark', size: '1540x1790' }), { page } = o;
const desk = page.locator('.crosscheck-desk');
const action = name => desk.locator((name === 'run' ? '[data-run]' : '[data-action="' + name + '"]') + ':visible').first();
const press = name => action(name).click();
const status = () => page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().runs[0], manifest.id);
const until = async predicate => {
  for (let i = 0; i < 100; i++) { if (await predicate()) return; await wait(75); }
  throw Error('Timed out. ' + JSON.stringify(await status()));
};
const job = async (index, task, notes, operations, pause = false) => {
  writeFileSync(script, JSON.stringify({ operations, delayMs: pause ? 60000 : 0 }));
  const result = await page.evaluate(([id, i, task, notes]) => {
    const agents = window.app.plugins.plugins[id].store.agents;
    const plan = agents.prepare({ agent: agents.get().agents[i].id, task, notes });
    return plan.ok ? agents.run(plan.value) : plan;
  }, [manifest.id, index, task, notes]);
  assert.ok(result.ok, result.message);
  if (!pause) {
    await until(async () => !['working', 'changing'].includes((await status()).state));
    const r = await status();
    assert.ok(['done', 'needs-you'].includes(r.state), r.message);
  }
  return result.value;
};
const shots = async (name, widths = [900, 450, 300]) => {
  mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  for (const width of widths) {
    await page.evaluate(w => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = w + 'px'; }, width);
    await wait(120);
    await page.mouse.move(1, 1);
    await desk.evaluate(el => { el.scrollTop = 0; });
    const clip = await desk.boundingBox();
    assert.equal(clip.width, width);
    // The team page is a chat that fills the pane; the other screens are sheets that scroll.
    if (!await desk.evaluate(el => el.classList.contains('is-team'))) {
      clip.height = Math.ceil((await desk.locator('.crosscheck-sheet:visible').first().boundingBox()).height);
    }
    await page.screenshot({ clip, path: path.join(root, 'artifacts', name + '-' + width + '-' + theme + '.png') });
    assert.deepEqual(await desk.evaluate(el => [...el.querySelectorAll('*')].filter(e => e.checkVisibility() && e.clientWidth && e.scrollWidth > e.clientWidth + 3 && !e.closest('.crosscheck-unseen, textarea, .crosscheck-live') && getComputedStyle(e).overflowX === 'visible').map(e => [e.className, e.scrollWidth, e.clientWidth])), []);
  }
};
try {
  console.log('Obsidian', o.version, theme);
  const setup = await page.evaluate(async ([id, file]) => {
    const { vault, plugins } = window.app, store = plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    const agents = store.agents;
    const on = agents.turnOn(true);
    if (!on.ok) return [on];
    const made = [];
    for (const [name, job, folder] of [['Trip planner','Prepare trip notes','Trips'],['Editor','Update the guide','Guide'],['Booking assistant','Organize reservations','Bookings']]) {
      await vault.createFolder(folder);
      made.push(agents.saveAgent({name, job, instructions: '', model: '', enabled: true, folders: [{path: folder, edit: true, create: true}]}));
    }
    await vault.create('Guide/What to bring.md', '---\nseason: spring\n---\n# What to bring\n');
    await vault.create('Guide/First trip.md', 'Bring a water bottle.\n');
    await vault.create('Trips/Island tour.md', 'Meet by the dock.\n');
    await vault.create('Bookings/Saturday.md', '# Saturday\n');
    return made;
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  assert.ok(setup.every(m => m.ok), JSON.stringify(setup));
  const choices = await o.openSettings();
  await choices.locator('[data-key="scope"] select:not([aria-hidden])').selectOption('whole');
  await choices.locator('[data-key="ai:codex"][data-permission="off"] .checkbox-container').click();
  await choices.locator('[data-key="ai:codex"][data-permission="on"]').waitFor();
  await o.closeSettings();
  // Opening up the vault starts the finder. Wait for these new folders without running any job.
  await until(() => page.evaluate(id => {
    const agents = window.app.plugins.plugins[id].store.agents;
    return agents.get().agents.every(({ id: agent }) => agents.prepare({ agent, task: 'Check the destination.', notes: [] }).ok);
  }, manifest.id));
  await job(2, 'Start a list for Friday.', [], [{ kind: 'create', folder: 'Bookings', name: 'Friday.md', text: '# Friday' }]);
  await job(0, 'Add the new meeting point.', ['Trips/Island tour.md'], [{ kind: 'append', file: 'Island tour.md', text: 'Meet at the south beach.' }]);
  await job(1, 'Write a guide to tandem kayaks.', [], [{ kind: 'create', folder: 'Guide', name: 'Tandem kayaks.md', text: '# Tandem kayaks\nThe person in the back steers.' }]);
  await job(2, 'Add pickup times.', ['Bookings/Saturday.md'], [{ kind: 'append', file: 'Saturday.md', text: 'Pickup at 9:30 AM by the dock.' }]);
  const mixed = await job(1, 'Update the guide for summer and make a checklist for the dock.', ['Guide/What to bring.md', 'Guide/First trip.md'], [
    { kind: 'replace', file: 'What to bring.md', text: '---\nseason: summer\n---\n# What to bring\n' },
    { kind: 'append', file: 'First trip.md', text: 'Wear shoes that can get wet.' },
    { kind: 'create', folder: 'Guide', name: 'Dock checklist.md', text: '# Dock checklist\n- Check the tide\n- Count life jackets\n- Pack spare paddles' },
  ]);
  console.log((await status()).changes.map(c => [c.state, c.reasons]));
  await job(0, 'Plan a sunset paddle for six guests.', [], [], true);
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  await action('stop').waitFor({timeout: 6000});
  assert.equal(await action('undo-run').isDisabled(), true);
  assert.match(await desk.locator('.crosscheck-person:visible').filter({ hasText: 'Trip planner' }).innerText(), /Working/);
  assert.deepEqual(await desk.locator('.crosscheck-person:visible strong').allTextContents(), ['Trip planner', 'Editor', 'Booking assistant']);
  await wait(1150);
  await shots('agents');
  // A second agent starts beside the first. Each has its own live row, Stop and status.
  await job(1, 'Draft a welcome note.', [], [], true);
  const live = desk.locator('.crosscheck-desk-list .crosscheck-turn.is-working:visible'), person = name => desk.locator('.crosscheck-person:visible').filter({ hasText: name });
  await until(async () => await live.count() === 2);
  assert.match(await person('Trip planner').innerText(), /Working/);
  assert.match(await person('Editor').innerText(), /Working/);
  assert.match(await person('Booking assistant').innerText(), /Finished/);
  assert.equal(await person('Booking assistant').locator('[data-action="stop-agent"]:visible').count(), 0);
  assert.deepEqual(await desk.locator('.crosscheck-tally .crosscheck-badge').allTextContents(), ['1 needs you', '2 running', '4 finished']);
  assert.match(await desk.locator('.crosscheck-pending:visible').first().innerText(), /What to bring|First trip|Dock checklist|Guide/);
  assert.match((await desk.locator('.crosscheck-desk-list .crosscheck-cards:visible').allInnerTexts()).join(), /Friday\.md/);
  await shots('two-at-work');
  // A narrow roster is faces only; New task stands beside each name when there is room.
  await page.evaluate(() => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = '900px'; });
  await person('Booking assistant').locator('[data-action="compose"]').click();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.field), 'task');
  await desk.locator('[data-field="task"]:visible').fill('List the bookings.');
  await action('show-text').waitFor();
  // Two others at work leave room for this one, also after typing.
  await until(async () => await action('run').isEnabled());
  // What a working agent reports moves and changes no action here, so Run does not start waiting again.
  assert.equal(await page.evaluate(id => {
    const view = window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view;
    const agents = window.app.plugins.plugins[id].store.agents, get = agents.get, data = agents.get();
    agents.get = () => ({ ...data, runs: data.runs.map(r => r.state === 'working' ? { ...r, activity: [...r.activity, 'Reading a note'] } : r) });
    view.draw();
    agents.get = get;
    const run = [...view.containerEl.querySelectorAll('[data-run]')].find(b => b.checkVisibility());
    return run.getAttribute('aria-disabled');
  }, manifest.id), null);
  await desk.locator('[data-field="task"]:visible').fill('');
  await press('back');
  assert.equal(await live.count(), 2);
  // Another run ends and the Editor's message grows, so its Stop slides elsewhere. A press right then stops nothing.
  await wait(800);
  await page.evaluate(id => {
    const view = window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view;
    const agents = window.app.plugins.plugins[id].store.agents, get = agents.get, data = agents.get();
    agents.get = () => ({ ...data, runs: data.runs.map(r => r.task.startsWith('Plan a sunset') ? { ...r, state: 'done' }
      : r.task === 'Draft a welcome note.' ? { ...r, task: r.task + '\n\nPlease.' } : r) });
    view.draw();
    window.restoreRuns = () => { agents.get = get; };
  }, manifest.id);
  assert.equal(await live.count(), 1);
  await live.locator('[data-action="stop"]').click();
  await page.evaluate(() => window.restoreRuns());
  await wait(300);
  assert.equal(await page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().runs.find(r => r.task === 'Draft a welcome note.').state, manifest.id), 'working');
  assert.match((await page.locator('.crosscheck-live').allTextContents()).join(), /nothing was stopped/);
  await page.evaluate(() => window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.draw());
  // The list waits a moment after any press before it redraws, and its rows then count as moved.
  await wait(1400);
  await person('Editor').locator('[data-action="stop-agent"]').click();
  await until(async () => await live.count() === 1);
  // Stopped for now; what still waits from an earlier run of this agent matters more.
  assert.match(await person('Editor').innerText(), /Needs you 1/);
  assert.match(await person('Trip planner').innerText(), /Working/);
  // Exercise a long history through the same read-only view contract. No synthetic changes are applied.
  await page.evaluate(id => {
    const view = window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view;
    const agents = window.app.plugins.plugins[id].store.agents, get = agents.get, data = agents.get();
    const live = data.runs.find(r => r.state === 'working'), needs = data.runs.find(r => r.state === 'needs-you'), done = data.runs.find(r => r.state === 'done');
    const runs = Array.from({ length: 200 }, (_, i) => ({
      ...(i % 10 ? done : needs), id: 'sample-' + i, startedAt: done.startedAt - 86400000 * i,
    }));
    agents.get = () => ({ ...data, runs: [live, ...runs], historyProblems: ['A history entry could not be read.'] });
    view.draw();
    window.restoreHistory = () => { agents.get = get; view.draw(); };
  }, manifest.id);
  assert.match(await desk.innerText(), /A history entry could not be read/);
  // The newest few and every run with a change that waits; the rest is one press away.
  const turns = desk.locator('.crosscheck-desk-list .crosscheck-turn:visible');
  const shown = await turns.count(), waiting = await desk.locator('.crosscheck-pending:visible').count();
  assert.ok(shown >= 21 && shown < 40, String(shown));
  assert.ok(waiting >= 20, String(waiting));
  assert.match(await desk.locator('.crosscheck-tally').innerText(), /\d+ need you/);
  await press('more-runs');
  assert.ok(await turns.count() >= shown + 10);
  await page.evaluate(() => window.restoreHistory());
  await desk.locator('[data-place="task:' + setup[2].value + '"]:visible').click();
  await desk.locator('[data-field="task"]:visible').fill('Make a checklist.');
  await action('show-text').waitFor();
  assert.equal(await action('run').isDisabled(), true);
  await desk.locator('[data-field="task"]:visible').fill('');
  await press('open-live');
  await press('back');
  await press('review');
  assert.equal(await action('approve').isDisabled(), true);
  assert.equal(await action('leave-out').isDisabled(), true);
  await press('review');
  await action('stop').focus();
  await page.keyboard.press('Enter');
  const sunset = () => page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().runs.find(r => r.task.startsWith('Plan a sunset')), manifest.id);
  await until(async () => (await sunset()).state === 'stopped');
  await live.first().waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement.dataset.place), 'run:' + (await sunset()).id);
  await desk.locator('[data-place="run:' + mixed + '"]:visible').click();
  const turn = desk.locator('[data-turn="' + mixed + '"]:visible');
  const onTurn = action => turn.locator('[data-action="' + action + '"]:visible').first().click();
  await onTurn('review');
  await action('approve').waitFor({timeout: 5000});
  assert.equal(await desk.locator('input[data-allow="season"]:visible').isChecked(), false);
  assert.equal(await desk.locator('.crosscheck-desk-main .crosscheck-diff:visible').count(), 1);
  await shots('run');
  await onTurn('expand');
  assert.match(await desk.locator('.crosscheck-desk-main').innerText(), /Wear shoes/);
  await onTurn('undo-run');
  const modal = page.locator('.crosscheck-modal');
  assert.match(await modal.innerText(), /Dock checklist.md/);
  assert.match(await modal.innerText(), /will be canceled/);
  await modal.getByRole('button', { name: 'Cancel' }).click();
  // A confirmation must never silently follow a newer version of the same run.
  await onTurn('undo-run');
  const changed = await page.evaluate(async ([id, run]) => {
    const agents = window.app.plugins.plugins[id].store.agents;
    const {version} = agents.get().runs.find(r => r.id === run);
    return agents.undo(run, version, {change: 1, trash: false});
  }, [manifest.id, mixed]);
  assert.ok(changed.ok);
  await modal.getByRole('button', {name:'Undo', exact:true}).click();
  await until(async () => /This run changed just now/.test(await desk.innerText()));
  assert.match(o.read('Guide/Dock checklist.md'), /Count life jackets/);
  assert.equal(await action('approve').count(), 1);
  await press('back');
  const inFeed = name => desk.locator('.crosscheck-desk-list [data-turn="' + mixed + '"] [data-action="' + name + '"]:visible').first();
  await inFeed('review').click();
  await inFeed('approve').click();
  await until(async () => o.read('Guide/What to bring.md').includes('season: summer'));
  await until(async () => !await inFeed('review').count());
  await inFeed('undo-run').click();
  await modal.getByRole('button', {name:'Undo', exact:true}).click();
  await until(async () => o.read('Guide/What to bring.md').includes('season: spring'));
  await until(async () => /3 changes were undone/.test(await desk.innerText()));
  await desk.locator('[data-place="task:' + setup[1].value + '"]:visible').click();
  assert.equal(await action('run').isDisabled(), true);
  await desk.locator('[data-field="task"]:visible').fill('Update the guide for summer and make a checklist for the dock.');
  await until(async () => await action('run').isEnabled());
  assert.match(await desk.innerText(), /no notes and (no|\d+) earlier messages? to Codex/);
  await press('add-notes');
  for (const name of ['What to bring', 'First trip']) {
    const add = desk.locator('[data-note="Guide/' + name + '.md"]:visible');
    await add.click();
    assert.equal(await add.count(), 0);
  }
  await page.keyboard.press('Escape');
  await shots('start');
  await press('agent-tools');
  await press('edit');
  await shots('edit');
  await desk.locator('details[data-more] summary:visible').click();
  await desk.locator('[data-field="instructions"]:visible').fill('Keep the headings and use short sentences.');
  await shots('more');
  await press('save');
  assert.equal(await desk.locator('[data-chosen]:visible').count(), 2);
  await press('show-text');
  assert.match(await desk.locator('.crosscheck-exact-text:visible').inputValue(), /Keep the headings/);
  await press('show-text');
  const long = 'Guide/' + 'Kayaking'.repeat(19) + '.md';
  await page.evaluate(async path => { await window.app.vault.create(path, 'Check the tide.'); }, long);
  await press('add-notes');
  await shots('picker', [300]);
  await desk.locator('[data-note="' + long + '"]:visible').click();
  await page.keyboard.press('Escape');
  await shots('long-path', [300]);
  assert.ok((await desk.innerText()).includes(long));
  await press('back');
  // The next write can start before a Playwright round trip. Press the real Stop control on the first progress notification.
  await page.evaluate(id => {
    const agents = window.app.plugins.plugins[id].store.agents;
    const off = agents.subscribe(() => {
      if (!agents.get().runs[0]?.written?.length) return;
      off();
      const row = document.querySelector('.crosscheck-desk-list .crosscheck-turn.is-working');
      window.afterWrite = row.innerText;
      row.querySelector('button[data-action="stop"]').click();
    });
  }, manifest.id);
  writeFileSync(script, JSON.stringify({operations:[
    {kind:'create',folder:'Guide',name:'First.md',text:'# First'},
    {kind:'create',folder:'Guide',name:'Second.md',text:'# Second'},
  ]}));
  const started = await page.evaluate(id => {
    const agents = window.app.plugins.plugins[id].store.agents;
    const plan = agents.prepare({agent: agents.get().agents[1].id,task:'Make two notes.',notes:[]});
    return agents.run(plan.value);
  }, manifest.id);
  assert.ok(started.ok);
  await until(async () => (await status()).state === 'stopped');
  assert.match(await page.evaluate(() => window.afterWrite), /Written: Guide\/First.md/);
  assert.deepEqual((await status()).changes.map(c => c.state), ['applied','stopped']);
  // A copy inherits the original's setting but can be enabled independently.
  const booking = desk.locator('.crosscheck-person:visible').filter({ hasText: 'Booking assistant' });
  await booking.locator('[data-action="prepare"]').click();
  await press('agent-tools');
  await press('edit');
  const more = desk.locator('details[data-more] summary:visible');
  const enabled = desk.locator('.crosscheck-agent-form input[type="checkbox"]:not([data-field="whole-vault"]):visible');
  await more.click();
  await enabled.uncheck();
  await press('save');
  const sent = desk.locator('.crosscheck-sent:visible');
  assert.match(await sent.innerText(), /Write a task/);
  await desk.locator('[data-field="task"]:visible').fill('List the bookings.');
  await until(async () => /This teammate is turned off/.test(await sent.innerText()));
  assert.equal(await action('run').isDisabled(), true);
  await shots('turned-off', [300]);
  await press('agent-tools');
  await press('copy');
  assert.match(await more.innerText(), /Turned off/);
  await more.click();
  assert.equal(await enabled.isChecked(), false);
  await shots('duplicate', [300]);
  await enabled.check();
  await more.click();
  assert.doesNotMatch(await more.innerText(), /Turned off/);
  await press('save');
  const states = await page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().agents.slice(-2).map(a => [a.name, a.enabled]), manifest.id);
  assert.deepEqual(states, [['Booking assistant', false], ['Booking assistant copy', true]]);
  assert.deepEqual(o.errors, []);
  console.log('passed');
} catch (e) {
  await o.shot('overview-failure-' + theme);
  console.error(o.errors, await desk.innerText({ timeout: 2000 }).catch(() => 'no desk'));
  throw e;
} finally { await o.close(); rmSync(box, { recursive: true, force: true }); }

// The agent screens in a real Obsidian with the real engine and file gate, and a stand-in for Codex. Worked as a user would.
// Run with: node test/ui/agents.mjs [light]
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait, readThrough } from '../obsidian/harness.mjs';

const look = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-screens-'));
const script = path.join(box, 'script.json'), gate = path.join(box, 'gate'), log = path.join(box, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: path.join(box, 'state') };
const tool = value => { rmSync(gate, { force: true }); writeFileSync(script, JSON.stringify(value)); };
// What comes after the last line break is still being written.
const asked = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l)) : [];
const step = name => console.log('-', name);
const PLAN = 'Harbor/Kayak rental plan.md', FLEET = 'Harbor/Fleet.md', OPENING = 'Harbor/Season opening.md', BOOKING = 'Notes/Booking questions.md';

let o = await open({ env, dark: look === 'dark' }), page = o.page, keys = page.keyboard;
const engine = (name, ...args) => page.evaluate(([id, name, args]) => window.app.plugins.plugins[id].store.agents[name](...args), [manifest.id, name, args]);
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(100); } throw new Error(`Timed out: ${what}`); };
const command = id => page.evaluate(id => window.app.commands.executeCommandById(`crosscheck:${id}`), id);
const pane = selector => page.locator(`.crosscheck-pane:visible ${selector}`);
const model = () => pane('[data-field="model"]');
const holdModels = () => page.evaluate(id => {
  const store = window.app.plugins.plugins[id].store, list = store.models;
  store.models = provider => new Promise(resolve => {
    window.releaseModels = () => { store.models = list; resolve(list.call(store, provider)); };
  });
}, manifest.id);
const press = async action => {
  const tools = pane('[data-action="agent-tools"][aria-expanded="false"]');
  if (['copy', 'remove', 'edit'].includes(action) && await tools.count()) await tools.click();
  await pane((action === 'run' ? '[data-run]' : `[data-action="${action}"]`) + ':visible').last().click();
  const more = pane('.crosscheck-agent-form details[data-more]:not([open]) summary');
  if (['edit', 'copy'].includes(action) && await more.count()) await more.click();
};
const launch = async () => {
  const start = pane('[data-run]');
  if ((await start.innerText()).trim() === 'Check the text') {
    await press('run');
    assert.ok(await pane('.crosscheck-exact-text').isVisible());
  }
  await readThrough(start);
  assert.match(await start.innerText(), /Run /);
  await press('run');
};
const overview = async () => {
  const back = page.locator('.crosscheck-desk [data-action="back"]:visible');
  if (await back.count()) await back.click();
};
const place = async name => {
  await overview();
  const entry = page.locator(`[data-place="${name}"]:visible`).first();
  if (!await entry.count() && await pane('[data-action="more-runs"]:visible').count()) await press('more-runs');
  await entry.click();
};
const choice = note => pane(`[data-note="${note}"]`);
const selected = note => pane(`[data-chosen="${note}"] button`);
const choose = async (note, add = true) => {
  if (await selected(note).count()) {
    if (!add) await selected(note).click();
  } else if (add) {
    if (await pane('[data-action="add-notes"][aria-expanded="false"]').count()) await press('add-notes');
    await choice(note).click();
  }
};
const latest = () => pane('[data-turn]').last();
const review = async () => {
  for (const b of await latest().locator('[data-action="review"]').all()) {
    if (await b.getAttribute('aria-expanded') === 'false') await b.click();
  }
};
const card = i => latest().locator(`[data-change="${i}"]`);
const expand = async i => {
  const fold = card(i).locator('[data-action="expand"][aria-expanded="false"]');
  if (await fold.count()) await fold.click();
};
const lines = async i => {
  await expand(i);
  return card(i).locator('.crosscheck-diff-line:not([data-line="same"])').evaluateAll(els => els.map(e => ({ added: '+', removed: '-' })[e.dataset.line] + e.querySelector('.crosscheck-diff-text').textContent));
};
const inPane = () => page.evaluate(() => !!document.activeElement.closest('.crosscheck-pane'));
const shot = name => o.shot(`agents-${name}-${look}`);
const ran = () => until('the run ends', async () => !['working', 'changing'].includes((await engine('get')).runs[0].state));
const text = () => page.locator('.crosscheck-desk:visible').innerText();

async function doubleClicks() {
  const agent = await engine('saveAgent', { name: 'Dock checker', job: '', instructions: '', model: '', enabled: true, folders: [{ path: 'Harbor', edit: true, create: false }] });
  assert.ok(agent.ok);
  step('Stop stays in place during a progress update and accepts a quick retry');
  tool({ gate, operations: [] });
  const active = await page.evaluate(([id, agent, note]) => {
    const agents = window.app.plugins.plugins[id].store.agents;
    return agents.run(agents.prepare({ agent, task: 'Review the fleet.', notes: [note] }).value);
  }, [manifest.id, agent.value, FLEET]);
  await place('run:' + active.value);
  const stop = pane('[data-action="stop"]'), point = await stop.boundingBox();
  await stop.evaluate(button => button.addEventListener('pointerdown', () => {
    const view = window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view;
    const data = view.agents.get();
    data.runs[0].activity = 'Checking the fleet';
    view.panes.get(view.place.kind + ':' + view.place.id).draw(data);
    window.keptStop = button.isConnected;
  }, { once: true }));
  await page.mouse.move(point.x + 10, point.y + 10);
  await page.mouse.down({ clickCount: 2 });
  assert.ok(await page.evaluate(() => window.keptStop));
  await page.mouse.up({ clickCount: 2 });
  await wait(300);
  const run = (await engine('get')).runs[0];
  assert.ok(run.stopping || run.state === 'stopped', run.state);
  await ran();
  step('two clicks at one point settle just one deletion, also on a long scrolled run');
  const results = [];
  for (const count of [8, 3]) for (const action of ['approve', 'leave-out']) {
    const files = Array.from({ length: count }, (_, i) => 'Dock ' + count + ' ' + action + ' ' + i + '.md');
    tool({ operations: files.map(file => ({ kind: 'delete', file })) });
    const started = await page.evaluate(async ([id, agent, files]) => {
      const { vault, plugins } = window.app, agents = plugins.plugins[id].store.agents;
      const notes = files.map(name => 'Harbor/' + name);
      for (const path of notes) await vault.create(path, 'Same length.\n');
      const plan = agents.prepare({ agent, task: 'Review the dock notes.', notes });
      return plan.ok ? agents.run(plan.value) : plan;
    }, [manifest.id, agent.value, files]);
    assert.ok(started.ok, started.message);
    await ran();
    await place('run:' + started.value);
    await review();
    await card(0).evaluate(el => el.scrollIntoView({block: 'start'}));
    await wait(800);
    const at = async i => card(i).locator(`[data-action="${action}"]`).boundingBox({timeout: 1000});
    const b = await at(0), next = await at(1);
    await page.mouse.move(b.x + 12, b.y + 10);
    for (const clickCount of [1, 2]) {
      await page.mouse.down({ clickCount });
      await page.mouse.up({ clickCount });
      await wait(180);
    }
    await wait(650);
    const states = (await engine('get')).runs[0].changes.map(c => c.state);
    const after = states[1] === 'held' && await at(1);
    const exists = i => existsSync(path.join(o.vault, 'Harbor', files[i]));
    console.log(count, action, states.join(' '), 'second note still there:', exists(1));
    await shot('double-' + count + '-' + action);
    results.push(states[0] === (action === 'approve' ? 'applied' : 'left-out') && exists(0) === (action !== 'approve')
      && states.slice(1).every(s => s === 'held') && exists(1) && Math.abs(next.y - after.y) < 1);
  }
  assert.deepEqual(results, [true, true, true, true]);
}

const noOverflow = async () => assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.crosscheck-desk *')].filter(e => e.checkVisibility() && !e.closest('.crosscheck-unseen, textarea') && e.clientWidth && e.scrollWidth > e.clientWidth + 8 && getComputedStyle(e).overflowX === 'visible' && getComputedStyle(e).display !== 'inline').map(e => e.className)), []);

try {
  step('nothing of it shows until the pilot is turned on');
  await page.evaluate(([id, file]) => window.app.plugins.plugins[id].store.setProvider('codex', { file }), [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  const choices = await o.openSettings();
  await choices.locator('[data-key="scope"] select:not([aria-hidden])').selectOption('whole');
  await choices.locator('[data-key="ai:codex"][data-permission="off"] .checkbox-container').click();
  await choices.locator('[data-key="ai:codex"][data-permission="on"]').waitFor();
  await o.closeSettings();
  await command('open-agents');
  await wait(300);
  assert.equal(await page.locator('.crosscheck-desk').count(), 0);
  await command('open-list');
  await page.locator('.crosscheck-list-bar').waitFor();
  assert.equal(await page.locator('[data-action="agents"]').isVisible(), false);
  assert.ok((await engine('turnOn', true)).ok);
  await page.locator('[data-action="agents"]').click();
  await page.locator('.crosscheck-desk').waitFor();
  assert.match(await text(), /Give a job once/);
  await shot('first');

  step('make an agent, by keyboard');
  await pane('[data-action="new-agent"]').focus();
  await keys.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.field), 'name');
  // Name comes first. The drafting help is closed until it is asked for.
  await pane('[data-field="name"]').focus();
  await keys.type('Editor');
  await keys.press('Tab');
  await keys.type('Keep the shop notes up to date');
  await press('save');
  assert.match(await pane('[role="alert"]').innerText(), /at least one folder/);
  await pane('details[data-some] summary').click();
  for (const [folder, access] of [['Harbor', 'create'], ['Notes', 'edit']]) {
    await pane('[data-action="add-folder"]').focus();
    await keys.press('Enter');
    await page.locator('.prompt-input').waitFor();
    await keys.type(folder);
    await keys.press('Enter');
    await until('the new folder has the focus', () => page.evaluate(() => document.activeElement.tagName === 'SELECT'));
    assert.equal(await page.evaluate(() => document.activeElement.value), 'read', 'a new folder is read only');
    await page.locator(`[data-folder="${folder}"] select`).selectOption(access);
  }
  await pane('details[data-more] summary').click();
  assert.match(await text(), /Web search, commands and cloud are not available yet/);
  assert.equal(await pane('.crosscheck-agent-form :is(input[type="checkbox"]:not([data-field="whole-vault"]), .checkbox-container)').count(), 0, 'no switches for what is not there');
  step('choose a Codex model for this agent only');
  await model().locator('option[value="stand-in-small"]').waitFor({ state: 'attached' });
  assert.deepEqual(await model().locator('option').allTextContents(), ['The default of Codex', 'Stand-in large (stand-in-large)', 'Stand-in small (stand-in-small)', 'Another model…']);
  assert.equal(await model().inputValue(), '');
  await model().selectOption('stand-in-small');
  await noOverflow();
  await shot('form');
  await press('save');
  const [agent] = (await engine('get')).agents;
  assert.equal(agent.model, 'stand-in-small');
  assert.equal(await page.evaluate(id => window.app.plugins.plugins[id].store.get().providers.find(p => p.id === 'codex').model, manifest.id), '');
  assert.deepEqual(agent.folders, [{ path: 'Harbor', edit: true, create: true }, { path: 'Notes', edit: true, create: false }]);

  step('type a task, choose notes and see exactly what goes out');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.field), 'task');
  assert.equal(await pane('[data-run]').isDisabled(), true);
  assert.match(await text(), /Write a task/);
  await keys.type('Add an owner to each open point.');
  for (const note of [PLAN, FLEET, OPENING, BOOKING]) await choose(note);
  await press('add-notes');
  await until('what is sent shows', async () => /It may change Harbor\/Kayak rental plan\.md/.test(await text()));
  await press('show-text');
  let exact = await pane('.crosscheck-exact-text').inputValue();
  assert.ok(exact.includes('Add an owner to each open point.') && exact.includes('Twelve kayaks'));
  await noOverflow();
  await shot('task');
  await press('show-text');
  await pane('[data-run]').scrollIntoViewIfNeeded();
  await shot('task-end');

  step('a note that changed after the look is not sent');
  const plan = o.read(PLAN);
  const alert = pane('[role="alert"]');
  const write = text => writeFileSync(path.join(o.vault, PLAN), text);
  // Press the moment Obsidian reports the change, so a redraw can't replace the old look first.
  const pressOnChange = async text => {
    // Obsidian rereads a changed note after a moment, which can ask for one more look.
    await wait(1500);
    await readThrough(pane('[data-run]'));
    await wait(1000);
    await alert.evaluate(el => { el.textContent = ''; });
    await page.evaluate(file => {
      window.pressed = '';
      const ref = window.app.vault.on('modify', changed => {
        if (changed.path !== file) return;
        window.app.vault.offref(ref);
        const run = [...document.querySelectorAll('[data-run]')].find(b => b.offsetParent);
        window.pressed = run.textContent;
        run.click();
      });
    }, PLAN);
    write(text);
    await until('Run is pressed on the old look', () => page.evaluate(() => window.pressed));
    assert.match(await page.evaluate(() => window.pressed), /Run /);
    await until('the old look is refused', async () => /Look at the text again/.test(await alert.innerText()));
  };
  await pressOnChange(`${plan}- Changed\n`);
  await pressOnChange(plan);
  assert.equal(asked().length, 0);

  // The other order: the screen redraws first. One press only shows the new text.
  const redraw = async text => {
    write(text);
    await wait(300);
    await page.evaluate(() => window.app.workspace.trigger('layout-change'));
    await until('it asks for a new look', async () => /Check the text/.test(await pane('[data-run]').innerText()));
  };
  await redraw(`${plan}- Changed\n`);
  await wait(1000);
  await press('run');
  assert.ok((await pane('.crosscheck-exact-text').inputValue()).includes('- Changed'));
  await readThrough(pane('[data-run]'));
  assert.match(await pane('[data-run]').innerText(), /Run /);
  await wait(1000);
  assert.equal(asked().length, 0);
  await redraw(plan);

  step('watch it, type elsewhere, stop it');
  tool({ gate, activity: 3, operations: [{ kind: 'append', file: 'Fleet.md', text: '- Never.' }] });
  const fleet = o.read(FLEET);
  // Every new look has IDs of its own.
  exact = await pane('.crosscheck-exact-text').inputValue();
  await launch();
  await pane('[data-action="stop"]').waitFor();
  await until('it started', () => asked().length === 1);
  assert.equal(asked()[0].prompt, exact, 'what was on screen is what was sent');
  const { args } = asked()[0];
  assert.equal(args[args.indexOf('--model') + 1], 'stand-in-small');
  await wait(1200);
  await shot('working');
  await pane('[data-action="stop"]').focus();
  await keys.press('Enter');
  await ran();
  assert.match(await text(), /You stopped this run\. No notes were changed/);
  assert.equal(o.read(FLEET), fleet);
  assert.ok(await inPane(), 'the focus is not lost');

  step('every added, replaced, removed and created line shows');
  const booking = o.read(BOOKING), first = booking.split('\n').find(l => /^- /.test(l)), changed = first.replace(/(\w+)(\W*)$/, 'soon$2');
  tool({ operations: [
    { kind: 'append', file: 'Kayak rental plan.md', text: '- Owner: Ana\n- Backup: Ben' },
    { kind: 'replace', file: 'Booking questions.md', text: booking.replace(first, `${changed}\n- Who calls the school group?`) },
    { kind: 'create', folder: 'Harbor', name: 'Handoff.md', text: '# Handoff\n\n- Call Ana first' },
    { kind: 'replace', file: 'Season opening.md', text: `---\nsupplier: North pier\n---\n${o.read(OPENING).replace(/^---\n[\s\S]*?\n---\n/, '')}` },
    { kind: 'delete', file: 'Fleet.md' },
  ] });
  const opening = o.read(OPENING);
  await place('task:' + agent.id);
  await launch();
  await ran();
  await review();
  await until('the result shows', () => card(4).isVisible());
  assert.deepEqual(await lines(0), ['+- Owner: Ana', '+- Backup: Ben']);
  assert.deepEqual(await lines(1), [`-${first}`, `+${changed}`, '+- Who calls the school group?']);
  assert.deepEqual(await lines(2), ['+# Handoff', '+', '+- Call Ana first']);
  assert.deepEqual(await lines(4), fleet.replace(/\n$/, '').split('\n').map(l => `-${l}`));
  assert.ok((await lines(3)).includes('+supplier: North pier'));
  assert.deepEqual(await latest().locator('[data-change]').evaluateAll(nodes => nodes.slice(0, 2).map(el => el.dataset.state)), ['held','held'], 'what waits comes first');
  await noOverflow();
  await shot('result');
  const nameless = await page.evaluate(() => [...document.querySelectorAll('.crosscheck-desk :is(button, input, select, textarea)')].filter(e => e.checkVisibility()
    && !(e.ariaLabel || (e.innerText?.trim() && e.tagName === 'BUTTON') || e.closest('label')?.innerText.trim() || document.getElementById(e.getAttribute('aria-labelledby'))?.textContent)).map(e => e.outerHTML.slice(0, 120)));
  assert.deepEqual(nameless, []);

  step('approve one with its property, then leave the other out');
  await card(3).focus();
  await shot('waiting');
  const tick = card(3).locator('[data-allow="supplier"]');
  assert.equal(await tick.isChecked(), false);
  await tick.check();
  await card(4).locator('[data-action="leave-out"]').click();
  await until('it is left out', async () => await card(4).getAttribute('data-state') === 'left-out');
  assert.equal(o.read(FLEET), fleet);
  assert.equal(await tick.isChecked(), true, 'the tick stays when another change is settled');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.change), '3', 'the focus goes to what still waits');
  await card(3).locator('[data-action="approve"]').click();
  await until('it is applied', async () => await card(3).getAttribute('data-state') === 'applied');
  assert.match(o.read(OPENING), /supplier: North pier/);
  assert.ok(await inPane());

  step('undo one file, and a note edited since is left alone');
  await card(0).locator('[data-action="undo"]').click();
  await until('it is undone', async () => await card(0).getAttribute('data-state') === 'undone');
  assert.equal(o.read(PLAN), plan);
  assert.match(o.read(BOOKING), /Who calls the school group/);
  const mine = `${o.read(OPENING)}Mine.\n`;
  writeFileSync(path.join(o.vault, OPENING), mine);
  await wait(500);
  await expand(3);
  await card(3).locator('[data-action="undo"]').click();
  await until('it says why', async () => /changed after this run/.test(await card(3).innerText()));
  assert.equal(o.read(OPENING), mine);
  assert.match(await card(3).innerText(), /Changed, not undone/);
  await shot('undone');

  step('after a restart the same lines show, and the whole run can be undone');
  const before = [await lines(0), await lines(1), await lines(2), await lines(3), await lines(4)], { vault } = o;
  assert.deepEqual(o.errors, []);
  await o.close({ keep: true });
  o = await open({ env, vault, dark: look === 'dark' });
  ({ page } = o); keys = page.keyboard;
  await command('open-agents');
  await page.locator('[data-place^="run:"]').first().click();
  assert.deepEqual([await lines(0), await lines(1), await lines(2), await lines(3), await lines(4)], before);
  await press('undo-run');
  const ask = page.locator('.modal:visible');
  await ask.waitFor();
  assert.match(await ask.innerText(), /Harbor\/Handoff\.md/);
  await shot('ask');
  await ask.getByRole('button', { name: 'Undo' }).click();
  await until('the note is gone', () => !existsSync(path.join(vault, 'Harbor/Handoff.md')));
  await until('the question closes', async () => await ask.count() === 0);
  assert.equal(o.read(BOOKING), booking);
  assert.equal(o.read(OPENING), mine);
  await wait(300);
  assert.ok(await inPane(), 'the focus is not lost');
  assert.match(await text(), /Not everything could be undone/);

  step('an open note is not sent, and closing it makes it usable again');
  const openNote = path => page.evaluate(async path => { const { workspace, vault } = window.app; await workspace.getLeaf('tab').openFile(vault.getFileByPath(path)); }, path);
  const closeNotes = () => page.evaluate(() => { const { workspace } = window.app; workspace.detachLeavesOfType('markdown'); workspace.setActiveLeaf(workspace.getLeavesOfType('crosscheck-agents')[0]); });
  const back = () => page.evaluate(() => { const { workspace } = window.app; workspace.setActiveLeaf(workspace.getLeavesOfType('crosscheck-agents')[0], { focus: true }); });
  await place(`task:${agent.id}`);
  await pane('[data-field="task"]').fill('Tidy the harbor notes.');
  for (const note of [FLEET, PLAN]) await choose(note);
  await openNote(FLEET);
  await back();
  await until('it says so', async () => /Not sent: Harbor\/Fleet\.md\. Close the note/.test(await text()));
  await shot('open-note');
  await closeNotes();
  await until('it is sent again', async () => { const t = await text(); return /It may change .*Harbor\/Fleet\.md/.test(t) && !/Not sent/.test(t); });

  step('the list of notes follows the vault, and the task, the ticks and the focus stay');
  const change = (how, from, to) => page.evaluate(async ([how, from, to]) => {
    const { vault } = window.app;
    if (how === 'create') await vault.create(from, 'New');
    else await vault[how](vault.getFileByPath(from), to);
  }, [how, from, to]);
  const held = () => page.evaluate(() => document.activeElement.closest('[data-chosen]')?.dataset.chosen ?? document.activeElement.dataset.note ?? document.activeElement.dataset.field ?? document.activeElement.className);
  const kept = async () => { assert.equal(await pane('[data-field="task"]').inputValue(), 'Tidy the harbor notes.'); assert.equal(await selected(PLAN).isVisible(), true); };
  await selected(PLAN).focus();
  await change('create', 'Harbor/Extra.md');
  await choice('Harbor/Extra.md').waitFor();
  assert.equal(await held(), PLAN);
  await change('rename', FLEET, 'Harbor/Boats.md');
  await choice('Harbor/Boats.md').waitFor();
  assert.equal(await choice(FLEET).count(), 0);
  assert.equal(await selected('Harbor/Boats.md').isVisible(), false, 'another name is not chosen by itself');
  assert.match(await text(), /Not sent: Harbor\/Fleet\.md/);
  assert.equal(await held(), PLAN);
  await kept();
  await shot('renamed-note');
  // Run pressed at once, before the list was drawn again: nothing starts, and the list is still right.
  const runs = (await engine('get')).runs.length;
  await page.evaluate(async ([from, to]) => {
    const { vault } = window.app;
    await vault.rename(vault.getFileByPath(from), to);
    [...document.querySelectorAll('.crosscheck-pane [data-run]')].find(b => b.offsetParent).click();
  }, ['Harbor/Boats.md', FLEET]);
  await choice('Harbor/Boats.md').waitFor({ state: 'detached', timeout: 3000 });
  assert.equal(await choice('Harbor/Boats.md').count(), 0);
  assert.equal((await engine('get')).runs.length, runs);
  await choice('Harbor/Extra.md').focus();
  await change('delete', 'Harbor/Extra.md');
  await until('it is gone', async () => await choice('Harbor/Extra.md').count() === 0);
  assert.ok(await inPane(), 'the focus is not lost with its note');
  assert.equal(await selected(FLEET).isVisible(), true);
  await until('all of it is sent again', async () => !/Not sent/.test(await text()));
  await kept();

  step('an update leaves typing, the selection and the focus alone');
  const draft = { name: 'Reader', job: 'Second agent', instructions: '', model: '', enabled: true, folders: [{ path: 'Notes', edit: false, create: false }] };
  const steady = async (field, value, update) => {
    await pane(`[data-field="${field}"]`).fill(value);
    await page.evaluate(field => { const e = document.querySelector(`.crosscheck-pane:not([style*="none"]) [data-field="${field}"]`); e.setSelectionRange(2, 5); }, field);
    assert.ok((await update()).ok);
    assert.deepEqual(await page.evaluate(() => { const e = document.activeElement; return [e.dataset.field, e.value, e.selectionStart, e.selectionEnd]; }), [field, value, 2, 5]);
  };
  await steady('task', 'Tidy the harbor notes now.', () => engine('saveAgent', draft));
  const reader = (await engine('get')).agents.find(a => a.name === 'Reader');
  await holdModels();
  await press('copy');
  assert.equal(await pane('[data-field="name"]').inputValue(), 'Editor copy');
  await steady('name', 'Harbor editor', () => engine('saveAgent', { ...draft, job: 'Third job' }, reader.id));

  step('a copied agent can be saved with a typed model before the list arrives');
  assert.equal(await model().inputValue(), 'stand-in-small');
  await model().selectOption({ label: 'Another model…' });
  await model().fill('stand-in-custom');
  await press('save');
  const twin = (await engine('get')).agents.find(a => a.name === 'Harbor editor');
  assert.equal(twin.model, 'stand-in-custom');
  assert.deepEqual([twin.job, twin.folders], [agent.job, agent.folders]);
  await page.evaluate(() => window.releaseModels());

  step('a missing model stays chosen, and a late list leaves the text being typed alone');
  await holdModels();
  await press('edit');
  assert.equal(await model().inputValue(), 'stand-in-custom');
  await model().selectOption({ label: 'Another model…' });
  await keys.type('stand-in-other');
  await page.evaluate(() => window.releaseModels());
  assert.equal(await model().inputValue(), 'stand-in-other');
  await keys.press('Enter');
  await model().locator('option[value="stand-in-small"]').waitFor({ state: 'attached' });
  assert.equal(await model().inputValue(), 'stand-in-other');
  await press('cancel');
  await press('edit');
  await model().locator('option[value="stand-in-small"]').waitFor({ state: 'attached' });
  assert.equal(await model().inputValue(), 'stand-in-custom');
  await model().scrollIntoViewIfNeeded();
  await shot('model');
  await model().selectOption('');
  await press('save');
  assert.equal((await engine('get')).agents.find(a => a.id === twin.id).model, '');
  await press('remove');
  await page.locator('.modal:visible').getByRole('button', { name: 'Remove' }).click();
  await until('it is gone', async () => !(await engine('get')).agents.some(a => a.id === twin.id));
  await until('the focus is back in the tab', inPane);

  step('a change that cannot be saved stays in the form, and nothing is removed');
  const own = path.join(box, 'state/crosscheck', readdirSync(path.join(box, 'state/crosscheck'))[0]);
  await place(`task:${reader.id}`);
  await press('edit');
  await pane('[data-field="job"]').fill('Not saved');
  chmodSync(own, 0o500);
  try {
    await press('save');
    await until('the form says why', async () => (await pane('[role="alert"]').innerText()).trim() !== '');
    assert.equal(await pane('[data-field="job"]').inputValue(), 'Not saved');
    assert.equal((await engine('get')).agents.find(a => a.id === reader.id).job, 'Third job');
    await shot('not-saved');
    await press('cancel');
    await press('remove');
    await page.locator('.modal:visible').getByRole('button', { name: 'Remove' }).click();
    await until('the question says why', async () => /could not|cannot|can't/i.test(await page.locator('.modal:visible').innerText()));
    assert.ok((await engine('get')).agents.some(a => a.id === reader.id));
    await page.locator('.modal:visible').getByRole('button', { name: 'Cancel' }).click();
  } finally { chmodSync(own, 0o700); }

  step('a move, a deletion and hidden characters wait, and each says what it is');
  tool({ operations: [
    { kind: 'move', file: 'Fleet.md', folder: 'Harbor', name: 'Boats.md' },
    { kind: 'append', file: 'Kayak rental plan.md', text: '- Price\u200b list' },
    { kind: 'create', folder: 'Harbor', name: 'Season opening.md', text: 'Never written' },
  ] });
  await place(`task:${agent.id}`);
  await wait(400);
  await launch();
  await ran();
  await review();
  await until('the result shows', () => card(1).isVisible());
  const gone = fleet.replace(/\n$/, '').split('\n');
  assert.match(await latest().locator('[data-pending="0"]').innerText(), /^Wants to move\s+Harbor\/Fleet\.md to Harbor\/Boats\.md/);
  assert.deepEqual(await lines(0), [...gone.map(l => `+${l}`), ...gone.map(l => `-${l}`)], 'the new place and the old one');
  assert.match(await card(1).innerText(), /Price\s*U\+200B\s* list/);
  assert.match(await card(2).innerText(), /Skipped[\s\S]*already exists/);
  await noOverflow();
  await shot('move');

  step('a refused approval says why and can be repeated');
  await openNote(FLEET);
  await back();
  await card(0).locator('[data-action="approve"]').click();
  await until('it says why', async () => /Close the note in every tab/.test(await text()));
  assert.equal(o.read(FLEET), fleet);
  await closeNotes();
  await card(0).locator('[data-action="approve"]').click();
  await until('it moved', async () => await card(0).getAttribute('data-state') === 'applied');
  assert.equal(o.read('Harbor/Boats.md'), fleet);
  assert.equal(existsSync(path.join(vault, FLEET)), false);

  step('undoing the run says what is canceled, and Cancel does nothing');
  await press('undo-run');
  assert.match(await page.locator('.modal:visible').innerText(), /1 change that still waits for you will be canceled/);
  await page.locator('.modal:visible').getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'undo-run');
  assert.equal(await card(1).getAttribute('data-state'), 'held');

  step('after the agent changed, what waits can only be left out');
  const moved = 'run:' + (await engine('get')).runs[0].id;
  await place(`task:${agent.id}`);
  await press('edit');
  assert.equal(await pane('input[type="checkbox"]:not([data-field="whole-vault"])').isChecked(), true);
  await pane('[data-field="job"]').fill('Keep the harbor notes up to date');
  await press('save');
  await place(moved);
  await review();
  assert.match(await text(), /changed after this run, so what still waits can only be left out/);
  assert.equal(await pane('[data-action="approve"]').count(), 0);
  await shot('no-approval');
  await card(1).locator('[data-action="leave-out"]').click();
  await until('it is left out', async () => await card(1).getAttribute('data-state') === 'left-out');
  await expand(0);
  await card(0).locator('[data-action="undo"]').click();
  if (await page.locator('.modal:visible').count()) await page.locator('.modal:visible').getByRole('button', { name: 'Undo' }).click();
  await until('the move is undone', async () => await card(0).getAttribute('data-state') === 'undone');
  assert.equal(o.read(FLEET), fleet);
  assert.equal(existsSync(path.join(vault, 'Harbor/Boats.md')), false);

  step('a run that was cut off says so and is not sent again');
  tool({ gate, operations: [{ kind: 'append', file: 'Fleet.md', text: '- Never.' }] });
  await place(`task:${agent.id}`);
  await wait(400);
  // The task that worked before is gone from the box.
  assert.equal(await pane('[data-field="task"]').inputValue(), '');
  await pane('[data-field="task"]').fill('Add one more boat.');
  await wait(900);
  const count = asked().length;
  await launch();
  await until('it started', () => asked().length === count + 1);
  assert.deepEqual(o.errors, []);
  await o.close({ kill: true, keep: true });
  writeFileSync(gate, '');
  o = await open({ env, vault, dark: look === 'dark' });
  ({ page } = o); keys = page.keyboard;
  await command('open-agents');
  await page.locator('[data-place^="run:"]').first().click();
  assert.match(await text(), /Cut off[\s\S]*Your task may or may not have been sent\. Nothing was sent again\. No notes were changed\./);
  assert.equal(await pane('[data-action="stop"]:visible').count(), 0);
  assert.equal(asked().length, count + 1);
  await shot('cut-off');
  await overview();
  assert.match(await page.locator('.crosscheck-desk-list').innerText(), /Keep the harbor notes up to date[\s\S]*Reader/, 'the teammates are as they were left');

  step('Save uses only this tab’s form, including its model, folders and access');
  const otherTab = () => page.evaluate(async () => {
    const { workspace } = window.app;
    window.firstAgentTab = workspace.activeLeaf;
    window.secondAgentTab = workspace.getLeaf('tab');
    await window.secondAgentTab.setViewState({ type: 'crosscheck-agents', active: true });
  });
  const switchTab = second => page.evaluate(second => {
    window.app.workspace.setActiveLeaf(second ? window.secondAgentTab : window.firstAgentTab, { focus: true });
  }, second);
  const closeOther = () => page.evaluate(() => {
    window.secondAgentTab.detach();
    window.app.workspace.setActiveLeaf(window.firstAgentTab, { focus: true });
  });
  const openAgent = id => place('task:' + id);
  const instructions = () => pane('.crosscheck-agent-form [data-field="instructions"]');
  const level = folder => pane(`[data-folder="${folder}"] select`);
  const savedReader = async () => (await engine('get')).agents.find(a => a.id === reader.id);
  const beforeTabs = await savedReader();
  await openAgent(reader.id);
  await press('edit');
  await otherTab();
  await openAgent(reader.id);
  await press('edit');
  await switchTab(false);
  await instructions().fill('Keep the original dates.');
  await switchTab(true);
  await pane('[data-field="name"]').fill('Other reader');
  await pane('[data-field="job"]').fill('Read the plans');
  await instructions().fill('Group the notes by topic.');
  await pane('input[type="checkbox"]:not([data-field="whole-vault"])').uncheck();
  const tabModel = () => pane('[data-field="model"]');
  if (await pane('select[data-field="model"]').count()) await tabModel().selectOption('stand-in-large');
  else await tabModel().fill('stand-in-large');
  await level('Notes').selectOption('create');
  await press('add-folder');
  await page.locator('.prompt-input').fill('Harbor');
  await keys.press('Enter');
  await level('Harbor').selectOption('edit');
  await shot('other-form');
  await switchTab(false);
  assert.equal(await instructions().inputValue(), 'Keep the original dates.');
  assert.equal(await level('Notes').inputValue(), 'read');
  assert.equal(await level('Harbor').count(), 0);
  assert.equal(await tabModel().inputValue(), '');
  await shot('saving-form');
  await press('save');
  assert.deepEqual(await savedReader(), { ...beforeTabs, version: beforeTabs.version + 1, instructions: 'Keep the original dates.' });

  step('saving in one tab leaves the other draft intact through navigation and a closed tab');
  await switchTab(true);
  await openAgent(reader.id);
  await press('edit');
  assert.equal(await instructions().inputValue(), 'Group the notes by topic.');
  await closeOther();
  await otherTab();
  await openAgent(reader.id);
  await press('edit');
  assert.equal(await instructions().inputValue(), 'Keep the original dates.');
  await press('open-older');
  assert.equal(await instructions().inputValue(), 'Group the notes by topic.');
  assert.equal(await tabModel().inputValue(), 'stand-in-large');
  assert.equal(await level('Notes').inputValue(), 'create');
  assert.equal(await level('Harbor').inputValue(), 'edit');
  assert.equal(await pane('[data-field="name"]').inputValue(), 'Other reader');
  assert.equal(await pane('[data-field="job"]').inputValue(), 'Read the plans');
  assert.equal(await pane('input[type="checkbox"]:not([data-field="whole-vault"])').isChecked(), false);
  await press('cancel');
  await closeOther();

  step('an open form cannot restore folder rights removed in another tab without a warning');
  const full = { ...beforeTabs, folders: [{ path: 'Notes', edit: true, create: true }, { path: 'Harbor', edit: true, create: false }] };
  const revoke = async () => {
    await pane('[data-folder="Harbor"] button').click();
    await level('Notes').selectOption('read');
    await press('save');
  };
  const stale = () => pane('[data-stale]:visible');
  const startForms = async () => {
    assert.ok((await engine('saveAgent', full, reader.id)).ok);
    await openAgent(reader.id);
    await press('edit');
    await otherTab();
    await openAgent(reader.id);
    await press('edit');
    await instructions().fill('Do not lose this wording.');
    assert.equal(await stale().count(), 0);
  };
  await startForms();
  await switchTab(false);
  await revoke();
  await switchTab(true);
  assert.match(await stale().innerText(), /changed in another tab/);
  assert.equal(await instructions().inputValue(), 'Do not lose this wording.');
  const restricted = await savedReader();
  await press('save');
  assert.deepEqual(await savedReader(), restricted);
  const conflict = () => pane('[role="alert"]').innerText();
  assert.match(await conflict(), /Harbor: from no access to read and edit/);
  assert.match(await conflict(), /Notes: from read only to read, edit and make new notes/);
  await noOverflow();
  await shot('stale');
  await press('load-saved');
  assert.equal(await stale().count(), 0);
  assert.equal(await level('Harbor').count(), 0);
  assert.equal(await level('Notes').inputValue(), 'read');
  assert.equal(await instructions().inputValue(), restricted.instructions);
  await press('cancel');
  await closeOther();

  step('Change shows the saved access first when an older draft was closed before the newer save');
  await startForms();
  await closeOther();
  await revoke();
  await press('edit');
  assert.equal(await level('Harbor').count(), 0);
  assert.equal(await level('Notes').inputValue(), 'read');
  assert.equal(await stale().count(), 0);
  assert.match(await text(), /older draft was left in a closed tab/);
  await shot('older');
  await press('open-older');
  assert.equal(await instructions().inputValue(), 'Do not lose this wording.');
  assert.equal(await level('Harbor').inputValue(), 'edit');
  assert.equal(await stale().count(), 1);
  await press('save');
  assert.deepEqual((await savedReader()).folders, beforeTabs.folders);
  assert.match(await conflict(), /Harbor: from no access to read and edit/);

  step('Save anyway is for the version shown, not one saved since the warning');
  assert.ok((await engine('saveAgent', { ...beforeTabs, enabled: false }, reader.id)).ok);
  await press('save-anyway');
  assert.equal((await savedReader()).enabled, false);
  assert.match(await conflict(), /turn the teammate on/);
  await press('save-anyway');
  assert.deepEqual((await savedReader()).folders, full.folders);
  assert.equal((await savedReader()).instructions, 'Do not lose this wording.');

  step('a current draft reopens normally, but even an on/off change needs a warning');
  await otherTab();
  await openAgent(reader.id);
  await press('edit');
  await instructions().fill('A current draft.');
  await closeOther();
  await press('edit');
  assert.equal(await instructions().inputValue(), 'A current draft.');
  assert.equal(await pane('[data-action="open-older"]').count(), 0);
  assert.equal(await stale().count(), 0);
  assert.ok((await engine('saveAgent', { ...await savedReader(), enabled: false }, reader.id)).ok);
  assert.equal(await stale().count(), 1);
  await press('save');
  assert.equal((await savedReader()).enabled, false);
  assert.match(await conflict(), /turn the teammate on/);
  await press('cancel');

  step('a model-only save warns the other tab, where listed and typed choices still work');
  await press('edit');
  await otherTab();
  await openAgent(reader.id);
  await press('edit');
  assert.equal(await stale().count(), 0);
  await switchTab(false);
  await model().selectOption('stand-in-large');
  await press('save');
  await switchTab(true);
  assert.equal(await stale().count(), 1);
  assert.equal(await model().inputValue(), '');
  await model().selectOption('stand-in-small');
  assert.equal(await model().inputValue(), 'stand-in-small');
  await press('save');
  assert.equal((await savedReader()).model, 'stand-in-large');
  await model().selectOption({ label: 'Another model…' });
  await model().fill('stand-in-lagoon');
  assert.equal(await stale().count(), 1);
  await press('save');
  assert.equal((await savedReader()).model, 'stand-in-large');
  assert.equal(await model().inputValue(), 'stand-in-lagoon');
  await shot('model-conflict');
  await press('save-anyway');
  assert.equal((await savedReader()).model, 'stand-in-lagoon');
  await closeOther();
  const narrowRun = 'run:' + (await engine('get')).runs[2].id;

  step('Run sends only this tab’s task and notes, with the exact text hidden or open');
  tool({ operations: [] });
  await openAgent(agent.id);
  await otherTab();
  await openAgent(agent.id);
  const outgoing = [];
  for (const show of [false, true]) {
    await switchTab(false);
    await openAgent(agent.id);
    await pane('[data-field="task"]').fill('Check the fleet.');
    await choose(PLAN, false);
    await choose(FLEET);
    await switchTab(true);
    await pane('[data-field="task"]').fill('Check the plan.');
    await choose(FLEET, false);
    await choose(PLAN);
    await switchTab(false);
    await openAgent(agent.id);
    await wait(400);
    if (show !== await pane('.crosscheck-exact-text').isVisible()) await press('show-text');
    assert.equal(await pane('[data-field="task"]').inputValue(), 'Check the fleet.');
    assert.equal(await pane('.crosscheck-exact-text').isVisible(), show);
    await shot(show ? 'two-tasks-open' : 'two-tasks-closed');
    const preview = await pane('.crosscheck-exact-text').inputValue();
    const fleetTick = await selected(FLEET).isVisible(), planTick = await selected(PLAN).isVisible();
    const start = asked().length;
    await launch();
    await until('the stand-in got a task', () => asked().length === start + 1);
    await ran();
    const { prompt } = asked()[start];
    assert.equal(prompt, preview);
    outgoing.push({ show, fleetTick, planTick, task: prompt.split('Task from the user:\n').at(-1),
      fleet: prompt.includes('name="Fleet.md"'), plan: prompt.includes('name="Kayak rental plan.md"') });
  }
  assert.deepEqual(outgoing, [false, true].map(show => ({ show, fleetTick: true, planTick: false, task: 'Check the fleet.', fleet: true, plan: false })));
  await closeOther();
  await otherTab();
  await openAgent(agent.id);
  assert.equal(await pane('[data-field="task"]').inputValue(), 'Check the plan.');
  assert.equal(await selected(PLAN).isVisible(), true);
  assert.equal(await selected(FLEET).isVisible(), false);
  await closeOther();
  await place(narrowRun);

  step('a narrow tab shows one thing at a time');
  await page.evaluate(() => { const l = window.app.workspace.getLeavesOfType('crosscheck-agents')[0]; l.view.containerEl.style.width = '380px'; });
  await wait(300);
  await noOverflow();
  await shot('narrow');
  await overview();
  assert.equal(await page.locator('.crosscheck-desk-list').isVisible(), true);
  assert.equal(await page.locator('.crosscheck-desk-main').isVisible(), false);
  await shot('narrow-list');
  await page.locator('[data-action="new-agent"]').click();
  await press('cancel');
  assert.ok(await page.evaluate(() => !!document.activeElement.closest('.crosscheck-desk-list')), 'the focus is in the list that shows');

  await page.evaluate(() => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = ''; });
  await doubleClicks();
  step('turning it off hides it all and says so');
  await engine('turnOn', false);
  assert.match(await page.locator('.crosscheck-start:visible').innerText(), /pilot, and turned off/);
  assert.deepEqual(o.errors, []);
  console.log('passed');
} catch (error) { console.log(o.errors); await shot('failed').catch(() => {}); throw error; } finally { await o.close(); rmSync(box, { recursive: true, force: true }); }

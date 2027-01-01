// Real agent pages and a temporary vault. The only program that receives a task is the fixture.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait, readThrough } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const dir = mkdtempSync(path.join(tmpdir(), 'changed-replies-'));
const script = path.join(dir, 'script.json'), log = path.join(dir, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: dir };
const o = await open({ env, dark: theme === 'dark', size: '1540x1250' }), { page } = o;
page.setDefaultTimeout(8000);
const desk = page.locator('.crosscheck-desk:visible');
const action = name => desk.locator((name === 'run' ? '[data-run]' : '[data-action="' + name + '"]') + ':visible').first();
const main = page.locator('.crosscheck-desk:visible :is(.crosscheck-desk-main, .crosscheck-team):visible');
const task = main.locator('[data-field="task"]:visible'), preview = main.locator('.crosscheck-exact-text');
const start = action('run'), sent = main.locator('.crosscheck-sent');
/** The preview without its block markers, whose random letters and digits can hold the number looked for. */
const said = async () => (await preview.inputValue()).replace(/earlier-[0-9a-f]{12}/g, 'earlier');
const row = id => main.locator('[data-earlier="' + id + '"]');
const out = id => main.locator('[data-omitted="' + id + '"]');
const restore = id => out(id).locator('[data-action="restore-earlier"]');
const chosen = name => main.locator('[data-chosen="Harbor/' + name + '.md"]');
const runs = () => page.evaluate(() => window.agents.get().runs);
const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
const answer = (reply, operations = []) => writeFileSync(script, JSON.stringify({ operations, reply }));
const until = async test => {
  for (let i = 0; i < 140; i++) { if (await test()) return; await wait(50); }
  throw Error('Timed out: ' + test);
};
const sizes = [[900, 860], [300, 580], [300, 300]];
const size = async ([width, height]) => {
  assert.deepEqual(await desk.evaluate((el, [w, h]) => {
    window.desk.containerEl.style.width = w + 'px';
    el.style.height = h + 'px';
    return [el.offsetWidth, el.clientHeight];
  }, [width, height]), [width, height]);
};
const shot = async label => {
  assert.ok(await desk.evaluate(d => d.scrollWidth <= d.clientWidth + 1), 'No horizontal scroll: ' + label);
  await desk.screenshot({ path: path.join(root, 'artifacts', 'changed-replies-' + label + '-' + theme + '.png') });
};
async function choose(...names) {
  await action('add-notes').click();
  for (const name of names) await main.locator('[data-note="Harbor/' + name + '.md"]').click();
  await action('add-notes').click();
}
async function done(count) {
  await until(async () => {
    const history = await runs();
    return history.length === count && !['working', 'changing'].includes(history[0].state);
  });
  return (await runs())[0];
}

async function seed(task, notes, earlier, reply, operations = []) {
  const count = (await runs()).length + 1;
  answer(reply, operations);
  const result = await page.evaluate(args => {
    const agents = window.agents;
    const plan = agents.prepare({ agent: agents.get().agents[0].id, ...args });
    return plan.ok ? agents.run(plan.value) : plan;
  }, { task, notes, earlier });
  assert.ok(result.ok, result.message);
  const run = await done(count);
  assert.equal(run.reply, reply);
  return run.id;
}

async function reached(words) {
  const seen = await preview.evaluate(el => {
    const r = el.getBoundingClientRect(), d = el.closest('.crosscheck-desk').getBoundingClientRect();
    const top = el.closest('.crosscheck-agent-thread').querySelector('.crosscheck-thread-top').getBoundingClientRect().bottom;
    return { selected: el.value.slice(el.selectionStart, el.selectionEnd), at: el.selectionStart, focused: el === el.ownerDocument.activeElement,
      offset: el.scrollTop, space: Math.min(r.bottom, d.bottom) - Math.max(r.top, top), visible: r.top >= top - 1 };
  });
  assert.equal(seen.focused, true);
  assert.ok(seen.offset > 0 && seen.space > 80 && seen.visible, JSON.stringify(seen));
  assert.equal(seen.selected, words);
  assert.equal(seen.at, (await preview.inputValue()).lastIndexOf(words));
  // A jump to one message does not show the rest, so Run may still wait for it.
  assert.match((await start.innerText()).trim(), /^(Run Guide|Check the text)$/);
}

async function pressRun(detail) {
  const point = await start.evaluate(el => {
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (!el.contains(document.elementFromPoint(x, y))) throw Error('Did not hit Run');
    return { x, y };
  });
  await page.mouse.move(point.x, point.y);
  await page.mouse.down({ clickCount: detail });
  await page.mouse.up({ clickCount: detail });
}

try {
  console.log('Obsidian', o.version, theme);
  await page.evaluate(async ([id, file]) => {
    const { vault, plugins, workspace } = window.app, store = plugins.plugins[id].store;
    store.setProvider('codex', { file });
    const agents = window.agents = store.agents;
    agents.turnOn(true);
    for (const name of ['Map', 'Dock', 'Tides']) await vault.create('Harbor/' + name + '.md', name + ' code 482.\n');
    const made = agents.saveAgent({ name: 'Guide', job: 'Plan trips', instructions: '', enabled: true, model: '',
      folders: [{ path: 'Harbor', edit: true, create: false }] });
    if (!made.ok) throw Error(made.message);
    const tab = workspace.getLeaf('tab');
    await tab.setViewState({ type: 'crosscheck-agents', active: true });
    window.desk = tab.view;
    tab.view.go({ kind: 'task', id: made.value });
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();
  await size(sizes[0]);
  await task.fill('Remove the old fleet list.');
  await choose('Fleet', 'Dock', 'Tides');
  answer('Old fleet code 482.', [{ kind: 'delete', file: 'Fleet.md' }]);
  await readThrough(start);
  assert.equal(calls().length, 0);
  await start.click();
  const deletion = await done(1);
  assert.equal(deletion.changes[0].state, 'held');
  assert.equal(await chosen('Fleet').count(), 1);
  await action('review').click();
  await action('approve').click();
  await until(async () => (await runs())[0].changes[0].state === 'applied');
  await task.fill('What else should we check?');
  await until(async () => !await chosen('Fleet').count());
  assert.equal(await chosen('Dock').count(), 1);
  assert.equal(await chosen('Tides').count(), 1);
  assert.equal(existsSync(path.join(o.vault, 'Harbor/Fleet.md')), false);
  const trash = sent.getByText(/1 earlier message left out: .*Fleet.md was moved to the trash. Its reply can quote words from it./);
  await trash.waitFor();
  assert.equal(await sent.locator('[data-action="restore-earlier"]').count(), 0);
  assert.equal(await sent.locator('details[open]').count(), 0);
  for (const dims of sizes) {
    await size(dims);
    await trash.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await shot('trash-' + dims.join('x'));
  }
  assert.ok(!(await preview.inputValue()).includes('Old fleet code 482.'));
  assert.equal(calls().length, 1);
  await page.evaluate(() => window.app.vault.delete(window.app.vault.getAbstractFileByPath('Harbor/Dock.md')));
  await chosen('Dock').locator('.crosscheck-skipped').waitFor();
  assert.match(await chosen('Dock').innerText(), /Not sent: Harbor\/Dock.md/);
  assert.equal(await chosen('Tides').count(), 1);
  console.log('Only an applied trash decision clears a chosen note.');
  await chosen('Dock').locator('button').click();
  await chosen('Tides').locator('button').click();
  const quote = 'The original map code is 482. <a>Read</a> [[Map]] ';
  const line = quote + 'x'.repeat(95 - quote.length);
  const direct = line + 'e\u0301 on the map.\nAnother line.';
  const indirect = 'The same number was 482.\nI checked again.', neutral = 'The dock opens at noon.';
  // A matching line in the task cannot be used as the position of the reply.
  const source = await seed('Read the\u200b map.\nReply:\n' + direct + '\n' + 'List the boat names. '.repeat(120),
    ['Harbor/Map.md'], [], direct);
  const later = await seed('Check the prior answer.', [], [source], indirect);
  const unrelated = await seed('What time do we open?', [], [], neutral);
  const edit = text => page.evaluate(value => window.app.vault.modify(window.app.vault.getAbstractFileByPath('Harbor/Map.md'), value), text);
  await task.fill('What did the replies say?');
  await row(later).waitFor();
  const warning = 'Written with the message you left out in view. It can quote it.';
  for (const dims of sizes.slice(0, 2)) {
    await size(dims);
    if (!(await row(source).isVisible())) await action('more-earlier').click();
    const snippet = row(source).locator('.crosscheck-reply-line');
    assert.equal(await snippet.innerText(), 'Reply: ' + line + '…');
    assert.equal(await snippet.locator('*').count(), 0);
    assert.equal(await row(later).locator('.crosscheck-reply-line').innerText(), 'Reply: The same number was 482.');
    assert.equal(await sent.getByText(warning).count(), 0);
    await snippet.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await shot('snippet-' + dims[0]);
    await row(source).locator('[data-action="omit-one"]').click();
    // The engine keeps out everything built on a message that is kept out, and the list says why.
    await sent.getByText(/earlier messages? left out: it draws on a message you keep out/).waitFor();
    assert.equal(await row(later).count(), 0);
    assert.ok(!(await preview.inputValue()).includes(indirect));
    assert.ok(!(await preview.inputValue()).includes(direct));
    await shot('still-in-' + dims[0]);
    await sent.locator('summary').click();
    await sent.locator('[data-option="' + source + '"] button').click();
    await row(later).waitFor();
    assert.equal(await sent.getByText(warning).count(), 0);
    assert.ok((await preview.inputValue()).includes(direct));
    assert.ok((await preview.inputValue()).includes(indirect));
    assert.equal(calls().length, 4);
  }
  console.log('Plain first lines; a reply that used a left-out message goes out with it.');
  await start.click();
  assert.ok((await preview.inputValue()).includes(direct));
  assert.ok((await preview.inputValue()).includes(indirect));
  await edit('No code here.\n');
  await out(source).waitFor();
  await out(later).waitFor();
  assert.equal((await start.innerText()).trim(), 'Check the text');
  assert.equal(await sent.locator('details[open]').count(), 0);
  for (const id of [source, later]) assert.match(await out(id).innerText(), /Map\.md was changed since\. This reply can quote words you removed\./);
  assert.ok((await preview.inputValue()).includes(neutral));
  assert.doesNotMatch(await said(), /482/);
  const count = calls().length;
  assert.equal(count, 4);
  for (const dims of sizes) {
    await size(dims);
    const label = dims.join('x');
    await out(source).evaluate(el => el.scrollIntoView({ block: 'center' }));
    await shot('left-out-' + label);
    await start.click();
    const heading = main.locator('.crosscheck-exact-replies:visible');
    assert.match(await heading.innerText(), /Includes 1 earlier reply/);
    assert.ok(await heading.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + 3, r.top + 6));
    }));
    await action('first-reply').click();
    await reached(neutral);
    await action('show-text').click();
    assert.equal(await preview.isVisible(), false);
    await restore(source).click();
    await reached(direct);
    assert.ok(await start.isDisabled());
    assert.ok(!(await preview.inputValue()).includes(indirect));
    assert.ok((await preview.inputValue()).includes('the[U+200B] map'));
    await shot('added-' + label);
    await pressRun(2);
    await wait(790);
    await pressRun(2);
    await wait(100);
    assert.equal(calls().length, count);
    assert.equal((await runs()).length, count);
    await row(unrelated).locator('[data-action="show-earlier"]').click();
    await reached(neutral);
    await row(source).locator('[data-action="show-earlier"]').click();
    await reached(direct);
    await row(source).locator('[data-action="omit-one"]').click();
    await out(source).waitFor();
    assert.equal((await runs()).find(r => r.id === source).leftOut, false);
    assert.doesNotMatch(await said(), /482/);
    assert.equal(calls().length, count);
    console.log('Changed and dependent replies, explicit jumps, one-task choice, double-click', label);
  }
  await restore(source).click();
  await reached(direct);
  await edit('The map was touched again.\n');
  await out(source).waitFor();
  assert.doesNotMatch(await said(), /482/);
  assert.equal((await start.innerText()).trim(), 'Check the text');
  await restore(later).click();
  await reached(indirect);
  assert.equal(calls().length, count);
  const expected = await preview.inputValue();
  assert.ok(!expected.includes(direct) && expected.includes(indirect));
  answer('Thank you.');
  await readThrough(start);
  await start.click();
  await done(count + 1);
  assert.equal(calls().length, count + 1);
  assert.equal(calls().at(-1).prompt, expected);
  await task.fill('A new question.');
  await out(later).waitFor();
  assert.doesNotMatch(await said(), /482/);
  console.log('Further edits cancel consent; deliberate Run sends exactly the checked reply once.');

  // Changed contents and loss of the original file or folder are different. The latter has no override.
  const summary = sent.locator('.crosscheck-history > .crosscheck-skipped');
  const expectBlocked = async (pattern, label) => {
    await summary.filter({ hasText: pattern }).waitFor();
    assert.equal(await summary.count(), 1);
    assert.match(await summary.innerText(), /earlier messages left out:/);
    assert.equal(await sent.locator('[data-action="restore-earlier"]').count(), 0);
    assert.equal(await sent.locator('details[open]').count(), 0);
    assert.doesNotMatch(await said(), /482/);
    await summary.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await shot(label);
  };
  await size(sizes[1]);
  await page.evaluate(() => window.app.vault.rename(window.app.vault.getAbstractFileByPath('Harbor/Map.md'), 'Harbor/Route.md'));
  await expectBlocked(/Map\.md was moved or deleted/, 'moved');
  await page.evaluate(async () => { await window.app.vault.create('Harbor/Map.md', 'A different file.\n'); });
  await expectBlocked(/Map\.md is not the same file/, 'replaced');
  await page.evaluate(async () => {
    await window.app.vault.createFolder('Rentals');
    const agent = window.agents.get().agents[0];
    const saved = window.agents.saveAgent({ ...agent, folders: [{ path: 'Rentals', edit: false, create: false }] }, agent.id);
    if (!saved.ok) throw Error(saved.message);
  });
  await expectBlocked(/no longer read Harbor/, 'permission');
  assert.equal(calls().length, count + 1);
  console.log('Moved, replaced and no longer allowed notes stay out with a visible reason.');

  // The agent itself takes a line away, with approval. The reply to an earlier message still has it.
  const rates = 'Rentals/Rates.md', full = 'One day costs 40.\nThe old price was 731.\nA vest is included.\n', short = full.replace('The old price was 731.\n', '');
  const old = 'The old price was 731, says the note.';
  await page.evaluate(async ([file, text]) => {
    await window.app.vault.create(file, text);
    const agent = window.agents.get().agents[0];
    const saved = window.agents.saveAgent({ ...agent, folders: [{ path: 'Rentals', edit: true, create: false }] }, agent.id);
    if (!saved.ok) throw Error(saved.message);
  }, [rates, full]);
  const quoting = await seed('What did it cost?', [rates], [], old);
  const remover = await seed('Remove the old price.', [rates], [], 'One line less.', [{ kind: 'replace', file: 'Rates.md', text: short }]);
  assert.equal((await runs())[0].state, 'needs-you');
  await size(sizes[0]);
  await task.fill('What does a day cost?');
  await row(quoting).waitFor();
  assert.ok((await preview.inputValue()).includes(old));
  const act = name => page.evaluate(async ([id, what]) => {
    const { agents } = window, { version } = agents.get().runs.find(r => r.id === id);
    const done = what === 'approve' ? await agents.approve(id, version, 0) : await agents.undo(id, version, { trash: true });
    if (!done.ok) throw Error(done.message);
  }, [remover, name]);
  await act('approve');
  await out(quoting).waitFor();
  assert.match(await out(quoting).innerText(), /The teammate removed or replaced lines in Rentals\/Rates\.md\. This reply can quote them\./);
  assert.doesNotMatch(await preview.inputValue(), /731/);
  for (const dims of sizes) {
    await size(dims);
    await out(quoting).evaluate(el => el.scrollIntoView({ block: 'center' }));
    await shot('approved-' + dims.join('x'));
  }
  await restore(quoting).click();
  await row(quoting).waitFor();
  assert.ok((await preview.inputValue()).includes(old));
  await row(quoting).locator('[data-action="omit-one"]').click();
  await out(quoting).waitFor();
  assert.doesNotMatch(await preview.inputValue(), /731/);
  await act('undo');
  await row(quoting).waitFor();
  assert.ok((await preview.inputValue()).includes(old));
  console.log('An approved removal takes the earlier reply out, with its reason and Add back. Undo brings it in again.');

  // Written outside Obsidian, and asked before the open tab can catch up.
  const outside = await page.evaluate(async ([file, text, id]) => {
    const { vault, workspace } = window.app, { agents } = window, leaf = workspace.getLeaf('tab');
    await leaf.openFile(vault.getFileByPath(file));
    const agent = agents.get().agents[0].id, before = agents.latest(agent).includes(id);
    require('fs').writeFileSync(vault.adapter.getFullPath(file), text);
    return { before, tab: leaf.view.getViewData(), after: agents.latest(agent).includes(id) };
  }, [rates, short, quoting]);
  assert.deepEqual(outside, { before: true, tab: full, after: false });
  console.log('A line deleted outside Obsidian counts while the open tab still shows it.');
  assert.deepEqual(o.errors, []);
} catch (error) {
  await o.shot('changed-replies-failure-' + theme).catch(() => {});
  console.error(o.errors, await desk.allInnerTexts().then(text => text.join('').slice(-1600)).catch(() => 'Window unavailable'));
  throw error;
} finally { await o.close(); rmSync(dir, { recursive: true, force: true }); }

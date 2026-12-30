// Linux, xvfb: node test/page/hand-edits.mjs. Real Obsidian, disposable notes and a stand-in tool.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { manifest, open, root } from '../obsidian/harness.mjs';

const box = mkdtempSync(join(tmpdir(), 'crosscheck-board-'));
const script = join(box, 'script.json'), log = join(box, 'log');
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log } });
const { page } = o;
const shot = name => o.shot('page-' + o.version + '-' + name);
page.setDefaultTimeout(12000);
const visible = selector => page.locator('.workspace-leaf.mod-active ' + selector + ':visible');
const call = (method, ...args) => page.evaluate(([id, method, args]) => {
  const { store } = app.plugins.plugins[id];
  return store[method](...args, ...method === 'send' ? [store.recipient(args[0])] : []);
}, [manifest.id, method, args]);
async function good(method, ...args) {
  const result = await call(method, ...args);
  assert.ok(result.ok, result.message);
  return result.value;
}
const show = async path => {
  await page.evaluate(async path => {
    const leaf = app.workspace.getLeaf('tab');
    await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true });
    app.workspace.setActiveLeaf(leaf, { focus: true });
  }, path);
  await visible('.crosscheck-belief').waitFor();
};
const change = (path, update) => page.evaluate(([path, text]) =>
  app.vault.modify(app.vault.getFileByPath(path), text), [path, update(o.read(path))]);
const create = (title, edit) => good('createPage', { title, goal: 'Plan it.' }).then(async path => {
  await change(path, edit);
  await show(path);
  return path;
});
async function ask(path, response = { mode: 'none' }) {
  writeFileSync(script, JSON.stringify(response));
  const input = { path, provider: 'codex', model: '', question: 'What should the shop do?' };
  const { text } = await good('preview', input);
  const id = await good('send', { ...input, packet: text });
  await visible('[data-turn="' + id + '"][data-state="answered"]').waitFor();
  const sent = JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1)).prompt;
  assert.equal(sent, text);
  return sent;
}

try {
  console.log('Obsidian', o.version);
  await call('setProvider', 'codex', { file: join(root, 'test/fixtures/fake-tool.mjs') });
  await call('setSettings', { provider: 'codex' });
  await page.evaluate(() => app.vault.create('Boats.md', 'The fleet').then(() => {}));
  const paths = String.raw`\\server\share and ^file\.md$`;
  const words = '%%budget is 9000%% <!-- private price --> [site](https://example.com/?price=400) [[Boats|other words]] ![[picture.png]] ' + paths;
  const goal = 'Plan for April.\n'.repeat(8) + words;
  const file = await create('Shop planning', text => text.replace('Plan it.', goal)
    .replace('## Decided', '## Decided\n- Rent a van ' + words + ' ^d1'));
  await visible('.crosscheck-more').click();
  await visible('.crosscheck-goal.is-open').waitFor();
  const sent = await ask(file, { mode: 'none', reply: 'See [[Boats]] for details.' });
  assert.ok(sent.includes(goal) && sent.includes('Rent a van ' + words));
  for (const target of ['.crosscheck-goal', '.crosscheck-item-text']) {
    const board = visible(target);
    const drawn = await board.innerText();
    for (const part of ['%%budget is 9000%%', '<!-- private price -->', 'site', 'https://example.com/?price=400', '[[Boats|other words]]']) {
      assert.ok(drawn.includes(part), part + ' missing from ' + drawn);
    }
    assert.equal(await board.locator('a.internal-link').innerText(), '[[Boats|other words]]');
    assert.ok(drawn.includes('![[picture.png]]'));
    assert.ok(drawn.includes(paths));
    assert.equal(await board.locator('img').count(), 0);
  }
  assert.ok((await visible('.crosscheck-reply').innerText()).includes('[[Boats]]'));
  assert.equal(await visible('.crosscheck-reply').locator('a').count(), 0);
  await shot('visible-words');
  await visible('.crosscheck-goal a.internal-link').click();
  await page.waitForFunction(() => app.workspace.getActiveFile()?.path === 'Boats.md');
  console.log('Board and actual tool input include comments and destinations; answer links remain plain.');

  const special = '[[Boats|fleet]]\n\n[terms](https://example.com/[[details]])\n\n~~~[[label]]\n[[code]]\n~~~';
  await create('Literal brackets', text => text.replace('Plan it.', special));
  const goalEl = visible('.crosscheck-goal');
  assert.equal(await goalEl.locator('a[href]').getAttribute('href'), 'https://example.com/[[details]]');
  assert.equal(await goalEl.locator('.crosscheck-code-name').innerText(), '[[label]]');
  assert.equal(await goalEl.locator('pre a').count(), 0);
  await shot('brackets');

  const markers = '2026. Start construction\n007. Oak\n007. Elm\n250. Spruce\n250. Cedar\n1) Ash\n1. Pine\n   + [ ] Water\n   * [x] Feed\n- Check';
  const trees = await create('Tree list', text => text.replace('Plan it.', markers)
    .replace('## Decided', '## Decided\n- Standard size\n  ~~~js\n  words\n  ~~~'));
  await visible('.crosscheck-more').click();
  assert.ok((await ask(trees)).includes(markers));
  assert.ok(o.read(trees).includes('- Standard size ^d1\n  ~~~js\n  words\n  ~~~'));
  const drawn = goalEl.locator('.crosscheck-marker');
  assert.deepEqual(await drawn.allInnerTexts(), ['2026.', '007.', '007.', '250.', '250.', '1)', '1.', '+', '*', '-']);
  assert.ok(await drawn.evaluateAll(nodes => nodes.every(el =>
    el.getBoundingClientRect().left >= el.closest('.crosscheck-goal').getBoundingClientRect().left &&
    el.scrollWidth <= el.clientWidth)));
  assert.match(await goalEl.innerText(), /\[ \] Water[\s\S]*\[x\] Feed/);
  await shot('list-markers');

  const item = '- Rent a van ^d1';
  const extra = '  only if under 400\n  - include tax';
  const manual = await create('Extra lines', text => text.replace('## Decided', '## Decided\n' + item + '\n' + extra)
    .replace('## Open', '## Open\n  - skipped bullet\nplain paragraph')
    .replace('## Next', '## Next\n- Visit ^n1 but only in May'));
  const line = (path, value) => o.read(path).split('\n').indexOf(value) + 1;
  const a = line(manual, '  only if under 400'), b = line(manual, '  - skipped bullet'), c = line(manual, '- Visit ^n1 but only in May');
  const banner = visible('.crosscheck-banner');
  const warning = await banner.innerText();
  assert.ok(warning.includes('Crosscheck does not read these lines: ' + a + '–' + (a + 1) + ', ' + b + '–' + (b + 1) + '.'));
  assert.ok(warning.includes('line ' + c + '.'));
  assert.doesNotMatch(warning, /cannot be read/);
  const packet = await ask(manual, { mode: 'decide' });
  assert.doesNotMatch(packet, /under 400|include tax|skipped bullet|plain paragraph/);
  assert.match(packet, /Visit \^n1 but only in May/);
  await visible('[data-proposal="p1"] [data-action="accept"]').click();
  await visible('[data-proposal="p1"][data-state="accepted"]').waitFor();
  assert.ok(o.read(manual).includes(item + '\n' + extra));
  assert.ok(o.read(manual).includes('- Visit ^n1 but only in May\n'));
  await shot('hand-warnings');
  console.log('Ignored conditions, nested bullets, paragraphs and misplaced IDs are reported. Asking and accepting still work.');

  const renamed = await create('Heading changed', text => text.replace('## Decided', '## Decisions\n' + item));
  const n = line(renamed, '## Decisions');
  assert.ok((await banner.innerText()).includes('Missing heading: ## Decided.'));
  assert.ok((await banner.innerText()).includes('lines: ' + n + '–' + (n + 1)));
  assert.doesNotMatch(await ask(renamed), /Rent a van/);
  await shot('renamed-heading');
  console.log('Renamed heading and skipped item are visible in the warning.');

  const partial = await create('Partial repair', text => text.replace('## Open', '## Questions\nUnknown line'));
  const openButton = banner.getByRole('button', { name: 'Open note' });
  await openButton.focus();
  await change(partial, text => text.replace('## Questions', '## Open'));
  await banner.getByText('Missing heading:', { exact: false }).waitFor({ state: 'hidden' });
  assert.ok(await openButton.evaluate(el => el.ownerDocument.activeElement === el));
  await shot('partial-repair');

  for (const action of ['deleted', 'struck']) {
    const target = await create('Decision ' + action, text => text.replace('## Decided', '## Decided\n' + item));
    await ask(target, { mode: 'challenge', target: 'd1' });
    const row = visible('[data-proposal="p1"]'), count = visible('.crosscheck-way-in');
    await row.locator('[data-action="keep"]').waitFor();
    assert.match(await count.innerText(), /Settle 1 challenge/);
    const original = '## Decided\n' + item;
    const changes = ['^D1', '^d1 if available', '^d 1'].map(id => original.replace('^d1', id));
    if (action === 'deleted') changes.push('## Decisions\n' + item, '## Decided\n  ' + item, original.replace(' ^d1', '\n\n  ^d1'));
    for (const changed of changes) {
      await change(target, text => text.replace(original, changed));
      await row.getByText('Check the Decided heading', { exact: false }).waitFor();
      assert.equal(await row.locator('[data-action]').count(), 0);
      await shot('repair-ids');
      await change(target, text => text.replace(changed, original));
      await row.locator('[data-action="keep"]').waitFor();
    }
    await change(target, text => text.replace(item, action === 'deleted' ? '' : '- ~~Rent a van~~ ^d1'));
    const dismiss = row.locator('[data-action="dismiss"]');
    await dismiss.waitFor();
    assert.equal(await row.locator('[data-action="keep"], [data-action="reopen"]').count(), 0);
    await row.focus();
    await page.keyboard.press('k');
    await page.keyboard.press('o');
    assert.equal(await row.locator('.crosscheck-error:visible').count(), 0);
    assert.match(await count.innerText(), /Settle 1 challenge/);
    await shot('dismiss-' + action);
    await dismiss.click();
    await count.waitFor({ state: 'hidden' });
    assert.match(await row.innerText(), /Closed/);
    assert.ok(o.read(target).includes('Challenge, kept'));
    assert.doesNotMatch(o.read(target), /Challenge, dismissed/);
    await page.evaluate(() => app.workspace.activeLeaf.detach());
    await show(target);
    assert.match(await row.innerText(), /Closed/);
    assert.doesNotMatch(await row.innerText(), /Kept/);
    assert.equal(await count.count(), 0);
    await shot('dismissed-' + action);
    console.log('Challenge cleared after decision ' + action + '; K/O inert and Closed persists.');
  }
  await page.evaluate(() => window.resizeTo(880, 660));
  const options = Array.from({ length: 230 }, (_, i) => '- Option ' + i + ' ^d' + (i + 1) + '\n  after signing');
  await create('Many conditions', text => text.replace('## Decided', '## Decided\n' + options.join('\n')));
  assert.ok(await banner.evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight > 0));
  assert.ok(await visible('.crosscheck-scroll').evaluate(el => el.clientHeight > 100));
  await shot('many-conditions');
  assert.deepEqual(o.errors, []);
} finally {
  await o.close();
  rmSync(box, { recursive: true, force: true });
}

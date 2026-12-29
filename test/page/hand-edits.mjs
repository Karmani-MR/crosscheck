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
const call = (method, ...args) => page.evaluate(([id, method, args]) =>
  app.plugins.plugins[id].store[method](...args), [manifest.id, method, args]);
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
  const words = '%%budget is 9000%% <!-- private price --> [site](https://example.com/?price=400) [[Boats|other words]] ![[picture.png]]';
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

  for (const action of ['deleted', 'struck']) {
    const target = await create('Decision ' + action, text => text.replace('## Decided', '## Decided\n' + item));
    await ask(target, { mode: 'challenge', target: 'd1' });
    const row = visible('[data-proposal="p1"]'), count = visible('.crosscheck-way-in');
    await row.locator('[data-action="keep"]').waitFor();
    assert.match(await count.innerText(), /Settle 1 challenge/);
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
  assert.deepEqual(o.errors, []);
} finally {
  await o.close();
  rmSync(box, { recursive: true, force: true });
}

// Starting an agent from a role, in real Obsidian. No AI is asked.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-roles-'));
const o = await open({ env: { XDG_STATE_HOME: box }, dark: theme === 'dark', size: '1540x1790', review: false }), { page } = o;
const desk = page.locator('.crosscheck-desk');
const field = name => desk.locator(`[data-field="${name}"]:visible`);
const labelled = name => desk.getByLabel(name, { exact: true });
const starter = name => desk.locator('[data-action="starter"]:visible', { hasText: name });
const shot = async (name, widths = [900, 300]) => {
  mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  for (const width of widths) {
    await page.evaluate(w => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = w + 'px'; }, width);
    await wait(150);
    await page.mouse.move(1, 1);
    await desk.screenshot({ path: path.join(root, 'artifacts', `${name}-${width}-${theme}.png`) });
    assert.deepEqual(await desk.evaluate(el => [...el.querySelectorAll('*')].filter(e => e.checkVisibility() && e.clientWidth && e.scrollWidth > e.clientWidth + 3 && !e.closest('textarea, select, input, .crosscheck-live') && getComputedStyle(e).overflowX === 'visible').map(e => [e.className, e.scrollWidth, e.clientWidth])), [], `${name} at ${width} is too wide`);
  }
};

try {
  console.log('Obsidian', o.version, theme);
  await page.evaluate(async () => { await window.app.vault.createFolder('Guide'); });
  await page.evaluate(id => window.app.plugins.plugins[id].store.agents.turnOn(true), manifest.id);
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  await desk.waitFor();
  await desk.locator('[data-action="new-agent"]:visible').first().click();

  // Name, role and the starters come first. The drafting help is one line until it is asked for.
  const help = desk.locator('details[data-help]:visible');
  assert.equal(await help.getAttribute('open'), null);
  assert.equal(await field('wish').count(), 0);
  assert.ok(await labelled('Name').evaluate(el => el === el.doc.activeElement), 'Name has the focus');
  await shot('roles-closed');
  await help.locator('> summary').focus();
  await page.keyboard.press('Enter');
  await field('wish').waitFor();
  // Choosing a starter redraws the form and leaves the help open, with what was typed in it.
  await field('wish').fill('Look after the guide');
  await starter('Editor').click();
  await wait(200);
  assert.equal(await field('wish').inputValue(), 'Look after the guide');
  assert.equal(await help.getAttribute('open'), '');
  await shot('roles-help');
  await field('wish').fill('');
  await help.locator('> summary').click();
  await field('name').fill('');
  await field('job').fill('');
  await field('ask').evaluate(el => { el.value = ''; el.dispatchEvent(new Event('input')); el.closest('details').querySelector('[data-field="instructions"]').value = ''; el.closest('details').querySelector('[data-field="instructions"]').dispatchEvent(new Event('input')); });

  // What was typed stays. A starter fills the rest, from the keyboard too.
  await labelled('Name').fill('Guide keeper');
  await starter('Reviewer').focus();
  await page.keyboard.press('Enter');
  await wait(200);
  assert.equal(await labelled('Name').inputValue(), 'Guide keeper');
  assert.equal(await labelled('Role').inputValue(), 'Check notes for mistakes and gaps');
  assert.equal(await field('ask').inputValue(), 'Any note would change.');
  assert.ok(await starter('Reviewer').evaluate(el => el === el.doc.activeElement), 'focus was lost');
  // Another starter replaces only what a starter wrote.
  await field('ask').fill('A booking would change.');
  await starter('Planner').click();
  await wait(200);
  assert.equal(await labelled('Role').inputValue(), 'Turn notes into next steps');
  assert.equal(await field('ask').inputValue(), 'A booking would change.');
  assert.equal(await labelled('Name').inputValue(), 'Guide keeper');
  assert.equal((await page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().agents.length, manifest.id)), 0, 'a starter saved something');
  await shot('roles-new');

  await desk.locator('[data-some] > summary').click();
  await desk.locator('[data-action="add-folder"]:visible').click();
  await page.locator('.suggestion-item', { hasText: 'Guide' }).first().click();
  await desk.locator('[data-action="save"]:visible').click();
  await wait(300);
  const [saved] = await page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().agents, manifest.id);
  assert.equal(saved.ask, 'A booking would change.');
  assert.equal(saved.job, 'Turn notes into next steps');
  console.log('agent-roles ok');
} catch (error) {
  await page.screenshot({ path: '/tmp/roles-fail.png' });
  console.log(await desk.innerText());
  throw error;
} finally {
  await o.close();
}

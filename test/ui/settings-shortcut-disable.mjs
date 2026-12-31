// Real Obsidian, synthetic providers, real saved exclusions. Run with [light].
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';

const dark = !process.argv.includes('light');
const o = await open({ entry: 'test/ui/notes-plugin.ts', dark });
try {
  const { page } = o;
  const saved = () => readFileSync(path.join(o.vault, '../private/notes.json'), 'utf8');
  assert.ok(await page.evaluate(() => app.plugins.plugins.crosscheck.notes.choose({ scope: 'whole', excluded: ['Private'] }).ok));
  const before = saved();
  assert.deepEqual(JSON.parse(before).excluded, ['Private']);
  const unchanged = () => assert.equal(saved(), before);
  const settled = async () => { unchanged(); await wait(1000); unchanged(); };
  const exclusions = () => page.evaluate(() => app.plugins.plugins.crosscheck.notes.rules.choice.excluded);
  let s = await o.openSettings();
  const field = () => s.locator('[data-key="exclude"] input');
  const focusedDraft = async () => {
    assert.equal(await field().inputValue(), 'Priv');
    assert.ok(await field().evaluate(el => el.ownerDocument.activeElement === el));
    unchanged();
  };
  await field().click();
  await s.keyboard.type('Priv');
  await focusedDraft();

  // In both tested layouts the field receives Ctrl+P; Settings does not open
  // the palette. Check delivery, not just the absence of a saved change.
  const pressed = await field().evaluateHandle(el => {
    const result = { received: false };
    const observe = event => {
      if (event.key !== 'p') return;
      el.removeEventListener('keydown', observe);
      result.received = event.isTrusted && event.ctrlKey && event.target === el;
    };
    el.addEventListener('keydown', observe);
    return result;
  });
  await s.keyboard.press('Control+p');
  await settled();
  assert.ok((await pressed.jsonValue()).received);
  await pressed.dispose();
  await focusedDraft();
  for (const p of new Set([s, page])) assert.equal(await p.locator('.prompt-input:visible').count(), 0);
  await o.closeSettings();
  assert.ok(s.isClosed() || !await field().isVisible());
  unchanged();

  // Positive control: the same shortcut really opens the palette outside Settings.
  const prompt = page.locator('.prompt-input');
  await page.keyboard.press('Control+p');
  unchanged();
  await prompt.waitFor({ timeout: 5000 });
  await settled();
  await page.keyboard.press('Escape');
  await prompt.waitFor({ state: 'hidden', timeout: 5000 });
  s = await o.openSettings();
  assert.equal(await field().inputValue(), 'Priv');
  assert.deepEqual(await exclusions(), ['Private']);
  await settled();
  console.log('PASS', o.version, 'Ctrl+P in field, palette outside Settings, reopen with unsaved draft');

  await field().click();
  await focusedDraft();
  const loaded = () => page.evaluate(() => !!app.plugins.plugins.crosscheck);
  assert.ok(await loaded());
  await page.evaluate(async () => { await app.plugins.disablePlugin('crosscheck'); });
  unchanged();
  assert.equal(await loaded(), false);
  await field().waitFor({ state: 'detached', timeout: 5000 });
  await settled();
  await page.evaluate(async () => { await app.plugins.enablePlugin('crosscheck'); });
  unchanged();
  assert.ok(await loaded());
  await settled();
  await o.closeSettings();
  s = await o.openSettings();
  await field().waitFor({ state: 'attached' });
  assert.deepEqual(await exclusions(), ['Private']);
  await settled();
  assert.deepEqual(o.errors, []);
  console.log('PASS', o.version, 'disable while focused, re-enable, reopen without saving draft');
} finally { await o.close(); }

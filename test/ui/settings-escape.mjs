// Escape closes the old modal. In a separate settings window it focuses the row.
// Neither is an instruction to save an unfinished exclusion.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';

const dark = !process.argv.includes('light');
const o = await open({ entry: 'test/ui/notes-plugin.ts', dark });
try {
  let s = await o.openSettings();
  const modal = s === o.page;
  const field = () => s.locator('[data-key="exclude"] input');
  const saved = () => readFileSync(path.join(o.vault, '../private/notes.json'), 'utf8');
  await o.page.evaluate(() => app.plugins.plugins.crosscheck.notes.rules.choose({ scope: 'whole', excluded: ['Private'] }));
  const before = saved();
  assert.deepEqual(JSON.parse(before).excluded, ['Private']);
  await field().click();
  await s.keyboard.type('Priv');
  assert.ok(await field().evaluate(el => el.ownerDocument.activeElement === el));
  assert.equal(saved(), before);
  await s.keyboard.press('Escape');
  assert.equal(saved(), before);
  await wait(1000);
  assert.equal(saved(), before);
  if (modal) assert.equal(await field().isVisible(), false);
  else {
    assert.ok(await field().evaluate(el => el.closest('.setting-item') === el.ownerDocument.activeElement));
    assert.equal(await field().inputValue(), 'Priv');
    await o.closeSettings();
  }
  s = await o.openSettings();
  assert.equal(await field().inputValue(), 'Priv');
  assert.equal(saved(), before);
  await field().click();
  await field().evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })));
  assert.equal(saved(), before);
  await s.keyboard.press('Enter');
  assert.deepEqual(JSON.parse(saved()).excluded, ['Private', 'Priv']);
  await field().fill('Trips');
  await s.keyboard.press('Tab');
  await wait(300);
  assert.deepEqual(JSON.parse(saved()).excluded, ['Private', 'Priv', 'Trips']);
  assert.deepEqual(o.errors, []);
  console.log('PASS', o.version, dark ? 'dark' : 'light', modal ? 'modal closed' : 'row focused', 'draft retained, composing Enter ignored, Enter and Tab saved');
} finally { await o.close(); }

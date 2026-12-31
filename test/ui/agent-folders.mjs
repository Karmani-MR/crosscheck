// Run the form against the built gate in a fresh demo vault. No model or user vault.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'agent-folder-picker-'));
const o = await open({ env: { XDG_STATE_HOME: box } });
const { page } = o;
const pane = selector => page.locator('.crosscheck-pane:visible ' + selector);
const add = pane('[data-action="add-folder"]');
try {
  const keycap = '1\ufe0f\u20e3 Inbox';
  await page.evaluate(async ([id, folder]) => {
    const app = window.app;
    await app.vault.createFolder('AGENTS.md');
    await app.vault.createFolder(folder);
    const result = app.plugins.plugins[id].store.agents.turnOn(true);
    if (!result.ok) throw new Error(result.message);
    app.commands.executeCommandById('crosscheck:open-agents');
  }, [manifest.id, keycap]);
  await o.allowNotes();
  await pane('[data-action="new-agent"]').click();
  // The folders one by one are folded under the whole-vault tick.
  await pane('details[data-some] summary').click();
  await add.click();
  await page.locator('.prompt-input').fill('AGENTS.md');
  await page.locator('.suggestion-note').filter({ hasText: /Unavailable:.*reserved/i }).first().waitFor();
  await page.keyboard.press('Enter');
  await pane('[role="alert"]').filter({ hasText: /Cannot add AGENTS\.md.*reserved/i }).waitFor();
  assert.equal(await pane('[data-folder]').count(), 0);
  await add.click();
  await page.locator('.prompt-input').fill('Inbox');
  await page.keyboard.press('Enter');
  assert.equal(await pane('[data-folder="' + keycap + '"] select').inputValue(), 'read');
  // Picking a folder while the whole vault is ticked takes the tick away.
  await pane('[data-field="whole-vault"]').check();
  await pane('details[data-some] summary').click();
  await add.click();
  await page.locator('.prompt-input').fill('Inbox');
  await page.keyboard.press('Enter');
  await pane('[data-folder="."]').waitFor({ state: 'detached' });
  assert.equal(await pane('[data-field="whole-vault"]').isChecked(), false);
  assert.equal(await pane('[data-folder]').count(), 1);
  assert.deepEqual(o.errors, []);
  console.log('Obsidian', o.version, 'explains a refused folder, does not add it, and adds a keycap folder as read only.');
} finally {
  await o.close();
  rmSync(box, { recursive: true, force: true });
}

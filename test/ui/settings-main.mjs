import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const box = mkdtempSync(path.join(tmpdir(), 'settings-main-'));
const o = await open({ env: { XDG_STATE_HOME: box, HOME: box, PATH: '/usr/bin:/bin' } });
const { page } = o;
page.setDefaultTimeout(8000);
const permission = () => page.evaluate(() => app.plugins.plugins.crosscheck.store.notes.permission('codex'));
try {
  assert.equal(await permission(), 'off');
  await page.evaluate(async () => {
    const { workspace } = app, store = app.plugins.plugins.crosscheck.store;
    const made = await store.newChat();
    if (!made.ok) throw new Error('Chat fixture failed');
    const leaf = workspace.getLeaf('tab');
    await leaf.setViewState({ type: 'crosscheck-page', state: {path: made.value}, active: true });
    workspace.setActiveLeaf(leaf, {focus:true});
  });
  const cc = name => page.locator('.workspace-leaf.mod-active [data-cc="' + name + '"]:visible').first();
  await cc('provider').selectOption('codex');
  await cc('question').fill('What is the kayak rental weather policy?');
  const state = async expected => {
    for (let i=0; i<50; i++) {
      const text = await cc('context').innerText();
      if (expected.test(text)) { console.log('Matched', expected); return; }
      await wait(200);
    }
    assert.match(await cc('context').innerText(), expected);
  };
  await state(/None are used until you choose/);
  let s = await o.openSettings();
  await s.locator('[data-key="scope"] select:not([aria-hidden])').selectOption('whole');
  await o.closeSettings();
  await state(/Codex may not get any yet/);
  for (const on of [true,false]) {
    s = await o.openSettings();
    await s.locator('[data-key="ai:codex"] .checkbox-container').click();
    await o.closeSettings();
    assert.equal(await permission(),on ? 'on':'off');
    await state(on ? /Weather policy|Kayak rental plan/ : /Codex may not get any yet/);
  }
  assert.deepEqual(o.errors,[]);
  console.log('PASS: real main, default deny, grant, revoke; no Send', o.version);
} finally { await o.close(); }

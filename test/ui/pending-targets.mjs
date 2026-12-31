// Real Settings, a synthetic provider store and the real private rules file.
// No provider is contacted. Reopen with the provider present before rules.load.
import assert from 'node:assert/strict';
import { chmodSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { open } from '../obsidian/harness.mjs';

const entry = 'test/ui/notes-plugin.ts', original = 'https://example.invalid/v1';
for (const mode of ['unchanged', 'address', 'blocked', 'model back', 'mixed', 'stale', 'removed']) {
  let o = await open({ entry }), s;
  const vault = o.vault, folder = path.join(vault, '../private');
  const disk = () => JSON.parse(readFileSync(path.join(folder, 'notes.json'), 'utf8'));
  const row = () => s.locator('[data-key="ai:own-demo"]');
  const summary = () => s.locator('[data-cc="pending-permissions"]');
  const retry = () => s.locator('[data-cc="notes-retry"]');
  const mixed = mode === 'mixed', positive = mode === 'unchanged';
  const seed = async () => {
    assert.ok(await o.page.evaluate(async url => {
      const { fake } = app.plugins.plugins.crosscheck;
      return (await fake.saveOwn({ kind: 'online', name: 'Demo', url, key: { env: 'UNUSED' } }, 'one', 'own-demo')).ok;
    }, original));
  };
  const show = async () => {
    assert.equal(await o.page.evaluate(() => app.plugins.plugins.crosscheck.fake.providers.filter(it => it.id === 'own-demo').length), 1);
    s = await o.openSettings();
    await row().waitFor();
  };
  const edit = async (url, model) => {
    const provider = s.locator('.crosscheck-provider[data-provider="own-demo"]');
    await provider.getByRole('button', { name: 'Edit', exact: true }).click();
    await s.locator('[data-own="url"]').fill(url);
    await s.locator('[data-own="model"]').fill(model);
    await s.getByRole('button', { name: 'Save', exact: true }).click();
    await s.locator('[data-own="url"]').waitFor({ state: 'detached' });
    await row().waitFor();
  };
  const check = async (pending, demo, locked = false) => {
    const state = await o.page.evaluate(() => {
      const { notes, fake } = app.plugins.plugins.crosscheck;
      return [notes.rules.allowed('own-demo'), notes.rules.allowed('codex'), notes.rules.bounds().whole,
        fake.calls.some(([name]) => ['send', 'testProvider', 'checkProvider'].includes(name))];
    });
    assert.deepEqual(state, [!pending && demo, !pending && mixed, !pending && (demo || mixed), false]);
    assert.equal(await row().getAttribute('data-permission'), locked ? 'never' : demo ? 'on' : 'off');
    assert.equal(await s.locator('[data-key="ai:codex"]').getAttribute('data-permission'), mixed ? 'on' : 'off');
    if (pending) {
      const text = await summary().innerText();
      assert.equal(text.includes('Demo'), demo);
      assert.equal(text.includes('Codex'), mixed);
    }
    assert.deepEqual(Object.keys(disk().ais), mixed ? ['codex'] : !pending && demo ? ['own-demo'] : []);
    assert.deepEqual(disk().excluded, ['Private']);
    assert.deepEqual(o.errors, []);
  };
  try {
    await o.page.evaluate(mixed => {
      const { rules } = app.plugins.plugins.crosscheck.notes;
      rules.choose({ scope: 'whole', excluded: ['Private'] });
      if (mixed) rules.allow('codex', true);
    }, mixed);
    await seed();
    await show();
    assert.equal(await row().getAttribute('data-permission'), 'off');
    chmodSync(folder, 0o500);
    try { await row().locator('.checkbox-container').click(); await summary().waitFor(); }
    finally { chmodSync(folder, 0o700); }
    await check(true, true);
    if (mode === 'removed') {
      assert.ok(await o.page.evaluate(() => app.plugins.plugins.crosscheck.fake.removeOwn('own-demo').ok));
      await row().waitFor({ state: 'detached' });
      assert.doesNotMatch(await summary().innerText(), /Demo/);
      await seed(); // Deliberately recycle the same synthetic ID before retry.
      await row().waitFor();
    } else if (mode === 'stale') {
      // Change the snapshot without notifying Settings, then press the old button.
      await o.page.evaluate(() => {
        window.app.plugins.plugins.crosscheck.fake.providers.find(p => p.id === 'own-demo').model = 'two';
      });
      await retry().click();
      await retry().waitFor();
    } else if (!positive) {
      await edit(mode === 'address' ? 'https://other.invalid/v1' : original, mode === 'address' ? 'one' : mode === 'model back' ? 'two' : 'openrouter/auto');
    }
    await check(true, positive, mode === 'blocked' || mixed);
    if (mode === 'model back') { await edit(original, 'one'); await check(true, false); }
    if (mixed) {
      assert.ok(await o.page.evaluate(() => app.plugins.plugins.crosscheck.notes.choose({ leftOut: true }).ok));
      assert.equal(disk().leftOut, true);
      await check(true, false, true);
    }
    await retry().click();
    await summary().waitFor({ state: 'detached' });
    await check(false, positive, mode === 'blocked' || mixed);
    if (!positive) await edit(original, 'one');
    await check(false, positive);
    await o.closeSettings();
    await o.close({ keep: true });
    o = await open({ entry, vault, env: { CROSSCHECK_TEST_DEMO: '1' } });
    await show();
    await check(false, positive);
    console.log('PASS', o.version, mode, 'including restart');
  } finally { await o.close(); }
}

// Simulate another window editing local preferences without notifying the
// cached provider view. Only the synthetic vault's storage is involved.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open, root } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'cc-defaults-live-'));
const vault = path.join(box, 'Demo'), dir = path.join(vault, '.obsidian/plugins/crosscheck');
cpSync(path.join(root, 'test/obsidian/vault'), vault, { recursive: true });
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'data.json'), JSON.stringify({ folder: 'Crosscheck' }));
const o = await open({ vault, env: { XDG_STATE_HOME: box, HOME: box, PATH: '/usr/bin:/bin' } });
try {
  const { page } = o;
  for (const [id, model] of [['codex', 'gpt-5.5'], ['claude', 'sonnet']]) {
    for (const change of [{ file: '/synthetic/hidden' }, { model }, { model: 'openrouter/auto' }]) {
      const result = await page.evaluate(([id, change]) => {
        const { notes } = app.plugins.plugins.crosscheck.store;
        const key = 'crosscheck-provider-' + id, before = app.loadLocalStorage(key);
        const shown = notes.wholeVaultOffer();
        try {
          app.saveLocalStorage(key, { ...before, ...change });
          const fresh = notes.wholeVaultOffer(), result = notes.enableWholeVault(shown);
          return [!!shown, !!fresh, result.ok, result.message?.includes('hidden'), notes.get().choice.scope];
        } finally { app.saveLocalStorage(key, before); }
      }, [id, change]);
      assert.deepEqual(result, [true, false, false, false, '']);
    }
  }
  const result = await page.evaluate(() => {
    const { notes } = app.plugins.plugins.crosscheck.store;
    const setup = notes.enableWholeVault(notes.wholeVaultOffer());
    return [setup.ok, notes.permission('codex'), notes.permission('claude')];
  });
  assert.deepEqual(result, [true, 'on', 'on']);
  for (const [id, model] of [['codex', 'gpt-5.5'], ['claude', 'sonnet']]) {
    const result = await page.evaluate(async ([id, model]) => {
      const { notes } = app.plugins.plugins.crosscheck.store;
      const key = 'crosscheck-provider-' + id, before = app.loadLocalStorage(key);
      const who = { kind: 'chat', ai: id, model }, path = 'Notes/Weather policy.md';
      await notes.shared.finder.ready();
      const opened = await notes.open(who, path);
      if (!opened) throw new Error('Allowed alternate model did not open the synthetic note');
      const packed = await notes.pack(who, [{ path, print: opened.print, text: opened.text }]);
      if (!packed.ok) throw new Error('Reviewed note did not pack for a permitted alternate model');
      const watch = notes.shared.watch(who), folders = [{ folder: 'Notes' }];
      try {
        // As in LiveStore.send, savePrefs runs ahead of the provider snapshot.
        app.saveLocalStorage(key, { ...before, model });
        const allowed = [notes.permission(id), !packed.still(), !watch(folders)];
        app.saveLocalStorage(key, { ...before, model, file: '/synthetic/hidden' });
        const blocked = [!!packed.still(), !!watch(folders), notes.permission(id) !== 'on'];
        return [allowed, blocked];
      } finally { app.saveLocalStorage(key, before); }
    }, [id, model]);
    assert.deepEqual(result, [['on', true, true], [true, true, true]]);
  }
  assert.deepEqual(o.errors, []);
  console.log('PASS', o.version, 'stale program and model settings, permitted alternate models, live program mismatch');
} finally { await o.close(); }

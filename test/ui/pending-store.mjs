// Real store and rules, Settings closed, no tools configured or invoked.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'pending-store-'));
const env = { HOME: box, XDG_STATE_HOME: box, PATH: '/usr/bin:/bin' };
let o = await open({ env });
try {
  await o.page.evaluate(() => {
    const { notes } = app.plugins.plugins.crosscheck.store;
    if (!notes.choose({ scope: 'whole', excluded: ['Private'] }).ok || !notes.allow('codex', true).ok) throw new Error('setup');
  });
  const file = readdirSync(box, { recursive: true }).find(name => path.basename(name) === 'notes.json');
  const folder = path.dirname(path.join(box, file));
  chmodSync(folder, 0o500);
  try { assert.equal(await o.page.evaluate(() => app.plugins.plugins.crosscheck.store.notes.allow('claude', true).ok), false); }
  finally { chmodSync(folder, 0o700); }
  const checks = await o.page.evaluate(() => {
    const store = app.plugins.plugins.crosscheck.store, notes = store.notes;
    if (!notes.choose({ leftOut: true }).ok) throw new Error('ordinary write');
    const pending = () => notes.get().pendingAis.slice().sort();
    const ai = store.provider('codex'), { file = '', model = '' } = store.prefs(ai);
    store.savePrefs(ai, { file, model, typed: ['metadata'], listed: ['metadata'], answeredAt: Date.now() });
    const same = pending();
    store.savePrefs(ai, { model: 'other' });
    store.savePrefs(ai, { model });
    const changed = pending();
    if (!notes.allow('codex', true).ok) throw new Error('reselect');
    const selected = pending();
    store.savePrefs(ai, { file: '/synthetic/other' });
    store.savePrefs(ai, { file });
    return [same, changed, selected, pending(), notes.permission('claude'), notes.permission('codex')];
  });
  assert.deepEqual(checks, [['claude', 'codex'], ['claude'], ['claude', 'codex'], ['claude'], 'off', 'off']);
  assert.deepEqual(o.errors, []);
  const vault = o.vault;
  await o.close({ keep: true });
  o = await open({ vault, env });
  assert.deepEqual(await o.page.evaluate(() => {
    const { notes } = app.plugins.plugins.crosscheck.store;
    const pending = notes.get().pendingAis;
    return [pending, notes.permission('claude'), notes.saveAgain(pending).ok, notes.permission('claude'), notes.permission('codex')];
  }), [['claude'], 'off', true, 'on', 'off']);
  assert.deepEqual(o.errors, []);
  console.log('PASS', o.version, 'closed panel, metadata/no-op, same-turn model and file round trips, explicit reselection, restart');
} finally { await o.close(); }

// The production store. Online services are synthetic, with no key and no check or send.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'provider-revocation-'));
const env = { HOME: box, XDG_STATE_HOME: box, PATH: '/usr/bin:/bin' };
let o = await open({ env }), id;
const restart = async () => {
  const vault = o.vault;
  assert.deepEqual(o.errors, []);
  await o.close({ keep: true });
  o = await open({ env, vault });
};
const edit = (model = 'one', other = false) => o.page.evaluate(([model, other, id]) =>
  app.plugins.plugins.crosscheck.store.saveOwn({ kind: 'online', name: 'Demo', key: { env: 'UNUSED' },
    url: other ? 'https://other.invalid/v1' : 'https://example.invalid/v1' }, model, id), [model, other, id]);
const grant = () => o.page.evaluate(id => app.plugins.plugins.crosscheck.store.notes.allow(id, true).ok, id);
const state = () => o.page.evaluate(id => {
  const { notes } = app.plugins.plugins.crosscheck.store;
  return [notes.permission(id), notes.choices.allowed(id), notes.permission('codex'), notes.get().choice.excluded];
}, id);
try {
  const created = await edit();
  assert.ok(created.ok, created.message);
  id = created.value;
  assert.ok(await o.page.evaluate(() => {
    const { notes } = app.plugins.plugins.crosscheck.store;
    return notes.choose({ scope: 'whole', excluded: ['Private'] }).ok && notes.allow('codex', true).ok;
  }));
  const file = path.join(box, readdirSync(box, { recursive: true }).find(name => path.basename(name) === 'notes.json'));
  const stored = () => Object.keys(JSON.parse(readFileSync(file, 'utf8')).ais);
  const off = ['off', false, 'on', ['Private']], on = ['on', true, 'on', ['Private']];
  assert.ok(await grant());
  assert.ok((await edit()).ok);
  assert.ok((await edit('two')).ok);
  assert.deepEqual(await state(), on);
  assert.ok((await edit('two', true)).ok);
  assert.deepEqual(await state(), off);
  assert.deepEqual(stored(), ['codex']);
  assert.ok((await edit()).ok);
  assert.deepEqual(await state(), off);
  await restart();
  assert.deepEqual(await state(), off);
  assert.ok(await grant());
  assert.ok((await edit('openrouter/auto')).ok);
  assert.deepEqual(await state(), ['never', false, 'on', ['Private']]);
  assert.deepEqual(await o.page.evaluate(id => {
    const { notes } = app.plugins.plugins.crosscheck.store;
    return [!!notes.never(id, 'one'), notes.allow(id, true).ok, notes.mayRead('Demo.md', { kind: 'chat', ai: id, model: 'one' }).use];
  }, id), [true, false, 'no']);
  assert.deepEqual(stored(), ['codex']);
  assert.ok((await edit()).ok);
  assert.deepEqual(await state(), off);
  assert.ok(await grant());
  // A previous installation left a blocked model beside an older saved grant.
  await o.page.evaluate(id => app.saveLocalStorage('crosscheck-provider-' + id, { model: 'openrouter/auto' }), id);
  await restart();
  assert.deepEqual(await state(), ['never', false, 'on', ['Private']]);
  assert.deepEqual(stored(), ['codex']);
  assert.ok((await edit()).ok);
  assert.deepEqual(await state(), off);
  assert.ok(await grant());
  chmodSync(path.dirname(file), 0o500);
  try { assert.equal((await edit('one', true)).ok, false); }
  finally { chmodSync(path.dirname(file), 0o700); }
  assert.deepEqual(await state(), ['off', false, 'off', ['Private']]);
  assert.deepEqual(await o.page.evaluate(id => {
    const store = app.plugins.plugins.crosscheck.store;
    return [store.provider(id).setup.url === 'https://example.invalid/v1', store.notes.get().pendingAis];
  }, id), [true, ['codex']]);
  await restart();
  const s = await o.openSettings();
  assert.match(await s.locator('[data-cc="pending-permissions"]').innerText(), /Codex/);
  assert.doesNotMatch(await s.locator('[data-cc="pending-permissions"]').innerText(), /Demo/);
  await s.locator('[data-cc="notes-retry"]').click();
  await s.locator('[data-cc="notes-retry"]').waitFor({ state: 'detached' });
  await o.closeSettings();
  assert.deepEqual(await state(), off);
  assert.ok(await grant());
  assert.ok(await o.page.evaluate(async id => (await app.plugins.plugins.crosscheck.store.removeOwn(id)).ok, id));
  assert.deepEqual(stored(), ['codex']);
  const old = id;
  id = undefined;
  const added = await edit();
  assert.ok(added.ok);
  id = added.value;
  assert.notEqual(id, old);
  await restart();
  assert.deepEqual(await state(), off);
  assert.deepEqual(o.errors, []);
  console.log('PASS', o.version, 'URL restore, model eligibility and override, blocked startup, failed edit, mixed retry, removal and fresh ID restart');
} finally { await o.close(); }

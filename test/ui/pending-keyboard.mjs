// Keyboard and native activation of a pending switch, in production settings.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'pending-keyboard-'));
const o = await open({ env: { HOME: box, XDG_STATE_HOME: box, PATH: '/usr/bin:/bin' } });
try {
  await o.page.evaluate(() => {
    const notes = app.plugins.plugins.crosscheck.store.notes;
    if (!notes.choose({ scope: 'whole', excluded: ['Private'] }).ok || !notes.allow('codex', true).ok) throw new Error('Setup failed');
  });
  const dir = path.dirname(path.join(box, readdirSync(box, { recursive: true }).find(file => path.basename(file) === 'notes.json')));
  chmodSync(dir, 0o500);
  try {
    assert.equal(await o.page.evaluate(() => app.plugins.plugins.crosscheck.store.notes.allow('claude', true).ok), false);
  } finally { chmodSync(dir, 0o700); }
  await o.page.evaluate(() => {
    const n = app.plugins.plugins.crosscheck.store.notes;
    window.changes = [];
    for (const name of ['allow', 'saveAgain']) {
      const run = n[name].bind(n);
      n[name] = (...args) => { window.changes.push([name, ...args]); return run(...args); };
    }
  });
  const s = await o.openSettings();
  const row = s.locator('[data-key="ai:claude"]');
  const control = row.getByRole('switch', { name: 'Claude', exact: true });
  const label = row.locator('.checkbox-container');
  const check = async on => {
    assert.equal(await control.count(), 1);
    assert.equal(await label.evaluate(el => [el, el.querySelector('input')].filter(node => node.tabIndex >= 0).length), 1);
    assert.equal(await control.getAttribute('aria-checked'), String(on));
    assert.equal(await label.evaluate(el => el.classList.contains('is-enabled')), on);
    assert.equal(await label.locator('input').isChecked(), on);
    assert.equal(await s.getByRole('button', { name: 'Save again', exact: true }).isVisible(), true);
    assert.deepEqual(await o.page.evaluate(() => ['codex','claude'].map(id => app.plugins.plugins.crosscheck.store.notes.permission(id))), ['off','off']);
  };
  await check(true);
  const focused = () => control.evaluate(el => el.ownerDocument.activeElement === el);
  await control.focus();
  assert.ok(await focused());
  for (const [out, back] of [['Tab','Shift+Tab'], ['Shift+Tab','Tab']]) {
    await s.keyboard.press(out);
    assert.ok(!await focused(), out + ' must leave the switch');
    await s.keyboard.press(back);
    assert.ok(await focused(), back + ' must return to it');
  }
  let on = true;
  for (const [name, activate] of [
    ['Space', () => s.keyboard.press('Space')],
    ['pointer', () => label.click()],
    ['label', () => label.evaluate(el => el.click())],
    ['native', () => label.locator('input').evaluate(el => el.click())],
  ]) {
    await activate();
    await wait(300);
    on = !on;
    assert.deepEqual(await o.page.evaluate(() => window.changes.splice(0)), [['allow','claude',on]], name);
    await check(on);
    console.log('PASS', o.version, name, 'one change, no retry, no access');
  }
  assert.deepEqual(o.errors, []);
} finally { await o.close(); }

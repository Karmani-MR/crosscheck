// Real Obsidian settings and saved choices. A focus change never approves a second choice.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';

const o = await open({ entry: 'test/ui/notes-plugin.ts', dark: !process.argv.includes('light') });
try {
  const s = await o.openSettings(), modal = s === o.page;
  const row = key => s.locator(`[data-key="${key}"]`);
  const field = row('exclude').locator('input');
  const saved = () => readFileSync(path.join(o.vault, '../private/notes.json'), 'utf8');
  const calls = () => o.page.evaluate(() => app.plugins.plugins.crosscheck.notes.calls);
  const start = async (question = false) => {
    await o.page.evaluate(question => {
      const n = app.plugins.plugins.crosscheck.notes;
      n.rules.choose({ scope: 'whole', excluded: ['Private'] });
      n.ask(question ? [{ entry: 'Private', why: 'gone', now: [], print: 'before' }] : []);
      n.calls = [];
    }, question);
    assert.deepEqual(JSON.parse(saved()).excluded, ['Private']);
  };
  await start();
  const before = saved();
  const kept = async name => {
    await wait(300);
    assert.equal(saved(), before, name);
    assert.deepEqual(await calls(), [], name);
    assert.equal(await field.inputValue(), 'Priv', name);
    assert.match(await row('exclude').innerText(), /not excluded yet/);
    console.log('PASS', o.version, name);
  };
  for (const [name, leave] of [
    ['heading', () => s.locator('[data-cc="notes-settings"] .setting-item-heading').first().click()],
    ['row padding', () => row('exclude').click({ position: { x: 3, y: 3 } })],
    ['no destination', () => field.evaluate(el => el.blur())],
    ['Shift+Tab', () => s.keyboard.press('Shift+Tab')],
  ]) {
    await field.fill('Priv');
    assert.ok(await field.evaluate(el => el.ownerDocument.activeElement === el));
    await leave();
    const focus = await field.evaluate(el => {
      const active = el.ownerDocument.activeElement;
      return { left: active !== el, ownRow: active === el.closest('.setting-item'), key: active.closest('[data-key]')?.dataset.key };
    });
    assert.ok(focus.left, name);
    if (name === 'Shift+Tab') {
      console.log('Shift+Tab destination', focus);
      if (modal) assert.match(focus.key, /^ai:/);
      else assert.ok(focus.ownRow);
    }
    await kept(name);
  }
  const grant = row('ai:codex').getByRole('switch');
  await field.focus();
  await grant.focus();
  await s.keyboard.press('Space');
  await kept('keyboard grant blocked');
  assert.equal(await grant.getAttribute('aria-checked'), 'false');
  assert.deepEqual(JSON.parse(saved()).ais, {});
  await field.press('Enter');
  assert.deepEqual(await calls(), [['choose', { excluded: ['Private', 'Priv'] }]]);
  assert.deepEqual(JSON.parse(saved()).ais, {});
  await field.fill('Trips');
  await s.keyboard.press('Tab');
  await wait(300);
  assert.ok(await row('exclude').getByRole('button', { name: 'Choose…' }).evaluate(el => el.ownerDocument.activeElement === el));
  assert.deepEqual(JSON.parse(saved()).excluded, ['Private', 'Priv', 'Trips']);
  console.log('PASS Enter and Tab to Choose');

  for (const question of [false, true]) {
    await start(question);
    const entry = row(question ? 'question:Private' : 'excluded:Private');
    const warn = async () => {
      await wait(800);
      await entry.locator(question ? '[data-answer="remove"]' : '.extra-setting-button').click();
      await entry.locator('[data-cc="notes-warning"]').waitFor();
      await wait(800);
    };
    const remove = entry.getByRole('button', { name: 'Remove', exact: true });
    await warn();
    const old = await remove.elementHandle();
    await field.fill('Priv');
    await remove.dblclick();
    await kept('warning double click blocked: ' + entry);
    await remove.press('Enter');
    await kept('warning keyboard blocked');
    assert.match(await row('exclude').innerText(), /Press Enter in the exclusion field first/);
    await field.press('Enter');
    assert.equal(await old.evaluate(el => el.isConnected), false);
    await old.evaluate(el => el.click());
    assert.deepEqual(await calls(), [['choose', { excluded: ['Private', 'Priv'] }]]);
    assert.deepEqual(JSON.parse(saved()).excluded, ['Private', 'Priv']);
    await warn();
    await remove.click();
    assert.deepEqual(JSON.parse(saved()).excluded, ['Priv']);
    assert.deepEqual((await calls()).map(call => call[0]), ['choose', question ? 'giveUp' : 'choose']);
    console.log('PASS fresh removal required', question ? 'question' : 'exclusion');
  }
  assert.deepEqual(o.errors, []);
} finally { await o.close(); }

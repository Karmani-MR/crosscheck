// Production settings in a new demo vault. The simulated write failures affect
// only this test's temporary state folder. No tool is configured or invoked.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';

for (const restart of [false, true]) for (const grant of [true, false]) {
  const box = mkdtempSync(path.join(tmpdir(), 'pending-test-'));
  const env = { XDG_STATE_HOME: box, HOME: box, PATH: '/usr/bin:/bin' };
  const dark = !process.argv.includes('light');
  let o = await open({ env, dark }), s;
  const actual = () => o.page.evaluate(() => {
    const n = app.plugins.plugins.crosscheck.store.notes;
    return ['codex','claude'].map(id => n.permission(id));
  });
  const toggle = id => s.locator(`[data-key="ai:${id}"] .checkbox-container`);
  const shown = () => Promise.all(['codex','claude'].map(id => toggle(id).evaluate(el => {
    const checked = el.classList.contains('is-enabled');
    if (el.querySelector('input[type="checkbox"]').checked !== checked) throw new Error('Switch contradicts its native checkbox');
    const control = el.matches('[role="switch"]') ? el : el.querySelector('[role="switch"]');
    if (control.getAttribute('aria-checked') !== String(checked)) throw new Error('Switch contradicts its accessible state');
    return checked;
  })));
  const retry = () => s.getByRole('button', { name: 'Save again', exact: true });
  try {
    assert.ok(await o.page.evaluate(grant => {
      const n = app.plugins.plugins.crosscheck.store.notes;
      return n.choose({ scope:'whole', excluded:['Private'] }).ok && n.allow('codex', true).ok && n.allow('claude', !grant).ok;
    }, grant));
    const file = path.join(box, readdirSync(box, { recursive:true }).find(name => path.basename(name) === 'notes.json'));
    const saved = () => readFileSync(file, 'utf8');
    const before = saved(), dir = path.dirname(file);
    s = await o.openSettings();
    assert.deepEqual(await shown(), [true, !grant]);
    chmodSync(dir, 0o500);
    try {
      await toggle(grant ? 'claude' : 'codex').click();
      await retry().waitFor({state:'visible'});
      assert.deepEqual(await actual(), ['off','off']);
      await retry().click();
      await wait(300);
      assert.deepEqual(await actual(), ['off','off']);
      assert.equal(saved(), before);
    } finally { chmodSync(dir, 0o700); }
    const current = await shown();
    assert.deepEqual(current, [grant, true]);
    const summary = () => s.locator('[data-cc="pending-permissions"]').innerText();
    assert.match(await summary(), /Claude/);
    assert.equal((await summary()).includes('Codex'), grant);
    assert.match(await s.locator('[data-part="ais"]').innerText(), /No AI gets notes now/);
    assert.equal(await toggle('perplexity').evaluate(el => el.classList.contains('is-enabled')), false);
    if (!restart) {
      const field = s.locator('[data-key="exclude"] input');
      for (const draft of ['Harbor', '../Private']) {
        await field.fill(draft);
        await retry().click();
        await wait(300);
        assert.equal(await field.inputValue(), draft);
        assert.equal(saved(), before);
        assert.deepEqual(await actual(), ['off','off']);
      }
      await field.fill('');
      await retry().click();
      await retry().waitFor({ state:'hidden' });
      assert.deepEqual(await actual(), [grant ? 'on' : 'off','on']);
      assert.deepEqual(await shown(), current);
      assert.doesNotMatch(await s.locator('[data-part="ais"]').innerText(), /Off now|No AI gets notes now/);
      assert.deepEqual(JSON.parse(saved()).excluded,['Private']);
      assert.deepEqual(o.errors, []);
      console.log('PASS', o.version, grant ? 'grant' : 'revoke', 'retry, drafts blocked and preview cleared');
      continue;
    }
    await o.closeSettings();
    const vault = o.vault;
    assert.deepEqual(o.errors, []);
    await o.close({ keep:true });
    o = await open({ env, dark, vault });
    s = await o.openSettings();
    await retry().waitFor({state:'visible'});
    const recovered = await shown();
    assert.deepEqual(await actual(), ['off','off']);
    assert.equal(saved(), before);
    console.log(o.version, grant ? 'grant' : 'revoke', {current, recovered});
    assert.deepEqual(recovered, [true, !grant]);
    assert.match(await s.locator('[data-cc="notes-problem"]').innerText(), /last saved choices/i);
    await toggle('codex').click();
    assert.deepEqual(await actual(), ['off','off']);
    assert.deepEqual(await shown(), [false, !grant]);
    assert.doesNotMatch(await summary(), /Codex/);
    await retry().click();
    await retry().waitFor({ state:'hidden' });
    assert.deepEqual(await actual(), ['off',grant ? 'off' : 'on']);
    assert.deepEqual(JSON.parse(saved()).excluded,['Private']);
    assert.deepEqual(o.errors, []);
    console.log('PASS pending grant removed before retry');
  } finally { await o.close(); }
}

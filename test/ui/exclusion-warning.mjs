// A warning belongs to the choices shown when it appeared, not to the next redraw.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(),'warning-test-'));
const o = await open({env:{HOME:box,XDG_STATE_HOME:box,PATH:'/usr/bin:/bin'}});
try {
  const initial = ['Harbor','Extra'];
  await o.page.evaluate(async excluded => {
    const n = app.plugins.plugins.crosscheck.store.notes;
    for (const folder of ['Extra','Draft']) await app.vault.createFolder(folder);
    if (!n.choose({scope:'whole',excluded}).ok) throw new Error('setup');
    await app.vault.rename(app.vault.getAbstractFileByPath('Harbor'),'Dock');
  },initial);
  const root = path.join(box,'crosscheck'), file = path.join(root,readdirSync(root)[0],'notes.json');
  await o.page.evaluate(file => {
    const fs = require('node:fs'), rename = fs.renameSync;
    window.saves = 0;
    fs.renameSync = function(from,to) {
      if (to === file) {
        window.saves++;
        if (window.failSave) throw new Error('simulated failed save');
      }
      return rename.apply(this,arguments);
    };
  },file);
  const s = await o.openSettings();
  s.setDefaultTimeout(6000);
  const field = s.locator('[data-key="exclude"] input'), question = s.locator('[data-key="question:Harbor"]');
  await question.waitFor();
  for (const action of ['click','Enter','Tab','invalid','failed','no draft']) for (const ordinary of [true,false]) {
    await o.page.evaluate(excluded => {
      const n = app.plugins.plugins.crosscheck.store.notes;
      if (!n.choose({excluded}).ok) throw new Error('restore exclusions');
      window.saves = 0;
    },initial);
    await wait(850);
    const row = ordinary ? s.locator('[data-key="excluded:Extra"]') : question;
    await row.locator(ordinary ? '.clickable-icon' : '[data-answer="remove"]').click();
    const remove = row.getByRole('button',{name:'Remove',exact:true});
    await remove.waitFor();
    await wait(850);
    const old = await remove.elementHandle();
    const text = action === 'invalid' ? '../Private' : action === 'no draft' ? '' : 'Draft';
    if (action === 'Enter') {
      await remove.focus();
      await field.evaluate((el,text) => { el.value = text; el.dispatchEvent(new Event('input',{bubbles:true})); },text);
    } else if (text) await field.fill(text);
    if (action === 'failed') await o.page.evaluate(() => { window.failSave = true; });
    if (action === 'Enter' || action === 'Tab') await s.keyboard.press(action);
    else await remove.click();
    await wait(350);
    if (action !== 'Tab') await old.evaluate(el => el.click()); // a queued press on the detached control
    await wait(100);
    const expected = action === 'no draft' ? [ordinary ? 'Harbor' : 'Extra'] : action === 'invalid' ? initial : [...initial,'Draft'];
    const state = await o.page.evaluate(() => {
      const n = app.plugins.plugins.crosscheck.store.notes;
      return {excluded:n.get().choice.excluded,questions:n.questions().map(q => q.entry),saves:window.saves};
    });
    assert.deepEqual(state,{excluded:expected,questions:!ordinary && !text ? [] : ['Harbor'],saves:action === 'invalid' ? 0 : 1});
    assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).excluded,action === 'failed' ? initial : expected);
    assert.equal(await field.inputValue(),['invalid','failed'].includes(action) ? text : '');
    assert.equal(await s.locator('[data-cc="notes-warning"]').count(),0);
    if (action === 'invalid' || action === 'failed') await field.fill('');
    if (action === 'failed') assert.ok(await o.page.evaluate(() => {
      window.failSave = false;
      return app.plugins.plugins.crosscheck.store.notes.saveAgain().ok;
    }));
    console.log('PASS',ordinary ? 'ordinary' : 'question',action);
  }
  assert.deepEqual(o.errors,[]);
} finally { await o.close(); }

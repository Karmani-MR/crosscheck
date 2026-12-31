// Real settings and connector in throwaway demo vaults. No composer or AI.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';

const guidance = 'The questions about exclusions changed or could not be checked. Restart Obsidian before using notes.';
const failures = [];
for (const action of ['correct', 'giveUp', 'correct-control', 'giveUp-control', 'draft-correct', 'draft-warning', 'ordinary-remove', 'blur']) {
  if (process.argv[2] && !action.includes(process.argv[2])) continue;
  const control = action.endsWith('-control'), direct = control || ['correct','giveUp'].includes(action);
  const box = mkdtempSync(path.join(tmpdir(), 'restart-first-action-'));
  const log = path.join(box,'fake-tool-log');
  const o = await open({env:{ XDG_STATE_HOME:box, HOME:box, PATH:'/usr/bin:/bin', FAKE_TOOL_LOG:log }});
  try {
    const { page } = o;
    await page.evaluate(async action => {
      const { notes } = app.plugins.plugins.crosscheck.store;
      await app.vault.createFolder('Extra');
      const excluded = action === 'ordinary-remove' ? ['Harbor','Extra'] : ['Harbor'];
      if (!notes.choose({scope:'whole',excluded}).ok || !notes.allow('codex',true).ok) throw new Error('Fixture choices failed');
      await app.vault.rename(app.vault.getAbstractFileByPath('Harbor'),'Dock');
    }, action);
    await page.waitForFunction(() => app.plugins.plugins.crosscheck.store.notes.questions().some(q => q.entry === 'Harbor' && q.now.includes('Dock')), null, {timeout:8000});
    await wait(250);
    const s = await o.openSettings();
    s.setDefaultTimeout(5000);
    const question = s.locator('[data-key="question:Harbor"]'), ordinary = s.locator('[data-key="excluded:Extra"]');
    await question.waitFor();
    await wait(850);
    if (action === 'draft-warning') await question.locator('[data-answer="remove"]').click();
    if (action === 'ordinary-remove') await ordinary.locator('.clickable-icon').click();
    const draft = action.startsWith('draft') || action === 'blur', field = s.locator('[data-key="exclude"] input');
    if (draft) await field.fill('Extra');
    await wait(850);
    const outcome = await page.evaluate(async ([box,action,control,direct]) => {
      const { notes } = app.plugins.plugins.crosscheck.store, fs = require('node:fs'), path = require('node:path');
      const root = path.join(box,'crosscheck'), file = path.join(root,fs.readdirSync(root)[0],'notes.json');
      const question = notes.questions().find(q => q.entry === 'Harbor');
      if (!question || !question.now.includes('Dock') || notes.get().problem) throw new Error('Missing live relocation question');
      const bytes = fs.readFileSync(file), before = notes.get().choice;
      const dir = path.join(app.vault.adapter.getBasePath(),app.vault.configDir,'plugins','crosscheck');
      // The late arrival and the answer are in one turn. No earlier scan can set the latch.
      if (!control) fs.writeFileSync(path.join(dir,'note-questions-late.json'), JSON.stringify({open:['Private'],missing:[]}), {flag:'wx'});
      const records = fs.readdirSync(dir).filter(f => /^note-questions-/.test(f)).sort().map(f => [f,fs.readFileSync(path.join(dir,f),'base64')]);
      const answer = direct ? await notes[action.split('-')[0]](question) : null;
      return {answer,before,bytes:bytes.toString('base64'),file,dir,records};
    },[box,action,control,direct]);
    if (action === 'draft-correct') await question.locator('[data-answer="correct"]').click();
    if (action === 'draft-warning') await question.getByRole('button',{name:'Remove',exact:true}).click();
    if (action === 'ordinary-remove') await ordinary.getByRole('button',{name:'Remove',exact:true}).click();
    if (action === 'blur') await field.blur();
    await wait(450); // Include the queued finish after pointerup.
    const {answer,before,bytes,file,dir,records} = outcome;
    const saved = readFileSync(file), memory = await page.evaluate(() => {
      const {notes,agents} = app.plugins.plugins.crosscheck.store;
      return {choice:notes.get().choice,grant:notes.permission('codex'),runs:agents.get().runs.length};
    });
    const expected = control ? action.startsWith('correct') ? ['Dock'] : [] : before.excluded;
    const after = readdirSync(dir).filter(f => /^note-questions-/.test(f)).sort().map(f => [f,readFileSync(path.join(dir,f),'base64')]);
    console.log(action,JSON.stringify({answer,before:before.excluded,after:JSON.parse(saved).excluded,memory:memory.choice.excluded,
      identical:bytes === saved.toString('base64'),recordsUnchanged:JSON.stringify(records) === JSON.stringify(after),grant:memory.grant,runs:memory.runs,tool:existsSync(log)}));
    assert.deepEqual(JSON.parse(saved).excluded,expected);
    assert.deepEqual(memory,{choice:{...before,excluded:expected},grant:'on',runs:0});
    assert.equal(existsSync(log),false);
    if (control) {
      assert.deepEqual(answer,{ok:true,value:true});
      assert.equal(await question.count(),0);
    } else {
      if (direct) assert.deepEqual(answer,{ok:false,message:guidance});
      assert.equal(bytes,saved.toString('base64'));
      assert.ok(records.length >= 2);
      assert.deepEqual(after,records);
      if (draft) {
        // A half-typed exclusion stops the press before anything is checked, so the field says what to do.
        // Leaving the field is not a choice and says nothing new. Enter is the next step either way.
        assert.match(await s.locator('[data-cc="notes-typed"]').innerText(), /"Extra" is not excluded yet\. Press Enter/);
        if (action !== 'blur') await s.getByText('Press Enter in the exclusion field first, or clear it. Then try again.').waitFor();
        await field.press('Enter');
        await wait(450);
        assert.equal(await field.inputValue(),'Extra');
        assert.equal(bytes,readFileSync(file).toString('base64'));
        assert.deepEqual(readdirSync(dir).filter(f => /^note-questions-/.test(f)).sort().map(f => [f,readFileSync(path.join(dir,f),'base64')]),records);
      }
      assert.equal(await s.locator('[data-cc="notes-problem"]').innerText(),guidance);
      assert.equal(await page.evaluate(() => {
        const {notes} = app.plugins.plugins.crosscheck.store;
        return notes.allow('codex',false).ok && notes.permission('codex') === 'off';
      }),true,'A separate local revocation must still work');
    }
    assert.deepEqual(o.errors,[]);
  } catch (error) {
    failures.push(action);
    console.error(action,error.message);
  } finally { await o.close(); }
}
assert.deepEqual(failures,[]);

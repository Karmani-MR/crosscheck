// A failed removal is not permission to write the shorter list later.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open } from '../obsidian/harness.mjs';

const guidance = 'The questions about exclusions changed or could not be checked. Restart Obsidian before using notes.';
for (const action of ['saveAgain','rename','control']) {
  const box = mkdtempSync(path.join(tmpdir(),'queued-')), log = path.join(box,'tool');
  const env = {XDG_STATE_HOME:box,HOME:box,PATH:'/usr/bin:/bin',FAKE_TOOL_LOG:log};
  let o = await open({env});
  try {
    const {page} = o;
    await page.evaluate(() => {
      const {notes} = app.plugins.plugins.crosscheck.store;
      if (!notes.choose({scope:'whole',excluded:['Harbor']}).ok || !notes.allow('codex',true).ok ||
          !notes.setRemoved('Chat.md',['Private.md']).ok) throw new Error('fixture setup failed');
      const fs = require('fs'), rename = fs.renameSync;
      try {
        fs.renameSync = (from,to) => {
          if (to.endsWith('/notes.json')) throw new Error('simulated save failure');
          return rename(from,to);
        };
        if (notes.choose({excluded:[]}).ok || notes.permission('codex') !== 'off') throw new Error('expected closed state');
      } finally { fs.renameSync = rename; }
    });
    const s = await o.openSettings();
    s.setDefaultTimeout(6000);
    await s.getByRole('button',{name:'Save again',exact:true}).waitFor();
    const result = await page.evaluate(([box,action]) => {
      const {notes,agents} = app.plugins.plugins.crosscheck.store, fs = require('fs'), path = require('path');
      const root = path.join(box,'crosscheck'), file = path.join(root,fs.readdirSync(root)[0],'notes.json');
      const dir = path.join(app.vault.adapter.getBasePath(),app.vault.configDir,'plugins','crosscheck');
      const records = () => fs.readdirSync(dir).filter(f => /^note-questions-/.test(f)).sort().map(f => [f,fs.readFileSync(path.join(dir,f),'base64')]);
      const before = fs.readFileSync(file);
      if (action !== 'control') fs.writeFileSync(path.join(dir,'note-questions-late.json'),JSON.stringify({open:['Private'],missing:[]}),{flag:'wx'});
      const questions = records();
      // Same path used by the vault's rename listener, without a filesystem race.
      let answer;
      if (action === 'rename') {
        try { notes.rules.renamed('Chat.md','Other.md'); } catch (error) { answer = {ok:false,message:error.message}; }
      } else answer = notes.saveAgain();
      const saved = fs.readFileSync(file);
      return {answer:answer?.ok ? 'ok' : answer?.message,identical:before.equals(saved),before:JSON.parse(before).excluded,
        after:JSON.parse(saved).excluded,queued:notes.get().choice.excluded,grant:notes.permission('codex'),runs:agents.get().runs.length,
        marker:!!app.loadLocalStorage('crosscheck-notes-unsaved'),records:JSON.stringify(records()) === JSON.stringify(questions)};
    },[box,action]);
    console.log(action,JSON.stringify(result));
    const blocked = action !== 'control';
    assert.deepEqual(result,{answer:blocked ? guidance : 'ok',identical:blocked,before:['Harbor'],after:blocked ? ['Harbor'] : [],
      queued:[],grant:blocked ? 'off' : 'on',runs:0,marker:blocked,records:true});
    if (blocked) assert.equal(await s.locator('[data-cc="notes-problem"]').innerText(),
      guidance + ' Your change was not saved. After restarting, check your exclusions and permissions before you press Save again.');
    assert.equal(await s.getByRole('button',{name:'Save again',exact:true}).count(),0);
    assert.equal(existsSync(log),false);
    assert.deepEqual(o.errors,[]);
    const vault = o.vault;
    await o.close({keep:true});
    o = await open({env,vault});
    const restarted = await o.page.evaluate(() => {
      const {notes} = app.plugins.plugins.crosscheck.store;
      return {excluded:notes.get().choice.excluded,grant:notes.permission('codex'),marker:!!app.loadLocalStorage('crosscheck-notes-unsaved')};
    });
    console.log(action,'after restart',JSON.stringify(restarted));
    assert.deepEqual(restarted,{excluded:blocked ? ['Harbor'] : [],grant:blocked ? 'off' : 'on',marker:blocked});
    assert.equal(existsSync(log),false);
    assert.deepEqual(o.errors,[]);
  } finally { await o.close(); }
}

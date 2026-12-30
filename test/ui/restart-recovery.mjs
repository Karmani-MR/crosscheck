// Production plugin in a new demo vault for each action. No searches before the press.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open, root } from '../obsidian/harness.mjs';

for (const name of ['whole','allow','ack','start','middle','removed']) for (const late of [true,false]) {
  const box = mkdtempSync(path.join(tmpdir(),'permission-test-')), vault = path.join(box,'Demo');
  const plugin = path.join(vault,'.obsidian/plugins/crosscheck');
  const dir = path.join(box,'crosscheck',createHash('sha256').update(vault).digest('hex').slice(0,16));
  const file = path.join(dir,'notes.json');
  cpSync(path.join(root,'test/obsidian/vault'),vault,{recursive:true});
  mkdirSync(plugin,{recursive:true});
  mkdirSync(dir,{recursive:true});
  if (name === 'start') writeFileSync(file,'{bad');
  if (name === 'ack') writeFileSync(path.join(plugin,'note-questions-prior.json'),JSON.stringify({open:[],missing:[]}));
  const snapshot = folder => readdirSync(folder).sort().filter(f => folder === dir || /^note-questions-/.test(f))
    .map(f => [f,readFileSync(path.join(folder,f),'base64')]);
  const o = await open({vault,env:{HOME:box,XDG_STATE_HOME:box,PATH:'/usr/bin:/bin'}});
  try {
    const state = () => o.page.evaluate(() => {
      const n = app.plugins.plugins.crosscheck.store.notes;
      return {choice:n.get().choice,lock:n.get().cleared,grant:n.permission('codex'),removed:n.removed('Chat.md'),
        marker:app.loadLocalStorage('crosscheck-notes-unsaved')};
    });
    if (name === 'middle' || name === 'removed') {
      assert.ok(await o.page.evaluate(() => app.plugins.plugins.crosscheck.store.notes.choose({scope:'whole'}).ok));
      if (name === 'removed') assert.ok(await o.page.evaluate(() => app.plugins.plugins.crosscheck.store.notes.setRemoved('Chat.md',['One.md']).ok));
      else {
        writeFileSync(file,'{bad');
        assert.ok(await o.page.evaluate(() => app.plugins.plugins.crosscheck.store.notes.retryLoad().ok));
      }
    }
    const initial = await state(), before = snapshot(dir);
    if (name === 'ack') assert.equal(initial.lock,'missing');
    if (name === 'whole' || name === 'allow') assert.deepEqual([initial.choice.scope,initial.grant,before],['','off',[]]);
    if (late) writeFileSync(path.join(plugin,'note-questions-late.json'),JSON.stringify({open:['Private'],missing:[]}),{flag:'wx'});
    const questions = snapshot(plugin);
    const answer = await o.page.evaluate(name => {
      const n = app.plugins.plugins.crosscheck.store.notes;
      if (name === 'ack') return n.acknowledgeNone();
      if (name === 'whole') return n.choose({scope:'whole'});
      if (name === 'allow') return n.allow('codex',true);
      if (name === 'removed') return n.setRemoved('Chat.md',[]);
      return n.startAgain();
    },name);
    const after = await state();
    if (late) {
      assert.equal(answer.ok,false);
      assert.match(answer.message,/Restart Obsidian/);
      assert.deepEqual(snapshot(dir),before);
      assert.deepEqual(snapshot(plugin),questions);
      assert.deepEqual(after,initial);
    } else {
      assert.ok(answer.ok,answer.message);
      assert.notDeepEqual(snapshot(dir),before);
      if (name === 'ack') assert.equal(after.lock,'');
      if (name === 'whole') assert.equal(after.choice.scope,'whole');
      if (name === 'allow') assert.equal(after.grant,'on');
      if (name === 'removed') assert.deepEqual(after.removed,[]);
      if (name === 'start' || name === 'middle') {
        assert.match(after.lock,/^notes-damaged-/);
        assert.equal(readFileSync(path.join(dir,after.lock),'utf8'),'{bad');
      }
    }
    assert.deepEqual(o.errors,[]);
    console.log('PASS',name,late ? 'refused without changing records' : 'clean control');
  } finally { await o.close(); }
}

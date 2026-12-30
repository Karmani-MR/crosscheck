// His answers about exclusions in a real Obsidian: is what he saw still true after a restart, also when he closes the settings at once or Obsidian is killed? No AI is involved.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const step = name => console.log('-', name), entry = 'test/obsidian/exclusions-plugin.ts';
const fresh = () => {
  const vault = path.join(mkdtempSync(path.join(tmpdir(), 'obsidian-test-')), 'Demo');
  cpSync(path.join(root, 'test/obsidian/vault'), vault, { recursive: true });
  mkdirSync(path.join(vault, 'Private/Deep'), { recursive: true });
  mkdirSync(path.join(vault, 'Shop'), { recursive: true });
  writeFileSync(path.join(vault, 'Shop/Rain policy.md'), '# Rain policy\n\nIn a thunderstorm every kayak tour is cancelled.');
  for (const file of ['Private/Secret one.md', 'Private/Deep/Secret two.md']) writeFileSync(path.join(vault, file), 'kayak tour thunderstorm MARKER-PRIVATE');
  return vault;
};
const state = o => o.page.evaluate(async id => { const it = window.app.plugins.plugins[id]; while (!it.finder) await new Promise(done => setTimeout(done, 20)); await it.finder.ready(); return { asks: it.asks(), answers: it.answers }; }, manifest.id);
const until = async (o, asks) => { for (let i = 0; i < 100; i++, await wait(100)) if ((await state(o)).asks.length === asks) return; throw new Error(`not ${asks} questions`); };
/** Another program takes a folder out of the excluded one. Only the kept question protects it after a restart, because the exclusion still names something. */
const moveOut = async (o, vault) => { renameSync(path.join(vault, 'Private/Deep'), path.join(vault, 'Moved deep')); await until(o, 1); };
/** The press and the close in the same turn, so nothing the press waits for can end before the window goes. */
const answerAndClose = async o => {
  const page = await o.openSettings();
  await page.getByRole('button', { name: 'Confirm Private' }).waitFor();
  await o.page.evaluate(() => { const button = window.app.setting.activeTab.containerEl.querySelector('.crosscheck-provider button'); setTimeout(() => { button.click(); window.app.setting.close(); }, 50); });
  await wait(1000);
  for (let i = 0; i < 50 && o.page.context().pages().length > 1; i++) await wait(100);
};
const again = async (o, vault, how) => { await o.close({ keep: true, ...how }); return open({ entry, vault }); };

{
  const vault = fresh();
  let o = await open({ entry, vault });
  await until(o, 0);
  for (let round = 1; round <= 5; round++) {
    step(`Confirm and the settings closed at once, then a restart, round ${round} (${o.version})`);
    await moveOut(o, vault);
    await answerAndClose(o);
    const { asks, answers } = await state(o);
    // Answered and saved, or open and answerable. Never in between.
    assert.equal(answers.length, 1, 'the press has an answer');
    assert.equal(asks.length, answers[0] === 'true' ? 0 : 1, answers[0]);
    console.log(`  the press: ${answers[0]}, asks ${asks.join('; ') || 'nothing'}`);
    o = await again(o, vault);
    assert.deepEqual((await state(o)).asks, asks, 'the same after the restart');
    assert.equal(answers[0], 'true');
    assert.deepEqual(o.errors, []);
    rmSync(path.join(vault, 'Private'), { recursive: true });
    await until(o, 1);
    mkdirSync(path.join(vault, 'Private/Deep'), { recursive: true });
    for (const file of ['Private/Secret one.md', 'Private/Deep/Secret two.md']) writeFileSync(path.join(vault, file), 'kayak tour thunderstorm MARKER-PRIVATE');
    rmSync(path.join(vault, 'Moved deep'), { recursive: true });
    await wait(1500);
    if ((await state(o)).asks.length) await answerAndClose(o);
    await until(o, 0);
    o = await again(o, vault);
  }
  await o.close();
}

// Obsidian writes its storage to the disk a little later, so a kill can lose the last change. This measures it. Only what must hold in any case fails the test.
const waits = (process.env.WAITS ?? '0,1000,5000,10000').split(',').map(Number);
const secret = (vault, file) => { mkdirSync(path.dirname(path.join(vault, file)), { recursive: true }); writeFileSync(path.join(vault, file), 'kayak tour thunderstorm MARKER-PRIVATE'); };
const opened = (o, file) => o.page.evaluate(async ([id, file]) => !!await window.app.plugins.plugins[id].notes.openForUser(file), [manifest.id, file]);
for (const ms of waits) {
  const vault = fresh();
  let o = await open({ entry, vault });
  await until(o, 0);
  renameSync(path.join(vault, 'Private'), path.join(vault, 'Moved'));
  await until(o, 1);
  // So that the question itself is on the disk for sure, and only the answer can be lost.
  await wait(15000);
  assert.equal(await o.page.evaluate(id => { const it = window.app.plugins.plugins[id]; return it.notes.confirm('Private', it.finder.doubts()[0].print); }, manifest.id), true);
  await wait(ms);
  o = await again(o, vault, { kill: true });
  const { asks } = await state(o);
  console.log(`- An answer, killed after ${ms} ms: ${asks.length ? 'lost, he is asked again' : 'kept'} (${o.version})`);
  await o.close();
}
for (const ms of waits) {
  const vault = fresh();
  let o = await open({ entry, vault });
  await until(o, 0);
  await wait(15000);
  renameSync(path.join(vault, 'Private'), path.join(vault, 'Moved'));
  await until(o, 1);
  await wait(ms);
  await o.close({ kill: true, keep: true });
  secret(vault, 'Private/New.md');
  o = await open({ entry, vault });
  const { asks } = await state(o), out = await opened(o, 'Moved/Secret one.md');
  console.log(`- A question, killed after ${ms} ms, and something new under the old name: ${asks.length ? 'kept' : 'lost, he is not asked'}; the renamed folder is ${out ? 'open' : 'closed'} (${o.version})`);
  assert.ok(!asks.length || !out, 'with a question nothing is given out');
  assert.equal(await opened(o, 'Private/New.md'), false);
  await o.close();
}
console.log('ok');

// What the user saw is what is sent, and no run is out of reach. A real Obsidian with a stand-in store.
// Run with: node test/ui/sending.mjs   (Linux and xvfb, see test/obsidian/harness.mjs)
// Every case has its own page and all of them run, so one failure does not hide the next.
import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';

const o = await open({ entry: 'test/ui/main.ts' });
const { page } = o, keys = page.keyboard;
page.setDefaultTimeout(3000);

const fake = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck.fake, arg), [String(fn), arg]);
const sent = () => fake(f => f.calls.filter(c => c[0] === 'send').map(c => c[1]));
const cc = name => page.locator(`[data-cc="${name}"]:visible`).first();
const hidden = name => cc(name).waitFor({ state: 'detached' });
const says = async words => { await cc('notice').filter({ hasText: words }).waitFor(); };
const nothingSent = async () => { await wait(300); assert.deepEqual((await sent()).map(ask => ask.packet.slice(-60)), [], 'something was sent'); };
/** Longer than the moment in which Send is ignored because the text has just changed. */
const read = () => wait(800);

let path;
const show = (at = path) => page.evaluate(async path => {
  const { workspace } = window.app, leaf = workspace.getLeaf('tab');
  await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true });
  workspace.setActiveLeaf(leaf, { focus: true });
}, at);
const close = () => page.evaluate(() => window.app.workspace.activeLeaf.detach());
const goal = text => fake((f, [path, text]) => f.edit(path, p => { p.goal = text; }), [path, text]);

const failed = [];
let number = 0;
async function test(name, run) {
  path = `Crosscheck/Case ${++number}.md`;
  try {
    await fake((f, path) => { f.calls = []; f.slow = { models: 0, preview: 0 }; f.orphans = []; f.settings.provider = 'codex'; f.providers.forEach(p => { p.model = ''; });
      f.add(path, { title: 'Winter storage', goal: 'Keep twelve kayaks dry.', sample: false, decisions: [], questions: [], next: [], turns: [] }); }, path);
    await show();
    await cc('question').waitFor();
    await wait(150);
    await run();
    console.log('ok  ', name);
  } catch (error) {
    failed.push(name);
    console.log('FAIL', name, '\n     ', String(error.message).split('\n').filter(Boolean).slice(0, 3).join(' '));
  }
  await close();
}

try {
  await test('without a look at the text, Send builds it and sends it', async () => {
    await cc('question').fill('Where do they go?');
    await keys.press('Enter');
    await cc('stop').waitFor();
    const [ask] = await sent();
    assert.ok(ask.packet.endsWith('Where do they go?'));
    assert.ok(!ask.seen, 'nothing was on screen');
  });

  await test('1. text read and then hidden is not replaced behind the user’s back', async () => {
    await cc('question').fill('Where do they go?');
    await cc('preview').click();
    await cc('packet').waitFor();
    await cc('preview').click();
    await goal('UNSEEN');
    await wait(400);
    await cc('send').click();
    await nothingSent();
    await says('The page changed');
    assert.match(await cc('packet').inputValue(), /UNSEEN/);
    await read();
    await cc('send').click();
    await cc('stop').waitFor();
    assert.match((await sent())[0].packet, /UNSEEN/);
    assert.equal((await sent())[0].seen, true);
  });

  await test('1. text read, hidden and still the same goes out without another question', async () => {
    await cc('question').fill('Where do they go?');
    await cc('preview').click();
    const text = await cc('packet').inputValue();
    await cc('preview').click();
    await cc('send').click();
    await cc('stop').waitFor();
    assert.equal((await sent())[0].packet, text);
  });

  await test('2. the page changes in the moment of the click', async () => {
    await cc('question').fill('Where do they go?');
    await cc('preview').click();
    await cc('packet').waitFor();
    await read();
    // Changed in the store, but no view has been told yet.
    await fake((f, path) => { f.pages.get(path).view.page.goal = 'UNSEEN'; document.querySelector('.workspace-leaf.mod-active [data-cc="send"]').click(); }, path);
    await nothingSent();
    await says('The page changed');
    // A double click must not get past it.
    await cc('send').click();
    await wait(200);
    assert.deepEqual(await sent(), []);
    assert.match(await cc('packet').inputValue(), /UNSEEN/);
  });

  await test('2. text that changes on screen just before the click is not sent unread', async () => {
    await cc('question').fill('Where do they go?');
    await cc('preview').click();
    await cc('packet').waitFor();
    await read();
    await goal('UNSEEN');
    await page.waitForFunction(() => document.querySelector('.workspace-leaf.mod-active [data-cc="packet"]').value.includes('UNSEEN'));
    await fake(() => document.querySelector('.workspace-leaf.mod-active [data-cc="send"]').click());
    await wait(200);
    assert.deepEqual(await sent(), []);
    await says('The page changed');
  });

  await test('3. after an edited message, the next text is shown first', async () => {
    await cc('question').fill('Where do they go?');
    await cc('preview').click();
    await cc('packet').fill('ONLY THIS');
    await cc('send').click();
    await cc('stop').waitFor();
    await fake((f, path) => f.finish(path, { reply: 'In the barn.' }), path);
    await cc('question').fill('And the paddles?');
    await wait(300);
    await keys.press('Enter');
    await wait(300);
    assert.equal((await sent()).length, 1, 'sent unseen');
    await says('You edited the last message');
    assert.equal(await cc('question').inputValue(), 'And the paddles?');
    await read();
    await keys.press('Enter');
    await cc('stop').waitFor();
    assert.equal((await sent())[1].seen, true);
  });

  await test('4. an edit survives hiding, and a closed and reopened tab', async () => {
    await cc('question').fill('Where do they go?');
    await cc('preview').click();
    await cc('packet').fill('ONLY THIS');
    await cc('preview').click();
    await close();
    await show();
    await cc('send').click();
    await nothingSent();
    await says('as you edited it');
    assert.equal(await cc('packet').inputValue(), 'ONLY THIS');
    await read();
    await cc('send').click();
    await cc('stop').waitFor();
    assert.equal((await sent())[0].packet, 'ONLY THIS');
  });

  await test('4. an edit survives a new name for its open page', async () => {
    await cc('question').fill('Where do they go?');
    await cc('preview').click();
    await cc('packet').fill('ONLY THIS');
    await cc('preview').click();
    const to = path.replace('.md', ' moved.md');
    await fake((f, [from, to]) => f.rename(from, to), [path, to]);
    path = to;
    await wait(200);
    await cc('preview').click();
    assert.equal(await cc('packet').inputValue(), 'ONLY THIS');
    await cc('send').click();
    await cc('stop').waitFor();
    assert.equal((await sent())[0].path, to);
  });

  await test('4. an edit that is out of date needs a choice: as edited', async () => {
    await cc('question').fill('Where do they go?');
    await cc('preview').click();
    await cc('packet').fill('ONLY THIS');
    await goal('Newer goal');
    await cc('question').focus();
    await keys.press('Enter');
    await nothingSent();
    await cc('as-edited').waitFor();
    await read();
    await keys.press('Enter');
    await wait(200);
    assert.deepEqual(await sent(), [], 'Enter does not choose');
    await keys.press('Tab');
    await keys.press('Enter');
    await cc('stop').waitFor();
    assert.equal((await sent())[0].packet, 'ONLY THIS');
  });

  await test('4. an edit that is out of date needs a choice: start again', async () => {
    await cc('question').fill('Where do they go?');
    await cc('preview').click();
    await cc('packet').fill('ONLY THIS');
    await goal('Newer goal');
    await cc('start-again').click();
    assert.match(await cc('packet').inputValue(), /Newer goal/);
    assert.equal(await cc('question').inputValue(), 'Where do they go?');
    await read();
    await cc('send').click();
    await cc('stop').waitFor();
    assert.match((await sent())[0].packet, /Newer goal/);
  });

  await test('5. another AI never gets the last one’s model, or goes by its name', async () => {
    await cc('model').selectOption('gpt-6.2-mini');
    await cc('question').fill('Where do they go?');
    await wait(200);
    await fake(f => { f.slow.models = 700; });
    // In one go, before anything can load.
    const shown = await page.evaluate(() => {
      const leaf = document.querySelector('.workspace-leaf.mod-active'), find = name => leaf.querySelector(`[data-cc="${name}"]`);
      find('provider').value = 'perplexity';
      find('provider').dispatchEvent(new Event('change'));
      find('send').click();
      return { model: find('model').value, note: leaf.querySelector('.crosscheck-packet-note').textContent };
    });
    await cc('stop').waitFor();
    const [ask] = await sent();
    assert.deepEqual([ask.provider, ask.model], ['perplexity', '']);
    assert.equal(shown.model, '');
    assert.match(shown.note, /sends to Perplexity/);
  });

  await test('5. a saved model is used and shown before the list arrives', async () => {
    await fake(f => { f.provider('perplexity', { model: 'sonar-9' }); f.slow.models = 700; });
    await cc('question').fill('Where do they go?');
    await cc('provider').selectOption('perplexity');
    assert.equal(await cc('model').inputValue(), 'sonar-9');
    await cc('send').click();
    await cc('stop').waitFor();
    assert.equal((await sent())[0].model, 'sonar-9');
  });

  await test('6. a run whose page is gone can be stopped from the page, the list and the start view', async () => {
    await fake((f, path) => { f.orphans = [{ id: 'run1', path, title: 'Winter storage', provider: 'Codex', stopping: false }]; f.update(path, { status: 'missing', page: null, run: null, why: 'This page was deleted.' }); }, path);
    const words = 'Codex is still working on a page that was deleted: Winter storage';
    await page.locator('.crosscheck-banner:visible').getByText(words).waitFor();
    await cc('stop-orphan').click();
    await page.locator('.crosscheck-banner:visible').getByText('Stopping Codex').waitFor();
    assert.deepEqual(await fake(f => f.calls.filter(c => c[0] === 'stopOrphan')), [['stopOrphan', 'run1']]);
    await fake(f => { f.orphans = f.orphans.map(run => ({ ...run, stopping: false })); f.emit(); });
    await show('');
    await page.locator('.crosscheck-start:visible').getByText(words).waitFor();
    await page.locator('.crosscheck-start:visible [data-cc="stop-orphan"]').click();
    await page.locator('.crosscheck-start:visible').getByText('Stopping Codex').waitFor();
    await fake(f => { f.orphans = f.orphans.map(run => ({ ...run, stopping: false })); f.emit(); });
    await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-list'));
    await page.locator('.crosscheck-list:visible').getByText(words).waitFor();
    await fake(f => { f.orphans = []; f.emit(); });
    await page.locator('[data-orphan]').first().waitFor({ state: 'detached' });
    await page.evaluate(() => { const { workspace } = window.app; workspace.setActiveLeaf(workspace.getLeavesOfType('crosscheck-page').at(-1), { focus: true }); });
    await close();
  });

  await test('7. a stop nobody confirmed is not called stopped', async () => {
    await cc('provider').selectOption('perplexity');
    await cc('question').fill('Where do they go?');
    await wait(200);
    await cc('send').click();
    await cc('stop').click();
    await fake((f, path) => f.finish(path, { state: 'failed', message: 'You stopped waiting for this answer. It may still be working in the cloud.' }), path);
    await hidden('stop');
    const live = await page.locator('.workspace-leaf.mod-active .crosscheck-live').textContent(), status = await page.locator('.crosscheck-status:visible').innerText();
    for (const words of [live, status]) {
      assert.match(words, /may still be working in the cloud/);
      assert.doesNotMatch(words, /Perplexity was stopped|You stopped Perplexity/);
    }
  });

  await test('8. a question put back leaves out the line about the last edit', async () => {
    await cc('question').fill('Where do they go?');
    await cc('preview').click();
    await cc('packet').fill('ONLY THIS');
    await cc('send').click();
    await cc('stop').waitFor();
    await fake((f, path) => f.finish(path, { state: 'failed', message: 'It lost its connection.' }), path);
    await page.locator('.crosscheck-question:visible').getByText('(The text was edited before it was sent.)').waitFor();
    await page.locator('.crosscheck-status:visible').getByRole('button').click();
    assert.equal(await cc('question').inputValue(), 'Where do they go?');
  });

  assert.deepEqual(o.errors, []);
  assert.deepEqual(failed, []);
  console.log('Only what was seen is sent.');
} catch (error) {
  console.log('page errors:', o.errors);
  throw error;
} finally { await o.close(); }

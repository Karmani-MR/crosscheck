// A press on Send is not an approval of text that has to be shown first: if the last message is edited or lost between
// the preview and the moment the question is saved, nothing is sent. And with no note attached, the line says that
// earlier replies go along and may quote notes. Stand-in AI and made-up notes only.
// Run with: node test/obsidian/late-mark.mjs   (Linux and xvfb, see harness.mjs)
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'late-mark-')), script = path.join(box, 'script.json'), log = path.join(box, 'log');
writeFileSync(script, JSON.stringify({ mode: 'none' }));
const got = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [])
  .filter(call => !call.args.includes('--input-format'));
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: path.join(box, 'state') }, review: false }), { page } = o;
page.setDefaultTimeout(10000);
const cc = name => page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]`);
const composer = () => page.locator('.workspace-leaf.mod-active .crosscheck-composer').innerText();
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(100); } await o.shot('late-mark-timeout'); throw new Error(`timed out: ${what}`); };
const type = async words => { await cc('question').click(); await page.keyboard.press('Control+a'); await page.keyboard.type(words); await wait(1500); };
const send = async words => {
  const before = got().length;
  await type(words);
  await page.keyboard.press('Enter');
  await until(`"${words}" is sent`, () => got().length > before);
  await cc('stop').waitFor({ state: 'hidden' });
  await wait(1200);
};
// The next send finds the note changed: the last question now says that it was edited before it was sent.
const editUnderneath = () => page.evaluate(id => {
  const { store } = window.app.plugins.plugins[id], real = store.send;
  window.asked = [];
  store.send = async function (ask, to) {
    store.send = real;
    // The words are in the record of the turn, a JSON file near the chat.
    const { adapter } = window.app.vault, all = async folder => { const list = await adapter.list(folder); return [...list.files, ...(await Promise.all(list.folders.filter(it => !it.startsWith('.')).map(all))).flat()]; };
    const note = await adapter.read(ask.path), record = /answered · ([0-9a-f]+\.json) \^t1/.exec(note)[1];
    const at = (await all('/')).find(it => it.endsWith(record)).replace(/^\//, ''), text = await adapter.read(at);
    const changed = text.includes(window.first) ? 1 : 0;
    await adapter.write(at, text.replace(window.first, window.first + '\\n\\n(The text was edited before it was sent.)'));
    const result = await real.call(store, ask, to);
    window.asked.push({ seen: !!ask.seen, chips: !!ask.chips, flagged: ask.flagged, changed, result });
    return result;
  };
}, manifest.id);

try {
  await page.evaluate(([id, file]) => {
    const { store } = window.app.plugins.plugins[id];
    for (const ai of ['codex', 'claude']) store.setProvider(ai, { file });
    store.setProvider('perplexity', { file: '/nothing/here/pplx' });
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await wait(1700);
  await page.evaluate(id => window.app.plugins.plugins[id].store.notes.choose({ scope: 'off' }), manifest.id);
  for (const review of [false, true]) {
    // Its own words in each chat: records with the same content share a file.
    const first = `the first question, ${review ? 'read' : 'unread'}`;
    await page.evaluate(first => { window.first = first; }, first);
    await page.evaluate(([id, review]) => window.app.plugins.plugins[id].store.setSettings({ review }), [manifest.id, review]);
    await page.evaluate(async id => {
      const made = await window.app.plugins.plugins[id].store.createPage({ title: `Chat ${Date.now()}`, goal: '' });
      await window.app.workspace.getLeaf(false).setViewState({ type: 'crosscheck-page', active: true, state: { path: made.value } });
    }, manifest.id);
    await wait(1200);
    await cc('provider').selectOption('codex');
    await wait(800);
    assert.equal(await cc('context-earlier').count(), 0, 'a new chat has no earlier replies');
    if (review) { await type(first); await page.keyboard.press('Enter'); await until('the text is shown', () => cc('packet').isVisible()); await wait(1500); }
    const before = got().length;
    if (!review) await send(first);
    else { await cc('send').click(); await until('sent', () => got().length > before); await cc('stop').waitFor({ state: 'hidden' }); await wait(1200); }

    await type('the second question');
    await until('the line warns about earlier replies', async () => /may quote notes/.test(await composer()));
    if (!review) assert.match(await composer(), /No notes attached/);
    await cc('provider').selectOption('perplexity');
    await wait(1500);
    assert.match(await composer(), /Earlier replies in this chat go along and may quote notes\./, 'also after switching the AI');
    await o.shot(`late-mark-line-${review ? 'review' : 'direct'}`);
    await cc('provider').selectOption('codex');
    await wait(1500);

    if (review) { await page.keyboard.press('Escape'); await cc('question').click(); await page.keyboard.press('Enter'); await until('the text is shown', () => cc('packet').isVisible()); await wait(1500); }
    await editUnderneath();
    const sent = got().length;
    if (review) await cc('send').click(); else { await cc('question').click(); await page.keyboard.press('Enter'); }
    await until('the store answered', () => page.evaluate(() => window.asked.length === 1));
    await wait(1500);
    const [ask] = await page.evaluate(() => window.asked);
    assert.equal(ask.changed, 1, 'the earlier question was changed underneath');
    assert.deepEqual([ask.seen, ask.chips, ask.result.ok], review ? [true, false, false] : [false, true, false], JSON.stringify(ask));
    assert.equal(got().length, sent, 'nothing was sent');
    assert.equal(await cc('question').inputValue(), 'the second question', 'the typed question stays');
    assert.match(await composer(), /last message was edited/);
  }
  assert.deepEqual(o.errors, []);
  console.log('passed');
  process.exit(0);
} catch (error) { console.error(error); await o.shot('late-mark-failed').catch(() => {}); process.exit(1); }

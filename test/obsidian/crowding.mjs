// A note that answers a question is still suggested in the 17th chat, in a real Obsidian with other chats left off, as they
// are until someone turns them on. Each question ends with its number, and from "(10)" on that number once dropped the note.
// A number that no note holds no longer does. One task note says 12, so chat 12 is counted as it always was.
// Made-up notes and a stand-in tool only. Run with: node test/obsidian/crowding.mjs   (Linux and xvfb, see harness.mjs)
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'crowding-test-'));
const script = path.join(box, 'script.json');
writeFileSync(script, JSON.stringify({ mode: 'none' }));
const vault = path.join(mkdtempSync(path.join(tmpdir(), 'obsidian-test-')), 'Demo');
cpSync(path.join(root, 'test/obsidian/vault'), vault, { recursive: true });
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, XDG_STATE_HOME: path.join(box, 'state') }, vault, review: false });
const { page } = o;
page.setDefaultTimeout(10000);

try {
  await page.evaluate(async ([id, file]) => {
    const { store } = window.app.plugins.plugins[id];
    await store.setProvider('codex', { file });
    await store.setProvider('claude', { file });
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();

  const seen = [];
  for (let k = 1; k <= 17; k++) {
    const question = `What time does the harbor open on Saturdays? (${k})`;
    await page.evaluate(async ([id, title]) => {
      const { store } = window.app.plugins.plugins[id], made = await store.createPage({ title, goal: '' });
      if (!made.ok) throw new Error(made.message);
      await window.app.workspace.getLeaf(false).setViewState({ type: 'crosscheck-page', active: true, state: { path: made.value } });
    }, [manifest.id, `Held ${k}`]);
    // The whole composer: how it names the notes differs from one design of it to the next.
    const view = page.locator('.workspace-leaf.mod-active .crosscheck-composer');
    await view.locator('[data-cc="question"]').fill(question);
    await wait(1500);
    // The first search also reads the vault, which can take longer on a busy machine.
    for (let i = 0; i < 85 && !(await view.innerText()).includes('Weather policy'); i++) await wait(100);
    seen.push((await view.innerText()).includes('Weather policy'));
    await view.locator('[data-cc="send"]').click();
    await wait(800);
    // Where a newly found note is shown first, it takes a second press.
    if (/press Send again/.test(await view.innerText())) await view.locator('[data-cc="send"]').click();
    // The turn is written once it went, so each later chat has one more saved chat beside it.
    let saved = '';
    for (let i = 0; i < 100 && !saved.includes('· answered ·'); i++, await wait(100))
      saved = await page.evaluate(k => window.app.vault.adapter.read(`Crosscheck/Held ${k}.md`), k);
    assert.match(saved, /· answered ·/, `chat ${k} was sent and answered`);
    console.log(`chat ${k}: ${seen.at(-1) ? 'note suggested' : 'NOTE MISSING'}`);
  }
  assert.deepEqual(seen, Array.from({ length: 17 }, (_, i) => i + 1 !== 12), 'the note was suggested in every chat but the twelfth');
  assert.deepEqual(o.errors, []);
  console.log('ok');
} catch (error) {
  await o.shot('crowding-failed');
  console.error(error);
  process.exitCode = 1;
} finally {
  await o.close();
  rmSync(box, { recursive: true, force: true });
}

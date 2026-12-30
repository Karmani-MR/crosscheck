// The settings window closes while an answer arrives. Electron can then drop events (electron/electron#52964), and no word may be lost by that.
// Run with: node test/ui/closing.mjs   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open, root, wait } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'closing-window-')), script = path.join(box, 'script.json'), PIECES = 40;
process.on('exit', () => rmSync(box, { recursive: true, force: true }));
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, TMPDIR: box } }), { page } = o;
console.log('Obsidian', o.version);
const store = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck.store, arg), [String(fn), arg]);
const until = async (what, check, ms) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await check()) return; throw new Error(`Never: ${what}`); };

let bad = 0;
try {
  await store((s, file) => s.setProvider('perplexity', { file, model: '' }), path.join(root, 'test/fixtures/fake-tool.mjs'));
  // The old way lost words in about one of four closings with separate pieces.
  for (const [grows, times] of [[false, 24], [true, 8]]) for (let n = 1; n <= times; n++) {
    writeFileSync(script, JSON.stringify({ pieces: PIECES, grows }));
    const name = `${grows ? 'One growing block' : 'Many pieces'} ${n}`;
    const at = (await store((s, title) => s.createPage({ title, goal: 'Plan the kayak shop.' }), name)).value;
    await page.evaluate(() => { window.app.setting.open(); window.app.setting.openTabById('crosscheck'); });
    await wait(700);
    // Closed from inside the page, spread over the time an answer takes.
    await page.evaluate(([path, ms]) => {
      const { store } = window.app.plugins.plugins.crosscheck, ask = { path, provider: 'perplexity', model: '', question: 'Which kayak goes first?' };
      const to = store.recipient(ask); void store.preview(ask).then(({ value }) => store.send({ ...ask, packet: value.text, seen: true }, to)).then(sent => { window.sent = sent; });
      window.setTimeout(() => window.app.setting.close(), ms);
    }, [at, Math.round(n / times * 2300)]);
    try {
      await until('it was sent', () => page.evaluate(() => window.sent), 20000);
      // A sign-in check that got lost takes 15 seconds.
      await until('it ended', () => store((s, path) => ![...s.runs].some(r => r.file.path === path), at), 40000);
      const turn = await store(async (s, path) => (await s.parse(await s.app.vault.read(s.file(path)), true)).parsed.page.turns[0], at);
      const text = JSON.stringify(turn), missing = Array.from({ length: PIECES }, (_, i) => `Kayak line ${i + 1}.`).filter(line => !text.includes(line));
      assert.deepEqual([turn.state, missing], ['answered', []]);
      console.log('ok  ', name);
    } catch (error) { bad++; console.log('FAIL', name, String(error.message).replace(/\s+/g, ' ').slice(0, 300)); await store((s, path) => s.stop(path), at); await wait(9500); }
    await page.evaluate(() => { delete window.sent; });
  }
  const left = readdirSync(box).filter(name => name.startsWith('crosscheck-run-'));
  if (left.length) { bad++; console.log('FAIL left behind:', left.join(', ')); }
} finally { await o.close(); }
console.log(bad ? `${bad} FAILED` : 'All passed');
process.exitCode = bad ? 1 : 0;

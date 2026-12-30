// Text that changes in a small pane, out of sight, just before Send. With the real store and a stand-in tool:
// what counts is what the tool was given.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'late-test-')), script = path.join(box, 'script.json'), log = path.join(box, 'log');
writeFileSync(script, JSON.stringify({ mode: 'none' }));
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log } }), { page } = o;
page.setDefaultTimeout(10000);
const call = (name, ...args) => page.evaluate(([id, name, args]) => window.app.plugins.plugins[id].store[name](...args), [manifest.id, name, args]);
const good = async (name, ...args) => { const r = await call(name, ...args); assert.ok(r.ok, `${name}: ${r.message}`); return r.value; };
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(100); } throw new Error(`Timed out: ${what}`); };
/** The texts the tool was given, one for each question. */
const given = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line).prompt) : [];
const cc = name => page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]:visible`).first();
/** Longer than the moment in which Send is ignored because the text has just changed. */
const read = () => wait(1100);
const inSight = name => cc(name).evaluate(el => {
  const a = el.getBoundingClientRect(), b = el.closest('.crosscheck-composer').getBoundingClientRect();
  return a.height > 0 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
});

const tags = [...'abcdef'.repeat(6)].map(c => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('');
const joined = '👨🏾‍💻 🏳️‍🌈 4️⃣ می\u200cنویسم क्\u200dष';
const question = 'Summarize this:\nWhere do they go?\nWho moves them?\nIn the rain?\nAnd in winter?';

const PRESS = {
  click: at => page.mouse.click(at.x, at.y),
  'double click': at => page.mouse.dblclick(at.x, at.y),
  'Enter twice': async () => { await cc('question').focus(); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); },
};
/** Only as far as needed for Send, so what stands below it stays out of sight. */
const press = async how => {
  await cc('send').evaluate(el => { const box = el.closest('.crosscheck-composer'); box.scrollTop += el.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom + 3; });
  await wait(100);
  const { x, y, width, height } = await cc('send').boundingBox();
  await PRESS[how]({ x: x + width / 2, y: y + height / 2 });
};

let number = 0;
const failed = [];
async function test(name, { theme, height, shown, how, paste, holds }) {
  const file = await good('createPage', { title: `Winter storage ${++number}`, goal: 'Keep twelve kayaks dry.' }), before = given().length;
  try {
    await page.evaluate(async ([path, theme, height]) => {
      document.body.classList.remove('theme-dark', 'theme-light');
      document.body.classList.add(theme);
      const { workspace } = window.app, leaf = workspace.getLeaf('tab');
      await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true });
      workspace.setActiveLeaf(leaf, { focus: true });
      Object.assign(leaf.view.containerEl.style, { width: '300px', height: `${height}px`, flex: 'none' });
    }, [file, theme, height]);
    await cc('question').fill(question);
    if (shown) { await cc('preview').click(); await cc('packet').waitFor(); }
    await read();
    await cc('question').evaluate(el => { el.closest('.crosscheck-composer').scrollTop = 0; });
    await good('pasteChat', file, { from: 'Dock', chat: paste });
    const { text } = await good('preview', { path: file, provider: 'codex', model: '', question });
    assert.ok(text.includes(paste));
    if (shown) await until('the open text follows', async () => await cc('packet').inputValue() === text);
    await read();

    await press(how);
    if (holds) {
      await read();
      assert.equal(given().length, before, 'the first press sent something');
      assert.equal(await cc('packet').inputValue(), text);
      assert.match(await cc('notice').innerText(), holds);
      assert.equal(await inSight('notice'), true, 'the notice is in sight');
      await o.shot(`late-${number}`);
      await press('click');
    }
    await until('the tool is asked', () => given().length > before);
    await wait(500);
    assert.deepEqual(given().slice(before), [text]);
    await until('the answer is there', () => /· answered ·/.test(o.read(file)));
    console.log('ok  ', name);
  } catch (error) {
    failed.push(name);
    console.log('FAIL', name, '\n     ', String(error.message).split('\n').filter(Boolean).slice(0, 3).join(' '));
  }
}

try {
  await Promise.all(['codex', 'claude', 'perplexity'].map(id => call('setProvider', id, { file: path.join(root, 'test/fixtures/fake-tool.mjs') })));
  await call('setSettings', { provider: 'codex' });
  await until('Codex is ready', async () => (await call('get')).providers.some(p => p.id === 'codex' && p.state === 'signed-in'));
  const marked = { paste: `New data ${tags} ready`, holds: /The text holds 36 invisible characters in text pasted from Dock\./ };
  for (const theme of ['theme-dark', 'theme-light']) {
    for (const height of [450, 300]) for (const how of Object.keys(PRESS)) for (const shown of [true, false])
      await test(`${theme}, 300 by ${height}, ${how}, text ${shown ? 'open' : 'closed'}: characters that do not show`, { theme, height, shown, how, ...marked });
    await test(`${theme}, 300 by 300, double click, text open: a plain change`, { theme, height: 300, shown: true, how: 'double click', paste: 'New data without marks', holds: /^The chat changed, so the text did too\. Check it, then send\.$/ });
  }
  await test('ordinary emoji, Persian and Hindi with the text closed: one press', { theme: 'theme-dark', height: 450, shown: false, how: 'click', paste: joined });
  assert.deepEqual(o.errors, []);
  assert.deepEqual(failed, []);
  console.log('What changed out of sight is shown before it is sent.');
} catch (error) {
  console.log('page errors:', o.errors);
  throw error;
} finally { await o.close(); rmSync(box, { recursive: true, force: true }); }

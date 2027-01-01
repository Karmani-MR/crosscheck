// Text that changes in a small pane, out of sight, just before Send. With the real store and a stand-in tool:
// what counts is what the tool was given.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fakeServer } from '../fixtures/fake-server.mjs';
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
const visible = at => at.evaluate(el => {
  const a = el.getBoundingClientRect(), b = el.closest('.crosscheck-composer').getBoundingClientRect();
  return a.height > 0 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
});
const inSight = name => visible(cc(name));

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

/** Opens a chat in a small pane of its own. */
const show = async (file, { theme = 'theme-dark', height = 300, shown = false, review = true } = {}) => {
  // Review on shows every text first. A case about what one press does turns it off, as installed.
  await call('setSettings', { review });
  await page.evaluate(async ([path, theme, height]) => {
    document.body.classList.remove('theme-dark', 'theme-light');
    document.body.classList.add(theme);
    const { workspace } = window.app, leaf = workspace.getLeaf('tab');
    await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true });
    workspace.setActiveLeaf(leaf, { focus: true });
    (window.opened ??= []).push(leaf);
    Object.assign(leaf.view.containerEl.style, { width: '300px', height: `${height}px`, flex: 'none' });
  }, [file, theme, height]);
  await cc('question').fill(question);
  if (shown) { await cc('preview').click(); await cc('packet').waitFor(); }
  await read();
};
const build = async file => (await good('preview', { path: file, provider: 'codex', model: '', question })).text;

let number = 0;
const failed = [];
async function attempt(name, run) {
  const file = await good('createPage', { title: `Winter storage ${++number}`, goal: 'Keep twelve kayaks dry.' });
  try {
    await run(file);
    console.log('ok  ', name);
  } catch (error) {
    failed.push(name);
    console.log('FAIL', name, '\n     ', String(error.message).split('\n').filter(Boolean).slice(0, 12).join(' '));
  } finally { await page.evaluate(() => window.release?.()); }
}
const nothingSent = async (before, what) => { await read(); assert.equal(given().length, before, `${what} sent something`); };
const sentOnce = async (before, text, file) => {
  await until('the tool is asked', () => given().length > before);
  await wait(500);
  assert.deepEqual(given().slice(before), [text]);
  await until('the answer is there', () => /· answered ·/.test(o.read(file)));
};
const test = (name, { theme, height, shown, how, paste, holds, review }) => attempt(name, async file => {
    const before = given().length;
    await show(file, { theme, height, shown, review });
    await cc('question').evaluate(el => { el.closest('.crosscheck-composer').scrollTop = 0; });
    await good('pasteChat', file, { from: 'Dock', chat: paste });
    const text = await build(file);
    assert.ok(text.includes(paste));
    if (shown) await until('the open text follows', async () => await cc('packet').inputValue() === text);
    await read();

    await press(how);
    if (holds) {
      await nothingSent(before, 'the first press');
      assert.equal(await cc('packet').inputValue(), text);
      assert.match(await cc('notice').innerText(), holds);
      assert.equal(await inSight('notice'), true, 'the notice is in sight');
      await o.shot(`late-${number}`);
      await press('click');
    }
    await sentOnce(before, text, file);
});

/** From here on the store is slow: it builds the text at once, but gives it back only after `release`. */
const slow = () => page.evaluate(id => {
  const { store } = window.app.plugins.plugins[id], { preview } = store;
  window.waiting = 0;
  const held = new Promise(done => { window.release = () => { store.preview = preview; done(); }; });
  store.preview = async ask => { const result = await preview.call(store, ask); window.waiting++; await held; return result; };
}, manifest.id);
const waits = () => until('the store is asked', () => page.evaluate(() => window.waiting > 0));
const release = async () => { await page.evaluate(() => window.release()); await read(); };
/** The tab opened last is 0, the one before it 1. Obsidian's own order is another one: a new tab goes next to the active one. */
const front = async back => {
  await page.evaluate(back => window.app.workspace.setActiveLeaf(window.opened.at(-1 - back), { focus: true }), back);
  await cc('question').waitFor();
  await wait(200);
};
const close = () => page.evaluate(() => window.app.workspace.activeLeaf.detach());
/** One press that only shows, and one that sends. */
const showsThenSends = async (file, text, words, how = 'click') => {
  const before = given().length;
  await press(how);
  await nothingSent(before, 'the first press');
  assert.match(await cc('notice').innerText(), words);
  assert.equal(await inSight('notice'), true, 'the notice is in sight');
  await press('click');
  await sentOnce(before, text, file);
};
const confirmed = async (file, words) => {
  const before = given().length;
  await press('click');
  await nothingSent(before, 'the first press');
  assert.match(await cc('notice').innerText(), words);
};

try {
  await Promise.all(['codex', 'claude', 'perplexity'].map(id => call('setProvider', id, { file: path.join(root, 'test/fixtures/fake-tool.mjs') })));
  await call('setSettings', { provider: 'codex' });
  // No case here is about notes. With them on, a changed program asks once before going without them.
  await page.evaluate(id => { window.app.plugins.plugins[id].store.notes.choose({ scope: 'off' }); }, manifest.id);
  await until('Codex is ready', async () => (await call('get')).providers.some(p => p.id === 'codex' && p.state === 'signed-in'));
  const marked = { paste: `New data ${tags} ready`, holds: /The text holds 36 invisible characters in text pasted from Dock\./ };
  for (const theme of ['theme-dark', 'theme-light']) {
    for (const height of [450, 300]) for (const how of Object.keys(PRESS)) for (const shown of [true, false])
      await test(`${theme}, 300 by ${height}, ${how}, text ${shown ? 'open' : 'closed'}: characters that do not show`, { theme, height, shown, how, ...marked });
    await test(`${theme}, 300 by 300, double click, text open: a plain change`, { theme, height: 300, shown: true, how: 'double click', paste: 'New data without marks', holds: /^Nothing was sent yet\. The chat changed, so the text did too\. Check it, then send\.$/ });
  }
  await test('ordinary emoji, Persian and Hindi with the text closed: one press', { theme: 'theme-dark', height: 450, shown: false, review: false, how: 'click', paste: joined });

  const found = /36 invisible characters in text pasted from Dock/, before = () => given().length;
  await attempt('slow: the text is edited again after the press', async file => {
    await show(file, { shown: true });
    await cc('packet').fill('Example \u200b text');
    await read();
    const sent = before(), edit = `Second text ${tags}`;
    await slow();
    await press('click');
    await waits();
    await cc('packet').fill(edit);
    await release();
    await nothingSent(sent, 'the press for the first text');
    assert.match(await cc('notice').innerText(), /36 invisible characters/);
    await showsThenSends(file, edit, /36 invisible characters/);
  });
  await attempt('slow: another tab with the chat comes to the front after the press', async file => {
    await show(file);
    await show(file);
    await good('pasteChat', file, { from: 'Dock', chat: tags });
    await read();
    const sent = before(), text = await build(file);
    await slow();
    await press('click');
    await waits();
    await front(1);
    await release();
    await nothingSent(sent, 'the press in the first tab');
    await o.shot('late-other-tab');
    await showsThenSends(file, text, found);
  });
  await attempt('slow: the text is shown in a tab that is behind another one by then', async file => {
    await show(file, { shown: true });
    await show(file);
    await good('pasteChat', file, { from: 'Dock', chat: 'New data without marks' });
    await read();
    const text = await build(file);
    await slow();
    await cc('question').fill(question);
    await cc('preview').click();
    await waits();
    await front(1);
    await release();
    await showsThenSends(file, text, /The chat changed/);
  });
  await attempt('slow: a double click', async file => {
    await show(file);
    await good('pasteChat', file, { from: 'Dock', chat: tags });
    await read();
    const sent = before(), text = await build(file);
    await slow();
    await press('double click');
    await waits();
    await release();
    await nothingSent(sent, 'the double click');
    assert.match(await cc('notice').innerText(), found);
    assert.equal(await inSight('notice'), true);
    await press('click');
    await sentOnce(sent, text, file);
  });
  await attempt('slow: the tab is closed after the press', async file => {
    await good('pasteChat', file, { from: 'Dock', chat: tags });
    await show(file);
    const text = await build(file), sent = before();
    await confirmed(file, found);
    await slow();
    await press('click');
    await waits();
    await close();
    await release();
    await nothingSent(sent, 'the closed tab');
    assert.ok((await page.locator('.notice').allTextContents()).some(words => words.includes('was not sent. It is kept there.')));
    await show(file);
    await showsThenSends(file, text, found);
  });
  await attempt('a tab that was behind another one shows the characters again', async file => {
    await good('pasteChat', file, { from: 'Dock', chat: tags });
    await show(file);
    await confirmed(file, found);
    await front(1);
    await front(0);
    await showsThenSends(file, await build(file), found);
  });

  /** An edit that is out of date, because `chat` was pasted after it. */
  const outdated = async (file, chat) => {
    await cc('packet').fill('ONLY THIS');
    if (chat) await good('pasteChat', file, { from: 'Dock', chat });
    await read();
    await cc('start-again').click();
    await until('the new text is there', async () => await cc('packet').inputValue() === await build(file));
  };
  await attempt('start again after the chat changed: the new text is shown first', async file => {
    await show(file, { shown: true });
    await outdated(file, 'New data without marks');
    assert.equal(await inSight('notice'), true, 'the notice is in sight');
    await o.shot('late-start-again');
    await read();
    const text = await build(file), sent = before();
    await page.keyboard.press('Enter');
    await nothingSent(sent, 'Enter');
    assert.match(await cc('notice').innerText(), /The chat changed/);
    assert.equal(await inSight('notice'), true, 'the notice is in sight');
    await page.keyboard.press('Enter');
    await sentOnce(sent, text, file);
  });
  await attempt('start again in one tab: the other one shows the new text first too', async file => {
    await show(file, { shown: true });
    await show(file, { shown: true });
    await outdated(file, 'New data without marks');
    await front(1);
    await read();
    await showsThenSends(file, await build(file), /The chat changed/);
  });
  await attempt('start again with the chat as it was: one press', async file => {
    await show(file, { shown: true });
    const text = await build(file), sent = before();
    await outdated(file);
    await read();
    await page.keyboard.press('Enter');
    await sentOnce(sent, text, file);
  });
  // Between the press and the run, somebody changes who would get it.
  const tool = path.join(root, 'test/fixtures/fake-tool.mjs'), second = path.join(box, 'second.mjs');
  writeFileSync(second, `#!/usr/bin/env node\nprocess.env.FAKE_TOOL_LOG += '.second';\nawait import(${JSON.stringify(pathToFileURL(tool).href)});\n`, { mode: 0o755 });
  const servers = [await fakeServer(), await fakeServer()];
  /** How many questions each of them was given so far. */
  const lines = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').length - 1 : 0;
  const reached = () => ({ 'first tool': lines(log), 'second tool': lines(`${log}.second`), 'first server': servers[0].asked.length, 'second server': servers[1].asked.length });
  const since = then => Object.entries(reached()).flatMap(([who, count]) => Array(count - then[who]).fill(who));
  const inStore = (act, arg) => page.evaluate(([id, act, arg]) => (0, eval)(`(${act})`)(window.app.plugins.plugins[id].store, arg), [manifest.id, String(act), arg]);
  /** Holds what a press starts, at one of its waits. */
  const HOLD = {
    'while the text is built': store => {
      const { preview } = store;
      window.saving = false;
      store.preview = async ask => { store.preview = preview; const done = await preview.call(store, ask); window.saving = true; await new Promise(go => { window.resume = go; }); return done; };
    },
    'before the note is read': store => {
      const { edit } = store;
      window.saving = false;
      store.edit = async (...args) => { store.edit = edit; window.saving = true; await new Promise(done => { window.resume = done; }); return edit.apply(store, args); };
    },
    'after the note is written': store => {
      const { edit } = store;
      window.saving = false;
      store.edit = async (...args) => { store.edit = edit; const done = await edit.apply(store, args); window.saving = true; await new Promise(go => { window.resume = go; }); return done; };
    },
    'while the chat gets its name': store => {
      const { nameChat } = store;
      window.saving = false;
      store.nameChat = async (...args) => { store.nameChat = nameChat; await nameChat.apply(store, args); window.saving = true; await new Promise(done => { window.resume = done; }); };
    },
  };
  const WHY = /^The settings of .+ changed after you pressed Send, so your question was not sent\.$/;
  const turns = file => inStore((store, file) => new Promise(done => { const off = store.watch(file, view => { if (view.status !== 'ready') return; done(view.page.turns); setTimeout(() => off()); }); }), file);
  const own = (name, server = servers[0]) => good('saveOwn', { kind: 'server', name, url: server.url }, 'stand-in:small');
  const start = async (file, when, provider = 'codex') => {
    await show(file, { review: false });
    if (provider !== 'codex') await cc('provider').selectOption(provider);
    await read();
    await inStore(HOLD[when]);
    await press('click');
    await until('the save is held', () => page.evaluate(() => window.saving));
  };
  const back = async () => { await call('setProvider', 'codex', { file: tool, model: '', memory: false }); await call('setSettings', { provider: 'codex' }); await read(); };
  for (const [what, when, change, by] of [
    ['its program', 'while the text is built', () => call('setProvider', 'codex', { file: second })],
    ['its model', 'while the text is built', () => call('setProvider', 'codex', { model: 'stand-in-large' })],
    ['its memory', 'while the text is built', () => call('setProvider', 'codex', { memory: true })],
    ['its program', 'before the note is read', () => call('setProvider', 'codex', { file: second })],
    ['its program', 'after the note is written', () => call('setProvider', 'codex', { file: second })],
    ['its program', 'while the chat gets its name', () => call('setProvider', 'codex', { file: second })],
    ['its model', 'before the note is read', () => call('setProvider', 'codex', { model: 'stand-in-large' })],
    ['its memory', 'before the note is read', () => call('setProvider', 'codex', { memory: true })],
    ['its memory', 'after the note is written', () => call('setProvider', 'codex', { memory: true })],
    // The store refuses both of these during a run. That must not be all that keeps the text back.
    ['its address', 'before the note is read', async id => {
      const refused = await call('saveOwn', { kind: 'server', name: 'Address', url: servers[1].url }, 'stand-in:small', id);
      assert.match(refused.message, /still answering/);
      await inStore((store, [id, url]) => { store.own = store.own.map(ai => ai.id === id ? { ...ai, url, setup: { ...ai.setup, url } } : ai); }, [id, servers[1].url]);
    }, 'Address'],
    ['an added AI is removed', 'after the note is written', async id => {
      assert.match((await call('removeOwn', id)).message, /still answering/);
      await inStore((store, id) => { store.own = store.own.filter(ai => ai.id !== id); }, id);
    }, 'Removed'],
  ]) await attempt(`slow, ${when}: ${what}${by === 'Removed' ? '' : ' changes'}`, async made => {
    const file = when.includes('name') ? await good('newChat') : made, id = by && await own(by), asked = reached();
    // Both added-AI cases replace only the in-memory list to simulate a change
    // during a run. Keep the original objects so the next save agrees with disk.
    if (by) await inStore(store => {
      const original = store.own;
      window.restoreOwn = () => { store.own = original; };
    });
    try {
      await start(file, when, id);
      await change(id);
      await page.evaluate(() => window.resume());
      await read();
      assert.deepEqual(since(asked), [], 'nobody is asked');
      const error = page.locator('.workspace-leaf.mod-active .crosscheck-error:visible');
      assert.match(await error.innerText(), WHY);
      assert.equal(await visible(error), true, 'the sentence is in sight');
      assert.equal(await cc('question').inputValue(), question, 'the question is kept');
      const shown = await page.evaluate(() => window.app.workspace.activeLeaf.view.getState().path);
      // Only a question that was in the note already leaves a turn there, and that one says why nobody got it.
      const kept = ['after the note is written', 'while the chat gets its name'].includes(when) ? ['failed'] : [];
      assert.deepEqual((await turns(shown)).map(t => t.state), kept);
      if (kept.length) assert.match((await turns(shown))[0].message, WHY);
      if (what === 'its program' && when.startsWith('after')) await o.shot('late-recipient');
      if (by) return;
      // Asked again, it goes where the settings point now. The first press may show the text once more.
      await press('click');
      await read();
      if (!since(asked).length) await press('click');
      await until('it is asked', () => since(asked).length > 0);
      await until('the answer is there', () => /· answered ·/.test(o.read(shown)));
      assert.deepEqual((await turns(shown)).map(t => [t.state, t.question]), [...kept, 'answered'].map(state => [state, question]), 'one new turn');
      assert.equal(await cc('question').inputValue(), '');
      assert.deepEqual(since(asked), [what === 'its program' ? 'second tool' : 'first tool']);
    } finally {
      await page.evaluate(() => window.resume?.());
      if (by) await page.evaluate(() => { window.restoreOwn(); window.restoreOwn = undefined; });
      await back();
    }
  });
  await attempt('slow, before the note is read: a check of the same AI and its answers elsewhere change nothing', async file => {
    const sent = before(), text = await build(file);
    await start(file, 'before the note is read');
    await inStore(store => store.savePrefs(store.provider('codex'), { answeredAt: Date.now(), typed: ['other'], listed: ['other'] }));
    await page.evaluate(() => window.resume());
    await sentOnce(sent, text, file);
  });
  await Promise.all(servers.map(server => server.close()));
  assert.deepEqual(o.errors, []);
  assert.deepEqual(failed, []);
  console.log('What changed out of sight is shown before it is sent.');
} catch (error) {
  console.log('page errors:', o.errors);
  throw error;
} finally { await o.close(); rmSync(box, { recursive: true, force: true }); }

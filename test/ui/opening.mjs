// What was asked for opens at once, unless the user has moved on while it was being saved. A real Obsidian with a stand-in store.
// Run with: node test/ui/opening.mjs [light]   (Linux and xvfb, see test/obsidian/harness.mjs)
// Every case starts from the same note and all of them run, so one failure does not hide the next.
import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';

const look = process.argv.includes('light') ? 'light' : 'dark';
const o = await open({ entry: 'test/ui/main.ts', dark: look === 'dark' });
const { page } = o, keys = page.keyboard;
page.setDefaultTimeout(8000);

const NOTE = 'Trailer.md', CHAT = 'Crosscheck/New chat.md', SAMPLE = 'Crosscheck/Sample pick a booking system.md';
const fake = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck.fake, arg), [String(fn), arg]);
const calls = name => fake((f, name) => f.calls.filter(c => c[0] === name).map(c => c[1]), name);
const command = id => page.evaluate(id => { window.app.commands.executeCommandById(`crosscheck:${id}`); }, id);
const cc = name => page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]:visible`).first();
const listed = name => page.locator('.crosscheck-list button:visible', { hasText: name }).first();
const notice = page.locator('.notice', { hasText: 'is ready' });
/** The field with the focus, and the path its view shows. */
const at = () => page.evaluate(() => {
  const el = document.activeElement, view = window.app.workspace.activeLeaf.view;
  return [el.dataset.cc ?? (el.closest('.cm-editor') ? 'note' : el.tagName), view.path ?? view.file?.path];
});
const arrives = async want => { for (let i = 0; i < 40 && String(await at()) !== String(want); i++) await wait(50); assert.deepEqual(await at(), want); };
const note = (path = NOTE) => page.evaluate(path => window.app.workspace.getLeavesOfType('markdown').find(l => l.view.file?.path === path)?.view.editor.getValue(), path);
const goToNote = (path = NOTE) => page.evaluate(async path => {
  const { workspace, vault } = window.app;
  const leaf = workspace.getLeavesOfType('markdown').find(l => l.view.file?.path === path) ?? workspace.getLeaf('tab');
  await leaf.openFile(vault.getFileByPath(path) ?? await vault.create(path, ''), { active: true });
  workspace.setActiveLeaf(leaf, { focus: true });
  leaf.view.editor.focus();
}, path);

/** Holds the next call of the store until the returned function is called, like a slow disk. */
const hold = async name => {
  await fake((f, name) => {
    const real = f[name].bind(f), done = new Promise(go => { f.go = go; });
    f.waits = false;
    f[name] = async (...args) => { f.waits = true; await done; delete f[name]; return real(...args); };
  }, name);
  return async () => { await fake(f => f.go()); await wait(500); };
};
const held = async () => { for (let i = 0; i < 50 && !(await fake(f => f.waits)); i++) await wait(50); assert.ok(await fake(f => f.waits), 'nothing waits'); };

const failed = [];
async function test(name, run) {
  try {
    await page.evaluate(async note => {
      const { app } = window, { workspace, vault } = app;
      document.querySelectorAll('.notice').forEach(el => el.click());
      const file = vault.getFileByPath(note) ?? await vault.create(note, '');
      // Saved empty first, or a tab that closes brings its text back.
      for (const { view } of workspace.getLeavesOfType('markdown')) if (view.file === file) { view.editor.setValue(''); await view.save(); }
      const leaves = [];
      workspace.iterateRootLeaves(leaf => { leaves.push(leaf); });
      workspace.iterateAllLeaves(leaf => { if (leaf.view.containerEl.ownerDocument !== document) leaves.push(leaf); });
      const keep = workspace.getLeaf('tab');
      await keep.openFile(file, { active: true });
      for (const leaf of [...leaves.filter(leaf => leaf !== keep), ...workspace.getLeavesOfType('crosscheck-assistant')]) leaf.detach();
      keep.view.editor.setValue('');
    }, NOTE);
    // What was typed in a chat outlives its tab, so the note goes too.
    await fake(async (f, made) => {
      const { vault } = window.app;
      f.calls = []; f.tasks = [];
      for (const path of made) { f.pages.delete(path); const file = vault.getFileByPath(path); if (file) await vault.delete(file); }
      f.emit();
    }, [CHAT, SAMPLE, 'Crosscheck/Trailer.md', 'Crosscheck/Quote.md', 'Crosscheck/Winter plan.md']);
    await command('open-list');
    await wait(300);
    await goToNote();
    await wait(200);
    await run();
    console.log('ok  ', name);
  } catch (error) {
    failed.push(name);
    console.log('FAIL', name, '\n    ', String(error.message ?? error).split('\n').slice(0, 14).join('\n     '));
    await fake(f => f.go?.());
    await keys.press('Escape');
  }
}

const palette = async name => { await keys.press('Control+p'); await page.locator('.prompt-input').waitFor(); await keys.type(`Crosscheck: ${name}`); await wait(150); await keys.press('Enter'); };
const PALETTE = () => palette('New chat');
const HOTKEY = () => keys.press('Control+Shift+9');
const LIST = () => listed('New chat').click();

try {
  await page.evaluate(() => { window.app.hotkeyManager.setHotkeys('crosscheck:new-page', [{ modifiers: ['Mod', 'Shift'], key: '9' }]); });

  for (const [how, ask] of [['the command palette', PALETTE], ['a hotkey in a note', HOTKEY], ['the list', LIST], ['two clicks in the list', () => listed('New chat').dblclick()]])
    for (const slow of [false, true]) await test(`New chat from ${how} opens with the cursor in the question${slow ? ', also after a slow save' : ''}`, async () => {
      const go = slow && await hold('newChat');
      await ask();
      if (go) { await held(); await wait(400); await go(); }
      await arrives(['question', CHAT]);
      await keys.type('Where do they go?');
      assert.equal(await cc('question').inputValue(), 'Where do they go?');
      assert.equal(await notice.count(), 0);
      assert.equal(await page.evaluate(() => window.app.workspace.getLeavesOfType('crosscheck-page').length), 1);
    });

  const inNote = () => page.locator('.workspace-leaf .cm-content:visible').first().click();
  const pages = () => page.evaluate(() => window.app.workspace.getLeavesOfType('crosscheck-page').length);
  const beside = path => page.evaluate(async path => { await window.app.workspace.ensureSideLeaf('crosscheck-assistant', 'right', { active: true, reveal: true, state: { path } }); }, path);
  const task = async () => {
    await page.evaluate(async () => { const { vault } = window.app; if (!vault.getFolderByPath('Tasks')) await vault.createFolder('Tasks'); if (!vault.getFileByPath('Tasks/Quote.md')) await vault.create('Tasks/Quote.md', 'Ask for a quote'); });
    await fake(f => { f.tasks = [{ path: 'Tasks/Quote.md', title: 'Quote', provider: 'codex' }]; f.emit(); });
    await page.locator('[data-task]:visible').click();
  };
  const ways = [
    ['New chat', 'newChat', LIST, 'New chat', CHAT],
    ['New chat from a hotkey', 'newChat', HOTKEY, 'New chat', CHAT],
    ['the sample', 'createSample', () => palette('Open a sample chat'), 'Sample pick a booking system', SAMPLE],
    ['a chat from a note', 'startFromNote', () => palette('Start a chat from this note'), 'Trailer', 'Crosscheck/Trailer.md'],
    ['a chat from a task', 'startFromNote', task, 'Quote', 'Crosscheck/Quote.md', 'Do what the goal asks.'],
    ['the assistant without a chat', 'newChat', () => palette('Open the assistant'), 'New chat', CHAT],
    ['New chat in the assistant', 'newChat', async () => { await beside('Crosscheck/Pick a booking system.md'); await page.locator('[data-cc="new-here"]:visible').click(); }, 'New chat', CHAT],
  ];
  for (const [what, call, ask, name, path, question = ''] of ways) {
    await test(`${what}: a line that is typed in a note stays there, nothing is sent, and a notice opens the chat`, async () => {
      const go = await hold(call);
      await ask();
      await held();
      if (ask !== HOTKEY) await inNote();
      await keys.type('Call the ');
      await go();
      await keys.type('welder');
      await keys.press('Enter');
      await keys.type('today');
      await wait(300);
      assert.deepEqual([await at(), await note(), await calls('send'), await pages()], [['note', NOTE], 'Call the welder\ntoday', [], 0]);
      assert.match(await notice.innerText(), new RegExp(`^"${name}" is ready\\. It is in your list of chats\\.\\s+Open the chat$`));
      if (what === 'New chat') await o.shot(`opening-notice-${look}`);
      await notice.getByRole('button', { name: 'Open the chat' }).click();
      await arrives(['question', path]);
      assert.equal(await cc('question').inputValue(), question);
      await notice.waitFor({ state: 'detached' });
      if (question) await cc('packet').waitFor();
      assert.deepEqual(await calls('send'), []);
    });
    if (ask !== HOTKEY) await test(`${what}: opens after a slow save when nothing else was done`, async () => {
      const go = await hold(call);
      await ask();
      await held();
      await wait(300);
      await go();
      await arrives(['question', path]);
      assert.equal(await cc('question').inputValue(), question);
      assert.equal(await notice.count(), 0);
    });
  }

  // Without a word being typed.
  const moves = {
    'another note': async () => { await page.locator('.workspace-tab-header', { hasText: 'Second' }).first().click(); },
    'another field': async () => { await page.locator('.crosscheck-list input:visible, .workspace-leaf .inline-title:visible').first().click(); },
    'a dialog': async () => { await keys.press('Control+o'); await page.locator('.prompt-input').waitFor(); },
    'a menu': async () => { await page.locator('.mod-root .workspace-tab-header', { hasText: 'Trailer' }).click({ button: 'right' }); await page.locator('.menu').waitFor(); },
  };
  for (const [where, go] of Object.entries(moves)) await test(`New chat: whoever goes to ${where} keeps it`, async () => {
    await page.evaluate(async () => { const { vault, workspace } = window.app; await workspace.getLeaf('tab').openFile(vault.getFileByPath('Second.md') ?? await vault.create('Second.md', ''), { active: false }); });
    await goToNote();
    const done = await hold('newChat');
    await LIST();
    await held();
    await go();
    await wait(200);
    const before = await at();
    await done();
    assert.deepEqual([await at(), await pages(), await notice.count()], [before, 0, 1]);
    if (where === 'a dialog' || where === 'a menu') { assert.equal(await page.locator('.prompt-input, .menu').count(), 1); await keys.press('Escape'); }
  });

  await test('New chat: the settings keep a folder that is being typed, and it is saved whole', async () => {
    const go = await hold('newChat');
    await HOTKEY();
    await held();
    const s = await o.openSettings();
    try {
      const folder = s.getByPlaceholder('Vault folder').first();
      await folder.click();
      await s.keyboard.press('Control+a');
      await s.keyboard.type('Kayak');
      await go();
      await s.keyboard.type(' chats');
      assert.deepEqual([await folder.inputValue(), await calls('setSettings'), await pages()], ['Kayak chats', [], 0]);
      await s.keyboard.press('Tab');
      assert.deepEqual(await calls('setSettings'), [{ folder: 'Kayak chats' }]);
    } finally { await o.closeSettings(); }
  });

  await test('New chat twice while the first is saved: one opens, and no notice stays', async () => {
    const go = await hold('newChat');
    await HOTKEY();
    await held();
    await HOTKEY();
    await wait(200);
    await go();
    await arrives(['question', CHAT]);
    await notice.waitFor({ state: 'detached' });
    assert.equal(await pages(), 1);
  });

  // None of these has a key press in the note, and the cursor is back in it when the save ends.
  const editor = page.locator('.workspace-leaf .cm-content:visible').first();
  const select = (from, to) => page.evaluate(([from, to]) => window.app.workspace.activeEditor.editor.setSelection({ line: 0, ch: from }, { line: 0, ch: to }), [from, to]);
  /** The middle of a place in the first line. */
  const spot = ch => page.evaluate(ch => { const { left, top, bottom } = window.app.workspace.activeEditor.editor.cm.coordsAtPos(ch); return [left, (top + bottom) / 2]; }, ch);
  const menu = async name => { await page.mouse.click(...await spot(6), { button: 'right' }); await page.locator('.menu-item', { hasText: name }).first().click(); await page.locator('.menu').waitFor({ state: 'detached' }); };
  const back = () => page.evaluate(path => {
    const { workspace } = window.app, leaf = workspace.getLeavesOfType('markdown').find(l => l.view.file?.path === path);
    workspace.setActiveLeaf(leaf, { focus: true });
    leaf.view.editor.focus();
  }, NOTE);
  const silent = {
    'pastes from the menu': [async () => { await page.evaluate(() => { window.require('electron').clipboard.writeText('soon '); }); await select(5, 5); await menu(/^Paste$/); }, /soon /],
    'cuts from the menu': [() => menu(/^Cut$/), /^Call welder$/],
    'drags words': [async () => { await page.mouse.move(...await spot(7)); await page.mouse.down(); await page.mouse.move(...await spot(12), { steps: 5 }); await page.mouse.move(...await spot(15), { steps: 5 }); await page.mouse.up(); }, /^Call welderthe $/],
    'dictates, and only the change itself is reported': [() => page.evaluate(() => { document.execCommand('insertText', false, 'our '); }), /our /],
    'clicks at another place in the same note': [async () => { await page.mouse.click(...await spot(2)); }, /^Call the welder$/],
    'types in a second window and comes back': [async () => {
      const other = page.context().pages().find(p => p !== page && p.url() === 'about:blank');
      await other.locator('.cm-content').click();
      await other.keyboard.type('Two oars');
      assert.equal(await note('Second.md'), 'Two oars');
      await back();
    }, /^Call the welder$/],
    'types in the settings and comes back': [async () => {
      const s = await o.openSettings();
      await s.getByPlaceholder('Vault folder').first().click();
      await s.keyboard.press('End');
      await o.closeSettings();
      await back();
    }, /^Call the welder$/],
  };
  for (const [what, [act, text]] of Object.entries(silent)) await test(`New chat: whoever ${what} has moved on, and nothing is sent`, async () => {
    if (what.includes('second window')) {
      await page.evaluate(async () => {
        const { vault, workspace } = window.app, file = vault.getFileByPath('Second.md') ?? await vault.create('Second.md', '');
        await vault.modify(file, '');
        await workspace.openPopoutLeaf().openFile(file);
      });
      await wait(800);
      await back();
    }
    await editor.click();
    await keys.type('Call the welder');
    await select(5, 9);
    const go = await hold('newChat');
    await HOTKEY();
    await held();
    await act();
    await wait(200);
    const before = await note();
    assert.match(before, text);
    assert.equal(await page.evaluate(() => activeDocument === document && !!document.activeElement.closest('.cm-editor')), true);
    await go();
    assert.deepEqual([await at(), await note(), await pages(), await notice.count()], [['note', NOTE], before, 0, 1]);
    await keys.press('Control+End');
    await keys.type(' today');
    await keys.press('Enter');
    await wait(300);
    assert.deepEqual([await note(), await calls('send')], [`${before} today\n`, []]);
  });

  // This covers sending only. The words themselves can be lost while Obsidian swaps the tab (issue #8).
  await test('New chat: words that are typed while its tab opens are not sent', async () => {
    // Obsidian itself can be slow too, after the chat was saved.
    await page.evaluate(() => {
      const { workspace } = window.app, real = workspace.revealLeaf;
      workspace.revealLeaf = async function (leaf) { delete workspace.revealLeaf; await new Promise(go => { window.reveal = go; }); return real.call(this, leaf); };
    });
    await HOTKEY();
    await page.waitForFunction(() => window.reveal);
    await keys.type('Call the ');
    await page.evaluate(() => { window.reveal(); delete window.reveal; });
    await wait(300);
    await keys.type('welder');
    await keys.press('Enter');
    await wait(300);
    assert.notEqual((await at())[0], 'question');
    assert.deepEqual([await calls('send'), await fake((f, path) => f.pages.has(path), CHAT)], [[], true]);
  });

  for (const moved of [false, true]) await test(`a chat that could not be saved says so${moved ? ', also to someone who has moved on' : ''}`, async () => {
    const go = await hold('newChat');
    await fake(f => { const held = f.newChat; f.newChat = async () => { await held(); return { ok: false, message: 'The chat could not be created. The disk is full.' }; }; });
    try {
      await LIST();
      await held();
      if (moved) { await inNote(); await keys.type('Call the welder'); }
      await go();
      await page.locator('.notice', { hasText: 'The disk is full.' }).waitFor();
      assert.deepEqual([await pages(), await note()], [0, moved ? 'Call the welder' : '']);
    } finally { await fake(f => { delete f.newChat; }); }
  });

  await test('a click on the words of the notice only takes it away, and what is typed next stays in the note', async () => {
    const go = await hold('newChat');
    await HOTKEY();
    await held();
    await keys.type('Call the ');
    await go();
    await notice.getByText('It is in your list of chats.').click();
    await notice.waitFor({ state: 'detached' });
    await wait(300);
    await keys.type('welder');
    await keys.press('Enter');
    await keys.type('today');
    await wait(300);
    assert.deepEqual([await at(), await note(), await calls('send'), await pages()], [['note', NOTE], 'Call the welder\ntoday', [], 0]);
  });

  await test('the notice opens its chat by keyboard, also under a new name', async () => {
    const go = await hold('newChat');
    await HOTKEY();
    await held();
    await keys.type('Call the welder');
    await go();
    assert.equal(await note(), 'Call the welder');
    await fake(f => f.rename('Crosscheck/New chat.md', 'Crosscheck/Winter plan.md'));
    await notice.getByRole('button', { name: 'Open the chat' }).focus();
    await o.shot(`opening-notice-focus-${look}`);
    await keys.press('Enter');
    await arrives(['question', 'Crosscheck/Winter plan.md']);
    assert.equal(await note(), undefined);
  });

  // An answer that is pasted, and an AI that is added.
  const DEMO = 'Crosscheck/Pick a booking system.md';
  const pasting = async () => {
    await listed('Pick a booking system').click();
    await arrives(['question', DEMO]);
    const go = await hold('pasteChat');
    await command('paste-chat');
    await page.locator('.crosscheck-modal').waitFor();
    await keys.type('ChatGPT');
    await keys.press('Tab');
    await keys.type('Use the old barn.');
    await keys.press('Control+Enter');
    await held();
    return go;
  };
  const pasted = page.locator('.workspace-leaf.mod-active [data-state="pasted"]:visible');
  const added = page.locator('.notice', { hasText: 'Added to "Pick a booking system".' });
  const turns = () => fake((f, path) => f.pages.get(path).view.page.turns.filter(t => t.state === 'pasted').length, DEMO);

  await test('a pasted answer is shown, also after a slow save', async () => {
    const before = await turns(), go = await pasting();
    await wait(300);
    await go();
    await page.locator('.crosscheck-modal').waitFor({ state: 'detached' });
    // Obsidian puts the cursor back where it was when a dialog closes.
    assert.deepEqual(await at(), ['question', DEMO]);
    assert.ok(await pasted.last().evaluate(el => { const { top, bottom } = el.getBoundingClientRect(), page = el.closest('.view-content').getBoundingClientRect(); return top < page.bottom && bottom > page.top; }), 'the answer is out of sight');
    assert.deepEqual([await turns(), await added.count()], [before + 1, 0]);
  });

  await test('a pasted answer: a question that is typed after the dialog was closed stays whole, and nothing is sent', async () => {
    const before = await turns(), go = await pasting();
    await keys.press('Escape');
    await cc('question').click();
    await keys.type('Where do ');
    await go();
    await keys.type('they go?');
    await wait(200);
    assert.deepEqual([await at(), await cc('question').inputValue()], [['question', DEMO], 'Where do they go?']);
    assert.deepEqual([await turns(), await pasted.count() > 0, await added.count(), await calls('send')], [before + 1, true, 1, []]);
    await keys.press('Control+a'); await keys.press('Delete');
  });

  await test('a pasted answer: half the name of another model is not used', async () => {
    const go = await pasting();
    await keys.press('Escape');
    await cc('model').selectOption({ label: 'Another model…' });
    await keys.type('large');
    await go();
    await keys.type('_9');
    assert.deepEqual([await at(), await page.evaluate(() => document.activeElement.value)], [['model', DEMO], 'large_9']);
    assert.deepEqual([await added.count(), await calls('send')], [1, []]);
    await keys.press('Escape');
  });

  const adding = async s => {
    const form = s.locator('.crosscheck-own-form');
    await form.getByRole('button', { name: 'Add an AI' }).click();
    await form.locator('select:not(.is-measuring)').selectOption({ label: 'Ollama' });
    await form.locator('[data-own="name"]').fill('Shop computer');
    const go = await hold('saveOwn');
    await form.getByRole('button', { name: 'Save' }).click();
    await held();
    return go;
  };
  const focused = s => s.evaluate(() => document.activeElement.textContent);

  await test('an added AI: the cursor goes back to "Add an AI", also after a slow save', async () => {
    const s = await o.openSettings();
    try {
      const go = await adding(s);
      await go();
      assert.equal(await focused(s), 'Add an AI');
    } finally { await fake(f => { f.removeOwn('own-00000001'); }); await o.closeSettings(); }
  });

  for (const [how, type] of [['typed', (s, folder) => folder.click().then(() => s.keyboard.press('Control+a')).then(() => s.keyboard.type('Boat'))],
    ['dictated', (s, folder) => folder.evaluate(el => { el.focus(); el.select(); document.execCommand('insertText', false, 'Boat'); })]]) await test(`an added AI: a folder that is being ${how} is saved once, whole`, async () => {
    const s = await o.openSettings();
    try {
      const go = await adding(s), folder = s.getByPlaceholder('Vault folder').first();
      await type(s, folder);
      await go();
      assert.deepEqual([await folder.inputValue(), await calls('setSettings')], ['Boat', []]);
      await s.keyboard.type(` chats ${how}`);
      await s.keyboard.press('Tab');
      assert.deepEqual(await calls('setSettings'), [{ folder: `Boat chats ${how}` }]);
      await s.locator('[data-provider="own-00000001"]').waitFor();
      assert.equal(await s.locator('[data-own="name"]').count(), 0);
    } finally { await fake(f => { f.removeOwn('own-00000001'); }); await o.closeSettings(); }
  });
  assert.deepEqual(o.errors, []);
} finally { await o.close(); }
if (failed.length) { console.log(`\n${failed.length} failed`); process.exit(1); }
console.log('Nothing opens over what the user is doing.');

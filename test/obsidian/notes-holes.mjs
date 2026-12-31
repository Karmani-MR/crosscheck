// Ways in which notes could go out, or stay out, without him knowing. Each was found by a review. A real Obsidian with the real store and a stand-in tool that writes down exactly what it got. All notes are made up.
// Run with: node test/obsidian/notes-holes.mjs [part of a name]
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, released, root, wait } from './harness.mjs';

const only = process.argv[2] ?? '', box = mkdtempSync(path.join(tmpdir(), 'notes-holes-')), script = path.join(box, 'script.json'), log = path.join(box, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: path.join(box, 'state') }, tool = path.join(root, 'test/fixtures/fake-tool.mjs');
const says = more => writeFileSync(script, JSON.stringify({ mode: 'none', ...more }));
says();
const got = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
const until = async (what, is, tries = 100) => { for (let i = 0; i < tries; i++) { if (await is()) return; await wait(100); } throw new Error(`Timed out: ${what}`); };
const NOTES = { 'Shop/Rain.md': '# Rain\n\nA kayak tour is cancelled without cost when there is thunder. MARK-RAIN', 'Private/Diary.md': 'A kayak tour of my own. MARK-PRIVATE', 'Templates/Tour.md': 'A kayak tour. MARK-TEMPLATE' };
const RAIN = 'Shop/Rain.md', ASK = 'What does the kayak tour cost when there is thunder?', LINE = 'MARK-RAIN';

const o = await open({ env }), { page } = o;
page.setDefaultTimeout(6000);
for (const [name, text] of Object.entries(NOTES)) { mkdirSync(path.join(o.vault, path.dirname(name)), { recursive: true }); writeFileSync(path.join(o.vault, name), text); }
await until('Obsidian lists the notes', () => page.evaluate(names => names.every(name => app.vault.getAbstractFileByPath(name)), Object.keys(NOTES)));
const store = (work, arg) => page.evaluate(([id, source, arg]) => (0, eval)(`(${source})`)(app.plugins.plugins[id].store, arg), [manifest.id, String(work), arg]);
const notes = (work, arg) => page.evaluate(([id, source, arg]) => (0, eval)(`(${source})`)(app.plugins.plugins[id].store.notes, arg), [manifest.id, String(work), arg]);
await store((store, file) => { for (const id of ['codex', 'claude']) store.setProvider(id, { file }); }, tool);

/** One view, by the order in which it was opened. */
const show = async (path, split = false) => {
  const n = await page.evaluate(async ([path, split]) => { const { workspace } = app, leaf = workspace.getLeaf(split ? 'split' : 'tab'); await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true }); workspace.setActiveLeaf(leaf, { focus: true }); const n = (window.views ??= []).push(leaf) - 1; leaf.view.containerEl.dataset.hole = n; return n; }, [path, split]);
  const at = name => page.locator(`[data-hole="${n}"] [data-cc="${name}"]`).first(), all = () => page.locator(`[data-hole="${n}"] .crosscheck-composer`).innerText();
  await at('question').waitFor();
  await wait(600);
  const press = async (times = 1) => { for (let i = 0; i < times; i++) { if (!await at('send').isVisible()) return; await at('send').click({ force: true }); await wait(1000); if (await at('as-edited').isVisible()) { await at('as-edited').click(); await wait(1000); } } };
  return { at, all, press, text: () => at('packet').inputValue(), type: text => at('question').fill(text),
    ready: () => until('Rain is in the list', () => page.locator(`[data-hole="${n}"] li[data-key="${RAIN}"][data-state="included"]`).isVisible()),
    remove: () => page.evaluate(([n, key]) => { document.querySelector(`[data-hole="${n}"] li[data-key="${key}"] [data-cc="context-remove"]`)?.click(); }, [n, RAIN]),
    openText: async () => { await at('preview').click(); await at('packet').waitFor(); },
    edit: () => at('packet').evaluate(el => { el.value = el.value.replace('without cost', 'without any cost'); el.dispatchEvent(new Event('input', { bubbles: true })); }) };
};
const marked = () => got().filter(({ prompt }) => prompt.includes('MARK-')).length;
const failed = [];
let number = 0;
async function test(name, run, choice = { scope: 'folders', folders: ['Shop'], excluded: ['Private'] }) {
  if (!name.includes(only)) return;
  try {
    says();
    writeFileSync(path.join(o.vault, RAIN), NOTES[RAIN]);
    await page.evaluate(() => { window.views = []; });
    // An exclusion that is not there leaves its question open.
    await notes(async notes => { for (const it of notes.questions()) await notes.giveUp(it); });
    await notes((notes, choice) => { if (!notes.choose(choice).ok || !notes.allow('codex', true).ok || !notes.allow('claude', false).ok) throw new Error('not saved'); }, choice);
    await store(store => store.setSettings({ provider: 'codex' }));
    const chat = await store(async (store, title) => (await store.createPage({ title, goal: 'Open in April.' })).value, `Hole ${++number}`);
    rmSync(log, { force: true });
    await run(chat);
    console.log('ok  ', name);
  } catch (error) { failed.push(name); await o.shot(`notes-hole-failed-${number}`); console.log('FAIL', name, '\n     ', String(error.message).split('\n').filter(Boolean).slice(0, 6).join(' ')); }
  await page.evaluate(() => { document.querySelectorAll('.modal-close-button').forEach(el => el.click()); app.workspace.detachLeavesOfType('crosscheck-page'); });
}

/** A's text holds the note. B asks something without notes and shows its text last. */
const twoViews = async chat => {
  const a = await show(chat);
  await a.type(ASK);
  await a.ready();
  await a.openText();
  await until('the note is in the text', async () => (await a.text()).includes(LINE));
  const b = await show(chat, true);
  await b.type('Which colour suits the sign?');
  await b.openText();
  await until("B's own text", async () => (await b.text()).includes('Which colour'));
  await wait(1200);
  assert.ok((await a.text()).includes(LINE), 'A lost its text');
  return a;
};
const nothing = () => assert.equal(marked(), 0, 'the note went out');
await test('two views: the note is excluded after the edit', async chat => { const a = await twoViews(chat); await a.edit(); await notes(notes => { notes.choose({ excluded: ['Private', 'Shop'] }); }); await wait(600); await a.press(4); nothing(); });
await test('two views: the note is taken out after the edit', async chat => { const a = await twoViews(chat); await a.edit(); await notes((notes, [chat, path]) => notes.setRemoved(chat, [path]), [chat, RAIN]); await wait(600); await a.press(4); nothing(); });
await test('two views: an AI that may not get any is chosen after the edit', async chat => { const a = await twoViews(chat); await a.edit(); await a.at('provider').selectOption('claude'); await wait(600); await a.press(4); nothing(); });
await test('one view: the edited text goes, with its note checked', async chat => {
  const a = await show(chat);
  await a.type(ASK);
  await a.ready();
  await a.openText();
  await until('the note is in the text', async () => (await a.text()).includes(LINE));
  await a.edit();
  const mine = await a.text(), field = a.at('packet');
  assert.match(mine, /without any cost/);
  assert.equal(got().length, 0);
  await a.at('send').click();
  await until('review requested', async () => (await a.at('notice').innerText()).startsWith('Nothing was sent yet. Read all of your edited text below, then press Send again.'));
  assert.equal(got().length, 0);
  await field.scrollIntoViewIfNeeded();
  await field.evaluate(el => { el.scrollTop = 0; });
  let reached = 0, complete = false;
  while (!complete) {
    await until('more of this edit was reviewed', async () => {
      const progress = await field.evaluate(el => {
        const c = window.views[0].view.composer;
        if (c.packetText !== el || !c.draft.edit || el.value !== c.draft.edit.text) throw new Error('Wrong edit');
        const key = c.editKey(c.recipient(), c.draft.edit);
        if (c.openedFor !== c.nowFor || c.editedLook?.key !== key) return;
        let end = 0;
        for (const span of c.inSight.seen.get(key) ?? []) if (span.top <= end + 1) end = Math.max(end, span.bottom);
        return { end, done: c.editedLook.complete };
      });
      if (!progress || progress.end <= reached) return false;
      reached = progress.end;
      complete = progress.done;
      return true;
    });
    if (!complete) assert.ok(await field.evaluate(el => {
      const top = el.scrollTop;
      el.scrollTop += Math.floor(el.clientHeight * 0.6);
      return el.scrollTop > top;
    }), 'Reached the bottom without reviewing the edit');
  }
  assert.equal(await a.text(), mine);
  assert.equal(got().length, 0);
  await a.at('send').click();
  await until('the edit reached the tool', () => got().length > 0);
  await wait(1000);
  assert.equal(got().length, 1);
  assert.equal(marked(), 1);
  assert.equal(got()[0].prompt, mine);
  assert.match(got()[0].prompt, /without any cost/);
});

// Subscribe before the composer. A later vault rename listener sees the list already cleared.
const beforeList = chat => page.evaluateHandle(async ([id, chat, rain]) => {
  const store = app.plugins.plugins[id].store, file = app.vault.getAbstractFileByPath(chat);
  if (!file) throw new Error('Missing new chat');
  // The first creation of the answer folder also clears the list. Finish that setup first.
  const folder = store.get().settings.answers;
  if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
  const state = { clicks: 0, missed: false, stop: store.notes.subscribe(() => {
    if (file.path === chat || state.missed || state.clicks) return;
    const view = window.views[0].view;
    const button = view.containerEl.querySelector('li[data-key="' + rain + '"][data-state="included"] [data-cc="context-remove"]');
    if (view.file !== file || !button?.isConnected || !button.isShown() || button.disabled) { state.missed = true; return; }
    state.clicks++;
    button.click();
  }) };
  return state;
}, [manifest.id, chat, RAIN]);

// A new chat gets its name from the first question, while that is on its way and the sign-in is still checked.
for (const [when, late] of [['before the list has followed', 0], ['later', 900]]) for (const slow of ['sign-in', 'run']) await test(`first question of a new chat, slow ${slow}: taken out after the renaming, ${when}`, async () => {
  if (slow === 'sign-in') says({ signInMs: 4000 });
  const chat = await store(async store => (await store.newChat()).value);
  const early = late ? undefined : await beforeList(chat);
  let cleanup;
  try {
    const a = await show(chat);
    const file = await page.evaluate(chat => { window.chat = app.vault.getAbstractFileByPath(chat); return !!window.chat; }, chat);
    assert.ok(file);
    await a.type(ASK);
    await a.ready();
    cleanup = await page.evaluateHandle(([id, late, slow, n, rain]) => {
      const { store } = app.plugins.plugins[id], chat = window.chat, view = window.views[n].view;
      const out = () => {
        const button = view.containerEl.querySelector(`li[data-key="${rain}"][data-state="included"] [data-cc="context-remove"]`);
        window.took = view.file === chat && !!button?.isConnected && !button.disabled;
        if (window.took) button.click();
      };
      window.took = undefined;
      let ref, timer;
      if (late) {
        ref = app.vault.on('rename', file => { if (file !== chat) return; app.vault.offref(ref); ref = undefined; timer = setTimeout(out, late); });
      }
      const real = store.ask, own = Object.hasOwn(store, 'ask');
      const restore = () => {
        if (store.ask !== delayed) return;
        if (own) store.ask = real; else delete store.ask;
      };
      async function delayed(...args) { restore(); await new Promise(done => setTimeout(done, 2500)); return real.apply(store, args); }
      if (slow === 'run') store.ask = delayed;
      // A failed send may never call ask or rename the chat. Do not delay or edit the next test.
      return () => { restore(); if (ref) app.vault.offref(ref); clearTimeout(timer); };
    }, [manifest.id, late, slow, 0, RAIN]);
    for (let i = 0; i < 3 && await page.evaluate(chat => window.chat.path === chat, chat); i++) await a.press(1);
    await until('the chat has its new name', () => page.evaluate(chat => window.chat.path !== chat, chat));
    await wait(late + 6500);
    if (early) {
      const result = await early.evaluate(({ clicks, missed }) => ({ clicks, missed, name: window.chat.path }));
      assert.equal(result.missed, false, 'Rain was not visible at rename');
      assert.equal(result.clicks, 1, 'there was nothing to take out');
      const files = readdirSync(env.XDG_STATE_HOME, { recursive: true }).filter(name => path.basename(name) === 'notes.json');
      assert.equal(files.length, 1);
      const saved = JSON.parse(readFileSync(path.join(env.XDG_STATE_HOME, files[0]), 'utf8'));
      assert.deepEqual(saved.removed[result.name], [RAIN]);
    } else assert.equal(await page.evaluate(() => window.took), true, 'there was nothing to take out');
    // A cancelled send runs a second sign-in check. Let it finish here, not while the
    // next chat reviews its notes: a readiness change can reorder the provider list.
    await until('the run and Codex recheck finished', () => store(s => !s.runs.size
      && ['signed-in', 'answered'].includes(s.get().providers.find(p => p.id === 'codex')?.state)));
    assert.equal(got().length, 0, 'the question went out');
  } finally {
    if (cleanup) { await cleanup.evaluate(stop => stop()); await cleanup.dispose(); }
    if (early) { await early.evaluate(state => state.stop()); await early.dispose(); }
  }
});
await test('a note that was taken out before the chat was renamed stays out', async chat => {
  const a = await show(chat);
  await a.type(ASK);
  await a.ready();
  await a.remove();
  await wait(500);
  await page.evaluate(async chat => { await app.fileManager.renameFile(app.vault.getAbstractFileByPath(chat), 'Crosscheck/Another name.md'); }, chat);
  await wait(800);
  await a.type(`${ASK} Now?`);
  await wait(1500);
  await a.press(2);
  await until('the renamed chat reached the tool', () => got().length > 0);
  assert.equal(got().length, 1);
  assert.equal(got()[0].flavor, 'codex');
  assert.ok(got()[0].prompt.includes(`${ASK} Now?`));
  nothing();
});
await test('the note of an edited text changes: no search without end', async chat => {
  const a = await show(chat);
  await a.type(ASK);
  await a.ready();
  await a.openText();
  await until('the note is in the text', async () => (await a.text()).includes(LINE));
  await a.edit();
  await page.evaluate(id => { const { store } = app.plugins.plugins[id], { notes } = store, { find } = notes, { preview } = store; window.count = 0; notes.find = (...args) => { window.count++; return find.apply(notes, args); }; store.preview = (...args) => { window.count++; return preview.apply(store, args); }; window.back = () => { notes.find = find; store.preview = preview; }; }, manifest.id);
  try { writeFileSync(path.join(o.vault, RAIN), `${NOTES[RAIN]} Changed.`); await wait(3000); const before = await page.evaluate(() => window.count); await wait(2000); assert.equal(await page.evaluate(() => window.count) - before, 0); } finally { await page.evaluate(() => window.back()); }
});

// An open question about an exclusion, with the real answer of the search.
const WITHOUT = /Nothing was sent yet\. This would go without notes\. Send again to send it that way\. A question about what you excluded is open in the settings\./;
const paste = () => page.evaluate(text => { const el = window.views.at(-1).view.containerEl.querySelector('[data-cc="question"]'); el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }, ASK);
const OPEN = { scope: 'folders', folders: ['Shop'], excluded: ['Private', 'Nowhere'] };
await test('a question about an exclusion is open: pasted and sent at once', async chat => { await page.evaluate(async path => { const leaf = app.workspace.getLeaf('tab'); await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true }); leaf.view.containerEl.dataset.hole = window.views.push(leaf) - 1; }, chat); await paste(); await wait(2500); assert.equal(got().length, 0, 'it went without a word'); assert.match(await page.locator('[data-hole="0"] .crosscheck-composer').innerText(), WITHOUT); await o.shot('notes-hole-question'); await page.locator('[data-hole="0"] [data-cc="send"]').click(); await wait(1500); assert.equal(got().length, 1); nothing(); }, OPEN);
await test('a question about an exclusion is open: he saw the reason, and after the text one press sends', async chat => { const a = await show(chat); await wait(1200); await a.type(ASK); await a.press(1); await wait(500);
  // With review on, the first press shows the text, also when he has read the reason above; the second sends it.
  assert.equal(got().length, 0, 'it went before its text was on screen'); await a.press(1); await wait(500); assert.equal(got().length, 1); nothing(); }, OPEN);

// Another plugin that keeps its template folder in settings that are not there (yet).
const templater = async work => { await page.evaluate(() => { app.plugins.enabledPlugins.add('templater-obsidian'); }); try { await work(); } finally { await page.evaluate(async () => { if (app.plugins.plugins['templater-obsidian']) await app.plugins.disablePlugin('templater-obsidian'); app.plugins.enabledPlugins.delete('templater-obsidian'); }); } };
const OFF = { scope: 'off', folders: [], excluded: ['Private'] };
await test('template folders cannot be told, notes off: the question goes, and the text opens', chat => templater(async () => { const a = await show(chat); await a.type(ASK); await wait(700); assert.doesNotMatch(await a.all(), /[Tt]emplat/); await a.openText(); assert.ok((await a.text()).includes(ASK)); await a.press(1); await wait(500); assert.equal(got().length, 1); nothing(); }), OFF);
await test('template folders cannot be told, notes on: it says so and goes without notes', chat => templater(async () => { await page.evaluate(async path => { const leaf = app.workspace.getLeaf('tab'); await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true }); leaf.view.containerEl.dataset.hole = window.views.push(leaf) - 1; }, chat); await paste(); await wait(2500); assert.equal(got().length, 0); assert.match(await page.locator('[data-hole="0"] .crosscheck-composer').innerText(), /This would go without notes\. Send again to send it that way\. No notes are used for now\./); await o.shot('notes-hole-templates'); await page.locator('[data-hole="0"] [data-cc="send"]').click(); await wait(1500); assert.equal(got().length, 1); nothing(); }));
await test('template folders cannot be told, notes on: the text opens without notes', chat => templater(async () => { const a = await show(chat); await a.type(ASK); await a.openText(); assert.ok((await a.text()).includes(ASK)); assert.ok(!(await a.text()).includes('MARK-')); }));
await test('the template folders are lost and come back: both count as a change', async chat => {
  const a = await show(chat), version = () => notes(notes => notes.version()), first = await version();
  let lost;
  await templater(async () => { lost = await version(); assert.notEqual(lost, first); });
  assert.notEqual(await version(), lost);
  await a.type(ASK);
  await a.ready();
});
await test('the other plugin loads later: notes work again without a restart, and its templates stay out', async chat => {
  const folder = path.join(o.vault, '.obsidian/plugins/templater-obsidian');
  cpSync(released('templater-obsidian'), folder, { recursive: true });
  writeFileSync(path.join(folder, 'data.json'), JSON.stringify({ templates_folder: 'Templates' }));
  await templater(async () => {
    const a = await show(chat);
    await a.type(ASK);
    await until('the list says why', async () => /No notes are used for now/.test(await a.all()));
    await page.evaluate(async () => { app.plugins.enabledPlugins.delete('templater-obsidian'); await app.plugins.loadManifests(); await app.plugins.enablePlugin('templater-obsidian'); });
    assert.ok(await page.evaluate(() => !!app.plugins.plugins['templater-obsidian']), 'the other plugin did not load');
    await until('notes are used again', async () => !/No notes are used for now/.test(await a.all()));
    await a.ready();
    assert.ok(!/Tour/.test(await a.at('context').innerText()));
    await a.press(3);
    assert.equal(marked(), 1);
    assert.ok(!got()[0].prompt.includes('MARK-TEMPLATE'));
  });
}, { scope: 'whole', folders: [], excluded: ['Private'] });
assert.ok(!JSON.stringify(got()).includes('MARK-PRIVATE'));
const { errors } = o;
await o.close();
rmSync(box, { recursive: true, force: true });
assert.deepEqual(errors, []);
assert.deepEqual(failed, []);
console.log('No hole is open.');

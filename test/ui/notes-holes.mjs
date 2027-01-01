// Ways in which notes could go out, or stay out, without him knowing. Each was found by a review. A real Obsidian with a stand-in for the store and the notes.
// Run with: node test/ui/notes-holes.mjs [part of a name]   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';

const o = await open({ entry: 'test/ui/list-plugin.ts' }), { page } = o, only = process.argv[2] ?? '';
page.setDefaultTimeout(6000);
const plugin = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck, arg), [String(fn), arg]);
const notes = change => plugin((p, change) => p.fake.made.set(change), change);
const sent = () => plugin(p => p.fake.calls.filter(c => c[0] === 'send').length);
const until = async (what, is) => { for (let i = 0; i < 60; i++) { if (await is()) return; await wait(100); } throw new Error(`Timed out: ${what}`); };
/** While notes are still being read, a press that sends at once waits a few seconds for them. */
const sends = async count => { await until(`sent ${count}`, async () => await sent() >= count); await wait(300); assert.equal(await sent(), count); };
const note = (name, more = {}) => ({ path: `Shop/${name}.md`, name, from: 'words', reason: 'mentions kayak', state: 'included', personal: [], parts: [], text: `The note ${name} says MARKED.`, size: 40, whole: 40, shortened: false, hidden: 0, unseen: false, origin: 'unknown', print: name, ...more });
const X = note('X'), KAYAK = { kayak: { notes: [X] } };

let path, number = 0;
/** As installed: one press sends. The stand-in starts with review on, where every text is shown before it goes. */
const reviewOff = () => plugin(p => { p.fake.settings.review = false; });
/** Another view of the same chat, beside what is open. */
const show = async (split = false) => page.evaluate(async ([path, split]) => { const { workspace } = app, leaf = workspace.getLeaf(split ? 'split' : 'tab'); await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true }); workspace.setActiveLeaf(leaf, { focus: true }); (window.views ??= []).push(leaf); }, [path, split]);
/** The parts of one view, by the order in which they were opened. */
const view = n => {
  const at = name => page.locator(`[data-hole="${n}"] [data-cc="${name}"]`).first(), mark = () => page.evaluate(n => { window.views[n].view.containerEl.dataset.hole = n; }, n);
  return { at, mark, type: async text => { await at('question').fill(text); }, press: async (times = 1) => { for (let i = 0; i < times; i++) { await page.evaluate(n => { window.app.workspace.setActiveLeaf(window.views[n], { focus: true }); }, n); await at('question').focus(); await page.keyboard.press('Enter'); await wait(1000); if (await at('as-edited').isVisible()) { await at('as-edited').click(); await wait(1000); } } },
    text: () => at('packet').inputValue(), openText: async () => { await at('preview').click(); await at('packet').waitFor(); await wait(400); }, edit: () => at('packet').evaluate(el => { if (!el.value.includes('MARKED')) throw new Error('The note is not in the text.'); el.value = el.value.replace('MARKED', 'MARKEd'); el.dispatchEvent(new Event('input', { bubbles: true })); }), notice: async () => await at('notice').isVisible() ? at('notice').innerText() : '' };
};
const failed = [];
async function test(name, run) {
  if (!name.includes(only)) return;
  path = `Crosscheck/Hole ${++number}.md`;
  try {
    await plugin((p, path) => { const { fake: f } = p; delete f.send; f.calls = []; f.held = undefined; f.alike = false; f.slow.preview = 0; f.settings.provider = 'codex'; f.settings.review = true; f.providers.forEach(it => { it.model = it.file = ''; if (it.id === 'claude') it.state = 'answered'; if (it.memory) it.memory.used = false; }); f.made.set({}); window.views = []; return f.add(path, { title: 'Winter storage', goal: 'Dry.', sample: false, decisions: [], questions: [], next: [], turns: [] }); }, path);
    await show();
    const a = view(0);
    await a.mark();
    await wait(500);
    await run(a);
    console.log('ok  ', name);
  } catch (error) { failed.push(name); console.log('FAIL', name, '\n     ', String(error.message).split('\n').filter(Boolean).slice(0, 6).join(' ')); }
  for (let i = 0; i < 3 && await page.locator('.modal-container').count(); i++) await page.keyboard.press('Escape');
  await page.evaluate(() => app.workspace.detachLeavesOfType('crosscheck-page'));
}

/** A's text holds X. B asks something else, and shows its own text last. A letter is changed in A. */
const twoViews = async (a, more) => {
  await notes({ answers: KAYAK, ...more });
  await a.type('Where is the kayak?');
  await a.openText();
  await until('X is in the text', async () => (await a.text()).includes('MARKED'));
  await show(true);
  const b = view(1);
  await b.mark();
  await b.type('Something else?');
  await b.openText();
  await until("B's own text", async () => (await b.text()).includes('Something else?'));
  assert.ok((await a.text()).includes('MARKED'));
  return b;
};
await test('two views: X is excluded after the edit', async a => { await twoViews(a); await a.edit(); await notes({ answers: KAYAK, excluded: [X.path] }); await a.press(4); assert.equal(await sent(), 0); });
await test('two views: X is removed after the edit', async a => { await twoViews(a); await a.edit(); await plugin((p, path) => p.fake.made.setRemoved('', [path]), X.path); await a.press(4); assert.equal(await sent(), 0); });
await test('two views: another AI that may not get notes', async a => { await twoViews(a, { off: ['claude'] }); await a.edit(); await a.at('provider').selectOption('claude'); await a.press(4); assert.equal(await sent(), 0); });
await test('an edit in B after A has sent, before B has a new text', async a => {
  await notes({ answers: KAYAK });
  await a.type('Where is the kayak?');
  await a.openText();
  await until('X is in A', async () => (await a.text()).includes('MARKED'));
  await show(true);
  const b = view(1);
  await b.mark();
  await b.openText();
  await until('X is in B', async () => (await b.text()).includes('MARKED'));
  // From the moment the question is taken, a new text takes long.
  await plugin(p => { const { fake: f } = p; f.send = async (...args) => { const result = await Object.getPrototypeOf(f).send.apply(f, args); f.slow.preview = 2500; return result; }; });
  for (let i = 0; i < 3 && !await sent(); i++) await a.press(1);
  assert.equal(await sent(), 1);
  await b.edit();
  await plugin((p, path) => { delete p.fake.send; p.fake.slow.preview = 0; p.fake.update(path, { run: null }); }, path);
  await notes({ answers: KAYAK, excluded: [X.path] });
  await b.type('Is the kayak dry?');
  await wait(3000);
  await b.press(4);
  assert.equal(await sent(), 1, 'the edited text went with a note that is excluded');
  assert.ok((await b.text()).includes('MARKEd'), 'his edit is gone');
});
await test('an edit after Start again when the text could not be built', async a => {
  await notes({ answers: KAYAK });
  await a.type('Where is the kayak?');
  await a.openText();
  await until('X is in the text', async () => (await a.text()).includes('MARKED'));
  await a.edit();
  // Sent from another view meanwhile, and nothing can be built.
  await plugin(p => { p.fake.preview = async () => ({ ok: false, message: 'Not now.' }); });
  await notes({ answers: KAYAK });
  await wait(800);
  await page.evaluate(() => { const seen = new Set(), find = it => { if (!it || typeof it !== 'object' || seen.has(it) || it instanceof Node) return; seen.add(it); if (typeof it.putBack === 'function') return it; for (const child of it._children ?? []) { const found = find(child); if (found) return found; } }; find(window.views[0].view).draft.seen = undefined; });
  await a.at('start-again').click();
  await wait(400);
  assert.ok((await a.text()).includes('MARKED'));
  await a.edit();
  await plugin(p => { delete p.fake.preview; });
  await notes({ answers: KAYAK, excluded: [X.path] });
  await a.press(4);
  assert.equal(await sent(), 0);
});
await test('an edit of a text nobody knows the notes of is kept, refused, and can be started again', async a => {
  await plugin(p => { p.fake.preview = async () => ({ ok: false, message: 'Not now.' }); });
  await a.type('Where is it?');
  await a.openText();
  await a.at('packet').fill('My own words.');
  await plugin(p => { delete p.fake.preview; });
  await a.press(3);
  assert.equal(await sent(), 0);
  assert.equal(await a.text(), 'My own words.');
  assert.match(await a.notice(), /Crosscheck cannot tell which notes are in the text you edited, so it cannot be sent\./);
  assert.equal((await page.locator('[data-hole="0"] .crosscheck-composer').innerText()).split('Crosscheck cannot tell').length, 2, 'it stands there twice');
  await o.shot('notes-unknown');
  await a.at('start-again').click();
  await until('the text is built again', async () => (await a.text()).includes('Where is it?'));
  // The text is another one than what stood there, so it is shown first.
  await wait(800);
  await a.press(2);
  assert.equal(await sent(), 1, await a.notice());
});

/** How often it searched and built the text in a second and a half, once it had time to calm down. */
const busy = async () => { await wait(1500); const count = () => plugin(p => p.fake.made.asked.length + p.fake.previews), before = await count(); await wait(1500); return await count() - before; };
await test('a text that cannot be built does not search without end, edited', async a => {
  await notes({ answers: KAYAK });
  await a.type('Where is the kayak?');
  await a.openText();
  await until('X is in the text', async () => (await a.text()).includes('MARKED'));
  await a.edit();
  await notes({ answers: KAYAK, excluded: [X.path] });
  assert.equal(await busy(), 0);
});
await test('a text that cannot be built does not search without end, not edited', async a => { await notes({ answers: KAYAK, excluded: [X.path] }); await a.type('Where is the kayak?'); assert.equal(await busy(), 0); });

const LONG = note('Long', { text: Array.from({ length: 200 }, (_, i) => `Shelf ${i}`).join('\n') });
for (const [what, change] of [['a permission changes', p => p.fake.made.set({ answers: { kayak: { notes: p.fake.made.answers.kayak.notes } } })], ['the address changes', p => p.fake.provider('codex', { where: 'Online, at far.example' })], ['nothing changes', () => {}]]) await test(`a note is read to its end, but ${what} while it is open`, async a => {
  if (what === 'nothing changes') await reviewOff();
  await notes({ answers: { kayak: { notes: [LONG] } } });
  await a.type('Where is the kayak?');
  await until('it is in the list', () => a.at('context-remove').isVisible());
  await a.at('context-open').click();
  const text = page.locator('[data-cc="note-text"]');
  await text.waitFor();
  await wait(400);
  await plugin(change);
  await wait(400);
  for (;;) { const end = await text.evaluate(el => { const was = el.scrollTop; el.scrollTop += el.clientHeight * 0.6; return el.scrollTop === was; }); await wait(300); if (end) break; }
  await page.keyboard.press('Escape');
  await text.waitFor({ state: 'detached' });
  await wait(600);
  await a.press(1);
  assert.equal(await sent(), what === 'nothing changes' ? 1 : 0, await a.notice());
});
await test('typing on after the press ends the search at once', async a => {
  await notes({ answers: KAYAK, slow: 1200 });
  await a.type('Where');
  await a.at('question').press('Enter');
  await a.at('question').focus();
  for (let i = 0; i < 4; i++) { await page.keyboard.type('n'); await wait(700); }
  assert.equal(await a.at('send').getAttribute('aria-disabled'), 'false');
  assert.equal(await sent(), 0);
  assert.equal(await plugin(p => p.fake.made.asked.filter(it => it === 'Where').length), 1, 'it searched for the old question again');
  assert.match(await page.locator('[data-hole="0"] .crosscheck-composer').innerText(), /You typed on after you pressed Send, so nothing was sent\./);
});

const readX = async a => { await notes({ answers: KAYAK }); await a.type('Where is the kayak?'); await until('X is in the list', () => a.at('context-remove').isVisible()); await a.openText(); await a.at('packet').evaluate(el => { el.scrollTop = el.scrollHeight; }); await wait(800); };
await test('another AI with the same text, a fast search and a slow text', async a => {
  await plugin(p => { p.fake.alike = true; });
  await readX(a);
  await plugin(p => { p.fake.slow.preview = 1200; });
  await a.at('provider').selectOption('claude');
  await wait(4000);
  await plugin(p => { p.fake.slow.preview = 0; });
  await a.press(1);
  assert.equal(await sent(), 0);
  await a.press(1);
  assert.equal(await sent(), 1);
});
await test('the memory setting of the AI changes with the text open', async a => {
  await readX(a);
  await plugin(p => p.fake.provider('codex', { memory: { used: true } }));
  await wait(1000);
  await a.press(1);
  assert.equal(await sent(), 0);
  await a.press(1);
  assert.equal(await sent(), 1);
});
await test('a text that was read goes with one press', async a => { await readX(a); await a.press(1); assert.equal(await sent(), 1, await a.notice()); });

// Notes are allowed but cannot be used, or not all of them.
const NONE = /^Nothing was sent yet\. This would go without notes\. Send again to send it that way\. /;
const REASONS = { confirm: { found: { refusal: 'confirm' } }, checking: { found: { refusal: 'checking' } }, 'plugin-folder': { found: { refusal: 'plugin-folder' } }, problem: { problem: 'This could not be saved, so no AI gets notes.' }, templates: { problem: 'No notes are used for now. Cannot verify the Templater folder.' }, failed: { failing: true }, building: { found: { building: true } }, 'not ready': { ready: false } };
/** The reason appears, the question is pasted and Enter pressed in one go. */
const paste = (change, text = 'Where is it?') => page.evaluate(([change, text]) => {
  const el = window.views.at(-1).view.containerEl.querySelector('[data-cc="question"]');
  if (change) window.app.plugins.plugins.crosscheck.fake.made.set(change);
  if (text) { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); }
  el.focus();
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}, [change, text]);
const restart = { found: { state: 'off', refusal: 'restart' } };
const guidance = 'The questions about exclusions changed or could not be checked. Restart Obsidian before using notes.';
await test('restart: no retry and no silent first Send when discovered at the press', async a => {
  await paste(restart);
  await wait(1200);
  assert.equal(await sent(), 0);
  assert.match(await a.notice(), NONE);
  assert.ok((await a.notice()).includes(guidance));
  const list = a.at('context');
  assert.ok((await list.innerText()).includes(guidance));
  assert.equal(await list.getByRole('button', { name: 'Try again' }).count(), 0);
  await a.press();
  assert.equal(await sent(), 1);
});
await test('restart: a visible reason allows a deliberate note-free Send', async a => {
  await reviewOff();
  await notes(restart);
  await wait(1000);
  await a.type('Where is it?');
  await a.press();
  assert.equal(await sent(), 1);
});
await test('restart: a different AI cannot reuse the visible warning', async a => {
  await notes(restart);
  await wait(1000);
  await page.evaluate(() => {
    const el = window.views[0].view.containerEl.querySelector('[data-cc="provider"]');
    el.value = 'claude';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await paste(undefined);
  await wait(1200);
  assert.equal(await sent(), 0);
  assert.ok((await a.notice()).includes(guidance));
});
await test('restart: a double click cannot acknowledge a new reason', async a => {
  await a.type('Where is it?');
  await wait(900);
  await notes({ problem: guidance });
  await a.at('send').dblclick({ delay: 40 });
  await wait(1200);
  assert.equal(await sent(), 0);
  assert.ok((await a.notice()).includes(guidance));
});
await test('restart: an edited packet retains its notes and remains refused', async a => {
  await notes({ answers: KAYAK });
  await a.type('Where is the kayak?');
  await a.openText();
  await until('X is in the text', async () => (await a.text()).includes('MARKED'));
  await a.edit();
  await notes({ ...restart, excluded: [X.path] });
  await a.press(2);
  assert.equal(await sent(), 0);
  assert.ok((await a.text()).includes('MARKEd'));
});
for (const [reason, change] of Object.entries(REASONS)) {
  await test(`${reason}: pasted and sent at once, it says so first`, async a => {
    await paste(change);
    await wait(1200);
    assert.equal(await sent(), 0);
    assert.match(await a.notice(), NONE);
    if (reason === 'building') assert.match(await a.notice(), /More notes may still be found\./);
    if (reason === 'confirm') await o.shot('notes-without');
    await a.press(1);
    assert.equal(await sent(), 1);
  });
  await test(`${reason}: he had it on screen, so one press sends, also after typing on`, async a => { await reviewOff(); await notes(change); await wait(900); await a.type('Where is it?'); await a.press(1); await sends(1); await plugin((p, path) => p.fake.update(path, { run: null }), path); await paste(undefined, 'And in May?'); await sends(2); });
  await test(`${reason}: the list was scrolled away`, async a => {
    // Only the lowest part of the box can be seen.
    await a.at('question').evaluate(el => { const box = el.closest('.crosscheck-composer'); box.style.maxHeight = '90px'; box.scrollTop = box.scrollHeight; });
    await wait(400);
    await notes(change);
    await a.at('question').evaluate(el => { const box = el.closest('.crosscheck-composer'); box.scrollTop = box.scrollHeight; });
    await wait(1200);
    await paste(undefined);
    await wait(1200);
    assert.equal(await sent(), 0);
  });
  await test(`${reason}: the tab was behind another one`, async a => {
    await page.evaluate(async () => { const leaf = app.workspace.getLeaf('tab'); await leaf.setViewState({ type: 'empty', active: true }); app.workspace.setActiveLeaf(leaf); window.other = leaf; });
    await wait(300);
    await notes(change);
    await wait(1200);
    await page.evaluate(() => { app.workspace.setActiveLeaf(window.views[0], { focus: true }); window.other.detach(); });
    await paste(undefined);
    await wait(1200);
    assert.equal(await sent(), 0);
  });
  await test(`${reason}: another AI was chosen in between`, async a => {
    await notes(change);
    await wait(900);
    await page.evaluate(() => { const el = window.views[0].view.containerEl.querySelector('[data-cc="provider"]'); el.value = 'claude'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await paste(undefined);
    await wait(1200);
    assert.equal(await sent(), 0);
  });
  await test(`${reason}: it was gone and is back`, async a => { await notes(change); await wait(900); await notes({}); await wait(900); await paste(change); await wait(1200); assert.equal(await sent(), 0); });
}
await test('a held Enter is not a second press', async a => { await notes({}); await a.at('question').focus(); await plugin((p, c) => p.fake.made.set(c), REASONS.confirm); await a.type('Where is it?'); for (let i = 0; i < 40; i++) { await page.keyboard.down('Enter'); await wait(50); } await page.keyboard.up('Enter'); assert.equal(await sent(), 0); });
await test('a held Enter on Send is not a second press', async a => { await a.type('Where is it?'); await wait(900); await a.at('send').focus(); await notes(REASONS.confirm); for (let i = 0; i < 40; i++) { await page.keyboard.down('Enter'); await wait(50); } await page.keyboard.up('Enter'); assert.equal(await sent(), 0); });
await test('a double click is not a second press', async a => { await a.type('Where is it?'); await wait(900); await notes(REASONS.confirm); await a.at('send').dblclick({ delay: 40 }); await wait(1200); assert.equal(await sent(), 0); });
await test('building, with a note in the list: more may be found', async a => { await paste({ found: { building: true, notes: [X] } }); await wait(1200); assert.equal(await sent(), 0); assert.match(await a.notice(), /More notes may still be found\. Send again to send it as it is\./); });
await test('an AI that he had allowed is not allowed any more', async a => { await a.type('Where is it?'); await wait(900); await paste({ allowed: false }, ''); await wait(1200); assert.equal(await sent(), 0); assert.match(await a.notice(), NONE); await a.press(1); assert.equal(await sent(), 1); });
for (const [what, change] of [['off', { scope: 'off' }], ['nothing chosen', { scope: '' }], ['no folder picked', { scope: 'folders', found: { refusal: 'not-chosen' } }], ['never allowed', { allowed: false }], ['never in this version', { never_: 'Codex gets no notes in this version.' }], ['none found', {}]]) await test(`${what}: one press sends`, async () => {
  await reviewOff();
  // A view that never knew anything else.
  await page.evaluate(() => app.workspace.detachLeavesOfType('crosscheck-page'));
  await page.evaluate(() => { window.views = []; });
  await notes(change);
  await show();
  await wait(300);
  await paste(undefined);
  await wait(1200);
  assert.equal(await sent(), 1);
});
await test('an unexpected error says that nothing was sent and keeps the question', async a => {
  await a.type('Where is it?');
  await wait(600);
  await plugin(p => { p.fake.recipient = () => { throw new Error('made up'); }; });
  try { await a.press(1); assert.match(await page.locator('[data-hole="0"] .crosscheck-composer').innerText(), /Your question was not sent\./); assert.equal(await a.at('question').inputValue(), 'Where is it?'); await a.at('preview').click(); await wait(500); assert.match(await page.locator('[data-hole="0"] .crosscheck-composer').innerText(), /could not be shown/); } finally { await plugin(p => { delete p.fake.recipient; }); }
});
// Only from the error that was made up.
const errors = o.errors.filter(it => !/made up/.test(it));
await o.close();
assert.deepEqual(errors, []);
assert.deepEqual(failed, []);
console.log('No hole is open.');

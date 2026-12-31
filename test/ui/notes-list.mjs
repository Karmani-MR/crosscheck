// Every state of the list above Send at 300 and 900 px, light and dark. A real Obsidian with a stand-in for the store and the notes.
// Run with: node test/ui/notes-list.mjs [light]   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';

const theme = process.argv[2] === 'light' ? 'light' : 'dark';
const o = await open({ entry: 'test/ui/list-plugin.ts', dark: theme === 'dark' }), { page } = o;
page.setDefaultTimeout(10000);
const plugin = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck, arg), [String(fn), arg]);
const notes = change => plugin((p, change) => p.fake.made.set(change), change);
const cc = name => page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]:visible`).first();
const list = page.locator('.workspace-leaf.mod-active [data-cc="context"]');
const sent = () => plugin(p => p.fake.calls.filter(c => c[0] === 'send').map(c => c[1].packet));
const LONG = 'A very long name of a note about the kayaks, the paddles and thewholeshedbehindthehousewithoutanyspaceinit';
const note = (name, more = {}) => ({ path: `Shop/${name}.md`, name, from: 'words', reason: 'mentions kayak, tour, thunder', state: 'included', personal: [], parts: [], text: `<note>${name}</note>`, size: 40, whole: 40, shortened: false, hidden: 0, unseen: false, origin: 'unknown', print: name, ...more });
const ten = Array.from({ length: 10 }, (_, i) => note(`Tour ${i + 1}`));

/** What he reads, which buttons he has, and what must never be there. */
const STATES = [
  ['not-chosen', { scope: '' }, /None are used until you choose which ones may be\./, ['Choose what may be used']],
  ['off', { scope: 'off' }, /Off\. None are used\./, ['Choose what may be used']],
  ['no-permission', { allowed: false }, /Codex may not get any yet\./, ['Choose what may be used']],
  ['never', { never_: 'Codex gets no notes in this version.' }, /gets no notes in this version/, []],
  ['question-open', { found: { state: 'confirm', refusal: 'confirm' } }, /until you answer a question about what you excluded/, ['Choose what may be used']],
  // The search says "off" here too, and that would be the wrong sentence.
  ['plugin-folder', { found: { state: 'off', refusal: 'plugin-folder' } }, /can't read its own plugin folder, so no notes are used/, ['Try again'], /Off\. None|None was found/],
  ['restart', { found: { state: 'off', refusal: 'restart' } }, /The questions about exclusions changed or could not be checked\. Restart Obsidian before using notes\./, [], /Try again|Off\. None|None was found/],
  ['checking', { found: { state: 'checking', refusal: 'checking' } }, /Your vault just changed\. Please try again\./, ['Try again'], /None was found/],
  ['failed', { failing: true }, /could not read the list of notes, so none were added/, ['Try again'], /None was found/],
  ['building', { found: { building: true } }, /Still reading your notes, so more may be found\./, ['Add a note'], /None was found/],
  ['none', { found: {} }, /None was found by the words of your question\./, ['Add a note']],
  ['ten', { found: { notes: [...ten, note(LONG, { state: 'left-out', why: 'personal', personal: ['possible password', 'phone number'], hidden: 1 }), note('Old', { state: 'left-out', why: 'no-room' })] } }, /Goes with your question[\s\S]*Left out/, ['Add a note']],
];

const fits = async what => {
  const now = await list.evaluate(el => {
    const leaf = el.closest('.workspace-leaf').getBoundingClientRect(), send = el.closest('.crosscheck-composer').querySelector('[data-cc="send"]'), { top, bottom, left, right } = send.getBoundingClientRect();
    return {
      sideways: el.scrollWidth > el.clientWidth, inside: top >= leaf.top && bottom <= leaf.bottom && left >= leaf.left && right <= leaf.right,
      reached: send.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)),
      narrow: [...el.querySelectorAll('button')].filter(it => it.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).map(it => it.textContent),
    };
  });
  assert.deepEqual(now, { sideways: false, inside: true, reached: true, narrow: [] }, what);
};

const failed = [];
const test = async (name, run) => { try { await run(); console.log('ok  ', name); } catch (error) { failed.push(name); console.log('FAIL', name, '\n     ', String(error.message).split('\n').filter(Boolean).slice(0, 14).join(' ')); await o.shot(`notes-list-failed-${failed.length}`); } };
let number = 0;
for (const width of [300, 900]) {
  const path = `Crosscheck/List ${++number}.md`;
  await plugin((p, path) => { const { fake: f } = p; f.settings.provider = 'codex'; return f.add(path, { title: 'Winter storage', goal: 'Dry.', sample: false, decisions: [], questions: [], next: [], turns: [] }); }, path);
  await page.evaluate(async ([path, width]) => {
    const { workspace } = app, leaf = workspace.getLeaf('tab');
    await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true });
    workspace.setActiveLeaf(leaf, { focus: true });
    Object.assign(leaf.view.containerEl.style, { width: `${width}px`, flex: 'none' });
  }, [path, width]);
  await cc('question').fill('Where do they go?');
  for (const [state, change, says, buttons, never] of STATES) await test(`${width} px, ${theme}: ${state}`, async () => {
    await notes(change);
    await wait(700);
    const text = await list.innerText();
    assert.match(text, says);
    if (never) assert.doesNotMatch(text, never);
    assert.deepEqual(await list.locator('.crosscheck-context-head button').allInnerTexts(), buttons);
    await fits(state);
    assert.ok(await cc('send').isEnabled(), 'he can always send without notes');
    if (state === 'ten') { await list.evaluate(el => { el.scrollTop = el.scrollHeight; }); assert.ok(await list.getByRole('button', { name: `Add ${LONG}` }).evaluate(el => { const { left, right, top } = el.getBoundingClientRect(); return el.contains(document.elementFromPoint((left + right) / 2, top + 5)); }), 'Add of the long name is out of reach'); }
    await o.shot(`notes-list-${state}-${width}-${theme}`);
  });

  await test(`${width} px, ${theme}: Remove keeps the cursor in the question and Send where it is`, async () => {
    await notes({ found: { notes: ten } });
    await wait(700);
    await cc('question').click();
    await page.keyboard.press('End');
    const place = () => cc('send').evaluate(el => { const { x, y } = el.getBoundingClientRect(); return [x, y]; }), before = await place();
    await list.locator('[data-cc="context-remove"]').first().click();
    await page.keyboard.type(' Today?');
    assert.equal(await cc('question').inputValue(), 'Where do they go? Today?');
    await wait(1200);
    assert.deepEqual(await place(), before);
    assert.equal(await list.locator('li').count(), 9);
    assert.ok(!(await list.innerText()).includes('Tour 1\n'));
    assert.equal((await sent()).length, 0);
  });

  await test(`${width} px, ${theme}: Try again searches again, and the answer takes the place of the sentence`, async () => {
    await notes({ found: { state: 'checking', refusal: 'checking' } });
    await wait(700);
    await plugin((p, notes) => { p.fake.made.found = { notes }; p.fake.made.asked = []; }, ten.slice(0, 2));
    await list.getByRole('button', { name: 'Try again' }).click();
    await list.locator('li').first().waitFor();
    assert.equal(await plugin(p => p.fake.made.asked.length), 1);
    assert.doesNotMatch(await list.innerText(), /just changed/);
  });

  await test(`${width} px, ${theme}: another group is drawn the same way`, async () => {
    await plugin((p, width) => {
      window.pressed = [];
      const row = (key, state, more) => ({ key, name: key, reason: `why ${key}`, size: 1, state, open: () => window.pressed.push(`open ${key}`), ...more });
      p.draw([
        { id: 'notes', label: 'Notes', rows: [row('One', 'included', { remove: () => window.pressed.push('remove One') })] },
        { id: 'memory', label: 'Memory', say: 'Said once.', actions: [{ label: 'Do it', run: () => window.pressed.push('action') }], rows: [row('Two', 'included', { remove: () => window.pressed.push('remove Two') }), row('Three', 'left-out', { add: () => window.pressed.push('add Three') })] },
      ], width);
    }, width);
    const box = page.locator('#any-groups');
    try {
      assert.deepEqual((await box.innerText()).split('\n').map(it => it.trim()).filter(Boolean), ['Notes · 1', 'Goes with your question', 'One', 'why One', 'Remove', 'Memory · 1', 'Said once.', 'Do it', 'Goes with your question', 'Two', 'why Two', 'Remove', 'Left out', 'Three', 'why Three', 'Add']);
      for (const name of ['Do it', 'Two', 'Remove Two', 'Three', 'Add Three']) await box.getByRole('button', { name, exact: true }).click();
      assert.deepEqual(await page.evaluate(() => window.pressed), ['action', 'open Two', 'remove Two', 'open Three', 'add Three']);
    } finally { await page.evaluate(() => document.getElementById('any-groups').remove()); }
  });
  await page.evaluate(() => app.workspace.detachLeavesOfType('crosscheck-page'));
}
assert.deepEqual(o.errors, []);
await o.close();
if (failed.length) { console.log(`${failed.length} failed`); process.exit(1); }
console.log('The list says what it has to in every state.');

// A page that was moved to a window of its own, in a real Obsidian with a stand-in store.
// Run with: node test/ui/window.mjs   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';

const MAIN = 'Crosscheck/Pick a booking system.md';
const o = await open({ entry: 'test/ui/main.ts' });
const { page } = o;
console.log('Obsidian', o.version);
const fake = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck.fake, arg), [String(fn), arg]);
const calls = name => fake((f, name) => f.calls.filter(c => c[0] === name), name);
const clipboard = text => page.evaluate(text => { const { clipboard } = require('electron'); if (text !== undefined) clipboard.writeText(text); return clipboard.readText(); }, text);
/** Playwright's own waiting counts on frames, and a hidden window has none. */
const until = async (what, check) => { let last; for (let i = 0; i < 50; i++) { try { last = await check(); if (last) return last; } catch (error) { last = error; } await wait(100); } throw new Error(`${what}: ${last}`); };
const focus = p => p.evaluate(() => { const e = document.activeElement; return e.dataset.cc ?? e.dataset.proposal ?? e.dataset.item ?? e.placeholder ?? e.tagName; });
const focused = (p, want) => until(`${want} has the focus`, async () => await focus(p) === want || Promise.reject(await focus(p)));
const count = (p, selector) => p.evaluate(s => [...document.querySelectorAll(s)].filter(e => e.checkVisibility()).length, selector);
const see = (p, selector) => until(selector, () => count(p, selector));

const failed = [];
/** Every step runs, so one fault does not hide the next. */
async function step(name, run) {
  try { await run(); console.log('ok  ', name); } catch (error) { failed.push(name); console.log('FAIL', name, '\n     ', String(error.message).split('\n').filter(Boolean).slice(0, 6).join(' ')); }
}
const challenged = (path, id, target) => fake((f, [path, id, target]) => f.finish(path, { reply: 'It does not hold.', proposals: [f.proposal(id, 'challenge', 'The free plan cannot take deposits', { target })] }), [path, id, target]);

try {
  // The stand-in makes the note a moment after the app has started.
  await page.waitForFunction(path => !!window.app.vault.getFileByPath(path), MAIN);
  // "Show the text" would hold every question for a second press. These steps are about other things.
  await fake(f => { f.settings.review = false; });
  await fake((f, path) => f.edit(path, p => { for (let i = 3; i < 40; i++) p.questions.push({ id: `q${i}`, text: `Question number ${i}?`, line: 20 + i, restsOn: [], checkAgain: [], state: 'open' }); }), MAIN);
  await page.evaluate(async path => {
    const { workspace } = window.app, leaf = window.moved = workspace.getLeaf('tab');
    await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true });
    workspace.setActiveLeaf(leaf, { focus: true });
  }, MAIN);
  await see(page, '[data-cc="question"]');
  await page.evaluate(() => { [...document.querySelectorAll('[data-cc="question"]')].find(e => e.offsetParent).focus(); });
  await page.keyboard.type('Half a sentence');
  const opened = page.context().waitForEvent('page');
  await page.evaluate(() => { window.app.workspace.moveLeafToPopout(window.moved); });
  const own = await opened, keys = own.keyboard;
  await see(own, '.crosscheck-frame');
  await own.setViewportSize({ width: 1100, height: 700 });
  /** No desktop runs here to give a window the focus, so Obsidian is told with the event it listens for. */
  const use = async p => {
    await p.bringToFront();
    await p.evaluate(() => { window.focus(); window.dispatchEvent(new Event('focus')); });
    await until('the window is in use', () => page.evaluate(main => (window.activeWindow === window) === main, p === page));
  };
  await use(own);
  await page.evaluate(() => { window.app.workspace.setActiveLeaf(window.moved, { focus: true }); });
  await own.evaluate(() => document.querySelector('[data-cc="question"]').focus());
  /** The scrolling half of the page, wherever it is now. */
  const scrollTo = top => own.evaluate(top => { document.querySelector('.crosscheck-belief').scrollTop = top; }, top);

  await step('what was typed came along, and Enter sends it', async () => {
    assert.equal(await count(page, '.crosscheck-frame'), 0);
    await keys.press('End');
    await keys.type(', finished.');
    await keys.press('Enter');
    await see(own, '[data-cc="stop"]');
    assert.equal((await calls('send')).at(-1)[1].question, 'Half a sentence, finished.');
    await focused(own, 'question');
  });

  await step('the time goes on', async () => {
    const time = () => own.locator('[data-cc="elapsed"]').textContent();
    const from = await time();
    await until('another second', async () => await time() !== from);
  });

  await step('a challenge arrives here: line, amber, and the typing left alone', async () => {
    await keys.type('Next');
    await challenged(MAIN, 3, 'd1');
    await see(own, '.crosscheck-line');
    const ends = await own.evaluate(() => {
      const box = document.querySelector('.crosscheck-frame').getBoundingClientRect(), path = document.querySelector('.crosscheck-line path');
      const on = (selector, at) => { const r = document.querySelector(selector).getBoundingClientRect(), y = at.y + box.top; return y >= r.top && y <= r.bottom; };
      return [on('[data-proposal="p3"]', path.getPointAtLength(0)), on('[data-item="d1"]', path.getPointAtLength(path.getTotalLength()))];
    });
    assert.deepEqual(ends, [true, true]);
    assert.equal(await focus(own), 'question');
    assert.equal(await own.locator('[data-cc="question"]').inputValue(), 'Next');
    await until('the line is gone', async () => !await count(own, '.crosscheck-line'));
  });

  await step('the button for a decision out of sight follows a change of size', async () => {
    assert.equal(await count(own, '.crosscheck-away'), 0);
    // Nothing scrolls here. A longer goal pushes the decision down, and only an observer can notice.
    await fake((f, path) => f.edit(path, p => { p.goal = Array(9).fill('Take bookings before spring.').join('\n\n'); }), MAIN);
    await own.evaluate(() => { document.querySelector('.crosscheck-belief').style.paddingTop = '900px'; });
    await see(own, '.crosscheck-away');
    await own.evaluate(() => { document.querySelector('.crosscheck-belief').style.paddingTop = ''; });
    await until('the button is gone', async () => !await count(own, '.crosscheck-away'));
    await scrollTo(600);
    await see(own, '.crosscheck-away');
    assert.equal(await count(own, '.crosscheck-away.is-below'), 0);
    await own.evaluate(() => document.querySelector('.crosscheck-away').click());
    await focused(own, 'd1');
  });

  await step('Copy text and a copied selection reach the clipboard', async () => {
    await clipboard('nothing was copied');
    await use(own);
    await own.evaluate(() => document.querySelector('[data-turn="t2"] .crosscheck-reply-tools button').click());
    await until('the copy', async () => await clipboard() === 'It does not hold.');
    await clipboard('nothing was copied');
    await fake((f, path) => f.edit(path, p => { p.turns.push(f.answer(3, 'Codex', '10:00', 'And?', 'First\n\n**second** and *third*')); }), MAIN);
    await see(own, '[data-turn="t3"] strong');
    await own.evaluate(() => { const range = document.createRange(), all = document.querySelector('[data-turn="t3"] .crosscheck-reply .crosscheck-prose'); range.setStart(all.querySelector('strong').firstChild, 0); range.setEnd(all.querySelector('em').firstChild, 5); getSelection().removeAllRanges(); getSelection().addRange(range); });
    await keys.press('Control+c');
    await until('the selection as it was written', async () => await clipboard() === '**second** and *third*' || Promise.reject(await clipboard()));
  });

  await step('a dialog opens in this window with its fields as they should be, and focus comes back', async () => {
    await own.evaluate(() => document.querySelector('[data-cc="question"]').focus());
    await own.evaluate(() => document.querySelector('.crosscheck-tools [aria-label="Paste a chat"]').click());
    await see(own, '.crosscheck-modal');
    assert.equal(await count(page, '.crosscheck-modal'), 0);
    assert.deepEqual(await own.evaluate(() => [document.querySelector('.crosscheck-modal input').getAttribute('type'), document.querySelector('.crosscheck-modal textarea').rows]), ['text', 9]);
    await focused(own, 'ChatGPT');
    await keys.type('ChatGPT');
    await keys.press('Tab');
    await keys.type('Use the old barn.');
    await o.shot('ui-window-dialog', own);
    await keys.press('Control+Enter');
    await see(own, '[data-state="pasted"]');
    assert.equal(await count(own, '.crosscheck-modal'), 0);
  });

  await step('pressed while Obsidian still has the main window in use, a button answers where it is', async () => {
    const press = label => own.evaluate(label => document.querySelector(`.crosscheck-tools [aria-label="${label}"]`).click(), label);
    await use(page);
    await press('Paste a chat');
    await see(own, '.crosscheck-modal');
    assert.equal(await count(page, '.crosscheck-modal'), 0);
    await focused(own, 'ChatGPT');
    await keys.press('Escape');
    await until('the dialog is closed', async () => !await count(own, '.crosscheck-modal'));
    await use(page);
    await press('Copy chat for any AI');
    await until('the button says so', () => own.evaluate(() => [...document.querySelectorAll('.crosscheck-tools button')].some(e => e.innerText === 'Chat copied.')));
    assert.equal(await count(page, '.notice'), 0);
    await o.shot('ui-window-copied', own);
    await use(own);
    await until('the button is itself again', () => count(own, '.crosscheck-tools [aria-label="Copy chat for any AI"] svg'));
  });

  await step('the list in the main window leads back here', async () => {
    await page.evaluate(() => { window.app.commands.executeCommandById('crosscheck:open-list'); });
    await see(page, '[data-page]');
    await page.evaluate(path => document.querySelector(`[data-page="${path}"]`).click(), MAIN);
    await focused(own, 'question');
    assert.equal(await count(page, '.crosscheck-frame'), 0);
  });
  await o.shot('ui-window', own);

  await step('moved back while an answer is awaited, it goes on in the main window', async () => {
    await own.locator('[data-cc="question"]').fill('Once more');
    await own.evaluate(() => document.querySelector('[data-cc="question"]').focus());
    // The page was changed since, so this may be shown first.
    for (let i = 0; i < 3 && !await count(own, '[data-cc="stop"]'); i++) { await keys.press('Enter'); await wait(900); }
    await see(own, '[data-cc="stop"]');
    // What dragging the tab back does.
    await page.evaluate(() => { const { workspace } = window.app, leaf = window.moved, to = workspace.getLeavesOfType('empty').concat(workspace.getLeavesOfType('markdown')).find(l => l.getRoot() === workspace.rootSplit)?.parent ?? workspace.rootSplit.children[0]; leaf.parent.removeChild(leaf); to.insertChild(-1, leaf); to.selectTab(leaf); workspace.setActiveLeaf(leaf, { focus: true }); });
    await use(page);
    await see(page, '.crosscheck-frame [data-cc="stop"]');
    await until('the old window is closed', () => own.isClosed());
    const time = () => page.locator('[data-cc="elapsed"]:visible').textContent();
    const from = await time();
    await until('another second', async () => await time() !== from);
    await page.locator('[data-cc="question"]:visible').fill('Typed after the move');
    await challenged(MAIN, 4, 'd2');
    await see(page, '.crosscheck-line');
    assert.equal(await page.locator('[data-cc="question"]:visible').inputValue(), 'Typed after the move');
    await page.evaluate(() => { document.querySelector('.crosscheck-frame .crosscheck-belief').style.paddingTop = '900px'; });
    // Pushed down here, so the arrow has to point down.
    await see(page, '.crosscheck-away.is-below');
  });

  await step('wording that was not used is kept, also when the window that says so is closed', async () => {
    const path = 'Crosscheck/Winter storage.md', kept = '.crosscheck-kept-words';
    await fake((f, path) => f.add(path, { title: 'Winter storage', goal: 'Keep twelve kayaks dry.', sample: false, decisions: [], questions: [], next: [], turns: [f.answer(1, 'Codex', '09:14', 'What next?', 'One thing.', [f.proposal(1, 'next', 'Lock the door')])] }), path);
    const opened = page.context().waitForEvent('page');
    await page.evaluate(async path => { const leaf = window.app.workspace.openPopoutLeaf(); await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true }); }, path);
    const second = await opened;
    await see(second, '[data-action="edit"]');
    await use(second);
    await second.locator('[data-action="edit"]').click();
    await second.locator('.crosscheck-edit').fill('Lock both doors');
    await fake((f, path) => f.edit(path, p => { p.turns = []; }), path);
    await see(second, kept);
    assert.equal(await count(page, kept), 0);
    await o.shot('ui-window-kept', second);
    await second.evaluate(() => { window.close(); }).catch(() => {});
    await see(page, kept);
    assert.equal(await page.locator(kept).innerText(), 'Lock both doors');
    await clipboard('nothing was copied');
    await use(page);
    await page.getByRole('button', { name: 'Copy your wording' }).click();
    await until('the copy', async () => await clipboard() === 'Lock both doors');
    await o.shot('ui-window-kept-main');
  });
  assert.deepEqual(o.errors, []);
} catch (error) { await o.shot('ui-window-failed').catch(() => {}); console.log('page errors:', o.errors); throw error; } finally { await o.close(); }
console.log(failed.length ? `\n${failed.length} failed` : 'A page works in its own window.');
process.exitCode = failed.length ? 1 : 0;

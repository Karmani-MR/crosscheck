// The UI in a real Obsidian, with a stand-in store, worked by keyboard alone.
// Run with: node test/ui/ui.mjs [light] [late]   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';

const MAIN = 'Crosscheck/Pick a booking system.md';
const step = name => console.log('-', name);
const o = await open({ entry: 'test/ui/main.ts', dark: !process.argv.includes('light') });
const { page } = o, keys = page.keyboard;

/** Runs `fn(fake, arg)` against the stand-in store. */
const fake = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck.fake, arg), [String(fn), arg]);
const calls = name => fake((f, name) => f.calls.filter(c => c[0] === name), name);
const command = id => page.evaluate(id => { window.app.commands.executeCommandById(`crosscheck:${id}`); }, id);
/** What has the focus, in terms a reader of this file knows. */
const focus = () => page.evaluate(() => { const e = document.activeElement; return e.dataset.cc ?? e.dataset.proposal ?? e.dataset.item ?? e.dataset.page ?? e.dataset.action ?? e.tagName; });
const focused = async want => { for (let i = 0; i < 30 && await focus() !== want; i++) await wait(100); assert.equal(await focus(), want); };
const see = selector => page.locator(`${selector}:visible`).first().waitFor({ timeout: 5000 });
const question = () => page.locator('[data-cc="question"]:visible').inputValue();
/** Tabs forward until the wanted control has the focus. */
const tabTo = async want => { for (let i = 0; i < 40; i++) { if (await focus() === want) return; await keys.press('Tab'); } assert.fail(`Tab never reached ${want}, stopped at ${await focus()}`); };

try {
  await fake((f, late) => { f.late = late; }, process.argv.includes('late'));
  step('open a page from the list');
  await command('open-list');
  await see('[data-page]');
  for (let i = 0; i < 5 && await focus() !== MAIN; i++) await keys.press('ArrowDown');
  await focused(MAIN);
  await keys.press('Enter');
  await focused('question');

  step('every control on the page has a name');
  const nameless = await page.evaluate(() => [...document.querySelectorAll('.crosscheck-frame :is(button, input, select, textarea)')].filter(e => e.checkVisibility()
    && !(e.ariaLabel || e.innerText?.trim() && e.tagName === 'BUTTON' || document.getElementById(e.getAttribute('aria-labelledby'))?.textContent)).map(e => e.outerHTML.slice(0, 120)));
  assert.deepEqual(nameless, []);

  step('ask, and write the next question while it runs');
  await keys.type('Check this.');
  await keys.press('Shift+Enter');
  await keys.type('We want a deposit.');
  await keys.press('Enter');
  await see('[data-cc="stop"]');
  const [[, sent]] = await calls('send');
  assert.equal(sent.question, 'Check this.\nWe want a deposit.');
  assert.ok(sent.packet.includes(sent.question));
  assert.equal(await question(), '');
  await keys.type('Half a sentence');
  await page.evaluate(() => document.activeElement.setSelectionRange(2, 6));
  await fake((f, path) => f.activity(path, 'Reading the plans page'), MAIN);
  await see('.crosscheck-activity');

  step('an answer with a challenge arrives and leaves the typing alone');
  await fake((f, path) => f.finish(path, { by: 'Codex', reply: Array(6).fill('One decision does not hold, because the free plan cannot take deposits.').join('\n\n'), proposals: [
    f.proposal(3, 'challenge', 'The free plan cannot take deposits', { target: 'd1', source: 'https://example.com/plans' }),
    f.proposal(4, 'open', 'Is a deposit worth paying for?', { restsOn: ['d1'] }),
  ] }), MAIN);
  await see('.crosscheck-line');
  const ends = await page.evaluate(() => {
    const box = document.querySelector('.crosscheck-frame').getBoundingClientRect(), path = document.querySelector('.crosscheck-line path'), length = path.getTotalLength();
    const off = (selector, at) => { const r = document.querySelector(selector).getBoundingClientRect(), y = at.y + box.top; return y >= r.top && y <= r.bottom; };
    return [off('[data-proposal="p3"]', path.getPointAtLength(0)), off('[data-item="d1"]', path.getPointAtLength(length))];
  });
  assert.deepEqual(ends, [true, true], 'the line joins the challenge and the decision');
  await see('[data-item="d1"][data-state="challenged"]');
  await see('[data-item="n1"][data-shaky]');
  assert.equal(await focus(), 'question');
  assert.equal(await question(), 'Half a sentence');
  assert.deepEqual(await page.evaluate(() => [document.activeElement.selectionStart, document.activeElement.selectionEnd]), [2, 6]);
  assert.match(await page.locator('.crosscheck-live').innerText(), /challenges D1.*2 changes to settle/);
  await wait(400);
  const hidden = await page.evaluate(() => document.querySelector('[data-proposal="p4"]').getBoundingClientRect().bottom > document.querySelector('.crosscheck-thread').getBoundingClientRect().bottom);
  assert.equal(await page.locator('.crosscheck-way-in .crosscheck-icon').isVisible(), hidden, 'an arrow shows exactly when there is more below');
  const top = await page.evaluate(() => { const t = document.querySelector('.crosscheck-thread'), r = [...t.querySelectorAll('[data-turn]')].at(-1).getBoundingClientRect(), b = t.getBoundingClientRect(); return { start: r.top - b.top, below: r.bottom - b.bottom }; });
  assert.ok(top.start < 60 || top.below <= 0, `the new answer is in view: ${JSON.stringify(top)}`);
  await page.locator('.crosscheck-line').waitFor({ state: 'detached', timeout: 5000 });

  step('a letter typed in the question is a letter');
  await keys.press('End');
  await keys.type(' okra');
  assert.equal((await calls('answerChallenge')).length, 0);

  step('settle everything without the mouse');
  await keys.press('Escape');
  await focused('p3');
  await keys.press('ArrowDown');
  await focused('p4');
  await keys.press('ArrowUp');
  await keys.press('o');
  await see('[data-item="d1"][data-state="reopened"]');
  await see('[data-item="n1"][data-flagged]');
  await focused('p4');
  await keys.press('e');
  await keys.press('End');
  await keys.type(' Ask first.');
  // An update in the middle of an edit must not take the words away.
  await fake((f, path) => f.edit(path, p => { p.goal += ' Soon.'; }), MAIN);
  await wait(200);
  await keys.press('Enter');
  await focused('question');
  await fake((f, path) => f.edit(path, p => { p.turns.push(f.answer(3, 'Claude', '09:30', 'What next?', 'Two things.', [f.proposal(5, 'next', 'Ask two regulars about deposits'), f.proposal(6, 'next', 'Paint the shed')])); }), MAIN);
  await see('[data-proposal="p5"]');
  await keys.press('Escape');
  await focused('p5');
  await keys.press('a');
  await focused('p6');
  await keys.press('r');
  await focused('question');
  assert.equal(await question(), 'Half a sentence okra');
  assert.deepEqual((await calls('answerChallenge')).map(c => c.slice(1)), [['p3', 'reopen']]);
  assert.deepEqual((await calls('settle')).map(c => c.slice(1)), [
    ['p4', { accept: true, text: 'Is a deposit worth paying for? Ask first.' }], ['p5', { accept: true }], ['p6', { accept: false }]]);

  step('say that a next step still holds');
  await page.evaluate(() => document.querySelector('.crosscheck-tools button').focus());
  await tabTo('still-holds');
  await keys.press('Enter');
  await page.locator('[data-item="n1"][data-flagged]').waitFor({ state: 'detached' });
  assert.deepEqual((await calls('stillHolds')).map(c => c[1]), ['n1']);
  assert.notEqual(await focus(), 'BODY');

  step('look at the text, change it and send it');
  await tabTo('question');
  await tabTo('preview');
  await keys.press('Enter');
  await see('[data-cc="packet"]');
  await page.evaluate(() => document.querySelector('.crosscheck-packet textarea').focus());
  await keys.press('Control+End');
  await keys.type(' Twelve kayaks.');
  await tabTo('question');
  await keys.type('!');
  await tabTo('question');
  await keys.press('Enter');
  await focused('notice');
  await keys.press('Tab');
  await focused('as-edited');
  // Longer than the moment in which a second press is ignored.
  await wait(800);
  await keys.press('Enter');
  await see('[data-cc="stop"]');
  assert.ok((await calls('send')).at(-1)[1].packet.endsWith('Half a sentence okra Twelve kayaks.'));

  step('stop');
  await tabTo('stop');
  await keys.press('Enter');
  await focused('question');
  assert.equal((await calls('stop')).length, 1);

  step('a refused question stays in the field');
  await fake((f, path) => { f.finish(path, { state: 'stopped' }); f.refuse = 'The note could not be saved.'; }, MAIN);
  await page.locator('[data-cc="stop"]').waitFor({ state: 'detached' });
  await keys.type('One more thing');
  await keys.press('Enter');
  // The message before it was edited, so this one is shown first.
  await see('[data-cc="notice"]');
  await wait(800);
  await focused('question');
  await keys.press('Enter');
  await page.getByText('The note could not be saved.').waitFor();
  assert.equal(await question(), 'One more thing');
  await fake(f => { f.refuse = ''; });
  await tabTo('preview');
  await keys.press('Enter');

  step('scrolled back, the reader is left in peace');
  await fake((f, path) => f.edit(path, p => { for (let i = 10; i < 14; i++) p.turns.push(f.answer(i, 'Codex', '10:00', 'Again?', Array(12).fill('A line.').join('\n\n'))); }), MAIN);
  await wait(500);
  const at = await page.evaluate(() => { const t = document.querySelector('.crosscheck-thread'); t.scrollTop = 120; return t.scrollTop; });
  await wait(200);
  await fake((f, path) => f.edit(path, p => { p.turns.push(f.answer(14, 'Codex', '10:05', 'And now?', 'Yes.')); }), MAIN);
  await wait(500);
  assert.equal(await page.evaluate(() => document.querySelector('.crosscheck-thread').scrollTop), at);

  step('the note is renamed, breaks, is mended and goes away');
  const moved = 'Crosscheck/Booking.md';
  await fake((f, [from, to]) => f.rename(from, to), [MAIN, moved]);
  await wait(200);
  assert.equal(await question(), 'One more thing');
  const good = await fake((f, path) => { const { page } = f.pages.get(path).view; f.update(path, { status: 'unreadable', page: null, why: 'Line 3 is broken.' }); return page; }, moved);
  await page.getByText('Line 3 is broken.').waitFor();
  assert.equal(await question(), 'One more thing');
  await fake((f, [path, page]) => f.update(path, { status: 'ready', page, why: '' }), [moved, good]);
  await see('[data-item="d2"]');
  await fake((f, path) => f.update(path, { status: 'missing', page: null, why: 'This page was deleted.' }), moved);
  await page.getByText('This note is gone').waitFor();

  step('make a page');
  await command('new-page');
  await see('.crosscheck-modal');
  await keys.press('Enter');
  await page.getByText('Give the page a title first.').waitFor();
  await keys.type('Winter storage');
  await keys.press('Tab');
  await keys.type('Keep twelve kayaks dry.');
  await keys.press('Control+Enter');
  await focused('question');
  assert.deepEqual((await calls('createPage')).at(-1).slice(1), ['Winter storage', 'Keep twelve kayaks dry.']);

  step('paste a chat');
  await command('paste-chat');
  await see('.crosscheck-modal');
  await keys.type('ChatGPT');
  await keys.press('Tab');
  await keys.type('Use the old barn.');
  await keys.press('Control+Enter');
  await see('[data-turn="t1"][data-state="pasted"]');
  assert.deepEqual((await calls('pasteChat')).map(c => c.slice(1)), [['ChatGPT', 'Use the old barn.']]);

  step('start from a task');
  await fake(f => { f.tasks = [{ path: 'Tasks/Quote for a trailer.md', title: 'Quote for a trailer', provider: 'claude' }]; f.emit(); });
  await command('open-list');
  await see('[data-group="needs-you"] .crosscheck-list-note');
  await page.evaluate(() => document.querySelector('[data-task]').focus());
  await keys.press('Enter');
  await see('.crosscheck-goal a.internal-link');
  await see('[data-cc="packet"]');
  assert.equal(await question(), 'Do what the goal asks.');
  assert.equal(await page.locator('[data-cc="provider"]:visible').inputValue(), 'claude');
  await page.getByText('Page started. Answers stay on it and are not written back to the note.').waitFor();

  step('the line goes away as soon as it would point at the wrong thing');
  await command('open-list');
  for (const [name, spoil] of [['Scrolled', () => { [...document.querySelectorAll('.crosscheck-thread')].find(el => el.offsetParent).scrollTop -= 60; }], ['Answered', () => [...document.querySelectorAll('[data-proposal="p1"] [data-action="keep"]')].at(-1).click()]]) {
    const path = `Crosscheck/${name}.md`;
    await fake((f, [path, title]) => f.add(path, { title, goal: 'Plan\n\n\\## The **winter** ##\n\n```text\n\\## code\n```', sample: false, questions: [], next: [], turns: Array.from({ length: 2 }, (_, i) => f.answer(i + 1, 'Codex', '09:00', 'Go on?', Array(9).fill('Yes.').join('\n\n'))), decisions: [{ id: 'd1', text: 'Close in winter', line: 9, restsOn: [], checkAgain: [], state: 'standing', challenges: [] }] }), [path, name]);
    await command('open-list');
    await page.evaluate(path => document.querySelector(`[data-page="${path}"]`).focus(), path);
    await keys.press('Enter');
    await focused('question');
    assert.deepEqual(await page.locator('.crosscheck-goal:visible').evaluate(el => [el.querySelector('strong').textContent, el.querySelector('code').textContent.trim()]), ['The winter', '\\## code']);
    await keys.type('Check.');
    await keys.press('Enter');
    await see('[data-cc="stop"]');
    await fake((f, path) => f.finish(path, { reply: 'No.', proposals: [f.proposal(1, 'challenge', 'Winter had &lt;9 trips, 50\\%\\% down', { target: 'd1' })] }), path);
    await page.getByText('Winter had <9 trips, 50%% down').locator('visible=true').first().waitFor();
    await see('.crosscheck-line');
    await page.evaluate(spoil);
    await wait(250);
    assert.equal(await page.locator('.crosscheck-line').count(), 0, name);
  }

  step('no motion for those who ask for none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fake(f => f.add('Crosscheck/Calm.md', { ...f.pages.get('Crosscheck/Winter storage.md').view.page, title: 'Calm', turns: [], decisions: [{ id: 'd1', text: 'Close in winter', line: 9, restsOn: [], checkAgain: [], state: 'standing', challenges: [] }] }));
  await command('open-list');
  await page.evaluate(() => document.querySelector('[data-page="Crosscheck/Calm.md"]').focus());
  await keys.press('Enter');
  await focused('question');
  await keys.type('Check.');
  await keys.press('Enter');
  await see('.crosscheck-ring');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.crosscheck-run .crosscheck-ring')).animationName), 'none');
  await fake(f => f.finish('Crosscheck/Calm.md', { reply: 'No.', proposals: [f.proposal(1, 'challenge', 'Winter is busy', { target: 'd1' })] }));
  await see('[data-item="d1"][data-state="challenged"]');
  await wait(400);
  assert.equal(await page.locator('.crosscheck-line').count(), 0);

  step('settings: a typed path is saved before the test question is asked');
  await o.openSettings();
  await page.locator('[data-provider="codex"] input').fill('/opt/codex');
  await page.locator('[data-provider="codex"]').getByRole('button', { name: 'Send test question' }).click();
  await see('[data-provider="codex"][data-state="testing"]');
  const order = await fake(f => f.calls.filter(c => c[1] === 'codex').map(c => c[0]));
  assert.deepEqual(order.slice(-2), ['setProvider', 'testProvider']);

  assert.deepEqual(o.errors, []);
  console.log('The UI works by keyboard.');
} catch (error) {
  await o.shot('ui-failed');
  console.log('page errors:', o.errors);
  throw error;
} finally { await o.close(); }

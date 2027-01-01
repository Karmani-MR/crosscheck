// The UI in a real Obsidian, with a stand-in store, worked by keyboard alone.
// Run with: node test/ui/ui.mjs [light] [late]   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';

const MAIN = 'Crosscheck/Pick a booking system.md';
const step = name => console.log('-', name);
const look = process.argv.includes('light') ? 'light' : 'dark';
const o = await open({ entry: 'test/ui/main.ts', dark: look === 'dark' });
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
/** "Show the text" is on in this store: the first Enter shows what would go and sends nothing, a later one sends. */
const ask = async () => {
  const before = (await calls('send')).length;
  await keys.press('Enter');
  await see('[data-cc="notice"]');
  assert.equal((await calls('send')).length, before);
  await wait(800);
  await keys.press('Enter');
  await see('[data-cc="stop"]');
};
/** Tabs forward until the wanted control has the focus. */
const tabTo = async want => { for (let i = 0; i < 60; i++) { if (await focus() === want) return; await keys.press('Tab'); } assert.fail(`Tab never reached ${want}, stopped at ${await focus()}`); };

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
  await ask();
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
  await keys.type(' Ask first. *');
  assert.equal(await page.locator('.crosscheck-proposal .crosscheck-saved:visible').count(), 1);
  await o.shot(`ui-edit-saved-as-${look}`);
  await keys.press('Backspace');
  await keys.press('Backspace');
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
  const copied = async () => { await page.locator('[aria-label="Copy chat for any AI"]:visible').click(); const note = page.locator('.notice').last(); await note.waitFor(); const text = await note.innerText(); await note.click(); await wait(500); return text; };
  // A chat can't be pasted into a chat that can't be read, so it is not advised.
  assert.equal(await copied(), 'Chat copied. Paste it into any AI.');
  await fake((f, [path, page]) => f.update(path, { status: 'ready', page, why: '' }), [moved, good]);
  await see('[data-item="d2"]');
  assert.equal(await copied(), 'Chat copied. Paste it into any AI, then use "Paste a chat" to bring the answer back.');
  await fake((f, path) => f.update(path, { status: 'missing', page: null, why: 'This page was deleted.' }), moved);
  await page.getByText('This note is gone').waitFor();

  step('start a new chat and type at once');
  await command('new-page');
  await focused('question');
  await page.getByText('What are you working on?').waitFor();
  assert.equal(await page.locator('.modal, .crosscheck-modal').count(), 0);
  assert.equal(await page.locator('.crosscheck-belief:visible').count(), 0);
  assert.equal(await page.locator('.crosscheck-title:visible').innerText(), 'New chat');
  await keys.type('Where do twelve kayaks go in winter?');
  await o.shot(`ui-new-chat-${look}`);
  // The same one comes back, with what was typed in it.
  assert.equal(await page.locator('[data-page][aria-current]').innerText(), 'New chat');
  await command('open-list');
  await command('new-page');
  await focused('question');
  assert.equal(await question(), 'Where do twelve kayaks go in winter?');
  assert.equal((await calls('newChat')).length, 2);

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
  await page.getByText('Chat started. Answers stay in it and are not written back to the note.').waitFor();

  step('the line goes away as soon as it would point at the wrong thing');
  await command('open-list');
  for (const [name, spoil] of [['Scrolled', () => { [...document.querySelectorAll('.crosscheck-thread')].find(el => el.offsetParent).scrollTop -= 60; }], ['Answered', () => [...document.querySelectorAll('[data-proposal="p1"] [data-action="keep"]')].at(-1).click()]]) {
    const path = `Crosscheck/${name}.md`;
    await fake((f, [path, title]) => f.add(path, { title, goal: 'Plan the winter.', sample: false, questions: [], next: [], turns: Array.from({ length: 2 }, (_, i) => f.answer(i + 1, 'Codex', '09:00', 'Go on?', Array(9).fill('Yes.').join('\n\n'))), decisions: [{ id: 'd1', text: 'Close in winter', line: 9, restsOn: [], checkAgain: [], state: 'standing', challenges: [] }] }), [path, name]);
    await command('open-list');
    await page.evaluate(path => document.querySelector(`[data-page="${path}"]`).focus(), path);
    await keys.press('Enter');
    await focused('question');
    await keys.type('Check.');
    await ask();
    await fake((f, path) => f.finish(path, { reply: 'No.', proposals: [f.proposal(1, 'challenge', 'Winter had <9 trips, 50%% down', { target: 'd1' })] }), path);
    await page.getByText('Winter had <9 trips, 50%% down').locator('visible=true').first().waitFor();
    await see('.crosscheck-line');
    await page.evaluate(spoil);
    await wait(250);
    assert.equal(await page.locator('.crosscheck-line').count(), 0, name);
  }

  step('in a narrow page the button for a challenged decision and the line to it cover no words');
  const roomy = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await page.setViewportSize({ width: 860, height: 700 });
  const narrow = 'Crosscheck/Narrow.md';
  await fake((f, path) => f.add(path, { title: 'Narrow', goal: Array(6).fill('Take bookings before spring.').join('\n\n'), sample: false, questions: [], next: [], decisions: [{ id: 'd1', text: 'Close in winter', line: 9, restsOn: [], checkAgain: [], state: 'standing', challenges: [] }],
    turns: [1, 2, 3].map(i => f.answer(i, 'Codex', '09:00', 'How many kayaks do we own, and which day of the week are we closed? Answer in one sentence, please.', Array(5).fill('You own twelve kayaks and are closed on Tuesdays, and that is true all year round.').join('\n\n'))) }), narrow);
  await command('open-list');
  await page.evaluate(path => document.querySelector(`[data-page="${path}"]`).focus(), narrow);
  await keys.press('Enter');
  await focused('question');
  await keys.type('Check.');
  await ask();
  await fake((f, path) => f.finish(path, { reply: 'It does not hold.', proposals: [f.proposal(1, 'challenge', 'Winter is busy', { target: 'd1' })] }), narrow);
  await see('.crosscheck-line');
  await see('.crosscheck-away');
  /** Words that share a spot with the button or the line, and are not cut off by the edge of the part that scrolls. */
  const covered = () => page.evaluate(() => {
    const frame = [...document.querySelectorAll('.crosscheck-frame')].find(e => e.offsetParent), box = frame.getBoundingClientRect(), found = new Set();
    const spots = [], path = frame.querySelector('.crosscheck-line path'), away = frame.querySelector('.crosscheck-away').getBoundingClientRect();
    if (path) for (let i = 0, all = path.getTotalLength(); i <= all; i += 2) { const p = path.getPointAtLength(i); spots.push([p.x + box.left, p.y + box.top]); }
    for (let x = away.left; x <= away.right; x += 3) for (let y = away.top; y <= away.bottom; y += 3) spots.push([x, y]);
    const walk = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT), range = document.createRange();
    while (walk.nextNode()) {
      const { parentElement: el } = walk.currentNode, scroller = el.closest('.crosscheck-thread, .crosscheck-belief'), clip = [scroller, frame.querySelector('.crosscheck-scroll')].filter(Boolean).map(e => e.getBoundingClientRect()).filter(r => r.height);
      if (el.closest('.crosscheck-away') || !el.checkVisibility()) continue;
      range.selectNodeContents(walk.currentNode);
      for (const r of range.getClientRects()) {
        const top = Math.max(r.top, ...(scroller ? clip : []).map(c => c.top)), bottom = Math.min(r.bottom, ...(scroller ? clip : []).map(c => c.bottom));
        if (spots.some(([x, y]) => x > r.left && x < r.right && y > top && y < bottom)) found.add(walk.currentNode.data.slice(0, 40));
      }
    }
    return { line: !!path, found: [...found] };
  });
  assert.deepEqual(await covered(), { line: true, found: [] });
  // The line has reached the button by now.
  await wait(500);
  await o.shot(`ui-challenged-narrow-${look}`);

  step('the turns of a chat are as far apart as its own styles say, not those of the agents');
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.crosscheck-turns')].find(e => e.offsetParent).findAll('.crosscheck-turn').map(e => e.getBoundingClientRect())
    .map((box, i, all) => i ? Math.round(box.top - all[i - 1].bottom) : 0)), [0, 22, 22, 22]);

  step('the button comes and goes without moving the words');
  const words = () => page.evaluate(() => { const frame = [...document.querySelectorAll('.crosscheck-frame')].find(e => e.offsetParent); return { top: Math.round(frame.querySelector('[data-turn="t1"]').getBoundingClientRect().top), away: frame.querySelector('.crosscheck-away').checkVisibility() }; });
  /** Scrolls until the button shows or hides, and says how far the words moved more than they were scrolled. */
  const slip = away => page.evaluate(async away => {
    const frame = [...document.querySelectorAll('.crosscheck-frame')].find(e => e.offsetParent), scroll = frame.querySelector('.crosscheck-scroll'), first = frame.querySelector('[data-turn="t1"]'), button = frame.querySelector('.crosscheck-away');
    const frames = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 30))));
    for (let i = 0; i < 200; i++) {
      if (button.checkVisibility() === away) return 'already there';
      const top = first.getBoundingClientRect().top;
      scroll.scrollTop += away ? 6 : -6;
      await frames();
      if (button.checkVisibility() === away) return Math.round(first.getBoundingClientRect().top - top + (away ? 6 : -6));
    }
    return 'never';
  }, away);
  assert.equal((await words()).away, true);
  assert.equal(await slip(false), 0);
  assert.equal(await slip(true), 0);
  assert.deepEqual(await covered(), { line: false, found: [] });

  step('a wide page covers no words either');
  await page.setViewportSize(roomy);
  await fake((f, path) => f.edit(path, p => { for (let i = 1; i < 30; i++) p.questions.push({ id: `q${i}`, text: `Question number ${i}?`, line: 20 + i, restsOn: [], checkAgain: [], state: 'open' }); }), narrow);
  await see('[data-item="q29"]');
  await page.evaluate(() => { const belief = [...document.querySelectorAll('.crosscheck-belief')].find(e => e.offsetParent); belief.scrollTop = 500; });
  await see('.crosscheck-away');
  await o.shot(`ui-challenged-wide-${look}`);
  assert.deepEqual((await covered()).found, []);

  step('a long name keeps its ending on the button that sends');
  const named = 'The quick local model on the shop computer (added)';
  await page.setViewportSize({ width: 860, height: 700 });
  const before = await fake((f, name) => { const old = f.providers; f.providers = old.map(p => ({ ...p, name })); f.emit(); return old.map(p => p.name); }, named);
  await page.locator('[data-cc="send"]:visible', { hasText: named }).waitFor();
  assert.deepEqual(await page.locator('[data-cc="send"]:visible').evaluate(send => {
    const out = send.getBoundingClientRect(), pane = send.closest('.crosscheck-composer').getBoundingClientRect(), range = document.createRange();
    range.selectNodeContents(send);
    const inside = (a, b) => a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
    return { words: [...range.getClientRects()].every(r => inside(r, out)), button: inside(out, pane), scrolls: send.scrollWidth > send.clientWidth };
  }), { words: true, button: true, scrolls: false });
  await o.shot(`ui-long-name-${look}`);
  await fake((f, names) => { f.providers = f.providers.map((p, i) => ({ ...p, name: names[i] })); f.emit(); }, before);
  await page.setViewportSize(roomy);

  step('chats with the same title are told apart by their file');
  await fake(f => { for (const path of ['Crosscheck/Deposit.md', 'Crosscheck/Deposit 2.md', 'Old/Deposit.md']) f.add(path, { title: 'Deposit', goal: '', sample: false, questions: [], next: [], turns: [], decisions: [] }); });
  await command('open-list');
  const row = path => page.locator(`[data-page="${path}"]`).innerText();
  assert.match(await row('Crosscheck/Deposit 2.md'), /^Deposit\s+Deposit 2\.md$/);
  assert.match(await row('Crosscheck/Deposit.md'), /^Deposit\s+Crosscheck\/Deposit\.md$/);
  assert.equal(await row(narrow), 'Narrow\n1 challenge');
  await command('open-page');
  await page.locator('.prompt-input').fill('Deposit 2');
  await page.locator('.suggestion-item', { hasText: 'Deposit · Deposit 2.md' }).waitFor();
  await o.shot(`ui-same-title-${look}`);
  await keys.press('Escape');

  step('in a short, narrow window the thread, the text and Send all stay in reach');
  await page.setViewportSize({ width: 720, height: 640 });
  await fake(f => f.provider('codex', { state: 'signed-out', message: 'Not signed in' }));
  await command('sample-page');
  await see('.crosscheck-sample-note');
  assert.match(await page.locator('.crosscheck-sample-note:visible').innerText(), /No AI was asked/);
  await focused('question');
  for (const signedIn of [false, true]) {
    if (signedIn) {
      await fake(f => f.provider('codex', { state: 'signed-in', message: '' }));
      await page.locator('[data-cc="question"]:visible').fill('One\nTwo\nThree');
    }
    if (await page.locator('[data-cc="packet"]:visible').count() === 0) await page.locator('.crosscheck-foot button:visible').click();
    await see('[data-cc="packet"]');
    await wait(300);
    const fits = await page.evaluate(() => {
      const frame = [...document.querySelectorAll('.crosscheck-frame')].find(e => e.offsetParent), box = frame.getBoundingClientRect(), of = s => frame.querySelector(s).getBoundingClientRect();
      const inside = s => { const r = of(s); return r.height > 0 && r.top >= box.top && r.bottom <= Math.min(box.bottom, innerHeight); };
      return { thread: of('.crosscheck-scroll').height >= 80, text: inside('[data-cc="packet"]'), question: inside('[data-cc="question"]'), send: inside('[data-cc="send"]'), hide: inside('.crosscheck-foot button') };
    });
    await o.shot(`ui-short-${signedIn ? 'ready' : 'signed-out'}-${look}`);
    assert.deepEqual(fits, { thread: true, text: true, question: true, send: true, hide: true });
  }

  step('the sample stops saying that no AI was asked once one was');
  await page.locator('.crosscheck-foot button:visible').click();
  const sample = await page.evaluate(() => [...document.querySelectorAll('[data-page][aria-current]')].at(-1)?.dataset.page);
  await fake((f, path) => f.edit(path, p => { while (p.turns.length < 3) p.turns.push(f.answer(p.turns.length + 1, 'Codex', '09:00', 'And in winter?', 'Yes.')); }), sample);
  await page.locator('.crosscheck-sample-note:visible', { hasText: 'The shop and the first two answers are made up.' }).waitFor();
  assert.doesNotMatch(await page.locator('.crosscheck-sample-note:visible').innerText(), /No AI/);
  await page.setViewportSize(roomy);

  step('no motion for those who ask for none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fake(f => f.add('Crosscheck/Calm.md', { title: 'Calm', goal: 'Plan the winter.', sample: false, questions: [], next: [], turns: [], decisions: [{ id: 'd1', text: 'Close in winter', line: 9, restsOn: [], checkAgain: [], state: 'standing', challenges: [] }] }));
  await command('open-list');
  await page.evaluate(() => document.querySelector('[data-page="Crosscheck/Calm.md"]').focus());
  await keys.press('Enter');
  await focused('question');
  await keys.type('Check.');
  await ask();
  await see('.crosscheck-ring');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.crosscheck-run .crosscheck-ring')).animationName), 'none');
  await fake(f => f.finish('Crosscheck/Calm.md', { reply: 'No.', proposals: [f.proposal(1, 'challenge', 'Winter is busy', { target: 'd1' })] }));
  await see('[data-item="d1"][data-state="challenged"]');
  await wait(400);
  assert.equal(await page.locator('.crosscheck-line').count(), 0);

  step('settings: a typed path is saved before the test question is asked');
  const settings = await o.openSettings(), codex = settings.locator('[data-provider="codex"]');
  assert.equal(await codex.locator('input').isVisible(), false);
  await codex.locator('summary').click();
  await codex.locator('input').fill('/opt/codex');
  const previousTests = (await calls('testProvider')).length;
  await codex.getByRole('button', { name: 'Test', exact: true }).click();
  assert.equal(await codex.locator('.crosscheck-test pre').textContent(), 'Reply with the single word: ready');
  assert.equal((await calls('testProvider')).length, previousTests);
  await codex.getByRole('button', { name: 'Send test question' }).click();
  await settings.locator('[data-provider="codex"][data-state="testing"]').waitFor();
  const order = await fake(f => f.calls.filter(c => c[1] === 'codex').map(c => c[0]));
  assert.deepEqual(order.slice(-2), ['setProvider', 'testProvider']);

  step('settings: an answers folder that Obsidian cannot see is refused');
  const answers = settings.locator('.setting-item').filter({ hasText: 'Answers folder' });
  for (const hidden of ['.answers', 'Work/.answers']) {
    await answers.locator('input').fill(hidden);
    await answers.locator('input').blur();
    await answers.getByText('was not saved').waitFor();
  }
  await answers.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await o.shot(`ui-settings-${look}`, settings);
  assert.deepEqual(await calls('setSettings').then(all => all.filter(c => 'answers' in c[1])), []);
  await answers.locator('input').fill('Work/Answers');
  await answers.locator('input').blur();
  assert.equal(await answers.getByText('was not saved').count(), 0);
  assert.deepEqual((await calls('setSettings')).at(-1)[1], { answers: 'Work/Answers' });
  const chats = settings.locator('.setting-item').filter({ hasText: 'Chat folder' });
  await chats.locator('input').fill('.chats');
  await chats.locator('input').blur();
  await chats.getByText('was not saved').waitFor();
  assert.deepEqual(await calls('setSettings').then(all => all.filter(c => 'folder' in c[1])), []);

  step('settings: an AI of your own is added, changed and removed, and an unfinished form is kept');
  let form = settings.locator('.crosscheck-own-form');
  const field = name => form.locator(`[data-own="${name}"]`);
  await form.getByRole('button', { name: 'Add an AI' }).click();
  assert.equal(await form.locator('[data-own]').count(), 0);
  await form.locator('select:not(.is-measuring)').selectOption({ label: 'Ollama' });
  assert.equal(await field('url').isVisible(), false);
  assert.equal(await field('url').inputValue(), 'http://localhost:11434/v1');
  await form.locator('select:not(.is-measuring)').selectOption({ label: 'Another program' });
  await form.getByText('Never use a shell here').waitFor();
  await field('name').fill('Mine');
  await field('file').fill('/opt/mine');
  await field('args').fill('--model\n{model}\n\n a b ');
  await o.closeSettings();
  const again = await o.openSettings();
  form = again.locator('.crosscheck-own-form');
  assert.equal(await field('args').inputValue(), '--model\n{model}\n\n a b ');
  await field('file').evaluate(el => el.scrollIntoView({ block: 'center' }));
  await o.shot(`ui-add-ai-${look}`, again);
  await fake(f => { f.refuse = 'There is already an AI with that name.'; });
  await form.getByRole('button', { name: 'Save' }).click();
  await form.getByText('already an AI').waitFor();
  assert.equal(await field('name').inputValue(), 'Mine');
  await fake(f => { f.refuse = ''; });
  await form.getByRole('button', { name: 'Save' }).click();
  const mine = again.locator('[data-provider="own-00000001"]');
  assert.doesNotMatch(await mine.innerText(), /\/opt\/mine|--model/);
  await mine.getByText('See the program and arguments').waitFor();
  await mine.getByText('Crosscheck cannot limit it.').waitFor();
  assert.deepEqual((await calls('saveOwn')).at(-1), ['saveOwn', { kind: 'program', name: 'Mine', file: '/opt/mine', args: ['--model', '{model}', 'a b'] }, '', 'own-00000001']);
  await mine.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await o.shot(`ui-added-ai-${look}`, again);
  await mine.getByRole('button', { name: 'Edit' }).click();
  assert.equal(await field('file').inputValue(), '/opt/mine');
  assert.equal(await field('args').inputValue(), '--model\n{model}\na b');
  await field('name').fill('Renamed');
  await form.getByRole('button', { name: 'Save' }).click();
  await mine.getByText('Renamed (added)').waitFor();
  await mine.getByRole('button', { name: 'Remove' }).click();
  await mine.getByRole('button', { name: 'Remove it?' }).waitFor();
  assert.equal((await calls('removeOwn')).length, 0);
  await mine.getByRole('button', { name: 'Remove it?' }).click();
  await mine.waitFor({ state: 'detached' });

  step('settings: a service online has no field for a key itself, and says that it may cost money');
  for (const safe of [false, true]) {
    await fake((f, safe) => { f.keysAreSafe = safe; }, safe);
    await form.getByRole('button', { name: 'Add an AI' }).click();
    await form.locator('select:not(.is-measuring)').selectOption({ label: 'OpenAI (online, needs a key)' });
    await form.getByText('may cost money').waitFor();
    const stores = safe && await o.page.evaluate(() => !!window.app.secretStorage);
    assert.equal(await field('key').getByText('cannot keep a key safely').count(), stores ? 0 : 1);
    assert.equal(await field('key').locator('.setting-item-control > *').count() > 0, stores);
    await field('key').evaluate(el => el.scrollIntoView({ block: 'center' }));
    await o.shot(`ui-add-online-${safe ? 'safe' : 'unsafe'}-${look}`, again);
    await field('env').fill('FAR_KEY');
    await form.getByRole('button', { name: 'Save' }).click();
    await mine.getByText('Online, at https://api.openai.com/v1').waitFor();
    assert.deepEqual((await calls('saveOwn')).at(-1)[1], { kind: 'online', name: 'OpenAI', url: 'https://api.openai.com/v1', key: { env: 'FAR_KEY' } });
    await mine.getByRole('button', { name: 'Remove' }).click();
    await mine.getByRole('button', { name: 'Remove it?' }).click();
    await mine.waitFor({ state: 'detached' });
  }

  step("settings: a tool's own memory is off until it is switched on");
  const memory = again.locator('[data-memory="codex"]');
  await memory.getByText('without its own memory').waitFor();
  await memory.locator('.checkbox-container').click();
  await memory.getByText('It may use its own memory.').waitFor();
  assert.deepEqual((await calls('setProvider')).at(-1), ['setProvider', 'codex', { memory: true }]);

  assert.deepEqual(o.errors, []);
  console.log('The UI works by keyboard.');
} catch (error) {
  await o.shot('ui-failed');
  console.log('page errors:', o.errors);
  throw error;
} finally { await o.close(); }

// A double click must never settle what only the second click lands on, and the chat search must not hide work.
// Run with: node test/ui/chat-guards.mjs [light]   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';

const MAIN = 'Crosscheck/Pick a booking system.md';
const theme = process.argv[2] === 'light' ? 'light' : 'dark';
const o = await open({ entry: 'test/ui/main.ts', dark: theme === 'dark' }), { page } = o;
page.setDefaultTimeout(10000);
const fake = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck.fake, arg), [String(fn), arg]);
const settled = () => fake(f => f.calls.filter(c => c[0] === 'settle' || c[0] === 'answerChallenge').length);
const step = name => console.log('-', name);
const centre = async locator => { const { x, y, width, height } = await locator.boundingBox(); return [x + width / 2, y + height / 2]; };

const QUESTION = 'We rent twelve kayaks in two sizes and close the shop on Sundays.\nCustomers want to book the evening before.\nSome do not turn up.\nCan we take a deposit without paying for software?\nWhat would you do first?';

/** Two long turns. The older one is folded or opened by its heading, and each has a change waiting. */
const arrange = (path, reply) => fake((f, [path, QUESTION, reply]) => f.add(path, { title: 'Guards', goal: '', sample: false, decisions: [], questions: [], next: [], turns: [
  f.answer(1, 'Codex', '09:14', QUESTION, reply, [f.proposal(1, 'next', 'Ask two other shops about deposits')]),
  f.answer(2, 'Codex', '09:20', QUESTION, reply, [f.proposal(2, 'next', 'Write the Sunday note'), f.proposal(3, 'next', 'Measure the shed again')]),
] }), [path, QUESTION, reply]);

try {
  let n = 0;
  for (const width of [420, 1100]) {
    for (const [turn, lines, where] of [['t2', 40, 'end'], ['t2', 6, 'end'], ['t1', 40, 'middle'], ['t2', 40, 'head']]) {
      step(`${width} px: a double click on the heading of ${turn}, ${lines} lines, scrolled to the ${where}`);
      const path = `Crosscheck/Guards ${++n}.md`;
      await arrange(path, Array(lines).fill('A small deposit for weekends is enough to begin with.').join('\n\n'));
      await page.evaluate(async ([path, width]) => {
        const { workspace } = window.app, leaf = workspace.getLeaf(false);
        await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true });
        Object.assign(leaf.view.containerEl.style, { width: `${width}px`, flex: 'none' });
      }, [path, width]);
      const head = page.locator(`.workspace-leaf.mod-active [data-turn="${turn}"] .crosscheck-turn-head`);
      await head.waitFor();
      await wait(400);
      await head.evaluate((el, where) => {
        const scroller = [el.closest('.crosscheck-thread'), el.closest('.crosscheck-scroll')].find(it => getComputedStyle(it).display !== 'contents');
        if (where === 'end') scroller.scrollTop = scroller.scrollHeight;
        // The heading near the bottom, where folding leaves the least below it.
        if (where === 'head') scroller.scrollTop += el.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + 20;
        if (where === 'middle') el.scrollIntoView({ block: 'center' });
      }, where);
      // To the end of a long answer the heading is out of sight, so it is brought back with the end still below.
      if (!await head.evaluate(el => { const { x, y, width, height } = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(x + width / 2, y + height / 2)); })) await head.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await wait(300);
      for (let round = 0; round < 2; round++) {
        const at = await centre(head), before = await settled();
        for (const clickCount of [1, 2]) {
          await page.mouse.move(...at);
          await page.mouse.down({ clickCount });
          await page.mouse.up({ clickCount });
          await wait(150);
          const now = await centre(head);
          assert.ok(Math.abs(now[0] - at[0]) < 2 && Math.abs(now[1] - at[1]) < 2, `the heading moved from ${at} to ${now} after click ${clickCount}`);
        }
        assert.equal(await settled(), before);
      }
    }

    step(`${width} px: the second click of a double click settles nothing`);
    for (const action of ['accept', 'reject']) {
      const path = `Crosscheck/Guards ${++n}.md`;
      await arrange(path, 'Yes.');
      await page.evaluate(async path => { const leaf = window.app.workspace.getLeaf(false); await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true }); }, path);
      const button = page.locator(`.workspace-leaf.mod-active [data-proposal="p2"] [data-action="${action}"]`);
      await button.scrollIntoViewIfNeeded();
      await wait(300);
      const before = await settled(), at = await centre(button);
      for (const clickCount of [1, 2]) {
        await page.mouse.move(...at);
        await page.mouse.down({ clickCount });
        await page.mouse.up({ clickCount });
        await wait(250);
      }
      assert.equal(await settled(), before + 1);
    }
    // Also when something else has slid under the pointer: a second click on any of these does nothing by itself.
    const before = await settled();
    await page.locator('.workspace-leaf.mod-active [data-proposal="p3"] [data-action="accept"]').dispatchEvent('click', { detail: 2 });
    await wait(200);
    assert.equal(await settled(), before);
  }

  step('the search never hides what is running or needs you');
  await page.evaluate(() => { window.app.commands.executeCommandById('crosscheck:open-list'); });
  await fake(async f => {
    for (let i = 1; i <= 6; i++) await f.add(`Crosscheck/Quiet ${i}.md`, { title: `Quiet ${i}`, goal: '', sample: false, decisions: [], questions: [], next: [], turns: [] });
  });
  const list = page.locator('.crosscheck-list'), search = list.locator('[data-cc="search"]'), row = name => list.locator(`[data-page="Crosscheck/${name}.md"]`);
  await search.fill('Quiet 3');
  assert.equal(await row('Quiet 3').isVisible(), true);
  assert.equal(await row('Quiet 4').isVisible(), false);
  assert.equal(await row('Guards 1').isVisible(), true, 'a chat that needs you stays');
  assert.equal(await row('Quiet 4').isVisible(), false);
  // Starts while the words are typed.
  await fake(f => f.update('Crosscheck/Quiet 4.md', { run: { turn: 't1', provider: 'codex', model: '', activity: '', stopping: false, timeoutSeconds: 600 } }));
  await row('Quiet 4').waitFor({ state: 'visible' });
  assert.equal(await search.inputValue(), 'Quiet 3');
  await search.fill('no such name');
  assert.equal(await row('Quiet 4').isVisible(), true);
  assert.equal(await row('Guards 1').isVisible(), true);
  assert.equal(await row('Quiet 3').isVisible(), false);
  await o.shot(`chat-guards-search-${theme}`);

  step('the button to settle stays inside a narrow panel');
  const NARROW = 'Crosscheck/Narrow.md';
  await fake((f, path) => f.add(path, { title: 'Narrow', goal: '', sample: false, questions: [], next: [],
    decisions: [{ id: 'd1', text: 'Close in winter', line: 9, restsOn: [], checkAgain: [], state: 'standing', challenges: [] }],
    turns: [f.answer(1, 'Codex', '09:14', 'Go on?', 'It does not hold.', [f.proposal(4, 'challenge', 'Winter is busy', { target: 'd1' }), f.proposal(5, 'next', 'Ask two shops')])] }), NARROW);
  await page.evaluate(async path => { const leaf = window.app.workspace.getLeaf(false); await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true }); }, NARROW);
  const way = page.locator('.workspace-leaf.mod-active .crosscheck-way-in');
  await way.waitFor();
  for (const width of [260, 280, 300]) {
    await page.evaluate(width => Object.assign(window.app.workspace.activeLeaf.view.containerEl.style, { width: `${width}px`, flex: 'none' }), width);
    await wait(500);
    const over = await way.evaluate(el => Math.max(el.getBoundingClientRect().right - el.parentElement.getBoundingClientRect().right,
      el.querySelector('.crosscheck-key').getBoundingClientRect().right - el.getBoundingClientRect().right));
    assert.ok(over <= 0, `${width} px: the button runs ${over} px past its box`);
  }
  console.log('chat guards: all passed');
} finally {
  await o.close();
}

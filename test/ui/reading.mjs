// Answers as they are drawn and copied, turns and notes that can't be read, and the way in from a note. A real Obsidian with a stand-in store.
// Run with: node test/ui/reading.mjs [light]   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';

const look = process.argv[2] === 'light' ? 'light' : 'dark';
const o = await open({ entry: 'test/ui/main.ts', dark: look === 'dark' });
const { page } = o, keys = page.keyboard;
page.setDefaultTimeout(10000);
const fake = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck.fake, arg), [String(fn), arg]);
const see = (selector, hasText) => page.locator(`${selector}:visible`).filter({ hasText }).first().waitFor();
const cc = name => page.locator(`[data-cc="${name}"]:visible`).first();
const show = path => page.evaluate(async path => {
  const { workspace } = window.app, leaf = workspace.getLeaf('tab');
  await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true });
  workspace.setActiveLeaf(leaf, { focus: true });
}, path);
const close = () => page.evaluate(() => window.app.workspace.activeLeaf.detach());
const empty = { title: 'Winter storage', goal: 'Keep twelve kayaks dry.', sample: false, decisions: [], questions: [], next: [], turns: [] };
const clipboard = () => page.evaluate(() => require('electron').clipboard.readText());
/** Selects from the start of one piece of text to the end of another, or part of one, and copies it. */
const copy = async (from, to = from, only) => {
  await page.evaluate(([from, to, only]) => {
    require('electron').clipboard.writeText('nothing was copied');
    const all = document.querySelector('.workspace-leaf.mod-active .crosscheck-reply .crosscheck-prose'), walk = document.createTreeWalker(all, NodeFilter.SHOW_TEXT), range = document.createRange(), nodes = [];
    while (walk.nextNode()) nodes.push(walk.currentNode);
    if (from === null) range.selectNodeContents(all);
    else {
      const a = nodes.find(n => n.data.includes(from)), b = nodes.find(n => n.data.includes(to));
      range.setStart(a, only ? a.data.indexOf(from) : 0);
      range.setEnd(b, only ? b.data.indexOf(to) + to.length : b.length);
    }
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }, [from, to, only]);
  await keys.press('Control+c');
  await wait(100);
  return clipboard();
};

const ANSWER = `## Which rack fits

A **steel wall rack** holds six kayaks and costs *about* $240. Run \`npm run racks\` to see the list, or read [the size guide](https://example.com/guide).

1. Measure the wall
2. Leave 40 cm between arms
   - 45 cm for the wide ones
   - More if they are *wet*

| Rack | Holds | Price |
|---|---|---|
| Wall, steel | 6 | $240 |
| Floor, wood | 4 | $95 |

\`\`\`js
const racks = kayaks / 6;
  // two racks for twelve
\`\`\`

> The shop next door uses floor racks.

![photo](https://example.com/pixel.png) and <b onclick="x()">bold</b>, \`= this.file\`, [[Harbor plan]], 10\\*12.

Full list: https://example.com/racks_and_arms.`;

const failed = [];
let number = 0, path;
async function test(name, run) {
  path = `Crosscheck/Read ${++number}.md`;
  try { await run(); console.log('ok  ', name); } catch (error) {
    failed.push(name);
    console.log('FAIL', name, '\n     ', String(error.message).split('\n').filter(Boolean).slice(0, 6).join(' '));
    await o.shot(`ui-reading-failed-${number}`);
  }
  await close();
}
const answered = async (reply, more = {}) => {
  await fake((f, [path, page, reply, more]) => f.add(path, { ...page, turns: [f.answer(1, 'Codex', '09:14', 'Which rack fits `our` wall?', reply, [], more)] }), [path, empty, reply, more]);
  await show(path);
  await see('.crosscheck-turn');
};

try {
  await test('an answer is drawn with our own few elements, and nothing in it acts', async () => {
    const asked = [];
    page.on('request', request => { if (request.url().includes('example.com')) asked.push(request.url()); });
    await answered(ANSWER);
    const tags = await page.evaluate(() => {
      const all = document.querySelector('.workspace-leaf.mod-active .crosscheck-reply .crosscheck-prose');
      return { tags: [...new Set([...all.querySelectorAll('*')].map(e => e.tagName))].sort(), text: all.innerText, links: [...all.querySelectorAll('a')].map(a => [a.href, a.className]) };
    });
    assert.deepEqual(tags.tags, ['A', 'CODE', 'DIV', 'EM', 'H4', 'LI', 'OL', 'P', 'PRE', 'SPAN', 'STRONG', 'TABLE', 'TD', 'TH', 'TR', 'UL']);
    assert.deepEqual(tags.links, [['https://example.com/guide', ''], ['https://example.com/pixel.png', ''], ['https://example.com/racks_and_arms', '']]);
    for (const text of ['the size guide (https://example.com/guide)', '![photo](', '<b onclick="x()">bold</b>', '= this.file', '[[Harbor plan]]', '> The shop next door', '10*12.']) assert.ok(tags.text.includes(text), text);
    await wait(500);
    assert.deepEqual(asked, [], 'something was loaded');
    await o.shot(`ui-reading-${look}`);
    await page.evaluate(() => document.querySelector('.workspace-leaf.mod-active .crosscheck-table').scrollIntoView());
    await wait(100);
    await o.shot(`ui-reading-${look}-end`);
  });

  await test('a copy is what was written', async () => {
    await answered(ANSWER);
    assert.equal(await copy(null), ANSWER);
    assert.equal(await copy('steel wall', 'steel wall', true), 'steel wall');
    assert.equal(await copy('npm run racks'), 'npm run racks');
    assert.equal(await copy('A ', ' to see'), ANSWER.split('\n')[2].split('[')[0]);
    assert.equal(await copy('Measure', '45 cm'), ANSWER.split('\n').slice(4, 7).join('\n'));
    assert.equal(await copy('const racks'), 'const racks = kayaks / 6;\n  // two racks for twelve\n');
    assert.equal(await copy('10', '*12.'), ', [[Harbor plan]], 10\\*12.');
    await page.getByRole('button', { name: 'Copy text' }).click();
    await see('.notice', 'Text copied.');
    assert.equal(await clipboard(), ANSWER);
  });

  await test('exact text is not unescaped, in the question, the answer or the reason', async () => {
    const reason = 'It said: C:\\\\racks \\* &lt;';
    await fake((f, [path, page, reason]) => f.add(path, { ...page, turns: [f.answer(1, 'Codex', '09:14', 'Is `a\\*b` &lt; 3?', '`\\*` &lt;', [], { state: 'failed', message: reason })] }), [path, empty, reason]);
    await show(path);
    await see('.crosscheck-status', reason);
    assert.equal(await page.locator('.workspace-leaf.mod-active .crosscheck-question').innerText(), 'Is a\\*b &lt; 3?');
    assert.equal(await page.locator('.workspace-leaf.mod-active .crosscheck-reply .crosscheck-prose').innerText(), '\\* &lt;');
  });

  await test('huge and deeply nested answers do not freeze the view', async () => {
    // The page's own processor time, because clock time also counts whatever else the machine is doing.
    const session = await page.context().newCDPSession(page), took = [], clock = [];
    await session.send('Performance.enable', { timeDomain: 'threadTicks' });
    const spent = async () => (await session.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration').value * 1000;
    for (const reply of ['word '.repeat(80000), '- a\n'.repeat(60000), '\\*'.repeat(150000), '> a\n'.repeat(80000), '- a\n  ```\n  b\n  c\n  ```\n'.repeat(8000), Array.from({ length: 3000 }, (_, i) => `${' '.repeat(i * 2)}- x`).join('\n'), '**a *b '.repeat(20000)]) {
      path = `Crosscheck/Read ${++number}.md`;
      await fake((f, [path, page, reply]) => f.add(path, { ...page, turns: [f.answer(1, 'Codex', '09:14', 'How long?', reply)] }), [path, empty, reply]);
      const start = Date.now(), before = await spent();
      await show(path);
      await see('.crosscheck-reply');
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done))));
      took.push(Math.round(await spent() - before));
      clock.push(Date.now() - start);
      if (took.length < 7) await close();
    }
    await session.detach();
    console.log('      ms:', took.join(', '), ' by the clock:', clock.join(', '));
    assert.ok(Math.max(...took) < 2000, 'too slow');
  });

  await test('in a narrow pane prices and words stay whole, and wide tables and code scroll', async () => {
    const before = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await answered('| Rack | Holds | Price | Where to buy it | What the supplier says | Warranty | Delivered |\n|---|---|---|---|---|---|---|\n| Wall, steel, with rubber arms | 6 | $240.50 | The harbor shop | Two weeks, sooner outside the season | Included | Wednesday |\n\n```sh\nnpm run racks -- --width 45 --arms 6 --material steel --before 2026-04-01\n```');
    await page.setViewportSize({ width: 720, height: before.height });
    await wait(500);
    const seen = await page.evaluate(() => {
      const leaf = document.querySelector('.workspace-leaf.mod-active'), table = leaf.querySelector('.crosscheck-table'), code = leaf.querySelector('pre'), thread = leaf.querySelector('.crosscheck-thread');
      const lines = el => { const range = document.createRange(); range.selectNodeContents(el); return new Set([...range.getClientRects()].map(r => Math.round(r.top))).size; };
      return { cells: [...leaf.querySelectorAll('th, td')].filter(c => !c.textContent.includes(' ')).map(lines), code: lines(code), scroll: [table, code].map(e => e.scrollWidth > e.clientWidth), thread: thread.scrollWidth - thread.clientWidth };
    });
    await o.shot(`ui-reading-${look}-narrow`);
    await page.setViewportSize({ width: before.width, height: before.height });
    assert.deepEqual(seen, { cells: Array(9).fill(1), code: 1, scroll: [true, true], thread: 0 });
  });

  await test('a missing and a damaged answer say so, name their file and offer nothing', async () => {
    const [gone, broken] = ['a1', 'b2'].map(end => `${'0'.repeat(62)}${end}.json`);
    await fake((f, [path, page, gone, broken]) => f.add(path, { ...page, turns: [
      f.answer(1, 'Codex', '09:14', '', '', [], { damaged: true, file: broken }),
      f.answer(2, 'Claude', '09:20', '', '', [], { missing: true, file: gone, state: 'waiting', run: { device: 'x', until: '2026-03-02T09:30' } })],
    decisions: [['d1', 't2', 'Claude'], ['d2', 't1', 'Codex']].map(([id, turn, by], i) => ({ id, text: `Decision ${i + 1}`, line: 9, restsOn: [], checkAgain: [], state: 'challenged', challenges: [{ proposal: `p${i + 1}`, turn, by, text: '', unread: true }] })) }), [path, empty, gone, broken]);
    await show(path);
    await see('.crosscheck-status', "hasn't arrived");
    const turns = page.locator('.workspace-leaf.mod-active .crosscheck-turn');
    assert.deepEqual((await turns.locator('.crosscheck-status').allInnerTexts()).map(text => text.split('\n')), [
      ['The file with this answer was changed or is damaged, so the answer is not shown or sent.', `File: ${broken}`],
      ["This answer hasn't arrived on this device yet.", 'If you use Obsidian Sync, turn on "all other types" on this device.', `File: ${gone}`]]);
    assert.equal(await turns.locator('button:visible:not(.crosscheck-turn-head)').count(), 0);
    const items = page.locator('.workspace-leaf.mod-active .crosscheck-challenge');
    assert.deepEqual((await items.allInnerTexts()).map(text => text.split('\n')), [
      ['Challenged by Claude', "Its wording hasn't arrived on this device yet."], ['Challenged by Codex', 'The file with its wording was changed or is damaged.']]);
    assert.equal(await items.locator('button').count(), 0);
    // The keys do what the buttons do, so without buttons they do nothing.
    await page.evaluate(() => document.querySelector('.workspace-leaf.mod-active [data-item="d1"]').focus());
    await keys.press('k');
    await keys.press('o');
    await cc('question').fill('Which rack?');
    await cc('preview').click();
    await see('.crosscheck-summary', '. 1 missing answer and 1 damaged answer left out');
    assert.deepEqual(await fake(f => f.calls.filter(c => c[0] === 'answerChallenge')), []);
    await o.shot(`ui-reading-${look}-damaged`);
    // The file arrives.
    await fake((f, path) => f.edit(path, p => { Object.assign(p.turns[1], { missing: undefined, state: 'answered', question: 'Which one?', reply: 'The steel one.' }); Object.assign(p.decisions[0].challenges[0], { unread: undefined, text: 'It rusts' }); }), path);
    await see('.crosscheck-reply', 'The steel one.');
    await see('.crosscheck-challenge', 'It rusts');
    assert.equal(await items.first().locator('button').count(), 2);
  });

  await test('a note that cannot be read refuses, says why and keeps what was typed', async () => {
    const why = 'Line 14 starts a code block that never ends.';
    await fake((f, [path, why]) => f.add(path, null, { why }), [path, why]);
    await show(path);
    await see('.crosscheck-banner', why);
    assert.doesNotMatch(await page.locator('.crosscheck-banner:visible').innerText(), /end of the note/);
    await see('.crosscheck-summary', 'Nothing can be sent');
    await cc('question').fill('Which rack?');
    await keys.press('Enter');
    await see('.crosscheck-composer .crosscheck-error', why);
    assert.equal(await cc('question').inputValue(), 'Which rack?');
    await o.shot(`ui-reading-${look}-unreadable`);
    await page.getByRole('button', { name: 'Paste a chat' }).locator('visible=true').click();
    await page.locator('.crosscheck-modal textarea').fill('Use the wall rack.');
    await page.getByRole('button', { name: 'Add to page' }).click();
    await see('.crosscheck-modal .crosscheck-error', why);
    assert.equal(await page.locator('.crosscheck-modal textarea').inputValue(), 'Use the wall rack.');
    await o.shot(`ui-reading-${look}-paste`);
    await keys.press('Escape');
    assert.deepEqual(await fake((f, path) => f.calls.filter(c => c[0] === 'send' && c[1].path === path), path), []);
  });

  await test('exact wording from an answer file is drawn as text, and only lines in the note as Markdown', async () => {
    const lines = ['Buy two racks at $240.50 (10% off) by 2026-04-01', 'Keep prices in racks_2026-v2.csv, not in C:\\shop\\old', '`= this.file.name` and `$= dv.current()` and <% tp.file.title %>',
      '![[Harbor plan]] ![x](https://example.com/pixel.png) <img src="https://example.com/a.png"> [[Harbor plan]]', 'Ask "Who pays?" & why: 1/2 <now>, #3 [maybe] {a} ~5 | *all*'];
    const asked = [], goal = `# Racks\n\n${lines.join('\n')}\n\n\`\`\`dataviewjs\ndv.span('ran')\n\`\`\``;
    page.on('request', request => { if (request.url().includes('example.com')) asked.push(request.url()); });
    await fake((f, [path, page, lines, goal]) => {
      const item = (id, text, quoted) => ({ id, text, quoted, line: 9, restsOn: [], checkAgain: [], state: 'standing', challenges: [] });
      return f.add(path, { ...page, title: lines[4], titleQuoted: true, goal, goalQuoted: true, decisions: [...lines.map((text, i) => item(`d${i + 1}`, text, true)), item('d9', 'By **hand**')],
        turns: [f.answer(1, 'Codex', '09:14', 'What next?', 'Four things.', lines.map((text, i) => f.proposal(i + 1, 'next', text, { source: 'https://example.com/racks_a?b=1' })))] });
    }, [path, empty, lines, goal]);
    await show(path);
    await see('[data-item="d9"] strong', 'hand');
    const front = page.locator('.workspace-leaf.mod-active');
    assert.deepEqual((await front.locator('.crosscheck-item-text').allInnerTexts()).slice(0, 5), lines);
    assert.deepEqual(await front.locator('.crosscheck-proposal-text').allInnerTexts(), lines);
    assert.equal(await front.locator('.crosscheck-title h2').innerText(), lines[4]);
    assert.equal(await front.locator('.crosscheck-goal').evaluate(el => el.textContent), goal);
    assert.equal(await front.locator('.crosscheck-exact *').count(), 0);
    assert.equal(await front.locator('.crosscheck-source a').first().getAttribute('href'), 'https://example.com/racks_a?b=1');
    // The same words become Markdown once the line in the note is the user's own.
    await fake((f, path) => f.edit(path, p => { p.decisions[0].text = 'Buy **two**'; p.decisions[0].quoted = false; }), path);
    await see('[data-item="d1"] strong', 'two');
    await o.shot(`ui-reading-${look}-lines`);
    assert.deepEqual(asked, [], 'something was loaded');
  });

  await test('what needs repair in the note is said at the top as plain text', async () => {
    const problems = ['Line 12 ends in "^d 1", which looks like a damaged ID. Write "^d1" to repair it.', 'Line 14 has **two** <b>IDs</b>.', 'Three.', 'Four.', 'Five.', 'Six.'];
    await fake((f, [path, page, problems]) => f.add(path, { ...page, problems }), [path, empty, problems]);
    await show(path);
    const banner = page.locator('.workspace-leaf.mod-active .crosscheck-banner');
    await see('.crosscheck-banner', 'needs repair');
    assert.deepEqual(await banner.locator('.crosscheck-problem').allInnerTexts(), problems.slice(0, 4));
    assert.match(await banner.innerText(), /And 2 more\./);
    await o.shot(`ui-reading-${look}-problems`);
    await banner.getByRole('button', { name: 'Open note' }).click();
    assert.deepEqual((await fake(f => f.calls.filter(c => c[0] === 'openNote'))).at(-1)[1], path);
    await fake((f, path) => f.edit(path, p => { p.problems = []; }), path);
    await banner.waitFor({ state: 'hidden' });
  });

  await test('Open this note in Crosscheck: only on a page, and always the note that was clicked', async () => {
    const plainNote = 'Shopping.md', id = 'crosscheck:open-note-as-page';
    await fake((f, [path, page]) => f.add(path, page), [path, empty]);
    await page.evaluate(async plainNote => { await window.app.vault.create(plainNote, 'Rope'); }, plainNote);
    const openPlain = at => page.evaluate(async at => { const leaf = window.app.workspace.getLeaf('tab'); await leaf.openFile(window.app.vault.getFileByPath(at)); }, at);
    const offered = () => page.evaluate(id => window.app.commands.findCommand(id).checkCallback(true), id);
    const front = () => page.evaluate(() => window.app.workspace.activeLeaf.getViewState());
    await openPlain(plainNote);
    assert.equal(await offered(), false);
    await openPlain(path);
    assert.equal(await offered(), true);
    await page.evaluate(id => window.app.commands.executeCommandById(id), id);
    await cc('question').waitFor();
    assert.deepEqual([(await front()).type, (await front()).state.path], ['crosscheck-page', path]);
    await close();

    const menu = at => page.evaluate(at => { const { app } = window, item = document.querySelector(`.nav-file-title[data-path="${at}"]`); item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 300 })); return !!item && !!app; }, at);
    await page.evaluate(async path => { const { app } = window, leaf = app.workspace.getLeavesOfType('file-explorer')[0]; await app.workspace.revealLeaf(leaf); await leaf.view.revealInFolder(app.vault.getFileByPath(path)); }, path);
    const entry = page.locator('.menu-item').filter({ hasText: 'Open this note in Crosscheck' });
    await menu(plainNote);
    await see('.menu');
    assert.equal(await entry.count(), 0);
    await keys.press('Escape');
    await menu(path);
    await entry.waitFor();
    await o.shot(`ui-reading-${look}-menu`);
    // Something else comes to the front, and the note gets a new name, while the menu is open.
    const moved = path.replace('Read', 'Moved');
    await fake((f, [path, moved]) => f.rename(path, moved), [path, moved]);
    await page.evaluate(() => { [...document.querySelectorAll('.menu-item')].find(e => e.textContent.includes('Open this note in Crosscheck')).click(); });
    await cc('question').waitFor();
    assert.deepEqual([(await front()).type, (await front()).state.path], ['crosscheck-page', moved]);
  });
  assert.deepEqual(o.errors ?? [], []);
} finally { await o.close(); }
console.log(failed.length ? `\n${failed.length} failed` : 'Answers are shown and copied as they were written.');
process.exitCode = failed.length ? 1 : 0;

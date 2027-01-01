// A text that holds notes is only sent after he has seen it. A real Obsidian with a stand-in store.
// Run with: node test/ui/notes-in-text.mjs   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';

const o = await open({ entry: 'test/ui/main.ts' }), { page } = o, keys = page.keyboard;
page.setDefaultTimeout(10000);
const fake = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck.fake, arg), [String(fn), arg]);
const sent = () => fake(f => f.calls.filter(c => c[0] === 'send').map(c => c[1].packet));
const cc = name => page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]:visible`).first();
/** Longer than the moment in which Send is ignored, and than the one after which a line counts as seen. */
const read = () => wait(1000);
const RAIN = { name: 'Rain cover', text: '<note>\nThe green cover keeps rain out.\n</note>' };
const LONG = { name: 'Shed list', text: `<note>\n${Array.from({ length: 60 }, (_, i) => `Shelf ${i + 1}: paddles`).join('\n')}\n</note>` };
const PASSWORDS = 'Crosscheck can miss passwords. Check the text before you send it.', unseen = name => `Read "${name}" in the text below, then press Send again.`;

let path, number = 0;
const failed = [];
const show = height => page.evaluate(async ([path, height]) => {
  const { workspace } = app, leaf = workspace.getLeaf('tab');
  await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true });
  workspace.setActiveLeaf(leaf, { focus: true });
  (window.opened ??= []).push(leaf);
  if (height) Object.assign(leaf.view.containerEl.style, { width: '300px', height: `${height}px`, flex: 'none' });
}, [path, height]);
const notes = list => fake((f, [path, list]) => { f.placed = list; f.update(path, {}); }, [path, list]);
const openText = async () => { await cc('preview').click(); await cc('packet').waitFor(); await read(); };
const enter = async () => { await cc('question').focus(); await keys.press('Enter'); await read(); };
const held = async (...words) => { assert.equal((await sent()).length, 0, 'something was sent'); assert.equal(await cc('notice').innerText(), ['Nothing was sent yet.', ...words].join(' ')); };
const gone = async (count = 1) => { assert.equal((await sent()).length, count); };
/** Whether these words are on screen. A copy of the field with only the text before them says how far down they are. */
const lineShown = words => cc('packet').evaluate((el, words) => {
  const copy = el.cloneNode();
  Object.assign(copy.style, { width: `${el.clientWidth + el.offsetWidth - el.clientWidth}px`, height: '0', minHeight: '0', flex: 'none', overflowY: 'scroll' });
  el.after(copy);
  copy.value = el.value.slice(0, el.value.indexOf(words) + words.length);
  const end = copy.scrollHeight - parseFloat(getComputedStyle(el).paddingBottom);
  copy.remove();
  return end > el.scrollTop && end <= el.scrollTop + el.clientHeight + 1;
}, words);
const down = async () => { await cc('packet').evaluate(el => { el.scrollTop = el.scrollHeight; }); await read(); };

async function test(name, run, { height, list = [RAIN] } = {}) {
  if (only && !name.includes(only)) return;
  path = `Crosscheck/Note ${++number}.md`;
  try {
    await fake((f, [path, list]) => {
      f.calls = []; f.placed = list; f.settings.provider = 'codex'; f.settings.review = true; f.providers.forEach(p => { p.model = p.file = ''; p.where = 'On this computer'; if (p.id === 'claude') p.state = 'answered'; });
      return f.add(path, { title: 'Winter storage', goal: 'Dry.', sample: false, decisions: [], questions: [], next: [], turns: [] });
    }, [path, list]);
    await show(height);
    await cc('question').fill('Where do they go?');
    await read();
    await run();
    console.log('ok  ', name);
  } catch (error) { failed.push(name); console.log('FAIL', name, '\n     ', String(error.message).split('\n').filter(Boolean).slice(0, 6).join(' ')); }
  await page.evaluate(() => app.workspace.detachLeavesOfType('crosscheck-page'));
}

const only = process.argv[2];
try {
  // The press is judged by what had been read when it began. A memory stands in the text like a note.
  const DOCK = { name: 'memory "Dock"', text: LONG.text.replace('Shed list', 'Dock') };
  /** Every line of the text, with the wheel, which works with a button or Space held. */
  const wheelThrough = async () => {
    const box = await cc('packet').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 40; i++) {
      const before = await cc('packet').evaluate(el => el.scrollTop);
      await page.mouse.wheel(0, Math.floor(box.height * 0.5));
      await wait(320);
      if (await cc('packet').evaluate(el => el.scrollTop) === before) break;
    }
  };
  /** The left press comes as pointermove here, not as pointerdown. */
  const CHORD = 'the mouse, with the right button already down,';
  const holdOn = async (how, button, meanwhile) => {
    await cc(button).scrollIntoViewIfNeeded();
    const at = await cc(button).boundingBox(), x = at.x + at.width / 2, y = at.y + at.height / 2;
    if (how === 'Space') { await cc(button).focus(); await keys.down(' '); }
    else {
      await page.mouse.move(x, y);
      if (how === CHORD) await page.mouse.down({ button: 'right' });
      await page.mouse.down();
    }
    await meanwhile();
    if (how === 'Space') await keys.up(' ');
    else {
      await page.mouse.move(x, y);
      await page.mouse.up();
      if (how === CHORD) await page.mouse.up({ button: 'right' });
    }
    await wait(900);
  };
  for (const how of ['the mouse', CHORD, 'Space']) for (const soon of [true, false]) await test(`${how} holds Send from before the text was read, let go ${soon ? 'at once' : 'after all of it was read'}: nothing is sent`, async () => {
    await openText();
    await holdOn(how, 'send', soon ? () => wait(100) : async () => { await wheelThrough(); await wait(1800); });
    assert.equal((await sent()).length, 0, 'the held press sent it');
    assert.match(await cc('notice').innerText(), /Read "memory "Dock"" in the text below/);
    // The fresh press, with all of it read, sends exactly the text on screen.
    await wheelThrough();
    const text = await cc('packet').inputValue();
    await cc('send').click();
    await wait(500);
    assert.deepEqual(await sent(), [text]);
  }, { list: [DOCK] });
  for (const how of ['the mouse', CHORD, 'Space']) await test(`${how} holds "Send as edited" from before the edited text was read: nothing is sent`, async () => {
    await openText();
    await cc('packet').evaluate(el => { el.value = `MINE\n${el.value}`; el.dispatchEvent(new Event('input', { bubbles: true })); el.scrollTop = 0; });
    await fake((f, path) => f.edit(path, p => { p.goal = 'Newer goal'; }), path);
    await cc('as-edited').waitFor();
    await read();
    await holdOn(how, 'as-edited', async () => { await wheelThrough(); await wait(1800); });
    assert.equal((await sent()).length, 0, 'the held press sent it');
    assert.match(await cc('notice').innerText(), /Read all of your edited text/);
    await cc('as-edited').click();
    await wait(500);
    assert.equal((await sent()).length, 1);
    assert.ok((await sent())[0].startsWith('MINE'));
  }, { list: [LONG] });
  for (const height of [undefined, 300]) await test(`never opened, ${height ? 'small pane' : 'large pane'}: only visible lines count`, async () => {
    await enter();
    await held(unseen('Rain cover'), PASSWORDS);
    await o.shot(`note-unseen-${height ?? 'large'}`);
    // A small field has room for its first line only.
    assert.equal(await lineShown(height ? '<note>' : 'The green cover'), true, 'the note is in view');
    assert.equal(await cc('notice').evaluate(el => { const a = el.getBoundingClientRect(), b = el.closest('.crosscheck-composer').getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; }), true, 'the sentence is in sight');
    assert.equal(await cc('question').evaluate(el => el === document.activeElement), true);
    await enter();
    if (height) await held(unseen('Rain cover'), PASSWORDS);
    else await gone();
  }, { height });
  await test('typing on in the question asks for nothing more', async () => {
    await enter();
    await held(unseen('Rain cover'), PASSWORDS);
    await cc('question').fill('Where do they go in May?');
    await read();
    await enter();
    await gone();
  });
  await test('no extra press for a note that was on the screen', async () => { await openText(); await down(); await enter(); await gone(); });
  await test('the same note with the next question: one press', async () => {
    await openText();
    await down();
    await enter();
    await gone();
    await fake((f, path) => f.update(path, { run: null }), path);
    await cc('question').fill('And in summer?');
    await read();
    await enter();
    // Review is on here: the new text is shown first. It asks for nothing about the note, which was on screen.
    await gone(1);
    assert.equal(await cc('notice').innerText(), `Nothing was sent yet. Check the text below, then send. ${PASSWORDS}`);
    await enter();
    await gone(2);
  });
  await test('open, but the end of the note was not on the screen', async () => {
    await openText();
    await enter();
    await held(unseen('Shed list'), PASSWORDS);
    assert.equal(await lineShown('Shelf 1:'), true, 'its start is in view');
    await enter();
    await held(unseen('Shed list'), PASSWORDS);
  }, { list: [LONG] });
  await test('open, and the whole note was on the screen part by part', async () => {
    await openText();
    for (let i = 0; i < 40; i++) {
      const end = await cc('packet').evaluate(el => { const before = el.scrollTop; el.scrollTop += el.clientHeight * 0.6; return el.scrollTop === before; });
      await wait(320);
      if (end) break;
    }
    await enter();
    await gone();
  }, { list: [LONG] });
  await test('scrolled past without a stop does not count', async () => {
    await openText();
    await down();
    await enter();
    await held(unseen('Shed list'), PASSWORDS);
  }, { list: [LONG] });
  await test('open below the edge of a small pane does not count', async () => {
    await cc('preview').click();
    await cc('packet').waitFor();
    await cc('question').evaluate(el => { const box = el.closest('.crosscheck-composer'); box.scrollTop = box.scrollHeight; box.style.maxHeight = '90px'; box.scrollTop = box.scrollHeight; });
    await read();
    await enter();
    await held(unseen('Rain cover'), PASSWORDS);
  }, { height: 300 });
  const tagged = { name: 'Rain cover', text: 'The green \u200bcover' };
  await test('hidden characters and an unseen note: both in one press', async () => {
    await enter();
    await held('The text holds 1 invisible character in "Rain cover".', unseen('Rain cover'), PASSWORDS);
    await o.shot('note-both-reasons');
    await enter();
    await gone();
  }, { list: [tagged] });
  await test('hidden characters in a note that was on the screen: only that reason', async () => {
    await openText();
    await down();
    await enter();
    await held('The text holds 1 invisible character in "Rain cover".', PASSWORDS);
    await enter();
    await gone();
  }, { list: [tagged] });
  await test('several notes are counted', async () => { await enter(); await held('Read the 2 notes you have not seen yet in the text below, then press Send again.', PASSWORDS); }, { list: [RAIN, LONG] });
  await test('without notes there is no word about passwords, and one press is enough', async () => {
    // As installed. The stand-in starts with review on, where every text is shown before it goes.
    await fake(f => { f.settings.review = false; });
    await enter();
    await gone();
  }, { list: [] });
  await test('hidden characters without notes: no word about passwords', async () => {
    await cc('question').fill('Where\u200b?');
    await enter();
    await held('The text holds 1 invisible character in your question. Check it, then send.');
  }, { list: [] });

  const other = { name: 'Rain cover', text: '<note>\nThe green cover LEAKS.\n</note>' }, second = { name: 'Straps', text: '<note>\nThe straps are blue.\n</note>' };
  const NOTES = 'The notes changed, so the text did too. Check it, then send.';
  for (const closed of [false, true]) for (const [what, list, words, line] of [
    ['another version of the note', [other], [...closed ? [unseen('Rain cover')] : [], NOTES, PASSWORDS], 'LEAKS'],
    ['an added note', [RAIN, second], [unseen('Straps'), NOTES, PASSWORDS], 'The straps'],
    ['a removed note', [], [NOTES], 'Question from'],
  ]) await test(`${what} after a look, text ${closed ? 'closed again' : 'still open'}: shown, and nothing is sent`, async () => {
    await openText();
    await down();
    if (closed) await cc('preview').click();
    await notes(list);
    await read();
    await enter();
    await held(...words);
    assert.equal(await lineShown(line), true, 'the change is in view');
    await enter();
    await gone();
  });
  await test('a note that changes between the two presses asks again', async () => {
    await enter();
    await held(unseen('Rain cover'), PASSWORDS);
    await notes([other]);
    await read();
    await enter();
    // It was on the screen by itself, but he may not have noticed that it is another one.
    await held(NOTES, PASSWORDS);
  });
  for (const [what, change] of [
    ['AI', () => cc('provider').selectOption('claude')],
    ['model', () => cc('model').selectOption('gpt-6.2-mini')],
    ['address', () => fake(f => f.provider('codex', { where: 'Online, at far.example' }))],
    ['program', () => fake(f => f.provider('codex', { file: '/tmp/other' }))],
  ]) await test(`another ${what} after a look at the note asks again`, async () => {
    await openText();
    await down();
    await cc('preview').click();
    await change();
    await wait(100);
    await enter();
    assert.equal((await sent()).length, 0);
    assert.ok((await cc('notice').innerText()).includes(PASSWORDS));
    await enter();
    await gone();
  });
  await test('a look in one tab does not count in another tab with the same chat', async () => {
    await openText();
    await down();
    await show();
    await cc('question').waitFor();
    await read();
    await enter();
    await held(unseen('Rain cover'), PASSWORDS);
  });
  await test('an edit made before he had seen all of a note', async () => {
    await openText();
    await cc('packet').fill(LONG.text + ' edited');
    await read();
    await enter();
    await held('Read all of your edited text below, then press Send again.', PASSWORDS);
    await cc('packet').fill('ONLY THIS');
    await read();
    await enter();
    await gone();
    assert.deepEqual(await sent(), ['ONLY THIS']);
  }, { list: [LONG] });
  await test('the recipient of the press is the one that is handed on', async () => {
    await openText();
    await down();
    await page.evaluate(() => {
      const { fake } = app.plugins.plugins.crosscheck;
      let release;
      fake.held = new Promise(done => { release = done; });
      app.workspace.activeLeaf.view.contentEl.querySelector('[data-cc="send"]').click();
      fake.provider('codex', { file: '/tmp/other', model: 'gpt-6.2-mini' });
      fake.held = undefined;
      release();
    });
    await read();
    assert.deepEqual(await fake(f => f.calls.filter(c => c[0] === 'send').map(([, , to]) => [to.provider, to.file, to.model])), [['codex', '', '']]);
  });
  assert.deepEqual(o.errors, []);
  assert.deepEqual(failed, []);
  console.log('A note is seen before it is sent.');
} finally { await o.close(); }

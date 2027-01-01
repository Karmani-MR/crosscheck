// With "Let me review the text before each send" off, which is the default: one press sends what was allowed,
// a second press never sends twice, and only a few things still stop a send. Stand-in AI and made-up notes only.
// It runs in wide, narrow and short panes, with real clicks and keys on the built plugin.
// Run with: node test/obsidian/one-press.mjs [light]   (Linux and xvfb, see harness.mjs)
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'one-press-')), script = path.join(box, 'script.json'), log = path.join(box, 'log');
writeFileSync(script, JSON.stringify({ mode: 'none' }));
const got = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [])
  .filter(call => !call.args.includes('--input-format'));
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: path.join(box, 'state') }, review: false, dark: process.argv[2] !== 'light' }), { page } = o;
page.setDefaultTimeout(10000);
const step = name => console.log('-', name);
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(100); } await o.shot('one-press-timeout'); throw new Error(`Timed out: ${what}`); };

const NOTES = {
  'About me.md': '---\ntype: profile\n---\n# About me\n\nI run a small kayak shop. MARK-ABOUT\n',
  'Profile old.md': '---\ntype: profile\n---\n# About me, old\n\nI can be reached at +49 151 23456789. MARK-PERSONAL\n',
  'Never.md': '---\ncrosscheck-context: false\ntype: profile\n---\n# About me\n\nMARK-NEVER\n',
};
const ASK = 'hi what do you know about me';
try {
  for (const [name, text] of Object.entries(NOTES)) { mkdirSync(path.join(o.vault, path.dirname(name)), { recursive: true }); writeFileSync(path.join(o.vault, name), text); }
  await until('Obsidian lists the notes', () => page.evaluate(names => names.every(name => window.app.vault.getAbstractFileByPath(name)), Object.keys(NOTES)));
  await page.evaluate(([id, file]) => {
    const { store } = window.app.plugins.plugins[id];
    for (const ai of ['codex', 'claude']) store.setProvider(ai, { file });
    // What is installed is set here, not found on this computer: Perplexity has a path that is no program.
    store.setProvider('perplexity', { file: '/nothing/here/pplx' });
    store.notes.choose({ scope: 'whole', excluded: [] });
    store.notes.allow('codex', true);
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await wait(1700);
  const cc = name => page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]`), question = cc('question'), send = cc('send');
  const chat = async title => {
    await page.evaluate(async ([id, title]) => {
      const { store } = window.app.plugins.plugins[id], made = await store.createPage({ title, goal: '' });
      const leaf = window.app.workspace.getLeaf(false); await leaf.setViewState({ type: 'crosscheck-page', active: true, state: { path: made.value } });
    }, [manifest.id, title]);
    await wait(1200);
    await cc('provider').selectOption('codex');
    await wait(600);
  };
  const chips = () => page.locator('.workspace-leaf.mod-active .crosscheck-using-chip').allInnerTexts();
  const sentence = () => page.locator('.workspace-leaf.mod-active .crosscheck-composer').innerText();
  const prompts = () => got().map(call => call.prompt);
  const one = async (what, work) => {
    const before = got().length;
    await work();
    await until(what, () => got().length > before);
    await wait(1500);
    assert.equal(got().length, before + 1, 'one question was sent');
    return prompts()[before];
  };
  const none = async (work, says) => {
    const before = got().length;
    await work();
    await until('it says why', async () => says.test(await sentence()));
    await wait(1500);
    assert.equal(got().length, before, 'nothing was sent');
  };

  step('open Crosscheck from the ribbon and start a chat with the button');
  await page.locator('.side-dock-ribbon-action[aria-label="Open Crosscheck"]').click();
  await page.locator('.crosscheck-list button', { hasText: 'New chat' }).click();
  await until('the chat is open', () => question.isVisible());
  // Perplexity is not installed here, and Codex and Claude are.
  await until('a new chat starts on an AI that was found', async () => (await cc('provider').inputValue()) !== 'perplexity');

  /** Everything of it is inside the pane and nothing lies over its middle. */
  const reachable = locator => locator.evaluate(el => {
    const at = el.getBoundingClientRect(), pane = el.closest('.view-content').getBoundingClientRect(), hit = el.ownerDocument.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
    return at.top >= pane.top - 1 && at.bottom <= pane.bottom + 1 && at.left >= pane.left - 1 && at.right <= pane.right + 1 && el.contains(hit);
  });
  const reply = (words, work) => one(`the answer "${words}"`, async () => {
    writeFileSync(script, JSON.stringify({ mode: 'none', reply: words }));
    await work();
    await until('the reply is on screen', async () => (await page.locator('.workspace-leaf.mod-active .crosscheck-reply').last().innerText().catch(() => '')).includes(words));
  });
  for (const [pane, width, height] of [['wide', 0, 0], ['narrow', 320, 0], ['short', 360, 430]]) {
    step(`${pane} pane: type, see the note and what was left out, press Enter, then follow up with Send`);
    await chat(`Window ${pane}`);
    await page.evaluate(([width, height]) => {
      Object.assign(window.app.workspace.activeLeaf.view.containerEl.style, { width: width ? `${width}px` : '', flex: width ? 'none' : '', height: height ? `${height}px` : '' });
    }, [width, height]);
    await question.click();
    await question.pressSequentially(ASK);
    await until('the chip', async () => (await chips()).some(it => it.includes('About me')));
    await cc('context-more').click();
    assert.match(await page.locator('.workspace-leaf.mod-active .crosscheck-using-left').innerText(), /Profile old[\s\S]*phone number/);
    await cc('context-more').click();
    for (const it of [question, send]) assert.equal(await reachable(it), true, `${pane}: in reach`);
    await o.shot(`one-press-${process.argv[2] ?? 'dark'}-${pane}-typing`);
    await wait(900); // a chip that has only just come does not count as seen
    const asked = await reply(`First answer, ${pane}.`, () => question.press('Enter'));
    assert.match(asked, /MARK-ABOUT/);
    assert.doesNotMatch(asked, /MARK-PERSONAL|MARK-NEVER/);
    await question.click();
    await question.pressSequentially('and when do I open?');
    await wait(900);
    const followed = await reply(`Second answer, ${pane}.`, () => send.click());
    assert.match(followed, /First answer/);
    assert.doesNotMatch(followed, /MARK-PERSONAL|MARK-NEVER/);
    assert.equal(await question.inputValue(), '');
    for (const it of [question, send]) assert.equal(await reachable(it), true, `${pane}: in reach after the answer`);
    // The answer and the message box do not lie over each other.
    const [last, composer] = await page.evaluate(() => {
      const view = window.app.workspace.activeLeaf.view.containerEl, scroller = [...view.querySelectorAll('.crosscheck-thread, .crosscheck-scroll')].find(it => getComputedStyle(it).display !== 'contents' && getComputedStyle(it).overflowY !== 'visible');
      return [scroller.getBoundingClientRect().bottom, view.querySelector('.crosscheck-composer').getBoundingClientRect().top];
    });
    assert.ok(last <= composer + 1, `${pane}: the answers end at ${last}, the message box starts at ${composer}`);
    await o.shot(`one-press-${process.argv[2] ?? 'dark'}-${pane}-answer`);
  }
  await page.evaluate(() => Object.assign(window.app.workspace.activeLeaf.view.containerEl.style, { width: '', flex: '', height: '' }));

  step('Enter right after typing names the note first, and the next Enter sends once, without the others');
  await chat('One');
  await none(async () => { await question.click(); await question.pressSequentially(ASK); await question.press('Enter'); }, /Added notes\. Press Send again\./);
  const first = await one('Enter sends', () => question.press('Enter'));
  assert.match(first, /MARK-ABOUT/);
  assert.doesNotMatch(first, /MARK-PERSONAL|MARK-NEVER/);
  assert.equal(await question.inputValue(), '');
  await cc('sent').locator('summary').click();
  await until('the sent text is shown', async () => (await cc('sent').locator('pre').count()) === 1);
  assert.equal(await cc('sent').locator('pre').evaluate(el => el.textContent), first, 'exactly what was sent');

  step('a double click sends once');
  await chat('Two');
  await question.fill(ASK);
  await until('the chip', async () => (await chips()).some(it => it.includes('About me')));
  await wait(900);
  await one('the click sends', () => send.dblclick());

  step('a removed note does not go');
  await chat('Three');
  await question.fill(ASK);
  await until('the chip', async () => (await chips()).some(it => it.includes('About me')));
  await cc('context-remove').first().click();
  await wait(900);
  assert.doesNotMatch(await one('sent without it', () => send.click()), /MARK-ABOUT/);

  step('something like a password stops once; the next press sends');
  await chat('Four');
  await question.fill('my key is sk-proj-SECRETKEY9876543210abcdefgh, what now?');
  await wait(900);
  await none(() => question.press('Enter'), /looks like it holds a password or key/);
  await wait(900);
  await one('the second press sends', () => question.press('Enter'));

  step('characters that do not show stop once');
  await chat('Five');
  await question.fill('hello\u200b\u200b there');
  await wait(900);
  await none(() => send.click(), /Nothing was sent yet/);

  step('an AI that may not get notes: one press sends, without them');
  await chat('Six');
  await cc('provider').selectOption('claude');
  await question.fill(ASK);
  await wait(1500);
  assert.match(await sentence(), /No notes/);
  assert.doesNotMatch(await one('one press sends', () => send.click()), /MARK-/);

  step('with review on, the first press sends nothing');
  await page.evaluate(id => window.app.plugins.plugins[id].store.setSettings({ review: true }), manifest.id);
  await chat('Seven');
  await question.fill(ASK);
  await wait(1500);
  const before = got().length;
  await send.click();
  await until('the text is open', () => cc('packet').isVisible());
  await wait(1000);
  assert.equal(got().length, before);

  step('review on, in an empty chat: the open text lies over no starter');
  assert.equal(await page.locator('.workspace-leaf.mod-active [data-cc="starter"]').first().isVisible(), false);

  step('review on, 1210 by 620: the text has room, says what is unread, and ordinary scrolling counts');
  const lines = Array.from({ length: 80 }, (_, i) => `Week ${i + 1}: check the paddles, the vests and the tide table before the first tour.`).join('\n');
  writeFileSync(path.join(o.vault, 'Paddle checks.md'), `# Paddle checks\n\n${lines}\n`);
  await wait(2000);
  await chat('Eight');
  await page.evaluate(() => Object.assign(window.app.workspace.activeLeaf.view.containerEl.style, { width: '1210px', flex: 'none', height: '620px' }));
  await question.fill('what about the paddle checks and the tide table?');
  await until('the note is listed', async () => /Paddle checks/.test(await cc('context').innerText()));
  await wait(900);
  const sends = got().length;
  await send.click();
  await until('the text is open', () => cc('packet').isVisible());
  await until('what is unread is said', async () => /"Paddle checks" has been on screen/.test(await cc('unread').innerText().catch(() => '')));
  const tall = await cc('packet').evaluate(el => ({ box: el.clientHeight, text: el.scrollHeight }));
  assert.ok(tall.box >= 200 && tall.text > 4 * tall.box, `the box is ${tall.box}px for ${tall.text}px of text`);
  await wait(900);
  await send.click();
  await wait(1000);
  assert.equal(got().length, sends, 'unread text is not sent');
  await cc('packet').evaluate(el => { el.scrollTop = 0; });
  await cc('packet').hover();
  for (let i = 0; i < Math.ceil(tall.text / 120) + 2; i++) { await page.mouse.wheel(0, 120); await wait(60); }
  await until('all of it counted', async () => !await cc('unread').isVisible());
  await wait(900);
  assert.match(await one('the read text is sent', () => send.click()), /Week 40:/);

  assert.deepEqual(o.errors, []);
  console.log(`one press (${process.argv[2] ?? 'dark'}): passed, ${o.errors.length} console errors, Obsidian ${o.version}`);
} finally { await o.close(); }

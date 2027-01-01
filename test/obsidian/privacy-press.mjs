// What a press may send: a likely password or characters that do not show stop it in both settings, with review on
// every chat question is shown first, and with review off nothing goes that the chips did not name at the press.
// Counted by what the stand-in AI really got. Stand-in AI, made-up notes and memory only.
// Run with: node test/obsidian/privacy-press.mjs   (Linux and xvfb, see harness.mjs)
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'press-')), script = path.join(box, 'script.json'), log = path.join(box, 'log');
writeFileSync(script, JSON.stringify({ mode: 'none' }));
const got = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [])
  .filter(call => !call.args.includes('--input-format'));
const vault = path.join(box, 'Demo');
cpSync(path.join(root, 'test/obsidian/vault'), vault, { recursive: true });
const memory = path.join(vault, '.obsidian/plugins', manifest.id, 'memory');
mkdirSync(memory, { recursive: true });
writeFileSync(path.join(memory, 'memory-settings.json'), JSON.stringify({ memoryOn: {} }));
const o = await open({ vault, env: { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: path.join(box, 'state') }, review: false }), { page } = o;
page.setDefaultTimeout(10000);
const step = name => console.log('-', name);
const until = async (what, test) => { for (let i = 0; i < 120; i++) { if (await test()) return; await wait(100); } await o.shot('privacy-press-timeout'); throw new Error(`Timed out: ${what}`); };
const cc = name => page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]`), question = cc('question'), send = cc('send');
const review = async on => {
  await page.evaluate(([id, on]) => window.app.plugins.plugins[id].store.setSettings({ review: on }), [manifest.id, on]);
  assert.equal(await page.evaluate(id => window.app.plugins.plugins[id].store.get().settings.review, manifest.id), on);
};
const running = () => page.evaluate(id => !!window.app.plugins.plugins[id].store.get().runs?.length, manifest.id);
let number = 0;
const chat = async () => {
  await page.evaluate(async ([id, title]) => {
    const { store } = window.app.plugins.plugins[id], made = await store.createPage({ title, goal: '' });
    const leaf = window.app.workspace.getLeaf(false); await leaf.setViewState({ type: 'crosscheck-page', active: true, state: { path: made.value } });
  }, [manifest.id, `Press ${++number}`]);
  await wait(1200);
  await cc('provider').selectOption('codex');
  await wait(600);
};
const chips = () => page.locator('.workspace-leaf.mod-active .crosscheck-using-chip').allInnerTexts();
const words = () => page.locator('.workspace-leaf.mod-active .crosscheck-composer').innerText();
/** The press sends nothing, and says why. */
const none = async (press, says) => {
  const before = got().length;
  await press();
  await until(`it says ${says}`, async () => says.test(await words())).catch(async e => { console.log('Said instead:', JSON.stringify(await words()), JSON.stringify(await chips())); throw e; });
  await wait(1500);
  assert.equal(got().length, before, 'nothing was sent');
};
/** The press sends one question, and its answer comes in. Gives what the AI got. */
const one = async press => {
  const before = got().length;
  await press();
  await until('the AI got it', () => got().length > before);
  await until('the answer is in', async () => !await running());
  await wait(1200);
  assert.equal(got().length, before + 1, 'one question was sent');
  return got()[before].prompt;
};
const enter = () => question.press('Enter'), click = () => send.click();
const SECRET = 'my key is sk-proj-SECRETKEY9876543210abcdefgh, what now?';
const PLANET = 'what is the Planet tour?', THUNDER = 'what is the Thunder rule?';

try {
  writeFileSync(path.join(o.vault, 'Planet.md'), '# Planet tour\n\nThe Planet tour starts at nine. MARK-PLANET\n');
  writeFileSync(path.join(o.vault, 'Thunder.md'), '# Thunder rule\n\nIn Thunder the boats stay in. MARK-THUNDER\n');
  await until('Obsidian lists the notes', () => page.evaluate(() => ['Planet.md', 'Thunder.md'].every(name => window.app.vault.getAbstractFileByPath(name))));
  await page.evaluate(([id, file]) => window.app.plugins.plugins[id].store.setProvider('codex', { file }), [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await wait(1700);

  // No notes are allowed yet, so no chat below has a note chip.
  for (const on of [false, true]) {
    await review(on);
    const setting = on ? 'review on' : 'review off';
    for (const [key, press] of [['Enter', enter], ['click', click]]) {
      step(`${setting}, no chips, ${key}: a likely password stops once`);
      await chat();
      await question.fill(SECRET);
      await wait(900);
      assert.deepEqual(await chips(), []);
      await none(press, /looks like it holds a password or key/);
      assert.match(await one(press), /SECRETKEY/);
      step(`${setting}, no chips, ${key}: characters that do not show stop once`);
      await chat();
      await question.fill('hello\u200b\u200b there');
      await wait(900);
      await none(press, /holds 2 invisible characters/);
      await one(press);
      step(`${setting}, no chips, ${key}: a plain question ${on ? 'is shown first' : 'goes at once'}`);
      await chat();
      await question.fill('which day is it?');
      await wait(900);
      if (on) await none(press, /Check the text below/);
      assert.match(await one(press), /which day is it/);
      if (on) {
        // The next question of the same chat is shown first as well.
        await question.fill('and tomorrow?');
        await wait(900);
        await none(press, /Check the text below/);
        assert.match(await one(press), /and tomorrow/);
      }
    }
  }

  await review(false);
  await page.evaluate(id => {
    const { notes } = window.app.plugins.plugins[id].store;
    notes.choose({ scope: 'whole', excluded: [] });
    notes.allow('codex', true);
  }, manifest.id);
  await wait(1500);
  /** What the chips name goes, and nothing else does. */
  const went = (prompt, names) => {
    for (const [name, mark] of [['Planet', 'MARK-PLANET'], ['Thunder', 'MARK-THUNDER']]) assert.equal(prompt.includes(mark), names.some(it => it.includes(name)), `${name}: chips ${names}`);
  };
  /** Refused because the chips did not name it yet: then they do, and the next press on the same text sends. */
  const late = async (press, then) => {
    await none(press, /Added (notes|memories|notes and memories)\. Press Send again\.|What goes with your question changed\. Press Send again\./);
    const names = await chips();
    // Typing on takes the line about the last press away.
    const text = await question.inputValue();
    await question.fill(`${text} `);
    assert.doesNotMatch(await words(), /Press Send again\./);
    await question.fill(text);
    await wait(1500);
    went(await one(then), names);
    return names;
  };

  for (const [key, press] of [['Enter', enter], ['click', click]]) {
    step(`${key}: a settled question goes at one press with what its chips name`);
    await chat();
    await question.fill(PLANET);
    await until('the Planet chip', async () => (await chips()).some(it => it.includes('Planet')));
    await wait(900);
    const names = await chips();
    went(await one(press), names);
    step(`${key}: the question is replaced and sent at once: only what was on screen may go`);
    await chat();
    await question.fill(PLANET);
    await until('the Planet chip', async () => (await chips()).some(it => it.includes('Planet')));
    await wait(900);
    const after = await late(async () => { await question.fill(THUNDER); await press(); }, press);
    assert.ok(after.some(it => it.includes('Thunder')), JSON.stringify(after));
    step(`${key}: a fresh question sent at once shows its chips first`);
    await chat();
    await late(async () => { await question.fill(THUNDER); await press(); }, press);
  }

  step('an approved memory that no chip has named yet does not go at once either');
  await page.evaluate(id => window.app.commands.executeCommandById(`${id}:memory-ai-switches`), manifest.id);
  const codex = page.locator('.modal .setting-item[data-memory-ai="codex"]');
  await codex.waitFor();
  if (await codex.locator('button', { hasText: 'Turn off' }).count()) { await codex.locator('button', { hasText: 'Turn off' }).click(); await wait(1000); }
  await codex.locator('.checkbox-container').click();
  await wait(1000);
  await page.keyboard.press('Escape');
  await page.evaluate(id => window.app.commands.executeCommandById(`${id}:memory-write`), manifest.id);
  await page.locator('.modal textarea').fill('Sam likes made-up sencha tea.');
  await page.locator('.modal button.mod-cta', { hasText: 'Approve' }).click();
  await page.locator('.modal textarea').waitFor({ state: 'detached' });
  await wait(1500);
  await chat();
  await none(async () => { await question.fill('tell me about sencha tea'); await enter(); }, /Added (memories|notes and memories)\. Press Send again\./);
  assert.ok((await chips()).some(it => it.startsWith('Memory: Sam likes made-up sencha tea.')), 'the memory is named in its chip');
  assert.match(await one(enter), /sencha/);
  step('review on: a question with a memory and no notes is shown first');
  await page.evaluate(id => window.app.plugins.plugins[id].store.notes.allow('codex', false), manifest.id);
  await review(true);
  for (const press of [enter, click]) {
    await chat();
    await question.fill('tell me about sencha tea');
    await wait(1500);
    assert.ok((await chips()).every(it => !/MARK|Planet|Thunder/.test(it)));
    await none(press, /Nothing was sent yet\. .*in the text below/);
    assert.match(await one(press), /made-up sencha/);
  }
  // A warning is answered by the next press only, not by one after something else was typed or sent.
  await review(false);
  // Or each new chat would also stop once to say that this AI may not get the chosen notes.
  await page.evaluate(id => window.app.plugins.plugins[id].store.notes.allow('codex', true), manifest.id);
  const HIDDEN = 'hello\u200b\u200b there';
  const answeredOnce = async (name, text, says) => {
    step(`${name}: warned again after something else was sent, also after it was confirmed once`);
    await chat();
    const put = async it => { await question.fill(it); await wait(1500); };
    await put(text);
    await none(click, says);
    await put('something else first');
    await one(click);
    await put(text);
    await none(click, says);
    await one(click);
    await put(text);
    await wait(500);
    await none(click, says);
  };
  await answeredOnce('a likely password', SECRET, /looks like it holds a password/);
  await answeredOnce('hidden characters', HIDDEN, /holds 2 invisible characters/);
  step('a warning is forgotten once the text is changed, also without a press in between');
  await chat();
  await question.fill(SECRET);
  await wait(900);
  await none(click, /looks like it holds a password/);
  await question.fill('typed something else');
  await wait(900);
  await question.fill(SECRET);
  await wait(900);
  await none(click, /looks like it holds a password/);
  step('notes this AI may not get: one press sends, without them');
  await page.evaluate(id => window.app.plugins.plugins[id].store.notes.allow('codex', false), manifest.id);
  await chat();
  await question.fill(PLANET);
  await wait(1500);
  assert.doesNotMatch(await one(click), /MARK-/);

  // A small pane: chips that do not all fit on screen name nothing, so the text is opened and read through.
  await page.evaluate(id => window.app.plugins.plugins[id].store.notes.allow('codex', true), manifest.id);
  const HARBOUR = [1, 2, 3, 4, 5].map(n => `Harbour checklist number ${n} for the early morning and late evening boat tours of the whole summer season`);
  for (const [i, name] of HARBOUR.entries()) writeFileSync(path.join(o.vault, `${name}.md`), `# ${name}\n\nThe harbour checklist: ${'ropes, vests and lights are looked at. '.repeat(12)}MARK-HARBOUR-${i + 1}\n`);
  await wait(2500);
  const size = (width, height) => page.evaluate(([width, height]) => Object.assign(window.app.workspace.activeLeaf.view.containerEl.style, { width: width ? `${width}px` : '', flex: width ? 'none' : '', height: height ? `${height}px` : '' }), [width, height]);
  const readThrough = async () => {
    await cc('packet').scrollIntoViewIfNeeded();
    await cc('packet').evaluate(el => { el.scrollTop = 0; });
    const tall = await cc('packet').evaluate(el => ({ box: el.clientHeight, text: el.scrollHeight }));
    await cc('packet').hover();
    const notch = Math.max(20, Math.min(100, Math.floor(tall.box / 2)));
    for (let i = 0; i < Math.ceil(tall.text / notch) + 3; i++) { await page.mouse.wheel(0, notch); await wait(90); }
    await until('all of it counted', async () => !await cc('unread').isVisible());
    await wait(900);
  };
  for (const [key, press] of [['Enter', enter], ['click', click]]) {
    step(`small pane, ${key}: chips out of sight do not go; the text opens, is read through, and then goes`);
    await chat();
    await size(320, 430);
    await question.fill('what does the harbour checklist say?');
    await until('five notes are attached', async () => (await chips()).filter(it => /Harbour/.test(it)).length === 5);
    await wait(2500);
    await none(press, /fits on screen|in the text below/);
    assert.equal(await cc('packet').isVisible(), true, 'the text is open');
    await none(press, /in the text below/);
    // Changed between the review and the send: it has to be looked at again.
    writeFileSync(path.join(o.vault, `${HARBOUR[0]}.md`), `# ${HARBOUR[0]}\n\nThe harbour checklist changed. MARK-HARBOUR-NEW\n`);
    await wait(2500);
    await none(press, /changed|in the text below/);
    await readThrough();
    // It may first say that the text changed. That press sends nothing either.
    const before = got().length;
    await press();
    await wait(2500);
    if (got().length === before) {
      assert.match(await words(), /changed|in the text below/);
      await readThrough();
      await o.shot(`privacy-press-small-${key}`);
      await press();
      await until('the AI got it', () => got().length > before);
    }
    await until('the answer is in', async () => !await running());
    await wait(1200);
    assert.equal(got().length, before + 1, 'one question was sent');
    const prompt = got()[before].prompt;
    for (const mark of ['NEW', '2', '3', '4', '5']) assert.match(prompt, new RegExp(`MARK-HARBOUR-${mark}`));
    writeFileSync(path.join(o.vault, `${HARBOUR[0]}.md`), `# ${HARBOUR[0]}\n\nThe harbour checklist: ropes, vests and lights. MARK-HARBOUR-1\n`);
    await wait(2000);
    await size(0, 0);
  }

  step('the same five notes, all in sight in a large pane, go at one press');
  await chat();
  await question.fill('what does the harbour checklist say?');
  await until('five notes are attached', async () => (await chips()).filter(it => /Harbour/.test(it)).length === 5);
  await wait(1500);
  assert.match(await one(click), /MARK-HARBOUR-5/);

  assert.deepEqual(o.errors, []);
  console.log('privacy press: passed,', o.errors.length, 'console errors, Obsidian', o.version);
} finally { await o.close(); }

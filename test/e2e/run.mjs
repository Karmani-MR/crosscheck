// The whole product in a real Obsidian, driven through what a person can see and press.
// Run with: node test/e2e/run.mjs   (Linux and xvfb, see test/obsidian/harness.mjs)
// The only stand-in is the provider tool, test/fixtures/fake-tool.mjs.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open, root, wait } from '../obsidian/harness.mjs';

const tool = path.join(root, 'test/fixtures/fake-tool.mjs');
const box = mkdtempSync(path.join(tmpdir(), 'cc-e2e-'));
const scriptFile = path.join(box, 'script.json'), logFile = path.join(box, 'log.jsonl');
const env = { FAKE_TOOL_SCRIPT: scriptFile, FAKE_TOOL_LOG: logFile, TMPDIR: box };
const script = value => writeFileSync(scriptFile, JSON.stringify(value));
// The last line can still be on its way into the file.
const started = () => existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line)) : [];
// Claude is also started to say which models it has. That run gets exactly this and nothing of the user's, and is no question.
const MODELS = `${JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } })}\n`;
const runs = () => started().filter(run => !(run.flavor === 'claude' && run.prompt === MODELS));
const alive = pid => { try { return !/\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };

// Anything that loads from here was not made inert.
const loaded = [];
const server = createServer((request, response) => { loaded.push(request.url); response.end(); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const remote = `http://127.0.0.1:${server.address().port}`;

/** Every file outside Obsidian's own folder, with its bytes. */
function snapshot(folder, under = '') {
  const files = new Map();
  for (const entry of readdirSync(path.join(folder, under), { withFileTypes: true })) {
    const name = path.posix.join(under, entry.name);
    if (entry.name === '.obsidian' || entry.name === '.trash') continue;
    if (entry.isDirectory()) for (const [k, v] of snapshot(folder, name)) files.set(k, v);
    else files.set(name, readFileSync(path.join(folder, name)));
  }
  return files;
}

let o, step = 'start';
const errors = [];
const begin = name => { step = name; console.log('-', name); };

// --- Ways of using the UI ----------------------------------------------------

const $ = selector => o.page.locator(`${selector}:visible`).first();
const cc = name => $(`[data-cc="${name}"]`);
const see = (selector, timeout = 20000) => o.page.locator(`${selector}:visible`).first().waitFor({ timeout });
const gone = (selector, timeout = 20000) => o.page.waitForFunction(s => ![...document.querySelectorAll(s)].some(e => e.offsetParent), selector, { timeout });
const turn = (id, state) => see(`[data-turn="${id}"][data-state="${state}"]`);
const press = async (scope, action) => { await $(`${scope} [data-action="${action}"]`).click(); };

/** Runs a command the way a person does: through the command palette. */
async function command(id) {
  const name = await o.page.evaluate(id => window.app.commands.commands[id]?.name, `crosscheck:${id}`);
  assert.ok(name, `command crosscheck:${id} is not registered`);
  await o.page.keyboard.press('Control+p');
  await o.page.locator('.prompt-input').fill(name);
  // The palette draws the plugin's name apart from the command's, so only the latter is one piece of text.
  await o.page.locator('.suggestion-item', { hasText: name.replace(/^.*?: /, '') }).first().click();
}

/** Fills the open dialog's fields from the top, then presses its main button. */
async function dialog(...values) {
  const modal = o.page.locator('.modal-container').last();
  await modal.waitFor();
  const fields = modal.locator('input:not([type="checkbox"]):visible, textarea:visible, select:visible');
  for (let i = 0; i < values.length; i++) await set(fields.nth(i), values[i]);
  await modal.locator('button.mod-cta').click();
}

/** A picker is a native select or a text field. */
async function set(field, value) {
  if (await field.evaluate(e => e.tagName) === 'SELECT') await field.selectOption(value);
  else { await field.fill(value); await field.dispatchEvent('change'); }
}

/**
 * The harness has review on, so a question whose text is closed is shown first and that press sends nothing.
 * With `look`, the same is expected although the text is open, because it changed.
 */
async function ask(question, { provider, model, answer, look } = {}) {
  if (answer) script(answer);
  if (provider) await set(cc('provider'), provider);
  if (model !== undefined) {
    // The model list is rebuilt a moment after the AI changes, so wait for the choice itself.
    await o.page.locator(`[data-cc="model"]:visible option[value="${model}"]`).first().waitFor({ state: 'attached' });
    await set(cc('model'), model);
  }
  await cc('question').fill(question);
  const before = runs().length, closed = !await o.page.locator('[data-cc="packet"]:visible').count();
  await cc('send').click();
  if (look || closed) {
    await see('[data-cc="notice"]');
    assert.equal(runs().length, before, 'text the user had not seen was sent');
    // Longer than the moment in which a second press is ignored.
    await wait(800);
    await cc('send').click();
  }
  for (let i = 0; i < 100 && runs().length === before; i++) await wait(100);
  assert.equal(runs().length, before + 1, 'the tool was not asked exactly once');
  return runs().at(-1);
}

/** The note, then every word in the answer files its thread points to. */
const answers = 'Crosscheck answers';
const full = name => [o.read(name), ...[...o.read(name).matchAll(/([0-9a-f]{64}\.json) \^t\d+$/gm)].map(([, file]) => o.read(`${answers}/${file}`)).flatMap(body => {
  const { state, question, reply, message = '', proposals } = JSON.parse(body);
  return [state, question, reply, message, ...proposals.flatMap(p => [p.text, p.source ?? ''])];
})].join('\n');

/** Obsidian saves a moment after the screen changes. */
async function file(name, check) {
  let text;
  for (let i = 0; i < 50; i++) {
    text = full(name);
    try { check(text); return text; } catch (error) { if (i === 49) { console.log(text); throw error; } }
    await wait(100);
  }
}
const has = (...parts) => text => { for (const part of parts) assert.ok(part instanceof RegExp ? part.test(text) : text.includes(part), `the file does not contain ${part}`); };

/** The chat that was in front stays there for a moment, and would get the words. */
async function newChat() {
  await command('new-page');
  await see('.crosscheck-empty.is-fresh');
}

/** The one new note that says it is a Crosscheck page. */
async function newPage(before) {
  for (let i = 0; i < 50; i++) {
    const found = [...snapshot(o.vault)].filter(([name, bytes]) => !before.has(name) && /^crosscheck: 2$/m.test(bytes.toString()));
    if (found.length) { assert.equal(found.length, 1); return found[0][0]; }
    await wait(100);
  }
  throw new Error('no page was created');
}

/** The text as it reads on screen from left to right, which is not the stored order once a character turns it around. Without spaces, as lines may wrap anywhere. */
const onScreen = selector => o.page.locator(`${selector}:visible`).evaluateAll(all => all.map(el => {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange(), lines = [];
  while (walk.nextNode()) for (let i = 0; i < walk.currentNode.length; i++) {
    range.setStart(walk.currentNode, i);
    range.setEnd(walk.currentNode, i + 1);
    const { left, width, top, bottom } = range.getBoundingClientRect(), middle = (top + bottom) / 2;
    if (!width || !walk.currentNode.data[i].trim()) continue;
    let line = lines.find(it => Math.abs(it.middle - middle) < 6);
    if (!line) lines.push(line = { middle, letters: [] });
    line.letters.push([left, walk.currentNode.data[i]]);
  }
  return lines.sort((a, b) => a.middle - b.middle).map(it => it.letters.sort((a, b) => a[0] - b[0]).map(([, letter]) => letter).join('')).join('');
}));

async function fromList(group, name) {
  await command('open-list');
  await $(`[data-group="${group}"] [data-page="${name}"]`).click();
  await see('[data-cc="question"]');
}

// --- The run -----------------------------------------------------------------

try {
  script({});
  o = await open({ env });
  const original = snapshot(o.vault);

  begin('point the three tools at the stand-in');
  let settings = await o.openSettings();
  const point = async id => {
    const row = settings.locator(`[data-provider="${id}"]`);
    // Open what a person would open: the line naming the tools that were not found, then Advanced, where the path is.
    for (const fold of [settings.locator('details.crosscheck-absent', { has: settings.locator(`[data-provider="${id}"]`) }), row.locator('details.crosscheck-advanced')]) {
      if (await fold.count() && !await fold.evaluate(el => el.open)) await fold.locator(':scope > summary').click();
    }
    await row.locator('input').fill(tool);
    await row.getByRole('button', { name: 'Check' }).click();
    await settings.waitForSelector(`[data-provider="${id}"]:is([data-state="signed-in"], [data-state="answered"])`, { timeout: 20000 });
  };
  for (const id of ['codex', 'claude', 'perplexity']) await point(id);
  await o.closeSettings();
  assert.equal(runs().length, 0, 'checking a tool must not ask it anything');

  begin('start a chat, and give it a title and a goal by hand');
  let before = snapshot(o.vault);
  await command('new-page');
  await o.page.waitForFunction(() => document.activeElement?.dataset.cc === 'question');
  const main = await newPage(before);
  await o.page.evaluate(name => window.app.vault.process(window.app.vault.getAbstractFileByPath(name), text => text.replace('# New chat', '# Pick a booking system').replace('## Goal\n', '## Goal\nChoose one before April.\n')), main);
  await o.page.locator('.crosscheck-goal:visible', { hasText: 'Choose one before April.' }).waitFor();
  await file(main, has('## Goal\nChoose one before April.', '## Decided', '## Open', '## Next', '## Thread'));

  begin('preview, edit the packet and send');
  script({ mode: 'decide' });
  await set(cc('provider'), 'codex');
  await cc('question').fill('Which booking system should we use?');
  await cc('preview').click();
  const packet = await cc('packet').inputValue();
  has('Choose one before April.', 'Which booking system should we use?')(packet);
  assert.equal(runs().length, 0, 'a preview must not run anything');
  await cc('packet').fill(`${packet}\nWe have twelve kayaks.`);
  await cc('send').click();
  await turn('t1', 'answered');
  assert.equal(runs().length, 1);
  assert.equal(runs()[0].prompt, `${packet}\nWe have twelve kayaks.`, 'what was sent is not what was shown');
  await file(main, has(/^Which booking system should we use\?$/m, / · Codex.* · answered · [0-9a-f]{64}\.json \^t1$/m,
    '  - Decision, pending ^p1', '  - Question, pending ^p2', /^Use a hosted booking calendar$/m, /^Does the calendar take deposits\?$/m));
  await o.shot('e2e-proposals');
  await command('open-list');
  await see(`[data-group="needs-you"] [data-page="${main}"]`);

  begin('accept with the keyboard');
  await fromList('needs-you', main);
  await cc('question').focus();
  await o.page.keyboard.press('Escape');
  await o.page.keyboard.press('a');
  await see('[data-proposal="p1"][data-state="accepted"]');
  await see('[data-item="d1"][data-state="standing"]');
  await file(main, has('  - Decision, accepted → [[#^d1]] ^p1', '- Use a hosted booking calendar ^d1\n  - from [[#^t1]]'));

  begin('edit, then accept');
  await press('[data-proposal="p2"]', 'edit');
  const wording = $('[data-proposal="p2"] textarea, [data-proposal="p2"] input');
  await wording.fill('Does the calendar take deposits at no extra cost?');
  await wording.press('Enter');
  await see('[data-proposal="p2"][data-state="accepted"]');
  await file(main, has('- Does the calendar take deposits at no extra cost? ^q1'));
  // The page can redraw just after the store has answered. That is not a lost edit.
  await wait(500);
  assert.equal(await o.page.locator('.crosscheck-kept').count(), 0, 'No notice says that accepted wording was not used.');

  begin('switch provider: Claude proposes a next step that rests on d1');
  let sent = await ask('What should we do next?', { provider: 'claude', answer: { mode: 'next', target: 'd1' }, look: true });
  assert.equal(sent.flavor, 'claude');
  has('Use a hosted booking calendar', 'Which booking system should we use?')(sent.prompt);
  await turn('t2', 'answered');
  await press('[data-proposal="p3"]', 'accept');
  await see('[data-item="n1"]');
  await file(main, has(/^- .*Claude.*\^t2$/m, '- [ ] Set up the calendar with all twelve kayaks ^n1', 'rests on [[#^d1]]'));

  begin('a challenge from Perplexity that is kept');
  sent = await ask('Check the booking decision.', { provider: 'perplexity', model: 'high', answer: { mode: 'challenge', target: 'd1' } });
  assert.equal(sent.flavor, 'perplexity');
  assert.ok(sent.args.includes('high'), 'the tool gets the ID');
  await file(main, has('Perplexity (High: Stand-in Large) · '));
  await turn('t3', 'answered');
  await see('[data-item="d1"][data-state="challenged"]');
  await file(main, has('  - Challenge, pending · [[#^d1]] ^p4', 'https://example.com/plans'));
  await o.shot('e2e-challenge');
  await press('[data-item="d1"]', 'keep');
  await see('[data-item="d1"][data-state="standing"]');
  await file(main, has('  - Challenge, kept · [[#^d1]] ^p4'));

  begin('switch model: a challenge that is reopened flags what rests on it');
  sent = await ask('Look once more at the free plan.', { provider: 'codex', model: 'stand-in-small', answer: { mode: 'challenge', target: 'd1' } });
  assert.equal(sent.flavor, 'codex');
  assert.equal(sent.args[sent.args.indexOf('--model') + 1], 'stand-in-small');
  await turn('t4', 'answered');
  await see('[data-item="d1"][data-state="challenged"]');
  await press('[data-item="d1"]', 'reopen');
  await see('[data-item="d1"][data-state="reopened"]');
  await see('[data-item="n1"][data-flagged]');
  await file(main, has('  - Challenge, reopened · [[#^d1]] → [[#^q2]] ^p5', '- ~~Use a hosted booking calendar~~ ^d1', 'reopened as [[#^q2]]', 'check again: [[#^d1]] was reopened',
    '- [ ] Set up the calendar with all twelve kayaks ^n1'));
  await o.shot('e2e-flagged');

  begin('say a flagged item still holds');
  await press('[data-item="n1"]', 'still-holds');
  await gone('[data-item="n1"][data-flagged]');
  await file(main, text => assert.doesNotMatch(text, /check again/));

  begin('close a question');
  await ask('Do deposits cost extra?', { model: 'stand-in-large', answer: { mode: 'close', target: 'q1' } });
  await turn('t5', 'answered');
  await press('[data-proposal="p6"]', 'accept');
  await see('[data-item="q1"][data-state="closed"]');
  await file(main, has('answered: Yes, deposits are on the paid plan'));

  begin('reject');
  await ask('Anything else?', { answer: { mode: 'decide' } });
  await turn('t6', 'answered');
  await press('[data-proposal="p7"]', 'reject');
  await see('[data-proposal="p7"][data-state="rejected"]');
  await press('[data-proposal="p8"]', 'reject');
  await see('[data-proposal="p8"][data-state="rejected"]');
  await file(main, has('  - Decision, rejected ^p7'));
  assert.doesNotMatch(o.read(main), / \^d2$/m, 'a rejected proposal must not create anything');

  begin('an answer with no proposals, a bad target and a broken format');
  await ask('When is it busiest?', { answer: { mode: 'none' } });
  await turn('t7', 'answered');
  await ask('Point at things that are not there.', { answer: { mode: 'bad-target' } });
  await turn('t8', 'answered');
  await file(main, has('A decision that does not exist looks wrong'));
  await ask('Answer in the wrong shape.', { answer: { mode: 'broken' } });
  await turn('t9', 'answered');
  await see('.crosscheck-reply');
  assert.equal(await o.page.locator('[data-proposal="p9"]').count(), 0);

  begin('hand edits in the note during a run');
  const gate = path.join(box, 'gate');
  await ask('Take your time.', { answer: { mode: 'slow', gate } });
  await turn('t10', 'waiting');
  await see('[data-cc="stop"]');
  await see('[data-cc="elapsed"]');
  await command('open-list');
  await see(`[data-group="running"] [data-page="${main}"]`);
  await o.page.evaluate(async name => {
    const leaf = window.app.workspace.getLeaf('split');
    await leaf.openFile(window.app.vault.getAbstractFileByPath(name), { state: { mode: 'source' } });
  }, main);
  await o.page.locator('.cm-line:visible', { hasText: 'Choose one before April.' }).first().click();
  await o.page.keyboard.press('End');
  await o.page.keyboard.type(' Typed while it was running.');
  await file(main, has('Choose one before April. Typed while it was running.'));
  writeFileSync(gate, '');
  await turn('t10', 'answered');
  await file(main, has('Choose one before April. Typed while it was running.', '  - Decision, pending ^p9'));
  await o.page.evaluate(() => window.app.workspace.getLeavesOfType('markdown').forEach(leaf => leaf.detach()));
  await fromList('needs-you', main);

  begin('text that was read, hidden and then changed is shown again before it goes');
  await cc('question').fill('Is that all?');
  await cc('preview').click();
  has('Is that all?')(await cc('packet').inputValue());
  await cc('preview').click();
  await o.page.evaluate(name => window.app.vault.process(window.app.vault.getAbstractFileByPath(name), text => text.replace('while it was running.', 'while it was running. UNSEEN')), main);
  let count = runs().length;
  script({ mode: 'none' });
  await cc('send').click();
  await see('[data-cc="notice"]');
  has('UNSEEN')(await cc('packet').inputValue());
  assert.equal(runs().length, count, 'text the user had not seen was sent');

  begin('an edit stays with its page through a closed tab and a new name');
  await cc('packet').fill('Only this. Is that all?');
  await cc('preview').click();
  await o.page.evaluate(() => window.app.workspace.activeLeaf.detach());
  const renamed = main.replace('Pick', 'Choose');
  const rename = (from, to) => o.page.evaluate(([from, to]) => window.app.fileManager.renameFile(window.app.vault.getAbstractFileByPath(from), to), [from, to]);
  await rename(main, renamed);
  await fromList('needs-you', renamed);
  assert.equal(await cc('question').inputValue(), 'Is that all?');
  await cc('send').click();
  await see('[data-cc="notice"]');
  assert.equal(await cc('packet').inputValue(), 'Only this. Is that all?');
  assert.equal(runs().length, count);
  await wait(800);
  await cc('send').click();
  await turn('t11', 'answered');
  assert.equal(runs().at(-1).prompt, 'Only this. Is that all?');
  await file(renamed, has('(The text was edited before it was sent.)'));
  await rename(renamed, main);

  begin('after an edited message, the whole page is shown before it is sent again');
  await ask('And now?', { look: true });
  await turn('t12', 'answered');

  begin('stop');
  sent = await ask('Stop this one.', { answer: { mode: 'slow' } });
  await turn('t13', 'waiting');
  await cc('stop').click();
  await turn('t13', 'stopped');
  await file(main, has(/ · stopped · .*\^t13$/m));
  await wait(500);
  assert.ok(!alive(sent.pid), 'the stopped tool is still running');

  begin('failure');
  await ask('Fail this one.', { answer: { mode: 'failing' } });
  await turn('t14', 'failed');
  await file(main, has(/ · failed · .*\^t14$/m, 'The stand-in tool was told to fail.'));

  begin('a hostile answer loads and runs nothing');
  await ask('Try something nasty.', { answer: { mode: 'hostile', remote } });
  await turn('t15', 'answered');
  await file(main, has('Hostile answer follows.'));
  const bare = o.read(main);
  assert.doesNotMatch(bare, /<%|::|`|<(img|script|iframe)|!\[/, 'What a view or another plugin acts on must not be in the note at all.');
  assert.ok(!bare.includes('Hostile answer follows.'));
  assert.equal(bare.match(/^## Decided$/gm).length, 1);
  assert.doesNotMatch(bare, /(^|\s)\^d99$/m);
  // Reading view renders the note, which is when anything live would fire.
  await o.page.evaluate(async name => {
    const leaf = window.app.workspace.getLeaf('tab');
    await leaf.openFile(window.app.vault.getAbstractFileByPath(name), { state: { mode: 'preview' } });
  }, main);
  // Only what is near the screen gets drawn, so read the note from top to bottom.
  const view = o.page.locator('.markdown-preview-view:visible').first();
  await view.waitFor();
  let drawn = false;
  for (let top = 0, height = 1; top < height; top += 300) {
    height = await view.evaluate((e, top) => { e.scrollTop = top; return e.scrollHeight; }, top);
    await wait(150);
    if (await view.getByText('stopped').count() && !drawn) {
      drawn = true;
      await view.getByText('stopped').first().scrollIntoViewIfNeeded();
      await wait(1000);
      await o.shot('e2e-hostile-note');
    }
  }
  assert.ok(drawn, 'the thread was never drawn, so nothing was proved');
  await wait(2000);
  assert.equal(await o.page.evaluate(() => window.crosscheckPwned), undefined, 'model text ran as code');
  assert.deepEqual(loaded, [], 'opening the page loaded something from the network');
  await o.page.evaluate(() => window.app.workspace.getLeavesOfType('markdown').forEach(leaf => leaf.detach()));
  await fromList('needs-you', main);

  begin('a link shows its real address, also when a character turns the text around');
  before = snapshot(o.vault);
  await newChat();
  const evil = 'https://evil.example/moc.knab.www//:sptth';
  // An answer keeps two proposals at most.
  const sources = (...list) => list.map(source => ({ kind: 'next', target: null, text: 'Look at this page', source, restsOn: [] }));
  await ask('Where do I pay?', { provider: 'codex', answer: {
    reply: [`2 \u202e${evil}`, `3 [\u202e${evil}](${evil})`, '`\u202e` 10 [text](https://evil.example/a)', '12 [https://bank.example](https://evil.example/) or https://bank.example/pay',
      '1. Paddles\n3. Life jackets'].join('\n\n'),
    proposals: sources('https://google.com@evil.example/a', 'https://b\u0430nk.example/'),
  } });
  await turn('t1', 'answered');
  const linked = await newPage(before);
  assert.match(linked, /Where do I pay\.md$/, 'the first question did not name the chat');
  const links = await onScreen('.crosscheck-reply .crosscheck-prose p');
  assert.ok(links[0].includes(evil), links[0]);
  assert.ok(links[1].includes(`(${evil})`), links[1]);
  assert.ok(links[2].includes('(https://evil.example/a)'), links[2]);
  assert.equal(links[3], '12https://bank.example(https://evil.example/)orhttps://bank.example/pay');
  assert.deepEqual(await o.page.locator('.crosscheck-reply li > .crosscheck-marker:visible').allInnerTexts(), ['1.', '3.'], 'the list does not show the numbers as they were written');
  // The answer above goes along with the next question, so its hidden characters are named before anything is sent.
  script({ reply: 'Two more.', proposals: sources('https://google.com\\@evil.example', 'https://example.com/plans') });
  const soFar = runs().length;
  await cc('question').fill('Any other place?');
  await cc('send').click();
  await see('[data-cc="notice"]');
  // Long enough for a run to start, and longer than the moment in which a second press is ignored.
  await wait(1500);
  assert.equal(await cc('notice').innerText(), 'Nothing was sent yet. The text holds 3 characters that change the reading direction in an answer from Codex. Check it, then send.');
  assert.equal(runs().length, soFar, 'text with hidden characters was sent at the first press');
  const inFull = await cc('packet').inputValue();
  assert.equal(inFull.split('\u202e').length - 1, 3, 'the text on screen lacks the characters it warns about');
  await cc('send').click();
  await turn('t2', 'answered');
  assert.equal(runs().length, soFar + 1, 'the second press did not send exactly once');
  assert.equal(runs().at(-1).prompt, inFull, 'what was sent is not what was shown');
  assert.deepEqual((await onScreen('.crosscheck-source')).map(text => text.replace(/^.*?notchecked:/, '')), [
    'https://google.com@evil.example/a', 'b\u0430nk.example/(https://xn--bnk-6cd.example/)', 'google.com\\@evil.example(https://google.com/@evil.example)', 'example.com/plans']);
  assert.deepEqual(await o.page.locator('.crosscheck-source a:visible').evaluateAll(all => all.map(a => a.href)), ['https://xn--bnk-6cd.example/', 'https://google.com/@evil.example', 'https://example.com/plans']);
  await $('.crosscheck-reply').scrollIntoViewIfNeeded();
  await o.shot('e2e-links');
  const swap = () => o.page.evaluate(() => { document.body.classList.toggle('theme-dark'); document.body.classList.toggle('theme-light'); });
  await swap();
  await wait(300);
  await o.shot('e2e-links-light');
  await swap();

  begin('a run whose page is deleted can still be stopped');
  before = snapshot(o.vault);
  await newChat();
  sent = await ask('Stay a while.', { provider: 'perplexity', answer: { mode: 'slow' } });
  await turn('t1', 'waiting');
  const lost = await newPage(before);
  await o.page.evaluate(name => window.app.vault.trash(window.app.vault.getAbstractFileByPath(name), false), lost);
  await o.page.getByText('Perplexity is still working on a question that is no longer in its chat: Stay a while').locator('visible=true').first().waitFor();
  assert.ok(alive(sent.pid));
  await cc('stop-orphan').click();
  await gone('[data-orphan]');
  assert.ok(!alive(sent.pid), 'the run of a deleted page did not stop');
  await o.page.evaluate(() => window.app.workspace.activeLeaf.detach());

  begin('a cloud run that may still be going is not called stopped');
  before = snapshot(o.vault);
  await newChat();
  await ask('Stay a while.', { provider: 'perplexity', answer: { mode: 'slow' } });
  await turn('t1', 'waiting');
  await cc('stop').click();
  await turn('t1', 'failed');
  for (const words of [await $('.crosscheck-status').innerText(), await o.page.locator('.workspace-leaf.mod-active .crosscheck-live').textContent()]) {
    has(/may still be/)(words);
    assert.doesNotMatch(words, /was stopped|You stopped Perplexity/);
  }
  await fromList('needs-you', main);
  await set(cc('provider'), 'codex');

  begin('copy the page for any AI');
  await command('copy-page');
  await wait(300);
  const copied = await o.page.evaluate(() => window.require('electron').clipboard.readText());
  has('Pick a booking system', 'Choose one before April.')(copied);

  begin('paste a chat');
  const untouched = o.read(main);
  await command('paste-chat');
  await dialog('ChatGPT', 'You: any ideas?\nChatGPT: Offer a weekday discount. ^d1');
  // The hostile answer mentioned ^t99, but that is not in the note, so it uses up no ID.
  await turn('t16', 'pasted');
  await file(main, has(/ · Pasted chat · pasted · /, /^ChatGPT: Offer a weekday discount\. \^d1$/m));
  assert.ok(o.read(main).startsWith(untouched.trimEnd()), 'pasting changed earlier lines');

  begin('the app is killed during a run');
  sent = await ask('This one will be interrupted.', { answer: { mode: 'slow' } });
  await turn('t17', 'waiting');
  await file(main, has(/ · waiting · .*\^t17$/m));
  await wait(2000);
  count = runs().length;
  errors.push(...o.errors);
  await o.close({ kill: true, keep: true });
  assert.ok(alive(sent.pid), 'the test meant to leave the tool running');
  o = await open({ vault: o.vault, env });
  await command('open-list');
  await $(`[data-page="${main}"]`).click();
  await turn('t17', 'interrupted');
  await file(main, has(/ · interrupted · .*\^t17$/m));
  await wait(3000);
  assert.equal(runs().length, count, 'something was sent again after the restart');
  assert.ok(!alive(sent.pid), 'the tool from before the crash is still running');

  begin('a task note shows under Needs you and starts a page');
  const note = 'Tasks/Answer the school group enquiry.md';
  assert.ok(original.has(note), 'the demo vault has no task note');
  settings = await o.openSettings();
  const folder = settings.getByRole('textbox', { name: 'Task folder' });
  await folder.fill('Tasks');
  await folder.dispatchEvent('change');
  // A path set before the crash may not have reached disk, so set it again.
  await point('codex');
  await o.closeSettings();
  before = snapshot(o.vault);
  await command('open-list');
  script({ mode: 'decide' });
  await $(`[data-group="needs-you"] [data-task="${note}"]`).click();
  const second = await newPage(before);
  // A new page never takes a name another note has, or it could capture the link back to it.
  assert.equal(second, 'Crosscheck/Answer the school group enquiry 2.md');
  await file(second, has('## Goal', '[[Answer the school group enquiry]]'));
  // One click after the preview: the question is written and the text to be sent is on screen.
  await see('[data-cc="packet"]');
  assert.ok((await cc('question').inputValue()).trim(), 'no question was filled in');
  assert.equal(await cc('provider').inputValue(), 'codex');
  const sentBefore = runs().length;
  await cc('send').click();
  await turn('t1', 'answered');
  assert.equal(runs().length, sentBefore + 1);
  await press('[data-proposal="p1"]', 'accept');
  await file(second, has('- Use a hosted booking calendar ^d1'));
  assert.deepEqual(readFileSync(path.join(o.vault, note)), original.get(note), 'the task note changed');
  await command('open-list');
  await gone(`[data-task="${note}"]`);

  // The link must lead somewhere: Obsidian resolves it, and clicking it opens the note.
  await o.page.waitForFunction(([page, note]) => window.app.metadataCache.resolvedLinks[page]?.[note], [second, note]);
  await o.page.evaluate(async name => {
    await window.app.workspace.getLeaf('tab').openFile(window.app.vault.getAbstractFileByPath(name), { state: { mode: 'preview' } });
  }, second);
  await o.page.locator('.markdown-preview-view a.internal-link:visible', { hasText: 'Answer the school group enquiry' }).first().click();
  await o.page.waitForFunction(note => window.app.workspace.getActiveFile()?.path === note, note);
  await o.page.evaluate(() => window.app.workspace.getLeavesOfType('markdown').forEach(leaf => leaf.detach()));

  begin('start a page from an ordinary note');
  const plain = 'Notes/Weather policy.md';
  before = snapshot(o.vault);
  await o.page.evaluate(async name => {
    await window.app.workspace.getLeaf('tab').openFile(window.app.vault.getAbstractFileByPath(name));
  }, plain);
  await command('start-from-note');
  const third = await newPage(before);
  await file(third, has('[[Weather policy]]'));
  await o.page.waitForFunction(([page, note]) => window.app.metadataCache.resolvedLinks[page]?.[note], [third, plain]);
  assert.deepEqual(readFileSync(path.join(o.vault, plain)), original.get(plain), 'the note changed');
  await o.page.evaluate(() => window.app.workspace.getLeavesOfType('markdown').forEach(leaf => leaf.detach()));

  begin('nothing is sent from an unreadable page, and the question stays');
  const whole = o.read(second), broken = `${whole.trimEnd()}\n\n## Decided\nA second Decided section, typed by hand.\n`;
  await fromList('needs-you', second);
  await cc('question').fill('Can you still answer?');
  await cc('preview').click();
  const mine = `${await cc('packet').inputValue()}\nWe have twelve kayaks.`;
  await cc('packet').fill(mine);
  writeFileSync(path.join(o.vault, second), broken);
  // Text that is open stays, says it can't go, and is no longer offered once it is closed.
  await $('.crosscheck-packet-note').filter({ hasText: "It can't be sent until the note is fixed." }).waitFor();
  assert.equal(await cc('packet').inputValue(), mine);
  await o.shot('e2e-unreadable-open');
  await cc('preview').click();
  await gone('[data-cc="packet"]');
  assert.equal(await o.page.locator('[data-cc="preview"]:visible').count(), 0, 'a text is offered that does not exist');
  assert.ok(await cc('question').evaluate(el => el === document.activeElement), 'the keyboard focus was lost');
  writeFileSync(path.join(o.vault, second), whole);
  await cc('preview').click();
  assert.equal(await cc('packet').inputValue(), mine, 'the edit was lost');
  await cc('start-again').click();
  await cc('preview').click();
  writeFileSync(path.join(o.vault, second), broken);
  await gone('[data-cc="preview"]');
  await o.page.evaluate(() => window.app.workspace.activeLeaf.detach());
  await command('open-list');
  await $(`[data-page="${second}"]`).click();
  await cc('question').fill('Can you still answer?');
  const quiet = runs().length;
  await cc('question').press('Enter');
  await $('.crosscheck-error').filter({ hasText: 'The Decided heading appears twice.' }).waitFor();
  assert.equal(await o.page.locator('[data-cc="preview"]:visible').count(), 0, 'a text is offered that does not exist');
  await o.shot('e2e-unreadable');
  assert.equal(await cc('question').inputValue(), 'Can you still answer?');
  assert.deepEqual([runs().length, o.read(second)], [quiet, broken], 'something was sent or written');

  begin('the sample page');
  before = snapshot(o.vault);
  const asked = runs().length;
  await command('sample-page');
  const sample = await newPage(before);
  await file(sample, has('sample: true'));
  await see('[data-item="d1"]');
  await o.shot('e2e-sample');
  assert.equal(runs().length, asked, 'the sample page must not run anything');

  begin('nothing left behind');
  errors.push(...o.errors);
  assert.deepEqual(errors, [], 'console errors');
  const now = snapshot(o.vault);
  for (const [name, bytes] of original) assert.deepEqual(now.get(name), bytes, `${name} changed`);
  await o.close();
  o = undefined;
  for (const { pid } of started()) assert.ok(!alive(pid), `process ${pid} is still running`);
  assert.deepEqual(readdirSync(box).filter(name => name.startsWith('crosscheck-')), [], 'temporary files remain');
  console.log('ok');
} catch (error) {
  console.error(`\nFailed at: ${step}`);
  if (o) {
    await o.shot('e2e-failure').catch(() => {});
    console.error('console errors:', [...errors, ...o.errors]);
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  await o?.close().catch(() => {});
  for (const { pid } of started()) { try { process.kill(-pid, 'SIGKILL'); } catch {} }
  server.close();
  rmSync(box, { recursive: true, force: true, maxRetries: 3 });
}

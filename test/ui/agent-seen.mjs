// Nothing private goes out before every line of it has been on screen: handoffs and tasks, at 300px. A stand-in only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'agent-seen-')), script = path.join(box, 'script.json'), log = path.join(box, 'asked.log');
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: box }, dark: true, size: '1440x1000' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible'), team = desk.locator('.crosscheck-team:visible');
const answer = value => writeFileSync(script, JSON.stringify(value));
const settled = () => page.waitForFunction(() => !window.team.get().runs.some(r => ['working', 'changing'].includes(r.state)));
const sent = () => page.evaluate(() => window.sent.length);
const label = async button => (await button.innerText()).trim();
// Only the box with the text and what scrolls around it go to the end, as a jump would.
const jump = field => field.evaluate(el => { for (let e = el; e; e = e.parentElement) if (['auto', 'scroll'].includes(getComputedStyle(e).overflowY)) e.scrollTop = e.scrollHeight; });
/** Whether these words stand where they can be read, in a box of text. */
const inSight = (field, words) => field.evaluate((el, words) => {
  const area = el instanceof HTMLTextAreaElement;
  let holder = el;
  if (area) {
    holder = el.cloneNode(false);
    holder = document.createElement('div');
    const s = getComputedStyle(el), at = el.getBoundingClientRect();
    Object.assign(holder.style, { position: 'fixed', visibility: 'hidden', pointerEvents: 'none', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', font: s.font,
      width: el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) + 'px', left: at.left + el.clientLeft + parseFloat(s.paddingLeft) + 'px',
      top: at.top + el.clientTop + parseFloat(s.paddingTop) - el.scrollTop + 'px' });
    holder.textContent = el.value;
    document.body.append(holder);
  }
  const node = holder.firstChild, from = node.textContent.indexOf(words), range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, from + words.length);
  const r = range.getBoundingClientRect(), hit = document.elementFromPoint(r.left + 2, (r.top + r.bottom) / 2);
  if (area) holder.remove();
  return from >= 0 && !!hit && el.contains(hit);
}, words);
/** Presses until the button says it sends, and tells which of the words were on screen on the way. Nothing may go. */
async function readThrough(button, field, words) {
  const seen = new Set(), before = await sent();
  const look = async () => { for (const w of words) if (await field.isVisible() && await inSight(field, w)) seen.add(w); };
  await look();
  for (let i = 0; i < 80 && /Check the text/.test(await label(button)); i++) {
    await button.click();
    await wait(850);
    await look();
  }
  assert.equal(await sent(), before, 'a press sent while the text was being read');
  assert.doesNotMatch(await label(button), /Check the text/, 'never counted as read');
  assert.deepEqual([...seen].sort(), [...words].sort(), 'counted as read without these on screen');
}
const long = (name, n = 220) => Array.from({ length: n }, (_, i) => `${name} line ${i + 1}: keep the tide table by the pier.`).join('\n') + `\n${name}-BOTTOM-MARKER`;
const middle = name => `${name} line 110:`;

try {
  await page.evaluate(async ([id, file, instructions]) => {
    const store = window.app.plugins.plugins[id].store, agents = window.team = store.agents;
    await store.setProvider('codex', { file });
    await window.app.vault.createFolder('Trips');
    await window.app.vault.create('Trips/Launch.md', '# Launch\n');
    const run = agents.run.bind(agents);
    window.sent = [];
    agents.run = plan => { const done = run(plan); if (done.ok) window.sent.push(plan.text); return done; };
    agents.turnOn(true);
    for (const [name, text] of [['Planner', ''], ['Reviewer', instructions], ['Writer', '']]) {
      const saved = agents.saveAgent({ name, job: 'Help', instructions: text, enabled: true, model: '', folders: [{ path: 'Trips', edit: false, create: false }] });
      if (!saved.ok) throw Error(saved.message);
    }
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs'), long('RULE')]);
  await o.allowNotes();
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  await team.waitFor();
  await page.evaluate(() => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = '300px'; });
  await wait(900);
  const pick = name => team.locator('[data-action="to"]', { hasText: name }).click();
  const task = () => team.locator('[data-field="task"]:visible'), run = team.locator('.crosscheck-composer-box [data-run]:visible');
  const exact = team.locator('.crosscheck-composer-box .crosscheck-exact-text:visible');

  // A task for an agent with long saved instructions: the same rule as a handoff.
  answer({ reply: long('REPLY'), operations: [] });
  await pick('Planner');
  await task().fill('Plan Saturday.');
  await wait(900);
  await run.click();
  await wait(900);
  await readThrough(run, exact, ['Plan Saturday.']);
  answer({ reply: long('REPLY'), operations: [] });
  await run.click();
  await page.waitForFunction(() => window.sent.length === 1);
  await settled();
  await wait(1500);

  answer({ reply: 'Looks fine.', operations: [] });
  await pick('Reviewer');
  await task().fill('Check Saturday.');
  await wait(900);
  await run.dblclick();
  await wait(1200);
  assert.equal(await sent(), 1, 'a double click ran unread text');
  await jump(exact);
  await wait(600);
  assert.equal(await label(run), 'Check the text', 'a jump to the bottom counted');
  await run.click();
  await wait(1200);
  assert.equal(await sent(), 1, 'ran with the middle never shown');
  // What the jump did show counts: the end of the text.
  await readThrough(run, exact, [middle('RULE'), 'RULE-BOTTOM-MARKER']);
  // Changed words start over.
  await task().fill('Check Sunday.');
  await wait(900);
  assert.equal(await label(run), 'Check the text', 'a changed text stayed read');
  await task().fill('');
  await wait(900);

  // Smaller letters put other words on each line: what was read in large ones gives the new lines no credit.
  await page.evaluate(() => {
    const agents = window.team, a = agents.get().agents.find(a => a.name === 'Writer');
    const saved = agents.saveAgent({ ...a, instructions: Array.from({ length: 75 }, (_, i) => `LINE${i + 1} Sailing toward the island with the afternoon breeze.`).join('\n') }, a.id);
    if (!saved.ok) throw Error(saved.message);
  });
  // As a theme or the font setting would: the preview keeps its width and only the letters change.
  const size = px => page.evaluate(px => document.body.style.setProperty('--font-ui-smaller', px + 'px'), px);
  await size(20);
  await pick('Writer');
  await task().fill('Check the lines.');
  await wait(900);
  await run.click();
  await wait(900);
  for (let i = 0; i < 80 && !await inSight(exact, 'LINE43 '); i++) { await run.click(); await wait(850); }
  assert.ok(await inSight(exact, 'LINE43 '));
  assert.equal(await label(run), 'Check the text');
  assert.equal(await inSight(exact, 'LINE55 '), false);
  const width = await exact.evaluate(el => el.getBoundingClientRect().width);
  await size(10);
  await wait(900);
  assert.equal(await exact.evaluate(el => el.getBoundingClientRect().width), width, 'only the letters were to change');
  assert.equal(parseFloat(await exact.evaluate(el => getComputedStyle(el).fontSize)), 10);
  assert.equal(await inSight(exact, 'LINE55 '), false, 'the marker has to be one that was never shown');
  console.log('Preview', width, 'px; after the smaller font:', await label(run));
  assert.equal(await label(run), 'Check the text', 'lines read in large letters counted for other words in small ones');
  await run.click();
  await wait(1200);
  assert.equal(await sent(), 1, 'ran with lines never shown');
  await readThrough(run, exact, ['LINE55 ']);
  await page.evaluate(() => document.body.style.removeProperty('--font-ui-smaller'));
  await task().fill('');
  await wait(900);

  // A handoff: long instructions of the one who gets it, a long reply, and a question.
  const turn = team.locator('.crosscheck-turn', { hasText: 'Plan Saturday.' }).first();
  const card = team.locator('.crosscheck-handoff'), send = card.locator('[data-send]'), text = card.locator('.crosscheck-handoff-text');
  const make = async (to, question, preview = true) => {
    await turn.locator('[data-action="hand-off"]').click();
    await turn.locator('[data-action="handoff-to"]', { hasText: to }).click();
    await turn.locator('[data-field="handoff-question"]').fill(question);
    await wait(900);
    if (preview) await turn.locator('[data-action="preview-handoff"]').click();
    else await turn.locator('[data-action="hand-off"]').click();
    await wait(1200);
  };
  await make('Reviewer', 'Question one?');
  assert.equal(await label(send), 'Check the text');
  // Opened and closed at once: nothing was read.
  await card.locator('.crosscheck-everything > summary').evaluate(el => { el.click(); el.click(); });
  await wait(900);
  assert.equal(await label(send), 'Check the text', 'a quick open and close counted');
  await send.click();
  await wait(1200);
  assert.equal(await sent(), 1, 'sent after a quick open and close');
  await jump(text);
  await wait(600);
  assert.equal(await label(send), 'Check the text', 'a jump to the bottom of a handoff counted');
  await send.dblclick();
  await wait(1200);
  assert.equal(await sent(), 1, 'sent with the middle never shown');
  await readThrough(send, text, [middle('RULE'), 'RULE-BOTTOM-MARKER', middle('REPLY')]);
  await page.screenshot({ clip: await page.locator('.crosscheck-desk').boundingBox(), path: path.join(root, 'artifacts', 'team-read-narrow-dark.png') });

  // A new question for the same agent, typed and put away, stays when the approved one is sent.
  await make('Reviewer', 'Question two?', false);
  await send.scrollIntoViewIfNeeded();
  await wait(900);
  await send.click();
  await page.waitForFunction(() => window.sent.length === 2);
  assert.match(await page.evaluate(() => window.sent[1]), /Question one\?/);
  await settled();
  await wait(1500);
  await turn.locator('[data-action="hand-off"]').click();
  await turn.locator('[data-action="handoff-to"]', { hasText: 'Reviewer' }).click();
  assert.equal(await turn.locator('[data-field="handoff-question"]').inputValue(), 'Question two?', 'the new question was lost');
  await wait(900);
  await turn.locator('[data-action="hand-off"]').click();

  // To an agent without instructions: the long reply alone, read with the keyboard.
  await make('Writer', '');
  await send.click();
  await wait(1200);
  await text.focus();
  await page.keyboard.press('End');
  await wait(1200);
  assert.equal(await label(send), 'Check the text', 'the End key counted what it passed');
  await page.keyboard.press('Home');
  await wait(900);
  for (let i = 0; i < 150 && /Check the text/.test(await label(send)); i++) { await page.keyboard.press('PageDown'); await wait(250); }
  assert.match(await label(send), /Send to Writer/, 'reading with the keyboard did not count');
  assert.equal(await sent(), 2);
  // A send of what was typed forgets it.
  await send.click();
  await page.waitForFunction(() => window.sent.length === 3);
  await settled();
  await wait(1500);

  // A button can turn into Run or Send while it is pressed, as the rest of the text passes by. That press does
  // nothing, however late it is let go. Neither does one made the moment after, when the words had just changed.
  // Only the box with the text moves, so the button stays under the pointer.
  const readAlone = field => field.evaluate(async el => {
    for (let y = 0; y <= el.scrollHeight; y += 40) { el.scrollTop = y; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }
  });
  const hits = (button, x, y) => button.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [x, y]);
  const PRESSES = [['mouse', 100], ['mouse', 1500], ['Space', 100], ['Space', 1500], ['click', 0], ['Enter', 0]];
  async function turnsWhilePressed(what, unread, button, field) {
    for (const [how, held] of PRESSES) {
      const name = `${what}: ${how}, let go after ${held} ms`, before = await sent();
      await unread(name);
      await field.evaluate(el => { el.scrollTop = 0; });
      await button.scrollIntoViewIfNeeded();
      await wait(900);
      assert.equal(await label(button), 'Check the text', name);
      await page.evaluate(() => { for (const n of document.querySelectorAll('.notice')) n.remove(); });
      const at = await button.boundingBox(), x = at.x + at.width / 2, y = at.y + at.height / 2;
      assert.ok(await hits(button, x, y), name);
      if (how === 'mouse') { await page.mouse.move(x, y); await page.mouse.down(); }
      if (how === 'Space' || how === 'Enter') await button.focus();
      if (how === 'Space') await page.keyboard.down(' ');
      await readAlone(field);
      await wait(held);
      assert.match(await label(button), /^(Run|Send to) /, name + ': all of it passed by');
      assert.ok(await hits(button, x, y), name + ': the button stayed where it was pressed');
      if (how === 'mouse') await page.mouse.up();
      if (how === 'Space') await page.keyboard.up(' ');
      if (how === 'click') await page.mouse.click(x, y);
      if (how === 'Enter') await page.keyboard.press('Enter');
      await wait(900);
      assert.equal(await sent(), before, name + ': it sent');
      await page.locator('.notice', { hasText: 'That press did nothing' }).first().waitFor({ timeout: 2000 });
      // It also stays beside the button, for a task and for a handoff.
      await page.locator('.crosscheck-error:visible', { hasText: 'because this had only just changed' }).first().waitFor({ timeout: 2000 });
      console.log(name, '- nothing sent');
    }
  }
  // A double click on a text that fits shows it and turns the button into Run. Its second click never runs it.
  const settledBefore = await sent();
  await pick('Planner');
  await task().fill('Plan Monday.');
  await wait(900);
  for (const gap of [0, 90, 250]) {
    await task().fill('Plan Monday, ' + gap + '.');
    await wait(900);
    await run.dblclick({ delay: gap });
    await wait(900);
    assert.equal(await sent(), settledBefore, 'a double click ran it, ' + gap + ' ms between');
  }
  await task().fill('');
  await wait(900);
  await pick('Reviewer');
  await turnsWhilePressed('A task', async name => {
    await task().fill(name);
    await wait(900);
    await run.click();
    await wait(900);
  }, run, exact);
  await task().fill('');
  await wait(900);
  await turnsWhilePressed('A handoff', async name => {
    if (await card.count()) { await card.locator('[data-action="cancel-handoff"]').click(); await wait(900); }
    await make('Reviewer', name);
    await send.click();
    await wait(900);
  }, send, text);
  assert.deepEqual(o.errors, []);
  console.log('Passed: every private line on screen before a send');
} finally {
  await o.close(); rmSync(box, { recursive: true, force: true });
}

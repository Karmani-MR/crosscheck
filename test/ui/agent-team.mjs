// The team page: feed, composer with @, handoffs that wait for one press, Stop on the right agent. A stand-in only.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait, readThrough } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-team-')), script = path.join(box, 'script.json'), log = path.join(box, 'asked.log');
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: box }, dark: theme === 'dark', size: '1440x1000' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible'), team = desk.locator('.crosscheck-team:visible');
const failures = [], check = (ok, message) => { if (!ok) failures.push(message); };
const runs = () => page.evaluate(() => window.team.get().runs);
const settled = () => page.waitForFunction(() => !window.team.get().runs.some(r => ['working', 'changing'].includes(r.state)));
const answer = value => writeFileSync(script, JSON.stringify(value));
const width = w => page.evaluate(w => { window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.containerEl.style.width = w ? w + 'px' : ''; }, w);
const bottom = () => desk.evaluate(el => { const s = el.querySelector('.crosscheck-team-scroll'); if (s?.clientHeight) s.scrollTop = s.scrollHeight; else el.scrollTop = el.scrollHeight; });
const overflow = () => desk.evaluate(el => [...el.querySelectorAll('*')].filter(e => e.checkVisibility() && e.clientWidth && e.scrollWidth > e.clientWidth + 3
  && !e.closest('.crosscheck-unseen, textarea, input, .crosscheck-live') && getComputedStyle(e).overflowX === 'visible' && getComputedStyle(e).display !== 'inline').map(e => e.className + ' ' + e.scrollWidth + '>' + e.clientWidth));
const shots = async (name, full = true) => {
  mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  for (const [size, w] of [['wide', 900], ['narrow', 300]]) {
    await width(w);
    await wait(250);
    await page.mouse.move(1, 1);
    if (full) await bottom();
    await wait(150);
    await page.screenshot({ clip: await page.locator('.crosscheck-desk').boundingBox(), path: path.join(root, 'artifacts', `team-${name}-${size}-${theme}.png`) });
    const slid = await desk.evaluate(el => { for (let e = el.parentElement; e; e = e.parentElement) if (e.scrollTop > 1) return e.className + ' ' + e.scrollTop; return ''; });
    check(!slid, `${name} ${w}: the view slid: ${slid}`);
    const outer = await desk.evaluate(el => [el, el.firstElementChild].map(e => [e.scrollTop, e.scrollHeight - e.clientHeight]).concat([...el.querySelectorAll('.crosscheck-team:not([style*=none]) > *')].map(e => [e.className, Math.round(e.getBoundingClientRect().y), e.offsetHeight])));
    if (full) check(outer[0][0] === 0 && outer[1][0] === 0, `${name} ${w}: the page itself scrolled ${JSON.stringify(outer)}`);
    check(!(await overflow()).length, `${name} ${w}: too wide ${await overflow()}`);
  }
  await width(900);
  await wait(900);
};

try {
  console.log('Obsidian', o.version, theme);
  await page.evaluate(async ([id, file]) => {
    const store = window.app.plugins.plugins[id].store, agents = window.team = store.agents, { vault } = window.app;
    await store.setProvider('codex', { file });
    await vault.createFolder('Trips');
    await vault.create('Trips/Launch.md', '# Launch\nKayaks at the pier.\nOld tide table.\n');
    await vault.create('Trips/Packing list.md', 'Bring a hat.\n');
    await vault.create('Trips/Radio.md', 'Channel 16 at the pier.\n');

    // Counts what really starts, without changing it.
    const run = agents.run.bind(agents);
    window.approved = [];
    agents.run = plan => {
      const item = agents.get().handoffs.find(h => h.plan === plan), done = run(plan);
      if (item && done.ok) window.approved.push(item.toAgent);
      return done;
    };

    agents.turnOn(true);
    for (const [name, job, edit] of [['Trip planner', 'Plan the kayak trips', true], ['Reviewer', 'Check plans for mistakes', false], ['Writer', 'Turn plans into notes', true]]) {
      const saved = agents.saveAgent({ name, job, instructions: '', enabled: true, model: '', folders: [{ path: 'Trips', edit, create: edit }] });
      if (!saved.ok) throw Error(saved.message);
    }
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  await team.waitFor();
  await width(900);
  await wait(800);
  await shots('empty');

  const box1 = () => team.locator('[data-field="task"]:visible');
  const run = team.locator('.crosscheck-composer-box [data-action="run"]:visible');
  // Type, attach, check the text, send: nothing goes before the second press.
  const send = async (text, note) => {
    await box1().fill(text);
    if (note) {
      await team.locator('[data-action="add-notes"]:visible').click();
      for (const path of [note].flat()) await team.locator(`[data-note="${path}"]:visible`).click();
      await team.locator('[data-action="add-notes"]:visible').click();
    }
    await wait(900);
    await run.click();
    await wait(900);
    await readThrough(run);
    await run.click();
  };

  answer({ reply: 'I moved the launch to 9:00 and added the tide. The packing list should get a life jacket check.', operations: [
    { kind: 'append', file: 'Launch.md', text: 'High tide at 9.' },
    { kind: 'delete', file: 'Packing list.md' }] });
  await send('Plan Saturday’s trip around the tide.', ['Trips/Launch.md', 'Trips/Packing list.md']);
  await page.waitForFunction(() => window.team.get().runs.length === 1);
  await settled();
  await wait(1200);
  check(await team.isVisible(), 'sending from the team page left it');
  check(await box1().inputValue() === '', 'the sent words stayed in the box');
  await shots('reply');

  // @ picks the agent and keeps the words.
  await box1().fill('');
  await box1().pressSequentially('@Rev');
  await team.locator('[data-action="mention"]').first().waitFor();
  await box1().pressSequentially('iewer Is nine too early?');
  await wait(300);
  check(await team.locator('[data-action="to"][aria-pressed="true"]').innerText().then(t => /Reviewer/.test(t)), '@Reviewer did not pick Reviewer');
  check(await box1().inputValue() === 'Is nine too early?', 'words after @Name: ' + await box1().inputValue());
  // Words stay through a look at another page.
  await team.locator('.crosscheck-roster [data-action="prepare"]').first().click();
  await desk.locator('.crosscheck-agent-thread:visible').waitFor();
  await desk.locator('[data-action="back"]:visible').click();
  check(await box1().inputValue() === 'Is nine too early?', 'typed words were lost on the way back');
  await box1().fill('');

  // Picking from the @ list clears only the "@part". The picked agent's own unsent words stay.
  const pick = name => team.locator('[data-action="to"]', { hasText: name }).click();
  // Written in Writer's own thread, so the box on the team page is another agent's and is empty.
  await team.locator('.crosscheck-roster .crosscheck-person', { hasText: 'Writer' }).locator('[data-action="prepare"]').click();
  await desk.locator('.crosscheck-agent-thread:visible [data-field="task"]').fill('Writer draft.');
  await desk.locator('[data-action="back"]:visible').click();
  await pick('Trip planner');
  assert.equal(await box1().inputValue(), '');
  await box1().pressSequentially('@Wri');
  await team.locator('[data-action="mention"]').click();
  assert.equal(await box1().inputValue(), 'Writer draft.', 'picking from the @ list erased the draft');
  // A chip would carry Writer's words over, so the box the "@part" was typed in is read in that agent's thread.
  const own = async name => {
    await team.locator('.crosscheck-roster .crosscheck-person', { hasText: name }).locator('[data-action="prepare"]').click();
    const words = await desk.locator('.crosscheck-agent-thread:visible [data-field="task"]').inputValue();
    await desk.locator('[data-action="back"]:visible').click();
    return words;
  };
  assert.equal(await own('Trip planner'), '', 'the @part stayed in the box it was typed in');
  // "@Name " with nothing after it, when that agent has words: nothing stays behind.
  await team.locator('.crosscheck-roster .crosscheck-person', { hasText: 'Reviewer' }).locator('[data-action="prepare"]').click();
  await desk.locator('.crosscheck-agent-thread:visible [data-field="task"]').fill('Reviewer draft.');
  await desk.locator('[data-action="back"]:visible').click();
  await pick('Writer');
  await box1().fill('');
  await pick('Trip planner');
  await box1().pressSequentially('@Reviewer ');
  assert.equal(await box1().inputValue(), 'Reviewer draft.');
  assert.equal(await own('Trip planner'), '', '"@Reviewer " stayed behind');
  await box1().fill('');
  await pick('Trip planner');

  // A handoff: chosen under the reply, shown whole, sent by one press.
  const handOff = async (to, question) => {
    const turn = team.locator('.crosscheck-turn', { hasText: 'Plan Saturday' }).first();
    await turn.locator('[data-action="hand-off"]').click();
    await turn.locator('[data-action="handoff-to"]', { hasText: to }).click();
    if (question) await turn.locator('[data-field="handoff-question"]').fill(question);
    await wait(900);
    await turn.locator('[data-action="preview-handoff"]').click();
    await wait(1000);
  };
  await handOff('Reviewer', 'Is this safe for beginners?');
  await handOff('Writer', '');
  const cards = team.locator('.crosscheck-handoff');
  assert.equal(await cards.count(), 2);
  assert.equal(await page.evaluate(() => window.approved.length), 0);
  for (const [i, item] of (await page.evaluate(() => window.team.get().handoffs.map(h => h.plan.text))).reverse().entries())
    check(await cards.nth(i).locator('.crosscheck-handoff-text').evaluate(e => e.textContent) === item, 'the card does not hold the exact text ' + i);
  check(await cards.first().locator('.crosscheck-passed').isVisible(), 'the passed-on message is not in sight');
  await cards.first().locator('.crosscheck-everything > summary').click();
  await wait(900);
  await shots('everything', false);
  await cards.first().locator('.crosscheck-everything > summary').click();
  await wait(900);
  await shots('handoff');

  // One press with "Show everything sent" never opened only opens it. A double click sends nothing either.
  const sendButton = card => card.locator('[data-action="send-handoff"]');
  const everything = card => card.locator('.crosscheck-everything').evaluate(e => e.open);
  assert.equal(await everything(cards.nth(1)), false);
  assert.equal((await sendButton(cards.nth(1)).innerText()).trim(), 'Check the text');
  await sendButton(cards.nth(1)).click();
  await wait(1200);
  assert.equal(await page.evaluate(() => window.approved.length), 0, 'one press sent a text that was never opened');
  assert.equal(await everything(cards.nth(1)), true);
  await readThrough(sendButton(cards.nth(1)));
  assert.equal(await page.evaluate(() => window.approved.length), 0, 'reading on sent the text');
  assert.match(await sendButton(cards.nth(1)).innerText(), /Send to Writer/);
  await shots('checked', false);
  await readThrough(sendButton(cards.first()));
  assert.match(await sendButton(cards.first()).innerText(), /Send to Reviewer/);
  // The second press sends; a double click sends one handoff, and the card that moves up is not sent by it.
  answer({ reply: 'Nine is fine if everyone checks a life jacket first.', delayMs: 4000, operations: [] });
  await sendButton(cards.first()).dblclick();
  await wait(1500);
  assert.deepEqual(await page.evaluate(() => window.approved), ['Reviewer'], 'a double click sent more than the one handoff');
  assert.equal(await cards.count(), 1);
  await wait(500);
  // Two more at work, so there are three; Stop must stop the one it stands for.
  answer({ reply: 'Draft ready.', delayMs: 60000, operations: [] });
  await team.locator('[data-action="to"]', { hasText: 'Writer' }).click();
  await send('Write the handout for Saturday.');
  await team.locator('[data-action="to"]', { hasText: 'Trip planner' }).click();
  await send('List what to pack.');
  await page.waitForFunction(() => window.team.get().runs.filter(r => r.state === 'working').length >= 2);
  await wait(1200);
  await shots('working');
  const writer = team.locator('.crosscheck-roster .crosscheck-person', { hasText: 'Writer' }).locator('[data-action="stop-agent"]');
  await writer.click();
  await page.waitForFunction(() => window.team.get().runs.some(r => r.agent === 'Writer' && r.state === 'stopped'));
  const state = await runs();
  check(state.find(r => r.agent === 'Trip planner').state === 'working', 'Stop for Writer stopped another agent');
  for (const r of state.filter(r => r.state === 'working')) await page.evaluate(id => window.team.stop(id), r.id);
  await settled();
  await wait(1500);
  await shots('after');

  // Stopping an agent takes its waiting handoffs with it.
  check(await cards.count() === 0, 'a handoff to a stopped agent still waits');

  // A handoff with a note: the note is in sight, a change makes the text stale, and renewing never sends.
  const sent = () => page.evaluate(() => window.approved.length);
  const reviewed = team.locator('.crosscheck-turn', { hasText: 'Nine is fine' });
  await reviewed.locator('[data-action="hand-off"]').click();
  await reviewed.locator('[data-action="handoff-to"]', { hasText: 'Writer' }).click();
  await reviewed.locator('.crosscheck-handoff-notes > summary').click();
  await reviewed.locator('.crosscheck-tick', { hasText: 'Trips/Radio.md' }).locator('input').check();
  await wait(900);
  await reviewed.locator('[data-action="preview-handoff"]').click();
  await wait(1200);
  check(await cards.locator('.crosscheck-passed-text').innerText().then(t => /Channel 16/.test(t)), 'the note that goes along is not shown');
  await shots('note');
  await page.evaluate(() => window.app.vault.adapter.append('Trips/Radio.md', 'Then channel 72 on the old pier.\n'));
  await wait(1500);
  answer({ reply: 'Handout written.', operations: [] });
  const before = await sent();
  // The card says so before any press, and its Send button is gone.
  check(await cards.locator('[data-action="send-handoff"]').isHidden(), 'a stale text can still be sent');
  check(await cards.locator('.crosscheck-error').innerText().then(t => t.length > 10), 'no reason was given for not sending');
  await shots('stale');
  await cards.locator('[data-action="renew-handoff"]').dblclick();
  await wait(1200);
  check(await sent() === before, 'renewing the text sent it');
  check(await cards.locator('.crosscheck-passed-text').innerText().then(t => /old pier/.test(t)), 'the new text does not show the changed note');
  // Don't send takes it away, and a second click on the same spot sends nothing.
  await handOff('Reviewer', '');
  assert.equal(await cards.count(), 2);
  await cards.first().locator('[data-action="cancel-handoff"]').dblclick();
  await wait(1200);
  assert.equal(await cards.count(), 1);
  check(await sent() === before, 'a click after Don’t send sent something');
  // Enter goes to a button that can be pressed: focused, and not held for reading. Says what it found each time.
  const enter = async label => {
    const button = await sendButton(cards).elementHandle();
    await button.focus();
    await page.waitForFunction(el => document.activeElement === el && !el.disabled && el.getAttribute('aria-disabled') !== 'true', button);
    console.log(label, JSON.stringify(await button.evaluate(el => ({ held: el.getAttribute('aria-disabled'), focused: document.activeElement === el, label: el.innerText }))));
    await page.keyboard.press('Enter');
  };
  await enter('First Enter');
  await wait(1200);
  assert.equal(await sent(), before, 'one key press sent a text that was never opened');
  await readThrough(sendButton(cards));
  assert.match(await sendButton(cards).innerText(), /^Send to /, 'the whole text has been on screen');
  assert.equal(await sent(), before, 'reading it sent something');
  await enter('Second Enter');
  await page.waitForFunction(n => window.approved.length === n + 1, before);
  await settled();
  await wait(1500);

  // Don't send keeps the typed question for the next try.
  await handOff('Reviewer', 'Keep this question?');
  await cards.locator('[data-action="cancel-handoff"]').click();
  await wait(1200);
  const source = team.locator('.crosscheck-turn', { hasText: 'Plan Saturday' }).first();
  await source.locator('[data-action="hand-off"]').click();
  await source.locator('[data-action="handoff-to"]', { hasText: 'Reviewer' }).click();
  assert.equal(await source.locator('[data-field="handoff-question"]').inputValue(), 'Keep this question?');
  // A form that is hidden because nobody can take the reply is closed, not just out of sight.
  await wait(900);
  await page.evaluate(() => {
    const view = window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view, get = window.team.get, data = window.team.get();
    window.team.get = () => ({ ...data, agents: data.agents.map(a => a.name === 'Trip planner' ? a : { ...a, enabled: false }) });
    view.draw();
    window.team.get = get;
  });
  await wait(900);
  await page.evaluate(() => window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.draw());
  await wait(900);
  assert.equal(await source.locator('[data-action="hand-off"]').getAttribute('aria-expanded'), 'false');

  // A handed run whose passed reply can't be read has an empty task: no empty bubble, and the two agents still show.
  await wait(900);
  const blank = await page.evaluate(() => {
    const view = window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view, get = window.team.get, data = window.team.get();
    const id = data.runs.find(r => r.handoff).id;
    window.team.get = () => ({ ...data, runs: data.runs.map(r => r.id === id ? { ...r, task: '' } : r) });
    view.draw();
    window.team.get = get;
    const turn = [...view.containerEl.querySelectorAll(`.crosscheck-turn[data-turn="${id}"]`)].find(e => e.checkVisibility());
    return { bubble: turn.querySelector('.crosscheck-asked .crosscheck-bubble').checkVisibility(), who: turn.querySelector('.crosscheck-asked-by').innerText };
  });
  assert.equal(blank.bubble, false, 'an empty "you asked" bubble');
  assert.match(blank.who, /Trip planner[\s\S]*Reviewer|Reviewer[\s\S]*Writer|Trip planner[\s\S]*Writer/);

  // A reply too long to keep whole: the card itself says it is cut.
  answer({ reply: 'Long words. '.repeat(2000), operations: [] });
  await pick('Reviewer');
  await send('Say a lot.');
  await page.waitForFunction(() => window.team.get().runs[0].task === 'Say a lot.');
  await settled();
  await wait(1500);
  const long = team.locator('.crosscheck-turn', { hasText: 'Say a lot.' }).last();
  await long.locator('[data-action="hand-off"]').click();
  await long.locator('[data-action="handoff-to"]', { hasText: 'Writer' }).click();
  await wait(900);
  await long.locator('[data-action="preview-handoff"]').click();
  await wait(1200);
  assert.match(await cards.locator('.crosscheck-cut').innerText(), /Only the first 20,000 of 23,999 characters go to Writer/);
  const unsent = await sent();
  await sendButton(cards).dblclick();
  await wait(1200);
  assert.equal(await sent(), unsent, 'a double click opened and sent');
  assert.equal(await everything(cards), true);
  await cards.locator('[data-action="cancel-handoff"]').click();
  await wait(1200);

  // The held change: Review, then one press approves that one change.
  await team.locator('[data-action="waiting"]').click();
  await wait(900);
  await team.locator('[data-action="review"]:visible').first().click();
  await wait(1100);
  await shots('review', false);
  await team.locator('[data-action="hand-off"]:visible').last().click();
  await wait(300);
  await shots('form', false);

  await team.locator('.crosscheck-roster [data-action="prepare"]').first().click();
  await desk.locator('.crosscheck-agent-thread:visible').waitFor();
  await wait(900);
  await shots('thread', false);
  assert.deepEqual(o.errors, []);
  assert.deepEqual(failures, []);
  console.log('Passed: feed, @, one-press handoff, Stop, widths');
} finally {
  if (failures.length) console.log(failures);
  await o.close(); rmSync(box, { recursive: true, force: true });
}

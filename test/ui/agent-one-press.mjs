// Run sends on one press unless "Let me review the text before each send" is on. Handoffs are one press either way. A stand-in only.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-one-press-')), script = path.join(box, 'script.json');
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, XDG_STATE_HOME: box }, dark: theme === 'dark', size: '1440x1000' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible'), team = desk.locator('.crosscheck-team:visible');
const answer = value => writeFileSync(script, JSON.stringify(value));
const count = () => page.evaluate(() => window.one.get().runs.length);
const settled = n => page.waitForFunction(n => window.one.get().runs.length === n && !window.one.get().runs.some(r => ['working', 'changing'].includes(r.state)), n);
const setting = review => page.evaluate(([id, review]) => window.app.plugins.plugins[id].store.setSettings({ review }), [manifest.id, review]);
const task = () => team.locator('[data-field="task"]:visible');
const run = () => team.locator('.crosscheck-composer-box [data-run]:visible');
const shot = async name => {
  mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  await page.mouse.move(1, 1);
  await page.screenshot({ clip: await page.locator('.crosscheck-desk').boundingBox(), path: path.join(root, 'artifacts', `one-press-${name}-${theme}.png`) });
};
const fresh = async text => { await task().fill(text); await wait(900); };

try {
  console.log('Obsidian', o.version, theme);
  await page.evaluate(async ([id, file]) => {
    const store = window.app.plugins.plugins[id].store, agents = window.one = store.agents, { vault } = window.app;
    await store.setProvider('codex', { file });
    await vault.create('About Me.md', 'I guide kayak trips.\n');
    await vault.createFolder('Trips');
    await vault.create('Trips/Long.md', Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of the tide table.`).join('\n'));
    agents.turnOn(true);
    for (const name of ['Trip planner', 'Reviewer']) {
      const saved = agents.saveAgent({ name, job: 'Plan the trips', instructions: '', enabled: true, model: '', folders: [{ path: '.', whole: true, edit: false, create: false }] });
      if (!saved.ok) throw Error(saved.message);
    }
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();
  await setting(false);
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  await team.waitFor();
  await wait(800);

  // A note at the top of the vault keeps its whole name, in the list and on its chip.
  await team.locator('[data-action="add-notes"]:visible').click();
  const about = team.locator('[data-note="About Me.md"]:visible');
  assert.equal((await about.innerText()).trim(), 'About Me');
  await about.click();
  assert.equal((await team.locator('[data-chosen="About Me.md"] .crosscheck-path:visible').innerText()).trim(), 'About Me');
  await team.locator('[data-action="add-notes"]:visible').click();

  // One press sends, and a double click sends once. The text is there for who asks.
  answer({ reply: 'The trip starts at nine.', operations: [] });
  await fresh('When does the trip start?');
  assert.equal((await run().innerText()).trim(), 'Run Trip planner');
  assert.equal(await team.getByText('Check the exact text').filter({ visible: true }).count(), 0);
  await shot('ready');
  await run().dblclick();
  await settled(1);
  await wait(1500);
  assert.equal(await count(), 1, 'a double click ran twice');
  const sent = team.locator('.crosscheck-turn details', { hasText: 'See exactly what was sent' });
  await sent.locator('summary').click();
  const text = await sent.locator('.crosscheck-handoff-text').innerText();
  assert.ok(text.includes('When does the trip start?') && text.includes('I guide kayak trips.'), text);
  await shot('sent');
  await sent.locator('summary').click();

  // A follow-up in the agent's own thread: one press too.
  await team.locator('.crosscheck-roster [data-action="prepare"]').first().click();
  const thread = desk.locator('.crosscheck-agent-thread:visible');
  await thread.locator('[data-field="task"]').fill('And when does it end?');
  await wait(900);
  await thread.locator('[data-run]:visible').click();
  await settled(2);
  await desk.locator('[data-action="back"]:visible').click();
  await wait(900);

  // A handoff: one press on Send, nothing to read first.
  const turn = team.locator('.crosscheck-turn', { hasText: 'When does the trip start?' }).first();
  await turn.locator('[data-action="hand-off"]').click();
  await turn.locator('[data-action="preview-handoff"]').click();
  const card = team.locator('.crosscheck-handoff:visible');
  await card.waitFor();
  await wait(900);
  assert.equal((await card.locator('[data-send]').innerText()).trim(), 'Send to Reviewer');
  assert.equal(await count(), 2);
  await card.locator('[data-send]').click();
  await settled(3);

  // A run that fails is not counted as finished.
  answer({ mode: 'failing' });
  await page.evaluate(async () => { for (const r of window.one.get().runs) window.one.keepOut(r.id, true); });
  await fresh('Try once more.');
  await run().click();
  await settled(4);
  await wait(1500);
  const tally = await team.locator('.crosscheck-tally').innerText();
  assert.match(tally, /1 failed/);
  assert.match(tally, /3 finished/);
  await shot('failed');

  // With review on: nothing goes until all of it was on screen, and normal scrolling counts.
  answer({ reply: 'Read.', operations: [] });
  await setting(true);
  await task().fill('Read the tide table.');
  await team.locator('[data-action="add-notes"]:visible').click();
  await team.locator('[data-note="Trips/Long.md"]:visible').click();
  await team.locator('[data-action="add-notes"]:visible').click();
  await wait(900);
  assert.equal((await run().innerText()).trim(), 'Check the text');
  assert.ok(await run().isEnabled());
  await run().click();
  await wait(900);
  assert.equal(await count(), 4, 'the first press ran');
  const exact = team.locator('.crosscheck-exact-text:visible');
  assert.ok((await exact.boundingBox()).height >= 200, 'the box is too small to read in');
  await shot('review');
  await team.getByText(/\d+ lines? not shown yet/).filter({ visible: true }).waitFor();
  await shot('review');
  await exact.hover();
  for (let i = 0; i < 80 && /Check the text/.test(await run().innerText()); i++) { await page.mouse.wheel(0, 100); await wait(60); }
  assert.equal((await run().innerText()).trim(), 'Run Trip planner', 'scrolling to the end did not count');
  await wait(900);
  await run().click();
  await settled(5);

  // Codex not allowed notes: say so, not that there are none.
  await setting(false);
  await page.evaluate(id => { window.app.plugins.plugins[id].store.notes.allow('codex', false); }, manifest.id);
  await wait(1700);
  await team.locator('[data-action="add-notes"]:visible').click();
  await team.getByText('Codex isn’t allowed notes. Allow it in Settings, under Notes for AIs.').filter({ visible: true }).waitFor();
  await shot('not-allowed');
  await team.locator('[data-action="add-notes"]:visible').click();

  // Warning sweep. A warning covers the one pending send: the same words, typed again, warn again.
  await page.evaluate(id => { window.app.plugins.plugins[id].store.notes.allow('codex', true); }, manifest.id);
  await wait(1700);
  const WORDS = ['The password: Hunter2!kayak9', 'Plan the\u200b launch.'];
  /** One press changes nothing and says why; the next one goes. */
  const warnsThenGoes = async (button, said, what) => {
    const before = await count();
    await button.dblclick();
    await wait(900);
    assert.equal(await count(), before, what + ': went before the sentence could be read');
    await said.filter({ visible: true }).waitFor();
    const covering = await said.filter({ visible: true }).evaluate(el => {
      const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.left + 5, r.top + r.height / 2);
      return el.contains(at) ? '' : `${at?.className} at ${r.top}..${r.bottom} of ${innerHeight}`;
    });
    if (covering) await shot('covered');
    assert.equal(covering, '', what + ': the sentence is covered');
    await button.click();
    await settled(before + 1);
    await wait(1500);
    console.log(what, '- warned, then went');
  };
  for (const text of WORDS) for (const round of [1, 2]) {
    await fresh(text);
    if (round === 2) {
      const details = team.locator('.crosscheck-composer-box [data-action="details"]:visible');
      if (await details.getAttribute('aria-expanded') !== 'true') await details.click();
      await team.locator('.crosscheck-composer-box').getByRole('button', { name: 'Leave all out for this task' }).click();
      await wait(900);
    }
    await warnsThenGoes(run(), team.locator('.crosscheck-composer-box .crosscheck-error').filter({ hasText: 'Nothing was run yet.' }), `Team box, ${JSON.stringify(text)}, round ${round}`);
    // The box is empty now and Run is gone. A press that still reaches it must not read as if the run had not started.
    assert.equal(await run().count(), 0, 'Run stays after the box emptied');
    await team.locator('.crosscheck-composer-box [data-run]').first().dispatchEvent('crosscheck-held');
    assert.doesNotMatch(await team.locator('.crosscheck-composer-box').first().textContent(), /had only just changed/);
  }
  await shot('stopped');

  // The same for a follow-up in the agent's own thread.
  await team.locator('.crosscheck-roster [data-action="prepare"]').first().click();
  // Typing takes the confirmation back, also when the words end up as they were before the text is made again.
  // With an agent that only reads, the same words make the very same text, so nothing else takes it back.
  {
    await desk.locator('[data-action="back"]:visible').click();
    await wait(900);
    await team.locator('.crosscheck-roster [data-action="prepare"]').nth(1).click();
    assert.match(await thread.locator('h1').innerText(), /Reviewer/);
    const box = thread.locator('[data-field="task"]'), button = thread.locator('[data-run]:visible');
    const said = thread.locator('.crosscheck-error').filter({ hasText: 'Nothing was run yet.' }).filter({ visible: true });
    await box.fill(WORDS[1]);
    await wait(900);
    const before = await count();
    await button.click();
    await said.waitFor();
    await box.press('End');
    await box.press('x');
    await box.press('Backspace');
    await wait(900);
    await button.click();
    await wait(900);
    assert.equal(await count(), before, 'a confirmation given before typing still sent');
    await said.waitFor();
    await button.click();
    await settled(before + 1);
    await wait(1500);
    console.log('Typed and taken back - warned again, then went');
    await desk.locator('[data-action="back"]:visible').click();
    await wait(900);
    if (await thread.count()) { await desk.locator('[data-action="back"]:visible').click(); await wait(900); }
    await team.locator('.crosscheck-roster [data-action="prepare"]').first().click();
  }
  for (const text of WORDS) for (const round of [1, 2]) {
    await thread.locator('[data-field="task"]').fill(text);
    await wait(900);
    if (round === 2) { await thread.getByRole('button', { name: 'Leave all out for this task' }).click(); await wait(900); }
    await warnsThenGoes(thread.locator('[data-run]:visible'), thread.locator('.crosscheck-error').filter({ hasText: 'Nothing was run yet.' }), `Follow-up, ${JSON.stringify(text)}, round ${round}`);
    // A run opens its own page. Back to the thread for the next one.
    if (!await thread.count()) { await desk.locator('[data-action="back"]:visible').click(); await wait(900); }
    if (!await thread.count()) await team.locator('.crosscheck-roster [data-action="prepare"]').first().click();
  }
  await desk.locator('[data-action="back"]:visible').click();
  await wait(900);

  // And for a handoff: a password typed in its question, or a character that does not show.
  const make = async question => {
    // The newest reply of the trip planner: older ones were left out above.
    const id = await page.evaluate(() => window.one.get().runs.find(r => r.agent === 'Trip planner' && r.state === 'done').id);
    const source = team.locator(`.crosscheck-turn[data-turn="${id}"]`);
    await source.locator('[data-action="hand-off"]').click();
    await source.locator('[data-action="handoff-to"]', { hasText: 'Reviewer' }).click();
    await source.locator('[data-field="handoff-question"]').fill(question);
    await wait(900);
    await source.locator('[data-action="preview-handoff"]').click();
    await card.waitFor().catch(async e => { console.log(await source.innerText()); await shot('no-card'); throw e; });
    await wait(900);
  };
  for (const question of WORDS) for (const round of [1, 2]) {
    await make(question);
    assert.equal((await card.locator('[data-send]').innerText()).trim(), 'Send to Reviewer');
    await warnsThenGoes(card.locator('[data-send]'), card.locator('.crosscheck-error').filter({ hasText: 'Nothing was sent yet.' }), `Handoff, ${JSON.stringify(question)}, round ${round}`);
  }

  // With review on, a handoff is read first. Turning the setting changes the waiting card at once.
  const sends = await count();
  // Words in the next-task box keep the page as long as it is while a task is being written, so part of the handoff's text is off screen.
  await team.locator('[data-field="task"]').filter({ visible: true }).fill(WORDS[1]);
  await wait(900);
  await make('Is the tide table right?');
  await setting(true);
  await wait(900);
  assert.equal((await card.locator('[data-send]').innerText()).trim(), 'Check the text');
  await card.locator('[data-send]').click();
  await wait(1200);
  assert.equal(await count(), sends, 'a handoff went before its text was read');
  await card.getByText(/\d+ lines? not shown yet/).waitFor();
  await shot('handoff-review');
  await setting(false);
  await wait(900);
  assert.equal((await card.locator('[data-send]').innerText()).trim(), 'Send to Reviewer');

  assert.deepEqual(o.errors, []);
  console.log('ok');
} finally {
  await o.close();
  rmSync(box, { recursive: true, force: true });
}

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

  // As in chat, one press stops once for a likely password or characters that do not show.
  await page.evaluate(id => { window.app.plugins.plugins[id].store.notes.allow('codex', true); }, manifest.id);
  await wait(1700);
  for (const [i, text] of ['The password: Hunter2!kayak9', 'Plan the\u200b launch.'].entries()) {
    await fresh(text);
    await run().dblclick();
    await wait(900);
    assert.equal(await count(), 5 + i, 'it ran before the sentence could be read');
    await team.getByText(/Nothing was run yet\./).filter({ visible: true }).waitFor();
    const said = team.locator('.crosscheck-composer-box .crosscheck-error:visible');
    assert.ok(await said.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + 5, r.top + r.height / 2)); }), 'the sentence is covered');
    await shot('stopped');
    await run().click();
    await settled(6 + i);
    await wait(1500);
  }

  assert.deepEqual(o.errors, []);
  console.log('ok');
} finally {
  await o.close();
  rmSync(box, { recursive: true, force: true });
}

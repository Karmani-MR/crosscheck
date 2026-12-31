// The team page: feed, composer with @, handoffs that wait for one press, Stop on the right agent. A stand-in only.
// Until the engine of handoffs is in, this gives the screen its own stand-in for `handoff`, built on `prepare`.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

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

    // The stand-in for the engine: a prepared plan for the other agent, kept until it is run or cancelled.
    const handoffs = [], passed = new Map(), origin = { get: agents.get.bind(agents), run: agents.run.bind(agents) };
    let count = 0;
    window.handoffRuns = [];
    agents.get = () => { const v = origin.get(); return { ...v, handoffs: [...handoffs], runs: v.runs.map(r => { const h = passed.get(r.id); return { ...r, handoff: h ?? null, task: h?.task ?? r.task }; }) }; };
    agents.handoff = ({ from, to, question, notes = [] }) => {
      const v = origin.get(), source = v.runs.find(r => r.id === from), target = v.agents.find(a => a.id === to);
      const made = agents.prepare({ agent: to, task: question ? question + '\n\nReply of ' + source.agent + ':\n' + source.reply : source.reply, notes });
      if (!made.ok) return made;
      const item = { id: 'h' + ++count, madeAt: Date.now(), from, fromAgentId: source.agentId, fromAgent: source.agent, to, toAgent: target.name, question: question ?? '', step: 1, plan: made.value, problem: '' };
      const old = handoffs.findIndex(h => h.from === from && h.to === to);
      if (old >= 0) handoffs.splice(old, 1);
      handoffs.unshift(item);
      agents.changed?.();
      return { ok: true, value: item.id };
    };
    agents.cancelHandoff = hid => { const at = handoffs.findIndex(h => h.id === hid); if (at >= 0) handoffs.splice(at, 1); agents.changed?.(); };
    agents.run = plan => {
      const at = handoffs.findIndex(h => h.plan === plan), item = handoffs[at];
      if (item) window.handoffRuns.push(item.id);
      const done = origin.run(plan);
      if (done.ok && item) { passed.set(done.value, { run: item.from, agent: item.fromAgent, step: 1, task: item.question || origin.get().runs.find(r => r.id === item.from).reply }); handoffs.splice(at, 1); agents.changed?.(); }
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
  assert.equal(await page.evaluate(() => window.handoffRuns.length), 0);
  const exact = await page.evaluate(() => window.team.get().handoffs.at(-1).plan.text);
  check(await cards.first().locator('.crosscheck-handoff-text').evaluate(e => e.textContent) === exact, 'the card does not show the exact text');
  await shots('handoff');

  // A double click sends one handoff, and the card that moves up is not sent by it.
  answer({ reply: 'Nine is fine if everyone checks a life jacket first.', delayMs: 4000, operations: [] });
  await cards.first().locator('[data-action="send-handoff"]').dblclick();
  await wait(1500);
  assert.deepEqual(await page.evaluate(() => window.handoffRuns), ['h1']);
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

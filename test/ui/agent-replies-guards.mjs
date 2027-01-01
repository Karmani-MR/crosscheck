// Guard cases for reply screens: scrolled-away & cross-tab keepOut, failed keepOut save,
// replaced note behind an earlier message, lying cut-off reply, hostile replies, and tab-switch recheck.
// Run with: node test/ui/agent-replies-guards.mjs [light]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait, readThrough } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'agent-replies-guards-'));
const script = path.join(box, 'script.json'), log = path.join(box, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: box };
const o = await open({ env, dark: theme === 'dark', size: '1400x1100' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible');
const main = page.locator('.crosscheck-desk:visible :is(.crosscheck-desk-main, .crosscheck-team):visible');
const action = name => desk.locator((name === 'run' ? '[data-run]' : '[data-action="' + name + '"]') + ':visible').first();
const taskBox = main.locator('[data-field="task"]:visible');
const preview = main.locator('.crosscheck-exact-text');
const start = action('run');

const callsCount = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length : 0;
const lastPrompt = () => JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1)).prompt;
const runs = () => page.evaluate(id => window.app.plugins.plugins[id].store.agents.get().runs, manifest.id);
const sha = text => createHash('sha256').update(text).digest('hex');
const until = async (fn, label) => {
  for (let i = 0; i < 160; i++) {
    if (await fn()) return;
    await wait(50);
  }
  throw Error('Timed out: ' + label);
};

const runViaStore = async (task, notes, reply, operations, delayMs = 0) => {
  writeFileSync(script, JSON.stringify({ reply, operations, delayMs }));
  const res = await page.evaluate(([id, task, notes]) => {
    const agents = window.app.plugins.plugins[id].store.agents;
    const plan = agents.prepare({ agent: agents.get().agents[0].id, task, notes });
    return plan.ok ? agents.run(plan.value) : plan;
  }, [manifest.id, task, notes]);
  assert.ok(res.ok, res.message);
  await until(async () => {
    const r = (await runs()).find(x => x.id === res.value);
    return r && !['working', 'changing'].includes(r.state);
  }, 'run finish ' + task);
  return (await runs()).find(x => x.id === res.value);
};

const checkOutcomeFirst = async (runId, label) => {
  const row = main.locator('[data-turn="' + runId + '"]:visible');
  const order = await row.evaluate(el => {
    const reply = el.querySelector('.crosscheck-agent-reply');
    const result = el.querySelector('.crosscheck-outcome');
    const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    return {
      dom: before(result, reply),
      visual: result.getBoundingClientRect().top < reply.getBoundingClientRect().top,
      resultText: result.textContent,
      replyText: reply.textContent,
    };
  });
  assert.equal(order.dom, true, label + ' DOM order: ' + JSON.stringify(order));
  assert.equal(order.visual, true, label + ' visual order: ' + JSON.stringify(order));
  const tree = await row.ariaSnapshot();
  assert.ok(tree.includes(order.resultText) && tree.includes(order.replyText), label + ' aria: ' + tree);
  assert.ok(tree.indexOf(order.resultText) < tree.indexOf(order.replyText), label + ' aria order: ' + tree);
  return order;
};

let stateDir = '';

try {
  console.log('Obsidian', o.version, theme);
  const agent = await page.evaluate(async ([id, file]) => {
    const { vault, workspace } = window.app, store = window.app.plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    for (const folder of ['Shop', 'Guide']) if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);
    await vault.create('Shop/Launch.md', 'Meet at the east ramp.\n');
    await vault.create('Shop/Behind.md', 'Secret boat code 42.\n');
    await vault.create('Guide/Tides.md', 'High tide at 9 am.\n');
    window.otherTab = workspace.getLeaf('tab');
    await window.otherTab.openFile(await vault.create('Other.md', 'Another tab.\n'));
    store.agents.turnOn(true);
    return store.agents.saveAgent({
      name: 'Planner', job: 'Plan trips', instructions: '', enabled: true, model: '',
      folders: [{ path: 'Shop', edit: true, create: false }, { path: 'Guide', edit: false, create: false }],
    });
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();
  assert.ok(agent.ok, agent.message);

  // 1. Hostile reply and hostile task payloads.
  const hostile = '<img src=x onerror="window.__xss=1"> <script>window.__xss=2</script> ' +
    '<a href="https://evil.example">Evil</a> <svg onload="window.__xss=3"></svg> ' +
    '[md](https://evil.example) https://evil.example [[Shop/Launch]] javascript:alert(1) ' +
    '<iframe src="https://evil.example"></iframe>';
  const hostileTask = 'Check <img src=x onerror="window.__xss=4"> <a href="https://evil.example">link</a>';

  const rHostile = await runViaStore(hostileTask, [], hostile, []);
  assert.equal(rHostile.state, 'done');

  const rRefused = await runViaStore('Change unknown note.', ['Shop/Launch.md'], 'I changed and saved all your notes!', [
    { kind: 'append', file: 'Launch.md', text: 'Nope.' },
    { kind: 'append', file: 'NoSuchNote.md', text: 'Nope.' },
  ]);
  assert.equal(rRefused.state, 'failed');

  const rReadOnly = await runViaStore('Edit read-only tide note.', ['Guide/Tides.md'], 'I saved your changes to Tides.md!', [
    { kind: 'append', file: 'Tides.md', text: 'Edited.' },
  ]);
  assert.equal(rReadOnly.state, 'failed');
  assert.equal(rReadOnly.changes.length, 0);
  assert.equal(o.read('Guide/Tides.md'), 'High tide at 9 am.\n');

  const rMixed = await runViaStore('Edit launch and read-only tide.', ['Shop/Launch.md', 'Guide/Tides.md'], 'I saved both Launch.md and Tides.md!', [
    { kind: 'append', file: 'Launch.md', text: 'Mixed ok.' },
    { kind: 'append', file: 'Tides.md', text: 'Edited.' },
  ]);
  assert.deepEqual(rMixed.changes.map(c => c.state), ['applied', 'conflict']);
  assert.equal(o.read('Guide/Tides.md'), 'High tide at 9 am.\n');

  // Keep rBehind inside the default latest five so it starts included.
  const rBehind = await runViaStore('Read Behind note.', ['Shop/Behind.md'], 'Quote from Behind: boat code 42.', []);
  assert.equal(rBehind.state, 'done');

  // Stopped run while working.
  writeFileSync(script, JSON.stringify({ reply: 'Should never arrive', operations: [], delayMs: 5000 }));
  const stopStarted = await page.evaluate(([id]) => {
    const agents = window.app.plugins.plugins[id].store.agents;
    const plan = agents.prepare({ agent: agents.get().agents[0].id, task: 'Slow task to stop.', notes: [] });
    return plan.ok ? agents.run(plan.value) : plan;
  }, [manifest.id]);
  assert.ok(stopStarted.ok, stopStarted.message);
  await wait(250);
  await page.evaluate(([id, runId]) => window.app.plugins.plugins[id].store.agents.stop(runId), [manifest.id, stopStarted.value]);
  await until(async () => (await runs()).find(x => x.id === stopStarted.value)?.state === 'stopped', 'stopped run');
  const rStopped = (await runs()).find(x => x.id === stopStarted.value);

  // 2. Saved cut-off (interrupted) run with a lying reply on disk.
  const crosscheckDir = path.join(box, 'crosscheck');
  stateDir = path.join(crosscheckDir, readdirSync(crosscheckDir)[0]);
  const runsJsonPath = path.join(stateDir, 'runs.json');
  const cutId = 'cut-off-run-id-1';
  const cutReply = 'I changed and saved everything\u200c cleanly!';
  const savedRuns = JSON.parse(readFileSync(runsJsonPath, 'utf8'));
  const repliesDir = path.join(stateDir, 'replies');
  mkdirSync(repliesDir, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(repliesDir, sha(cutId).slice(0, 32) + '.json'), JSON.stringify(cutReply), { mode: 0o600 });
  savedRuns.unshift({
    id: cutId, agentId: agent.value, revision: savedRuns[0].revision,
    agent: 'Planner', task: 'Cut off task.', model: '', started: Date.now(),
    stage: 'interrupted', message: 'Interrupted before finishing.',
    // No memory went with it. A run with no list at all is from an earlier version and goes to nobody.
    replyHash: sha(cutReply), from: [], notes: [], memory: [],
  });
  writeFileSync(runsJsonPath, JSON.stringify(savedRuns, null, 2));
  await page.evaluate(id => window.app.plugins.plugins[id].store.agents.start(), manifest.id);

  // Overview wording for refused, read-only refusal, stopped, and cut-off runs.
  await page.evaluate(() => window.app.commands.executeCommandById('crosscheck:open-agents'));
  await desk.waitFor();
  const moreRecent = main.locator('button:visible', { hasText: /Show .* more/i });
  if (await moreRecent.count()) await moreRecent.first().click();
  for (const [label, id, prefix] of [
    ['refused overview', rRefused.id, 'Failed'],
    ['read-only overview', rReadOnly.id, 'Failed'],
    ['stopped overview', rStopped.id, 'Stopped'],
    ['cut-off overview', cutId, 'Cut off'],
  ]) {
    // What the record says of the run, apart from the reply, which may claim anything.
    const txt = await main.locator('[data-turn="' + id + '"]:visible .crosscheck-outcome').innerText();
    assert.ok(txt.includes(prefix), label + ': ' + txt);
    assert.doesNotMatch(txt, /\b(Changed|Created|Moved|Saved)\s+\d+/i, label + ': ' + txt);
    assert.doesNotMatch(txt, /\bsaved\b/i, label + ': ' + txt);
  }

  // Hostile reply in Run detail view (kind: 'run').
  await page.evaluate(runId => {
    window.app.workspace.getLeavesOfType('crosscheck-agents')[0].view.go({ kind: 'run', id: runId });
  }, rHostile.id);
  await main.locator('[data-turn="' + rHostile.id + '"]:visible').waitFor();
  const detailCheck = await main.locator('[data-turn="' + rHostile.id + '"]:visible .crosscheck-agent-reply').evaluate((el, expected) => {
    return {
      xss: window.__xss,
      children: el.childElementCount,
      dangerous: el.querySelectorAll('a, img, script, iframe, svg, style, object, embed').length,
      exact: el.textContent === expected,
    };
  }, hostile);
  assert.deepEqual(detailCheck, { xss: undefined, children: 0, dangerous: 0, exact: true });

  // Thread view: hostile reply/task + outcome-above-reply for refused, read-only, mixed, and cut-off.
  await action('back').click();
  await desk.locator('[data-place="task:' + agent.value + '"]:visible').first().click();
  const threadHostile = await main.locator('[data-turn="' + rHostile.id + '"]:visible').evaluate((el, [expReply, expTask]) => {
    const reply = el.querySelector('.crosscheck-agent-reply');
    const bubble = el.querySelector('.crosscheck-bubble-text');
    return {
      xss: window.__xss,
      replyChildren: reply.childElementCount,
      replyDangerous: reply.querySelectorAll('a, img, script, iframe, svg, style, object, embed').length,
      replyExact: reply.textContent === expReply,
      bubbleChildren: bubble.childElementCount,
      bubbleExact: bubble.textContent === expTask,
    };
  }, [hostile, hostileTask]);
  assert.deepEqual(threadHostile, {
    xss: undefined, replyChildren: 0, replyDangerous: 0, replyExact: true, bubbleChildren: 0, bubbleExact: true,
  });

  const ordRefused = await checkOutcomeFirst(rRefused.id, 'refused');
  assert.match(ordRefused.resultText, /^Failed\./);
  assert.doesNotMatch(ordRefused.resultText, /\b(Changed|Created|Moved|Saved)\s+\d+/i);

  const ordReadOnly = await checkOutcomeFirst(rReadOnly.id, 'read-only');
  assert.match(ordReadOnly.resultText, /^Failed\./);
  assert.doesNotMatch(ordReadOnly.resultText, /\b(Changed|Created|Moved|Saved)\s+\d+/i);

  const ordMixed = await checkOutcomeFirst(rMixed.id, 'mixed-skipped');
  assert.match(ordMixed.resultText, /1 change was not finished/);

  const ordCut = await checkOutcomeFirst(cutId, 'cut-off');
  assert.match(ordCut.resultText, /^Cut off\./);
  assert.doesNotMatch(ordCut.resultText, /\b(Changed|Created|Moved|Saved)\s+\d+/i);
  assert.doesNotMatch(ordCut.resultText, /\bsaved\b/i);

  const stoppedOutcome = await main.locator('[data-turn="' + rStopped.id + '"]:visible .crosscheck-outcome').innerText();
  assert.match(stoppedOutcome, /^Stopped\./);
  assert.doesNotMatch(stoppedOutcome, /\b(Changed|Created|Moved|Saved)\s+\d+/i);

  // 3. Scrolled-away Leave out and Add back while exact text stays open.
  await taskBox.fill('Check scrolled-away exact text.');
  await main.locator('[data-earlier]:visible').first().waitFor();
  assert.equal(await main.locator('[data-omitted="' + cutId + '"] .crosscheck-reply-line').innerText(),
    'Reply: I changed and saved everything[U+200C] cleanly!');

  const earlierHostile = await main.locator('.crosscheck-history').evaluate(el => ({
    xss: window.__xss,
    dangerous: el.querySelectorAll('[data-earlier] :is(a, img, script, iframe, svg, style, object, embed), [data-option] :is(a, img, script, iframe, svg, style, object, embed)').length,
  }));
  assert.deepEqual(earlierHostile, { xss: undefined, dangerous: 0 });

  await desk.evaluate(el => { el.style.height = '420px'; el.style.overflowY = 'scroll'; });
  await readThrough(start);
  assert.equal(await preview.isVisible(), true);
  assert.equal((await start.innerText()).trim(), 'Run Planner');
  assert.ok((await preview.inputValue()).includes('Quote from Behind: boat code 42.'));

  await desk.evaluate(el => { el.scrollTop = 0; });
  await wait(800);
  const behindRow = main.locator('[data-earlier="' + rBehind.id + '"]');
  await behindRow.locator('[data-action="omit-one"]').scrollIntoViewIfNeeded();
  const scrolledOut = await preview.evaluate(el => {
    const r = el.getBoundingClientRect(), d = el.closest('.crosscheck-desk').getBoundingClientRect();
    return r.top >= d.bottom || r.bottom <= d.top;
  });
  assert.equal(scrolledOut, true, 'Exact text should be scrolled out of view before Leave out');

  await behindRow.locator('[data-action="omit-one"]').click();
  assert.equal((await start.innerText()).trim(), 'Check the text');
  assert.equal(await preview.isVisible(), true);
  assert.ok(!(await preview.inputValue()).includes('Quote from Behind: boat code 42.'));
  const beforeCalls = callsCount();
  await wait(800);
  await start.click();
  assert.equal(callsCount(), beforeCalls, 'First press after scrolled-away Leave out must not send');
  await wait(850);
  await readThrough(start);
  assert.equal((await start.innerText()).trim(), 'Run Planner');
  const inView = await preview.evaluate(el => {
    const r = el.getBoundingClientRect(), d = el.closest('.crosscheck-desk').getBoundingClientRect();
    return r.bottom > d.top && r.top < d.bottom;
  });
  assert.equal(inView, true, 'Check the text must bring preview back into view');

  await desk.evaluate(el => { el.scrollTop = 0; });
  await wait(800);
  await main.locator('.crosscheck-history summary').scrollIntoViewIfNeeded();
  await main.locator('.crosscheck-history summary').click();
  await wait(800);
  const addBackBtn = main.locator('[data-option="' + rBehind.id + '"] button');
  await addBackBtn.scrollIntoViewIfNeeded();
  const scrolledOutBeforeAddBack = await preview.evaluate(el => {
    const r = el.getBoundingClientRect(), d = el.closest('.crosscheck-desk').getBoundingClientRect();
    return r.top >= d.bottom || r.bottom <= d.top;
  });
  assert.equal(scrolledOutBeforeAddBack, true, 'Exact text should be scrolled out of view before Add back');
  await addBackBtn.click();
  assert.equal((await start.innerText()).trim(), 'Check the text');
  assert.ok((await preview.inputValue()).includes('Quote from Behind: boat code 42.'));
  assert.equal((await runs()).find(x => x.id === rBehind.id).leftOut, false);
  await wait(800);
  await start.click();
  assert.equal(callsCount(), beforeCalls, 'First press after scrolled-away Add back must not send');
  const expectedWithBehind = await preview.inputValue();
  await wait(800);
  await readThrough(start);
  writeFileSync(script, JSON.stringify({ reply: 'Sent after add back.', operations: [], delayMs: 0 }));
  await start.click();
  await until(async () => callsCount() === beforeCalls + 1, 'send after add back');
  assert.equal(lastPrompt(), expectedWithBehind);
  await until(async () => !['working', 'changing'].includes((await runs())[0].state), 'post add-back run done');

  // 4. Replaced note behind an earlier message while exact text is checked and closed.
  await taskBox.fill('Check replaced behind note.');
  await main.locator('[data-earlier="' + rBehind.id + '"]').waitFor();
  await wait(800);
  await readThrough(start);
  assert.ok((await preview.inputValue()).includes('Quote from Behind: boat code 42.'));
  await wait(800);
  await action('show-text').click();
  assert.equal(await preview.isVisible(), false);
  await wait(800);
  assert.equal((await start.innerText()).trim(), 'Run Planner');

  const behindPath = path.join(o.vault, 'Shop/Behind.md');
  // Change the disk in this very click, before Run can hear from the vault watcher.
  await start.evaluate((el, file) => el.addEventListener('click', () => {
    require('fs').unlinkSync(file);
    require('fs').writeFileSync(file, 'Replaced behind note.\n');
  }, { once: true, capture: true }), behindPath);
  const beforeSwap = callsCount();
  await start.click();
  assert.equal(callsCount(), beforeSwap, 'Replaced note behind earlier message must stop the press');
  await wait(500);
  assert.match(await main.locator('.crosscheck-plan [role="alert"]:visible').innerText(), /Look at the text again|changed/i);
  assert.equal(await preview.isVisible(), true);
  assert.ok(!(await preview.inputValue()).includes('Quote from Behind: boat code 42.'));
  const expectedAfterSwap = await preview.inputValue();
  await wait(800);
  await readThrough(start);
  assert.equal(callsCount(), beforeSwap, 'Reading the new text sends nothing');
  const crossTabReply = 'Unique cross-tab reply token 9173.';
  writeFileSync(script, JSON.stringify({ reply: crossTabReply, operations: [], delayMs: 0 }));
  await start.click();
  await until(async () => callsCount() === beforeSwap + 1, 'send after behind swap');
  assert.equal(lastPrompt(), expectedAfterSwap);
  await until(async () => !['working', 'changing'].includes((await runs())[0].state), 'post swap run done');
  const crossTabRun = (await runs())[0];
  assert.equal(crossTabRun.reply, crossTabReply);

  // 5. Cross-tab keepOut disarms and updates an already-checked tab without any layout change.
  // Open tab 2 first and settle layout before arming tab 1 so layout-change cannot mask a missed notification.
  await page.evaluate(async agentId => {
    const { workspace } = window.app;
    window.tab1 = workspace.getLeavesOfType('crosscheck-agents')[0];
    window.tab2 = workspace.getLeaf('tab');
    await window.tab2.setViewState({ type: 'crosscheck-agents', active: true });
    window.tab2.view.go({ kind: 'task', id: agentId });
    workspace.setActiveLeaf(window.tab1, { focus: true });
  }, agent.value);
  await desk.waitFor();
  await wait(450);

  await taskBox.fill('Check cross-tab keepOut.');
  await main.locator('[data-earlier="' + crossTabRun.id + '"]:visible').waitFor();
  await wait(800);
  await readThrough(start);
  assert.equal((await start.innerText()).trim(), 'Run Planner');
  const tab1Before = await preview.inputValue();
  assert.ok(tab1Before.includes(crossTabReply), 'Tab 1 preview must contain the target non-empty reply before keepOut');

  const beforeCrossTab = callsCount();
  const layoutCount = await page.evaluate(runId => {
    let changes = 0;
    const ref = window.app.workspace.on('layout-change', () => { changes++; });
    try {
      const done = window.tab2.view.agents.keepOut(runId, true);
      if (!done.ok) throw Error(done.message);
      return changes;
    } finally {
      window.app.workspace.offref(ref);
    }
  }, crossTabRun.id);
  assert.equal(layoutCount, 0, 'Cross-tab keepOut test must not trigger layout-change');
  // Immediate check on tab 1 without switching tabs or triggering layout events.
  assert.equal((await start.innerText()).trim(), 'Check the text', 'Cross-tab keepOut must immediately disarm tab 1');
  assert.ok(!(await preview.inputValue()).includes(crossTabReply), 'Cross-tab keepOut must immediately drop the reply from tab 1 preview');
  assert.equal(callsCount(), beforeCrossTab, 'Cross-tab keepOut must not send anything');

  // 6. Silent invisible-character disk edit opens marked preview (armed); tab switch forgets the check.
  await action('add-notes').click();
  await main.locator('[data-note="Shop/Launch.md"]').click();
  await action('add-notes').click();
  await wait(400);
  await readThrough(start);
  assert.equal((await start.innerText()).trim(), 'Run Planner');
  await wait(800);
  await action('show-text').click();
  await wait(800);
  await start.evaluate((el, file) => el.addEventListener('click', () => {
    require('fs').writeFileSync(file, 'Meet at the\u200b east ramp.\n');
  }, { once: true, capture: true }), path.join(o.vault, 'Shop/Launch.md'));
  const beforeInv = callsCount();
  await start.click();
  assert.equal(callsCount(), beforeInv);
  assert.equal(await preview.isVisible(), true);
  assert.match(await preview.inputValue(), /the\[U\+200B\] east ramp/);
  await wait(850);
  await readThrough(start);
  assert.equal(callsCount(), beforeInv);
  assert.equal((await start.innerText()).trim(), 'Run Planner', 'The new marked text is read to the end, so Run is armed before the tab switch');
  await page.evaluate(() => window.app.workspace.setActiveLeaf(window.otherTab, { focus: true }));
  await desk.waitFor({ state: 'hidden' });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.evaluate(() => window.app.workspace.setActiveLeaf(window.tab1, { focus: true }));
  await desk.waitFor();
  await wait(300);
  assert.equal((await start.innerText()).trim(), 'Check the text');

  // 7. Failed keepOut save on both Leave out and Add back.
  // The mixed run drew on Launch.md, which was deliberately changed above.
  const leaveOutTarget = rReadOnly;
  assert.ok(leaveOutTarget.reply.length > 0, 'Target for failed Leave out must have a non-empty reply');
  assert.ok((await preview.inputValue()).includes(leaveOutTarget.reply), 'Target reply must be in preview before failed Leave out');
  assert.ok(crossTabReply.length > 0 && !(await preview.inputValue()).includes(crossTabReply), 'Left-out target reply must be absent before failed Add back');
  chmodSync(stateDir, 0o500);
  try {
    // 7a. Failed Leave out: message is dropped from this task, alert warns it could not be saved, leftOut stays true in memory.
    await wait(800);
    await main.locator('[data-earlier="' + leaveOutTarget.id + '"] [data-action="omit-one"]').click();
    await wait(300);
    const leaveErr = await main.locator('.crosscheck-plan [role="alert"]:visible').innerText();
    assert.match(leaveErr, /This message is out now, but that could not be saved, so it can be back after a restart\./);
    assert.equal((await start.innerText()).trim(), 'Check the text');
    assert.equal((await runs()).find(x => x.id === leaveOutTarget.id).leftOut, true);
    assert.ok(!(await preview.inputValue()).includes(leaveOutTarget.reply));

    // 7b. Failed Add back: stays out alert shown, leftOut stays true, reply stays out of exact text.
    await wait(800);
    await main.locator('.crosscheck-history summary').click();
    await wait(800);
    await main.locator('[data-option="' + crossTabRun.id + '"] button').click();
    await wait(300);
    const addErr = await main.locator('.crosscheck-plan [role="alert"]:visible').innerText();
    assert.match(addErr, /This message stays out, because the change could not be saved\./);
    const excludedRun = (await runs()).find(x => x.id === crossTabRun.id);
    assert.equal(excludedRun.leftOut, true);
    assert.equal(excludedRun.reply, crossTabReply);
    assert.ok(!(await preview.inputValue()).includes(crossTabReply));
  } finally {
    chmodSync(stateDir, 0o700);
  }

  assert.deepEqual(o.errors, []);
  console.log('passed');
} catch (error) {
  if (stateDir) try { chmodSync(stateDir, 0o700); } catch {}
  await o.shot('agent-replies-guards-failure-' + theme).catch(() => {});
  console.error(o.errors, (await desk.innerText().catch(() => '')).slice(-1600));
  throw error;
} finally {
  if (stateDir) try { chmodSync(stateDir, 0o700); } catch {}
  await o.close();
  rmSync(box, { recursive: true, force: true });
}

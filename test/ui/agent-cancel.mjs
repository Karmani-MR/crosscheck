// Cancel and a second press in the same spot. Run with: node test/ui/agent-cancel.mjs [light]
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'crosscheck-cancel-')), script = path.join(box, 'script.json');
const env = { FAKE_TOOL_SCRIPT: script, XDG_STATE_HOME: box };
const o = await open({ env, dark: theme === 'dark', size: '1200x1060' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible');
const action = name => desk.locator('[data-action="' + name + '"]:visible');
const runs = () => page.evaluate(() => window.desk.agents.get().runs);
const until = async test => {
  for (let i = 0; i < 100; i++) { if (await test()) return; await wait(50); }
  throw Error('Timed out: ' + test);
};
const settled = () => until(async () => !['working', 'changing'].includes((await runs())[0]?.state));
const gaps = [[40, 2], [130, 2], [250, 2], [450, 2], [250, 1], [350, 1], [450, 1], [900, 1]];
const files = () => ['Pier', 'Dock', 'Fleet'].map(name => {
  const file = path.join(o.vault, 'Guide', name + '.md');
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
});
const snapshot = async () => ({ runs: await runs(), files: files() });
const leaks = [];

async function cancel(form, name, forced, natural = false, live) {
  const target = action(name);
  await desk.evaluate(el => { el.style.height = '500px'; });
  if (forced || live) {
    const b = live?.b ?? await target.boundingBox(), top = (await desk.boundingBox()).y;
    await desk.evaluate((el, height) => { el.style.height = height + 'px'; }, b.y + b.height / 2 - top + 47);
  }
  const b = live?.b ?? await target.boundingBox();
  const before = await snapshot();
  for (const [gap, detail] of live ? [[130, 2]] : gaps) {
    await action(form).evaluate(el => el.click());
    const point = await action('cancel').evaluate((el, { b, forced }) => {
      // Cancel normally selects a task or a live run, never a completed one.
      if (forced) el.addEventListener('click', () => window.desk.go({ kind: 'run', id: forced }), { once: true });
      el.scrollIntoView({ block: 'start' });
      const c = el.getBoundingClientRect();
      const x = Math.floor((Math.max(b.x, c.x) + Math.min(b.x + b.width, c.right)) / 2);
      const y = Math.floor((Math.max(b.y, c.y) + Math.min(b.y + b.height, c.bottom)) / 2);
      if (!el.contains(document.elementFromPoint(x, y))) throw Error(JSON.stringify({ b, c, x, y }));
      window.hits = [];
      const capture = e => {
        const button = document.elementFromPoint(e.clientX, e.clientY)?.closest('button');
        const hit = [button?.dataset.action, e.detail, button?.innerText, e.timeStamp, button?.getAttribute('aria-disabled'), false];
        window.hits.push(hit);
        // This runs after the button's own listener, unless the guard stops the press.
        button?.addEventListener('click', () => { hit[5] = true; }, { once: true });
        if (window.hits.length === 2) document.removeEventListener('click', capture, true);
      };
      document.addEventListener('click', capture, true);
      return { x, y };
    }, { b, forced });
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    const up = page.mouse.up();
    if (live?.gate) {
      await up;
      assert.equal(await action('stop').count(), 1);
      writeFileSync(live.gate, '');
      await settled();
    }
    await Promise.all([up, wait(gap)]);
    if (gap === 900) {
      await until(() => target.isEnabled());
      assert.ok(await target.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point));
    }
    await page.mouse.down({ clickCount: detail });
    await page.mouse.up({ clickCount: detail });
    const hits = await page.evaluate(() => window.hits);
    assert.deepEqual(hits.map(h => h.slice(0, 2)), [['cancel', 1], [name, detail]], JSON.stringify({ hits, point, b }));
    if (name === 'run') assert.match(hits[1][2], natural ? /Check the text/ : /Run Guide editor/);
    const [, , , time, held, reached] = hits[1];
    console.log(natural || live ? 'Natural' : 'Forced', form, name, detail, gap, 'ms, hit at', point, Math.round(time - hits[0][3]), 'ms', { held, reached });
    if (gap === 900) {
      assert.equal(held, null);
      assert.equal(reached, true);
      if (!natural) {
        await page.waitForFunction(before => {
          const run = window.desk.agents.get().runs[0];
          return run && (run.id !== before?.id || run.version !== before?.version);
        }, before.runs[0] ?? null, { timeout: 5000 });
        console.log('State change observed by', await page.evaluate(time => Math.round(performance.now() - time), time), 'ms');
      }
    } else if (name !== 'stop') {
      assert.ok(detail === 2 || held === 'true', 'Second press missed the hold');
      if (reached) leaks.push({ form, name, gap, detail });
    }
    if (live) return;
    await settled();
    if (gap === 900 && !natural) {
      const once = await snapshot();
      await wait(1000);
      assert.deepEqual(await snapshot(), once, 'Another change followed the deliberate click');
    }
    if (gap < 700 && !isDeepStrictEqual(await snapshot(), before)) {
      if (!reached) leaks.push({ form, name, gap, detail });
      break;
    }
    if (natural) {
      assert.equal(await desk.locator('.crosscheck-exact-text').isVisible(), gap === 900);
      assert.match(await target.innerText(), gap === 900 ? /Run Guide editor/ : /Check the text/);
    }
    if (gap === 450 && detail === 1) await o.shot('agent-cancel-' + form + '-' + (natural ? 'check' : name) + '-' + theme);
  }
  return b;
}

async function job(file, gate) {
  const op = file === 'Pier.md' ? { kind: 'append', file, text: 'Updated.' } : { kind: 'delete', file };
  writeFileSync(script, JSON.stringify({ operations: [op], gate }));
  const started = await page.evaluate(file => {
    const { agents } = window.desk;
    const plan = agents.prepare({ agent: agents.get().agents[0].id, task: 'Update the guide.', notes: ['Guide/' + file] });
    return plan.ok ? agents.run(plan.value) : plan;
  }, file);
  assert.ok(started.ok, started.message);
  if (!gate) await settled();
  await desk.locator('[data-place="run:' + started.value + '"]').click();
  return started.value;
}

try {
  console.log('Obsidian', o.version, theme);
  writeFileSync(script, JSON.stringify({ operations: [] }));
  await page.evaluate(async ([id, file]) => {
    const { workspace, vault, plugins } = window.app, store = plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    store.agents.turnOn(true);
    await vault.createFolder('Guide');
    for (const name of ['Pier', 'Dock', 'Fleet']) await vault.create('Guide/' + name + '.md', 'Original.\n');
    store.agents.saveAgent({ name: 'Guide editor for the pier', job: 'Update the guide', enabled: true, instructions: '', model: '',
      folders: [{ path: 'Guide', edit: true, create: true }] });
    const leaf = workspace.getLeaf('tab');
    await leaf.setViewState({ type: 'crosscheck-agents', active: true });
    window.desk = leaf.view;
    leaf.view.containerEl.style.width = '720px';
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  for (const form of ['new-agent', 'edit']) {
    await desk.locator('[data-place^="task:"]').click();
    await desk.locator('[data-field="task"]:visible').fill('Check the guide.');
    await wait(350);
    await action('run').click();
    assert.match(await action('run').innerText(), /Run Guide editor/);
    await action('show-text').click();
    await action(form).click();
    await action('cancel').click();
    assert.match(await action('run').innerText(), /Check the text/);
    await cancel(form, 'run', undefined, true);
    // Fresh file IDs normally reset the check. Reuse this one real plan to test a still-armed Run.
    await page.evaluate(() => {
      const { agents } = window.desk;
      const plan = agents.prepare({ agent: agents.get().agents[0].id, task: 'Check the guide.', notes: [] });
      agents.prepare = () => plan;
      window.desk.go(window.desk.place);
    });
    await action('run').click();
    await until(() => action('run').isEnabled());
    const count = (await runs()).length;
    await cancel(form, 'run');
    await page.evaluate(() => { delete window.desk.agents.prepare; });
    assert.equal((await runs()).length, count + 1);
    assert.equal((await runs())[0].state, 'done');
  }

  // Forced navigation: exercise RunPane.shown() with actions not reachable by Cancel alone.
  let undo;
  for (const [i, name] of ['undo-run', 'approve', 'leave-out'].entries()) {
    const file = ['Pier', 'Dock', 'Fleet'][i] + '.md';
    const id = await job(file);
    await until(() => action(name).isEnabled());
    assert.deepEqual((await runs())[0].changes.map(c => c.state), [i ? 'held' : 'applied']);
    const b = await cancel('new-agent', name, id);
    if (!i) undo = b;
    assert.deepEqual((await runs())[0].changes.map(c => c.state), [['undone', 'applied', 'left-out'][i]]);
    assert.equal(files()[i], i === 1 ? null : 'Original.\n');
  }
  // A live run is selected naturally. Finish it between presses, then hit its newly drawn Undo.
  const gate = path.join(box, 'gate');
  await job('Pier.md', gate);
  await cancel('new-agent', 'undo-run', undefined, false, { gate, b: undo });
  await settled();
  assert.equal((await runs())[0].changes[0].state, 'applied');
  assert.match(files()[0], /Updated\./);
  await action('undo-run').click();
  await page.waitForFunction(() => window.desk.agents.get().runs[0].changes[0].state === 'undone', null, { timeout: 5000 });
  assert.equal(files()[0], 'Original.\n');
  // Stop is deliberately outside the guard. Observe it in a narrow detail column.
  await desk.evaluate(el => { el.style.width = '458px'; });
  const active = await job('Pier.md', path.join(box, 'wait'));
  await cancel('new-agent', 'stop', undefined, false, {});
  const run = (await runs())[0];
  console.log('Stop after Cancel:', run.state, { stopping: run.stopping });
  if (!run.stopping && run.state === 'working') await page.evaluate(id => window.desk.agents.stop(id), active);
  await settled();
  assert.deepEqual(leaks, [], 'A second press changed a file or run');
  assert.deepEqual(o.errors, []);
  console.log('passed');
} catch (e) {
  await o.shot('agent-cancel-failure-' + theme);
  throw e;
} finally { await o.close(); rmSync(box, { recursive: true, force: true }); }

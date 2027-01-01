// Cancel and a second press in the same spot. Run with: node test/ui/agent-cancel.mjs [light]
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, readThrough, root, wait } from '../obsidian/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const box = mkdtempSync(path.join(tmpdir(), 'crosscheck-cancel-')), script = path.join(box, 'script.json');
const env = { FAKE_TOOL_SCRIPT: script, XDG_STATE_HOME: box };
const o = await open({ env, dark: theme === 'dark', size: '1200x1650' }), { page } = o;
const desk = page.locator('.crosscheck-desk:visible');
// An agent's thread. The team page, with its own task box, is hidden beside it.
const main = desk.locator('.crosscheck-desk-main');
const action = name => desk.locator((name === 'run' ? '[data-run]' : '[data-action="' + name + '"]') + ':visible');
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

async function cancel(name, checked = false) {
  const target = action(name).first(), form = name === 'run' ? 'edit' : 'new-agent';
  const before = await snapshot();
  // The team page is a chat: only its feed scrolls, and it keeps its place. Bring the button into view there.
  const team = await desk.evaluate(el => el.classList.contains('is-team'));
  await desk.evaluate((el, team) => {
    if (team) el.style.height = '';
    else { el.style.height = '1420px'; el.style.overflowY = 'scroll'; el.scrollTop = 0; }
  }, team);
  const top = (await desk.boundingBox()).y;
  for (let i = 0; i < 2; i++) {
    if (team) await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
    else {
      const box = await target.boundingBox();
      await desk.evaluate((el, height) => { el.style.height = height + 'px'; }, box.y + box.height / 2 - top + 30);
    }
    await action(form).evaluate(el => el.click());
    await action('cancel').evaluate(el => el.click());
  }
  const b = await target.boundingBox();
  for (const [gap, detail] of gaps) {
    await action(form).evaluate(el => el.click());
    const point = await action('cancel').evaluate((el, b) => {
      // A long form lets us scroll Cancel over the button that comes back.
      el.closest('.crosscheck-agent-form').querySelector('details[data-more]').open = true;
      el.scrollIntoView({ block: 'start' });
      // Where the two no longer stand in the same column, a press cannot fall on both. Move Cancel over it for the test,
      // so that the guard against the second press is still what is tried.
      el.style.transform = '';
      const own = el.getBoundingClientRect(), shift = Math.min(b.x + b.width, own.right) - Math.max(b.x, own.x) < 8 ? b.x + b.width / 2 - own.x - own.width / 2 : 0;
      // The team page does not scroll as a whole, so Cancel can't be scrolled over a button in its feed either.
      const drop = Math.min(b.y + b.height, own.bottom) - Math.max(b.y, own.y) < 8 ? b.y + b.height / 2 - own.y - own.height / 2 : 0;
      if (shift || drop) el.style.transform = `translate(${shift}px, ${drop}px)`;
      const c = el.getBoundingClientRect();
      const x = Math.floor((Math.max(b.x, c.x) + Math.min(b.x + b.width, c.right)) / 2);
      const y = Math.floor((Math.max(b.y, c.y) + Math.min(b.y + b.height, c.bottom)) / 2);
      if (!el.contains(document.elementFromPoint(x, y))) throw Error(JSON.stringify({ b, c, x, y }));
      window.hits = [];
      const capture = e => {
        const button = document.elementFromPoint(e.clientX, e.clientY)?.closest('button');
        const hit = [button?.dataset.run === undefined ? button?.dataset.action : 'run', e.detail, button?.innerText, e.timeStamp, button?.getAttribute('aria-disabled'), false];
        window.hits.push(hit);
        // This runs after the button's own listener, unless the guard stops the press.
        button?.addEventListener('click', () => { hit[5] = true; }, { once: true });
        if (window.hits.length === 2) document.removeEventListener('click', capture, true);
      };
      document.addEventListener('click', capture, true);
      return { x, y };
    }, b);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await Promise.all([page.mouse.up(), wait(gap)]);
    if (gap === 900) {
      await until(() => target.isEnabled());
      assert.ok(await target.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point));
    }
    await page.mouse.down({ clickCount: detail });
    await page.mouse.up({ clickCount: detail });
    const hits = await page.evaluate(() => window.hits);
    assert.deepEqual(hits.map(h => h.slice(0, 2)), [['cancel', 1], [name, detail]], JSON.stringify({ hits, point, b }));
    if (name === 'run') assert.match(hits[1][2], checked ? /Run Guide editor/ : /Check the text/);
    const [, , , time, held, reached] = hits[1];
    console.log(checked ? 'Kept plan' : 'Natural', form, name, detail, gap, 'ms, hit at', point, Math.round(time - hits[0][3]), 'ms', { held, reached });
    if (gap < 700) {
      assert.ok(detail === 2 || held === 'true');
      // A press of its own that the guard refuses is said on screen.
      if (detail === 1) await page.locator('.notice', { hasText: 'That press did nothing' }).first().waitFor({ timeout: 2000 });
      // For Run it also stays beside the button, after the notice is gone.
      if (detail === 1 && name === 'run') await page.locator('.crosscheck-error:visible', { hasText: 'Nothing was run, because this had only just changed. Press Run again.' }).first().waitFor({ timeout: 2000 });
      assert.equal(reached, false);
      assert.deepEqual(await snapshot(), before);
      if (name === 'run') assert.equal(await main.locator('.crosscheck-exact-text').isVisible(), false);
      if (gap === 450 && detail === 1) await o.shot('agent-cancel-' + name + '-' + theme);
      continue;
    }
    assert.equal(held, null);
    assert.equal(reached, true);
    if (name === 'run' && !checked) {
      // One press shows the text. Where it is longer than what fits, the rest still has to be seen, and nothing is sent.
      assert.match(await target.innerText(), /Check the text|Run Guide editor/);
      await wait(850);
      await readThrough(target);
      assert.match(await target.innerText(), /Run Guide editor/);
      assert.deepEqual(await snapshot(), before);
      return;
    }
    await page.waitForFunction(before => {
      const run = window.desk.agents.get().runs[0];
      return run && (run.id !== before?.id || run.version !== before?.version);
    }, before.runs[0] ?? null, { timeout: 5000 });
    await settled();
    const once = await snapshot();
    await wait(1000);
    assert.deepEqual(await snapshot(), once, 'Another change followed the deliberate click');
  }
}

async function job(file) {
  const op = file === 'Pier.md' ? { kind: 'append', file, text: 'Updated.' } : { kind: 'delete', file };
  writeFileSync(script, JSON.stringify({ operations: [op] }));
  const started = await page.evaluate(file => {
    const { agents } = window.desk;
    const plan = agents.prepare({ agent: agents.get().agents[0].id, task: 'Update the guide.', notes: ['Guide/' + file] });
    return plan.ok ? agents.run(plan.value) : plan;
  }, file);
  assert.ok(started.ok, started.message);
  await settled();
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
    leaf.view.containerEl.style.width = '345px';
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await o.allowNotes();
  await action('prepare').click();
  await action('agent-tools').click();
  await desk.locator('[data-field="task"]:visible').fill('Check the guide.');
  await until(() => action('run').isEnabled());
  await cancel('run');
  // Fresh file IDs normally reset the check. Keep one genuine plan to test a still-armed Run.
  await page.evaluate(() => {
    const { agents } = window.desk;
    const plan = agents.prepare({ agent: agents.get().agents[0].id, task: 'Check the guide.', notes: [] });
    agents.prepare = () => plan;
    window.desk.go(window.desk.place);
  });
  await readThrough(action('run'));
  await action('show-text').click();
  await cancel('run', true);
  await page.evaluate(() => { delete window.desk.agents.prepare; });
  assert.equal((await runs()).length, 1);
  assert.equal((await runs())[0].state, 'done');
  await action('back').click();

  // On the thread screens Cancel goes to the overview, including any open review.
  for (const [i, name] of ['undo-run', 'approve', 'leave-out'].entries()) {
    await page.evaluate(width => { window.desk.containerEl.style.width = width + 'px'; }, i ? 300 : 216);
    await job(['Pier', 'Dock', 'Fleet'][i] + '.md');
    if (i) await action('review').first().click();
    await until(() => action(name).first().isEnabled());
    assert.deepEqual((await runs())[0].changes.map(c => c.state), [i ? 'held' : 'applied']);
    await cancel(name);
    assert.deepEqual((await runs())[0].changes.map(c => c.state), [['undone', 'applied', 'left-out'][i]]);
    assert.equal(files()[i], i === 1 ? null : 'Original.\n');
  }
  assert.deepEqual(o.errors, []);
  console.log('passed');
} catch (e) {
  await o.shot('agent-cancel-failure-' + theme);
  throw e;
} finally { await o.close(); rmSync(box, { recursive: true, force: true }); }
   209
